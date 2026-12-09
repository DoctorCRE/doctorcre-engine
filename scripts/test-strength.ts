import { execFileSync, spawnSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

type RemovedTest = { file: string; name: string };
type MutableLine = { file: string; line: number };
type MutationOutcome = { location: string; result: "killed" | "survived" };
type Section<T> = { items: T[]; notes: string[] };
export type Report = {
	removedTests: Section<RemovedTest>;
	basePasses: Section<string>;
	mutations: Section<MutationOutcome>;
};
type ChangedFile = { status: string; file: string };
type Options = {
	base: string;
	head: string;
	maxMutations: number;
	skipBaseRun: boolean;
	skipMutations: boolean;
	summaryFile: string | undefined;
};

const testFile = /\.(?:test\.(?:ts|mts|mjs|js)|spec\.(?:ts|js))$/u;
const baseRunnable =
	/^(?:engine\/.+\.test\.ts|scripts\/.+\.test\.(?:ts|mjs))$/u;
const codeFile = /\.(?:ts|tsx|mts|mjs|js)$/u;
const testName =
	/(?<![\w.$])(?:test|it|describe)(?:\.\w+)?\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/gu;
const maxBaseFiles = 10;
const excludedParts = [
	"",
	".",
	"..",
	"test",
	"tests",
	"fixtures",
	"vendor",
	"generated",
	"node_modules",
	"dist",
];

export function extractTestNames(source: string): string[] {
	return [...new Set(Array.from(source.matchAll(testName), (m) => m[2] ?? ""))];
}

export function diffRemovedTests(
	file: string,
	base: string,
	head: string,
): RemovedTest[] {
	const kept = new Set(extractTestNames(head));
	return extractTestNames(base)
		.filter((name) => !kept.has(name))
		.map((name) => ({ file, name }));
}

// Mirrors sourceFile() and mutation() in scripts/mutate.ts, which runs on import.
function mutableFile(file: string): boolean {
	return (
		/^(?:engine|shared|app\/(?:js|src|scripts|tours|public-shell))\//u.test(
			file,
		) &&
		!file.split("/").some((part) => excludedParts.includes(part)) &&
		file !== "app/public-shell/sw.js" &&
		!/\.(?:d|test|spec|generated|browser)\.[^.]+$/u.test(file)
	);
}

