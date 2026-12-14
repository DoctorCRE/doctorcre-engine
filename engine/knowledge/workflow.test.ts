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
const resultsDeal = id(8);
const evidence = "The example requirements are now complete.";
const mail = (n: number) => ({
	activity_id: id(n),
	evidence,
	workflow_id: lease,
	version: 2,
});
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
			('${fallbackDeal}', 'Example fallback', 'build_to_suit', '${joe}'),
			('${resultsDeal}', 'Example results', 'lease', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${progressDeal}', '${client}', 'client');
		insert into party (id, kind, name) values ('${id(958)}', 'person', 'Other partner');
		insert into app_user (id, slug, is_account_partner) values ('${id(958)}', 'dell', true);
		insert into activity (id, kind, happened_at)
			select a, 'email', '2026-07-04T02:00:00Z' from unnest(array['${id(951)}','${id(952)}','${id(953)}','${id(954)}']::uuid[]) a;
		insert into email (activity_id,sender,subject,body,message_id)
			select id,'demo@example.test','Example requirements','${evidence}' || chr(10),id::text from activity where kind='email';
		insert into email_mailbox (activity_id,user_id) select activity_id,'${joe}' from email;
		insert into activity_about (activity_id,deal_id)
			select activity_id,case when activity_id = '${id(954)}' then '${resultsDeal}'::uuid else '${refusalDeal}'::uuid end from email;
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

async function resultStep(todo: string) {
	const {
		rows: [row],
	} = await db.query<{ step: Record<string, unknown> }>(
		`select step from jsonb_array_elements(workflow_plan_for_deal($1) -> 'steps') step
		where step ->> 'todo_key' = $2`,
		[resultsDeal, todo],
	);
	assert.ok(row);
	return row.step;
}

test("partners save, patch and clear a workflow result without changing task progress", async () => {
	const todo = "representation";
	const path = todoPath(resultsDeal, todo, "result");
	const summary = "Agreement reviewed";
	const detail =
		"Compared the signed agreement with the agreed terms.\nAll terms matched.";
	const response = await request(partner, `/api/engine${path}`, {
		method: "POST",
		body: JSON.stringify({
			idempotency_key: randomUUID(),
			result_summary: summary,
			result_detail: detail,
		}),
	});
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: summary,
		result_detail: detail,
		result_by: partner.user,
		finished_on: null,
	});
	const resultAt = (await resultStep(todo)).result_at;
	assert.ok(
		typeof resultAt === "string" && Number.isFinite(Date.parse(resultAt)),
	);

	await db.query(
		"update deal_todo_progress set settled = true where deal_id = $1 and todo_key = $2",
		[resultsDeal, todo],
	);
	assert.equal(
		(
			await save(todoPath(resultsDeal, todo, "skip"), {
				reason: "Example waiver",
			})
		).status,
		200,
	);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_at: resultAt,
	});
	assert.equal(
		(await save(path, { result_summary: "Agreement verified" })).status,
		200,
	);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: "Agreement verified",
		result_detail: detail,
		skip_reason: "Example waiver",
		settled: true,
	});
	assert.equal((await save(todoPath(resultsDeal, todo, "reopen"))).status, 200);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: "Agreement verified",
		result_detail: detail,
		skip_reason: null,
	});

	const concurrent = await Promise.all([
		save(path, { result_summary: "Agreement checked" }),
		save(path, { result_detail: "Checked the signature page." }),
	]);
	assert.deepEqual(
		concurrent.map(({ status }) => status),
		[200, 200],
	);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: "Agreement checked",
		result_detail: "Checked the signature page.",
	});
	assert.equal((await save(path, { result_summary: null })).status, 200);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: null,
		result_detail: "Checked the signature page.",
	});
	assert.equal((await save(path, { result_detail: null })).status, 200);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: null,
		result_detail: null,
		result_by: null,
		result_at: null,
	});
	const { rows } = await db.query<{ actions: string[] }>(
		`select array_agg(event ->> 'action') as actions from jsonb_array_elements(deal_todo_history($1)) event
		where event ->> 'todo_key' = $2`,
		[resultsDeal, todo],
	);
	assert.deepEqual(rows, [{ actions: ["reopened", "skipped"] }]);
});

test("the workflow result door refuses empty, blank, job and inapplicable writes", async () => {
	const path = todoPath(resultsDeal, "representation", "result");
	assert.equal((await save(path)).status, 400);
	assert.equal((await save(path, { result_detail: " \t\n" })).status, 400);
	assert.equal(
		(
			await save(
				path,
				{ result_summary: "Reviewed" },
				{ job: "agent", for_user: partner.user },
			)
		).status,
		403,
	);
	assert.equal(
		(
			await save(todoPath(resultsDeal, "example_readiness", "result"), {
				result_summary: "Reviewed",
			})
		).status,
		422,
	);
});

