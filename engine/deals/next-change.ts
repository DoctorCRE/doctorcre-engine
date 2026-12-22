import { Hono } from "hono";
import { sql, type Transaction, type Updateable } from "kysely";
import type {
	ConvertDealProspectRequest,
	DealChangeReceipt,
	DealChangeRequest,
	DealCreateRequest,
	DealFields,
	DealPhaseMove,
	DealPhaseUndoReceipt,
	DealPhaseUndoRequest,
	MarketDealRequest,
} from "../../shared/deals.ts";
import { Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import { failureKind } from "../failure.ts";
import { stopLeadOutreach } from "../lead-management/campaigns.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { stampNextSave, userId } from "../next-save.ts";
import { isOpenOrdinaryStep } from "../ordinary-step.ts";
import { validateReferrer } from "../parties/referral.ts";
import { checkConversion } from "../prospects/conversion.ts";
import {
	conversionStages,
	isActiveProspect,
	lockLead,
	requireProspect,
} from "../prospects/membership.ts";
import {
	clearable,
	fit,
	fitting,
	isAmount,
	isBoolean,
	isChangeId,
	isStoredText,
	isText,
	isUuid,
	optional,
	orNull,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { latestChange, seenAnswer, unseenChanges } from "../seen-change.ts";
import { UUID } from "../uuid.ts";
import { leaseDecisions } from "./client-leases.ts";
import { proposeRenewalDates } from "./date-review.ts";
import { linkMarketAgent, marketClient } from "./national-market.ts";
import { dropRemindersDueWhileParked } from "./outcome-learning.ts";
import { automaticPhaseReceipt, withinUndoWindow } from "./phase-receipt.ts";
import { ENDED_PHASES, isLostDeal } from "./shared.ts";

// The database checks each value against its own rules, such as a known kind.
const DEAL_FIELDS = {
	name: optional(isText),
	kind: clearable(isText),
	reason: clearable(isText),
	owner: optional(isText),
	market_id: clearable(isUuid),
	closed_value: clearable(isAmount),
	parking_reason: clearable(isText),
	parking_note: clearable(isText),
	needs_attention: optional(isBoolean),
};

// `from` is the phase the caller saw, none for a deal with no phase yet.
const PHASE_MOVE = {
	from: orNull(isText),
	to: isText,
	on: clearable(isCalendarDate),
	reason: clearable(isText),
	activity_id: optional(isUuid),
};

const DEAL_CHANGES = {
	idempotency_key: isUuid,
	seen_change_id: isChangeId,
	fields: optional(fitting(DEAL_FIELDS)),
	phase: optional(fitting(PHASE_MOVE)),
};

const DEAL_OPENING = {
	idempotency_key: isUuid,
	name: isText,
	owner: isText,
	phase: isText,
	kind: DEAL_FIELDS.kind,
	reason: DEAL_FIELDS.reason,
	market_id: DEAL_FIELDS.market_id,
	renews_lease_id: clearable(isUuid),
};

const NEW_DEAL = {
	...DEAL_OPENING,
	client_id: isUuid,
	referred_by_party_id: optional(isUuid),
	seen_lease_version_id: optional(isUuid),
};
const isPartyKind = (value: unknown): value is "person" | "company" =>
	value === "person" || value === "company";
const CONVERT_PROSPECT = {
	...DEAL_OPENING,
	prospect_id: isUuid,
	seen_prospect_change_id: optional(isChangeId),
	client_id: optional(isUuid),
	referred_by_party_id: NEW_DEAL.referred_by_party_id,
	client: optional(
		fitting({
			name: isStoredText,
			kind: isPartyKind,
			how_found: isStoredText,
			referred_by_party_id: clearable(isUuid),
		}),
	),
};
const NEW_MARKET_DEAL = {
	...DEAL_OPENING,
	national_account_id: isUuid,
	market_id: isUuid,
	client_id: optional(isUuid),
	new_location: optional(fitting({ name: isText, kind: isPartyKind })),
	market_agent_id: optional(isUuid),
};

type PhaseMove = DealPhaseMove & { on: string | null; reason: string | null };
type DealChanges = Omit<DealChangeRequest, "fields" | "phase"> & {
	deal_id: string;
	fields: DealFields;
	phase: PhaseMove | null;
};

function parseDealChanges(
	deal_id: string,
	body: JsonObject,
	callCapture: boolean,
): DealChanges | Refusal {
	if (!UUID.test(deal_id)) return new Refusal(404, "not_found");
	const request = fit(
		body,
		DEAL_CHANGES,
		["idempotency_key", "seen_change_id"],
		["fields", "phase"],
	);
	if (request instanceof Refusal) return request;
	const { idempotency_key, seen_change_id, phase } = request;
	if (phase && (phase.to === "closed" || phase.to === "dead") && !phase.on)
		return new Refusal(400, "missing_required", { fields: ["phase.on"] });
	if (phase && callCapture && !phase.activity_id)
		return new Refusal(400, "missing_required", {
			fields: ["phase.activity_id"],
		});
	if (phase && callCapture && (phase.from === null || phase.from === phase.to))
		return new Refusal(400, "invalid_field_value", { fields: ["phase.from"] });
	return {
		idempotency_key,
		deal_id,
		seen_change_id,
		fields: request.fields ?? {},
		phase: phase
			? {
					...phase,
					on: phase.on ?? null,
					reason: phase.reason ?? null,
				}
			: null,
	};
}

function parseNewDeal(
	body: JsonObject,
	signedIn: boolean,
):
	| DealCreateRequest
	| ConvertDealProspectRequest
	| MarketDealRequest
	| Refusal {
	const request =
		signedIn && body.prospect_id !== undefined
			? parseProspectConversion(body)
			: signedIn && body.national_account_id !== undefined
				? parseMarketDeal(body)
				: fit(body, NEW_DEAL, [
						"idempotency_key",
						"name",
						"client_id",
						"owner",
						"phase",
					]);
	if (request instanceof Refusal) return request;
	// A renewal keeps the client's existing referral.
	if (
		"referred_by_party_id" in request &&
		request.referred_by_party_id &&
		(request.reason === "renewal" || request.renews_lease_id)
	)
		return new Refusal(400, "invalid_field_value", {
			fields: ["referred_by_party_id"],
		});
	return dealOpeningPhaseRefusal(request.phase) ?? request;
}

export const dealOpeningPhaseRefusal = (phase: string) =>
	ENDED_PHASES.includes(phase)
		? new Refusal(400, "invalid_field_value", { fields: ["phase"] })
		: undefined;

function parseProspectConversion(
	body: JsonObject,
): ConvertDealProspectRequest | Refusal {
	const clientFields = ["client_id", "client"] as const;
	const request = fit(
		body,
		CONVERT_PROSPECT,
		["idempotency_key", "name", "owner", "phase", "prospect_id"],
		clientFields,
	);
	if (request instanceof Refusal) return request;
	const { client_id, client, referred_by_party_id, ...deal } = request;
	if (client_id && client)
		return new Refusal(400, "invalid_field_value", {
			fields: [...clientFields],
		});
	// A new client carries its own referrer.
	if (client && referred_by_party_id)
		return new Refusal(400, "invalid_field_value", {
			fields: ["referred_by_party_id"],
		});
	if (client) return { ...deal, client };
	if (client_id)
		return {
			...deal,
			client_id,
			...(referred_by_party_id && { referred_by_party_id }),
		};
	return new Refusal(400, "missing_required", { fields: [...clientFields] });
}

function parseMarketDeal(body: JsonObject): MarketDealRequest | Refusal {
	const request = fit(
		body,
		NEW_MARKET_DEAL,
		[
			"idempotency_key",
			"name",
			"owner",
			"phase",
			"national_account_id",
			"market_id",
		],
		["client_id", "new_location"],
	);
	if (request instanceof Refusal) return request;
	const { client_id, new_location, name, ...fields } = request;
	if (client_id && new_location)
		return new Refusal(400, "invalid_field_value", {
			fields: ["client_id", "new_location"],
		});
	const deal = { ...fields, name: name.trim() };
	if (client_id) return { ...deal, client_id };
	if (new_location)
		return {
			...deal,
			new_location: { ...new_location, name: new_location.name.trim() },
		};
	return new Refusal(400, "missing_required", {
		fields: ["client_id", "new_location"],
	});
}

async function saveNewDeal(
	tx: Transaction<DB>,
	request: Exclude<ReturnType<typeof parseNewDeal>, Refusal>,
	signedIn: boolean,
) {
	if ("prospect_id" in request) return convertProspect(tx, request);
	if (!("national_account_id" in request)) {
		if (!request.seen_lease_version_id) return addDeal(tx, request, signedIn);
		const lease = request.renews_lease_id;
		if (
			!signedIn ||
			!lease ||
			request.reason !== "renewal" ||
			request.kind !== "lease"
		)
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", {
					fields: ["seen_lease_version_id"],
				}),
			);
		// Take addDeal's client lock and lease intake's source-deal lock before checking,
		// so no renewal of this client or amendment of this lease commits in between.
		await lockLead(tx, request.client_id);
		await tx
			.selectFrom("deal")
			.select("id")
			.where(
				"id",
				"=",
				tx.selectFrom("lease").select("deal_id").where("id", "=", lease),
			)
			.forNoKeyUpdate()
			.execute();
		const current = await leaseDecisions(tx)
			.where("l.lease_id", "=", lease)
			.where("l.id", "=", request.seen_lease_version_id)
			.where("l.party_id", "=", request.client_id)
			.executeTakeFirst();
		if (!current || current.renewed_by)
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		return addDeal(tx, request, signedIn);
	}

	const client_id = await marketClient(
		tx,
		request.national_account_id,
		request,
	);
	const added = await addDeal(tx, { ...request, client_id }, signedIn);
	if (request.market_agent_id)
		await linkMarketAgent(tx, added.deal_id, request.market_agent_id);
	return added;
}

