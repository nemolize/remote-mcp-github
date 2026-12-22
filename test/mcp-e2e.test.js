import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { MAX_MCP_MESSAGE_BYTES } from "../src/mcp/body-limit.js";
import { ALLOWED_TOOLS } from "../src/tools.js";
import { MAX_TOOL_INPUT_ELEMENTS } from "../src/tools/common.js";
import { makeMcpClient, parseMcpBody } from "./_fixtures/mcp-client.mjs";

const randomBytes = (len) => {
	const a = new Uint8Array(len);
	crypto.getRandomValues(a);
	return a;
};

const sha256 = async (input) => {
	const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
	return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
};

// Transport-layer E2E that runs in CI. Drives the OAuth flow against the
// test worker (which uses FakeGitHubHandler to auto-grant) and then exercises
// the MCP Streamable HTTP transport. Tool execution against real GitHub is
// out of scope here — that surface is covered by the manual harness in
// scripts/e2e/oauth-e2e.mjs.

const ORIGIN = "http://localhost"; // arbitrary; SELF ignores host
const CALLBACK_URI = `${ORIGIN}/_test/callback`;

const b64url = (bytes) => {
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

const registerClient = async () => {
	const r = await SELF.fetch(`${ORIGIN}/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			redirect_uris: [CALLBACK_URI],
			client_name: "mcp-e2e",
			token_endpoint_auth_method: "none",
		}),
	});
	expect(r.ok, `/register status ${r.status}`).toBe(true);
	const body = await r.json();
	return body.client_id;
};

const issueBearer = async () => {
	const clientId = await registerClient();
	const verifier = b64url(randomBytes(32));
	const challenge = b64url(await sha256(verifier));
	const state = b64url(randomBytes(16));

	const authUrl =
		`${ORIGIN}/authorize?` +
		new URLSearchParams({
			response_type: "code",
			client_id: clientId,
			redirect_uri: CALLBACK_URI,
			scope: "read:user repo",
			state,
			code_challenge: challenge,
			code_challenge_method: "S256",
		}).toString();
	const authResp = await SELF.fetch(authUrl, { redirect: "manual" });
	expect(authResp.status).toBe(302);
	const location = authResp.headers.get("location");
	expect(location, "authorize must redirect to client callback").toBeTruthy();
	const callbackUrl = new URL(location);
	expect(`${callbackUrl.origin}${callbackUrl.pathname}`).toBe(CALLBACK_URI);
	expect(callbackUrl.searchParams.get("state")).toBe(state);
	const code = callbackUrl.searchParams.get("code");
	expect(code, "callback must include code").toBeTruthy();

	const tokenResp = await SELF.fetch(`${ORIGIN}/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: CALLBACK_URI,
			client_id: clientId,
			code_verifier: verifier,
		}),
	});
	expect(tokenResp.status).toBe(200);
	const tokenBody = await tokenResp.json();
	expect(typeof tokenBody.access_token).toBe("string");
	return tokenBody.access_token;
};

describe("MCP transport E2E", () => {
	it("publishes OAuth authorization-server metadata", async () => {
		const r = await SELF.fetch(`${ORIGIN}/.well-known/oauth-authorization-server`);
		expect(r.status).toBe(200);
		const meta = await r.json();
		expect(meta.token_endpoint).toMatch(/\/token$/);
		expect(meta.authorization_endpoint).toMatch(/\/authorize$/);
		expect(meta.registration_endpoint).toMatch(/\/register$/);
	});

	it("rejects unauthenticated /mcp requests", async () => {
		const r = await SELF.fetch(`${ORIGIN}/mcp`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
		});
		expect(r.status).toBe(401);
	});

	it("completes OAuth + initialize + tools/list end-to-end", async () => {
		const bearer = await issueBearer();
		const mcp = makeMcpClient({
			fetch: SELF.fetch.bind(SELF),
			baseUrl: ORIGIN,
			bearer,
		});

		const init = await mcp.initialize({ clientInfo: { name: "mcp-e2e", version: "0" } });
		expect(init.serverInfo?.name).toBe("remote-mcp-github");

		const tools = await mcp.call("tools/list", {});
		const names = (tools.tools ?? []).map((t) => t.name);
		// Fail-closed allowlist: the registered set (minus the fixture's `_test_*`
		// helpers) must equal ALLOWED_TOOLS exactly.
		expect(names.filter((n) => !n.startsWith("_test_")).sort()).toEqual([...ALLOWED_TOOLS].sort());
	});
});

