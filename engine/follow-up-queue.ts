import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type Commitment,
	type MailDirection,
	readCommitment,
} from "./commitments.ts";
import { contactHolds } from "./contact-holds.ts";
import { nudgeEvidence, quietUntil } from "./deals/attention.ts";
import type { DocEventOutcome } from "./doc-events.ts";
import { lockReplyReviewConversation } from "./home-email-thread.ts";
import type { DB } from "./next-database.d.ts";
import { lockDraftConversation, storeReplyDraft } from "./reply-drafts.ts";

type Tx = Transaction<DB>;

const liveLease = sql<boolean>`claim_until > clock_timestamp()`;
const clearLease = {
	claim_id: null,
	claim_until: null,
	claim_source_hash: null,
};

async function followUpInstalled(tx: Tx) {
	const {
		rows: [row],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.follow_up_dispatch') is not null as installed
	`.execute(tx);
	return row?.installed;
}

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

function followUpJobs(tx: Tx) {
	return tx
		.updateTable("doc_judgment_job")
		.where("kind", "=", "follow_up_draft");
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

export async function retireQuietDrafts(
	tx: Tx,
	drafts: LegacyDraft[],
	outcomes: DocEventOutcome[],
) {
	const settled = new Set(
		outcomes
			.filter(
				({ result }) => result !== "switched_off" && result !== "moment_passed",
			)
			.map(({ occurrence_key }) => occurrence_key),
	);
	const ids = drafts
		.filter((draft) => settled.has(quietKey(draft)))
		.map((draft) => draft.id);
	if (!ids.length) return;
	await sql`set local engine.job = 'follow_up_draft'`.execute(tx);
	await followUpJobs(tx)
		.where(sql<boolean>`id = any(${ids}::uuid[])`)
		.set({ state: "answered", result: {} })
		.execute();
}

type FollowUpJob = {
	id: string;
	follow_up_deal_id: string;
	activity_id: string;
	owner_user_id: string;
};

type OpenStep = { id: string; what: string; due_on: string | null };

type Input = {
	subject: string;
	body: string;
	recipient: string;
	direction: MailDirection;
	sent_on: string;
	open_steps: OpenStep[];
	hash: Buffer;
	broker: boolean;
};

function quietInputQuery(
	tx: Tx,
	{
		dealIds,
		owner,
		activity,
	}: {
		dealIds: RawBuilder<string[]>;
		owner: RawBuilder<string>;
		activity: RawBuilder<string>;
	},
) {
	return sql<Input>`
		select left(e.subject, 998) as subject, left(coalesce(e.authored, e.body), 12000) as body,
			case when q.direction='inbound' then e.sender::text else q.destination end as recipient, q.direction,
			(q.happened_at at time zone 'America/Chicago')::date::text as sent_on,
			(select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'what', s.what, 'due_on', s.due_on)
				order by s.due_on nulls last, s.id), '[]')
				from next_step s where s.deal_id = q.deal_id and s.owner_party_id = q.owner_user_id
					and s.status = 'open' and s.item_title is null) as open_steps,
			case when q.broker then sha256(convert_to('{"facts":'||doc_deal_evidence(q.deal_id,q.activity_id,'thread:'||q.activity_id,q.destination)::text||'}','UTF8'))
 else sha256(convert_to(jsonb_build_array(q.deal_id, q.owner_user_id, q.activity_id,
				q.happened_at, q.conversation_id, q.direction, e.sender, e.subject, coalesce(e.authored, e.body))::text, 'UTF8')) end as hash,q.broker
		from (${newestQuietSources(tx, sql`now()`, dealIds)}) q
join email e using(activity_id)
where ${canDraft} and (q.direction='inbound' or q.destination is not null)
 and q.owner_user_id = ${owner} and q.activity_id = ${activity}
 and (not q.broker or not exists(select from critical_date cd join doc_judgment_job j
 on j.follow_up_deal_id=cd.deal_id and j.activity_id=q.activity_id and j.owner_user_id=q.owner_user_id
 where cd.deal_id=q.deal_id and j.kind='follow_up_draft' and cd.changed_at>j.created_at)) limit 1
