import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { HomeTodayMeetings } from "../../shared/calendar.ts";
import { doorTest } from "../test-door.ts";

type Row = Record<string, unknown>;
type Body = {
	error?: string;
	meetings?: (Row & { notes: string[]; items: Row[] })[];
	tours?: Row & { items: Row[] };
};

const { db, setup, cleanup, request, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Date.parse("2026-01-15T00:05:00-06:00");
const at = (stamp: string) => new Date(Date.parse(stamp)).toISOString();
const meeting = (
	start: string,
	end: string,
	title: string,
	email?: string,
) => ({
	start: at(start),
	end: at(end),
	title,
	...(email && { attendees: [{ name: "Dr. Example", email }] }),
});
const agenda = (observed: number, items: object[], extra: Row = {}) => ({
	schema: "carr-calendar-agenda.v1",
	observed_at: new Date(observed).toISOString(),
	items,
	follow_up_reviews: [],
	warnings: [],
	...extra,
});
const reach = { window_end: "2026-01-29T06:00:00.000Z" };

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('client', 'Client'); insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${id(1)}', 'person', 'Example Partner One', null),
			('${id(2)}', 'person', 'Example Partner Two', null), ('${id(3)}', 'company', 'Example Dental', 'referral'),
			('${id(4)}', 'person', 'Dr. Example', null), ('${id(5)}', 'person', 'Example Assistant', null);
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'joe', true), ('${id(2)}', 'dell', true), ('${id(5)}', 'claude', default);
		insert into party_email (party_id, address, label) values ('${id(4)}', 'dr.example@example.test', 'work');
		insert into party_company (person_id, company_id) values ('${id(4)}', '${id(3)}');
		insert into party_role (party_id, role) values ('${id(3)}', 'client');
		insert into deal (id, name, owner_user_id) values ('${id(7)}', 'Example Dental, Springfield', '${id(2)}');
		insert into deal_party (deal_id, party_id, role) values ('${id(7)}', '${id(3)}', 'client');
		insert into property (id, address) values ('${id(10)}', '100 Example Way');
		insert into tour_plan (id, deal_id, planned_on) values ('${id(11)}', '${id(7)}', '2026-01-22'),
			('${id(12)}', '${id(7)}', '2026-01-23'), ('${id(13)}', '${id(7)}', '2026-02-12');
		insert into tour_stop (tour_plan_id, property_id, position)
			select t, '${id(10)}', 1 from unnest(array['${id(11)}', '${id(12)}', '${id(13)}']::uuid[]) t;
		update tour_plan set cancelled_at = now() where id = '${id(12)}';
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const mail = (user: string, body: object) =>
	save({ job: "mail_capture", for_user: user }, "calendar/agenda", body, "PUT");

async function range(search: string, user = "joe") {
	const r = await request({ user }, `calendar/meetings${search}`, {
		method: "GET",
	});
	return [r.status, (await r.json()) as Body] as const;
}

test("the range read refuses a bad request before reading", async () => {
	const got = await Promise.all([
		range("?from=2026-01-01&to=2026-01-31", "claude"),
		range("?from=2026-01-01"),
		range("?from=2026-02-30&to=2026-03-01"),
		range("?from=2026-01-01&from=2026-01-02&to=2026-01-31"),
		range("?from=2026-01-01&to=2026-01-31&owner=joe"),
		range("?from=2026-01-01&to=2026-02-12"),
		range("?from=2026-01-31&to=2026-01-01"),
	]);
	assert.deepEqual(
		got.map(([status, body]) => [status, body.error]),
		[
			[403, "AUTHORIZATION_REFUSED"],
			[400, "invalid_field_value"],
			[400, "invalid_field_value"],
			[400, "invalid_field_value"],
			[400, "unregistered_operation_fields"],
			[400, "invalid_range"],
			[400, "invalid_range"],
		],
	);
});

