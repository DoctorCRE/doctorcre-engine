import assert from "node:assert/strict";
import { test } from "node:test";
import {
	collectMutableLines,
	diffRemovedTests,
	extractTestNames,
	formatSummary,
	parseMutationOutput,
	type Report,
	sampleLines,
} from "./test-strength.ts";

test("extractTestNames reads single, double and template quoted names", () => {
	const source = [
		`describe("deal board", () => {`,
		`\tit('shows the closing date', () => {});`,
		"\ttest(`keeps the tour order`, () => {});",
		`\ttest.skip("skipped name", () => {});`,
		`\tconst attest = (name) => name;`,
		`\tattest("not a test");`,
		`});`,
	].join("\n");
	assert.deepEqual(extractTestNames(source), [
		"deal board",
		"shows the closing date",
		"keeps the tour order",
		"skipped name",
	]);
});

test("diffRemovedTests reports only names missing from head", () => {
	const base = `test("kept", f);\ntest("dropped", f);\nit("also dropped", f);`;
	const head = `test("kept", f);\ntest("brand new", f);`;
	assert.deepEqual(diffRemovedTests("engine/deals.test.ts", base, head), [
		{ file: "engine/deals.test.ts", name: "dropped" },
		{ file: "engine/deals.test.ts", name: "also dropped" },
	]);
	assert.deepEqual(diffRemovedTests("engine/deals.test.ts", base, base), []);
});

test("collectMutableLines keeps mutable added lines with their head line numbers", () => {
	const diff = [
		"diff --git a/engine/deals.ts b/engine/deals.ts",
		"--- a/engine/deals.ts",
		"+++ b/engine/deals.ts",
		"@@ -3,0 +4,3 @@ function open() {",
		"+\tif (deal.closed) {",
		"+\t\tconsole.log(deal);",
		"+\t\treturn false;",
		"@@ -20 +23,2 @@",
		"-\treturn 1;",
		"+\treturn total;",
		"+\treturn undefined;",
		"\\ No newline at end of file",
		"diff --git a/engine/deals.test.ts b/engine/deals.test.ts",
		"+++ b/engine/deals.test.ts",
		"@@ -1,0 +2 @@",
		"+\treturn true;",
		"diff --git a/docs/notes.ts b/docs/notes.ts",
		"+++ b/docs/notes.ts",
		"@@ -1,0 +1 @@",
		"+return true;",
		"diff --git a/engine/old.ts b/engine/old.ts",
		"+++ /dev/null",
		"@@ -1 +0,0 @@",
		"-return true;",
	].join("\n");
	assert.deepEqual(collectMutableLines(diff), [
		{ file: "engine/deals.ts", line: 4 },
		{ file: "engine/deals.ts", line: 6 },
		{ file: "engine/deals.ts", line: 23 },
	]);
});

test("sampleLines caps the sample and spreads it across files", () => {
	const lines = [
		...[1, 2, 3, 4].map((line) => ({ file: "engine/a.ts", line })),
		...[5, 6].map((line) => ({ file: "engine/b.ts", line })),
		{ file: "shared/c.ts", line: 7 },
	];
	const sample = sampleLines(lines, 5);
	assert.deepEqual(sample, [
		{ file: "engine/a.ts", line: 1 },
		{ file: "engine/b.ts", line: 5 },
		{ file: "shared/c.ts", line: 7 },
		{ file: "engine/a.ts", line: 2 },
		{ file: "engine/b.ts", line: 6 },
	]);
	assert.deepEqual(sampleLines(lines, 5), sample);
	assert.equal(sampleLines(lines, 2).length, 2);
});

test("parseMutationOutput reads mutate.ts results and ignores other lines", () => {
	const stdout = [
		'{"line":"engine/a.ts:4","id":"engine/a.ts:negate:abc","result":"killed"}',
		"not json",
		'{"line":"engine/a.ts:9","id":"engine/a.ts:return:def","result":"survived"}',
		'{"line":"engine/a.ts:9","result":"other"}',
	].join("\n");
	assert.deepEqual(parseMutationOutput(stdout), [
		{ location: "engine/a.ts:4", result: "killed" },
		{ location: "engine/a.ts:9", result: "survived" },
	]);
});

const empty: Report = {
	removedTests: { items: [], notes: [] },
	basePasses: {
		items: [],
		notes: ["No non-test source files changed; base-pass check skipped."],
	},
	mutations: { items: [], notes: [] },
};

test("formatSummary renders a clean run", () => {
	assert.equal(
		formatSummary(empty),
		[
			"## Advisory Test-Strength Summary",
			"",
			"This report is advisory only. It never fails the build.",
			"",
			"### Removed Named Tests",
			"",
			"None.",
			"",
			"### New/Changed Tests Passing on Base",
			"",
			"None.",
			"",
			"_No non-test source files changed; base-pass check skipped._",
			"",
			"### Mutation Sample Results",
			"",
			"No changed lines were sampled.",
			"",
		].join("\n"),
	);
});

test("formatSummary lists findings and counts", () => {
	const summary = formatSummary({
		removedTests: {
			items: [{ file: "engine/a.test.ts", name: "keeps order" }],
			notes: [],
		},
		basePasses: { items: ["engine/b.test.ts"], notes: [] },
		mutations: {
			items: [
				{ location: "engine/a.ts:4", result: "killed" },
				{ location: "engine/a.ts:9", result: "survived" },
			],
			notes: ["Section failed: boom"],
		},
	});
	assert.match(summary, /- `engine\/a\.test\.ts`: "keeps order"/u);
	assert.match(summary, /- `engine\/b\.test\.ts` passes against base code\./u);
	assert.match(summary, /1 killed, 1 survived of 2 sampled\./u);
	assert.match(summary, /- Survived: `engine\/a\.ts:9`/u);
	assert.match(summary, /_Section failed: boom_/u);
});
