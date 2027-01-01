import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { readWithPlans } from "../test-read-plan.ts";
import { checklistOf } from "./checklist.ts";
import { readNextBoard } from "./next-board.ts";
import { readNextDealDetail } from "./next-detail.ts";
import { readWorkflowSuggestionStep } from "./workflow-suggestion-read.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);

const clinical = {
	feasibility_screen: "Screen clinical fit and use",
	coordinate_acquisition: "Align practice and property deals",
	legal_review: "Healthcare lease review",
};
const commercial = {
	feasibility_screen: "Screen site fit and use",
	coordinate_acquisition: "Align business and property deals",
	legal_review: "Commercial lease review",
};
const dentalClient = id(20);
const commercialDeal = id(13);
const clients = [
	{ vertical: "Dental", deal: id(10), party: dentalClient, wording: clinical },
	{ vertical: "Dermatology", deal: id(11), party: id(21), wording: clinical },
	{ vertical: "Primary care", deal: id(12), party: id(22), wording: clinical },
	{
		vertical: "Other",
		deal: commercialDeal,
		party: id(23),
		wording: commercial,
	},
	{ vertical: null, deal: id(14), party: id(24), wording: commercial },
];

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('guarantor', 'Guarantor');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase;
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		select seed_knowledge_workflows();
		insert into todo (key, completion_mode) values
			('feasibility_screen', 'partner_checked'), ('coordinate_acquisition', 'partner_checked');
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select w.id, 1, step.todo_key, step.phase, 50, step.label, true
		from workflow w cross join (values
			('feasibility_screen', 'pending', '${clinical.feasibility_screen}'),
			('coordinate_acquisition', 'research', '${clinical.coordinate_acquisition}')
		) step (todo_key, phase, label)
		where (w.deal_kind, w.selector) = ('lease', 'standard');
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example partner');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
	`);
	for (const { deal, party, vertical } of clients) {
		await db.query(
			`insert into party (id, kind, name, how_found) values ($1, 'company', 'Example client', 'referral')`,
			[party],
		);
		await db.query(
			"insert into party_role (party_id, role) values ($1, 'client')",
			[party],
		);
		if (vertical)
			await db.query(
				"insert into client_vertical (party_id, vertical) values ($1, $2)",
				[party, vertical],
			);
		await db.query(
			"insert into deal (id, name, kind, owner_user_id) values ($1, $2, 'lease', $3)",
			[deal, `Example ${vertical} lease`, joe],
		);
		await db.query(
			"insert into deal_party (deal_id, party_id, role) values ($1, $2, 'client')",
			[deal, party],
		);
		await db.query(
			"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2026-01-01T12:00:00Z', 'pending')",
			[deal],
		);
	}
	await db.query(
		"insert into deal_party (deal_id, party_id, role) values ($1, $2, 'guarantor')",
		[commercialDeal, dentalClient],
	);
});
after(cleanup);

test("a checklist read without a workflow uses commercial wording", () => {
	const { phases } = checklistOf({
		deal: { id: id(10), owner: "joe", type: "lease", invoiced_on: null },
		criticalDates: [],
		templateCurrent: true,
		requests: [],
		today: "2026-01-01",
	});
	assert.deepEqual(labelsOf(phases.flatMap(({ items }) => items)), {
		legal_review: commercial.legal_review,
	});
});

const read = async <T>(query: (tx: Transaction<DB>) => Promise<T>) =>
	(await readWithPlans(readerUrl, joe, query, () => false)).result;

const readDetail = async (deal: string) => {
	const detail = await read((tx) => readNextDealDetail(tx, deal, joe));
	assert.ok(!("error" in detail));
	return detail;
};

const labelsOf = (rows: { id: string; label?: string }[]) =>
	Object.fromEntries(
		rows.flatMap(({ id, label }) => (id in clinical ? [[id, label]] : [])),
	);

test("the standard checklist names the lease review for the client before a playbook is approved", async () => {
	for (const { deal, vertical, wording } of clients) {
		const { checklist } = await readDetail(deal);
		assert.equal(checklist.workflow?.state, "approval_pending");
		assert.deepEqual(
			labelsOf(checklist.phases.flatMap(({ items }) => items)),
			{ legal_review: wording.legal_review },
			`${vertical} client`,
		);
	}
});

test("only healthcare clients see clinical playbook wording, over the same steps and progress", async () => {
	await db.query(
		"select set_config('engine.user_id', $1, false), set_config('engine.job', '', false)",
		[joe],
	);
	const { rows: workflows } = await db.query<{ id: string }>(
		"select id from workflow",
	);
	for (const { id: workflow } of workflows)
		for (const [from, to] of [
			["draft", "proposed"],
			["proposed", "approved"],
		])
			await db.query(
				`select from decide_knowledge_revision($1, 1, $2, $3,
					case when $3 = 'approved' then date '2000-01-01' end,
					case when $3 = 'approved' then date '2000-01-01' end)`,
				[workflow, from, to],
			);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	for (const { deal } of clients)
		await db.query(
			`select complete_deal_todo($1, workflow_id, version, todo_key)
			from workflow_steps_for_deal($1) where todo_key = 'coordinate_acquisition'`,
			[deal],
		);

	const board = await read((tx) => readNextBoard(tx, { partner: "joe" }));
	const progress = [];
	for (const { deal, vertical, wording } of clients) {
		const { checklist, plan } = await readDetail(deal);
		const items = checklist.phases.flatMap(({ items }) => items);
		const client = `${vertical} client`;
		assert.equal(checklist.workflow?.state, "current");
		assert.deepEqual(labelsOf(items), wording, client);
		assert.deepEqual(
			labelsOf(plan.rows.filter((row) => row.kind === "todo")),
			wording,
			client,
		);
		const rows = board.deals.find(({ id }) => id === deal)?.timeline?.rows;
		assert.deepEqual(
			labelsOf(rows?.filter((row) => row.kind === "todo") ?? []),
			{ feasibility_screen: wording.feasibility_screen },
			client,
		);
		assert.partialDeepStrictEqual(
			await read((tx) => readWorkflowSuggestionStep(tx, deal)),
			{ todo: "feasibility_screen", label: wording.feasibility_screen },
			client,
		);
		progress.push(
			items.map(({ id, status, position }) => ({ id, status, position })),
		);
	}
	const [first, ...others] = progress;
	assert.partialDeepStrictEqual(
		first?.find(({ id }) => id === "coordinate_acquisition"),
		{ status: "complete" },
	);
	for (const other of others) assert.deepEqual(other, first);
});
