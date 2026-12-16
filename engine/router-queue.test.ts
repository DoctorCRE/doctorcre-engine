import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { authoredRanges } from "./activity/mail-task.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { routerQueue } from "./router-queue.ts";
import { doorTest } from "./test-door.ts";

const app = new Hono<NextSaveEnv>()
	.use("*", async (c, next) => {
		c.set("stamp", { job: "example", for_user: "example" });
		await next();
	})
	.route("/", routerQueue);

test("the router queue refuses repeated, unknown and malformed paging fields", async () => {
	for (const query of [
		"days=3&days=4",
		"limit=5&limit=6",
		"limit=0x20",
		"limit=1.5",
		"count=3",
		"after=wrong",
	]) {
		const response = await app.request(`/router-queue?${query}`, {}, {});
		assert.equal(response.status, 400, query);
	}
	assert.equal(
		(await app.request("/router-queue?days=3&limit=20", {}, {})).status,
		503,
	);
});

test("the router queue names the records on open steps, including closed deals and parties without deals", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const party = randomUUID();
	const openDeal = randomUUID();
	const closedDeal = randomUUID();
	await db.query(`
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'),
			('${party}', 'person', 'Example Contact');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true);
		insert into deal (id, name, owner_user_id) values
			('${openDeal}', 'Example Open Deal', '${owner}'),
			('${closedDeal}', 'Example Closed Deal', '${owner}');
		insert into role (slug, label) values ('vendor', 'Vendor'), ('attorney', 'Attorney');
		insert into deal_party (deal_id, party_id, role) values
			('${openDeal}', '${party}', 'vendor'), ('${openDeal}', '${owner}', 'attorney');
		insert into party_email (party_id, address, label) values
			('${party}', 'work@example.net', 'work'), ('${party}', 'other@example.net', 'personal');
		insert into party_phone (party_id, number, extension, label) values
			('${party}', '+12025550102', null, 'work'), ('${party}', '+12025550101', null, 'mobile'),
			('${party}', '+12025550101', '2', 'work');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${closedDeal}', '2026-01-01', 'closed');
		insert into next_step (owner_party_id, deal_id, party_id, what, due_on, created_at) values
			('${owner}', '${openDeal}', null, 'Send the example plan', '2026-01-05', '2026-01-02'),
			('${owner}', '${closedDeal}', null, 'Collect the example commission balance', null, '2026-01-03'),
			('${owner}', null, '${party}', 'Send the example survey', null, '2026-01-04');
	`);

	const [status, body] = await save(
		{ job: "mail_capture", for_user: "example" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.ok(Array.isArray(body.open_deals));
	assert.equal(body.open_deals.length, 1);
	assert.partialDeepStrictEqual(body.open_deals, [
		{
			deal_id: openDeal,
			participants: [
				{
					party_id: party,
					name: "Example Contact",
					role: "vendor",
					emails: ["other@example.net", "work@example.net"],
					phones: ["+12025550101", "+12025550102"],
				},
				{
					party_id: owner,
					name: "Example Partner",
					role: "attorney",
					emails: [],
					phones: [],
				},
			].sort((a, b) => a.party_id.localeCompare(b.party_id)),
		},
	]);
	assert.partialDeepStrictEqual(body.open_steps, [
		{
			deal_id: openDeal,
			deal_name: "Example Open Deal",
			party_id: null,
			party_name: null,
			what: "Send the example plan",
			due_on: "2026-01-05",
		},
		{
			deal_id: closedDeal,
			deal_name: "Example Closed Deal",
			party_id: null,
			party_name: null,
		},
		{
			deal_id: null,
			deal_name: null,
			party_id: party,
			party_name: "Example Contact",
		},
	]);
});

test("the mail router queue includes applicable workflow to-dos and preserved progress", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const deal = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'), ('other', 'Other');
		select seed_knowledge_workflows();
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true);
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Lease', 'lease', '${owner}');
		insert into deal_todo_progress (deal_id, todo_key, completed_at, result_summary)
		values ('${deal}', 'market_survey', '2026-01-02', 'Four listings compared');
		set engine.job = '';
		set engine.user_id = '${owner}';
		select decide_knowledge_revision(id, 1, 'draft', 'proposed', null, null)
		from workflow where deal_kind = 'lease' and selector = 'standard';
		select decide_knowledge_revision(id, 1, 'proposed', 'approved', date '2000-01-01', date '2000-01-01')
		from workflow where deal_kind = 'lease' and selector = 'standard';
		select write_deal_todo_skip('${deal}', 'representation', 'Example exception');
	`);
	const [status, body] = await save(
		{ job: "mail_capture", for_user: "example" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.partialDeepStrictEqual(body.open_deals, [
		{
			deal_id: deal,
			workflow_todos: [
				{
					todo_key: "representation",
					phase: "research",
					label: "Signed representation agreement",
					completed: false,
					skipped: true,
					partner_edited: true,
					result_summary: null,
				},
				{
					todo_key: "market_survey",
					phase: "site_selection",
					label: "Market survey and alternatives",
					completed: true,
					skipped: false,
					partner_edited: false,
					result_summary: "Four listings compared",
				},
			],
		},
	]);
});

test("the router queue includes sorted properties, offer rounds and tour outcomes on open deals", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const deal = randomUUID();
	const empty = randomUUID();
	const closed = randomUUID();
	const meeting = randomUUID();
	const first = randomUUID();
	const second = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'example');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${owner}'), ('${empty}', 'Example Empty Deal', '${owner}'),
			('${closed}', 'Example Closed Deal', '${owner}');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${closed}', '2026-09-01T12:00:00Z', 'closed');
		insert into role (slug, label) values ('attorney', 'Attorney');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${owner}', 'attorney');
		insert into property (id, address, name) values
			('${second}', '2 Example Way', null), ('${first}', '1 Example Way', 'Example Center');
		insert into deal_property (deal_id, property_id, created_at) values
			('${deal}', '${second}', '2026-09-02'), ('${deal}', '${first}', '2026-09-01'),
			('${closed}', '${second}', '2026-09-01');
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status) values
			('${deal}', '${second}', 2, '${owner}', 'attorney', '2026-09-04T12:00:00Z', 'accepted'),
			('${deal}', '${first}', 1, '${owner}', 'attorney', '2026-09-03T12:00:00Z', 'rejected');
		insert into activity (id, kind, happened_at) values ('${meeting}', 'meeting', '2026-09-05T12:00:00Z');
		insert into activity_about (activity_id, deal_id) values ('${meeting}', '${deal}');
		with plans as (
			insert into tour_plan (deal_id, planned_on) values
				('${deal}', '2026-09-06'), ('${deal}', '2026-09-05'), ('${closed}', '2026-09-07')
			returning id
		) insert into tour_stop (tour_plan_id, property_id, position) select id, '${second}', 1 from plans;
		update tour_plan set completed_activity_id = '${meeting}' where planned_on = '2026-09-05';
		update tour_plan set cancelled_at = '2026-09-06T12:00:00Z' where planned_on = '2026-09-06';
	`);
	const [status, body] = await save(
		{ job: "mail_capture", for_user: "example" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.partialDeepStrictEqual(
		body.open_deals,
		[
			{
				deal_id: deal,
				property: "1 Example Way",
				properties: [
					{
						property_id: first,
						address: "1 Example Way",
						name: "Example Center",
					},
					{ property_id: second, address: "2 Example Way", name: null },
				],
				offers: [
					{
						round: 1,
						property_id: first,
						from_party_id: owner,
						status: "rejected",
						offered_at: "2026-09-03T12:00:00+00:00",
					},
					{
						round: 2,
						property_id: second,
						from_party_id: owner,
						status: "accepted",
						offered_at: "2026-09-04T12:00:00+00:00",
					},
				],
				tour_plans: [
					{ planned_on: "2026-09-05", cancelled_at: null, completed: true },
					{
						planned_on: "2026-09-06",
						cancelled_at: "2026-09-06T12:00:00+00:00",
						completed: false,
					},
				],
			},
			{
				deal_id: empty,
				property: null,
				properties: [],
				offers: [],
				tour_plans: [],
			},
		].sort((a, b) => a.deal_id.localeCompare(b.deal_id)),
	);
});

