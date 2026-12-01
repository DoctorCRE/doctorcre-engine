import { Buffer } from "node:buffer";
import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import {
	answerNextRead,
	checkFields,
	isoMillis,
	Refusal,
	refuse,
} from "./answer.ts";
import type { JsonObject, JsonValue } from "./database.d.ts";
import { dealStepUrl } from "./home-steps.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import type { DatabaseEnv } from "./reader.ts";
import { fit, isUuid, optional } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const BIGINT_MAX = 9223372036854775807n;

export type RecordKind = "deal" | "lead" | "client" | "vendor";

const RECORD_KINDS: readonly RecordKind[] = [
	"deal",
	"lead",
	"client",
	"vendor",
];

function isRecordKind(value: unknown): value is RecordKind {
	return (
		typeof value === "string" && RECORD_KINDS.includes(value as RecordKind)
	);
}

type VisitChangeSource = {
	kind:
		| "call"
		| "invoice_email"
		| "copied"
		| "next_step"
		| "critical_date"
		| "document"
		| "activity"
		| "email"
		| "lead_stage_move";
	id: string;
};

type VisitChange = {
	change_id: string;
	numeric_change_id: string | null;
	source_kind: "change" | "imported";
	table_name: string;
	action: "insert" | "update" | "delete" | "erase" | "imported";
	field: string | null;
	fields: string[];
	summary: string;
	prior_known: boolean;
	prior_value: JsonValue;
	new_known: boolean;
	new_value: JsonValue;
	changed_at: string;
	who: string | null;
	job: string | null;
	source: VisitChangeSource | null;
	open_url: string | null;
};

export type RecordVisitSnapshot = {
	record_kind: RecordKind;
	record_id: string;
	baseline: boolean;
	last_seen_change_id: string;
	last_seen_at: string | null;
	baseline_established_at: string | null;
	snapshot_change_id: string;
	snapshot_receipt: string;
	unseen_count: number;
	has_more: boolean;
	changed_fields: string[];
	changes: VisitChange[];
};

export type AcknowledgeVisitInput = {
	snapshot_receipt?: string;
	snapshot_change_id?: string | number;
};

export type AcknowledgeVisitResult = {
	ok: true;
	record_kind: RecordKind;
	record_id: string;
	baseline_established: boolean;
	last_seen_change_id: string;
	last_seen_at: string;
	baseline_established_at: string;
	acknowledged_count: number;
};

// Old-system causes representing automated jobs rather than a partner's own edit (decision 216).
const AUTOMATIC_CAUSES = [
	"automation_job",
	"learning_job",
	"ingest_email",
	"ingest_calendar",
	"ingest_webhook",
	"system",
	"import_migration",
	"import_salesforce",
];

const DEAL_FIELDS = [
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

const STEP_FIELDS = ["resolution", "what", "due_on", "owner_party_id"] as const;

const CRITICAL_DATE_FIELDS = [
	"due_on",
	"kind",
	"status",
	"confirmed_at",
	"resolved_at",
	"note",
] as const;

const PARTY_FIELDS = [
	"name",
	"city",
	"npi",
	"how_found",
	"how_found_detail",
	"county_fips",
] as const;

const LEAD_ROLE_FIELDS = [
	"stage",
	"owner_user_id",
	"needs_attention",
	"lane",
	"segment",
	"estimated_lease_on",
	"lease_estimate_source",
	"lease_estimate_confidence",
	"practice_stage",
	"lead_client_id",
] as const;

const CLIENT_ROLE_FIELDS = [
	"practice_stage",
	"needs_attention",
	"stage",
] as const;

const VENDOR_ROLE_FIELDS = [
	"stage",
	"relationship_level",
	"disposition",
	"disposition_reason",
	"is_target",
	"offers",
	"seeking",
	"relationship_origin",
	"rivalry_note",
	"refers_business",
] as const;

const CLIENT_FIELDS = ["status", "client_type", "owner_user_id"] as const;

const CLIENT_BRAND_FIELDS = ["brand_id", "ended_on"] as const;

const IMPORTED_LABELS: Record<string, string> = {
	"deal.owner_user_id": "changed the deal owner",
	"deal.closed_value": "changed the deal value",
	"deal.market_id": "changed the market",
	"deal.parking_reason": "parked or revived the deal",
	"deal.parking_note": "parked or revived the deal",
	"deal.needs_attention": "changed the deal's attention flag",
	"activity.summary": "added a note",
	"party.name": "changed the name",
	"party.npi": "changed the NPI",
	"party_role.stage": "changed the stage",
	"party_role.owner_user_id": "changed the lead owner",
	"party_role.estimated_lease_on": "changed the lease estimate",
	"party_role.offers": "changed what the vendor offers",
	"party_role.seeking": "changed what the vendor is seeking",
	"client.status": "changed the client status",
	"client.client_type": "changed the client type",
};

const PARKING: Record<string, string> = {
	client_paused: "the client paused",
	prospect_never_active: "the prospect was never active",
	other: "another reason",
};

const money = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
	maximumFractionDigits: 0,
});

function formatDay(date: unknown) {
	return new Date(`${String(date)}T00:00Z`).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
		timeZone: "UTC",
	});
}

function isNonNegativeInt64(text: string): boolean {
	if (!/^(?:0|[1-9]\d{0,18})$/.test(text)) return false;
	return BigInt(text) <= BIGINT_MAX;
}

function isPositiveInt64(text: string): boolean {
	if (!/^[1-9]\d{0,18}$/.test(text)) return false;
	return BigInt(text) <= BIGINT_MAX;
}

function parseSnapshotChangeId(value: unknown): string | null {
	if (typeof value === "number") {
		if (!Number.isSafeInteger(value) || value < 0) return null;
		return String(value);
	}
	if (typeof value === "string" && isNonNegativeInt64(value)) return value;
	return null;
}

