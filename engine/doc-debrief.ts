import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import type {
	DebriefProposal,
	DebriefResult,
	MaterializeDebrief,
	UndoDebrief,
} from "../shared/doc-debrief.ts";
import type { TourPlanSnapshot } from "../shared/tours.ts";
import { Refusal } from "./answer.ts";
import { heldEmails } from "./contact-holds.ts";
import type { Json, JsonObject } from "./database.d.ts";
import { planningFor, planTour } from "./deals/tour-plan.ts";
import { tourBrokers } from "./deals/tour-plan-query.ts";
import {
	cancelPlan,
	lockTourDeal,
	planSnapshot,
	savePlan,
} from "./deals/tours.ts";
import {
	type PrepareDealEmail,
	readDealDigest,
	type ValidateDealSource,
} from "./doc-deal-contract.ts";
import { docEmailValues } from "./doc-email.ts";
import {
	checkMandatoryProposalTemplate,
	checkRepresentationBeforeOutreach,
} from "./doc-knowledge-gates.ts";
import {
	debriefNoteChanges,
	deleteDebriefNote,
	docDueOn,
	docPlanLineId,
	requireUnchangedDebriefNote,
	saveDocNote,
} from "./doc-record-save.ts";
import { currentProposalGuidance } from "./doc-task-guidance.ts";
import { docText } from "./doc-text.ts";
import { sqlState } from "./failure.ts";
import {
	eligibleAskRecipient,
	savePartnerAsk,
} from "./home-inbox-reviews-updates.ts";
import { DocNotices } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import type { DB, DocDebriefDraft } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

type Tx = Transaction<DB>;
type Lines = DebriefProposal["lines"];
type Tour = NonNullable<Lines["tour"]>;
type Broker = Lines["brokers"][number];
type Target = DebriefProposal["target"];

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const revision = z.int().positive();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const changeId = z.string().regex(/^[1-9][0-9]*$/);
export const debriefDay = z
	.string()
	.refine((value) => docDueOn.safeParse(value).success);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const line = z.strictObject({ line_id: docPlanLineId });
const planVersion = z.strictObject({ id: uuid, revision });
const brokerLine = line.extend({
	stop_ids: z.array(docPlanLineId).min(1),
	recipient_party_id: uuid,
	recipient: docEmailValues.shape.recipients.element,
	...docEmailValues.pick({ subject: true, body: true }).shape,
});
const tourLine = line.extend({
	plan: planVersion.nullable(),
	day: debriefDay,
	start: time,
	notes: docText.nullable(),
	stops: z.array(line.extend({ property_id: uuid, time })).min(1),
});
const linesSchema = z.strictObject({
	note: line.extend({ summary: docText }).nullable(),
	ask: line
		.extend({ note_line_id: docPlanLineId, recipient_id: uuid })
		.nullable(),
	tour: tourLine.nullable(),
	brokers: z.array(brokerLine),
});
export const debriefToolFields = linesSchema
	.extend({
		tour: tourLine.extend({ plan: uuid.nullable() }).nullable(),
		brokers: z.array(brokerLine.omit({ recipient: true })),
	})
	.partial();
const sourcesSchema = z.strictObject({
	deal_change_id: changeId,
	phase: z.string().nullable(),
	evidence: z.array(z.strictObject({ id: uuid, version: z.string() })),
	guidance_digest: digest,
	scope_hash: digest,
	open_plans: z.array(planVersion),
});
export const debriefProposal = z.strictObject({
	kind: z.literal("debrief"),
	target: z.strictObject({
		ref: z.strictObject({ kind: z.literal("deal"), id: uuid }),
		label: z.string(),
	}),
	sources: sourcesSchema,
	lines: linesSchema,
}) satisfies z.ZodType<DebriefProposal>;
export const debriefEdits = debriefProposal.omit({ target: true }).extend({
	proposal_hash: digest,
});
const resultSchema = z.strictObject({
	kind: z.literal("debrief"),
	deal_id: uuid,
	confirmation_id: uuid,
	note_id: uuid.nullable(),
	note_change_id: changeId.nullable(),
	link_change_id: changeId.nullable(),
	tour_id: uuid.nullable(),
	tour_revision: revision.nullable(),
	ask_id: uuid.nullable(),
	recipient_id: uuid.nullable(),
	draft_line_ids: z.array(docPlanLineId),
}) satisfies z.ZodType<DebriefResult>;
const beforePlan = planVersion.extend({
	planned_on: debriefDay,
	planned_start_time: time.nullable(),
	notes: z.string().nullable(),
	stops: z.array(
		z.object({ property_id: uuid, planned_start_time: time.nullable() }),
	),
});
const receipt = z.object({
	result: resultSchema,
	undo: z.object({
		before: beforePlan.nullable(),
		post_hash: digest,
		line_hashes: z.array(digest),
	}),
});
type Receipt = z.infer<typeof receipt>;
const draftRequest = z.strictObject({
	idempotency_key: uuid,
	confirmation_id: uuid,
	line_hash: digest,
}) satisfies z.ZodType<MaterializeDebrief>;
const undoRequest = z.strictObject({
	idempotency_key: uuid,
	confirmation_id: uuid,
	result: resultSchema,
}) satisfies z.ZodType<UndoDebrief>;
const undoVerb = "doc-debrief-undo";

