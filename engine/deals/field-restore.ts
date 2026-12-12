import { Hono } from "hono";
import { sql, type Transaction, type Updateable } from "kysely";
import type { DealFieldUndoReceipt } from "../../shared/deal-field-history.ts";
import {
	answerNextRead,
	checkFields,
	isoMillis,
	Refusal,
	refuse,
} from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import {
	fit,
	isAmount,
	isBoolean,
	isChangeId,
	isText,
	isUuid,
	orNull,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { UUID } from "../uuid.ts";
import { proposeRenewalDates } from "./date-review.ts";
import {
	type DealFieldRestoreEntry,
	extractImportedFieldValue,
	type HistoricalFieldSource,
	type HistoricalSourceSide,
	type ImportedDealChangeRow,
	isScalarDealField,
	type KnownScalarValue,
	loadImportedLookups,
	normalizeScalarFieldValue,
	readDealScalarFieldHistory,
	type ScalarDealField,
	type ScalarDealValue,
	scalarValuesEqual,
} from "./field-history.ts";

type RestoreFieldSelection = {
	field: ScalarDealField;
	expected_version: number;
	source: HistoricalFieldSource;
	expected_value?: ScalarDealValue;
};

export type RestoreDealFieldsInput = {
	idempotency_key: string;
	fields: RestoreFieldSelection[];
};

export type DealFieldRestoreReceipt = {
	receipt_id: string;
	deal_id: string;
	kind: "restore";
	source: "restore";
	historical_source: {
		kind: "change" | "imported_change" | "multi";
		ref: string;
	};
	change_id: number;
	actor: string;
	who: string | null;
	restored_at: string;
	undo_expires_at: string;
	fields: DealFieldRestoreEntry[];
};

export type UndoDealFieldRestoreInput = {
	idempotency_key: string;
};

export type { DealFieldUndoReceipt } from "../../shared/deal-field-history.ts";

type LockedDealRow = {
	id: string;
	name: string;
	kind: string | null;
	reason: string | null;
	owner_user_id: string;
	market_id: string | null;
	market_city: string | null;
	closed_value: string | null;
	parking_reason: string | null;
	parking_note: string | null;
	needs_attention: boolean;
	renews_lease_id: string | null;
};

type ActingPartner = {
	id: string;
	slug: string;
	who: string | null;
};

const POSITIVE_INT8 = /^[1-9]\d{0,18}$/;

function isPositiveInt8(value: unknown): value is string {
	if (typeof value !== "string" || !POSITIVE_INT8.test(value)) return false;
	const parsed = BigInt(value);
	return parsed > 0n && BigInt.asIntN(64, parsed) === parsed;
}

function parseSource(raw: unknown): HistoricalFieldSource | Refusal {
	if (!isArguments(raw))
		return new Refusal(400, "invalid_field_value", { fields: ["source"] });
	const allowedKeys = new Set(["kind", "id", "side"]);
	if (Object.keys(raw).some((key) => !allowedKeys.has(key)))
		return new Refusal(400, "invalid_field_value", { fields: ["source"] });
	const { kind, id, side: rawSide } = raw;
	if (kind !== "change" && kind !== "imported_change")
		return new Refusal(400, "invalid_field_value", { fields: ["source.kind"] });
	if (kind === "change" && !isPositiveInt8(id))
		return new Refusal(400, "invalid_field_value", { fields: ["source.id"] });
	if (kind === "imported_change" && !isUuid(id))
		return new Refusal(400, "invalid_field_value", { fields: ["source.id"] });
	const side: HistoricalSourceSide =
		rawSide === undefined ? "after" : (rawSide as HistoricalSourceSide);
	if (side !== "before" && side !== "after")
		return new Refusal(400, "invalid_field_value", { fields: ["source.side"] });
	return { kind, id: id as string, side };
}

function isExpectedValueValid(
	field: ScalarDealField,
	value: unknown,
): value is ScalarDealValue {
	switch (field) {
		case "name":
			return isText(value);
		case "owner_user_id":
			return isUuid(value);
		case "needs_attention":
			return isBoolean(value);
		case "closed_value":
			return orNull(isAmount)(value);
		case "market_id":
		case "renews_lease_id":
			return orNull(isUuid)(value);
		case "kind":
		case "reason":
		case "market_city":
		case "parking_reason":
		case "parking_note":
			return orNull(isText)(value);
	}
}

type ParsedRestoreRequest = RestoreDealFieldsInput & { deal_id: string };
type ParsedUndoRequest = UndoDealFieldRestoreInput & {
	deal_id: string;
	receipt_id: string;
};

function parseRestoreRequest(
	dealId: string,
	body: JsonObject,
): ParsedRestoreRequest | Refusal {
	if (!UUID.test(dealId)) return new Refusal(404, "not_found");
	const allowedTop = new Set(["idempotency_key", "source", "fields"]);
	const extraTop = Object.keys(body).filter((key) => !allowedTop.has(key));
	if (extraTop.length)
		return new Refusal(400, "invalid_field_value", { fields: extraTop });

	const missing: string[] = [];
	if (body.idempotency_key === undefined) missing.push("idempotency_key");
	if (body.fields === undefined) missing.push("fields");
	if (missing.length)
		return new Refusal(400, "missing_required", { fields: missing });

	if (!isUuid(body.idempotency_key))
		return new Refusal(400, "invalid_field_value", {
			fields: ["idempotency_key"],
		});

	let sharedSource: HistoricalFieldSource | undefined;
	if (body.source !== undefined) {
		const parsed = parseSource(body.source);
		if (parsed instanceof Refusal) return parsed;
		sharedSource = parsed;
	}

	if (!Array.isArray(body.fields) || body.fields.length === 0)
		return new Refusal(400, "invalid_field_value", { fields: ["fields"] });

	const allowedItem = new Set([
		"field",
		"expected_version",
		"source",
		"expected_value",
	]);
	const seenFields = new Set<ScalarDealField>();
	const selections: RestoreFieldSelection[] = [];

	for (const item of body.fields) {
		if (!isArguments(item))
			return new Refusal(400, "invalid_field_value", { fields: ["fields"] });
		if (Object.keys(item).some((key) => !allowedItem.has(key)))
			return new Refusal(400, "invalid_field_value", { fields: ["fields"] });
		if (!isScalarDealField(item.field))
			return new Refusal(400, "invalid_field_value", {
				fields: [typeof item.field === "string" ? item.field : "fields"],
				hint: "Only eligible editable scalar deal fields can be restored.",
			});
		if (seenFields.has(item.field))
			return new Refusal(400, "invalid_field_value", {
				fields: [item.field],
				hint: "Each field may be selected at most once.",
			});
		seenFields.add(item.field);

		if (!isChangeId(item.expected_version))
			return new Refusal(400, "invalid_field_value", {
				fields: [`${item.field}.expected_version`],
			});

		let source = sharedSource;
		if (item.source !== undefined) {
			const parsed = parseSource(item.source);
			if (parsed instanceof Refusal) return parsed;
			source = parsed;
		}
		if (!source)
			return new Refusal(400, "missing_required", { fields: ["source"] });

		const selection: RestoreFieldSelection = {
			field: item.field,
			expected_version: item.expected_version,
			source,
		};
		if (item.expected_value !== undefined) {
			if (!isExpectedValueValid(item.field, item.expected_value))
				return new Refusal(400, "invalid_field_value", {
					fields: [`${item.field}.expected_value`],
				});
			selection.expected_value = item.expected_value;
		}
		selections.push(selection);
	}

	return {
		deal_id: dealId,
		idempotency_key: body.idempotency_key,
		fields: selections,
	};
}

function parseUndoRequest(
	dealId: string,
	receiptId: string,
	body: JsonObject,
): ParsedUndoRequest | Refusal {
	if (!UUID.test(dealId) || !UUID.test(receiptId))
		return new Refusal(404, "not_found");
	const fitted = fit(body, { idempotency_key: isUuid }, ["idempotency_key"]);
	if (fitted instanceof Refusal) return fitted;
	return {
		deal_id: dealId,
		receipt_id: receiptId,
		idempotency_key: fitted.idempotency_key,
	};
}

async function requirePartnerActor(
	tx: Transaction<DB>,
): Promise<ActingPartner> {
	const {
		rows: [actor],
	} = await sql<{
		id: string | null;
		slug: string | null;
		who: string | null;
		job: string | null;
	}>`
		select u.id, u.slug, p.name as who, nullif(current_setting('engine.job', true), '') as job
		from app_user u
		left join party p on p.id = u.id
		where u.id = ${ACTING_USER}
	`.execute(tx);
	if (!actor?.id || !actor.slug || actor.job !== null)
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return { id: actor.id, slug: actor.slug, who: actor.who };
}

async function lockDealScalar(
	tx: Transaction<DB>,
	dealId: string,
): Promise<LockedDealRow> {
	const deal = await tx
		.selectFrom("deal")
		.select([
			"id",
			"name",
			"kind",
			"reason",
			"owner_user_id",
			"market_id",
			"market_city",
			"closed_value",
			"parking_reason",
			"parking_note",
			"needs_attention",
			"renews_lease_id",
		])
		.where("id", "=", dealId)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
	return deal;
}

async function readFieldVersions(
	tx: Transaction<DB>,
	dealId: string,
	fields: readonly ScalarDealField[],
): Promise<Record<ScalarDealField, number>> {
	const { rows } = await sql<{ field: ScalarDealField; version: string }>`
		select f.field, coalesce(max(c.id), 0)::text as version
		from unnest(${fields}::text[]) as f(field)
		left join change c
			on c.table_name = 'deal'
			and c.record = jsonb_build_object('id', ${dealId}::uuid)
			and c.action in ('insert', 'update')
			and c.new_value ? f.field
		group by f.field
	`.execute(tx);
	const versions = {} as Record<ScalarDealField, number>;
	for (const field of fields) versions[field] = 0;
	for (const row of rows) versions[row.field] = Number(row.version);
	return versions;
}

async function resolveFromNativeChange(
	tx: Transaction<DB>,
	dealId: string,
	field: ScalarDealField,
	changeId: string,
	side: HistoricalSourceSide,
): Promise<KnownScalarValue> {
	const {
		rows: [target],
	} = await sql<{
		id: string;
		action: string;
		old_value: Record<string, unknown> | null;
		new_value: Record<string, unknown> | null;
		merge_of: string | null;
	}>`
		select id::text as id, action, old_value, new_value, merge_of
		from change
		where id = ${changeId}::bigint
			and table_name = 'deal'
			and record = jsonb_build_object('id', ${dealId}::uuid)
	`.execute(tx);
	if (!target) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (target.merge_of !== null)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: [field],
				hint: "Changes from a duplicate merge cannot be restored.",
			}),
		);
	if (target.action !== "insert" && target.action !== "update")
		return { known: false, value: null };
	if (target.action === "insert" && side === "before")
		return { known: false, value: null };

	const direct = side === "before" ? target.old_value : target.new_value;
	if (isArguments(direct) && Object.hasOwn(direct, field))
		return {
			known: true,
			value: normalizeScalarFieldValue(field, direct[field]),
		};

	// Snapshot cut: if the named change did not touch this field, take the last value
	// written before it (or the first prior value recorded after it) without crossing a merge.
	const {
		rows: [earlier],
	} = await sql<{
		new_value: Record<string, unknown> | null;
		merge_of: string | null;
	}>`
		select new_value, merge_of
		from change
		where table_name = 'deal'
			and record = jsonb_build_object('id', ${dealId}::uuid)
			and id < ${changeId}::bigint
			and action in ('insert', 'update')
			and new_value ? ${field}
		order by id desc
		limit 1
	`.execute(tx);
	if (earlier) {
		if (earlier.merge_of !== null) return { known: false, value: null };
		if (
			isArguments(earlier.new_value) &&
			Object.hasOwn(earlier.new_value, field)
		)
			return {
				known: true,
				value: normalizeScalarFieldValue(field, earlier.new_value[field]),
			};
	}

	const {
		rows: [later],
	} = await sql<{
		old_value: Record<string, unknown> | null;
		merge_of: string | null;
	}>`
		select old_value, merge_of
		from change
		where table_name = 'deal'
			and record = jsonb_build_object('id', ${dealId}::uuid)
			and id > ${changeId}::bigint
			and action = 'update'
			and old_value ? ${field}
		order by id asc
		limit 1
	`.execute(tx);
	if (later) {
		if (later.merge_of !== null) return { known: false, value: null };
		if (isArguments(later.old_value) && Object.hasOwn(later.old_value, field))
			return {
				known: true,
				value: normalizeScalarFieldValue(field, later.old_value[field]),
			};
	}

	return { known: false, value: null };
}