type DecodedReceipt = {
	v: 1;
	u: string;
	k: RecordKind;
	r: string;
	b: boolean;
	s: string;
	c: string[];
	i: string[];
};

function encodeReceipt(payload: DecodedReceipt): string {
	return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeReceipt(token: string): DecodedReceipt | null {
	if (token.length === 0 || token.length > 262_144) return null;
	if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
		return null;
	const obj = parsed as Record<string, unknown>;
	if (
		obj.v !== 1 ||
		typeof obj.u !== "string" ||
		!isUuid(obj.u) ||
		!isRecordKind(obj.k) ||
		typeof obj.r !== "string" ||
		!isUuid(obj.r) ||
		typeof obj.b !== "boolean" ||
		typeof obj.s !== "string" ||
		!isNonNegativeInt64(obj.s) ||
		!Array.isArray(obj.c) ||
		!Array.isArray(obj.i)
	)
		return null;
	if (
		!obj.c.every((id) => typeof id === "string" && isPositiveInt64(id)) ||
		!obj.i.every((id) => typeof id === "string" && isUuid(id))
	)
		return null;
	return {
		v: 1,
		u: obj.u.toLowerCase(),
		k: obj.k,
		r: obj.r.toLowerCase(),
		b: obj.b,
		s: obj.s,
		c: [...new Set(obj.c)],
		i: [...new Set(obj.i.map((id) => id.toLowerCase()))],
	};
}

type NativeChangeRow = {
	id: string;
	table_name: string;
	action: "insert" | "update" | "delete" | "erase";
	record: JsonObject;
	old_value: JsonObject | null;
	new_value: JsonObject | null;
	changed_at: string;
	micros: string;
	who: string | null;
	job: string | null;
	phase_label: string | null;
	prior_phase: string | null;
	owner_name: string | null;
	market_name: string | null;
	step_id: string | null;
	step_what: string | null;
	critical_date_id: string | null;
	critical_date_kind: string | null;
	document_id: string | null;
	document_name: string | null;
	activity_id: string | null;
	activity_kind: string | null;
	activity_summary: string | null;
	email_subject: string | null;
	party_name: string | null;
	source_kind: VisitChangeSource["kind"] | null;
	source_id: string | null;
};

type ImportedChangeRow = {
	id: string;
	table_name: string;
	field: string;
	changed_at: string;
	micros: string;
	who: string | null;
	job: string | null;
	activity_id: string | null;
	activity_kind: string | null;
};

type AuthorizedEntry = {
	source_kind: "change" | "imported";
	change_key: string;
	micros: string;
	change: VisitChange;
};

const microseconds = (column: string) =>
	sql<string>`(extract(epoch from ${sql.ref(column)}) * 1000000)::int8::text`;

async function isAccountPartner(
	db: Transaction<DB>,
	userId: string,
): Promise<boolean> {
	const row = await db
		.selectFrom("app_user")
		.select("id")
		.where("id", "=", userId)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	return row !== undefined;
}

async function recordExists(
	db: Transaction<DB>,
	kind: RecordKind,
	recordId: string,
): Promise<boolean> {
	if (kind === "deal") {
		const row = await db
			.selectFrom("deal")
			.select("id")
			.where("id", "=", recordId)
			.executeTakeFirst();
		return row !== undefined;
	}
	if (kind === "client") {
		const row = await db
			.selectFrom("client as c")
			.innerJoin("party as p", "p.id", "c.party_id")
			.innerJoin("party_role as pr", (join) =>
				join
					.onRef("pr.party_id", "=", "c.party_id")
					.on("pr.role", "=", "client"),
			)
			.select("c.party_id")
			.where("c.party_id", "=", recordId)
			.executeTakeFirst();
		return row !== undefined;
	}
	const row = await db
		.selectFrom("party_role as pr")
		.innerJoin("party as p", "p.id", "pr.party_id")
		.select("pr.party_id")
		.where("pr.party_id", "=", recordId)
		.where("pr.role", "=", kind)
		.executeTakeFirst();
	return row !== undefined;
}

function recordUrl(kind: RecordKind, recordId: string): string {
	switch (kind) {
		case "deal":
			return `/deals?deal=${recordId}`;
		case "lead":
			return `/leads?lead=${recordId}`;
		case "client":
			return `/clients?record=${recordId}`;
		case "vendor":
			return `/vendors?record=${recordId}`;
	}
}

function trackedFieldsFor(
	table: string,
	kind: RecordKind,
): readonly string[] | null {
	switch (table) {
		case "deal":
			return DEAL_FIELDS;
		case "next_step":
			return STEP_FIELDS;
		case "critical_date":
			return CRITICAL_DATE_FIELDS;
		case "party":
			return PARTY_FIELDS;
		case "party_role":
			if (kind === "lead") return LEAD_ROLE_FIELDS;
			if (kind === "client") return CLIENT_ROLE_FIELDS;
			if (kind === "vendor") return VENDOR_ROLE_FIELDS;
			return null;
		case "client":
			return CLIENT_FIELDS;
		case "client_brand":
			return CLIENT_BRAND_FIELDS;
		default:
			return null;
	}
}

function summarizeFieldEdit(
	table: string,
	field: string,
	value: JsonValue,
	row: NativeChangeRow,
): string {
	if (table === "deal") {
		switch (field) {
			case "name":
				return `renamed the deal to ${String(value)}`;
			case "owner_user_id":
				return `made ${row.owner_name ?? "another partner"} the deal owner`;
			case "market_id":
				return row.market_name
					? `set the market to ${row.market_name}`
					: "cleared the market";
			case "closed_value":
				return value === null
					? "cleared the deal value"
					: `set the deal value to ${money.format(Number(value))}`;
			case "needs_attention":
				return value
					? "flagged the deal for attention"
					: "cleared the deal's attention flag";
			case "parking_reason":
				return typeof value === "string"
					? `parked the deal: ${PARKING[value] ?? value}`
					: "revived the deal";
			case "parking_note":
				return value === null
					? "cleared the parking note"
					: "updated the parking note";
			default:
				return `updated ${field.replaceAll("_", " ")}`;
		}
	}
	if (table === "next_step") {
		switch (field) {
			case "resolution":
				return value === "done"
					? "finished the next step"
					: `marked the next step ${String(value)}`;
			case "what":
				return "reworded the next step";
			case "due_on":
				return value
					? `moved the next step to ${formatDay(value)}`
					: "cleared the next step's due date";
			case "owner_party_id":
				return "reassigned the next step";
		}
	}
	if (table === "party_role" && field === "stage")
		return `changed stage to ${String(value)}`;
	if (table === "client" && field === "status")
		return `changed client status to ${String(value)}`;
	if (value === null) return `cleared ${field.replaceAll("_", " ")}`;
	return `updated ${field.replaceAll("_", " ")}`;
}

function pickValues(
	source: JsonObject | null,
	fields: readonly string[],
): JsonValue {
	if (fields.length === 1) {
		const key = fields[0];
		return key && source && key in source ? (source[key] ?? null) : null;
	}
	const result: JsonObject = {};
	for (const key of fields) {
		result[key] = source && key in source ? (source[key] ?? null) : null;
	}
	return result;
}

function buildNativeVisitChange(
	row: NativeChangeRow,
	kind: RecordKind,
	recordId: string,
): VisitChange | null {
	const baseUrl = recordUrl(kind, recordId);
	const source: VisitChangeSource | null =
		row.source_kind && row.source_id
			? { kind: row.source_kind, id: row.source_id }
			: null;

	const common = {
		change_id: `change:${row.id}`,
		numeric_change_id: row.id,
		source_kind: "change" as const,
		table_name: row.table_name,
		action: row.action,
		changed_at: row.changed_at,
		who: row.who,
		job: row.job,
	};

	if (row.table_name === "deal_phase_change") {
		const phase = String(row.new_value?.phase ?? "");
		return {
			...common,
			field: "phase",
			fields: ["phase"],
			summary: `moved the deal to ${row.phase_label ?? phase}`,
			prior_known: row.prior_phase !== null,
			prior_value: row.prior_phase,
			new_known: true,
			new_value: phase,
			source,
			open_url: baseUrl,
		};
	}

	if (row.table_name === "activity_about" && row.activity_id) {
		const actKind = row.activity_kind ?? "activity";
		const field =
			actKind === "note" ? "note" : actKind === "email" ? "email" : "activity";
		const summary =
			actKind === "email"
				? row.email_subject
					? `filed an email: ${row.email_subject}`
					: "filed an email"
				: actKind === "note"
					? "added a note"
					: actKind === "call"
						? "logged a call"
						: "logged a meeting";
		const openUrl =
			kind === "deal" && actKind === "email"
				? `/deals?deal=${recordId}&email=${row.activity_id}`
				: baseUrl;
		return {
			...common,
			field,
			fields: [field],
			summary,
			prior_known: false,
			prior_value: null,
			new_known: true,
			new_value:
				actKind === "email"
					? (row.email_subject ?? null)
					: (row.activity_summary ?? null),
			source: {
				kind: actKind === "email" ? "email" : "activity",
				id: row.activity_id,
			},
			open_url: openUrl,
		};
	}

	if (row.table_name === "deal_party") {
		const role = String(row.record.role ?? "");
		const whoName = row.party_name ?? String(row.record.party_id ?? "");
		const added = row.action === "insert";
		return {
			...common,
			field: "participants",
			fields: ["participants"],
			summary: added
				? `added ${whoName} as ${role}`
				: `removed ${whoName} from ${role}`,
			prior_known: !added,
			prior_value: added ? null : { party_id: row.record.party_id, role },
			new_known: added,
			new_value: added ? { party_id: row.record.party_id, role } : null,
			source: null,
			open_url: baseUrl,
		};
	}

	if (row.table_name === "deal_plan_date") {
		const todo = String(row.record.todo ?? "");
		const target = row.new_value?.target_on ?? null;
		const prior =
			row.action === "update" ? (row.old_value?.target_on ?? null) : null;
		return {
			...common,
			field: "plan_date",
			fields: ["plan_date"],
			summary: target
				? `set plan date for ${todo} to ${formatDay(target)}`
				: `cleared plan date for ${todo}`,
			prior_known: row.action === "update",
			prior_value: prior,
			new_known: true,
			new_value: target,
			source: null,
			open_url: baseUrl,
		};
	}

	if (row.table_name === "document" && row.document_id) {
		const name = row.document_name ?? String(row.new_value?.name ?? "a file");
		return {
			...common,
			field: "document",
			fields: ["document"],
			summary: `filed ${name}`,
			prior_known: false,
			prior_value: null,
			new_known: true,
			new_value: name,
			source: { kind: "document", id: row.document_id },
			open_url: baseUrl,
		};
	}

	if (row.table_name === "next_step" && row.step_id) {
		const stepText =
			(typeof row.new_value?.what === "string"
				? row.new_value.what
				: row.step_what) ?? "";
		const stepUrl =
			kind === "deal" ? dealStepUrl(recordId, row.step_id) : baseUrl;
		if (row.action === "insert") {
			return {
				...common,
				field: "next_step",
				fields: ["next_step"],
				summary: `added a next step: ${stepText}`,
				prior_known: false,
				prior_value: null,
				new_known: true,
				new_value: stepText,
				source: { kind: "next_step", id: row.step_id },
				open_url: stepUrl,
			};
		}
		const changed = STEP_FIELDS.filter(
			(field) => row.new_value && field in row.new_value,
		);
		if (changed.length === 0) return null;
		const details = changed
			.map((field) =>
				summarizeFieldEdit(
					"next_step",
					field,
					row.new_value?.[field] ?? null,
					row,
				),
			)
			.join(", ");
		return {
			...common,
			field: changed.length === 1 ? (changed[0] ?? null) : null,
			fields: [...changed],
			summary: `${details}: ${stepText}`,
			prior_known: true,
			prior_value: pickValues(row.old_value, changed),
			new_known: true,
			new_value: pickValues(row.new_value, changed),
			source: { kind: "next_step", id: row.step_id },
			open_url: stepUrl,
		};
	}

	if (row.table_name === "critical_date" && row.critical_date_id) {
		const cdKind = row.critical_date_kind ?? String(row.new_value?.kind ?? "");
		if (row.action === "insert") {
			return {
				...common,
				field: "critical_date",
				fields: ["critical_date"],
				summary: `added a critical date (${cdKind})`,
				prior_known: false,
				prior_value: null,
				new_known: true,
				new_value: row.new_value?.due_on ?? null,
				source: { kind: "critical_date", id: row.critical_date_id },
				open_url: baseUrl,
			};
		}
		const changed = CRITICAL_DATE_FIELDS.filter(
			(field) => row.new_value && field in row.new_value,
		);
		if (changed.length === 0) return null;
		return {
			...common,
			field: changed.length === 1 ? (changed[0] ?? null) : null,
			fields: [...changed],
			summary: `updated critical date (${cdKind})`,
			prior_known: true,
			prior_value: pickValues(row.old_value, changed),
			new_known: true,
			new_value: pickValues(row.new_value, changed),
			source: { kind: "critical_date", id: row.critical_date_id },
			open_url: baseUrl,
		};
	}

	const allowed = trackedFieldsFor(row.table_name, kind);
	if (!allowed) return null;
	if (row.action === "insert") {
		const summary =
			row.table_name === "deal"
				? "opened the deal"
				: row.table_name === "client"
					? "added as a client"
					: row.table_name === "party_role"
						? `added as a ${kind}`
						: `added ${row.table_name.replaceAll("_", " ")}`;
		return {
			...common,
			field: row.table_name,
			fields: [row.table_name],
			summary,
			prior_known: false,
			prior_value: null,
			new_known: true,
			new_value: row.new_value?.name ?? row.new_value?.status ?? kind,
			source,
			open_url: baseUrl,
		};
	}
	if (row.action !== "update") return null;
	const changed = allowed.filter(
		(field) => row.new_value && field in row.new_value,
	);
	if (changed.length === 0) return null;
	const summary = changed
		.map((field) =>
			summarizeFieldEdit(
				row.table_name,
				field,
				row.new_value?.[field] ?? null,
				row,
			),
		)
		.join(", ");
	return {
		...common,
		field: changed.length === 1 ? (changed[0] ?? null) : null,
		fields: [...changed],
		summary,
		prior_known: true,
		prior_value: pickValues(row.old_value, changed),
		new_known: true,
		new_value: pickValues(row.new_value, changed),
		source,
		open_url: baseUrl,
	};
}

async function readNativeDealChanges(
	db: Transaction<DB>,
	userId: string,
	dealId: string,
): Promise<NativeChangeRow[]> {
	const { rows } = await sql<NativeChangeRow>`
		select c.id::text as id, c.table_name, c.action, c.record, c.old_value, c.new_value,
			${isoMillis(sql.ref("c.changed_at"))} as changed_at,
			${microseconds("c.changed_at")} as micros,
			author.name as who, c.changed_by_job as job,
			ph.label as phase_label,
			coalesce(copied_phase.prior_phase, phase_row.prior_phase) as prior_phase,
			owner_p.name as owner_name,
			mkt.name as market_name,
			ns.id as step_id, ns.what as step_what,
			cd.id as critical_date_id, cd.kind as critical_date_kind,
			doc.id as document_id, doc.name as document_name,
			act.id as activity_id, act.kind as activity_kind, act.summary as activity_summary,
			em.subject as email_subject,
			dp_party.name as party_name,
			case
				when phase_row.source_event_id is not null then 'copied'
				when phase_row.call_activity_id is not null then 'call'
				when inv.id is not null then 'invoice_email'
			end as source_kind,
			coalesce(phase_row.source_event_id::text, phase_row.call_activity_id::text, inv.id) as source_id
		from change c
		left join party author on author.id = c.changed_by_user_id
		left join (
			select p.deal_id, p.happened_at, p.phase, p.source_event_id, p.call_activity_id,
				lag(p.phase) over (order by p.happened_at) as prior_phase
			from deal_phase_change p
			where p.deal_id = ${dealId}::uuid
		) phase_row on c.table_name = 'deal_phase_change' and c.action = 'insert'
			and c.record ->> 'deal_id' = ${dealId}
			and (c.record ->> 'happened_at')::timestamptz = phase_row.happened_at
		left join imported_automatic_phase_move copied_phase
			on copied_phase.deal_id = phase_row.deal_id and copied_phase.happened_at = phase_row.happened_at
		left join lateral (
			select min(i.id::text) as id from invoice_email i
			where phase_row.deal_id is not null and i.deal_id = phase_row.deal_id
				and i.applied_phase_at = phase_row.happened_at
			having count(*) = 1
		) inv on true
		left join phase ph on ph.slug = c.new_value ->> 'phase'
		left join party owner_p on c.table_name = 'deal' and owner_p.id = (c.new_value ->> 'owner_user_id')::uuid
		left join market mkt on c.table_name = 'deal' and mkt.id = (c.new_value ->> 'market_id')::uuid
		left join next_step ns on c.table_name = 'next_step' and ns.id = (c.record ->> 'id')::uuid and ns.deal_id = ${dealId}::uuid
		left join critical_date cd on c.table_name = 'critical_date' and cd.id = (c.record ->> 'id')::uuid and cd.deal_id = ${dealId}::uuid
		left join document doc on c.table_name = 'document' and c.action = 'insert' and doc.id = (c.record ->> 'id')::uuid and doc.deal_id = ${dealId}::uuid
		left join activity act on c.table_name = 'activity_about' and c.action = 'insert'
			and c.record ->> 'deal_id' = ${dealId}
			and act.id = (c.record ->> 'activity_id')::uuid
		left join email em on act.kind = 'email' and em.activity_id = act.id
		left join party dp_party on c.table_name = 'deal_party' and dp_party.id = (c.record ->> 'party_id')::uuid
		where c.changed_by_job is distinct from 'old_system'
			and (
				(c.table_name = 'deal' and c.record = jsonb_build_object('id', ${dealId}::text)
					and (c.action = 'insert' or (c.action = 'update' and c.new_value ?| ${sql.val([...DEAL_FIELDS])}::text[])))
				or (c.table_name = 'deal_phase_change' and c.action = 'insert' and phase_row.deal_id is not null
					and coalesce(copied_phase.prior_phase, phase_row.prior_phase) is distinct from phase_row.phase)
				or (ns.id is not null and (c.action = 'insert' or (c.action = 'update' and c.new_value ?| ${sql.val([...STEP_FIELDS])}::text[])))
				or (cd.id is not null and (c.action = 'insert' or (c.action = 'update' and c.new_value ?| ${sql.val([...CRITICAL_DATE_FIELDS])}::text[])))
				or (c.table_name = 'deal_party' and c.action in ('insert', 'delete') and c.record ->> 'deal_id' = ${dealId})
				or (c.table_name = 'deal_plan_date' and c.action in ('insert', 'update') and c.record ->> 'deal_id' = ${dealId})
				or (doc.id is not null)
				or (act.id is not null
					and exists (select 1 from activity_about ab where ab.activity_id = act.id and ab.deal_id = ${dealId}::uuid)
					and (act.kind <> 'email'
						or exists (select 1 from email_mailbox m where m.activity_id = act.id and m.user_id = ${userId}::uuid)))
			)
		order by c.changed_at desc, c.id desc
	`.execute(db);
	return rows;
}

async function readNativePartyChanges(
	db: Transaction<DB>,
	userId: string,
	kind: Exclude<RecordKind, "deal">,
	partyId: string,
): Promise<NativeChangeRow[]> {
	const roleFields =
		kind === "lead"
			? [...LEAD_ROLE_FIELDS]
			: kind === "client"
				? [...CLIENT_ROLE_FIELDS]
				: [...VENDOR_ROLE_FIELDS];
	const { rows } = await sql<NativeChangeRow>`
		select c.id::text as id, c.table_name, c.action, c.record, c.old_value, c.new_value,
			${isoMillis(sql.ref("c.changed_at"))} as changed_at,
			${microseconds("c.changed_at")} as micros,
			author.name as who, c.changed_by_job as job,
			null::text as phase_label, null::text as prior_phase,
			null::text as owner_name, null::text as market_name,
			ns.id as step_id, ns.what as step_what,
			null::uuid as critical_date_id, null::text as critical_date_kind,
			null::uuid as document_id, null::text as document_name,
			act.id as activity_id, act.kind as activity_kind, act.summary as activity_summary,
			em.subject as email_subject,
			null::text as party_name,
			null::text as source_kind, null::text as source_id
		from change c
		left join party author on author.id = c.changed_by_user_id
		left join next_step ns on c.table_name = 'next_step' and ns.id = (c.record ->> 'id')::uuid
			and ns.party_id = ${partyId}::uuid and ns.deal_id is null
		left join client_brand cb on ${kind === "client"} and c.table_name = 'client_brand'
			and cb.id = (c.record ->> 'id')::uuid and cb.location_id = ${partyId}::uuid
		left join activity act on c.table_name = 'activity_about' and c.action = 'insert'
			and c.record ->> 'party_id' = ${partyId}
			and act.id = (c.record ->> 'activity_id')::uuid
		left join email em on act.kind = 'email' and em.activity_id = act.id
		where c.changed_by_job is distinct from 'old_system'
			and (
				(c.table_name = 'party' and c.action = 'update'
					and c.record = jsonb_build_object('id', ${partyId}::text)
					and c.new_value ?| ${sql.val([...PARTY_FIELDS])}::text[])
				or (c.table_name = 'party_role'
					and c.record = jsonb_build_object('party_id', ${partyId}::text, 'role', ${kind}::text)
					and (c.action = 'insert' or (c.action = 'update' and c.new_value ?| ${sql.val(roleFields)}::text[])))
				or (${kind === "client"} and c.table_name = 'client'
					and c.record = jsonb_build_object('party_id', ${partyId}::text)
					and (c.action = 'insert' or (c.action = 'update' and c.new_value ?| ${sql.val([...CLIENT_FIELDS])}::text[])))
				or (cb.id is not null and (c.action = 'insert' or (c.action = 'update' and c.new_value ?| ${sql.val([...CLIENT_BRAND_FIELDS])}::text[])))
				or (ns.id is not null and (c.action = 'insert' or (c.action = 'update' and c.new_value ?| ${sql.val([...STEP_FIELDS])}::text[])))
				or (act.id is not null
					and exists (select 1 from activity_about ab where ab.activity_id = act.id and ab.party_id = ${partyId}::uuid)
					and (act.kind <> 'email'
						or exists (select 1 from email_mailbox m where m.activity_id = act.id and m.user_id = ${userId}::uuid)))
			)
		order by c.changed_at desc, c.id desc
	`.execute(db);
	return rows;
}

async function readImportedRecordChanges(
	db: Transaction<DB>,
	userId: string,
	kind: RecordKind,
	recordId: string,
): Promise<ImportedChangeRow[]> {
	const importedKeys = Object.keys(IMPORTED_LABELS);
	const recordScope =
		kind === "deal"
			? sql`(
				(i.table_name = 'deal' and i.record = jsonb_build_object('id', ${recordId}::text))
				or (i.table_name = 'activity' and act.id is not null
					and exists (select 1 from activity_about ab where ab.activity_id = act.id and ab.deal_id = ${recordId}::uuid)
					and (act.kind <> 'email'
						or exists (select 1 from email_mailbox m where m.activity_id = act.id and m.user_id = ${userId}::uuid)))
			)`
			: sql`(
				(i.table_name = 'party' and i.record = jsonb_build_object('id', ${recordId}::text))
				or (${kind === "client"} and i.table_name = 'client' and i.record = jsonb_build_object('party_id', ${recordId}::text))
				or (i.table_name = 'party_role' and i.record ->> 'party_id' = ${recordId}
					and (i.record ->> 'role' = ${kind} or (${kind === "lead"} and i.record ->> 'role' is null)))
				or (i.table_name = 'activity' and act.id is not null
					and exists (select 1 from activity_about ab where ab.activity_id = act.id and ab.party_id = ${recordId}::uuid)
					and (act.kind <> 'email'
						or exists (select 1 from email_mailbox m where m.activity_id = act.id and m.user_id = ${userId}::uuid)))
			)`;
	const { rows } = await sql<ImportedChangeRow>`
		select i.id::text as id, i.table_name, i.field,
			${isoMillis(sql.ref("i.changed_at"))} as changed_at,
			${microseconds("i.changed_at")} as micros,
			author.name as who, i.changed_by_job as job,
			act.id as activity_id, act.kind as activity_kind
		from imported_change i
		left join party author on author.id = i.changed_by_user_id
		left join activity act on i.table_name = 'activity' and act.id = (i.record ->> 'id')::uuid
		where i.changed_by_job is distinct from 'old_system'
			and (i.changed_by_user_id is null or i.source_event ->> 'cause' <> all(${sql.val(AUTOMATIC_CAUSES)}::text[]))
			and i.table_name || '.' || i.field = any(${sql.val(importedKeys)}::text[])
			and ${recordScope}
		order by i.changed_at desc, i.id desc
	`.execute(db);
	return rows;
}

async function readAuthorizedEntries(
	db: Transaction<DB>,
	userId: string,
	kind: RecordKind,
	recordId: string,
): Promise<AuthorizedEntry[]> {
	const nativeRows =
		kind === "deal"
			? await readNativeDealChanges(db, userId, recordId)
			: await readNativePartyChanges(db, userId, kind, recordId);
	const importedRows = await readImportedRecordChanges(
		db,
		userId,
		kind,
		recordId,
	);
	const baseUrl = recordUrl(kind, recordId);
	const entries: AuthorizedEntry[] = [];

	for (const row of nativeRows) {
		const change = buildNativeVisitChange(row, kind, recordId);
		if (!change) continue;
		entries.push({
			source_kind: "change",
			change_key: row.id,
			micros: row.micros,
			change,
		});
	}

	for (const row of importedRows) {
		const summary =
			IMPORTED_LABELS[`${row.table_name}.${row.field}`] ??
			`changed ${row.field}`;
		entries.push({
			source_kind: "imported",
			change_key: row.id,
			micros: row.micros,
			change: {
				change_id: `imported:${row.id}`,
				numeric_change_id: null,
				source_kind: "imported",
				table_name: row.table_name,
				action: "imported",
				field: row.field,
				fields: [row.field],
				summary,
				prior_known: false,
				prior_value: null,
				new_known: false,
				new_value: null,
				changed_at: row.changed_at,
				who: row.who,
				job: row.job,
				source: row.activity_id
					? {
							kind: row.activity_kind === "email" ? "email" : "activity",
							id: row.activity_id,
						}
					: null,
				open_url: baseUrl,
			},
		});
	}

	// Newest first; ties put native engine changes ahead of imported changes, then descending key.
	entries.sort((a, b) => {
		const diff = BigInt(b.micros) - BigInt(a.micros);
		if (diff !== 0n) return diff > 0n ? 1 : -1;
		if (a.source_kind !== b.source_kind)
			return a.source_kind === "change" ? -1 : 1;
		if (a.source_kind === "change") {
			const idDiff = BigInt(b.change_key) - BigInt(a.change_key);
			return idDiff > 0n ? 1 : idDiff < 0n ? -1 : 0;
		}
		return a.change_key < b.change_key
			? 1
			: a.change_key > b.change_key
				? -1
				: 0;
	});

	return entries;
}

function maxBigIntString(ids: readonly string[], fallback: string): string {
	let best = BigInt(fallback);
	for (const id of ids) {
		const value = BigInt(id);
		if (value > best) best = value;
	}
	return best.toString();
}

export async function readRecordSinceLastVisit(
	db: Transaction<DB>,
	userId: string,
	kind: RecordKind,
	recordId: string,
	options: { limit?: number } = {},
): Promise<RecordVisitSnapshot | Refusal> {
	if (!(await isAccountPartner(db, userId)))
		return new Refusal(403, "AUTHORIZATION_REFUSED");
	if (!(await recordExists(db, kind, recordId)))
		return new Refusal(404, "not_found");

	const limit = Math.min(
		Math.max(1, options.limit ?? DEFAULT_LIMIT),
		MAX_LIMIT,
	);
	const seenRow = await db
		.selectFrom("record_seen")
		.select([
			sql<string>`last_seen_change_id::text`.as("last_seen_change_id"),
			isoMillis(sql.ref("last_seen_at")).as("last_seen_at"),
			isoMillis(sql.ref("baseline_established_at")).as(
				"baseline_established_at",
			),
		])
		.where("user_id", "=", userId)
		.where("record_kind", "=", kind)
		.where("record_id", "=", recordId)
		.executeTakeFirst();

	const entries = await readAuthorizedEntries(db, userId, kind, recordId);

	if (!seenRow) {
		const nativeIds = entries
			.filter((entry) => entry.source_kind === "change")
			.map((entry) => entry.change_key)
			.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
		const importedIds = entries
			.filter((entry) => entry.source_kind === "imported")
			.map((entry) => entry.change_key)
			.sort();
		const snapshotChangeId = maxBigIntString(nativeIds, "0");
		const snapshotReceipt = encodeReceipt({
			v: 1,
			u: userId.toLowerCase(),
			k: kind,
			r: recordId.toLowerCase(),
			b: true,
			s: snapshotChangeId,
			c: nativeIds,
			i: importedIds,
		});
		return {
			record_kind: kind,
			record_id: recordId,
			baseline: true,
			last_seen_change_id: "0",
			last_seen_at: null,
			baseline_established_at: null,
			snapshot_change_id: snapshotChangeId,
			snapshot_receipt: snapshotReceipt,
			unseen_count: 0,
			has_more: false,
			changed_fields: [],
			changes: [],
		};
	}

	const seenChanges = await db
		.selectFrom("record_seen_change")
		.select(["change_source", "change_key"])
		.where("user_id", "=", userId)
		.where("record_kind", "=", kind)
		.where("record_id", "=", recordId)
		.execute();
	const seenSet = new Set(
		seenChanges.map((row) => `${row.change_source}:${row.change_key}`),
	);

	const unseenAll = entries.filter(
		(entry) => !seenSet.has(`${entry.source_kind}:${entry.change_key}`),
	);
	const visible = unseenAll.slice(0, limit);
	const nativeIds = visible
		.filter((entry) => entry.source_kind === "change")
		.map((entry) => entry.change_key)
		.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
	const importedIds = visible
		.filter((entry) => entry.source_kind === "imported")
		.map((entry) => entry.change_key)
		.sort();
	const snapshotChangeId =
		nativeIds.length > 0
			? maxBigIntString(nativeIds, "0")
			: seenRow.last_seen_change_id;
	const snapshotReceipt = encodeReceipt({
		v: 1,
		u: userId.toLowerCase(),
		k: kind,
		r: recordId.toLowerCase(),
		b: false,
		s: snapshotChangeId,
		c: nativeIds,
		i: importedIds,
	});
	const changedFields = [
		...new Set(visible.flatMap((entry) => entry.change.fields)),
	];

	return {
		record_kind: kind,
		record_id: recordId,
		baseline: false,
		last_seen_change_id: seenRow.last_seen_change_id,
		last_seen_at: seenRow.last_seen_at,
		baseline_established_at: seenRow.baseline_established_at,
		snapshot_change_id: snapshotChangeId,
		snapshot_receipt: snapshotReceipt,
		unseen_count: unseenAll.length,
		has_more: unseenAll.length > limit,
		changed_fields: changedFields,
		changes: visible.map((entry) => entry.change),
	};
}

export async function acknowledgeRecordVisit(
	db: Transaction<DB>,
	userId: string,
	kind: RecordKind,
	recordId: string,
	input: AcknowledgeVisitInput,
): Promise<AcknowledgeVisitResult> {
	if (!(await isAccountPartner(db, userId)))
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	if (!(await recordExists(db, kind, recordId)))
		throw new SaveRefusal(new Refusal(404, "not_found"));

	const hasReceipt = input.snapshot_receipt !== undefined;
	const hasChangeId = input.snapshot_change_id !== undefined;
	if (!hasReceipt && !hasChangeId) {
		throw new SaveRefusal(
			new Refusal(400, "missing_required", { fields: ["snapshot_receipt"] }),
		);
	}

	const entries = await readAuthorizedEntries(db, userId, kind, recordId);
	const authorizedNative = new Set(
		entries
			.filter((entry) => entry.source_kind === "change")
			.map((entry) => entry.change_key),
	);
	const authorizedImported = new Set(
		entries
			.filter((entry) => entry.source_kind === "imported")
			.map((entry) => entry.change_key),
	);
	const existing = await db
		.selectFrom("record_seen")
		.select(sql<string>`last_seen_change_id::text`.as("last_seen_change_id"))
		.where("user_id", "=", userId)
		.where("record_kind", "=", kind)
		.where("record_id", "=", recordId)
		.executeTakeFirst();

	let targetWatermark: string;
	let coverNative: string[];
	let coverImported: string[];

	if (hasReceipt) {
		const decoded =
			typeof input.snapshot_receipt === "string"
				? decodeReceipt(input.snapshot_receipt)
				: null;
		if (
			!decoded ||
			decoded.u !== userId.toLowerCase() ||
			decoded.k !== kind ||
			decoded.r !== recordId.toLowerCase()
		) {
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", {
					fields: ["snapshot_receipt"],
				}),
			);
		}
		if (hasChangeId) {
			const parsedId = parseSnapshotChangeId(input.snapshot_change_id);
			if (parsedId === null || parsedId !== decoded.s) {
				throw new SaveRefusal(
					new Refusal(400, "invalid_field_value", {
						fields: ["snapshot_change_id"],
					}),
				);
			}
		}
		const watermarkOk =
			decoded.s === "0" ||
			authorizedNative.has(decoded.s) ||
			(existing !== undefined &&
				BigInt(decoded.s) <= BigInt(existing.last_seen_change_id));
		if (
			!watermarkOk ||
			decoded.c.some((id) => !authorizedNative.has(id)) ||
			decoded.i.some((id) => !authorizedImported.has(id))
		) {
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", {
					fields: ["snapshot_receipt"],
				}),
			);
		}
		targetWatermark = decoded.s;
		coverNative = decoded.c;
		coverImported = decoded.i;
	} else {
		const parsedId = parseSnapshotChangeId(input.snapshot_change_id);
		if (parsedId === null) {
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", {
					fields: ["snapshot_change_id"],
				}),
			);
		}
		if (parsedId !== "0" && !authorizedNative.has(parsedId)) {
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", {
					fields: ["snapshot_change_id"],
				}),
			);
		}
		const bound = BigInt(parsedId);
		targetWatermark = parsedId;
		coverNative = [...authorizedNative].filter((id) => BigInt(id) <= bound);
		coverImported = existing ? [] : [...authorizedImported];
	}

	const {
		rows: [saved],
	} = await sql<{
		last_seen_change_id: string;
		last_seen_at: string;
		baseline_established_at: string;
		baseline_established: boolean;
	}>`
		insert into record_seen (
			user_id, record_kind, record_id, last_seen_change_id, last_seen_at, baseline_established_at
		)
		values (
			${userId}::uuid, ${kind}, ${recordId}::uuid, ${targetWatermark}::bigint, now(), now()
		)
		on conflict (user_id, record_kind, record_id) do update set
			last_seen_change_id = greatest(record_seen.last_seen_change_id, excluded.last_seen_change_id),
			last_seen_at = greatest(record_seen.last_seen_at, now())
		returning last_seen_change_id::text as last_seen_change_id,
			${isoMillis(sql.ref("last_seen_at"))} as last_seen_at,
			${isoMillis(sql.ref("baseline_established_at"))} as baseline_established_at,
			(xmax = 0) as baseline_established
	`.execute(db);
	if (!saved) throw new Error("Failed to persist record visit watermark");

	const pairs: ["change" | "imported", string][] = [
		...coverNative.map((key): ["change", string] => ["change", key]),
		...coverImported.map((key): ["imported", string] => ["imported", key]),
	].sort((a, b) =>
		a[0] !== b[0]
			? a[0] < b[0]
				? -1
				: 1
			: a[1] < b[1]
				? -1
				: a[1] > b[1]
					? 1
					: 0,
	);

	let acknowledgedCount = 0;
	if (pairs.length > 0) {
		const sources = pairs.map(([source]) => source);
		const keys = pairs.map(([, key]) => key);
		const inserted = await sql`
			insert into record_seen_change (user_id, record_kind, record_id, change_source, change_key)
			select ${userId}::uuid, ${kind}, ${recordId}::uuid, v.change_source, v.change_key
			from unnest(${sources}::text[], ${keys}::text[]) as v(change_source, change_key)
			on conflict (user_id, record_kind, record_id, change_source, change_key) do nothing
		`.execute(db);
		acknowledgedCount = Number(inserted.numAffectedRows ?? 0);
	}

	return {
		ok: true,
		record_kind: kind,
		record_id: recordId,
		baseline_established: saved.baseline_established,
		last_seen_change_id: saved.last_seen_change_id,
		last_seen_at: saved.last_seen_at,
		baseline_established_at: saved.baseline_established_at,
		acknowledged_count: acknowledgedCount,
	};
}

