import { sql, type Transaction } from "kysely";
import type { DraftRewriteTarget, DraftText } from "../shared/doc.ts";
import type {
	DocEventKind,
	DocWorkClaimPayload,
	docWorkLegacySignals,
} from "../shared/doc-work.ts";
import { emailInput, rewriteInput, rewriteText } from "./doc-rewrite-prompt.ts";
import type { DB } from "./next-database.d.ts";
import { sortedHash } from "./save.ts";

type Tx = Transaction<DB>;
type Direction = "shorter_drafts_for" | "shorter_drafts_against";
type Signal =
	| Direction
	| "rewrite_kept"
	| (typeof docWorkLegacySignals)[number];
const owner = sql<string>`next.knowledge_partner()`;
const lengthLock = sql`pg_advisory_xact_lock(hashtextextended('doc draft length ' || ${owner}::text, 0))`;

export const docWorkApproveVerb = "doc-work-approve";

export async function recordWorkSignal(
	tx: Tx,
	signal: "rejected_work" | "edited_before_approve",
	workId: string,
	kind: DocEventKind,
) {
	await sql`
		insert into doc_preference_signal (signal, source_action_id, job_kind)
		values (${signal}, ${`${signal}/${workId}`}, ${kind})
	`.execute(tx);
}

export async function recentWorkSignals(
	tx: Tx,
	kind: DocEventKind,
	subject?: {
		deal_id?: string | null | undefined;
		sender?: string | null | undefined;
	},
) {
	const { rows } = await sql<DocWorkClaimPayload["signals"][number]>`
		with feedback as (
			select s.signal, s.source_action_id, s.observed_at, w.reject_reason, w.reject_note, receipt.edit_summary,
				case
					when lower(btrim(em.sender)) = lower(btrim(${subject?.sender ?? null}::text)) then 1
					when coalesce(
						case when e.record_kind = 'deal' then e.record_id end,
						cd.deal_id, f.deal_id, u.deal_id, linked.deal_id
					) = ${subject?.deal_id ?? null}::uuid then 2
					when s.job_kind = ${kind} then 3
				end as priority
			from doc_preference_signal s
			join doc_work w on w.owner_user_id = s.user_id and w.id = case
				when s.signal in ('rejected_work', 'edited_before_approve') then split_part(s.source_action_id, '/', 2)::uuid
			end
			join doc_event e on e.id = w.event_id and e.owner_user_id = s.user_id
			left join email_mailbox m on e.record_kind in ('email', 'activity')
				and m.activity_id = e.record_id and m.user_id = s.user_id
			left join email em on em.activity_id = m.activity_id
			left join critical_date cd on e.record_kind = 'critical_date' and cd.id = e.record_id
			left join document f on e.record_kind = 'document' and f.id = e.record_id
			left join portal_upload u on e.record_kind = 'portal_upload' and u.id = e.record_id
			left join lateral (
				select aa.deal_id from activity_about aa left join deal d on d.id = aa.deal_id
				where e.record_kind in ('email', 'activity') and aa.activity_id = e.record_id and aa.deal_id is not null
				order by (e.kind = 'deal_note_added' and aa.deal_id::text = split_part(e.occurrence_key, ':', 3)) desc,
					(d.owner_user_id = s.user_id) desc nulls last, aa.deal_id
				limit 1
			) linked on true
			left join lateral (
				select r.answer->>'edit_summary' as edit_summary from save_receipt r
				where s.signal = 'edited_before_approve' and r.knowledge_user_id = s.user_id
					and r.verb = ${docWorkApproveVerb} and r.answer->>'work_id' = w.id::text
					and nullif(btrim(r.answer->>'edit_summary'), '') is not null
				order by r.created_at desc, r.idempotency_key
				limit 1
			) receipt on true
			where s.user_id = ${owner} and (
				(s.signal = 'rejected_work' and w.state = 'rejected' and (w.reject_reason is not null or w.reject_note is not null))
				or receipt.edit_summary is not null
			)
		)
		select signal, source_action_id, to_jsonb(observed_at) as observed_at, reject_reason, reject_note, edit_summary,
			case priority when 1 then 'sender' when 2 then 'deal' when 3 then 'kind' end as match
		from feedback where priority is not null
		order by priority, feedback.observed_at desc, source_action_id, signal limit 10
	`.execute(tx);
	return rows;
}

