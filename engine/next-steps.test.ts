import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { StepChangeRequest } from "../shared/deals.ts";
import { PARTNERS } from "./clients/read.ts";
import { nextSteps } from "./next-steps.ts";
import { isArguments } from "./save-door.ts";
import { PRE_PARTY_MAIL_FILING, readSchema } from "./test-copy.ts";
import { type Caller, doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ALEX, BLAIR, CLIENT, CADENCE_CLIENT, DEAL, PROPERTY] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(10),
	id(11),
];
const OLD_ROLES = [
	{ kind: "lead", id: id(20), party_id: id(30) },
	{ kind: "client", id: id(21), party_id: id(31) },
	{ kind: "vendor", id: id(22), party_id: id(32) },
] as const;
const OTHER_SOURCE_VENDOR_ID = id(23);
const ITEM = {
	title: "Example plan sent",
	bullets: ["First example point"],
	source_ref: "example:call",
};
const REPLACEMENT_DEAL = id(13);
const [coverJoe, coverDell] = [id(14), id(15)];
// The dated facts the old system writes on a post-call item, which the copy keeps.
const FACTS = [
	{ date: null, kind: "call", text: "Example first fact" },
	{ date: "2025-01-01", kind: "call", text: "Example second fact" },
];

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into job values ('cadence', 'Example cadence'), ('call_capture', 'Example call capture');
		insert into party (id, kind, name) values ('${ALEX}', 'person', 'Alex Example'),
			('${BLAIR}', 'person', 'Blair Example'), ('${CLIENT}', 'company', 'Example Clinic'),
			('${CADENCE_CLIENT}', 'company', 'Example Practice'),
			('${coverJoe}', 'person', 'Example Joe'), ('${coverDell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${ALEX}', 'alex', default), ('${BLAIR}', 'blair', default),
			('${coverJoe}', 'joe', true), ('${coverDell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example Deal', '${ALEX}'),
			('${REPLACEMENT_DEAL}', 'Example Replacement Deal', '${ALEX}');
		insert into property (id, address) values ('${PROPERTY}', 'Example Property');
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client'), ('vendor', 'Vendor');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		${OLD_ROLES.map(
			({ kind, id, party_id }) => `
			insert into party (id, kind, name, how_found)
			values ('${party_id}', 'company', 'Example ${kind}', 'inbound');
			insert into party_role (party_id, role, stage)
			values ('${party_id}', '${kind}', ${kind === "lead" ? "'new'" : "null"});
			${kind === "client" ? `insert into client (party_id) values ('${party_id}');` : ""}
			insert into outside_id (source, value, party_id)
			values ('old_system', '${id}', '${party_id}');`,
		).join("")}
		insert into outside_id (source, value, party_id)
		values ('other_source', '${OTHER_SOURCE_VENDOR_ID}', '${OLD_ROLES[2].party_id}');
		commit;`);
});
after(cleanup);

const seen = async (step: unknown) =>
	Number(
		(
			await db.query(
				`select coalesce(max(id), 0) as id from change
				where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)`,
				[step],
			)
		).rows[0].id,
	);

const stepNow = async (step: unknown) =>
	(
		await db.query(
			`select s.what, s.owner_party_id, s.due_on::text, s.hold_until::text, s.item_title, s.item_bullets, s.status, s.resolution_reason,
				s.done_at is not null as done, s.resolved_at is not null as resolved, s.resolution_event_id,
				by_user.slug as by_user, s.changed_by_job as by_job, for_user.slug as for_user
			from next_step s
			left join app_user by_user on by_user.id = s.changed_by_user_id
			left join app_user for_user on for_user.id = s.changed_for_user_id
			where s.id = $1`,
			[step],
		)
	).rows[0];

const create = (caller: Caller, args: object) =>
	save(caller, "next-steps", { idempotency_key: randomUUID(), ...args });

for (const { caller, what, expected } of [
	{
		caller: { job: "agent", for_user: "alex" },
		what: "Site visit with A. Example | Example Co, Tue Oct 27 4:30 PM",
		expected:
			"Follow up on the Oct 27 meeting: Site visit with A. Example | Example Co",
	},
	{
		caller: { job: "agent" },
		what: "Example review, Mon Jan 1 12:00 AM",
		expected: "Follow up on the Jan 1 meeting: Example review",
	},
	{
		caller: { job: "agent", for_user: "alex" },
		what: "Example review, Tue Oct 07 4:30 PM",
		expected: "Follow up on the Oct 07 meeting: Example review",
	},
	{
		caller: { job: "agent", for_user: "alex" },
		what: "Review $1, $2 and $3 | Example Co, Tue Oct 27 4:30 PM",
		expected:
			"Follow up on the Oct 27 meeting: Review $1, $2 and $3 | Example Co",
	},
	{
		caller: { user: "alex" },
		what: "Site visit with A. Example | Example Co, Tue Oct 27 4:30 PM",
		expected: undefined,
	},
	...[
		"Example review, Oct 27 4:30 PM",
		"Example review, Tue Oct 27 16:30 PM",
		"Example review Tue Oct 27 4:30 PM",
		"Example review, Tue Oct 27 4:30 PM, bring plans",
		"Example review, Tue Oct 32 4:30 PM",
		"Example review, Tue Oct 27 0:30 PM",
		"Example review, Tue Oct 27 4:60 PM",
		"Example review, Tue Oct 27 4:30 PM\n",
		"Call the example clinic",
	].map((what) => ({
		caller: { job: "agent", for_user: "alex" },
		what,
		expected: undefined,
	})),
]) {
	test(`next step wording for ${JSON.stringify(caller)} and ${JSON.stringify(what)}`, async () => {
		const [status, answer] = await create(caller, {
			property_id: PROPERTY,
			what,
		});
		const stored = expected ?? what;
		assert.equal(status, 201);
		assert.equal((await stepNow(answer.next_step_id)).what, stored);
		const { rows } = await db.query(
			"select what from home_next_step where id = $1",
			[answer.next_step_id],
		);
		assert.deepEqual(rows, [{ what: stored }]);
	});
}

async function newStep(args: object = {}) {
	const deal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal ' || '${deal}', '${ALEX}'); commit;`);
	const [status, body] = await create(
		{ user: "alex" },
		{ deal_id: deal, what: "Call the example clinic", ...args },
	);
	assert.equal(status, 201);
	return String(body.next_step_id);
}

const act = async (step: string, door: string, args: object) =>
	save({ user: "alex" }, `next-steps/${step}/${door}`, {
		idempotency_key: randomUUID(),
		...((door === "end" || door === "reopen") && {
			base_version: await seen(step),
		}),
		...args,
	});

test("a call-produced step keeps its source and leaves Home when completed", async () => {
	const callId = id(12);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values ('${callId}', 'call', '2025-01-01');
		insert into activity_about (activity_id, deal_id) values ('${callId}', '${DEAL}'); commit;`);
	const caller = { job: "call_capture", for_user: "alex" };
	const call = { activity_id: callId, evidence_quote: "Please send the plan." };
	const [wrongDeal] = await create(caller, {
		party_id: CLIENT,
		what: "Send the plan",
		call,
	});
	assert.equal(wrongDeal, 422);
	const [status, step] = await create(caller, {
		deal_id: DEAL,
		what: "Send the plan",
		call,
	});
	assert.equal(status, 201);
	const read = () =>
		db.query(
			"select call_activity_id, call_evidence_quote from home_next_step where id = $1",
			[step.next_step_id],
		);
	assert.deepEqual((await read()).rows, [
		{ call_activity_id: callId, call_evidence_quote: call.evidence_quote },
	]);
	assert.equal(
		(await act(String(step.next_step_id), "end", { resolution: "done" }))[0],
		200,
	);
	assert.equal((await read()).rowCount, 0);
	assert.equal((await act(String(step.next_step_id), "reopen", {}))[0], 200);
	assert.equal((await read()).rowCount, 1);
	assert.equal(
		(await act(String(step.next_step_id), "end", { resolution: "done" }))[0],
		200,
	);
});

test("the assistant completes its sponsoring owner's ordinary step on a named deal", async () => {
	const next_step_id = await newStep({ hold_until: "2035-01-01" });
	const {
		rows: [step],
	} = await db.query("select deal_id from next_step where id = $1", [
		next_step_id,
	]);
	const args = { idempotency_key: randomUUID(), deal_id: step.deal_id };
	const agent = { job: "agent", for_user: "alex" };
	const created = await Promise.all([
		create(
			{ user: "blair" },
			{ deal_id: step.deal_id, what: "Ask the lender" },
		),
		create(
			{ user: "alex" },
			{ deal_id: step.deal_id, what: "Gather example files", item: ITEM },
		),
	]);
	assert.deepEqual(
		created.map(([status]) => status),
		[201, 201],
	);
	const complete = (key: string) =>
		save(agent, "next-steps/complete", { ...args, idempotency_key: key });
	const answer = { next_step_id, status: "done" };
	assert.deepEqual(await complete(args.idempotency_key), [200, answer]);
	assert.deepEqual(await complete(args.idempotency_key), [
		200,
		{ ...answer, replayed: true },
	]);
	const done = await stepNow(next_step_id);
	assert.deepEqual(
		[done.done, done.by_job, done.for_user],
		[true, "agent", "alex"],
	);
	const [status, body] = await complete(randomUUID());
	assert.deepEqual([status, body.error], [409, "no_open_step"]);
	const { rows } = await db.query(
		"select status, count(*)::int from next_step where deal_id = $1 group by status order by status",
		[step.deal_id],
	);
	assert.deepEqual(rows, [
		{ status: "done", count: 1 },
		{ status: "open", count: 2 },
	]);
});

test("a completion naming both a deal and a party returns 400", async () => {
	const [status, answer] = await save({ user: "alex" }, "next-steps/complete", {
		idempotency_key: randomUUID(),
		deal_id: DEAL,
		party_id: CLIENT,
	});
	assert.deepEqual([status, answer.error], [400, "invalid_field_value"]);
});

test("a partner can complete their step on a party and a missing party is refused", async () => {
	const caller = { user: "blair" };
	const party_id = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${party_id}', 'company', 'Example Office'); commit;`);
	const [status, step] = await create(caller, {
		party_id,
		what: "Call the example office",
	});
	assert.equal(status, 201);
	const complete = (id: string) =>
		save(caller, "next-steps/complete", {
			idempotency_key: randomUUID(),
			party_id: id,
		});
	assert.deepEqual(await complete(party_id), [
		200,
		{ next_step_id: step.next_step_id, status: "done" },
	]);
	const [missing, refusal] = await complete(randomUUID());
	assert.deepEqual([missing, refusal.error], [404, "not_found"]);
});