function stale(): never {
	throw new SaveRefusal(new Refusal(409, "version_conflict"));
}

function missing(): never {
	throw new SaveRefusal(new Refusal(404, "not_found"));
}

function invalid(): never {
	throw new SaveRefusal(
		new Refusal(400, "invalid_field_value", { fields: ["lines"] }),
	);
}

export const allowsDebrief = (context: unknown) =>
	isArguments(context) &&
	context.debrief === true &&
	context.kind === "deal" &&
	isUuid(context.id) &&
	!("skill" in context) &&
	!("second_opinion_of" in context);

const equal = (first: Json | undefined, second: Json | undefined) =>
	sortedHash({ value: first }) === sortedHash({ value: second });
const unique = (values: string[]) => [...new Set(values)].sort();
const ids = (items: { line_id: string }[]) =>
	items.map(({ line_id }) => line_id);

function checkLineIds({ note, ask, tour, brokers }: Lines) {
	const allIds = ids([
		...[note, ask, tour].filter((item) => item !== null),
		...(tour?.stops ?? []),
		...brokers,
	]);
	if (unique(allIds).length !== allIds.length) invalid();
}

function checkLineShape(lines: Lines) {
	const { note, ask, tour, brokers } = lines;
	checkLineIds(lines);
	if (
		(!note && !tour) ||
		(tour &&
			(!tour.stops.length || propertyIds(tour).length !== tour.stops.length)) ||
		(ask && note?.line_id !== ask.note_line_id) ||
		unique(brokers.map(({ recipient_party_id }) => recipient_party_id))
			.length !== brokers.length
	)
		invalid();
	const stopIds = new Set(ids(tour?.stops ?? []));
	for (const broker of brokers)
		if (
			unique(broker.stop_ids).length !== broker.stop_ids.length ||
			broker.stop_ids.some((id) => !stopIds.has(id))
		)
			invalid();
}

function reviewedBroker(original: Lines, tour: Tour | null, broker: Broker) {
	const old = original.brokers.find(
		({ line_id }) => line_id === broker.line_id,
	);
	if (
		!old ||
		old.recipient !== broker.recipient ||
		old.recipient_party_id !== broker.recipient_party_id
	)
		invalid();
	const visits =
		tour?.stops.filter(({ line_id }) => old.stop_ids.includes(line_id)) ?? [];
	const stop_ids = ids(visits);
	if (
		!equal(broker.stop_ids, old.stop_ids) &&
		!equal(broker.stop_ids, stop_ids)
	)
		invalid();
	if (!stop_ids.length) return [];
	const previous = original.tour?.stops.filter(({ line_id }) =>
		old.stop_ids.includes(line_id),
	);
	if (
		(!equal(visits, previous) || tour?.day !== original.tour?.day) &&
		broker.subject === old.subject &&
		broker.body === old.body
	)
		stale();
	return [{ ...broker, stop_ids }];
}

export function reviewDebriefLines(original: Lines, edited: Lines): Lines {
	checkLineIds(edited);
	const { note, tour } = edited;
	const { ask } = edited;
	if (
		(note && note.line_id !== original.note?.line_id) ||
		(ask && !equal(ask, original.ask)) ||
		(tour &&
			(tour.line_id !== original.tour?.line_id ||
				!equal(tour.plan, original.tour?.plan) ||
				tour.stops.some(
					(stop) =>
						!original.tour?.stops.some(
							(old) =>
								old.line_id === stop.line_id &&
								old.property_id === stop.property_id,
						),
				)))
	)
		invalid();
	for (const { stop_ids } of edited.brokers)
		if (unique(stop_ids).length !== stop_ids.length) invalid();
	const lines = {
		note,
		ask: note ? ask : null,
		tour,
		brokers: edited.brokers.flatMap((broker) =>
			reviewedBroker(original, tour, broker),
		),
	};
	checkLineShape(lines);
	return lines;
}

async function ownedDeal(tx: Tx, owner: string, deal: string) {
	const {
		rows: [row],
	} = await sql<{ deal_change_id: string; phase: string | null }>`
		select (select max(c.id)::text from change c where c.table_name = 'deal'
			and c.record = jsonb_build_object('id', d.id)) as deal_change_id,
			(select phase from deal_phase_change where deal_id = d.id order by happened_at desc limit 1) as phase
		from deal d join app_user u on u.id = d.owner_user_id and u.is_account_partner
		where d.id = ${deal} and d.owner_user_id = ${owner}
	`.execute(tx);
	return row ?? missing();
}

const propertyIds = (tour: Tour | null) =>
	unique(tour?.stops.map(({ property_id }) => property_id) ?? []);
const brokerIds = (lines: Lines) =>
	unique(lines.brokers.map(({ recipient_party_id }) => recipient_party_id));

