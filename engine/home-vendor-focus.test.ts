import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { z } from "zod";
import {
	type Choice,
	type Intro,
	type Meeting,
	type VendorFocusRead,
	vendorFocusChoice,
	vendorFocusTarget,
} from "../shared/vendor-focus.ts";
import { docRoutes } from "./doc.ts";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import { claimDocLink, completeDocLink } from "./doc-link-routes.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { homeVendorFocus, readVendorFocus } from "./home-vendor-focus.ts";
import type { DB } from "./next-database.d.ts";
import { doorTest } from "./test-door.ts";

const id = (n: number) =>
	`60000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1);
const peer = id(2);
const outsider = id(3);
const day = "2026-12-15";
const now = new Date(`${day}T14:00:00Z`);
const path = "home/vendor-focus";
const door = doorTest();
const joe = { user: "joe" };
const dell = { user: "dell" };
const pick = (action: "exit" | "wrap", on = day) => ({
	idempotency_key: randomUUID(),
	action,
	day: on,
});
const get = async (query = "entry=manual", actor = joe) => {
	const response = await door.request(actor, `${path}?${query}`, {});
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	return (await response.json()) as VendorFocusRead;
};
const save = (choice: Choice, actor = joe) => door.save(actor, path, choice);
const draft = (target: unknown) =>
	door.request(
		joe,
		`${path}/draft?${new URLSearchParams({ target: JSON.stringify(target) })}`,
		{},
	);

async function seed(query: string) {
	await door.db
		.query(
			`begin; select set_config('engine.user_id', '${owner}', true); ${query}; commit`,
		)
		.catch(async (error: unknown) => {
			await door.db.query("rollback");
			throw error;
		});
}

function vendors(count: number, offset = 0) {
	return Array.from({ length: count }, (_, i) => {
		const n = 10 + 3 * (i + offset);
		return `
			insert into party (id, kind, name) values
			('${id(n)}', 'company', 'Example Firm ${n}'), ('${id(n + 1)}', 'person', 'Example Contact ${n}');
			insert into party_company (person_id, company_id) values ('${id(n + 1)}', '${id(n)}');
			insert into party_email (party_id, address, label, is_primary)
				values ('${id(n + 1)}', 'example${n}@example.test', 'work', true);
			insert into party_role (party_id, role, owner_user_id, created_at, relationship_level)
				values ('${id(n)}', 'vendor', '${owner}', '2026-06-01T12:00Z', 2),
				('${id(n)}', '${(i + offset) % 2 === 0 ? "architect" : "contractor"}', null, '2026-06-01T12:00Z', null);
			insert into party_territory (party_id, territory_id) values ('${id(n)}', '${id(4)}');`;
	}).join("");
}

async function agenda() {
	const snapshot = JSON.stringify({
		schema: "carr-calendar-agenda.v1",
		observed_at: "2026-12-15T13:59:00Z",
		window_start: "2026-12-15T06:00:00Z",
		window_end: "2026-12-29T06:00:00Z",
		items: [],
		warnings: [],
	});
	await seed(`insert into calendar_agenda (user_id, observed_at, snapshot)
		values ('${owner}', '2026-12-15T13:59:00Z', '${snapshot}')`);
}

before(door.setup);
after(door.cleanup);
beforeEach(async (t) => {
	assert("mock" in t);
	t.mock.timers.enable({ apis: ["Date"], now });
	await door.db.query(`
		begin;
		truncate party, activity, change, save_receipt, territory restart identity cascade;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example One'), ('${peer}', 'person', 'Example Two'), ('${outsider}', 'person', 'Example Guest');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${peer}', 'dell', true), ('${outsider}', 'guest', false);
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into role (slug, label, category_of) values
			('architect', 'Architect', 'vendor'), ('contractor', 'Contractor', 'vendor') on conflict do nothing;
		commit;
	`);
	await seed(
		`insert into territory (id, name) values ('${id(4)}', 'Example Territory')`,
	);
});

test("automatic entry follows the half-open Central Tuesday window in winter and summer", async (t) => {
	for (const [date, opening] of [
		[day, 14],
		["2026-07-14", 13],
	] as const) {
		const start = Date.parse(`${date}T${opening}:00:00Z`);
		for (const [minutes, active] of [
			[-1, false],
			[0, true],
			[239, true],
			[240, false],
		] as const) {
			const clock = start + minutes * 60000;
			t.mock.timers.setTime(clock);
			const response = await get("entry=auto");
			assert.equal(response.active, active);
			assert.equal(response.day, date);
			assert.equal(response.now, new Date(clock).toISOString());
			if (!active)
				assert.deepEqual(Object.keys(response).sort(), [
					"active",
					"day",
					"disposition",
					"now",
				]);
		}
	}
	assert.equal(
		(await door.db.query("select from home_vendor_focus")).rowCount,
		0,
	);
});

test("exit and wrap are private and manual entry leaves the next Tuesday independent", async (t) => {
	assert.deepEqual(await save(pick("exit")), [200, { day, action: "exit" }]);
	assert.equal((await get("entry=auto")).active, false);
	assert.equal((await get("entry=auto", dell)).active, true);
	assert.equal((await get()).disposition, "exit");
	assert.equal((await get()).active, true);
	assert.equal((await save(pick("wrap")))[0], 200);
	assert.equal((await save(pick("exit")))[0], 200);
	assert.equal((await get()).disposition, "wrap");
	t.mock.timers.setTime(Date.parse("2026-12-16T15:00:00Z"));
	assert.equal((await get("entry=auto")).active, false);
	assert.equal((await get()).day, "2026-12-16");
	assert.equal((await save(pick("exit", "2026-12-16")))[0], 200);
	t.mock.timers.setTime(Date.parse("2026-12-22T14:00:00Z"));
	assert.equal((await get("entry=auto")).active, true);
	assert.equal((await get()).disposition, null);
});

test("receipts survive a dropped response and midnight and competing keys preserve wrap", async (t) => {
	const exit = pick("exit");
	const wrap = pick("wrap");
	const send = (choice: Choice) =>
		door.request(joe, path, {
			method: "POST",
			body: JSON.stringify(choice),
		});
	const outcomes = await Promise.all([send(exit), send(wrap), send(wrap)]);
	assert.ok(outcomes.every((r) => r.status === 200));
	assert.equal((await get()).disposition, "wrap");
	t.mock.timers.setTime(Date.parse("2026-12-16T06:01:00Z"));
	const replay = await send(wrap);
	assert.deepEqual(await replay.json(), {
		day,
		action: "wrap",
		replayed: true,
	});
	assert.equal(
		await (await send(wrap)).text(),
		JSON.stringify({ replayed: true, day, action: "wrap" }),
	);
	const [conflict, error] = await save({ ...wrap, action: "exit" });
	assert.equal(conflict, 409);
	assert.equal(error.error, "key_reuse");
	assert.equal((await save(pick("wrap")))[0], 409);
	assert.equal((await save(wrap, dell))[0], 409);
});

test("the focus door rejects Cover, read-only, jobs, nonpartners, missing CSRF and malformed inputs", async () => {
	for (const query of ["entry=auto&cover=", "entry=manual&cover=dell"])
		assert.equal((await door.request(joe, `${path}?${query}`, {})).status, 403);
	assert.equal(
		(await door.request({ user: "guest" }, `${path}?entry=manual`, {})).status,
		403,
	);
	assert.equal(
		(
			await door.request(joe, path, {
				method: "POST",
				body: JSON.stringify(pick("exit")),
				headers: { "x-carr-csrf": "different" },
			})
		).status,
		403,
	);
	for (const query of [
		"entry=bad",
		"entry=auto&entry=manual",
		"entry=manual&meetings_after=bad",
		"entry=manual&clock=now",
	])
		assert.equal((await door.request(joe, `${path}?${query}`, {})).status, 400);
	assert.equal(
		(await door.save(joe, path, { ...pick("exit"), owner })).at(0),
		400,
	);
	assert.equal((await draft({ kind: "vendor_meeting" })).status, 400);
	const app = new Hono<{
		Variables: {
			stamp: { user: string } | { job: string; for_user: string };
			partnerSession: { readOnly: boolean };
		};
	}>()
		.use("*", async (c, next) => {
			c.set(
				"stamp",
				c.req.query("read")
					? { user: "joe" }
					: { job: "old_system", for_user: "joe" },
			);
			c.set("partnerSession", { readOnly: !!c.req.query("read") });
			await next();
		})
		.route("/", homeVendorFocus);
	for (const query of ["entry=manual", "entry=manual&read=true"])
		assert.equal((await app.request(`/${path}?${query}`)).status, 403);
});

async function review() {
	const response = await get();
	assert(response.active && "items" in response.meetings);
	const [meeting] = response.meetings.items;
	assert(meeting);
	return meeting.target;
}

test("focus choices accept imported vendor, contact and peer IDs and keep client keys strict", () => {
	// PostgreSQL accepts imported IDs without RFC 4122 version and variant nibbles.
	const imported = "10000000-0000-0000-f000-000000000002";
	const version = "a".repeat(64);
	const meeting = (vendor_id: string, contact_id: string) => ({
		kind: "vendor_meeting",
		vendor_id,
		contact_id,
		version,
	});
	const intro = (peer: object) => ({
		...meeting(randomUUID(), randomUUID()),
		kind: "vendor_intro",
		peer,
	});
	const client = (id: string, contact_id: string) =>
		intro({
			kind: "client",
			id,
			contact_id,
			deal_id: randomUUID(),
			todo: "Example need",
		});
	const vendor = (id: string, contact_id: string) =>
		intro({ kind: "vendor", id, contact_id });
	const followedUp = (subject_id: string, party_id: string) => ({
		idempotency_key: randomUUID(),
		day: "2026-12-15",
		action: "followed_up",
		target: {
			kind: "quiet",
			subject_type: "vendor",
			subject_id,
			party_id,
			due_on: "2026-12-15",
			last_contact_on: null,
		},
	});
	const cases: [string, z.ZodType, (id: string) => unknown][] = [
		["vendor_id", vendorFocusTarget, (id) => meeting(id, randomUUID())],
		["contact_id", vendorFocusTarget, (id) => meeting(randomUUID(), id)],
		["client peer id", vendorFocusTarget, (id) => client(id, randomUUID())],
		[
			"client peer contact",
			vendorFocusTarget,
			(id) => client(randomUUID(), id),
		],
		["vendor peer id", vendorFocusTarget, (id) => vendor(id, randomUUID())],
		[
			"vendor peer contact",
			vendorFocusTarget,
			(id) => vendor(randomUUID(), id),
		],
		[
			"quiet subject_id",
			vendorFocusChoice,
			(id) => followedUp(id, randomUUID()),
		],
		["quiet party_id", vendorFocusChoice, (id) => followedUp(randomUUID(), id)],
	];
	for (const [field, schema, withId] of cases) {
		assert.ok(schema.safeParse(withId(imported)).success, field);
		assert.equal(schema.safeParse(withId("not-a-uuid")).success, false, field);
	}
	const exit = { day: "2026-12-15", action: "exit" };
	assert.ok(
		vendorFocusChoice.safeParse({ ...exit, idempotency_key: randomUUID() })
			.success,
	);
	assert.equal(
		vendorFocusChoice.safeParse({ ...exit, idempotency_key: imported }).success,
		false,
	);
});

test("Outlook touch invalidates draft and skip while the original invitation can still be reported", async () => {
	await seed(vendors(2));
	await agenda();
	const target = await review();
	assert.equal((await draft(target)).status, 200);
	await seed(`
		insert into activity (id, kind, happened_at) values ('${id(100)}', 'email', '2026-12-15T13:53Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(100)}', '<outbound@example.test>', 'one@example.test', 'Example outreach', 'Hello');
		insert into activity_about (activity_id, party_id) values ('${id(100)}', '${target.vendor_id}');
		insert into email_mailbox (activity_id, user_id) values ('${id(100)}', '${owner}');
	`);
	assert.equal((await draft(target)).status, 409);
	assert.equal(
		(await save({ ...pick("exit"), action: "skip", target }))[0],
		409,
	);
	const invited = { ...pick("exit"), action: "invited", target } as const;
	assert.equal(
		(await save({ ...invited, target: { ...target, contact_id: id(14) } }))[0],
		404,
	);
	assert.equal((await save(invited, dell))[0], 404);
	assert.equal((await save(invited))[0], 200);
	assert.equal((await save(invited))[1].replayed, true);
	assert.equal(
		(
			await save({ ...invited, target: { ...target, version: "a".repeat(64) } })
		)[0],
		409,
	);
	const response = await get();
	assert(response.active);
	assert.equal(response.progress.meetings, 1);
	assert.deepEqual(response.quiet_excluded, [target.vendor_id]);
});

test("a changed hold blocks draft and skip, and a newly recorded meeting blocks an invitation report", async () => {
	await seed(vendors(2));
	await agenda();
	const target = await review();
	await seed(
		`insert into do_not_contact (party_id, reason) values ('${target.contact_id}', 'Example hold')`,
	);
	assert.equal((await draft(target)).status, 409);
	assert.equal(
		(await save({ ...pick("exit"), action: "skip", target }))[0],
		409,
	);
	await seed(`
		delete from do_not_contact where party_id = '${target.contact_id}';
		insert into activity (id, kind, happened_at) values ('${id(100)}', 'meeting', '2026-12-15T13:53Z');
		insert into activity_about (activity_id, party_id) values ('${id(100)}', '${target.contact_id}');
	`);
	assert.equal(
		(await save({ ...pick("exit"), action: "invited", target }))[0],
		409,
	);
});

for (const bucket of ["meetings", "intros"] as const) {
	test(`real ${bucket} notes clear before pagination in a fixed number of statements`, async (t) => {
		const at = await noteFixtures(20);
		t.mock.timers.setTime(+at);
		const statements: string[] = [];
		const db = new Kysely<DB>({
			dialect: new PostgresDialect({
				pool: new pg.Pool({ connectionString: door.writerUrl }),
			}),
			log: (entry) => {
				if (entry.level === "query") statements.push(entry.query.sql);
			},
		});
		t.after(() => db.destroy());
		const read = (
			entry: "auto" | "manual",
			clock = at,
			meetings_after?: string,
		) =>
			db
				.transaction()
				.setAccessMode("read only")
				.execute(async (tx) => {
					await sql`set local role engine; set local search_path = next, pg_temp`.execute(
						tx,
					);
					await sql`select set_config('engine.user_id', ${owner}, true)`.execute(
						tx,
					);
					return readVendorFocus(tx, owner, clock, { entry, meetings_after });
				});
		const inactive = await read("auto", new Date("2026-12-15T13:59:00Z"));
		assert.equal(inactive.active, false);
		assert.ok(
			statements.every(
				(statement) => !/party_role|calendar_agenda|doc_turn/.test(statement),
			),
		);

		const cleared = new Set<string>();
		const counts: number[] = [];
		let page = await read("manual");
		for (let i = 0; i < 10; i++) {
			assert(page.active && "items" in page[bucket]);
			const [first] = page[bucket].items;
			assert(first);
			assert(!cleared.has(first.target.version));
			await acceptNote(
				leaveNote(first.target, "Keep this private preference."),
			);
			cleared.add(first.target.version);

			statements.length = 0;
			page = await read("manual");
			if (i === 0 || i === 9) counts.push(statements.length);
			assert(page.active && "items" in page.meetings && "items" in page.intros);
			assert.equal(page.meetings.items.length, 3);
			assert.equal(page.intros.items.length, 3);
			const visible =
				bucket === "meetings" ? page.meetings.items : page.intros.items;
			assert.ok(visible.every(({ target }) => !cleared.has(target.version)));
			assert.deepEqual(page.notifications, { meetings: [], intros: [] });
		}
		t.diagnostic(
			`${bucket}, 1 vs 10 real notes: ${counts.join(" vs ")} statements`,
		);
		assert.equal(counts[1], counts[0]);

		assert(page.active && "items" in page.meetings && page.meetings.next);
		const firstPage = page.meetings.items.map(({ target }) => target.version);
		const more = await read("manual", at, page.meetings.next);
		assert(more.active && "items" in more.meetings);
		assert.equal(more.meetings.items.length, 3);
		assert.ok(
			more.meetings.items.every(
				({ target }) =>
					!cleared.has(target.version) && !firstPage.includes(target.version),
			),
		);
	});
}

test("missing agenda leaves intro and progress available, and a reopen removes step credit", async () => {
	await seed(
		vendors(3) +
			`
		insert into next_step (id, what, owner_party_id, party_id, resolution, done_at)
			values ('${id(100)}', 'Example check-in', '${owner}', '${id(11)}', 'done', '2026-12-15T06:01Z'),
			('${id(101)}', 'Same firm', '${owner}', '${id(10)}', 'done', '2026-12-15T06:02Z'),
			('${id(102)}', 'Previous day', '${owner}', '${id(13)}', 'done', '2026-12-15T05:59Z'),
			('${id(103)}', 'Other owner', '${peer}', '${id(16)}', 'done', '2026-12-15T12:00Z');
	`,
	);
	const first = await get();
	assert(first.active);
	assert.deepEqual(first.meetings, { unavailable: true });
	assert("items" in first.intros);
	assert.equal(first.progress.follow_ups, 1);
	await seed(
		`update next_step set resolution = null, done_at = null where id in ('${id(100)}', '${id(101)}')`,
	);
	const reopened = await get();
	assert(reopened.active);
	assert.equal(reopened.progress.follow_ups, 0);
	await agenda();
	await door.db.query("revoke select on party_link from engine");
	try {
		const isolated = await get();
		assert(isolated.active && "items" in isolated.meetings);
		assert.deepEqual(isolated.intros, { unavailable: true });
		assert.equal(isolated.progress.follow_ups, 0);
	} finally {
		await door.db.query("grant select on party_link to engine");
	}
});

test("a quiet vendor note clears meeting suggestions and handoffs for the same firm", async () => {
	await seed(vendors(5));
	await agenda();
	await seed(`
		insert into party_role (party_id, role, owner_user_id, created_at, relationship_level)
			values ('${id(11)}', 'vendor', '${owner}', '2026-06-01T12:00Z', 2);
	`);
	const before = await get();
	assert(before.active && "items" in before.meetings);
	const meeting = before.meetings.items.find(
		({ target }) => target.vendor_id === id(10),
	);
	assert(meeting);
	assert.equal((await draft(meeting.target)).status, 200);
	const routes = docRoutes();
	const signedIn = new Hono<
		typeof routes extends Hono<infer Env> ? Env : never
	>()
		.use("*", async (c, next) => {
			c.set("partner", { slug: "joe", display: "Example Partner" });
			await next();
		})
		.route("/", routes);
	const note = await signedIn.request(
		"/home-notes",
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				action: "leave",
				question: "Please hold outreach to this firm.",
				target: {
					kind: "quiet",
					subject_type: "vendor",
					party_id: id(11),
					subject_id: id(11),
					due_on: "2026-08-30",
					last_contact_on: null,
				},
			}),
		},
		{ DATABASE_WRITER: { connectionString: door.writerUrl } },
	);
	assert.equal(note.status, 202, await note.text());
	const after = await get();
	assert(after.active && "items" in after.meetings);
	assert.deepEqual(
		[
			after.meetings.items.some(({ target }) => target.vendor_id === id(10)),
			after.meetings.items.length,
			(await draft(meeting.target)).status,
			(
				await save({ ...pick("exit"), action: "skip", target: meeting.target })
			)[0],
		],
		[false, 3, 409, 409],
	);
});

test("a represented secondary client on GET supports every intro handoff", async () => {
	await seed(vendors(3));
	await seed(`
		insert into role (slug, label, category_of) values ('lender', 'Lender', 'vendor');
		delete from party_role where role in ('architect', 'contractor');
		insert into party_role (party_id, role) values
			('${id(10)}', 'lender'), ('${id(13)}', 'lender'), ('${id(16)}', 'lender');
		insert into role (slug, label) values ('client', 'Client'), ('client_contact', 'Client contact');
		insert into how_found (slug, label) values ('example', 'Example');
		insert into party (id, kind, name, how_found) values
			('${id(100)}', 'person', 'Example Secondary Client', 'example'),
			('${id(103)}', 'company', 'Example Client Practice', 'example');
		insert into party_email (party_id, address, label) values ('${id(100)}', 'client@example.test', 'work');
		insert into party_role (party_id, role) values ('${id(100)}', 'client'), ('${id(103)}', 'client');
		insert into client (party_id, owner_user_id) values ('${id(100)}', '${owner}'), ('${id(103)}', '${owner}');
		insert into market (id, name) values ('${id(101)}', 'Example Market');
		insert into market_county (market_id, county_fips) values ('${id(101)}', '01001');
		insert into territory_piece (territory_id, market_id) values ('${id(4)}', '${id(101)}');
		insert into deal_kind (slug, label) values ('purchase', 'Purchase');
		insert into phase (slug, label) values ('Research', 'Research');
		insert into deal (id, name, kind, owner_user_id, market_id)
			values ('${id(102)}', 'Example Purchase', 'purchase', '${owner}', '${id(101)}');
		insert into deal_party (deal_id, party_id, role) values
			('${id(102)}', '${id(103)}', 'client'), ('${id(102)}', '${id(100)}', 'client_contact');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${id(102)}', 'Research', '2026-08-01');
	`);
	const listing = await get();
	assert(listing.active && "items" in listing.intros);
	const targets = listing.intros.items
		.map(({ target }) => target)
		.filter(({ peer }) => peer.kind === "client" && peer.id === id(100));
	assert.equal(targets.length, 3);
	const statuses: number[] = [];
	for (const [i, action] of (
		["skip", "not_fit", "introduced"] as const
	).entries()) {
		const target = targets[i];
		assert(target);
		statuses.push((await draft(target)).status);
		statuses.push((await save({ ...pick("exit"), action, target }))[0]);
	}
	assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200]);
});

test("intro choices serialize for a pair, reject reversed stale drafts, and stay excluded after a merge", async (t) => {
	await seed(vendors(4));
	const first = await get();
	assert(first.active && "items" in first.intros);
	const item = first.intros.items.find(
		({ target }) => target.vendor_id === id(10) && target.peer.id === id(13),
	);
	assert(item && item.target.peer.kind === "vendor");
	const { target } = item;
	const reversal: Intro = {
		...target,
		vendor_id: target.peer.id,
		contact_id: target.peer.contact_id,
		peer: {
			kind: "vendor",
			id: target.vendor_id,
			contact_id: target.contact_id,
		},
	};
	assert.equal((await draft(target)).status, 200);
	assert.equal((await draft(reversal)).status, 409);
	const intent = { ...pick("exit"), action: "introduced", target } as const;
	const saved = await Promise.all([
		save(intent),
		save(intent),
		save({ ...intent, idempotency_key: randomUUID(), target: reversal }),
		save({ ...intent, idempotency_key: randomUUID() }),
	]);
	const [firstSave, replay, reversed, competing] = saved.map(
		([status]) => status,
	);
	assert.equal(firstSave, replay);
	assert.equal(reversed, 409);
	assert.deepEqual([firstSave, competing].sort(), [200, 409]);
	assert.equal(
		(await save({ ...pick("exit"), action: "not_fit", target }))[0],
		409,
	);
	const another = first.intros.items.find(
		({ target }) => target.vendor_id === id(16) && target.peer.id === id(13),
	);
	assert(another);
	assert.equal(
		(
			await save({
				...pick("exit"),
				action: "introduced",
				target: another.target,
			})
		)[0],
		200,
	);
	const withTwo = await get();
	assert(withTwo.active);
	assert.equal(withTwo.progress.intros, 2);
	await seed(`select merge_party('${id(10)}', '${id(16)}')`);
	const merged = await get();
	assert(merged.active && "items" in merged.intros);
	assert.equal(merged.progress.intros, 1);
	const includesPair = merged.intros.items.some(
		({ target }) =>
			[target.vendor_id, target.peer.id].sort().join() ===
			[id(13), id(16)].join(),
	);
	assert.equal(includesPair, false);
	t.mock.timers.setTime(Date.parse("2026-12-16T14:00:00Z"));
	const next = await get();
	assert(next.active && "items" in next.intros);
	assert.equal(next.progress.intros, 0);
	assert(
		!next.intros.items.some(
			({ target }) =>
				[target.vendor_id, target.peer.id].sort().join() ===
				[id(13), id(16)].join(),
		),
	);
	const resurfaced = next.intros.items.find(
		({ target }) => target.vendor_id === id(16) && target.peer.id === id(19),
	);
	assert(resurfaced);
	assert.equal(
		(
			await save({
				...pick("exit", next.day),
				action: "not_fit",
				target: resurfaced.target,
			})
		)[0],
		200,
	);
	t.mock.timers.setTime(Date.parse("2026-12-22T14:00:00Z"));
	const nextTuesday = await get("entry=auto");
	assert(nextTuesday.active && "items" in nextTuesday.intros);
	assert.equal(nextTuesday.progress.intros, 0);
	assert(
		!nextTuesday.intros.items.some(
			({ target }) => target.vendor_id === id(16) && target.peer.id === id(19),
		),
	);
});

test("follow-ups count confirmed current vendor replies and explicit quiet reports once per provider", async () => {
	await seed(vendors(4));
	const reply = (n: number, firm: number, confirmed: boolean) => `
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${id(n)}', 'email', '2026-12-15T12:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${id(n)}', '<reply${n}@example.test>', 'example${firm}@example.test', 'Example request', 'Example evidence');
		insert into email_mailbox (activity_id, user_id) values ('${id(n)}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${id(n)}', '${id(firm + 1)}');
		insert into reply_draft (id, email_activity_id, owner_user_id, subject, body, evidence, proposed_by_job)
			values ('${id(n + 1)}', '${id(n)}', '${owner}', 'Example reply', 'Example response', 'Example evidence', 'old_system');
		set local engine.job = '';
		update reply_draft set status = 'approved', to_address = 'example${firm}@example.test', cc_address = 'copy@example.test'
			where id = '${id(n + 1)}';
		insert into reply_draft_release (draft_id, approved_revision, mailbox_user_id, manifest, manifest_sha256,
			claim_token, claim_expires_at, attempt_id, dispatched_at, binding_id, outcome, sent_item_id, confirmed_at)
			select id, revision, owner_user_id, jsonb_build_object('draft_id', id, 'approved_revision', revision,
				'mailbox_user_id', owner_user_id, 'source_activity_id', email_activity_id, 'subject', subject, 'body', body,
				'to', to_address, 'cc', cc_address, 'attachments', '[]'::jsonb), repeat('a', 64),
				gen_random_uuid(), now(), gen_random_uuid(), now(), 'example-binding-${n}',
				${confirmed ? `'confirmed_sent', 'example-item-${n}', '2026-12-15T13:40Z'` : "'pending', null, null"}
			from reply_draft where id = '${id(n + 1)}';
	`;
	await seed(
		reply(100, 10, true) +
			reply(102, 13, false) +
			`
		insert into next_step (id, what, owner_party_id, party_id, resolution, done_at)
			values ('${id(104)}', 'Example check-in', '${owner}', '${id(11)}', 'done', '2026-12-15T06:01Z');
	`,
	);
	const initial = await get();
	assert(initial.active);
	assert.equal(initial.progress.follow_ups, 1);
	const target = {
		kind: "quiet",
		subject_type: "vendor",
		party_id: id(16),
		subject_id: id(16),
		due_on: "2026-08-30",
		last_contact_on: null,
	} as const;
	assert.equal(
		(
			await save({
				...pick("exit"),
				action: "followed_up",
				target: { ...target, due_on: "2026-08-31" },
			})
		)[0],
		409,
	);
	const choice = { ...pick("exit"), action: "followed_up", target } as const;
	assert.equal((await save(choice))[0], 200);
	assert.equal((await save(choice))[1].replayed, true);
	const afterQuiet = await get();
	assert(afterQuiet.active);
	assert.equal(afterQuiet.progress.follow_ups, 2);
	assert.deepEqual(afterQuiet.quiet_excluded, [id(16)]);
	await seed(
		`update next_step set resolution = null, done_at = null where id = '${id(104)}'`,
	);
	const reopened = await get();
	assert(reopened.active);
	assert.equal(reopened.progress.follow_ups, 2);
	await seed(
		`insert into party_email (party_id, address, label) values ('${id(20)}', 'example10@example.test', 'work')`,
	);
	const ambiguous = await get();
	assert(ambiguous.active);
	assert.equal(ambiguous.progress.follow_ups, 1);
});

const noteIds = z.object({ conversation_id: z.uuid(), turn_id: z.uuid() });
const noteRoutes = docRoutes();
const signedInNotes = new Hono<
	typeof noteRoutes extends Hono<infer Env> ? Env : never
>()
	.use("*", async (c, next) => {
		c.set("partner", {
			slug: c.req.header("actor") ?? "joe",
			display: "Example Partner",
		});
		await next();
	})
	.route("/", noteRoutes);
const note = async (body: object, actor = joe) => {
	const response = await signedInNotes.request(
		"/home-notes",
		{
			method: "POST",
			headers: { actor: actor.user, "Content-Type": "application/json" },
			body: JSON.stringify({ idempotency_key: randomUUID(), ...body }),
		},
		{ DATABASE_WRITER: { connectionString: door.writerUrl } },
	);
	return [response.status, await response.json()] as const;
};

function leaveNote(target: Meeting | Intro, question: string) {
	return { action: "leave", target, question };
}

async function acceptNote(body: object) {
	const [status, receipt] = await note(body);
	assert.equal(status, 202, JSON.stringify(receipt));
	return noteIds.parse(receipt);
}

async function focusItems() {
	const data = await get();
	assert(data.active && "items" in data.meetings && "items" in data.intros);
	return { ...data, meetings: data.meetings.items, intros: data.intros.items };
}

async function noteWorker() {
	const connectionString = door.writerUrl;
	const { credential } = await docLinkOwnerTransaction(
		connectionString,
		owner,
		(tx) => issueDocLink(tx, owner),
	);
	const routes = new Hono()
		.post("/claim", claimDocLink)
		.post("/result", completeDocLink);
	const request = (path: string, body: object) =>
		routes.request(
			path,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
					"Doc-Link-Work": "home_notes",
				},
				body: JSON.stringify(body),
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	return {
		claim: async (turnId: string) => {
			const response = await request("/claim", {
				providers: [
					{
						provider: "claude",
						readiness: "ready",
						mail_readiness: "ready",
						resets_at: null,
						models: [],
					},
				],
			});
			assert.equal(response.status, 200, await response.clone().text());
			const claim = z
				.object({
					claim_id: z.uuid(),
					turn: z.object({ id: z.uuid(), context: z.unknown() }),
				})
				.parse(await response.json());
			assert.equal(claim.turn.id, turnId);
			const started = await request("/result", {
				claim_id: claim.claim_id,
				kind: "started",
			});
			assert.equal(started.status, 204, await started.text());
			return claim;
		},
		finish: async (
			claim_id: string,
			result: { kind: "failed" } | { kind: "answered"; answer: object },
		) => {
			const response = await request("/result", {
				claim_id,
				provider: "claude",
				...result,
			});
			assert.equal(response.status, 204, await response.text());
		},
	};
}

async function noteFixtures(count = 3) {
	const {
		rows: [clock],
	} = await door.db.query<{ now: string }>(
		"select to_jsonb(now()) #>> '{}' as now",
	);
	assert(clock);
	const at = new Date(clock.now);
	const snapshot = JSON.stringify({
		schema: "carr-calendar-agenda.v1",
		observed_at: at.toISOString(),
		// The suggested slot is part of the meeting version. Keep it beyond the defer.
		window_start: new Date(+at + 3_600_000).toISOString(),
		window_end: new Date(+at + 14 * 86400000).toISOString(),
		items: [],
		warnings: [],
	});
	await seed(
		vendors(count).replaceAll(
			"'2026-06-01T12:00Z'",
			"(now() - interval '180 days')",
		),
	);
	await seed(`insert into calendar_agenda (user_id, observed_at, snapshot)
		values ('${owner}', '${at.toISOString()}', '${snapshot}')`);
	return at;
}

test("meeting and second intro notes clear on reload, keep the same chat, and reappear at defer expiry", async (t) => {
	const at = await noteFixtures();
	t.mock.timers.setTime(+at);
	const before = await focusItems();
	const [meeting] = before.meetings;
	const [first, selected] = before.intros;
	assert(meeting && first && selected);
	const until = new Date(+at + 300_000).toISOString();
	const forged = { ...meeting.target, label: "Forged" };
	assert.equal((await note(leaveNote(forged, "Prefer coffee.")))[0], 400);
	const firstNote = await acceptNote(
		leaveNote(meeting.target, "Prefer coffee."),
	);
	const secondNote = await acceptNote(
		leaveNote(selected.target, "Defer this introduction."),
	);
	const worker = await noteWorker();
	const meetingClaim = await worker.claim(firstNote.turn_id);
	const claimText = JSON.stringify(meetingClaim.turn.context);
	assert.match(claimText, /Example Contact/);
	assert.doesNotMatch(
		claimText,
		/example\.test|carr-calendar-agenda|recipient|proposal|current_step/,
	);
	assert.deepEqual(
		z
			.object({ home_note: z.object({ allowed_actions: z.array(z.string()) }) })
			.parse(meetingClaim.turn.context).home_note.allowed_actions,
		["defer", "context"],
	);
	const reload = await focusItems();
	assert(
		!reload.meetings.some(
			({ target }) => target.vendor_id === meeting.target.vendor_id,
		),
	);
	assert.deepEqual(
		reload.intros.map(({ target }) => target),
		[first.target],
	);
	assert.equal((await draft(meeting.target)).status, 409);
	assert.equal(
		(await note(leaveNote(first.target, "Other partner's note."), dell))[0],
		409,
	);

	await worker.finish(meetingClaim.claim_id, {
		kind: "answered",
		answer: {
			kind: "answer",
			action: { kind: "context", text: "Prefer coffee." },
		},
	});
	const introClaim = await worker.claim(secondNote.turn_id);
	assert.match(JSON.stringify(introClaim.turn.context), /Example Territory/);
	await worker.finish(introClaim.claim_id, {
		kind: "answered",
		answer: {
			kind: "clarification",
			text: "How long should I defer this introduction?",
		},
	});
	const clarified = await focusItems();
	assert.deepEqual(
		clarified.notifications.intros.map(({ turn_id, state }) => [
			turn_id,
			state,
		]),
		[[secondNote.turn_id, "question"]],
	);
	assert.deepEqual(clarified.notifications.meetings, []);
	assert.deepEqual(clarified.directions, [
		{
			conversation_id: firstNote.conversation_id,
			target: meeting.target,
			text: "Prefer coffee.",
		},
	]);
	const reply = await acceptNote({
		...secondNote,
		action: "reply",
		question: `Until ${until}.`,
	});
	assert.equal(reply.conversation_id, secondNote.conversation_id);
	const failed = await worker.claim(reply.turn_id);
	await worker.finish(failed.claim_id, { kind: "failed" });
	const retry = await acceptNote({ ...reply, action: "retry" });
	assert.equal(retry.conversation_id, secondNote.conversation_id);
	const retried = await worker.claim(retry.turn_id);
	await worker.finish(retried.claim_id, {
		kind: "answered",
		answer: {
			kind: "answer",
			action: { kind: "defer", until },
		},
	});

	await seed(`update party_role set relationship_level = 3
		where party_id = '${selected.target.vendor_id}' and role = 'vendor'`);
	const pairOf = ({ vendor_id, peer }: Intro) =>
		[vendor_id, peer.id].sort().join();
	const returned = async () =>
		(await focusItems()).intros.find(
			({ target }) => pairOf(target) === pairOf(selected.target),
		);
	t.mock.timers.setTime(Date.parse(until) - 1);
	assert.equal(await returned(), undefined);
	t.mock.timers.setTime(Date.parse(until));
	assert.notEqual((await returned())?.target.version, selected.target.version);
	assert(await returned());
	const other = await get("entry=manual", dell);
	assert(other.active);
	assert.deepEqual(other.notifications, { meetings: [], intros: [] });
	assert.deepEqual(other.directions, []);
});

test("a stale intro has one private notice in its original bucket after the last pair disappears", async (t) => {
	const at = await noteFixtures();
	t.mock.timers.setTime(+at);
	const before = await focusItems();
	const [first, selected] = before.intros;
	assert(first && selected);
	const receipt = await acceptNote(
		leaveNote(selected.target, "Prefer a short introduction."),
	);
	const worker = await noteWorker();
	const claim = await worker.claim(receipt.turn_id);
	await seed("delete from party_territory");
	await worker.finish(claim.claim_id, {
		kind: "answered",
		answer: {
			kind: "answer",
			action: { kind: "context", text: "Prefer a short introduction." },
		},
	});
	const after = await focusItems();
	assert.deepEqual(after.intros, []);
	assert.deepEqual(after.directions, []);
	assert.deepEqual(after.notifications.meetings, []);
	const [notice] = after.notifications.intros;
	assert(notice);
	assert.equal(after.notifications.intros.length, 1);
	assert.deepEqual(notice, {
		...receipt,
		state: "changed",
		text: "This changed before Doc could act.",
		note: null,
		source_href: null,
	});
	const {
		rows: [stored],
	} = await door.db.query("select answer from doc_turn where id = $1", [
		receipt.turn_id,
	]);
	assert.equal(stored?.answer.kind, "refusal");
	assert.equal(stored?.answer.home_effect, undefined);
	const response = await door.request(
		joe,
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		{},
		{},
	);
	assert.equal(response.status, 200, await response.clone().text());
	const body = JSON.stringify(await response.json());
	assert.equal(
		body.match(new RegExp(`"turn_id":"${receipt.turn_id}"`, "g"))?.length,
		1,
	);
	assert(body.includes(JSON.stringify(notice)));
	const other = await door.request(
		dell,
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		{},
		{},
	);
	assert.equal(other.status, 200, await other.clone().text());
	assert(!JSON.stringify(await other.json()).includes(receipt.turn_id));
});

test("holding the selected contact before completion leaves the other meeting available", async (t) => {
	const at = await noteFixtures();
	t.mock.timers.setTime(+at);
	const [selected, other] = (await focusItems()).meetings;
	assert(selected && other);
	const receipt = await acceptNote(
		leaveNote(selected.target, "Prefer coffee."),
	);
	const worker = await noteWorker();
	const claim = await worker.claim(receipt.turn_id);
	await seed(`insert into do_not_contact (party_id, reason)
		values ('${selected.target.contact_id}', 'Example hold')`);
	await worker.finish(claim.claim_id, {
		kind: "answered",
		answer: {
			kind: "answer",
			action: { kind: "context", text: "Prefer coffee." },
		},
	});
	const read = await focusItems();
	assert(
		read.meetings.some(({ target }) => target.version === other.target.version),
	);
	assert(
		!read.meetings.some(
			({ target }) => target.vendor_id === selected.target.vendor_id,
		),
	);
	assert.deepEqual(
		read.notifications.meetings.map(({ turn_id, state }) => [turn_id, state]),
		[[receipt.turn_id, "changed"]],
	);
	assert.deepEqual(read.directions, []);
});

test("an intro note refuses a worker defer with a past return time", async (t) => {
	const at = await noteFixtures();
	t.mock.timers.setTime(+at);
	const [selected] = (await focusItems()).intros;
	assert(selected);
	const receipt = await acceptNote(
		leaveNote(selected.target, "Hold this introduction for five minutes."),
	);
	const worker = await noteWorker();
	const claim = await worker.claim(receipt.turn_id);
	await worker.finish(claim.claim_id, {
		kind: "answered",
		answer: {
			kind: "answer",
			action: { kind: "defer", until: new Date(+at - 60_000).toISOString() },
		},
	});
	const after = await focusItems();
	assert.deepEqual(
		after.notifications.intros.map(({ turn_id, state }) => [turn_id, state]),
		[[receipt.turn_id, "refused"]],
	);
	assert(
		after.intros.some(
			({ target }) => target.version === selected.target.version,
		),
	);
});

test("a clarification on an intro note saves no defer", async (t) => {
	const at = await noteFixtures();
	t.mock.timers.setTime(+at);
	const [selected] = (await focusItems()).intros;
	assert(selected);
	const receipt = await acceptNote(
		leaveNote(selected.target, "Defer until I hear back."),
	);
	const worker = await noteWorker();
	const claim = await worker.claim(receipt.turn_id);
	await worker.finish(claim.claim_id, {
		kind: "answered",
		answer: { kind: "clarification", text: "When should it come back?" },
	});
	const after = await focusItems();
	assert.deepEqual(
		after.notifications.intros.map(({ turn_id, state }) => [turn_id, state]),
		[[receipt.turn_id, "question"]],
	);
	const {
		rows: [stored],
	} = await door.db.query("select answer from doc_turn where id = $1", [
		receipt.turn_id,
	]);
	assert.equal(stored?.answer.home_effect, undefined);
});

test("a meeting note defers to the requested instant across equivalent offsets", async (t) => {
	const at = await noteFixtures();
	t.mock.timers.setTime(+at);
	const [selected] = (await focusItems()).meetings;
	assert(selected);
	const until = new Date(+at + 300_000).toISOString();
	const offsetTime = new Date(+at + 300_000 - 6 * 3_600_000)
		.toISOString()
		.replace(/Z$/, "-06:00");
	const receipt = await acceptNote(
		leaveNote(selected.target, `Please hold this meeting until ${offsetTime}.`),
	);
	const worker = await noteWorker();
	const claim = await worker.claim(receipt.turn_id);
	await worker.finish(claim.claim_id, {
		kind: "answered",
		answer: { kind: "answer", action: { kind: "defer", until } },
	});
	const visible = async () =>
		(await focusItems()).meetings.find(
			({ target }) => target.vendor_id === selected.target.vendor_id,
		)?.target;
	t.mock.timers.setTime(Date.parse(until) - 1);
	assert.equal(await visible(), undefined);
	t.mock.timers.setTime(Date.parse(until));
	assert.deepEqual(await visible(), selected.target);
});

test("an intro note cannot send mail, save a shared note, or permanently dismiss the pair", async (t) => {
	const at = await noteFixtures();
	t.mock.timers.setTime(+at);
	const [selected] = (await focusItems()).intros;
	assert(selected);
	const worker = await noteWorker();
	for (const [question, action] of [
		[
			"Send an email introducing them.",
			{ kind: "context", text: "Send an email introducing them." },
		],
		["Not a fit. Remove this pair permanently.", { kind: "dismiss" }],
		["Mark this Not a fit.", { kind: "context", text: "Mark this Not a fit." }],
		[
			"Keep this private preference.",
			{ kind: "note", text: "Keep this private preference." },
		],
	] as const) {
		const receipt = await acceptNote(leaveNote(selected.target, question));
		const claim = await worker.claim(receipt.turn_id);
		await worker.finish(claim.claim_id, {
			kind: "answered",
			answer: { kind: "answer", action },
		});
		const {
			rows: [stored],
		} = await door.db.query("select answer from doc_turn where id = $1", [
			receipt.turn_id,
		]);
		assert.equal(stored?.answer.kind, "refusal");
		assert.equal(stored?.answer.home_effect, undefined);
		assert(
			(await focusItems()).intros.some(
				({ target }) => target.version === selected.target.version,
			),
		);
	}
	for (const table of [
		"doc_email_draft",
		"reply_draft",
		"home_vendor_focus",
		"activity",
		"party_link",
	]) {
		const {
			rows: [total],
		} = await door.db.query(`select count(*)::int as count from ${table}`);
		assert.equal(total?.count, 0, table);
	}
});
