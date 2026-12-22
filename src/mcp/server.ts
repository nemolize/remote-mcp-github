import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Octokit } from "octokit";

import { appConfigured, getInstallationToken } from "../app-token";
import { applyAuthorPolicy } from "../attribution";
import { registerTools } from "../tools";
import { MAX_TOOL_INPUT_ELEMENTS, type OctokitFactory } from "../tools/common";
import type { Props } from "../utils";

export type OctokitBuilder = (props: Props, env: Env) => Octokit;
export type ServerInstrument = (server: McpServer) => void;

export const newMcpServer = (): McpServer =>
	new McpServer(
		{ name: "remote-mcp-github", version: "0.1.0" },
		{ maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS },
	);

export const createMcpServerWithTools = (
	octokit: OctokitFactory,
	instrument?: ServerInstrument,
): McpServer => {
	const server = newMcpServer();
	instrument?.(server);
	registerTools(server, octokit);
	return server;
};

/**
 * Octokit for one signed-in user (H-258). API calls run as the GitHub App
 * installation (cached token, renewed before expiry), not as the user's OAuth
 * token. Legacy grants that still carry `props.accessToken` fall back to it
 * only while the App secrets are not set on the worker.
 * - `GET /user` becomes `GET /users/<login>` (an installation token has no "me").
 * - Created issues and comments get the footer `Opened via connector by @<login>`.
 */
export const createGitHubOctokit: OctokitBuilder = (props, env) => {
	const useApp = appConfigured(env);
	if (!useApp && !(typeof props.accessToken === "string" && props.accessToken !== "")) {
		throw new Error("GitHub App is not configured (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY).");
	}
	const octokit = new Octokit(useApp ? {} : { auth: props.accessToken });
	octokit.hook.before("request", async (options) => {
		const method = String(options.method);
		const url = String(options.url);
		// H-750: marker stamp and label guard run for every sign-in, App or legacy token.
		// At this stage request parameters are still flat: `body` is the issue or comment text.
		applyAuthorPolicy(method, url, options, props.login);
		if (!useApp) return;
		options.headers.authorization = `token ${await getInstallationToken(env)}`;
		if (method === "GET" && url === "/user") {
			options.url = `/users/${props.login}`;
		}
	});
	return octokit;
};
