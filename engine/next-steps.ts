import { type Context, Hono } from "hono";
import {
	type Expression,
	type ExpressionBuilder,
	sql,
	type Transaction,
} from "kysely";
import pg from "pg";
import {
	type SeenStep,
	STEP_BULLET_KINDS,
	STEP_PURPOSES,
	STEP_REPEAT_CADENCES,
	type StepBullet,
	type StepChangeReceipt,
	type StepChangeRequest,
	type StepCompleteRequest,
	type StepCreateReceipt,
	type StepCreateRequest,
	type StepEndReceipt,
	type StepEndRequest,
	type StepItemEdit,
	type StepItemProgressReceipt,
	type StepItemProgressRequest,
	type StepOpenReceipt,
	type StepPurpose,
	type StepRead,
	type StepReopenRequest,
	type StepSubject,
	type StepTakeReceipt,
	type StepTakeRequest,
	type StepUndoRequest,
} from "../shared/deals.ts";
import { answerNextRead, Refusal, refuse } from "./answer.ts";
import { isCalendarDate } from "./calendar-date.ts";
import type { JsonObject } from "./database.d.ts";
import { recordSignal } from "./doc-preference-learning.ts";
import {
	type AskTarget,
	savePartnerAsk,
} from "./home-inbox-reviews-updates.ts";
import { checkInWording, type StepItem } from "./home-steps.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, type Stamp, userId } from "./next-save.ts";
import { readOldRecordNames } from "./old-record-names.ts";
import { openDealStep, saveOpenStep } from "./open-step.ts";
import {
	isOpenOrdinaryUnlinkedCallStep,
	isOrdinaryUnlinkedCallStep,
} from "./ordinary-step.ts";
import {
	type Check,
	clearable,
	type Fitted,
	fit,
	fitting,
	isBoolean,
	isChangeId,
	isInstant,
	isText,
	isUuid,
	optional,
	orNull,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { latestChange, seenAnswer, unseenChanges } from "./seen-change.ts";

const SUBJECTS = ["deal_id", "party_id", "old_role"] as const;
const RECORDS = ["deal_id", "party_id", "property_id"] as const;
const OLD_ROLE = {
	kind: (value: unknown): value is "lead" | "client" | "vendor" =>
		value === "lead" || value === "client" || value === "vendor",
	id: isUuid,
};
const STEP_SUBJECT = {
	deal_id: optional(isUuid),
	party_id: optional(isUuid),
	old_role: optional(fitting(OLD_ROLE)),
};
type CurrentSubject = { kind: "deal" | "party"; id: string };

function currentSubject(
	deal_id: string | undefined,
	party_id: string | undefined,
): CurrentSubject | undefined {
	if (deal_id && !party_id) return { kind: "deal", id: deal_id };
	if (party_id && !deal_id) return { kind: "party", id: party_id };
}

// A bullet is text, or the dated fact the old system writes and the copy keeps.
const FACT = {
	date: orNull(isCalendarDate),
	kind: (value: unknown): value is (typeof STEP_BULLET_KINDS)[number] =>
		STEP_BULLET_KINDS.some((kind) => kind === value),
	text: isText,
};
const isBullet: Check<StepBullet> = (value): value is StepBullet =>
	isText(value) || fitting(FACT)(value);
const isBullets: Check<StepBullet[]> = (value): value is StepBullet[] =>
	Array.isArray(value) && value.every(isBullet);

const STEP_ITEM = { id: optional(isUuid), bullet: isBullet };
const isStepItems: Check<StepItemEdit[]> = (value): value is StepItemEdit[] =>
	Array.isArray(value) && value.every(fitting(STEP_ITEM));

// The database checks the rest: an item only on a deal, a reason only for a cancel.
const isRepeatCadence: Check<(typeof STEP_REPEAT_CADENCES)[number]> = (
	value,
): value is (typeof STEP_REPEAT_CADENCES)[number] =>
	STEP_REPEAT_CADENCES.some((cadence) => cadence === value);

const isStepPurpose: Check<StepPurpose> = (value): value is StepPurpose =>
	STEP_PURPOSES.some((purpose) => purpose === value);

const STEP_FIELDS = {
	repeat_cadence: clearable(isRepeatCadence),
	purpose: clearable(isStepPurpose),
	what: optional(isText),
	owner_party_id: clearable(isUuid),
	due_on: clearable(isCalendarDate),
	hold_until: clearable(isCalendarDate),
};

const SEEN_CURRENT_STEP = { next_step_id: isUuid, change_id: isChangeId };
const SUBJECT_COMPLETE = {
	idempotency_key: isUuid,
	...STEP_SUBJECT,
	seen_current_step: optional(fitting(SEEN_CURRENT_STEP)),
};

const NEW_STEP = {
	idempotency_key: isUuid,
	...STEP_SUBJECT,
	property_id: optional(isUuid),
	...STEP_FIELDS,
	owner: optional(isText),
	replaces: optional((value): value is "current" => value === "current"),
	seen_current_step: clearable(fitting(SEEN_CURRENT_STEP)),
	what: isText,
	item: optional(
		fitting({ title: isText, bullets: isBullets, source_ref: isText }),
	),
	call: optional(fitting({ activity_id: isUuid, evidence_quote: isText })),
};

const isMeetingRef: Check<string> = (value): value is string =>
	typeof value === "string" &&
	value.length === 16 &&
	/^[0-9a-f]{16}$/.test(value);

type JobStepCreateRequest = StepCreateRequest & { meeting_ref?: string };

const STEP_CHANGES = {
	idempotency_key: isUuid,
	seen_change_id: isChangeId,
	strict_version: optional((value): value is true => value === true),
	require_open: optional((value): value is true => value === true),
	undo_move: optional(isBoolean),
	...STEP_FIELDS,
	item_bullets: optional(isBullets),
	step_items: optional(isStepItems),
};
const STEP_CHANGED = [
	"what",
	"owner_party_id",
	"due_on",
	"hold_until",
	"item_bullets",
	"step_items",
	"repeat_cadence",
	"purpose",
] as const;

const needsStrictVersion = (body: JsonObject) =>
	body.require_open === true || body.undo_move === true || "purpose" in body;

function isStepChange(
	request: Fitted<typeof STEP_CHANGES>,
): request is StepChangeRequest {
	return (
		(!needsStrictVersion(request) || request.strict_version === true) &&
		!(request.step_items && request.item_bullets)
	);
}

const isResolution: Check<"done" | "cancelled"> = (
	value,
): value is "done" | "cancelled" => value === "done" || value === "cancelled";

const STEP_REOPEN = {
	idempotency_key: isUuid,
	base_version: optional(isChangeId),
};
const STEP_END = {
	...STEP_REOPEN,
	resolution: isResolution,
	done_at: optional(isInstant),
	reason: optional(isText),
};

const isQuote: Check<string> = (value): value is string =>
	typeof value === "string" && value.trim().length >= 10;
const STEP_RECONCILE = {
	idempotency_key: isUuid,
	resolution: isResolution,
	activity_id: isUuid,
	evidence: isQuote,
	reason: optional(isText),
};

const ITEM_PROGRESS = {
	idempotency_key: isUuid,
	base_version: isChangeId,
	completed: isBoolean,
};

const STEP_UNDO = { idempotency_key: isUuid, change_id: isChangeId };
const STEP_TAKE = { idempotency_key: isUuid, base_version: isChangeId };

type StepRequest<T> = T & { next_step_id: string };

export async function resolveStepOwner(
	tx: Transaction<DB>,
	{ owner, owner_party_id }: { owner?: string; owner_party_id?: string | null },
) {
	if (owner === undefined) return owner_party_id;
	if (owner_party_id !== undefined)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: ["owner", "owner_party_id"],
			}),
		);
	return userId(tx, owner);
}

