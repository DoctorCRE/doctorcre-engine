import { sql, type Transaction } from "kysely";
import { DatabaseError } from "pg";
import { z } from "zod";
import { CRITICAL_DATE_KINDS } from "../shared/deals.ts";
import {
	deleteGeneratedNotes,
	lockGeneratedNotes,
} from "./activity/handled-notes.ts";
import { recordActivity } from "./activity/next-record.ts";
import { Refusal } from "./answer.ts";
import { isCalendarDate } from "./calendar-date.ts";
import { addCriticalDate, decideDate } from "./deals/critical-dates.ts";
import { addDeal, dealOpeningPhaseRefusal } from "./deals/next-change.ts";
import { addDealParty, removeDealParty } from "./deals/participants.ts";
import { createDocEmailDraft, docEmailValues } from "./doc-email.ts";
import { selectDocClientContacts } from "./doc-reads.ts";
import { docText } from "./doc-text.ts";
import { sqlState } from "./failure.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { createStep } from "./next-steps.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { searchableLead } from "./search/records.ts";
import { isUuid } from "./uuid.ts";

export const docDueOn = z
	.string()
	.nullable()
	.refine(
		(date) =>
			date === null || (isCalendarDate(date) && !date.startsWith("0000")),
	);

const target = z.object({
	ref: z.object({
		kind: z.enum(["deal", "lead", "client"]),
		id: z.string().refine(isUuid),
	}),
	href: z.string(),
});
const noteEdits = z.strictObject({ text: docText.optional() });
const stepEdits = z.strictObject({
	what: docText.optional(),
	due_on: docDueOn.optional(),
});
export const docRecordEdits = z.union([noteEdits, stepEdits]);
const recordAnswer = z.object({
	proposal: z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("note"), target, text: docText }),
		z.object({
			kind: z.literal("next_step"),
			target,
			what: docText,
			due_on: docDueOn,
		}),
	]),
});

export function readDocEdits<T>(schema: z.ZodType<T>, value: unknown): T {
	const parsed = schema.safeParse(value);
	if (parsed.success) return parsed.data;
	throw new SaveRefusal(
		new Refusal(400, "invalid_field_value", { fields: ["edits"] }),
	);
}

async function lockTarget(
	tx: Transaction<DB>,
	{ kind, id }: z.infer<typeof target>["ref"],
	{
		save = "note",
		lockPartyForUpdate = kind === "lead",
	}: { save?: "note" | "next_step"; lockPartyForUpdate?: boolean } = {},
) {
	if (kind !== "deal") {
		// Match merge_party's order. New deal links need key-share on a lead's party.
		const lock = lockPartyForUpdate ? sql`for update` : sql`for key share`;
		await sql`select id from party where id = ${id} ${lock}`.execute(tx);
	}
	const query = {
		deal: sql`select id from deal where id = ${id} ${save === "next_step" ? sql`for no key update` : sql`for key share`}`,
		lead: sql`select r.party_id from party_role r
			where r.party_id = ${id} and ${searchableLead} for share of r`,
		client: sql`select party_id from client where party_id = ${id} for key share`,
	};
	const { rows } = await query[kind].execute(tx);
	if (!rows.length) throw new SaveRefusal(new Refusal(409, "target_changed"));
	return kind === "deal" ? { deal_id: id } : { party_id: id };
}

export async function saveDocNote(
	tx: Transaction<DB>,
	ref: z.infer<typeof target>["ref"],
	text: string,
	idempotency_key: string,
) {
	const subject = await lockTarget(tx, ref);
	const { activity_id } = await recordActivity(tx, {
		idempotency_key,
		kind: "note",
		about: [subject],
		summary: text,
		from_party_id: null,
		reached: null,
		email: null,
	});
	return activity_id;
}

const debriefNoteLink = sql`
	l.table_name = 'activity_about' and l.action = 'insert'
	and l.saved_in = n.saved_in and l.changed_by_user_id = n.changed_by_user_id
	and l.record->>'activity_id' = n.record->>'id'
`;

