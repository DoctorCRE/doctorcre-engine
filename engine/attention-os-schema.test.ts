import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import { readReleasedAttention } from "./attention-sweeps.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup } = copyTest();
const id = (suffix: number) =>
	`00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const a = id(1);
const b = id(2);
const outsider = id(3);
const deal = id(4);
const call = id(5);
const proposal = id(6);
const ask = id(7);
const window = "2026-12-02T14:00:00Z";
const readAt = "2026-12-02T14:05:00Z";
const token = "A".repeat(43);

before(async () => {
	await setup();
});
after(cleanup);

const seed = `
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B'), ('${outsider}', 'person', 'Example C');
		insert into app_user (id, slug, is_account_partner) values ('${a}', 'partner_a', true), ('${b}', 'partner_b', true), ('${outsider}', 'example', default);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${a}');
		insert into user_preference (user_id, time_zone) values ('${a}', 'America/Chicago');
		set local engine.user_id = '${a}';
		insert into activity (id, kind, happened_at) values ('${call}', 'call', '${window}');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, what, evidence, proposed_by_job)
		values ('${proposal}', 'log_call', '${call}', 'call', '${deal}', 'Example call note', 'Example evidence', 'old_system');
		set local engine.job = '';
`;

async function fixture(t: TestContext) {
	await db.query("begin");
	t.after(() => db.query("rollback").then(() => {}));
	await db.query(seed);
}

async function refuses(
	sql: string,
	failure: { code?: string; constraint?: string },
) {
	await db.query("savepoint expected_refusal");
	await assert.rejects(db.query(sql), failure);
	await db.query("rollback to expected_refusal; release expected_refusal");
}

async function rows(sql: string) {
	return (await db.query(sql)).rows;
}

function assignAsk(
	id: string,
	source: string,
	author: string,
	recipient: string,
	target: string | null,
) {
	return `insert into partner_ask (id, proposal_id, author_id, recipient_id, target_kind, deal_id)
		values ('${id}', '${source}', '${author}', '${recipient}',
		${target ? `'deal', '${target}'` : "'proposal', null"})`;
}

async function handoff(source: string, target: string | null = deal) {
	await db.query(
		`update proposal set ball_user_id = '${b}' where id = '${source}'`,
	);
	await db.query(assignAsk(ask, source, a, b, target));
	await db.query(
		"set constraints require_handoff_ask immediate; set constraints require_handoff_ask deferred",
	);
}

test("sweep times default to three Central clocks and refuse invalid array shapes", async (t) => {
	await fixture(t);
	assert.deepEqual(await rows("select sweep_times from user_preference"), [
		{ sweep_times: ["08:00:00", "12:30:00", "16:30:00"] },
	]);
	await db.query("set local role engine");
	for (const value of [
		"'{}'",
		"'{08:00,09:00,10:00,11:00,12:00}'",
		"'{08:00,08:00}'",
		"'{09:00,08:00}'",
		"'{08:00,NULL}'",
		"'{08:00:00.5}'",
		"'{24:00}'",
		"'{{08:00},{09:00}}'",
		"'[0:0]={08:00}'",
	]) {
		await refuses(`update user_preference set sweep_times = ${value}`, {
			constraint: "user_preference_sweep_times_check",
		});
	}
	await refuses("update user_preference set sweep_times = null", {
		code: "23502",
	});
	await db.query(
		"update user_preference set sweep_times = '{00:00,08:00,12:30,23:59}'",
	);
	assert.deepEqual(await rows("select sweep_times from user_preference"), [
		{ sweep_times: ["00:00:00", "08:00:00", "12:30:00", "23:59:00"] },
	]);
	assert.deepEqual(
		await rows("select sweep_holds_enabled from user_preference"),
		[{ sweep_holds_enabled: false }],
	);
	await refuses("update user_preference set sweep_holds_enabled = null", {
		code: "23502",
	});
	await db.query("update user_preference set sweep_holds_enabled = true");
	assert.deepEqual(
		await rows("select sweep_holds_enabled from user_preference"),
		[{ sweep_holds_enabled: true }],
	);
});

test("Central sweep windows use the earlier repeated instant and the first valid instant after a gap", async () => {
	assert.deepEqual(
		await rows(`select
		attention_sweep_window('2026-11-01', '01:30')::text as repeated,
		attention_sweep_window('2026-03-08', '02:15')::text as gap,
		attention_sweep_window('2026-03-08', '08:00')::text as usual`),
		[
			{
				repeated: "2026-11-01 06:30:00+00",
				gap: "2026-03-08 08:00:00+00",
				usual: "2026-03-08 13:00:00+00",
			},
		],
	);
});

test("authorized routing preserves a handoff and hides inaccessible sources", async (t) => {
	await fixture(t);
	const mail = id(10);
	const filing = id(11);
	const unassigned = id(12);
	await db.query(`
		set local engine.job = 'mail_capture';
		insert into party_email (party_id, address, label) values
			('${b}', 'b1@example.test', 'work'), ('${b}', 'b2@example.test', 'work'), ('${a}', 'a@example.test', 'work');
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', '${window}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${mail}', '<routing@example.test>', 'sender@example.test', 'Example subject', 'Example body');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${a}'), ('${mail}', '${b}');
		insert into email_recipient (activity_id, position, address, kind) values
			('${mail}', 0, 'b1@example.test', 'to'), ('${mail}', 1, 'b2@example.test', 'to'), ('${mail}', 2, 'a@example.test', 'cc');
		insert into proposal (id, kind, activity_kind, activity_id, evidence, proposed_by_job)
		values ('${filing}', 'possible_new_deal', 'email', '${mail}', 'Example evidence', 'mail_capture');
		delete from email_mailbox where user_id = '${b}';
		insert into proposal (id, kind, activity_kind, activity_id, evidence, proposed_by_job, deal_id)
		values ('${unassigned}', 'file_to_deal', 'email', '${mail}', 'Example evidence', 'mail_capture', '${deal}');
		set local engine.job = '';
	`);
	assert.deepEqual(
		await rows(`
		select ball_user_id, routing_revision from proposal where id = '${filing}'
	`),
		[{ ball_user_id: a, routing_revision: "1" }],
	);
	assert.deepEqual(
		await rows(`select id, attention_proposal_holder(p) as holder from proposal p
		where id in ('${filing}', '${unassigned}') order by id`),
		[
			{ id: filing, holder: a },
			{ id: unassigned, holder: a },
		],
	);
	await refuses(
		`update proposal set routing_revision = -1 where id = '${proposal}'`,
		{
			constraint: "proposal_routing_revision_check",
		},
	);
	await db.query("set local role engine");
	await refuses(
		`update proposal set ball_user_id = '${outsider}' where id = '${proposal}'`,
		{
			constraint: "proposal_handoff",
		},
	);
	await handoff(proposal);
	await db.query(`update deal set owner_user_id = '${b}' where id = '${deal}';
		update deal set owner_user_id = '${a}' where id = '${deal}'; set local role engine_reader;`);
	assert.deepEqual(
		await rows(`select proposal_id, ball_user_id, routing_revision from attention_proposal_routes()
		where proposal_id = '${proposal}'`),
		[{ proposal_id: proposal, ball_user_id: b, routing_revision: "1" }],
	);
	await db.query(`set local engine.user_id = '${b}'`);
	assert.deepEqual(
		await rows(
			`select proposal_id from attention_proposal_routes() order by proposal_id`,
		),
		[{ proposal_id: proposal }],
	);
	await refuses("select proposal_partner_can_route(null::proposal, null)", {
		code: "42501",
	});
	await db.query(
		`reset role; set local engine.job = 'mail_capture'; delete from email_mailbox where user_id = '${a}';`,
	);
	assert.deepEqual(
		await rows(
			`select attention_proposal_holder(p) as holder from proposal p where id = '${filing}'`,
		),
		[{ holder: null }],
	);
});

const routeMail = {
	both: id(101),
	a: id(102),
	b: id(103),
	none: id(104),
	deleted: id(105),
};
const routeMeeting = { byA: id(111), forB: id(112), byOutsider: id(113) };
const routeNote = id(121);
const routeStep = { a: id(131), b: id(132), done: id(133) };
const routeBalls = { a, b, outsider, none: null };

type RouteSource = {
	label: string;
	kind: string;
	activity?: [string, string];
	lead?: {
		status: string;
		source: string;
		user: string;
		message: string;
	};
	step?: string;
	proposedBy?: string;
	changedFor?: string | null;
	status?: string;
};

const sqlValue = (value: string | null | undefined) =>
	value == null ? "null" : `'${value}'`;

const partnerName = (user: string | null) =>
	user === a ? "a" : user === b ? "b" : "nobody";

function routeSources(): RouteSource[] {
	const mailJobs: [string, string][] = [
		["mail_capture", a],
		["old_system", a],
		["old_system", b],
	];
	const mail = Object.entries(routeMail).flatMap(([key, activity]) =>
		mailJobs.map(([proposedBy, changedFor]) => ({
			label: `email ${key} by ${proposedBy} for ${partnerName(changedFor)}`,
			kind: "file_to_deal",
			activity: [activity, "email"] as [string, string],
			proposedBy,
			changedFor,
		})),
	);
	const meetings = Object.entries(routeMeeting).flatMap(([key, activity]) =>
		[null, a, b].map((changedFor) => ({
			label: `meeting ${key} for ${partnerName(changedFor)}`,
			kind: "next_step",
			activity: [activity, "meeting"] as [string, string],
			changedFor,
		})),
	);
	const steps = Object.entries(routeStep).map(([key, step]) => ({
		label: `step ${key} note`,
		kind: "next_step_done",
		activity: [routeNote, "note"] as [string, string],
		step,
	}));
	const leadStates: [string, string, string, string, string][] = [
		["lead a in mailbox a", "unreviewed", "outlook-intake", a, "a"],
		["lead a in mailbox b", "unreviewed", "outlook-intake", a, "b"],
		["lead a without mail", "unreviewed", "outlook-intake", a, "missing"],
		["lead b in both mailboxes", "unreviewed", "outlook-intake", b, "both"],
		["lead a declined", "declined", "outlook-intake", a, "missing"],
		["lead a from another source", "unreviewed", "other-intake", a, "missing"],
	];
	const leads = leadStates.map(([label, status, source, user, message]) => ({
		label,
		kind: "email_lead",
		lead: { status, source, user, message },
	}));
	return [
		...mail,
		...meetings,
		...steps,
		...leads,
		{ label: "call", kind: "log_call", activity: [call, "call"] },
		{
			label: "step b meeting forB",
			kind: "next_step_done",
			activity: [routeMeeting.forB, "meeting"],
			step: routeStep.b,
		},
		{
			label: "dismissed email both",
			kind: "file_to_deal",
			activity: [routeMail.both, "email"],
			status: "dismissed",
		},
	];
}

function routeProposalSql(sources: RouteSource[], copies = 1) {
	const proposals: string[] = [];
	const candidates: string[] = [];
	let n = 0;
	for (let copy = 0; copy < copies; copy++)
		for (const source of sources)
			for (const [ballName, ball] of Object.entries(routeBalls)) {
				const proposalId = id(10_000 + ++n);
				const candidate = source.lead && id(50_000 + n);
				const label = `${source.label} / ball ${ballName}${copy ? ` / copy ${copy}` : ""}`;
				if (source.lead)
					candidates.push(`('${candidate}', '${source.lead.source}', 'route-${n}',
						jsonb_build_object('message_id', '<route-${source.lead.message}@example.test>'), 'Example lead',
						'Example qualification', '${source.lead.status}',
						${source.lead.status === "declined" ? "'Example reason'" : "null"}, 'mail_capture', '${source.lead.user}', '${window}')`);
				const decided = source.status === "dismissed";
				proposals.push(`('${proposalId}', '${source.kind}', ${sqlValue(source.activity?.[0])},
					${sqlValue(source.activity?.[1])}, ${sqlValue(candidate)}, ${source.lead ? "null" : `'${id(30_000 + n)}'`},
					${sqlValue(source.step)}, ${source.step ? `'${window}'` : "null"},
					${source.kind === "next_step" || source.kind === "log_call" ? "'Example step'" : "null"},
					'${label}', '${source.proposedBy ?? "old_system"}', 'old_system', ${sqlValue(source.changedFor)}, '${window}',
					${sqlValue(ball)}, '${source.status ?? "pending"}', ${decided ? `'${a}', '${window}'` : "null, null"})`);
			}
	return `
		${
			candidates.length
				? `insert into candidate (id, source, source_key, source_row, name, qualification, status, reason,
			changed_by_job, changed_for_user_id, changed_at) values ${candidates.join(",\n")};`
				: ""
		}
		insert into proposal (id, kind, activity_id, activity_kind, candidate_id, deal_id, next_step_id, step_seen_at, what,
			evidence, proposed_by_job, changed_by_job, changed_for_user_id, changed_at, ball_user_id, status,
			decided_by_user_id, decided_at) values ${proposals.join(",\n")};`;
}

// Replica mode skips routing triggers and foreign keys, so each proposal keeps the exact holder and source state written here.
async function routingStates(t: TestContext, copies = 1) {
	await fixture(t);
	const mailboxes: [string, string[]][] = [
		[routeMail.both, [a, b]],
		[routeMail.a, [a]],
		[routeMail.b, [b]],
		[routeMail.none, []],
		[routeMail.deleted, []],
	];
	await db.query(`
		set local session_replication_role = replica;
		insert into activity (id, kind, happened_at, changed_at, changed_by_user_id, changed_by_job, changed_for_user_id) values
			${Object.values(routeMail)
				.map(
					(mail) =>
						`('${mail}', 'email', '${window}', '${window}', null, 'mail_capture', null)`,
				)
				.join(", ")},
			('${routeMeeting.byA}', 'meeting', '${window}', '${window}', '${a}', null, null),
			('${routeMeeting.forB}', 'meeting', '${window}', '${window}', null, 'old_system', '${b}'),
			('${routeMeeting.byOutsider}', 'meeting', '${window}', '${window}', '${outsider}', null, null),
			('${routeNote}', 'note', '${window}', '${window}', '${a}', null, null);
		insert into email (activity_id, message_id, sender, subject, body, changed_at, changed_by_job) values
			${Object.entries(routeMail)
				.map(
					([key, mail]) =>
						`('${mail}', '<route-${key}@example.test>', 'sender@example.test', 'Example subject', 'Example body', '${window}', 'mail_capture')`,
				)
				.join(", ")};
		insert into email_mailbox (activity_id, user_id, changed_at, changed_by_job) values
			${mailboxes
				.flatMap(([mail, users]) =>
					users.map(
						(user) => `('${mail}', '${user}', '${window}', 'mail_capture')`,
					),
				)
				.join(", ")};
		insert into change (table_name, record, action, changed_at, changed_by_job)
		values ('email_mailbox', jsonb_build_object('activity_id', '${routeMail.deleted}', 'user_id', '${a}'), 'delete', '${window}', 'mail_capture');
		insert into next_step (id, deal_id, what, resolution, owner_party_id, changed_at, changed_by_job) values
			('${routeStep.a}', '${deal}', 'Example step', null, '${a}', '${window}', 'old_system'),
			('${routeStep.b}', '${deal}', 'Example step', null, '${b}', '${window}', 'old_system'),
			('${routeStep.done}', '${deal}', 'Example step', 'done', '${a}', '${window}', 'old_system');
		${routeProposalSql(routeSources(), copies)}
		set local session_replication_role = origin;
	`);
}

const referenceRoutes = `select p.id as proposal_id, p.deal_id, p.ball_user_id, p.routing_revision
	from proposal p
	where p.status = 'pending' and proposal_partner_can_route(p, knowledge_partner())
		and proposal_partner_can_route(p, p.ball_user_id)`;

async function routedLabels(routes: string) {
	return (
		await rows(`select p.evidence, r.* from (${routes}) r join proposal p on p.id = r.proposal_id
			order by p.evidence collate "C"`)
	).map(({ evidence, ...route }) => ({ evidence, ...route }));
}

async function viewAs(user: string | null, job = "") {
	await db.query(
		"select set_config('engine.user_id', $1, true), set_config('engine.job', $2, true)",
		[user ?? "", job],
	);
}

test("routes match both partners' route checks across every source, step and handoff branch", async (t) => {
	await routingStates(t);
	const viewers: [string, string | null, string][] = [
		["a", a, ""],
		["b", b, ""],
		["outsider", outsider, ""],
		["nobody", null, ""],
		["a in a job", a, "mail_capture"],
	];
	const routed: Record<string, string[]> = {};
	for (const [name, user, job] of viewers) {
		await viewAs(user, job);
		const actual = await routedLabels(
			"select * from attention_proposal_routes()",
		);
		assert.deepEqual(actual, await routedLabels(referenceRoutes), name);
		routed[name] = actual.map(({ evidence }) => evidence);
	}
	assert.deepEqual(routed, {
		a: [
			"Example evidence",
			"call / ball a",
			"call / ball b",
			"email a by mail_capture for a / ball a",
			"email a by old_system for a / ball a",
			"email a by old_system for b / ball a",
			"email both by mail_capture for a / ball a",
			"email both by mail_capture for a / ball b",
			"email both by old_system for a / ball a",
			"email both by old_system for a / ball b",
			"email both by old_system for b / ball a",
			"email both by old_system for b / ball b",
			"email none by old_system for a / ball a",
			"lead a in mailbox a / ball a",
			"lead a without mail / ball a",
			"meeting byA for a / ball a",
			"meeting byA for b / ball a",
			"meeting byA for b / ball b",
			"meeting byA for nobody / ball a",
			"meeting byOutsider for a / ball a",
			"meeting forB for a / ball a",
			"meeting forB for a / ball b",
			"step a note / ball a",
		],
		b: [
			"Example evidence",
			"call / ball a",
			"call / ball b",
			"email b by mail_capture for a / ball b",
			"email b by old_system for a / ball b",
			"email b by old_system for b / ball b",
			"email both by mail_capture for a / ball a",
			"email both by mail_capture for a / ball b",
			"email both by old_system for a / ball a",
			"email both by old_system for a / ball b",
			"email both by old_system for b / ball a",
			"email both by old_system for b / ball b",
			"email none by old_system for b / ball b",
			"lead b in both mailboxes / ball b",
			"meeting byA for b / ball a",
			"meeting byA for b / ball b",
			"meeting byOutsider for b / ball b",
			"meeting forB for a / ball a",
			"meeting forB for a / ball b",
			"meeting forB for b / ball b",
			"meeting forB for nobody / ball b",
			"step b meeting forB / ball b",
			"step b note / ball b",
		],
		outsider: [],
		nobody: [],
		"a in a job": [],
	});
});

test("routes the populated Home inbox with a tenth of the reference buffer reads", async (t) => {
	await routingStates(t, 4);
	await db.query(
		"analyze app_user, proposal, candidate, email, email_mailbox, change, activity, next_step",
	);
	await viewAs(a);
	const sharedBuffers = async (sql: string) => {
		// The first call plans the function bodies, and those catalog reads would swamp the routing reads.
		await db.query(sql);
		const [plan] =
			(
				await db.query<{ "QUERY PLAN": [{ Plan: Record<string, number> }] }>(
					`explain (analyze, buffers, format json) ${sql}`,
				)
			).rows[0]?.["QUERY PLAN"] ?? [];
		assert.ok(plan);
		return (
			(plan.Plan["Shared Hit Blocks"] ?? 0) +
			(plan.Plan["Shared Read Blocks"] ?? 0)
		);
	};
	const reference = await sharedBuffers(referenceRoutes);
	const routes = await sharedBuffers(
		"select * from attention_proposal_routes()",
	);
	assert.ok(routes * 10 <= reference, `${routes} of ${reference} buffers`);
});

test("the route speedup migration reapplies with its definer settings and grants", async () => {
	const [next, attention, migration] = await Promise.all([
		readSchema("next.sql"),
		readSchema("add-attention-os.sql"),
		readSchema("optimize-attention-proposal-routes.sql"),
	]);
	const routes = (sql: string) => {
		const start = sql.indexOf(
			"create or replace function attention_proposal_routes()",
		);
		assert.ok(start >= 0);
		return sql.slice(start, sql.indexOf("\n$$;\n", start));
	};
	assert.equal(routes(attention), routes(next));
	assert.equal(routes(migration), routes(next));
	const definition = `select p.prosecdef, p.proconfig, p.prosrc,
		has_function_privilege('engine', p.oid, 'execute') as engine,
		has_function_privilege('engine_reader', p.oid, 'execute') as engine_reader,
		has_function_privilege('public', p.oid, 'execute') as public
		from pg_proc p where p.oid = 'attention_proposal_routes()'::regprocedure`;
	const [before] = await rows(definition);
	await db.query(migration);
	await db.query(migration);
	assert.deepEqual(await rows(definition), [before]);
	assert.deepEqual(
		{ ...before, prosrc: undefined },
		{
			prosecdef: true,
			proconfig: ["search_path=pg_catalog, next, pg_temp"],
			prosrc: undefined,
			engine: true,
			engine_reader: true,
			public: false,
		},
	);
});

test("the sweep holds opt-in migration reapplies with its column grant and trigger function", async () => {
	const [next, migration] = await Promise.all([
		readSchema("next.sql"),
		readSchema("add-sweep-holds-opt-in.sql"),
	]);
	const reconcile = (sql: string) => {
		const start = sql.indexOf(
			"create or replace function reconcile_proposal_release()",
		);
		assert.ok(start >= 0);
		return sql.slice(start, sql.indexOf("\nend $$;", start));
	};
	assert.equal(reconcile(migration), reconcile(next));
	const definition = `select p.prosecdef, p.proconfig, p.prosrc,
		has_function_privilege('public', p.oid, 'execute') as public,
		has_column_privilege('engine', 'user_preference', 'sweep_holds_enabled', 'update') as engine_update,
		has_column_privilege('engine', 'attention_release_assignment', 'unseen_when_immediate', 'insert') as engine_insert
		from pg_proc p where p.oid = 'reconcile_proposal_release()'::regprocedure`;
	const [before] = await rows(definition);
	await db.query(migration);
	await db.query(migration);
	assert.deepEqual(await rows(definition), [before]);
	assert.deepEqual(
		{ ...before, prosrc: undefined },
		{
			prosecdef: true,
			proconfig: ["search_path=pg_catalog, next, pg_temp"],
			prosrc: undefined,
			public: false,
			engine_update: true,
			engine_insert: true,
		},
	);
});

test("a handoff needs a matching ask and preserves the resolved ask on the return handoff", async (t) => {
	await fixture(t);
	await db.query("set local role engine");
	await refuses(
		`update proposal set ball_user_id = '${b}' where id = '${proposal}';
		set constraints require_handoff_ask immediate`,
		{ constraint: "proposal_handoff_requires_ask" },
	);
	await handoff(proposal);
	await refuses(assignAsk(id(8), proposal, a, b, deal), {
		constraint: "partner_ask_one_open_proposal",
	});
	await refuses(assignAsk(id(8), proposal, a, b, null), {
		constraint: "partner_ask_pending_proposal",
	});
	await db.query(`set local engine.user_id = '${b}'; update partner_ask set first_read_at = '${readAt}' where id = '${ask}';
		update proposal set ball_user_id = '${a}' where id = '${proposal}'`);
	await db.query(assignAsk(id(8), proposal, b, a, deal));
	await db.query("set constraints require_handoff_ask immediate; reset role");
	assert.deepEqual(
		await rows(`select recipient_id, first_read_at::text as first_read_at, resolved_at is not null as resolved
		from partner_ask order by id`),
		[
			{
				recipient_id: b,
				first_read_at: "2026-12-02 14:05:00+00",
				resolved: true,
			},
			{ recipient_id: a, first_read_at: null, resolved: false },
		],
	);
	assert.deepEqual(
		await rows("select ball_user_id, routing_revision from proposal"),
		[{ ball_user_id: a, routing_revision: "2" }],
	);
});

for (const status of ["accepted", "dismissed", "superseded", "withdrawn"]) {
	test(`moving a proposal to ${status} resolves its open ask in the same transaction`, async (t) => {
		await fixture(t);
		let source = proposal;
		let decision = proposal;
		let target: string | null = deal;
		if (status === "superseded") {
			const mail = id(10);
			source = id(11);
			decision = id(12);
			target = null;
			await db.query(`
				set local engine.job = 'mail_capture';
				insert into activity (id, kind, happened_at) values ('${mail}', 'email', '${window}');
				insert into email (activity_id, message_id, sender, subject, body)
				values ('${mail}', '<settlement@example.test>', 'sender@example.test', 'Example mail', 'Example body');
				insert into email_mailbox (activity_id, user_id) values ('${mail}', '${a}'), ('${mail}', '${b}');
				insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id) values
					('${source}', 'possible_new_deal', '${mail}', 'email', 'Example evidence', 'mail_capture', null),
					('${decision}', 'file_to_deal', '${mail}', 'email', 'Example evidence', 'mail_capture', '${deal}');
				set local engine.job = '';
			`);
		} else if (status === "withdrawn") {
			source = id(13);
			decision = source;
			await db.query(`
				set local engine.job = 'workflow_suggestions';
				insert into todo values ('example_check', 'partner_checked');
				insert into proposal (id, kind, todo_key, deal_id, what, evidence, proposed_by_job)
				values ('${source}', 'workflow_step', 'example_check', '${deal}', 'Example check', 'Example evidence', 'workflow_suggestions');
				set local engine.job = '';
			`);
		}
		await db.query("set local role engine");
		await handoff(source, target);
		await db.query(`set local engine.user_id = '${b}'`);
		if (status === "dismissed") {
			await db.query(
				`update partner_ask set first_read_at = '${readAt}' where id = '${ask}'`,
			);
		}
		if (status === "withdrawn") {
			await db.query(
				"set local engine.user_id = ''; set local engine.job = 'workflow_suggestions'",
			);
		}
		await db.query("savepoint before_decision");
		await db.query(
			`update proposal set status = '${status === "superseded" ? "dismissed" : status}' where id = '${decision}'`,
		);
		const observed = `select a.recipient_id, a.first_read_at is not null as read, a.resolved_at is not null as resolved, p.status
			from proposal p join partner_ask a on a.proposal_id = p.id where p.id = '${source}'`;
		await db.query("reset role");
		assert.deepEqual(await rows(observed), [
			{ recipient_id: b, read: status === "dismissed", resolved: true, status },
		]);
		await db.query("rollback to before_decision; reset role");
		assert.deepEqual(await rows(observed), [
			{
				recipient_id: b,
				read: status === "dismissed",
				resolved: false,
				status: "pending",
			},
		]);
	});
}

test("sweep reservation fences a retry-ready summary and rolls back as one unit", async (t) => {
	await fixture(t);
	const summary = id(21);
	const sweep = `reserve_attention_sweep('${a}', '${window}', '${window}', '${summary}')`;
	await db.query(`set local engine.job = 'morning_digest';
		insert into morning_digest_delivery (id, user_id, summary_on, scheduled_for, dedupe_key)
		values ('${summary}', '${a}', '2026-12-02', '${window}', 'example-summary')`);
	await db.query(`update morning_digest_delivery set push_state = 'retry_ready', push_payload = '{}',
		push_attempt_count = 1; set local role engine; savepoint before_reservation`);
	assert.deepEqual(await rows(`select ${sweep} as reserved`), [
		{ reserved: true },
	]);
	assert.deepEqual(
		await rows("select push_state from morning_digest_delivery"),
		[{ push_state: "combined" }],
	);
	await db.query("rollback to before_reservation");
	assert.deepEqual(
		await rows("select push_state from morning_digest_delivery"),
		[{ push_state: "retry_ready" }],
	);
	assert.deepEqual(
		await rows("select user_id from attention_sweep_delivery"),
		[],
	);
	assert.deepEqual(await rows(`select ${sweep} as reserved`), [
		{ reserved: true },
	]);
	await refuses(
		"update morning_digest_delivery set push_state = 'retry_ready', push_reserved_at = null",
		{
			constraint: "morning_digest_delivery_sweep",
		},
	);
	assert.deepEqual(
		await rows(
			`select reserve_attention_sweep('${a}', '${window}', '${window}') as reserved`,
		),
		[{ reserved: false }],
	);
});

test("source assignments preserve a fixed release and have partner-scoped reads", async (t) => {
	await fixture(t);
	const update = id(25);
	const assignment = `insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		values ('${a}', 'proposal', '${proposal}', 2, '${window}')`;
	await db.query(`set local role engine; ${assignment};
		insert into home_update (id, user_id, deal_id, what, held_until)
		values ('${update}', '${a}', '${deal}', 'Example held alert', '${window}')`);
	const homeAssignment = `insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		values ('${a}', 'home_update', '${update}', 2,`;
	await refuses(`${homeAssignment} '${window}')`, {
		constraint: "attention_release_assignment_check",
	});
	await db.query(`${homeAssignment} null)`);
	await refuses(assignment, {
		constraint: "attention_release_assignment_pkey",
	});
	await refuses("update attention_release_assignment set release_at = now()", {
		code: "42501",
	});
	await db.query(
		`update user_preference set sweep_times = '{09:00}'; set local role engine_reader;`,
	);
	assert.deepEqual(
		await rows(
			"select source_kind, release_at::text as release_at from attention_release_assignment order by source_kind",
		),
		[
			{ source_kind: "home_update", release_at: null },
			{ source_kind: "proposal", release_at: "2026-12-02 14:00:00+00" },
		],
	);
	await db.query(`set local engine.user_id = '${b}'`);
	assert.deepEqual(
		await rows("select source_id from attention_release_assignment"),
		[],
	);
});

test("grouped Doc events retain their window and cannot be reserved early", async (t) => {
	await fixture(t);
	const conversation = id(22);
	const event = id(23);
	await db.query(`
		insert into doc_conversation (id, owner_user_id) values ('${conversation}', '${a}');
		insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id)
		values ('${conversation}', '${a}', 'requirement_email', '${deal}');
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
		values ('${event}', '${conversation}', '${a}', 1, '${event}', 'example', 'Example question', 'answered', '{"kind":"clarification"}');
		insert into home_update (id, user_id, deal_id, kind, what, doc_conversation_id, doc_turn_id, event_key)
		values ('${event}', '${a}', '${deal}', 'doc_skill_question', 'Example Doc question',
			'${conversation}', '${event}', '${event}') on conflict (user_id, event_key) do nothing;
		set local role engine;
	`);
	assert.deepEqual(
		await rows(
			"select sweep_exempt, sweep_window_at from doc_skill_push_event",
		),
		[{ sweep_exempt: false, sweep_window_at: null }],
	);
	await refuses(
		`update doc_skill_push_event set sweep_window_at = '${window}'`,
		{
			constraint: "doc_skill_push_event_sweep_window",
		},
	);
	await db.query(`update doc_skill_push_event
		set sweep_window_at = '${window}', sweep_deliver_after = '${readAt}'`);
	await refuses("update doc_skill_push_event set sweep_exempt = true", {
		constraint: "doc_skill_push_event_sweep_window",
	});
	await refuses(`update doc_skill_push_event set reserved_at = '${window}'`, {
		constraint: "doc_skill_push_event_sweep_reservation",
	});
	await db.query("set local engine.job = 'morning_digest'");
	await refuses(`update doc_skill_push_event set reserved_at = '${window}'`, {
		constraint: "doc_skill_push_event_sweep_reservation",
	});
	assert.deepEqual(
		await rows(
			`select reserve_attention_sweep('${a}', '${window}', '${readAt}') as reserved`,
		),
		[{ reserved: true }],
	);
	await db.query(`update doc_skill_push_event set reserved_at = '${readAt}'`);
	assert.deepEqual(
		await rows(
			"select event_key, reserved_at::text as reserved_at from doc_skill_push_event",
		),
		[{ event_key: event, reserved_at: "2026-12-02 14:05:00+00" }],
	);
	await refuses("update doc_skill_push_event set reserved_at = null", {
		constraint: "doc_skill_push_event_sweep_reservation",
	});
});

test("visit receipts are canonical, owner-scoped, reusable and expire after exactly 24 hours", async (t) => {
	await fixture(t);
	const insert = (key: string, user = a) => `insert into record_visit_snapshot
		(token, user_id, record_kind, record_id, native_change_ids, imported_keys, snapshot_change_id, is_baseline)
		values ('${key}', '${user}', 'deal', '${deal}', '{7,19}', '{${id(24)}}', 19, true)`;
	const expired = `${"C".repeat(42)}A`;
	await db.query(insert(expired));
	await refuses(
		"update record_visit_snapshot set expires_at = created_at + interval '1 day 1 second'",
		{
			constraint: "record_visit_snapshot_lifetime",
		},
	);
	await db.query(
		"update record_visit_snapshot set created_at = now() - interval '48 hours', expires_at = now() - interval '24 hours'",
	);
	await db.query("set local role engine");
	for (const invalid of [
		"A".repeat(42),
		"A".repeat(44),
		`+${"A".repeat(42)}`,
		`${"A".repeat(42)}B`,
	]) {
		await refuses(insert(invalid), {
			constraint: "record_visit_snapshot_token_check",
		});
	}
	await refuses(insert(token, b), { code: "42501" });
	await refuses(insert(token).replace("'{7,19}'", "'{0,19}'"), {
		constraint: "record_visit_snapshot_native_change_ids_check",
	});
	await refuses(insert(token).replace("'{7,19}'", "'{7,NULL}'"), {
		constraint: "record_visit_snapshot_native_change_ids_check",
	});
	await refuses(insert(token).replace(`'{${id(24)}}'`, "'{NULL}'"), {
		constraint: "record_visit_snapshot_imported_keys_check",
	});
	await db.query(insert(token));
	for (let read = 0; read < 2; read++) {
		assert.deepEqual(
			await rows(
				"select token, native_change_ids, imported_keys, extract(epoch from expires_at - created_at)::int as seconds from record_visit_snapshot",
			),
			[
				{
					token,
					native_change_ids: ["7", "19"],
					imported_keys: [id(24)],
					seconds: 86400,
				},
			],
		);
	}
	await db.query(`set local engine.user_id = '${b}'`);
	assert.deepEqual(await rows("select token from record_visit_snapshot"), []);
	assert.deepEqual(
		await rows("select prune_record_visit_snapshots() as pruned"),
		[{ pruned: 0 }],
	);
	await db.query(`set local engine.user_id = '${a}'`);
	assert.deepEqual(
		await rows("select prune_record_visit_snapshots() as pruned"),
		[{ pruned: 1 }],
	);
	await db.query("set local role engine_reader");
	await refuses("select token from record_visit_snapshot", { code: "42501" });
	await refuses("select prune_record_visit_snapshots()", { code: "42501" });
});

const preUpgrade = copyTest();
let preUpgradeMigration: Promise<string> | undefined;
after(() => preUpgradeMigration && preUpgrade.cleanup());

async function preparePreUpgrade() {
	const [schema, attentionMigration, sweepHoldsMigration] = await Promise.all([
		readSchema("next.sql"),
		readSchema("add-attention-os.sql"),
		readSchema("add-sweep-holds-opt-in.sql"),
	]);
	const migration = `${attentionMigration}\n${sweepHoldsMigration}`;
	const section = schema.indexOf("-- Partner Attention OS.");
	// Rewind only attention. Home still needs the independent inquiry schema.
	const following = schema.indexOf("-- Exact ontology pins.");
	assert.ok(section > 0 && following > section);
	await preUpgrade.setup();
	const { db } = preUpgrade;
	await db.query("drop schema next_partner cascade");
	await db.query("drop schema next cascade");
	await db.query("create schema next");
	await db.query(schema.slice(0, section) + schema.slice(following));
	// PostgreSQL requires the template to have no connected sessions.
	await db.end();
	return migration;
}

async function beforeAttentionUpgrade(t: TestContext) {
	preUpgradeMigration ??= preparePreUpgrade();
	const migration = await preUpgradeMigration;
	const previous = doorTest({ template: preUpgrade.database });
	await previous.setup();
	t.after(previous.cleanup);
	return { previous, db: previous.db, migration };
}

test("the populated upgrade backfills once and preserves stamps, marks and held alerts", async (t) => {
	const { previous, db, migration } = await beforeAttentionUpgrade(t);
	const mail = id(25);
	const legacyDraft = id(26);
	await db.query(`begin; ${seed}
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until)
		values ('${a}', '${proposal}', 'snoozed', '${readAt}');
		insert into home_update (user_id, deal_id, what, held_until)
		values ('${a}', '${deal}', 'Example held alert', '${window}');
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', '${window}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${mail}', '<legacy@example.test>', 'sender@example.test', 'Example legacy mail', 'Example body');
		insert into activity_about (activity_id, deal_id) values ('${mail}', '${deal}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
		values ('${legacyDraft}', '${mail}', '${a}', 'old_system', 'Example legacy reply', 'Example body', 'Example evidence');
		commit;
	`);
	const home = (path: string) =>
		previous.request(
			{ user: "partner_a" },
			path,
			{},
			{
				HOME_INBOX_READ_SCHEMA: "next",
			},
		);
	const readHistory = async () =>
		(
			await db.query(`
		select p.changed_for_user_id, p.changed_at, (select count(*) from change) as changes,
			(select snoozed_until from home_mark) as snoozed_until,
			(select held_until from home_update) as held_until
		from proposal p
	`)
		).rows;
	const before = await readHistory();
	for (let pass = 0; pass < 2; pass++) {
		await db.query(migration);
		const card = await home(`home/cards/reply_draft:${legacyDraft}`);
		assert.equal(card.status, 200, await card.text());
		const dashboard = await home(
			"home/inbox?view=dashboard&contract=home-inbox.v6",
		);
		assert.equal(dashboard.status, 200);
		assert.match(
			await dashboard.text(),
			new RegExp(`reply_draft:${legacyDraft}`),
		);
		assert.deepEqual(await readHistory(), before);
		assert.deepEqual(
			(await db.query("select ball_user_id, routing_revision from proposal"))
				.rows,
			[{ ball_user_id: a, routing_revision: "0" }],
		);
		assert.deepEqual(
			(
				await db.query(`
			select recipient_id, source_kind, source_id, tier, release_at from attention_release_assignment
		`)
			).rows,
			[
				{
					recipient_id: a,
					source_kind: "proposal",
					source_id: proposal,
					tier: 2,
					release_at: null,
				},
			],
		);
	}
});

test("old Worker writes after pre-apply appear once as released and explicit holds still wait", async (t) => {
	const { previous, db, migration } = await beforeAttentionUpgrade(t);
	await db.query(`begin; ${seed} commit;`);
	await db.query(migration);
	const mail = id(25);
	const draft = id(26);
	const routine = id(27);
	const heldMail = id(28);
	const heldDraft = id(29);
	const heldProposal = id(30);
	const sharedMail = id(31);
	const rerouted = id(32);
	const release = "2026-12-02T18:30:00Z";
	await db.query(`begin;
		set local engine.job = 'old_system';
		set local engine.user_id = '${a}';
		insert into activity (id, kind, happened_at)
		values ('${mail}', 'email', '${window}'), ('${heldMail}', 'email', '${window}'), ('${sharedMail}', 'email', '${window}');
		insert into email (activity_id, message_id, sender, subject, body)
		select id, id || '@example.test', 'sender@example.test', 'Example mail', 'Example body'
		from activity where id in ('${mail}', '${heldMail}', '${sharedMail}');
		insert into activity_about (activity_id, party_id)
		values ('${mail}', '${outsider}'), ('${heldMail}', '${outsider}'), ('${sharedMail}', '${outsider}');
		insert into email_mailbox (activity_id, user_id)
		values ('${mail}', '${a}'), ('${heldMail}', '${a}'), ('${sharedMail}', '${a}'), ('${sharedMail}', '${b}');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, what, evidence, proposed_by_job, created_at)
		values
			('${routine}', 'next_step', '${mail}', 'email', '${deal}', 'Review plans', 'Example evidence', 'old_system', '${window}'),
			('${heldProposal}', 'next_step', '${heldMail}', 'email', '${deal}', 'Review costs', 'Example evidence', 'old_system', '${window}'),
			('${rerouted}', 'possible_new_deal', '${sharedMail}', 'email', null, null, 'Example evidence', 'old_system', '${window}');
		delete from email_mailbox where activity_id = '${sharedMail}' and user_id = '${a}';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence, created_at)
		values
			('${draft}', '${mail}', '${a}', 'old_system', 'Example reply', 'Example body', 'Example evidence', '${window}'),
			('${heldDraft}', '${heldMail}', '${a}', 'old_system', 'Example reply', 'Example body', 'Example evidence', '${window}');
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		values ('${a}', 'proposal', '${heldProposal}', 2, '${release}'),
			('${a}', 'reply_draft', '${heldDraft}', 2, '${release}');
		commit;
	`);
	const read = (at: string, user = "partner_a") =>
		nextPartnerRead(previous.readerUrl, user, async (tx, partner) => {
			assert.ok(partner);
			const items = await readReleasedAttention(tx, partner, at, 2);
			return items
				.filter(({ source_id }) => source_id !== proposal)
				.map(({ source_id, unseen }) => [source_id, unseen]);
		});
	const alreadyReleased = [
		[draft, false],
		[routine, false],
	];
	assert.deepEqual(await read(readAt), alreadyReleased);
	assert.deepEqual(await read(readAt, "partner_b"), [[rerouted, false]]);
	await db.query(migration);
	assert.deepEqual(await read(readAt), alreadyReleased);
	assert.deepEqual(await read(readAt, "partner_b"), [[rerouted, false]]);
	assert.deepEqual(await read(release), [
		...alreadyReleased,
		[heldDraft, true],
		[heldProposal, true],
	]);
});

test("pre-apply keeps legacy filing settlement and new Worker decisions scope it to the holder", async (t) => {
	const { previous, db, migration } = await beforeAttentionUpgrade(t);
	await db.query(`begin; ${seed}
		set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${id(31)}', 'Other example deal', '${b}');
		commit;
	`);
	await db.query(migration);
	for (const newWorker of [false, true]) {
		const mail = randomUUID();
		const clicked = randomUUID();
		const alternative = randomUUID();
		await db.query(`begin;
			set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values ('${mail}', 'email', '${window}');
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${mail}', '${mail}@example.test', 'sender@example.test', 'Example mail', 'Example body');
			insert into activity_about (activity_id, party_id) values ('${mail}', '${outsider}');
			insert into email_mailbox (activity_id, user_id) values ('${mail}', '${a}'), ('${mail}', '${b}');
			insert into proposal (id, kind, activity_id, activity_kind, deal_id, evidence, proposed_by_job)
			values
				('${clicked}', 'possible_new_deal', '${mail}', 'email', null, 'Example evidence', 'old_system'),
				('${alternative}', 'file_to_deal', '${mail}', 'email', '${id(31)}', 'Example evidence', 'old_system');
			commit;
		`);
		if (newWorker) {
			const [status, body] = await previous.save(
				{ user: "partner_a" },
				`proposals/${clicked}/decision`,
				{ idempotency_key: randomUUID(), decision: "dismiss" },
			);
			assert.equal(status, 200, JSON.stringify(body));
		} else {
			await db.query(`begin;
				set local role engine;
				set local engine.user_id = '${a}';
				update proposal set status = 'dismissed' where id = '${clicked}';
				commit;
			`);
		}
		const { rows } = await db.query(
			"select ball_user_id, status from proposal where id = $1",
			[alternative],
		);
		assert.deepEqual(rows, [
			{ ball_user_id: b, status: newWorker ? "pending" : "superseded" },
		]);
	}
});

test("a hold whose step ended before upgrade returns its stale-step refusal only to the authorized note or meeting owner", async (t) => {
	const { previous, db, migration } = await beforeAttentionUpgrade(t);
	await db.query(`begin; ${seed} commit;`);
	const holds = ["note", "meeting", "call"].map((kind) => ({
		kind,
		proposal: randomUUID(),
		deal: randomUUID(),
		step: randomUUID(),
		activity: randomUUID(),
	}));
	for (const hold of holds) {
		await db.query(`begin;
			set local engine.job = 'old_system';
			set local engine.user_id = '${a}';
			insert into deal (id, name, owner_user_id) values ('${hold.deal}', 'Example ${hold.kind} deal', '${a}');
			insert into activity (id, kind, happened_at) values ('${hold.activity}', '${hold.kind}', '${window}');
			insert into activity_about (activity_id, deal_id) values ('${hold.activity}', '${hold.deal}');
			insert into next_step (id, deal_id, owner_party_id, what, due_on)
			values ('${hold.step}', '${hold.deal}', '${a}', 'Review plans', '2026-12-01');
			insert into proposal (id, kind, activity_id, activity_kind, deal_id, next_step_id, evidence, proposed_by_job)
			values ('${hold.proposal}', 'next_step_done', '${hold.activity}', '${hold.kind}', '${hold.deal}', '${hold.step}', 'Example evidence', 'old_system');
			set local engine.job = '';
			select complete_next_step('${hold.step}', clock_timestamp(), null);
			commit;
		`);
	}
	await db.query(migration);
	for (const hold of holds) {
		const { rows } = await db.query(
			"select status, ball_user_id from proposal where id = $1",
			[hold.proposal],
		);
		assert.deepEqual(rows, [{ status: "pending", ball_user_id: null }]);
		for (const user of ["partner_a", "partner_b"]) {
			const [status, body] = await previous.save(
				{ user },
				`proposals/${hold.proposal}/decision`,
				{ idempotency_key: randomUUID(), decision: "accept" },
			);
			if (user === "partner_a" && hold.kind !== "call") {
				assert.deepEqual([status, body.rule], [422, "proposal_step_changed"]);
			} else {
				assert.deepEqual([status, body.error], [404, "not_found"]);
			}
		}
	}
});