async function scopeFacts(tx: Tx, deal: string, lines: Lines) {
	const properties = propertyIds(lines.tour);
	const parties = brokerIds(lines);
	const {
		rows: [scope],
	} = await sql<{
		properties: string[];
		roles: { party_id: string; role: string }[];
		ownership: Json;
		addresses: Json;
		partners: Json;
	}>`
		select array(select property_id from deal_property where deal_id = ${deal}
			and property_id = any(${properties}::uuid[]) order by property_id) as properties,
			array(select jsonb_build_object('party_id', party_id, 'role', role)
				from deal_party where deal_id = ${deal} and party_id = any(${parties}::uuid[])
				order by party_id, role) as roles,
			array(select jsonb_build_array(p.id, p.address, p.name, p.latitude, p.longitude,
				b.id, b.party_id, b.kind, b.started_on, b.ended_on)
				from property p left join building_ownership b on b.property_id = p.id
					and b.kind in ('listing_agent','landlord_rep')
				where p.id = any(${properties}::uuid[]) order by p.id, b.id) as ownership,
			array(select jsonb_build_array(id, party_id, address, is_primary)
				from party_email where party_id = any(${parties}::uuid[]) and label = 'work'
				order by id) as addresses,
			array(select id from app_user where is_account_partner order by id) as partners
	`.execute(tx);
	if (
		!scope ||
		scope.properties.length !== properties.length ||
		parties.some(
			(id) =>
				!scope.roles.some(
					(role) =>
						role.party_id === id &&
						["listing_agent", "landlord_rep"].includes(role.role),
				),
		)
	)
		stale();
	return scope;
}

function openPlans(tx: Tx, deal: string, tour: Tour | null) {
	if (!tour) return [];
	return tx
		.selectFrom("tour_plan")
		.select(["id", "revision"])
		.where("deal_id", "=", deal)
		.where("completed_activity_id", "is", null)
		.where("cancelled_at", "is", null)
		.where((eb) =>
			eb.or([
				eb("planned_on", "=", tour.day),
				...(tour.plan ? [eb("id", "=", tour.plan.id)] : []),
			]),
		)
		.orderBy("id")
		.execute();
}

async function evidenceVersions(tx: Tx, deal: string) {
	return tx
		.selectFrom("document as d")
		.select(["d.id", sql<string>`d.version::text`.as("version")])
		.where("d.deal_id", "=", deal)
		.where((eb) =>
			eb.not(
				eb.exists(
					eb
						.selectFrom("document as newer")
						.select("newer.id")
						.whereRef("newer.supersedes_id", "=", "d.id"),
				),
			),
		)
		.orderBy("d.id")
		.execute();
}

async function planning(tx: Tx, tour: Tour) {
	const properties = await tx
		.selectFrom("property as p")
		.select([
			"p.id as property_id",
			"p.address",
			"p.name",
			sql<number | null>`latitude::float8`.as("latitude"),
			sql<number | null>`longitude::float8`.as("longitude"),
		])
		.select((eb) =>
			jsonArrayFrom(
				tourBrokers(tx, eb.ref("p.id"), sql<string>`${tour.day}::date`),
			).as("brokers"),
		)
		.where("p.id", "in", propertyIds(tour))
		.execute();
	const stops = tour.stops.map((stop, index) => {
		const property = properties.find(
			({ property_id }) => stop.property_id === property_id,
		);
		if (!property) return stale();
		return { ...property, position: index + 1, planned_start_time: stop.time };
	});
	return planTour(
		planningFor(
			{ planned_on: tour.day, planned_start_time: tour.start, stops },
			{},
		),
	);
}

async function checkDestinations(tx: Tx, lines: Lines) {
	if (lines.ask && !(await eligibleAskRecipient(tx, lines.ask.recipient_id)))
		stale();
	if (!lines.tour) return;
	const preview = await planning(tx, lines.tour);
	if (!preview.can_finalize) stale();
	for (const broker of lines.brokers) {
		const verified = preview.broker_drafts.find(
			({ party_id }) => broker.recipient_party_id === party_id,
		);
		if (
			!verified?.email ||
			verified.email !== broker.recipient ||
			!equal(
				verified.positions.flatMap((position) => {
					const stop = lines.tour?.stops[position - 1];
					return stop ? [stop.line_id] : [];
				}),
				broker.stop_ids,
			)
		)
			stale();
	}
	const recipients = lines.brokers.map(({ recipient }) => recipient);
	if (
		recipients.length &&
		(await heldEmails(recipients).execute(tx)).rows.length
	)
		stale();
}

export async function groundDebrief(
	tx: Tx,
	owner: string,
	target: Target,
	lines: Lines,
	guidance_digest: string,
): Promise<DebriefProposal> {
	checkLineShape(lines);
	const deal = target.ref.id;
	const row = await ownedDeal(tx, owner, deal);
	const scope = await scopeFacts(tx, deal, lines);
	const open_plans = await openPlans(tx, deal, lines.tour);
	if (
		lines.tour?.plan &&
		!open_plans.some((plan) => equal(plan, lines.tour?.plan))
	)
		stale();
	await checkDestinations(tx, lines);
	const evidence = await evidenceVersions(tx, deal);
	return {
		kind: "debrief",
		target,
		sources: {
			...row,
			evidence,
			open_plans,
			guidance_digest,
			scope_hash: sortedHash(scope),
		},
		lines,
	};
}

