import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import fixture from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { copyTest } from "../test-copy.ts";
import { type EvidenceRow, settleSteps } from "./step-evidence.ts";

test("Cedar replay settles partner choices, proof and conflict in workflow order", () => {
	const input = {
		today: "2026-12-04",
		steps: [
			{
				todo_key: "intro_call",
				phase: "pending",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "plan_tour_route",
				phase: "site_selection",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "loi_submission",
				phase: "negotiation",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "executed_lease",
				phase: "legal",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "send_benefit_summary",
				phase: "closing",
				track: "alongside",
				completion_mode: "partner_checked",
			},
			{
				todo_key: "invoice_recorded",
				phase: "closed",
				track: "main",
				completion_mode: "evidence",
			},
		],
		progress: [
			{
				todo_key: "plan_tour_route",
				completed_on: null,
				skip_reason: "Client toured on their own",
				by: "dell",
			},
			{
				todo_key: "send_benefit_summary",
				completed_on: "2026-11-20",
				skip_reason: null,
				by: "joe",
			},
		],
		evidence: [
			{
				todo_key: "intro_call",
				source_kind: "calendar_invitation",
				source_id: "synthetic-invite-1",
				occurred_on: "2026-08-03",
				detail: "Invitation not confirmed as held",
			},
			{
				todo_key: "plan_tour_route",
				source_kind: "tour_plan",
				source_id: "00000000-0000-4000-8000-0000000000t1",
				occurred_on: "2026-09-10",
				detail: "Three ordered stops",
			},
			{
				todo_key: "loi_submission",
				source_kind: "note",
				source_id: "00000000-0000-4000-8000-0000000000o1",
				occurred_on: null,
				detail: "No offer filed",
			},
			{
				todo_key: "executed_lease",
				source_kind: "current_lease",
				source_id: "00000000-0000-4000-8000-0000000000l1",
				occurred_on: "2026-10-15",
				detail: "Example Executed Lease.pdf",
			},
			{
				todo_key: "invoice_recorded",
				source_kind: "deal_invoice",
				source_id: "imported:00000000-0000-4000-8000-0000000000c1",
				occurred_on: "2026-11-02",
				detail: "Imported invoice date",
			},
			{
				todo_key: "invoice_recorded",
				source_kind: "deal_invoice",
				source_id: "00000000-0000-4000-8000-0000000000p1",
				occurred_on: "2026-11-09",
				detail: "Installment invoice",
			},
		],
	};
	const snapshot = structuredClone(input);
	assert.deepEqual(settleSteps(input), [
		{ todo_key: "intro_call", state: "open" },
		{
			todo_key: "plan_tour_route",
			state: "partner_skipped",
			by: "dell",
			skip_reason: "Client toured on their own",
		},
		{ todo_key: "loi_submission", state: "open" },
		{
			todo_key: "executed_lease",
			state: "proved_on_day",
			source: {
				source_kind: "current_lease",
				source_id: "00000000-0000-4000-8000-0000000000l1",
				occurred_on: "2026-10-15",
			},
			corroborating: [],
		},
		{ todo_key: "send_benefit_summary", state: "partner_checked", by: "joe" },
		{
			todo_key: "invoice_recorded",
			state: "conflict",
			sources: [
				{
					source_kind: "deal_invoice",
					source_id: "imported:00000000-0000-4000-8000-0000000000c1",
					occurred_on: "2026-11-02",
				},
				{
					source_kind: "deal_invoice",
					source_id: "00000000-0000-4000-8000-0000000000p1",
					occurred_on: "2026-11-09",
				},
			],
		},
	]);
	assert.deepEqual(input, snapshot);
});

