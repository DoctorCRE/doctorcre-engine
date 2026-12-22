import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import { PARTNERS } from "../clients/read.ts";
import type { JsonObject } from "../database.d.ts";
import { VENDOR_RELATIONSHIPS } from "../leads/follow-up-reads.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, userId } from "../next-save.ts";
import {
	type Check,
	fit,
	fitting,
	isBoolean,
	isOneOf,
	isStoredText,
	isUuid,
	optional,
	orNull,
	type Shape,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { changing, edit, trimmed, unchangedSince } from "./edit.ts";
import { validateReferrer } from "./referral.ts";

const STATUSES = ["roster", "cold", "engaged", "paused"] as const;
const CLIENT = {
	status: (value: unknown) => isOneOf(STATUSES, value),
	client_type: isStoredText,
	how_found: isStoredText,
	referred_by_party_id: orNull(isUuid),
	vertical: isStoredText,
	subtype: isStoredText,
	practice_stage: isStoredText,
};
const isSlugs: Check<string[]> = (value): value is string[] =>
	Array.isArray(value) && value.every(isStoredText);
const VENDOR = {
	categories: isSlugs,
	stage: isStoredText,
	relationship_level: (value: unknown) => isOneOf([0, 1, 2, 3], value),
	owner: (value: unknown) => isOneOf(PARTNERS, value),
	offers: isStoredText,
	seeking: isStoredText,
	is_target: isBoolean,
	disposition: (value: unknown) => isOneOf(["parked", "avoid"], value),
	disposition_reason: isStoredText,
};
const CLIENT_FIELDS = Object.keys(CLIENT) as (keyof typeof CLIENT)[];
const VENDOR_FIELDS = Object.keys(VENDOR) as (keyof typeof VENDOR)[];

type Values<S extends Shape> = {
	[K in keyof S]: S[K] extends Check<infer T> ? T : never;
};

const optionalAll = <S extends Shape>(shape: S) =>
	Object.fromEntries(
		Object.entries(shape).map(([field, check]) => [field, optional(check)]),
	) as { [K in keyof S]: Check<Values<S>[K] | undefined> };
const editAll = <S extends Shape>(shape: S) =>
	Object.fromEntries(
		Object.entries(shape).map(([field, check]) => [field, edit(orNull(check))]),
	) as { [K in keyof S]: ReturnType<typeof edit<Values<S>[K] | null>> };

export const clientRead = (tx: Transaction<DB>, party_id: string) =>
	tx
		.selectFrom("client as c")
		.innerJoin("party as p", "p.id", "c.party_id")
		.innerJoin("party_role as role", (join) =>
			join
				.onRef("role.party_id", "=", "c.party_id")
				.on("role.role", "=", "client"),
		)
		.leftJoin("client_vertical as v", "v.party_id", "c.party_id")
		.leftJoin("practice_type as pt", "pt.label", "v.vertical")
		.leftJoin("app_user as owner", "owner.id", "c.owner_user_id")
		.leftJoin("party as referrer", "referrer.id", "p.referred_by_party_id")
		.select([
			"c.party_id",
			"c.status",
			"c.client_type",
			"p.how_found",
			"p.referred_by_party_id",
			"referrer.name as referred_by_name",
			"v.vertical",
			"v.subtype",
			"pt.slug as practice_type",
			"role.practice_stage",
			"owner.slug as owner",
		])
		.where("c.party_id", "=", party_id)
		.executeTakeFirst();

export const vendorRead = (tx: Transaction<DB>, party_id: string) =>
	tx
		.selectFrom("party_role as v")
		.leftJoin("app_user as owner", "owner.id", "v.owner_user_id")
		.select([
			"v.party_id",
			"v.stage",
			"v.relationship_level",
			"owner.slug as owner",
			"v.offers",
			"v.seeking",
			"v.is_target",
			"v.disposition",
			"v.disposition_reason",
		])
		.select((eb) =>
			eb.fn
				.coalesce(
					eb
						.selectFrom("party_role as c")
						.innerJoin("role", "role.slug", "c.role")
						.select(sql<string[]>`array_agg(c.role order by c.role)`.as("r"))
						.whereRef("c.party_id", "=", "v.party_id")
						.where("role.category_of", "=", "vendor"),
					sql<string[]>`'{}'`,
				)
				.as("categories"),
		)
		.where("v.party_id", "=", party_id)
		.where("v.role", "=", "vendor")
		.executeTakeFirst();

// Category deletes have history even after the live membership returns to its prior state.
export const vendorRevision = (partyId: Expression<string>) => sql<string>`(
	select coalesce(max(c.id), 0)::text
	from change c
	where c.table_name = 'party_role'
		and c.record = any(array(
			select jsonb_build_object('party_id', parties.id, 'role', r.slug)
			from role r
			cross join (
				select ${partyId}::uuid as id
				union all
				select id from merged_party where survivor_id = ${partyId}::uuid
			) parties
			where r.slug = 'vendor' or r.category_of = 'vendor'
		))
		and (c.record->>'party_id' = ${partyId}::uuid::text
			or c.new_value->>'party_id' = ${partyId}::uuid::text)
)`;

// The vendor a save has just written or locked.
async function savedVendor(tx: Transaction<DB>, party_id: string) {
	const vendor = await vendorRead(tx, party_id);
	if (!vendor) throw new Error(`vendor ${party_id} is missing after its save`);
	return vendor;
}

// The client a save has just written or locked.
async function savedClient(tx: Transaction<DB>, party_id: string) {
	const client = await clientRead(tx, party_id);
	if (!client) throw new Error(`client ${party_id} is missing after its save`);
	return client;
}

const invalid = (fields: string[]) =>
	new SaveRefusal(new Refusal(400, "invalid_field_value", { fields }));

// Choices come from their lists, so a mistyped one is named back rather than refused by a key.
async function refuseUnknown(
	tx: Transaction<DB>,
	request: {
		client_type?: string | null | undefined;
		vertical?: string | null | undefined;
		practice_stage?: string | null | undefined;
		how_found?: string | null | undefined;
		stage?: string | null | undefined;
		categories?: string[] | null | undefined;
	},
) {
	const { rows } = await sql<{ field: string }>`
		select field from (values
			('client_type', ${request.client_type ?? null}::text is null
				or exists (select from client_type where slug = ${request.client_type ?? null})),
			('vertical', ${request.vertical ?? null}::text is null
				or exists (select from practice_type where label = ${request.vertical ?? null})),
			-- Not recorded marks a copied record a partner has yet to ask about, so a partner never sends it.
			('how_found', ${request.how_found ?? null}::text is null
				or ${request.how_found ?? null} <> 'not_recorded'
				and exists (select from how_found where slug = ${request.how_found ?? null})),
			('practice_stage', ${request.practice_stage ?? null}::text is null
				or exists (select from practice_stage where slug = ${request.practice_stage ?? null})),
			('stage', ${request.stage ?? null}::text is null
				or exists (select from stage where role = 'vendor' and slug = ${request.stage ?? null})),
			('categories', (select count(*) from role where category_of = 'vendor'
				and slug = any(${request.categories ?? []}::text[]))
				= cardinality(array(select distinct unnest(${request.categories ?? []}::text[]))))
		) known (field, ok) where not ok`.execute(tx);
	if (rows.length) throw invalid(rows.map(({ field }) => field));
}

const partyForUpdate = (tx: Transaction<DB>, party_id: string) =>
	tx
		.selectFrom("party")
		.select("how_found")
		.where("id", "=", party_id)
		.forUpdate()
		.executeTakeFirst();

// Deal saves lock a client and its referrer in ID order. Taking both the same
// way keeps a client save and a deal save naming that referrer from deadlocking.
async function lockParty(
	tx: Transaction<DB>,
	party_id: string,
	referrer?: string | null,
) {
	const ids = referrer ? [party_id, referrer] : [party_id];
	const parties = await tx
		.selectFrom("party")
		.select(["id", "how_found"])
		.where("id", "in", ids)
		.orderBy("id")
		.limit(ids.length)
		.forUpdate()
		.execute();
	const party = parties.find(({ id }) => id === party_id.toLowerCase());
	if (!party) throw new SaveRefusal(new Refusal(404, "not_found"));
	return party;
}

type Practice = { vertical: string | null; subtype: string | null };

// A subtype names a kind of practice type, so it needs one.
function practiceOf(
	vertical: string | null | undefined,
	subtype: string | null | undefined,
): Practice {
	const practice = { vertical: trimmed(vertical), subtype: trimmed(subtype) };
	if (practice.subtype && !practice.vertical) throw invalid(["subtype"]);
	return practice;
}

async function setPractice(
	tx: Transaction<DB>,
	party_id: string,
	{ vertical, subtype }: Practice,
) {
	await tx
		.deleteFrom("client_vertical")
		.where("party_id", "=", party_id)
		.execute();
	if (vertical)
		await tx
			.insertInto("client_vertical")
			.values({ party_id, vertical, subtype, changed_at: sql<string>`now()` })
			.execute();
}

async function setCategories(
	tx: Transaction<DB>,
	party_id: string,
	categories: string[],
) {
	await tx
		.deleteFrom("party_role")
		.where("party_id", "=", party_id)
		.where("role", "in", (eb) =>
			eb.selectFrom("role").select("slug").where("category_of", "=", "vendor"),
		)
		.$if(categories.length > 0, (query) =>
			query.where("role", "not in", categories),
		)
		.execute();
	if (categories.length)
		await tx
			.insertInto("party_role")
			.values(
				categories.map((role) => ({
					party_id,
					role,
					changed_at: sql<string>`now()`,
				})),
			)
			.onConflict((conflict) =>
				conflict.columns(["party_id", "role"]).doNothing(),
			)
			.execute();
}

function parseNew<S extends Shape>(shape: S, body: JsonObject) {
	return fit(
		body,
		{ idempotency_key: isUuid, party_id: isUuid, ...optionalAll(shape) },
		["idempotency_key", "party_id"],
	);
}
type NewClient = Exclude<ReturnType<typeof parseNew<typeof CLIENT>>, Refusal>;
type NewVendor = Exclude<ReturnType<typeof parseNew<typeof VENDOR>>, Refusal>;

async function saveClientSource(
	tx: Transaction<DB>,
	partyId: string,
	currentSource: string | null,
	{
		how_found,
		referred_by_party_id,
	}: { how_found?: string | null; referred_by_party_id?: string | null },
) {
	await validateReferrer(
		tx,
		referred_by_party_id,
		how_found ?? currentSource,
		partyId,
	);
	if (how_found === undefined && referred_by_party_id === undefined) return;
	await tx
		.updateTable("party")
		.set({
			how_found,
			referred_by_party_id:
				how_found && how_found !== "referral" ? null : referred_by_party_id,
		})
		.where("id", "=", partyId)
		.execute();
}

async function addClient(tx: Transaction<DB>, request: NewClient) {
	const { party_id } = request;
	const party = await lockParty(tx, party_id, request.referred_by_party_id);
	const practice = practiceOf(request.vertical, request.subtype);
	if (await clientRead(tx, party_id))
		throw new SaveRefusal(new Refusal(409, "already_client", { party_id }));
	const unrecorded =
		party.how_found === null || party.how_found === "not_recorded";
	const practiceStage = trimmed(request.practice_stage);
	await refuseUnknown(tx, {
		...request,
		vertical: practice.vertical,
		practice_stage: practiceStage,
	});
	await saveClientSource(tx, party_id, party.how_found, request);
	if (unrecorded && !request.how_found)
		throw new SaveRefusal(
			new Refusal(400, "missing_required", { fields: ["how_found"] }),
		);
	// A deal can make a record a client before anyone fills in its profile.
	await tx
		.insertInto("party_role")
		.values({ party_id, role: "client", changed_at: sql<string>`now()` })
		.onConflict((conflict) =>
			conflict.columns(["party_id", "role"]).doNothing(),
		)
		.execute();
	await tx
		.insertInto("client")
		.values({
			party_id,
			status: request.status ?? "roster",
			client_type: request.client_type ?? null,
			owner_user_id: ACTING_USER,
			changed_at: sql<string>`now()`,
		})
		.execute();
	if (practiceStage !== null)
		await tx
			.updateTable("party_role")
			.set({ practice_stage: practiceStage })
			.where("party_id", "=", party_id)
			.where("role", "=", "client")
			.execute();
	await setPractice(tx, party_id, practice);
	return savedClient(tx, party_id);
}

async function addVendor(tx: Transaction<DB>, request: NewVendor) {
	const { party_id } = request;
	await lockParty(tx, party_id);
	if (await vendorRead(tx, party_id))
		throw new SaveRefusal(new Refusal(409, "already_vendor", { party_id }));
	await refuseUnknown(tx, request);
	const { categories = [], owner, ...role } = request;
	await tx
		.insertInto("party_role")
		.values({
			party_id,
			role: "vendor",
			stage: role.stage ?? null,
			relationship_level: role.relationship_level ?? null,
			owner_user_id: owner ? await userId(tx, owner) : ACTING_USER,
			offers: role.offers?.trim() ?? null,
			seeking: role.seeking?.trim() ?? null,
			is_target: role.is_target ?? false,
			disposition: role.disposition ?? null,
			disposition_reason: role.disposition_reason?.trim() ?? null,
			changed_at: sql<string>`now()`,
		})
		.execute();
	await setCategories(tx, party_id, categories);
	return savedVendor(tx, party_id);
}

// What each changed field becomes, from a request fitted to its role's edit shape.
function parseEdit<
	Field extends string,
	Request extends { idempotency_key: string } & {
		[K in Field]?: { to: unknown };
	},
>(party_id: string, request: Request | Refusal, fields: readonly Field[]) {
	if (!isUuid(party_id)) return new Refusal(404, "not_found");
	if (request instanceof Refusal) return request;
	const changed = changing(request, fields);
	if (!changed.length)
		return new Refusal(400, "missing_required", { fields: [...fields] });
	const to = Object.fromEntries(
		changed.map((field) => [field, request[field]?.to]),
	) as { [K in Field]?: NonNullable<Request[K]>["to"] };
	return {
		idempotency_key: request.idempotency_key,
		party_id,
		changed,
		request,
		to,
	};
}

const CLIENT_EDIT = { idempotency_key: isUuid, ...editAll(CLIENT) };
const parseClientEdit = (party_id: string, body: JsonObject) =>
	parseEdit(
		party_id,
		fit(body, CLIENT_EDIT, ["idempotency_key"]),
		CLIENT_FIELDS,
	);
type ClientEdit = Exclude<ReturnType<typeof parseClientEdit>, Refusal>;

const VENDOR_EDIT = { idempotency_key: isUuid, ...editAll(VENDOR) };
const parseVendorEdit = (party_id: string, body: JsonObject) =>
	parseEdit(
		party_id,
		fit(body, VENDOR_EDIT, ["idempotency_key"]),
		VENDOR_FIELDS,
	);
type VendorEdit = Exclude<ReturnType<typeof parseVendorEdit>, Refusal>;

async function editClient(
	tx: Transaction<DB>,
	{ party_id, changed, request, to }: ClientEdit,
) {
	const cleared = (["status", "how_found"] as const).filter(
		(field) => to[field] === null,
	);
	if (cleared.length) throw invalid([...cleared]);
	await lockParty(tx, party_id, to.referred_by_party_id);
	const current = await clientRead(tx, party_id);
	if (!current) throw new SaveRefusal(new Refusal(404, "not_found"));
	unchangedSince(request, changed, current);
	const vertical = "vertical" in to ? trimmed(to.vertical) : current.vertical;
	// A subtype belongs to the practice type it was recorded under.
	const practice = practiceOf(
		vertical,
		"subtype" in to
			? to.subtype
			: vertical === current.vertical
				? current.subtype
				: null,
	);
	const practiceStage =
		"practice_stage" in to
			? trimmed(to.practice_stage)
			: current.practice_stage;
	await refuseUnknown(tx, {
		...to,
		vertical: practice.vertical,
		practice_stage: practiceStage,
	});
	await saveClientSource(tx, party_id, current.how_found, to);
	if (to.status || "client_type" in to)
		await tx
			.updateTable("client")
			.set({
				...(to.status && { status: to.status }),
				...("client_type" in to && { client_type: to.client_type ?? null }),
			})
			.where("party_id", "=", party_id)
			.execute();
	if (practiceStage !== current.practice_stage)
		await tx
			.updateTable("party_role")
			.set({ practice_stage: practiceStage })
			.where("party_id", "=", party_id)
			.where("role", "=", "client")
			.execute();
	if (
		practice.vertical !== current.vertical ||
		practice.subtype !== current.subtype
	)
		await setPractice(tx, party_id, practice);
	return savedClient(tx, party_id);
}

const changeVendor = (tx: Transaction<DB>, partyId: string) =>
	tx
		.updateTable("party_role")
		.where("party_id", "=", partyId)
		.where("role", "=", "vendor");

async function editVendor(
	tx: Transaction<DB>,
	{ party_id, changed, request, to }: VendorEdit,
) {
	await lockParty(tx, party_id);
	const current = await vendorRead(tx, party_id);
	if (!current) throw new SaveRefusal(new Refusal(404, "not_found"));
	unchangedSince(request, changed, current);
	await refuseUnknown(tx, to);
	const { categories, owner, is_target, ...role } = to;
	if (is_target === null) throw invalid(["is_target"]);
	const columns = {
		...role,
		...(is_target !== undefined && { is_target }),
		...(role.offers !== undefined && { offers: role.offers?.trim() ?? null }),
		...(role.seeking !== undefined && {
			seeking: role.seeking?.trim() ?? null,
		}),
		...(role.disposition_reason !== undefined && {
			disposition_reason: role.disposition_reason?.trim() ?? null,
		}),
		...(owner !== undefined && {
			owner_user_id: owner ? await userId(tx, owner) : null,
		}),
	};
	if (Object.keys(columns).length)
		await changeVendor(tx, party_id).set(columns).execute();
	if (categories !== undefined)
		await setCategories(tx, party_id, categories ?? []);
	return savedVendor(tx, party_id);
}

const isRevision: Check<string> = (value): value is string =>
	typeof value === "string" && /^(0|[1-9][0-9]{0,18})$/.test(value);
const SELECTION = { id: isUuid, revision: isRevision, key: isUuid };

export function parseSelection<Action>(
	body: JsonObject,
	action: Check<Action>,
) {
	if (body.kind === "undo") {
		const request = fit(
			body,
			{
				...SELECTION,
				kind: (value): value is "undo" => value === "undo",
				saveKey: isUuid,
			},
			["kind", "id", "revision", "key", "saveKey"],
		);
		if (request instanceof Refusal) return request;
		const { key, ...intent } = request;
		return { ...intent, idempotency_key: key };
	}
	const request = fit(
		body,
		{
			...SELECTION,
			kind: (value): value is "save" => value === "save",
			action: isArguments,
		},
		["kind", "id", "revision", "key", "action"],
	);
	if (request instanceof Refusal) return request;
	const { key, action: requestedAction, ...intent } = request;
	if (!action(requestedAction))
		return new Refusal(400, "invalid_field_value", { fields: ["action"] });
	return { ...intent, idempotency_key: key, action: requestedAction };
}

export async function selectionSaveReceipt(
	tx: Transaction<DB>,
	verb: string,
	{ id, saveKey }: { id: string; saveKey: string },
) {
	const receipt = await tx
		.selectFrom("save_receipt")
		.select("answer")
		.where("idempotency_key", "=", saveKey)
		.where("verb", "=", verb)
		.where("knowledge_user_id", "=", ACTING_USER)
		.$narrowType<{ answer: JsonObject }>()
		.executeTakeFirst();
	const answer = receipt?.answer;
	if (
		answer?.status === "saved" &&
		answer.undoable === true &&
		answer.id === id
	)
		return answer;
}

export const selectionChanged = {
	status: "changed",
	message: "The record changed. Refresh and review.",
};
export const selectionRefused = (message: string) => ({
	status: "refused",
	message,
});

const relationshipWords = VENDOR_RELATIONSHIPS.map(({ word }) => word);
const vendorRelationshipAction = fitting({
	kind: (value): value is "set-relationship" => value === "set-relationship",
	relationship: (value) => isOneOf(relationshipWords, value),
	reason: orNull(isStoredText),
});
const relationshipFields = fitting({
	relationship_level: orNull(VENDOR.relationship_level),
	disposition: orNull(VENDOR.disposition),
	disposition_reason: orNull(
		(value): value is string => typeof value === "string",
	),
});
const VENDOR_SELECTION = "vendor-selection";
const IMPORT_ONLY_REASON = "not recorded, set before the new system";

const parseVendorSelection = (body: JsonObject) =>
	parseSelection(body, vendorRelationshipAction);
type VendorSelection = Exclude<
	ReturnType<typeof parseVendorSelection>,
	Refusal
>;

async function saveVendorSelection(
	tx: Transaction<DB>,
	intent: VendorSelection,
) {
	const { id, revision } = intent;
	const vendor = tx
		.selectFrom("party_role as v")
		.where("v.party_id", "=", id)
		.where("v.role", "=", "vendor");
	const currentRevision = vendorRevision(sql.ref("v.party_id")).as("revision");
	const current =
		(await partyForUpdate(tx, id)) &&
		(await vendor
			.select([
				"v.relationship_level",
				"v.disposition",
				"v.disposition_reason",
				"v.is_target",
				currentRevision,
				sql<boolean>`coalesce(lower(regexp_replace(v.disposition_reason, '^\\s+|\\s+$', '', 'g')) = ${IMPORT_ONLY_REASON}, false)`.as(
					"import_only_reason",
				),
			])
			.executeTakeFirst());
	if (!current) return selectionRefused("This vendor is no longer available.");
	const {
		is_target,
		import_only_reason,
		revision: savedRevision,
		...prior
	} = current;

	let fields: typeof prior;
	if (intent.kind === "undo") {
		const receipt = await selectionSaveReceipt(tx, VENDOR_SELECTION, intent);
		if (!relationshipFields(receipt?.prior))
			return selectionRefused(
				"There is no relationship change you can undo for this vendor.",
			);
		if (receipt.revision !== revision || savedRevision !== revision)
			return selectionChanged;
		fields = receipt.prior;
	} else {
		if (savedRevision !== revision) return selectionChanged;
		const { relationship, reason } = intent.action;
		const choice = VENDOR_RELATIONSHIPS.find(
			({ word }) => word === relationship,
		);
		if (!choice) throw new Error("Unknown fitted vendor relationship");
		fields =
			"ruling" in choice
				? {
						...prior,
						disposition: choice.word,
						disposition_reason: trimmed(reason),
					}
				: {
						relationship_level: choice.level,
						disposition: null,
						disposition_reason: null,
					};
		if (
			"ruling" in choice !== (reason !== null) ||
			fields.disposition_reason?.toLowerCase() === IMPORT_ONLY_REASON
		)
			return selectionRefused("Use a recorded reason for Parked or Avoid.");
		if (is_target && fields.disposition === "avoid")
			return selectionRefused(
				"Open the vendor to clear Want to meet before choosing Avoid.",
			);
		if (
			prior.relationship_level === fields.relationship_level &&
			prior.disposition === fields.disposition &&
			prior.disposition_reason === fields.disposition_reason
		)
			return { status: "saved", id, revision, undoable: false };
		if (import_only_reason)
			return selectionRefused("Open the vendor to change its copied ruling.");
	}
	await changeVendor(tx, id).set(fields).execute();
	const updated = await vendor
		.select(currentRevision)
		.executeTakeFirstOrThrow();
	return {
		status: "saved",
		id,
		revision: updated.revision,
		undoable: intent.kind === "save",
		...(intent.kind === "save" && { prior }),
	};
}

// Only an id, so the directory's old refs stay with its reads.
const PARTY_ID = "[0-9A-Fa-f-]{36}";

export const partyRoles = new Hono<NextSaveEnv>()
	.post("/clients", (c) =>
		answerNextSave(
			c,
			"add-client",
			(body) => parseNew(CLIENT, body),
			addClient,
			201,
		),
	)
	.post(`/clients/:party{${PARTY_ID}}`, (c) =>
		answerNextSave(
			c,
			"edit-client",
			(body) => parseClientEdit(c.req.param("party"), body),
			editClient,
		),
	)
	.post("/vendors", (c) =>
		answerNextSave(
			c,
			"add-vendor",
			(body) => parseNew(VENDOR, body),
			addVendor,
			201,
		),
	)
	.post("/vendors/selection", (c) =>
		answerNextSave(
			c,
			VENDOR_SELECTION,
			parseVendorSelection,
			saveVendorSelection,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	)
	.post(`/vendors/:party{${PARTY_ID}}`, (c) =>
		answerNextSave(
			c,
			"edit-vendor",
			(body) => parseVendorEdit(c.req.param("party"), body),
			editVendor,
		),
	);
