import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";

import { grantOptions } from "../../src/grant";

// Drop-in replacement for the production GitHubHandler that auto-grants the
// authorization request without redirecting through GitHub. Production code
// is untouched; the test worker entry (test/_fixtures/test-worker.ts) wires
// this handler in via the buildOAuthProvider factory.
//
// The injected `accessToken` is a sentinel; the test worker's tools use an
// offline Octokit, so it never reaches GitHub.
const app = new Hono<{ Bindings: Env & { OAUTH_PROVIDER: OAuthHelpers } }>();

app.get("/authorize", async (c) => {
	const oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
	const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization(
		grantOptions(oauthReqInfo, { login: "testuser", name: "Test User", email: "test@example.com" }),
	);
	return c.redirect(redirectTo);
});

export { app as FakeGitHubHandler };