test("replacing a held party step spares the other owner and replay spares the newest step", async () => {
	const agent = { job: "agent", for_user: "alex" };
	const party_id = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${party_id}', 'company', 'Example Office'); commit;`);
	const target = { party_id };
	const [firstStatus, first] = await create(agent, {
		...target,
		what: "Check the measurements",
		hold_until: "2035-01-01",
	});
	const [otherStatus, other] = await create(
		{ user: "blair" },
		{
			...target,
			what: "Ask about parking",
		},
	);
	assert.deepEqual([firstStatus, otherStatus], [201, 201]);
	const [conflict, refused] = await create(agent, {
		...target,
		what: "Send the floor plan",
	});
	assert.deepEqual(
		[conflict, refused.error, refused.next_step_id],
		[409, "open_step_exists", first.next_step_id],
	);
	const request = {
		...target,
		idempotency_key: randomUUID(),
		what: "Send the floor plan",
		replaces: "current",
	};
	const [replaced, answer] = await save(agent, "next-steps", request);
	assert.equal(replaced, 201);
	assert.equal((await stepNow(first.next_step_id)).status, "cancelled");
	assert.equal((await stepNow(other.next_step_id)).status, "open");
	assert.equal((await stepNow(answer.next_step_id)).status, "open");
	const [latestStatus, latest] = await save(agent, "next-steps", {
		...request,
		idempotency_key: randomUUID(),
		what: "Confirm the tour",
	});
	assert.equal(latestStatus, 201);
	assert.deepEqual(await save(agent, "next-steps", request), [
		201,
		{ ...answer, replayed: true },
	]);
	assert.equal((await stepNow(latest.next_step_id)).status, "open");
});

test("a deal replacement uses the signed-in partner's version from the deal page", async () => {
	const alex = { user: "alex" };
	const blair = { user: "blair" };
	const target = { deal_id: REPLACEMENT_DEAL, what: "Send the survey" };
	const [otherStatus, other] = await create(blair, target);
	const [itemStatus, item] = await create(alex, { ...target, item: ITEM });
	assert.deepEqual([otherStatus, itemStatus], [201, 201]);
	const replace = { ...target, replaces: "current" };
	const [missing, required] = await create(alex, replace);
	assert.deepEqual(
		[missing, required.error, required.fields],
		[400, "missing_required", ["seen_current_step"]],
	);
	const [firstStatus, first] = await create(alex, {
		...replace,
		seen_current_step: null,
	});
	assert.equal(firstStatus, 201);
	const read = async () => {
		const response = await request(
			alex,
			`deals/${REPLACEMENT_DEAL}`,
			{ method: "GET" },
			{},
		);
		assert.equal(response.status, 200);
		return response.json();
	};
	assert.partialDeepStrictEqual(await read(), {
		next_actions: [
			{ id: other.next_step_id, owner: "blair", change_id: other.change_id },
			{ id: item.next_step_id, title: ITEM.title, change_id: item.change_id },
			{ id: first.next_step_id, owner: "alex", change_id: first.change_id },
		],
	});
	const version = (step: typeof first) => ({
		next_step_id: step.next_step_id,
		change_id: step.change_id,
	});
	const [wrongOwner, invalid] = await create(alex, {
		...replace,
		owner: blair.user,
		seen_current_step: version(other),
	});
	assert.deepEqual([wrongOwner, invalid.error], [400, "invalid_field_value"]);
	const [editStatus, edit] = await act(String(first.next_step_id), "changes", {
		seen_change_id: first.change_id,
		what: "Send the revised survey",
	});
	assert.equal(editStatus, 200);
	for (const stale of [
		null,
		{ ...version(other), change_id: edit.change_id },
		version(first),
	]) {
		const [status, conflict] = await create(alex, {
			...replace,
			seen_current_step: stale,
		});
		assert.deepEqual(
			[status, conflict.error, conflict.current_version],
			[409, "version_conflict", edit.change_id],
		);
	}
	assert.partialDeepStrictEqual(await read(), {
		next_actions: [{ id: first.next_step_id, change_id: edit.change_id }],
	});
	const current = { ...replace, seen_current_step: version(edit) };
	const answers = await Promise.all([
		create(alex, current),
		create(alex, current),
	]);
	assert.deepEqual(answers.map(([status]) => status).sort(), [201, 409]);
	const winner = answers.find(([status]) => status === 201)?.[1];
	const conflict = answers.find(([status]) => status === 409)?.[1];
	assert.ok(winner && conflict);
	assert.deepEqual(
		[conflict.error, conflict.current_version],
		["version_conflict", winner.change_id],
	);
	assert.equal((await stepNow(first.next_step_id)).status, "cancelled");
	assert.equal((await stepNow(other.next_step_id)).status, "open");
	assert.equal((await stepNow(item.next_step_id)).status, "open");
	const [endStatus] = await act(String(winner.next_step_id), "end", {
		resolution: "done",
	});
	assert.equal(endStatus, 200);
	assert.partialDeepStrictEqual(await read(), {
		next_actions: [{ id: winner.next_step_id, change_id: null }],
	});
	const [ended, endedConflict] = await create(alex, {
		...replace,
		seen_current_step: version(winner),
	});
	assert.deepEqual(
		[ended, endedConflict.error, endedConflict.current_version],
		[409, "version_conflict", null],
	);
});

test("a versioned deal replacement requires a job to name a partner", async () => {
	const [status, answer] = await create(
		{ job: "agent" },
		{
			deal_id: REPLACEMENT_DEAL,
			what: "Send the survey",
			replaces: "current",
			seen_current_step: null,
		},
	);
	assert.deepEqual([status, answer.error], [422, "actor_not_provisioned"]);
});

for (const { kind, id, party_id } of OLD_ROLES) {
	test(`a copied ${kind} role ID replaces and completes its party's step`, async () => {
		const agent = { job: "agent", for_user: "alex" };
		const [firstStatus, first] = await create(agent, {
			party_id,
			what: "Check the measurements",
		});
		assert.equal(firstStatus, 201);
		const old_role = { kind, id };
		const [status, step] = await create(agent, {
			old_role,
			what: "Send the floor plan",
			replaces: "current",
		});
		assert.equal(status, 201);
		assert.equal(step.party_id, party_id);
		assert.equal((await stepNow(first.next_step_id)).status, "cancelled");
		const args = { idempotency_key: randomUUID(), old_role };
		const answer = {
			next_step_id: step.next_step_id,
			status: "done",
			party_id,
		};
		assert.deepEqual(await save(agent, "next-steps/complete", args), [
			200,
			answer,
		]);
		assert.equal((await stepNow(step.next_step_id)).status, "done");
		assert.deepEqual(await save(agent, "next-steps/complete", args), [
			200,
			{ ...answer, replayed: true },
		]);
	});
}

async function assertOldRoleNotFound(old_role: object) {
	const agent = { job: "agent", for_user: "blair" };
	for (const path of ["next-steps", "next-steps/complete"]) {
		const [status, answer] = await save(agent, path, {
			idempotency_key: randomUUID(),
			old_role,
			...(path === "next-steps" && { what: "Send the floor plan" }),
		});
		assert.deepEqual([status, answer.error], [404, "old_role_not_found"]);
	}
}

test("an unknown old role ID or a mismatched kind is refused", async () => {
	await assertOldRoleNotFound({ kind: "vendor", id: OLD_ROLES[2].party_id });
	await assertOldRoleNotFound({ kind: "vendor", id: OLD_ROLES[0].id });
});

test("a vendor ID from another source is refused as an old role ID", async () => {
	await assertOldRoleNotFound({ kind: "vendor", id: OTHER_SOURCE_VENDOR_ID });
});

test("a partner's checklist item lands once on its deal, stamped with the partner", async () => {
	const args = {
		idempotency_key: randomUUID(),
		deal_id: DEAL,
		what: "Send the example plan",
		due_on: "2026-02-01",
		item: ITEM,
	};
	const [status, answer] = await save({ user: "blair" }, "next-steps", args);
	assert.deepEqual(
		[status, answer],
		[
			201,
			{
				next_step_id: answer.next_step_id,
				change_id: await seen(answer.next_step_id),
			},
		],
	);
	assert.deepEqual(await stepNow(answer.next_step_id), {
		what: "Send the example plan",
		owner_party_id: BLAIR,
		due_on: "2026-02-01",
		hold_until: null,
		item_title: ITEM.title,
		item_bullets: ITEM.bullets,
		status: "open",
		resolution_reason: null,
		done: false,
		resolved: false,
		resolution_event_id: null,
		by_user: "blair",
		by_job: null,
		for_user: null,
	});
	assert.deepEqual(await save({ user: "blair" }, "next-steps", args), [
		201,
		{ replayed: true, ...answer },
	]);
	const [reused, refusal] = await save({ user: "blair" }, "next-steps", {
		...args,
		what: "Another example",
	});
	assert.deepEqual([reused, refusal.error], [409, "key_reuse"]);
});

test("a job for a partner adds a held step on a party; an item off a deal, two records or an unknown one are refused", async () => {
	const agent = { job: "agent", for_user: "blair" };
	const [status, answer] = await create(agent, {
		party_id: CLIENT,
		what: "Ask the example clinic about space",
		hold_until: "2026-03-01",
	});
	assert.equal(status, 201);
	const step = await stepNow(answer.next_step_id);
	assert.deepEqual(
		[
			step.hold_until,
			step.by_user,
			step.by_job,
			step.for_user,
			step.owner_party_id,
		],
		["2026-03-01", null, "agent", "blair", BLAIR],
	);
	const refused = async (args: object) => {
		const [status, body] = await create(agent, { what: "Example", ...args });
		return [status, body.error, body.rule];
	};
	const shape = [422, "database_refused_the_statement", "next_step_item_shape"];
	assert.deepEqual(await refused({ party_id: CLIENT, item: ITEM }), shape);
	assert.deepEqual(
		await refused({ deal_id: DEAL, item: { ...ITEM, title: "Example" } }),
		shape,
	);
	assert.deepEqual(await refused({ deal_id: DEAL, party_id: CLIENT }), [
		422,
		"database_refused_the_statement",
		"next_step_one_record",
	]);
	assert.deepEqual(await refused({ deal_id: id(99) }), [
		404,
		"not_found",
		undefined,
	]);
});

test("an explicit next-step owner wins over the saving partner", async () => {
	const step = await newStep({ owner_party_id: BLAIR });
	assert.equal((await stepNow(step)).owner_party_id, BLAIR);
});

test("cadence and a partner saving together get one held step and its conflict id", async () => {
	const step = {
		party_id: CADENCE_CLIENT,
		what: "Check in",
		hold_until: "2099-01-01",
	};
	const answers = await Promise.all([
		create({ user: "alex" }, step),
		create({ job: "cadence", for_user: "alex" }, step),
	]);
	assert.deepEqual(answers.map(([status]) => status).sort(), [201, 409]);
	const winner = answers.find(([status]) => status === 201)?.[1];
	const conflict = answers.find(([status]) => status === 409)?.[1];
	assert.ok(winner && conflict);
	assert.deepEqual(
		[conflict.error, conflict.next_step_id],
		["open_step_exists", winner.next_step_id],
	);
	const change = await act(String(winner.next_step_id), "changes", {
		seen_change_id: await seen(winner.next_step_id),
		owner_party_id: BLAIR,
	});
	assert.equal(change[0], 200);
	const [replacementStatus, replacement] = await create({ user: "alex" }, step);
	assert.equal(replacementStatus, 201);
	const [changed, denied] = await act(String(winner.next_step_id), "changes", {
		seen_change_id: await seen(winner.next_step_id),
		owner_party_id: ALEX,
	});
	assert.deepEqual(
		[changed, denied.error, denied.next_step_id],
		[409, "open_step_exists", replacement.next_step_id],
	);
	await act(String(winner.next_step_id), "end", { resolution: "done" });
	assert.equal((await create({ user: "blair" }, step))[0], 201);
	const [reopened, reopen] = await act(
		String(winner.next_step_id),
		"reopen",
		{},
	);
	assert.deepEqual([reopened, reopen.error], [409, "open_step_exists"]);
	assert.equal((await stepNow(winner.next_step_id)).status, "done");
});

