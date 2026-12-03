import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	globSync,
	readFileSync,
	realpathSync,
	statSync,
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
	if (statement === "return true;" || statement === "return false;")
		return {
			kind: "return",
			replacement:
				statement === "return true;" ? "return false;" : "return true;",
		};
	if (/^return .+;$/u.test(statement) && statement !== "return undefined;")
		return { kind: "return", replacement: "return undefined;" };
}

const projects = [
	{ cwd: ".", tests: ["engine/**/*.test.ts"], source: ["engine/**/*.ts"] },
	{
		cwd: "app",
		tests: ["{test,src}/**/*.test.ts", "test/*-check.test.mjs"],
		source: ["{src,js,scripts,tours,public-shell}/**/*.{js,mjs,ts,tsx}"],
	},
];

function sourceFile(file: string) {
	return (
		/^(?:engine|shared|app\/(?:js|src|scripts|tours|public-shell))\//u.test(
			file,
		) &&
		!file
			.split("/")
			.some((part) =>
				[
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
				].includes(part),
			) &&
		file !== "app/public-shell/sw.js" &&
		!/\.(?:d|test|spec|generated|browser)\.[^.]+$/u.test(file)
	);
}

function imports(source: string, importer: string, target: string) {
	const path = relative(dirname(importer), target);
	const specifier = path.startsWith("../") ? path : `./${path}`;
	return ['"', "'", "`"].some((quote) =>
		source.includes(`${quote}${specifier}${quote}`),
	);
}

function testsFor(file: string, project: (typeof projects)[number]) {
	const cwd = resolve(project.cwd);
	const path = resolve(file);
	const targets = [path];
	if (file.startsWith("shared/")) {
		for (const source of globSync(project.source, { cwd })) {
			const candidate = resolve(cwd, source);
			if (
				sourceFile(relative(process.cwd(), candidate)) &&
				imports(readFileSync(candidate, "utf8"), candidate, path)
			)
				targets.push(candidate);
		}
	}
	return globSync(project.tests, { cwd }).filter((test) => {
		const candidate = resolve(cwd, test);
		const source = readFileSync(candidate, "utf8");
		return targets.some(
			(target) =>
				candidate === target.replace(/\.[^.]+$/u, ".test.ts") ||
				imports(source, candidate, target) ||
				['"', "'", "`"].some((quote) =>
					source.includes(`${quote}${relative(cwd, target)}${quote}`),
				),
		);
	});
}

function runTests(cwd: string, tests: string[]) {
	stop.signal.throwIfAborted();
	return new Promise<{ passed: boolean; output: string }>((resolve, reject) => {
		execFile(
			process.execPath,
			["--test", "--test-concurrency=4", ...tests],
			{
				cwd,
				env: {
					...process.env,
					NODE_TEST_CONTEXT: undefined,
					TEST_COPY_SNAPSHOT: process.env.TEST_COPY_SNAPSHOT ?? "engine_verify",
				},
				timeout: 75_000,
				maxBuffer: 4 * 1024 * 1024,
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
	const baselines = new Set<string>();
	for (const line of samples) {
		stop.signal.throwIfAborted();
		const [, file, number] =
			/^([\w./-]+\.(?:js|mjs|ts|tsx)):([1-9]\d*)$/u.exec(line) ?? [];
		if (!file || !number || !sourceFile(file)) continue;
		if (
			!existsSync(file) ||
			realpathSync(file) !== resolve(file) ||
			!statSync(file).isFile()
		)
			continue;
		const original = readFileSync(file, "utf8");
		const lines = original.split("\n");
		const index = Number(number) - 1;
		const content = lines[index];
		const statement = content?.trim();
		if (!content || !statement) continue;
		const change = mutation(statement);
		if (!change) continue;
		const matching = projects
			.filter(
				({ cwd }) =>
					file.startsWith("shared/") ||
					(cwd === "app") === file.startsWith("app/"),
			)
			.map((project) => ({ cwd: project.cwd, tests: testsFor(file, project) }))
			.filter(({ tests }) => tests.length);
		if (!matching.length) continue;
		if (!baselines.has(file)) {
			for (const { cwd, tests } of matching) {
				const baseline = await runTests(cwd, tests);
				if (!baseline.passed)
					throw new Error(
						`Tests failed before mutating ${file}\n${baseline.output}`,
					);
			}
			baselines.add(file);
		}
		lines[index] = content.replace(statement, change.replacement);
		let result: string;
		stop.signal.throwIfAborted();
		modified = { file, original };
		try {
			writeFileSync(file, lines.join("\n"));
			result = "survived";
			for (const { cwd, tests } of matching) {
				if (!(await runTests(cwd, tests)).passed) result = "killed";
			}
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
