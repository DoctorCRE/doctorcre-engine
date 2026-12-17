import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";

type Tx = Transaction<DB>;

export async function asDocWorkJob<T>(
	tx: Tx,
	run: (tx: Tx) => Promise<T>,
): Promise<T> {
	const {
		rows: [current],
	} = await sql<{ job: string }>`
		select coalesce(current_setting('engine.job', true), '') as job
	`.execute(tx);
	const previous = current?.job ?? "";
	await stampNextSave(tx, { job: "doc_work" });
	try {
		return await run(tx);
	} finally {
		await sql`select set_config('engine.job', ${previous}, true)`
			.execute(tx)
			.catch(() => undefined); // Best-effort reset: an aborted transaction refuses it, and run's own error must surface.
	}
}
