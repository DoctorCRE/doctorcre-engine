import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import type { DealPlaybook } from "../../shared/deal-playbook.ts";
import type { KnowledgeRevisionDetail } from "../../shared/knowledge.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, readerUrl } = doorTest();
const joe = randomUUID();
const member = randomUUID();
const teammate = randomUUID();
const lease = randomUUID();
const purchase = randomUUID();
const land = randomUUID();
const phaseMove = randomUUID();
const clientScoped = randomUUID();
const importedClosed = randomUUID();
const legacyClosed = randomUUID();
const cutoverDeal = randomUUID();
const legacyResearch = randomUUID();
const legacySiteSelection = randomUUID();
const templatePath = "/api/engine/knowledge/workflow-playbook";
const dealPath = (deal: string) =>
	`/api/engine/deals/${deal}/workflow-playbook`;
const exampleTemplate = new TextEncoder().encode("Example workbook bytes");
const exampleHash = createHash("sha256").update(exampleTemplate).digest("hex");
const partner = { user: "joe" };
let leaseWorkflow: string;
let baselineTemplate: DealPlaybook;
let pendingOverlay: DealPlaybook;
let pendingDetail: Awaited<ReturnType<typeof readDetail>>;
let pendingLand: Awaited<ReturnType<typeof readDetail>>;
let pendingLandOverlay: DealPlaybook;

