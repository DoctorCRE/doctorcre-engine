import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const staff = id(3);
const deal = id(10);
const REDACTED = [
	"notes",
	"skip_reason",
	"result_summary",
	"result_detail",
	"result_by",
	"result_at",
	"skip_by",
	"checked_by",
] as const;

// The plan before the viewer was read once: every row asked who was looking, seven times (#3230).
const PER_ROW_VIEWER_PLAN = `create or replace function workflow_plan_per_row_viewer(wanted_deal uuid) returns jsonb
language sql stable security definer
begin atomic
	select jsonb_build_object(
		'id', w.id, 'version', r.version, 'selector', w.selector, 'deal_kind', w.deal_kind,
		'forecast_kind', case when w.selector = 'renewal' then 'renewal' else w.deal_kind end,
		'state', case when not cutover.active then 'approval_pending'
			when r.version is not null then 'current'
			when exists (select from knowledge_revision past where past.item_id = w.id
				and past.status in ('approved', 'retired') and past.effective_on <= knowledge_business_day())
			then 'unavailable' else 'approval_pending' end,
		'steps', case when r.version is null then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object(
			'todo_key', s.todo_key, 'phase', s.phase, 'position', s.position, 'label', s.label,
			'completion_mode', todo.completion_mode,
			'track', s.track,
			'notes', case when knowledge_partner() is not null then s.notes end,
			'skipped', p.skip_reason is not null,
			'skip_reason', case when knowledge_partner() is not null then p.skip_reason end,
			'result_summary', case when knowledge_partner() is not null then p.result_summary end,
			'result_detail', case when knowledge_partner() is not null then p.result_detail end,
			'result_by', attribution.result_by,
			'result_at', attribution.result_at,
			'finished_on', (p.completed_at at time zone 'America/Chicago')::date,
			'skip_by', checks.skip_by,
			'checked_by', coalesce(checker.slug, checks.checked_by),
			'legacy_attestation', p.completed_at is not null and todo.completion_mode = 'evidence' and completion.id is null,
			'settled', coalesce(p.settled, false))
			order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
				'due_diligence', 'closing', 'closed'], s.phase), s.position), '[]')
		from workflow_steps_for_deal(wanted_deal) selected
		join playbook_step s on (s.workflow_id, s.version, s.todo_key) =
			(selected.workflow_id, selected.version, selected.todo_key)
		join todo on todo.key = s.todo_key
		left join deal_todo_progress p on (p.deal_id, p.todo_key) = (wanted_deal, s.todo_key)
		left join playbook_completion completion on knowledge_partner() is not null and
			(completion.deal_id, completion.todo_key, completion.completed_at) = (p.deal_id, p.todo_key, p.completed_at)
		left join app_user checker on checker.id = completion.changed_by_user_id
		left join lateral (
			select (array_agg(u.slug order by c.id desc) filter (where c.new_value ->> 'skip_reason' = p.skip_reason))[1] as skip_by,
				(array_agg(coalesce(u.slug, c.changed_by_job) order by c.id desc)
					filter (where (c.new_value ->> 'completed_at')::timestamptz = p.completed_at))[1] as checked_by
			from change c left join app_user u on u.id = c.changed_by_user_id
			where knowledge_partner() is not null and (p.skip_reason is not null or p.completed_at is not null)
				and c.table_name = 'deal_todo_progress'
				and c.record = jsonb_build_object('deal_id', p.deal_id, 'todo_key', p.todo_key)
		) checks on true
		left join lateral (
			select coalesce(u.slug, c.changed_by_job) as result_by, c.changed_at as result_at
			from change c left join app_user u on u.id = c.changed_by_user_id
			where knowledge_partner() is not null and (p.result_summary is not null or p.result_detail is not null)
				and c.table_name = 'deal_todo_progress'
				and c.record = jsonb_build_object('deal_id', p.deal_id, 'todo_key', p.todo_key)
				and (c.new_value ->> 'result_summary' is not null or c.new_value ->> 'result_detail' is not null)
			order by c.id desc limit 1
		) attribution on true) end
	)
	from workflow_for_deal(wanted_deal) w
	cross join (select workflow_calendar_active() as active) cutover
	left join lateral current_knowledge_revision(w.id) r on cutover.active;
end;
alter function workflow_plan_per_row_viewer(uuid) set search_path = pg_catalog, next, pg_temp`;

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

