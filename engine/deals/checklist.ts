import { type Kysely, sql } from "kysely";
import { isoMillis } from "../answer.ts";
import type { DB } from "../database.d.ts";
import { asText } from "../reader.ts";
import {
	type EvidenceRow,
	type SettledStep,
	settleSteps,
} from "./step-evidence.ts";

export type DealType = "lease" | "renewal" | "purchase" | "land";
type Status =
	| "not_recorded"
	| "complete"
	| "skipped"
	| "received"
	| "upcoming"
	| "due"
	| "overdue";

// The old read needs these doctrine versions to avoid showing a stale template.
export const SOURCES = [
	{
		document: "deal-room-kit",
		section_id: "5f8a3cbd-fe89-4557-b3f4-5b0bbc53276c",
		version: 1,
		content_hash:
			"fe11a8c2bf371dcab98a0fba969594df46ee64c6a8be047dba9b6befc3dc6424",
	},
	{
		document: "deal-room-kit",
		section_id: "7e263aa0-9823-477b-86e3-bd8cf0c32003",
		version: 1,
		content_hash:
			"6d1a03dacdff6d1ae8b5b0ca333f4fd98bcb0f380fa57f99ccaff8cff4a8d14e",
	},
	{
		document: "diligence-and-valuation",
		section_id: "6c8354dd-576c-4dfe-8a56-791215172cd4",
		version: 1,
		content_hash:
			"656f92cd4c998a1296657d039e471f4811ba135c95b5e2fe22e180b757306f34",
	},
	{
		document: "diligence-and-valuation",
		section_id: "13b3a132-36df-433e-b23e-4231ff35c753",
		version: 1,
		content_hash:
			"2fbd0c3894eee7c0c32b39d4ff1f4294df0f84fdc62a5b26c991959319155f2a",
	},
	{
		document: "diligence-and-valuation",
		section_id: "20689402-d87e-4bb6-a048-4cfc03cf2c70",
		version: 1,
		content_hash:
			"86db20b306896890d675190438c6d6a038992a888843645eb349c6f373d78ca3",
	},
] as const;