export async function debriefOptions(
	tx: Tx,
	owner: string,
	deal: string,
	day: string,
) {
	await ownedDeal(tx, owner, deal);
	const properties = await tx
		.selectFrom("deal_property as dp")
		.innerJoin("property as p", "p.id", "dp.property_id")
		.select(["p.id", "p.name", "p.address"])
		.select((eb) =>
			jsonArrayFrom(
				tourBrokers(tx, eb.ref("p.id"), sql<string>`${day}::date`).where((q) =>
					q.exists(
						q
							.selectFrom("deal_party as contact")
							.select("contact.party_id")
							.where("contact.deal_id", "=", deal)
							.whereRef("contact.party_id", "=", "b.party_id")
							.where("contact.role", "in", ["listing_agent", "landlord_rep"]),
					),
				),
			).as("brokers"),
		)
		.where("dp.deal_id", "=", deal)
		.orderBy("p.id")
		.execute();
	const tours = await tx
		.selectFrom("tour_plan")
		.select(["id", "planned_on", "revision"])
		.where("deal_id", "=", deal)
		.where("completed_activity_id", "is", null)
		.where("cancelled_at", "is", null)
		.orderBy("planned_on")
		.orderBy("id")
		.execute();
	const { partners } = await tx
		.selectNoFrom(
			jsonArrayFrom(
				tx
					.selectFrom("app_user as u")
					.innerJoin("party as p", "p.id", "u.id")
					.select(["p.id", "p.name"])
					.where("u.is_account_partner", "=", true)
					.where("u.id", "!=", owner)
					.orderBy("p.id"),
			).as("partners"),
		)
		.executeTakeFirstOrThrow();
	return { properties, tours, partners };
}

export async function previewDebrief(
	tx: Tx,
	owner: string,
	target: Target,
	input: z.infer<typeof debriefToolFields>,
	guidance: string,
) {
	const { note = null, ask = null, tour = null, brokers = [] } = input;
	if (!tour && brokers.length) invalid();
	if (!tour)
		return groundDebrief(
			tx,
			owner,
			target,
			{ note, ask, tour, brokers: [] },
			guidance,
		);
	const current = tour.plan
		? ((await tx
				.selectFrom("tour_plan")
				.select(["id", "revision"])
				.where("id", "=", tour.plan)
				.where("deal_id", "=", target.ref.id)
				.where("completed_activity_id", "is", null)
				.where("cancelled_at", "is", null)
				.executeTakeFirst()) ?? stale())
		: null;
	const reviewed = { ...tour, plan: current };
	const preview = await planning(tx, reviewed);
	return groundDebrief(
		tx,
		owner,
		target,
		{
			note,
			ask,
			tour: reviewed,
			brokers: brokers.map((broker) => {
				const recipient = preview.broker_drafts.find(
					({ party_id }) => broker.recipient_party_id === party_id,
				)?.email;
				return { ...broker, recipient: recipient ?? stale() };
			}),
		},
		guidance,
	);
}

type LockScope = {
	properties: string[] | null;
	brokers: string[];
	recipient: string | null;
	plan: string | null;
};
const targetsOf = (lines: Lines): LockScope => ({
	properties: propertyIds(lines.tour),
	brokers: brokerIds(lines),
	recipient: lines.ask?.recipient_id ?? null,
	plan: lines.tour?.plan?.id ?? null,
});

async function lockTargets(
	tx: Tx,
	owner: string,
	deal: string,
	scope: LockScope,
	before?: { stops: { property_id: string }[] } | null,
) {
	const parties = unique([
		owner,
		...scope.brokers,
		...(scope.recipient ? [scope.recipient] : []),
	]);
	await sql`select id from party where id = any(${parties}::uuid[]) order by id for no key update`.execute(
		tx,
	);
	await lockTourDeal(tx, deal);
	await ownedDeal(tx, owner, deal);
	if (scope.plan)
		await sql`select id from tour_plan where deal_id = ${deal} and id = ${scope.plan} for update`.execute(
			tx,
		);
	const current = scope.plan
		? await tx
				.selectFrom("tour_stop")
				.select("property_id")
				.where("tour_plan_id", "=", scope.plan)
				.orderBy("position")
				.execute()
		: [];
	const scopedProperties =
		scope.properties ?? unique(current.map(({ property_id }) => property_id));
	const properties = unique([
		...scopedProperties,
		...current.map(({ property_id }) => property_id),
		...(before?.stops.map(({ property_id }) => property_id) ?? []),
	]);
	await sql`select id from property where id = any(${properties}::uuid[]) order by id for update`.execute(
		tx,
	);
	try {
		await sql`select next.lock_doc_deal_sources(${deal}::uuid, null, ${scopedProperties}::uuid[], ${scope.brokers}::uuid[])`.execute(
			tx,
		);
	} catch (error) {
		if (sqlState(error) === "23514") stale();
		throw error;
	}
	await sql`select id from building_ownership where property_id = any(${properties}::uuid[]) order by id for share`.execute(
		tx,
	);
	await sql`select id from party_email where party_id = any(${scope.brokers}::uuid[]) and label = 'work' order by id for share`.execute(
		tx,
	);
}

