import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	globSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";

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
	const result = spawnSync(process.execPath, ["--test", ...tests], {
		encoding: "utf8",
		env: {
			...process.env,
			TEST_COPY_SNAPSHOT: process.env.TEST_COPY_SNAPSHOT ?? "engine_verify",
		},
		timeout: 60_000,
	});
	if (result.error) throw result.error;
	if (result.status !== 0 && result.status !== 1)
		throw new Error(`Test runner ended with ${result.signal ?? result.status}`);
	return result;
}

try {
	const samples = readFileSync(0, "utf8").trim().split(/\r?\n/u);
	const tests = samples[0] ? globSync("src/**/*.test.ts") : [];
	const baselines = new Set<string>();
	for (const line of samples) {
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
			const baseline = runTests(matching);
			if (baseline.status !== 0)
				throw new Error(
					`Tests failed before mutating ${file}\n${baseline.stdout}${baseline.stderr}`,
				);
			baselines.add(file);
		}
		lines[index] = content.replace(statement, change.replacement);
		let result: string;
		try {
			writeFileSync(file, lines.join("\n"));
			result = runTests(matching).status === 0 ? "survived" : "killed";
		} finally {
			writeFileSync(file, original);
		}
		const digest = createHash("sha256")
			.update(statement)
			.digest("hex")
			.slice(0, 12);
		console.log(
			JSON.stringify({ line, id: `${file}:${change.kind}:${digest}`, result }),
		);
	}
} catch (error) {
	console.error(error);
	// Foreman treats an unexecutable mutation command as an infrastructure error.
	process.exitCode = 126;
}
