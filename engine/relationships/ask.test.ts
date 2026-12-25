import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	type Asked,
	askScenario,
	askVersion,
	centralDay,
	partners,
} from "./ask.test-support.ts";

type Scenario = Awaited<ReturnType<typeof askScenario>>;
const { joe, dell } = partners;
const refusal = ([status, body]: [number, Record<string, unknown>]) => [
	status,
	body.error,
];
const saved = ({ row }: Scenario, { ask_id }: Pick<Asked, "ask_id">) =>
	row(`select a.response, a.answered_at is not null as dated, s.status
		from connector_ask a join next_step s on s.id = a.next_step_id where a.id = '${ask_id}'`);

const link = async (
	{ db }: Scenario,
	kind: "knows" | "can_introduce",
	from: string,
	to: string,
	started = "null",
) => {
	const id = randomUUID();
	await db.query(`insert into party_link (id, kind, party_id, other_party_id, started_on)
		values ('${id}', '${kind}', '${from}', '${to}', ${started})`);
	return id;
};

const scenario = async (t: TestContext) => {
	const s = await askScenario(t);
	return { ...s, ...(await s.pair()) };
};

test("one ask puts one step on the assignee's Home, and the connector takes no second ask", async (t) => {
	const s = await scenario(t);
	const { connector, target, ask, row, day } = s;
	const other = await s.party("Example Other Target");
	const { ask_id, next_step_id } = await s.asked(connector, target, {
		to: "dell",
	});
	assert.deepEqual(
		await row(`select a.id, a.connector_party_id, a.target_party_id, a.requested_by_user_id, a.assigned_to_user_id,
				a.basis, a.response, s.party_id, s.owner_party_id, s.purpose, s.status, s.due_on::text as due_on, s.what
			from connector_ask a join next_step s on s.id = a.next_step_id where s.id = '${next_step_id}'`),
		{
			id: ask_id,
			connector_party_id: connector,
			target_party_id: target,
			requested_by_user_id: joe,
			assigned_to_user_id: dell,
			basis: "roster",
			response: null,
			party_id: connector,
			owner_party_id: dell,
			purpose: "follow_up",
			status: "open",
			due_on: await day(),
			what: "Ask Avery if they know Dr. Tran. Both are named on a deal.",
		},
	);

	const fresh = askVersion(connector, other, { open_ask_id: ask_id });
	const [stale, conflict] = await ask(connector, other, { by: "dell" });
	assert.deepEqual(
		[stale, conflict.error, conflict.current_version],
		[409, "version_conflict", fresh],
	);
	const [status, open] = await ask(connector, other, {
		by: "dell",
		version: fresh,
	});
	assert.deepEqual(
		[status, open.error, open.ask_id],
		[409, "ask_already_open", ask_id],
	);
	assert.deepEqual(
		await row(`select (select count(*)::int from connector_ask) as asks,
			(select count(*)::int from next_step) as steps`),
		{ asks: 1, steps: 1 },
	);
});

test("two partners asking one connector at once save one ask", async (t) => {
	const { connector, target, ask, party, row } = await scenario(t);
	const other = await party("Example Other Target");
	const results = await Promise.all([
		ask(connector, target),
		ask(connector, other, { by: "dell" }),
	]);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	assert.deepEqual(await row("select count(*)::int as n from connector_ask"), {
		n: 1,
	});
});

test("an unrelated open step on the connector is named and left alone", async (t) => {
	const { db, connector, target, ask, row } = await scenario(t);
	const step = randomUUID();
	await db.query(`insert into next_step (id, party_id, owner_party_id, what)
		values ('${step}', '${connector}', '${dell}', 'Send the floor plan')`);
	const before = await row(`select to_jsonb(s) as step from next_step s`);
	const [status, body] = await ask(connector, target, { to: "dell" });
	assert.deepEqual(
		[status, body.error, body.next_step_id],
		[409, "open_step_exists", step],
	);
	assert.deepEqual(await row(`select to_jsonb(s) as step from next_step s`), {
		...before,
	});
	assert.deepEqual(await row("select count(*)::int as n from connector_ask"), {
		n: 0,
	});
});

