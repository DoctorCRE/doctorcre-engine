import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import audit from "../.perf-audit.json" with { type: "json" };
import {
	changedFiles,
	regressionFiles,
	runApp,
	runEngine,
	selectTests as select,
} from "./ci-test-selection.mjs";
import { browserFiles, engineFiles, matrices } from "./ci-test-shards.mjs";

const selectTests = (options) =>
	select({
		engine: engineFiles(),
		browser: browserFiles(),
		...options,
	});

const edit = (path) => ({ status: "M", path });

test("Home pulls only its browser cases, regressions and shared smoke", () => {
	const selection = selectTests({
		event: "pull_request",
		changes: [
			edit("app/css/home-dashboard.css"),
			edit("app/src/ui/home/today-panel.ts"),
		],
	});
	assert.equal(selection.screen, "home");
	for (const file of [
		"test/home-sections-browser.test.mjs",
		"test/inbox-freshness-feedback-browser.test.mjs",
		"test/app-shell-navigation.browser.ts",
	])
		assert.ok(selection.browser.includes(file), file);
	assert.ok(!selection.browser.includes("test/leads-final-browser.test.mjs"));
	assert.ok(
		selection.regressions.includes(
			"tests/regressions/qa-002-light-titles.e2e.ts",
		),
	);
	assert.ok(
		!selection.regressions.includes(
			"tests/regressions/calendar-spatial.e2e.ts",
		),
	);

	const { browser } = matrices(selection);
	assert.ok(
		browser.every(({ lane }) => lane === "shard" || lane === "regressions"),
	);
	const regressionJobs = browser.filter(({ lane }) => lane === "regressions");
	assert.deepEqual(
		[...new Set(regressionJobs.map(({ target }) => target))],
		["app-desktop-dark", "app-phone-light"],
	);
	for (const target of new Set(regressionJobs.map((job) => job.target))) {
		assert.deepEqual(
			regressionJobs
				.filter((job) => job.target === target)
				.flatMap(({ files }) => files)
				.sort(),
			selection.regressions,
		);
	}
});

test("single-screen paths select the owning specs for each supported screen", () => {
	for (const [path, screen, native, regression] of [
		[
			"app/js/pipeline.js",
			"deals",
			"deal-overview.browser.ts",
			"deal-documents-spatial.e2e.ts",
		],
		[
			"app/src/ui/client-portal/sharing.ts",
			"deals",
			"deal-client-portal.browser.ts",
			"deal-client-portal-spatial.e2e.ts",
		],
		[
			"app/css/leads.css",
			"leads",
			"leads-first-screen.browser.ts",
			"spatial-leads.e2e.ts",
		],
		[
			"app/css/vendors-overview.css",
			"vendors",
			"vendors-fit.browser.ts",
			"vendors-overview-spatial.e2e.ts",
		],
		[
			"app/css/calendar.css",
			"calendar",
			"calendar-rail-fit-browser.test.mjs",
			"calendar-spatial.e2e.ts",
		],
		[
			"app/js/relationship-network.js",
			"relationships",
			"relationships-first-screen.browser.ts",
			"relationships-spatial.e2e.ts",
		],
		[
			"app/src/ui/marketing-queue.tsx",
			"marketing",
			"marketing.browser.ts",
			"marketing-spatial.e2e.ts",
		],
	]) {
		const selected = selectTests({
			event: "pull_request",
			changes: [edit(path)],
		});
		assert.equal(selected.screen, screen, path);
		assert.ok(selected.browser.includes(`test/${native}`), native);
		assert.ok(
			selected.regressions.includes(`tests/regressions/${regression}`),
			regression,
		);
		const jobs = matrices(selected).browser.filter(
			({ lane }) => lane === "regressions",
		);
		assert.ok(
			jobs.every(
				({ wallMilliseconds }) =>
					wallMilliseconds <= audit.shards.maxBrowserWallMs,
			),
		);
		for (const target of new Set(jobs.map((job) => job.target))) {
			const files = jobs
				.filter((job) => job.target === target)
				.flatMap((job) => job.files);
			assert.deepEqual(files.sort(), selected.regressions);
		}
	}
});

test("Doc selects both chat suites and gives each its own native shard", () => {
	const selection = selectTests({
		event: "pull_request",
		changes: [
			edit("app/css/doc-chats.css"),
			edit("app/src/ui/doc-chat-composer.ts"),
		],
	});
	assert.equal(selection.screen, "doc");
	assert.ok(
		selection.regressions.includes(
			"tests/regressions/doc-chats-spatial.e2e.ts",
		),
	);
	const { browser } = matrices(selection);
	const shards = [
		"test/doc-chat.browser.ts",
		"test/doc-chat-review.browser.ts",
	].map((file) =>
		browser.filter(
			({ lane, files }) => lane === "shard" && files.includes(file),
		),
	);
	assert.deepEqual(
		shards.map(({ length }) => length),
		[1, 1],
	);
	assert.notEqual(shards[0][0].shard, shards[1][0].shard);
});

test("an Engine change alongside a single screen keeps all Engine tests and that screen's App checks", () => {
	const screen = edit("app/css/leads.css");
	const event = "pull_request";
	const changes = [screen, edit("engine/core.ts"), edit("docs/system.md")];
	const selected = selectTests({ event, changes });
	assert.deepEqual(selected, selectTests({ event, changes: [screen] }));
	assert.ok(
		selected.regressions.includes(
			"tests/regressions/lead-prospect-list.e2e.ts",
		),
	);
	assert.ok(
		selected.regressions.includes(
			"tests/regressions/lead-campaign-results.e2e.ts",
		),
	);
	assert.equal(runApp(event, changes), true);
	assert.equal(runEngine(event, changes), true);
});