test("the database enforces the owner slot and allows checklist, property and ownerless steps", async () => {
	const values = (
		rows: string,
	) => `begin; select set_config('engine.job', 'old_system', true);
		insert into next_step (what, deal_id, party_id, property_id, owner_party_id, item_title, source_ref)
		values ${rows}`;
	try {
		await db.query(
			values(`
			('Example ordinary', '${DEAL}', null, null, '${ALEX}', null, null),
			('Example checklist', '${DEAL}', null, null, '${ALEX}', 'Example item', 'example:one'),
			('Example checklist', '${DEAL}', null, null, '${ALEX}', 'Example item', 'example:two'),
			('Example property', null, null, '${PROPERTY}', '${ALEX}', null, null),
			('Example property', null, null, '${PROPERTY}', '${ALEX}', null, null),
			('Example unclaimed', '${DEAL}', null, null, null, null, null),
			('Example unclaimed', '${DEAL}', null, null, null, null, null)`),
		);
		await assert.rejects(
			db.query(`insert into next_step (what, deal_id, owner_party_id)
			values ('Example duplicate', '${DEAL}', '${ALEX}')`),
			{ code: "23505" },
		);
	} finally {
		await db.query("rollback");
	}
});

test("a change lands from what the caller saw; a crossed field is refused and other fields rebase", async () => {
	const step = await newStep({ item: ITEM });
	const first = await seen(step);
	const [status, answer] = await act(step, "changes", {
		seen_change_id: first,
		what: "Call the example clinic back",
		item_bullets: ["Second example point"],
	});
	assert.deepEqual(
		[status, answer],
		[200, { next_step_id: step, change_id: await seen(step) }],
	);
	const second = await seen(step);
	assert.deepEqual(
		await act(step, "changes", { seen_change_id: first, due_on: "2026-04-01" }),
		[
			200,
			{
				next_step_id: step,
				rebased: true,
				intervening_change_ids: [second],
				write_change_id: await seen(step),
			},
		],
	);
	const [crossed, refusal] = await act(step, "changes", {
		seen_change_id: first,
		what: "A crossed example",
	});
	assert.deepEqual(
		[crossed, refusal.error, refusal.current_version],
		[409, "version_conflict", await seen(step)],
	);
	const now = await stepNow(step);
	assert.deepEqual(
		[now.what, now.due_on, now.item_bullets],
		["Call the example clinic back", "2026-04-01", ["Second example point"]],
	);
});

test("undo changes a step date only from the version its save wrote", async () => {
	const step = await newStep({ item: ITEM, due_on: "2026-04-01" });
	const first = await seen(step);
	await act(step, "changes", {
		seen_change_id: first,
		what: "Example revised step",
	});
	const second = await seen(step);
	const [saved, receipt] = await act(step, "changes", {
		seen_change_id: first,
		due_on: "2026-04-02",
	});
	const written = await seen(step);
	assert.deepEqual(
		[saved, receipt.rebased, receipt.write_change_id],
		[200, true, written],
	);
	const [noOp, alreadySet] = await act(step, "changes", {
		seen_change_id: second,
		hold_until: null,
	});
	assert.deepEqual(
		[noOp, alreadySet.rebased, alreadySet.write_change_id],
		[200, true, undefined],
	);
	await act(step, "changes", {
		seen_change_id: written,
		what: "Example newest wording",
	});
	const current = await seen(step);
	const [conflict, refusal] = await act(step, "changes", {
		seen_change_id: written,
		strict_version: true,
		undo_move: true,
		due_on: "2026-04-01",
	});
	assert.deepEqual(
		[conflict, refusal.error, refusal.current_version],
		[409, "version_conflict", current],
	);
	assert.equal((await stepNow(step)).due_on, "2026-04-02");
	const [restored] = await act(step, "changes", {
		seen_change_id: current,
		strict_version: true,
		due_on: "2026-04-01",
	});
	assert.equal(restored, 200);
	assert.equal((await stepNow(step)).due_on, "2026-04-01");
});

test("refuse conflicting checklists and missing strict versions before a save", async () => {
	const edit = {
		idempotency_key: randomUUID(),
		seen_change_id: 0,
		what: "Call",
	};
	const both = { ...edit, item_bullets: [], step_items: [] };
	// @ts-expect-error A checklist edit uses only one list.
	both satisfies StepChangeRequest;
	// @ts-expect-error Requiring an open step needs a strict version.
	({ ...edit, require_open: true }) satisfies StepChangeRequest;
	// @ts-expect-error Undoing a move needs a strict version.
	({ ...edit, undo_move: true }) satisfies StepChangeRequest;
	({ ...edit, undo_move: false }) satisfies StepChangeRequest;

	for (const [body, error, fields] of [
		[both, "invalid_field_value", ["step_items", "item_bullets"]],
		[{ ...edit, require_open: true }, "missing_required", ["strict_version"]],
		[{ ...edit, undo_move: true }, "missing_required", ["strict_version"]],
	] as const) {
		const response = await nextSteps.request(
			`/next-steps/${randomUUID()}/changes`,
			{ method: "POST", body: JSON.stringify(body) },
			{},
		);
		assert.equal(response.status, 400);
		assert.partialDeepStrictEqual(await response.json(), { error, fields });
	}
});

test("List changes accept version zero and replay the original save", async () => {
	const step = await newStep();
	await db.query(
		"delete from change where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)",
		[step],
	);
	assert.equal(await seen(step), 0);
	const command = {
		idempotency_key: randomUUID(),
		due_on: "2026-04-02",
		seen_change_id: 0,
		strict_version: true,
		require_open: true,
	};
	assert.partialDeepStrictEqual(await act(step, "changes", command), [
		200,
		{ next_step_id: step, change_id: await seen(step) },
	]);
	const version = await seen(step);
	assert.ok(version > 0);
	assert.partialDeepStrictEqual(await act(step, "changes", command), [
		200,
		{ next_step_id: step, change_id: version, replayed: true },
	]);
	assert.partialDeepStrictEqual(
		await act(step, "changes", {
			...command,
			idempotency_key: randomUUID(),
			due_on: "2026-04-03",
		}),
		[409, { error: "version_conflict", current_version: version }],
	);
	assert.partialDeepStrictEqual(
		await act(step, "changes", {
			due_on: "2026-04-03",
			seen_change_id: version,
			require_open: true,
		}),
		[400, { error: "missing_required", fields: ["strict_version"] }],
	);
	assert.equal((await stepNow(step)).due_on, "2026-04-02");
});

test("List changes wait for a concurrent end and refuse the ended step at its current version", async () => {
	const step = await newStep({ due_on: "2026-04-01" });
	const before = await seen(step);
	const command = {
		due_on: "2026-04-02",
		strict_version: true,
		require_open: true,
	};
	const replacement = randomUUID();
	await db.query("begin");
	let pending: ReturnType<typeof act> | undefined;
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [BLAIR]);
		await db.query("update next_step set resolution = 'done' where id = $1", [
			step,
		]);
		await db.query(
			`insert into next_step (id, deal_id, owner_party_id, what, due_on)
			select $2, deal_id, owner_party_id, 'Example replacement', '2026-04-03'
			from next_step where id = $1`,
			[step, replacement],
		);
		let received: [number, object] | undefined;
		pending = act(step, "changes", { ...command, seen_change_id: before }).then(
			(response) => {
				received = response;
				return response;
			},
		);
		const deadline = AbortSignal.timeout(15_000);
		while (true) {
			deadline.throwIfAborted();
			assert.equal(
				received,
				undefined,
				"List save answered before the end committed",
			);
			const { rowCount } = await db.query(
				"select pid from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))",
			);
			if (rowCount) break;
		}
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		await pending;
		throw error;
	}
	const ended = await seen(step);
	assert.ok(ended > before);
	assert.partialDeepStrictEqual(await pending, [
		409,
		{ error: "step_ended", status: "done" },
	]);
	assert.partialDeepStrictEqual(
		await act(step, "changes", { ...command, seen_change_id: ended }),
		[409, { error: "step_ended", status: "done" }],
	);
	assert.equal((await stepNow(step)).due_on, "2026-04-01");
	assert.equal((await stepNow(replacement)).due_on, "2026-04-03");
	assert.equal(
		(
			await act(step, "changes", {
				due_on: command.due_on,
				seen_change_id: ended,
			})
		)[0],
		200,
	);
	assert.equal((await stepNow(step)).due_on, command.due_on);
});

test("a copied item's dated facts come back through a change, and a new item takes them", async () => {
	await db.query(
		`begin; select set_config('engine.job', 'old_system', true);
		insert into next_step (id, deal_id, what, item_title, item_bullets, source_ref)
		values ('${id(60)}', '${DEAL}', 'Copied example', 'Review lease terms', '${JSON.stringify(FACTS)}', 'example:copy'); commit;`,
	);
	const copied = (await stepNow(id(60))).item_bullets;
	const bullets = [
		...copied,
		{ date: "2026-02-02", kind: "status", text: "Example third fact" },
	];
	const [status] = await act(id(60), "changes", {
		seen_change_id: await seen(id(60)),
		item_bullets: bullets,
	});
	assert.equal(status, 200);
	assert.deepEqual((await stepNow(id(60))).item_bullets, bullets);
	const step = await newStep({ item: { ...ITEM, bullets: FACTS } });
	assert.deepEqual((await stepNow(step)).item_bullets, FACTS);
	for (const bullet of [
		{ kind: "call", text: "Example undated" },
		{ date: null, kind: "other", text: "Example kind" },
		{ date: null, kind: "call", text: " " },
		{ ...FACTS[0], extra: true },
	])
		assert.deepEqual(
			(
				await act(step, "changes", {
					seen_change_id: 0,
					item_bullets: [bullet],
				})
			)[1].fields,
			["item_bullets"],
		);
});

