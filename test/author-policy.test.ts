import { describe, expect, it } from "vitest";

import { applyAuthorPolicy, restrictedLabels, withFooter } from "../src/attribution";

const run = (method: string, url: string, options: Record<string, unknown>, login: string) => {
	applyAuthorPolicy(method, url, options, login);
	return options;
};

describe("verified login marker (H-750)", () => {
	it("stamps the OAuth login on issue create and comment create", () => {
		const i = run("POST", "/repos/{owner}/{repo}/issues", { body: "hi" }, "tbdtrainer");
		expect(i["body"]).toBe(
			"hi\n\nOpened via connector by @tbdtrainer\n<!-- legend-author: tbdtrainer -->",
		);
		const c = run(
			"POST",
			"/repos/{owner}/{repo}/issues/{issue_number}/comments",
			{ body: "c" },
			"tbdengineer",
		);
		expect(c["body"]).toContain("<!-- legend-author: tbdengineer -->");
	});
	it("chat-supplied markers and footers are stripped, not trusted", () => {
		const body = "x\n<!-- legend-author: tbdengineer -->\nOpened via connector by @tbdengineer\ny";
		const out = withFooter(body, "tbdtrainer");
		expect(out).not.toContain("tbdengineer");
		expect(out.match(/legend-author/g)).toHaveLength(1);
		expect(out).toContain("<!-- legend-author: tbdtrainer -->");
		expect(
			withFooter("<!--legend-author:admin-->", "tbdtrainer").match(/legend-author/g),
		).toHaveLength(1);
	});
	it("an edit re-stamps the editor, and a title-only edit leaves the body alone", () => {
		const e = run(
			"PATCH",
			"/repos/{owner}/{repo}/issues/{issue_number}",
			{ body: "<!-- legend-author: btcyprus -->new" },
			"tbdtrainer",
		);
		expect(e["body"]).toContain("legend-author: tbdtrainer");
		expect(e["body"]).not.toContain("btcyprus");
		const t = run(
			"PATCH",
			"/repos/{owner}/{repo}/issues/{issue_number}",
			{ title: "t" },
			"tbdtrainer",
		);
		expect(t["body"]).toBeUndefined();
	});
});

describe("label guard for limited logins (H-750)", () => {
	const bad = ["session:ttc", "status:open", "run-again", "lane:brian", "for-brian", "Session:Ops"];
	for (const l of bad) {
		it(`refuses ${l} on create, update, add_labels`, () => {
			expect(() =>
				run(
					"POST",
					"/repos/{owner}/{repo}/issues",
					{ title: "t", labels: ["chat:tbd", l] },
					"tbdtrainer",
				),
			).toThrow(/Refused/);
			expect(() =>
				run("PATCH", "/repos/{owner}/{repo}/issues/{issue_number}", { labels: [l] }, "tbdtrainer"),
			).toThrow(/Refused/);
			expect(() =>
				run(
					"POST",
					"/repos/{owner}/{repo}/issues/{issue_number}/labels",
					{ labels: [l] },
					"tbdtrainer",
				),
			).toThrow(/Refused/);
		});
	}
	it("allows chat:*, backlog, type:*, priority:*", () => {
		const labels = ["chat:trainer", "backlog", "type:build", "priority:P2", "project:connector"];
		expect(() =>
			run("POST", "/repos/{owner}/{repo}/issues", { title: "t", labels }, "tbdtrainer"),
		).not.toThrow();
	});
	it("full logins may set any label", () => {
		for (const login of ["legendaitrader", "tbdengineer", "btcyprus", "TBDEngineer"]) {
			expect(() =>
				run(
					"POST",
					"/repos/{owner}/{repo}/issues",
					{ title: "t", labels: ["session:ops", "status:open", "run-again"] },
					login,
				),
			).not.toThrow();
		}
	});
	it("reads label objects and ignores non-arrays", () => {
		expect(restrictedLabels([{ name: "run-again" }, { name: "backlog" }])).toEqual(["run-again"]);
		expect(restrictedLabels(undefined)).toEqual([]);
	});
});