async function resolveFromImportedChange(
	tx: Transaction<DB>,
	dealId: string,
	field: ScalarDealField,
	importedId: string,
	side: HistoricalSourceSide,
): Promise<KnownScalarValue> {
	const {
		rows: [row],
	} = await sql<ImportedDealChangeRow>`
		select id::text as id, field, erased_fields, old_value_absent, new_value_absent,
			source_event, ${isoMillis(sql.ref("changed_at"))} as changed_at,
			null::text as who, changed_by_job as job
		from imported_change
		where id = ${importedId}::uuid
			and table_name = 'deal'
			and record = jsonb_build_object('id', ${dealId}::uuid)
	`.execute(tx);
	if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
	const lookups = await loadImportedLookups(
		tx,
		field === "owner_user_id",
		field === "market_id",
	);
	return extractImportedFieldValue(row, field, side, lookups);
}

function buildDealUpdate(
	entries: readonly { field: ScalarDealField; value: ScalarDealValue }[],
): Updateable<DB["deal"]> {
	const update: Updateable<DB["deal"]> = {};
	for (const { field, value } of entries) {
		switch (field) {
			case "name":
				if (typeof value === "string") update.name = value;
				break;
			case "kind":
				update.kind = value as string | null;
				break;
			case "reason":
				update.reason = value as string | null;
				break;
			case "owner_user_id":
				if (typeof value === "string") update.owner_user_id = value;
				break;
			case "market_id":
				update.market_id = value as string | null;
				break;
			case "market_city":
				update.market_city = value as string | null;
				break;
			case "closed_value":
				update.closed_value = value === null ? null : String(value);
				break;
			case "parking_reason":
				update.parking_reason = value as string | null;
				break;
			case "parking_note":
				update.parking_note = value as string | null;
				break;
			case "needs_attention":
				if (typeof value === "boolean") update.needs_attention = value;
				break;
			case "renews_lease_id":
				update.renews_lease_id = value as string | null;
				break;
		}
	}
	return update;
}

