import assert from "node:assert/strict";
import {
	CompiledQuery,
	Kysely,
	PostgresDialect,
	sql,
	type Transaction,
} from "kysely";
import pg from "pg";
import { setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";

type Statement = { sql: string; parameters: readonly unknown[] };
type Plan = {
	"Node Type": string;
	"Actual Loops": number;
	"CTE Name"?: string;
	"Relation Name"?: string;
	"Join Filter"?: string;
	"Index Cond"?: string;
	Filter?: string;
	"Shared Hit Blocks": number;
	"Shared Read Blocks": number;
	Plans?: Plan[];
};

export function* planNodes(plan: Plan): Generator<Plan> {
	yield plan;
	for (const child of plan.Plans ?? []) yield* planNodes(child);
}

export async function readWithPlans<T>(
	readerUrl: string,
	viewer: string,
	read: (tx: Transaction<DB>) => Promise<T>,
	explain: (statement: Statement) => boolean,
) {
	const statements: Statement[] = [];
	const pool = new pg.Pool({ connectionString: readerUrl });
	const disconnected: Promise<void>[] = [];
	pool.on("connect", (client) => {
		disconnected.push(new Promise((resolve) => client.once("end", resolve)));
	});
	const db = new Kysely<DB>({
		dialect: new PostgresDialect({ pool }),
		log: (event) => {
			if (event.level === "query") statements.push(event.query);
		},
	});
	try {
		return await db
			.transaction()
			.setIsolationLevel("repeatable read")
			.setAccessMode("read only")
			.execute(async (tx) => {
				await sql`set local role engine_reader`.execute(tx);
				await sql`set local search_path = next_partner, next, pg_temp`.execute(
					tx,
				);
				await sql`set local TimeZone = 'UTC'`.execute(tx);
				await setNextReadViewer(tx, viewer);
				statements.length = 0;
				const result = await read(tx);
				const queries = statements.slice();
				const plans = [];
				for (const query of queries.filter(explain)) {
					const { rows } = await tx.executeQuery<{
						"QUERY PLAN": [{ Plan: Plan }];
					}>(
						CompiledQuery.raw(
							`explain (analyze, buffers, timing off, format json) ${query.sql}`,
							[...query.parameters],
						),
					);
					const row = rows[0];
					assert.ok(row);
					plans.push(row["QUERY PLAN"][0].Plan);
				}
				return { result, queries, plans };
			});
	} finally {
		await db.destroy();
		// Pool shutdown can resolve before the socket closes and the fixture drops its database.
		await Promise.all(disconnected);
	}
}