function mutableStatement(statement: string): boolean {
	return (
		/^if \((.+)\) \{$/u.test(statement) ||
		(/^return .+;$/u.test(statement) && statement !== "return undefined;")
	);
}

export function collectMutableLines(diff: string): MutableLine[] {
	const lines: MutableLine[] = [];
	let file = "";
	let next = 0;
	for (const text of diff.split("\n")) {
		const hunk = /^@@ -\S+ \+(\d+)/u.exec(text);
		if (text.startsWith("+++ ")) file = text.replace(/^\+\+\+ (?:b\/)?/u, "");
		else if (hunk) next = Number(hunk[1]);
		else if (text.startsWith("+")) {
			if (mutableFile(file) && mutableStatement(text.slice(1).trim()))
				lines.push({ file, line: next });
			next += 1;
		}
	}
	return lines;
}

export function sampleLines(lines: MutableLine[], max: number): MutableLine[] {
	const byFile = Map.groupBy(lines, (line) => line.file);
	const queues = [...byFile.values()];
	const sample: MutableLine[] = [];
	for (
		let round = 0;
		sample.length < max && sample.length < lines.length;
		round++
	)
		for (const queue of queues) {
			const line = queue[round];
			if (line && sample.length < max) sample.push(line);
		}
	return sample;
}

export function parseMutationOutput(stdout: string): MutationOutcome[] {
	return stdout
		.split("\n")
		.filter((text) => text.startsWith("{"))
		.flatMap((text) => {
			const { line, result } = JSON.parse(text);
			return typeof line === "string" &&
				(result === "killed" || result === "survived")
				? [{ location: line, result }]
				: [];
		});
}

function renderSection<T>(
	title: string,
	section: Section<T>,
	body: (items: T[]) => string[],
): string[] {
	return [
		`### ${title}`,
		"",
		...body(section.items),
		"",
		...section.notes.flatMap((note) => [`_${note}_`, ""]),
	];
}

function listOrNone<T>(render: (item: T) => string) {
	return (items: T[]) => (items.length ? items.map(render) : ["None."]);
}

function mutationLines(items: MutationOutcome[]): string[] {
	if (!items.length) return ["No mutation results."];
	const survived = items.filter((item) => item.result === "survived");
	return [
		`${items.length - survived.length} killed, ${survived.length} survived of ${items.length} sampled.`,
		...survived.map((item) => `- Survived: \`${item.location}\``),
	];
}

export function formatSummary(report: Report): string {
	return [
		"## Advisory Test-Strength Summary",
		"",
		"This report is advisory only. It never fails the build.",
		"",
		...renderSection(
			"Removed Named Tests",
			report.removedTests,
			listOrNone((item) => `- \`${item.file}\`: "${item.name}"`),
		),
		...renderSection(
			"New/Changed Tests Passing on Base",
			report.basePasses,
			listOrNone((file) => `- \`${file}\` passes against base code.`),
		),
		...renderSection(
			"Mutation Sample Results",
			report.mutations,
			mutationLines,
		),
	].join("\n");
}

function git(...args: string[]): string {
	return execFileSync("git", args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
}

function changedFiles(base: string, head: string): ChangedFile[] {
	return git("diff", "--name-status", "--no-renames", base, head)
		.split("\n")
		.filter(Boolean)
		.map((text) => {
			const [status = "", file = ""] = text.split("\t");
			return { status, file };
		});
}

function showFile(ref: string, file: string): string {
	return git("show", `${ref}:${file}`);
}

function findRemovedTests(options: Options, changed: ChangedFile[]) {
	return changed
		.filter(({ status, file }) => status !== "A" && testFile.test(file))
		.flatMap(({ status, file }) =>
			diffRemovedTests(
				file,
				showFile(options.base, file),
				status === "D" ? "" : showFile(options.head, file),
			),
		);
}

function passesOnBase(root: string, options: Options, file: string): boolean {
	const target = join(root, file);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, showFile(options.head, file));
	return (
		spawnSync(process.execPath, ["--test", file], {
			cwd: root,
			stdio: "ignore",
			timeout: 60_000,
		}).status === 0
	);
}

function checkTestsOnBase(
	options: Options,
	changed: ChangedFile[],
): Section<string> {
	const tests = changed
		.filter(({ status, file }) => status !== "D" && baseRunnable.test(file))
		.map(({ file }) => file)
		.slice(0, maxBaseFiles);
	const sourceChanged = changed.some(
		({ file }) => codeFile.test(file) && !testFile.test(file),
	);
	if (!tests.length) return { items: [], notes: ["No new or changed tests."] };
	if (!sourceChanged)
		return {
			items: [],
			notes: ["No non-test source files changed; base-pass check skipped."],
		};
	const root = mkdtempSync(join(tmpdir(), "test-strength-"));
	git("worktree", "add", "--detach", root, options.base);
	try {
		symlinkSync(resolve("node_modules"), join(root, "node_modules"));
		return {
			items: tests.filter((file) => passesOnBase(root, options, file)),
			notes: [],
		};
	} finally {
		git("worktree", "remove", "--force", root);
	}
}

function runMutationSample(options: Options): Section<MutationOutcome> {
	const lines = sampleLines(
		collectMutableLines(git("diff", "-U0", `${options.base}..${options.head}`)),
		options.maxMutations,
	);
	if (!lines.length)
		return { items: [], notes: ["No mutable changed lines to sample."] };
	const run = spawnSync(process.execPath, ["scripts/mutate.ts"], {
		input: lines.map(({ file, line }) => `${file}:${line}\n`).join(""),
		encoding: "utf8",
		timeout: 180_000,
		maxBuffer: 16 * 1024 * 1024,
	});
	const items = parseMutationOutput(run.stdout ?? "");
	if (run.status !== 0)
		return {
			items,
			notes: [
				`mutate.ts stopped (${run.status ?? run.signal}): ${firstLine(run.stderr ?? "")}`,
			],
		};
	const missing = lines.length - items.length;
	return {
		items,
		notes: missing
			? [`${missing} of ${lines.length} sampled lines had no matching tests.`]
			: [],
	};
}

function firstLine(text: string): string {
	return text.trim().split("\n")[0] ?? "";
}

function guarded<T>(run: () => Section<T>): Section<T> {
	try {
		return run();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { items: [], notes: [`Section failed: ${firstLine(message)}`] };
	}
}

function skipped<T>(flag: string): Section<T> {
	return { items: [], notes: [`Skipped by ${flag}.`] };
}

function readOptions(): Options {
	const { values } = parseArgs({
		options: {
			base: { type: "string", default: process.env.BASE_SHA || "origin/main" },
			head: { type: "string", default: process.env.HEAD_SHA || "HEAD" },
			"max-mutations": { type: "string", default: "5" },
			"skip-base-run": { type: "boolean", default: false },
			"skip-mutations": { type: "boolean", default: false },
			"summary-file": { type: "string" },
		},
	});
	return {
		base: values.base,
		head: values.head,
		maxMutations: Number(values["max-mutations"]) || 5,
		skipBaseRun: values["skip-base-run"],
		skipMutations: values["skip-mutations"],
		summaryFile: values["summary-file"] || process.env.GITHUB_STEP_SUMMARY,
	};
}

function buildReport(options: Options): Report {
	const changed = changedFiles(options.base, options.head);
	return {
		removedTests: guarded(() => ({
			items: findRemovedTests(options, changed),
			notes: [],
		})),
		basePasses: options.skipBaseRun
			? skipped("--skip-base-run")
			: guarded(() => checkTestsOnBase(options, changed)),
		mutations: options.skipMutations
			? skipped("--skip-mutations")
			: guarded(() => runMutationSample(options)),
	};
}

if (import.meta.main) {
	try {
		const options = readOptions();
		const summary = formatSummary(buildReport(options));
		console.log(summary);
		if (options.summaryFile)
			appendFileSync(options.summaryFile, `${summary}\n`);
	} catch (error) {
		console.warn("Advisory test-strength report failed:", error);
	}
	process.exitCode = 0;
}