test("an ask names two known parties, a partner and their own link", async (t) => {
	const s = await scenario(t);
	const { db, connector, target, ask } = s;
	const stranger = await s.party("Example Stranger");
	await db.query(
		`insert into app_user (id, slug) values ('${stranger}', 'example')`,
	);
	const missing = randomUUID();
	const invalid = [400, "invalid_field_value"];
	const absent = [404, "not_found"];
	const elsewhere = await link(s, "knows", connector, stranger);
	const reverseOffer = await link(s, "can_introduce", target, connector);
	for (const [sent, expected] of [
		[ask(missing, target), absent],
		[ask(connector, missing), absent],
		[ask(connector, connector), invalid],
		[ask(connector, target, { assigned_to_user_id: stranger }), invalid],
		[ask(connector, target, { party_link_id: missing }), absent],
		[ask(connector, target, { party_link_id: elsewhere }), invalid],
		[ask(connector, target, { party_link_id: reverseOffer }), invalid],
	] as const)
		assert.deepEqual(refusal(await sent), expected);

	// Knowing goes both ways, whichever of them the link names first.
	const known = await link(s, "knows", target, connector);
	const { ask_id } = await s.asked(connector, target, {
		party_link_id: known,
		basis: "acquaintance",
		version: askVersion(connector, target, {
			basis: "acquaintance",
			link: { id: known },
		}),
	});
	assert.deepEqual(
		await s.row(
			`select party_link_id from connector_ask where id = '${ask_id}'`,
		),
		{ party_link_id: known },
	);
});

test("an offer changed or grown old since the partner looked refuses the ask", async (t) => {
	const s = await scenario(t);
	const { db, connector, target } = s;
	const id = await link(s, "can_introduce", connector, target, centralDay);
	const today = await s.day();
	let seen = askVersion(connector, target, { basis: "recheck", link: { id } });
	for (const [change, current] of [
		[
			`recipient_user_id = '${dell}'`,
			{ basis: "offer", link: { id, recipient_user_id: dell } },
		],
		[
			`started_on = ${centralDay} - 91`,
			{ basis: "recheck", link: { id, recipient_user_id: dell } },
		],
		[
			`ended_on = '${today}'`,
			{
				basis: "recheck",
				link: { id, recipient_user_id: dell, ended_on: today },
			},
		],
	] as const) {
		await db.query(`update party_link set ${change} where id = '${id}'`);
		const [status, conflict] = await s.ask(connector, target, {
			basis: "offer",
			party_link_id: id,
			version: seen,
		});
		const now = askVersion(connector, target, current);
		assert.deepEqual(
			[status, conflict.error, conflict.current_version],
			[409, "version_conflict", now],
			change,
		);
		seen = now;
	}
});

test("the link on record decides what the ask says", async (t) => {
	const s = await askScenario(t);
	for (const [basis, kind, recipient_user_id, what] of [
		[
			"offer",
			"can_introduce",
			joe,
			"Ask Avery to introduce us to Dr. Tran. They offered to.",
		],
		[
			"recheck",
			"can_introduce",
			undefined,
			"Ask Avery if their offer to introduce us to Dr. Tran still stands.",
		],
		[
			"acquaintance",
			"knows",
			undefined,
			"Ask Avery for an introduction to Dr. Tran. They know each other.",
		],
	] as const) {
		const { connector, target } = await s.pair();
		const id = await link(s, kind, connector, target, centralDay);
		if (recipient_user_id)
			await s.db.query(
				`update party_link set recipient_user_id = '${recipient_user_id}' where id = '${id}'`,
			);
		const { ask_id } = await s.asked(connector, target, {
			basis: "roster",
			party_link_id: id,
			version: askVersion(connector, target, {
				basis,
				link: { id, ...(recipient_user_id && { recipient_user_id }) },
			}),
		});
		assert.deepEqual(
			await s.row(`select a.basis, s.what from connector_ask a
				join next_step s on s.id = a.next_step_id where a.id = '${ask_id}'`),
			{ basis, what },
		);
	}
});

