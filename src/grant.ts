import type { AuthRequest, CompleteAuthorizationOptions } from "@cloudflare/workers-oauth-provider";

import type { Props } from "./utils";

/**
 * Options for completeAuthorization (H-258). Shared by the production callback
 * and the test fixture, so the tests exercise the real settings.
 * - No GitHub OAuth token in props: it only proved who signed in; API calls use
 *   the GitHub App installation token.
 * - revokeExistingGrants false: a new sign-in by the same user on the same
 *   client (another chat, another surface) must not kill the earlier ones.
 */
export const grantOptions = (
	request: AuthRequest,
	user: { login: string; name?: string | null; email?: string | null },
): CompleteAuthorizationOptions => ({
	metadata: { label: user.name },
	props: { email: user.email ?? "", login: user.login, name: user.name ?? "" } satisfies Props,
	request,
	revokeExistingGrants: false,
	scope: request.scope,
	userId: user.login,
});
