import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type About,
	decideAutomaticFiling,
	eligibleMailLinks,
	hasFiledFacts,
	storedSelfNote,
} from "./activity/filing-evidence.ts";
import {
	askWhereToFile,
	filingDestination,
	saveFilingJudgment,
} from "./activity/filing-judgment.ts";
import {
	introductionMail,
	saveIntroductions,
	validateIntroductions,
} from "./activity/introduction-judgment.ts";
import { linkActivity, lockEmail } from "./activity/next-record.ts";
import type { JsonObject } from "./database.d.ts";
import {
	addressedToOthers,
	type judgmentClaimSchema,
	type MailRecipients,
} from "./doc-judgment-prompt.ts";
import { docLinkOwnerTransaction, recordDocPoll } from "./doc-link.ts";
import { DocNotices, recordDocWorkReady } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";

export const clearJudgmentClaim = {
	claim_id: null,
	claim_until: null,
	claim_source_hash: null,
};
const unexpired = sql<boolean>`claim_until > clock_timestamp()`;
export const sourceHash = sql`sha256(convert_to(jsonb_build_array(e.subject, e.body)::text, 'UTF8'))`;
export const judgmentStorage = sql<{ installed: boolean }>`
	select to_regclass('next.doc_judgment_job') is not null as installed
`;

export type JudgmentKind = z.infer<typeof judgmentClaimSchema>["kind"];
export type JudgmentInput = {
	kind: JudgmentKind;
	activity_id: string;
	subject: string;
	body: string;
	destinations: z.infer<typeof filingDestination>[];
	recipients: MailRecipients;
};

export const judgmentInput = sql`j.kind, j.activity_id, e.subject, e.body,
	coalesce((select jsonb_agg(jsonb_build_object(
		'kind', case when deal_id is null then 'vendor' else 'deal' end,
		'id', coalesce(deal_id, vendor_id)
	) order by position) from doc_judgment_destination where job_id = j.id), '[]') as destinations,
	(select jsonb_build_object(
		'partner_cc_only', coalesce(bool_or(r.partner) filter (where r.kind = 'cc'), false)
			and not coalesce(bool_or(r.partner) filter (where r.kind = 'to'), false),
		'to_count', count(*) filter (where r.kind = 'to'),
		'sender_is_other_partner', exists (
			select from party_email pe join app_user u on u.id = pe.party_id
			where pe.address = e.sender and u.is_account_partner and u.id <> j.owner_user_id
		)
	) from (
		select er.kind, exists (
			select from party_email pe where pe.party_id = j.owner_user_id and pe.address = er.address
		) as partner
		from email_recipient er where er.activity_id = j.activity_id
	) r) as recipients`;

const judgmentOutcome = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("answered"), result: z.unknown() }),
	z.strictObject({
		kind: z.enum(["failed", "startup_failed", "signed_out", "plan_limited"]),
	}),
]);
const text = z
	.string()
	.trim()
	.min(1)
	.refine((value) => value.isWellFormed() && !value.includes("\0"));
const quote = z
	.string()
	.min(1)
	.refine((value) => value.isWellFormed() && !value.includes("\0"));
const summaryResult = z.strictObject({
	summary: text.refine((value) => [...value].length <= 300),
	action_title: text.refine((value) => [...value].length <= 90).nullable(),
	quote,
});
const filingResult = z.strictObject({
	facts: z.array(
		z.strictObject({ destination: filingDestination, text, quote }),
	),
});

const splitResult = z.strictObject({ authored: z.array(text) });

// The sender's paragraphs must appear in the body in order; the rest of the body is the earlier text.
export function splitBody(body: string, paragraphs: string[]) {
	const rest: string[] = [];
	let at = 0;
	for (const paragraph of paragraphs) {
		const start = body.indexOf(paragraph, at);
		if (start < 0) return undefined;
		rest.push(body.slice(at, start));
		at = start + paragraph.length;
	}
	rest.push(body.slice(at));
	return {
		authored: paragraphs.join("\n\n"),
		history: rest
			.map((part) => part.trim())
			.filter(Boolean)
			.join("\n\n"),
	};
}

