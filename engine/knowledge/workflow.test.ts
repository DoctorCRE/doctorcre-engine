import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { readNextDealDetail } from "../deals/next-detail.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import type { Stamp } from "../next-save.ts";
import { isArguments } from "../save-door.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { workflowSaves } from "./workflow-routes.ts";

const {
	db,
	setup,
	cleanup,
	writerUrl,
	readerUrl,
	request,
	save: jobSave,
} = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const client = id(2);
const progressDeal = id(3);
const refusalDeal = id(4);
const guidance = id(5);
const fallbackDeal = id(6);
const skippedDeal = id(7);
const overridePath = "/knowledge/workflow-overrides";

let lease: string;

const decide = (
	item: string,
	version: number,
	expected: string,
	result: string,
) =>
	db.query(
		`select from decide_knowledge_revision($1, $2, $3, $4,
			case when $4 = 'approved' then date '2000-01-01' end,
			case when $4 = 'approved' then date '2000-01-01' end)`,
		[item, version, expected, result],
	);

async function approve(item: string, version: number) {
	await decide(item, version, "draft", "proposed");
	await decide(item, version, "proposed", "approved");
}

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit');
		select seed_knowledge_workflows();
		insert into todo (key, completion_mode) values ('example_readiness', 'partner_checked');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example partner', null),
			('${client}', 'company', 'Example practice', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal (id, name, kind, owner_user_id) values
			('${progressDeal}', 'Example progress', 'lease', '${joe}'),
			('${refusalDeal}', 'Example refusal', 'lease', '${joe}'),
			('${fallbackDeal}', 'Example fallback', 'build_to_suit', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${progressDeal}', '${client}', 'client');
		set engine.job = '';
		set engine.user_id = '${joe}';
	`);
	const workflows = await db.query<{
		id: string;
		deal_kind: string;
		selector: string;
	}>("select id, deal_kind, selector from workflow");
	for (const workflow of workflows.rows) await approve(workflow.id, 1);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	const leaseWorkflow = workflows.rows.find(
		({ deal_kind, selector }) =>
			deal_kind === "lease" && selector === "standard",
	);
	assert.ok(leaseWorkflow);
	lease = leaseWorkflow.id;
	await workflowDraft(2);
	await db.query(
		`insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common, notes)
		values ($1, 2, 'example_readiness', 'research', 99, 'Example readiness', false, 'Example deal condition')`,
		[lease],
	);
	await db.query(
		`insert into knowledge_scope (item_id, version, todo_key, deal_id)
		values ($1, 2, 'example_readiness', $2)`,
		[lease, progressDeal],
	);
	await approve(lease, 2);
	await workflowDraft(3);
});

after(cleanup);

async function workflowDraft(version: number) {
	await db.query(
		`insert into knowledge_revision (item_id, title) values ($1, 'Example lease workflow')`,
		[lease],
	);
	await db.query(
		`insert into knowledge_revision_topic (item_id, version, topic)
		values ($1, $2, 'deal_workflow')`,
		[lease, version],
	);
	await db.query(
		`insert into knowledge_source (item_id, version, locator) values ($1, $2, 'Example workflow source')`,
		[lease, version],
	);
	await db.query(
		`insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select workflow_id, $2, todo_key, phase, position, label, common
		from playbook_step where workflow_id = $1 and version = 1`,
		[lease, version],
	);
}

const todoPath = (deal: string, todo: string, action: string) =>
	`/deals/${deal}/workflow/todos/${todo}/${action}`;

const partner = { user: "joe" };

function save(path: string, body = {}, stamp: Stamp = partner) {
	const app = new Hono<NextSaveEnv>();
	app.use(async (c, next) => {
		c.set("stamp", stamp);
		await next();
	});
	app.route("/", workflowSaves);
	return app.request(
		path,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: randomUUID(), ...body }),
		},
		{ DATABASE_WRITER: { connectionString: writerUrl } },
	);
}

test("reopening a skipped evidence to-do returns it to Plan and suggestions once", async () => {
	await db.query(`
		insert into deal (id, name, kind, owner_user_id) values
			('${skippedDeal}', 'Example skipped deal', 'lease', '${joe}');
		insert into deal_phase_change (deal_id, phase, happened_at)
		values ('${skippedDeal}', 'research', now());
		insert into typical_length (deal_kind, todo, days) values ('lease', 'representation', 7);
	`);
	const path = (action: string) =>
		todoPath(skippedDeal, "representation", action);
	const readPlan = async () => {
		const detail = await nextPartnerRead(readerUrl, "joe", (tx) =>
			readNextDealDetail(tx, skippedDeal),
		);
		assert.ok("plan" in detail);
		const row = detail.plan.rows.find(({ id }) => id === "representation");
		assert.ok(row?.kind === "todo");
		return { row, history: detail.plan.todo_history };
	};
	assert.equal(
		(await save(path("skip"), { reason: "Example waiver" })).status,
		200,
	);
	assert.equal((await readPlan()).row.state, "skipped");
	assert.equal((await save(path("reopen"))).status, 200);
	assert.equal((await save(path("reopen"))).status, 200);
	const { row, history } = await readPlan();
	assert.equal(row.state, "current");
	assert.ok(row.expected_to_on);
	assert.deepEqual(
		history.map(({ changed_at, ...action }) => {
			assert.ok(Number.isFinite(Date.parse(changed_at)));
			return action;
		}),
		[
			{
				todo_key: "representation",
				action: "reopened",
				actor: "joe",
				reason: null,
			},
			{
				todo_key: "representation",
				action: "skipped",
				actor: "joe",
				reason: "Example waiver",
			},
		],
	);
	const [status] = await jobSave(
		{ job: "workflow_suggestions" },
		"deals/workflow-suggestions",
		{ idempotency_key: randomUUID() },
	);
	assert.equal(status, 200);
	assert.deepEqual(
		(
			await db.query(
				"select todo_key from proposal where deal_id = $1 and status = 'pending'",
				[skippedDeal],
			)
		).rows,
		[{ todo_key: "representation" }],
	);
});

const complete = (deal: string, todo: string, version: number) =>
	save(todoPath(deal, todo, "complete"), { workflow_id: lease, version });

async function visibleProgress(deal: string) {
	const { rows } = await db.query(
		`select step.todo_key, p.skip_reason, p.completed_at is not null as done
		from workflow_steps_for_deal($1) step
		join deal_todo_progress p on p.deal_id = $1 and p.todo_key = step.todo_key
		order by step.todo_key`,
		[deal],
	);
	return rows;
}

test("skip and completion follow stable keys across workflows and reopening retains the original history", async () => {
	const skip = todoPath(progressDeal, "representation", "skip");
	assert.equal((await save(skip, { reason: "  " })).status, 400);
	assert.equal(
		(await save(skip, { reason: "Example first waiver" })).status,
		200,
	);
	assert.equal((await save(skip, { reason: "Example waiver" })).status, 200);
	assert.equal((await complete(progressDeal, "executed_comp", 2)).status, 200);
	const retry = {
		workflow_id: lease,
		version: 2,
		idempotency_key: randomUUID(),
	};
	const moveIn = todoPath(progressDeal, "move_in", "complete");
	assert.equal((await save(moveIn, retry)).status, 200);
	assert.equal((await save(moveIn, retry)).status, 200);
	const shared = [
		{ todo_key: "executed_comp", skip_reason: null, done: true },
		{ todo_key: "representation", skip_reason: "Example waiver", done: false },
	];
	const visible = [
		shared[0],
		{ todo_key: "move_in", skip_reason: null, done: true },
		shared[1],
	];
	assert.deepEqual(await visibleProgress(progressDeal), visible);
	await db.query("update deal set kind = 'purchase' where id = $1", [
		progressDeal,
	]);
	assert.deepEqual(await visibleProgress(progressDeal), shared);
	await db.query("update deal set kind = 'lease' where id = $1", [
		progressDeal,
	]);
	assert.deepEqual(await visibleProgress(progressDeal), visible);

	assert.equal(
		(await save(todoPath(progressDeal, "move_in", "reopen"))).status,
		200,
	);
	assert.deepEqual(await visibleProgress(progressDeal), [
		shared[0],
		{ todo_key: "move_in", skip_reason: null, done: false },
		shared[1],
	]);
	assert.deepEqual(
		(
			await db.query(
				"select workflow_id, version from playbook_completion where deal_id = $1 and todo_key = 'move_in'",
				[progressDeal],
			)
		).rows,
		[{ workflow_id: lease, version: 2 }],
	);
	assert.deepEqual(
		(
			await db.query(
				`select old_value->>'skip_reason' as reason from change
				where table_name = 'deal_todo_progress' and action = 'update'
					and record = jsonb_build_object('deal_id', $1::uuid, 'todo_key', 'representation')`,
				[progressDeal],
			)
		).rows,
		[{ reason: "Example first waiver" }],
	);

	const detail = await nextPartnerRead(readerUrl, "joe", (tx) =>
		readNextDealDetail(tx, progressDeal),
	);
	assert.ok("plan" in detail);
	assert.deepEqual(
		detail.plan.todo_history.map(({ changed_at, ...action }) => {
			assert.ok(Number.isFinite(Date.parse(changed_at)));
			return action;
		}),
		[
			{ todo_key: "move_in", action: "reopened", actor: "joe", reason: null },
			{ todo_key: "move_in", action: "completed", actor: "joe", reason: null },
			{
				todo_key: "executed_comp",
				action: "completed",
				actor: "joe",
				reason: null,
			},
			{
				todo_key: "representation",
				action: "skipped",
				actor: "joe",
				reason: "Example waiver",
			},
			{
				todo_key: "representation",
				action: "skipped",
				actor: "joe",
				reason: "Example first waiver",
			},
		],
	);
});

test("completion refuses draft, stale, inapplicable and evidence-backed to-dos", async () => {
	for (const [todo, version] of [
		["move_in", 3],
		["move_in", 1],
		["example_readiness", 2],
		["representation", 2],
	] as const) {
		assert.equal(
			(await complete(refusalDeal, todo, version)).status,
			422,
			`${todo} v${version}`,
		);
	}
	assert.deepEqual(await visibleProgress(refusalDeal), []);
	assert.equal(
		(
			await db.query("select from playbook_completion where deal_id = $1", [
				refusalDeal,
			])
		).rowCount,
		0,
	);
});

async function guidanceDraft(version: number, amount: number) {
	await db.query(
		`insert into knowledge_revision (item_id, title, measure, unit, amount)
		values ($1, 'Example space', 'space_per_operatory', 'square_feet_per_operatory', $2)`,
		[guidance, amount],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, 'deal_workflow')",
		[guidance, version],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator) values ($1, $2, 'Example estimate')",
		[guidance, version],
	);
}

test("client and deal overrides pin the exact approved quantitative revision", async () => {
	await db.query(
		"insert into knowledge_item (id, kind) values ($1, 'rule_of_thumb')",
		[guidance],
	);
	await guidanceDraft(1, 100);
	const body = {
		todo_key: "executed_comp",
		item_id: guidance,
		version: 1,
		amount: 125,
		reason: "Example adjustment",
	};
	assert.equal(
		(await save(overridePath, { ...body, deal_id: progressDeal })).status,
		422,
	);
	await approve(guidance, 1);
	assert.equal(
		(await save(overridePath, { ...body, deal_id: progressDeal, amount: -10 }))
			.status,
		422,
	);
	assert.equal(
		(
			await save(overridePath, {
				...body,
				deal_id: progressDeal,
				client_party_id: client,
			})
		).status,
		400,
	);
	assert.equal(
		(await save(overridePath, { ...body, client_party_id: client })).status,
		200,
	);
	assert.equal(
		(await save(overridePath, { ...body, deal_id: progressDeal, amount: 130 }))
			.status,
		200,
	);
	await guidanceDraft(2, 140);
	await approve(guidance, 2);
	assert.equal(
		(await save(overridePath, { ...body, deal_id: refusalDeal })).status,
		422,
	);
	assert.deepEqual(
		(
			await db.query(
				`select client_party_id, deal_id, version, amount::int from playbook_override
			where item_id = $1 order by client_party_id nulls last`,
				[guidance],
			)
		).rows,
		[
			{ client_party_id: client, deal_id: null, version: 1, amount: 125 },
			{ client_party_id: null, deal_id: progressDeal, version: 1, amount: 130 },
		],
	);
});

test("a job acting for a partner cannot use the workflow save doors", async () => {
	for (const path of [
		todoPath(refusalDeal, "representation", "skip"),
		todoPath(refusalDeal, "executed_comp", "complete"),
		todoPath(refusalDeal, "executed_comp", "reopen"),
		overridePath,
	]) {
		const response = await save(path, {}, { job: "agent", for_user: "joe" });
		assert.equal(response.status, 403);
		assert.partialDeepStrictEqual(await response.json(), {
			error: "AUTHORIZATION_REFUSED",
		});
	}
});

test("the Plan still shows the eleven fallback to-dos without an approved workflow", async () => {
	const response = await request(
		partner,
		`deals/${fallbackDeal}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	const detail = await response.json();
	assert.partialDeepStrictEqual(detail, {
		checklist: { template_state: "deal_type_unknown" },
	});
	assert.ok(isArguments(detail));
	const { plan } = detail;
	assert.ok(isArguments(plan) && Array.isArray(plan.rows));
	assert.equal(
		plan.rows.filter((row: unknown) => isArguments(row) && row.kind === "todo")
			.length,
		11,
	);
});
