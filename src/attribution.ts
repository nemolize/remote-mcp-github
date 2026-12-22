// Authorship stays visible although API calls run as the GitHub App (H-258).
// H-750: the connector also stamps a machine-readable marker built from the verified
// OAuth login (props.login), so the watcher can tell who really wrote an item.
export const attributionFooter = (login: string): string => `Opened via connector by @${login}`;
export const authorMarker = (login: string): string => `<!-- legend-author: ${login} -->`;

// Logins with full rights. Everyone else who signs in is "limited" (H-750).
export const FULL_LOGINS: ReadonlySet<string> = new Set([
	"legendaitrader",
	"tbdengineer",
	"btcyprus",
]);
export const isFullLogin = (login: string): boolean => FULL_LOGINS.has(login.trim().toLowerCase());

const ISSUE_CREATE = /^\/repos\/[^/]+\/[^/]+\/issues$/;
const COMMENT_CREATE = /^\/repos\/[^/]+\/[^/]+\/issues\/[^/]+\/comments$/;
const ISSUE_UPDATE = /^\/repos\/[^/]+\/[^/]+\/issues\/[^/]+$/;
const COMMENT_UPDATE = /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/[^/]+$/;
const LABEL_ATTACH = /^\/repos\/[^/]+\/[^/]+\/issues\/[^/]+\/labels$/;

export const needsFooter = (method: string, url: string): boolean => {
	if (method.toUpperCase() !== "POST") return false;
	// Request parameters are still templated here ("/repos/{owner}/{repo}/issues").
	const path = url;
	return ISSUE_CREATE.test(path) || COMMENT_CREATE.test(path);
};

// Edits that replace a body also re-stamp it: the editor's login, never the chat's text.
export const needsStamp = (method: string, url: string): boolean => {
	const m = method.toUpperCase();
	if (needsFooter(m, url)) return true;
	return m === "PATCH" && (ISSUE_UPDATE.test(url) || COMMENT_UPDATE.test(url));
};

// Any marker or footer the chat typed itself is removed: only code may write them.
const FAKE_MARKER = /<!--\s*legend-author\s*:[\s\S]*?-->/gi;
const FAKE_FOOTER = /^[ \t]*Opened via connector by @\S*[ \t]*$/gim;
export const stripAuthorship = (body: string): string =>
	body
		.replace(FAKE_MARKER, "")
		.replace(FAKE_FOOTER, "")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd();

export const withFooter = (body: string | undefined, login: string): string => {
	const stamp = `${attributionFooter(login)}\n${authorMarker(login)}`;
	const clean = stripAuthorship(body ?? "");
	return clean === "" ? stamp : `${clean}\n\n${stamp}`;
};

// Labels that start work or change who handles it. Limited logins may not attach them.
const RESTRICTED_LABEL = /^(session:|lane:)|^(status:open|run-again|for-brian)$/;
export const restrictedLabels = (labels: unknown): string[] => {
	if (!Array.isArray(labels)) return [];
	const names = labels.map((l: unknown) => {
		if (typeof l === "string") return l;
		if (l != null && typeof l === "object" && "name" in l && typeof l.name === "string") {
			return l.name;
		}
		return "";
	});
	return names.map((n) => n.trim()).filter((n) => RESTRICTED_LABEL.test(n.toLowerCase()));
};

export const labelGuardError = (login: string, bad: string[]): Error =>
	new Error(
		`Refused: @${login} may not set ${bad.map((n) => `\`${n}\``).join(", ")}. ` +
			"Allowed for your login: chat:*, backlog, type:*, priority:*. " +
			"Ask the engineer to add session, status:open, run-again, lane or for-brian labels.",
	);

type Options = Record<string, unknown>;

/**
 * Runs inside the Octokit "request" hook, once per call. Throws to refuse.
 * Mutates `options` (flat request parameters) to stamp or strip.
 */
export const applyAuthorPolicy = (
	method: string,
	url: string,
	options: Options,
	login: string,
): void => {
	const m = method.toUpperCase();
	if (!isFullLogin(login)) {
		const attaches =
			(m === "POST" && (ISSUE_CREATE.test(url) || LABEL_ATTACH.test(url))) ||
			(m === "PATCH" && ISSUE_UPDATE.test(url)) ||
			(m === "PUT" && LABEL_ATTACH.test(url));
		if (attaches) {
			const bad = restrictedLabels(options["labels"]);
			if (bad.length > 0) throw labelGuardError(login, bad);
		}
	}
	if (needsStamp(m, url)) {
		const body: unknown = options["body"];
		if (typeof body === "string") {
			options["body"] = withFooter(body, login);
		} else if (needsFooter(m, url)) {
			options["body"] = withFooter(undefined, login);
		}
	}
};