const brokerFields = ({
	line_id,
	stop_ids,
	recipient_party_id,
	recipient,
	subject,
	body,
}: Broker) => ({
	line_id,
	stop_ids,
	recipient_party_id,
	recipient,
	subject,
	body,
});
const lineHash = (row: Broker) => sortedHash(brokerFields(row));
const postHash = (tx: Tx, deal_id: string, tour: string | null) =>
	readDealDigest(tx, { kind: "debrief", deal_id, tour_id: tour ?? "" });

type Confirmation = {
	id: string;
	owner: string;
	key: string;
	question: string;
	context: unknown;
};

async function recheckDebrief(
	tx: Tx,
	command: Confirmation,
	proposal: DebriefProposal,
	lines: Lines,
) {
	const { id, owner, context, question } = command;
	const { target } = proposal;
	const deal_id = target.ref.id;
	if (
		!allowsDebrief(context) ||
		!isArguments(context) ||
		context.id !== deal_id
	)
		missing();
	await lockTargets(tx, owner, deal_id, targetsOf(proposal.lines));
	const current = await groundDebrief(
		tx,
		owner,
		target,
		proposal.lines,
		proposal.sources.guidance_digest,
	);
	if (!equal(current.sources, proposal.sources)) stale();
	if (lines.tour?.day !== proposal.lines.tour?.day && lines.tour) {
		const proposed = await openPlans(tx, deal_id, lines.tour);
		if (proposed.some(({ id }) => id !== lines.tour?.plan?.id)) stale();
	}
	if (
		!(await currentProposalGuidance(
			tx,
			id,
			context,
			{ ...proposal, lines },
			proposal.sources.guidance_digest,
		))
	)
		throw new SaveRefusal(new Refusal(409, "guidance_changed"));
	await checkDestinations(tx, lines);
	for (const action of debriefMailActions({ target, lines })) {
		const { recipients, subject, body } = action;
		if (
			!docEmailValues.safeParse({ recipients, subject, body }).success ||
			(await checkRepresentationBeforeOutreach(tx, action, context)) ||
			(await checkMandatoryProposalTemplate(
				tx,
				action,
				context,
				undefined,
				question,
			))
		)
			stale();
	}
}

export async function saveDebrief(
	tx: Tx,
	command: Confirmation,
	proposal: DebriefProposal,
	edits: z.infer<typeof debriefEdits>,
) {
	if (
		edits.proposal_hash !== sortedHash(proposal) ||
		!equal(edits.sources, proposal.sources)
	)
		stale();
	const lines = reviewDebriefLines(proposal.lines, edits.lines);
	await recheckDebrief(tx, command, proposal, lines);
	const { id, owner, key } = command;
	const { target } = proposal;
	const deal_id = target.ref.id;
	const before = lines.tour?.plan
		? ((await planSnapshot(
				tx,
				deal_id,
				lines.tour.plan.id,
			).executeTakeFirst()) ?? stale())
		: null;
	const note_id = lines.note
		? await saveDocNote(tx, target.ref, lines.note.summary, key)
		: null;
	const changes = note_id
		? await debriefNoteChanges(tx, note_id, deal_id)
		: { note_change_id: null, link_change_id: null };
	const tour = lines.tour
		? await savePlan(tx, {
				deal_id,
				idempotency_key: key,
				planned_on: lines.tour.day,
				planned_start_time: lines.tour.start,
				notes: lines.tour.notes,
				stops: lines.tour.stops.map(({ property_id, time }) => ({
					property_id,
					planned_start_time: time,
				})),
				...(before && { tour_id: before.id, revision: before.revision }),
			})
		: null;
	const recipient_id = lines.ask?.recipient_id ?? null;
	const ask_id =
		recipient_id && note_id
			? await savePartnerAsk(tx, target.ref, recipient_id, {
					kind: "note",
					activity_id: note_id,
				})
			: null;
	if (lines.brokers.length)
		await tx
			.insertInto("doc_debrief_draft")
			.values(
				lines.brokers.map((broker) => ({
					owner_user_id: owner,
					debrief_id: id,
					...brokerFields(broker),
				})),
			)
			.execute();
	const result: DebriefResult = {
		kind: "debrief",
		deal_id,
		confirmation_id: key,
		note_id,
		...changes,
		tour_id: tour?.id ?? null,
		tour_revision: tour?.revision ?? null,
		ask_id,
		recipient_id,
		draft_line_ids: ids(lines.brokers),
	};
	const post_hash = (await postHash(tx, deal_id, result.tour_id)) ?? stale();
	return {
		result,
		undo: { before, post_hash, line_hashes: lines.brokers.map(lineHash) },
	};
}