async function readDetail(deal: string) {
	const response = await request(
		partner,
		`/api/engine/deals/${deal}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(
		response.status,
		200,
		JSON.stringify(await response.clone().json()),
	);
	return response.json() as Promise<{
		closed_on: string | null;
		phase: string | null;
		outcome: string | null;
		invoiced_on: string | null;
		checklist: {
			phases: { id: string; items: { id: string }[] }[];
			workflow: { id: string; version: number | null; state: string };
		};
	}>;
}

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into phase (slug, label) values ('pending', 'Prospective Client'), ('research', 'Research'),
			('site_selection', 'Site Selection'), ('negotiation', 'Negotiating'), ('legal', 'Legal'),
			('due_diligence', 'Due Diligence'), ('closing', 'Closing'), ('closed', 'Closed'),
			('Research', 'Research'), ('Site selection', 'Site Selection'), ('Closed', 'Closed');
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('land', 'Land');
		select seed_knowledge_workflows();
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example partner'),
			('${member}', 'person', 'Example workspace member'), ('${teammate}', 'person', 'Example teammate');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${teammate}', 'dell', true), ('${member}', 'ordinary_member', default);
		insert into deal (id, name, kind, owner_user_id) values
			('${lease}', 'Example cloud lease', 'lease', '${joe}'),
			('${purchase}', 'Example orchard purchase', 'purchase', '${joe}'),
			('${land}', 'Example woodland purchase', 'land', '${joe}'),
			('${phaseMove}', 'Example pottery lease', 'lease', '${joe}'),
			('${clientScoped}', 'Example recording studio lease', 'lease', '${joe}'),
			('${importedClosed}', 'Example archived studio lease', 'lease', '${joe}'),
			('${legacyClosed}', 'Example archived workshop lease', 'lease', '${joe}'),
			('${cutoverDeal}', 'Example telescope lease', 'lease', '${joe}'),
			('${legacyResearch}', 'Example glass studio lease', 'lease', '${joe}'),
			('${legacySiteSelection}', 'Example dye workshop lease', 'lease', '${joe}');
		insert into deal_phase_change (deal_id, phase, happened_at)
			select id, case id when '${land}' then 'closing' when '${legacyResearch}' then 'Research'
				when '${legacySiteSelection}' then 'site_selection' else 'pending' end,
				now() - interval '1 day' from deal;
		insert into imported_deal_board (deal_id, phase, phase_at)
			select deal_id, 'Site selection', happened_at from deal_phase_change
			where deal_id = '${legacySiteSelection}';
		insert into imported_deal_board (deal_id, phase, phase_at)
			select deal_id, 'Closed', happened_at from deal_phase_change
			where deal_id = '${legacyClosed}';
		insert into imported_deal_board (deal_id, phase, phase_at, closed_on)
			select deal_id, phase, happened_at, '2026-01-03'::date from deal_phase_change
			where deal_id = '${importedClosed}';
		insert into todo (key, completion_mode) values ('example_key_handoff', 'partner_checked'),
			('example_client_call', 'partner_checked'), ('example_deal_note', 'partner_checked');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${joe}', 1, '${teammate}', 0.5);
		insert into commission (deal_id, gross) values ('${purchase}', 50);
		insert into commission_payment (deal_id, amount, invoiced_on, received_on)
			values ('${purchase}', 50, date '2026-01-01', date '2026-01-02');
		insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes, todo_key)
			values ('example_log', 'Example key log', 'example-log.xlsx', 'xlsx', 'checklist', 'company-templates/${exampleHash}',
				'${exampleHash}', ${exampleTemplate.byteLength}, 'example_key_handoff');
		set engine.job = '';
		set engine.user_id = '${joe}';
	`);
	baselineTemplate = await read(templatePath);
	const {
		rows: [standardLease],
	} = await db.query<{ id: string }>(
		"select id from workflow where (deal_kind, selector) = ('lease', 'standard')",
	);
	assert.ok(standardLease);
	leaseWorkflow = standardLease.id;
	await db.query(`
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common, notes, owner_role, track, subtasks, coaching, resources)
		values
			('${leaseWorkflow}', 1, 'example_key_handoff', 'pending', 30, 'Example key handoff', true, null, 'client', 'alongside',
				array['Count the keys'], array['Label the spare'], '[{"title":"Key log","guidance":"Use one line per key"}]'),
			('${leaseWorkflow}', 1, 'example_client_call', 'closed', 30, 'Example client follow-up', true, null, 'partner', 'after_close',
				'{}', '{}', '[]'),
			('${leaseWorkflow}', 1, 'example_deal_note', 'pending', 31, 'Scoped example note', false, 'Example scope', 'partner', 'main',
				'{}', '{}', '[]');
		insert into knowledge_scope (item_id, version, todo_key, deal_id)
			values ('${leaseWorkflow}', 1, 'example_deal_note', '${clientScoped}');
		update knowledge_revision set playbook_gates = '[{"key":"example_keys", "target_phase":"research", "label":"Before holding keys",
			"all_of":[{"label":"Counted keys","todo_keys":["example_key_handoff"]}],
			"any_of":[{"label":"Photo or receipt","todo_keys":["example_key_handoff","invoice_recorded"]}]}]'
		where (item_id, version) = ('${leaseWorkflow}', 1);
		select from decide_knowledge_revision('${leaseWorkflow}', 1, 'draft', 'proposed', null, null);
		select from decide_knowledge_revision('${leaseWorkflow}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
		insert into knowledge_revision (item_id, title, playbook_gates)
		values ('${leaseWorkflow}', 'Example pending changes',
			'[{"key":"example_draft_gate","target_phase":"research","label":"Draft example gate",
				"all_of":[{"label":"Needs review","todo_keys":[]}],"any_of":[]}]');

		insert into knowledge_source (item_id, version, locator)
			values ('${leaseWorkflow}', 2, 'Example workflow edit');
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common,
			owner_role, track, subtasks, coaching, resources)
		select workflow_id, 2, todo_key, phase, position, label, common,
			owner_role, track, subtasks, coaching, resources
		from playbook_step where (workflow_id, version, todo_key) = ('${leaseWorkflow}', 1, 'example_key_handoff');
	`);
	await db.query(
		"alter table proposal drop constraint workflow_proposal_requires_key",
	);
	pendingDetail = await readDetail(cutoverDeal);
	pendingOverlay = await read(dealPath(cutoverDeal));
	pendingLand = await readDetail(land);
	pendingLandOverlay = await read(dealPath(land));
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
});

after(cleanup);

async function read(path: string): Promise<DealPlaybook> {
	const response = await request(partner, path, { method: "GET" });
	assert.equal(
		response.status,
		200,
		JSON.stringify(await response.clone().json()),
	);
	return response.json() as Promise<DealPlaybook>;
}