test("finishing the step on Home closes the ask, and reopening the step leaves it closed", async (t) => {
	const s = await scenario(t);
	const { connector, target, save, row, answer } = s;
	const opened = await s.asked(connector, target);
	const { next_step_id: step } = opened;
	const move = async (path: string, fields: object = {}) => {
		const { version } = await row(
			`select max(id)::int as version from change where table_name = 'next_step' and record = jsonb_build_object('id', '${step}'::uuid)`,
		);
		const [status, body] = await save(
			{ user: "joe" },
			`next-steps/${step}/${path}`,
			{ idempotency_key: randomUUID(), base_version: version, ...fields },
		);
		assert.equal(status, 200, JSON.stringify(body));
	};
	const closed = { response: "step_closed", dated: true };
	await move("end", { resolution: "done" });
	assert.deepEqual(await saved(s, opened), { ...closed, status: "done" });
	await move("reopen");
	assert.deepEqual(await saved(s, opened), { ...closed, status: "open" });
	assert.deepEqual(
		refusal(await answer(opened, { response: "will_introduce" })),
		[409, "version_conflict"],
	);
});

test("a promise to introduce or a not now ends the step and introduces nobody", async (t) => {
	const s = await askScenario(t);
	for (const response of ["will_introduce", "not_now"]) {
		const { connector, target } = await s.pair();
		const known = await link(s, "knows", connector, target);
		const opened = await s.asked(connector, target);
		const [status, body] = await s.answer(opened, { response });
		assert.equal(status, 200, JSON.stringify(body));
		assert.notEqual(body.version, opened.version);
		assert.equal(Object.hasOwn(body, "permission_id"), false);
		assert.deepEqual(await saved(s, opened), {
			response,
			dated: true,
			status: "done",
		});
		assert.deepEqual(
			await s.row(`select (select count(*)::int from introduction) as introductions,
				(select count(*)::int from name_permission) as permissions,
				(select ended_on from party_link where id = '${known}') as ended_on`),
			{ introductions: 0, permissions: 0, ended_on: null },
		);
		const [again, conflict] = await s.answer(
			{ ...opened, version: String(body.version) },
			{ response: "not_now" },
		);
		assert.deepEqual(
			[again, conflict.error, conflict.current_version],
			[409, "version_conflict", body.version],
		);
	}
});

test("only the partner who asked records the answer, once, from what they saw", async (t) => {
	const s = await scenario(t);
	const { connector, target, answer } = s;
	const opened = await s.asked(connector, target, { to: "dell" });
	const response = { response: "will_introduce" };
	assert.deepEqual(refusal(await answer(opened, response, "joe")), [
		404,
		"not_found",
	]);
	assert.deepEqual(
		refusal(
			await answer({ ...opened, ask_id: randomUUID() }, response, "dell"),
		),
		[404, "not_found"],
	);
	const [, stale] = await answer(
		{ ...opened, version: "0".repeat(64) },
		response,
		"dell",
	);
	assert.equal(stale.current_version, opened.version);
	const results = await Promise.all([
		answer(opened, response, "dell"),
		answer(opened, { response: "not_now" }, "dell"),
	]);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
});

test("leave to use a name lasts 60 days for the partner who asked, and never longer", async (t) => {
	const s = await scenario(t);
	const { connector, target, answer, row, day } = s;
	const opened = await s.asked(connector, target, { to: "dell" });
	const use = { response: "use_my_name", channel: "call" };
	for (const offset of [61, 0, -1])
		assert.deepEqual(
			refusal(
				await answer(opened, { ...use, expires_on: await day(offset) }, "dell"),
			),
			[400, "invalid_field_value"],
			`${offset} days`,
		);
	assert.deepEqual(await saved(s, opened), {
		response: null,
		dated: false,
		status: "open",
	});
	const [status, body] = await answer(opened, use, "dell");
	assert.equal(status, 200, JSON.stringify(body));
	assert.deepEqual(
		await row(`select id, ask_id, connector_party_id, target_party_id, granted_to_user_id, channel,
			granted_on::text as granted_on, expires_on::text as expires_on, used_at, revoked_at from name_permission`),
		{
			id: body.permission_id,
			ask_id: opened.ask_id,
			connector_party_id: connector,
			target_party_id: target,
			granted_to_user_id: dell,
			channel: "call",
			granted_on: await day(),
			expires_on: await day(60),
			used_at: null,
			revoked_at: null,
		},
	);
	assert.deepEqual(await saved(s, opened), {
		response: "use_my_name",
		dated: true,
		status: "done",
	});
});