test("the router queue threads only mail the same mailbox holds, never another mailbox's filing", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const [owner, other, mine, theirs, current] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const [mineDeal, theirDeal] = [randomUUID(), randomUUID()];
	const mail = (id: string, at: string, sender: string) => `
		insert into activity (id, kind, happened_at) values ('${id}', 'email', now() - interval '${at}');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
		values ('${id}', '<${id}@example.test>', 'example-thread', '${sender}', 'Example plan', 'Example plan body.');`;
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'), ('${other}', 'person', 'Other Partner');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'example', true), ('${other}', 'other', true);
		insert into deal (id, name, owner_user_id) values
			('${mineDeal}', 'Example Elm Deal', '${owner}'), ('${theirDeal}', 'Example Maple Deal', '${other}');
		${mail(mine, "3 hours", "client@example.net")}
		${mail(theirs, "2 hours", "client@example.net")}
		${mail(current, "1 hour", "client@example.net")}
		insert into email_mailbox (activity_id, user_id) values
			('${mine}', '${owner}'), ('${theirs}', '${other}'), ('${current}', '${owner}');
		insert into activity_about (activity_id, deal_id) values
			('${mine}', '${mineDeal}'), ('${theirs}', '${theirDeal}');
		insert into activity_about (activity_id, party_id) values ('${current}', '${owner}');
		commit;`);
	const [status, body] = await save(
		{ job: "mail_capture", for_user: "example" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	const emails = (body.emails as { activity_id: string; thread: unknown[] }[])
		.filter((email) => email.activity_id === current)
		.map((email) => email.thread);
	assert.partialDeepStrictEqual(emails, [
		[{ activity_id: mine, deal_id: mineDeal }],
	]);
	assert.equal(emails[0]?.length, 1);
});

test("the router queue ranks where a brand's third-site email could be filed and files nothing", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const [owner, brand, contact, mail] = Array.from({ length: 4 }, randomUUID);
	const [elmDeal, mapleDeal, elmProperty, mapleProperty] = Array.from(
		{ length: 4 },
		randomUUID,
	);
	const body =
		"Thanks for the update on 12 Elm St. We still need answers for 48 Maple Avenue. Example Smiles would also like a third location at 300 Cedar Road next spring.";
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${owner}', 'person', 'Example Partner', null), ('${brand}', 'company', 'Example Smiles LLC', 'referral'),
			('${contact}', 'person', 'Example Contact', null);
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${brand}', 'client');
		insert into deal (id, name, owner_user_id) values
			('${elmDeal}', 'Example Smiles - Elm Street', '${owner}'),
			('${mapleDeal}', 'Example Smiles - Maple Avenue', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${elmDeal}', '${brand}', 'client'), ('${mapleDeal}', '${brand}', 'client');
		insert into property (id, address) values
			('${elmProperty}', '12 Elm Street, Springfield'), ('${mapleProperty}', '48 Maple Ave, Springfield');
		insert into deal_property (deal_id, property_id) values
			('${elmDeal}', '${elmProperty}'), ('${mapleDeal}', '${mapleProperty}');
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', now() - interval '1 hour');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${mail}', '<${mail}@example.test>', 'contact@example.net', 'Third site', '${body}');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${contact}');
		commit;`);
	const [status, answer] = await save(
		{ job: "mail_capture", for_user: "example" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(answer));
	const [queued] = answer.emails as {
		filing_choices: { kind: string; id: string | null; passage: string }[];
		filing_review: boolean;
		deals: unknown[];
		about: unknown[];
	}[];
	assert.deepEqual(
		queued?.filing_choices.map(({ kind, id, passage }) => [kind, id, passage]),
		[
			["deal", elmDeal, "Thanks for the update on 12 Elm St."],
			["deal", mapleDeal, "We still need answers for 48 Maple Avenue."],
			[
				"new_engagement",
				null,
				"Example Smiles would also like a third location at 300 Cedar Road next spring.",
			],
		],
	);
	assert.equal(queued?.filing_review, true);
	assert.deepEqual(queued?.deals, []);
});

