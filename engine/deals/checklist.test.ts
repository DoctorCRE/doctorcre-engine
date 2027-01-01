import assert from "node:assert/strict";
import { test } from "node:test";
import { checklistOf, SOURCES } from "./checklist.ts";

type Facts = Parameters<typeof checklistOf>[0];
type Request = Facts["requests"][number];

const facts = (changes: Partial<Facts> = {}): Facts => ({
	deal: {
		id: "example-deal",
		owner: "example-partner",
		type: "startup",
		invoiced_on: null,
	},
	lease: null,
	criticalDates: [],
	templateCurrent: true,
	commissions: [],
	requests: [],
	today: "2030-06-15",
	...changes,
});
const request = (row_key: string, due_on: string, filename?: string) => ({
	id: `request-${row_key}`,
	row_key,
	owner: "Example Owner",
	due_on,
	document_type: row_key,
	satisfied: false,
	receipts: [],
	status: filename ? "fulfilled" : "open",
	fulfilled_at: filename ? "2030-06-01T03:00:00.123Z" : null,
	fulfilled_on: filename ? "2030-05-31" : null,
	fulfilled_by: filename ? "example-actor" : null,
	evidence_attachment_id: filename ? "example-attachment" : null,
	evidence_filename: filename ?? null,
});
const itemIds = (checklist: ReturnType<typeof checklistOf>) =>
	Object.fromEntries(
		checklist.phases.map((p) => [p.id, p.items.map((i) => i.id)]),
	);

test("workflow checklist items show recorded results and all matching evidence", () => {
	const result = {
		result_summary: "Intake confirmed",
		result_detail: "Checked the intake with the practice.",
		result_by: "example-partner",
		result_at: "2030-06-10T15:00:00Z",
	};
	const sharedStep = {
		phase: "research",
		completion_mode: "evidence",
		track: "main",
		notes: null,
		skipped: false,
		skip_reason: null,
		finished_on: null,
		settled: false,
		skip_by: null,
		checked_by: null,
		legacy_attestation: false,
	} as const;
	const evidence = [
		{
			source_kind: "call_report",
			source_id: "example-call",
			occurred_on: "2030-06-10",
			detail: "Intake call recorded",
		},
		{
			source_kind: "call_report",
			source_id: "example-follow-up",
			occurred_on: null,
			detail: "Intake follow-up recorded",
		},
	] as const;
	const { phases } = checklistOf(
		facts({
			workflow: {
				id: "example-workflow",
				version: 1,
				state: "current",
				selector: "standard",
				deal_kind: "lease",
				forecast_kind: "lease",
				healthcare: true,
				steps: [
					{
						...sharedStep,
						todo_key: "requirements",
						position: 1,
						label: "Intake",
						...result,
					},
					{
						...sharedStep,
						todo_key: "representation",
						position: 2,
						label: "Agreement",
					},
				],
			},
			stepEvidence: [
				...evidence.map((row) => ({ todo_key: "requirements", ...row })),
				{ todo_key: "tour_notes", ...evidence[0] },
			],
		}),
	);
	const items = phases.find(({ id }) => id === "research")?.items;
	assert.partialDeepStrictEqual(items?.[0], {
		...result,
		evidence_ref: "Intake call recorded",
	});
	assert.deepEqual(items?.[0]?.evidence_items, evidence);
	assert.partialDeepStrictEqual(items?.[1], {
		result_summary: null,
		result_detail: null,
		result_by: null,
		result_at: null,
		evidence_items: [],
	});
});