`;
}

async function quietInput(tx: Tx, job: FollowUpJob) {
	const {
		rows: [input],
	} = await quietInputQuery(tx, {
		dealIds: sql`${[job.follow_up_deal_id]}`,
		owner: sql`${job.owner_user_id}`,
		activity: sql`${job.activity_id}`,
	}).execute(tx);
	return input;
}

export async function claimFollowUp(tx: Tx) {
	if (!(await followUpInstalled(tx))) return null;
	const {
		rows: [dispatch],
	} = await sql<{ ready: boolean }>`
		select not paused and (retry_at is null or retry_at <= clock_timestamp()) as ready
		from follow_up_dispatch where singleton limit 1 for update
	`.execute(tx);
	if (!dispatch?.ready) return null;
	const {
		rows: [lease],
	} = await sql<{ active: boolean }>`
		select exists (select from doc_judgment_job
			where kind = 'follow_up_draft' and state = 'working' and ${liveLease}) as active
	`.execute(tx);
	if (lease?.active) return null;

	const inputForCandidate = quietInputQuery(tx, {
		dealIds: sql`array[candidate.follow_up_deal_id]`,
		owner: sql.ref("candidate.owner_user_id"),
		activity: sql.ref("candidate.activity_id"),
	});
	const claim_id = crypto.randomUUID();
	// Lock only the queue prefix through the first eligible, unlocked job.
	const {
		rows: [claimed],
	} = await sql<FollowUpJob & Input & { claim_until: string }>`
		with recursive scanned as (
			select null::uuid as id, null::timestamptz as created_at,
				null::text as subject, null::text as body, null::text as recipient, null::text as direction,
				null::text as sent_on, null::jsonb as open_steps, null::bytea as hash,null::boolean as broker
			union all
			select candidate.id, candidate.created_at, input.*
			from scanned previous
			cross join lateral (
				select id, created_at, follow_up_deal_id, owner_user_id, activity_id
				from doc_judgment_job
				where kind = 'follow_up_draft' and (state in ('queued', 'working')
						or state = 'answered' and (result ->> 'hold_until')::date <= (now() at time zone 'America/Chicago')::date)
					and not (${deferred("follow_up_deal_id", "activity_id", "owner_user_id", sql`now()`)}
 and exists(select from email_recipient r join party_email pe on pe.address=r.address
 join deal_party dp on dp.deal_id=follow_up_deal_id and dp.party_id=pe.party_id
 where r.activity_id=doc_judgment_job.activity_id and r.kind='to' and dp.role in ('listing_agent','landlord_rep')))
and previous.hash is null
					and (previous.id is null or (created_at, id) > (previous.created_at, previous.id))
				order by created_at, id limit 1 for update skip locked
			) candidate
			left join lateral (${inputForCandidate}) input on true
		), settled as (
			update doc_judgment_job j
			set state = case when scanned.hash is null then 'failed' else 'working' end,
				claim_id = case when scanned.hash is not null then ${claim_id}::uuid end,
				claim_until = case when scanned.hash is not null then clock_timestamp() + interval '60 seconds' end,
				claim_source_hash = scanned.hash, result = null
			from scanned where j.id = scanned.id
			returning j.id, j.follow_up_deal_id, j.activity_id, j.owner_user_id,
				j.claim_until::text, scanned.subject, scanned.body, scanned.recipient, scanned.direction,
				scanned.sent_on, scanned.open_steps, scanned.hash,scanned.broker
		)
		select * from settled where hash is not null
	`.execute(tx);
	if (!claimed) return null;

	const {
		subject,
		body,
		recipient,
		direction,
		sent_on,
		open_steps,
		hash,
		broker,
		claim_until,
		...job
	} = claimed;
	// Reserve the lane even if mailbox revocation deletes the job.
	const { dispatch_version } = await tx
		.updateTable("follow_up_dispatch")
		.where("singleton", "=", true)
		.set({ retry_at: claim_until })
		.returning(sql<string>`xmin::text`.as("dispatch_version"))
		.executeTakeFirstOrThrow();
	return {
		...job,
		input: {
			subject,
			body,
			recipient,
			direction,
			sent_on,
			open_steps,
			hash,
			broker,
		},
		claim_id,
		claim_until,
		dispatch_version,
	};
}

type FollowUpClaim = NonNullable<Awaited<ReturnType<typeof claimFollowUp>>>;
type FollowUpOutcome =
	| { kind: "answered"; reply: unknown }
	| { kind: "rate_limit"; retryAt: Date | null }
	| { kind: "credits_exhausted" | "failed" };

const draftText = (max: number) =>
	z
		.string()
		.refine(
			(value) =>
				value.trim() !== "" &&
				value.isWellFormed() &&
				!value.includes("\0") &&
				[...value].length <= max,
		);
const followUpDraft = z.strictObject({
	subject: draftText(998).refine((value) => !/[\r\n]/.test(value)),
	body: draftText(12000),
	quote: draftText(2000),
	speech: z.enum(["promise", "request"]),
	what: draftText(300),
	due: draftText(100).nullable(),
	covered_step_id: z.string().nullable(),
});
type FollowUpDraft = z.infer<typeof followUpDraft>;
const followUpReply = z.union([
	z.strictObject({ none: z.literal(true) }),
	followUpDraft,
]);

type FollowUpResult = { claim_id: string } & (
	| { none: true }
	| (Commitment & {
			draft_id?: string;
			digest?: string;
			recipient?: string;
			merged_step_id?: string;
	  })
);

async function recordCommitment(
	tx: Tx,
	claim: FollowUpClaim,
	input: Input,
	{ subject, body, covered_step_id, ...said }: FollowUpDraft,
): Promise<FollowUpResult | null> {
	if (!(input.body.includes(said.quote) || input.subject.includes(said.quote)))
		return null;
	const {
		rows: [day],
	} = await sql<{ today: string }>`
		select (now() at time zone 'America/Chicago')::date::text as today
	`.execute(tx);
	const commitment =
		day &&
		readCommitment(
			{ direction: input.direction, sentOn: input.sent_on, today: day.today },
			said,
		);
	if (!commitment) return null;
	const recorded = { claim_id: claim.claim_id, ...commitment };
	if (covered_step_id)
		return input.open_steps.some(({ id }) => id === covered_step_id)
			? { ...recorded, hold_until: null, merged_step_id: covered_step_id }
			: null;
	if (commitment.hold_until) return recorded;
	await sql`select set_config('engine.user_id', ${claim.owner_user_id}, true)`.execute(
		tx,
	);
	const draft = await storeReplyDraft(tx, claim, {
		subject,
		body,
		proposed_by_job: "follow_up_draft",
		evidence: said.quote,
	});
	if (input.broker) {
		if (draft.existing) return null;
		return {
			...recorded,
			draft_id: draft.id,
			digest: input.hash.toString("hex"),
			recipient: input.recipient,
		};
	}
	return { ...recorded, draft_id: draft.id };
}

async function settleFollowUp(
	tx: Tx,
	claim: FollowUpClaim,
	outcome: FollowUpOutcome,
	needsReview: () => Promise<boolean>,
) {
	if (outcome.kind === "answered")
		await sql`
 select from email e join activity a on a.id = e.activity_id
 where e.activity_id = ${claim.activity_id}
 for share of e, a`.execute(tx);
	if (claim.input.broker) {
		const {
			rows: [hold],
		} = await sql<{ defer: boolean }>`
 select ${deferred("follow_up_deal_id", "activity_id", "owner_user_id", sql`clock_timestamp()`)} as defer
 from doc_judgment_job where id=${claim.id}`.execute(tx);
		if (hold?.defer) return "queued";
	}
	if (outcome.kind !== "answered") return null;
	const input = await quietInput(tx, claim);
	const reply = followUpReply.safeParse(outcome.reply).data;
	if (
		!reply ||
		!input?.hash.equals(claim.input.hash) ||
		input.recipient !== claim.input.recipient ||
		(await needsReview())
	)
		return null;
	return "none" in reply
		? { claim_id: claim.claim_id, none: true as const }
		: recordCommitment(tx, claim, input, reply);
}

class ExpiredFollowUp extends Error {}

export async function finishFollowUp(
	tx: Tx,
	claim: FollowUpClaim,
	outcome: FollowUpOutcome,
	needsReview: () => Promise<boolean>,
) {
	const job = followUpJobs(tx).where("id", "=", claim.id);
	// The row version distinguishes the active reservation from a later provider retry time.
	const dispatch = await tx
		.updateTable("follow_up_dispatch")
		.where(
			sql<boolean>`xmin::text = ${claim.dispatch_version} and retry_at > clock_timestamp()`,
		)
		.set({
			retry_at:
				outcome.kind === "rate_limit"
					? (outcome.retryAt?.toISOString() ?? null)
					: null,
			paused: sql`paused or ${outcome.kind === "credits_exhausted"}`,
		})
		.executeTakeFirst();
	if (outcome.kind === "rate_limit" || outcome.kind === "credits_exhausted") {
		if (!dispatch.numUpdatedRows) return null;
		await job
			.where("claim_id", "=", claim.claim_id)
			.where(liveLease)
			.set({
				state: outcome.kind === "rate_limit" ? "queued" : "failed",
				...clearLease,
			})
			.execute();
		return null;
	}
	if (outcome.kind === "answered") {
		// Draft saves lock their scope before updating pending rows. Capture locks before linking deals.
		await lockDraftConversation(tx, claim);
		await lockReplyReviewConversation(tx, claim.activity_id);
	}
	await sql`select from deal where id = ${claim.follow_up_deal_id} for update`.execute(
		tx,
	);
	const {
		rows: [current],
	} = await sql<{
		result: FollowUpResult | null;
		live: boolean | null;
	}>`
		select result, claim_id = ${claim.claim_id} and ${liveLease}
			and claim_source_hash = ${claim.input.hash} as live
		from doc_judgment_job where id = ${claim.id} and kind = 'follow_up_draft'
		for update
	`.execute(tx);
	if (current?.result?.claim_id === claim.claim_id) return current.result;
	if (!current?.live) return null;

	const settled = await settleFollowUp(tx, claim, outcome, needsReview);
	const result = settled === "queued" ? null : settled;
	const state =
		settled === "queued" ? "queued" : result ? "answered" : "failed";
	const saved = await job
		.where(liveLease)
		.set({ state, result, ...clearLease })
		.executeTakeFirst();
	// A lease can expire while waiting on the draft scope, so roll back any draft in this transaction.
	if (!saved.numUpdatedRows) throw new ExpiredFollowUp();
	return result;
}