test("the router queue ranks filing choices from what the sender wrote, not signatures or quoted history", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const [owner, contact, deal, property, signed, split, quoted, routine] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const mail = (id: string, body: string, authored: string | null) => `
		insert into activity (id, kind, happened_at) values ('${id}', 'email', now() - interval '1 hour');
		insert into email (activity_id, message_id, sender, subject, body, authored, history)
		values ('${id}', '<${id}@example.test>', 'contact@example.net', 'Update', '${body}',
			${authored === null ? "null" : `'${authored}'`}, ${authored === null ? "null" : "'quoted'"});
		insert into email_mailbox (activity_id, user_id) values ('${id}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${id}', '${contact}');`;
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'), ('${contact}', 'person', 'Example Contact');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Elm Deal', '${owner}');
		insert into property (id, address) values ('${property}', '12 Elm Street, Springfield');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		${mail(signed, "Thanks for the update on 12 Elm St.\n-- \nJane Doe\n500 Congress Ave, Suite 400", null)}
		${mail(split, "Thanks for the update on 12 Elm St.\n> Our office is at 700 Birch Road", "Thanks for the update on 12 Elm St.")}
		${mail(quoted, "Thanks for the update on 12 Elm St.\n\nOn Mon, Dec 1, 2026, Example Partner wrote:\n> Our office is at 700 Birch Road", null)}
		${mail(routine, "Sounds good, thanks.", null)}
		commit;`);
	const [status, answer] = await save(
		{ job: "mail_capture", for_user: "example" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(answer));
	const queued = new Map(
		(
			answer.emails as {
				activity_id: string;
				filing_choices: { kind: string; id: string | null }[];
				filing_review: boolean;
			}[]
		).map((email) => [email.activity_id, email]),
	);
	for (const id of [signed, split, quoted]) {
		assert.deepEqual(
			queued.get(id)?.filing_choices.map(({ kind, id }) => [kind, id]),
			[["deal", deal]],
		);
		assert.equal(queued.get(id)?.filing_review, false);
	}
	assert.deepEqual(queued.get(routine)?.filing_choices, []);
	assert.equal(queued.get(routine)?.filing_review, false);
});

test("authored text maps back to exact body offsets only when its place and history are unique", () => {
	const body =
		"Hi 😀 team,\n\nPlease send the plan.\n\n-----Original-----\nWe met Monday.\n\nThanks";
	const history = "-----Original-----\nWe met Monday.";
	const pieces = "Hi 😀 team,\n\nPlease send the plan.\n\nThanks";
	assert.deepEqual(authoredRanges(body, pieces, history), [
		{ start: 0, end: 11 },
		{ start: 13, end: 34 },
		{ start: 71, end: 77 },
	]);
	assert.deepEqual(
		authoredRanges(
			body,
			"Hi 😀 team,\n\nPlease send the plan.",
			`${history}\n\nThanks`,
		),
		[{ start: 0, end: 34 }],
	);
	assert.deepEqual(authoredRanges(body, "", body), []);
	for (const [authored, stored] of [
		[null, null],
		[pieces, "Different history"],
		["Not in the body", body],
	] as const)
		assert.equal(authoredRanges(body, authored, stored), null);
	const quoted =
		"Please send it.\n\nOn Monday someone wrote:\nPlease send it.\n\nThanks";
	assert.equal(
		authoredRanges(
			quoted,
			"Please send it.\n\nThanks",
			"On Monday someone wrote:\nPlease send it.",
		),
		null,
	);
	assert.equal(
		authoredRanges(
			`${quoted.replace("\n\nThanks", "\n\nRegards")}\n\nThanks`,
			"Please send it.\n\nThanks",
			"On Monday someone wrote:\nPlease send it.\n\nRegards",
		),
		null,
	);
});

test("the mail page gives each provisioned mailbox its own revision of the exact source and nothing to other jobs", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const [owner, other, staff, email, deal] = Array.from(
		{ length: 5 },
		randomUUID,
	);
	const body =
		"Hi 😀 team,\n\nPlease send the plan.\n\n-----Original-----\nWe met Monday.\n\nThanks";
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into job (slug, label) values ('example_review', 'Example review');
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner'),
			('${other}', 'person', 'Other Partner'), ('${staff}', 'person', 'Example Staff');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true),
			('${other}', 'other', true), ('${staff}', 'staff', false);
		insert into activity (id, kind, happened_at) values ('${email}', 'email', now() - interval '1 hour');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body, authored, history)
		values ('${email}', '<${email}@example.test>', 'example-thread', 'client@example.net', 'Example plan', '${body}',
			'Hi 😀 team,\n\nPlease send the plan.\n\nThanks', '-----Original-----\nWe met Monday.');
		insert into email_recipient (activity_id, position, address, kind) values ('${email}', 0, 'partner@example.test', 'to');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${owner}'), ('${email}', '${other}'), ('${email}', '${staff}');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Plan Deal', '${owner}');
		insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');
		commit;`);
	const page = async (job: string, for_user: string) => {
		const [status, answer] = await save(
			{ job, for_user },
			"router-queue",
			{},
			"GET",
		);
		assert.equal(status, 200, JSON.stringify(answer));
		const [mail] = answer.emails as Record<string, unknown>[];
		assert.ok(
			mail &&
				!("authored" in mail) &&
				!("history" in mail) &&
				!("mail_revision" in mail),
		);
		return mail.mail_source as
			| { revision: string; authored: unknown }
			| undefined;
	};
	const mine = await page("mail_capture", "example");
	const theirs = await page("mail_capture", "other");
	assert.match(String(mine?.revision), /^[0-9a-f]{64}$/);
	assert.deepEqual(mine?.authored, [
		{ start: 0, end: 11 },
		{ start: 13, end: 34 },
		{ start: 71, end: 77 },
	]);
	assert.notEqual(mine?.revision, theirs?.revision);
	assert.equal(await page("example_review", "example"), undefined);
	assert.equal(await page("mail_capture", "staff"), undefined);
	const revisions = new Set([mine?.revision]);
	for (const change of [
		`insert into email_recipient (activity_id, position, address, kind) values ('${email}', 1, 'colleague@example.net', 'to');`,
		`update activity set happened_at = happened_at - interval '1 minute' where id = '${email}';`,
		`update email set authored = 'Please send the plan.', history = 'Hi 😀 team,\n\n-----Original-----\nWe met Monday.\n\nThanks' where activity_id = '${email}';`,
	]) {
		await db.query(
			`begin; select set_config('engine.job', 'old_system', true); ${change} commit;`,
		);
		const changed = await page("mail_capture", "example");
		assert.ok(changed && !revisions.has(changed.revision), change);
		revisions.add(changed.revision);
	}
});