export const debriefMailActions = ({
	target,
	lines,
}: Pick<DebriefProposal, "target" | "lines">) =>
	lines.brokers.map(({ recipient, subject, body }) => ({
		kind: "new_email",
		target,
		recipients: [recipient],
		subject,
		body,
	}));

async function confirmedDebrief(tx: Tx, id: string, lock: boolean) {
	const {
		rows: [row],
	} = await sql<{
		owner: string;
		answer: unknown;
		sources: unknown;
		undone: boolean;
	}>`
		select t.owner_user_id as owner, r.answer, t.answer #> '{proposal,sources}' as sources, exists (
			select from save_receipt u where u.verb = ${undoVerb} and u.knowledge_user_id = t.owner_user_id
				and u.answer #>> '{result,confirmation_id}' = t.confirmation_key::text
		) as undone
		from doc_turn t join save_receipt r on r.idempotency_key = t.confirmation_key
			and r.knowledge_user_id = t.owner_user_id and r.verb = 'doc-confirmation'
		where t.id = ${id} and t.owner_user_id = ${ACTING_USER} and t.state = 'answered'
			and t.answer #>> '{proposal,kind}' = 'debrief'
		${lock ? sql`for update of t` : sql``}
	`.execute(tx);
	const saved = receipt.safeParse(row?.answer).data;
	const sources = sourcesSchema.safeParse(row?.sources).data;
	if (!row || !saved || !sources) return missing();
	await ownedDeal(tx, row.owner, saved.result.deal_id);
	return { ...saved, sources, owner: row.owner, undone: row.undone };
}

const draftLines = (tx: Tx, id: string) =>
	tx
		.selectFrom("doc_debrief_draft")
		.selectAll()
		.where("debrief_id", "=", id)
		.where("owner_user_id", "=", ACTING_USER)
		.orderBy("line_id");

export async function projectDebriefConfirmation(
	tx: Tx,
	id: string,
	answer: JsonObject,
) {
	const saved = await confirmedDebrief(tx, id, true);
	const result = saved.undone
		? { ...saved.result, undone: true, draft_line_ids: [] }
		: saved.result;
	return { ...(answer.replayed === true && { replayed: true }), result };
}

export async function readDebriefReview(tx: Tx, id: string) {
	const saved = await confirmedDebrief(tx, id, true);
	const lines = saved.undone ? [] : await draftLines(tx, id).execute();
	return {
		confirmation: saved.undone
			? { ...saved.result, undone: true, draft_line_ids: [] }
			: saved.result,
		lines: lines.map((line) => ({
			...brokerFields(line),
			line_hash: lineHash(line),
			draft_turn_id: line.draft_turn_id,
		})),
	};
}

async function planState(tx: Tx, result: DebriefResult) {
	if (!result.tour_id) return null;
	const plan =
		(await tx
			.selectFrom("tour_plan")
			.select(["id", "planned_on"])
			.where("id", "=", result.tour_id)
			.where("deal_id", "=", result.deal_id)
			.where("revision", "=", result.tour_revision ?? 0)
			.where("cancelled_at", "is", null)
			.where("completed_activity_id", "is", null)
			.executeTakeFirst()) ?? stale();
	const stops = await tx
		.selectFrom("tour_stop as s")
		.select("s.property_id")
		.select((eb) =>
			eb
				.exists(
					eb
						.selectFrom("deal_property as p")
						.select("p.property_id")
						.where("p.deal_id", "=", result.deal_id)
						.whereRef("p.property_id", "=", "s.property_id"),
				)
				.as("scoped"),
		)
		.where("s.tour_plan_id", "=", plan.id)
		.orderBy("s.position")
		.execute();
	if (stops.some(({ scoped }) => !scoped)) stale();
	return { ...plan, stops };
}

async function checkPostHash(tx: Tx, saved: Receipt) {
	if (
		(await postHash(tx, saved.result.deal_id, saved.result.tour_id)) !==
		saved.undo.post_hash
	)
		stale();
}

async function checkBroker(
	tx: Tx,
	deal: string,
	state: NonNullable<Awaited<ReturnType<typeof planState>>>,
	line: Broker,
) {
	const {
		rows: [row],
	} = await sql<{ eligible: boolean }>`
		select exists (select from deal_party dp join building_ownership b using (party_id)
			where dp.deal_id = ${deal} and dp.party_id = ${line.recipient_party_id}
				and dp.role in ('listing_agent','landlord_rep') and b.kind in ('listing_agent','landlord_rep')
				and b.property_id = any(${state.stops.map(({ property_id }) => property_id)}::uuid[])
				and (b.started_on is null or b.started_on <= ${state.planned_on}::date)
				and (b.ended_on is null or b.ended_on >= ${state.planned_on}::date))
			and ${line.recipient} = (select address from party_email where party_id = ${line.recipient_party_id}
				and label = 'work' order by is_primary desc, address limit 1) as eligible
	`.execute(tx);
	if (
		!row?.eligible ||
		(await heldEmails([line.recipient]).execute(tx)).rows.length
	)
		stale();
}