async function resolveOldRole(
	tx: Transaction<DB>,
	{
		old_role,
		deal_id,
		party_id,
		property_id,
	}: StepSubject & {
		property_id?: string;
	},
) {
	if (!old_role) return;
	if (deal_id || party_id || property_id)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["old_role"] }),
		);
	const match = await tx
		.selectFrom("outside_id as o")
		.innerJoin("party_role as r", (join) =>
			join
				.onRef("r.party_id", "=", "o.party_id")
				.on("r.role", "=", old_role.kind),
		)
		.select("r.party_id")
		.where("o.source", "=", "old_system")
		.where("o.value", "=", old_role.id.toLowerCase())
		.executeTakeFirst();
	if (!match) throw new SaveRefusal(new Refusal(404, "old_role_not_found"));
	return match.party_id;
}

export async function lockSubject(
	tx: Transaction<DB>,
	{ kind, id }: CurrentSubject,
	exclusive = false,
) {
	const query = tx.selectFrom(kind).select("id").where("id", "=", id);
	// A deal link takes key-share on the party, so the exclusive lock guards eligibility.
	const record = await (exclusive
		? query.forUpdate()
		: query.forNoKeyUpdate()
	).executeTakeFirst();
	if (!record) throw new SaveRefusal(new Refusal(404, "not_found"));
}

export function sameLeadFollowUp(first: string, second: string | null) {
	const action = (text: string | null) =>
		text?.trim().replace(/\s+/g, " ").toLowerCase();
	return action(first) === action(second);
}

export async function lockOrdinaryLeadStep(
	tx: Transaction<DB>,
	party: string,
	owner: string | null,
) {
	await lockSubject(tx, { kind: "party", id: party });
	const {
		rows: [step],
	} = await sql<{ id: string; what: string; due_on: string | null }>`
		select s.id, s.what, s.due_on::text from next_step s
		where s.party_id = ${party}::uuid and s.deal_id is null and s.property_id is null
			and s.owner_party_id = coalesce(${owner}::uuid, ${ACTING_USER})
			and ${isOpenOrdinaryUnlinkedCallStep("s")}
		for update of s
	`.execute(tx);
	return step;
}

export const replacedNextStepReason = "Replaced by a new next step";

async function checkReplacementVersion(
	tx: Transaction<DB>,
	seen: SeenStep | null,
	currentId: string | undefined,
) {
	const current_version = currentId
		? ((await latestChange(tx, "next_step", currentId)) ?? 0)
		: null;
	if (
		seen?.next_step_id !== currentId ||
		(seen && seen.change_id !== current_version)
	)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
}

export async function cancelCurrentStep(
	tx: Transaction<DB>,
	subject: CurrentSubject,
	owner: string | null,
	seen?: SeenStep | null,
	callFollowUp = false,
) {
	const prospect = subject.kind === "party" && seen !== undefined;
	await lockSubject(tx, subject, prospect);
	const subjectColumn = `${subject.kind}_id` as const;
	const ownerId = sql<string>`coalesce(${owner}::uuid, ${ACTING_USER})`;
	if (seen !== undefined) {
		const {
			rows: [context],
		} = await sql<{ has_user: boolean; subject_eligible: boolean }>`
			select ${ACTING_USER} is not null as has_user,
				case when ${prospect}::boolean then exists (
					select from party_role r where r.party_id = ${subject.id}::uuid
					and r.role = 'lead' and r.stage = 'opportunity'
					and not exists (select from deal_party d where d.party_id = r.party_id)
					for no key update of r
				) else true end as subject_eligible
		`.execute(tx);
		if (!context?.has_user)
			throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
		if (!context.subject_eligible)
			throw new SaveRefusal(new Refusal(409, "not_a_prospect"));
	}
	const openStep = (eb: ExpressionBuilder<DB, "next_step">) =>
		eb.and([
			eb(subjectColumn, "=", subject.id),
			eb("status", "=", "open"),
			eb("item_title", "is", null),
			eb("call_activity_id", callFollowUp ? "is not" : "is", null),
			eb("owner_party_id", "=", ownerId),
		]);
	let cancel = tx
		.updateTable("next_step")
		.set({
			resolution: "cancelled",
			resolved_at: sql<string>`clock_timestamp()`,
			resolution_reason: replacedNextStepReason,
		})
		.where(openStep);
	if (seen !== undefined) {
		const current = await tx
			.selectFrom("next_step")
			.select("id")
			.where(openStep)
			.forNoKeyUpdate()
			.executeTakeFirst();
		await checkReplacementVersion(tx, seen, current?.id);
		if (!current) return;
		cancel = cancel.where("id", "=", current.id);
	}
	await cancel.execute();
}