async function save(path: string, args: object) {
	const response = await request(partner, path, {
		method: "POST",
		body: JSON.stringify({ idempotency_key: randomUUID(), ...args }),
	});
	assert.equal(
		response.status,
		200,
		JSON.stringify(await response.clone().json()),
	);
}

test("baseline check-in is an after-close follow-up with its original completion mode", () => {
	const step = baselineTemplate.steps.find(
		({ todo_key }) => todo_key === "check_in_90_day",
	);
	assert.ok(step?.placements.length);
	assert.equal(step.completion_mode, "partner_checked");
	for (const { phase, track } of step.placements)
		assert.deepEqual(
			{ phase, track },
			{ phase: "closed", track: "after_close" },
		);
});

test("the Deal path and overlay use the same revision before and after workflow cutover", async () => {
	assert.equal(pendingDetail.checklist.workflow.state, "approval_pending");
	assert.equal(pendingDetail.checklist.workflow.version, null);
	assert.equal(pendingOverlay.deal?.workflow, null);
	assert.equal(pendingOverlay.deal?.progress.example_key_handoff, undefined);
	assert.equal(
		pendingOverlay.steps.some(
			({ todo_key }) => todo_key === "example_key_handoff",
		),
		false,
	);
	assert.ok(pendingOverlay.deal?.progress.representation);
	assert.deepEqual(pendingOverlay.deal?.advisories, []);
	const detail = await readDetail(cutoverDeal);
	const { deal } = await read(dealPath(cutoverDeal));
	assert.equal(detail.checklist.workflow.state, "current");
	assert.deepEqual(deal?.workflow, {
		id: detail.checklist.workflow.id,
		version: detail.checklist.workflow.version,
	});
	assert.equal(deal?.progress.example_key_handoff?.status, "open");
	assert.equal(deal?.next_todo_key, "example_key_handoff");
	assert.deepEqual(deal?.representation, {
		agreement: { status: "none" },
		skip_reason: null,
		outreach: "unconfirmed",
	});
	assert.equal(deal?.advisories.length, 1);
});

test("a land deal uses the same baseline checklist and next step as Deal path before cutover", () => {
	const { deal } = pendingLandOverlay;
	assert.ok(deal);
	assert.equal(pendingLand.checklist.workflow.state, "approval_pending");
	assert.equal(deal.workflow, null);
	assert.equal(deal.phase, "closing");
	const phases = pendingLand.checklist.phases;
	assert.equal(
		phases.find(({ id }) => id === "closing")?.items[0]?.id,
		"purchase_close",
	);
	assert.deepEqual(
		Object.keys(deal.progress).sort(),
		phases.flatMap(({ items }) => items.map(({ id }) => id)).sort(),
	);
	assert.equal(deal.progress.purchase_close?.placement.phase, "closing");
	assert.equal(deal.next_todo_key, "purchase_close");
});

test("legacy display phases select the canonical lane while moves use the stored phase", async () => {
	for (const example of [
		{
			id: legacyResearch,
			display: "Research",
			phase: "research",
			from: "Research",
			next: "representation",
		},
		{
			id: legacySiteSelection,
			display: "Site selection",
			phase: "site_selection",
			from: "site_selection",
			next: "market_survey",
		},
	]) {
		assert.equal((await readDetail(example.id)).phase, example.display);
		const { deal } = await read(dealPath(example.id));
		assert.ok(deal?.move);
		assert.equal(deal.phase, example.phase);
		assert.equal(deal.next_todo_key, example.next);
		assert.equal(deal.move.from, example.from);
		assert.deepEqual(deal.advisories, []);
		await save(`/api/engine/deals/${example.id}/changes`, {
			seen_change_id: deal.move.seen_change_id,
			phase: { from: deal.move.from, to: "negotiation" },
		});
		assert.equal((await read(dealPath(example.id))).deal?.phase, "negotiation");
	}
});