function commandRef(
	id: string | undefined,
	body: JsonObject,
	schema: typeof draftRequest,
): (MaterializeDebrief & { turn: string }) | Refusal;
function commandRef(
	id: string | undefined,
	body: JsonObject,
	schema: typeof undoRequest,
): (UndoDebrief & { turn: string }) | Refusal;
function commandRef(
	id: string | undefined,
	body: JsonObject,
	schema: typeof draftRequest | typeof undoRequest,
) {
	if (!isUuid(id)) return new Refusal(404, "not_found");
	const parsed = schema.safeParse(body);
	return parsed.success
		? { ...parsed.data, turn: id.toLowerCase() }
		: new Refusal(400, "invalid_field_value");
}

async function draftSource(
	tx: Tx,
	saved: Awaited<ReturnType<typeof confirmedDebrief>>,
	line: DocDebriefDraft,
) {
	const deal = saved.result.deal_id;
	const live = await ownedDeal(tx, saved.owner, deal);
	if (
		live.phase !== saved.sources.phase ||
		!equal(await evidenceVersions(tx, deal), saved.sources.evidence)
	)
		stale();
	const plan = (await planState(tx, saved.result)) ?? stale();
	await checkPostHash(tx, saved);
	await checkBroker(tx, deal, plan, line);
}

export function debriefDraft(prepare: PrepareDealEmail) {
	return async (
		c: Context<
			NextSaveEnv & { Bindings: { LIVE_CHANNEL?: LiveChannelBinding } }
		>,
	) => {
		const notices = new DocNotices(c.env.LIVE_CHANNEL);
		const { lockDocQueue } = await import("./doc-queue.ts");
		const response = await answerNextSave(
			c,
			"doc-debrief-draft",
			(body) => {
				const line = docPlanLineId.safeParse(c.req.param("line")).data;
				if (!line) return new Refusal(404, "not_found");
				const request = commandRef(c.req.param("id"), body, draftRequest);
				return request instanceof Refusal ? request : { ...request, line };
			},
			notices.watch(async (tx, request) => {
				await lockDocQueue(tx, ACTING_USER);
				const saved = await confirmedDebrief(tx, request.turn, true);
				if (
					saved.undone ||
					saved.result.confirmation_id !== request.confirmation_id
				)
					stale();
				const draft =
					(await draftLines(tx, request.turn)
						.where("line_id", "=", request.line)
						.executeTakeFirst()) ?? missing();
				await lockTargets(tx, saved.owner, saved.result.deal_id, {
					plan: saved.result.tour_id,
					properties: null,
					brokers: [draft.recipient_party_id],
					recipient: saved.result.recipient_id,
				});
				const line =
					(await draftLines(tx, request.turn)
						.where("line_id", "=", request.line)
						.forUpdate()
						.executeTakeFirst()) ?? missing();
				if (
					lineHash(line) !== request.line_hash ||
					!saved.result.draft_line_ids.includes(request.line)
				)
					stale();
				await draftSource(tx, saved, line);
				if (line.draft_turn_id)
					return { result: await materialized(tx, line.draft_turn_id) };
				const { recipient_party_id, recipient, subject, body } = line;
				const prepared = await prepare(
					tx,
					{
						kind: "debrief",
						debrief_id: request.turn,
						confirmation_id: request.confirmation_id,
						deal_id: saved.result.deal_id,
						owner_user_id: saved.owner,
						line_id: request.line,
						line_hash: request.line_hash,
					},
					"broker",
					{ recipient_party_id, recipient, subject, body },
				);
				if (prepared.kind === "refused")
					throw new SaveRefusal(
						new Refusal(409, "target_changed", { reason: prepared.reason }),
					);
				await tx
					.updateTable("doc_debrief_draft")
					.set({ draft_turn_id: prepared.draft.turn_id })
					.where("debrief_id", "=", request.turn)
					.where("line_id", "=", request.line)
					.execute();
				return { result: prepared };
			}),
			200,
			undefined,
			{ partnerReceipt: true },
			async (tx, request, answer) => {
				await lockDocQueue(tx, ACTING_USER);
				const saved = await confirmedDebrief(tx, request.turn, true);
				if (
					saved.undone ||
					saved.result.confirmation_id !== request.confirmation_id
				)
					stale();
				const line =
					(await draftLines(tx, request.turn)
						.where("line_id", "=", request.line)
						.executeTakeFirst()) ?? missing();
				if (lineHash(line) !== request.line_hash) stale();
				await draftSource(tx, saved, line);
				return answer;
			},
		);
		if (response.ok) await notices.publish();
		return response;
	};
}

async function materialized(tx: Tx, id: string) {
	const draft =
		(await tx
			.selectFrom("doc_email_draft")
			.select(["version", "conversation_id"])
			.where("id", "=", id)
			.where("owner_user_id", "=", ACTING_USER)
			.executeTakeFirst()) ?? stale();
	return {
		kind: "prepared",
		conversation_id: draft.conversation_id,
		draft: { kind: "doc_email", turn_id: id, version: draft.version },
	};
}