async function latestDealUpdateChangeId(
	tx: Transaction<DB>,
	dealId: string,
): Promise<number> {
	const {
		rows: [row],
	} = await sql<{ id: string | null }>`
		select max(id)::text as id
		from change
		where table_name = 'deal'
			and record = jsonb_build_object('id', ${dealId}::uuid)
			and action = 'update'
	`.execute(tx);
	return row?.id ? Number(row.id) : 0;
}

function summarizeSource(fields: readonly RestoreFieldSelection[]): {
	kind: "change" | "imported_change" | "multi";
	ref: string;
} {
	const first = fields[0];
	if (!first) return { kind: "multi", ref: "per_field" };
	const firstRef = `${first.source.id}:${first.source.side}`;
	const same = fields.every(
		(item) =>
			item.source.kind === first.source.kind &&
			`${item.source.id}:${item.source.side}` === firstRef,
	);
	return same
		? { kind: first.source.kind, ref: firstRef }
		: { kind: "multi", ref: "per_field" };
}

export async function restoreDealFields(
	tx: Transaction<DB>,
	dealId: string,
	input: RestoreDealFieldsInput,
): Promise<DealFieldRestoreReceipt> {
	const actor = await requirePartnerActor(tx);
	const deal = await lockDealScalar(tx, dealId);

	const selectedNames = input.fields.map((item) => item.field);
	const versions = await readFieldVersions(tx, dealId, selectedNames);
	const stale_fields: ScalarDealField[] = [];
	const current_versions: Record<string, number> = {};
	for (const item of input.fields) {
		const currentVersion = versions[item.field];
		current_versions[item.field] = currentVersion;
		if (currentVersion !== item.expected_version) stale_fields.push(item.field);
	}
	if (stale_fields.length > 0)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				stale_fields,
				current_versions,
				hint: "One or more selected fields changed since you viewed them. Reload and try again.",
			}),
		);

	const resolvedFields: {
		field: ScalarDealField;
		before: ScalarDealValue;
		after: ScalarDealValue;
		before_version: number;
		changed: boolean;
		source: HistoricalFieldSource;
	}[] = [];

	for (const item of input.fields) {
		const resolved =
			item.source.kind === "change"
				? await resolveFromNativeChange(
						tx,
						dealId,
						item.field,
						item.source.id,
						item.source.side,
					)
				: await resolveFromImportedChange(
						tx,
						dealId,
						item.field,
						item.source.id,
						item.source.side,
					);
		if (!resolved.known)
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", {
					fields: [item.field],
					hint: "The selected historical value is unknown and cannot be restored.",
				}),
			);
		if (
			item.expected_value !== undefined &&
			!scalarValuesEqual(item.field, resolved.value, item.expected_value)
		)
			throw new SaveRefusal(
				new Refusal(409, "version_conflict", {
					fields: [item.field],
					hint: "The historical value did not match the preview. Reload and try again.",
				}),
			);
		const before = normalizeScalarFieldValue(item.field, deal[item.field]);
		const changed = !scalarValuesEqual(item.field, before, resolved.value);
		resolvedFields.push({
			field: item.field,
			before,
			after: resolved.value,
			before_version: versions[item.field],
			changed,
			source: item.source,
		});
	}

	if (!resolvedFields.some((item) => item.changed))
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: selectedNames,
				hint: "Every selected field already matches the historical value.",
			}),
		);

	const priorMaxChangeId = await latestDealUpdateChangeId(tx, dealId);
	await tx
		.updateTable("deal")
		.set(
			buildDealUpdate(
				resolvedFields.map(({ field, after }) => ({ field, value: after })),
			),
		)
		.where("id", "=", dealId)
		.execute();

	if (resolvedFields.some(({ field }) => field === "renews_lease_id"))
		await proposeRenewalDates(tx, dealId);
	const dealChangeId = await latestDealUpdateChangeId(tx, dealId);
	if (dealChangeId <= priorMaxChangeId)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: selectedNames,
				hint: "Every selected field already matches the historical value.",
			}),
		);
	const receiptFields: DealFieldRestoreEntry[] = resolvedFields.map((item) => ({
		field: item.field,
		before: item.before,
		after: item.after,
		before_version: item.before_version,
		after_version: item.changed ? dealChangeId : item.before_version,
		source: item.source,
	}));
	const summary = summarizeSource(input.fields);

	const {
		rows: [inserted],
	} = await sql<{
		id: string;
		restored_at: string;
		undo_expires_at: string;
	}>`
		insert into deal_field_restore (
			deal_id, kind, source_kind, source_ref, undoes_restore_id,
			deal_change_id, fields, idempotency_key, actor_user_id, undo_expires_at
		) values (
			${dealId}::uuid, 'restore', ${summary.kind}, ${summary.ref}, null,
			${String(dealChangeId)}::bigint, ${JSON.stringify(receiptFields)}::jsonb,
			${input.idempotency_key}::uuid, ${actor.id}::uuid, now() + interval '7 days'
		)
		returning id, ${isoMillis(sql.ref("created_at"))} as restored_at,
			${isoMillis(sql.ref("undo_expires_at"))} as undo_expires_at
	`.execute(tx);
	if (!inserted) throw new Error("Restore receipt insert returned no row");

	return {
		receipt_id: inserted.id,
		deal_id: dealId,
		kind: "restore",
		source: "restore",
		historical_source: summary,
		change_id: dealChangeId,
		actor: actor.slug,
		who: actor.who,
		restored_at: inserted.restored_at,
		undo_expires_at: inserted.undo_expires_at,
		fields: receiptFields,
	};
}