const viewAs = (user: string, job = "") =>
	db.query(
		`select set_config('engine.user_id', $1, false), set_config('engine.job', $2, false)`,
		[user, job],
	);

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
			('other', 'Other');
		select seed_knowledge_workflows();
		update playbook_step set notes = 'Example note for ' || todo_key;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example partner'), ('${dell}', 'person', 'Example second partner'),
			('${staff}', 'person', 'Example staff member');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${staff}', 'staff', false);
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example lease', 'lease', '${joe}');
	`);
	const workflows = await db.query<{ id: string }>("select id from workflow");
	await viewAs(joe);
	for (const { id: workflow } of workflows.rows) {
		await decide(workflow, 1, "draft", "proposed");
		await decide(workflow, 1, "proposed", "approved");
	}
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	const { rows: checked } = await db.query<{ todo_key: string }>(
		`select s.todo_key from workflow_steps_for_deal($1) s join todo t on t.key = s.todo_key
		where t.completion_mode = 'partner_checked' order by s.todo_key limit 3`,
		[deal],
	);
	const { rows: others } = await db.query<{ todo_key: string }>(
		`select s.todo_key from workflow_steps_for_deal($1) s join todo t on t.key = s.todo_key
		where t.completion_mode <> 'partner_checked' order by s.todo_key limit 3`,
		[deal],
	);
	assert.ok(
		checked.length >= 2 && others.length >= 3,
		"the lease plan has steps to touch",
	);
	const {
		rows: [workflow],
	} = await db.query<{ workflow_id: string; version: number }>(
		"select workflow_id, version from workflow_steps_for_deal($1) limit 1",
		[deal],
	);
	assert.ok(workflow);
	await db.query(`select complete_deal_todo($1, $2, $3, $4)`, [
		deal,
		workflow.workflow_id,
		workflow.version,
		checked[0]?.todo_key,
	]);
	await db.query(`select write_deal_todo_skip($1, $2, 'Example waiver')`, [
		deal,
		others[0]?.todo_key,
	]);
	await db.query(
		`select write_deal_todo_result($1, $2, 'Example summary', 'Example detail')`,
		[deal, others[1]?.todo_key],
	);
	await db.query(PER_ROW_VIEWER_PLAN);
});

after(cleanup);

type Step = Record<string, unknown> & { todo_key: string };
const plan = async (fn: string) => {
	const {
		rows: [row],
	} = await db.query<{ plan: { steps: Step[] } | null }>(
		`select ${fn}($1) as plan`,
		[deal],
	);
	assert.ok(row);
	return row.plan;
};
const stepsOf = async (fn: string) => {
	const found = await plan(fn);
	assert.ok(found);
	return found.steps;
};
const viewers = [
	["a partner", joe, ""],
	["the other partner", dell, ""],
	["the workflow suggestions job", "", "workflow_suggestions"],
	["the attention alerts job acting for a partner", joe, "attention_alerts"],
	["a user who is not a partner", staff, ""],
	["nobody signed in", "", ""],
] as const;

test("a partner sees the notes, skip, result and who did what", async () => {
	await viewAs(joe);
	const steps = await stepsOf("workflow_plan_for_deal");
	assert.equal(steps.length, 19);
	assert.ok(
		steps.every((step) => step.notes === `Example note for ${step.todo_key}`),
	);
	const skipped = steps.filter((step) => step.skipped);
	assert.partialDeepStrictEqual(skipped, [
		{ skip_reason: "Example waiver", skip_by: "joe" },
	]);
	const result = steps.filter((step) => step.result_summary);
	assert.partialDeepStrictEqual(result, [
		{
			result_summary: "Example summary",
			result_detail: "Example detail",
			result_by: "joe",
		},
	]);
	assert.equal(typeof result[0]?.result_at, "string");
	const finished = steps.filter((step) => step.finished_on);
	assert.partialDeepStrictEqual(finished, [{ checked_by: "joe" }]);
});

for (const [name, user, job] of viewers.slice(2, 4)) {
	test(`${name} gets no partner-only field`, async () => {
		await viewAs(user, job);
		const steps = await stepsOf("workflow_plan_for_deal");
		assert.equal(steps.length, 19);
		for (const step of steps)
			for (const field of REDACTED)
				assert.equal(step[field], null, `${step.todo_key} ${field}`);
		assert.equal(steps.filter((step) => step.skipped).length, 1);
		assert.equal(steps.filter((step) => step.finished_on).length, 1);
	});
}

test("a user who is not a partner, or nobody, gets no plan", async () => {
	for (const [, user, job] of viewers.slice(4)) {
		await viewAs(user, job);
		assert.equal(await plan("workflow_plan_for_deal"), null);
	}
});

test("every viewer gets exactly the plan the per-row reads gave", async () => {
	for (const [name, user, job] of viewers) {
		await viewAs(user, job);
		assert.deepEqual(
			await plan("workflow_plan_for_deal"),
			await plan("workflow_plan_per_row_viewer"),
			name,
		);
	}
});

test("a full plan resolves its revision once for the header and once for step selection", async () => {
	await viewAs(joe);
	await db.query("begin; set local track_functions = 'all'");
	try {
		assert.equal((await stepsOf("workflow_plan_for_deal")).length, 19);
		const {
			rows: [row],
		} = await db.query<{ calls: number }>(`
			select calls::int from pg_stat_xact_user_functions
			where funcid = 'next.current_knowledge_revision(uuid, date)'::regprocedure
		`);
		assert.equal(row?.calls, 2);
	} finally {
		await db.query("rollback");
	}
});

async function viewerChecks(fn: string) {
	await viewAs(joe);
	await db.query("set track_functions = 'all'");
	const calls = async () => {
		await db.query("select pg_stat_force_next_flush()");
		await db.query("select pg_stat_clear_snapshot()");
		const {
			rows: [row],
		} = await db.query<{ calls: string | null }>(
			`select calls::text from pg_stat_user_functions where funcname = 'knowledge_partner'`,
		);
		return Number(row?.calls ?? 0);
	};
	const before = await calls();
	await db.query(`select ${fn}($1)`, [deal]);
	const total = (await calls()) - before;
	await db.query("reset track_functions");
	return total;
}

test("the plan asks who is looking once, not for every step", async () => {
	const perRow = await viewerChecks("workflow_plan_per_row_viewer");
	assert.ok(perRow > 19 * 5, `${perRow} reads`);
	const once = await viewerChecks("workflow_plan_for_deal");
	assert.ok(once < 19, `${once} reads`);
});

async function buffers(fn: string) {
	const {
		rows: [row],
	} = await db.query<{ "QUERY PLAN": { Plan: Record<string, number> }[] }>(
		`explain (analyze, buffers, format json) select ${fn}($1)`,
		[deal],
	);
	const node = row?.["QUERY PLAN"][0]?.Plan;
	assert.ok(node);
	return (node["Shared Hit Blocks"] ?? 0) + (node["Shared Read Blocks"] ?? 0);
}

test("one read of the viewer takes far fewer buffers", async () => {
	await viewAs(joe);
	await buffers("workflow_plan_for_deal");
	const once = await buffers("workflow_plan_for_deal");
	const perRow = await buffers("workflow_plan_per_row_viewer");
	assert.ok(once * 2 < perRow, `${once} buffers against ${perRow}`);
});

const definition = async () =>
	(
		await db.query(`select pg_get_functiondef(oid) as body, proconfig, proacl::text as acl,
			prosecdef, provolatile, prolang from pg_proc where oid = 'workflow_plan_for_deal(uuid)'::regprocedure`)
	).rows;

test("the migration installs the single read, keeps the grants and replays", async () => {
	const fresh = await definition();
	await db.query(
		PER_ROW_VIEWER_PLAN.replaceAll(
			"workflow_plan_per_row_viewer",
			"workflow_plan_for_deal",
		),
	);
	assert.notDeepEqual(await definition(), fresh);
	const migration = await readSchema("optimize-workflow-plan-viewer.sql");
	for (const run of [1, 2]) {
		await db.query(migration);
		assert.deepEqual(await definition(), fresh, `migration run ${run}`);
	}
	assert.equal(
		(
			await db.query(`select has_function_privilege('engine_reader', 'workflow_plan_for_deal(uuid)', 'execute') as reader,
				has_function_privilege('public', 'workflow_plan_for_deal(uuid)', 'execute') as everyone`)
		).rows[0]?.everyone,
		false,
	);
});