export async function docWorkPauseOffers(tx: Tx) {
	const { rows } = await sql<{ job_kind: DocEventKind }>`
		select s.job_kind
		from doc_preference_signal s
		join doc_work w on w.owner_user_id = s.user_id and s.source_action_id = 'rejected_work/' || w.id::text
		where s.user_id = ${owner} and s.signal = 'rejected_work'
			and s.observed_at >= now() - interval '30 days' and s.observed_at <= now()
			and w.state = 'rejected' and w.reject_reason = 'not_needed'
		group by s.job_kind having count(*) >= 3
		order by s.job_kind
	`.execute(tx);
	return { offers: rows };
}

export function lockDraftLength(tx: Tx) {
	return sql`select ${lengthLock}`.execute(tx);
}

export async function recordSignal(
	tx: Tx,
	signal: Signal,
	source: string,
	stepOwner?: string | null,
) {
	const eligible =
		stepOwner === undefined
			? sql`${owner} is not null`
			: sql`${owner} = ${stepOwner}::uuid`;
	await sql`
		with partner as materialized (select ${lengthLock} where ${eligible})
		insert into doc_preference_signal (signal, source_action_id)
		select ${signal}, ${source.toLowerCase()} from partner
		on conflict do nothing
	`.execute(tx);
}

const tooShort = new Set([
	"too short",
	"reply too short",
	"draft too short",
	"too brief",
	"needs more detail",
]);
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
export function replyDrop(reason: string) {
	const words = normalize(reason)
		.replace(/\s+/gu, " ")
		.trim()
		.replace(/[.!?]$/, "")
		.trimEnd();
	return tooShort.has(words) ? "drop_reply_too_short" : "drop_reply";
}

