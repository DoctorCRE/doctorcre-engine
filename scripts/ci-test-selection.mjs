import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { join } from "node:path";
import {
	regressionPattern,
	regressionTargets,
} from "../app/scripts/regression-settings.ts";

const screens = {
	home: {
		source:
			/^app\/(?:src\/ui\/home\/.+\.[jt]sx?$|js\/home-[^/]+\.js$|css\/home-[^/]+\.css$)/,
		browser:
			/^(?:home-|inbox-|email-source-disclosure-retention-|prove-(?:home-|inbox-|reply-)|reply-|task-completion-event-required-)/,
		regression: /^(?:qa-002-light-titles|spatial-journeys)\.e2e\.ts$/,
	},
	deals: {
		source:
			/^app\/(?:js\/pipeline(?:-[^/]+)?\.js$|css\/deal-[^/]+\.css$|src\/ui\/(?:deal-[^/]+\.[jt]sx?$|client-portal\/.+\.[jt]sx?$))/,
		browser:
			/^(?:deals?[-.]|dealroom-|local-deals-|pipeline-|portal-|tour[s.-]|timeline\.|prospects\.|card-(?:shape|quick-menu)|party-editor\.|prove-(?:deal-|checklist-))/,
		regression:
			/^(?:deal-.*-spatial|qa-003-deals-failure|qa-027-deal-owner-reload)\.e2e\.ts$/,
	},
	leads: {
		source:
			/^app\/(?:js\/leads-[^/]+\.js|css\/leads\.css|src\/ui\/lead-[^/]+\.[jt]sx?)$/,
		browser: /^(?:leads?-|opportunity-timing\.|quiet-lead-owner-pages-)/,
		regression:
			/^(?:lead-(?:prospect-list|campaign-results)|spatial-(?:leads|journeys)|qa-016-leads-sign-in|qa-021-singular-lead-count)\.e2e\.ts$/,
	},
	vendors: {
		source: /^app\/(?:css\/vendors-[^/]+\.css|src\/ui\/vendor-[^/]+\.[jt]sx?)$/,
		browser:
			/^(?:vendors?-|quiet-vendors-toggle\.|business-copy-link\.|prove-vendor-)/,
		regression:
			/^(?:vendors-.*-spatial|qa-013-vendor-title|qa-017-vendor-error-semantics)\.e2e\.ts$/,
	},
	calendar: {
		source:
			/^app\/(?:js\/calendar(?:-[^/]+)?\.js|css\/calendar(?:-[^/]+)?\.css|src\/ui\/calendar-[^/]+\.[jt]sx?)$/,
		browser:
			/^(?:calendar-|agenda-disabled-record-controls-|prove-agenda-disabled-record-controls\.)/,
		regression: /^calendar-spatial\.e2e\.ts$/,
	},
	doc: {
		source:
			/^app\/(?:css\/doc-chats\.css|src\/ui\/doc-chat(?:-[^/]+)?\.[jt]sx?)$/,
		browser: /^(?:doc-|answer-(?:blocks|source-safe-version)-)/,
		regression:
			/^(?:doc-chats-spatial|qa-009-conversation-idle|spatial-(?:density|parity|surfaces))\.e2e\.ts$/,
	},
	relationships: {
		source:
			/^app\/(?:js\/relationship-[^/]+\.js|css\/relationship-[^/]+\.css|src\/ui\/relationship-[^/]+\.[jt]sx?)$/,
		browser:
			/^(?:relationships?-|network-kind-focus-|prove-network-kind-focus\.|w14-relationship-)/,
		regression: /^relationships-spatial\.e2e\.ts$/,
	},
	marketing: {
		source:
			/^app\/(?:css\/marketing(?:-[^/]+)?\.css|src\/ui\/marketing(?:-[^/]+)?\.[jt]sx?)$/,
		browser: /^marketing[-.]/,
		regression: /^marketing-spatial\.e2e\.ts$/,
	},
	invoices: {
		source:
			/^app\/(?:invoices\.html|css\/invoice-tracker\.css|js\/invoice-tracker\.js)$/,
		browser:
			/^(?:invoices?[-.]|prove-invoice-|(?:live-page-refresh|today-every-page)\.browser\.ts$)/,
		regression:
			/^(?:invoices-spatial|spatial-(?:density|overflow|surfaces))\.e2e\.ts$/,
	},
	settings: {
		source:
			/^app\/(?:settings\.html|css\/(?:date-reminder-)?settings\.css|src\/ui\/(?:app-status|commission-split-(?:model|settings)|date-reminder-settings|doc-(?:preference|standing-job)-settings|phone-push(?:-model)?|settings-save|source-health)\.[jt]sx?)$/,
		browser:
			/^(?:settings-|commission-splits\.|date-reminder-settings\.|doc-settings\.|phone-push\.|prove-notification-device-delivery-unknown\.|source-health\.|(?:doc-chat-review-decisions|own-claude|partner-sign-in)\.browser\.ts$)/,
		regression:
			/^(?:qa-001-account-menu|settings-spatial|spatial-surfaces)\.e2e\.ts$/,
	},
};