export async function validateJudgment(
	tx: Transaction<DB>,
	outcome: unknown,
	work: JudgmentInput,
) {
	const quotesEmail = (quote: string) =>
		work.body.includes(quote) || work.subject.includes(quote);
	if (work.kind === "introduction") {
		const context = await introductionMail(tx, work.activity_id);
		return context && validateIntroductions(outcome, context, quotesEmail);
	}
	if (work.kind === "email_split") {
		const result = splitResult.safeParse(outcome).data;
		return result && splitBody(work.body, result.authored);
	}
	if (work.kind === "email_summary") {
		const result = summaryResult.safeParse(outcome).data;
		if (!result || !quotesEmail(result.quote)) return undefined;
		return addressedToOthers(work.recipients)
			? { ...result, action_title: null }
			: result;
	}
	const result = filingResult.safeParse(outcome).data;
	if (
		new Set(
			result?.facts
				.filter(({ destination }) => destination.kind === "deal")
				.map(({ destination }) => destination.id),
		).size > 1
	)
		return undefined;
	return result?.facts.every(
		({ destination, quote }) =>
			work.destinations.some(
				({ kind, id }) => kind === destination.kind && id === destination.id,
			) && quotesEmail(quote),
	)
		? result
		: undefined;
}

export async function finishDocJudgment(
	tx: Transaction<DB>,
	owner: string,
	claim_id: string,
	payload: unknown,
) {
	const { data: outcome } = judgmentOutcome.safeParse(payload);
	return outcome ? saveDocJudgment(tx, owner, claim_id, outcome) : 400;
}

export function completeJudgment(
	tx: Transaction<DB>,
	state: "queued" | "answered" | "failed",
	result: JsonObject | null,
) {
	return tx
		.updateTable("doc_judgment_job")
		.set({ state, ...clearJudgmentClaim, result });
}

export async function failJudgment(
	tx: Transaction<DB>,
	eligible: RawBuilder<boolean>,
) {
	const failed = await completeJudgment(tx, "failed", null)
		.where("state", "=", "working")
		.where(eligible)
		.returning([
			"id",
			"owner_user_id",
			"kind",
			"activity_id",
			sql<
				string | null
			>`(select e.message_id from email e where e.activity_id = doc_judgment_job.activity_id)`.as(
				"message_id",
			),
		])
		.executeTakeFirst();
	if (failed?.kind === "email_filing") {
		await fileWithoutJudgment(tx, failed);
		// The next claim in this poll needs the partner's access.
		await sql`select set_config('engine.job', '', true)`.execute(tx);
	} else if (failed) await recordFailedAttempt(tx, failed);
	return failed;
}

// The job table has no attempt count, so the run ledger holds one row for each failed attempt.
export const judgmentRun = (id: RawBuilder<unknown>) =>
	sql<string>`'doc_judgment.' || ${id}`;
const MAX_ATTEMPTS = 3;
const FIRST_RETRY_MINUTES = 15;

async function recordFailedAttempt(
	tx: Transaction<DB>,
	job: { id: string; owner_user_id: string },
) {
	await sql`select set_config('engine.job', 'job_health', true)`.execute(tx);
	await sql`
		insert into job_run (job_name, source, owner_user_id, started_at, finished_at, outcome, failure_kind)
		values (${judgmentRun(sql`${job.id}::text`)}, 'mac_job', ${job.owner_user_id},
			statement_timestamp(), statement_timestamp(), 'failed', 'judgment_failed')
		on conflict do nothing
	`.execute(tx);
	await sql`select set_config('engine.job', '', true)`.execute(tx);
}