export async function debriefNoteChanges(
	tx: Transaction<DB>,
	note: string,
	deal: string,
) {
	const {
		rows: [changes],
	} = await sql<{ note_change_id: string; link_change_id: string }>`
		select n.id as note_change_id, l.id as link_change_id
		from change n join change l on ${debriefNoteLink}
		where n.table_name = 'activity' and n.action = 'insert'
			and n.record = jsonb_build_object('id', ${note}::uuid)
			and l.record->>'deal_id' = ${deal}
			and n.changed_by_user_id = ${ACTING_USER}
			and n.saved_in = pg_current_xact_id()
	`.execute(tx);
	if (!changes) throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return changes;
}

export async function requireUnchangedDebriefNote(
	tx: Transaction<DB>,
	note: {
		id: string;
		deal: string;
		insert: string;
		link: string;
		ask: string | null;
	},
) {
	await lockGeneratedNotes(tx, [note.id]);
	const { rows } = await sql`
		select n.id
		from change n join change l on ${debriefNoteLink}
		join activity live on live.id = ${note.id} and live.kind = 'note'
		join activity_about a on a.activity_id = live.id and a.deal_id = ${note.deal}
			and a.created_at = (l.record->>'created_at')::timestamptz
		where n.id = ${note.insert} and l.id = ${note.link}
			and n.table_name = 'activity' and n.action = 'insert'
			and n.record = jsonb_build_object('id', live.id) and l.record->>'deal_id' = ${note.deal}
			and n.changed_by_user_id = ${ACTING_USER}
			and n.changed_by_job is null
			and not exists (
				select from change h where (h.table_name = 'activity' and h.record = n.record and h.id > n.id)
					or (h.table_name = 'activity_about' and h.record->>'activity_id' = live.id::text and h.id > l.id)
			)
			and not exists (select from activity_document_citation c where c.activity_id = live.id)
			and not next.doc_note_has_other_ask(live.id, ${note.ask}::uuid)
	`.execute(tx);
	if (!rows.length) throw new SaveRefusal(new Refusal(409, "version_conflict"));
}

export const deleteDebriefNote = (tx: Transaction<DB>, note: string) =>
	deleteGeneratedNotes(tx, [note]);

export async function saveDocRecord(
	tx: Transaction<DB>,
	answer: unknown,
	edits: unknown,
	idempotency_key: string,
) {
	const proposal = recordAnswer.safeParse(answer).data?.proposal;
	if (!proposal) throw new SaveRefusal(new Refusal(409, "no_proposal"));
	const {
		kind,
		target: { ref, href },
	} = proposal;
	if (kind === "note") {
		const { text } = readDocEdits(noteEdits, edits);
		const id = await saveDocNote(
			tx,
			ref,
			text ?? proposal.text,
			idempotency_key,
		);
		return { kind, id, href };
	}
	const subject = await lockTarget(tx, ref, { save: kind });
	const { what, due_on } = readDocEdits(stepEdits, edits);
	try {
		const { next_step_id } = await createStep(tx, {
			...subject,
			what: what ?? proposal.what,
			due_on: due_on === undefined ? proposal.due_on : due_on,
		});
		return { kind, id: next_step_id, href };
	} catch (error) {
		if (
			error instanceof SaveRefusal &&
			error.refusal.error === "open_step_exists"
		)
			throw new SaveRefusal(
				new Refusal(409, "open_step_exists", { ...error.refusal.extra, href }),
			);
		throw error;
	}
}

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
export const docPlanLineId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const line = z.strictObject({ line_id: docPlanLineId });
const source = <const K extends readonly [string, ...string[]]>(kinds: K) =>
	z.object({
		ref: z.object({ kind: z.enum(kinds), id: uuid }),
		label: z.string(),
		href: z.string(),
	});
