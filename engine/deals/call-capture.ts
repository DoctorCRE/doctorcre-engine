import { createHmac } from "node:crypto";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { HandledCall, HandledState } from "../../shared/doc-handled.ts";
import { recordActivity } from "../activity/next-record.ts";
import { isoMillis, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import { storeProposal } from "../proposals.ts";
import { isInstant, isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import { readCallContext } from "./call-context.ts";
import {
	applyCapturedStep,
	callReportInsert,
	capturedNote,
	capturedStepIsCurrent,
	undoCapturedNote,
	undoCapturedStep,
} from "./call-effects.ts";
import {
	applyCapturedPhase,
	capturedPhaseIsCurrent,
	undoAutomaticPhaseMove,
} from "./next-change.ts";

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const dealIds = z.array(uuid).min(1).max(50).refine(unique);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const isCallEffectKey = (value: unknown): value is string =>
	typeof value === "string" && /^[a-zA-Z0-9_:-]{1,100}$/.test(value);
const effectKey = z.string().refine(isCallEffectKey);
const undoableCall = sql`e.applied is not null and e.kind in ('phase_move', 'next_step', 'log_call')`;
const text = (max: number) => z.string().max(max).refine(isStoredText);
const day = z.string().refine(isCalendarDate);
const claimInput = z.strictObject({
	started_at: z.string().refine(isInstant),
	deal_ids: dealIds,
});
const effect = { effect_key: effectKey, deal_id: uuid };
const evidence = {
	...effect,
	evidence: text(500),
	automatic: z.literal(true).optional(),
};
const candidate = z.discriminatedUnion("kind", [
	z.strictObject({
		...evidence,
		kind: z.literal("log_call"),
		what: text(4000),
	}),
	z.strictObject({
		...evidence,
		kind: z.literal("next_step"),
		what: text(2000),
		owner: text(80).optional(),
		due_on: day.optional(),
	}),
	z.strictObject({
		...evidence,
		kind: z.literal("phase_move"),
		to: text(80),
		on: day.optional(),
		reason: text(500).optional(),
	}),
	z.strictObject({
		...effect,
		kind: z.literal("email_draft"),
		recipient_party_id: uuid,
		content_hash: hash,
	}),
]);
const uploadInput = z.strictObject({
	consent: z.literal("all_participants"),
	transfer_hash: hash,
	candidates: z
		.array(candidate)
		.max(200)
		.refine((items) => unique(items.map(({ effect_key }) => effect_key))),
});
const purpose = z.strictObject({
	deal_id: uuid,
	todo_key: z.string().regex(/^[a-z][a-z0-9_]*$/),
	participant_party_ids: z.array(uuid).min(1),
});
const reportInput = z
	.strictObject({
		transfer_hash: hash,
		deal_ids: dealIds,
		summary: text(12000).nullable(),
		consent: z.enum(["all_participants", "not_obtained"]).optional(),
		purposes: z
			.array(purpose)
			.refine((items) =>
				unique(items.map(({ deal_id, todo_key }) => `${deal_id}:${todo_key}`)),
			)
			.optional(),
	})
	.refine(
		({ consent, purposes }) => purposes === undefined || consent !== undefined,
		{
			path: ["consent"],
		},
	);
const draftDecision = z.strictObject({
	content_hash: hash,
	decision: z.enum(["approve", "dismiss"]),
});

type Capture = {
	started_at: string;
	scope_hash: string;
	transfer_hash: string | null;
	candidates_hash: string | null;
	report_hash: string | null;
	activity_id: string | null;
	filed_deal_ids: string[] | null;
};
type Candidate = z.infer<typeof candidate>;
type Door = Context<NextSaveEnv>;
type CaptureReply<T> = { body: T; status?: 200 | 201 };
type CallProposal = Exclude<Candidate, { kind: "email_draft" }>;
type Applied =
	| { kind: "log_call"; activity_id: string }
	| ({ kind: "phase_move"; to: string } & NonNullable<
			Awaited<ReturnType<typeof applyCapturedPhase>>
	  >)
	| ({ kind: "next_step"; what: string } & NonNullable<
			Awaited<ReturnType<typeof applyCapturedStep>>
	  >);

function unique(values: string[]) {
	return new Set(values).size === values.length;
}

const stop = (status: 403 | 404 | 409 | 422, code: Refusal["error"]): never => {
	throw new SaveRefusal(new Refusal(status, code));
};

async function captureAnswer<T>(
	c: Door,
	mode: "save" | "job",
	run: (tx: Transaction<DB>, source: string) => Promise<CaptureReply<T>>,
) {
	const source = c.req.param("source");
	if (!isUuid(source)) return refuse(c, new Refusal(404, "not_found"));
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const result = await nextTransaction(
			writer.connectionString,
			mode,
			async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return run(tx, source.toLowerCase());
			},
		);
		return c.json(result.body, result.status ?? 200, {
			"Cache-Control": "no-store",
		});
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("call capture failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

async function saveCapture<T, R>(
	c: Door,
	schema: z.ZodType<T>,
	run: (
		tx: Transaction<DB>,
		source: string,
		body: T,
	) => Promise<CaptureReply<R>>,
) {
	const input = schema.safeParse(await c.req.json().catch(() => undefined));
	if (!input.success) {
		const fields = [
			...new Set(input.error.issues.map((issue) => issue.path.join("."))),
		];
		const invalidPurpose = input.error.issues.some(
			({ path }) => path[0] === "consent" || path[0] === "purposes",
		);
		return refuse(
			c,
			new Refusal(invalidPurpose ? 422 : 400, "invalid_field_value", {
				fields,
			}),
		);
	}
	return captureAnswer(c, "save", (tx, source) => run(tx, source, input.data));
}

const claimHash = (c: Door) =>
	sortedHash({ claim: c.req.header("Capture-Claim")?.toLowerCase() ?? "" });

async function ownedCapture(
	tx: Transaction<DB>,
	source: string,
	claim: string,
	lock = false,
) {
	const {
		rows: [capture],
	} = await sql<Capture>`
		select started_at::text, scope_hash, transfer_hash, candidates_hash, report_hash, activity_id, filed_deal_ids
		from call_capture_session
		where source_session_id = ${source} and owner_user_id = ${ACTING_USER} and claim_hash = ${claim}
		${lock ? sql`for update` : sql``}
	`.execute(tx);
	return capture ?? stop(404, "not_found");
}

// The capture rows are the receipts. Their keys and locks guard the fresh save.
function saveNextChange<T>(
	replay: (() => CaptureReply<T> | Promise<CaptureReply<T>>) | null,
	change: () => Promise<CaptureReply<T>>,
) {
	return replay ? replay() : change();
}

async function claimCapture(
	tx: Transaction<DB>,
	source: string,
	claim: string,
	input: z.infer<typeof claimInput>,
) {
	const scopeHash = sortedHash({
		...input,
		deal_ids: [...input.deal_ids].sort(),
	});
	const created = await sql<{ source_session_id: string }>`
		insert into call_capture_session (source_session_id, owner_user_id, claim_hash, scope_hash, started_at)
		select ${source}, id, ${claim}, ${scopeHash}, ${input.started_at}
		from app_user where id = ${ACTING_USER} and is_account_partner
		on conflict do nothing returning source_session_id
	`.execute(tx);
	const body = { source_session_id: source };
	if (created.rows.length === 0)
		return replayClaim(tx, source, claim, scopeHash);
	const roster = await readCallContext(tx, ACTING_USER, input.deal_ids);
	if (roster instanceof Refusal) throw new SaveRefusal(roster);
	if (roster.unavailable_deal_ids.length) stop(422, "invalid_field_value");
	const recipients = roster.deals.flatMap((deal) =>
		deal.participants
			.filter((party) => party.email !== null)
			.map((party) => ({
				deal_id: deal.id,
				party_id: party.party_id,
				email: party.email,
			})),
	);
	await sql`insert into call_capture_deal (source_session_id, deal_id)
		select ${source}, unnest(${input.deal_ids}::uuid[])`.execute(tx);
	await sql`insert into call_capture_recipient (source_session_id, deal_id, party_id, email)
		select ${source}, deal_id, party_id, email
		from jsonb_to_recordset(${JSON.stringify(recipients)}::jsonb) as party(deal_id uuid, party_id uuid, email text)
		on conflict do nothing`.execute(tx);
	return { body, status: 201 as const };
}

async function replayClaim(
	tx: Transaction<DB>,
	source: string,
	claim: string,
	scopeHash: string,
) {
	const existing = await ownedCapture(tx, source, claim);
	if (existing.scope_hash !== scopeHash) stop(409, "key_reuse");
	return { body: { source_session_id: source } };
}

async function uploadCandidates(
	tx: Transaction<DB>,
	source: string,
	claim: string,
	input: z.infer<typeof uploadInput>,
) {
	const capture = await ownedCapture(tx, source, claim, true);
	const candidatesHash = sortedHash(input);
	const body = {
		source_session_id: source,
		candidate_count: input.candidates.length,
	};
	return saveNextChange(
		capture.transfer_hash === null
			? null
			: () => {
					if (
						capture.transfer_hash !== input.transfer_hash ||
						capture.candidates_hash !== candidatesHash
					)
						stop(409, "key_reuse");
					return { body };
				},
		async () => {
			const payload = JSON.stringify(input.candidates);
			const {
				rows: [invalid],
			} = await sql<{ effect_key: string }>`
		select item.effect_key
		from jsonb_to_recordset(${payload}::jsonb) item(effect_key text, deal_id uuid, recipient_party_id uuid, owner text, "to" text)
		left join call_capture_deal d on d.source_session_id = ${source} and d.deal_id = item.deal_id
		left join call_capture_recipient r on r.source_session_id = d.source_session_id
			and r.deal_id = d.deal_id and r.party_id = item.recipient_party_id
		left join app_user u on u.slug = item.owner and u.is_account_partner
		left join phase p on p.slug = item."to"
		where d.deal_id is null or (item.recipient_party_id is not null and r.party_id is null)
			or (item.owner is not null and u.id is null) or (item."to" is not null and p.slug is null)
		limit 1`.execute(tx);
			if (invalid) stop(422, "invalid_field_value");
			await sql`update call_capture_session set transfer_hash = ${input.transfer_hash}, candidates_hash = ${candidatesHash}
		where source_session_id = ${source}`.execute(tx);
			await sql`insert into call_capture_effect (source_session_id, effect_key, deal_id, kind, payload, recipient_party_id, content_hash)
		select ${source}, item->>'effect_key', (item->>'deal_id')::uuid, item->>'kind',
			item - array['effect_key', 'deal_id', 'kind', 'recipient_party_id', 'content_hash'],
			(item->>'recipient_party_id')::uuid, item->>'content_hash'
		from jsonb_array_elements(${payload}::jsonb) item`.execute(tx);
			return { body, status: 201 };
		},
	);
}

async function reportReceipt(
	tx: Transaction<DB>,
	source: string,
	activityId: string,
	deals: string[],
) {
	const { rows: effects } = await sql<{
		effect_key: string;
		deal_id: string;
		kind: Candidate["kind"];
		proposal_id: string | null;
		applied: Applied | null;
		refusal: string | null;
	}>`
		select effect_key, deal_id, kind, proposal_id, applied, refusal from call_capture_effect
		where source_session_id = ${source} order by effect_key
	`.execute(tx);
	return {
		source_session_id: source,
		activity_id: activityId,
		about: deals.map((deal_id) => ({ deal_id })),
		effects,
	};
}

async function validatedPurposes(
	tx: Transaction<DB>,
	source: string,
	deals: string[],
	purposes: z.infer<typeof purpose>[],
) {
	const rows = sql`jsonb_to_recordset(${JSON.stringify(purposes)}::jsonb)
		as purpose(deal_id uuid, todo_key text, participant_party_ids uuid[])`;
	const { rows: invalid } = await sql`
		select from ${rows}
		where not (purpose.deal_id = any(${deals}::uuid[]))
			or not exists (select from todo where key = purpose.todo_key)
			or exists (
				select from unnest(purpose.participant_party_ids) as participant(party_id)
				where not exists (
					select from call_capture_recipient r where r.source_session_id = ${source}
						and r.deal_id = purpose.deal_id and r.party_id = participant.party_id
				)
			)
		limit 1
	`.execute(tx);
	if (invalid.length)
		throw new SaveRefusal(
			new Refusal(422, "invalid_field_value", { fields: ["purposes"] }),
		);
	return rows;
}

export function seedInboundCalls(filter: ReturnType<typeof sql>) {
	return sql`insert into doc_deal_decision(owner_user_id,activity_id,deal_id,source_session_id)
 select s.owner_user_id,s.activity_id,d.id,s.source_session_id
 from call_capture_session s join call_capture_deal f using(source_session_id)
 join deal d on d.id=f.deal_id and d.owner_user_id=s.owner_user_id
 join app_user u on u.id=d.owner_user_id and u.is_account_partner
 join activity_about a on a.activity_id=s.activity_id and a.deal_id=d.id
 join change r on ${callReportInsert}
 where s.owner_user_id=${ACTING_USER} and d.id=any(s.filed_deal_ids) and s.report_hash is not null
 and ${filter} on conflict do nothing`;
}

async function fileReport(
	tx: Transaction<DB>,
	source: string,
	claim: string,
	input: z.infer<typeof reportInput>,
) {
	const capture = await ownedCapture(tx, source, claim, true);
	if (!capture.transfer_hash || capture.transfer_hash !== input.transfer_hash)
		stop(409, "key_reuse");
	const deals = [...input.deal_ids].sort();
	const reportHash = sortedHash({ ...input, deal_ids: deals });
	const activity = capture.activity_id;
	return saveNextChange(
		activity === null
			? null
			: async () => {
					if (capture.report_hash !== reportHash) stop(409, "key_reuse");
					return { body: await reportReceipt(tx, source, activity, deals) };
				},
		async () => {
			if (input.consent !== "all_participants")
				throw new SaveRefusal(
					new Refusal(422, "invalid_field_value", { fields: ["consent"] }),
				);
			const {
				rows: [scope],
			} = await sql<{ scoped: boolean }>`select
		(select count(*) from call_capture_deal where source_session_id = ${source}
			and deal_id = any(${deals}::uuid[])) = ${deals.length}
		and not exists (select from call_capture_effect
			where source_session_id = ${source} and not (deal_id = any(${deals}::uuid[]))) as scoped`.execute(
				tx,
			);
			if (!scope?.scoped) stop(422, "invalid_field_value");
			const purposes = input.purposes?.length
				? await validatedPurposes(tx, source, deals, input.purposes)
				: undefined;
			const { activity_id } = await recordActivity(tx, {
				idempotency_key: source,
				kind: "call",
				happened_at: capture.started_at,
				summary: input.summary,
				about: deals.map((deal_id) => ({ deal_id })),
				email: null,
				from_party_id: null,
				reached: null,
			});
			await sql`update call_capture_session set report_hash = ${reportHash}, activity_id = ${activity_id},
		filed_deal_ids = ${deals}::uuid[] where source_session_id = ${source}`.execute(
				tx,
			);
			if (purposes)
				await sql`
			insert into call_purpose (activity_id, deal_id, todo_key, participant_party_ids)
			select ${activity_id}, deal_id, todo_key, participant_party_ids from ${purposes}
		`.execute(tx);
			const { rows } = await sql<{ item: CallProposal }>`
		select payload || jsonb_build_object('effect_key', effect_key, 'deal_id', deal_id, 'kind', kind) as item
		from call_capture_effect where source_session_id = ${source} and kind <> 'email_draft'
		order by deal_id, effect_key`.execute(tx);
			const outcomes = [];
			for (const { item } of rows) {
				const applied = await applyCandidate(
					tx,
					item,
					activity_id,
					capture.started_at,
				);
				const result = applied
					? null
					: await proposeCandidate(tx, item, activity_id);
				outcomes.push({
					effect_key: item.effect_key,
					proposal_id: result?.proposal_id ?? null,
					applied: applied ?? null,
					refusal: result?.refusal ?? null,
				});
			}
			await sql`with recorded as (
				update call_capture_effect e
				set proposal_id = o.proposal_id, applied = o.applied, refusal = o.refusal
				from jsonb_to_recordset(${JSON.stringify(outcomes)}::jsonb)
					as o(effect_key text, proposal_id uuid, applied jsonb, refusal text)
				where e.source_session_id = ${source} and e.effect_key = o.effect_key
			) ${seedInboundCalls(sql`s.source_session_id = ${source}`)}`.execute(tx);
			return {
				body: await reportReceipt(tx, source, activity_id, deals),
				status: 201,
			};
		},
	);
}

async function applyCandidate(
	tx: Transaction<DB>,
	proposal: CallProposal,
	activity_id: string,
	started_at: string,
): Promise<Applied | undefined> {
	if (!proposal.automatic) return;
	const { deal_id } = proposal;
	const context = { deal_id, activity_id, started_at };
	switch (proposal.kind) {
		case "phase_move": {
			const phase = await applyCapturedPhase(tx, {
				...context,
				to: proposal.to,
				on: proposal.on ?? null,
			});
			return phase && { ...phase, kind: proposal.kind, to: proposal.to };
		}
		case "next_step": {
			if (proposal.owner) return;
			const step = await applyCapturedStep(tx, {
				...context,
				what: proposal.what,
				evidence: proposal.evidence,
				due_on: proposal.due_on,
			});
			return step && { ...step, kind: proposal.kind, what: proposal.what };
		}
		case "log_call": {
			const note = await recordActivity(tx, {
				idempotency_key: activity_id,
				kind: "note",
				happened_at: started_at,
				summary: proposal.what,
				about: [{ deal_id }],
				email: null,
				from_party_id: null,
				reached: null,
			});
			return { kind: proposal.kind, activity_id: note.activity_id };
		}
	}
}

async function proposeCandidate(
	tx: Transaction<DB>,
	proposal: CallProposal,
	activity_id: string,
) {
	try {
		const { proposal_id } = await storeProposal(tx, {
			deal_id: proposal.deal_id,
			kind: proposal.kind,
			evidence: proposal.evidence,
			activity_id,
			...("what" in proposal && { what: proposal.what }),
			...("owner" in proposal && proposal.owner && { owner: proposal.owner }),
			...("due_on" in proposal &&
				proposal.due_on && { due_on: proposal.due_on }),
			...("to" in proposal && { to: proposal.to }),
			...("on" in proposal && proposal.on && { on: proposal.on }),
			...("reason" in proposal &&
				proposal.reason && { reason: proposal.reason }),
		});
		return { proposal_id };
	} catch (error) {
		if (
			error instanceof SaveRefusal &&
			error.refusal.error === "phase_not_eligible"
		)
			return { refusal: error.refusal.error };
		throw error;
	}
}

export async function undoEffect(
	tx: Transaction<DB>,
	source: string,
	effect: string,
) {
	const {
		rows: [item],
	} = await sql<{ deal_id: string; applied: Applied; undone: boolean }>`
		select deal_id, applied, undone_at is not null as undone from call_capture_effect e
		join call_capture_session s using (source_session_id)
		where e.source_session_id = ${source} and e.effect_key = ${effect}
			and s.owner_user_id = knowledge_partner() and s.activity_id is not null
			and ${undoableCall}
		for update of e`.execute(tx);
	if (!item) return stop(404, "not_found");
	const body = { effect_key: effect, status: "undone" };
	return saveNextChange(item.undone ? () => ({ body }) : null, async () => {
		await sql`update call_capture_effect set undone_at = now()
			where source_session_id = ${source} and effect_key = ${effect}`.execute(
			tx,
		);
		if (item.applied.kind === "phase_move")
			await undoAutomaticPhaseMove(tx, {
				...item.applied,
				deal_id: item.deal_id,
				idempotency_key: source,
			});
		else if (item.applied.kind === "next_step")
			await undoCapturedStep(tx, item.deal_id, item.applied);
		else await undoCapturedNote(tx, source, effect, item.applied.activity_id);
		return { body };
	});
}

// Call capture is installed by a separate migration.
export const callCaptureInstalled = sql<boolean>`to_regclass('call_capture_effect') is not null`;

export async function hasCallCapture(tx: Transaction<DB>) {
	const {
		rows: [schema],
	} = await sql<{ installed: boolean }>`
		select ${callCaptureInstalled} as installed
	`.execute(tx);
	return schema?.installed === true;
}

async function callState(
	tx: Transaction<DB>,
	deal: string,
	applied: Applied,
	note: HandledState,
): Promise<HandledState> {
	switch (applied.kind) {
		case "log_call":
			return note === "applied" ? "applied" : "changed";
		case "next_step":
			return (await capturedStepIsCurrent(tx, applied)) ? "applied" : "changed";
		case "phase_move":
			return (await capturedPhaseIsCurrent(tx, deal, applied))
				? "applied"
				: "changed";
	}
}

type HandledCallRow = Omit<HandledCall, "state"> & {
	applied: Applied;
	undone: boolean;
	note_state: HandledState;
};

// Callers check callCaptureInstalled first.
export async function handledCallRows(
	tx: Transaction<DB>,
	start: string,
	end: string,
) {
	const { rows } = await sql<HandledCallRow>`
		select jsonb_build_object('kind', 'call_effect', 'source_session_id', s.source_session_id,
			'effect_key', e.effect_key) as effect,
			${isoMillis(sql.ref("r.changed_at"))} as time,
			case e.kind
				when 'log_call' then coalesce(nullif(btrim(n.new_value->>'summary'), ''), 'Call note')
				when 'next_step' then 'Call follow-up'
				else 'Deal phase updated' end as subject,
			jsonb_build_object('deal_id', d.id, 'name', d.name) as destination,
			jsonb_build_object('activity_id', s.activity_id,
				'href', '/deals?deal=' || d.id || '&tab=activity&activity=' || s.activity_id) as source,
			e.kind as reason, e.applied, e.undone_at is not null as undone, note.state as note_state
		from call_capture_session s
		join change r on ${callReportInsert}
		join call_capture_effect e using (source_session_id)
		join deal d on d.id = e.deal_id
		${capturedNote}
		where s.owner_user_id = knowledge_partner() and ${undoableCall}
			and r.changed_at >= ${start}::timestamptz and r.changed_at < ${end}::timestamptz
		order by r.id desc, e.effect_key
	`.execute(tx);
	return rows;
}

export async function handledCalls(
	tx: Transaction<DB>,
	rows: HandledCallRow[],
) {
	const items: HandledCall[] = [];
	for (const { applied, undone, note_state, ...item } of rows) {
		const state = undone
			? "undone"
			: await callState(tx, item.destination.deal_id, applied, note_state);
		items.push({ ...item, state });
	}
	return items;
}

async function filedDraft(
	tx: Transaction<DB>,
	source: string,
	effect: string,
	lock = false,
) {
	const {
		rows: [draft],
	} = await sql<{
		status: "pending" | "approved" | "dismissed";
		content_hash: string;
		deal_id: string;
		recipient_party_id: string;
		recipient_email: string;
	}>`select coalesce(e.draft_decision, 'pending') as status, e.content_hash, e.deal_id,
		e.recipient_party_id, r.email as recipient_email
		from call_capture_effect e
		join call_capture_session s using (source_session_id)
		join call_capture_recipient r on r.source_session_id = e.source_session_id
			and r.deal_id = e.deal_id and r.party_id = e.recipient_party_id
		where e.source_session_id = ${source} and e.effect_key = ${effect}
			and s.owner_user_id = ${ACTING_USER} and s.activity_id is not null and e.kind = 'email_draft'
		${lock ? sql`for update of e` : sql``}`.execute(tx);
	return draft ?? stop(404, "not_found");
}

const captureBodyLimit = bodyLimit({
	maxSize: 256 * 1024,
	onError: (c) => c.body(null, 413, { "Cache-Control": "no-store" }),
});

export const callCaptureJobs = new Hono<NextSaveEnv>()
	.use("/call-captures/:source/*", async (c, next) => {
		const stamp = c.get("stamp");
		if (stamp.job !== "call_capture" || !stamp.for_user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		if (!isUuid(c.req.header("Capture-Claim")))
			return refuse(c, new Refusal(404, "not_found"));
		await next();
	})
	.post("/call-captures/:source", captureBodyLimit, (c) =>
		saveCapture(c, claimInput, (tx, source, input) =>
			claimCapture(tx, source, claimHash(c), input),
		),
	)
	.get("/call-captures/:source", (c) =>
		captureAnswer(c, "job", async (tx, source) => {
			const capture = await ownedCapture(tx, source, claimHash(c));
			const body =
				capture.activity_id && capture.filed_deal_ids
					? {
							status: "filed",
							undone_effects: (
								await sql<{ effect_key: string }>`
								select effect_key from call_capture_effect
								where source_session_id = ${source} and undone_at is not null
								order by effect_key`.execute(tx)
							).rows.map(({ effect_key }) => effect_key),
							...(await reportReceipt(
								tx,
								source,
								capture.activity_id,
								capture.filed_deal_ids,
							)),
						}
					: {
							source_session_id: source,
							status: capture.transfer_hash ? "uploaded" : "claimed",
						};
			return { body };
		}),
	)
	.post("/call-captures/:source/candidates", captureBodyLimit, (c) =>
		saveCapture(c, uploadInput, (tx, source, input) =>
			uploadCandidates(tx, source, claimHash(c), input),
		),
	)
	.post("/call-captures/:source/report", captureBodyLimit, (c) =>
		saveCapture(c, reportInput, (tx, source, input) =>
			fileReport(tx, source, claimHash(c), input),
		),
	)
	.get("/call-captures/:source/drafts/:effect", (c) =>
		captureAnswer(c, "job", async (tx, source) => {
			await ownedCapture(tx, source, claimHash(c));
			return { body: await filedDraft(tx, source, c.req.param("effect")) };
		}),
	);

export const callCaptureReview = new Hono<NextSaveEnv>()
	.post("/call-captures/:source/companion-access", (c) =>
		captureAnswer(c, "job", async (tx, source) => {
			const {
				rows: [capture],
			} = await sql<{ claim_hash: string }>`
				select claim_hash from call_capture_session
				where source_session_id = ${source} and owner_user_id = knowledge_partner()
			`.execute(tx);
			if (!capture) return stop(404, "not_found");
			const expires = Math.floor(Date.now() / 1000) + 60;
			const signed = createHmac("sha256", capture.claim_hash)
				.update(`call-review:${source}:${expires}`)
				.digest("hex");
			return { body: { grant: `${expires}.${signed}` } };
		}),
	)
	.get("/call-captures/:source", (c) =>
		captureAnswer(c, "job", async (tx, source) => {
			const {
				rows: [capture],
			} = await sql<{ activity_id: string }>`
				select activity_id from call_capture_session
				where source_session_id = ${source} and owner_user_id = knowledge_partner()
					and activity_id is not null`.execute(tx);
			if (!capture) return stop(404, "not_found");
			const { rows: effects } = await sql<{
				effect_key: string;
				deal_id: string;
				applied:
					| (Applied | { kind: "log_call"; activity_id: string; what: string })
					| null;
				undone: boolean;
				content_hash: string | null;
			}>`select effect_key, deal_id,
				case when kind = 'log_call' then applied || jsonb_build_object('what', payload->'what')
					else applied - 'prior' end as applied,
				undone_at is not null as undone, content_hash
				from call_capture_effect e where source_session_id = ${source}
					and case kind when 'email_draft' then true
						else ${undoableCall} end
				order by effect_key`.execute(tx);
			return { body: { ...capture, effects } };
		}),
	)
	.post("/call-captures/:source/effects/:effect/undo", (c) =>
		captureAnswer(c, "save", (tx, source) =>
			undoEffect(tx, source, c.req.param("effect")),
		),
	)
	.post(
		"/call-captures/:source/drafts/:effect/decision",
		captureBodyLimit,
		(c) =>
			saveCapture(c, draftDecision, async (tx, source, input) => {
				const effect = c.req.param("effect");
				const draft = await filedDraft(tx, source, effect, true);
				const status = input.decision === "approve" ? "approved" : "dismissed";
				if (
					draft.content_hash !== input.content_hash ||
					(draft.status !== "pending" && draft.status !== status)
				)
					stop(409, "key_reuse");
				if (draft.status === "pending")
					await sql`update call_capture_effect set draft_decision = ${status}
					where source_session_id = ${source} and effect_key = ${effect}`.execute(
						tx,
					);
				return { body: { effect_key: effect, status } };
			}),
	);
