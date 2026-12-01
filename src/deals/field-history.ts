import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { isoMillis } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { isArguments } from "../save-door.ts";
import { UUID } from "../uuid.ts";

export const SCALAR_DEAL_FIELDS = [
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
] as const;

export type ScalarDealField = (typeof SCALAR_DEAL_FIELDS)[number];
export type ScalarDealValue = string | number | boolean | null;

export type KnownScalarValue =
	| { known: true; value: ScalarDealValue }
	| { known: false; value: null };

export type HistoricalSourceSide = "before" | "after";

export type HistoricalFieldSource = {
	kind: "change" | "imported_change";
	id: string;
	side: HistoricalSourceSide;
};

type ScalarFieldHistorySource =
	| { kind: "partner_edit" }
	| { kind: "job"; job: string }
	| {
			kind: "restore";
			receipt_id: string;
			source_kind: "change" | "imported_change" | "multi";
			source_ref: string;
	  }
	| {
			kind: "restore_undo";
			receipt_id: string;
			undoes_restore_id: string;
	  }
	| { kind: "imported"; cause: string };

type ScalarFieldHistoryEntry = {
	source_kind: "change" | "imported_change";
	change_id: string;
	action: "insert" | "update" | "imported";
	changed_at: string;
	who: string | null;
	job: string | null;
	source: ScalarFieldHistorySource;
	before: KnownScalarValue;
	after: KnownScalarValue;
	restorable: boolean;
};

type ScalarDealFieldHistory = {
	field: ScalarDealField;
	current_value: ScalarDealValue;
	current_version: number;
	history: ScalarFieldHistoryEntry[];
};

export type DealFieldRestoreEntry = {
	field: ScalarDealField;
	before: ScalarDealValue;
	after: ScalarDealValue;
	before_version: number;
	after_version: number;
	source?: HistoricalFieldSource;
};

type DealFieldRestoreSummary = {
	receipt_id: string;
	deal_id: string;
	source_kind: "change" | "imported_change" | "multi";
	source_ref: string;
	change_id: number;
	actor: string | null;
	who: string | null;
	restored_at: string;
	undo_expires_at: string;
	undoable: boolean;
	undone_at: string | null;
	undo_receipt_id: string | null;
	fields: DealFieldRestoreEntry[];
};

export type DealScalarFieldHistory = {
	deal_id: string;
	fields: ScalarDealFieldHistory[];
	recent_restores: DealFieldRestoreSummary[];
};

export type ImportedDealChangeRow = {
	id: string;
	field: string;
	erased_fields: string[];
	old_value_absent: boolean;
	new_value_absent: boolean;
	source_event: Record<string, unknown>;
	changed_at: string;
	who: string | null;
	job: string | null;
};

export type ImportedLookups = {
	usersBySlug: Map<string, string>;
	marketsByName: Map<string, string | null>;
};

export const isScalarDealField = (value: unknown): value is ScalarDealField =>
	typeof value === "string" &&
	(SCALAR_DEAL_FIELDS as readonly string[]).includes(value);

function roundToCents(value: number): number {
	if (Math.abs(value) < 0.005) return 0;
	if (Math.abs(value) >= 1e12) return value;
	const sign = value < 0 ? -1 : 1;
	const [whole = "0", frac = ""] = Math.abs(value).toFixed(6).split(".");
	const hundredths =
		BigInt(whole) * 100n +
		BigInt(frac.slice(0, 2)) +
		(Number(frac[2]) >= 5 ? 1n : 0n);
	return (sign * Number(hundredths)) / 100;
}

export function normalizeScalarFieldValue(
	field: ScalarDealField,
	raw: unknown,
): ScalarDealValue {
	if (raw === null || raw === undefined) return null;
	if (field === "closed_value") {
		if (typeof raw === "number" && Number.isFinite(raw))
			return roundToCents(raw);
		if (
			typeof raw === "string" &&
			raw.trim() !== "" &&
			Number.isFinite(Number(raw))
		)
			return roundToCents(Number(raw));
		return null;
	}
	if (field === "needs_attention") return typeof raw === "boolean" ? raw : null;
	return typeof raw === "string" ? raw : null;
}