test("the deal type picks the items each phase lists", () => {
	const checklist = checklistOf(facts());
	assert.deepEqual(
		checklist.phases.map((phase) => [phase.id, phase.label]),
		[
			["pending", "Prospective Client"],
			["research", "Research"],
			["site_selection", "Site Selection"],
			["negotiation", "Negotiating"],
			["legal", "Legal"],
			["due_diligence", "Due Diligence"],
			["closing", "Closing"],
			["closed", "Closed"],
		],
	);
	assert.deepEqual(itemIds(checklist), {
		pending: [],
		research: ["representation", "requirements"],
		site_selection: ["market_survey", "tour_notes"],
		negotiation: ["loi_submission", "loi_grid", "business_terms"],
		legal: ["contract_draft", "attorney_comments", "legal_review", "ti_scope"],
		due_diligence: [],
		closing: [
			"executed_lease",
			"commencement_letter",
			"executed_comp",
			"expiration_recorded",
			"move_in",
			"check_in_90_day",
		],
		closed: [
			"invoice_recorded",
			"commission_received",
			"testimonial_request",
			"referral_thank_you",
		],
	});
	const land = itemIds(
		checklistOf(facts({ deal: { ...facts().deal, type: "land" } })),
	);
	assert.deepEqual(land.legal?.slice(-3), [
		"commission_agreement",
		"feasibility",
		"entitlements",
	]);
	const unknown = checklistOf(
		facts({ deal: { ...facts().deal, type: "example-type" } }),
	);
	assert.equal(unknown.template_state, "deal_type_unknown");
	assert.equal(unknown.deal_type, null);
	assert.deepEqual(itemIds(unknown).research, [
		"representation",
		"requirements",
	]);
});

test("checklist milestones use plain labels", () => {
	const checklist = checklistOf(
		facts({
			criticalDates: [
				{
					id: "offer-expiration",
					kind: "loi_expiry",
					due_on: "2030-07-01",
					source: "Example offer",
					status: "open",
				},
			],
		}),
	);
	const items = checklist.phases.flatMap((phase) => phase.items);
	const labels = new Map(items.map(({ id, label }) => [id, label]));
	assert.equal(labels.get("executed_comp"), "Executed comp");
	assert.equal(
		labels.get("expiration_recorded"),
		"Lease expiration for renewal",
	);
	assert.equal(labels.get("invoice_recorded"), "Invoice");
	assert.equal(labels.get("commission_received"), "Commission received");
	assert.equal(labels.get("critical-date:offer-expiration"), "LOI expiry");
});

test("recorded facts complete items and requests set owner, date and status", () => {
	const requests: Request[] = [
		request("executed_lease", "2030-07-01"),
		request("loi_grid", "2030-06-10"),
		request("market_survey", "2030-06-15"),
		request("representation", "2030-05-01", "example-agreement.pdf"),
		request("requirements", "2030-06-10"),
		request("tour_notes", "2030-06-20"),
	];
	const deadline = {
		id: "example-date",
		kind: "due_diligence_end",
		due_on: "2030-06-01",
		source: "example-lease",
		status: "open",
	};
	const checklist = checklistOf(
		facts({
			deal: { ...facts().deal, invoiced_on: "2030-06-02" },
			lease: {
				status: "current",
				evidence_ref: "example-lease.pdf",
				executed_on: "2030-01-01",
				expiration_on: null,
				recorded_on: "2030-01-02",
			},
			commissions: [
				{ status: "received", received_on: "2030-06-03" },
				{ status: "received", received_on: "2030-06-04" },
			],
			criticalDates: [
				deadline,
				{ ...deadline, id: "unsourced", source: " " },
				{ ...deadline, id: "passed", status: "passed" },
			],
			requests,
		}),
	);
	const items = new Map(
		checklist.phases.flatMap((p) => p.items).map((i) => [i.id, i]),
	);
	const status = (id: string) => [
		items.get(id)?.status,
		items.get(id)?.evidence_ref,
	];
	assert.deepEqual(status("executed_lease"), ["complete", "example-lease.pdf"]);
	assert.deepEqual(status("expiration_recorded"), ["not_recorded", null]);
	assert.deepEqual(status("invoice_recorded"), [
		"complete",
		"Invoiced Jun 2, 2030",
	]);
	assert.deepEqual(status("commission_received"), [
		"complete",
		"2 commission payments received",
	]);
	assert.deepEqual(status("representation"), [
		"received",
		"example-agreement.pdf",
	]);
	assert.deepEqual(status("tour_notes"), ["upcoming", null]);
	assert.deepEqual(Object.keys(checklist), [
		"schema_version",
		"template_state",
		"deal_type",
		"sources",
		"observed_on",
		"phases",
		"due_items",
		"requests_state",
	]);
	assert.equal(
		JSON.stringify(items.get("executed_lease")),
		JSON.stringify({
			id: "executed_lease",
			label: "Executed lease / amendment",
			status: "complete",
			due_on: "2030-07-01",
			evidence_ref: "example-lease.pdf",
			finished_on: "2030-01-01",
			owner: "Example Owner",
			document_type: "executed_lease",
			source: SOURCES[0],
			request: requests[0],
		}),
	);
	assert.deepEqual(items.get("invoice_recorded")?.source, {
		request: "per-deal standard checklist",
		record_verb: "record-deal-invoice",
	});
	assert.deepEqual(
		checklist.phases.find((phase) => phase.id === "legal")?.items.at(-1),
		{
			id: "critical-date:example-date",
			label: "Due diligence end",
			status: "complete",
			due_on: "2030-06-01",
			evidence_ref: "example-lease",
			finished_on: "2030-06-01",
			owner: "example-partner",
			document_type: null,
			source: { record_verb: "add-critical-date" },
		},
	);
	assert.deepEqual(
		checklist.due_items.map((i) => [i.id, i.status]),
		[
			["loi_grid", "overdue"],
			["requirements", "overdue"],
			["market_survey", "due"],
		],
	);
});

