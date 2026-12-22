import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { ACCESS_TOKEN_TTL_SECONDS } from "../src/index.js";

// H-258: the real production grant options (src/grant.ts) through the OAuth provider.
const ORIGIN = "http://localhost";
const CB = `${ORIGIN}/_test/callback`;
const b64url = (bytes) =>
	btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));

const register = async () => {
	const reg = await SELF.fetch(`${ORIGIN}/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			redirect_uris: [CB],
			client_name: "two-places",
			token_endpoint_auth_method: "none",
		}),
	});
	return (await reg.json()).client_id;
};

const signIn = async (clientId) => {
	const verifier = b64url(rnd(32));
	const challenge = b64url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
	);
	const authResp = await SELF.fetch(
		`${ORIGIN}/authorize?` +
			new URLSearchParams({
				response_type: "code",
				client_id: clientId,
				redirect_uri: CB,
				scope: "read:user repo",
				state: b64url(rnd(8)),
				code_challenge: challenge,
				code_challenge_method: "S256",
			}),
		{ redirect: "manual" },
	);
	const code = new URL(authResp.headers.get("location")).searchParams.get("code");
	const tok = await SELF.fetch(`${ORIGIN}/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: CB,
			client_id: clientId,
			code_verifier: verifier,
		}),
	});
	const body = await tok.json();
	expect(body.expires_in).toBe(ACCESS_TOKEN_TTL_SECONDS);
	return { access: body.access_token, refresh: body.refresh_token };
};

const initStatus = async (bearer) =>
	(
		await SELF.fetch(`${ORIGIN}/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				authorization: `Bearer ${bearer}`,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-03-26",
					capabilities: {},
					clientInfo: { name: "t", version: "0" },
				},
			}),
		})
	).status;

describe("many sign-ins per user", () => {
	it("a second sign-in by the same user on the same client keeps the first valid", async () => {
		const clientId = await register();
		const chatA = await signIn(clientId);
		const chatB = await signIn(clientId);
		expect(await initStatus(chatB.access)).toBe(200);
		expect(await initStatus(chatA.access)).toBe(200); // 401 with revokeExistingGrants true
		const r = await SELF.fetch(`${ORIGIN}/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: chatA.refresh,
				client_id: clientId,
			}),
		});
		expect(r.status).toBe(200);
	});
});