test("an imported Closed label shows a closed deal without a close date or outcome", async () => {
	const detail = await readDetail(legacyClosed);
	assert.equal(detail.phase, "Closed");
	assert.equal(detail.closed_on, null);
	assert.equal(detail.outcome, null);
	const { deal } = await read(dealPath(legacyClosed));
	assert.ok(deal);
	assert.ok(deal.workflow);
	assert.equal(deal.phase, "closed");
	assert.deepEqual(deal.advisories, []);
	assert.equal(deal.move, null);
	assert.equal(deal.next_todo_key, null);
});

test("an imported closed deal with an open-looking phase cannot be moved", async () => {
	const detail = await readDetail(importedClosed);
	assert.equal(detail.phase, "pending");
	assert.equal(detail.closed_on, "2026-01-03");
	assert.equal(detail.outcome, null);
	assert.equal(detail.invoiced_on, null);
	const { deal } = await read(dealPath(importedClosed));
	assert.equal(deal?.phase, "closed");
	assert.equal(deal?.move, null);
	assert.equal(deal?.next_todo_key, null);
});

test("workflow drafts reject malformed proof and resource JSON on write", async () => {
	const proof = { label: "Example proof", todo_keys: ["example_key_handoff"] };
	const gate = {
		key: "example_review",
		label: "Example gate",
		target_phase: "research",
		any_of: [],
	};
	for (const badProof of [
		{ label: "Missing keys" },
		{ todo_keys: [] },
		{ label: null, todo_keys: [] },
		{ label: 1, todo_keys: [] },
		{ label: "Wrong keys", todo_keys: "example_key_handoff" },
		{ label: "Wrong key item", todo_keys: [18] },
		null,
	]) {
		await assert.rejects(
			db.query(
				"update knowledge_revision set playbook_gates = $1::jsonb where (item_id, version) = ($2, 2)",
				[
					JSON.stringify([{ ...gate, all_of: [proof, badProof] }]),
					leaseWorkflow,
				],
			),
			{ code: "23514", constraint: "knowledge_revision_playbook_gates_check" },
		);
	}
	for (const badResource of [
		{},
		{ title: null },
		{ title: ["Example"] },
		{ title: " " },
		null,
		{ title: "Example link", href: ["https://example.test"] },
		{ title: "Example key", template_key: true },
		{ title: "Example guidance", guidance: {} },
	]) {
		await assert.rejects(
			db.query(
				"update playbook_step set resources = $1::jsonb where (workflow_id, version) = ($2, 2)",
				[
					JSON.stringify([{ title: "Example valid resource" }, badResource]),
					leaseWorkflow,
				],
			),
			{ code: "23514", constraint: "playbook_step_resources_check" },
		);
	}
});

test("the template shows approved placements and the unchanged baseline by deal kind", async () => {
	const graph = await read(templatePath);
	assert.deepEqual(
		graph.phases.map(({ id }) => id),
		[
			"pending",
			"research",
			"site_selection",
			"negotiation",
			"legal",
			"due_diligence",
			"closing",
			"closed",
		],
	);
	assert.equal(graph.deal, null);
	assert.equal(graph.steps.length, 41);
	const byKey = new Map(graph.steps.map((step) => [step.todo_key, step]));
	for (const [key, position] of [
		["testimonial_request", 3],
		["referral_thank_you", 4],
	] as const) {
		const step = byKey.get(key);
		assert.equal(step?.completion_mode, "partner_checked");
		assert.deepEqual(
			step.placements.map(({ kind, phase, position }) => ({
				kind,
				phase,
				position,
			})),
			["fallback", "lease", "purchase", "renewal"].map((kind) => ({
				kind,
				phase: "closed",
				position,
			})),
		);
	}
	assert.deepEqual(
		byKey.get("appraisal")?.placements.map(({ kind }) => kind),
		["purchase"],
	);
	assert.deepEqual(
		byKey.get("feasibility")?.placements.map(({ kind }) => kind),
		["conditional"],
	);
	assert.equal(byKey.get("representation")?.completion_mode, "evidence");
	assert.equal(byKey.get("executed_comp")?.completion_mode, "partner_checked");
	assert.equal(
		byKey.get("example_client_call")?.placements[0]?.track,
		"after_close",
	);
	assert.equal(byKey.get("example_deal_note"), undefined);
	assert.deepEqual(byKey.get("example_key_handoff")?.placements[0], {
		kind: "lease",
		phase: "pending",
		position: 30,
		label: "Example key handoff",
		owner_role: "client",
		track: "alongside",
		subtasks: ["Count the keys"],
		coaching: ["Label the spare"],
		resources: [
			{ title: "Key log", guidance: "Use one line per key" },
			{ title: "Example key log", template_key: "example_log" },
		],
		notes: null,
	});
	assert.deepEqual(
		graph.gates.map(({ key }) => key),
		["example_keys"],
	);
});

