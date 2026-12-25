import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import {
	commandReceipt,
	decisionOf,
	evidence,
} from "../../shared/relationships-core.ts";
import {
	type ActiveAsk,
	type ActivePermission,
	type AskResponseCommand,
	askReceipt,
	askResponseReceipt,
	type Connector,
	type IntroBody,
	type IntroState,
	introBody,
	introBook,
	type PermissionEndAs,
	type RouteOption,
} from "../../shared/relationships-intro.ts";
import { recordBody } from "../../shared/relationships-record.ts";
import {
	type Claim,
	type ReviewDecisionCommand,
	reviewPage,
} from "../../shared/relationships-review.ts";
import { mailRevision } from "../activity/mail-task.ts";
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";

// The traces pre-registered in the Relationships drawing, §4.1 and §4.3, by number.
// Their fixture day is December 24, 2026 Central. PostgreSQL's current_date cannot be
// pinned, so each date keeps its distance from that day and is counted from today.
const centralDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
}).format(Date.now());
const day = (offset: number) =>
	new Date(Date.parse(centralDay) + offset * 86_400_000)
		.toISOString()
		.slice(0, 10);

const id = (n: number) =>
	`50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [JOE, DELL] = [id(1), id(2)] as const;
const [F1, F2, F3] = [id(11), id(12), id(13)] as const;
const [AVERY, BLAKE, CASEY, DREW, EMERY, FINLEY] = [
	id(21),
	id(22),
	id(23),
	id(24),
	id(25),
	id(26),
] as const;
const LENDERS = [AVERY, BLAKE, CASEY, DREW, EMERY, FINLEY];
/** Someone no partner knows. */
const STRANGER = id(27);
const [LEAD, OTHER_LEAD, CLIENT] = [id(31), id(32), id(33)] as const;
const DEAL = id(41);
const LINK = id(51);

const mail = {
	joe: "joe@example.test",
	dell: "dell@example.test",
	avery: "avery@example.test",
	client: "client@example.test",
};

type User = "joe" | "dell";
const userId = { joe: JOE, dell: DELL };

const person = (party: string, name: string, howFound = "null") =>
	`insert into party (id, kind, name, how_found) values ('${party}', 'person', '${name} Example', ${howFound});`;
const lead = (party: string, name: string) => `
	${person(party, name, "'referral'")}
	insert into party_role (party_id, role, stage, owner_user_id) values ('${party}', 'lead', 'new', '${JOE}');`;

/** An offer to introduce, made to one partner. */
const offer = (
	connector: string,
	{
		target = LEAD,
		to = "joe",
		on = day(-10),
		link = randomUUID(),
	}: {
		target?: string;
		to?: User;
		on?: string | null;
		link?: string;
	} = {},
) => `
	insert into party_link (id, kind, party_id, other_party_id, started_on, recipient_user_id) values
		('${link}', 'can_introduce', '${connector}', '${target}', ${on ? `'${on}'` : "null"}, '${userId[to]}');`;

/** The connector and the target are both named on one deal. */
const sharedRoster = (connector: string, target = LEAD) => `
	insert into deal_party (deal_id, party_id, role) values
		('${DEAL}', '${connector}', 'lender'), ('${DEAL}', '${target}', 'office_manager');`;

/** Joe and Avery wrote to each other, so Joe has his own way to reach Avery. */
const [SENT, REPLY] = [id(61), id(62)] as const;
const JOE_WRITES_WITH_AVERY = [
	{ activity: SENT, on: day(-6), from: mail.joe, to: mail.avery },
	{ activity: REPLY, on: day(-5), from: mail.avery, to: mail.joe },
]
	.map(
		({ activity, on, from, to }) => `
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', '${on}T18:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${activity}', '<${activity}@example.test>', '${from}', 'Example subject', 'Example body');
		insert into email_recipient (activity_id, position, address, kind) values ('${activity}', 0, '${to}', 'to');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${JOE}');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${AVERY}');`,
	)
	.join("");

const FIXTURE = `
	set engine.user_id = '${JOE}';
	insert into party (id, kind, name) values
		('${JOE}', 'person', 'Joe Example'), ('${DELL}', 'person', 'Dell Example'),
		('${F1}', 'company', 'F1 Example'), ('${F2}', 'company', 'F2 Example'), ('${F3}', 'company', 'F3 Example');
	insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
	insert into role (slug, label) values
		('client', 'Client'), ('lead', 'Lead'), ('vendor', 'Vendor'), ('office_manager', 'Office manager');
	insert into role (slug, label, category_of) values ('lender', 'Lender', 'vendor');
	insert into stage (role, slug, label) values ('lead', 'new', 'New');
	insert into how_found (slug, label) values ('referral', 'Referral');
	${["Avery", "Blake", "Casey", "Drew", "Emery", "Finley"]
		.map((name, n) => person(LENDERS[n] ?? "", name))
		.join("")}
	insert into party_role (party_id, role, owner_user_id)
		select id, 'vendor', '${JOE}' from unnest(array['${LENDERS.join("','")}']::uuid[]) id;
	insert into party_role (party_id, role)
		select id, 'lender' from unnest(array['${LENDERS.join("','")}']::uuid[]) id;
	insert into party_company (person_id, company_id, started_on, ended_on) values
		('${AVERY}', '${F1}', null, null),
		('${BLAKE}', '${F1}', null, null), ('${BLAKE}', '${F2}', '${day(-700)}', '${day(0)}'),
		('${CASEY}', '${F2}', null, null),
		('${DREW}', '${F1}', '${day(8)}', null),
		('${EMERY}', '${F1}', null, null), ('${EMERY}', '${F2}', null, null),
		('${FINLEY}', '${F3}', null, null);
	insert into do_not_contact (party_id, reason) values ('${F3}', 'Example hold');
	${lead(LEAD, "Lead One")} ${lead(OTHER_LEAD, "Lead Two")}
	${person(CLIENT, "Client One", "'referral'")}
	insert into party_role (party_id, role) values ('${CLIENT}', 'client');
	insert into client (party_id, owner_user_id) values ('${CLIENT}', '${JOE}');
	insert into party_email (party_id, address, label) values
		('${JOE}', '${mail.joe}', 'work'), ('${DELL}', '${mail.dell}', 'work'),
		('${AVERY}', '${mail.avery}', 'work'), ('${CLIENT}', '${mail.client}', 'work');
	insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example Deal One', '${JOE}');
	insert into deal_party (deal_id, party_id, role) values ('${DEAL}', '${CLIENT}', 'client');`;

const introDecision = decisionOf(introBody);
const recordDecision = decisionOf(recordBody);
const NO_FIRMS = { people: 0, known_firms: 0, uncertain: 0 };

type ConnectorRoute = Extract<RouteOption, { kind: "connector" }>;
const connectorsOf = ({ shown, rest }: IntroBody) =>
	[...shown, ...rest].filter(
		(route): route is ConnectorRoute => route.kind === "connector",
	);

/** A body without the key and version every command also carries. */
type Bare<Command> = Command extends unknown
	? Omit<Command, "idempotency_key" | "version">
	: never;

async function world(t: TestContext, extra = "") {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const seed = (statements: string) => door.db.query(statements);
	await seed(FIXTURE + extra);

	const get = async (path: string, user: User = "joe") => {
		const response = await door.request({ user }, path, { method: "GET" });
		const text = await response.text();
		assert.equal(response.status, 200, `${path}: ${text}`);
		return text;
	};
	const rows = async (table: string, where = "true") =>
		(
			await door.db.query<{ row: Record<string, unknown> }>(
				`select to_jsonb(t) as row from ${table} t where ${where}`,
			)
		).rows.map(({ row }) => row);
	const only = async (table: string, where?: string) => {
		const [row, ...more] = await rows(table, where);
		assert.ok(row && !more.length, `one ${table} row, not ${more.length + 1}`);
		return row;
	};
	const count = async (table: string, where?: string) =>
		(await rows(table, where)).length;

	const decide = async (
		target: string = LEAD,
		user: User = "joe",
		excluded: { exclude_people?: string; exclude_firms?: string } = {},
	) => {
		const query = new URLSearchParams({
			view: "intro",
			node: `party:${target}`,
			context: "lead",
			...excluded,
		});
		return introDecision.parse(
			JSON.parse(await get(`relationships/decision?${query}`, user)),
		);
	};
	const route = async (
		connector: string,
		target: string = LEAD,
		user: User = "joe",
	) => {
		const { body } = await decide(target, user);
		const found = connectorsOf(body).find(
			(option) => option.connector.id === connector,
		);
		assert.ok(found, "the connector is a route");
		return found;
	};
	/** One target's state in the list, found by name. */
	const listed = async (
		target: string,
		name: string,
	): Promise<IntroState | undefined> => {
		const query = new URLSearchParams({
			view: "intro",
			mode: "targets",
			kind: "lead",
			q: `${name} Example`,
		});
		const book = introBook.parse(
			JSON.parse(await get(`relationships/book?${query}`)),
		);
		return book.groups
			.flatMap(({ rows }) => rows)
			.find((row) => row.target.id === target)?.state;
	};
	const leadRoute = async (target: string = LEAD) => {
		const { body } = recordDecision.parse(
			JSON.parse(
				await get(
					`relationships/decision?view=intro&node=party:${target}&context=lead&form=record`,
				),
			),
		);
		assert.ok(body.context === "lead");
		return body.route;
	};
	const readEvidence = async (record: string, user: User = "joe") => {
		const found = evidence.parse(
			JSON.parse(await get(`relationships/evidence/${record}`, user)),
		);
		assert.equal(found.id, record);
		return found;
	};

	const send = (command: string, body: object, user: User) =>
		door.save({ user }, `relationships/${command}`, {
			idempotency_key: randomUUID(),
			...body,
		});
	const saved = async (...given: Parameters<typeof send>) => {
		const [status, answer] = await send(...given);
		assert.equal(status, 200, `${given[0]}: ${JSON.stringify(answer)}`);
		return answer;
	};

	/** What `ask` sends for one connector, from the handoff the page showed. */
	const askBody = (
		{ connector, handoff }: Pick<Connector, "connector" | "handoff">,
		target: string = LEAD,
	) => ({
		connector_party_id: connector.id,
		target_party_id: target,
		assigned_to_user_id: handoff.assigned_to.user_id,
		basis: handoff.basis,
		...(handoff.party_link_id && { party_link_id: handoff.party_link_id }),
		version: handoff.version,
	});
	const ask = async (
		connector: string,
		target: string = LEAD,
		user: User = "joe",
	) =>
		askReceipt.parse(
			await saved(
				"ask",
				askBody(await route(connector, target, user), target),
				user,
			),
		);
	const openAsk = async (
		user: User,
		target: string = LEAD,
	): Promise<ActiveAsk> => {
		const { body } = await decide(target, user);
		const [open, ...more] = body.open_asks;
		assert.ok(open && !more.length, "one open ask");
		return open;
	};
	const answer = async (response: Bare<AskResponseCommand>) => {
		const { id, version } = await openAsk("dell");
		return send(`ask/${id}/response`, { ...response, version }, "dell");
	};
	const answered = async (response: Bare<AskResponseCommand>) => {
		const [status, receipt] = await answer(response);
		assert.equal(status, 200, JSON.stringify(receipt));
		return askResponseReceipt.parse(receipt);
	};
	const permission = async (user: User): Promise<ActivePermission> => {
		const { body } = await decide(LEAD, user);
		const [live, ...more] = body.permissions;
		assert.ok(live && !more.length, "one live permission");
		return live;
	};
	const end = (
		{ id, version }: Pick<ActivePermission, "id" | "version">,
		as: PermissionEndAs = "used",
		user: User = "dell",
	) => send(`name-permission/${id}/end`, { as, version }, user);
	/** Joe hands Avery's offer to Dell, and Avery lets Dell use their name. */
	const namedByAvery = async () => {
		await ask(AVERY);
		await answered({ response: "use_my_name", channel: "call" });
		return permission("dell");
	};

	/** An introduction Dell or Joe sent by email, found in their mailbox by the mail job. */
	const introducedByEmail = async (owner: User) => {
		const job = { job: "mail_capture", for_user: owner };
		const greeting = "Hello there.\n";
		const quote = "Looping in my lender Avery Example.";
		const [status, captured] = await door.save(job, "activities", {
			idempotency_key: randomUUID(),
			kind: "email",
			happened_at: `${day(-3)}T18:00:00.000Z`,
			about: [{ deal_id: DEAL }],
			email: {
				message_id: randomUUID(),
				conversation_id: "example-deal-one",
				sender: mail[owner],
				subject: "Example financing",
				body: `${greeting}${quote}\nPlease compare notes.`,
				recipients: [
					{ address: mail.client, kind: "to" },
					{ address: mail.avery, kind: "cc" },
				],
			},
		});
		assert.equal(status, 201, JSON.stringify(captured));
		const { activity_id } = captured;
		assert.ok(typeof activity_id === "string");
		const { rows: revisions } = await nextTransaction(
			door.writerUrl,
			"job",
			(tx) =>
				sql<{ revision: string }>`select ${mailRevision(
					sql.val(activity_id),
					sql.val(userId[owner]),
				)} as revision`.execute(tx),
		);
		assert.deepEqual(
			await door.save(job, "mail-introductions", {
				idempotency_key: randomUUID(),
				activity_id,
				revision: revisions[0]?.revision,
				start: greeting.length,
				end: greeting.length + quote.length,
			}),
			[200, { found: true }],
		);
		return { activity_id, quote };
	};
	const review = async (user: User) =>
		reviewPage.parse(
			JSON.parse(await get("relationships/review?mode=claims", user)),
		);
	const claimFor = async (user: User): Promise<Claim> => {
		const { item, remaining } = await review(user);
		assert.equal(remaining, 1);
		assert.ok(item);
		return item;
	};
	const settle = async (
		{ id, version }: Claim,
		decision: ReviewDecisionCommand["decision"],
		user: User,
	) =>
		commandReceipt.parse(
			await saved(`review/${id}`, { decision, version }, user),
		);
	const nothingToConfirm = async () => {
		for (const user of ["joe", "dell"] as const)
			assert.partialDeepStrictEqual(await review(user), {
				item: null,
				remaining: 0,
			});
	};

	return {
		...door,
		answer,
		answered,
		ask,
		askBody,
		claimFor,
		count,
		decide,
		end,
		get,
		introducedByEmail,
		leadRoute,
		listed,
		namedByAvery,
		nothingToConfirm,
		only,
		openAsk,
		permission,
		readEvidence,
		review,
		route,
		saved,
		seed,
		send,
		settle,
	};
}

test("2.1 an offer is askable through day 90, then or without a date it is rechecked, and a future one is no evidence", async (t) => {
	const { decide, listed, readEvidence } = await world(
		t,
		offer(AVERY, { on: day(-90) }) +
			offer(BLAKE, { on: day(-91) }) +
			offer(CASEY, { on: null, link: LINK }) +
			offer(DREW, { on: day(1) }) +
			offer(DREW, { on: day(1), target: OTHER_LEAD }),
	);
	const { body } = await decide();
	const routes = connectorsOf(body);
	const bases = new Map(
		routes.map(({ connector, handoff }) => [connector.id, handoff.basis]),
	);
	assert.deepEqual(
		bases,
		new Map([
			[AVERY, "offer"],
			[BLAKE, "recheck"],
			[CASEY, "recheck"],
		] as const),
	);
	assert.deepEqual(body.firms, { people: 3, known_firms: 2, uncertain: 0 });
	assert.deepEqual(body.someone_to_ask, []);
	for (const { connector, handoff, limit, first_sentence } of routes) {
		assert.equal(handoff.blocked, null, connector.name);
		if (handoff.basis === "recheck")
			assert.match(
				[handoff.label, limit, first_sentence].join(" "),
				/still stand/i,
			);
	}
	assert.partialDeepStrictEqual(await readEvidence(`link:${LINK}`), {
		on: null,
		precision: "unknown",
		trust: "offered",
	});
	assert.equal(await listed(LEAD, "Lead One"), "way_in");

	const later = await decide(OTHER_LEAD);
	assert.deepEqual(connectorsOf(later.body), []);
	assert.deepEqual(later.body.someone_to_ask, []);
	assert.deepEqual(later.body.firms, NO_FIRMS);
	assert.equal(await listed(OTHER_LEAD, "Lead Two"), "none");
});

test("2.2 a connector who shares only a deal roster with the target is someone to ask, never a route", async (t) => {
	const { decide, leadRoute, listed } = await world(
		t,
		sharedRoster(AVERY) + JOE_WRITES_WITH_AVERY,
	);
	const { body } = await decide();
	assert.deepEqual([body.shown, body.rest], [[], []]);
	assert.deepEqual(body.firms, NO_FIRMS);
	assert.deepEqual(
		body.someone_to_ask.map(({ connector, handoff }) => [
			connector.id,
			handoff.basis,
			handoff.party_link_id,
		]),
		[[AVERY, "roster", null]],
	);
	assert.equal(await listed(LEAD, "Lead One"), "someone_to_ask");
	assert.equal(await leadRoute(), null);
});

test("2.3 a path through two connectors is no route, so the question is who advises the practice", async (t) => {
	const { decide, leadRoute, listed } = await world(
		t,
		`${person(STRANGER, "Stranger")}
		${offer(AVERY, { target: STRANGER })} ${JOE_WRITES_WITH_AVERY}
		insert into party_link (kind, party_id, other_party_id, started_on)
			values ('knows', '${STRANGER}', '${LEAD}', '${day(-10)}');`,
	);
	const { headline, reason, limit, body } = await decide();
	assert.deepEqual([body.shown, body.rest, body.someone_to_ask], [[], [], []]);
	assert.deepEqual(body.firms, NO_FIRMS);
	assert.match(
		[headline, reason, limit].join(" "),
		/Who advises this practice\?/,
	);
	assert.equal(await listed(LEAD, "Lead One"), "none");
	assert.equal(await leadRoute(), null);
});

test("2.4 an offer made to Dell is Dell's to ask about when Joe looks", async (t) => {
	const { decide, leadRoute } = await world(
		t,
		offer(AVERY, { to: "dell", link: LINK }) + JOE_WRITES_WITH_AVERY,
	);
	const { actions, body } = await decide(LEAD, "joe");
	const [route, ...others] = connectorsOf(body);
	assert.deepEqual(others, []);
	assert.partialDeepStrictEqual(route, {
		connector: { id: AVERY },
		offered_to: "dell",
		handoff: {
			assigned_to: { user_id: DELL, partner: "dell" },
			basis: "offer",
			party_link_id: LINK,
			blocked: null,
		},
	});
	assert.match(route?.handoff.label ?? "", /Ask Dell/);
	const [primary] = actions;
	assert.partialDeepStrictEqual(primary, { command: "ask", blocked: null });
	assert.match(primary?.label ?? "", /Ask Dell/);
	assert.deepEqual(
		actions.filter(
			({ command, label }) => command === "ask" && !/Ask Dell/.test(label),
		),
		[],
	);
	assert.partialDeepStrictEqual(await leadRoute(), {
		connector: { id: AVERY },
		basis: "offer",
		partner: "dell",
		routes: 1,
	});
});

test("2.5 an ask puts one step on Dell's Home, and a second for the same connector is refused", async (t) => {
	const { ask, askBody, count, get, only, openAsk, readEvidence, route, send } =
		await world(
			t,
			offer(AVERY, { to: "dell" }) +
				offer(AVERY, { to: "dell", target: OTHER_LEAD }),
		);
	const { ask_id, next_step_id } = await ask(AVERY);
	assert.partialDeepStrictEqual(await only("next_step"), {
		id: next_step_id,
		owner_party_id: DELL,
		party_id: AVERY,
		purpose: "follow_up",
		status: "open",
	});
	assert.partialDeepStrictEqual(await only("connector_ask"), {
		id: ask_id,
		connector_party_id: AVERY,
		target_party_id: LEAD,
		requested_by_user_id: JOE,
		assigned_to_user_id: DELL,
		basis: "offer",
		next_step_id,
		response: null,
	});
	const home = "home/inbox?view=dashboard&contract=home-inbox.v6";
	assert.ok((await get(home, "dell")).includes(next_step_id));
	assert.ok(!(await get(home, "joe")).includes(next_step_id));
	for (const [user, can_answer] of [
		["joe", false],
		["dell", true],
	] as const)
		assert.partialDeepStrictEqual(await openAsk(user), {
			id: ask_id,
			connector: { id: AVERY },
			target: { id: LEAD },
			requested_by: "joe",
			assigned_to: "dell",
			asked_on: day(0),
			next_step_id,
			can_answer,
		});
	await readEvidence(`ask:${ask_id}`);

	for (const target of [LEAD, OTHER_LEAD]) {
		const again = await route(AVERY, target, "dell");
		assert.equal(again.open_ask?.id, ask_id);
		const [status, refused] = await send("ask", askBody(again, target), "dell");
		assert.equal(status, 409, JSON.stringify(refused));
		assert.partialDeepStrictEqual(refused, {
			error: "ask_already_open",
			ask_id,
		});
	}
	assert.equal(await count("next_step"), 1);
	assert.equal(await count("connector_ask"), 1);
});

test("2.6 an unrelated open step with the connector is named and left alone", async (t) => {
	const step = id(71);
	const { askBody, count, only, route, send } = await world(
		t,
		`${offer(AVERY, { to: "dell" })}
		insert into next_step (id, what, owner_party_id, party_id, due_on) values
			('${step}', 'Send the example rate sheet', '${DELL}', '${AVERY}', '${day(4)}');`,
	);
	const before = await only("next_step");
	const [status, refused] = await send(
		"ask",
		askBody(await route(AVERY)),
		"joe",
	);
	assert.equal(status, 409, JSON.stringify(refused));
	assert.partialDeepStrictEqual(refused, {
		error: "open_step_exists",
		next_step_id: step,
	});
	assert.deepEqual(await only("next_step"), before);
	assert.equal(await count("connector_ask"), 0);
});

test("2.7 finishing the step from Home closes the ask, and reopening the step does not reopen it", async (t) => {
	const { ask, db, decide, only, route, save } = await world(
		t,
		offer(AVERY, { to: "dell" }),
	);
	const { ask_id, next_step_id } = await ask(AVERY);
	const onHome = async (verb: string, body: object) => {
		const { rows } = await db.query<{ base_version: number }>(
			`select max(id)::int as base_version from change
				where table_name = 'next_step' and record->>'id' = $1`,
			[next_step_id],
		);
		const [status, answer] = await save(
			{ user: "dell" },
			`next-steps/${next_step_id}/${verb}`,
			{ idempotency_key: randomUUID(), ...rows[0], ...body },
		);
		assert.equal(status, 200, JSON.stringify(answer));
	};
	const closed = async (step: string) => {
		assert.equal((await only("next_step")).status, step);
		assert.equal((await only("connector_ask")).response, "step_closed");
		assert.deepEqual((await decide()).body.open_asks, []);
		assert.partialDeepStrictEqual(await route(AVERY), {
			open_ask: null,
			last_answer: { ask_id, response: "step_closed" },
		});
	};
	await onHome("end", { resolution: "done" });
	await closed("done");
	await onHome("reopen", {});
	await closed("open");
});

test("2.8 a promise to introduce ends the step and is not an introduction", async (t) => {
	const { answered, ask, count, only, route } = await world(
		t,
		offer(AVERY, { to: "dell" }),
	);
	const { ask_id } = await ask(AVERY);
	const { permission_id } = await answered({ response: "will_introduce" });
	assert.equal(permission_id, undefined);
	assert.equal((await only("next_step")).status, "done");
	assert.equal((await only("connector_ask")).response, "will_introduce");
	assert.equal(await count("introduction"), 0);
	assert.equal(await count("name_permission"), 0);
	assert.partialDeepStrictEqual(await route(AVERY), {
		open_ask: null,
		last_answer: {
			ask_id,
			response: "will_introduce",
			on: day(0),
			partner: "dell",
		},
	});
});

test("2.9 a name can be used for 60 days, through the day before it expires", async (t) => {
	const { ask, answered, decide, end, only, permission, readEvidence, seed } =
		await world(t, offer(AVERY, { to: "dell" }));
	await ask(AVERY);
	const { permission_id } = await answered({
		response: "use_my_name",
		channel: "call",
	});
	assert.ok(permission_id);
	const granted = await permission("dell");
	assert.partialDeepStrictEqual(granted, {
		id: permission_id,
		connector: { id: AVERY },
		target: { id: LEAD },
		granted_to: "dell",
		channel: "call",
		granted_on: day(0),
		expires_on: day(60),
		can_end: true,
	});
	assert.equal((await only("next_step")).status, "done");
	assert.equal((await only("connector_ask")).response, "use_my_name");
	await readEvidence(`permission:${permission_id}`);

	/** The same 60-day grant, seen this many days before it expires. */
	const daysLeft = (days: number) =>
		seed(`update name_permission
			set granted_on = '${day(days - 60)}', expires_on = '${day(days)}';`);
	await daysLeft(0);
	assert.deepEqual((await decide(LEAD, "dell")).body.permissions, []);
	// Moving the grant's dates changes its version, which a refusal names.
	let [status, refused] = await end(granted);
	if (refused.error === "version_conflict") {
		assert.ok(typeof refused.current_version === "string");
		[status, refused] = await end({
			id: permission_id,
			version: refused.current_version,
		});
	}
	assert.equal(status, 409, JSON.stringify(refused));
	assert.equal(refused.error, "permission_ended");
	assert.equal((await only("name_permission")).used_at, null);

	await daysLeft(1);
	const lastDay = await permission("dell");
	assert.equal(lastDay.expires_on, day(1));
	const [used, receipt] = await end(lastDay);
	assert.equal(used, 200, JSON.stringify(receipt));
	assert.notEqual((await only("name_permission")).used_at, null);
	assert.deepEqual((await decide(LEAD, "dell")).body.permissions, []);
});

test("2.10 a 61-day permission is refused, and the 60th day is allowed", async (t) => {
	const { ask, answer, answered, count, only, permission } = await world(
		t,
		offer(AVERY, { to: "dell" }),
	);
	await ask(AVERY);
	const until = (expires_on: string) =>
		({ response: "use_my_name", channel: "text", expires_on }) as const;
	const [status, refused] = await answer(until(day(61)));
	assert.equal(status, 400, JSON.stringify(refused));
	assert.equal(refused.error, "invalid_field_value");
	assert.equal(await count("name_permission"), 0);
	assert.equal((await only("connector_ask")).response, null);
	assert.equal((await only("next_step")).status, "open");

	await answered(until(day(60)));
	assert.equal((await permission("dell")).expires_on, day(60));
});

test("2.11 two uses at once spend the name once", async (t) => {
	const { count, end, namedByAvery, only } = await world(
		t,
		offer(AVERY, { to: "dell" }),
	);
	const live = await namedByAvery();
	const answers = await Promise.all([end(live), end(live)]);
	const [won, lost] = answers.toSorted(([a], [b]) => a - b);
	assert.ok(won && lost);
	assert.deepEqual([won[0], lost[0]], [200, 409], JSON.stringify(answers));
	assert.match(String(lost[1].error), /^(permission_ended|version_conflict)$/);
	const { used_at, revoked_at } = await only("name_permission");
	assert.notEqual(used_at, null);
	assert.equal(revoked_at, null);
	assert.equal(
		await count(
			"change",
			"table_name = 'name_permission' and action = 'update' and new_value ? 'used_at'",
		),
		1,
	);
});

test("2.12 Joe sees the name Dell was given and cannot use it", async (t) => {
	const { decide, end, namedByAvery, only, permission, route } = await world(
		t,
		offer(AVERY, { to: "dell" }),
	);
	const dells = await namedByAvery();
	assert.equal(dells.can_end, true);
	const joes = await permission("joe");
	assert.partialDeepStrictEqual(joes, {
		id: dells.id,
		granted_to: "dell",
		granted_on: day(0),
		expires_on: day(60),
		can_end: false,
	});
	assert.partialDeepStrictEqual((await route(AVERY)).permission, {
		id: dells.id,
		can_end: false,
	});
	assert.deepEqual(
		(await decide(LEAD, "joe")).actions.filter(
			({ command, blocked }) =>
				command === "name-permission-end" && blocked === null,
		),
		[],
	);
	for (const as of ["used", "revoked"] as const) {
		const [status, refused] = await end(joes, as, "joe");
		assert.equal(status, 404, JSON.stringify(refused));
		assert.equal(refused.error, "not_found");
	}
	assert.partialDeepStrictEqual(await only("name_permission"), {
		used_at: null,
		revoked_at: null,
	});
});

test("2.13 a connector who does not know the target is not offered again without a new link", async (t) => {
	const { answered, ask, decide, listed, only, route, save } = await world(
		t,
		offer(AVERY, { to: "dell", link: LINK }) +
			sharedRoster(AVERY) +
			JOE_WRITES_WITH_AVERY,
	);
	await ask(AVERY);
	await answered({ response: "doesnt_know" });
	assert.equal(
		(await only("party_link", `id = '${LINK}'`)).ended_on,
		day(0),
		"the link ends today",
	);
	assert.equal((await only("next_step")).status, "done");
	for (const user of ["joe", "dell"] as const) {
		const { body } = await decide(LEAD, user);
		assert.deepEqual(
			[body.shown, body.rest, body.someone_to_ask],
			[[], [], []],
		);
		assert.deepEqual(body.firms, NO_FIRMS);
	}
	assert.equal(await listed(LEAD, "Lead One"), "none");

	const [status, link] = await save({ user: "joe" }, "party-links", {
		idempotency_key: randomUUID(),
		kind: "can_introduce",
		party_id: AVERY,
		other_party_id: LEAD,
		started_on: day(0),
		recipient_user_id: JOE,
	});
	assert.equal(status, 201, JSON.stringify(link));
	assert.partialDeepStrictEqual(await route(AVERY), {
		offered_to: "joe",
		handoff: { assigned_to: { partner: "joe" }, basis: "offer" },
	});
});

test("2.14 Joe confirms an introduction found in Dell's mailbox, and it leaves both reviews", async (t) => {
	const {
		claimFor,
		count,
		introducedByEmail,
		nothingToConfirm,
		only,
		readEvidence,
		settle,
	} = await world(t);
	const { activity_id, quote } = await introducedByEmail("dell");
	const claim = await claimFor("joe");
	assert.deepEqual(claim, await claimFor("dell"));
	assert.partialDeepStrictEqual(claim, {
		activity_id,
		vendor: { id: AVERY },
		introduced_party: { id: CLIENT },
		made_by: "team",
		deal: { id: DEAL },
		quote,
		on: day(-3),
		mailbox_partner: "dell",
	});
	assert.equal(await count("introduction", "confirmed"), 0);
	await settle(claim, "confirm", "joe");
	const introduction = await only("introduction");
	assert.partialDeepStrictEqual(introduction, {
		vendor_id: AVERY,
		introduced_party_id: CLIENT,
		made_by: "team",
		introduced_by_user_id: DELL,
		deal_id: DEAL,
		introduced_on: day(-3),
		confirmed: true,
	});
	await nothingToConfirm();
	await readEvidence(`introduction:${introduction.id}`);
});

test("2.15 a dismissed introduction stays dismissed when a later job finds it again", async (t) => {
	const {
		claimFor,
		count,
		db,
		introducedByEmail,
		nothingToConfirm,
		only,
		seed,
		settle,
	} = await world(t);
	const { activity_id } = await introducedByEmail("dell");
	await settle(await claimFor("joe"), "dismiss", "joe");
	assert.partialDeepStrictEqual(await only("introduction_dismissal"), {
		activity_id,
		vendor_id: AVERY,
		introduced_party_id: CLIENT,
		made_by: "team",
		changed_by_user_id: JOE,
	});
	await nothingToConfirm();

	const found = `activity_id = '${activity_id}' and kind = 'introduction'`;
	const first = await only("doc_judgment_job", found);
	const rerun = randomUUID();
	await seed(`delete from doc_judgment_job where ${found}`);
	await db.query(
		`insert into doc_judgment_job (id, owner_user_id, activity_id, idempotency_key, kind, state, result)
			values ($1, $2, $3, $4, 'introduction', 'answered', $5)`,
		[rerun, DELL, activity_id, randomUUID(), JSON.stringify(first.result)],
	);
	assert.notEqual(rerun, first.id);
	await nothingToConfirm();
	assert.equal(await count("introduction"), 0);

	// Only the dismissal holds the rerun back.
	await seed("delete from introduction_dismissal");
	await claimFor("joe");
});

test("2.16 Joe cannot read Dell's email summary judgment, only the answered introduction", async (t) => {
	const { introducedByEmail, review, seed, settle, claimFor, writerUrl } =
		await world(t);
	const { activity_id } = await introducedByEmail("dell");
	await seed(`
		delete from doc_judgment_job where kind = 'email_summary';
		insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind, state, result) values
			('${DELL}', '${activity_id}', gen_random_uuid(), 'email_summary', 'answered', '{"summary":"Example"}');`);
	const kinds = (user: User) =>
		nextTransaction(writerUrl, "job", async (tx) => {
			await stampNextSave(tx, { user });
			const found = await tx
				.selectFrom("doc_judgment_job")
				.select("kind")
				.orderBy("kind")
				.execute();
			return found.map(({ kind }) => kind);
		});
	assert.deepEqual(await kinds("joe"), ["introduction"]);
	assert.ok((await kinds("dell")).includes("email_summary"));
	assert.equal((await review("joe")).remaining, 1);
	await settle(await claimFor("joe"), "dismiss", "joe");
	assert.equal((await review("joe")).remaining, 0);
});

test("2.17 merging two asked connectors keeps the survivor's ask and closes the other", async (t) => {
	const { ask, decide, only, seed } = await world(
		t,
		offer(AVERY, { to: "joe" }) +
			offer(BLAKE, { to: "dell", target: OTHER_LEAD }),
	);
	const kept = await ask(AVERY);
	const merged = await ask(BLAKE, OTHER_LEAD);
	await seed(`select merge_party('${BLAKE}', '${AVERY}');`);
	for (const [ask_id, response] of [
		[kept.ask_id, null],
		[merged.ask_id, "step_closed"],
	] as const)
		assert.partialDeepStrictEqual(
			await only("connector_ask", `id = '${ask_id}'`),
			{ connector_party_id: AVERY, response },
		);
	const openOn = async (target: string) =>
		(await decide(target)).body.open_asks.map((open) => open.id);
	assert.deepEqual(await openOn(LEAD), [kept.ask_id]);
	assert.deepEqual(await openOn(OTHER_LEAD), []);
});

test("2.18 merging a connector into the target removes the ask and the permission", async (t) => {
	const { count, decide, namedByAvery, seed } = await world(
		t,
		offer(AVERY, { to: "dell" }),
	);
	await namedByAvery();
	assert.equal(await count("connector_ask"), 1);
	assert.equal(await count("name_permission"), 1);
	await seed(`select merge_party('${AVERY}', '${LEAD}');`);
	assert.equal(await count("connector_ask"), 0);
	assert.equal(await count("name_permission"), 0);
	const { body } = await decide();
	assert.deepEqual(
		[body.shown, body.rest, body.open_asks, body.permissions],
		[[], [], [], []],
	);
});

test("§2.7 routes leave out held people, and people and firms before counting, as seats do", async (t) => {
	const { decide } = await world(
		t,
		LENDERS.map((connector) => offer(connector)).join(""),
	);
	const comparison = async (excluded: Parameters<typeof decide>[2]) => {
		const { body } = await decide(LEAD, "joe", excluded);
		assert.equal(body.shown.length, Math.min(3, body.firms.people));
		return [
			body.firms,
			connectorsOf(body)
				.map(({ connector }) => connector.id)
				.sort(),
		];
	};
	assert.deepEqual(await comparison({}), [
		{ people: 5, known_firms: 2, uncertain: 2 },
		[AVERY, BLAKE, CASEY, DREW, EMERY],
	]);
	assert.deepEqual(await comparison({ exclude_people: AVERY }), [
		{ people: 4, known_firms: 2, uncertain: 2 },
		[BLAKE, CASEY, DREW, EMERY],
	]);
	assert.deepEqual(await comparison({ exclude_firms: F1 }), [
		{ people: 2, known_firms: 1, uncertain: 1 },
		[CASEY, DREW],
	]);
	assert.deepEqual(await comparison({ exclude_firms: F2 }), [
		{ people: 3, known_firms: 1, uncertain: 1 },
		[AVERY, BLAKE, DREW],
	]);
});

test("each save sent twice answers the same and lands once", async (t) => {
	const {
		askBody,
		claimFor,
		count,
		introducedByEmail,
		openAsk,
		permission,
		route,
		saved,
	} = await world(t, offer(AVERY, { to: "dell" }));
	const twice = async (command: string, body: object, user: User) => {
		const keyed = { ...body, idempotency_key: randomUUID() };
		const first = await saved(command, keyed, user);
		assert.equal(first.replayed, undefined, command);
		assert.deepEqual(await saved(command, keyed, user), {
			...first,
			replayed: true,
		});
	};
	await twice("ask", askBody(await route(AVERY)), "joe");
	assert.equal(await count("connector_ask"), 1);
	assert.equal(await count("next_step"), 1);

	const { id: ask_id, version } = await openAsk("dell");
	await twice(
		`ask/${ask_id}/response`,
		{ response: "use_my_name", channel: "email", version },
		"dell",
	);
	assert.equal(await count("name_permission"), 1);

	const live = await permission("dell");
	await twice(
		`name-permission/${live.id}/end`,
		{ as: "revoked", version: live.version },
		"dell",
	);
	assert.equal(await count("name_permission", "revoked_at is not null"), 1);

	await introducedByEmail("dell");
	const claim = await claimFor("joe");
	await twice(
		`review/${claim.id}`,
		{ decision: "confirm", version: claim.version },
		"joe",
	);
	assert.equal(await count("introduction"), 1);
});

const appOrigin = "https://app.example.test";

test("a read-only session asks, answers, ends and reviews nothing", async (t) => {
	const { count, db, readerUrl, writerUrl } = await world(
		t,
		offer(AVERY, { to: "dell", link: LINK }),
	);
	await db.query(await readSchema("partner-auth.sql"));
	const [token, csrf, secret] = [randomUUID(), randomUUID(), randomUUID()];
	await db.query(`insert into doctorcre_auth."user"
			(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ('joe', '${JOE}', 'Joe Example', '${mail.joe}', true, now(), now());
		insert into doctorcre_auth.account
			(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('joe', 'joe', 'google', 'joe', now(), now());
		insert into doctorcre_auth.session
			(id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt", "createdAt", "expiresAt", "updatedAt", read_only)
		values ('${token}', 'joe', '${token}', '${appOrigin}', '${csrf}', now(), now(), now() + interval '15 minutes', now(), true)`);
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	const adminUrl = new URL(writerUrl);
	adminUrl.username = "postgres";
	const facts = { idempotency_key: randomUUID(), version: "a".repeat(64) };
	for (const [command, body] of [
		[
			"ask",
			{
				connector_party_id: AVERY,
				target_party_id: LEAD,
				assigned_to_user_id: DELL,
				basis: "offer",
				party_link_id: LINK,
			},
		],
		[`ask/${id(91)}/response`, { response: "not_now" }],
		[`name-permission/${id(92)}/end`, { as: "used" }],
		[`review/${id(93)}`, { decision: "confirm" }],
	] as const) {
		const response = await partnerApp.request(
			`${appOrigin}/api/engine/relationships/${command}`,
			{
				method: "POST",
				headers: {
					cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
					origin: appOrigin,
					"sec-fetch-site": "same-origin",
					"x-carr-csrf": csrf,
				},
				body: JSON.stringify({ ...facts, ...body }),
			},
			{
				PARTNER_APP_ORIGIN: appOrigin,
				PARTNER_AUTH_SECRET: secret,
				PARTNER_AUTH_DATABASE: { connectionString: adminUrl.href },
				DATABASE: { connectionString: readerUrl },
				DATABASE_WRITER: { connectionString: writerUrl },
			},
		);
		assert.equal(response.status, 403, command);
		assert.deepEqual(await response.json(), { error: "read_only_session" });
	}
	for (const table of [
		"connector_ask",
		"name_permission",
		"introduction_dismissal",
		"introduction",
		"next_step",
		"save_receipt",
	])
		assert.equal(await count(table), 0, table);
});