const shorterCues = [
	"shorter",
	"make it shorter",
	"keep it short",
	"keep it shorter",
	"keep it brief",
	"make it brief",
	"be concise",
	"make it concise",
	"shorten it",
	"shorten the draft",
	"shorten the reply",
];
const longer = new Set([
	"longer",
	"make it longer",
	"don't shorten it",
	"do not shorten it",
	"add more detail",
	"keep the details",
	"make it more detailed",
]);
function intent(instruction: string): Direction | null {
	const clauses = normalize(instruction)
		.replace(/[‘’]/g, "'")
		.split(/[,;.!?\r\n]/)
		.map((s) =>
			s
				.trim()
				.replace(/\s+/gu, " ")
				.replace(/^please /, ""),
		);
	const short = clauses.some((s) => shorterCues.includes(s));
	const long = clauses.some((s) => longer.has(s));
	if (short === long) return null;
	if (long) return "shorter_drafts_against";
	for (const clause of clauses) {
		const negated = clause.split(/\b(?:not|never|don't|do not) /).slice(1);
		if (
			negated.some((part) =>
				shorterCues.some((cue) => part === cue || part.startsWith(`${cue} `)),
			)
		)
			return null;
	}
	return "shorter_drafts_for";
}

function tokens(text: string) {
	return text.length <= 20000
		? (normalize(text).match(/[\p{L}\p{N}]+/gu) ?? [])
		: [];
}

function direction(before: number, after: number): Direction | null {
	const delta = after - before;
	if (!before || !after || Math.abs(delta) < 5 || Math.abs(delta) * 5 < before)
		return null;
	return delta < 0 ? "shorter_drafts_for" : "shorter_drafts_against";
}

function retained(preview: string[], accepted: string[]) {
	const counts = new Map<string, number>();
	for (const word of preview) counts.set(word, (counts.get(word) ?? 0) + 1);
	let overlap = 0;
	for (const word of accepted) {
		const count = counts.get(word);
		if (count) {
			counts.set(word, count - 1);
			overlap++;
		}
	}
	return overlap * 5 >= Math.max(preview.length, accepted.length) * 4;
}

export const retainedRewrite = sql<boolean>`created_at > clock_timestamp() - interval '1 day'`;

async function rewriteSignal(
	tx: Tx,
	id: string,
	target: DraftRewriteTarget,
	accepted: string[],
	change: Direction | null,
) {
	// Claim and finish lock the rewrite before the draft. Acceptance already holds the draft.
	const row = await tx
		.selectFrom("doc_draft_rewrite")
		.select(["input", "result", "writing"])
		.where("id", "=", id)
		.where("owner_user_id", "=", owner)
		.where("target", "=", target)
		.where("state", "=", "answered")
		.where(retainedRewrite)
		.executeTakeFirst();
	const input = (row?.writing ? emailInput : rewriteInput).safeParse(
		row?.input,
	).data;
	const answer = rewriteText.safeParse(row?.result).data;
	if (!input || !answer) return null;
	const preview = tokens(answer.body);
	const original = tokens(input.body);
	if (!preview.length || !original.length || !retained(preview, accepted))
		return null;
	return change &&
		intent(input.instruction) === change &&
		direction(original.length, preview.length) === change &&
		direction(original.length, accepted.length) === change
		? change
		: "rewrite_kept";
}

type Target =
	| Exclude<DraftRewriteTarget, { kind: "local" }>
	| { kind: "local"; editor_id: string; draft_id: string };

export async function learnDraft(
	tx: Tx,
	target: Target,
	revision: string | number,
	before: DraftText,
	after: DraftText,
	rewriteId: string | null | undefined,
) {
	if (
		rewriteId === undefined ||
		(before.subject === after.subject && before.body === after.body)
	)
		return;
	const original = tokens(before.body);
	const accepted = tokens(after.body);
	if (!original.length || !accepted.length) return;
	const change = direction(original.length, accepted.length);
	const previewTarget =
		target.kind === "local"
			? { kind: target.kind, editor_id: target.editor_id }
			: target;
	const signal =
		rewriteId === null
			? change
			: await rewriteSignal(tx, rewriteId, previewTarget, accepted, change);
	if (!signal) return;
	const kind = target.kind === "local" ? "reply" : target.kind;
	const id = target.kind === "daily" ? target.enrollment_id : target.draft_id;
	const source = `${kind}/${id}/${revision}`;
	await recordSignal(tx, signal, rewriteId ? `${source}/${rewriteId}` : source);
}

type Example = {
	kind: "reply" | "daily" | "doc_email";
	date: string;
	source_action_id: string;
	observed_at: string;
};

async function recentExamples(tx: Tx) {
	const { rows } = await sql<Example>`
		with instant as (select clock_timestamp() as at), recent as (
			select signal, source_action_id, observed_at,
				split_part(source_action_id, '/', 1) as kind, split_part(source_action_id, '/', 2) as draft
			from doc_preference_signal, instant
			where user_id = ${owner} and observed_at > instant.at - interval '30 days' and observed_at <= instant.at
				and signal in ('shorter_drafts_for', 'shorter_drafts_against', 'drop_reply_too_short')
		), positive as (
			select distinct on (kind, draft) kind, source_action_id, observed_at
			from recent where signal = 'shorter_drafts_for'
				and observed_at > coalesce((select max(observed_at) from recent where signal <> 'shorter_drafts_for'), '-infinity')
			order by kind, draft, observed_at desc, source_action_id
		)
		select kind, (observed_at at time zone 'America/Chicago')::date::text as date,
			source_action_id, observed_at::text as observed_at
		from positive order by positive.observed_at desc, source_action_id limit 3
	`.execute(tx);
	return rows;
}

type LengthState = {
	user_id: string;
	value: string | null;
	effective: string;
	preference_revision: string | null;
	decision: "used" | "undone" | "dismissed" | null;
	applied_revision: string | null;
	prior_value: string | null;
};

export async function learningState(tx: Tx) {
	const {
		rows: [row],
	} = await sql<LengthState>`
		select ${owner} as user_id, p.value, coalesce(p.value, k.default_value) as effective,
			l.preference_revision, l.decision, l.applied_revision, l.prior_value
		from doc_preference_key k
		left join doc_preference p on p.key = k.key and p.owner_user_id = ${owner}
		left join doc_preference_learning l on l.user_id = ${owner}
		where k.key = 'draft_length' and ${owner} is not null
		limit 1
	`.execute(tx);
	return row;
}

export async function suggestion(tx: Tx, row: LengthState | undefined) {
	if (!row) return null;
	const lesson = "shorter_drafts" as const;
	if (
		row.decision === "used" &&
		row.applied_revision &&
		row.preference_revision === row.applied_revision &&
		row.value === "short"
	)
		return {
			lesson,
			state: "applied" as const,
			applied_revision: row.applied_revision,
		};
	if (row.decision || row.effective === "short") return null;
	const evidence = await recentExamples(tx);
	if (evidence.length !== 3) return null;
	return {
		lesson,
		state: "offered" as const,
		offer_version: sortedHash({
			lesson,
			owner: row.user_id,
			preference_revision: row.preference_revision,
			evidence: evidence.map(({ source_action_id, observed_at }) => ({
				source_action_id,
				observed_at,
			})),
		}),
		examples: evidence.map(({ kind, date }) => ({ kind, date })),
	};
}
