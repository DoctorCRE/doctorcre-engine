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

export const PRE_PARTY_MAIL_FILING = `
create or replace trigger decide_proposal before insert or update of status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason on next.proposal
	for each row when (new.status not in ('superseded', 'withdrawn') and new.filed_vendor_id is null) execute function next.decide_proposal();
create or replace trigger decide_vendor_filing before insert or update of status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason on next.proposal
	for each row when (new.filed_vendor_id is not null) execute function next.decide_vendor_filing();
drop trigger decide_party_filing on next.proposal;
drop function next.decide_party_filing();
alter table next.proposal drop column filed_party_id, drop column filed_party_role;`;

// Filing settlement before a deal link settled the requests it answers (#3081).
export const PRE_DIRECT_FILING_SETTLEMENT = `
drop trigger settle_answered_request on next.proposal;
drop trigger settle_filed_requests on next.activity_about;
drop trigger lock_filed_email on next.activity_about;
drop function next.settle_answered_request(), next.settle_filed_requests(), next.lock_filed_email();
alter table next.proposal drop constraint proposal_superseded_reason,
	add constraint proposal_superseded_reason check (
		superseded_reason is not distinct from case when status = 'superseded' then
			case when decided_by_user_id is null then 'Moved to Leads' else 'Filing decided' end end);
create or replace function next.supersede_filing() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
begin
	if tg_op <> 'UPDATE' or old.status <> 'pending'
		or new.kind not in ('file_to_deal', 'possible_new_deal') then
		raise exception 'only a pending filing can be superseded'
			using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if acting_job is null and acting_user is not null and exists (
		select from proposal p where p.activity_id = new.activity_id
			and p.kind in ('file_to_deal', 'possible_new_deal') and p.status in ('accepted', 'dismissed')
			and p.decided_by_user_id = acting_user
	) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filing decided';
	elsif acting_job = 'mail_capture' and exists (select from lead_email_source where activity_id = new.activity_id) then
		new.superseded_reason := 'Moved to Leads';
	else
		raise exception 'the email needs a filing decision or a lead link'
			using errcode = 'check_violation', constraint = 'proposal_filing_supersede';
	end if;
	new.decided_at := clock_timestamp();
	return new;
end $$`;

export function readSchema(file: string): Promise<string> {
	return readFile(new URL(`../schema/${file}`, import.meta.url), "utf8");
}

const trackRecordView = async (file: string) => {
	const view = (await readSchema(file)).match(
		/create or replace view vendor_track_record as[\s\S]*?;/,
	)?.[0];
	assert.ok(view);
	return view;
};

export async function beforeReferrals(db: pg.Client) {
	await db.query(`drop trigger merge_referral_outcome on next.merged_party;
		drop table next.referral_outcome;
		drop function next.merge_referral_outcome();
		alter table next.party_role drop column off_system;`);
}

export async function beforeIntroductions(db: pg.Client) {
	await beforeReferrals(db);
	await db.query(`drop trigger merge_connector on next.merged_party;
		drop trigger close_connector_ask on next.next_step;
		drop policy doc_judgment_shared_introduction on next.doc_judgment_job;
		drop table next.introduction_dismissal, next.name_permission, next.connector_ask;
		drop function next.merge_connector(), next.close_connector_ask(),
			next.name_permission_ends_for_good();
		alter table next.party_link drop column recipient_user_id;`);
}

export async function beforeDealTeam(db: pg.Client) {
	await beforeIntroductions(db);
	await db.query(`${await trackRecordView("add-party-referred-by.sql")}
		drop trigger merge_deal_team on next.merged_party;
		drop trigger drop_moved_citation on next.introduction;
		drop table next.deal_service_offer_name, next.deal_service_offer,
			next.deal_service_answer, next.deal_origin;
		drop function next.merge_deal_team(), next.check_deal_origin_introduction(),
			next.drop_moved_citation();`);
}

export async function beforePartyReferrals(db: pg.Client) {
	await beforeDealTeam(db);
	await db.query(`${await trackRecordView("add-introduction-job.sql")}
		alter table next.party drop column referred_by_party_id;`);
}

// Its first statement builds an index concurrently, so it cannot share the rest's transaction.
export async function applyReceiptUndoMigration(db: pg.Client) {
	const migration = await readSchema("add-payment-receipt-undo.sql");
	const index = migration.indexOf(";\n") + 2;
	await db.query(migration.slice(0, index));
	await db.query(migration.slice(index));
}

export async function applyProposalDedupe(db: pg.Client) {
	const migration = await readSchema("fix-proposal-dedupe.sql");
	const index = migration.indexOf("create unique index concurrently");
	await db.query(migration.slice(0, index));
	await db.query(migration.slice(index));
}

export async function beforeBrokerageSplits(db: pg.Client) {
	await db.query(
		await readSchema("count-invoiced-imports-in-commission-order.sql"),
	);
	await db.query(`drop view next.commission_closed_deal;
		drop table next.brokerage_split_tier;
		alter table next.commission drop column agent_share;
		drop function next.brokerage_split_holds()`);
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

const DROP_RELATION_BATCH = 15;

// Dropping a populated next schema in one transaction acquires 13k+ locks and
// can exhaust PostgreSQL's default max_locks_per_transaction under parallel tests.
async function resetNextSchema(db: pg.Client) {
	await db.query("drop schema if exists next_partner cascade");
	const { rows } = await db.query<{ relkind: string; relname: string }>(`
		select relkind::text as relkind, relname
		from pg_class
		where relnamespace = to_regnamespace('next')
			and relkind in ('r', 'p', 'v', 'm')
		order by relname
	`);
	const dropInBatches = async (kind: string, sqlKind: string) => {
		const names = rows
			.filter((row) => row.relkind === kind)
			.map((row) => `next.${pg.escapeIdentifier(row.relname)}`);
		for (let i = 0; i < names.length; i += DROP_RELATION_BATCH) {
			await db.query(
				`drop ${sqlKind} if exists ${names.slice(i, i + DROP_RELATION_BATCH).join(", ")} cascade`,
			);
		}
	};
	await dropInBatches("v", "view");
	await dropInBatches("m", "materialized view");
	await dropInBatches("p", "table");
	await dropInBatches("r", "table");
	await db.query("drop schema if exists next cascade");
	await db.query(
		"alter default privileges revoke execute on functions from public; create schema next;",
	);
}

// A test database starting with an empty next schema. Clones TEST_SNAPSHOT when
// present so no single transaction drops the populated next schema.
export function emptyNextTest() {
	const template = process.env.TEST_SNAPSHOT;
	const copy = copyTest(template ? { template } : {});
	return {
		...copy,
		setup: async () => {
			await copy.setup();
			if (template) {
				await copy.db.query(
					"alter default privileges revoke execute on functions from public; create schema next;",
				);
			} else {
				await resetNextSchema(copy.db);
			}
		},
	};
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
