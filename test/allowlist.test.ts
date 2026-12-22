import { describe, expect, it } from "vitest";

import { isAllowedUser, parseAllowedUsernames } from "../src/allowlist";

describe("allowlist", () => {
	it("parses, trims and lowercases a comma-separated list", () => {
		expect([...parseAllowedUsernames(" LegendAITrader , TBDEngineer ,, ")]).toEqual([
			"legendaitrader",
			"tbdengineer",
		]);
	});

	it("allows listed logins case-insensitively and denies others", () => {
		const raw = "legendaitrader,tbdengineer";
		expect(isAllowedUser(raw, "TBDEngineer")).toBe(true);
		expect(isAllowedUser(raw, "someone-else")).toBe(false);
	});

	it.each([undefined, null, "", "  ", ",,"])("falls back to legendaitrader only for %j", (raw) => {
		expect(isAllowedUser(raw, "legendaitrader")).toBe(true);
		expect(isAllowedUser(raw, "tbdengineer")).toBe(false);
		expect(isAllowedUser(raw, "anyone")).toBe(false);
	});
});
