import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, URL } from "node:url";

type MutationRun = {
	status: number | null;
	stderr: string;
};

function runMutation(cwd: string, input: string): Promise<MutationRun> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[fileURLToPath(new URL("../scripts/mutate.ts", import.meta.url))],
			{
				cwd,
				env: { ...process.env, NODE_OPTIONS: "--test-isolation=none" },
			},
		);
		let stderr = "";
		child.stdout.resume();
		child.stderr.setEncoding("utf8").on("data", (chunk) => {
			stderr += chunk;
		});
		const timer = setTimeout(() => child.kill(), 5_000);
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stderr });
		});
		child.stdin.end(input);
	});
}

describe("mutation check", () => {
	for (const signal of ["SIGTERM", "SIGINT"] as const) {
		test(`restores the source on ${signal}`, async (t) => {
			const cwd = await mkdtemp(join(tmpdir(), "engine-mutate-"));
			t.after(() => rm(cwd, { recursive: true, force: true }));
			await mkdir(join(cwd, "engine"));
			const file = join(cwd, "engine/example.ts");
			const original = "export function answer() {\n\treturn 42;\n}\n";
			await writeFile(file, original);
			await writeFile(
				join(cwd, "engine/example.test.ts"),
				`
			import { answer } from "./example.ts";
			import { readFileSync, writeFileSync } from "node:fs";
			if (answer() !== 42) {
				writeFileSync("observed-mutation", readFileSync("engine/example.ts"));
				process.kill(process.ppid, ${JSON.stringify(signal)});
			}
		`,
			);
			const result = await runMutation(cwd, "engine/example.ts:2\n");
			assert.match(
				await readFile(join(cwd, "observed-mutation"), "utf8"),
				/return undefined;/,
			);
			assert.equal(await readFile(file, "utf8"), original);
			assert.equal(
				result.status,
				signal === "SIGINT" ? 130 : 143,
				result.stderr,
			);
		});
	}
});