const clientSource = source(["client"]);
const contactSource = source(["lead", "client", "contact"]);
const dealSource = source(["deal"]);
const earlierDeal = z.strictObject({ line_id: docPlanLineId });
const dealTarget = z.union([earlierDeal, dealSource]);
const dealFields = z.strictObject({
	name: docText,
	owner: docText,
	phase: docText.refine((phase) => !dealOpeningPhaseRefusal(phase)),
	kind: docText.nullable().optional(),
	reason: docText.nullable().optional(),
});
const dateFields = z.strictObject({
	kind: z.enum(CRITICAL_DATE_KINDS),
	due_on: z.string().refine((date) => docDueOn.safeParse(date).success),
	source: docText,
	note: docText.nullable().optional(),
});
const newDeal = line.extend({
	kind: z.literal("new_deal"),
	client: clientSource,
	fields: dealFields,
});
const clientContact = line.extend({
	kind: z.literal("client_contact"),
	target: dealTarget,
	contact: contactSource,
});
const criticalDate = line.extend({
	kind: z.literal("critical_date"),
	target: dealTarget,
	fields: dateFields,
});
const requirementEmail = line.extend({
	kind: z.literal("requirement_email"),
	target: dealTarget,
	fields: docEmailValues,
});
const planLine = z.discriminatedUnion("kind", [
	newDeal,
	clientContact,
	criticalDate,
	requirementEmail,
]);
type PlanLine = z.infer<typeof planLine>;
const maxPlanLines = 40;
const plan = z
	.strictObject({
		kind: z.literal("save_plan"),
		lines: z.array(planLine).min(1).max(maxPlanLines),
	})
	.refine(({ lines }) => {
		const earlier = new Map<string, PlanLine["kind"]>();
		let hasDraft = false;
		for (const line of lines) {
			if (earlier.has(line.line_id)) return false;
			if (line.kind === "requirement_email") {
				if (hasDraft) return false;
				hasDraft = true;
			}
			if (
				"target" in line &&
				"line_id" in line.target &&
				earlier.get(line.target.line_id) !== "new_deal"
			)
				return false;
			earlier.set(line.line_id, line.kind);
		}
		return true;
	});

const sourceInput = z.union([
	z.string().max(64),
	z.object({ ref: z.object({ kind: z.string(), id: uuid }) }),
]);
const targetInput = z.union([earlierDeal, sourceInput]);
export const docPlanInputLines = z
	.array(
		z.discriminatedUnion("kind", [
			newDeal.extend({ client: sourceInput }),
			clientContact.extend({ target: targetInput, contact: sourceInput }),
			criticalDate.extend({ target: targetInput }),
			requirementEmail.extend({ target: targetInput }),
		]),
	)
	.min(1)
	.max(maxPlanLines);
const planInput = z.strictObject({
	kind: z.literal("save_plan"),
	lines: docPlanInputLines,
});

export function normalizeDocSavePlan(
	payload: unknown,
	resolve: (source: unknown) => unknown,
) {
	const { kind, lines } = planInput.parse(payload);
	return plan.parse({
		kind,
		lines: lines.map((line) => {
			if (line.kind === "new_deal")
				return { ...line, client: resolve(line.client) };
			const target =
				typeof line.target !== "string" && "line_id" in line.target
					? line.target
					: resolve(line.target);
			return line.kind === "client_contact"
				? { ...line, target, contact: resolve(line.contact) }
				: { ...line, target };
		}),
	});
}

export const docSavePlanAnswer = z.object({ proposal: plan });
export const docSavePlanEdits = z.strictObject({
	lines: z
		.array(line.extend({ edits: z.record(z.string(), z.json()).optional() }))
		.min(1)
		.max(maxPlanLines)
		.refine(
			(lines) =>
				new Set(lines.map(({ line_id }) => line_id)).size === lines.length,
		),
});

function editedPlanLines(lines: PlanLine[], edits: unknown) {
	const selected = readDocEdits(docSavePlanEdits, edits).lines;
	const proposed = new Map(lines.map((line) => [line.line_id, line]));
	return new Map<string, PlanLine>(
		selected.map(({ line_id, edits = {} }) => {
			const line = proposed.get(line_id);
			switch (line?.kind) {
				case "new_deal":
					return [
						line_id,
						{
							...line,
							fields: readDocEdits(dealFields, { ...line.fields, ...edits }),
						},
					];
				case "critical_date":
					return [
						line_id,
						{
							...line,
							fields: readDocEdits(dateFields, { ...line.fields, ...edits }),
						},
					];
				case "requirement_email":
					return [
						line_id,
						{
							...line,
							fields: readDocEdits(docEmailValues, {
								...line.fields,
								...edits,
							}),
						},
					];
				case "client_contact":
					readDocEdits(z.strictObject({}), edits);
					return [line_id, line];
				default:
					throw new SaveRefusal(
						new Refusal(400, "invalid_field_value", { fields: ["edits"] }),
					);
			}
		}),
	);
}