test("a new permission replaces only the live one in its own scope", async (t) => {
	const s = await scenario(t);
	const { connector, target, row, day } = s;
	const grant = async (to: string, by: "joe" | "dell", expires_on: string) => {
		const opened = await s.asked(connector, to, { by });
		const [status, body] = await s.answer(
			opened,
			{ response: "use_my_name", channel: "text", expires_on },
			by,
		);
		assert.equal(status, 200, JSON.stringify(body));
		return body.permission_id;
	};
	const first = await grant(target, "joe", await day(1));
	const dells = await grant(target, "dell", await day(60));
	const elsewhere = await grant(await s.party("Other"), "joe", await day(5));
	const second = await grant(target, "joe", await day(30));
	const { live } = await row(
		"select jsonb_agg(id order by id) as live from name_permission where revoked_at is null",
	);
	assert.deepEqual(live, [dells, elsewhere, second].sort());
	assert.deepEqual(
		await row(
			`select revoked_at is not null as ended, used_at from name_permission where id = '${first}'`,
		),
		{ ended: true, used_at: null },
	);
});

test("a connector who does not know them ends every link between the two today", async (t) => {
	const s = await scenario(t);
	const { db, connector, target, row, day } = s;
	const offer = await link(s, "can_introduce", connector, target, centralDay);
	const known = await link(s, "knows", target, connector);
	const ahead = await link(
		s,
		"can_introduce",
		target,
		connector,
		`${centralDay} + 9`,
	);
	const other = await link(s, "knows", connector, await s.party("Other"));
	const former = randomUUID();
	await db.query(`insert into party_link (id, kind, party_id, other_party_id, ended_on)
		values ('${former}', 'knows', '${connector}', '${target}', '2026-01-05')`);
	const opened = await s.asked(connector, target, {
		basis: "recheck",
		party_link_id: offer,
		version: askVersion(connector, target, {
			basis: "recheck",
			link: { id: offer },
		}),
	});
	const [status, body] = await s.answer(opened, { response: "doesnt_know" });
	assert.equal(status, 200, JSON.stringify(body));
	assert.deepEqual(await saved(s, opened), {
		response: "doesnt_know",
		dated: true,
		status: "done",
	});
	assert.deepEqual(
		await row("select jsonb_object_agg(id, ended_on) as ended from party_link"),
		{
			ended: {
				[offer]: await day(),
				[known]: await day(),
				[ahead]: await day(9),
				[other]: null,
				[former]: "2026-01-05",
			},
		},
	);
});

test("ask evidence says who is asking, then what they heard", async (t) => {
	const s = await scenario(t);
	const { connector, target, evidence, day } = s;
	const opened = await s.asked(connector, target, { to: "dell" });
	const id = `ask:${opened.ask_id}`;
	const open = {
		id,
		sentence: "Dell is asking Avery if they know Dr. Tran.",
		on: await day(),
		precision: "day",
		trust: "recorded",
		partner: "dell",
		provenance: "Joe recorded this ask.",
		disagreement: null,
		corrections: [],
	};
	assert.deepEqual(await evidence(id), [200, open]);
	assert.deepEqual(await evidence(id, "dell"), [
		200,
		{
			...open,
			corrections: [
				{ command: "ask-response", label: "Record the answer", blocked: null },
			],
		},
	]);
	await s.answer(opened, { response: "not_now" }, "dell");
	assert.deepEqual(await evidence(id, "dell"), [
		200,
		{
			...open,
			sentence: "Avery said not now about Dr. Tran.",
			provenance: "Dell recorded this answer.",
		},
	]);
	const again = await s.asked(connector, target);
	await s.db.query(
		`update next_step set resolution = 'done' where id = '${again.next_step_id}'`,
	);
	const [, closed] = await evidence(`ask:${again.ask_id}`);
	assert.partialDeepStrictEqual(closed, {
		sentence: "The step to ask Avery about Dr. Tran ended without an answer.",
		provenance: "The Home step ended before anyone recorded an answer.",
	});
	const [missing] = await evidence(`ask:${randomUUID()}`);
	assert.equal(missing, 404);
});
