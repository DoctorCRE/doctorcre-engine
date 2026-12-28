import { sql, type Transaction } from "kysely";
import type {
	DocEventKind,
	DocWorkApproveRequest,
	DocWorkRejectRequest,
	WeeklyWorkRef,
} from "../shared/doc-work.ts";
import { lockEmail, recordActivity } from "./activity/next-record.ts";
import { Refusal } from "./answer.ts";
import { collectorRecordId } from "./doc-events.ts";
import { recordWorkSignal } from "./doc-preference-learning.ts";
import { finishedVersion, partsOwned, sourceVersion } from "./doc-work.ts";
import { plainDocText, readRecordNames } from "./doc-work-text.ts";
import { LeadManagementError } from "./lead-management/ingest.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import {
	approveWeeklyTouch,
	fieldNotesTitle,
	markSentVerb,
	unsentLetter,
	weeklyLead,
} from "./opportunities/doc-weekly.ts";
import { decideProposal } from "./proposals.ts";
import { changePendingDraft } from "./reply-drafts.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { docWorkSuperseded } from "./superseded-prompts.ts";

type Tx = Transaction<DB>;
type Target = { id: string; version: string };
type Proposal = {
	id: string;
	kind: string;
	activity_kind: string | null;
	activity_id: string;
	deal_id: string | null;
	party_id: string | null;
	property_id: string | null;
	evidence: string;
	what: string | null;
	due_on: string | null;
	next_step_id: string | null;
	from_phase: string | null;
	to_phase: string | null;
	from_stage: string | null;
	to_stage: string | null;
	how_found: string | null;
	strength: string | null;
	owner_party_id: string | null;
	reason: string | null;
	routing_revision: string;
};
type Draft = {
	id: string;
	owner_user_id: string;
	revision: number;
	status: "pending";
	subject: string;
	body: string;
	email_activity_id: string;
};
type ReadyWork = {
	owner_user_id: string;
	id: string;
	kind: DocEventKind;
	record_kind: string;
	record_id: string;
	title: string;
	why_now: string;
	finished_at: string;
	source_version: string;
	source_current: boolean;
	all_parts_owned: boolean;
	proposals: Proposal[];
	drafts: Draft[];
	weekly_update: WeeklyWorkRef | null;
};

function readyWork(tx: Tx, id?: string, includeWeekly = false) {
	return sql<ReadyWork>`
		select w.id, w.owner_user_id, e.kind, e.record_kind, e.record_id, w.title, w.why_now,
			to_jsonb(w.finished_at) as finished_at, ${finishedVersion} as source_version,
			${sourceVersion()} = ${finishedVersion} as source_current,
			${partsOwned} as all_parts_owned,
			coalesce((
				select jsonb_agg(to_jsonb(p) order by p.id) from (
					select id, kind, activity_kind, activity_id, deal_id, party_id, property_id, evidence, what, due_on, next_step_id,
						from_phase, to_phase, from_stage, to_stage, how_found, strength, owner_party_id, reason, routing_revision::text
					from proposal where doc_work_id = w.id and ball_user_id = w.owner_user_id and status = 'pending'
				) p
			), '[]'::jsonb) as proposals,
			coalesce((
				select jsonb_agg(to_jsonb(d) order by d.id) from (
					select id, owner_user_id, revision, status, subject, body, email_activity_id
					from reply_draft where doc_work_id = w.id and owner_user_id = w.owner_user_id and status = 'pending'
				) d
			), '[]'::jsonb) as drafts,
			${
				includeWeekly
					? sql`case when wu.id is not null and wd.id is not null then jsonb_build_object(
						'call_id', wu.call_id,
						'update_id', wu.id,
						'deal_id', wu.deal_id,
						'deal_name', wdeal.name,
						'conversation_id', wt.conversation_id,
						'turn_id', wu.turn_id,
						'draft_version', wd.version,
						'revision', wu.revision,
						'audience', wu.audience,
						'role', wu.role,
						'recipient_name', wcontact.name,
						'address', wu.address::text
					) end`
					: sql`null::jsonb`
			} as weekly_update
		from doc_work w join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
		${
			includeWeekly
				? sql`left join weekly_update wu on e.kind = 'weekly_update'
					and wu.event_id = e.id and wu.owner_user_id = w.owner_user_id and wu.retired_at is null
				left join doc_email_draft wd on wd.id = wu.turn_id and wd.owner_user_id = wu.owner_user_id
				left join doc_turn wt on wt.id = wu.turn_id
				left join deal wdeal on wdeal.id = wu.deal_id
				left join party wcontact on wcontact.id = wu.contact_id`
				: sql``
		}
		where w.owner_user_id = knowledge_partner() and w.state = 'ready'
			${
				includeWeekly
					? sql`and e.kind not in ('weekly_call', 'outreach_followup_draft') and (e.kind <> 'weekly_update' or (wu.id is not null and wd.id is not null))`
					: sql`and e.kind not in ('weekly_call', 'weekly_update', 'outreach_followup_draft')`
			}
			${id ? sql`and w.id = ${id}` : sql`and not ${docWorkSuperseded("w", "e")}`}
		order by w.created_at, w.id
	`.execute(tx);
}