export function scalarValuesEqual(
	field: ScalarDealField,
	a: ScalarDealValue,
	b: ScalarDealValue,
): boolean {
	if (a === null || b === null) return a === b;
	if (field === "closed_value") return Number(a) === Number(b);
	if (
		field === "owner_user_id" ||
		field === "market_id" ||
		field === "renews_lease_id"
	)
		return (
			typeof a === "string" &&
			typeof b === "string" &&
			a.toLowerCase() === b.toLowerCase()
		);
	return a === b;
}

export async function loadImportedLookups(
	db: Transaction<DB>,
	needsUsers: boolean,
	needsMarkets: boolean,
): Promise<ImportedLookups> {
	const usersBySlug = new Map<string, string>();
	const marketsByName = new Map<string, string | null>();
	if (needsUsers) {
		const users = await db
			.selectFrom("app_user")
			.select(["id", "slug"])
			.execute();
		for (const user of users) usersBySlug.set(user.slug.toLowerCase(), user.id);
	}
	if (needsMarkets) {
		const markets = await db
			.selectFrom("market")
			.select(["id", "name"])
			.execute();
		for (const market of markets) {
			const key = market.name.trim().toLowerCase();
			// Ambiguous duplicate market names stay unknown instead of guessing.
			marketsByName.set(key, marketsByName.has(key) ? null : market.id);
		}
	}
	return { usersBySlug, marketsByName };
}

const UNKNOWN: KnownScalarValue = { known: false, value: null };

function importedMatchesField(
	row: ImportedDealChangeRow,
	field: ScalarDealField,
): boolean {
	if (row.field === field) return true;
	return (
		(field === "parking_reason" || field === "parking_note") &&
		(row.field === "parking_reason" || row.field === "parking_note") &&
		row.source_event.field === "operating_state"
	);
}

export function extractImportedFieldValue(
	row: ImportedDealChangeRow,
	field: ScalarDealField,
	side: HistoricalSourceSide,
	lookups: ImportedLookups,
): KnownScalarValue {
	if (!importedMatchesField(row, field)) return UNKNOWN;
	if (
		row.erased_fields.includes(row.field) ||
		row.erased_fields.includes(field)
	)
		return UNKNOWN;
	if (
		(side === "before" && row.old_value_absent) ||
		(side === "after" && row.new_value_absent)
	)
		return UNKNOWN;

	const payload =
		row.source_event[side === "before" ? "old_value" : "new_value"];
	if (!isArguments(payload)) return UNKNOWN;

	if (field === "closed_value") {
		const key = Object.hasOwn(payload, "won_value")
			? "won_value"
			: Object.hasOwn(payload, "closed_value")
				? "closed_value"
				: null;
		if (key === null) return UNKNOWN;
		const raw = payload[key];
		if (raw === null) return { known: true, value: null };
		const normalized = normalizeScalarFieldValue("closed_value", raw);
		return normalized !== null ? { known: true, value: normalized } : UNKNOWN;
	}

	if (field === "needs_attention") {
		const key = Object.hasOwn(payload, "attention")
			? "attention"
			: Object.hasOwn(payload, "needs_attention")
				? "needs_attention"
				: null;
		if (key === null || typeof payload[key] !== "boolean") return UNKNOWN;
		return { known: true, value: payload[key] };
	}

	if (field === "parking_reason" || field === "parking_note") {
		if (
			Object.hasOwn(payload, "operating_state") &&
			isArguments(payload.operating_state)
		) {
			const subkey = field === "parking_reason" ? "reason" : "note";
			if (!Object.hasOwn(payload.operating_state, subkey)) return UNKNOWN;
			const raw = payload.operating_state[subkey];
			if (raw === null) return { known: true, value: null };
			if (typeof raw === "string")
				return {
					known: true,
					value: raw.trim() === "" ? null : raw.trim(),
				};
			return UNKNOWN;
		}
		if (!Object.hasOwn(payload, field)) return UNKNOWN;
		const raw = payload[field];
		if (raw === null || typeof raw === "string")
			return { known: true, value: raw };
		return UNKNOWN;
	}

	if (field === "owner_user_id") {
		if (
			Object.hasOwn(payload, "owner_user_id") &&
			typeof payload.owner_user_id === "string" &&
			UUID.test(payload.owner_user_id)
		)
			return { known: true, value: payload.owner_user_id };
		if (Object.hasOwn(payload, "owner") && typeof payload.owner === "string") {
			const resolved = lookups.usersBySlug.get(payload.owner.toLowerCase());
			return resolved ? { known: true, value: resolved } : UNKNOWN;
		}
		return UNKNOWN;
	}

	if (field === "market_id") {
		if (Object.hasOwn(payload, "market_id")) {
			const raw = payload.market_id;
			if (raw === null) return { known: true, value: null };
			if (typeof raw === "string" && UUID.test(raw))
				return { known: true, value: raw };
			return UNKNOWN;
		}
		if (Object.hasOwn(payload, "city")) {
			const raw = payload.city;
			if (raw === null) return { known: true, value: null };
			if (typeof raw === "string") {
				const resolved = lookups.marketsByName.get(raw.trim().toLowerCase());
				return resolved ? { known: true, value: resolved } : UNKNOWN;
			}
		}
		return UNKNOWN;
	}

	if (!Object.hasOwn(payload, field)) return UNKNOWN;
	const raw = payload[field];
	if (raw === null || typeof raw === "string")
		return { known: true, value: raw };
	return UNKNOWN;
}

