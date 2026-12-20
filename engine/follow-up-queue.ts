import { type RawBuilder, sql, type Transaction } from "kysely";
import { contactHolds } from "./contact-holds.ts";
import { nudgeEvidence, quietUntil } from "./deals/attention.ts";
import type { DocEventOutcome } from "./doc-events.ts";
import type { DB } from "./next-database.d.ts";

type Tx = Transaction<DB>;

const canDraft = sql<boolean>`(not q.broker or (
 q.conversation_id is not null and q.destination is not null
 and not exists(select from (${contactHolds}) h where h.address=q.destination)
 and not exists(select from reply_draft r join email m on m.activity_id=r.email_activity_id
 where r.owner_user_id=q.owner_user_id and (r.email_activity_id=q.activity_id or
  m.conversation_id=q.conversation_id and r.status in ('pending','approved','failed')))
))`;
const deferred = (
	deal: string,
	activity: string,
	owner: string,
	now: RawBuilder<unknown>,
) => sql<boolean>`(
 exists(select from doc_nudge_controls(${sql.ref(deal)},'thread:'||${sql.ref(activity)},${now},null,null,null) c
 where c.paused or c.snoozed or c.ended)
 or ${quietUntil(sql.ref(owner), now)} is not null
)`;
function newestQuietSources(
	tx: Tx,
	now: RawBuilder<unknown>,
	dealIds?: RawBuilder<string[]>,
) {
	const unthreaded = sql`case when conversation_id is null then activity_id end`;
	return tx
		.selectFrom(nudgeEvidence(tx, now, dealIds).as("eligible"))
		.distinctOn(["owner_user_id", "conversation_id", unthreaded])
		.selectAll()
		.orderBy("owner_user_id")
		.orderBy("conversation_id")
		.orderBy(unthreaded)
		.orderBy("happened_at", "desc")
		.orderBy("activity_id", "desc")
		.orderBy("deal_id");
}

function unqueuedSources(tx: Tx, now: Date, headlines: string[]) {
	return tx
		.selectFrom(
			newestQuietSources(tx, sql`${now.toISOString()}::timestamptz`).as("q"),
		)
		.select(["q.deal_id", "q.activity_id"])
		.where(sql<boolean>`not exists (select from doc_judgment_job j where j.kind = 'follow_up_draft'
			and j.owner_user_id = q.owner_user_id and j.activity_id = q.activity_id)`)
		.where(canDraft)
		.where(
			sql<boolean>`(not q.broker or not ${deferred("q.deal_id", "q.activity_id", "q.owner_user_id", sql`${now.toISOString()}::timestamptz`)})`,
		)
		.union(sql<{ deal_id: string; activity_id: string }>`
			select d.id as deal_id, latest.id as activity_id
			from deal d cross join lateral (
				select a.id, a.kind from activity_about ab join activity a on a.id = ab.activity_id
				where ab.deal_id = d.id order by a.happened_at desc, a.id desc limit 1
			) latest
			where d.id = any(${headlines}::uuid[]) and (latest.kind <> 'email' or exists (
				select from email_mailbox where activity_id = latest.id and user_id = d.owner_user_id
			)) and not ${deferred("d.id", "latest.id", "d.owner_user_id", sql`${now.toISOString()}::timestamptz`)}
		`);
}

export async function quietDealsToQueue(
	tx: Tx,
	now: Date,
	headlines: string[],
) {
	const pending = await unqueuedSources(tx, now, headlines).execute();
	if (!pending.length) return [];
	await sql`set local engine.job='doc_work'`.execute(tx);
	const existing = await tx
		.selectFrom("doc_event")
		.select("occurrence_key")
		.where(sql<boolean>`occurrence_key = any(${pending.map(quietKey)}::text[])`)
		.limit(pending.length)
		.execute();
	await sql`set local engine.job='attention_alerts'`.execute(tx);
	const recorded = new Set(existing.map((row) => row.occurrence_key));
	return pending
		.filter((row) => !recorded.has(quietKey(row)))
		.map((row) => row.deal_id);
}

function quietKey(row: { deal_id: string; activity_id: string }) {
	return `deal_quiet:${row.deal_id}:${row.activity_id}`;
}

export async function quietFollowUps(
	tx: Tx,
	dealIds: string[],
	now: Date,
	headlines: string[],
) {
	if (!dealIds.length) return [];
	return unqueuedSources(tx, now, headlines)
		.where("q.deal_id", "in", dealIds)
		.execute();
}

type LegacyDraft = { id: string; deal_id: string; activity_id: string };

export async function lockQuietDrafts(tx: Tx) {
	await sql`set local engine.job = 'follow_up_draft'`.execute(tx);
	const {
		rows: [queued],
	} = await sql<{ drafts: LegacyDraft[] | null }>`
		select jsonb_agg(draft) as drafts from (
			select id, follow_up_deal_id as deal_id, activity_id
			from doc_judgment_job where kind = 'follow_up_draft' and state = 'queued'
			order by id for update
		) draft
	`.execute(tx);
	return queued?.drafts ?? [];
}

function isSettledOutcome(result: DocEventOutcome["result"]): boolean {
	switch (result) {
		case "queued":
		case "already_recorded":
		case "kind_paused":
		case "suppressed":
			return true;
		case "switched_off":
		case "moment_passed":
		case "daily_cap_reached":
			return false;
	}
}

export async function retireQuietDrafts(
	tx: Tx,
	drafts: LegacyDraft[],
	outcomes: DocEventOutcome[],
) {
	const settled = new Set(
		outcomes
			.filter(({ result }) => isSettledOutcome(result))
			.map(({ occurrence_key }) => occurrence_key),
	);
	const ids = drafts
		.filter((draft) => settled.has(quietKey(draft)))
		.map((draft) => draft.id);
	if (!ids.length) return;
	await sql`set local engine.job = 'follow_up_draft'`.execute(tx);
	await tx
		.updateTable("doc_judgment_job")
		.where("kind", "=", "follow_up_draft")
		.where(sql<boolean>`id = any(${ids}::uuid[])`)
		.set({ state: "answered", result: {} })
		.execute();
}