test("a job can end and reopen a step without a version", async () => {
	const step = await newStep();
	const job = { job: "cadence", for_user: "alex" };
	const act = (door: string, args: object) =>
		save(job, `next-steps/${step}/${door}`, {
			idempotency_key: randomUUID(),
			...args,
		});
	const [status, endedStep] = await act("end", { resolution: "done" });
	assert.equal(status, 200);
	assert.deepEqual(endedStep, {
		next_step_id: step,
		status: "done",
		change_id: await seen(step),
	});
	const [again, ended] = await act("end", { resolution: "cancelled" });
	assert.deepEqual(
		[again, ended.error, ended.status],
		[409, "step_ended", "done"],
	);
	assert.deepEqual(await act("reopen", {}), [
		200,
		{ next_step_id: step, status: "open" },
	]);
	assert.deepEqual((await act("reopen", {}))[1].error, "step_open");
	const [unreasoned, refusal] = await act("end", {
		resolution: "cancelled",
	});
	assert.deepEqual(
		[unreasoned, refusal.rule],
		[422, "next_step_cancellation_reason"],
	);
	await act("end", { resolution: "cancelled", reason: "Client paused" });
	const now = await stepNow(step);
	assert.deepEqual(
		[now.status, now.resolution_reason, now.done, now.resolved],
		["cancelled", "Client paused", false, true],
	);
});

test("Home can finish and undo a step with its current version and retry either save", async () => {
	const step = await newStep();
	const caller = { user: "alex" };
	const lifecycle = (door: "end" | "reopen", args: object) =>
		save(caller, `next-steps/${step}/${door}`, args);
	const response = await request(caller, "home/inbox", { method: "GET" }, {});
	assert.equal(response.status, 200);
	const read: unknown = await response.json();
	assert.ok(isArguments(read) && Array.isArray(read.items));
	const card = read.items
		.filter(isArguments)
		.find((item) => item.action_id === step);
	assert.ok(card);
	const end = {
		idempotency_key: randomUUID(),
		resolution: "done",
		base_version: card.action_version,
	};
	const [, edit] = await act(step, "changes", {
		seen_change_id: card.action_version,
		what: "Send the revised plan",
	});
	const [stale, conflict] = await lifecycle("end", end);
	assert.deepEqual(
		[stale, conflict.error, conflict.current_version],
		[409, "version_conflict", edit.change_id],
	);
	assert.equal((await stepNow(step)).status, "open");
	const [unversioned, missing] = await lifecycle("end", {
		idempotency_key: randomUUID(),
		resolution: "done",
	});
	assert.deepEqual([unversioned, missing.fields], [400, ["base_version"]]);

	const current = { ...end, base_version: edit.change_id };
	const [ended, completion] = await lifecycle("end", current);
	assert.equal(ended, 200);
	assert.deepEqual(completion, {
		next_step_id: step,
		status: "done",
		change_id: await seen(step),
	});
	assert.equal((await stepNow(step)).status, "done");
	const undo = {
		idempotency_key: randomUUID(),
		base_version: completion.change_id,
	};
	const [oldUndo, refused] = await lifecycle("reopen", {
		...undo,
		base_version: edit.change_id,
	});
	assert.deepEqual(
		[oldUndo, refused.error, refused.current_version],
		[409, "version_conflict", completion.change_id],
	);
	assert.equal((await stepNow(step)).status, "done");

	const reopened = { next_step_id: step, status: "open" };
	assert.deepEqual(await lifecycle("reopen", undo), [200, reopened]);
	const version = await seen(step);
	assert.deepEqual(await lifecycle("end", current), [
		200,
		{ ...completion, replayed: true },
	]);
	assert.deepEqual(await lifecycle("reopen", undo), [
		200,
		{ ...reopened, replayed: true },
	]);
	assert.equal(await seen(step), version);
	assert.equal((await stepNow(step)).status, "open");
});

test("the Deals checklist can still complete an item without a version", async () => {
	const step = await newStep({ item: ITEM });
	const [status, answer] = await save(
		{ user: "alex" },
		`next-steps/${step}/end`,
		{
			idempotency_key: randomUUID(),
			resolution: "done",
		},
	);
	assert.equal(status, 200);
	assert.equal(answer.status, "done");
});

test("a step ended at a given moment keeps it, and a copied closed step reopens without its old event", async () => {
	const done = await newStep();
	await act(done, "end", {
		resolution: "done",
		done_at: "2026-01-06T15:00:00Z",
	});
	const { rows } = await db.query(
		"select to_jsonb(done_at) #>> '{}' as done_at from next_step where id = $1",
		[done],
	);
	assert.equal(rows[0].done_at, "2026-01-06T15:00:00+00:00");
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into next_step (id, deal_id, what, resolution, done_at, resolution_event_id)
		values ('${id(50)}', '${DEAL}', 'Copied example', 'done', '2026-01-02', '${id(77)}'); commit;`);
	assert.equal((await act(id(50), "reopen", {}))[0], 200);
	const now = await stepNow(id(50));
	assert.deepEqual([now.status, now.resolution_event_id], ["open", null]);
});

test("a request missing or misnaming its arguments, or naming no known step, is refused", async () => {
	const refusal = async (path: string, args: object) => {
		const [status, body] = await save({ user: "alex" }, path, args);
		return [status, body.error, body.fields];
	};
	const key = randomUUID();
	assert.deepEqual(await refusal("next-steps", { idempotency_key: key }), [
		400,
		"missing_required",
		["what", "deal_id", "party_id", "property_id", "old_role"],
	]);
	const step = await newStep();
	assert.deepEqual(
		await refusal(`next-steps/${step}/changes`, { idempotency_key: key }),
		[
			400,
			"missing_required",
			[
				"seen_change_id",
				"what",
				"owner_party_id",
				"due_on",
				"hold_until",
				"item_bullets",
				"step_items",
				"repeat_cadence",
				"purpose",
			],
		],
	);
	assert.deepEqual(
		await refusal(`next-steps/${step}/changes`, {
			idempotency_key: key,
			seen_change_id: -1,
			item_bullets: [""],
			extra: true,
		}),
		[400, "invalid_field_value", ["seen_change_id", "item_bullets", "extra"]],
	);
	assert.deepEqual(
		await refusal(`next-steps/${step}/end`, {
			idempotency_key: key,
			resolution: "expired",
			done_at: "2026-01-06",
		}),
		[400, "invalid_field_value", ["resolution", "done_at"]],
	);
	assert.deepEqual(
		await refusal(`next-steps/${step}/end`, {
			idempotency_key: key,
			resolution: "done",
			done_at: "2020-02-31T00:00:00Z",
		}),
		[400, "invalid_field_value", ["done_at"]],
	);
	for (const path of [
		`next-steps/${id(98)}/end`,
		"next-steps/not-a-step/reopen",
	])
		assert.deepEqual(
			await refusal(path, { idempotency_key: key, resolution: "done" }),
			[404, "not_found", undefined],
		);
});

async function coverDeal() {
	const deal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id)
		values ('${deal}', 'Example Cover Deal ${deal}', '${coverDell}'); commit;`);
	return deal;
}

test("cover take saves once with the signed-in partner stamp and refuses stale sessions", async () => {
	const deal = await coverDeal();
	const [, created] = await create(
		{ user: "dell" },
		{ deal_id: deal, what: "Check the handover" },
	);
	const id = created.next_step_id;
	const path = `next-steps/${id}/take`;
	const attempt = {
		idempotency_key: randomUUID(),
		base_version: await seen(id),
	};
	const otherSession = { ...attempt, idempotency_key: randomUUID() };
	const actor = { user: "joe" };
	const attempts = [attempt, otherSession];
	const results = await Promise.all(
		attempts.map(async (args) => {
			const response = await request(actor, path, {
				method: "POST",
				headers: { Cookie: `__Host-example_session=${args.idempotency_key}` },
				body: JSON.stringify(args),
			});
			return [
				response.status,
				await response.json<Record<string, unknown>>(),
			] as const;
		}),
	);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	const winner = results.findIndex(([status]) => status === 200);
	const answer = results[winner]?.[1];
	assert.partialDeepStrictEqual(answer, {
		next_step_id: id,
		owner_party_id: coverJoe,
		change_id: await seen(id),
	});
	assert.partialDeepStrictEqual(results[1 - winner]?.[1], {
		error: "version_conflict",
		current_version: answer?.change_id,
	});
	assert.deepEqual(await save(actor, path, attempts[winner] ?? attempt), [
		200,
		{ ...answer, replayed: true },
	]);
	assert.equal(
		(
			await save({ user: "dell" }, path, {
				...attempt,
				idempotency_key: randomUUID(),
			})
		)[0],
		409,
	);
	assert.partialDeepStrictEqual(await stepNow(id), {
		what: "Check the handover",
		owner_party_id: coverJoe,
		by_user: "joe",
		by_job: null,
		for_user: null,
	});
	const { rows } = await db.query(
		`select changed_by_user_id, old_value->>'owner_party_id' as previous_owner,
			new_value->>'owner_party_id' as new_owner from change
		where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)
			and action = 'update'`,
		[id],
	);
	assert.deepEqual(rows, [
		{
			changed_by_user_id: coverJoe,
			previous_owner: coverDell,
			new_owner: coverJoe,
		},
	]);
});

test("cover take keeps an existing ordinary step and refuses exact nonordinary items and jobs", async () => {
	const deal = await coverDeal();
	const joe = { user: "joe" };
	const dell = { user: "dell" };
	const [, current] = await create(joe, {
		deal_id: deal,
		what: "My open step",
	});
	const [, covered] = await create(dell, {
		deal_id: deal,
		what: "The covered step",
	});
	const [, checklist] = await create(dell, {
		deal_id: deal,
		what: "Checklist",
		item: ITEM,
	});
	const take = async (id: unknown, caller: Caller = joe) =>
		save(caller, `next-steps/${id}/take`, {
			idempotency_key: randomUUID(),
			base_version: await seen(id),
		});
	const [conflict, answer] = await take(covered.next_step_id);
	assert.equal(conflict, 409);
	assert.partialDeepStrictEqual(answer, {
		error: "open_step_exists",
		next_step_id: current.next_step_id,
	});
	const [ineligible, refused] = await take(checklist.next_step_id);
	assert.deepEqual([ineligible, refused.error], [404, "not_found"]);
	assert.equal(
		(await take(covered.next_step_id, { job: "agent", for_user: "joe" }))[0],
		403,
	);
	for (const [step, owner] of [
		[current, coverJoe],
		[covered, coverDell],
		[checklist, coverDell],
	] as const) {
		assert.equal((await stepNow(step.next_step_id)).owner_party_id, owner);
		assert.equal(await seen(step.next_step_id), step.change_id);
	}
});

