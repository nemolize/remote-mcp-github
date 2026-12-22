import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpAgent } from "agents/mcp";
import type { Octokit } from "octokit";

import { GitHubHandler } from "./github-handler";
import { limitRequestBody } from "./mcp/body-limit";
import {
	createGitHubOctokit,
	newMcpServer,
	type OctokitBuilder,
	type ServerInstrument,
} from "./mcp/server";
import { statelessMcpHandler } from "./mcp/stateless";
import { registerTools } from "./tools";
import type { Props } from "./utils";

// eslint-disable-next-line @typescript-eslint/no-deprecated -- migration tracked in #252
export class MyMCP extends McpAgent<Env, Record<string, never>, Props> {
	server = newMcpServer();

	async init(): Promise<void> {
		registerTools(this.server, () => {
			if (this.props == null) {
				throw new Error("OAuth props are not available; agent is not authenticated.");
			}
			return this.createOctokit(this.props, this.env);
		});
	}

	protected createOctokit(props: Props, env: Env): Octokit {
		return createGitHubOctokit(props, env);
	}
}

const corsOptions = {
	origin: "*",
	methods: "GET, POST, OPTIONS",
	headers: "Content-Type, Authorization, mcp-protocol-version",
	exposeHeaders: "mcp-session-id",
	maxAge: 86400,
};

// A legacy SSE client sends no `mcp-protocol-version` on its opening GET (it
// learns the version after `initialize`); a streamable client's GET carries it.
const isStreamableHttpOnSse = (request: Request): boolean => {
	if (new URL(request.url).pathname !== "/sse") return false;
	return (
		request.method === "POST" ||
		request.method === "DELETE" ||
		(request.method === "GET" && request.headers.has("mcp-protocol-version"))
	);
};

export const ACCESS_TOKEN_TTL_SECONDS = 4 * 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

type McpHooks = { instrumentServer?: ServerInstrument; createOctokit?: OctokitBuilder };

export const buildOAuthProvider = (
	defaultHandler: ExportedHandler<Env>,
	{ instrumentServer, createOctokit = createGitHubOctokit }: McpHooks = {},
) => {
	const stateless = (route: string) =>
		limitRequestBody(statelessMcpHandler({ route, corsOptions, instrumentServer, createOctokit }));
	const streamableSse = stateless("/sse");
	const legacySse = limitRequestBody(MyMCP.serveSSE("/sse", { corsOptions }));
	return new OAuthProvider({
		apiHandlers: {
			"/mcp": stateless("/mcp"),
			"/sse": {
				fetch: (request, env, ctx) =>
					isStreamableHttpOnSse(request)
						? streamableSse.fetch(request, env, ctx)
						: legacySse.fetch(request, env, ctx),
			},
		},
		authorizeEndpoint: "/authorize",
		clientRegistrationEndpoint: "/register",
		defaultHandler,
		// Sign-ins stay valid and renew silently (H-258): 4 h access tokens, 30 d refresh tokens.
		accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
		refreshTokenTTL: REFRESH_TOKEN_TTL_SECONDS,
		tokenEndpoint: "/token",
	});
};

export default buildOAuthProvider({
	fetch: (request, env, ctx) => GitHubHandler.fetch(request, env, ctx),
});