const JOB_CALENDAR_SUBJECT =
	/^([\s\S]+), (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (0?[1-9]|[12][0-9]|3[01]) (?:[1-9]|1[0-2]):[0-5][0-9] (?:AM|PM)/;

function jobStepWording(what: string): string {
	const match = JOB_CALENDAR_SUBJECT.exec(what);
	if (!match || match[0] !== what) return what;
	return `Follow up on the ${match[2]} ${match[3]} meeting: ${match[1]}`;
}

async function openMeetingStep(
	tx: Transaction<DB>,
	{
		deal_id,
		owner_party_id,
		source_ref,
		seen,
	}: {
		deal_id: string;
		owner_party_id: string | null;
		source_ref: string;
		seen: SeenStep | null | undefined;
	},
): Promise<StepCreateReceipt | undefined> {
	await lockSubject(tx, { kind: "deal", id: deal_id });
	const ownerId = sql<string>`coalesce(${owner_party_id}::uuid, ${ACTING_USER})`;
	const {
		rows: [step],
	} = await sql<{ next_step_id: string; change_id: string | null }>`
		select existing.id as next_step_id, (
			select min(id) from change where table_name = 'next_step' and action = 'insert'
				and record = jsonb_build_object('id', existing.id)
		) as change_id
		${openDealStep(deal_id, ownerId, sql.lit(false))}
		and existing.source_ref = ${source_ref}
		${seen === undefined ? sql`` : sql`for no key update of existing`}
	`.execute(tx);
	if (!step) return;
	if (seen !== undefined)
		await checkReplacementVersion(tx, seen, step.next_step_id);
	return {
		next_step_id: step.next_step_id,
		change_id: step.change_id === null ? null : Number(step.change_id),
	};
}

export async function createStep(
	tx: Transaction<DB>,
	request: Omit<JobStepCreateRequest, "idempotency_key">,
	{ reuseMatchingLead = true }: { reuseMatchingLead?: boolean } = {},
): Promise<StepCreateReceipt> {
	const { deal_id, property_id, what, item, call, replaces, meeting_ref } =
		request;
	const { due_on, hold_until, seen_current_step, repeat_cadence, purpose } =
		request;
	if (seen_current_step !== undefined) {
		if (
			(!deal_id && !request.party_id) ||
			!replaces ||
			request.owner !== undefined ||
			request.owner_party_id !== undefined
		)
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", {
					fields: ["seen_current_step"],
				}),
			);
		if (request.party_id && !due_on)
			throw new SaveRefusal(
				new Refusal(400, "missing_required", { fields: ["due_on"] }),
			);
	}
	const copiedParty = await resolveOldRole(tx, request);
	const party_id = copiedParty ?? request.party_id;
	const owner_party_id = (await resolveStepOwner(tx, request)) ?? null;
	const meetingSource =
		meeting_ref === undefined ? null : `meeting:${meeting_ref}`;
	if (meetingSource && deal_id && !party_id && !property_id && !call) {
		const existing = await openMeetingStep(tx, {
			deal_id,
			owner_party_id,
			source_ref: meetingSource,
			seen: seen_current_step,
		});
		if (existing) return existing;
	}
	if (
		reuseMatchingLead &&
		party_id &&
		due_on &&
		!deal_id &&
		!property_id &&
		!replaces &&
		!item &&
		!call &&
		!copiedParty &&
		request.owner === undefined &&
		request.owner_party_id === undefined &&
		hold_until === undefined &&
		repeat_cadence === undefined &&
		purpose === undefined
	) {
		const {
			rows: [lead],
		} = await sql<{ allowed: boolean }>`
			select exists (
				select from party_role r where r.party_id = ${party_id}::uuid
					and r.role = 'lead' and (r.owner_user_id is null or r.owner_user_id = ${ACTING_USER})
					and ${ACTING_USER} is not null and nullif(current_setting('engine.job', true), '') is null
			) as allowed
		`.execute(tx);
		if (lead?.allowed) {
			const current = await lockOrdinaryLeadStep(tx, party_id, owner_party_id);
			if (current && sameLeadFollowUp(current.what, what))
				return {
					next_step_id: current.id,
					change_id: (await latestChange(tx, "next_step", current.id)) ?? null,
				};
		}
	}
	if (replaces) {
		const subject = currentSubject(deal_id, party_id);
		if (!subject || item || property_id)
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", { fields: ["replaces"] }),
			);
		await cancelCurrentStep(
			tx,
			subject,
			owner_party_id,
			seen_current_step,
			Boolean(call),
		);
	}
	const insert = sql<{ id: string }>`
		insert into next_step (created_at, deal_id, party_id, property_id, what, owner_party_id, due_on, hold_until,
			item_title, item_bullets, source_ref, call_activity_id, call_evidence_quote, repeat_cadence, purpose)
		values (now(), ${deal_id ?? null}::uuid, ${party_id ?? null}::uuid, ${property_id ?? null}::uuid, ${what},
			${owner_party_id}::uuid, ${due_on ?? null}::date, ${hold_until ?? null}::date,
			${item?.title ?? null}, ${JSON.stringify(item?.bullets ?? [])}::jsonb, ${item?.source_ref ?? meetingSource},
			${call?.activity_id ?? null}::uuid, ${call?.evidence_quote ?? null}, ${repeat_cadence ?? null},
			${purpose ?? null})
		returning id`;
	const { rows } = await saveOpenStep(
		tx,
		{ deal_id, party_id, owner_party_id, call_activity_id: call?.activity_id },
		() => insert.execute(tx),
	).catch((error: unknown) => {
		const named = RECORDS.map((name) => `next_step_${name}_fkey`);
		if (
			error instanceof pg.DatabaseError &&
			named.includes(error.constraint ?? "")
		)
			throw new SaveRefusal(new Refusal(404, "not_found"));
		throw error;
	});
	const { id } = rows[0] ?? {};
	if (!id) throw new Error("next step insert returned no row");
	return {
		next_step_id: id,
		change_id: await latestChange(tx, "next_step", id),
		...(copiedParty && { party_id: copiedParty }),
	};
}