// Retries wait 15 minutes, then an hour. A job with no recorded attempt could never run, so it stays failed.
async function requeueFailedJudgments(tx: Transaction<DB>, owner: string) {
	const { rows } = await sql<{ id: string }>`
		update doc_judgment_job j set state = 'queued'
		from (
			select job_name, count(*)::int as attempts, max(finished_at) as failed_at
			from job_run where owner_user_id = ${owner} and starts_with(job_name, 'doc_judgment.')
			group by job_name
		) run
		where j.owner_user_id = ${owner} and j.state = 'failed' and run.job_name = ${judgmentRun(sql`j.id`)}
			and run.attempts < ${MAX_ATTEMPTS}
			and run.failed_at <= statement_timestamp()
				- ${FIRST_RETRY_MINUTES} * interval '1 minute' * power(4, run.attempts - 1)
		returning j.id
	`.execute(tx);
	for (const { id } of rows) recordDocWorkReady(tx, id, "mail");
}

export async function retryFailedJudgments(
	connection: string,
	binding?: LiveChannelBinding,
) {
	const partners = await nextTransaction(connection, "job", (tx) =>
		tx
			.selectFrom("app_user")
			.select("id")
			.where("is_account_partner", "=", true)
			.orderBy("id")
			.execute(),
	);
	for (const { id } of partners) {
		const live = new DocNotices(binding);
		await live.afterCommit(
			docLinkOwnerTransaction(
				connection,
				id,
				live.watch((tx) => requeueFailedJudgments(tx, id)),
			),
		);
	}
}

export async function fileWithoutJudgment(
	tx: Transaction<DB>,
	job: { id: string; activity_id: string; message_id: string | null },
) {
	const source = job.activity_id;
	await lockEmail(tx, job.message_id ?? source);
	const sourceId = sql.val(source);
	const {
		rows: [mail],
	} = await sql<{ vendor_filed: boolean; destinations: About[] }>`
		select ${hasFiledFacts(sourceId)} as vendor_filed,
			(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('deal_id', deal_id, 'party_id', vendor_id)))
				from doc_judgment_destination where job_id = ${job.id}) as destinations
		from activity where id = ${source} and not exists (
			select from lead_email_source where activity_id = ${source}
		)
		and not ${storedSelfNote(sourceId, ACTING_USER)}
		and not ${hasFiledFacts(sourceId, true)} and not exists (
			select from proposal settled where settled.activity_id = ${source}
				and settled.kind in ('file_to_deal', 'possible_new_deal')
				and settled.status in ('accepted', 'dismissed')
		)
	`.execute(tx);
	if (!mail) return;
	let { destinations } = mail;
	await sql`select set_config('engine.job', 'mail_capture', true)`.execute(tx);
	if (destinations.some((d) => "deal_id" in d)) {
		const decision = await decideAutomaticFiling(tx, source, null);
		if (decision.outcome === "file")
			await linkActivity(
				tx,
				source,
				[{ deal_id: decision.dealId }],
				"judgment",
			);
		if (decision.outcome !== "review")
			destinations = destinations.filter((d) => "party_id" in d);
	}
	if (mail.vendor_filed) return;
	const offers = await eligibleMailLinks(tx, source, destinations, true);
	if (!offers.length) return;
	const deal = offers.some((d) => "deal_id" in d);
	const vendor = offers.some((d) => "party_id" in d);
	await askWhereToFile(
		tx,
		source,
		deal && vendor ? "both" : vendor ? "vendor" : "deal",
	);
}

type StoredJudgmentJob = JudgmentInput & {
	id: string;
	source_hash: string;
	message_id: string | null;
	authored: string | null;
	history: string | null;
};
type ValidatedJudgment = NonNullable<
	Awaited<ReturnType<typeof validateJudgment>>
>;
type JudgmentSaveOutcome = z.infer<typeof judgmentOutcome> | { kind: "queued" };

function isBlockedOutcome(
	kind: JudgmentSaveOutcome["kind"],
): kind is "startup_failed" | "signed_out" | "plan_limited" {
	return (
		kind === "startup_failed" ||
		kind === "signed_out" ||
		kind === "plan_limited"
	);
}