test("shared, uncertain and mixed-scope PRs keep all browser and regression files", () => {
	const cases = [
		".github/workflows/check.yml",
		"app/css/tokens.css",
		"app/css/app-shell.css",
		"app/js/routes.js",
		"app/js/client.js",
		"app/js/leads-client.js",
		"app/js/pipeline-model.js",
		"app/js/workspace-business.js",
		"app/css/workspace-business.css",
		"app/src/ui/home/routes.tsx",
		"app/src/ui/home/fixture.tsx",
		"app/tests/fixtures/inbox.spec.mjs",
		"app/css/unknown.css",
		"engine/deal/price.ts",
	].map((path) => [edit(path)]);
	for (const path of [
		"app/css/leads.css",
		"shared/types.ts",
		"app/src/ui/unknown.ts",
		"scripts/ci-test-shards.mjs",
	]) {
		cases.push([edit("app/css/home-dashboard.css"), edit(path)]);
	}
	cases.push([
		edit("app/css/home-dashboard.css"),
		{ status: "D", path: "engine/deleted.ts" },
	]);
	for (const changes of cases) {
		const path = changes.map((change) => change.path).join(", ");
		const selected = selectTests({ event: "pull_request", changes });
		assert.equal(selected.screen, undefined, path);
		assert.deepEqual(selected.browser, browserFiles(), path);
		assert.deepEqual(selected.regressions, regressionFiles(), path);
		assert.deepEqual(
			selected.targets,
			["app-desktop-dark", "app-phone-light"],
			path,
		);
	}
});

test("merge group and main push keep the full matrix for any diff", () => {
	for (const event of ["merge_group", "push"]) {
		for (const changes of [
			[edit("app/css/home-dashboard.css")],
			[edit("README.md")],
			[],
			null,
		]) {
			const selected = selectTests({ event, changes });
			assert.deepEqual(selected.targets, [
				"app-desktop-dark",
				"app-desktop-light",
				"app-phone-dark",
				"app-phone-light",
			]);
			assert.deepEqual(selected.engine, engineFiles());
			assert.deepEqual(selected.browser, browserFiles());
			assert.deepEqual(selected.regressions, regressionFiles());
			assert.equal(runApp(event, changes), true);
			assert.equal(runEngine(event, changes), true);
			assert.deepEqual(matrices(selected), matrices());
		}
	}
});

test("reads committed CI changes and includes uncommitted files only for local checks", () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "ci-selection-git-"));
	const git = (...args) =>
		execFileSync(
			"git",
			[
				"-c",
				"user.name=Fixture",
				"-c",
				"user.email=fixture@example.invalid",
				"-c",
				"commit.gpgsign=false",
				...args,
			],
			{ cwd: directory.path, encoding: "utf8" },
		);
	git("init", "-q", "--template=");
	const put = (file, value) => writeFileSync(join(directory.path, file), value);
	put("tracked", "original");
	git("add", ".");
	git("commit", "-qm", "Synthetic baseline");
	const base = git("rev-parse", "HEAD").trim();
	put("committed", "committed");
	git("add", "committed");
	git("commit", "-qm", "Synthetic change");
	put("tracked", "edited");
	put("new file", "new");
	assert.deepEqual(changedFiles(base, directory.path), [
		{ status: "A", path: "committed" },
	]);
	assert.deepEqual(changedFiles(base, directory.path, { worktree: true }), [
		{ status: "A", path: "committed" },
		{ status: "M", path: "tracked" },
		{ status: "A", path: "new file" },
	]);
	assert.equal(changedFiles("0".repeat(40), directory.path), null);
});

test("selects App jobs by event and changed path", () => {
	const changes = [
		"AGENTS.md",
		"CLAUDE.md",
		"README.md",
		"docs/screens/home.md",
	].map(edit);
	assert.equal(runApp("pull_request", changes), false);
	assert.equal(runApp("pull_request", [edit("engine/deal/price.ts")]), false);
	assert.equal(runApp("pull_request", [edit("app/test/list.test.mjs")]), true);
	assert.equal(runApp("pull_request", [edit("schema/next.sql")]), true);
	assert.equal(runApp("merge_group", [edit("engine/deal/price.ts")]), true);
	assert.equal(runApp("push", [edit("engine/deal/price.ts")]), true);
	assert.equal(runApp("pull_request", null), true);
});

test("skips Engine jobs on pull requests limited to App and documentation", () => {
	const changes = [
		"app/src/ui/deal.tsx",
		"docs/system.md",
		"README.md",
		"AGENTS.md",
		"CLAUDE.md",
	].map(edit);
	assert.equal(runEngine("pull_request", changes), false);
	assert.equal(runEngine("merge_group", changes), true);
	assert.equal(runEngine("push", changes), true);
	assert.equal(runEngine("pull_request", null), true);
});

test("keeps Engine jobs when any pull request path is outside App and documentation", () => {
	for (const path of [
		"shared/types.ts",
		"schema/next.sql",
		"engine/deal/price.ts",
		"studio/mail/README.md",
		"scripts/ci-test-shards.mjs",
		"package.json",
		"package-lock.json",
		".github/workflows/check.yml",
		".node-version",
	]) {
		assert.equal(
			runEngine("pull_request", [edit("app/README.md"), edit(path)]),
			true,
			path,
		);
	}
});