test("a deal overlays its branch and scope, with progress from the existing saves", async () => {
	const path = dealPath(lease);
	const template = await read(templatePath);
	const original = await read(path);
	assert.deepEqual(original.steps, template.steps);
	assert.ok(original.deal);
	assert.equal(original.deal.phase, "pending");
	assert.equal(original.deal.kind, "lease");
	assert.equal(original.deal.progress.example_key_handoff?.status, "open");
	assert.equal(original.deal.progress.appraisal, undefined);
	assert.deepEqual(
		original.deal.advisories[0]?.missing.map(({ label }) => label),
		["Counted keys", "Photo or receipt"],
	);
	assert.equal(
		(await read(dealPath(purchase))).deal?.progress.appraisal?.status,
		"open",
	);
	assert.equal(
		(await read(dealPath(land))).deal?.progress.feasibility?.status,
		"open",
	);
	assert.equal(
		(await read(dealPath(clientScoped))).deal?.progress.example_deal_note
			?.status,
		"open",
	);

	const action = (name: string, args = {}) =>
		save(
			`/api/engine/deals/${lease}/workflow/todos/example_key_handoff/${name}`,
			args,
		);
	await action("skip", { reason: "Example pickup rescheduled" });
	const skipped = await read(path);
	assert.equal(skipped.deal?.progress.example_key_handoff?.status, "skipped");
	assert.equal(
		skipped.deal?.progress.example_key_handoff?.skip_reason,
		"Example pickup rescheduled",
	);
	assert.equal(skipped.deal?.advisories.length, 1);
	await action("reopen");
	assert.equal(
		(await read(path)).deal?.progress.example_key_handoff?.status,
		"open",
	);
	await action("complete", { workflow_id: leaseWorkflow, version: 1 });
	const complete = await read(path);
	assert.equal(
		complete.deal?.progress.example_key_handoff?.status,
		"partner_checked",
	);
	assert.deepEqual(complete.deal?.advisories, []);
});

test("saved payment evidence ticks the original to-dos", async () => {
	const graph = await read(dealPath(purchase));
	assert.equal(graph.deal?.progress.invoice_recorded?.status, "evidence");
	assert.equal(graph.deal?.progress.commission_received?.status, "evidence");
	assert.equal(
		graph.deal?.progress.commission_received?.finished_on,
		"2026-01-02",
	);
});

test("a partner can download a linked, verified company template", async () => {
	const file = await request(
		partner,
		`${templatePath}/templates/example_log`,
		{ method: "GET" },
		{
			DEAL_DOCUMENTS: {
				get: async (key: string) => {
					assert.equal(key, `company-templates/${exampleHash}`);
					return { body: new Response(exampleTemplate).body };
				},
			},
		},
	);
	assert.equal(file.status, 200);
	assert.match(file.headers.get("cache-control") ?? "", /\bno-store\b/);
	assert.match(
		file.headers.get("content-disposition") ?? "",
		/example-log.xlsx/,
	);
	assert.deepEqual(new Uint8Array(await file.arrayBuffer()), exampleTemplate);
});