test("a skip outranks a check, and reopening reveals corroborated proof", () => {
	const todo_key = "executed_lease";
	const steps = [
		{ todo_key, phase: "legal", track: "main", completion_mode: "evidence" },
	];
	const source = {
		source_kind: "current_lease",
		source_id: "first",
		occurred_on: "2026-10-15",
	};
	const corroborating = { ...source, source_id: "second" };
	const evidence = [
		{ todo_key, ...corroborating, detail: "Example corroboration" },
		{ todo_key, ...source, detail: "Example lease" },
	];
	const check: {
		todo_key: string;
		completed_on: string | null;
		by: string;
		skip_reason: string | null;
	} = { todo_key, completed_on: "2026-10-16", by: "joe", skip_reason: null };
	const settle = (progress: (typeof check)[] = []) =>
		settleSteps({ today: fixture.today, steps, evidence, progress });
	assert.deepEqual(settle([{ ...check, skip_reason: "Example waiver" }]), [
		{
			todo_key,
			state: "partner_skipped",
			by: "joe",
			skip_reason: "Example waiver",
		},
	]);
	assert.deepEqual(settle([check]), [
		{ todo_key, state: "partner_checked", by: "joe" },
	]);
	assert.deepEqual(settle([{ ...check, completed_on: null }]), [
		{
			todo_key,
			state: "proved_on_day",
			source,
			corroborating: [corroborating],
		},
	]);
});

test("undated confirmed proof is distinct from unrelated evidence and open work", () => {
	const source = {
		source_kind: "introduction",
		source_id: "example-introduction",
		occurred_on: null,
	};
	assert.deepEqual(
		settleSteps({
			today: fixture.today,
			steps: ["introduce_lenders", "business_terms", "intro_call"].map(
				(todo_key) => ({
					todo_key,
					phase: "research",
					track: "main",
					completion_mode: "evidence",
				}),
			),
			evidence: [
				{
					todo_key: "introduce_lenders",
					...source,
					detail: "Confirmed introduction",
				},
				{
					todo_key: "business_terms",
					source_kind: "note",
					source_id: "example-note",
					occurred_on: fixture.today,
					detail: "Example note",
				},
				{
					todo_key: "intro_call",
					source_kind: "portal",
					source_id: "example-portal",
					occurred_on: fixture.today,
					detail: "Inactive portal",
				},
			],
			progress: [],
		}),
		[
			{
				todo_key: "introduce_lenders",
				state: "proved_day_unknown",
				source,
				corroborating: [],
			},
			{ todo_key: "business_terms", state: "open" },
			{ todo_key: "intro_call", state: "open" },
		],
	);
});

for (const { todo_key, source_kind } of [
	{ todo_key: "plan_tour_route", source_kind: "tour_plan" },
	{ todo_key: "tour_notes", source_kind: "tour_activity" },
]) {
	test(`${todo_key} is proved on the latest of two tour dates`, () => {
		const earlier = {
			source_kind,
			source_id: "earlier-tour",
			occurred_on: "2026-11-02",
		};
		const latest = {
			source_kind,
			source_id: "later-tour",
			occurred_on: "2026-11-09",
		};
		for (const sources of [
			[earlier, latest],
			[latest, earlier],
		]) {
			assert.deepEqual(
				settleSteps({
					today: "2026-12-04",
					steps: [
						{
							todo_key,
							phase: "site_selection",
							track: "main",
							completion_mode: "evidence",
						},
					],
					evidence: sources.map((source) => ({
						...source,
						todo_key,
						detail: "Example tour",
					})),
					progress: [],
				}),
				[
					{
						todo_key,
						state: "proved_on_day",
						source: latest,
						corroborating: [earlier],
					},
				],
			);
		}
	});
}

test("different execution dates for a lease remain in conflict", () => {
	const todo_key = "executed_lease";
	const sources = [
		{
			source_kind: "current_lease",
			source_id: "first",
			occurred_on: "2026-11-02",
		},
		{
			source_kind: "current_lease",
			source_id: "second",
			occurred_on: "2026-11-09",
		},
	];
	assert.deepEqual(
		settleSteps({
			today: "2026-12-04",
			steps: [
				{
					todo_key,
					phase: "legal",
					track: "main",
					completion_mode: "evidence",
				},
			],
			evidence: sources.map((source) => ({
				...source,
				todo_key,
				detail: "Example lease",
			})),
			progress: [],
		}),
		[{ todo_key, state: "conflict", sources }],
	);
});