function parseLimit(raw: string | null): number | Refusal | undefined {
	if (raw === null) return undefined;
	if (!/^[1-9]\d{0,2}$/.test(raw))
		return new Refusal(400, "invalid_field_value", { fields: ["limit"] });
	const value = Number(raw);
	if (value < 1 || value > MAX_LIMIT)
		return new Refusal(400, "invalid_field_value", { fields: ["limit"] });
	return value;
}

const isReceiptString = (value: unknown): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= 262_144;

const isSnapshotChangeIdInput = (value: unknown): value is string | number =>
	parseSnapshotChangeId(value) !== null;

function parseAckBody(body: JsonObject) {
	const parsed = fit(
		body,
		{
			idempotency_key: isUuid,
			snapshot_receipt: optional(isReceiptString),
			snapshot_change_id: optional(isSnapshotChangeIdInput),
		},
		["idempotency_key"],
	);
	if (parsed instanceof Refusal) return parsed;
	if (
		parsed.snapshot_receipt === undefined &&
		parsed.snapshot_change_id === undefined
	) {
		return new Refusal(400, "missing_required", {
			fields: ["snapshot_receipt"],
		});
	}
	return parsed;
}

export const recordVisitReads = new Hono<DatabaseEnv>().get(
	"/records/:kind/:id/visits",
	async (c): Promise<Response> => {
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, ["limit"]);
		if (refused) return refuse(c, refused);
		const kind = c.req.param("kind");
		if (!isRecordKind(kind))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["kind"] }),
			);
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		const limit = parseLimit(params.get("limit"));
		if (limit instanceof Refusal) return refuse(c, limit);
		return answerNextRead(c, "read-changes", (db, userId) =>
			readRecordSinceLastVisit(
				db,
				userId,
				kind,
				id,
				limit !== undefined ? { limit } : undefined,
			),
		);
	},
);