async function stepAssignmentNotice(
	tx: Transaction<DB>,
	{
		next_step_id,
		change_id,
	}: { next_step_id: string; change_id: number | null },
	oldRole?: NonNullable<StepSubject["old_role"]>["kind"],
) {
	if (change_id === null)
		throw new Error("Step assignment has no recorded change");
	const {
		rows: [assigned],
	} = await sql<{
		recipient_id: string;
		target_kind: AskTarget["kind"];
		target_id: string;
	}>`
		select recipient.id as recipient_id,
			case when s.deal_id is not null then 'deal' else role.role end as target_kind,
			coalesce(s.deal_id, s.party_id) as target_id
		from next_step s
		join app_user recipient on recipient.id = s.owner_party_id and recipient.is_account_partner
		left join lateral (
			select r.role from party_role r
			where r.party_id = s.party_id and r.role in ('lead', 'vendor')
				and (${oldRole ?? null}::text is null or r.role = ${oldRole ?? null})
			order by r.role desc limit 1 for key share
		) role on true
		where s.id = ${next_step_id} and s.status = 'open'
			and recipient.id <> knowledge_partner()
			and (s.deal_id is not null or role.role is not null)
	`.execute(tx);
	if (!assigned) return {};
	const partner_ask_id = await savePartnerAsk(
		tx,
		{ kind: assigned.target_kind, id: assigned.target_id },
		assigned.recipient_id,
		{ kind: "assignment", next_step_id, change_id },
	);
	return { partner_ask_id };
}

// The row lock queues crossed saves, so the later one sees the earlier one's change or end.
async function lockStep(tx: Transaction<DB>, id: string) {
	const step = await tx
		.selectFrom("next_step")
		.select([
			"status",
			"deal_id",
			"party_id",
			"property_id",
			"owner_party_id",
			"item_title",
			"call_activity_id",
			"repeat_cadence",
			"repeat_predecessor_id",
			sql<StepItem[]>`step_items`.as("step_items"),
		])
		.where("id", "=", id)
		.forUpdate()
		.executeTakeFirst();
	if (!step) throw new SaveRefusal(new Refusal(404, "not_found"));
	return step;
}

function editStepItems(items: StepItem[], edits: StepItemEdit[]) {
	const current = new Map(items.map((item) => [item.id, item]));
	return edits.map(({ id, bullet }): StepItem => {
		if (id === undefined)
			return {
				id: crypto.randomUUID(),
				bullet,
				completed_at: null,
				completed_by_user_id: null,
			};
		const item = current.get(id);
		if (!item)
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", { fields: ["step_items"] }),
			);
		current.delete(id);
		return { ...item, bullet };
	});
}

export async function changeStep(
	tx: Transaction<DB>,
	request: StepRequest<StepChangeRequest>,
	stamp: Stamp,
): Promise<StepChangeReceipt> {
	const {
		idempotency_key: _,
		next_step_id,
		seen_change_id,
		strict_version,
		require_open,
		undo_move,
		item_bullets,
		step_items,
		...fields
	} = request;
	if ((step_items || fields.purpose !== undefined) && !stamp.user)
		throw new SaveRefusal(new Refusal(403, "user_decides"));
	const step = await lockStepForLifecycle(tx, next_step_id);
	if ((require_open || step_items) && step.status !== "open")
		throw new SaveRefusal(
			new Refusal(409, "step_ended", { status: step.status }),
		);
	if (strict_version || step_items)
		await checkStepVersion(tx, next_step_id, seen_change_id, false);
	const changes = {
		...fields,
		...(item_bullets && { item_bullets: JSON.stringify(item_bullets) }),
		...(step_items && {
			step_items: JSON.stringify(editStepItems(step.step_items, step_items)),
		}),
	};
	const keys = Object.keys(changes);
	const unseen = await unseenChanges(
		tx,
		"next_step",
		next_step_id,
		seen_change_id,
		keys,
	);
	if (undo_move && step.repeat_cadence && keys.length === 1 && fields.due_on)
		await sql`select set_config('engine.next_step_undo_move_version', ${String(seen_change_id)}, true)`.execute(
			tx,
		);
	await saveOpenStep(
		tx,
		{
			...step,
			owner_party_id:
				fields.owner_party_id === undefined
					? step.owner_party_id
					: fields.owner_party_id,
		},
		() =>
			tx
				.updateTable("next_step")
				.set(changes)
				.where("id", "=", next_step_id)
				.execute(),
	);
	const answer = await seenAnswer(
		tx,
		"next_step",
		next_step_id,
		seen_change_id,
		unseen,
	);
	const intervening = unseen.at(-1);
	const assignedOther =
		stamp.user &&
		fields.owner_party_id &&
		fields.owner_party_id.toLowerCase() !== step.owner_party_id &&
		step.status === "open";
	const written =
		intervening === undefined && !assignedOther
			? null
			: await latestChange(tx, "next_step", next_step_id);
	const notice = assignedOther
		? await stepAssignmentNotice(tx, { next_step_id, change_id: written })
		: {};
	return {
		next_step_id,
		...answer,
		...notice,
		...(written !== null && intervening !== undefined && written > intervening
			? { write_change_id: written }
			: {}),
	};
}