async function convertProspect(
	tx: Transaction<DB>,
	request: Exclude<ReturnType<typeof parseProspectConversion>, Refusal>,
) {
	const { prospect_id } = request;
	if ("client_id" in request)
		await lockParties(tx, [
			prospect_id,
			request.client_id,
			request.referred_by_party_id,
		]);
	const lead = await lockLead(tx, prospect_id);
	await requireProspect(tx, prospect_id, lead?.stage, conversionStages);
	await checkConversion(tx, request, lead?.lead_client_id ?? null);

	if ("client" in request)
		await validateReferrer(
			tx,
			request.client.referred_by_party_id,
			request.client.how_found,
		);
	const client_id =
		"client" in request
			? (
					await tx
						.insertInto("party")
						.values({
							...request.client,
							name: request.client.name.trim(),
							changed_at: sql<string>`now()`,
						})
						.returning("id")
						.executeTakeFirstOrThrow()
				).id
			: request.client_id;
	await tx
		.insertInto("party_role")
		.values({
			party_id: client_id,
			role: "client",
			changed_at: sql<string>`now()`,
		})
		.onConflict((conflict) =>
			conflict.columns(["party_id", "role"]).doNothing(),
		)
		.execute();

	const added = await addDeal(tx, { ...request, client_id });
	if (client_id.toLowerCase() !== prospect_id.toLowerCase())
		await tx
			.insertInto("deal_party")
			.values({
				deal_id: added.deal_id,
				party_id: prospect_id,
				role: "client_contact",
				changed_at: sql<string>`now()`,
			})
			.execute();
	await stopLeadOutreach(tx, prospect_id, client_id);
	await carryReview(tx, prospect_id, added.deal_id);
	return added;
}

