import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

export const TLA2TOOLS_URL =
	"https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar";
export const TLA2TOOLS_SHA256 =
	"936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

export type FormalModel = {
	name: string;
	dir: string;
	spec: string;
	configs: string[];
	skill: string;
};

type Drift = {
	status: "synced" | "drifted" | "unknown";
	changedFiles: string[];
	note?: string;
};

type ModelReport = {
	model: FormalModel;
	drift: Drift;
	results: { config: string; passed: boolean }[];
};

const skillsDir = (repoRoot: string) =>
	path.join(repoRoot, ".claude", "skills");

function filesEndingIn(dir: string, extension: string): string[] {
	return readdirSync(dir)
		.filter((file) => file.endsWith(extension))
		.sort();
}

function readModel(dir: string): FormalModel {
	const name = path.basename(dir);
	const specs = filesEndingIn(dir, ".tla");
	const configs = filesEndingIn(dir, ".cfg");
	const skill = path.join(dir, "SKILL.md");
	const [spec] = specs;
	if (specs.length !== 1 || spec === undefined)
		throw new Error(`${name} needs exactly one .tla file`);
	if (configs.length === 0) throw new Error(`${name} needs a .cfg file`);
	if (!existsSync(skill)) throw new Error(`${name} needs a SKILL.md`);
	return { name, dir, spec, configs, skill };
}

export function discoverFormalModels(repoRoot: string): FormalModel[] {
	const root = skillsDir(path.resolve(repoRoot));
	return readdirSync(root, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && entry.name.startsWith("formal-"))
		.map((entry) => entry.name)
		.sort()
		.map((name) => readModel(path.join(root, name)));
}