async function checkStepVersion(
	tx: Transaction<DB>,
	id: string,
	base_version: number | undefined,
	allowOmitted: boolean,
) {
	if (base_version === undefined) {
		if (allowOmitted) return;
		throw new SaveRefusal(
			new Refusal(400, "missing_required", { fields: ["base_version"] }),
		);
	}
	const current_version = (await latestChange(tx, "next_step", id)) ?? 0;
	if (base_version !== current_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
}

async function setItemProgress(
	tx: Transaction<DB>,
	{
		next_step_id,
		item_id,
		base_version,
		completed,
	}: StepItemProgressRequest & { next_step_id: string; item_id: string },
	stamp: Stamp,
): Promise<StepItemProgressReceipt> {
	if (!stamp.user) throw new SaveRefusal(new Refusal(403, "user_decides"));
	const step = await lockStepForLifecycle(tx, next_step_id);
	await checkStepVersion(tx, next_step_id, base_version, false);
	if (step.status !== "open")
		throw new SaveRefusal(
			new Refusal(409, "step_ended", { status: step.status }),
		);
	const item = step.step_items.find(({ id }) => id === item_id);
	if (!item) throw new SaveRefusal(new Refusal(404, "not_found"));
	if ((item.completed_at !== null) === completed)
		return { next_step_id, item_id, change_id: base_version };

	const completion = completed
		? await tx
				.selectNoFrom([
					ACTING_USER.as("completed_by_user_id"),
					sql<string>`to_jsonb(now())`.as("completed_at"),
				])
				.executeTakeFirstOrThrow()
		: { completed_by_user_id: null, completed_at: null };
	const step_items = step.step_items.map((candidate) =>
		candidate.id === item_id ? { ...candidate, ...completion } : candidate,
	);
	await tx
		.updateTable("next_step")
		.set({ step_items: JSON.stringify(step_items) })
		.where("id", "=", next_step_id)
		.execute();
	return {
		next_step_id,
		item_id,
		change_id: await latestChange(tx, "next_step", next_step_id),
	};
}

async function takeStep(
	tx: Transaction<DB>,
	{ next_step_id, base_version }: StepRequest<StepTakeRequest>,
	stamp: Stamp,
): Promise<StepTakeReceipt> {
	const partners = stamp.user
		? await tx
				.selectFrom("app_user")
				.select(["id", "slug"])
				.where("is_account_partner", "=", true)
				.execute()
		: [];
	const actor = partners.find((partner) => partner.slug === stamp.user);
	if (!actor) throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	await sql`select from deal d join next_step s on s.deal_id = d.id
		where s.id = ${next_step_id}::uuid for no key update of d`.execute(tx);
	const step = await tx
		.selectFrom("next_step as s")
		.select(["s.status", "s.deal_id", "s.party_id", "s.owner_party_id"])
		.where("s.id", "=", next_step_id)
		.where(isOrdinaryUnlinkedCallStep("s"))
		.forUpdate()
		.executeTakeFirst();
	if (!step || !partners.some((partner) => partner.id === step.owner_party_id))
		throw new SaveRefusal(new Refusal(404, "not_found"));
	// A second session sees the earlier take as a version conflict.
	await checkStepVersion(tx, next_step_id, base_version, false);
	if (step.status !== "open")
		throw new SaveRefusal(
			new Refusal(409, "step_ended", { status: step.status }),
		);
	const owner_party_id = actor.id;
	if (step.owner_party_id === owner_party_id)
		throw new SaveRefusal(new Refusal(404, "not_found"));
	await saveOpenStep(tx, { ...step, owner_party_id }, () =>
		tx
			.updateTable("next_step")
			.set({ owner_party_id })
			.where("id", "=", next_step_id)
			.execute(),
	);
	return {
		next_step_id,
		owner_party_id,
		change_id: await latestChange(tx, "next_step", next_step_id),
	};
}

export async function lockStepForLifecycle(tx: Transaction<DB>, id: string) {
	const target = await tx
		.selectFrom("next_step")
		.select(["deal_id", "party_id"])
		.where("id", "=", id)
		.executeTakeFirst();
	if (!target) throw new SaveRefusal(new Refusal(404, "not_found"));
	const subject = currentSubject(
		target.deal_id ?? undefined,
		target.party_id ?? undefined,
	);
	if (subject) await lockSubject(tx, subject);
	return lockStep(tx, id);
}

const activeSuccessor = (id: Expression<string>) =>
	sql<boolean>`successor.repeat_predecessor_id = ${id} and successor.resolution is distinct from 'expired'`;

export async function repeatSuccessor(tx: Transaction<DB>, stepId: string) {
	const successor = await tx
		.selectFrom("next_step as successor")
		.select([
			"successor.id as next_step_id",
			"successor.due_on",
			"successor.id as activity_id",
		])
		.where(activeSuccessor(sql.val(stepId)))
		.executeTakeFirst();
	return successor ? { successor } : {};
}

async function completeStep(
	tx: Transaction<DB>,
	id: string,
	doneAt: Expression<string>,
	reason: string | null = null,
	outcome: string | null = null,
) {
	await sql`select complete_next_step(${id}::uuid, ${doneAt}::timestamptz, ${reason}::text, ${outcome}::text)`.execute(
		tx,
	);
}

type ReviewedSteps = readonly [
	ordinary: SeenStep | null,
	callFollowUp: SeenStep | null,
];

async function lockReviewedDealSteps(
	tx: Transaction<DB>,
	dealId: string,
	proofs: ReviewedSteps,
) {
	await lockSubject(tx, { kind: "deal", id: dealId });
	const current = await tx
		.selectFrom("next_step")
		.select(["id", "call_activity_id"])
		.where("deal_id", "=", dealId)
		.where("owner_party_id", "=", ACTING_USER)
		.where("status", "=", "open")
		.where("item_title", "is", null)
		.orderBy("id")
		.forUpdate()
		.execute();
	const [ordinary, followUp] = proofs;
	for (const [call, proof] of [
		[false, ordinary],
		[true, followUp],
	] as const) {
		const step = current.find(
			({ call_activity_id }) => Boolean(call_activity_id) === call,
		);
		if (step?.id !== proof?.next_step_id)
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		if (proof)
			await checkStepVersion(tx, proof.next_step_id, proof.change_id, false);
	}
}

export async function replaceReviewedDealStep(
	tx: Transaction<DB>,
	dealId: string,
	proofs: ReviewedSteps,
	{ what, due_on }: { what: string; due_on: string | null },
) {
	await lockReviewedDealSteps(tx, dealId, proofs);
	if (proofs[1])
		await cancelCurrentStep(
			tx,
			{ kind: "deal", id: dealId },
			null,
			undefined,
			true,
		);
	return createStep(tx, { deal_id: dealId, what, due_on, replaces: "current" });
}

export async function completeReviewedDealActions(
	tx: Transaction<DB>,
	dealId: string,
	proofs: ReviewedSteps,
	outcome: string | undefined,
) {
	await lockReviewedDealSteps(tx, dealId, proofs);
	const completed = [];
	for (const proof of proofs) {
		if (!proof) continue;
		const { next_step_id } = proof;
		await completeStep(tx, next_step_id, sql`clock_timestamp()`, null, outcome);
		const change_id = await latestChange(tx, "next_step", next_step_id);
		if (change_id === null) throw new Error("Step completion was not recorded");
		completed.push({ next_step_id, change_id });
	}
	return completed;
}

async function endStep(
	tx: Transaction<DB>,
	request: StepRequest<StepEndRequest>,
	stamp: Stamp,
): Promise<StepEndReceipt> {
	const { next_step_id, resolution, done_at, reason, base_version } = request;
	const { status, item_title, owner_party_id } = await lockStepForLifecycle(
		tx,
		next_step_id,
	);
	await checkStepVersion(
		tx,
		next_step_id,
		base_version,
		stamp.job !== undefined || item_title !== null,
	);
	if (status !== "open")
		throw new SaveRefusal(new Refusal(409, "step_ended", { status }));
	if (resolution === "done") {
		await completeStep(
			tx,
			next_step_id,
			done_at ? sql.val(done_at) : sql`now()`,
			reason,
		);
	} else {
		await tx
			.updateTable("next_step")
			.set({
				resolution,
				resolution_reason: reason ?? null,
				done_at: done_at ?? null,
				resolved_at: sql<string>`now()`,
			})
			.where("id", "=", next_step_id)
			.execute();
	}
	const change_id = await latestChange(tx, "next_step", next_step_id);
	if (resolution === "cancelled" && reason?.trim() && change_id !== null)
		await recordSignal(
			tx,
			"drop_step",
			`drop_step/${next_step_id}/${change_id}`,
			owner_party_id,
		);
	return {
		next_step_id,
		status: resolution,
		change_id,
		...(resolution === "done" && (await repeatSuccessor(tx, next_step_id))),
	};
}

async function reconcileStep(
	tx: Transaction<DB>,
	request: StepRequest<Fitted<typeof STEP_RECONCILE>>,
): Promise<JsonObject> {
	const { next_step_id, resolution, activity_id, evidence, reason } = request;
	const { status } = await lockStepForLifecycle(tx, next_step_id);
	const mine = await tx
		.selectFrom("next_step")
		.select("id")
		.where("id", "=", next_step_id)
		.where("owner_party_id", "=", ACTING_USER)
		.executeTakeFirst();
	if (!mine) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (status !== "open")
		return { next_step_id, status, already_resolved: true };
	await sql`select settle_next_step_by_email(${next_step_id}::uuid, ${activity_id}::uuid,
		${resolution}::text, ${evidence}::text, ${reason ?? null}::text)`.execute(
		tx,
	);
	return {
		next_step_id,
		status: resolution,
		change_id: await latestChange(tx, "next_step", next_step_id),
	};
}

async function completeCurrentStep(
	tx: Transaction<DB>,
	request: StepCompleteRequest,
): Promise<StepEndReceipt> {
	const copiedParty = await resolveOldRole(tx, request);
	const subject = currentSubject(
		request.deal_id,
		copiedParty ?? request.party_id,
	);
	if (!subject)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: [...SUBJECTS] }),
		);
	await lockSubject(tx, subject);
	const step = await tx
		.selectFrom("next_step")
		.select(["id", "repeat_cadence"])
		.where(`${subject.kind}_id`, "=", subject.id)
		.where("owner_party_id", "=", ACTING_USER)
		.where("status", "=", "open")
		.where("item_title", "is", null)
		.where("call_activity_id", "is", null)
		.forUpdate()
		.executeTakeFirst();
	const seen = request.seen_current_step;
	if (seen || step?.repeat_cadence) {
		const current = step
			? {
					next_step_id: step.id,
					change_id: (await latestChange(tx, "next_step", step.id)) ?? 0,
				}
			: null;
		if (
			!current ||
			seen?.next_step_id.toLowerCase() !== current.next_step_id ||
			seen.change_id !== current.change_id
		)
			throw new SaveRefusal(
				new Refusal(409, "version_conflict", {
					current_step: current,
					current_version: current?.change_id ?? null,
				}),
			);
	}
	if (!step) throw new SaveRefusal(new Refusal(409, "no_open_step"));
	await completeStep(tx, step.id, sql`clock_timestamp()`);
	return {
		next_step_id: step.id,
		status: "done",
		...(copiedParty && { party_id: copiedParty }),
		...(step.repeat_cadence && {
			change_id: await latestChange(tx, "next_step", step.id),
			...(await repeatSuccessor(tx, step.id)),
		}),
	};
}