type StoredRestoreRow = {
	id: string;
	deal_id: string;
	fields: DealFieldRestoreEntry[];
	undo_expires_at: string;
	within_window: boolean;
	existing_undo_id: string | null;
	existing_undo_change_id: string | null;
	existing_undo_actor: string | null;
	existing_undo_who: string | null;
	existing_undo_at: string | null;
	existing_undo_fields: DealFieldRestoreEntry[] | null;
};

export async function undoDealFieldRestore(
	tx: Transaction<DB>,
	dealId: string,
	receiptId: string,
	input: UndoDealFieldRestoreInput,
): Promise<DealFieldUndoReceipt> {
	const actor = await requirePartnerActor(tx);
	await lockDealScalar(tx, dealId);

	const {
		rows: [stored],
	} = await sql<StoredRestoreRow>`
		select r.id, r.deal_id, r.fields,
			${isoMillis(sql.ref("r.undo_expires_at"))} as undo_expires_at,
			(r.undo_expires_at > now()) as within_window,
			u.id as existing_undo_id,
			u.deal_change_id::text as existing_undo_change_id,
			ua.slug as existing_undo_actor,
			up.name as existing_undo_who,
			case when u.created_at is not null then ${isoMillis(sql.ref("u.created_at"))} end as existing_undo_at,
			u.fields as existing_undo_fields
		from deal_field_restore r
		left join deal_field_restore u on u.undoes_restore_id = r.id
		left join app_user ua on ua.id = u.actor_user_id
		left join party up on up.id = u.actor_user_id
		where r.id = ${receiptId}::uuid
			and r.deal_id = ${dealId}::uuid
			and r.kind = 'restore'
	`.execute(tx);
	if (!stored) throw new SaveRefusal(new Refusal(404, "not_found"));

	// Converge cleanly when an already-undone receipt is retried with a fresh key.
	if (
		stored.existing_undo_id &&
		stored.existing_undo_change_id &&
		stored.existing_undo_actor &&
		stored.existing_undo_at &&
		stored.existing_undo_fields
	)
		return {
			receipt_id: stored.existing_undo_id,
			deal_id: dealId,
			kind: "undo",
			source: "restore_undo",
			undoes_restore_id: receiptId,
			change_id: Number(stored.existing_undo_change_id),
			actor: stored.existing_undo_actor,
			who: stored.existing_undo_who,
			undone_at: stored.existing_undo_at,
			already_undone: true,
			fields: stored.existing_undo_fields,
		};

	if (!stored.within_window)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				expired: true,
				undo_expires_at: stored.undo_expires_at,
				hint: "Undo is only available for 7 days after a restore.",
			}),
		);

	const restoredFields = stored.fields;
	const versions = await readFieldVersions(
		tx,
		dealId,
		restoredFields.map((entry) => entry.field),
	);
	const changed_fields: ScalarDealField[] = [];
	const current_versions: Record<string, number> = {};
	for (const entry of restoredFields) {
		const currentVersion = versions[entry.field];
		current_versions[entry.field] = currentVersion;
		if (currentVersion !== entry.after_version)
			changed_fields.push(entry.field);
	}
	if (changed_fields.length > 0)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				changed_fields,
				current_versions,
				hint: "One or more restored fields were edited after the restore, so Undo cannot overwrite them.",
			}),
		);

	const priorMaxChangeId = await latestDealUpdateChangeId(tx, dealId);
	await tx
		.updateTable("deal")
		.set(
			buildDealUpdate(
				restoredFields.map(({ field, before }) => ({ field, value: before })),
			),
		)
		.where("id", "=", dealId)
		.execute();

	if (restoredFields.some(({ field }) => field === "renews_lease_id"))
		await proposeRenewalDates(tx, dealId);
	const undoChangeId = await latestDealUpdateChangeId(tx, dealId);
	if (undoChangeId <= priorMaxChangeId)
		throw new Error("Deal undo update wrote no new change row");
	const undoFields: DealFieldRestoreEntry[] = restoredFields.map((entry) => ({
		field: entry.field,
		before: entry.after,
		after: entry.before,
		before_version: entry.after_version,
		after_version: scalarValuesEqual(entry.field, entry.before, entry.after)
			? entry.after_version
			: undoChangeId,
	}));

	const {
		rows: [inserted],
	} = await sql<{ id: string; undone_at: string }>`
		insert into deal_field_restore (
			deal_id, kind, source_kind, source_ref, undoes_restore_id,
			deal_change_id, fields, idempotency_key, actor_user_id, undo_expires_at
		) values (
			${dealId}::uuid, 'undo', 'restore_receipt', ${receiptId}, ${receiptId}::uuid,
			${String(undoChangeId)}::bigint, ${JSON.stringify(undoFields)}::jsonb,
			${input.idempotency_key}::uuid, ${actor.id}::uuid, null
		)
		returning id, ${isoMillis(sql.ref("created_at"))} as undone_at
	`.execute(tx);
	if (!inserted) throw new Error("Undo receipt insert returned no row");

	return {
		receipt_id: inserted.id,
		deal_id: dealId,
		kind: "undo",
		source: "restore_undo",
		undoes_restore_id: receiptId,
		change_id: undoChangeId,
		actor: actor.slug,
		who: actor.who,
		undone_at: inserted.undone_at,
		fields: undoFields,
	};
}

