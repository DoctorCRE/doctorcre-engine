import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import pg from "pg";
import madeUpValues from "../schema/made-up-literals.json" with {
	type: "json",
};
import { loadNextSection, withSnapshot } from "./test-database.ts";

const [mode, ...extraArgs] = process.argv.slice(2);
if ((mode !== undefined && mode !== "--next") || extraArgs.length) {
	console.error("Usage: npm run schema:drift [-- --next]");
	process.exit(2);
}
const active = mode === "--next";
const target = process.env.SCHEMA_DATABASE_URL;
if (!target) {
	console.error("Set SCHEMA_DATABASE_URL for the catalog to compare");
	process.exit(2);
}
const sql = await readFile(new URL("./catalog.sql", import.meta.url), "utf8");
// The snapshot replaced real values with these, so production may differ there.
const madeUp = new Set(
	madeUpValues.map((value) => `'${value.replaceAll("'", "''")}'`),
);
const literal = /('(?:''|[^'])*')/;

async function catalog(connectionString: string) {
	const db = new pg.Client({ connectionString });
	try {
		await db.connect();
		await db.query("BEGIN READ ONLY");
		await db.query("SET LOCAL statement_timeout = '15000'");
		await db.query("SET LOCAL search_path TO pg_catalog");
		if (active) {
			await db.query(
				"SET LOCAL TIME ZONE 'UTC'; SET LOCAL quote_all_identifiers = off",
			);
		}
		const result = await db.query<{ name: string; definition: string }>(sql, [
			active,
		]);
		await db.query("ROLLBACK");
		return new Map(result.rows.map((row) => [row.name, row.definition]));
	} finally {
		await db.end();
	}
}

// Splitting on a capture group puts every quoted literal at an odd index.
function drifted(saved: string, found: string) {
	const savedParts = saved.split(literal);
	const foundParts = found.split(literal);
	return (
		savedParts.length !== foundParts.length ||
		savedParts.some(
			(part, index) =>
				part !== foundParts[index] && !(index % 2 === 1 && madeUp.has(part)),
		)
	);
}

function describeError(error: unknown) {
	const name =
		error instanceof Error && error.constructor.name
			? error.constructor.name
			: typeof error;
	const sqlState =
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof error.code === "string" &&
		/^[0-9A-Z]{5}$/.test(error.code)
			? error.code
			: undefined;
	return sqlState ? `${name}, SQLSTATE ${sqlState}` : name;
}

try {
	await withSnapshot(async (url) => {
		if (active) await loadNextSection(url);
		const expected = await catalog(url);
		const actual = await catalog(target);
		for (const [name, definition] of expected) {
			const found = actual.get(name);
			if (
				found === undefined ||
				(active ? definition !== found : drifted(definition, found))
			) {
				const difference = found === undefined ? "Missing" : "Changed";
				console.log(active ? `${difference}: ${name}` : name);
				process.exitCode = 1;
			}
		}
		if (active) {
			for (const name of actual.keys()) {
				if (!expected.has(name)) console.log(`Additional: ${name}`);
			}
		}
	});
} catch (error) {
	console.error(`Catalog comparison failed (${describeError(error)})`);
	process.exitCode = 2;
}
