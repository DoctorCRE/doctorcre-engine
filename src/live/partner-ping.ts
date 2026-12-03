import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import type { NoticeInput } from "./core.ts";
import { livePublishContext } from "./publish.ts";
import { eventAudiences } from "./topics.ts";

type Ping = { id: string; recipient: string };
const staged = new WeakSet<Transaction<DB>>();
const pendingPings = sql`coalesce(nullif(current_setting('engine.partner_pings', true), '')::jsonb, '[]'::jsonb)`;

export async function stagePartnerPing(tx: Transaction<DB>, ping: Ping) {
	if (!livePublishContext.getStore()?.LIVE_CHANNEL) return;
	// Transaction-local settings follow savepoint rollback, including when the save continues.
	await sql`select set_config('engine.partner_pings',
		(${pendingPings} || ${JSON.stringify([ping])}::jsonb)::text, true)`.execute(
		tx,
	);
	staged.add(tx);
}

export async function collectPartnerPings(
	tx: Transaction<DB>,
): Promise<NoticeInput[]> {
	if (!staged.has(tx)) return [];
	const { rows } =
		await sql<Ping>`select * from jsonb_to_recordset(${pendingPings})
		as ping(id uuid, recipient uuid)`.execute(tx);
	return rows.map(({ id, recipient }) => ({
		topic: "partner_ping",
		id,
		version: null,
		audience: eventAudiences.partner_ping(recipient),
	}));
}
