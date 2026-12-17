import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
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
		"test/home-sections-browser.browser.ts",
		"test/inbox-freshness-feedback-browser.browser.ts",
		"test/app-shell-navigation.browser.ts",
	])
		assert.ok(selection.browser.includes(file), file);
	assert.ok(!selection.browser.includes("test/leads-final-browser.browser.ts"));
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
			"calendar-rail-fit-browser.browser.ts",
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
		[
			"app/invoices.html",
			"invoices",
			"invoice-tracker-browser.browser.ts",
			"invoices-spatial.e2e.ts",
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

test("Doc selects both chat suites and schedules each exactly once", () => {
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
});

test("Settings sources select its browser checks and regressions", () => {
	for (const path of [
		"app/settings.html",
		"app/css/settings.css",
		"app/css/date-reminder-settings.css",
		"app/src/ui/commission-split-model.ts",
		"app/src/ui/commission-split-settings.tsx",
		"app/src/ui/date-reminder-settings.tsx",
		"app/src/ui/doc-preference-settings.tsx",
		"app/src/ui/settings-save.ts",
	]) {
		const selected = selectTests({
			event: "pull_request",
			changes: [edit(path)],
		});
		assert.equal(selected.screen, "settings", path);
		for (const file of [
			"app-shell-navigation.browser.ts",
			"commission-splits.browser.ts",
			"date-reminder-settings.browser.ts",
			"doc-chat-review-decisions.browser.ts",
			"doc-settings.browser.ts",
			"own-claude.browser.ts",
			"partner-sign-in.browser.ts",
			"settings-navigation.browser.ts",
			"source-health.browser.ts",
		])
			assert.ok(selected.browser.includes(`test/${file}`), file);
		assert.ok(
			!selected.browser.includes("test/home-draft-steering.browser.ts"),
		);
		assert.deepEqual(selected.regressions, [
			"tests/regressions/qa-001-account-menu.e2e.ts",
			"tests/regressions/settings-spatial.e2e.ts",
			"tests/regressions/spatial-navigation.e2e.ts",
			"tests/regressions/spatial-surfaces.e2e.ts",
		]);
	}
});

test("Invoice tracker changes select live refresh and Today checks", () => {
	const selected = selectTests({
		event: "pull_request",
		changes: [edit("app/js/invoice-tracker.js")],
	});
	assert.equal(selected.screen, "invoices");
	for (const file of [
		"test/live-page-refresh.browser.ts",
		"test/today-every-page.browser.ts",
	])
		assert.ok(selected.browser.includes(file), file);
});

test("every top-level App entry has an explicit browser selection decision", () => {
	const focused = { "invoices.html": "invoices", "settings.html": "settings" };
	// These entries cover shared page boot, cross-screen checks, or flows in the full journey lane.
	const full = [
		"action-link.html",
		"business.html",
		"calendar.html",
		"calls.html",
		"charts.html",
		"claude-consent.html",
		"claude-review.html",
		"client-website-moved.html",
		"conversations.html",
		"doc-chats.html",
		"inbox.html",
		"index.html",
		"knowledge.html",
		"lead-profile.html",
		"leads.html",
		"lease-anniversaries.html",
		"marketing.html",
		"monday-review.html",
		"phone-capture-retired.html",
		"pipeline.html",
		"relationships.html",
		"review-workflows-moved.html",
		"search.html",
		"status.html",
		"territory-radar.html",
		"workspace.html",
	];
	const entries = globSync("app/*.html").sort();
	assert.deepEqual(
		entries,
		[...Object.keys(focused), ...full].map((file) => `app/${file}`).sort(),
	);
	for (const path of entries) {
		const selected = selectTests({
			event: "pull_request",
			changes: [edit(path)],
		});
		assert.equal(selected.screen, focused[path.split("/").at(-1)], path);
	}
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
		"app/js/notifications.js",
		"app/js/invoice-tracker-model.js",
		"app/css/knowledge.css",
		"app/css/clients-directory.css",
		"app/src/ui/doc-link-settings.tsx",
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

test("merge group and main push retain full coverage for applicable jobs", () => {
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

test("pull requests and merge groups run jobs for changed paths", () => {
	const cases = [
		[[], false, false],
		[["AGENTS.md", "CLAUDE.md", "README.md", "docs/system.md"], false, false],
		[["engine/deal/price.ts"], false, true],
		[["schema/next.sql"], false, true],
		[["studio/mail/README.md"], false, true],
		[["scripts/ci-test-shards.mjs"], false, true],
		[["app/settings.html", "docs/system.md"], true, false],
		[
			["app/settings.html", "schema/next.sql", "studio/mail/README.md"],
			true,
			true,
		],
		[["shared/types.ts"], true, true],
		[["package.json"], true, true],
		[["package-lock.json"], true, true],
		[[".github/workflows/check.yml"], true, true],
		[[".node-version"], true, true],
		[null, true, true],
	];
	for (const [paths, app, engine] of cases) {
		const changes = paths?.map(edit) ?? null;
		for (const event of ["pull_request", "merge_group"]) {
			assert.equal(runApp(event, changes), app, `${event}: ${paths}`);
			assert.equal(runEngine(event, changes), engine, `${event}: ${paths}`);
		}
		assert.equal(runApp("push", changes), true);
		assert.equal(runEngine("push", changes), true);
	}
});

for (const event of ["pull_request", "merge_group"]) {
	test(`App Worker changes run both suites on ${event}`, () => {
		for (const path of [
			"app/src/worker.js",
			"app/js/boot-mode.js",
			"app/js/business-date.js",
			"app/js/calendar-model.js",
			"app/js/change-receipts.mjs",
			"app/js/client.js",
			"app/js/deal-review-model.js",
			"app/js/local-deals-model.js",
			"app/js/navigation.js",
			"app/js/pipeline-model.js",
			"app/js/read-budget.mjs",
			"app/js/routes.js",
			"app/js/today-moves.mjs",
			"app/js/touch-layout.js",
			"app/js/visual-system.js",
			"app/src/engine-wire.ts",
			"app/src/own-claude.ts",
			"app/src/portal/documents.ts",
			"app/src/portal/home.ts",
			"app/src/portal/messages.ts",
			"app/src/portal/properties.ts",
			"app/src/portal/shell.ts",
			"app/src/portal/tours.ts",
			"app/src/portal/website.ts",
			"app/src/share-host.js",
			"app/src/ui/failure-report.ts",
		]) {
			const changes = [edit(path)];
			assert.equal(runApp(event, changes), true, path);
			assert.equal(runEngine(event, changes), true, path);
		}
	});
}