test("partner asks notify once for explicit step assignments, never for automated assignments", async () => {
	const deal = randomUUID();
	const automatedDeal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Assignment', '${coverJoe}'), ('${automatedDeal}', 'Example Automated Assignment', '${coverJoe}');
		commit;`);
	const joe = { user: "joe" };
	const input = {
		idempotency_key: randomUUID(),
		deal_id: deal,
		what: "Review the plan",
		owner_party_id: coverDell,
	};
	const [status, assigned] = await save(joe, "next-steps", input);
	assert.equal(status, 201);
	assert.equal(typeof assigned.partner_ask_id, "string");
	assert.deepEqual(await save(joe, "next-steps", input), [
		201,
		{ replayed: true, ...assigned },
	]);
	const lead = OLD_ROLES[0].party_id;
	const vendor = OLD_ROLES[2].party_id;
	const [vendorStatus, vendorAssigned] = await create(joe, {
		party_id: vendor,
		what: "Review the introduction",
		owner: "dell",
	});
	assert.equal(vendorStatus, 201);
	assert.equal(typeof vendorAssigned.partner_ask_id, "string");
	const [initial, original] = await create(joe, {
		party_id: lead,
		what: "Review the lead",
	});
	assert.equal(initial, 201);
	assert.equal(original.partner_ask_id, undefined);
	const assignment = {
		idempotency_key: randomUUID(),
		seen_change_id: original.change_id,
		owner_party_id: coverDell,
	};
	const path = `next-steps/${original.next_step_id}/changes`;
	const [changedStatus, changed] = await save(joe, path, assignment);
	assert.equal(changedStatus, 200);
	assert.equal(typeof changed.partner_ask_id, "string");
	assert.deepEqual(await save(joe, path, assignment), [
		200,
		{ replayed: true, ...changed },
	]);
	const [unchangedStatus, unchanged] = await save(joe, path, {
		...assignment,
		idempotency_key: randomUUID(),
		seen_change_id: changed.change_id,
	});
	assert.equal(unchangedStatus, 200);
	assert.equal(unchanged.partner_ask_id, undefined);
	const [autoStatus, automated] = await create(
		{ job: "cadence", for_user: "joe" },
		{
			deal_id: automatedDeal,
			what: "Automated follow-up",
			owner_party_id: coverDell,
		},
	);
	assert.equal(autoStatus, 201);
	assert.equal(automated.partner_ask_id, undefined);
	const { rows } = await db.query(
		`select a.id, a.target_kind, coalesce(a.deal_id, a.party_id) as target_id,
			a.step_id, a.assignment_change_id::int, a.recipient_id, a.author_id, h.changed_by_user_id
		from partner_ask a join change h on h.id = a.assignment_change_id
		where a.step_id = any($1::uuid[]) order by h.id`,
		[
			[
				assigned.next_step_id,
				vendorAssigned.next_step_id,
				changed.next_step_id,
				automated.next_step_id,
			],
		],
	);
	assert.deepEqual(rows, [
		{
			id: assigned.partner_ask_id,
			target_kind: "deal",
			target_id: deal,
			step_id: assigned.next_step_id,
			assignment_change_id: assigned.change_id,
			recipient_id: coverDell,
			author_id: coverJoe,
			changed_by_user_id: coverJoe,
		},
		{
			id: vendorAssigned.partner_ask_id,
			target_kind: "vendor",
			target_id: vendor,
			step_id: vendorAssigned.next_step_id,
			assignment_change_id: vendorAssigned.change_id,
			recipient_id: coverDell,
			author_id: coverJoe,
			changed_by_user_id: coverJoe,
		},
		{
			id: changed.partner_ask_id,
			target_kind: "lead",
			target_id: lead,
			step_id: changed.next_step_id,
			assignment_change_id: changed.change_id,
			recipient_id: coverDell,
			author_id: coverJoe,
			changed_by_user_id: coverJoe,
		},
	]);
});

for (const [repeat_cadence, due_on, completions] of [
	["every_week", "2032-01-04", [["2032-01-20T12:00Z", "2032-01-25"]]],
	["every_2_weeks", "2032-01-04", [["2032-01-20T12:00Z", "2032-02-01"]]],
	[
		"every_month",
		"2031-01-31",
		[
			["2031-02-28T02:00Z", "2031-02-28"],
			["2031-03-01T02:00Z", "2031-03-31"],
		],
	],
	[
		"every_quarter",
		"2032-01-31",
		[
			["2032-01-31T12:00Z", "2032-04-30"],
			["2032-04-30T12:00Z", "2032-07-31"],
		],
	],
	[
		"every_year",
		"2032-02-29",
		[
			["2032-02-29T12:00Z", "2033-02-28"],
			["2035-02-28T12:00Z", "2036-02-29"],
		],
	],
] as const) {
	test(`completion follows the original ${repeat_cadence} anchor`, async () => {
		let step = await newStep({ due_on });
		const [edited] = await act(step, "changes", {
			seen_change_id: await seen(step),
			repeat_cadence,
		});
		assert.equal(edited, 200);
		for (const [done_at, nextDue] of completions) {
			const [status, receipt] = await act(step, "end", {
				resolution: "done",
				done_at,
			});
			assert.equal(status, 200);
			assert.ok(isArguments(receipt.successor));
			const successor = receipt.successor;
			assert.equal(successor.due_on, nextDue);
			const { rows } = await db.query(
				`select s.what, s.owner_party_id, s.repeat_cadence, s.status, a.summary
				 from next_step s join activity_about ab on ab.deal_id = s.deal_id
				 join activity a on a.id = ab.activity_id
				 where s.id = $1 and a.id = $2`,
				[successor.next_step_id, successor.activity_id],
			);
			assert.deepEqual(rows, [
				{
					what: "Call the example clinic",
					owner_party_id: ALEX,
					repeat_cadence,
					status: "open",
					summary: `Next repeating step due ${nextDue}: Call the example clinic`,
				},
			]);
			assert.equal((await stepNow(step)).status, "done");
			step = String(successor.next_step_id);
		}
	});
}

for (const { label, firstMove, returnMove, nextDue } of [
	{ label: "move resets", returnMove: null, nextDue: "2031-03-15" },
	{ label: "move back resets", returnMove: {}, nextDue: "2031-03-28" },
	{
		label: "move back with undo false resets",
		returnMove: { undo_move: false },
		nextDue: "2031-03-28",
	},
	{
		label: "explicit Undo restores",
		returnMove: { undo_move: true },
		nextDue: "2031-03-31",
	},
	{
		label: "mixed date and wording edit resets",
		firstMove: { what: "Call again about the example clinic" },
		returnMove: { undo_move: true },
		nextDue: "2031-03-28",
	},
]) {
	test(`Calendar ${label} the monthly repeat anchor`, async () => {
		const first = await newStep({
			due_on: "2031-01-31",
			repeat_cadence: "every_month",
		});
		const [completed, receipt] = await act(first, "end", {
			resolution: "done",
			done_at: "2031-01-31T12:00:00Z",
		});
		assert.equal(completed, 200);
		assert.ok(isArguments(receipt.successor));
		assert.equal(receipt.successor.due_on, "2031-02-28");
		const step = String(receipt.successor.next_step_id);
		const [moved, move] = await act(step, "changes", {
			...firstMove,
			seen_change_id: await seen(step),
			strict_version: true,
			require_open: true,
			due_on: "2031-02-15",
		});
		assert.equal(moved, 200);
		if (returnMove) {
			const [restored, result] = await act(step, "changes", {
				...returnMove,
				seen_change_id: move.change_id,
				strict_version: true,
				require_open: true,
				due_on: "2031-02-28",
			});
			assert.equal(restored, 200, JSON.stringify(result));
		}
		const [ended, next] = await act(step, "end", {
			resolution: "done",
			done_at: "2031-02-28T12:00:00Z",
		});
		assert.equal(ended, 200);
		assert.partialDeepStrictEqual(next, {
			successor: { due_on: nextDue },
		});
	});
}

test("subject completion requires the observed repeat occurrence, races safely and replays", async () => {
	const next_step_id = await newStep({
		due_on: "2032-02-29",
		repeat_cadence: "every_year",
	});
	const {
		rows: [step],
	} = await db.query("select deal_id from next_step where id = $1", [
		next_step_id,
	]);
	const agent = { job: "agent", for_user: "alex" };
	const change_id = await seen(next_step_id);
	const args = { deal_id: step.deal_id, idempotency_key: randomUUID() };
	const [refused, conflict] = await save(agent, "next-steps/complete", args);
	assert.deepEqual(
		[refused, conflict.error, conflict.current_step],
		[409, "version_conflict", { next_step_id, change_id }],
	);
	assert.equal((await stepNow(next_step_id)).status, "open");
	const observed = { ...args, seen_current_step: { next_step_id, change_id } };
	const [stale, staleReply] = await save(agent, "next-steps/complete", {
		...observed,
		idempotency_key: randomUUID(),
		seen_current_step: { next_step_id, change_id: change_id - 1 },
	});
	assert.deepEqual(
		[stale, staleReply.error, staleReply.current_step],
		[409, "version_conflict", { next_step_id, change_id }],
	);
	const contender = { ...observed, idempotency_key: randomUUID() };
	const results = await Promise.all(
		[observed, contender].map((body) =>
			save(agent, "next-steps/complete", body),
		),
	);
	const winner = results.findIndex(([status]) => status === 200);
	assert.notEqual(winner, -1);
	const receipt = results[winner]?.[1];
	assert.ok(isArguments(receipt?.successor));
	const loser = results[1 - winner];
	assert.equal(loser?.[0], 409);
	assert.partialDeepStrictEqual(loser?.[1].current_step, {
		next_step_id: receipt.successor.next_step_id,
	});
	assert.deepEqual(
		await save(
			agent,
			"next-steps/complete",
			winner === 0 ? observed : contender,
		),
		[200, { ...receipt, replayed: true }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select (select count(*)::int from next_step where deal_id = $1) as steps, (select count(*)::int from activity_about where deal_id = $1) as activities",
				[step.deal_id],
			)
		).rows,
		[{ steps: 2, activities: 1 }],
	);
});

test("a repeating step requires a due date and cannot be a checklist item", async () => {
	for (const fields of [{}, { item: ITEM, due_on: "2032-01-01" }]) {
		const [status] = await create(
			{ user: "alex" },
			{
				deal_id: DEAL,
				what: "Call the clinic",
				repeat_cadence: "every_week",
				...fields,
			},
		);
		assert.equal(status, 422);
	}
	const step = await newStep({
		due_on: "2032-01-01",
		repeat_cadence: "every_week",
	});
	assert.equal(
		(
			await act(step, "changes", {
				seen_change_id: await seen(step),
				due_on: null,
			})
		)[0],
		422,
	);
	assert.equal(
		(
			await act(step, "changes", {
				seen_change_id: await seen(step),
				due_on: null,
				repeat_cadence: null,
			})
		)[0],
		200,
	);
});

test("cancellation creates no occurrence and direct Undo can retire only an untouched successor", async () => {
	const step = await newStep({
		due_on: "2032-04-08",
		repeat_cadence: "every_week",
	});
	const [cancelled, cancel] = await act(step, "end", {
		resolution: "cancelled",
		reason: "No longer needed",
	});
	assert.equal(cancelled, 200);
	assert.equal(cancel.successor, undefined);
	assert.equal((await act(step, "reopen", {}))[0], 200);
	const [, receipt] = await act(step, "end", { resolution: "done" });
	assert.ok(isArguments(receipt.successor));
	const successor = String(receipt.successor.next_step_id);
	assert.equal((await act(step, "reopen", {}))[0], 200);
	assert.equal((await stepNow(successor)).status, "expired");
	assert.equal((await act(successor, "reopen", {}))[0], 409);
	const [, second] = await act(step, "end", { resolution: "done" });
	assert.ok(isArguments(second.successor));
	const edited = String(second.successor.next_step_id);
	assert.equal(
		(
			await act(edited, "changes", {
				seen_change_id: await seen(edited),
				what: "Revised step",
			})
		)[0],
		200,
	);
	assert.equal((await act(step, "reopen", {}))[0], 409);
	assert.equal((await stepNow(step)).status, "done");
});

const purposeOf = async (step: unknown) =>
	(await db.query("select purpose from next_step where id = $1", [step]))
		.rows[0]?.purpose;

test("a step keeps its purpose through edits; only a current partner edit changes or clears it", async () => {
	const step = await newStep({ due_on: "2032-05-03", purpose: "fulfill" });
	assert.equal(await purposeOf(step), "fulfill");
	for (const edit of [
		{ what: "Send the revised plan" },
		{ due_on: "2032-05-10" },
		{ owner_party_id: BLAIR },
		{ owner_party_id: ALEX },
		{ repeat_cadence: "every_week" },
		{ hold_until: "2032-05-04" },
	]) {
		const [status] = await act(step, "changes", {
			seen_change_id: await seen(step),
			...edit,
		});
		assert.equal(status, 200, JSON.stringify(edit));
		assert.equal(await purposeOf(step), "fulfill", JSON.stringify(edit));
	}
	const current = await seen(step);
	for (const [args, status] of [
		[{ seen_change_id: current, purpose: "follow_up" }, 400],
		[
			{ seen_change_id: current, strict_version: true, purpose: "waiting" },
			400,
		],
		[
			{
				seen_change_id: current - 1,
				strict_version: true,
				purpose: "follow_up",
			},
			409,
		],
	] as const) {
		assert.equal((await act(step, "changes", args))[0], status);
		assert.equal(await purposeOf(step), "fulfill");
	}
	const [jobStatus, jobBody] = await save(
		{ job: "cadence", for_user: "alex" },
		`next-steps/${step}/changes`,
		{
			idempotency_key: randomUUID(),
			seen_change_id: current,
			strict_version: true,
			purpose: "follow_up",
		},
	);
	assert.deepEqual([jobStatus, jobBody.error], [403, "user_decides"]);
	for (const purpose of ["follow_up", null]) {
		const [status] = await act(step, "changes", {
			seen_change_id: await seen(step),
			strict_version: true,
			purpose,
		});
		assert.equal(status, 200);
		assert.equal(await purposeOf(step), purpose);
	}
	const [jobCreated, created] = await create(
		{ job: "cadence", for_user: "alex" },
		{
			party_id: CLIENT,
			what: "Check on the example plan",
			purpose: "vendor_hunt",
		},
	);
	assert.equal(jobCreated, 201);
	assert.equal(await purposeOf(created.next_step_id), "vendor_hunt");
	assert.equal(await purposeOf(await newStep()), null);
});

test("each done path copies the latest purpose once, cancel copies none and Undo keeps the original", async () => {
	const successorOf = async (step: string) =>
		(
			await db.query(
				"select id, purpose from next_step where repeat_predecessor_id = $1 and status = 'open'",
				[step],
			)
		).rows;
	const repeating = () =>
		newStep({
			due_on: "2032-06-07",
			repeat_cadence: "every_week",
			purpose: "follow_up",
		});

	const manual = await repeating();
	const [, receipt] = await act(manual, "end", { resolution: "done" });
	assert.ok(isArguments(receipt.successor));
	const successor = String(receipt.successor.next_step_id);
	assert.deepEqual(await successorOf(manual), [
		{ id: successor, purpose: "follow_up" },
	]);
	assert.equal((await act(manual, "reopen", {}))[0], 200);
	assert.equal(await purposeOf(manual), "follow_up");
	assert.equal((await stepNow(successor)).status, "expired");

	const [, again] = await act(manual, "end", { resolution: "done" });
	assert.ok(isArguments(again.successor));
	const changed = String(again.successor.next_step_id);
	assert.equal(
		(
			await act(changed, "changes", {
				seen_change_id: await seen(changed),
				strict_version: true,
				purpose: "fulfill",
			})
		)[0],
		200,
	);
	assert.equal((await act(manual, "reopen", {}))[0], 409);
	const [, latest] = await act(changed, "end", { resolution: "done" });
	assert.ok(isArguments(latest.successor));
	assert.deepEqual(await successorOf(changed), [
		{ id: latest.successor.next_step_id, purpose: "fulfill" },
	]);

	const delegated = await repeating();
	await db.query(`begin; select set_config('engine.user_id', '${ALEX}', true);
		select complete_next_step('${delegated}', now(), null); commit;`);
	assert.deepEqual(
		(await successorOf(delegated)).map((row) => row.purpose),
		["follow_up"],
	);

	const cancelled = await repeating();
	assert.equal(
		(
			await act(cancelled, "end", {
				resolution: "cancelled",
				reason: "No longer needed",
			})
		)[0],
		200,
	);
	assert.deepEqual(await successorOf(cancelled), []);
	assert.equal(await purposeOf(cancelled), "follow_up");
});

test("accepting a mail task proposal stores who owes the action and the database refuses other shapes", async () => {
	const run = (statements: string) =>
		db.query(`begin; ${statements} commit;`).catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	await run(`select set_config('engine.job', 'old_system', true);
		insert into job values ('mail_capture', 'Example mail capture') on conflict do nothing;`);
	const propose = async (event: string | null) => {
		const [deal, email, proposal] = [randomUUID(), randomUUID(), randomUUID()];
		await run(`select set_config('engine.job', 'old_system', true);
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal ${deal}', '${ALEX}');
			insert into activity (id, kind, happened_at) values ('${email}', 'email', '2032-01-01');
			insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');`);
		await run(`select set_config('engine.job', 'mail_capture', true);
			select set_config('engine.user_id', '${ALEX}', true);
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what,
				owner_party_id, mail_event)
			values ('${proposal}', 'next_step', '${email}', 'email', 'Example quote', 'mail_capture', '${deal}',
				'Example action', '${ALEX}', ${event === null ? "null" : `'${event}'`});`);
		return proposal;
	};
	for (const [event, purpose] of [
		["inbound_request", "fulfill"],
		["sent_promise", "fulfill"],
		["inbound_promise", "follow_up"],
		["sent_request", "follow_up"],
		[null, null],
	] as const) {
		const proposal = await propose(event);
		await run(`select set_config('engine.user_id', '${ALEX}', true);
			update proposal set status = 'accepted' where id = '${proposal}';`);
		assert.equal(await purposeOf(proposal), purpose, String(event));
	}
	await assert.rejects(propose("waiting"), {
		constraint: "proposal_mail_event",
	});
	await assert.rejects(
		run(`select set_config('engine.job', 'old_system', true);
			insert into next_step (deal_id, what, purpose) values ('${DEAL}', 'Example', 'waiting');`),
		{ constraint: "next_step_purpose" },
	);
	const { rows } = await db.query(`select
		has_column_privilege('engine_reader', 'next_partner.next_step', 'purpose', 'select') as view,
		has_column_privilege('engine_reader', 'next.next_step', 'purpose', 'select') as base,
		exists (select from information_schema.columns where table_schema = 'next_partner'
			and table_name = 'proposal' and column_name = 'mail_event') as partner_mail_event`);
	assert.deepEqual(rows, [
		{ view: true, base: false, partner_mail_event: false },
	]);
});

