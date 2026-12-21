import { spawn } from "node:child_process";
import { once } from "node:events";
import { globSync, mkdirSync } from "node:fs";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { exportPKCS8, generateKeyPair } from "jose";
import { z } from "zod";
import {
	loadNextSection,
	NoDatabase,
	withCheckDatabases,
	withSnapshot,
} from "./test-database.ts";

const stop = new AbortController();
function interrupt(exitCode: number) {
	if (stop.signal.aborted) return;
	process.exitCode = exitCode;
	stop.abort();
}

async function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
	stop.signal.throwIfAborted();
	const detached = process.platform !== "win32";
	const child = spawn(command, args, { env, stdio: "inherit", detached });
	const terminate = () => {
		if (!child.pid) return;
		try {
			if (detached) process.kill(-child.pid, "SIGTERM");
			else child.kill("SIGTERM");
		} catch (error) {
			if (
				!(error instanceof Error && "code" in error && error.code === "ESRCH")
			)
				throw error;
		}
	};
	stop.signal.addEventListener("abort", terminate, { once: true });
	try {
		const [status, signal] = await once(child, "close");
		stop.signal.throwIfAborted();
		if (status !== 0) {
			const outcome = signal
				? `received ${signal}`
				: `exited with status ${status}`;
			throw new Error(`${command} ${args.join(" ")} ${outcome}`);
		}
	} finally {
		stop.signal.removeEventListener("abort", terminate);
	}
}

function npmRun(script: string, env: NodeJS.ProcessEnv) {
	return run("npm", ["run", script], env);
}

export function engineTestArgs(
	concurrency: number,
	selectedTests: string[],
	junitPath?: string,
) {
	const args = ["--test", `--test-concurrency=${concurrency}`];
	if (junitPath) {
		args.push(
			"--test-reporter=spec",
			"--test-reporter-destination=stdout",
			"--test-reporter=junit",
			`--test-reporter-destination=${junitPath}`,
		);
	}
	return [...args, ...selectedTests];
}

if (import.meta.main) {
	process.on("SIGINT", () => interrupt(130));
	process.on("SIGTERM", () => interrupt(143));
	const mode = process.argv[2];
	const ci = mode === "--ci" || mode === "--ci-types";
	const checkTypes = mode !== "--ci";
	const allTests = globSync("engine/**/*.test.ts").sort();
	const selectedTests = ci
		? z
				.array(z.enum(allTests))
				.parse(JSON.parse(process.env.TEST_FILES ?? "null"))
		: allTests.filter((file) => {
				const migration = file.startsWith("engine/copy-");
				const comparison = file.startsWith("engine/compare/");
				if (mode === "--migration") return migration;
				if (mode === "--compare") return comparison;
				return mode === "--all" || !(migration || comparison);
			});

	if (!checkTypes && selectedTests.length === 0) process.exit(0);

	await withCheckDatabases(() =>
		// Nothing connects to the outer snapshot, so it can serve as the template.
		withSnapshot((_, snapshot) =>
			withSnapshot(async (url) => {
				const env = {
					...process.env,
					DATABASE_URL: url,
					TEST_DATABASE_URL: url,
					TEST_SNAPSHOT: snapshot,
				};
				await withSnapshot(async (nextUrl, copySnapshot) => {
					if (checkTypes) {
						await Promise.all([
							npmRun("types:db", env),
							loadNextSection(nextUrl, undefined, {
								includeCopyAttribution: true,
							}),
						]);
						await npmRun("types:next", { ...env, DATABASE_URL: nextUrl });
						// Each TypeScript checker keeps its own type state.
						await run("npm", ["run", "types", "--", "--checkers", "1"], env);
					} else {
						await loadNextSection(nextUrl, undefined, {
							includeCopyAttribution: true,
						});
					}
					if (selectedTests.length === 0) return;
					// Small runners can run more files while their tests wait for PostgreSQL.
					const cpus = availableParallelism();
					const concurrency = Math.max(cpus - 1, Math.min(2 * cpus, 8));
					await using keys = await mkdtempDisposable(
						join(tmpdir(), "doctorcre-test-"),
					);
					const accessKey = join(keys.path, "access-key.pem");
					const { privateKey } = await generateKeyPair("RS256", {
						extractable: true,
					});
					await writeFile(accessKey, await exportPKCS8(privateKey), {
						mode: 0o600,
					});
					const junitPath = process.env.ENGINE_TEST_JUNIT?.trim();
					if (junitPath) mkdirSync(dirname(junitPath), { recursive: true });
					await run(
						process.execPath,
						engineTestArgs(concurrency, selectedTests, junitPath),
						{
							...env,
							NODE_COMPILE_CACHE:
								process.env.NODE_COMPILE_CACHE ??
								resolve("out/node-compile-cache"),
							TEST_ACCESS_KEY_FILE: accessKey,
							TEST_CONNECTION_POOL: "1",
							TEST_COPY_SNAPSHOT: copySnapshot,
						},
					);
				}, snapshot);
			}, snapshot),
		),
	).catch((error: unknown) => {
		if (stop.signal.aborted && error === stop.signal.reason) return;
		if (!(error instanceof NoDatabase)) throw error;
		console.error(error.message);
		process.exitCode = 1;
	});
}