const [KIT, KIT_TOURS, DILIGENCE, LAND, SELLER] = SOURCES;
const ANY = null;
const LEASED: DealType[] = ["lease", "renewal"];
const OWNED: DealType[] = ["purchase", "land"];
type Source = (typeof SOURCES)[number];
type RecordSource = { request?: string; record_verb: string };
const recordedBy = (record_verb: string): RecordSource => ({
	request: "per-deal standard checklist",
	record_verb,
});
type Row = [
	id: string,
	label: string,
	types: DealType[] | null,
	source: Source | RecordSource,
	mode?: "partner_checked",
];
// Prospective Client and Due Diligence stay empty until the workflow table. Diligence items stay on Legal.
const PHASES: { id: string; label: string; rows: Row[] }[] = [
	{ id: "pending", label: "Prospective Client", rows: [] },
	{
		id: "research",
		label: "Research",
		rows: [
			["representation", "Signed representation agreement", ANY, KIT],
			["requirements", "Completed intake and requirements", ANY, KIT],
			[
				"current_lease_abstraction",
				"Current lease abstraction",
				["renewal"],
				KIT,
			],
			["purchase_lease_analysis", "Purchase versus lease analysis", OWNED, KIT],
			["financing_prework", "Lender and financing pre-work", OWNED, KIT],
		],
	},
	{
		id: "site_selection",
		label: "Site Selection",
		rows: [
			["market_survey", "Market survey and alternatives", ANY, KIT],
			["tour_notes", "Tours and tour notes", ["lease", ...OWNED], KIT_TOURS],
			[
				"renewal_analysis",
				"Renewal versus relocation analysis",
				["renewal"],
				KIT,
			],
		],
	},
	{
		id: "negotiation",
		label: "Negotiating",
		rows: [
			["loi_submission", "RFP / LOI versions and submission", ANY, KIT_TOURS],
			["loi_grid", "Live terms comparison and counters", ANY, KIT],
			["business_terms", "Agreed business terms", ANY, KIT],
		],
	},
	{
		id: "legal",
		label: "Legal",
		rows: [
			["contract_draft", "Lease / PSA draft to attorney", ANY, KIT],
			["attorney_comments", "Attorney review and comments", ANY, KIT_TOURS],
			["legal_review", "Healthcare lease review", LEASED, KIT],
			["ti_scope", "TI scope and bids versus allowance", LEASED, KIT_TOURS],
			["earnest_money", "Earnest money / escrow", OWNED, DILIGENCE],
			["title_commitment", "Title commitment and review", OWNED, DILIGENCE],
			["inspections", "Client inspections and objections", OWNED, DILIGENCE],
			["survey", "ALTA survey", OWNED, DILIGENCE],
			[
				"environmental",
				"Environmental review and Phase I / II as needed",
				OWNED,
				DILIGENCE,
			],
			[
				"insurance_restrictions",
				"Insurance, restrictions and seller documents",
				OWNED,
				DILIGENCE,
			],
			["appraisal", "Appraisal", OWNED, DILIGENCE],
			["financing_commitment", "Financing commitment", OWNED, DILIGENCE],
			[
				"critical_dates_document",
				"Attorney critical dates document",
				OWNED,
				DILIGENCE,
			],
			["commission_agreement", "Seller commission agreement", OWNED, SELLER],
			["feasibility", "Soil and site feasibility", ["land"], LAND],
			["entitlements", "Plans, utilities and city approvals", ["land"], LAND],
		],
	},
	{ id: "due_diligence", label: "Due Diligence", rows: [] },
	{
		id: "closing",
		label: "Closing",
		rows: [
			["executed_lease", "Executed lease / amendment", LEASED, KIT],
			["purchase_close", "Purchase closing and executed documents", OWNED, KIT],
			[
				"commencement_letter",
				"Commencement letter and possession dates",
				LEASED,
				KIT_TOURS,
			],
			["executed_comp", "Executed comp", ANY, KIT],
			["expiration_recorded", "Lease expiration for renewal", LEASED, KIT],
			["entity_structure", "Entity / lease-back structure for CPA", OWNED, KIT],
			["move_in", "Move-in", ["lease"], KIT],
			["check_in_90_day", "90-day check-in", ["lease"], KIT],
		],
	},
	{
		id: "closed",
		label: "Closed",
		rows: [
			["invoice_recorded", "Invoice", ANY, recordedBy("record-deal-invoice")],
			[
				"commission_received",
				"Commission received",
				ANY,
				recordedBy("record-commission-receipt"),
			],
			[
				"testimonial_request",
				"Ask client for testimonial",
				ANY,
				KIT,
				"partner_checked",
			],
			[
				"referral_thank_you",
				"Thank referral source",
				ANY,
				KIT,
				"partner_checked",
			],
		],
	},
];
// A deal type's to-dos in workflow order, with the checklist phase each sits under.
export const todosOf = (type: DealType) =>
	PHASES.flatMap(({ id: phase, rows }) =>
		rows
			.filter(([, , types]) => !types || types.includes(type))
			.map(([todo, label]) => ({ todo, phase, label })),
	);
// Items the partners record as facts, not documents a client sends.
const NOT_DOCUMENTS = new Set([
	"executed_comp",
	"expiration_recorded",
	"move_in",
	"check_in_90_day",
	"invoice_recorded",
	"commission_received",
	"testimonial_request",
	"referral_thank_you",
]);

type Request = Awaited<ReturnType<typeof requestsOf>>[number];
type WorkflowStep = {
	todo_key: string;
	phase: string;
	position: number;
	label: string;
	completion_mode: "evidence" | "partner_checked" | "timing_only";
	track: "main" | "alongside" | "conditional" | "after_close";
	notes: string | null;
	skipped: boolean;
	skip_reason: string | null;
	result_summary?: string | null;
	result_detail?: string | null;
	result_by?: string | null;
	result_at?: string | null;
	finished_on: string | null;
	settled: boolean;
	skip_by: string | null;
	checked_by: string | null;
	legacy_attestation: boolean;
};

export type WorkflowPlan = {
	id: string;
	selector: "standard" | "renewal" | "fallback";
	deal_kind: "lease" | "purchase" | "other";
	forecast_kind: "lease" | "purchase" | "other" | "renewal";
} & (
	| { state: "current"; version: number; steps: WorkflowStep[] }
	| { state: "approval_pending" | "unavailable"; version: null; steps: [] }
);

type Item = {
	completion_mode?: WorkflowStep["completion_mode"];
	id: string;
	label: string;
	status: Status;
	due_on: string | null;
	evidence_ref: string | null;
	evidence_items?: Omit<EvidenceRow, "todo_key">[];
	finished_on: string | null;
	owner: string | null;
	document_type: string | null;
	source: Source | RecordSource;
	request?: Request;
	position?: number;
	notes?: string | null;
	skip_reason?: string | null;
	settled?: boolean;
	settlement?: SettledStep;
	track?: WorkflowStep["track"];
} & Pick<
	WorkflowStep,
	"result_summary" | "result_detail" | "result_by" | "result_at"