function present({
	owner_user_id: _owner,
	source_current: _sourceCurrent,
	all_parts_owned: _owned,
	weekly_update,
	...item
}: ReadyWork) {
	const value = weekly_update ? { ...item, weekly_update } : item;
	return { ...value, version: sortedHash(value) };
}

export type PendingLetter = Pick<
	ReadyWork,
	"id" | "owner_user_id" | "record_kind" | "record_id" | "title" | "why_now"
>;

export function pendingLettersSql(id?: string) {
	return sql<PendingLetter>`
		select w.id, w.owner_user_id, e.record_kind, e.record_id, w.title, w.why_now
		from doc_work w join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
		where w.owner_user_id = knowledge_partner() and ${unsentLetter}
			${id ? sql`and w.id = ${id}` : sql``}
		order by w.decided_at, w.id
	`;
}

async function pendingLetters(tx: Tx, id?: string) {
	const { rows } = await pendingLettersSql(id).execute(tx);
	return rows;
}

// Saved Field Notes can name the city twice in the address, their second line.
export function withoutRepeatedCity(notes: string) {
	const lines = notes.split("\n");
	const parts = lines[1]?.split(", ");
	if (!parts) return notes;
	const places = parts.map((part) => part.toLowerCase());
	lines[1] = parts
		.filter((_, at) => !places.includes(places[at] ?? "", at + 1))
		.join(", ");
	return lines.join("\n");
}

export async function listReadyDocWork(
	tx: Tx,
	options: { includeWeekly?: boolean } = {},
) {
	const ready = (
		await readyWork(tx, undefined, options.includeWeekly)
	).rows.map(present);
	const letters = (await pendingLetters(tx)).map(
		({ owner_user_id: _owner, ...item }) => ({
			...item,
			kind: "weekly_practice_list" as const,
			state: "approved" as const,
			version: sortedHash(item),
			proposals: [],
			drafts: [],
		}),
	);
	const names = await readRecordNames(
		tx,
		ready.flatMap(({ why_now, proposals }) => [
			why_now,
			...proposals.map(({ evidence }) => evidence),
		]),
	);
	// The version hashes the stored text, so a decision still matches what the partner reviewed.
	const plain = ready.map((item) => ({
		...item,
		why_now: plainDocText(
			item.title.startsWith(fieldNotesTitle)
				? withoutRepeatedCity(item.why_now)
				: item.why_now,
			names,
		),
		proposals: item.proposals.map((proposal) => ({
			...proposal,
			evidence: plainDocText(proposal.evidence, names),
		})),
	}));
	return { items: [...plain, ...letters] };
}

function changed(): never {
	throw new SaveRefusal(
		new Refusal(409, "version_conflict", { error: "changed" }),
	);
}

function notYours(): never {
	throw new SaveRefusal(new Refusal(404, "not_found", { error: "not_yours" }));
}

async function lockWork(tx: Tx, id: string) {
	const {
		rows: [work],
	} = await sql<{
		kind: DocEventKind;
		record_kind: string;
		record_id: string;
	}>`
		select e.kind, e.record_kind, e.record_id
		from doc_work w join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
		where w.id = ${id} and w.owner_user_id = knowledge_partner() and w.state = 'ready'
		for update of w
	`.execute(tx);
	if (work) return work;
	return unavailableWork(tx, id);
}

async function unavailableWork(tx: Tx, id: string) {
	const visible = await tx
		.selectFrom("doc_work")
		.select("id")
		.where("id", "=", id)
		.where("owner_user_id", "=", ACTING_USER)
		.executeTakeFirst();
	if (visible) return changed();
	return notYours();
}

