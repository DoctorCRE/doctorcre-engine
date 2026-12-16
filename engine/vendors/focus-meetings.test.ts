import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import {
	type Meeting,
	vendorFocusChoice,
	vendorFocusTarget,
} from "../../shared/vendor-focus.ts";
import { focusMeetingSlot } from "../calendar/scheduling.ts";
import type { DB } from "../next-database.d.ts";
import { doorTest } from "../test-door.ts";
import {
	focusVendorContacts,
	readFocusMeetings,
	resolveFocusMeeting,
} from "./focus-meetings.ts";
import { pageAfter, readVendorMeetings } from "./meetings.ts";

const id = (n: number) =>
	`20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1);
const peer = id(2);
const now = new Date("2026-12-15T14:00:00Z");
const slot = (start: string, meal: "coffee" | "lunch") => ({
	start: new Date(start).toISOString(),
	end: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
	meal,
});
const event = (start: string, end: string, extra: object = {}) => ({
	start,
	end,
	title: "Example private title",
	...extra,
});
const snapshot = (clock: Date, items: object[] = [], extra: object = {}) => ({
	schema: "carr-calendar-agenda.v1",
	observed_at: new Date(clock.getTime() - 60_000).toISOString(),
	window_start: new Date(clock.getTime() - 12 * 3_600_000).toISOString(),
	window_end: new Date(clock.getTime() + 14 * 86_400_000).toISOString(),
	items,
	warnings: [],
	...extra,
});

test("focus finds the earliest fully covered Central coffee or lunch without moving the directory window", () => {
	const coffee = event("2026-12-16T14:30:00Z", "2026-12-16T16:30:00Z");
	assert.deepEqual(
		focusMeetingSlot(snapshot(now, [coffee]), now, []),
		slot("2026-12-16T17:30:00Z", "lunch"),
	);
	assert.deepEqual(
		focusMeetingSlot(snapshot(now, [coffee]), now, ["2026-12-16"]),
		slot("2026-12-17T14:30:00Z", "coffee"),
	);
	const allDay = event("2026-12-16T06:00:00Z", "2026-12-17T06:00:00Z", {
		all_day: true,
	});
	assert.deepEqual(
		focusMeetingSlot(snapshot(now, [allDay]), now, []),
		slot("2026-12-17T14:30:00Z", "coffee"),
	);
	assert.deepEqual(
		focusMeetingSlot(
			snapshot(now, [
				event("2026-12-16T14:00:00Z", "2026-12-16T14:30:00Z"),
				event("2026-12-16T15:00:00Z", "2026-12-16T16:30:00Z"),
			]),
			now,
			[],
		),
		slot("2026-12-16T14:30:00Z", "coffee"),
	);
	assert.equal(
		focusMeetingSlot(snapshot(now, [allDay]), now, ["2026-12-17"]),
		null,
	);
	assert.equal(
		focusMeetingSlot(snapshot(now, [], { window_end: undefined }), now, []),
		null,
	);
	assert.equal(
		focusMeetingSlot(
			snapshot(now, [], { window_end: "2026-12-16T14:59:59Z" }),
			now,
			[],
		),
		null,
	);
	assert.equal(
		focusMeetingSlot(
			snapshot(now, [], { observed_at: "2026-12-14T14:00:00Z" }),
			now,
			[],
		),
		null,
	);
	assert.equal(
		focusMeetingSlot(
			snapshot(now, [], { warnings: [{ code: "trimmed" }] }),
			now,
			[],
		),
		null,
	);
});

test("manual Friday, Central midnight, DST and an exact half-hour boundary use the right dates", () => {
	for (const [instant, start] of [
		["2026-12-18T14:00:00Z", "2026-12-23T14:30:00Z"],
		["2026-12-17T05:59:00Z", "2026-12-17T14:30:00Z"],
		["2026-12-17T06:00:00Z", "2026-12-17T14:30:00Z"],
		["2026-03-06T14:00:00Z", "2026-03-11T13:30:00Z"],
		["2026-12-16T14:30:00Z", "2026-12-16T15:00:00Z"],
	] as const) {
		const clock = new Date(instant);
		assert.deepEqual(
			focusMeetingSlot(snapshot(clock), clock, []),
			slot(start, "coffee"),
		);
	}
});

async function scenario(t: TestContext) {
	const door = doorTest();
	await door.setup();
	const statements: string[] = [];
	const db = new Kysely<DB>({
		log: (entry) => {
			if (entry.level === "query") statements.push(entry.query.sql);
		},
		dialect: new PostgresDialect({
			pool: new pg.Pool({ connectionString: door.readerUrl }),
		}),
	});
	t.after(async () => {
		await db.destroy();
		await door.cleanup();
	});
	const read = <T>(work: (tx: Transaction<DB>) => Promise<T>, actor = owner) =>
		db
			.transaction()
			.setAccessMode("read only")
			.execute(async (tx) => {
				await sql`set local search_path = next_partner, next, pg_temp`.execute(
					tx,
				);
				await sql`select set_config('engine.user_id', ${actor}, true)`.execute(
					tx,
				);
				return work(tx);
			});
	const seed = async (query: string, actor = owner, params?: unknown[]) => {
		await door.db.query("begin");
		try {
			await door.db.query("select set_config('engine.user_id', $1, true)", [
				actor,
			]);
			await door.db.query(query, params);
			await door.db.query("commit");
		} catch (error) {
			await door.db.query("rollback");
			throw error;
		}
	};
	await seed(`
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example One'), ('${peer}', 'person', 'Example Two');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${peer}', 'dell', true);
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing
	`);
	const agenda = async (actor: string, value: ReturnType<typeof snapshot>) => {
		await seed(
			`insert into calendar_agenda (user_id, observed_at, snapshot)
			values ($1, $2, $3) on conflict (user_id) do update
			set observed_at = excluded.observed_at, snapshot = excluded.snapshot`,
			actor,
			[actor, value.observed_at, value],
		);
	};
	const list = (after?: string) =>
		read((tx) => readFocusMeetings(tx, owner, now, after ? { after } : {}));
	const draft = (target: Meeting) =>
		read((tx) => resolveFocusMeeting(tx, owner, now, target));
	return { seed, read, agenda, list, draft, statements };
}

function vendor(
	n: number,
	{
		level = "3",
		target = false,
		created = "2026-07-01",
		disposition,
		ownedBy = owner,
	}: {
		level?: string;
		target?: boolean;
		created?: string;
		disposition?: "parked" | "avoid";
		ownedBy?: string;
	} = {},
) {
	return `
		insert into party (id, kind, name) values
			('${id(n)}', 'company', 'Example Firm ${n}'), ('${id(n + 1)}', 'person', 'Pat Example ${n}');
		insert into party_role (party_id, role, owner_user_id, created_at, relationship_level, is_target, disposition, disposition_reason, offers)
			values ('${id(n)}', 'vendor', '${ownedBy}', '${created}', ${level}, ${target},
			${disposition ? `'${disposition}', 'Example ruling'` : "null, null"}, 'Private offer');
		insert into party_company (person_id, company_id) values ('${id(n + 1)}', '${id(n)}');
		insert into party_email (id, party_id, address, label, is_primary)
			values ('${id(n + 2)}', '${id(n + 1)}', 'pat${n}@example.test', 'work', true);
	`;
}

function recorded(
	n: number,
	party: number,
	kind: "meeting" | "call",
	at: string,
) {
	return `
		insert into activity (id, kind, happened_at, summary) values ('${id(n)}', '${kind}', '${at}', 'Private recorded summary');
		insert into activity_about (activity_id, party_id) values ('${id(n)}', '${id(party)}');
	`;
}

function personalContact(firm: number) {
	const person = id(firm - 1);
	return `
		insert into party (id, kind, name) values ('${person}', 'person', 'Alex Example');
		insert into party_company (person_id, company_id) values ('${person}', '${id(firm)}');
		insert into party_email (party_id, address, label) values ('${person}', 'alex@example.test', 'personal');
	`;
}

test("an owner invitation to one contact makes the firm no longer due through a coworker", async (t) => {
	const { seed, agenda, list } = await scenario(t);
	await seed(vendor(510) + personalContact(510));
	await agenda(owner, snapshot(now));
	const first = await list();
	assert.ok("items" in first);
	assert.equal(first.items[0]?.target.contact_id, id(511));
	await seed(
		`insert into activity (id, kind, happened_at) values ('${id(515)}', 'email', '2026-12-14T16:00:00Z');
		insert into activity_about (activity_id, party_id) values ('${id(515)}', '${id(511)}');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(515)}', '<invite@example.test>', 'host@example.test', 'Example invitation', 'Example body');
		insert into email_mailbox (activity_id, user_id) values ('${id(515)}', '${owner}');
		insert into email_recipient (activity_id, position, address, kind) values
			('${id(515)}', 0, 'pat510@example.test', 'to');`,
		peer,
	);
	assert.deepEqual(await list(), { items: [], next: null });
});

test("an owner meeting with a coworker invalidates the preferred contact's draft", async (t) => {
	const { seed, agenda, list, draft } = await scenario(t);
	await seed(vendor(510) + personalContact(510));
	await seed(
		`insert into do_not_contact (party_id, reason) values ('${id(509)}', 'Example hold')`,
	);
	await agenda(owner, snapshot(now));
	const first = await list();
	assert.ok("items" in first);
	const [row] = first.items;
	assert.equal(row?.target.contact_id, id(511));
	assert.equal((await draft(row.target)).state, "ready");
	await seed(recorded(515, 509, "meeting", "2026-12-14T16:00:00Z"));
	assert.deepEqual(await draft(row.target), { state: "changed" });
});

test("peer meetings keep the primary work recipient and show the latest firm collision", async (t) => {
	const { seed, agenda, list, draft } = await scenario(t);
	await seed(vendor(510) + personalContact(510));
	await seed(recorded(515, 511, "meeting", "2026-12-14T16:00:00Z"), peer);
	await agenda(owner, snapshot(now));
	await agenda(peer, snapshot(now));
	const first = await list();
	assert.ok("items" in first);
	const [row] = first.items;
	assert.equal(row?.target.contact_id, id(511));
	assert.deepEqual(row.other, { kind: "met", day: "2026-12-14" });
	await seed(recorded(516, 509, "meeting", "2026-12-15T13:00:00Z"), peer);
	assert.deepEqual(await draft(row.target), { state: "changed" });
	const next = await list();
	assert.ok("items" in next);
	const [updated] = next.items;
	assert.equal(updated?.target.contact_id, id(511));
	assert.deepEqual(updated.other, { kind: "met", day: "2026-12-15" });
});

test("a coworker on an active deal gives the firm priority and keeps the primary work recipient", async (t) => {
	const { seed, agenda, list } = await scenario(t);
	await seed(vendor(510, { level: "1" }) + personalContact(510) + vendor(520));
	await seed(`
		insert into deal (id, name, owner_user_id) values ('${id(515)}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${id(515)}', '${id(509)}', 'vendor');
	`);
	await agenda(owner, snapshot(now));
	const result = await list();
	assert.ok("items" in result);
	assert.deepEqual(
		result.items.map((row) => [row.target.contact_id, row.why.reason]),
		[
			[id(511), "opportunity"],
			[id(521), "due"],
		],
	);
});

test("focus ranks complete eligible firms before paging and preserves directory rank", async (t) => {
	const { seed, agenda, list, read } = await scenario(t);
	await seed(
		[
			vendor(270, { level: "null" }),
			vendor(150, { target: true, level: "1" }),
			vendor(190, { target: true, level: "0" }),
			vendor(110, { target: true, created: "2026-11-05", level: "2" }),
			vendor(130, { target: true }),
			vendor(210, { disposition: "parked" }),
			vendor(230),
			vendor(250, { target: true }),
			vendor(310, { created: "2026-06-01" }),
			vendor(290, { ownedBy: peer, target: true }),
			vendor(330),
			vendor(350),
			vendor(370, { target: true, created: "2026-11-05" }),
			vendor(390, { level: "2", created: "2026-06-01" }),
		].join("\n"),
	);
	await seed(`
		insert into party (id, kind, name) values ('${id(119)}', 'person', 'Alex Example');
		insert into party_company (person_id, company_id) values ('${id(119)}', '${id(110)}');
		insert into party_role (party_id, role, owner_user_id, created_at) values
			('${id(119)}', 'vendor', '${owner}', '2026-06-01');
		insert into party_email (party_id, address, label, is_primary) values
			('${id(119)}', 'alex@example.test', 'work', false),
			('${id(119)}', 'personal@example.test', 'personal', true),
			('${id(211)}', 'pat230@example.test', 'work', false);
		insert into do_not_contact (party_id, reason) values ('${id(211)}', 'Example hold');
		insert into next_step (party_id, what, hold_until) values ('${id(331)}', 'Example held step', '2026-12-31');
		insert into deal (id, name, owner_user_id) values ('${id(700)}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${id(700)}', '${id(391)}', 'vendor');
		insert into calendar_occurrence (user_id, key, revision, status, starts_at, ends_at, observed_at) values
			('${owner}', 'aaaaaaaaaaaaaaaa', 2, 'cancelled', '2026-12-17 19:00Z', '2026-12-17 20:00Z', '2026-12-15 13:59Z'),
			('${owner}', 'bbbbbbbbbbbbbbbb', 2, 'moved', '2026-12-18 19:00Z', '2026-12-18 20:00Z', '2026-12-15 13:59Z');
		${recorded(701, 370, "meeting", "2026-11-10T16:00:00Z")}
	`);
	const visit = (n: number, key?: string) =>
		event("2026-12-17T19:00:00Z", "2026-12-17T20:00:00Z", {
			key,
			attendees: [{ email: `pat${n}@example.test` }],
		});
	await agenda(
		owner,
		snapshot(now, [
			visit(250),
			visit(310, "aaaaaaaaaaaaaaaa"),
			visit(350, "bbbbbbbbbbbbbbbb"),
			event("2026-12-17T20:00:00Z", "2026-12-17T21:00:00Z", {
				title: "Example Firm 150",
			}),
		]),
	);
	await agenda(peer, snapshot(now, [visit(130)]));
	await seed(recorded(702, 190, "meeting", "2026-11-16T16:00:00Z"), peer);

	const first = await list();
	assert.ok("items" in first && first.next);
	assert.deepEqual(
		first.items.map((m) => m.target.vendor_id),
		[id(110), id(150), id(390)],
	);
	const [best] = first.items;
	assert.ok(best);
	assert.equal(best.target.contact_id, id(111));
	assert.equal(best.why.last_contact, null);
	const next = await list(first.next);
	assert.ok("items" in next && next.next);
	assert.deepEqual(
		next.items.map((m) => m.target.vendor_id),
		[id(310), id(350), id(270)],
	);
	const last = await list(next.next);
	assert.ok("items" in last);
	assert.deepEqual(
		last.items.map((m) => [m.target.vendor_id, m.other]),
		[
			[id(190), { kind: "met", day: "2026-11-16" }],
			[id(130), { kind: "upcoming", day: "2026-12-17" }],
		],
	);
	assert.equal(last.next, null);

	const beginning = pageAfter(undefined, "research", "");
	assert.ok(beginning);
	const normal = await read((tx) =>
		readVendorMeetings(tx, owner, {
			view: "research",
			limit: 2,
			q: "",
			after: beginning,
		}),
	);
	assert.ok(normal?.has_more);
	assert.ok(!normal.items.some((item) => item.vendor_id === id(390)));

	const q = "Directory Rank";
	await seed(
		[
			vendor(810, { created: "2020-02-01", target: true, ownedBy: peer }),
			vendor(830, { created: "2020-02-01", ownedBy: peer }),
			vendor(850, { created: "2020-02-01", target: true, ownedBy: peer }),
			`update party set name = 'Directory Rank ' || name where id in ('${id(810)}', '${id(830)}', '${id(850)}');
		insert into next_step (party_id, what) values ('${id(850)}', 'Example open step');`,
		].join("\n"),
	);
	const after = pageAfter(undefined, "research", q);
	assert.ok(after);
	const directory = await read((tx) =>
		readVendorMeetings(tx, owner, { view: "research", limit: 2, q, after }),
	);
	assert.ok(directory?.has_more);
	assert.deepEqual(
		directory.items.map((m) => m.vendor_id),
		[id(850), id(810)],
	);
});

test("a solo draft uses the owner's Agenda and freshly resolves the exact reviewed source", async (t) => {
	const { seed, agenda, list, draft } = await scenario(t);
	await seed(vendor(510, { target: true }));
	await agenda(
		owner,
		snapshot(now, [event("2026-12-16T14:30:00Z", "2026-12-16T16:30:00Z")]),
	);
	await agenda(
		peer,
		snapshot(now, [
			event("2026-12-16T06:00:00Z", "2026-12-18T06:00:00Z", { all_day: true }),
			event("2026-12-15T11:00:00Z", "2026-12-15T12:00:00Z", {
				attendees: [{ email: "pat510@example.test" }],
			}),
		]),
	);
	const first = await list();
	assert.ok("items" in first && first.items.length === 1);
	const [row] = first.items;
	assert.ok(row);
	assert.equal(row.other, null);
	assert.deepEqual(row.slot, slot("2026-12-16T17:30:00Z", "lunch"));
	const proposal = await draft(row.target);
	assert.equal(proposal.state, "ready");
	assert.deepEqual(proposal.draft.to, [
		{
			contact_id: id(511),
			name: "Pat Example 510",
			email: "pat510@example.test",
		},
	]);
	assert.match(proposal.draft.body, /Hi Pat,.*I’d.*lunch/s);
	assert.doesNotMatch(
		proposal.draft.body,
		/Example Two|Private|\bwe\b|planning visits/i,
	);

	await seed(
		`update party_email set address = 'new-address@example.test' where id = '${id(512)}'`,
	);
	assert.deepEqual(await draft(row.target), { state: "changed" });
	const changed = await list();
	assert.ok("items" in changed);
	await seed(
		`insert into do_not_contact (party_id, reason) values ('${id(511)}', 'Example hold')`,
	);
	const [newRow] = changed.items;
	assert.ok(newRow);
	assert.deepEqual(await draft(newRow.target), { state: "changed" });
});

test("stale peer gives a quiet cue and missing slot coverage gives a question", async (t) => {
	const { seed, agenda, list, draft, read } = await scenario(t);
	await seed(vendor(510));
	assert.deepEqual(await list(), { unavailable: true });
	await agenda(owner, snapshot(now, [], { window_end: undefined }));
	await agenda(
		peer,
		snapshot(now, [], { observed_at: "2026-12-14T14:00:00Z" }),
	);
	const result = await list();
	assert.ok("items" in result && result.items.length === 1);
	const [row] = result.items;
	assert.ok(row);
	assert.deepEqual(row.other, { kind: "unavailable" });
	assert.equal(row.slot, null);
	const proposal = await draft(row.target);
	assert.equal(proposal.state, "ready");
	assert.match(
		proposal.draft.body,
		/Would Wednesday or Thursday work for coffee or lunch\?/,
	);
	const stale = new Date("2026-12-16T14:00:00Z");
	assert.deepEqual(await read((tx) => readFocusMeetings(tx, owner, stale)), {
		unavailable: true,
	});
	assert.deepEqual(
		await read((tx) => readFocusMeetings(tx, owner, now), peer),
		{ unavailable: true },
	);
});

test("a joint visit recorded in the other agenda excludes the vendor", async (t) => {
	const { seed, agenda, list } = await scenario(t);
	await seed(vendor(810));
	await seed(`insert into party_email (party_id, address, label)
		values ('${owner}', 'host@example.test', 'work')`);
	await agenda(owner, snapshot(now));
	await agenda(
		peer,
		snapshot(now, [
			event("2026-12-17T19:00:00Z", "2026-12-17T20:00:00Z", {
				attendees: [
					{ email: "host@example.test" },
					{ email: "pat810@example.test" },
				],
			}),
		]),
	);
	assert.deepEqual(await list(), { items: [], next: null });
});

test("a planned tour only blocks its owner's day and a reviewed time can change", async (t) => {
	const { seed, agenda, list, draft } = await scenario(t);
	await seed(vendor(710));
	await seed(`
		insert into deal (id, name, owner_user_id) values
			('${id(720)}', 'Example Owner Deal', '${owner}'), ('${id(721)}', 'Example Peer Deal', '${peer}');
		insert into property (id, address) values ('${id(722)}', '1 Example Lane');
		insert into tour_plan (id, deal_id, planned_on) values ('${id(723)}', '${id(721)}', '2026-12-16');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${id(723)}', '${id(722)}', 1);
	`);
	await agenda(owner, snapshot(now));
	const first = await list();
	assert.ok("items" in first);
	const [row] = first.items;
	assert.ok(row);
	assert.deepEqual(row.slot, slot("2026-12-16T14:30:00Z", "coffee"));
	await seed(`
		insert into tour_plan (id, deal_id, planned_on) values ('${id(724)}', '${id(720)}', '2026-12-16');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${id(724)}', '${id(722)}', 1);
	`);
	assert.deepEqual(await draft(row.target), { state: "changed" });
	const next = await list();
	assert.ok("items" in next);
	assert.deepEqual(next.items[0]?.slot, slot("2026-12-17T14:30:00Z", "coffee"));
});

test("endpoint selection keeps verified active service coverage and the read stays set based", async (t) => {
	const { seed, agenda, list, read, statements } = await scenario(t);
	await seed(vendor(610));
	await seed(recorded(630, 610, "call", "2026-12-14T16:00:00Z"), peer);
	await seed(recorded(631, 610, "call", "2026-12-16T16:00:00Z"));
	await agenda(owner, snapshot(now));
	await agenda(peer, snapshot(now));
	const first = await list();
	assert.ok("items" in first && first.items.length === 1);
	const [original] = first.items;
	assert.ok(original);
	assert.deepEqual(original.why.last_contact, {
		kind: "call",
		on: "2026-12-14",
	});
	const smallCount = statements.length;
	await seed(
		Array.from({ length: 9 }, (_, i) => vendor(1000 + i * 10)).join("\n"),
	);
	statements.length = 0;
	const full = await list();
	assert.ok("items" in full && full.items.length === 3 && full.next);
	assert.equal(statements.length, smallCount);
	const later = await read((tx) =>
		readFocusMeetings(tx, owner, new Date("2026-12-15T14:30:00Z")),
	);
	assert.ok("items" in later);
	assert.deepEqual(
		later.items.find((row) => row.target.vendor_id === id(610))?.target,
		original.target,
	);
	const excluded = await read((tx) =>
		readFocusMeetings(tx, owner, now, { excludedVendorIds: [id(610)] }),
	);
	assert.ok("items" in excluded);
	assert.ok(excluded.items.every((row) => row.target.vendor_id !== id(610)));

	await seed(`
		insert into party (id, kind, name) values ('${id(615)}', 'person', 'Held Coworker');
		insert into party_company (person_id, company_id) values ('${id(615)}', '${id(610)}');
		insert into do_not_contact (party_id, reason) values ('${id(615)}', 'Example hold');
		insert into role (slug, label, category_of) values ('example-trades', 'Example Trade', 'vendor'),
			('example-plans', 'Example Plans', 'vendor');
		insert into party_role (party_id, role) values ('${id(610)}', 'example-trades'), ('${id(610)}', 'example-plans');
		insert into territory (id, name) values
			('${id(620)}', 'Lantern Territory'), ('${id(622)}', 'Future Territory');
		insert into party_territory (party_id, territory_id, started_on) values
			('${id(610)}', '${id(620)}', '2026-10-01'), ('${id(610)}', '${id(622)}', '2026-12-16');
		update party_email set label = 'personal' where id = '${id(612)}';
		insert into party_email (party_id, address, label) values
			('${id(611)}', 'work@example.test', 'work'), ('${id(611)}', 'no-reply@example.test', 'work');
	`);
	const providers = await read((tx) =>
		focusVendorContacts(owner, now).execute(tx),
	);
	const firm = providers.rows.find((row) => row.vendor_id === id(610));
	assert.ok(firm);
	assert.equal(firm.address, "work@example.test");
	assert.deepEqual(firm.services, ["example-plans", "example-trades"]);
	assert.deepEqual(firm.coverage_names, ["Lantern Territory"]);
	assert.deepEqual(
		firm.territories.map((territory) => territory.territory_id),
		[id(620)],
	);
});

test("focus source references reject extra keys, invalid IDs and unversioned targets", () => {
	const source = {
		kind: "vendor_meeting",
		vendor_id: id(100),
		contact_id: id(101),
		version: "a".repeat(64),
	};
	assert.ok(vendorFocusTarget.safeParse(source).success);
	assert.ok(!vendorFocusTarget.safeParse({ ...source, rank: 1 }).success);
	assert.ok(
		!vendorFocusTarget.safeParse({ ...source, contact_id: "Pat" }).success,
	);
	assert.ok(!vendorFocusTarget.safeParse({ ...source, version: "" }).success);
	const choice = {
		day: "2026-12-15",
		idempotency_key: id(200),
		action: "invited",
		target: source,
	};
	assert.ok(vendorFocusChoice.safeParse(choice).success);
	assert.ok(
		!vendorFocusChoice.safeParse({ ...choice, action: "exit" }).success,
	);
	assert.ok(
		!vendorFocusChoice.safeParse({ ...choice, action: "followed_up" }).success,
	);
	assert.ok(
		!vendorFocusChoice.safeParse({ ...choice, day: "2026-02-30" }).success,
	);
});
