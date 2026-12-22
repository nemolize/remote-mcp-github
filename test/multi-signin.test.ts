/* eslint-disable @typescript-eslint/consistent-type-assertions -- test doubles for fetch and Env */
import type { Octokit } from "octokit";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { isAllowedUser } from "../src/allowlist";
import { getInstallationToken, RENEW_MARGIN_MS, resetAppTokenCache } from "../src/app-token";
import { needsFooter, withFooter } from "../src/attribution";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from "../src/index";
import { createGitHubOctokit } from "../src/mcp/server";

const env = { GITHUB_APP_ID: "123", GITHUB_APP_PRIVATE_KEY: "key" } as unknown as Env;

const fakeApi = (clock: { t: number }) => {
	let n = 0;
	const calls: string[] = [];
	const fetchFn = vi.fn(async (url: string | URL | Request) => {
		const u = String(url);
		calls.push(u);
		if (u.endsWith("/app/installations")) return Response.json([{ id: 9 }]);
		n++;
		return Response.json({
			token: `ghs_${n}`,
			expires_at: new Date(clock.t + 3600_000).toISOString(),
		});
	}) as unknown as typeof fetch;
	return { fetchFn, calls };
};

describe("installation token cache", () => {
	beforeEach(() => resetAppTokenCache());

	it("caches within the hour and renews before expiry", async () => {
		const clock = { t: Date.UTC(2026, 11, 17) };
		const { fetchFn, calls } = fakeApi(clock);
		const deps = { fetchFn, now: () => clock.t, mintJwt: async () => "jwt" };
		expect(await getInstallationToken(env, deps)).toBe("ghs_1");
		clock.t += 30 * 60_000;
		expect(await getInstallationToken(env, deps)).toBe("ghs_1");
		expect(calls.filter((u) => u.includes("access_tokens"))).toHaveLength(1);
		clock.t = Date.UTC(2026, 11, 17) + 3600_000 - RENEW_MARGIN_MS + 1000;
		expect(await getInstallationToken(env, deps)).toBe("ghs_2");
		expect(calls.filter((u) => u.endsWith("/app/installations"))).toHaveLength(1);
	});

	it("shares one request between concurrent callers", async () => {
		const clock = { t: 1_000_000 };
		const { fetchFn, calls } = fakeApi(clock);
		const deps = { fetchFn, now: () => clock.t, mintJwt: async () => "jwt" };
		const tokens = await Promise.all([1, 2, 3].map(() => getInstallationToken(env, deps)));
		expect(new Set(tokens).size).toBe(1);
		expect(calls.filter((u) => u.includes("access_tokens"))).toHaveLength(1);
	});
});

describe("two sign-ins for one user", () => {
	it("token lifetimes: 4 h access, 30 d refresh", () => {
		expect(ACCESS_TOKEN_TTL_SECONDS).toBe(4 * 3600);
		expect(REFRESH_TOKEN_TTL_SECONDS).toBe(30 * 86400);
	});

	it("octokit runs as the App, adds the footer and maps GET /user", async () => {
		resetAppTokenCache();
		const seen: { url: string; auth: string | null; body: string | null }[] = [];
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
			const u = String(url);
			if (u.endsWith("/app/installations")) return Response.json([{ id: 9 }]);
			if (u.includes("/access_tokens"))
				return Response.json({
					token: "ghs_x",
					expires_at: new Date(Date.now() + 3600_000).toISOString(),
				});
			seen.push({
				url: u,
				auth: new Headers(init?.headers).get("authorization"),
				body: typeof init?.body === "string" ? init.body : null,
			});
			return Response.json({ number: 1, login: "tbdengineer", html_url: "x" });
		}) as typeof fetch;
		try {
			const e = { ...env, GITHUB_APP_INSTALLATION_ID: "9" } as unknown as Env;
			// jwt minting needs a real key; stub via a pre-seeded cache is not possible, so use a generated key.
			const kp = (await crypto.subtle.generateKey(
				{
					name: "RSASSA-PKCS1-v1_5",
					modulusLength: 2048,
					publicExponent: new Uint8Array([1, 0, 1]),
					hash: "SHA-256",
				},
				true,
				["sign"],
			)) as CryptoKeyPair;
			const pk8 = new Uint8Array(
				(await crypto.subtle.exportKey("pkcs8", kp.privateKey)) as ArrayBuffer,
			);
			const b64 = btoa(String.fromCharCode(...pk8)).replace(/(.{64})/g, "$1\n");
			e.GITHUB_APP_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
			const o: Octokit = createGitHubOctokit({ login: "tbdengineer", name: "", email: "" }, e);
			await o.rest.issues.create({ owner: "o", repo: "r", title: "t", body: "hello" });
			await o.rest.issues.createComment({ owner: "o", repo: "r", issue_number: 5, body: "c" });
			await o.rest.users.getAuthenticated();
			const [issue, comment, me] = seen;
			expect(issue?.auth).toBe("token ghs_x");
			expect(JSON.parse(issue?.body ?? "{}").body).toBe(
				"hello\n\nOpened via connector by @tbdengineer\n<!-- legend-author: tbdengineer -->",
			);
			expect(JSON.parse(comment?.body ?? "{}").body).toBe(
				"c\n\nOpened via connector by @tbdengineer\n<!-- legend-author: tbdengineer -->",
			);
			expect(me?.url).toBe("https://api.github.com/users/tbdengineer");
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	it("footer applies only to issue and comment creation", () => {
		expect(needsFooter("POST", "/repos/a/b/issues")).toBe(true);
		expect(needsFooter("POST", "/repos/{owner}/{repo}/issues/{issue_number}/comments")).toBe(true);
		expect(needsFooter("PATCH", "/repos/a/b/issues/3")).toBe(false);
		expect(needsFooter("GET", "/repos/a/b/issues")).toBe(false);
		expect(withFooter(undefined, "x")).toBe("Opened via connector by @x\n<!-- legend-author: x -->");
	});
});

describe("allowlist still enforced", () => {
	it("denies logins outside ALLOWED_USERNAMES", () => {
		expect(isAllowedUser("legendaitrader,tbdengineer", "tbdengineer")).toBe(true);
		expect(isAllowedUser("legendaitrader,tbdengineer", "intruder")).toBe(false);
	});
});