// Deal links need key-share. One ID-ordered lock keeps saves that cross clients,
// prospects and referrers from deadlocking.
async function lockParties(tx: Transaction<DB>, ids: (string | undefined)[]) {
	const parties = ids.filter((id) => id !== undefined);
	await tx
		.selectFrom("party")
		.select("id")
		.where("id", "in", parties)
		.orderBy("id")
		.limit(parties.length)
		.forUpdate()
		.execute();
}

async function carryReview(
	tx: Transaction<DB>,
	prospectId: string,
	dealId: string,
) {
	await sql`select carry_weekly_review(${prospectId}::uuid, ${dealId}::uuid)`.execute(
		tx,
	);
}

export async function addDeal(
	tx: Transaction<DB>,
	{
		client_id,
		phase,
		owner,
		name,
		kind,
		reason,
		market_id,
		renews_lease_id,
		referred_by_party_id,
	}: DealCreateRequest,
	carryClientReview = false,
) {
	const owner_id = await userId(tx, owner);
	if (referred_by_party_id)
		await lockParties(tx, [client_id, referred_by_party_id]);
	const lead = carryClientReview ? await lockLead(tx, client_id) : undefined;
	if (referred_by_party_id) {
		await validateReferrer(tx, referred_by_party_id, "referral", client_id);
		await tx
			.updateTable("party")
			.set({ how_found: "referral", referred_by_party_id })
			.where("id", "=", client_id)
			.execute();
	}
	const isProspect = await isActiveProspect(tx, client_id, lead?.stage);
	const {
		rows: [added],
	} = await sql<{ deal_id: string }>`
		with added as (
			insert into deal (name, kind, reason, market_id, renews_lease_id, owner_user_id)
			values (${name}, ${kind ?? null}, ${reason ?? null}, ${market_id ?? null}, ${renews_lease_id ?? null}, ${owner_id})
			returning id
		)
		insert into deal_party (deal_id, party_id, role)
		select id, ${client_id}::uuid, 'client' from added
		returning deal_id`.execute(tx);
	if (!added) throw new Error("Deal insert returned no id");
	const { deal_id } = added;
	if (isProspect) await carryReview(tx, client_id, deal_id);
	if (renews_lease_id) await proposeRenewalDates(tx, deal_id);
	const phase_changed_at = await movePhase(tx, deal_id, {
		from: null,
		to: phase,
		on: null,
		reason: null,
	});
	return {
		deal_id,
		change_id: (await latestChange(tx, "deal", deal_id)) ?? 0,
		phase_changed_at,
	} satisfies DealChangeReceipt;
}