test("separate installment dates prove invoicing at the first date", () => {
	const todo_key = "invoice_recorded";
	const first = {
		source_kind: "deal_invoice",
		source_id: "installment-1",
		occurred_on: "2026-11-02",
	};
	const second = {
		source_kind: "deal_invoice",
		source_id: "installment-2",
		occurred_on: "2026-11-09",
	};
	assert.deepEqual(
		settleSteps({
			today: fixture.today,
			steps: [
				{
					todo_key,
					phase: "closed",
					track: "main",
					completion_mode: "evidence",
				},
			],
			evidence: [second, first].map((row) => ({
				...row,
				todo_key,
				detail: "Installment invoice",
			})),
			progress: [],
		}),
		[
			{
				todo_key,
				state: "proved_on_day",
				source: first,
				corroborating: [second],
			},
		],
	);
});

test("an imported invoice conflicts with later installments only while unlinked", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const linkedDeal = randomUUID();
	const unlinkedDeal = randomUUID();
	const firstPayment = randomUUID();
	const laterPayment = randomUUID();
	const unmatchedPayment = randomUUID();
	const firstDay = "2026-11-02";
	const laterDay = "2026-11-09";
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Broker');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		insert into deal (id, name, owner_user_id) values
			('${linkedDeal}', 'Example linked invoice', '${owner}'),
			('${unlinkedDeal}', 'Example unlinked invoice', '${owner}');
		insert into commission (deal_id) values ('${linkedDeal}'), ('${unlinkedDeal}');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values
			('${linkedDeal}', '${firstDay}'), ('${unlinkedDeal}', '${firstDay}');
		insert into commission_payment (id, deal_id, amount, invoiced_on) values
			('${firstPayment}', '${linkedDeal}', 500, '${firstDay}');
		insert into commission_payment (id, deal_id, amount, invoiced_on) values
			('${laterPayment}', '${linkedDeal}', 500, '${laterDay}'),
			('${unmatchedPayment}', '${unlinkedDeal}', 500, '${laterDay}');
		commit;`);

	const todo_key = "invoice_recorded";
	const settle = async (deal: string) => {
		const { rows: evidence } = await db.query<EvidenceRow>(
			`select todo_key, source_kind, source_id, occurred_on::text, detail
			from deal_step_evidence($1) where todo_key = 'invoice_recorded'`,
			[deal],
		);
		return settleSteps({
			today: fixture.today,
			steps: [
				{
					todo_key,
					phase: "closed",
					track: "main",
					completion_mode: "evidence",
				},
			],
			evidence,
			progress: [],
		});
	};
	const source = (source_id: string, occurred_on: string) => ({
		source_kind: "deal_invoice",
		source_id,
		occurred_on,
	});
	assert.deepEqual(await settle(unlinkedDeal), [
		{
			todo_key,
			state: "conflict",
			sources: [
				source(`imported:${unlinkedDeal}`, firstDay),
				source(unmatchedPayment, laterDay),
			],
		},
	]);
	assert.deepEqual(await settle(linkedDeal), [
		{
			todo_key,
			state: "proved_on_day",
			source: source(firstPayment, firstDay),
			corroborating: [source(laterPayment, laterDay)],
		},
	]);
});

test("the Wave 2 Cedar call proves requirements and Birch has no proof", () => {
	const { today, call_steps: steps, cedar_call_evidence: evidence } = fixture;
	const progress = [] as const;
	assert.deepEqual(settleSteps({ today, steps, evidence, progress }), [
		{
			todo_key: "requirements",
			state: "proved_on_day",
			source: {
				source_kind: "call_report",
				source_id: "00000000-0000-4000-8000-0000000000a9",
				occurred_on: "2026-11-18",
			},
			corroborating: [],
		},
		{ todo_key: "market_survey", state: "open" },
	]);
	for (const unproved of [
		[],
		evidence.map((row) => ({ ...row, todo_key: "market_survey" })),
	]) {
		assert.deepEqual(
			settleSteps({ today, steps, evidence: unproved, progress }),
			[
				{ todo_key: "requirements", state: "open" },
				{ todo_key: "market_survey", state: "open" },
			],
		);
	}
});

test("doc_work completions settle as mail_reported and keep structured conflicts visible", () => {
	const steps = [
		{
			todo_key: "market_survey",
			phase: "site_selection",
			track: "main",
			completion_mode: "evidence",
		},
		{
			todo_key: "executed_lease",
			phase: "legal",
			track: "main",
			completion_mode: "evidence",
		},
	];
	const conflictSources = [
		{
			source_kind: "current_lease",
			source_id: "first",
			occurred_on: "2026-11-02",
		},
		{
			source_kind: "current_lease",
			source_id: "second",
			occurred_on: "2026-11-09",
		},
	];
	assert.deepEqual(
		settleSteps({
			today: "2026-12-04",
			steps,
			evidence: conflictSources.map((source) => ({
				...source,
				todo_key: "executed_lease",
				detail: "Example lease",
			})),
			progress: [
				{
					todo_key: "market_survey",
					completed_on: "2026-11-12",
					skip_reason: null,
					by: "doc_work",
				},
				{
					todo_key: "executed_lease",
					completed_on: "2026-11-12",
					skip_reason: null,
					by: "doc_work",
				},
			],
		}),
		[
			{ todo_key: "market_survey", state: "mail_reported" },
			{
				todo_key: "executed_lease",
				state: "conflict",
				sources: conflictSources,
			},
		],
	);
});

for (const [todo_key, firstKind, laterKind, preferred] of [
	["market_survey", "portal_release", "portal_release", "later"],
	["loi_submission", "offer_round", "document", "first"],
	["loi_grid", "offer_round", "document", "later"],
	["contract_draft", "document", "document", "first"],
	["attorney_comments", "document_comment", "document_comment", "later"],
] as const) {
	test(`${todo_key} uses the ${preferred} date when several records prove the step`, () => {
		const first = {
			source_kind: firstKind,
			source_id: "first",
			occurred_on: "2026-11-02",
		};
		const later = {
			source_kind: laterKind,
			source_id: "later",
			occurred_on: "2026-11-09",
		};
		const [source, corroborating] =
			preferred === "first" ? [first, later] : [later, first];
		assert.deepEqual(
			settleSteps({
				today: fixture.today,
				steps: [{ todo_key }],
				evidence: [later, first].map((row) => ({
					...row,
					todo_key,
					detail: "Example proof",
				})),
				progress: [],
			}),
			[
				{
					todo_key,
					state: "proved_on_day",
					source,
					corroborating: [corroborating],
				},
			],
		);
	});
}

test("disagreeing signed and confirmed commencement dates need partner reconciliation", () => {
	const todo_key = "commencement_letter";
	const sources = [
		{
			source_kind: "current_lease",
			source_id: "lease",
			occurred_on: "2026-10-01",
		},
		{
			source_kind: "critical_date",
			source_id: "date",
			occurred_on: "2026-10-02",
		},
	];
	assert.deepEqual(
		settleSteps({
			today: fixture.today,
			steps: [{ todo_key }],
			evidence: sources.map((row) => ({
				...row,
				todo_key,
				detail: "Example commencement",
			})),
			progress: [],
		}),
		[{ todo_key, state: "conflict", sources }],
	);
});

test("deal records prove the survey, negotiation, legal and commencement steps", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const deal = randomUUID();
	const other = randomUUID();
	const property = randomUUID();
	const alternative = randomUUID();
	const withdrawal = randomUUID();
	const firstOffer = randomUUID();
	const countered = randomUUID();
	const counterRound = randomUUID();
	const loiFile = randomUUID();
	const counterFile = randomUUID();
	const draft = randomUUID();
	const revisedDraft = randomUUID();
	const unclassifiedFile = randomUUID();
	const extraction = randomUUID();
	const comment = randomUUID();
	const laterComment = randomUUID();
	const websiteRelease = randomUUID();
	const propertyRelease = randomUUID();
	const droppedDate = randomUUID();
	const proposedDate = randomUUID();
	const confirmedDate = randomUUID();
	const lease = randomUUID();
	const leaseVersion = randomUUID();
	const hash = "a".repeat(64);

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into party (id, kind, name, how_found) values ('${owner}', 'person', 'Example Broker', 'inbound');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${owner}', 'client');
		insert into client (party_id, owner_user_id) values ('${owner}', '${owner}');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example deal', '${owner}'), ('${other}', 'Example neighbor', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${owner}', 'client'), ('${other}', '${owner}', 'client');
		insert into property (id, address) values
			('${property}', '1 Example Avenue'), ('${alternative}', '2 Example Avenue');
		insert into deal_property (deal_id, property_id) values
			('${deal}', '${property}'), ('${deal}', '${alternative}'), ('${other}', '${property}');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status) values
			('${withdrawal}', '${deal}', '${property}', 2, '${owner}', 'client', '2026-10-01 12:00Z', 'withdrawn');
		insert into document_kind (slug, label) values
			('loi', 'LOI'), ('counter', 'Counter'), ('lease', 'Lease'), ('amendment', 'Amendment'), ('other', 'Other')
		on conflict do nothing;
		insert into document (id, deal_id, created_at, kind, name, r2_key, content_type, sha256, bytes) values
			('${unclassifiedFile}', '${deal}', '2026-10-01 12:00Z', 'other', 'Example executed lease.pdf',
				'example/other', 'application/pdf', repeat('b', 64), 50);
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash)
		values ('example-survey', '${deal}', '${owner}', '$2b$12$' || repeat('a', 53));
		insert into deal_client_website_revision (slug, revision) values ('example-survey', 1);
		insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by, released_at)
		values ('${websiteRelease}', '${deal}', 'website_revision', 'example-survey', 1, '${owner}', '2026-10-05 12:00Z');
		insert into portal_release (deal_id, kind, subject_id, released_by, withdrawn_at)
		values ('${deal}', 'property', '${property}', '${owner}', '2026-10-01 12:00Z');
		insert into portal_release (deal_id, kind, subject_id, released_by)
		values ('${deal}', 'deal_summary', '${deal}', '${owner}');
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${proposedDate}', '${deal}', 'lease_commencement', '2026-11-01', 'Example proposal'),
			('${droppedDate}', '${deal}', 'lease_commencement', '2026-11-02', 'Example dropped date');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		update critical_date set status = 'open' where id = '${droppedDate}';
		update critical_date set status = 'dropped', resolution_reason = 'Example withdrawal' where id = '${droppedDate}';
		commit;`);

	const evidence = async (dealId: string) => {
		const { rows } = await db.query<Omit<EvidenceRow, "detail">>(
			`select todo_key, source_kind, source_id, occurred_on::text
			from deal_step_evidence($1) where todo_key not in ('expiration_recorded', 'business_terms')`,
			[dealId],
		);
		return rows;
	};
	assert.deepEqual(await evidence(deal), []);

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into offer (id, deal_id, property_id, round, answers_round, from_party_id, from_role, offered_at, status) values
			('${firstOffer}', '${deal}', '${property}', 1, null, '${owner}', 'client', '2026-10-02 01:00Z', 'open'),
			('${counterRound}', '${deal}', '${alternative}', 3, 1, '${owner}', 'client', '2026-10-03 12:00Z', 'open'),
			('${countered}', '${other}', '${property}', 1, null, '${owner}', 'client', '2026-10-03 12:00Z', 'countered');
		insert into document (id, deal_id, created_at, kind, name, r2_key, content_type, sha256, bytes) values
			('${loiFile}', '${deal}', '2026-10-02 12:00Z', 'loi', 'Example.pdf', 'example/loi', 'application/pdf', repeat('c', 64), 50),
			('${counterFile}', '${deal}', '2026-10-04 12:00Z', 'counter', 'Example.pdf', 'example/counter', 'application/pdf', repeat('d', 64), 50),
			('${draft}', '${deal}', '2026-10-06 12:00Z', 'lease', 'Example.pdf', 'example/draft', 'application/pdf', '${hash}', 50),
			('${revisedDraft}', '${deal}', '2026-10-07 12:00Z', 'amendment', 'Example.pdf', 'example/amendment', 'application/pdf', repeat('e', 64), 50);
		insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ('${extraction}', '${draft}', '${deal}', '2026-10-07 12:00Z',
			'text_layer', 'v1', 'page-text.v1', 'produced', array['Example clause']);
		update deal_client_website_revision set published_at = '2026-10-05 12:00Z' where slug = 'example-survey';
		insert into portal_release (id, deal_id, kind, subject_id, released_by, released_at)
		values ('${propertyRelease}', '${deal}', 'property', '${alternative}', '${owner}', '2026-10-06 12:00Z');
		insert into lease (id, deal_id, party_id, property_id) values ('${lease}', '${deal}', '${owner}', '${property}');
		insert into lease_version (id, lease_id, version, document_id, executed_on, commencement_on, expiration_on)
		values ('${leaseVersion}', '${lease}', 1, '${draft}', null, '2026-11-03', '2029-11-03');
		insert into critical_date (id, deal_id, kind, due_on, source)
		values ('${confirmedDate}', '${deal}', 'lease_commencement', '2026-11-04', 'Example letter');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		insert into deal_document_comment
			(id, created_at, deal_id, document_id, content_hash, extraction_id, page, utf16_start, utf16_end, quote, comment, author_user_id)
		values
			('${comment}', '2026-10-08 12:00Z', '${deal}', '${draft}', '${hash}', '${extraction}', 1, 0, 7, 'Example', 'First note', '${owner}'),
			('${laterComment}', '2026-10-09 12:00Z', '${deal}', '${draft}', '${hash}', '${extraction}', 1, 8, 14, 'clause', 'Later note', '${owner}');
		update critical_date set status = 'open' where id = '${confirmedDate}';
		update critical_date set status = 'done', resolution_reason = 'Example confirmation' where id = '${confirmedDate}';
		commit;`);

	const row = (
		todo_key: string,
		source_kind: string,
		source_id: string,
		occurred_on: string,
	) => ({ todo_key, source_kind, source_id, occurred_on });
	const market = row(
		"market_survey",
		"portal_release",
		websiteRelease,
		"2026-10-05",
	);
	const releasedProperty = row(
		"market_survey",
		"portal_release",
		propertyRelease,
		"2026-10-06",
	);
	const expected = [
		row("attorney_comments", "document_comment", comment, "2026-10-08"),
		row("attorney_comments", "document_comment", laterComment, "2026-10-09"),
		row("commencement_letter", "current_lease", leaseVersion, "2026-11-03"),
		row("commencement_letter", "critical_date", confirmedDate, "2026-11-04"),
		row("contract_draft", "document", draft, "2026-10-06"),
		row("contract_draft", "document", revisedDraft, "2026-10-07"),
		row("loi_grid", "offer_round", counterRound, "2026-10-03"),
		row("loi_grid", "document", counterFile, "2026-10-04"),
		row("loi_submission", "offer_round", firstOffer, "2026-10-01"),
		row("loi_submission", "document", loiFile, "2026-10-02"),
		row("loi_submission", "offer_round", counterRound, "2026-10-03"),
		market,
		releasedProperty,
	];
	const active = await evidence(deal);
	await db.query(`begin;
		set local engine.job = 'old_system';
		update portal_release set withdrawn_at = '2026-10-10 12:00Z' where id = '${websiteRelease}';
		update offer set status = 'accepted' where id = '${firstOffer}';
		commit;`);
	assert.deepEqual(active, expected);
	assert.deepEqual(await evidence(other), [
		row("loi_grid", "offer_round", countered, "2026-10-03"),
		row("loi_submission", "offer_round", countered, "2026-10-03"),
	]);
	assert.deepEqual(
		(await evidence(deal)).filter(
			({ todo_key }) => todo_key === "market_survey",
		),
		[releasedProperty],
	);
	assert.deepEqual(
		(await evidence(deal)).filter(({ todo_key }) => todo_key === "loi_grid"),
		[
			row("loi_grid", "offer_round", firstOffer, "2026-10-01"),
			row("loi_grid", "offer_round", counterRound, "2026-10-03"),
			row("loi_grid", "document", counterFile, "2026-10-04"),
		],
	);
});