const untouchedRepeatSuccessor = (parentId: Expression<string>) =>
	sql<string | null>`(
		select successor.id from next_step successor where ${activeSuccessor(parentId)} and successor.status = 'open'
			and not exists (
				select from change c where c.table_name = 'next_step'
					and c.record = jsonb_build_object('id', successor.id) and c.action <> 'insert'
			)
			and not exists (
				select from change c where c.table_name = 'home_mark' and c.record =
					jsonb_build_object('user_id', successor.owner_party_id, 'item_id', successor.id, 'item_kind', 'next_step')
			)
			and not exists (select from proposal p where p.next_step_id = successor.id or p.merged_step_id = successor.id)
	)`;

export const repeatUndoEligible = sql<boolean>`
	case when s.repeat_cadence is not null
		then ${untouchedRepeatSuccessor(sql.ref("s.id"))} is not null
		else not exists (select from next_step successor where ${activeSuccessor(sql.ref("s.id"))})
	end`;

export function automaticResolutions(tx: Transaction<DB>) {
	const owner = sql<string>`current_setting('engine.user_id')::uuid`;
	return tx
		.selectFrom("next_step as s")
		.innerJoin("deal as d", "d.id", "s.deal_id")
		.innerJoinLateral(
			(eb) =>
				eb
					.selectFrom("change as c")
					.select([
						"id",
						"action",
						"old_value",
						"new_value",
						"changed_by_job",
						"changed_for_user_id",
						"changed_at",
					])
					.where("table_name", "=", "next_step")
					.where("record", "=", sql<JsonObject>`jsonb_build_object('id', s.id)`)
					.orderBy("id", "desc")
					.limit(1)
					.as("h"),
			(join) => join.onTrue(),
		)
		.where("s.owner_party_id", "=", owner)
		.where("s.item_title", "is", null)
		.where("s.status", "=", "done")
		.where("h.changed_for_user_id", "=", owner)
		.where("h.changed_by_job", "<>", "old_system")
		.where("h.action", "=", "update")
		.where(
			sql<boolean>`h.old_value @> '{"resolution":null}' and h.new_value @> '{"resolution":"done"}'`,
		);
}