test("reviewed mail pages by filing time for the owner only and rechecks competing choices", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID(),
		other = randomUUID(),
		deal = randomUUID(),
		alternative = randomUUID();
	await db.query(`set engine.job='old_system';
 insert into party(id,kind,name) values ('${owner}','person','Example Partner'),('${other}','person','Example Other');
 insert into app_user(id,slug,is_account_partner) values ('${owner}','example',true),('${other}','other',true);
 insert into deal(id,name,owner_user_id) values ('${deal}','Example A','${owner}'),('${alternative}','Example B','${owner}')`);
	const queue = async (for_user = "example", after = "") => {
		const [code, body] = await save(
			{ job: "mail_capture", for_user },
			`router-queue?limit=1${after ? `&after=${after}` : ""}`,
			{},
			"GET",
		);
		assert.equal(code, 200, JSON.stringify(body));
		assert.deepEqual(body.emails, []);
		return body;
	};
	const ids = [randomUUID(), randomUUID()].sort();
	for (const id of ids) {
		await db.query(`begin;
 insert into activity(id,kind,happened_at) values ('${id}','email',now()-interval '50 days');
 insert into email(activity_id,sender,subject,body,message_id) values ('${id}','broker@example.test','Offer','Proposed rent is 32','${id}');
 insert into email_mailbox(activity_id,user_id) values ('${id}','${owner}'),('${id}','${other}');
 set local engine.job='';set local engine.user_id='${owner}';
 insert into activity_about(activity_id,deal_id) values ('${id}','${deal}');commit;`);
	}
	const first = await queue();
	assert.deepEqual((await queue("other")).reviewed, []);
	assert.ok(typeof first.next_cursor === "string");
	const second = await queue("example", first.next_cursor);
	assert.equal(second.next_cursor, null);
	for (const page of [first, second]) {
		assert.ok(Array.isArray(page.reviewed));
		assert.equal(page.reviewed.length, 1);
		assert.equal(page.reviewed[0].deal_id, deal);
		assert.match(page.reviewed[0].link_change_id, /^\d+$/);
	}
	assert.ok(Array.isArray(second.reviewed));
	const id = first.next_cursor;
	await db.query(
		`insert into activity_about(activity_id,deal_id) values ('${id}','${alternative}')`,
	);
	assert.partialDeepStrictEqual((await queue()).reviewed, [
		{ activity_id: second.reviewed[0].activity_id },
	]);
});