>;
type Deal = {
	id: string;
	owner: string | null;
	type: string | null;
	invoiced_on: string | null;
};
type Facts = {
	deal: Deal;
	lease?: {
		status: string | null;
		evidence_ref: string | null;
		executed_on: string | null;
		expiration_on: string | null;
		recorded_on: string | null;
	} | null;
	criticalDates: {
		id: string | null;
		kind: string | null;
		due_on: string | null;
		source: string | null;
		status: string | null;
	}[];
	templateCurrent: boolean;
	workflow?: WorkflowPlan | null;
	commissions?: {
		status: string;
		received_on: string | null;
	}[];
	stepEvidence?: EvidenceRow[];
	requests: Request[];
	today: string;
};

// PostgreSQL prints every finite AD date this way; infinity and BC do not count.
const isDate = (value: string | null): value is string =>
	value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value);

const dueStatus = (due_on: string, today: string): Status =>
	due_on < today ? "overdue" : due_on === today ? "due" : "upcoming";

const DEAL_TYPES = new Map<string | null, DealType>([
	["startup", "lease"],
	["relocation", "lease"],
	["expansion", "lease"],
	["additional_office", "lease"],
	["lease", "lease"],
	["renewal", "renewal"],
	["purchase", "purchase"],
	["land", "land"],
]);
export const dealTypeOf = (type: string | null) => DEAL_TYPES.get(type) ?? null;

const invoiceDate = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "UTC",
});

type Evidence = { evidence_ref: string; finished_on: string | null };

// The old-schema read supplies facts directly, before this view existed.
function legacyProofRows({
	deal,
	lease,
	commissions = [],
}: Facts): EvidenceRow[] {
	const rows: EvidenceRow[] = [];
	const add = (
		todo_key: string,
		source_kind: string,
		occurred_on: string | null,
		detail: string,
	) =>
		rows.push({
			todo_key,
			source_kind,
			source_id: deal.id,
			occurred_on,
			detail,
		});
	if (lease?.status === "current" && lease.evidence_ref) {
		if (isDate(lease.executed_on))
			add(
				"executed_lease",
				"current_lease",
				lease.executed_on,
				lease.evidence_ref,
			);
		if (isDate(lease.expiration_on))
			add(
				"expiration_recorded",
				"current_lease",
				lease.recorded_on,
				lease.evidence_ref,
			);
	}
	if (isDate(deal.invoiced_on))
		add(
			"invoice_recorded",
			"deal_invoice",
			deal.invoiced_on,
			"Invoice recorded",
		);
	const received = commissions.map((c) => c.received_on);
	if (
		commissions.length > 0 &&
		commissions.every((c) => c.status === "received") &&
		received.every(isDate)
	)
		add(
			"commission_received",
			"commission_payment",
			received.toSorted().at(-1) ?? null,
			commissions.length === 1
				? "Commission payment received"
				: `${commissions.length} commission payments received`,
		);
	return rows;
}

function withRequest(
	item: Item,
	evidence: Evidence | undefined,
	request: Request | undefined,
	today: string,
): Item {
	const complete = evidence && { status: "complete" as const, ...evidence };
	if (!request || item.status === "skipped") return { ...item, ...complete };
	const progress =
		complete ||
		(request.status === "fulfilled"
			? {
					status: "received" as const,
					evidence_ref: request.evidence_filename || "Received document",
					finished_on: request.fulfilled_on,
				}
			: { status: dueStatus(request.due_on, today) });
	return {
		...item,
		...progress,
		owner: request.owner,
		due_on: request.due_on,
		request,
	};
}

function checklistProof(
	settlement: SettledStep | undefined,
	progress: WorkflowStep | null,
	evidence: EvidenceRow[] | undefined,
): Evidence | undefined {
	switch (settlement?.state) {
		case "mail_reported":
			return {
				evidence_ref: "Reported by email",
				finished_on: progress?.finished_on ?? null,
			};
		case "partner_checked":
			return {
				evidence_ref: progress?.legacy_attestation
					? "Legacy attestation"
					: "Partner checked",
				finished_on: progress?.finished_on ?? null,
			};
		case "proved_on_day":
		case "proved_day_unknown": {
			const { source } = settlement;
			const detail = evidence?.find(
				(row) =>
					row.source_id === source.source_id &&
					row.source_kind === source.source_kind,
			)?.detail;
			return {
				evidence_ref:
					source.source_kind === "deal_invoice" && isDate(source.occurred_on)
						? `Invoiced ${invoiceDate.format(new Date(source.occurred_on))}`
						: (detail ?? source.source_id),
				finished_on: source.occurred_on,
			};
		}
	}
}