test("a failed successor insert rolls back completion and its Activity line", async () => {
	const step = await newStep({
		due_on: "2032-01-01",
		repeat_cadence: "every_week",
	});
	const {
		rows: [original],
	} = await db.query("select deal_id from next_step where id = $1", [step]);
	await db.query(`alter table next_step add constraint fixture_refuses_successor
		check (repeat_predecessor_id is distinct from '${step}')`);
	try {
		assert.equal((await act(step, "end", { resolution: "done" }))[0], 422);
		assert.equal((await stepNow(step)).status, "open");
		assert.equal(
			(
				await db.query("select from activity_about where deal_id = $1", [
					original.deal_id,
				])
			).rowCount,
			0,
		);
	} finally {
		await db.query(
			"alter table next_step drop constraint fixture_refuses_successor",
		);
	}
});

// The repeat migration predates the mail task purpose, so it replays on the shape it was written for.
const WITHOUT_MAIL_TASK_PURPOSE = `
	${PRE_PARTY_MAIL_FILING}
	do $$
	declare
		step_view text := regexp_replace(pg_get_viewdef('next_partner.next_step'), ',[[:space:]]+(s[.])?purpose', '');
		date_view text := pg_get_viewdef('next_partner.deal_next_date');
	begin
		drop view next_partner.deal_next_date, next_partner.next_step;
		execute 'create view next_partner.next_step as ' || step_view;
		execute 'create view next_partner.deal_next_date as ' || date_view;
	end $$;
	grant select on next_partner.next_step, next_partner.deal_next_date to engine_reader;
	alter table next_step drop column purpose;
	alter table proposal drop column mail_event;
`;

test("the PG18 repeat migration reapplies twice on populated schema without changing its catalog or rows", async () => {
	const migration = await readSchema("add-next-step-repeat.sql");
	const later = [
		await readSchema("add-deal-step-completion-outcome.sql"),
		await readSchema("add-mail-task-purpose.sql"),
	];
	const catalog = async () =>
		(
			await db.query(`
		select column_name, data_type, is_nullable, column_default
			from information_schema.columns where table_schema in ('next', 'next_partner')
				and table_name in ('next_step', 'proposal') and column_name <> 'doc_work_id'
			order by table_schema, table_name, ordinal_position
	`)
		).rows;
	const rules = async () =>
		(
			await db.query(`
		select conname, pg_get_constraintdef(oid) as definition from pg_constraint
			where conrelid in ('next.next_step'::regclass, 'next.proposal'::regclass) order by conname
	`)
		).rows;
	const snapshot = async () => ({
		columns: await catalog(),
		constraints: await rules(),
		nextStep: (await db.query("select * from next_step where id = $1", [step]))
			.rows,
		sequence: (await db.query("select max(id) as id from change")).rows,
		definitions: (
			await db.query(`select pg_get_viewdef('next_partner.next_step') as view,
				pg_get_functiondef('decide_proposal()'::regprocedure) as decision,
				pg_get_functiondef('complete_next_step(uuid,timestamptz,text)'::regprocedure) as delegate,
				pg_get_functiondef('complete_next_step(uuid,timestamptz,text,text)'::regprocedure) as completion,
				pg_get_functiondef('settle_next_step_by_email(uuid,uuid,text,text,text)'::regprocedure) as settlement`)
		).rows,
		grants: (
			await db.query(`select grantee, column_name, privilege_type from information_schema.column_privileges
			where table_schema in ('next', 'next_partner') and table_name in ('next_step', 'proposal')
			order by table_schema, table_name, grantee, column_name, privilege_type`)
		).rows,
	});
	const step = await newStep({
		due_on: "2032-01-01",
		repeat_cadence: "every_week",
	});
	const before = await snapshot();
	const apply = (sql: string) =>
		db.query(sql).catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	await db.query(WITHOUT_MAIL_TASK_PURPOSE);
	for (const file of [migration, migration, ...later, ...later])
		await apply(file);
	await apply(await readSchema("add-party-mail-filing.sql"));
	await apply(await readSchema("add-doc-acts-playbook.sql"));
	assert.deepEqual(await snapshot(), before);
});

