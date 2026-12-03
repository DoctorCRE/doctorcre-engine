import { spawn } from "node:child_process";
import { once } from "node:events";
import { globSync } from "node:fs";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { URL } from "node:url";
import { exportPKCS8, generateKeyPair } from "jose";
import pg from "pg";
import {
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
process.on("SIGINT", () => interrupt(130));
process.on("SIGTERM", () => interrupt(143));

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

async function loadNextSection(url: string) {
	const db = new pg.Client({
		connectionString: url,
		options: "-c search_path=next",
	});
	await db.connect();
	try {
		const [schema, attribution, ontology] = await Promise.all([
			readFile(new URL("../schema/next.sql", import.meta.url), "utf8"),
			readFile(
				new URL("../schema/copy-attribution.sql", import.meta.url),
				"utf8",
			),
			readFile(new URL("../schema/add-ontology.sql", import.meta.url), "utf8"),
		]);
		// Auth migrations in separate databases share this role.
		await db.query(`alter default privileges revoke execute on functions from public;
			create schema next; ${schema}; ${attribution};
			do $$ begin
				create role engine_partner_auth nologin;
			exception when duplicate_object or unique_violation then null;
			end $$`);
		await db.query(ontology);
	} finally {
		await db.end();
	}
}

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
				await Promise.all([npmRun("types:db", env), loadNextSection(nextUrl)]);
				await npmRun("types:next", { ...env, DATABASE_URL: nextUrl });
				// Each TypeScript checker keeps its own type state.
				await run("npm", ["run", "types", "--", "--checkers", "1"], env);
				// Small runners can run more files while their tests wait for PostgreSQL.
				const cpus = availableParallelism();
				const concurrency = Math.max(cpus - 1, Math.min(2 * cpus, 8));
				await using cache = await mkdtempDisposable(
					join(tmpdir(), "doctorcre-test-"),
				);
				const accessKey = join(cache.path, "access-key.pem");
				const { privateKey } = await generateKeyPair("RS256", {
					extractable: true,
				});
				await writeFile(accessKey, await exportPKCS8(privateKey), {
					mode: 0o600,
				});
				const mode = process.argv[2];
				const allTests = globSync("engine/**/*.test.ts").sort();
				const selectedTests =
					mode === "--migration"
						? allTests.filter((file) => file.startsWith("engine/copy-"))
						: mode === "--compare"
							? allTests.filter((file) => file.startsWith("engine/compare/"))
							: mode === "--all"
								? allTests
								: allTests.filter(
										(file) =>
											!file.startsWith("engine/copy-") &&
											!file.startsWith("engine/compare/"),
									);
				await run(
					process.execPath,
					["--test", `--test-concurrency=${concurrency}`, ...selectedTests],
					{
						...env,
						NODE_COMPILE_CACHE: cache.path,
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