type DealScalarRow = {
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

type NativeDealChangeRow = {
	id: string;
	action: "insert" | "update";
	old_value: Record<string, unknown> | null;
	new_value: Record<string, unknown> | null;
	merge_of: string | null;
	changed_at: string;
	who: string | null;
	job: string | null;
	receipt_id: string | null;
	receipt_kind: "restore" | "undo" | null;
	source_kind:
		| "change"
		| "imported_change"
		| "multi"
		| "restore_receipt"
		| null;
	source_ref: string | null;
	undoes_restore_id: string | null;
};

type RestoreSummaryRow = {
	receipt_id: string;
	deal_id: string;
	source_kind: "change" | "imported_change" | "multi";
	source_ref: string;
	change_id: string;
	actor: string | null;
	who: string | null;
	restored_at: string;
	undo_expires_at: string;
	within_window: boolean;
	undone_at: string | null;
	undo_receipt_id: string | null;
	fields: DealFieldRestoreEntry[];
};

function nativeSource(row: NativeDealChangeRow): ScalarFieldHistorySource {
	if (
		row.receipt_id &&
		row.receipt_kind === "restore" &&
		row.source_kind &&
		row.source_kind !== "restore_receipt" &&
		row.source_ref
	)
		return {
			kind: "restore",
			receipt_id: row.receipt_id,
			source_kind: row.source_kind,
			source_ref: row.source_ref,
		};
	if (row.receipt_id && row.receipt_kind === "undo" && row.undoes_restore_id)
		return {
			kind: "restore_undo",
			receipt_id: row.receipt_id,
			undoes_restore_id: row.undoes_restore_id,
		};
	if (row.job !== null) return { kind: "job", job: row.job };
	return { kind: "partner_edit" };
}

function compareHistoryOrder(
	a: ScalarFieldHistoryEntry,
	b: ScalarFieldHistoryEntry,
): number {
	if (a.changed_at !== b.changed_at)
		return a.changed_at < b.changed_at ? 1 : -1;
	if (a.source_kind !== b.source_kind)
		return a.source_kind === "change" ? -1 : 1;
	if (a.source_kind === "change" && b.source_kind === "change") {
		const diff = BigInt(b.change_id) - BigInt(a.change_id);
		return diff > 0n ? 1 : diff < 0n ? -1 : 0;
	}
	return a.change_id < b.change_id ? 1 : a.change_id > b.change_id ? -1 : 0;
}

export async function readDealScalarFieldHistory(
	db: Transaction<DB>,
	dealId: string,
	selectedFields?: readonly ScalarDealField[],
): Promise<DealScalarFieldHistory | undefined> {
	const deal = await db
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
		.executeTakeFirst();
	if (!deal) return undefined;
	const row: DealScalarRow = deal;

	const [
		{ rows: nativeChanges },
		{ rows: importedChanges },
		{ rows: restores },
	] = await Promise.all([
		sql<NativeDealChangeRow>`
				select c.id::text as id, c.action, c.old_value, c.new_value, c.merge_of,
					${isoMillis(sql.ref("c.changed_at"))} as changed_at,
					author.name as who, c.changed_by_job as job,
					r.id as receipt_id, r.kind as receipt_kind, r.source_kind, r.source_ref, r.undoes_restore_id
				from change c
				left join party author on author.id = c.changed_by_user_id
				left join deal_field_restore r on r.deal_change_id = c.id
				where c.table_name = 'deal'
					and c.record = jsonb_build_object('id', ${dealId}::uuid)
					and c.action in ('insert', 'update')
				order by c.changed_at desc, c.id desc
			`.execute(db),
		sql<ImportedDealChangeRow>`
				select i.id::text as id, i.field, i.erased_fields, i.old_value_absent, i.new_value_absent,
					i.source_event, ${isoMillis(sql.ref("i.changed_at"))} as changed_at,
					author.name as who, i.changed_by_job as job
				from imported_change i
				left join party author on author.id = i.changed_by_user_id
				where i.table_name = 'deal'
					and i.record = jsonb_build_object('id', ${dealId}::uuid)
				order by i.changed_at desc, i.id desc
			`.execute(db),
		sql<RestoreSummaryRow>`
				select r.id as receipt_id, r.deal_id, r.source_kind, r.source_ref,
					r.deal_change_id::text as change_id, u.slug as actor, p.name as who,
					${isoMillis(sql.ref("r.created_at"))} as restored_at,
					${isoMillis(sql.ref("r.undo_expires_at"))} as undo_expires_at,
					(r.undo_expires_at > now()) as within_window,
					case when undo_row.created_at is not null
						then ${isoMillis(sql.ref("undo_row.created_at"))} end as undone_at,
					undo_row.id as undo_receipt_id,
					r.fields
				from deal_field_restore r
				left join app_user u on u.id = r.actor_user_id
				left join party p on p.id = r.actor_user_id
				left join deal_field_restore undo_row on undo_row.undoes_restore_id = r.id
				where r.deal_id = ${dealId}::uuid and r.kind = 'restore'
				order by r.created_at desc, r.id desc
				limit 20
			`.execute(db),
	]);

	const needsUsers = importedChanges.some((c) => c.field === "owner_user_id");
	const needsMarkets = importedChanges.some((c) => c.field === "market_id");
	const lookups = await loadImportedLookups(db, needsUsers, needsMarkets);

	const currentVersions = new Map<ScalarDealField, number>();
	for (const field of SCALAR_DEAL_FIELDS) currentVersions.set(field, 0);
	for (const change of nativeChanges) {
		if (!isArguments(change.new_value)) continue;
		const changeId = Number(change.id);
		for (const field of SCALAR_DEAL_FIELDS) {
			if (
				Object.hasOwn(change.new_value, field) &&
				changeId > (currentVersions.get(field) ?? 0)
			)
				currentVersions.set(field, changeId);
		}
	}

	const fieldsToReturn = selectedFields?.length
		? selectedFields
		: SCALAR_DEAL_FIELDS;
	const fields: ScalarDealFieldHistory[] = fieldsToReturn.map((field) => {
		const entries: ScalarFieldHistoryEntry[] = [];
		for (const change of nativeChanges) {
			if (change.action === "insert" && change.job === "old_system") continue;
			const oldObj = isArguments(change.old_value) ? change.old_value : null;
			const newObj = isArguments(change.new_value) ? change.new_value : null;
			const hasOld = oldObj !== null && Object.hasOwn(oldObj, field);
			const hasNew = newObj !== null && Object.hasOwn(newObj, field);
			if (!hasOld && !hasNew) continue;
			const before: KnownScalarValue =
				change.action === "update" && hasOld
					? {
							known: true,
							value: normalizeScalarFieldValue(field, oldObj[field]),
						}
					: UNKNOWN;
			const after: KnownScalarValue = hasNew
				? {
						known: true,
						value: normalizeScalarFieldValue(field, newObj[field]),
					}
				: UNKNOWN;
			entries.push({
				source_kind: "change",
				change_id: change.id,
				action: change.action,
				changed_at: change.changed_at,
				who: change.who,
				job: change.job,
				source: nativeSource(change),
				before,
				after,
				restorable: change.merge_of === null && (before.known || after.known),
			});
		}
		for (const imported of importedChanges) {
			if (!importedMatchesField(imported, field)) continue;
			const before = extractImportedFieldValue(
				imported,
				field,
				"before",
				lookups,
			);
			const after = extractImportedFieldValue(
				imported,
				field,
				"after",
				lookups,
			);
			entries.push({
				source_kind: "imported_change",
				change_id: imported.id,
				action: "imported",
				changed_at: imported.changed_at,
				who: imported.who,
				job: imported.job,
				source: {
					kind: "imported",
					cause: String(imported.source_event.cause ?? "unknown"),
				},
				before,
				after,
				restorable: before.known || after.known,
			});
		}
		entries.sort(compareHistoryOrder);
		return {
			field,
			current_value: normalizeScalarFieldValue(field, row[field]),
			current_version: currentVersions.get(field) ?? 0,
			history: entries,
		};
	});

	const recent_restores: DealFieldRestoreSummary[] = restores.map((item) => ({
		receipt_id: item.receipt_id,
		deal_id: item.deal_id,
		source_kind: item.source_kind,
		source_ref: item.source_ref,
		change_id: Number(item.change_id),
		actor: item.actor,
		who: item.who,
		restored_at: item.restored_at,
		undo_expires_at: item.undo_expires_at,
		undoable:
			item.undo_receipt_id === null &&
			item.within_window &&
			item.fields.every(
				(entry) => currentVersions.get(entry.field) === entry.after_version,
			),
		undone_at: item.undone_at,
		undo_receipt_id: item.undo_receipt_id,
		fields: item.fields,
	}));

	return { deal_id: dealId, fields, recent_restores };
}

type PhaseChange = {
	change_id: string;
	prior_phase: string | null;
	phase: string;
	changed_at: string;
	who: string | null;
	job: string | null;
	source: { kind: "call" | "invoice_email" | "copied"; id: string } | null;
};

type DealPhaseHistory = {
	deal_id: string;
	field: "phase";
	changes: PhaseChange[];
};

export async function readDealPhaseHistory(
	db: Transaction<DB>,
	dealId: string,
) {
	const { rows } = await sql<DealPhaseHistory>`
		select d.id as deal_id, 'phase' as field, ${jsonArrayFrom(sql<PhaseChange>`(
			select c.id::text as change_id, coalesce(copied.prior_phase, p.prior_phase) as prior_phase, p.phase,
				${isoMillis(sql.ref("p.changed_at"))} as changed_at,
				author.name as who, p.changed_by_job as job,
				case
					when p.source_event_id is not null then
						jsonb_build_object('kind', 'copied', 'id', p.source_event_id)
					when p.call_activity_id is not null then
						jsonb_build_object('kind', 'call', 'id', p.call_activity_id)
					when invoice.id is not null then
						jsonb_build_object('kind', 'invoice_email', 'id', invoice.id)
				end as source
			from (
				select p.*, lag(p.phase) over (order by p.happened_at) as prior_phase
				from deal_phase_change p where p.deal_id = d.id
			) p
			join change c on c.table_name = 'deal_phase_change' and c.action = 'insert'
				and c.record ->> 'deal_id' = d.id::text
				and (c.record ->> 'happened_at')::timestamptz = p.happened_at
			left join imported_automatic_phase_move copied using (deal_id, happened_at)
			left join party author on author.id = p.changed_by_user_id
			left join lateral (
				select min(i.id::text) as id from invoice_email i
				where i.deal_id = d.id and i.applied_phase_at = p.happened_at
				having count(*) = 1
			) invoice on true
			where coalesce(copied.prior_phase, p.prior_phase) is distinct from p.phase
				and (p.source_event_id is not null or p.changed_by_job is distinct from 'old_system')
			order by p.changed_at desc, c.id desc
		)`)} as changes
		from deal d where d.id = ${dealId}
	`.execute(db);
	return rows[0];
}