async function lockParts(tx: Tx, id: string, sourceEmail: string | null) {
	// Proposal decisions and mail filings share the email locks ahead of proposal rows.
	const { rows } = await sql<{ message: string }>`
		select distinct coalesce(e.message_id, e.activity_id::text) as message
		from email e
		where e.activity_id = ${sourceEmail} or e.activity_id in (
			select p.activity_id from proposal p where p.doc_work_id = ${id} and p.ball_user_id = knowledge_partner()
		) order by message limit 4
	`.execute(tx);
	for (const { message } of rows) await lockEmail(tx, message);
	await tx
		.selectFrom("proposal")
		.select("id")
		.where("doc_work_id", "=", id)
		.where("ball_user_id", "=", ACTING_USER)
		.orderBy("id")
		.forUpdate()
		.execute();
	await tx
		.selectFrom("reply_draft")
		.select("id")
		.where("doc_work_id", "=", id)
		.where("owner_user_id", "=", ACTING_USER)
		.orderBy("id")
		.forUpdate()
		.execute();
}

const sourceKeys = {
	candidate: "id",
	party: "id",
	activity: "id",
	critical_date: "id",
	deal: "id",
	document: "id",
	email: "activity_id",
	marketing_inquiry: "id",
	portal_upload: "id",
} as const;

async function lockSource(tx: Tx, table: string, id: string) {
	if (table === "lead_radar_source" || table === "territory_radar_source") {
		await sql`select from ${sql.table(table)}
			where ${collectorRecordId(sql.lit(table), sql.ref("id"))} = ${id}::uuid
			limit 1 for no key update`.execute(tx);
		return;
	}
	if (!Object.hasOwn(sourceKeys, table)) return;
	const key = sourceKeys[table as keyof typeof sourceKeys];
	await sql`select from ${sql.table(table)} where ${sql.ref(key)} = ${id} limit 1 for no key update`.execute(
		tx,
	);
}

async function decisionWork(tx: Tx, target: Target) {
	const { kind, record_kind, record_id } = await lockWork(tx, target.id);
	if (
		kind === "weekly_call" ||
		kind === "weekly_update" ||
		kind === "outreach_followup_draft"
	)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", { reason: "weekly_review_required" }),
		);
	const activitySource = record_kind === "activity" || record_kind === "email";
	await lockParts(tx, target.id, activitySource ? record_id : null);
	for (const table of activitySource ? ["activity", "email"] : [record_kind])
		await lockSource(tx, table, record_id);
	const {
		rows: [work],
	} = await readyWork(tx, target.id);
	if (
		!work?.all_parts_owned ||
		!work.source_current ||
		present(work).version !== target.version
	)
		return changed();
	return work;
}

function editsById<T>(
	items: T[],
	id: (item: T) => string,
	owned: { id: string }[],
) {
	const edits = new Map(items.map((item) => [id(item), item]));
	if (
		edits.size !== items.length ||
		[...edits.keys()].some((key) => !owned.some((part) => part.id === key))
	)
		throw new SaveRefusal(new Refusal(422, "invalid_field_value"));
	return edits;
}

async function settle(tx: Tx, id: string, request?: DocWorkRejectRequest) {
	return tx
		.updateTable("doc_work")
		.set({
			state: request ? "rejected" : "approved",
			decided_at: sql<string>`now()`,
			decided_by_user_id: ACTING_USER,
			reject_reason: request?.reason ?? null,
			reject_note: request?.note ?? null,
		})
		.where("id", "=", id)
		.where("owner_user_id", "=", ACTING_USER)
		.where("state", "=", "ready")
		.returning(["id as work_id", "state", "decided_at"])
		.executeTakeFirstOrThrow();
}

async function applyWorkProposal(
	tx: Tx,
	proposal: Proposal,
	edit: DocWorkApproveRequest["step_edits"][number] | undefined,
	idempotency_key: string,
) {
	const { what, due_on } = edit ?? {};
	const saved = await decideProposal(
		tx,
		{
			idempotency_key,
			proposal_id: proposal.id,
			decision: "accept",
			...(edit && {
				edits: {
					...(what !== undefined && { what }),
					...(due_on !== undefined && { due_on }),
				},
			}),
		},
		{ docWork: true },
	).catch((error: unknown) => {
		if (
			error instanceof SaveRefusal &&
			["version_conflict", "already_decided", "not_found"].includes(
				error.refusal.error,
			)
		)
			return changed();
		throw error;
	});
	if (saved.receipt.status !== "accepted") return changed();
	return {
		...saved,
		edited: [
			...(what !== undefined && what !== proposal.what ? ["step wording"] : []),
			...(due_on !== undefined && due_on !== proposal.due_on
				? ["step due date"]
				: []),
		],
	};
}