async function saveDealChanges(
	tx: Transaction<DB>,
	{ deal_id, seen_change_id, fields, phase, idempotency_key }: DealChanges,
): Promise<DealChangeReceipt> {
	const { owner, ...rest } = fields;
	const changes = owner
		? { ...rest, owner_user_id: await userId(tx, owner) }
		: rest;
	const answer = await changeDeal(tx, deal_id, seen_change_id, changes);
	return phase
		? {
				...answer,
				phase_changed_at: await movePhase(
					tx,
					deal_id,
					phase,
					phase.activity_id ? idempotency_key : undefined,
				),
			}
		: answer;
}

// Changes a deal's fields unless another save changed one of them after `seen`, the
// deal's latest change the partner's answer showed (0 for none). Other fields' changes
// stand, so two partners editing different fields both keep theirs.
export async function changeDeal(
	tx: Transaction<DB>,
	deal_id: string,
	seen: number,
	fields: Updateable<DB["deal"]>,
) {
	const keys = Object.keys(fields);
	await lockDeal(tx, deal_id);
	const unseen = await unseenChanges(tx, "deal", deal_id, seen, keys);
	if (fields.parking_reason === null)
		await dropRemindersDueWhileParked(tx, deal_id);
	if (keys.length)
		await tx
			.updateTable("deal")
			.set(fields)
			.where("id", "=", deal_id)
			.execute();
	if (fields.renews_lease_id) await proposeRenewalDates(tx, deal_id);
	return {
		deal_id,
		...(await seenAnswer(tx, "deal", deal_id, seen, unseen)),
	} satisfies DealChangeReceipt;
}

export async function lockDeal(tx: Transaction<DB>, deal_id: string) {
	// The row lock queues crossed saves, so the later one sees the earlier one's change.
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
}

const latestDealPhase = (tx: Transaction<DB>, deal_id: string) =>
	tx
		.selectFrom("deal_phase_change")
		.select(["phase", "happened_at", "changed_at"])
		.where("deal_id", "=", deal_id)
		.orderBy("happened_at", "desc")
		.limit(1);

