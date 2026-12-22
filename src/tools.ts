import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { registerActionTools } from "./tools/actions.js";
import { registerActionAdminTools } from "./tools/actions-admin.js";
import { registerAttachmentTools } from "./tools/attachments.js";
import { registerBranchTools } from "./tools/branches.js";
import { registerCommitTools } from "./tools/commits.js";
import type { OctokitFactory } from "./tools/common.js";
import { registerCopilotTools } from "./tools/copilot.js";
import { registerDiscussionTools } from "./tools/discussions.js";
import { registerFileTools } from "./tools/files.js";
import { registerGistTools } from "./tools/gists.js";
import { registerIssueTools } from "./tools/issues.js";
import { registerLabelTools } from "./tools/labels.js";
import { registerNotificationTools } from "./tools/notifications.js";
import { registerProjectTools } from "./tools/projects.js";
import { registerPullTools } from "./tools/pulls.js";
import { registerReleaseAssetTools } from "./tools/release-assets.js";
import { registerReleaseTools } from "./tools/releases.js";
import { registerRepoAutolinkTools } from "./tools/repo-autolinks.js";
import { registerRepoConfigTools } from "./tools/repo-config.js";
import { registerRepoDeployKeyTools } from "./tools/repo-deploy-keys.js";
import { registerRepoSecretTools } from "./tools/repo-secrets.js";
import { registerRepoTools } from "./tools/repos.js";
import { registerRulesetTools } from "./tools/rulesets.js";
import { registerSearchTools } from "./tools/search.js";
import { registerSecurityTools } from "./tools/security.js";
import { registerSubIssueTools } from "./tools/sub-issues.js";

// Output-shape convention: list tools render `# <Label>` + bullet-per-row;
// detail tools render `# <Entity>` heading + bulleted metadata. See
// docs/decisions/0003-tool-output-shape-list-vs-detail.md.
// Fail-closed ALLOWLIST: only these tools are registered. Any other tool,
// including ones added upstream later, is silently dropped.
export const ALLOWED_TOOLS: ReadonlySet<string> = new Set([
	// Read
	"get_authenticated_user",
	"search_repositories",
	"get_repo",
	"get_file_content",
	"list_commits",
	"list_branches",
	// Issues
	"search_issues",
	"get_issue",
	"list_issue_comments",
	"create_issue",
	"update_issue",
	"add_comment",
	// Labels
	"list_labels",
	"create_label",
	"update_label",
]);

/* eslint-disable @typescript-eslint/consistent-type-assertions */
const withAllowedToolsOnly = (server: McpServer): McpServer => {
	const original = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
	(server as unknown as { registerTool: unknown }).registerTool = (
		name: string,
		...rest: unknown[]
	) => {
		if (!ALLOWED_TOOLS.has(name)) return undefined;
		return original(name, ...rest);
	};
	return server;
};
/* eslint-enable @typescript-eslint/consistent-type-assertions */

// Production entry point: every registration passes through the allowlist.
export const registerTools = (server: McpServer, client: OctokitFactory): void => {
	registerAllUpstreamTools(withAllowedToolsOnly(server), client);
};

// TEST ONLY: registers every upstream tool unfiltered, so the upstream input
// schema tests keep running. Never call this from src/.
export const registerAllUpstreamTools = (server: McpServer, client: OctokitFactory): void => {
	registerRepoTools(server, client);
	registerRepoConfigTools(server, client);
	registerRepoDeployKeyTools(server, client);
	registerRepoAutolinkTools(server, client);
	registerCommitTools(server, client);
	registerIssueTools(server, client);
	registerLabelTools(server, client);
	registerFileTools(server, client);
	registerBranchTools(server, client);
	registerPullTools(server, client);
	registerSearchTools(server, client);
	registerActionTools(server, client);
	registerActionAdminTools(server, client);
	registerRepoSecretTools(server, client);
	registerReleaseTools(server, client);
	registerReleaseAssetTools(server, client);
	registerSecurityTools(server, client);
	registerRulesetTools(server, client);
	registerGistTools(server, client);
	registerProjectTools(server, client);
	registerDiscussionTools(server, client);
	registerAttachmentTools(server, client);
	registerCopilotTools(server, client);
	registerSubIssueTools(server, client);
	registerNotificationTools(server, client);
};