async function readDealStep(caller: Caller, deal: string, step: unknown) {
	const response = await request(
		caller,
		`deals/${deal}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const page: unknown = await response.json();
	assert.ok(isArguments(page) && Array.isArray(page.next_actions));
	const row = page.next_actions
		.filter(isArguments)
		.find((action) => action.id === step);
	assert.ok(
		row && Array.isArray(row.step_items) && row.step_items.every(isArguments),
	);
	return { row, items: row.step_items };
}

test("uppercase step and item UUIDs use the current version and replay the same progress receipt", async () => {
	const caller = { user: "alex" };
	const deal = randomUUID();
	const step = "00000000-0000-4000-8000-0000000000ab";
	const item = {
		id: "00000000-0000-4000-8000-0000000000cd",
		bullet: "Check the suite",
		completed_at: "2025-01-01T12:00:00+00:00",
		completed_by_user_id: ALEX,
	};
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example UUID deal', '${ALEX}');
		insert into next_step (id, deal_id, what, item_title, source_ref)
		values ('${step}', '${deal}', 'Review the suite', 'Suite review', 'example:copy');
		update next_step set step_items = '${JSON.stringify([item])}' where id = '${step}';
		commit;`);

	const checked = await readDealStep(caller, deal, step);
	assert.deepEqual(checked.items, [item]);
	const version = checked.row.change_id;
	assert.ok(typeof version === "number" && version > 0);
	const uppercasePath = `next-steps/${step.toUpperCase()}/items/${item.id.toUpperCase()}/progress`;
	const args = { idempotency_key: randomUUID(), completed: false };
	const [stale, conflict] = await save(caller, uppercasePath, {
		...args,
		base_version: 0,
	});
	assert.equal(stale, 409);
	assert.partialDeepStrictEqual(conflict, {
		error: "version_conflict",
		current_version: version,
	});
	const preserved = await readDealStep(caller, deal, step);
	assert.deepEqual(preserved.items, [item]);
	assert.equal(preserved.row.change_id, version);

	const edit = { ...args, base_version: version };
	const [saved, receipt] = await save(caller, uppercasePath, edit);
	assert.equal(saved, 200);
	const cleared = await readDealStep(caller, deal, step);
	assert.deepEqual(cleared.items, [
		{ ...item, completed_at: null, completed_by_user_id: null },
	]);
	const change = cleared.row.change_id;
	assert.ok(typeof change === "number" && change > version);
	assert.deepEqual(receipt, {
		next_step_id: step,
		item_id: item.id,
		change_id: change,
	});
	assert.deepEqual(
		await save(caller, `next-steps/${step}/items/${item.id}/progress`, edit),
		[200, { ...receipt, replayed: true }],
	);
});

