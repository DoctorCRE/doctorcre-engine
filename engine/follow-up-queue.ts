import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	autoReply,
	type Commitment,
	type MailDirection,
	readCommitment,
} from "./commitments.ts";
import {
	activeOpenDeal,
	awaitedDealMail,
	partnerAddress,
	unansweredDealMail,
} from "./deals/attention.ts";
import { selectDealState } from "./deals/next-board.ts";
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

function quietSources(tx: Tx, dealIds?: RawBuilder<string[]>) {
	return selectDealState(tx)
		.clearSelect()
		.crossJoinLateral(
			sql`(${unansweredDealMail} union all ${awaitedDealMail})`.as("quiet"),
		)
		.select([
			"d.id as deal_id",
			"d.owner_user_id",
			sql<string>`quiet.activity_id`.as("activity_id"),
			sql<string>`quiet.happened_at`.as("happened_at"),
			sql<string | null>`quiet.conversation_id`.as("conversation_id"),
			sql<MailDirection>`quiet.direction`.as("direction"),
		])
		.where(activeOpenDeal)
		.where("owner.is_account_partner", "=", true)
		.where(
			sql<boolean>`quiet.due <= (now() at time zone 'America/Chicago')::date`,
		)
		.where(sql<boolean>`exists (
			select from email_mailbox m where m.activity_id = quiet.activity_id and m.user_id = d.owner_user_id
		)`)
		.where(sql<boolean>`not exists (
			select from email e
			join email_mailbox m on m.activity_id = e.activity_id and m.user_id = d.owner_user_id
			join activity a on a.id = e.activity_id
			where e.conversation_id = quiet.conversation_id
				and (a.happened_at, a.id) > (quiet.happened_at, quiet.activity_id)
				and not ${autoReply("e")}
		)`)
		.where(sql<boolean>`not exists (
			select from document filed where filed.deal_id = d.id and filed.created_at > quiet.happened_at
		)`)
		.where(sql<boolean>`not exists (
			select from active_do_not_contact held
			join party_email pe on pe.party_id = held.party_id
			where pe.address in (
				select e.sender from email e where e.activity_id = quiet.activity_id
				union all
				select r.address from email_recipient r where r.activity_id = quiet.activity_id and r.kind = 'to'
			)
		)`)
		.$if(dealIds !== undefined, (query) =>
			query.where(sql<boolean>`d.id = any(${dealIds}::uuid[])`),
		);
}

function newestQuietSources(tx: Tx, dealIds?: RawBuilder<string[]>) {
	const unthreaded = sql`case when conversation_id is null then activity_id end`;
	return tx
		.selectFrom(quietSources(tx, dealIds).as("eligible"))
		.distinctOn(["owner_user_id", "conversation_id", unthreaded])
		.selectAll()
		.orderBy("owner_user_id")
		.orderBy("conversation_id")
		.orderBy(unthreaded)
		.orderBy("happened_at", "desc")
		.orderBy("activity_id", "desc")
		.orderBy("deal_id");
}

function unqueuedSources(tx: Tx) {
	return tx
		.selectFrom(newestQuietSources(tx).as("q"))
		.selectAll()
		.where(sql<boolean>`not exists (select from doc_judgment_job j where j.kind = 'follow_up_draft'
			and j.owner_user_id = q.owner_user_id and j.activity_id = q.activity_id)`);
}

export async function quietDealsToQueue(tx: Tx) {
	if (!(await followUpInstalled(tx))) return [];
	const {
		rows: [pending],
	} = await sql<{ deal_ids: string[] | null }>`
		select array_agg(distinct deal_id) as deal_ids from (${unqueuedSources(tx)}) pending
	`.execute(tx);
	return pending?.deal_ids ?? [];
}

export async function queueQuietDrafts(tx: Tx, dealIds: string[]) {
	if (!dealIds.length || !(await followUpInstalled(tx))) return;
	await sql`
		insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind, follow_up_deal_id)
		select owner_user_id, activity_id, gen_random_uuid(), 'follow_up_draft', deal_id
		from (${unqueuedSources(tx)}) pending
		where deal_id = any(${dealIds}::uuid[])
		on conflict (owner_user_id, activity_id) where kind = 'follow_up_draft' do nothing
	`.execute(tx);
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
			recipient.address as recipient, q.direction,
			(q.happened_at at time zone 'America/Chicago')::date::text as sent_on,
			(select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'what', s.what, 'due_on', s.due_on)
				order by s.due_on nulls last, s.id), '[]')
				from next_step s where s.deal_id = q.deal_id and s.owner_party_id = q.owner_user_id
					and s.status = 'open' and s.item_title is null) as open_steps,
			sha256(convert_to(jsonb_build_array(q.deal_id, q.owner_user_id, q.activity_id,
				q.happened_at, q.conversation_id, q.direction, e.sender, e.subject, coalesce(e.authored, e.body))::text, 'UTF8')) as hash
		from (${newestQuietSources(tx, dealIds)}) q
		join email e using (activity_id)
		cross join lateral (
			select e.sender::text as address where q.direction = 'inbound'
			union all
			(select r.address::text from email_recipient r
			where q.direction = 'sent' and r.activity_id = e.activity_id and r.kind = 'to'
				and not ${partnerAddress("r.address")}
			order by r.position limit 1)
		) recipient
		where q.owner_user_id = ${owner} and q.activity_id = ${activity}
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
				null::text as sent_on, null::jsonb as open_steps, null::bytea as hash
			union all
			select candidate.id, candidate.created_at, input.*
			from scanned previous
			cross join lateral (
				select id, created_at, follow_up_deal_id, owner_user_id, activity_id
				from doc_judgment_job
				where kind = 'follow_up_draft' and (state in ('queued', 'working')
						or state = 'answered' and (result ->> 'hold_until')::date <= (now() at time zone 'America/Chicago')::date)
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
				scanned.sent_on, scanned.open_steps, scanned.hash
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
		input: { subject, body, recipient, direction, sent_on, open_steps, hash },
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
	return { ...recorded, draft_id: draft.id };
}

class ExpiredFollowUp extends Error {}

export async function finishFollowUp(
	tx: Tx,
	claim: FollowUpClaim,
	outcome: FollowUpOutcome,
	needsReview: () => Promise<boolean>,
) {
	const job = tx.updateTable("doc_judgment_job").where("id", "=", claim.id);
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

	let result = null;
	if (outcome.kind === "answered") {
		await sql`
			select from email e join activity a on a.id = e.activity_id
			where e.activity_id = ${claim.activity_id}
			for share of e, a
		`.execute(tx);
		const input = await quietInput(tx, claim);
		const reply = followUpReply.safeParse(outcome.reply).data;
		if (
			reply &&
			input?.hash.equals(claim.input.hash) &&
			input.recipient === claim.input.recipient &&
			!(await needsReview())
		)
			result =
				"none" in reply
					? { claim_id: claim.claim_id, none: true as const }
					: await recordCommitment(tx, claim, input, reply);
	}
	const saved = await job
		.where(liveLease)
		.set({ state: result ? "answered" : "failed", result, ...clearLease })
		.executeTakeFirst();
	// A lease can expire while waiting on the draft scope, so roll back any draft in this transaction.
	if (!saved.numUpdatedRows) throw new ExpiredFollowUp();
	return result;
}