test("editing a workflow draft carries the playbook details forward", async () => {
	const response = await request(
		partner,
		`/api/engine/knowledge/${leaseWorkflow}/revisions`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 2,
				revision: { title: "Example updated workflow" },
				sources: [{ locator: "Example workflow edit" }],
				scopes: [],
				topics: ["deal_workflow"],
				steps: [
					{
						todo_key: "example_key_handoff",
						phase: "research",
						position: 30,
						label: "Example changed step",
						common: true,
					},
				],
			}),
		},
	);
	assert.equal(
		response.status,
		201,
		JSON.stringify(await response.clone().json()),
	);
	const {
		rows: [saved],
	} = await db.query(
		`
		select s.label, s.owner_role, s.subtasks, r.playbook_gates -> 0 ->> 'key' as gate
		from playbook_step s join knowledge_revision r on (r.item_id, r.version) = (s.workflow_id, s.version)
		where s.workflow_id = $1 and s.version = 3
	`,
		[leaseWorkflow],
	);
	assert.deepEqual(saved, {
		label: "Example changed step",
		owner_role: "client",
		subtasks: ["Count the keys"],
		gate: "example_draft_gate",
	});
	const exact = `/api/engine/knowledge/${leaseWorkflow}/3`;
	await save(`${exact}/decision`, { decision: "submit" });
	const review = await request(partner, exact, { method: "GET" });
	assert.equal(review.status, 200);
	const { revision } = (await review.json()) as KnowledgeRevisionDetail;
	assert.equal(revision.status, "proposed");
	assert.deepEqual(revision.playbook_gates, [
		{
			key: "example_draft_gate",
			target_phase: "research",
			label: "Draft example gate",
			all_of: [{ label: "Needs review", todo_keys: [] }],
			any_of: [],
		},
	]);
	assert.partialDeepStrictEqual(revision.steps, [
		{
			todo_key: "example_key_handoff",
			label: "Example changed step",
			owner_role: "client",
			track: "alongside",
			subtasks: ["Count the keys"],
			coaching: ["Label the spare"],
			resources: [{ title: "Key log", guidance: "Use one line per key" }],
		},
	]);
	assert.deepEqual(
		(await read(templatePath)).gates.map(({ key }) => key),
		["example_keys"],
	);
});

test("the existing phase save keeps the partner's reason even with unmet advisories", async () => {
	const graph = await read(dealPath(phaseMove));
	assert.ok(graph.deal?.move);
	assert.equal(graph.deal.advisories.length, 1);
	await save(`/api/engine/deals/${phaseMove}/changes`, {
		seen_change_id: graph.deal.move.seen_change_id,
		phase: {
			from: graph.deal.move.from,
			to: "research",
			reason: "Example keys arrive tomorrow",
		},
	});
	const actual = await read(dealPath(phaseMove));
	assert.equal(actual.deal?.phase, "research");
	assert.deepEqual(actual.deal?.advisories, []);
	const { rows } = await db.query<{ reason: string }>(
		"select reason from deal_phase_change where deal_id = $1 and phase = 'research'",
		[phaseMove],
	);
	assert.equal(rows[0]?.reason, "Example keys arrive tomorrow");
});

test("partner routes refuse non-partners and missing deals, and reader RLS filters gate text", async () => {
	const rejected = await request({ user: "ordinary_member" }, templatePath, {
		method: "GET",
	});
	assert.ok([403, 422].includes(rejected.status));
	const missing = await request(partner, dealPath(randomUUID()), {
		method: "GET",
	});
	assert.equal(missing.status, 404);
	const raw = await nextPartnerRead(readerUrl, "ordinary_member", (tx) =>
		tx.selectFrom("knowledge_revision").select("playbook_gates").execute(),
	);
	assert.deepEqual(raw, []);
	const audit = await db.query<{ audited: boolean }>(
		`
		select exists (select from change where table_name = 'knowledge_revision'
			and new_value -> 'playbook_gates' -> 0 ->> 'key' = 'example_keys' and changed_by_user_id::text = $1) as audited
	`,
		[joe],
	);
	assert.equal(audit.rows[0]?.audited, true);
	await assert.rejects(
		nextPartnerRead(readerUrl, "joe", (tx) =>
			sql`update knowledge_revision set playbook_gates = '[]'`.execute(tx),
		),
	);
});