test("a step item edit replays when the item UUID changes case", async () => {
	const step = await newStep();
	const item = {
		id: "00000000-0000-4000-8000-0000000000cd",
		bullet: "Check the suite",
		completed_at: null,
		completed_by_user_id: null,
	};
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update next_step set step_items = '${JSON.stringify([item])}' where id = '${step}';
		commit;`);

	const args = {
		idempotency_key: randomUUID(),
		seen_change_id: await seen(step),
	};
	const edit = { id: item.id, bullet: "Check access to the suite" };
	const [saved, receipt] = await act(step, "changes", {
		...args,
		step_items: [{ ...edit, id: edit.id.toUpperCase() }],
	});
	assert.equal(saved, 200, JSON.stringify(receipt));
	assert.deepEqual(
		await act(step, "changes", { ...args, step_items: [edit] }),
		[200, { ...receipt, replayed: true }],
	);
});

test("exact step items keep their progress through edits, races and repeat completion", async () => {
	const caller = { user: PARTNERS[0] };
	const stepId = await newStep({
		owner_party_id: coverJoe,
		what: "Review the plan.\nSend the update.",
		due_on: "2001-01-31",
		repeat_cadence: "every_month",
	});
	const { deal_id: deal } = (
		await db.query("select deal_id from next_step where id = $1", [stepId])
	).rows[0];
	const bullets = ["Check the suite", "Check the suite", FACTS[1]];
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update next_step set item_bullets = '${JSON.stringify(bullets)}' where id = '${stepId}'; commit;`);
	const readStep = (step: unknown) => readDealStep(caller, deal, step);
	const initial = await readStep(stepId);
	const [first, second, fact] = initial.items;
	assert.ok(first && second && fact);
	assert.equal(initial.row.description, "Review the plan.\nSend the update.");
	assert.deepEqual(initial.row.bullets, bullets);
	assert.deepEqual(
		initial.items.map((item) => item.bullet),
		bullets,
	);
	assert.equal(new Set(initial.items.map((item) => item.id)).size, 3);
	assert.deepEqual(initial.row.item_progress, { completed: 0, total: 3 });

	const progress = (
		item: unknown,
		base_version: unknown,
		completed: boolean,
		key = randomUUID(),
	) =>
		save(caller, `next-steps/${stepId}/items/${item}/progress`, {
			idempotency_key: key,
			base_version,
			completed,
		});
	const key = randomUUID();
	const [ticked, receipt] = await progress(
		second.id,
		initial.row.change_id,
		true,
		key,
	);
	assert.equal(ticked, 200);
	assert.equal(receipt.change_id, await seen(stepId));
	assert.deepEqual(
		await progress(second.id, initial.row.change_id, true, key),
		[200, { ...receipt, replayed: true }],
	);
	const [stale, conflict] = await progress(
		first.id,
		initial.row.change_id,
		true,
	);
	assert.equal(stale, 409);
	assert.partialDeepStrictEqual(conflict, {
		error: "version_conflict",
		current_version: receipt.change_id,
	});
	const checked = await readStep(stepId);
	assert.deepEqual(checked.row.item_progress, { completed: 1, total: 3 });
	assert.equal(checked.items[0]?.completed_at, null);
	assert.equal(checked.items[1]?.completed_by_user_id, coverJoe);
	assert.equal(typeof checked.items[1]?.completed_at, "string");

	const [edited, edit] = await act(stepId, "changes", {
		seen_change_id: checked.row.change_id,
		step_items: [
			{ id: second.id, bullet: "Check access to the suite" },
			{ id: fact.id, bullet: fact.bullet },
			{ id: first.id, bullet: first.bullet },
			{ bullet: first.bullet },
		],
	});
	assert.equal(edited, 200);
	const reordered = await readStep(stepId);
	assert.deepEqual(reordered.items.map((item) => item.id).slice(0, 3), [
		second.id,
		fact.id,
		first.id,
	]);
	assert.deepEqual(reordered.items[0], {
		...checked.items[1],
		bullet: "Check access to the suite",
	});
	assert.deepEqual(reordered.items[1]?.bullet, FACTS[1]);
	assert.deepEqual(
		reordered.row.bullets,
		reordered.items.map((item) => item.bullet),
	);
	assert.equal(new Set(reordered.items.map((item) => item.id)).size, 4);
	assert.equal(reordered.items[3]?.completed_at, null);
	assert.equal((await progress(randomUUID(), edit.change_id, true))[0], 404);
	assert.equal(
		(
			await act(stepId, "changes", {
				seen_change_id: checked.row.change_id,
				step_items: [],
			})
		)[0],
		409,
	);
	assert.equal(
		(
			await act(stepId, "changes", {
				seen_change_id: edit.change_id,
				step_items: [
					{ id: second.id, bullet: "One" },
					{ id: second.id, bullet: "Two" },
				],
			})
		)[0],
		400,
	);

	const races = await Promise.all([
		progress(first.id, edit.change_id, true),
		progress(fact.id, edit.change_id, true),
	]);
	assert.deepEqual(races.map(([status]) => status).sort(), [200, 409]);
	const afterRace = await readStep(stepId);
	assert.deepEqual(afterRace.row.item_progress, { completed: 2, total: 4 });
	const winner = races[0][0] === 200 ? first : fact;
	assert.equal(
		afterRace.items.find((item) => item.id === winner.id)?.completed_by_user_id,
		coverJoe,
	);
	const [unticked] = await progress(second.id, await seen(stepId), false);
	assert.equal(unticked, 200);
	const unchecked = await readStep(stepId);
	assert.equal(unchecked.items[0]?.completed_at, null);
	assert.equal(unchecked.items[0]?.completed_by_user_id, null);
	for (const item of unchecked.items.filter(
		(item) => item.completed_at === null,
	)) {
		assert.equal((await progress(item.id, await seen(stepId), true))[0], 200);
	}
	const allChecked = await readStep(stepId);
	assert.equal(allChecked.row.status, "open");
	assert.deepEqual(allChecked.row.item_progress, { completed: 4, total: 4 });

	const activity = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at, summary)
		values ('${activity}', 'note', '2025-01-01', 'The example work was finished.');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal}'); commit;`);
	const [proposed, proposal] = await save(
		{ job: "agent", for_user: caller.user },
		"proposals",
		{
			idempotency_key: randomUUID(),
			kind: "next_step_done",
			activity_id: activity,
			deal_id: deal,
			next_step_id: stepId,
			evidence: "The example work was finished.",
		},
	);
	assert.equal(proposed, 201, JSON.stringify(proposal));
	const [done, completed] = await save(
		caller,
		`proposals/${proposal.proposal_id}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "accept",
		},
	);
	assert.equal(done, 200);
	assert.ok(isArguments(completed.successor));
	const successor = await readStep(completed.successor.next_step_id);
	assert.deepEqual(successor.row.bullets, allChecked.row.bullets);
	assert.deepEqual(successor.row.item_progress, { completed: 0, total: 4 });
	assert.ok(
		successor.items.every(
			(item) =>
				item.completed_at === null && item.completed_by_user_id === null,
		),
	);
	const oldIds = new Set(allChecked.items.map((item) => item.id));
	assert.ok(successor.items.every((item) => !oldIds.has(item.id)));
	const original = await readStep(stepId);
	assert.equal(original.row.status, "done");
	assert.deepEqual(original.items, allChecked.items);
	assert.equal((await progress(first.id, await seen(stepId), false))[0], 409);
});

test("Home and the deal reload the saved repeat and its exact Activity line", async () => {
	const original = await newStep({
		due_on: "2092-01-31",
		repeat_cadence: "every_month",
	});
	const [, receipt] = await act(original, "end", { resolution: "done" });
	assert.ok(isArguments(receipt.successor));
	const { next_step_id: id, due_on, activity_id } = receipt.successor;
	assert.equal(due_on, "2092-02-29");
	const {
		rows: [step],
	} = await db.query("select deal_id from next_step where id = $1", [original]);
	const caller = { user: "alex" };
	const readHome = async () => {
		const res = await request(caller, "home/inbox", { method: "GET" }, {});
		assert.equal(res.status, 200);
		const body: unknown = await res.json();
		assert.ok(isArguments(body) && Array.isArray(body.items));
		return body.items.filter(isArguments);
	};
	const home = await readHome();
	assert.partialDeepStrictEqual(
		home.find((r) => r.action_id === id),
		{
			repeat_cadence: "every_month",
			due_on,
		},
	);
	assert.equal(
		home.find((r) => r.action_id === original)?.undo_completion,
		true,
	);

	const res = await request(
		caller,
		`deals/${step.deal_id}`,
		{ method: "GET" },
		{},
	);
	assert.equal(res.status, 200);
	const deal: unknown = await res.json();
	assert.ok(
		isArguments(deal) &&
			Array.isArray(deal.next_actions) &&
			Array.isArray(deal.thread),
	);
	assert.partialDeepStrictEqual(
		deal.next_actions.filter(isArguments).find((s) => s.id === id),
		{
			repeat_cadence: "every_month",
			due_on,
			status: "open",
		},
	);
	assert.equal(
		deal.thread.filter(isArguments).filter((a) => a.id === activity_id).length,
		1,
	);
	assert.equal(
		(
			await act(String(id), "end", {
				resolution: "done",
				done_at: "2092-02-29T12:00Z",
			})
		)[0],
		200,
	);
	assert.equal(
		(await readHome()).find((r) => r.action_id === original)?.undo_completion,
		false,
	);
	assert.equal(
		(await act(original, "reopen", { base_version: receipt.change_id }))[0],
		409,
	);
});

for (const { kind, id, party_id } of OLD_ROLES) {
	test(`the ${kind} role editor can save and reload repeat by exact step ID`, async () => {
		const joe = { user: "joe" };
		const [made, step] = await create(joe, {
			old_role: { kind, id },
			what: "Review the example plan",
			due_on: "2092-01-31",
			repeat_cadence: "every_month",
			purpose: "fulfill",
		});
		assert.equal(made, 201);
		assert.equal(step.party_id, party_id);
		const [status, edit] = await save(
			joe,
			`next-steps/${step.next_step_id}/changes`,
			{
				idempotency_key: randomUUID(),
				seen_change_id: step.change_id,
				repeat_cadence: "every_2_weeks",
			},
		);
		assert.equal(status, 200);
		const response = await request(
			joe,
			`next-steps/${step.next_step_id}`,
			{ method: "GET" },
			{},
		);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("Cache-Control"), "private, no-store");
		const {
			rows: [party],
		} = await db.query("select id, name from party where id = $1", [party_id]);
		assert.deepEqual(await response.json(), {
			id: step.next_step_id,
			what: "Review the example plan",
			party,
			due: "2092-01-31",
			status: "open",
			cadence: "every_2_weeks",
			change_id: edit.change_id,
		});
	});
}

test("one step reads without a party, and an invalid or unknown ID is refused", async () => {
	const id = await newStep();
	const read = async (step: string) => {
		const res = await request(
			{ user: "joe" },
			`next-steps/${step}`,
			{ method: "GET" },
			{},
		);
		assert.equal(res.headers.get("Cache-Control"), "private, no-store");
		return [res.status, await res.json()] as const;
	};
	const [status, step] = await read(id.toUpperCase());
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(step, { id, party: null, cadence: null });
	for (const [given, refused, error] of [
		["example", 400, "invalid_field_value"],
		[randomUUID(), 404, "not_found"],
	] as const) {
		const [status, body] = await read(given);
		assert.equal(status, refused);
		assert.partialDeepStrictEqual(body, { error });
	}
});

test("Home and the deal reload a typed step's purpose without inventing a due date", async () => {
	const caller = { user: "alex" };
	const owed = await newStep({ purpose: "fulfill" });
	const chase = await newStep({ purpose: "follow_up" });
	const plain = await newStep();
	const res = await request(caller, "home/inbox", { method: "GET" }, {});
	assert.equal(res.status, 200);
	const home: unknown = await res.json();
	assert.ok(isArguments(home) && Array.isArray(home.items));
	const items = home.items.filter(isArguments);
	const card = (step: string) => items.find((r) => r.action_id === step);
	assert.partialDeepStrictEqual(card(owed), {
		purpose: "fulfill",
		due_on: null,
	});
	assert.equal(card(owed)?.draft_intent, undefined);
	assert.partialDeepStrictEqual(card(chase), {
		purpose: "follow_up",
		draft_intent: "chase",
		due_on: null,
	});
	assert.equal(card(plain)?.purpose, undefined);
	const {
		rows: [step],
	} = await db.query("select deal_id from next_step where id = $1", [chase]);
	const deal = await request(
		caller,
		`deals/${step.deal_id}`,
		{ method: "GET" },
		{},
	);
	const page: unknown = await deal.json();
	assert.ok(isArguments(page) && Array.isArray(page.next_actions));
	assert.partialDeepStrictEqual(
		page.next_actions.filter(isArguments).find((s) => s.id === chase),
		{ purpose: "follow_up", due_on: null },
	);
});

test("only a human cancelling their own partner step leaves a private signal", async () => {
	for (const [owner, actor, expected] of [
		["alex", { user: "alex" }, false],
		["joe", { user: "dell" }, false],
		["joe", { job: "agent", for_user: "joe" }, false],
		["joe", { user: "joe" }, true],
	] as const) {
		const [status, step] = await create(
			{ user: owner },
			{ property_id: PROPERTY, what: "Check the plan" },
		);
		assert.equal(status, 201);
		const [ended, result] = await save(
			actor,
			`next-steps/${step.next_step_id}/end`,
			{
				idempotency_key: randomUUID(),
				base_version: await seen(step.next_step_id),
				resolution: "cancelled",
				reason: "Already checked",
			},
		);
		assert.equal(ended, 200, JSON.stringify(result));
		assert.equal((await stepNow(step.next_step_id)).status, "cancelled");
		assert.deepEqual(
			(
				await db.query(
					"select user_id,source_action_id from doc_preference_signal where source_action_id like $1",
					[`drop_step/${step.next_step_id}/%`],
				)
			).rows,
			expected
				? [
						{
							user_id: coverJoe,
							source_action_id: `drop_step/${step.next_step_id}/${result.change_id}`,
						},
					]
				: [],
		);
	}
});

test("complete_next_step ticks deal_todo_progress for direct and merged workflow_step proposals without overwriting existing progress", async () => {
	const directDeal = randomUUID();
	const mergedDeal = randomUUID();
	const skippedDeal = randomUUID();
	const alreadyDoneDeal = randomUUID();
	const directProposal = randomUUID();
	const mergedStep = randomUUID();
	const mergedProposal = randomUUID();
	const skippedProposal = randomUUID();
	const alreadyDoneProposal = randomUUID();
	const earlierDoneAt = "2026-01-10T15:00:00Z";
	const completedAt = "2026-05-01T18:00:00Z";

	await db
		.query(`
		begin;
		set local engine.job = 'old_system';
		insert into todo (key, completion_mode) values
			('wf_direct_tick', 'partner_checked'),
			('wf_merged_tick', 'partner_checked'),
			('wf_skipped_keep', 'partner_checked'),
			('wf_done_keep', 'partner_checked')
		on conflict do nothing;
		insert into deal (id, name, owner_user_id) values
			('${directDeal}', 'Example Direct Workflow Deal', '${coverJoe}'),
			('${mergedDeal}', 'Example Merged Workflow Deal', '${coverJoe}'),
			('${skippedDeal}', 'Example Skipped Workflow Deal', '${coverJoe}'),
			('${alreadyDoneDeal}', 'Example Done Workflow Deal', '${coverJoe}');
		set local engine.job = 'workflow_suggestions';
		insert into proposal (id, kind, deal_id, what, owner_party_id, evidence, proposed_by_job, todo_key) values
			('${directProposal}', 'workflow_step', '${directDeal}', 'Complete direct workflow step', '${coverJoe}', 'Workflow checklist', 'workflow_suggestions', 'wf_direct_tick'),
			('${mergedProposal}', 'workflow_step', '${mergedDeal}', 'Complete merged workflow step', '${coverJoe}', 'Workflow checklist', 'workflow_suggestions', 'wf_merged_tick'),
			('${skippedProposal}', 'workflow_step', '${skippedDeal}', 'Skipped workflow step', '${coverJoe}', 'Workflow checklist', 'workflow_suggestions', 'wf_skipped_keep'),
			('${alreadyDoneProposal}', 'workflow_step', '${alreadyDoneDeal}', 'Already done workflow step', '${coverJoe}', 'Workflow checklist', 'workflow_suggestions', 'wf_done_keep');
		set local engine.job = '';
		set local engine.user_id = '${coverJoe}';
		insert into next_step (id, deal_id, what, owner_party_id) values
			('${mergedStep}', '${mergedDeal}', 'Existing open step to merge into', '${coverJoe}');
		update proposal set status = 'accepted' where id = '${directProposal}';
		select set_config('engine.proposal_merged_step', '${mergedStep}', true);
		update proposal set status = 'accepted' where id = '${mergedProposal}';
		select set_config('engine.proposal_merged_step', '', true);
		update proposal set status = 'accepted' where id = '${skippedProposal}';
		update proposal set status = 'accepted' where id = '${alreadyDoneProposal}';
		insert into deal_todo_progress (deal_id, todo_key, skip_reason)
			values ('${skippedDeal}', 'wf_skipped_keep', 'Not applicable for this tenant')
			on conflict (deal_id, todo_key) do update set skip_reason = excluded.skip_reason;
		insert into deal_todo_progress (deal_id, todo_key, completed_at)
			values ('${alreadyDoneDeal}', 'wf_done_keep', '${earlierDoneAt}')
			on conflict (deal_id, todo_key) do update set completed_at = excluded.completed_at;
		commit;
	`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});

	for (const stepId of [
		directProposal,
		mergedStep,
		skippedProposal,
		alreadyDoneProposal,
	]) {
		const [status, result] = await save(
			{ user: "joe" },
			`next-steps/${stepId}/end`,
			{
				idempotency_key: randomUUID(),
				base_version: await seen(stepId),
				resolution: "done",
				done_at: completedAt,
			},
		);
		assert.equal(status, 200, JSON.stringify(result));
	}

	const { rows } = await db.query<{
		deal_id: string;
		todo_key: string;
		completed_at: string | null;
		skip_reason: string | null;
	}>(
		`select deal_id, todo_key, completed_at::text, skip_reason
		from deal_todo_progress
		where deal_id = any($1::uuid[])
		order by todo_key`,
		[[directDeal, mergedDeal, skippedDeal, alreadyDoneDeal]],
	);
	const byKey = new Map(rows.map((r) => [r.todo_key, r]));
	assert.equal(
		Date.parse(byKey.get("wf_direct_tick")?.completed_at ?? ""),
		Date.parse(completedAt),
	);
	assert.equal(
		Date.parse(byKey.get("wf_merged_tick")?.completed_at ?? ""),
		Date.parse(completedAt),
	);
	assert.equal(byKey.get("wf_skipped_keep")?.completed_at, null);
	assert.equal(
		byKey.get("wf_skipped_keep")?.skip_reason,
		"Not applicable for this tenant",
	);
	assert.equal(
		Date.parse(byKey.get("wf_done_keep")?.completed_at ?? ""),
		Date.parse(earlierDoneAt),
	);
});