const sharedSource =
	/(?:^|[/-])(?:adapter|core|fixtures?|helpers?|shared)(?:[./-]|$)|-client\./;
const crossScreenSource = new Set([
	"app/css/deal-items.css",
	"app/js/calendar-model.js",
	"app/js/leads-model.js",
	"app/js/pipeline-model.js",
	"app/js/relationship-network-model.js",
	"app/js/home-call-tasks.js",
	"app/js/workspace-business-model.js",
	"app/src/ui/deal-cutover.ts",
	"app/src/ui/deal-picker.tsx",
	"app/src/ui/home/dashboard-read.ts",
	"app/src/ui/home/email-quote.ts",
	"app/src/ui/home/email-thread.ts",
	"app/src/ui/home/inbox.tsx",
	"app/src/ui/home/reply-schedule-panel.tsx",
	"app/src/ui/home/routes.tsx",
	"app/src/ui/home/source-excerpt.ts",
	"app/src/ui/vendor-link.ts",
]);
const browserSmoke = "test/app-shell-navigation.browser.ts";
const regressionSmoke = "tests/regressions/spatial-navigation.e2e.ts";

export function changedFiles(
	base,
	root = process.cwd(),
	{ worktree = false } = {},
) {
	if (!/^[a-f0-9]{40}$/.test(base ?? "")) return null;
	const git = (...args) =>
		spawnSync("git", args, { cwd: root, encoding: "utf8" });
	const diff = git(
		"diff",
		"--no-renames",
		"--name-status",
		"-z",
		base,
		...(worktree ? [] : ["HEAD"]),
		"--",
	);
	if (diff.status !== 0) return null;
	const fields = diff.stdout.split("\0");
	fields.pop();
	if (fields.length % 2 !== 0) return null;
	const changes = [];
	for (let index = 0; index < fields.length; index += 2) {
		changes.push({ status: fields[index], path: fields[index + 1] });
	}
	if (worktree) {
		const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
		if (untracked.status !== 0) return null;
		for (const path of untracked.stdout.split("\0").filter(Boolean))
			changes.push({ status: "A", path });
	}
	return changes;
}

function isDocumentation(path) {
	return (
		["AGENTS.md", "CLAUDE.md", "README.md"].includes(path) ||
		path.startsWith("docs/")
	);
}

export function runApp(event, changes) {
	if (!usesChangeSelection(event) || !changes) return true;
	return changes.some(
		({ path }) =>
			!isDocumentation(path) &&
			!/^(?:engine|schema|scripts|studio)\//.test(path),
	);
}

// Engine's CARR-free parity and Own Claude tests import the App Worker.
const engineAppDependencies = new Set([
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
	"app/src/worker.js",
]);

export function runEngine(event, changes) {
	if (!usesChangeSelection(event) || !changes) return true;
	return changes.some(
		({ path }) =>
			engineAppDependencies.has(path) ||
			(!path.startsWith("app/") && !isDocumentation(path)),
	);
}

function usesChangeSelection(event) {
	return event === "pull_request" || event === "merge_group";
}

export const regressionFiles = (root = process.cwd()) =>
	globSync(regressionPattern, { cwd: join(root, "app") }).sort();

export function selectTests({
	event,
	changes,
	engine,
	browser,
	regressions = regressionFiles(),
}) {
	const targets =
		event === "pull_request"
			? ["app-desktop-dark", "app-phone-light"]
			: regressionTargets.map(({ name }) => name);
	const full = { engine, browser, regressions, targets };
	if (
		event !== "pull_request" ||
		!changes?.length ||
		changes.some(({ status }) => !["A", "M"].includes(status))
	)
		return full;

	const appChanges = changes.filter(
		({ path }) => !path.startsWith("engine/") && !isDocumentation(path),
	);
	if (
		!appChanges.length ||
		appChanges.some(
			({ path }) => sharedSource.test(path) || crossScreenSource.has(path),
		)
	)
		return full;

	for (const [screen, ownership] of Object.entries(screens)) {
		if (!appChanges.every(({ path }) => ownership.source.test(path))) continue;
		return {
			...full,
			screen,
			browser: browser.filter(
				(file) =>
					file === browserSmoke ||
					ownership.browser.test(file.split("/").at(-1)),
			),
			regressions: regressions.filter(
				(file) =>
					file === regressionSmoke ||
					ownership.regression.test(file.split("/").at(-1)),
			),
		};
	}
	return full;
}
