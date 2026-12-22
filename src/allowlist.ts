// GitHub logins allowed to sign in come from the Worker variable
// ALLOWED_USERNAMES (comma-separated, set in wrangler.jsonc `vars`).
// Safe fallback: a missing or empty value allows only this login, never everyone.
export const FALLBACK_USERNAME = "legendaitrader";

export const parseAllowedUsernames = (raw: string | undefined | null): ReadonlySet<string> => {
	const names = (raw ?? "")
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter((s) => s !== "");
	return new Set(names.length > 0 ? names : [FALLBACK_USERNAME]);
};

export const isAllowedUser = (raw: string | undefined | null, login: string): boolean =>
	parseAllowedUsernames(raw).has(login.trim().toLowerCase());
