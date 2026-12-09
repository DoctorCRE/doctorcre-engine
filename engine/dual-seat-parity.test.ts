import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { NextDealBoard } from "../shared/deals.ts";
import type { RadarFeed } from "../shared/territory-radar.ts";
import { docRoutes } from "./doc.ts";
import { docPreferenceRoutes } from "./doc-preferences.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save, writerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partners = { joe: id(1), dell: id(2) } as const;
type Seat = keyof typeof partners;
const other = { joe: "dell", dell: "joe" } as const satisfies Record<
	Seat,
	Seat
>;
const [harbor, pinecrest, oakridge] = [id(3), id(4), id(5)];
const deals = { joe: id(10), dell: id(11) } as const;
const steps = { joe: id(20), dell: id(21) } as const;
const [dellCallStep, dellCall] = [id(23), id(24)];
const emails = { joe: id(31), dell: id(32) } as const;
const drafts = { joe: id(33), dell: id(34) } as const;
const chats = { joe: id(35), dell: id(36) } as const;
const snapshot = id(40);
const radar = { watched: id(50), dismissed: id(51) } as const;
const secret = {
	joe: "Joe private Oakridge lunch",
	dell: "Dell private Pinecrest budget",
} as const;
const snoozeUntil = "2999-01-01";
const reads = {
	DEALS_READ_SCHEMA: "next",
	HOME_INBOX_READ_SCHEMA: "next",
	DIRECTORY_READ_SCHEMA: "next",
	SEARCH_READ_SCHEMA: "next",
};

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into role (slug, label, category_of) values
			('client', 'Client', null), ('vendor', 'Vendor', null), ('surveyor', 'Surveyor', 'vendor');
		insert into phase (slug, label) values ('touring', 'Touring');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into party (id, kind, name, how_found) values
			('${partners.joe}', 'person', 'Example Joe', null), ('${partners.dell}', 'person', 'Example Dell', null),
			('${harbor}', 'company', 'Harbor Dental', 'referral'), ('${pinecrest}', 'company', 'Pinecrest Clinic', 'referral'),
			('${oakridge}', 'company', 'Oakridge Surveyors', null);
		insert into app_user (id, slug, is_account_partner) values
			('${partners.joe}', 'joe', true), ('${partners.dell}', 'dell', true);
		insert into party_role (party_id, role, owner_user_id) values
			('${harbor}', 'client', null), ('${pinecrest}', 'client', null),
			('${oakridge}', 'vendor', '${partners.joe}'), ('${oakridge}', 'surveyor', null);
		insert into client (party_id) values ('${harbor}'), ('${pinecrest}');
		insert into deal (id, name, kind, owner_user_id) values
			('${deals.joe}', 'Harbor Dental, Pensacola', 'lease', '${partners.joe}'),
			('${deals.dell}', 'Pinecrest Clinic, Mobile', 'lease', '${partners.dell}');
		insert into deal_party (deal_id, party_id, role) values
			('${deals.joe}', '${harbor}', 'client'), ('${deals.dell}', '${pinecrest}', 'client'),
			('${deals.joe}', '${oakridge}', 'vendor');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${deals.joe}', '2026-12-01', 'touring'), ('${deals.dell}', '2026-12-01', 'touring');
		insert into activity (id, kind, happened_at) values
			('${emails.joe}', 'email', '2026-12-02T15:00Z'), ('${emails.dell}', 'email', '2026-12-02T15:00Z'),
			('${dellCall}', 'call', '2026-12-02T16:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${emails.joe}', '<joe@example.test>', 'sender@example.test', 'Pinecrest Clinic lease question', '${secret.joe}'),
			('${emails.dell}', '<dell@example.test>', 'sender@example.test', 'Harbor Dental lease question', '${secret.dell}');
		insert into email_mailbox (activity_id, user_id) values
			('${emails.joe}', '${partners.joe}'), ('${emails.dell}', '${partners.dell}');
		insert into activity_about (activity_id, deal_id) values
			('${emails.joe}', '${deals.dell}'), ('${emails.dell}', '${deals.joe}'), ('${dellCall}', '${deals.dell}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence) values
			('${drafts.joe}', '${emails.joe}', '${partners.joe}', 'old_system', 'Re: ${secret.joe}', '${secret.joe}', '${secret.joe}'),
			('${drafts.dell}', '${emails.dell}', '${partners.dell}', 'old_system', 'Re: ${secret.dell}', '${secret.dell}', '${secret.dell}');
		insert into doc_conversation (id, owner_user_id) values
			('${chats.joe}', '${partners.joe}'), ('${chats.dell}', '${partners.dell}');
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state) values
			('${chats.joe}', '${partners.joe}', 1, '${randomUUID()}', 'example', '${secret.joe}', 'queued'),
			('${chats.dell}', '${partners.dell}', 1, '${randomUUID()}', 'example', '${secret.dell}', 'queued');
		insert into next_step (id, deal_id, owner_party_id, what) values
			('${steps.joe}', '${deals.joe}', '${partners.joe}', 'Send Harbor Dental the floor plan'),
			('${steps.dell}', '${deals.dell}', '${partners.dell}', 'Send Pinecrest Clinic the site plan');
		insert into next_step (id, deal_id, owner_party_id, what, call_activity_id, call_evidence_quote) values
			('${dellCallStep}', '${deals.dell}', '${partners.dell}', 'Call Pinecrest Clinic back', '${dellCall}', '${secret.dell}');
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until) values
			('${partners.joe}', '${steps.joe}', 'snoozed', '${snoozeUntil}T00:00Z'),
			('${partners.dell}', '${steps.dell}', 'snoozed', '${snoozeUntil}T00:00Z');
		insert into playbook_snapshot (id, deal_id, prepared_by_user_id, prepared_at, content, input_hash,
			released_at, released_by_user_id)
		values ('${snapshot}', '${deals.joe}', '${partners.joe}', '2026-12-01T13:00Z', 'Harbor Dental copy' || chr(10),
			repeat('a', 64), '2026-12-01T14:00Z', '${partners.dell}');
		set local engine.job = 'territory_radar';
		with posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2026-12-07T02:00Z', '2026-12-07T02:40Z', repeat('b', 64), 2)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(entry.letter, 64), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.letter, 'pensacola', 'Example County', 'medical', 'filed', 1, 'official', 80,
			entry.title, 'Sample development', 'https://records.example.test/example', 'Example County',
			'2026-12-07T02:10Z', now()
		from posted cross join (values
			('${radar.watched}'::uuid, 'a', 'Clinic on Example Road'),
			('${radar.dismissed}'::uuid, 'b', 'Example Medical Plaza')
		) entry(id, letter, title);
		commit;`);
});
after(cleanup);

async function read(seat: Seat, path: string, status = 200) {
	const response = await request(
		{ user: seat },
		path,
		{ method: "GET" },
		reads,
	);
	const text = await response.text();
	assert.equal(response.status, status, `${seat} ${path}: ${text}`);
	return text;
}

const json = async <T>(seat: Seat, path: string): Promise<T> =>
	JSON.parse(await read(seat, path));

function assertPrivate(seat: Seat, text: string, label: string) {
	const outsider = other[seat];
	for (const value of [secret[outsider], drafts[outsider], chats[outsider]])
		assert.ok(!text.includes(value), `${seat} ${label} leaks ${value}`);
}

// Who asked, and when, differs per request; every business field must match.
const perRequest = new Set([
	"viewer",
	"owned_by_viewer",
	"observed_at",
	"valid_until",
	"correlation_id",
]);
const shared = (text: string): unknown =>
	JSON.parse(text, (key, value) => (perRequest.has(key) ? undefined : value));

function docRouter(seat: Seat) {
	const doc = new Hono<
		ReturnType<typeof docRoutes> extends Hono<infer Env> ? Env : never
	>();
	doc.use("*", async (c, next) => {
		c.set("partner", { slug: seat, display: seat });
		await next();
	});
	doc.route("/", docRoutes());
	doc.route("/", docPreferenceRoutes);
	return (path: string, init?: RequestInit) =>
		doc.request(path, init, {
			DATABASE_WRITER: { connectionString: writerUrl },
		});
}

test("both seats see the same deals board and deal pages, without the other's private mail", async () => {
	const ids = async (seat: Seat) =>
		(await json<NextDealBoard>(seat, "deals?workspace=all")).deals
			.map(({ id }) => id)
			.sort();
	assert.deepEqual(await ids("joe"), Object.values(deals).sort());
	assert.deepEqual(await ids("dell"), await ids("joe"));
	for (const seat of ["joe", "dell"] as const) {
		for (const deal of Object.values(deals)) {
			const page = await read(seat, `deals/${deal}`);
			assert.match(page, /Harbor Dental|Pinecrest Clinic/);
			assertPrivate(seat, page, `deal ${deal}`);
		}
		// Each email is filed to the other partner's deal, so these are the real filed pairs.
		const own = await read(
			seat,
			`deals/${deals[other[seat]]}/emails/${emails[seat]}`,
		);
		assert.ok(own.includes(secret[seat]), `${seat} own mail body missing`);
		const foreign = await read(
			seat,
			`deals/${deals[seat]}/emails/${emails[other[seat]]}`,
		);
		assert.deepEqual(JSON.parse(foreign), { thread: [] });
		assertPrivate(seat, foreign, "other seat's filed email");
	}
});

test("both seats see the same released client copy", async () => {
	const copies = await Promise.all(
		(["joe", "dell"] as const).map((seat) =>
			json(seat, `deals/${deals.joe}/playbook-snapshots`),
		),
	);
	assert.deepEqual(copies[0], {
		snapshots: [
			{
				snapshot_id: snapshot,
				released_at: "2026-12-01T14:00:00.000Z",
				released_by: "dell",
			},
		],
	});
	assert.deepEqual(copies[1], copies[0]);
	assert.deepEqual(
		await json("dell", `deals/${deals.dell}/playbook-snapshots`),
		{
			snapshots: [],
		},
	);
});

test("search, clients and vendors match across seats and hold no private mail", async () => {
	for (const path of [
		"find?query=Pinecrest",
		"find?query=Harbor",
		"clients",
		"vendors",
	]) {
		const [joe, dell] = [await read("joe", path), await read("dell", path)];
		assert.deepEqual(shared(joe), shared(dell), path);
		assertPrivate("joe", joe, path);
		assertPrivate("dell", dell, path);
	}
	assert.match(
		await read("joe", "find?query=Pinecrest"),
		/Pinecrest Clinic, Mobile/,
	);
	assert.match(await read("joe", "clients"), /Harbor Dental/);
	assert.match(await read("dell", "vendors"), /Oakridge Surveyors/);
});

test("each seat's Home shows only its own steps, marks and drafts", async () => {
	const dashboard = "home/inbox?view=dashboard&contract=home-inbox.v6";
	for (const seat of ["joe", "dell"] as const) {
		const home = await read(seat, dashboard);
		assert.ok(home.includes(steps[seat]), `${seat} sees own step`);
		assert.ok(home.includes(snoozeUntil), `${seat} sees own snooze`);
		assert.ok(
			home.includes(`reply_draft:${drafts[seat]}`),
			`${seat} sees own draft`,
		);
		assert.ok(!home.includes(steps[other[seat]]), `${seat} sees other step`);
		assertPrivate(seat, home, "Home");
		await read(seat, `home/cards/reply_draft:${drafts[other[seat]]}`, 404);
	}
});

test("Joe covering Dell sees Dell's ordinary steps and nothing private", async () => {
	type Covered = {
		cover: { user_id: string; name: string };
		reminders: { items: { covers: { action_id: string }[] }[] };
		inbox: { count: number };
		waiting: { count: number };
	};
	const text = await read(
		"joe",
		"home/inbox?view=dashboard&contract=home-inbox.v6&cover=other",
	);
	const covered: Covered = JSON.parse(text);
	assert.deepEqual(covered.cover, {
		user_id: partners.dell,
		name: "Example Dell",
	});
	assert.deepEqual(
		covered.reminders.items
			.flatMap((card) => card.covers.map((copy) => copy.action_id))
			.sort(),
		[steps.dell],
	);
	assert.equal(covered.inbox.count, 0);
	assert.equal(covered.waiting.count, 0);
	for (const value of [
		secret.dell,
		drafts.dell,
		emails.dell,
		dellCallStep,
		snoozeUntil,
	])
		assert.ok(!text.includes(value), `cover leaks ${value}`);
	await read("joe", `home/cards/next_action:${dellCallStep}?cover=other`, 404);
	await read("joe", `home/cards/next_action:${steps.dell}?cover=other`);
});

test("neither seat can read or change the other's reply draft or Home mark", async () => {
	for (const seat of ["joe", "dell"] as const) {
		const foreign = drafts[other[seat]];
		assertPrivate(
			seat,
			await read(seat, `reply-drafts/${foreign}`, 403),
			"foreign draft",
		);
		const [status] = await save(
			{ user: seat },
			`reply-drafts/${foreign}/dismissal`,
			{
				idempotency_key: randomUUID(),
				version: 1,
				reason: "Replied from Outlook",
			},
		);
		assert.equal(status, 403);
		const [marked, refusal] = await save({ user: seat }, "home/marks", {
			idempotency_key: randomUUID(),
			item_id: `reply_draft:${foreign}`,
			base_version: "1:0:inbox",
			action: "snooze",
			until: `${snoozeUntil}T00:00:00Z`,
		});
		assert.equal(marked, 404, JSON.stringify(refusal));
	}
	const { rows } = await db.query(
		"select owner_user_id, status from reply_draft where id = any($1) order by owner_user_id",
		[Object.values(drafts)],
	);
	assert.deepEqual(
		rows.map((row) => row.status),
		["pending", "pending"],
	);
});

test("Doc chats and action preferences stay with their own seat", async () => {
	type Preferences = { preferences: { action_kind: string; choice: string }[] };
	const choice = async (seat: Seat) => {
		const response = await docRouter(seat)("/action-preferences");
		assert.equal(response.status, 200);
		const { preferences } = await response.json<Preferences>();
		return preferences.find((entry) => entry.action_kind === "filing")?.choice;
	};
	const saved = await docRouter("joe")("/action-preferences", {
		method: "POST",
		body: JSON.stringify({ action_kind: "filing", choice: "always_ask" }),
	});
	assert.equal(saved.status, 200, await saved.clone().text());
	assert.equal(await choice("joe"), "always_ask");
	assert.equal(await choice("dell"), "current_rules");
	for (const seat of ["joe", "dell"] as const) {
		const doc = docRouter(seat);
		const own = await doc(`/conversations/${chats[seat]}`);
		assert.equal(own.status, 200);
		assert.match(await own.text(), new RegExp(secret[seat]));
		const foreign = await doc(`/conversations/${chats[other[seat]]}`);
		assert.equal(foreign.status, 404);
		assertPrivate(seat, await foreign.text(), "Doc chat");
		assertPrivate(seat, await (await doc("/conversations")).text(), "Doc list");
	}
});

test("Territory Radar shares one feed while each seat keeps its own watch and dismiss choices", async () => {
	const choose = async (seat: Seat, item: string, state: string) => {
		const response = await request(
			{ user: seat },
			`territory-radar/items/${item}/state`,
			{ method: "POST", body: JSON.stringify({ state }) },
		);
		assert.equal(response.status, 200, await response.clone().text());
	};
	await choose("joe", radar.watched, "watching");
	await choose("dell", radar.dismissed, "dismissed");
	const feed = async (seat: Seat, state = "active") =>
		(await json<RadarFeed>(seat, `territory-radar?state=${state}`)).items
			.map((item) => [item.id, item.my_state])
			.sort();
	assert.deepEqual(await feed("joe"), [
		[radar.watched, "watching"],
		[radar.dismissed, null],
	]);
	assert.deepEqual(await feed("dell"), [[radar.watched, null]]);
	assert.deepEqual(await feed("dell", "dismissed"), [
		[radar.dismissed, "dismissed"],
	]);
	assert.deepEqual(await feed("joe", "dismissed"), []);
	assert.deepEqual(await feed("dell", "watching"), []);
});
