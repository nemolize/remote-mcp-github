import { createAppAuth } from "@octokit/auth-app";

// GitHub App installation token for API calls (H-258). The user's GitHub OAuth
// login is used only to check ALLOWED_USERNAMES; every API call runs as the
// `legend-ai-connector` App, so one user's new sign-in can never invalidate
// another sign-in's GitHub credential.

export type AppEnv = {
	GITHUB_APP_ID?: string;
	GITHUB_APP_PRIVATE_KEY?: string;
	/** Optional: skips the installation lookup. Not a secret. */
	GITHUB_APP_INSTALLATION_ID?: string;
};

export type AppTokenDeps = {
	fetchFn?: typeof fetch;
	now?: () => number;
	mintJwt?: (appId: string, privateKey: string) => Promise<string>;
};

type Cached = { token: string; expiresAtMs: number };

/** Renew this long before the 1-hour expiry. */
export const RENEW_MARGIN_MS = 5 * 60 * 1000;

const cache = new Map<string, Cached>();
const inflight = new Map<string, Promise<Cached>>();
const installationIds = new Map<string, string>();

export const resetAppTokenCache = (): void => {
	cache.clear();
	inflight.clear();
	installationIds.clear();
};

export const appConfigured = (env: AppEnv): boolean =>
	typeof env.GITHUB_APP_ID === "string" &&
	env.GITHUB_APP_ID !== "" &&
	typeof env.GITHUB_APP_PRIVATE_KEY === "string" &&
	env.GITHUB_APP_PRIVATE_KEY !== "";

const derLen = (n: number): number[] => {
	if (n < 0x80) return [n];
	const bytes: number[] = [];
	for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
	return [0x80 | bytes.length, ...bytes];
};

const PKCS1_HEADER = "-----BEGIN RSA PRIVATE KEY-----";
const PKCS1_FOOTER = "-----END RSA PRIVATE KEY-----";
const PKCS8_HEADER = "-----BEGIN PRIVATE KEY-----";

/** Wrap a PKCS#1 RSA key (GitHub's download format) as PKCS#8, which the JWT lib needs on Workers. */
export const pkcs1ToPkcs8 = (pem: string): string => {
	const b64 = pem.replace(PKCS1_HEADER, "").replace(PKCS1_FOOTER, "").replace(/\s+/g, "");
	const pkcs1 = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	// AlgorithmIdentifier { rsaEncryption OID, NULL }
	const algId = [
		0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
	];
	const octet = [0x04, ...derLen(pkcs1.length)];
	const bodyLen = 3 + algId.length + octet.length + pkcs1.length;
	const der = new Uint8Array([
		0x30,
		...derLen(bodyLen),
		0x02,
		0x01,
		0x00,
		...algId,
		...octet,
		...pkcs1,
	]);
	let bin = "";
	for (const b of der) bin += String.fromCharCode(b);
	const lines = btoa(bin).match(/.{1,64}/g) ?? [];
	return `${PKCS8_HEADER}\n${lines.join("\n")}\n-----END PRIVATE KEY-----`;
};

/** Accept real newlines or literal "\n" escapes, PKCS#1 or PKCS#8; anything else is a clear error. */
export const normalizePem = (pem: string): string => {
	const clean = pem.trim().replace(/\\n/g, "\n");
	if (clean.includes(PKCS1_HEADER)) return pkcs1ToPkcs8(clean);
	if (clean.includes(PKCS8_HEADER)) return clean;
	throw new Error(
		"GitHub App private key must be a PEM in PKCS#1 (BEGIN RSA PRIVATE KEY) or PKCS#8 (BEGIN PRIVATE KEY) format",
	);
};

export const defaultMintJwt = async (appId: string, privateKey: string): Promise<string> => {
	const auth = await createAppAuth({ appId, privateKey: normalizePem(privateKey) })({
		type: "app",
	});
	return auth.token;
};

const api = async (
	fetchFn: typeof fetch,
	path: string,
	jwt: string,
	method: "GET" | "POST",
): Promise<unknown> => {
	const res = await fetchFn(`https://api.github.com${path}`, {
		method,
		headers: {
			accept: "application/vnd.github+json",
			authorization: `Bearer ${jwt}`,
			"user-agent": "remote-mcp-github",
			"x-github-api-version": "2022-11-28",
		},
	});
	if (!res.ok) throw new Error(`GitHub App request ${method} ${path} failed: ${res.status}`);
	return res.json();
};

const mint = async (
	env: AppEnv,
	{ fetchFn = fetch, now = Date.now, mintJwt = defaultMintJwt }: AppTokenDeps,
): Promise<Cached> => {
	const appId = env.GITHUB_APP_ID ?? "";
	const jwt = await mintJwt(appId, env.GITHUB_APP_PRIVATE_KEY ?? "");
	let installationId = env.GITHUB_APP_INSTALLATION_ID ?? installationIds.get(appId);
	if (installationId === undefined || installationId === "") {
		const list = await api(fetchFn, "/app/installations", jwt, "GET");
		const first: unknown = Array.isArray(list) ? list[0] : undefined;
		const id = typeof first === "object" && first !== null && "id" in first ? first.id : undefined;
		if (typeof id !== "number") throw new Error("GitHub App has no installation");
		installationId = String(id);
		installationIds.set(appId, installationId);
	}
	const body = await api(
		fetchFn,
		`/app/installations/${installationId}/access_tokens`,
		jwt,
		"POST",
	);
	const token =
		typeof body === "object" && body !== null && "token" in body ? body.token : undefined;
	const expires =
		typeof body === "object" && body !== null && "expires_at" in body ? body.expires_at : undefined;
	if (typeof token !== "string" || typeof expires !== "string") {
		throw new Error("GitHub App token response was malformed");
	}
	const expiresAtMs = Date.parse(expires);
	return {
		token,
		expiresAtMs: Number.isNaN(expiresAtMs) ? now() + 3600_000 : expiresAtMs,
	};
};

/** Cached installation token, renewed when under RENEW_MARGIN_MS from expiry. */
export const getInstallationToken = async (
	env: AppEnv,
	deps: AppTokenDeps = {},
): Promise<string> => {
	const now = deps.now ?? Date.now;
	const key = env.GITHUB_APP_ID ?? "";
	const hit = cache.get(key);
	if (hit !== undefined && hit.expiresAtMs - now() > RENEW_MARGIN_MS) return hit.token;
	let pending = inflight.get(key);
	if (pending === undefined) {
		pending = mint(env, deps)
			.then((fresh) => {
				cache.set(key, fresh);
				return fresh;
			})
			.finally(() => inflight.delete(key));
		inflight.set(key, pending);
	}
	return (await pending).token;
};

declare global {
	// Secrets set with `wrangler secret put` (not in worker-configuration.d.ts).
	// eslint-disable-next-line @typescript-eslint/no-empty-object-type
	interface Env extends AppEnv {}
}