const undoFields = z.object({
	idempotency_key: uuid,
	deal_id: uuid,
	id: uuid,
	change_id: z.string(),
	kind: z.enum(["client_contact", "critical_date"]),
});
const dealHref = (id: string) => `/deals?deal=${id}`;

async function planRevision(
	tx: Transaction<DB>,
	table: "critical_date" | "deal_party",
	record: { id: string } | { deal_id: string; party_id: string; role: string },
) {
	return await tx
		.selectFrom("change")
		.select("id")
		.where("table_name", "=", table)
		.where("record", "=", record)
		.orderBy("id", "desc")
		.limit(1)
		.executeTakeFirst();
}

type CreatedDeal = { id: string; key: string };

async function applyPlanLine(
	tx: Transaction<DB>,
	line: PlanLine,
	key: string,
	created: ReadonlyMap<string, CreatedDeal>,
	turnId: string,
) {
	const { kind } = line;
	if (kind === "new_deal") {
		const { ref } = line.client;
		await lockTarget(tx, ref, { lockPartyForUpdate: true });
		const { kind, reason, ...fields } = line.fields;
		const { deal_id } = await addDeal(
			tx,
			{
				...fields,
				kind: kind ?? null,
				reason: reason ?? null,
				client_id: ref.id,
				idempotency_key: key,
			},
			true,
		);
		// Catch deferred deal constraints inside the line's savepoint.
		await sql`set constraints deal_open_name_unique, deal_party_client_is_a_client immediate`.execute(
			tx,
		);
		return {
			result: {
				kind: line.kind,
				id: deal_id,
				deal_id,
				href: dealHref(deal_id),
				fields: { ...fields, ...(kind && { kind }), ...(reason && { reason }) },
			},
		};
	}
	const dependency =
		"line_id" in line.target ? created.get(line.target.line_id) : undefined;
	const deal_id = "ref" in line.target ? line.target.ref.id : dependency?.id;
	if (!deal_id) throw new SaveRefusal(new Refusal(409, "target_changed"));
	await lockTarget(tx, { kind: "deal", id: deal_id });
	if (kind === "requirement_email")
		return {
			result: {
				kind,
				id: turnId,
				deal_id,
				href: `/api/engine/doc/email-drafts/${turnId}`,
			},
			dependencyKey: dependency?.key,
		};
	let result: { id: string } & (
		| { kind: "client_contact"; contact_label: string }
		| { kind: "critical_date"; fields: z.infer<typeof dateFields> }
	);
	let change: Awaited<ReturnType<typeof planRevision>>;
	if (kind === "client_contact") {
		const { kind: sourceKind, id: personId } = line.contact.ref;
		if (sourceKind !== "contact")
			await lockTarget(tx, { kind: sourceKind, id: personId });
		const person = await tx
			.selectFrom("party")
			.select("id")
			.where("id", "=", personId)
			.where("kind", "=", "person")
			.forKeyShare()
			.executeTakeFirst();
		if (!person) throw new SaveRefusal(new Refusal(409, "target_changed"));
		if (
			sourceKind === "contact" &&
			!(await selectDocClientContacts(tx)
				.where("pc.person_id", "=", person.id)
				.limit(1)
				.forShare(["pc", "c"])
				.executeTakeFirst())
		)
			throw new SaveRefusal(new Refusal(409, "target_changed"));
		const party = await addDealParty(tx, {
			deal_id,
			party_id: person.id,
			role: kind,
		});
		result = { kind, id: party.party_id, contact_label: line.contact.label };
		change = await planRevision(tx, "deal_party", party);
	} else {
		const { note, ...fields } = line.fields;
		const date = await addCriticalDate(tx, {
			...fields,
			note: note ?? null,
			deal_id,
		});
		result = {
			kind,
			id: date.critical_date_id,
			fields: { ...fields, ...(note && { note }) },
		};
		change = await planRevision(tx, "critical_date", { id: result.id });
	}
	if (!change) throw new Error("Doc save produced no change");
	return {
		result: { ...result, deal_id, href: dealHref(deal_id) },
		undo: {
			kind,
			id: result.id,
			deal_id,
			change_id: change.id,
			idempotency_key: crypto.randomUUID(),
		},
	};
}