async function applyJudgmentOutcome(
	tx: Transaction<DB>,
	owner: string,
	job: StoredJudgmentJob,
	kind: JudgmentSaveOutcome["kind"],
	state: "queued" | "answered" | "failed",
	result: ValidatedJudgment | null,
) {
	if (state === "queued") recordDocWorkReady(tx, job.id, "mail");
	if (job.kind === "email_filing" && state !== "queued")
		await saveFilingJudgment(
			tx,
			job,
			result && "facts" in result ? result.facts : [],
		);
	if (result && "introductions" in result)
		await saveIntroductions(tx, job.id, result);
	const summary = result && "summary" in result ? result : null;
	const split = result && "authored" in result ? result : null;
	if (summary || split)
		await sql`select set_config('engine.job', 'mail_capture', true)`.execute(
			tx,
		);
	if (split)
		await tx
			.updateTable("email")
			.set(split)
			.where("activity_id", "=", job.activity_id)
			.where("authored", "is", null)
			.execute();
	if (summary) {
		await sql`
			select record_email_summary(${job.activity_id}, ${job.source_hash}, 'doc-link.email-summary.v1',
				'available', ${summary.summary}, jsonb_build_object(
					'action_title', ${summary.action_title}::text, 'quote', ${summary.quote}::text,
					'job_id', ${job.id}::uuid, 'job', 'mail_capture'
				), clock_timestamp())
			where not exists (select from email_current_summary where activity_id = ${job.activity_id})
		`.execute(tx);
	}
	if (isBlockedOutcome(kind))
		await recordDocPoll(tx, owner, {
			mail: kind === "startup_failed" ? null : kind,
		});
}

export async function saveDocJudgment(
	tx: Transaction<DB>,
	owner: string,
	claim_id: string,
	outcome: JudgmentSaveOutcome,
) {
	const {
		rows: [storage],
	} = await judgmentStorage.execute(tx);
	if (!storage?.installed) return 404;
	if (outcome.kind === "failed") {
		const failed = await failJudgment(
			tx,
			sql<boolean>`owner_user_id = ${owner} and claim_id = ${claim_id} and ${unexpired}`,
		);
		return failed ? 204 : 404;
	}
	const {
		rows: [job],
	} = await sql<StoredJudgmentJob>`
		select j.id, e.message_id, e.authored, e.history, 'sha256:' || encode(j.claim_source_hash, 'hex') as source_hash,
			${judgmentInput}
		from doc_judgment_job j join email e using (activity_id)
		where j.owner_user_id = ${owner} and j.claim_id = ${claim_id} and ${unexpired}
		  and (j.claim_source_hash = ${sourceHash} or ${outcome.kind} <> 'answered')
		limit 1
	`.execute(tx);
	if (!job) return 404;
	const result =
		outcome.kind === "answered"
			? await validateJudgment(tx, outcome.result, job)
			: null;
	if (result === undefined) {
		if (job.kind === "email_filing") await saveFilingJudgment(tx, job, []);
		return 422;
	}
	if (result && "summary" in result)
		await sql`select pg_advisory_xact_lock(hashtextextended(${`email summary ${job.activity_id}`}, 0))`.execute(
			tx,
		);

	const { kind } = outcome;
	const state = isBlockedOutcome(kind) ? "queued" : kind;
	const saved = await completeJudgment(tx, state, result)
		.where("id", "=", job.id)
		.where("claim_id", "=", claim_id)
		.where(unexpired)
		.where(sql<boolean>`(${kind} <> 'answered' or exists (
			select 1 from email e
			where e.activity_id = doc_judgment_job.activity_id and ${sourceHash} = claim_source_hash
		))`)
		.executeTakeFirst();
	if (!saved.numUpdatedRows) return 404;
	await applyJudgmentOutcome(tx, owner, job, kind, state, result);
	return 204;
}
