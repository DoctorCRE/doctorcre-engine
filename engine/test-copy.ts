import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import pg from "pg";
import {
	dropTestDatabase,
	testDatabaseName,
	withAdmin,
} from "../scripts/test-database.ts";
import { closeTestPools } from "./test-pool.ts";

// Client status before it read the canonical deal state; tests rewinding deal_state restore it first.
export const RAW_PHASE_CLIENT_STATUS = `create or replace view next.client_status as
select c.party_id, case
	when exists (select from next.deal_party dp where dp.party_id = c.party_id and dp.role = 'client'
		and coalesce((select phase from next.deal_phase_change p where p.deal_id = dp.deal_id
			order by happened_at desc limit 1), '') not in ('closed', 'dead')) then 'active_deal'
	when exists (select from next.deal_party dp join next.deal_phase_change p using (deal_id)
		where dp.party_id = c.party_id and dp.role = 'client' and p.phase = 'closed') then 'past_client'
	else c.status end as status
from next.client c`;

export function readSchema(file: string): Promise<string> {
	return readFile(new URL(`../schema/${file}`, import.meta.url), "utf8");
}

export function copyTest({
	databaseCreated,
	template,
}: {
	databaseCreated?: () => void;
	template?: string;
} = {}) {
	const name = testDatabaseName();
	const url = new URL(
		process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1/postgres",
	);
	url.pathname = `/${name}`;
	const db = new pg.Client({
		connectionString: url.href,
		options: "-c search_path=next -c TimeZone=UTC",
	});
	const setup = async () => {
		const snapshot = template ?? process.env.TEST_COPY_SNAPSHOT;
		assert.ok(snapshot, "Run npm run check");
		await withAdmin(async (admin) => {
			await admin.query(
				`create database "${name}" template "${snapshot}" strategy file_copy`,
			);
			databaseCreated?.();
			// Compiling the copy queries costs more than running them on small fixtures.
			await admin.query(
				`alter database "${name}" set jit = off;
				alter database "${name}" set synchronous_commit = off`,
			);
		});
		await db.connect();
	};
	const cleanup = async () => {
		await closeTestPools(name);
		await db.end();
		await dropTestDatabase(name);
	};
	return { db, setup, cleanup, connectionString: url.href, database: name };
}

// Shared guidance is approved on evidence every partner can open. A fixture that
// needs one partner's email takes the other partners' access back afterwards.
export async function approveOnSharedMail<T>(
	db: Pick<pg.ClientBase, "query">,
	activity: string,
	approve: () => Promise<T>,
) {
	const { rows: added } = await db.query<{ user_id: string }>(
		`with job as (select set_config('engine.job', 'old_system', true))
		insert into next.email_mailbox (activity_id, user_id)
		select $1, u.id from job, next.app_user u where u.is_account_partner
		on conflict do nothing returning user_id`,
		[activity],
	);
	const approved = await approve();
	await db.query(
		`with job as (select set_config('engine.job', 'old_system', true))
		delete from next.email_mailbox using job
		where activity_id = $1 and user_id = any($2::uuid[])`,
		[activity, added.map(({ user_id }) => user_id)],
	);
	return approved;
}