test("recheck pages past unanswered mail, honors owner holds and only settles matching capture requests", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID(),
		deal = randomUUID(),
		other = randomUUID();
	const caller = { job: "mail_capture", for_user: "example" };
	const path = "router-queue/recheck-filings";
	const key = randomUUID();
	const id = (n: number) =>
		`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
	await db.query(`begin; set local engine.job='old_system';
		insert into party(id, kind, name) values ('${owner}', 'person', 'Example Partner'), ('${other}', 'person', 'Other Partner');
		insert into app_user(id, slug, is_account_partner) values ('${owner}', 'example', true), ('${other}', 'another', true);
		insert into deal(id, name, owner_user_id) values ('${deal}', 'Original Name', '${owner}');
		insert into party_email(party_id, address, label) values ('${owner}', 'owner@internal.test', 'work');
		set local engine.user_id='${owner}'; set local engine.job='mail_capture';
		create temp table cases as select n, gen_random_uuid() as source, ('00000000-0000-4000-8000-'||lpad(n::text, 12, '0'))::uuid as request from generate_series(1, 59) n;
		insert into activity(id, kind, happened_at) select source, 'email', now()-interval '60 days' from cases;
		insert into email(activity_id, message_id, sender, subject, body)
			select source, source::text, case when n = 51 then 'owner@internal.test' else 'guest@sample.test' end,
				case when n<=50 then 'No match' else 'Executed lease for Silverwing Annex' end, 'Please review.' from cases;
		insert into email_mailbox(activity_id, user_id) select source, '${owner}' from cases;
		insert into proposal(id, kind, activity_id, activity_kind, proposed_by_job, evidence, filing_scope)
			select request, 'possible_new_deal', source, 'email', 'mail_capture', case when n = 55 then 'New transaction' else 'Needs filing review.' end,
				case when n=54 then 'both' else 'deal' end from cases where n not in (51,57,58);
		insert into proposal(id, kind, activity_id, activity_kind, proposed_by_job, evidence, deal_id)
			select request, 'file_to_deal', source, 'email', 'mail_capture', 'Please review.', '${deal}' from cases where n in (51, 57);
		set local engine.job='old_system';
		insert into proposal(id, kind, activity_id, activity_kind, proposed_by_job, evidence)
			select request, 'possible_new_deal', source, 'email', 'old_system', 'Needs filing review.' from cases where n = 58;
		update deal set name='Silverwing Annex' where id='${deal}';
		insert into attention_release_assignment(recipient_id, source_kind, source_id, tier, release_at)
			values ('${owner}', 'proposal', '${id(53)}', 2, now()+interval '1 day');
		set local engine.job='';
		-- Reproduce a historical ask without the modern handoff changing the revision.
		set constraints all immediate;
		alter table partner_ask disable trigger keep_proposal_ask;
		insert into partner_ask(id, proposal_id, author_id, recipient_id, target_kind)
			values (gen_random_uuid(), '${id(59)}', '${other}', '${owner}', 'proposal');
		alter table partner_ask enable trigger keep_proposal_ask;
		insert into home_mark(user_id, proposal_id, waiting_on_party_id, waiting_reason) values ('${owner}', '${id(56)}', '${other}', 'Waiting');
		insert into home_mark(user_id, proposal_id, disposition, snoozed_until) values ('${owner}', '${id(57)}', 'snoozed', now()+interval '1 day');
		commit`);
	const [status, first] = await save(caller, path, { idempotency_key: key });
	assert.equal(status, 200, JSON.stringify(first));
	assert.deepEqual(first, { examined: 50, filed: 0, next: id(50) });
	const page = { idempotency_key: randomUUID(), after: first.next };
	assert.deepEqual((await save(caller, path, page))[1], {
		examined: 8,
		filed: 2,
		next: null,
	});
	assert.equal((await save(caller, path, page))[1].replayed, true);
	const run = () =>
		save(caller, path, { ...page, idempotency_key: randomUUID() });
	assert.equal((await run())[1].filed, 0);
	await db.query(
		"delete from attention_release_assignment where source_id=$1",
		[id(53)],
	);
	assert.equal((await run())[1].filed, 1);
	assert.deepEqual(
		(
			await db.query(
				"select id from proposal where status = 'superseded' order by id",
			)
		).rows,
		[51, 52, 53].map((n) => ({ id: id(n) })),
	);
	assert.equal((await db.query("select from doc_handled_mail")).rowCount, 2);
});

test("only a fresh same-owner named capture request can file imported mail", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID(),
		other = randomUUID(),
		deal = randomUUID();
	const capture = { job: "mail_capture", for_user: "example" };
	const path = "router-queue/recheck-filings";
	await db.query(`begin; set local engine.job='old_system';
		insert into party(id, kind, name) values ('${owner}', 'person', 'Example Partner'), ('${other}', 'person', 'Other Partner');
		insert into app_user(id, slug, is_account_partner) values ('${owner}', 'example', true), ('${other}', 'another', true);
		insert into deal(id, name, owner_user_id) values ('${deal}', 'Silverwing Annex', '${owner}');
		create temp table cases as select n, gen_random_uuid() as source from generate_series(1, 31) n;
		set local engine.job='agent'; set local engine.user_id='${owner}';
		insert into activity(id, kind, happened_at) select source, 'email', now()-interval '1 year' from cases where n <> 2;
		set local engine.user_id='${other}';
		insert into activity(id, kind, happened_at) select source, 'email', now()-interval '1 year' from cases where n = 2;
		set local engine.user_id='${owner}'; set local engine.job='old_system';
		insert into email(activity_id, message_id, sender, subject, body)
			select source, source::text, 'guest@sample.test', case when n = 4 then 'No evidence' else 'Executed lease at Silverwing Annex' end, 'Please review.' from cases;
		insert into email_mailbox(activity_id, user_id) select source, '${owner}' from cases;
		insert into activity_about(activity_id, party_id) select source, '${other}' from cases;
		insert into activity_about(activity_id, deal_id) select source, '${deal}' from cases where n > 18;
		-- These legacy questions predate automatic settlement on insert.
		set constraints all immediate;
		alter table proposal disable trigger settle_answered_request;
		insert into proposal(kind, activity_id, activity_kind, proposed_by_job, evidence, created_at)
			select 'possible_new_deal', source, 'email', 'old_system', 'Needs filing review.', now()-interval '1 month' from cases where n > 4;
		alter table proposal enable trigger settle_answered_request;
		set local engine.job='mail_capture';
		insert into proposal(kind, activity_id, activity_kind, proposed_by_job, evidence, deal_id)
			select 'file_to_deal', source, 'email', 'mail_capture', 'Please review.', '${deal}' from cases where n in (1, 2, 4);
		insert into proposal(kind, activity_id, activity_kind, proposed_by_job, evidence, filing_scope)
			select 'possible_new_deal', source, 'email', 'mail_capture', 'Needs filing review.', 'deal' from cases where n = 3;
		insert into doc_action_preference(owner_user_id, action_kind, choice) values ('${owner}', 'filing', 'always_ask');
		commit`);
	const run = () => save(capture, path, { idempotency_key: randomUUID() });
	assert.equal(
		(
			await save({ job: "agent", for_user: "example" }, path, {
				idempotency_key: randomUUID(),
			})
		)[0],
		403,
	);
	assert.equal((await run())[1].filed, 0);
	await db.query(
		"update doc_action_policy set locked_choice='current_rules' where action_kind='filing'",
	);
	assert.deepEqual((await run())[1], { examined: 4, filed: 1, next: null });
	assert.equal((await run())[1].filed, 0);
	assert.deepEqual(
		(
			await db.query(
				"select n from cases join activity_about on activity_id=source where deal_id is not null and n<=18",
			)
		).rows,
		[{ n: 1 }],
	);
	assert.equal(
		(
			await db.query(
				"select from proposal where proposed_by_job='old_system' and status='pending'",
			)
		).rowCount,
		27,
	);
});

test("the mail queue distinguishes a verified self note from a personal address and managed release", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback");
		await cleanup();
	});
	const [owner, other, deal, draft] = Array.from({ length: 4 }, randomUUID);
	const address = "owner@field.example.test";
	await db.query(`begin; set local engine.job='old_system';
		insert into party (id,kind,name) values ('${owner}','person','Example Owner'), ('${other}','person','Other Partner');
		insert into app_user (id,slug,is_account_partner) values ('${owner}','example',true), ('${other}','other',true);
		insert into party_email(party_id,address,label) values ('${owner}','${address}','work'), ('${other}','other@field.example.test','work');
		insert into deal(id,name,owner_user_id) values ('${deal}','Glasswing Plaza','${owner}');
		commit`);
	const capture = { job: "mail_capture", for_user: "example" };
	const body = "Call the designer tomorrow.";
	const [status, note] = await save(capture, "activities", {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: new Date(Date.now() - 60_000).toISOString(),
		email: {
			message_id: randomUUID(),
			sender: address,
			recipients: [{ address, kind: "to" }],
			subject: "Glasswing Plaza",
			body,
			authored: body,
			history: "",
		},
	});
	assert.equal(status, 201, JSON.stringify(note));
	assert.deepEqual(note.about, [{ deal_id: deal }]);
	const read = async () => {
		const [status, result] = await save(capture, "router-queue", {}, "GET");
		assert.equal(status, 200);
		const [row] = result.emails as Record<string, unknown>[];
		assert.equal(row?.activity_id, note.activity_id);
		return row?.self_note;
	};
	assert.equal(await read(), true);
	await db.query(`begin; set local engine.job='old_system';
		update party_email set label='personal' where party_id='${owner}'; commit`);
	assert.equal(await read(), false);
	await db.query(`begin; set local engine.job='old_system';
		update party_email set label='work' where party_id='${owner}';
		set local engine.job='mail_capture'; set local engine.user_id='${owner}';
		insert into reply_draft (id,email_activity_id,owner_user_id,subject,body,evidence,proposed_by_job)
			values ('${draft}', '${note.activity_id}', '${owner}', 'Example reply', 'Example text', 'Example evidence', 'mail_capture');
		set local engine.job='';
		update reply_draft set status='approved', to_address='${address}', cc_address='other@field.example.test' where id='${draft}';
		insert into reply_draft_release (draft_id,approved_revision,mailbox_user_id,manifest,manifest_sha256,
			claim_token,claim_expires_at,attempt_id,dispatched_at,binding_id,outcome,sent_item_id,confirmed_at,email_activity_id)
		values ('${draft}', 2, '${owner}', jsonb_build_object('draft_id','${draft}','approved_revision',2,
			'mailbox_user_id','${owner}','attachments','[]'::jsonb, 'source_activity_id','${note.activity_id}',
			'subject','Example reply','body','Example text','to','${address}','cc','other@field.example.test'), repeat('a',64),
			gen_random_uuid(), now(), gen_random_uuid(), now(), 'example-binding', 'confirmed_sent', 'example-item', now(), '${note.activity_id}');
		commit`);
	assert.equal(await read(), false);
});

test("only a filed and split self note returns when either arrives late, once per cursor", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback");
		await cleanup();
	});
	const [owner, party, deal, filed, split, ordinary, waiting] = Array.from(
		{ length: 7 },
		randomUUID,
	);
	const capture = { job: "mail_capture", for_user: "example" };
	const page = async (query = "") => {
		const [status, result] = await save(
			capture,
			`router-queue${query}`,
			{},
			"GET",
		);
		assert.equal(status, 200, JSON.stringify(result));
		return {
			ids: (result.emails as { activity_id: string }[]).map(
				(row) => row.activity_id,
			),
			cursor: result.next_cursor,
		};
	};
	await db.query(`begin; set local engine.job='old_system';
		insert into party (id,kind,name) values ('${owner}','person','Example Owner'), ('${party}','person','Example Designer');
		insert into app_user (id,slug,is_account_partner) values ('${owner}','example',true);
		insert into party_email(party_id,address,label) values ('${owner}','owner@example.test','work');
		insert into deal(id,name,owner_user_id) values ('${deal}','Example Plaza','${owner}');
		set local engine.job='mail_capture'; set local engine.user_id='${owner}';
		insert into activity(id,kind,happened_at) values ('${filed}','email',now()-interval '42 days'),
			('${split}','email',now()-interval '41 days'), ('${ordinary}','email',now()-interval '40 days'),
			('${waiting}','email',now()-interval '1 hour');
		insert into email(activity_id,message_id,sender,subject,body)
			select id,id::text,case when id='${ordinary}' then 'other@example.test' else 'owner@example.test' end,
			'Example tour','Call the designer tomorrow.' from activity;
		insert into email_recipient(activity_id,position,kind,address) select id,0,'to','owner@example.test' from activity;
		insert into email_mailbox(activity_id,user_id) select id,'${owner}' from activity;
		insert into activity_about(activity_id,deal_id,created_at) values ('${split}','${deal}',now()-interval '40 days');
		update email set authored=body,history='' where activity_id in ('${filed}','${ordinary}','${waiting}');
		commit`);
	assert.deepEqual((await page()).ids, []);
	await db.query(`begin; set local engine.job='old_system';
		alter table email_mailbox disable trigger stamp_change;
		update email_mailbox set changed_at=now()-interval '40 days';
		alter table email_mailbox enable trigger stamp_change;
		alter table email disable trigger stamp_change;
		update email set changed_at=now()-interval '40 days' where activity_id='${filed}';
		alter table email enable trigger stamp_change;
		insert into activity_about(activity_id,party_id) values ('${filed}','${party}'), ('${filed}','${owner}'), ('${ordinary}','${party}');
		commit`);
	assert.deepEqual((await page()).ids, [filed]);
	await db.query(`begin; set local engine.user_id='${owner}';
		update email set authored=body,history='' where activity_id='${split}'; commit`);
	assert.deepEqual(await page("?limit=1"), { ids: [filed], cursor: filed });
	assert.deepEqual(await page(`?limit=1&after=${filed}`), {
		ids: [split],
		cursor: null,
	});
	await db.query(`begin; set local engine.job='old_system';
		update activity_about set created_at=now()-interval '5 days' where activity_id='${filed}';
		delete from activity_about where activity_id='${split}'; commit`);
	assert.deepEqual((await page()).ids, []);
	assert.deepEqual((await page("?days=7")).ids, [filed]);
});