export async function validateDebriefSource(
	tx: Tx,
	source: Extract<Parameters<ValidateDealSource>[1], { kind: "debrief" }>,
	draft: Parameters<ValidateDealSource>[2],
	phase: Parameters<ValidateDealSource>[3],
): ReturnType<ValidateDealSource> {
	try {
		const saved = await confirmedDebrief(tx, source.debrief_id, false);
		const line = await draftLines(tx, source.debrief_id)
			.where("line_id", "=", source.line_id)
			.executeTakeFirst();
		if (
			saved.undone ||
			saved.owner !== source.owner_user_id ||
			saved.result.deal_id !== source.deal_id ||
			saved.result.confirmation_id !== source.confirmation_id ||
			!line ||
			lineHash(line) !== source.line_hash ||
			draft.kind !== "doc_email" ||
			(line.draft_turn_id !== draft.turn_id &&
				!(line.draft_turn_id === null && phase === "edit"))
		)
			stale();
		await draftSource(tx, saved, line);
		return { kind: "current", recipient: line.recipient, audience: "broker" };
	} catch (error) {
		if (error instanceof SaveRefusal)
			return { kind: "refused", reason: "source_changed" };
		throw error;
	}
}

async function requireUnpublished(tx: Tx, plan: string, revision: number) {
	const {
		rows: [available],
	} = await sql<{ present: boolean }>`
		select to_regclass('next.portal_tour_revision') is not null as present
	`.execute(tx);
	if (!available?.present) return;
	const { rows } = await sql`select id from portal_tour_revision
		where tour_plan_id = ${plan} and plan_revision >= ${revision} limit 1`.execute(
		tx,
	);
	if (rows.length) stale();
}

async function reverseDebrief(tx: Tx, request: UndoDebrief & { turn: string }) {
	const saved = await confirmedDebrief(tx, request.turn, true);
	const { result, undo } = saved;
	if (
		result.confirmation_id !== request.confirmation_id ||
		!equal(result, request.result)
	)
		stale();
	const {
		deal_id,
		note_id,
		note_change_id,
		link_change_id,
		ask_id,
		recipient_id,
		tour_id,
		tour_revision,
	} = result;
	if (saved.undone) stale();
	if (ask_id) {
		const { rows } = await sql<{ allowed: boolean }>`
			select next.lock_debrief_ask(${request.turn}::uuid) as allowed
		`.execute(tx);
		if (!rows[0]?.allowed) stale();
	}
	const draftRows = await draftLines(tx, request.turn).execute();
	await lockTargets(
		tx,
		saved.owner,
		deal_id,
		{
			plan: tour_id,
			properties: null,
			brokers: unique(
				draftRows.map(({ recipient_party_id }) => recipient_party_id),
			),
			recipient: recipient_id,
		},
		undo.before,
	);
	await planState(tx, result);
	await checkPostHash(tx, saved);
	if (tour_id && tour_revision)
		await requireUnpublished(tx, tour_id, tour_revision);
	if (note_id && note_change_id && link_change_id)
		await requireUnchangedDebriefNote(tx, {
			id: note_id,
			deal: deal_id,
			insert: note_change_id,
			link: link_change_id,
			ask: ask_id,
		});
	const lines = await draftLines(tx, request.turn).forUpdate().execute();
	const hashes = new Map(lines.map((line) => [line.line_id, lineHash(line)]));
	if (
		lines.length !== result.draft_line_ids.length ||
		lines.some(({ draft_turn_id }) => draft_turn_id !== null) ||
		!equal(
			result.draft_line_ids.map((id) => hashes.get(id) ?? null),
			undo.line_hashes,
		)
	)
		stale();
	if (tour_id && tour_revision) {
		const requestPlan = {
			tour_id,
			deal_id,
			revision: tour_revision,
			idempotency_key: request.idempotency_key,
		};
		if (undo.before)
			await savePlan(tx, { ...requestPlan, ...restorePlan(undo.before) });
		else await cancelPlan(tx, requestPlan);
	}
	if (note_id) await deleteDebriefNote(tx, note_id);
	return {
		result: {
			kind: "debrief_undo",
			confirmation_id: result.confirmation_id,
			undone: true,
		},
	};
}

function restorePlan(
	before: Pick<
		TourPlanSnapshot,
		"planned_on" | "planned_start_time" | "notes"
	> & {
		stops: Pick<
			TourPlanSnapshot["stops"][number],
			"property_id" | "planned_start_time"
		>[];
	},
) {
	const { planned_on, planned_start_time, notes, stops } = before;
	return { planned_on, planned_start_time, notes, stops };
}

export function debriefUndo(c: Context<NextSaveEnv>) {
	return answerNextSave(
		c,
		undoVerb,
		(body) => commandRef(c.req.param("id"), body, undoRequest),
		reverseDebrief,
		200,
		undefined,
		{ partnerReceipt: true },
		async (tx, request, answer) => {
			await confirmedDebrief(tx, request.turn, true);
			return answer;
		},
	);
}