const syncLine = /Code synced at `([0-9a-f]{40})`/;
const repoLink = /\]\(\.\.\/\.\.\/\.\.\/([^)\s#]+)/g;
const quotedPath = /`((?:engine|scripts|schema|studio|shared)\/[^`\s]+)`/g;

function repoRelative(file: string): string | null {
	const normal = path.posix.normalize(file);
	return normal.startsWith("../") || path.posix.isAbsolute(normal)
		? null
		: normal;
}

export function parseSkillSyncMetadata(markdown: string): {
	syncedAt: string | null;
	linkedFiles: string[];
} {
	const found = [
		...markdown.matchAll(repoLink),
		...markdown.matchAll(quotedPath),
	].flatMap((match) => repoRelative(match[1] ?? "") ?? []);
	return {
		syncedAt: syncLine.exec(markdown)?.[1] ?? null,
		linkedFiles: [...new Set(found)].sort(),
	};
}

export function verifyFileSha256(
	filePath: string,
	expectedHex: string,
): boolean {
	const actual = createHash("sha256")
		.update(readFileSync(filePath))
		.digest("hex");
	return actual === expectedHex.toLowerCase();
}

function git(repoRoot: string, args: string[]) {
	return spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

const unknown = (note: string): Drift => ({
	status: "unknown",
	changedFiles: [],
	note,
});

export function checkModelDrift(
	repoRoot: string,
	syncedAt: string | null,
	linkedFiles: string[],
): Drift {
	if (syncedAt === null) return unknown("SKILL.md has no sync commit");
	if (linkedFiles.length === 0) return unknown("SKILL.md links no code files");
	const sha = syncedAt.slice(0, 12);
	if (git(repoRoot, ["cat-file", "-e", `${syncedAt}^{commit}`]).status !== 0)
		return unknown(`sync commit ${sha} is not in this clone`);
	const diff = git(repoRoot, [
		"diff",
		"--name-only",
		`${syncedAt}..HEAD`,
		"--",
		...linkedFiles,
	]);
	if (diff.status !== 0) return unknown(`git diff since ${sha} failed`);
	const changedFiles = diff.stdout.split("\n").filter(Boolean).sort();
	return changedFiles.length === 0
		? { status: "synced", changedFiles }
		: { status: "drifted", changedFiles };
}

function modelDrift(repoRoot: string, model: FormalModel): Drift {
	const { syncedAt, linkedFiles } = parseSkillSyncMetadata(
		readFileSync(model.skill, "utf8"),
	);
	return checkModelDrift(repoRoot, syncedAt, linkedFiles);
}

async function downloadJar(jar: string): Promise<void> {
	mkdirSync(path.dirname(jar), { recursive: true });
	const response = await fetch(TLA2TOOLS_URL, {
		signal: AbortSignal.timeout(120_000),
	});
	if (!response.ok)
		throw new Error(`download failed with HTTP ${response.status}`);
	const partial = `${jar}.${process.pid}.download`;
	writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
	if (!verifyFileSha256(partial, TLA2TOOLS_SHA256)) {
		unlinkSync(partial);
		throw new Error("downloaded tla2tools.jar has the wrong SHA-256");
	}
	renameSync(partial, jar);
}

function jarProblem(jar: string): string | null {
	if (!existsSync(jar)) return `missing ${jar}; pass --download or --jar`;
	return verifyFileSha256(jar, TLA2TOOLS_SHA256)
		? null
		: `${jar} does not match SHA-256 ${TLA2TOOLS_SHA256}`;
}

function runTlc(jar: string, model: FormalModel, config: string): boolean {
	const scratch = mkdtempSync(path.join(tmpdir(), "formal-check-"));
	try {
		const java = process.env.JAVA || "java";
		const args = [
			`-Djava.io.tmpdir=${scratch}`,
			"-XX:+UseParallelGC",
			"-jar",
			jar,
			"-workers",
			"1",
			"-metadir",
			path.join(scratch, path.basename(config, ".cfg")),
			"-config",
			config,
			model.spec,
		];
		const result = spawnSync(java, args, { cwd: model.dir, stdio: "inherit" });
		return result.status === 0;
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

function checkModel(
	repoRoot: string,
	model: FormalModel,
	jar: string | null,
): ModelReport {
	const results = jar
		? model.configs.map((config) => {
				console.log(`\n== ${model.name} ${config}`);
				const passed = runTlc(jar, model, config);
				console.log(`${passed ? "PASS" : "FAIL"} ${model.name} ${config}`);
				return { config, passed };
			})
		: [];
	return { model, drift: modelDrift(repoRoot, model), results };
}

function driftText(drift: Drift): string {
	if (drift.status === "drifted")
		return `drifted: ${drift.changedFiles.join(", ")}`;
	return drift.note ? `${drift.status} (${drift.note})` : drift.status;
}

function warnDrift(report: ModelReport): void {
	if (report.drift.status === "synced") return;
	const message = `${report.model.name} model may be out of date: ${driftText(report.drift)}`;
	console.log(
		process.env.GITHUB_ACTIONS === "true"
			? `::warning::${message}`
			: `warning: ${message}`,
	);
}

function tlcText(report: ModelReport): string {
	if (report.results.length === 0) return "not run";
	return report.results
		.map(({ config, passed }) => `${passed ? "✅" : "❌"} ${config}`)
		.join("<br>");
}

function summaryTable(reports: ModelReport[]): string {
	const rows = reports.map(
		(report) =>
			`| ${report.model.name} | ${tlcText(report)} | ${driftText(report.drift)} |`,
	);
	return [
		"## Formal models",
		"",
		"| Model | TLC | Code drift |",
		"| --- | --- | --- |",
		...rows,
		"",
	].join("\n");
}

function readOptions() {
	const { values } = parseArgs({
		options: {
			jar: { type: "string" },
			download: { type: "boolean", default: false },
			"drift-only": { type: "boolean", default: false },
			dir: { type: "string" },
		},
	});
	const repoRoot = path.resolve(values.dir ?? process.cwd());
	const jar = path.resolve(
		values.jar ??
			(process.env.TLA2TOOLS_JAR ||
				path.join(repoRoot, "out", "tla2tools-1.7.4.jar")),
	);
	return {
		repoRoot,
		jar,
		download: values.download,
		driftOnly: values["drift-only"],
	};
}

async function prepareJar(jar: string, download: boolean): Promise<void> {
	if (download && !existsSync(jar)) await downloadJar(jar);
	const problem = jarProblem(jar);
	if (problem) throw new Error(problem);
}

async function main(): Promise<number> {
	const options = readOptions();
	if (!options.driftOnly) await prepareJar(options.jar, options.download);
	const jar = options.driftOnly ? null : options.jar;
	const reports = discoverFormalModels(options.repoRoot).map((model) =>
		checkModel(options.repoRoot, model, jar),
	);
	console.log(`\n${summaryTable(reports)}`);
	reports.forEach(warnDrift);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryTable(reports));
	const failed = reports.some((report) =>
		report.results.some((result) => !result.passed),
	);
	return failed ? 1 : 0;
}

if (import.meta.main) {
	try {
		process.exitCode = await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