async function lockRepeatSuccessor(tx: Transaction<DB>, next_step_id: string) {
	return tx
		.selectFrom("next_step as successor")
		.select(["id", "status"])
		.where(activeSuccessor(sql.val(next_step_id)))
		.forUpdate()
		.executeTakeFirst();
}

async function reopenStep(
	tx: Transaction<DB>,
	request: StepRequest<StepReopenRequest>,
	stamp: Stamp,
): Promise<StepOpenReceipt> {
	const { next_step_id } = request;
	const step = await lockStepForLifecycle(tx, next_step_id);
	const successor =
		step.status === "done"
			? await lockRepeatSuccessor(tx, next_step_id)
			: undefined;
	const repeat = step.repeat_cadence !== null || successor !== undefined;
	await checkStepVersion(
		tx,
		next_step_id,
		request.base_version,
		stamp.job !== undefined && !repeat,
	);
	if (step.status === "open")
		throw new SaveRefusal(new Refusal(409, "step_open"));
	if (step.status === "expired" && step.repeat_predecessor_id)
		throw new SaveRefusal(
			new Refusal(409, "step_ended", { status: step.status }),
		);
	if (step.status === "done") {
		const {
			rows: [completion],
		} = await sql<{ proposal: boolean; direct: boolean }>`
			select exists (
				select from proposal p where p.next_step_id = s.id and p.kind = 'next_step_done'
					and p.status = 'accepted' and p.decided_at = s.done_at
			) as proposal, exists (
				select from change c where c.id = ${request.base_version ?? null}::bigint
					and c.changed_by_user_id is not null and c.old_value @> '{"resolution":null}'
					and c.new_value @> '{"resolution":"done"}'
			) as direct from next_step s where s.id = ${next_step_id}
		`.execute(tx);
		if (
			completion?.proposal ||
			(repeat && (!stamp.user || !completion?.direct))
		)
			throw new SaveRefusal(
				new Refusal(409, "step_ended", { status: step.status }),
			);
	}
	return reopenLockedStep(tx, next_step_id, step, successor);
}

async function undoAutomaticResolution(
	tx: Transaction<DB>,
	{ next_step_id, change_id }: StepRequest<StepUndoRequest>,
): Promise<StepOpenReceipt> {
	const step = await lockStepForLifecycle(tx, next_step_id);
	const completion = await automaticResolutions(tx)
		.select("h.id")
		.where("s.id", "=", next_step_id)
		.where("h.id", "=", String(change_id))
		.where(
			sql<boolean>`(s.repeat_cadence is null or h.changed_at >= now() - interval '7 days')`,
		)
		.executeTakeFirst();
	if (!completion)
		throw new SaveRefusal(new Refusal(409, "automatic_resolution_changed"));
	const successor = await lockRepeatSuccessor(tx, next_step_id);
	return reopenLockedStep(tx, next_step_id, step, successor);
}

async function reopenLockedStep(
	tx: Transaction<DB>,
	next_step_id: string,
	step: Awaited<ReturnType<typeof lockStep>>,
	successor: Awaited<ReturnType<typeof lockRepeatSuccessor>>,
): Promise<StepOpenReceipt> {
	if (step.status === "done" && (step.repeat_cadence || successor)) {
		const {
			rows: [state],
		} = await sql<{ untouched: string | null }>`
			select ${untouchedRepeatSuccessor(sql.val(next_step_id))} as untouched
		`.execute(tx);
		if (!successor || state?.untouched !== successor.id)
			throw new SaveRefusal(
				new Refusal(409, "version_conflict", {
					rule: "repeat_successor_changed",
					current_step: successor
						? {
								next_step_id: successor.id,
								change_id: await latestChange(tx, "next_step", successor.id),
								status: successor.status,
							}
						: null,
				}),
			);
		await tx
			.updateTable("next_step")
			.set({ resolution: "expired", resolved_at: sql<string>`now()` })
			.where("id", "=", successor.id)
			.execute();
	}
	await saveOpenStep(tx, step, () =>
		tx
			.updateTable("next_step")
			.set({
				resolution: null,
				resolution_reason: null,
				completion_outcome: null,
				done_at: null,
				resolved_at: null,
			})
			.where("id", "=", next_step_id)
			.execute(),
	);
	return { next_step_id, status: "open" };
}

// A save on one step, which its request names so its receipt does too.
const stepSave =
	<Request extends JsonObject>(
		verb: string,
		parse: (body: JsonObject, c: Context<NextSaveEnv>) => Refusal | Request,
		change: (
			tx: Transaction<DB>,
			request: Request & { next_step_id: string },
			stamp: Stamp,
		) => Promise<JsonObject>,
	) =>
	(c: Context<NextSaveEnv>) => {
		const next_step_id = c.req.param("step") ?? "";
		return answerNextSave(
			c,
			verb,
			(body) => {
				if (!isUuid(next_step_id)) return new Refusal(404, "not_found");
				const request = parse(body, c);
				return request instanceof Refusal
					? request
					: { ...request, next_step_id: next_step_id.toLowerCase() };
			},
			(tx, request) => change(tx, request, c.get("stamp")),
		);
	};