export const recordVisitSaves = new Hono<NextSaveEnv>().post(
	"/records/:kind/:id/visits",
	async (c): Promise<Response> => {
		const kind = c.req.param("kind");
		if (!isRecordKind(kind))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["kind"] }),
			);
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"acknowledge-record-visit",
			parseAckBody,
			async (tx, request) => {
				const {
					rows: [actor],
				} = await sql<{
					id: string | null;
				}>`select ${ACTING_USER} as id`.execute(tx);
				if (!actor?.id)
					throw new SaveRefusal(new Refusal(422, "unauthenticated"));
				return acknowledgeRecordVisit(tx, actor.id, kind, id, {
					...(request.snapshot_receipt !== undefined && {
						snapshot_receipt: request.snapshot_receipt,
					}),
					...(request.snapshot_change_id !== undefined && {
						snapshot_change_id: request.snapshot_change_id,
					}),
				});
			},
			200,
			(request) => ({
				idempotency_key: request.idempotency_key,
				record_kind: kind,
				record_id: id,
				...(request.snapshot_receipt !== undefined && {
					snapshot_receipt: request.snapshot_receipt,
				}),
				...(request.snapshot_change_id !== undefined && {
					snapshot_change_id: request.snapshot_change_id,
				}),
			}),
			{ partnerReceipt: true },
		);
	},
);