export async function saveDocPlan(
	tx: Transaction<DB>,
	proposal: z.infer<typeof plan>,
	edits: unknown,
	turn: { id: string; conversation_id: string; confirmation_key: string },
) {
	const selected = editedPlanLines(proposal.lines, edits);
	const created = new Map<string, CreatedDeal>();
	const lines = [];
	let failed = false;
	for (const { line_id } of proposal.lines) {
		const line = selected.get(line_id);
		if (!line || failed) {
			lines.push({ line_id, status: line ? "blocked" : "skipped" });
			continue;
		}
		const idempotency_key = crypto.randomUUID();
		// A refused save can issue several statements before PostgreSQL rejects it.
		await sql`savepoint doc_plan_line`.execute(tx);
		try {
			const { result, undo, dependencyKey } = await applyPlanLine(
				tx,
				line,
				idempotency_key,
				created,
				turn.id,
			);
			await tx
				.insertInto("save_receipt")
				.values({
					idempotency_key,
					verb: "doc-save-plan-line",
					request_hash: sortedHash({ line, deal_id: result.deal_id }),
					knowledge_user_id: ACTING_USER,
					answer: {
						result,
						undo: undo ?? null,
						confirmation_key: turn.confirmation_key,
						line_id,
						...(line.kind === "requirement_email" && {
							draft_fields: line.fields,
							dependency_key: dependencyKey ?? null,
						}),
					},
				})
				.execute();
			if (line.kind === "requirement_email")
				await createDocEmailDraft(
					tx,
					turn,
					{ kind: "deal", id: result.deal_id },
					line.fields,
					idempotency_key,
				);
			if (result.kind === "new_deal")
				created.set(line_id, { id: result.deal_id, key: idempotency_key });
			lines.push({
				line_id,
				status: "applied",
				idempotency_key,
				result,
				...(undo && { undo: { idempotency_key: undo.idempotency_key } }),
			});
		} catch (error) {
			const refusal = planLineRefusal(error);
			if (!refusal) throw error;
			await sql`rollback to savepoint doc_plan_line`.execute(tx);
			lines.push({ line_id, status: "failed", error: refusal });
			failed = true;
		}
		await sql`release savepoint doc_plan_line`.execute(tx);
	}
	return { kind: proposal.kind, lines };
}

function planLineRefusal(error: unknown) {
	if (error instanceof SaveRefusal) return error.refusal.error;
	if (
		error instanceof DatabaseError &&
		error.constraint === "deal_open_name_unique"
	)
		return "deal_name_exists";
	if (sqlState(error)?.startsWith("23"))
		return "database_refused_the_statement";
}

export async function undoDocPlanLine(
	tx: Transaction<DB>,
	receipt: unknown,
	idempotencyKey: string,
) {
	const undo = undoFields.safeParse(receipt).data;
	if (undo?.idempotency_key !== idempotencyKey)
		throw new SaveRefusal(new Refusal(404, "not_found"));
	const { id, deal_id, kind, change_id } = undo;
	if (kind === "client_contact") {
		await removeDealParty(tx, { deal_id, party_id: id, role: kind }, change_id);
	} else {
		const date = await tx
			.selectFrom("critical_date")
			.select("status")
			.where("id", "=", id)
			.where("deal_id", "=", deal_id)
			.forUpdate()
			.executeTakeFirst();
		if (
			date?.status !== "open" ||
			(await planRevision(tx, "critical_date", { id }))?.id !== change_id
		)
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		await decideDate(tx, id, { status: "dropped", reason: "Undid Doc save" });
	}
	return { id, deal_id, href: dealHref(deal_id) };
}
