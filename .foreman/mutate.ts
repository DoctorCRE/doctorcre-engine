import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	globSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";

const stop = new AbortController();
let modified: { file: string; original: string } | undefined;

function restoreSource() {
	if (!modified) return;
	writeFileSync(modified.file, modified.original);
	modified = undefined;
}

function interrupt(exitCode: number) {
	if (stop.signal.aborted) return;
	try {
		restoreSource();
	} finally {
		process.exitCode = exitCode;
		stop.abort();
	}
}

process.on("SIGINT", () => interrupt(130));
process.on("SIGTERM", () => interrupt(143));

function mutation(statement: string) {
	const condition = /^if \((.+)\) \{$/u.exec(statement);
	if (condition)
		return { kind: "negate", replacement: `if (!(${condition[1]})) {` };
	if (/^return .+;$/u.test(statement) && statement !== "return undefined;")
		return { kind: "return", replacement: "return undefined;" };
}

function testsFor(file: string, tests: string[]) {
	return tests.filter((test) => {
		if (test === file.replace(/\.ts$/u, ".test.ts")) return true;
		const specifier = relative(dirname(test), file);
		const path = specifier.startsWith("../") ? specifier : `./${specifier}`;
		return readFileSync(test, "utf8").includes(`"${path}"`);
	});
}

function runTests(tests: string[]) {
	stop.signal.throwIfAborted();
	return new Promise<{ passed: boolean; output: string }>((resolve, reject) => {
		execFile(
			process.execPath,
			["--test", ...tests],
			{
				env: {
					...process.env,
					TEST_COPY_SNAPSHOT: process.env.TEST_COPY_SNAPSHOT ?? "engine_verify",
				},
				timeout: 60_000,
				signal: stop.signal,
			},
			(error, stdout, stderr) => {
				if (error && error.code !== 1) reject(error);
				else resolve({ passed: !error, output: stdout + stderr });
			},
		);
	});
}

try {
	const samples = readFileSync(0, "utf8").trim().split(/\r?\n/u);
	const tests = samples[0] ? globSync("src/**/*.test.ts") : [];
	const baselines = new Set<string>();
	for (const line of samples) {
		stop.signal.throwIfAborted();
		const [, file, number] =
			/^(src\/[\w./-]+\.ts):([1-9]\d*)$/u.exec(line) ?? [];
		if (
			!file ||
			!number ||
			file.split("/").includes("..") ||
			/\.(?:d|test|spec)\.ts$/u.test(file)
		)
			continue;
		if (!existsSync(file) || realpathSync(file) !== resolve(file)) continue;
		const original = readFileSync(file, "utf8");
		const lines = original.split("\n");
		const index = Number(number) - 1;
		const content = lines[index];
		const statement = content?.trim();
		if (!content || !statement) continue;
		const change = mutation(statement);
		if (!change) continue;
		const matching = testsFor(file, tests);
		if (!matching.length) continue;
		if (!baselines.has(file)) {
			const baseline = await runTests(matching);
			if (!baseline.passed)
				throw new Error(
					`Tests failed before mutating ${file}\n${baseline.output}`,
				);
			baselines.add(file);
		}
		lines[index] = content.replace(statement, change.replacement);
		let result: string;
		stop.signal.throwIfAborted();
		modified = { file, original };
		try {
			writeFileSync(file, lines.join("\n"));
			result = (await runTests(matching)).passed ? "survived" : "killed";
		} finally {
			restoreSource();
		}
		stop.signal.throwIfAborted();
		const digest = createHash("sha256")
			.update(statement)
			.digest("hex")
			.slice(0, 12);
		console.log(
			JSON.stringify({ line, id: `${file}:${change.kind}:${digest}`, result }),
		);
	}
} catch (error) {
	if (!stop.signal.aborted) {
		console.error(error);
		// Foreman treats an unexecutable mutation command as an infrastructure error.
		process.exitCode = 126;
	}
}