test("completion can save a result in the same save and can still omit it", async () => {
	const todo = "move_in";
	const step = { workflow_id: lease, version: 2 };
	const path = todoPath(resultsDeal, todo, "complete");
	assert.equal(
		(await save(path, { ...step, result_detail: " \t" })).status,
		400,
	);
	await db.query(`alter table deal_todo_progress add constraint example_result_refusal
		check (result_summary <> 'Example refused result')`);
	try {
		assert.equal(
			(await save(path, { ...step, result_summary: "Example refused result" }))
				.status,
			422,
		);
	} finally {
		await db.query(
			"alter table deal_todo_progress drop constraint example_result_refusal",
		);
	}
	assert.partialDeepStrictEqual(await resultStep(todo), { finished_on: null });
	const body = {
		...step,
		result_summary: "Move-in confirmed",
		result_detail: "Verified access.",
	};
	assert.equal((await save(path, body)).status, 200);
	const completed = await resultStep(todo);
	assert.ok(typeof completed.finished_on === "string");
	assert.partialDeepStrictEqual(completed, {
		result_summary: body.result_summary,
		result_detail: body.result_detail,
		result_by: partner.user,
		checked_by: partner.user,
	});
	assert.equal(
		(
			await save(todoPath(resultsDeal, todo, "result"), {
				result_summary: "Access confirmed",
			})
		).status,
		200,
	);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		finished_on: completed.finished_on,
		result_summary: "Access confirmed",
		result_detail: body.result_detail,
	});
	assert.equal((await save(todoPath(resultsDeal, todo, "reopen"))).status, 200);
	assert.equal(
		(await save(path, { ...step, result_detail: "Rechecked access." })).status,
		200,
	);
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: "Access confirmed",
		result_detail: "Rechecked access.",
	});
	assert.equal((await complete(resultsDeal, "executed_comp", 2)).status, 200);
	assert.partialDeepStrictEqual(await resultStep("executed_comp"), {
		result_summary: null,
		result_detail: null,
	});
});

test("the database validates results and exposes them only to a direct partner", async () => {
	const todo = "market_survey";
	const write = (summary: string, detail: string) =>
		db.query("select write_deal_todo_result($1, $2, $3, $4)", [
			resultsDeal,
			todo,
			summary,
			detail,
		]);
	await assert.rejects(write(" \t\n", "Compared listings."), { code: "23514" });
	await assert.rejects(write("Survey complete", " \t\n"), { code: "23514" });
	await write("Survey complete", "Compared listings.");
	assert.partialDeepStrictEqual(await resultStep(todo), {
		result_summary: "Survey complete",
		result_detail: "Compared listings.",
		result_by: partner.user,
	});
	await db.query("begin");
	try {
		await db.query(
			"set local role engine_reader; set local engine.user_id = ''; set local engine.job = 'workflow_suggestions'",
		);
		assert.partialDeepStrictEqual(await resultStep(todo), {
			result_summary: null,
			result_detail: null,
			result_by: null,
			result_at: null,
		});
		await assert.rejects(write("Not permitted", "Not permitted."), {
			code: "42501",
		});
	} finally {
		await db.query("rollback");
	}
	await db.query("begin");
	try {
		await db.query(
			"set local role engine; set local engine.job = 'workflow_suggestions'",
		);
		await assert.rejects(write("Not permitted", "Not permitted."), {
			code: "23514",
		});
	} finally {
		await db.query("rollback");
	}
});