export const nextSteps = new Hono<NextSaveEnv>()
	.post("/next-steps", (c) =>
		answerNextSave(
			c,
			"next-step-create",
			(body) => {
				const job = c.get("stamp").job;
				const request: JobStepCreateRequest | Refusal = fit(
					body,
					{
						...NEW_STEP,
						meeting_ref: optional(
							(value): value is string =>
								job !== undefined && isMeetingRef(value),
						),
					},
					["idempotency_key", "what"],
					[...RECORDS, "old_role"],
				);
				if (request instanceof Refusal) return request;
				if (request.meeting_ref !== undefined && request.item)
					return new Refusal(400, "invalid_field_value", {
						fields: ["meeting_ref", "item"],
					});
				if (
					c.get("stamp").user &&
					request.replaces &&
					(request.deal_id || request.party_id) &&
					request.seen_current_step === undefined
				)
					return new Refusal(400, "missing_required", {
						fields: ["seen_current_step"],
					});
				return request;
			},
			async (tx, request) => {
				const what = c.get("stamp").job
					? jobStepWording(request.what)
					: request.what;
				const step = await createStep(
					tx,
					{ ...request, what },
					{ reuseMatchingLead: false },
				);
				const notice =
					c.get("stamp").user && (request.owner || request.owner_party_id)
						? await stepAssignmentNotice(tx, step, request.old_role?.kind)
						: {};
				return { ...step, ...notice } satisfies StepCreateReceipt;
			},
			201,
		),
	)
	.post("/next-steps/complete", (c) =>
		answerNextSave(
			c,
			"next-step-complete-current",
			(body) => fit(body, SUBJECT_COMPLETE, ["idempotency_key"], SUBJECTS),
			completeCurrentStep,
		),
	)
	.post(
		"/next-steps/:step/changes",
		stepSave(
			"next-step-changes",
			(body) => {
				const request = fit(
					body,
					STEP_CHANGES,
					needsStrictVersion(body)
						? ["idempotency_key", "seen_change_id", "strict_version"]
						: ["idempotency_key", "seen_change_id"],
					STEP_CHANGED,
				);
				if (request instanceof Refusal) return request;
				if (!isStepChange(request))
					return new Refusal(400, "invalid_field_value", {
						fields: ["step_items", "item_bullets"],
					});
				if (!request.step_items) return request;
				return {
					...request,
					step_items: request.step_items.map((item) =>
						item.id === undefined
							? item
							: { ...item, id: item.id.toLowerCase() },
					),
				};
			},
			changeStep,
		),
	)
	.post(
		"/next-steps/:step/items/:item/progress",
		stepSave(
			"next-step-item-progress",
			(body, c) => {
				const id = c.req.param("item");
				if (!isUuid(id)) return new Refusal(404, "not_found");
				const request = fit(body, ITEM_PROGRESS, [
					"idempotency_key",
					"base_version",
					"completed",
				]);
				return request instanceof Refusal
					? request
					: { ...request, item_id: id.toLowerCase() };
			},
			setItemProgress,
		),
	)
	.post(
		"/next-steps/:step/take",
		stepSave(
			"next-step-take",
			(body) => fit(body, STEP_TAKE, ["idempotency_key", "base_version"]),
			takeStep,
		),
	)
	.post(
		"/next-steps/:step/end",
		stepSave(
			"next-step-end",
			(body) => fit(body, STEP_END, ["idempotency_key", "resolution"]),
			endStep,
		),
	)
	.post(
		"/next-steps/:step/reopen",
		stepSave(
			"next-step-reopen",
			(body) => fit(body, STEP_REOPEN, ["idempotency_key"]),
			reopenStep,
		),
	);

async function readStep(
	db: Transaction<DB>,
	id: string,
): Promise<StepRead | Refusal> {
	const step = await db
		.selectFrom("next_step as s")
		.leftJoin("party as p", "p.id", "s.party_id")
		.select([
			"s.id",
			"s.what",
			sql<
				StepRead["party"]
			>`case when p.id is not null then jsonb_build_object('id', p.id, 'name', p.name) end`.as(
				"party",
			),
			"s.due_on as due",
			// The step's own checks hold these two to their words.
			sql<StepRead["status"]>`s.status`.as("status"),
			sql<StepRead["cadence"]>`s.repeat_cadence`.as("cadence"),
		])
		.where("s.id", "=", id)
		.executeTakeFirst();
	if (!step) return new Refusal(404, "not_found");
	const names = await readOldRecordNames(db, [step.what]);
	return {
		...step,
		what: checkInWording(step.what, names),
		change_id: (await latestChange(db, "next_step", id)) ?? 0,
	};
}

export const nextStepReads = new Hono<NextSaveEnv>().get(
	"/next-steps/:step",
	async (c) => {
		c.header("Cache-Control", "private, no-store");
		const id = c.req.param("step").toLowerCase();
		return isUuid(id)
			? answerNextRead(c, "read-next-step", (db) => readStep(db, id))
			: refuse(c, new Refusal(400, "invalid_field_value"));
	},
);

export const stepReconciliation = new Hono<NextSaveEnv>().post(
	"/next-steps/:step/reconcile",
	stepSave(
		"next-step-reconcile",
		(body) => {
			const request = fit(body, STEP_RECONCILE, [
				"idempotency_key",
				"resolution",
				"activity_id",
				"evidence",
			]);
			if (request instanceof Refusal) return request;
			if (request.resolution === "cancelled" && request.reason === undefined)
				return new Refusal(400, "missing_required", { fields: ["reason"] });
			if (request.resolution === "done" && request.reason !== undefined)
				return new Refusal(400, "invalid_field_value", { fields: ["reason"] });
			return { ...request, activity_id: request.activity_id.toLowerCase() };
		},
		reconcileStep,
	),
);

export const automaticStepUndo = new Hono<NextSaveEnv>().post(
	"/next-steps/:step/undo-automatic-resolution",
	stepSave(
		"next-step-undo-automatic-resolution",
		(body) => fit(body, STEP_UNDO, ["idempotency_key", "change_id"]),
		undoAutomaticResolution,
	),
);