test("either partner reads both partners' meetings and planned tours for six weeks", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now });
	const saved = await Promise.all([
		mail(
			"joe",
			agenda(
				now,
				[
					meeting(
						"2025-12-31T23:00:00-06:00",
						"2025-12-31T23:30:00-06:00",
						"Before the range",
					),
					meeting(
						"2026-01-20T09:00:00-06:00",
						"2026-01-20T10:00:00-06:00",
						"Lease review",
						"dr.example@example.test",
					),
					meeting(
						"2026-02-12T00:00:00-06:00",
						"2026-02-12T01:00:00-06:00",
						"After the range",
					),
				],
				reach,
			),
		),
		mail(
			"dell",
			agenda(now - 2 * 86_400_000, [
				meeting(
					"2026-02-11T23:00:00-06:00",
					"2026-02-12T00:30:00-06:00",
					"Late call",
				),
			]),
		),
	]);
	assert.deepEqual(
		saved.map(([status]) => status),
		[200, 200],
	);
	const [[status, body], [dellStatus, dellBody]] = await Promise.all([
		range("?from=2026-01-01&to=2026-02-11"),
		range("?from=2026-01-01&to=2026-02-11", "dell"),
	]);
	assert.deepEqual([status, dellStatus], [200, 200]);
	assert.deepEqual(dellBody.meetings, body.meetings);
	const titles = body.meetings?.map((m) => [
		m.partner,
		m.items.map((i) => i.title),
	]);
	assert.deepEqual(titles, [
		["dell", ["Late call"]],
		["joe", ["Lease review"]],
	]);
	assert.partialDeepStrictEqual(body.meetings?.[1], {
		state: "ready",
		window_end: reach.window_end,
		stale: false,
		notes: [],
		items: [
			{
				open_url: `/deals?deal=${id(7)}`,
				context_label: "Example Dental, Springfield",
			},
		],
	});
	assert.partialDeepStrictEqual(body.meetings?.[0], {
		state: "partial",
		window_end: null,
		stale: true,
		notes: ["This calendar was last read from Outlook more than 18 hours ago."],
	});
	assert.equal("follow_up_reviews" in (body.meetings?.[0] ?? {}), false);
	assert.deepEqual(body.tours, {
		state: "ready",
		reason: null,
		items: [
			{
				id: id(11),
				deal_id: id(7),
				deal_name: "Example Dental, Springfield",
				owner: "dell",
				planned_on: "2026-01-22",
				stop_count: 1,
				open_url: `/deals?deal=${id(7)}`,
			},
		],
	});
});

test("the month keeps earlier meetings from the same snapshot Home uses for today", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now });
	const [saved] = await mail(
		"joe",
		agenda(
			now,
			[
				meeting(
					"2026-01-02T15:00:00Z",
					"2026-01-02T16:00:00Z",
					"Earlier visit",
				),
				meeting(
					"2026-01-15T15:00:00Z",
					"2026-01-15T16:00:00Z",
					"Today's visit",
				),
				meeting(
					"2026-01-20T15:00:00Z",
					"2026-01-20T16:00:00Z",
					"Upcoming visit",
				),
			],
			{ ...reach, window_start: "2025-12-15T06:00:00Z" },
		),
	);
	assert.equal(saved, 200);
	const [status, body] = await range("?from=2026-01-01&to=2026-01-31");
	assert.equal(status, 200);
	const calendar = body.meetings?.find((m) => m.partner === "joe");
	assert.partialDeepStrictEqual(calendar, {
		state: "ready",
		window_end: reach.window_end,
		stale: false,
	});
	assert.deepEqual(
		calendar?.items.map((item) => item.title),
		["Earlier visit", "Today's visit", "Upcoming visit"],
	);
	const home = await request({ user: "joe" }, "home/today", { method: "GET" });
	assert.equal(home.status, 200);
	const { meetings } = (await home.json()) as HomeTodayMeetings;
	assert.partialDeepStrictEqual(meetings, {
		state: "ready",
		window_end: reach.window_end,
		stale: false,
	});
	assert.deepEqual(
		meetings.items.map((item) => item.title),
		["Today's visit"],
	);
	assert.deepEqual(meetings.follow_up_reviews, []);
});

test("a meeting awaiting its outcome review leaves the calendar ready while Home still asks", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now });
	const ended = meeting(
		"2026-01-14T22:30:00-06:00",
		"2026-01-14T23:05:00-06:00",
		"Site visit",
	);
	const key = "0123456789abcdef";
	const [saved] = await mail("joe", {
		...agenda(now, [{ ...ended, key }]),
		follow_up_reviews: [
			{
				...ended,
				key,
				state: "needs_review",
				prompt: "Confirm whether this meeting happened.",
			},
		],
	});
	assert.equal(saved, 200);
	const [status, body] = await range("?from=2026-01-14&to=2026-01-15");
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(
		body.meetings?.find((m) => m.partner === "joe"),
		{ state: "ready", notes: [], items: [{ title: "Site visit" }] },
	);
	const home = await request({ user: "joe" }, "home/today", { method: "GET" });
	const { meetings } = (await home.json()) as {
		meetings: { follow_up_reviews: Row[] };
	};
	assert.deepEqual(
		meetings.follow_up_reviews.map((r) => r.key),
		[key],
	);
});

test("a range day that ends daylight saving time runs to Central midnight", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now });
	const [saved] = await mail(
		"joe",
		agenda(now, [
			meeting(
				"2026-10-31T23:00:00-05:00",
				"2026-10-31T23:59:00-05:00",
				"Saturday night",
			),
			meeting(
				"2026-11-01T00:00:00-05:00",
				"2026-11-01T00:30:00-05:00",
				"Sunday start",
			),
			meeting(
				"2026-11-01T23:00:00-06:00",
				"2026-11-01T23:59:00-06:00",
				"Sunday night",
			),
			meeting(
				"2026-11-02T00:00:00-06:00",
				"2026-11-02T00:30:00-06:00",
				"Monday start",
			),
		]),
	);
	assert.equal(saved, 200);
	const [, body] = await range("?from=2026-11-01&to=2026-11-01");
	assert.deepEqual(
		body.meetings?.find((m) => m.partner === "joe")?.items.map((i) => i.title),
		["Sunday start", "Sunday night"],
	);
});