const proofAs = async (deal: string, user: string) => {
	const response = await request(
		{ user },
		`deals/${deal}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	const detail = await response.json();
	assert.ok(isArguments(detail));
	const board = await request({ user }, `deals/${deal}/workflow-playbook`, {
		method: "GET",
	});
	assert.equal(board.status, 200);
	// Activity has its own shared filing rules. No private source may leak through the playbook.
	return JSON.stringify({
		checklist: detail.checklist,
		plan: detail.plan,
		graph: await board.json(),
	});
};

test("the mail job saves partial and dated results, replays, and retains the first completion", async () => {
	const job = { job: "mail_capture", for_user: "joe" };
	const todo = "requirements";
	const path = todoPath(refusalDeal, todo, "result").slice(1);
	const update = {
		...mail(951),
		idempotency_key: randomUUID(),
		result_summary: "Two requirements confirmed",
		result_detail: "The example practice confirmed parking and floor area.",
	};
	const [status, body] = await jobSave(job, path, update);
	assert.equal(status, 200, JSON.stringify(body));
	assert.deepEqual(body, {
		deal_id: refusalDeal,
		todo_key: todo,
		status: "saved",
		completed: false,
	});
	const read = async () =>
		(
			await db.query(
				`select completed_at, result_summary, result_detail, changed_by_job
				from deal_todo_progress where deal_id = $1 and todo_key = $2`,
				[refusalDeal, todo],
			)
		).rows[0];
	assert.deepEqual(await read(), {
		completed_at: null,
		result_summary: update.result_summary,
		result_detail: update.result_detail,
		changed_by_job: job.job,
	});
	const completion = {
		...update,
		...mail(952),
		idempotency_key: randomUUID(),
		completed: true,
		completed_on: "2026-07-03",
	};
	assert.deepEqual(await jobSave(job, path, completion), [
		200,
		{ ...body, completed: true },
	]);
	const completedAt = new Date("2026-07-03T05:00:00Z");
	assert.deepEqual((await read()).completed_at, completedAt);
	assert.deepEqual(
		await jobSave(job, path, {
			...update,
			...mail(953),
			idempotency_key: randomUUID(),
			result_summary: "Parking count updated",
			completed: false,
		}),
		[
			200,
			{ deal_id: refusalDeal, todo_key: todo, status: "completion_preserved" },
		],
	);
	assert.deepEqual(await jobSave({ job: job.job }, path, completion), [
		200,
		{ ...body, completed: true, replayed: true },
	]);
	assert.partialDeepStrictEqual(await read(), {
		completed_at: completedAt,
		result_summary: completion.result_summary,
	});
	const mine = await proofAs(refusalDeal, "joe");
	assert.ok(mine.includes(evidence));
	assert.ok(mine.includes("workflow_email"));
	assert.ok(mine.includes("mail_reported"));
	const other = await proofAs(refusalDeal, "dell");
	assert.ok(!other.includes(evidence) && !other.includes(id(952)));
	assert.deepEqual(
		await jobSave(job, path, { ...completion, idempotency_key: randomUUID() }),
		[200, { ...body, completed: true, status: "already_recorded" }],
	);
	assert.equal(
		(
			await db.query(
				"select count(*)::int as n from deal_todo_mail_proof where todo_key='requirements'",
			)
		).rows[0].n,
		2,
	);
	for (const changes of [
		{ evidence: "This statement was invented." },
		{ activity_id: id(959) },
		{ activity_id: id(954) },
		{ version: 1 },
		{ completed_on: "2026-07-04" },
	]) {
		const [refused] = await jobSave(job, path, {
			...completion,
			...changes,
			idempotency_key: randomUUID(),
		});
		assert.ok(refused === 409 || refused === 422, String(refused));
	}
});

test("the mail job cannot complete representation from an unsigned agreement", async () => {
	const job = { job: "mail_capture", for_user: "joe" };
	const deal = id(9);
	const todo = "representation";
	await db.query(`
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example agreement deal', 'lease', '${joe}');
		insert into document_kind (slug, label) values
			('representation_agreement', 'Representation agreement'),
			('signed_representation_agreement', 'Signed representation agreement');
		insert into document (id, deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, created_at)
		values ('${id(10)}', '${deal}', 'Example agreement.pdf', 'deal_documents', 'example/sent', 'application/pdf',
			repeat('a', 64), 10, 'representation_agreement', '2026-12-01');
		set engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values
			('${id(961)}', 'email', '2026-12-01T16:00:00Z'), ('${id(962)}', 'email', '2026-12-02T16:00:00Z');
		insert into email (activity_id, sender, subject, body, message_id)
			select id, 'demo@example.test', 'Example agreement', '${evidence}', id::text
			from activity where id in ('${id(961)}', '${id(962)}');
		insert into email_mailbox (activity_id, user_id) values ('${id(961)}', '${joe}'), ('${id(962)}', '${joe}');
		insert into activity_about (activity_id, deal_id) values ('${id(961)}', '${deal}'), ('${id(962)}', '${deal}');
		set engine.job = '';
	`);
	const complete = (source: number) =>
		jobSave(job, todoPath(deal, todo, "result").slice(1), {
			...mail(source),
			idempotency_key: randomUUID(),
			result_summary: "Agreement attached",
			result_detail: "The email attached the example agreement.",
			completed: true,
		});
	const completedAt = async () =>
		(
			await db.query(
				"select completed_at from deal_todo_progress where deal_id = $1 and todo_key = $2",
				[deal, todo],
			)
		).rows[0]?.completed_at;
	assert.deepEqual(await complete(961), [
		200,
		{ deal_id: deal, todo_key: todo, status: "saved", completed: false },
	]);
	assert.equal(await completedAt(), null);
	await db.query(`
		insert into document (id, deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, created_at)
		values ('${id(11)}', '${deal}', 'Example signed agreement.pdf', 'deal_documents', 'example/signed', 'application/pdf',
			repeat('b', 64), 10, 'signed_representation_agreement', '2026-12-01');
	`);
	assert.deepEqual(await complete(962), [
		200,
		{ deal_id: deal, todo_key: todo, status: "saved", completed: true },
	]);
	assert.ok(await completedAt());
});

test("the mail job preserves skipped and partner-edited tasks and refuses inapplicable results", async () => {
	const job = { job: "mail_capture", for_user: "joe" };
	const skipped = "representation";
	const edited = "executed_comp";
	assert.equal(
		(
			await save(todoPath(refusalDeal, skipped, "skip"), {
				reason: "Example exception",
			})
		).status,
		200,
	);
	assert.equal(
		(
			await save(todoPath(refusalDeal, edited, "result"), {
				result_summary: "Partner verified",
			})
		).status,
		200,
	);
	const request = (todo: string, fields: object = {}, caller = job) =>
		jobSave(caller, todoPath(refusalDeal, todo, "result").slice(1), {
			...mail(951),
			idempotency_key: randomUUID(),
			result_summary: "Email summary",
			result_detail: "The email confirmed the example step.",
			completed: true,
			...fields,
		});
	for (const { todo, status } of [
		{ todo: skipped, status: "skipped_preserved" },
		{ todo: edited, status: "partner_preserved" },
	]) {
		assert.deepEqual(await request(todo), [
			200,
			{ deal_id: refusalDeal, todo_key: todo, status },
		]);
	}
	const { rows } = await db.query(
		`select todo_key, skip_reason, result_summary, completed_at from deal_todo_progress
			where deal_id = $1 and todo_key in ($2, $3) order by todo_key`,
		[refusalDeal, skipped, edited],
	);
	assert.deepEqual(rows, [
		{
			todo_key: edited,
			skip_reason: null,
			result_summary: "Partner verified",
			completed_at: null,
		},
		{
			todo_key: skipped,
			skip_reason: "Example exception",
			result_summary: null,
			completed_at: null,
		},
	]);
	assert.equal((await request("example_readiness"))[0], 422);
	assert.equal((await request(edited, {}, { ...job, job: "agent" }))[0], 403);
	assert.equal(
		(
			await jobSave(job, todoPath(id(999), edited, "result").slice(1), {
				...mail(951),
				idempotency_key: randomUUID(),
				result_summary: "Email summary",
				result_detail: "The email confirmed the example step.",
			})
		)[0],
		404,
	);
	for (const invalid of [
		{ result_summary: " " },
		{ result_summary: "a".repeat(301) },
		{ result_detail: "" },
		{ result_detail: "a".repeat(2001) },
		{ completed: "true" },
		{ completed_on: "2026-02-30" },
	]) {
		assert.equal(
			(await request(edited, invalid))[0],
			400,
			JSON.stringify(invalid),
		);
	}
});

test("the mail door refuses a request from before the source fields and saves nothing", async () => {
	const job = { job: "mail_capture", for_user: "joe" };
	const todo = "loi_submission";
	const read = async () =>
		(
			await db.query(
				"select * from deal_todo_progress where deal_id = $1 and todo_key = $2",
				[refusalDeal, todo],
			)
		).rows;
	const before = await read();
	const [status, body] = await jobSave(
		job,
		todoPath(refusalDeal, todo, "result").slice(1),
		{
			idempotency_key: randomUUID(),
			result_summary: "Letter sent",
			result_detail: "The example letter of intent was sent.",
			completed: true,
			completed_on: "2026-07-03",
		},
	);
	assert.equal(status, 400);
	assert.partialDeepStrictEqual(body, {
		error: "missing_required",
		fields: ["activity_id", "workflow_id", "version", "evidence"],
	});
	assert.deepEqual(await read(), before);
});

test("the mail job keeps the verbatim quote out of shared result text for the other partner and after unfiling", async () => {
	const job = { job: "mail_capture", for_user: "joe" };
	const todo = "market_survey";
	const path = todoPath(refusalDeal, todo, "result").slice(1);
	for (const fields of [
		{ result_detail: evidence },
		{ result_summary: evidence },
		{ result_detail: `The email said "${evidence}" and little else.` },
		{ result_summary: evidence.toUpperCase() },
		{ evidence: `${evidence}\n`, result_summary: evidence },
		{ evidence: `${evidence}\n`, result_detail: evidence },
		{ evidence: `\n${evidence}\n`, result_detail: `Said "${evidence}"` },
	]) {
		const [status, body] = await jobSave(job, path, {
			...mail(951),
			idempotency_key: randomUUID(),
			result_summary: "Requirements confirmed",
			result_detail: "The example practice finished its requirements.",
			...fields,
		});
		assert.equal(status, 422, JSON.stringify(fields));
		assert.partialDeepStrictEqual(body, {
			error: "invalid_field_value",
			fields: ["result_summary", "result_detail"],
		});
	}
	assert.equal(
		(
			await db.query(
				"select count(*)::int as n from deal_todo_progress where deal_id = $1 and todo_key = $2",
				[refusalDeal, todo],
			)
		).rows[0].n,
		0,
	);
	const [saved] = await jobSave(job, path, {
		...mail(951),
		idempotency_key: randomUUID(),
		result_summary: "Requirements confirmed",
		result_detail: "The example practice finished its requirements.",
	});
	assert.equal(saved, 200);
	const refile =
		"update activity_about set deal_id = $2 where activity_id = $1";
	await db.query(refile, [id(951), fallbackDeal]);
	try {
		assert.ok(
			!(await proofAs(refusalDeal, "dell")).includes(evidence),
			"dell after unfiling",
		);
	} finally {
		await db.query(refile, [id(951), refusalDeal]);
	}
	assert.ok(!(await proofAs(refusalDeal, "dell")).includes(evidence), "dell");
});

test("a mail report keeps conflicting invoice dates visible on the live playbook", async () => {
	const job = { job: "mail_capture", for_user: "joe" };
	const todo = "invoice_recorded";
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into commission (deal_id) values ('${resultsDeal}');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${resultsDeal}', '2026-06-01');
		insert into commission_payment (id, deal_id, amount, invoiced_on)
			values ('${id(970)}', '${resultsDeal}', 500, '2026-06-09');
		commit;`);
	const status = async () => {
		const response = await request(
			partner,
			`deals/${resultsDeal}/workflow-playbook`,
			{ method: "GET" },
		);
		assert.equal(response.status, 200);
		const { deal } = (await response.json()) as {
			deal: {
				progress: Record<
					string,
					{
						status: string;
						settlement?: { state: string };
						mail_proof?: object[];
					}
				>;
			};
		};
		return deal.progress[todo];
	};
	const before = await status();
	assert.equal(before?.status, "open");
	assert.equal(before?.settlement?.state, "conflict");
	const [saved] = await jobSave(
		job,
		todoPath(resultsDeal, todo, "result").slice(1),
		{
			...mail(954),
			idempotency_key: randomUUID(),
			result_summary: "Invoice sent",
			result_detail: "The example invoice went to the practice.",
			completed: true,
			completed_on: "2026-07-03",
		},
	);
	assert.equal(saved, 200);
	const after = await status();
	assert.equal(after?.status, "open");
	assert.equal(after?.settlement?.state, "conflict");
	assert.equal(after?.mail_proof?.length, 1);
	const detail = await proofAs(resultsDeal, "joe");
	assert.ok(detail.includes('"state":"conflict"'));
	assert.ok(!detail.includes("mail_reported"));
});

test("the result migration adds the columns to an existing workflow and can run twice", async () => {
	const migration = (await readSchema("add-deal-todo-results.sql")).replace(
		/^begin;$|^commit;$/gm,
		"",
	);
	await db.query("begin");
	try {
		await db.query(`
			create or replace function workflow_plan_for_deal(wanted_deal uuid) returns jsonb
				language sql stable security definer return null::jsonb;
			drop function write_deal_todo_result(uuid, text, text, text);
			alter table deal_todo_progress drop column result_summary, drop column result_detail;
		`);
		await db.query(migration);
		await db.query(
			"select write_deal_todo_result($1, 'requirements', 'Intake reviewed', 'Checked all fields.')",
			[resultsDeal],
		);
		await db.query(migration);
		assert.partialDeepStrictEqual(await resultStep("requirements"), {
			result_summary: "Intake reviewed",
			result_detail: "Checked all fields.",
			result_by: partner.user,
		});
	} finally {
		await db.query("rollback");
	}
});