// Called under the deal row lock, so two moves from one phase cannot both pass.
// A move lands after the deal's latest, on its day in Central time, never before that day or after today.
async function movePhase(
	tx: Transaction<DB>,
	deal_id: string,
	{ from, to, on, reason, activity_id }: PhaseMove,
	call_move_id?: string,
): Promise<string> {
	const latest = await latestDealPhase(tx, deal_id).executeTakeFirst();
	const current = latest?.phase ?? null;
	if (current !== from)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_phase: current }),
		);
	const after = latest?.happened_at ?? null;
	const { rows } = await sql<{ happened_at: string }>`
		insert into deal_phase_change (deal_id, happened_at, phase, reason, call_activity_id, call_move_id)
		select ${deal_id}::uuid, greatest(${after}::timestamptz + interval '1 microsecond',
			case when day is null or day = today then clock_timestamp() else day::timestamp at time zone 'America/Chicago' end),
			${to}::text, ${reason}::text, ${activity_id ?? null}::uuid, ${call_move_id ?? null}::uuid
		from (select ${on}::date as day, (now() at time zone 'America/Chicago')::date as today) days
		where day is null or day between coalesce((${after}::timestamptz at time zone 'America/Chicago')::date, day) and today
		returning to_jsonb(happened_at) #>> '{}' as happened_at`.execute(tx);
	const moved = rows[0];
	if (!moved)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["phase"] }),
		);
	return moved.happened_at;
}

export async function applyCapturedPhase(
	tx: Transaction<DB>,
	{
		deal_id,
		started_at,
		activity_id,
		to,
		on,
	}: {
		deal_id: string;
		started_at: string;
		activity_id: string;
		to: string;
		on: string | null;
	},
) {
	await lockDeal(tx, deal_id);
	const current = await latestDealPhase(tx, deal_id)
		.select(
			sql<boolean>`changed_at < ${started_at}::timestamptz`.as("predates_call"),
		)
		.select(
			sql<boolean>`${on}::date is null or ${on}::date between
			(happened_at at time zone 'America/Chicago')::date and (now() at time zone 'America/Chicago')::date`.as(
				"eligible_date",
			),
		)
		.executeTakeFirst();
	if (
		!current?.predates_call ||
		!current.eligible_date ||
		current.phase === to ||
		ENDED_PHASES.includes(current.phase) ||
		ENDED_PHASES.includes(to)
	)
		return;
	const target = await tx
		.selectFrom("phase")
		.select("slug")
		.where("slug", "=", to)
		.executeTakeFirst();
	if (!target) return;
	const event_id = crypto.randomUUID();
	await movePhase(
		tx,
		deal_id,
		{ from: current.phase, to, on, reason: null, activity_id },
		event_id,
	);
	return {
		event_id,
		base_version: (await latestChange(tx, "deal", deal_id)) ?? 0,
	};
}

const UNDO_PHASE_MOVE = {
	idempotency_key: isUuid,
	event_id: isUuid,
	base_version: isChangeId,
};

function currentAutomaticPhase(
	tx: Transaction<DB>,
	deal_id: string,
	event_id: string,
) {
	return tx
		.selectFrom(latestDealPhase(tx, deal_id).as("latest"))
		.innerJoinLateral(
			(eb) =>
				automaticPhaseReceipt(
					tx,
					eb.val(deal_id),
					eb.ref("latest.happened_at"),
				).as("receipt"),
			(join) => join.on("receipt.event_id", "=", event_id),
		)
		.leftJoin("imported_deal_board as imported", (join) =>
			join.on("imported.deal_id", "=", deal_id),
		)
		.select((eb) => [
			"latest.phase",
			"receipt.prior_phase",
			"receipt.undoable",
			withinUndoWindow(eb.ref("latest.changed_at")).as("recent"),
		])
		.where((eb) =>
			eb.not(isLostDeal(eb.ref("latest.phase"), eb.ref("latest.happened_at"))),
		)
		.executeTakeFirst();
}

export async function capturedPhaseIsCurrent(
	tx: Transaction<DB>,
	dealId: string,
	applied: Pick<DealPhaseUndoRequest, "event_id" | "base_version">,
) {
	const current = await currentAutomaticPhase(tx, dealId, applied.event_id);
	return (
		!!current?.prior_phase &&
		current.recent &&
		current.undoable &&
		!ENDED_PHASES.includes(current.prior_phase) &&
		((await latestChange(tx, "deal", dealId)) ?? 0) === applied.base_version
	);
}