test("a critical date completes on the day after it, while one due today is due work", () => {
	const date = (id: string, due_on: string) => ({
		id,
		kind: "option_notice",
		due_on,
		source: "example-lease",
		status: "open",
	});
	const checklist = checklistOf(
		facts({
			criticalDates: [
				date("yesterday", "2030-06-14"),
				date("today", "2030-06-15"),
				date("tomorrow", "2030-06-16"),
			],
		}),
	);
	assert.deepEqual(
		checklist.phases
			.flatMap((phase) => phase.items)
			.filter((item) => item.id.startsWith("critical-date:"))
			.map((item) => [item.id, item.status, item.finished_on]),
		[
			["critical-date:yesterday", "complete", "2030-06-14"],
			["critical-date:today", "due", null],
			["critical-date:tomorrow", "upcoming", null],
		],
	);
	assert.deepEqual(
		checklist.due_items
			.filter((item) => item.id.startsWith("critical-date:"))
			.map((item) => item.id),
		["critical-date:today"],
	);
});

test("a finished item carries the day its record holds, and nothing else does", () => {
	const finished = (changes: Partial<Facts>) =>
		Object.fromEntries(
			checklistOf(facts(changes))
				.phases.flatMap((p) => p.items)
				.flatMap((i) => (i.finished_on ? [[i.id, i.finished_on]] : [])),
		);
	assert.deepEqual(finished({}), {});
	assert.deepEqual(
		finished({
			deal: { ...facts().deal, invoiced_on: "2030-06-02" },
			lease: {
				status: "current",
				evidence_ref: "example-lease.pdf",
				executed_on: "2030-01-01",
				expiration_on: "2040-01-01",
				recorded_on: "2030-01-05",
			},
			commissions: [
				{ status: "received", received_on: "2030-06-04" },
				{ status: "received", received_on: "2030-06-03" },
			],
			requests: [request("representation", "2030-05-01", "example.pdf")],
		}),
		{
			representation: "2030-05-31",
			executed_lease: "2030-01-01",
			expiration_recorded: "2030-01-05",
			invoice_recorded: "2030-06-02",
			commission_received: "2030-06-04",
		},
	);
	assert.deepEqual(
		finished({
			commissions: [
				{ status: "received", received_on: "2030-06-04" },
				{ status: "unpaid", received_on: null },
			],
			requests: [request("requirements", "2030-06-01")],
		}),
		{},
	);
});