export function criticalDateLabel(kind: string | null) {
	if (kind === "loi_expiry") return "LOI expiry";
	const words = (kind ?? "").replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

// A critical date is a calendar date, not a task: it completes on the day it passes.
function criticalDateItems({ deal, criticalDates, today }: Facts): Item[] {
	return criticalDates.flatMap((date) =>
		date.status === "open" && date.source?.trim() && isDate(date.due_on)
			? [
					{
						id: `critical-date:${date.id}`,
						label: criticalDateLabel(date.kind),
						...(date.due_on < today
							? { status: "complete", finished_on: date.due_on }
							: { status: dueStatus(date.due_on, today), finished_on: null }),
						due_on: date.due_on,
						evidence_ref: date.source,
						owner: deal.owner || null,
						document_type: null,
						source: { record_verb: "add-critical-date" },
					},
				]
			: [],
	);
}

export function checklistOf(facts: Facts) {
	const { templateCurrent, workflow } = facts;
	const current = workflow?.state === "current" ? workflow : null;
	const type = current
		? current.selector === "fallback"
			? null
			: current.selector === "renewal"
				? "renewal"
				: dealTypeOf(current.deal_kind)
		: dealTypeOf(facts.deal.type);
	const head = {
		schema_version: "deal-checklist.v1",
		template_state: !templateCurrent
			? "source_changed"
			: workflow?.state === "unavailable" ||
					(workflow?.state === "approval_pending" && type !== null)
				? workflow.state
				: type
					? "current"
					: "deal_type_unknown",
		deal_type: type,
		sources: current ? [] : SOURCES,
		observed_on: facts.today,
		...(workflow && {
			workflow: {
				id: workflow.id,
				version: workflow.version,
				selector: workflow.selector,
				state: workflow.state,
			},
		}),
	};
	const evidence = facts.stepEvidence ?? legacyProofRows(facts);
	const evidenceByKey = Map.groupBy(evidence, (row) => row.todo_key);
	const requests = new Map(facts.requests.map((r) => [r.row_key, r]));
	const placed = (
		templateCurrent && workflow?.state !== "unavailable" ? PHASES : []
	).map(({ id, label, rows }) => {
		const steps: (
			| WorkflowStep
			| (Pick<
					WorkflowStep,
					"todo_key" | "label" | "phase" | "track" | "completion_mode"
			  > & { position?: never })
		)[] = current
			? current.steps.filter((step) => step.phase === id)
			: rows.flatMap(([todo_key, label, types, , mode]) =>
					!types || (type && types.includes(type))
						? [
								{
									todo_key,
									label,
									phase: id,
									track: "main",
									completion_mode: mode ?? "evidence",
								},
							]
						: [],
				);
		return { id, label, rows, steps };
	});
	const settlements = new Map(
		settleSteps({
			today: facts.today,
			steps: placed.flatMap(({ steps }) => steps),
			evidence,
			progress:
				current?.steps.map((step) => ({
					todo_key: step.todo_key,
					completed_on: step.finished_on,
					skipped: step.skipped,
					skip_reason: step.skip_reason,
					by: step.skipped ? step.skip_by : step.checked_by,
				})) ?? [],
		}).map((row) => [row.todo_key, row]),
	);
	const phases = placed.map(({ id, label, rows, steps }) => {
		const sources = new Map(rows.map(([key, , , source]) => [key, source]));
		const items = steps.map((step) => {
			const { todo_key: key, label } = step;
			const settlement = settlements.get(key);
			const progress = step.position === undefined ? null : step;
			const stepEvidence = evidenceByKey.get(key);
			const finished = checklistProof(settlement, progress, stepEvidence);
			const item = withRequest(
				{
					id: key,
					label,
					status:
						settlement?.state === "partner_skipped"
							? "skipped"
							: "not_recorded",
					due_on: null,
					evidence_ref: null,
					finished_on: null,
					owner: facts.deal.owner || null,
					document_type:
						sources.has(key) && !NOT_DOCUMENTS.has(key) ? key : null,
					source: sources.get(key) ?? recordedBy("complete-deal-todo"),
					...(step.completion_mode === "partner_checked" && {
						completion_mode: step.completion_mode,
					}),
					...(facts.stepEvidence && settlement && { settlement }),
					...(facts.stepEvidence && {
						evidence_items:
							stepEvidence?.map(({ todo_key: _key, ...record }) => record) ??
							[],
					}),
				},
				finished,
				requests.get(key),
				facts.today,
			);
			return progress
				? {
						...item,
						position: progress.position,
						track: progress.track,
						completion_mode: progress.completion_mode,
						notes: progress.notes,
						skip_reason: progress.skip_reason,
						result_summary: progress.result_summary ?? null,
						result_detail: progress.result_detail ?? null,
						result_by: progress.result_by ?? null,
						result_at: progress.result_at ?? null,
						settled: progress.settled,
					}
				: item;
		});
		if (id === "legal") items.push(...criticalDateItems(facts));
		return { id, label, items };
	});
	const due_items = phases
		.flatMap((phase) => phase.items)
		.filter((item) => item.status === "due" || item.status === "overdue")
		.sort(
			(a, b) =>
				(a.due_on ?? "").localeCompare(b.due_on ?? "") ||
				a.id.localeCompare(b.id),
		);
	return { ...head, phases, due_items, requests_state: "current" };
}

const FINISHED_CHECKLIST: ReadonlySet<Status> = new Set([
	"complete",
	"received",
]);

export const checklistType = (deal: {
	reason: string | null;
	type: string | null;
	kind: string | null;
	renewal_lease_unrecorded: boolean;
}) =>
	deal.renewal_lease_unrecorded
		? deal.kind
		: deal.reason === "renewal"
			? deal.reason
			: deal.type;

export function nextChecklistStep(
	phases: {
		id: string;
		label: string;
		items: { id: string; label: string; status: Status; settled?: boolean }[];
	}[],
	phaseId: string | null,
	isSettled: (item: { id: string; label: string }) => boolean = () => false,
) {
	const phase = phases.find((item) => item.id === phaseId);
	const next = phase?.items.find(
		(item) =>
			!item.id.startsWith("critical-date:") &&
			!FINISHED_CHECKLIST.has(item.status) &&
			item.status !== "skipped" &&
			!item.settled &&
			!isSettled(item),
	);
	return next && phase
		? { todo: next.id, label: next.label, phaseLabel: phase.label }
		: null;
}

const requestsOf = (db: Kysely<DB>, deal: string) =>
	db
		.selectFrom("v_requirement_request")
		.select((eb) => [
			"id",
			"row_key",
			"owner",
			asText(eb.ref("due_on")).as("due_on"),
			"document_type",
			"satisfied",
			"receipts",
			"status",
			isoMillis(sql.ref("fulfilled_at"))
				.$castTo<string | null>()
				.as("fulfilled_at"),
			asText(sql`(fulfilled_at at time zone 'America/Chicago')::date`).as(
				"fulfilled_on",
			),
			"fulfilled_by",
			"evidence_attachment_id",
			"evidence_filename",
		])
		// The table admits a single tenant, so no tenant filter is needed.
		.where("deal_id", "=", deal)
		.orderBy("row_key")
		.$narrowType<{ row_key: string; owner: string; due_on: string }>()
		.execute();

export async function readChecklist(
	db: Kysely<DB>,
	deal: Deal,
	lease: NonNullable<Facts["lease"]> | null,
	criticalDates: Facts["criticalDates"],
) {
	const sections = await db
		.selectFrom("doctrine_section")
		.select(["id", "status", "body_hash"])
		.where(
			"id",
			"in",
			SOURCES.map((s) => s.section_id),
		)
		.execute();
	const templateCurrent = SOURCES.every(({ section_id, content_hash }) =>
		sections.some(
			(s) =>
				s.id === section_id &&
				s.status === "active" &&
				s.body_hash === content_hash,
		),
	);
	const commissions = await db
		.selectFrom("commission")
		.select((eb) => ["status", asText(eb.ref("received_on")).as("received_on")])
		.where("deal_id", "=", deal.id)
		.execute();
	const requests = await requestsOf(db, deal.id);
	const { today } = await db
		.selectNoFrom(asText(sql`carr_business_date()`).as("today"))
		.$narrowType<{ today: string }>()
		.executeTakeFirstOrThrow();
	return checklistOf({
		deal,
		lease,
		criticalDates,
		templateCurrent,
		commissions,
		requests,
		today,
	});
}
