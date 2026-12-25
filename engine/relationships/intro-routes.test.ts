import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { Partner } from "../../shared/directory.ts";
import {
	decisionOf,
	evidence,
	type PartySubject,
} from "../../shared/relationships-core.ts";
import {
	type AskBasis,
	type IntroBookQuery,
	introBody,
	introBook,
	type RouteOption,
} from "../../shared/relationships-intro.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { sortedHash } from "../save.ts";
import { doorTest } from "../test-door.ts";
import { readIntroBook, readIntroDecision } from "./intro-routes.ts";

const { db, setup, cleanup, readerUrl, request, save } = doorTest();
const today = "(now() at time zone 'America/Chicago')::date";
const [joe, dell] = [randomUUID(), randomUUID()] as const;
const userIds = { joe, dell } as const;

const seed = (statements: string, stamp = `engine.job = 'old_system'`) =>
	db.query(`begin; set local ${stamp}; ${statements}; commit;`);

before(async () => {
	await setup();
	await seed(`
		insert into role (slug, label, category_of) values
			('client', 'Client', null), ('vendor', 'Vendor', null), ('lead', 'Lead', null), ('lender', 'Lender', 'vendor');
		insert into stage values ('lead', 'new', 'New'), ('lead', 'archived', 'Archived');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true)`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

type Role = PartySubject["context"];
async function person(name: string, role?: Role, owner?: Partner) {
	const id = randomUUID();
	const user = owner ? `'${userIds[owner]}'` : "null";
	await seed(`insert into party (id, kind, name, how_found) values ('${id}', 'person', '${name}', 'referral');
		${
			role
				? `insert into party_role (party_id, role, owner_user_id, stage) values
			('${id}', '${role}', ${role === "client" ? "null" : user}, ${role === "lead" ? "'new'" : "null"});`
				: ""
		}
		${role === "client" ? `insert into client (party_id, owner_user_id) values ('${id}', ${user})` : ""}`);
	return id;
}

async function firm(name: string, ...people: string[]) {
	const id = randomUUID();
	await seed(`insert into party (id, kind, name) values ('${id}', 'company', '${name}');
		${people.map((who) => `insert into party_company (person_id, company_id) values ('${who}', '${id}')`).join(";")}`);
	return id;
}

type LinkSeed = {
	kind?: "knows" | "can_introduce";
	age?: number | null;
	to?: Partner | null;
};
async function link(
	from: string,
	target: string,
	{ kind = "can_introduce", age = 10, to = null }: LinkSeed = {},
) {
	const id = randomUUID();
	await seed(
		`insert into party_link (id, kind, party_id, other_party_id, started_on, recipient_user_id)
		values ('${id}', '${kind}', '${from}', '${target}', ${age === null ? "null" : `${today} - ${age}`},
			${to ? `'${userIds[to]}'` : "null"})`,
		`engine.user_id = '${joe}'`,
	);
	return id;
}

async function rosterOf(...parties: string[]) {
	const deal = randomUUID();
	await seed(`insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal ${deal}', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			${parties.map((party) => `('${deal}', '${party}', 'lender')`).join(", ")}`);
}

async function conversation(party: string, partner: Partner, daysAgo: number) {
	const id = randomUUID();
	await seed(
		`insert into activity (id, kind, happened_at) values ('${id}', 'meeting', now() - interval '${daysAgo} days');
		insert into activity_about (activity_id, party_id) values ('${id}', '${party}')`,
		`engine.user_id = '${userIds[partner]}'`,
	);
	return id;
}

async function ask(
	connector: string,
	target: string,
	assignee: Partner,
	basis: AskBasis = "offer",
) {
	const [id, step] = [randomUUID(), randomUUID()];
	await seed(
		`insert into next_step (id, party_id, owner_party_id, what) values
			('${step}', '${connector}', '${userIds[assignee]}', 'Ask for an introduction');
		insert into connector_ask (id, connector_party_id, target_party_id, requested_by_user_id, assigned_to_user_id, basis, next_step_id)
		values ('${id}', '${connector}', '${target}', '${joe}', '${userIds[assignee]}', '${basis}', '${step}')`,
		`engine.user_id = '${joe}'`,
	);
	return { id, step };
}

const answer = ({ id, step }: { id: string; step: string }, response: string) =>
	seed(
		`update connector_ask set response = '${response}', answered_at = now() where id = '${id}';
		update next_step set resolution = 'done' where id = '${step}'`,
		`engine.user_id = '${joe}'`,
	);

async function permit(
	from: Awaited<ReturnType<typeof ask>>,
	partner: Partner,
	{ granted = 0, lasts = 60 } = {},
) {
	const id = randomUUID();
	await seed(
		`insert into name_permission (id, ask_id, connector_party_id, target_party_id, granted_to_user_id, channel, granted_on, expires_on)
		select '${id}', id, connector_party_id, target_party_id, '${userIds[partner]}', 'call',
			${today} - ${granted}, ${today} - ${granted} + ${lasts} from connector_ask where id = '${from.id}'`,
		`engine.user_id = '${joe}'`,
	);
	return id;
}

const introDecision = decisionOf(introBody);
const none = { people: [], firms: [] };
async function decide(
	id: string,
	{
		viewer = "joe",
		context = "lead",
		people = [],
		firms = [],
	}: {
		viewer?: Partner;
		context?: Role;
		people?: string[];
		firms?: string[];
	} = {},
) {
	const query = new URLSearchParams([
		["view", "intro"],
		["node", `party:${id}`],
		["context", context],
		...people.map((each) => ["exclude_people", each]),
		...firms.map((each) => ["exclude_firms", each]),
	]);
	const response = await request(
		{ user: viewer },
		`relationships/decision?${query}`,
		{ method: "GET" },
	);
	const body = await response.json();
	assert.equal(response.status, 200, JSON.stringify(body));
	return introDecision.parse(body);
}
type Decided = Awaited<ReturnType<typeof decide>>;

const connectors = (options: RouteOption[]) =>
	options.flatMap((option) => (option.kind === "connector" ? [option] : []));
const names = ({ body }: Decided) =>
	connectors([...body.shown, ...body.rest]).map(
		(route) => route.connector.name,
	);
const routeOf = ({ body }: Decided, name: string) => {
	const found = connectors([...body.shown, ...body.rest]).find(
		(route) => route.connector.name === name,
	);
	assert.ok(found, `no route through ${name}`);
	return found;
};
const nobody = { people: 0, known_firms: 0, uncertain: 0 };

const book = async (query: Omit<IntroBookQuery, "view" | "mode">) => {
	const read = await nextPartnerRead(readerUrl, "joe", (tx) =>
		readIntroBook(tx, { view: "intro", mode: "targets", ...query }),
	);
	return introBook.parse(read);
};

test("an offer can be asked for through day 90 and then has to be checked", async () => {
	const lead = await person("Example Aging Lead", "lead", "joe");
	for (const [name, offer] of [
		["Day Ninety", { age: 90, to: "dell" }],
		["Day Ninety One", { age: 91, to: "dell" }],
		["Undated", { age: null, to: "dell" }],
		["Tomorrow", { age: -1, to: "dell" }],
		["Unaddressed", { age: 5 }],
		["Known Tomorrow", { kind: "knows", age: -1 }],
	] satisfies [string, LinkSeed][])
		await link(await person(name, "vendor", "dell"), lead, offer);
	const decision = await decide(lead, { viewer: "dell" });
	assert.deepEqual(
		Object.fromEntries(
			connectors([...decision.body.shown, ...decision.body.rest]).map(
				({ connector, handoff, limit, offered_to }) => [
					connector.name,
					[handoff.basis, handoff.label, offered_to, limit],
				],
			),
		),
		{
			"Day Ninety": ["offer", "Ask Day Ninety", "dell", null],
			"Day Ninety One": [
				"recheck",
				"Check it still stands",
				"dell",
				"The offer is 91 days old. Check it still stands.",
			],
			Undated: [
				"recheck",
				"Check it still stands",
				"dell",
				"The offer has no date. Check it still stands.",
			],
			Unaddressed: [
				"recheck",
				"Check it still stands",
				null,
				"Nobody recorded who the offer was made to. Check it still stands.",
			],
		},
	);
	assert.deepEqual(decision.body.firms, {
		people: 4,
		known_firms: 0,
		uncertain: 4,
	});
	assert.equal(names(decision)[0], "Day Ninety");
	assert.deepEqual(
		[decision.body.shown.length, decision.body.rest.length],
		[3, 1],
	);
	assert.equal(routeOf(decision, "Undated").facts[0]?.precision, "unknown");
});

test("a shared deal roster is someone to ask, never a route or a firm", async () => {
	const lead = await person("Example Roster Lead", "lead", "joe");
	const listed = await person("Example Listed", "vendor");
	const colleague = await person("Example Colleague", "vendor");
	await firm("Example Shared Office", lead, colleague);
	await firm("Example Listed Firm", listed);
	const unknown = await person("Example Unspoken", "vendor", "joe");
	await rosterOf(lead, listed, colleague, unknown);
	await conversation(listed, "joe", 4);
	await conversation(colleague, "joe", 4);
	const decision = await decide(lead);
	assert.deepEqual([...decision.body.shown, ...decision.body.rest], []);
	assert.deepEqual(decision.body.firms, nobody);
	const [someone, ...others] = decision.body.someone_to_ask;
	assert.deepEqual(others, []);
	assert.equal(someone?.connector.id, listed);
	assert.equal(someone.handoff.basis, "roster");
	assert.equal(someone.handoff.party_link_id, null);
	assert.deepEqual(decision.actions, [
		{ command: "ask", label: "Ask Example Listed", blocked: null },
	]);
	assert.doesNotMatch(JSON.stringify(decision), /Example Deal/);

	await link(listed, lead, { age: -1, to: "joe" });
	assert.equal((await decide(lead)).body.someone_to_ask.length, 1);
	await answer(await ask(listed, lead, "joe", "roster"), "doesnt_know");
	assert.deepEqual((await decide(lead)).body.someone_to_ask, []);
});

test("a path that needs two connectors asks who advises the practice", async () => {
	const lead = await person("Example Distant Lead", "lead", "joe");
	const near = await person("Example Near", "vendor", "joe");
	const far = await person("Example Far", "vendor");
	await link(near, far, { to: "joe" });
	await link(far, lead, { kind: "knows" });
	await link(lead, near, { to: "joe" });
	const decision = await decide(lead);
	assert.equal(decision.headline, "Who advises this practice?");
	assert.deepEqual(decision.body.shown, []);
	assert.deepEqual(decision.body.someone_to_ask, []);
	assert.deepEqual(decision.body.firms, nobody);
	assert.deepEqual(decision.actions, []);

	await rosterOf(far, near);
	assert.deepEqual(names(await decide(lead)), ["Example Far"]);
	await conversation(far, "dell", 3);
	const reached = await decide(lead);
	const route = routeOf(reached, "Example Far");
	assert.equal(route.handoff.basis, "acquaintance");
	assert.equal(route.handoff.assigned_to.partner, "dell");
	assert.equal(route.offered_to, null);
	assert.equal(reached.headline, "Example Far knows them.");
});

test("the partner who was made the offer asks, and the other hands it to them", async () => {
	const lead = await person("Example Handoff Lead", "lead", "joe");
	const avery = await person("Example Avery", "vendor", "joe");
	const offer = await link(avery, lead, { to: "dell" });
	const [forJoe, forDell] = await Promise.all([
		decide(lead),
		decide(lead, { viewer: "dell" }),
	]);
	const route = routeOf(forJoe, "Example Avery");
	assert.deepEqual(route.handoff, {
		assigned_to: { user_id: dell, partner: "dell" },
		basis: "offer",
		party_link_id: offer,
		label: "Ask Dell",
		blocked: null,
		version: sortedHash({
			kind: "connector_ask",
			connector_party_id: avery,
			target_party_id: lead,
			open_ask_id: null,
			party_link_id: offer,
			party_link_ended_on: null,
			party_link_recipient_user_id: dell,
		}),
	});
	assert.equal(route.limit, "The offer was made to Dell.");
	assert.deepEqual(forJoe.actions, [
		{ command: "ask", label: "Ask Dell", blocked: null },
	]);
	assert.deepEqual(forDell.actions, [
		{ command: "ask", label: "Ask Example Avery", blocked: null },
	]);
	assert.deepEqual(forJoe.body.firms, forDell.body.firms);
	assert.deepEqual(forJoe.facts, forDell.facts);
	assert.match(route.first_sentence, /Example Handoff Lead/);
});

test("a conversation either partner had comes first and names no connector", async () => {
	const lead = await person("Example Spoken Lead", "lead", "joe");
	const avery = await person("Example Spoken Avery", "vendor", "joe");
	await link(avery, lead, { to: "joe" });
	const earlier = await conversation(lead, "joe", 30);
	const latest = await conversation(lead, "dell", 2);
	await conversation(lead, "joe", -5);
	for (const viewer of ["joe", "dell"] as const) {
		const decision = await decide(lead, { viewer, people: [avery] });
		const [direct, ...others] = decision.body.shown;
		assert.deepEqual(others, []);
		assert.equal(direct?.kind, "direct");
		assert.equal(direct.partner, "dell");
		assert.deepEqual(
			direct.facts.map(({ id }) => id),
			[`contact:${latest}`],
		);
		assert.notEqual(latest, earlier);
		assert.doesNotMatch(direct.first_sentence, /Avery/);
		assert.equal(decision.headline, "Dell already talks with them.");
		assert.deepEqual(decision.body.firms, nobody);
		assert.deepEqual(decision.actions, []);
	}
	const [first, second] = (await decide(lead)).body.shown;
	assert.deepEqual([first?.kind, second?.kind], ["direct", "connector"]);
});

test("a call nobody took and an email nobody answered are not conversations", async () => {
	const lead = await person("Example Quiet Lead", "lead", "joe");
	const [missed, sent, reply] = [randomUUID(), randomUUID(), randomUUID()];
	await seed(
		`insert into activity (id, kind, happened_at, reached) values ('${missed}', 'call', now() - interval '2 days', false);
		insert into activity_about (activity_id, party_id) values ('${missed}', '${lead}')`,
		`engine.user_id = '${joe}'`,
	);
	const email = (id: string, sender: string, recipient: string) =>
		seed(
			`insert into activity (id, kind, happened_at) values ('${id}', 'email', now() - interval '1 day');
			insert into email (activity_id, message_id, sender, subject, body)
				values ('${id}', '<${id}@example.test>', '${sender}', 'Example', 'Example');
			insert into email_recipient (activity_id, position, address, kind) values ('${id}', 0, '${recipient}', 'to');
			insert into email_mailbox (activity_id, user_id) values ('${id}', '${dell}');
			insert into activity_about (activity_id, party_id) values ('${id}', '${lead}')`,
			"engine.job = 'mail_capture'",
		);
	await seed(`insert into party_email (party_id, address, label) values
		('${dell}', 'dell@example.test', 'work'), ('${lead}', 'quiet@example.test', 'work')`);
	await email(sent, "dell@example.test", "quiet@example.test");
	assert.deepEqual((await decide(lead)).body.shown, []);
	await email(reply, "quiet@example.test", "dell@example.test");
	const [direct] = (await decide(lead)).body.shown;
	assert.equal(direct?.kind === "direct" && direct.partner, "dell");
	assert.equal(direct?.facts[0]?.id, `contact:${reply}`);
});

test("excluded people and firms leave before the firms are counted and three are shown", async () => {
	const lead = await person("Example Compared Lead", "lead", "joe");
	const people = [];
	for (const letter of ["A", "B", "C", "D", "E"]) {
		const id = await person(`Example Route ${letter}`, "vendor");
		await link(id, lead, { to: "joe" });
		people.push(id);
	}
	const [a = "", b = "", c = "", , e = ""] = people;
	const first = await firm("Example First Firm", a, b, e);
	const second = await firm("Example Second Firm", c, e);
	const seen = async (exclusions: { people?: string[]; firms?: string[] }) => {
		const decision = await decide(lead, exclusions);
		const { firms, shown, rest } = decision.body;
		return [
			[firms.people, firms.known_firms, firms.uncertain],
			names(decision).join(" ").replaceAll("Example Route ", ""),
			[shown.length, rest.length],
		];
	};
	assert.deepEqual(await seen({}), [[5, 2, 2], "A B C D E", [3, 2]]);
	assert.deepEqual(await seen({ people: [a.toUpperCase()] }), [
		[4, 2, 2],
		"B C D E",
		[3, 1],
	]);
	assert.deepEqual(await seen({ firms: [first] }), [[2, 1, 1], "C D", [2, 0]]);
	assert.deepEqual(await seen({ firms: [second] }), [
		[3, 1, 1],
		"A B D",
		[3, 0],
	]);
});

test("held people and firms, paused clients and set-aside vendors introduce nobody", async () => {
	const lead = await person("Example Guarded Lead", "lead", "joe");
	const role = { party: "vendor", firm: "vendor", paused: "client" } as const;
	const ids: Record<string, string> = {};
	for (const [name, given] of [
		["Held Party", role.party],
		["Held Firm", role.firm],
		["Held Address", role.party],
		["Paused Client", role.paused],
		["Parked Vendor", role.party],
		["Avoided Vendor", role.party],
		["Clear Vendor", role.party],
	] as const) {
		const id = await person(name, given, "joe");
		await link(id, lead, { to: "joe" });
		ids[name] = id;
	}
	await link(joe, lead, { to: "dell" });
	const heldFirm = await firm("Example Held Office", ids["Held Firm"] ?? "");
	await seed(`insert into do_not_contact (party_id, reason) values
			('${ids["Held Party"]}', 'Example hold'), ('${heldFirm}', 'Example hold');
		insert into party_email (party_id, address, label) values
			('${ids["Held Party"]}', 'held@example.test', 'work'), ('${ids["Held Address"]}', 'held@example.test', 'work');
		update client set status = 'paused' where party_id = '${ids["Paused Client"]}';
		update party_role set disposition = 'parked', disposition_reason = 'Example' where party_id = '${ids["Parked Vendor"]}';
		update party_role set disposition = 'avoid', disposition_reason = 'Example' where party_id = '${ids["Avoided Vendor"]}'`);
	assert.deepEqual(names(await decide(lead)), ["Clear Vendor"]);

	await conversation(lead, "joe", 1);
	await seed(
		`insert into do_not_contact (party_id, reason) values ('${lead}', 'Example hold')`,
	);
	const held = await decide(lead);
	assert.equal(held.headline, "Contact is on hold.");
	assert.deepEqual(
		[held.body.shown, held.body.someone_to_ask, held.actions],
		[[], [], []],
	);
	assert.equal((await book({ q: "Guarded" })).total, 0);
});

type Parties = Record<"connector" | "target" | "office" | "other", string>;
const holdOn = (party: string) =>
	`insert into do_not_contact (party_id, reason) values ('${party}', 'Example hold')`;
const setAside = (party: string, disposition: "parked" | "avoid") =>
	`update party_role set disposition = '${disposition}', disposition_reason = 'Example' where party_id = '${party}'`;
const shared = randomUUID();
const holds: [
	change: string,
	held: keyof Parties,
	hold: (parties: Parties) => string,
][] = [
	["the connector is held", "connector", (p) => holdOn(p.connector)],
	["the connector's firm is held", "connector", (p) => holdOn(p.office)],
	[
		"the connector's address is held",
		"connector",
		(p) => `insert into party_email (party_id, address, label) values
			('${p.connector}', '${shared}@example.test', 'work'), ('${p.other}', '${shared}@example.test', 'work');
			${holdOn(p.other)}`,
	],
	[
		"the connector's phone opts out",
		"connector",
		(
			p,
		) => `insert into party_phone (party_id, number, label) values ('${p.connector}', '+18505550142', 'work');
			with account as (
				insert into social_account (platform, owner_party_id, handle)
				values ('facebook', '${joe}', 'example-account') returning id
			), idea as (
				insert into idea (angle, hook, pillar, is_exploration)
				values ('Example angle', 'Example hook', 'Example pillar', true) returning id
			), published as (
				insert into post (social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id, idea_id)
				select account.id, 'facebook', 'text', now(), 'published', now(), 'example-post', idea.id from account, idea
				returning id
			), tracked as (
				insert into tracked_link (code, post_id, destination, offer)
				select 'exmprsp', id, 'https://example.test/inquire/exmprsp', 'lease_timeline_audit' from published
				returning code, post_id, offer
			), inquiry as (
				insert into marketing_inquiry (id, link_code, post_id, offer, name, phone, outcome)
				select gen_random_uuid(), code, post_id, offer, 'Example Refusal', '+18505550142', 'needs_review' from tracked
				returning id
			)
			insert into marketing_inquiry_response (inquiry_id, revision, responder_id, action)
			select id, revision, '${joe}', action from inquiry, (values (1, 'claim'), (2, 'opt_out')) r(revision, action)`,
	],
	[
		"the connector is a paused client",
		"connector",
		(
			p,
		) => `insert into party_role (party_id, role) values ('${p.connector}', 'client');
			insert into client (party_id, status) values ('${p.connector}', 'paused')`,
	],
	["the vendor is parked", "connector", (p) => setAside(p.connector, "parked")],
	["the vendor is avoided", "connector", (p) => setAside(p.connector, "avoid")],
	["the target is held", "target", (p) => holdOn(p.target)],
];
for (const [change, held, hold] of holds)
	test(`an ask from a page opened before ${change} is refused`, async () => {
		const target = await person("Example Awaited Lead", "lead", "joe");
		const connector = await person("Example Willing", "vendor");
		const other = await person("Example Other");
		const office = await firm("Example Office", connector);
		await link(connector, target, { to: "joe" });
		const parties = { connector, target, office, other };
		const { handoff } = routeOf(await decide(target), "Example Willing");
		const send = (version: unknown) =>
			save({ user: "joe" }, "relationships/ask", {
				idempotency_key: randomUUID(),
				connector_party_id: connector,
				target_party_id: target,
				assigned_to_user_id: handoff.assigned_to.user_id,
				basis: handoff.basis,
				party_link_id: handoff.party_link_id,
				version,
			});

		await seed(hold(parties));
		const [stale, conflict] = await send(handoff.version);
		assert.deepEqual([stale, conflict.error], [409, "version_conflict"]);
		assert.deepEqual(names(await decide(target)), []);
		const [status, refused] = await send(conflict.current_version);
		assert.deepEqual(
			[status, refused.error, refused.party_id],
			[422, "provider_ineligible", parties[held]],
		);
		const { rows } = await db.query(`select
			(select count(*)::int from connector_ask where connector_party_id = '${connector}') as asks,
			(select count(*)::int from next_step where party_id = '${connector}') as steps`);
		assert.deepEqual(rows, [{ asks: 0, steps: 0 }]);
	});

test("a connector with an open ask, even about someone else, cannot be asked again", async () => {
	const lead = await person("Example Second Lead", "lead", "joe");
	const other = await person("Example First Lead", "lead", "joe");
	const avery = await person("Example Busy", "vendor");
	const offer = await link(avery, lead, { to: "joe" });
	const open = await ask(avery, other, "dell");
	const decision = await decide(lead);
	const { handoff, open_ask } = routeOf(decision, "Example Busy");
	assert.equal(
		handoff.blocked,
		"Dell is already asking Example Busy about Example First Lead.",
	);
	assert.equal(
		handoff.version,
		sortedHash({
			kind: "connector_ask",
			connector_party_id: avery,
			target_party_id: lead,
			open_ask_id: open.id,
			party_link_id: offer,
			party_link_ended_on: null,
			party_link_recipient_user_id: joe,
		}),
	);
	assert.equal(open_ask?.target.id, other);
	assert.deepEqual(decision.body.open_asks, []);
	assert.deepEqual(decision.actions, [
		{ command: "ask", label: "Ask Example Busy", blocked: handoff.blocked },
	]);

	for (const viewer of ["joe", "dell"] as const) {
		const about = await decide(other, { viewer, people: [avery] });
		const [shared] = about.body.open_asks;
		assert.equal(shared?.id, open.id);
		assert.equal(shared.next_step_id, open.step);
		assert.equal(shared.can_answer, viewer === "dell");
		assert.equal(
			shared.version,
			sortedHash({
				kind: "ask_response",
				id: open.id,
				response: null,
				answered_at: null,
				next_step_id: open.step,
			}),
		);
		assert.deepEqual(
			about.actions.map(({ command }) => command),
			viewer === "dell" ? ["ask-response"] : [],
		);
	}
});

test("the partner who last spoke with a connector asks, and an ask under way comes before a stronger link", async () => {
	const lead = await person("Example Ordered Lead", "lead", "joe");
	const connector = async (name: string, offer: LinkSeed, owner?: Partner) => {
		const id = await person(name, "vendor", owner);
		await link(id, lead, offer);
		return id;
	};
	const early = await connector("Example Early", { to: "joe" });
	const late = await connector("Example Late", { to: "joe" });
	const known = await connector("Example Known", { kind: "knows" }, "joe");
	await connector("Example Owned", { kind: "knows" }, "dell");
	const asked = await connector("Example Under Way", { kind: "knows" }, "joe");
	await conversation(early, "dell", 40);
	await conversation(late, "dell", 4);
	await conversation(known, "dell", 4);
	await ask(asked, lead, "joe", "acquaintance");
	const decision = await decide(lead);
	assert.deepEqual(
		names(decision).map((name) => [
			name,
			routeOf(decision, name).handoff.assigned_to.partner,
		]),
		[
			["Example Under Way", "joe"],
			["Example Late", "joe"],
			["Example Early", "joe"],
			["Example Known", "dell"],
			["Example Owned", "dell"],
		],
	);
});

test("the last answer about this target stays on the route", async () => {
	const lead = await person("Example Answered Lead", "lead", "joe");
	const paused = await person("Example Paused", "vendor");
	const promised = await person("Example Promised", "vendor");
	await link(paused, lead, { to: "joe" });
	await link(promised, lead, { to: "joe" });
	await answer(await ask(paused, lead, "joe"), "will_introduce");
	await answer(await ask(paused, lead, "joe"), "not_now");
	await answer(await ask(promised, lead, "joe"), "will_introduce");
	const decision = await decide(lead);
	const { last_answer, limit } = routeOf(decision, "Example Paused");
	assert.equal(last_answer?.response, "not_now");
	assert.equal(last_answer.partner, "joe");
	assert.match(limit ?? "", /^Example Paused said not now on /);
	assert.equal(
		routeOf(decision, "Example Promised").last_answer?.response,
		"will_introduce",
	);
	assert.deepEqual(decision.body.open_asks, []);
});

test("leave to use a name shows to both partners and can be used only by its holder", async () => {
	const lead = await person("Example Permitted Lead", "lead", "joe");
	const strong = await person("Example Able", "vendor");
	const avery = await person("Example Named", "vendor", "dell");
	await link(strong, lead, { to: "joe" });
	await link(avery, lead, { kind: "knows" });
	const asked = await ask(avery, lead, "dell", "acquaintance");
	await answer(asked, "use_my_name");
	const id = await permit(asked, "dell");
	const [forJoe, forDell] = [
		await decide(lead),
		await decide(lead, { viewer: "dell" }),
	];
	for (const [decision, holder] of [
		[forJoe, false],
		[forDell, true],
	] as const) {
		assert.deepEqual(names(decision), ["Example Named", "Example Able"]);
		const [permission] = decision.body.permissions;
		assert.equal(permission?.id, id);
		assert.equal(permission.granted_to, "dell");
		assert.equal(permission.can_end, holder);
		assert.equal(
			permission.version,
			sortedHash({
				kind: "name_permission",
				id,
				used_at: null,
				revoked_at: null,
				expires_on: permission.expires_on,
			}),
		);
		const route = routeOf(decision, "Example Named");
		assert.deepEqual(route.permission, permission);
		assert.equal(/mention them/.test(route.first_sentence), holder);
		assert.ok(decision.facts.some((fact) => fact.id === `permission:${id}`));
		assert.equal(
			decision.actions.some(({ command }) => command === "name-permission-end"),
			holder,
		);
	}
	const without = await decide(lead, { people: [avery] });
	assert.deepEqual(names(without), ["Example Able"]);
	assert.equal(without.body.permissions.length, 1);

	await seed(
		`update name_permission set used_at = now() where id = '${id}'`,
		`engine.user_id = '${dell}'`,
	);
	assert.deepEqual((await decide(lead)).body.permissions, []);
	await permit(asked, "dell", { granted: 60 });
	assert.deepEqual((await decide(lead)).body.permissions, []);
	await seed(
		"update name_permission set revoked_at = now() where used_at is null",
		`engine.user_id = '${dell}'`,
	);
	const joes = await permit(asked, "joe", { granted: 59 });
	const taken = await permit(asked, "dell");
	await seed(
		`update name_permission set revoked_at = now() where id = '${taken}'`,
		`engine.user_id = '${dell}'`,
	);
	const dells = await permit(asked, "dell");
	for (const [viewer, own] of [
		["joe", joes],
		["dell", dells],
	] as const) {
		const both = await decide(lead, { viewer });
		assert.deepEqual(
			both.body.permissions.map((each) => each.id),
			[joes, dells],
		);
		assert.equal(routeOf(both, "Example Named").permission?.id, own);
	}
});

test("someone who does not know the target is not offered again without a new link", async () => {
	const lead = await person("Example Denied Lead", "lead", "joe");
	const avery = await person("Example Stranger", "vendor", "joe");
	await conversation(avery, "joe", 1);
	const offer = await link(avery, lead, { to: "joe" });
	await link(avery, lead, { kind: "knows" });
	await rosterOf(lead, avery);
	assert.deepEqual(names(await decide(lead)), ["Example Stranger"]);
	await answer(await ask(avery, lead, "joe"), "doesnt_know");
	await seed(
		`update party_link set ended_on = ${today} where id = '${offer}'`,
		`engine.user_id = '${joe}'`,
	);
	const denied = await decide(lead);
	assert.deepEqual(names(denied), []);
	assert.deepEqual(denied.body.someone_to_ask, []);
	assert.equal(denied.headline, "Who advises this practice?");

	const read = await request(
		{ user: "dell" },
		`relationships/evidence/link:${offer}`,
		{ method: "GET" },
	);
	const { sentence, disagreement, trust, partner, provenance } = evidence.parse(
		await read.json(),
	);
	assert.equal(
		sentence,
		"Example Stranger offered to introduce Joe to Example Denied Lead.",
	);
	assert.match(disagreement ?? "", /don’t know each other/);
	assert.deepEqual([trust, partner], ["offered", "joe"]);
	assert.equal(provenance, "Joe saved this connection.");

	const renewed = await link(avery, lead, { to: "joe", age: 0 });
	assert.deepEqual(names(await decide(lead)), ["Example Stranger"]);
	const current = await request(
		{ user: "dell" },
		`relationships/evidence/link:${renewed}`,
		{ method: "GET" },
	);
	assert.equal(evidence.parse(await current.json()).disagreement, null);
});

test("an ended link leaves no route and no question behind", async () => {
	const lead = await person("Example Ended Lead", "lead", "joe");
	const avery = await person("Example Former", "vendor", "joe");
	await conversation(avery, "joe", 1);
	const known = await link(avery, lead, { kind: "knows", age: null });
	await rosterOf(lead, avery);
	const link_evidence = async (id: string) => {
		const response = await request(
			{ user: "joe" },
			`relationships/evidence/link:${id}`,
			{ method: "GET" },
		);
		return [response.status, await response.json()] as const;
	};
	const [, current] = await link_evidence(known);
	assert.deepEqual(evidence.parse(current), {
		id: `link:${known}`,
		sentence: "Example Former and Example Ended Lead know each other.",
		on: null,
		precision: "unknown",
		trust: "recorded",
		partner: null,
		provenance: "Joe saved this connection.",
		disagreement: null,
		corrections: [],
	});
	await seed(
		`update party_link set ended_on = ${today} where id = '${known}'`,
		`engine.user_id = '${joe}'`,
	);
	const { body } = await decide(lead);
	assert.deepEqual([body.shown, body.someone_to_ask], [[], []]);
	const [, ended] = await link_evidence(known);
	assert.match(
		evidence.parse(ended).disagreement ?? "",
		/^This connection ended on /,
	);
	assert.equal((await link_evidence(randomUUID()))[0], 404);
});

test("the targets list groups every match by its best way in and pages without losing count", async () => {
	const named = "Example Listing";
	const way = await person(`${named} Way In`, "lead", "joe");
	const someone = await person(`${named} Someone`, "client", "dell");
	const helper = await person("Example Helper", "vendor", "joe");
	await link(helper, way, { age: 200, to: "dell" });
	await firm("Example Helper Office", helper);
	await rosterOf(someone, helper);
	await conversation(helper, "joe", 1);
	await seed(`insert into party (kind, name, how_found) select 'person', '${named} ' || lpad(n::text, 2, '0'), 'referral'
			from generate_series(1, 55) n;
		insert into party_role (party_id, role) select id, 'vendor' from party where name ~ '^${named} [0-9]'`);
	const first = await book({ q: "example LISTING" });
	assert.equal(first.total, 57);
	assert.deepEqual(
		first.groups.map(({ state, count, rows }) => [state, count, rows.length]),
		[
			["way_in", 1, 1],
			["someone_to_ask", 1, 1],
			["none", 55, 48],
		],
	);
	assert.deepEqual(first.groups[0]?.rows[0], {
		target: { id: way, name: `${named} Way In` },
		kind: "lead",
		owner: "joe",
		state: "way_in",
		sentence:
			"Example Helper offered to introduce Dell. Check it still stands.",
		firms: { people: 1, known_firms: 1, uncertain: 0 },
	});
	assert.deepEqual(first.groups[1]?.rows[0]?.firms, nobody);
	assert.ok(first.next_cursor);
	const second = await book({ q: named, cursor: first.next_cursor });
	assert.equal(second.total, 57);
	assert.equal(second.next_cursor, null);
	const pages = [first, second].flatMap(({ groups }) =>
		groups.flatMap(({ rows }) => rows.map(({ target }) => target.name)),
	);
	assert.equal(new Set(pages).size, 57);
	assert.equal(pages.length, 57);
	assert.deepEqual(pages.slice(2), pages.slice(2).toSorted());

	assert.equal((await book({ q: named, kind: "client" })).total, 1);
	assert.equal((await book({ q: named, owner: "dell" })).total, 1);
	assert.equal((await book({ q: "helper office", kind: "vendor" })).total, 1);
	assert.equal((await book({ q: "helper office", kind: "lead" })).total, 0);
	for (const cursor of ["example", "[1]"])
		assert.partialDeepStrictEqual(
			await nextPartnerRead(readerUrl, "joe", (tx) =>
				readIntroBook(tx, { view: "intro", mode: "targets", cursor }),
			),
			{ status: 400 },
		);
});

test("archived and converted leads, paused clients and set-aside vendors leave the targets list", async () => {
	const lead = (name: string) => person(`Example Closing ${name}`, "lead");
	const [archived, converted] = [
		await lead("Archived"),
		await lead("Converted"),
	];
	const client = await person("Example Closing Converted", "client");
	const vendor = await person("Example Closing Vendor", "vendor");
	const open = await lead("Open");
	assert.equal((await book({ q: "Example Closing" })).total, 5);
	await seed(
		`insert into lead_stage_move (party_id, from_stage, to_stage, strength, reason, changed_at)
			values ('${archived}', 'new', 'archived', 'weak', 'Example archive', now());
		update party_role set stage = 'archived' where party_id = '${archived}';
		update party_role set lead_client_id = '${client}' where party_id = '${converted}';
		update client set status = 'paused' where party_id = '${client}';
		update party_role set disposition = 'parked', disposition_reason = 'Example' where party_id = '${vendor}'`,
		`engine.user_id = '${joe}'`,
	);
	const { groups, total } = await book({ q: "Example Closing" });
	assert.equal(total, 1);
	assert.equal(groups[0]?.rows[0]?.target.id, open);
});

test("a party without the role it names has no decision", async () => {
	const lead = await person("Example Single Role", "lead");
	assert.partialDeepStrictEqual(
		await nextPartnerRead(readerUrl, "joe", (tx) =>
			readIntroDecision(
				tx,
				{ kind: "party", id: lead, context: "vendor" },
				none,
				"joe",
			),
		),
		{ status: 404 },
	);
});

test("merging a connector with expired leave keeps the leave still good on the other record", async () => {
	const lead = await person("Example Merged Lead", "lead", "joe");
	const survivor = await person("Example Merged", "vendor", "dell");
	const duplicate = await person("Example Merged Twice", "vendor", "dell");
	const granted = async (connector: string, from: number) => {
		await link(connector, lead, { to: "dell" });
		const asked = await ask(connector, lead, "dell");
		await answer(asked, "use_my_name");
		return permit(asked, "dell", { granted: from });
	};
	const expired = await granted(survivor, 60);
	const usable = await granted(duplicate, 1);
	await seed(`select merge_party('${duplicate}', '${survivor}')`);

	const {
		body: {
			permissions: [kept, ...more],
		},
	} = await decide(lead, { viewer: "dell" });
	assert.ok(kept);
	assert.deepEqual([kept.id, kept.connector.id, more], [usable, survivor, []]);
	const { rows } = await db.query(
		`select revoked_at is not null as revoked from name_permission where id = '${expired}'`,
	);
	assert.deepEqual(rows, [{ revoked: true }]);
	const [status, body] = await save(
		{ user: "dell" },
		`relationships/name-permission/${kept.id}/end`,
		{ idempotency_key: randomUUID(), version: kept.version, as: "used" },
	);
	assert.equal(status, 200, JSON.stringify(body));
});