function parseFieldFilter(
	params: URLSearchParams,
): ScalarDealField[] | Refusal {
	const refused = checkFields(params, ["field"]);
	if (refused) return refused;
	const raw = params.getAll("field");
	if (raw.length === 0) return [];
	const selected: ScalarDealField[] = [];
	const seen = new Set<ScalarDealField>();
	for (const name of raw) {
		if (!isScalarDealField(name))
			return new Refusal(400, "invalid_field_value", { fields: [name] });
		if (!seen.has(name)) {
			seen.add(name);
			selected.push(name);
		}
	}
	return selected;
}

export const dealFieldRestore = new Hono<DatabaseEnv & NextSaveEnv>()
	.get("/deals/:deal/field-history", async (c): Promise<Response> => {
		const deal = c.req.param("deal");
		if (!UUID.test(deal)) return refuse(c, new Refusal(404, "not_found"));
		const filter = parseFieldFilter(new URL(c.req.url).searchParams);
		if (filter instanceof Refusal) return refuse(c, filter);
		return answerNextRead(
			c,
			"read-changes",
			async (db) =>
				(await readDealScalarFieldHistory(
					db,
					deal,
					filter.length ? filter : undefined,
				)) ?? new Refusal(404, "not_found"),
		);
	})
	.post("/deals/:deal/field-restore", (c) =>
		answerNextSave(
			c,
			"deal-field-restore",
			(body) => parseRestoreRequest(c.req.param("deal"), body),
			(tx, request) => restoreDealFields(tx, request.deal_id, request),
		),
	)
	.post("/deals/:deal/field-restore/:receipt/undo", (c) =>
		answerNextSave(
			c,
			"deal-field-restore-undo",
			(body) =>
				parseUndoRequest(c.req.param("deal"), c.req.param("receipt"), body),
			(tx, request) =>
				undoDealFieldRestore(tx, request.deal_id, request.receipt_id, request),
		),
	);