describe("MCP input bounds over the transport", () => {
	const connect = async () => {
		const bearer = await issueBearer();
		const mcp = makeMcpClient({ fetch: SELF.fetch.bind(SELF), baseUrl: ORIGIN, bearer });
		await mcp.initialize({ clientInfo: { name: "mcp-e2e", version: "0" } });
		await mcp.call("tools/call", { name: "_test_reset", arguments: {} });
		const handlerCalls = async () =>
			JSON.parse(
				(await mcp.call("tools/call", { name: "_test_handler_calls", arguments: {} })).content[0]
					.text,
			);
		const callTool = (name, args) => mcp.call("tools/call", { name, arguments: args });
		const post = (path, body, headers = {}) =>
			SELF.fetch(`${ORIGIN}${path}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${bearer}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					...headers,
				},
				body,
			});
		return { callTool, handlerCalls, post };
	};

	const paddedToolCall = (bytes) => {
		const envelope = (title) =>
			JSON.stringify({
				jsonrpc: "2.0",
				id: 99,
				method: "tools/call",
				params: { name: "create_issue", arguments: { owner: "o", repo: "r", title } },
			});
		const body = envelope("x".repeat(bytes - envelope("").length));
		expect(body.length).toBe(bytes);
		return body;
	};

	const streamOf = (text) =>
		new ReadableStream({
			start(controller) {
				const bytes = new TextEncoder().encode(text);
				for (let i = 0; i < bytes.length; i += 64 * 1024)
					controller.enqueue(bytes.slice(i, i + 64 * 1024));
				controller.close();
			},
		});

	it("rejects a call over the element budget before the tool handler runs", async () => {
		const { callTool, handlerCalls } = await connect();
		const args = { owner: "o", repo: "r", title: "t" };
		const overBudgetByOne = MAX_TOOL_INPUT_ELEMENTS + 1 - (Object.keys(args).length + 1);
		const result = await callTool("create_issue", {
			...args,
			labels: Array.from({ length: overBudgetByOne }, (_, i) => `l${i}`),
		});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain(
			`more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`,
		);
		expect((await handlerCalls()).create_issue).toBeUndefined();
	});

	it("rejects a malformed collection before the tool handler runs", async () => {
		const { callTool, handlerCalls } = await connect();
		const result = await callTool("create_issue", {
			owner: "o",
			repo: "r",
			title: "t",
			labels: [1, 2, 3],
		});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Input validation error");
		expect((await handlerCalls()).create_issue).toBeUndefined();
	});

	it.each([
		["an accurate Content-Length", (body) => body, {}],
		["no Content-Length (chunked)", streamOf, {}],
		["an understated Content-Length", streamOf, { "content-length": "10" }],
	])("answers 413 to an oversized /mcp body with %s", async (_label, toBody, headers) => {
		const { handlerCalls, post } = await connect();
		const r = await post("/mcp", toBody(paddedToolCall(MAX_MCP_MESSAGE_BYTES + 1)), headers);
		expect(r.status).toBe(413);
		expect((await handlerCalls()).create_issue).toBeUndefined();
	});

	it.each([
		["an accurate Content-Length", (body) => body, {}],
		["no Content-Length (chunked)", streamOf, {}],
		["an understated Content-Length", streamOf, { "content-length": "10" }],
	])("answers 413 to an oversized /sse/message body with %s", async (_label, toBody, headers) => {
		const { post } = await connect();
		const tooBig = await post(
			"/sse/message?sessionId=unknown",
			toBody(paddedToolCall(MAX_MCP_MESSAGE_BYTES + 1)),
			headers,
		);
		expect(tooBig.status).toBe(413);
		// The same unknown session within the limit reaches agents' handler instead.
		const withinLimit = await post(
			"/sse/message?sessionId=unknown",
			toBody(paddedToolCall(1024)),
			headers,
		);
		expect(withinLimit.status).not.toBe(413);
	});

	it("forwards a body of exactly the limit to the MCP handler", async () => {
		const { post } = await connect();
		const r = await post("/mcp", streamOf(paddedToolCall(MAX_MCP_MESSAGE_BYTES)));
		expect(r.status).toBe(200);
		const body = await parseMcpBody(r);
		expect(body.id).toBe(99);
	});

	it("rejects tools outside the allowlist without running a handler", async () => {
		const { callTool, handlerCalls } = await connect();
		for (const name of [
			"commit_files",
			"upload_attachment",
			"create_pr_review",
			"delete_repository",
			"merge_pull_request",
			"set_actions_secret",
		]) {
			const result = await callTool(name, {});
			expect(result.content[0].text, name).toMatch(/not found/i);
		}
		const calls = await handlerCalls();
		for (const name of ["commit_files", "upload_attachment", "create_pr_review"]) {
			expect(calls[name] ?? 0, name).toBe(0);
		}
	});
});

// A Durable Object write counts against the free tier's daily rows_written
// cap, so streamable HTTP must never open one.
describe("Durable Object usage per connection", () => {
	const constructed = async () =>
		(await (await SELF.fetch(`${ORIGIN}/_test/durable-objects-constructed`)).json()).count;

	const initializeAndListTools = async (path) => {
		const bearer = await issueBearer();
		const mcp = makeMcpClient({ fetch: SELF.fetch.bind(SELF), baseUrl: ORIGIN, bearer, path });
		const init = await mcp.initialize({ clientInfo: { name: "mcp-e2e", version: "0" } });
		const tools = await mcp.call("tools/list", {});
		return { init, tools };
	};

	it.each(["/mcp", "/sse"])("serves POST %s without a Durable Object", async (path) => {
		const before = await constructed();
		const { init, tools } = await initializeAndListTools(path);
		expect(init.serverInfo?.name).toBe("remote-mcp-github");
		expect(tools.tools.filter((t) => !t.name.startsWith("_test_")).length).toBe(ALLOWED_TOOLS.size);
		expect(await constructed()).toBe(before);
	});

	// The SDK's streamable client opens a GET stream after `notifications/initialized`.
	it("answers a streamable client's follow-up GET /sse with 405, opening no Durable Object", async () => {
		const bearer = await issueBearer();
		const headers = {
			authorization: `Bearer ${bearer}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		};
		const post = (body) =>
			SELF.fetch(`${ORIGIN}/sse`, { method: "POST", headers, body: JSON.stringify(body) });
		const before = await constructed();
		const init = await post({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2024-11-05",
				capabilities: {},
				clientInfo: { name: "mcp-e2e", version: "0" },
			},
		});
		expect(init.status).toBe(200);
		expect(init.headers.get("mcp-session-id")).toBeNull();
		await init.text();
		const initialized = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
		expect(initialized.status).toBe(202);
		const stream = await SELF.fetch(`${ORIGIN}/sse`, {
			headers: {
				authorization: `Bearer ${bearer}`,
				accept: "text/event-stream",
				"mcp-protocol-version": "2024-11-05",
			},
		});
		expect(stream.status).toBe(405);
		expect(await constructed()).toBe(before);
	});

	it("answers GET /mcp with 405 instead of holding a stream open", async () => {
		const bearer = await issueBearer();
		const r = await SELF.fetch(`${ORIGIN}/mcp`, {
			headers: { authorization: `Bearer ${bearer}`, accept: "text/event-stream" },
		});
		expect(r.status).toBe(405);
		expect(r.headers.get("allow")).toContain("POST");
	});

	it("still opens one Durable Object for a legacy GET /sse handshake", async () => {
		const bearer = await issueBearer();
		const before = await constructed();
		const r = await SELF.fetch(`${ORIGIN}/sse`, {
			headers: { authorization: `Bearer ${bearer}`, accept: "text/event-stream" },
		});
		expect(r.status).toBe(200);
		const reader = r.body.getReader();
		const { value } = await reader.read();
		expect(new TextDecoder().decode(value)).toContain("event: endpoint");
		await reader.cancel();
		expect(await constructed()).toBe(before + 1);
	});
});