export async function undoAutomaticPhaseMove(
	tx: Transaction<DB>,
	{
		deal_id,
		event_id,
		base_version,
	}: DealPhaseUndoRequest & {
		deal_id: string;
	},
): Promise<DealPhaseUndoReceipt> {
	await lockDeal(tx, deal_id);
	const current_version = (await latestChange(tx, "deal", deal_id)) ?? 0;
	const current = await currentAutomaticPhase(tx, deal_id, event_id);
	if (!current?.prior_phase || current_version !== base_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
	if (!current.recent)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				current_version,
				hint: "Undo is only offered for 7 days after an automatic move.",
			}),
		);
	if (!current.undoable)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				current_version,
				hint: "Closed because an invoice was recorded; Undo isn't available",
			}),
		);
	if (ENDED_PHASES.includes(current.prior_phase))
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				current_version,
				hint: "Undo would return this deal to Closed deals or Lost deals.",
			}),
		);
	const phase_changed_at = await movePhase(tx, deal_id, {
		from: current.phase,
		to: current.prior_phase,
		on: null,
		reason: null,
	});
	return { deal_id, phase: current.prior_phase, phase_changed_at };
}

export const automaticPhaseUndo = new Hono<NextSaveEnv>().post(
	"/deals/:deal/phase/undo",
	(c) =>
		answerNextSave(
			c,
			"undo-automatic-phase-move",
			(body) => {
				const deal_id = c.req.param("deal");
				if (!isUuid(deal_id)) return new Refusal(404, "not_found");
				const undo = fit(body, UNDO_PHASE_MOVE, [
					"idempotency_key",
					"event_id",
					"base_version",
				]);
				return undo instanceof Refusal ? undo : { ...undo, deal_id };
			},
			undoAutomaticPhaseMove,
		),
);

export const nextDeals = new Hono<NextSaveEnv>()
	.post("/deals", (c) => {
		const signedIn = c.get("stamp").user !== undefined;
		return answerNextSave(
			c,
			"add-deal",
			(body) => parseNewDeal(body, signedIn),
			(tx, request) => saveNewDeal(tx, request, signedIn),
			(result) => (result.replayed ? 200 : 201),
		);
	})
	.post("/deals/:deal/changes", (c) =>
		answerNextSave(
			c,
			"deal-changes",
			(body) =>
				parseDealChanges(
					c.req.param("deal"),
					body,
					c.get("stamp").job === "call_capture",
				),
			saveDealChanges,
		),
	);

export const dealJobs = new Hono<NextSaveEnv>().get(
	"/deals/:deal",
	async (c) => {
		const deal_id = c.req.param("deal");
		const database = c.env.DATABASE_WRITER;
		if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const result = await nextTransaction(
				database.connectionString,
				"job",
				async (tx) => {
					await stampNextSave(tx, c.get("stamp"));
					if (!isUuid(deal_id)) return null;
					const {
						rows: [deal],
					} = await sql<{
						deal_id: string;
						phase: string | null;
						phase_saved_at: string | null;
						next_step: { id: string; due_on: string | null } | null;
					}>`
						select d.id as deal_id, latest.phase,
							to_jsonb(latest.changed_at) #>> '{}' as phase_saved_at,
							(select jsonb_build_object('id', id, 'due_on', due_on) from next_step
								where deal_id = d.id and ${isOpenOrdinaryStep()}
								order by created_at desc, id desc limit 1) as next_step
						from deal d left join lateral (
								select phase, changed_at from deal_phase_change
							where deal_id = d.id order by happened_at desc limit 1
						) latest on true
						where d.id = ${deal_id}::uuid`.execute(tx);
					return (
						deal && {
							...deal,
							change_id: (await latestChange(tx, "deal", deal.deal_id)) ?? 0,
						}
					);
				},
			);
			return result ? c.json(result) : refuse(c, new Refusal(404, "not_found"));
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			console.warn("deal read failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	},
);