async function editWorkDrafts(
	tx: Tx,
	drafts: Draft[],
	edits: DocWorkApproveRequest["draft_edits"],
) {
	const byId = editsById(edits, (edit) => edit.draft_id, drafts);
	const edited = new Set<string>();
	for (const draft of drafts) {
		const edit = byId.get(draft.id);
		const subject = edit?.subject ?? draft.subject;
		const body = edit?.body ?? draft.body;
		if (subject === draft.subject && body === draft.body) continue;
		await changePendingDraft(tx, draft, {
			version: draft.revision,
			subject,
			body,
		});
		if (subject !== draft.subject) edited.add("draft subject");
		if (body !== draft.body) edited.add("draft body");
	}
	return [...edited];
}

export async function approveDocWork(
	tx: Tx,
	request: DocWorkApproveRequest & { id: string },
) {
	const work = await decisionWork(tx, request);
	const stepEdits = editsById(
		request.step_edits,
		(edit) => edit.proposal_id,
		work.proposals,
	);
	const applied = [];
	for (const proposal of work.proposals)
		applied.push(
			await applyWorkProposal(
				tx,
				proposal,
				stepEdits.get(proposal.id),
				request.idempotency_key,
			),
		);
	const draftEdits = await editWorkDrafts(tx, work.drafts, request.draft_edits);
	const edited = new Set([
		...applied.flatMap((result) => result.edited),
		...draftEdits,
	]);
	if (work.kind === "weekly_practice_list") {
		const saved = await approveWeeklyTouch(tx, work).catch(weeklyConflict);
		if (!saved) return changed();
	}
	const decision = await settle(tx, work.id);
	if (edited.size)
		await recordWorkSignal(tx, "edited_before_approve", work.id, work.kind);
	const undo = applied.flatMap((result) => result.undo ?? []);
	const can_undo =
		work.kind !== "weekly_practice_list" &&
		!draftEdits.length &&
		undo.length > 0 &&
		undo.length === applied.length;
	return {
		...decision,
		proposals: applied.map((result) => result.receipt),
		can_undo,
		undo: can_undo ? undo : [],
		...(edited.size && { edit_summary: `Changed ${[...edited].join(", ")}` }),
	};
}

function weeklyConflict(error: unknown): never {
	if (error instanceof LeadManagementError) return changed();
	throw error;
}

export async function markLetterSent(
	tx: Tx,
	{ id, idempotency_key }: { id: string; idempotency_key: string },
) {
	// Approved work is immutable. Serialize different receipt keys for the same letter.
	await sql`select pg_advisory_xact_lock(hashtextextended(${markSentVerb + id},0))`.execute(
		tx,
	);
	const [letter] = await pendingLetters(tx, id);
	if (!letter) return unavailableWork(tx, id);
	const party_id = await weeklyLead(tx, letter).catch(weeklyConflict);
	if (!party_id) return changed();
	const { activity_id } = await recordActivity(tx, {
		idempotency_key,
		kind: "mail",
		about: [{ party_id }],
		summary: letter.title.replace(/^Mail /, "Mailed "),
		email: null,
		from_party_id: null,
		reached: null,
	});
	return { work_id: id, state: "sent", activity_id };
}

export async function rejectDocWork(
	tx: Tx,
	request: DocWorkRejectRequest & { id: string },
) {
	const work = await decisionWork(tx, request);
	await tx
		.updateTable("proposal")
		.set({ status: "dismissed", dismiss_reason: request.reason })
		.where("doc_work_id", "=", work.id)
		.where("ball_user_id", "=", ACTING_USER)
		.where("status", "=", "pending")
		.execute();
	for (const draft of work.drafts)
		await changePendingDraft(tx, draft, {
			version: draft.revision,
			reason: request.reason,
		});
	const decision = await settle(tx, work.id, request);
	await recordWorkSignal(tx, "rejected_work", work.id, work.kind);
	return decision;
}
