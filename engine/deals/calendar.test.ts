import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextTransaction } from "../next-connection.ts";
import { isArguments } from "../save-door.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import worker from "../test-worker.ts";
import {
	parseCalendarList,
	readCalendarList,
	readNextCalendarDates,
} from "./calendar.ts";

const { db, connectionString, setup, cleanup } = copyTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const alex = id(1);
const casey = id(2);
const clinic = id(3);
const client = id(4);
const open = id(10);
const other = id(11);
const closed = id(12);
const parked = id(13);
const date = id(20);
const otherDate = id(21);
const closedDate = id(22);
const done = id(23);
const automation = id(5);
const automatedDate = id(24);
const pastDate = id(25);
const parkedDate = id(26);
const supplier = id(43);
const movers = id(44);
const lead = id(45);
const vendorContact = id(46);
const leadContact = id(47);
const formerVendorContact = id(48);
const futureVendorContact = id(52);
const futureVendorStep = id(53);
const building = id(54);
const buildingStep = id(55);
const cadence = "Relationship touch — Example Contact. 90-day vendor cadence.";
const longWording =
	"Ask Example Supply whether the expansion order can ship before the tenant improvements finish next spring";

before(async () => {
	await setup();
	await db.query(`
		insert into public.actor (id, slug, kind, display_name) values
			('${alex}', 'alex', 'human', 'Alex Example'),
			('${casey}', 'casey', 'human', 'Casey Example'),
			('${automation}', 'example-agent', 'automation', 'Example Agent');
		insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Active', true, 1);
		insert into public.party (id, kind, name, created_by, updated_by)
			values ('${clinic}', 'org', 'Example Clinic', '${alex}', '${alex}');
		insert into public.client_status (slug, label) values ('engaged', 'Engaged');
		insert into public.client (id, party_id, status, acquisition_source, created_by, updated_by)
			values ('${client}', '${clinic}', 'engaged', 'Example referral', '${alex}', '${alex}');
		insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Lease', 1);
		insert into public.deal_phase (slug, label) values ('research', 'Research'), ('closed', 'Closed');
		insert into public.deal (id, client_id, name, deal_type, phase, owner, created_by, updated_by) values
			('${open}', '${client}', 'Example lease', 'lease', 'research', 'alex', '${alex}', '${alex}'),
			('${other}', '${client}', 'Example expansion', 'lease', 'research', 'casey', '${casey}', '${casey}'),
			('${closed}', '${client}', 'Example closed lease', 'lease', 'closed', 'alex', '${alex}', '${alex}');
		insert into public.deal (id, client_id, name, deal_type, phase, owner, created_by, updated_by,
			operating_state, parking_reason, parked_at, parked_by) values
			('${parked}', '${client}', 'Example parked lease', 'lease', 'research', 'alex', '${alex}', '${alex}',
				'parked', 'client_paused', '2026-01-01', '${alex}');
		insert into public.critical_date (id, deal_id, kind, due_on, status, source, note, created_by) values
			('${date}', '${open}', 'loi_expiry', '2030-01-15', 'open', 'Example offer', null, '${alex}'),
			('${otherDate}', '${other}', 'option_window', '2030-02-01', 'open', 'Example option', null, '${casey}'),
			('${closedDate}', '${closed}', 'lease_end', '2030-03-01', 'open', 'Example lease', null, '${alex}'),
			('${parkedDate}', '${parked}', 'lease_end', '2030-02-02', 'open', 'Example lease', null, '${alex}'),
			('${done}', '${open}', 'rent_start', '2030-01-01', 'cleared', 'Example lease', null, '${alex}'),
			('${automatedDate}', '${open}', 'other', '2030-02-01', 'open', 'Example checklist', 'Confirm the suite measurements.', '${automation}'),
			('${pastDate}', '${open}', 'lease commencement', '2001-01-05', 'open', 'Example lease', null, '${alex}');
		insert into public.event (subject_type, subject_id, field, new_value, occurred_at, actor_id, verb, cause)
			values ('deal', '${open}', 'status', '{"critical_date_id":"${done}","status":"cleared","reason":"Example payment"}',
				'2026-02-01', '${alex}', 'resolve-critical-date', 'human_stated');

		begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example'),
			('${casey}', 'person', 'Casey Example');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'joe', true), ('${casey}', 'dell', true);
		insert into party (id, kind, name) values ('${clinic}', 'company', 'Example Clinic'),
			('${supplier}', 'company', 'Example Supply'), ('${movers}', 'company', 'Example Movers');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${lead}', 'company', 'Example Place', 'referral');
		update party set how_found = 'referral' where id = '${clinic}';
		insert into party (id, kind, name) values ('${vendorContact}', 'person', 'Example Contact'),
			('${leadContact}', 'person', 'Example Lead Contact'), ('${formerVendorContact}', 'person', 'Example Former Contact'),
			('${futureVendorContact}', 'person', 'Example Future Contact');
		insert into role (slug, label) values ('vendor', 'Vendor'), ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'opportunity', 'Opportunity');
		insert into party_role (party_id, role, stage) values ('${clinic}', 'vendor', null),
			('${supplier}', 'vendor', null), ('${movers}', 'vendor', null), ('${lead}', 'lead', 'new'),
			('${clinic}', 'lead', 'opportunity');
		insert into party_company (person_id, company_id, started_on, ended_on) values
			('${vendorContact}', '${lead}', '1999-01-01', '2000-01-01'),
			('${vendorContact}', '${supplier}', '2000-01-01', null),
			('${vendorContact}', '${lead}', '2001-01-15', null),
			('${leadContact}', '${lead}', '2000-01-01', null),
			('${formerVendorContact}', '${supplier}', '1999-01-01', '2001-01-15'),
			('${futureVendorContact}', '${supplier}', '1999-01-01', '2000-01-01'),
			('${futureVendorContact}', '${supplier}', '2099-01-16', null);
		insert into outside_id (source, value, party_id)
			values ('old_system', '${alex}', '${alex}'), ('old_system', '${casey}', '${casey}');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values ('research', 'Research'), ('closed', 'Closed');
		insert into deal (id, name, kind, owner_user_id) values
			('${open}', 'Example lease', 'lease', '${alex}'),
			('${other}', 'Example expansion', 'lease', '${casey}'),
			('${closed}', 'Example closed lease', 'lease', '${alex}');
		select set_config('engine.user_id', '${alex}', true);
		insert into deal (id, name, kind, owner_user_id, parking_reason)
			values ('${parked}', 'Example parked lease', 'lease', '${alex}', 'client_paused');
		select set_config('engine.user_id', '', true);
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${open}', '2026-01-01', 'research'), ('${other}', '2026-01-01', 'research'),
			('${closed}', '2026-01-01', 'research'), ('${closed}', '2026-01-02', 'closed'),
			('${parked}', '2026-01-01', 'research');
		insert into next_step (id, deal_id, party_id, owner_party_id, what, due_on, hold_until, resolution)
		values
			('${id(31)}', '${open}', null, '${alex}', '**Send revised offer**. Before sending, check the suite number.', '2001-01-12', null, null),
			('${id(32)}', null, '${clinic}', '${casey}', 'Ask Example Clinic (T-137) about the expansion', '2001-01-20', null, null),
			('${id(33)}', '${other}', null, '${alex}', 'Held step', '2001-01-14', 'infinity', null),
			('${id(34)}', '${closed}', null, '${casey}', 'Snoozed step', '2001-01-14', null, null),
			('${id(35)}', '${other}', null, '${casey}', 'Undated step', null, null, null),
			('${id(36)}', '${open}', null, '${alex}', 'Finished step', '2001-01-14', null, 'done'),
			('${id(39)}', '${open}', null, '${casey}', 'JOE DECIDE: call Example Owner at (555) 010-0199 about the renewal', '2001-01-13', null, null),
			('${id(40)}', null, '${supplier}', '${alex}', '${longWording}', '2001-01-18', null, null),
			('${id(41)}', null, '${lead}', '${alex}', 'Lease event T-3 months — Example Place (L-001), est. 2001-04-01. Last window before leverage is gone.', '2001-01-10', null, null),
			('${id(42)}', null, '${movers}', '${alex}', 'Confirm the move date', '2001-01-12', '2001-01-20', null),
			('${id(49)}', null, '${vendorContact}', '${alex}', '${cadence}', '2001-01-17', null, null),
			('${id(50)}', null, '${leadContact}', '${alex}', 'Ask about the introduction', '2001-01-10', null, null),
			('${id(51)}', null, '${formerVendorContact}', '${alex}', 'Ask about the move', '2001-01-10', null, null),
			('${futureVendorStep}', null, '${futureVendorContact}', '${alex}', 'Confirm the delivery slot', '2001-01-10', null, null);
		insert into property (id, address, name) values ('${building}', '100 Example Way', 'Example Tower');
		insert into next_step (id, property_id, owner_party_id, what, due_on)
			values ('${buildingStep}', '${building}', '${alex}', 'Ask about the parking deck', '2001-01-19');
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
			values ('${casey}', '${id(34)}', 'snoozed', 'infinity');
		commit;
	`);
	await db.query("begin");
	const results = await db.query(await readSchema("copy-critical-dates.sql"));
	assert.ok(Array.isArray(results));
	assert.deepEqual(results.at(-1)?.rows, []);
	await db.query("commit");
});
after(cleanup);

function rowIds(rows: unknown) {
	assert.ok(Array.isArray(rows));
	return rows.map((row: unknown) => {
		assert.ok(isArguments(row));
		return row.id;
	});
}

const get = (partner?: string, path = "calendar/critical-dates") =>
	worker.request(
		`https://app.example.test/api/engine/${path}`,
		{ headers: partner ? { Cookie: "__Host-example_session=example" } : {} },
		{
			DATABASE: { connectionString },
			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug: partner, display: "Example Partner" },
						csrf_token: "example",
					}),
			},
		},
	);

test("the Calendar read requires a session", async () => {
	assert.equal((await get()).status, 401);
});

test("both partners see the exact critical dates", async () => {
	for (const partner of ["joe", "dell"]) {
		const response = await get(partner);
		assert.equal(response.status, 200);
		const body = await response.json();
		assert.ok(isArguments(body) && Array.isArray(body.critical_dates));
		const { schema_version, critical_dates } = body;
		const confirmedDates = [
			{
				id: pastDate,
				deal_id: open,
				deal_name: "Example lease",
				owner: "joe",
				kind: "Lease commencement",
				due_on: "2001-01-05",
				done: false,
			},
			{
				id: date,
				deal_id: open,
				deal_name: "Example lease",
				owner: "joe",
				kind: "LOI expiry",
				due_on: "2030-01-15",
				done: false,
			},
			{
				id: otherDate,
				deal_id: other,
				deal_name: "Example expansion",
				owner: "dell",
				kind: "Option notice",
				due_on: "2030-02-01",
				done: false,
			},
		];
		const proposal = {
			id: automatedDate,
			deal_id: open,
			deal_name: "Example lease",
			owner: "joe",
			kind: "Key date",
			note: "Confirm the suite measurements.",
			due_on: "2030-02-01",
			done: false,
		};
		assert.equal(schema_version, "calendar-critical-dates.v1");
		assert.deepEqual(critical_dates, [
			...confirmedDates.map((row) => ({
				...row,
				status: "confirmed",
				movable: false,
			})),
			{ ...proposal, status: "proposed", movable: false },
			{
				id: closedDate,
				deal_id: closed,
				deal_name: "Example closed lease",
				owner: "joe",
				kind: "Lease end",
				due_on: "2030-03-01",
				done: false,
				status: "confirmed",
				movable: false,
			},
		]);
	}
});

test("Calendar keeps open-deal dates and only upcoming lease-lifecycle dates after a win, and client tasks on the party", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const lost = id(14);
	const stepId = id(30);
	const closedOption = id(60);
	const closedPastOption = id(61);
	const openPast = id(62);
	const openCommencement = id(63);
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${alex}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'joe', true);
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${clinic}', 'company', 'Example Clinic', 'referral');
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client');
		insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity'), ('lead', 'archived', 'Archived');
		insert into party_role (party_id, role, stage) values ('${clinic}', 'lead', 'opportunity'), ('${clinic}', 'client', null);
		insert into client (party_id) values ('${clinic}');
		insert into next_step (id, party_id, owner_party_id, what, due_on)
			values ('${stepId}', '${clinic}', '${alex}', 'Call the client', '2030-01-15');
		insert into phase (slug, label) values ('closed', 'Closed'), ('dead', 'Dead'), ('research', 'Research');
		insert into deal (id, name, owner_user_id) values
			('${open}', 'Example Expansion', '${alex}'), ('${lost}', 'Example Loss', '${alex}'),
			('${closed}', 'Example Lease', '${alex}'), ('${parked}', 'Example Pause', '${alex}');
		insert into deal_party (deal_id, party_id, role) values ('${open}', '${clinic}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${open}', '2029-01-01', 'research'),
			('${closed}', '2029-01-01', 'closed'), ('${parked}', '2029-01-01', 'research');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
			values ('${lost}', '2029-01-01', 'dead', 'Example withdrawal');
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${pastDate}', '${closed}', 'lease_commencement', '2030-01-14', 'Example lease'),
			('${closedDate}', '${closed}', 'rent_start', '2030-02-01', 'Example lease'),
			('${closedOption}', '${closed}', 'option_notice', '2030-03-01', 'Example lease'),
			('${closedPastOption}', '${closed}', 'option_notice', '2030-01-10', 'Example lease'),
			('${openPast}', '${open}', 'rent_start', '2030-01-10', 'Example lease'),
			('${openCommencement}', '${open}', 'lease_commencement', '2030-02-01', 'Example lease'),
			('${automatedDate}', '${closed}', 'lease_end', '2030-02-01', 'Example draft'),
			('${done}', '${closed}', 'other', '2030-02-01', 'Example completed'),
			('${id(27)}', '${closed}', 'other', '2030-02-01', 'Example cancelled'),
			('${parkedDate}', '${parked}', 'lease_end', '2030-02-01', 'Example pause'),
			('${id(28)}', '${lost}', 'lease_end', '2030-02-01', 'Example loss');
		set local engine.job = '';
		set local engine.user_id = '${alex}';
		update deal set parking_reason = 'client_paused' where id in ('${parked}', '${closed}');
		update critical_date set status = 'open' where id <> '${automatedDate}';
		update critical_date set status = 'done', resolution_reason = 'Completed' where id = '${done}';
		update critical_date set status = 'dropped', resolution_reason = 'Cancelled' where id = '${id(27)}';
		commit;`);

	const now = "2030-01-15T16:00:00Z";
	const dates = await nextTransaction(fixture.connectionString, "read", (tx) =>
		readNextCalendarDates(tx, alex, now),
	);
	const list = await nextTransaction(fixture.connectionString, "read", (tx) =>
		readCalendarList(
			tx,
			alex,
			{ owner: "both", group: "time", limit: 50 },
			now,
		),
	);
	assert.ok("critical_dates" in dates && "items" in list);
	await t.test(
		"Calendar and its list leave out a win's execution and passed dates",
		() => {
			assert.deepEqual(rowIds(dates.critical_dates), [
				openPast,
				openCommencement,
				closedOption,
			]);
			assert.deepEqual(
				list.items
					.filter((row) => row.source_kind === "critical_date")
					.map((row) => [row.id, row.group_label]),
				[
					[openCommencement, "Later"],
					[closedOption, "Later"],
				],
			);
		},
	);
	await t.test(
		"a client who is also a lead keeps the party link in both reads",
		() => {
			for (const rows of [dates.next_steps, list.items]) {
				const step = rows.find((row) => row.id === stepId);
				assert.equal(step?.record_kind, "client");
				assert.equal(step.record_id, clinic);
				assert.equal(step.open_url, `/clients?record=${clinic}`);
			}
		},
	);
});

test("Calendar includes Lead steps while keeping existing Vendor links", async () => {
	const body = await nextTransaction(connectionString, "read", (tx) =>
		readNextCalendarDates(tx, alex, "2001-01-15T18:00:00Z"),
	);
	assert.ok("next_steps" in body);
	const links = new Map(
		body.next_steps.map((step) => [step.id, step.open_url]),
	);
	assert.equal(
		links.get(id(32)),
		`/relationships?node=party:${clinic}&view=intro&context=lead&step=${id(32)}`,
	);
	assert.equal(
		links.get(id(49)),
		`/relationships?node=party:${vendorContact}&view=ref&context=contact&step=${id(49)}`,
	);
	assert.equal(links.get(id(41)), `/leads?lead=${lead}`);
	assert.equal(links.has(id(50)), false);
});

test("Calendar includes company links starting on the request's Central day and excludes ended links", async () => {
	for (const [now, futureShown, formerShown] of [
		["2099-01-16T05:59:59Z", false, false],
		["2099-01-16T06:00:00Z", true, false],
		["2001-01-15T05:59:59Z", false, true],
		["2001-01-15T06:00:00Z", false, false],
	] as const) {
		const body = await nextTransaction(connectionString, "read", (tx) =>
			readNextCalendarDates(tx, alex, now),
		);
		assert.ok("next_steps" in body);
		const ids = rowIds(body.next_steps);
		assert.equal(ids.includes(futureVendorStep), futureShown, now);
		assert.equal(ids.includes(id(51)), formerShown, now);
	}
});

test("both partners see overdue steps on the request day and upcoming steps on their dates", async () => {
	for (const [partner, now, today, daysLate] of [
		[alex, "2001-01-15T18:00:00Z", "2001-01-15", 3],
		[casey, "2001-01-16T18:00:00Z", "2001-01-16", 4],
	] as const) {
		const body = await nextTransaction(connectionString, "read", (tx) =>
			readNextCalendarDates(tx, partner, now),
		);
		assert.ok("next_steps" in body);
		const leadStep = body.next_steps.find((step) => step.id === id(41));
		assert.equal(leadStep?.record_kind, "lead");
		assert.equal(leadStep?.due_on, "2001-01-10");
		assert.equal(leadStep?.display_on, today);
		const existing = body.next_steps
			.filter((step) => step.id !== id(41))
			.map(({ change_id, movable, record_id, ...entry }) => {
				assert.ok(Number.isSafeInteger(change_id));
				assert.equal(movable, true);
				assert.ok(record_id);
				return entry;
			});
		assert.deepEqual(existing, [
			{
				id: id(31),
				what: "Send revised offer. Before sending, check the suite number.",
				why: null,
				owner: "joe",
				record_kind: "deal",
				record_label: "Example lease",
				due_on: "2001-01-12",
				display_on: today,
				days_late: daysLate,
				open_url: `/deals?deal=${open}&focus=next-step&step=${id(31)}`,
			},
			{
				id: id(39),
				what: "call Example Owner at (555) 010-0199 about the renewal",
				why: null,
				owner: "dell",
				record_kind: "deal",
				record_label: "Example lease",
				due_on: "2001-01-13",
				display_on: today,
				days_late: daysLate - 1,
				open_url: `/deals?deal=${open}&focus=next-step&step=${id(39)}`,
			},
			{
				id: id(49),
				what: "Check in with Example Contact (vendor)",
				why: null,
				owner: "joe",
				record_kind: "vendor",
				record_label: "Example Contact",
				due_on: "2001-01-17",
				display_on: "2001-01-17",
				days_late: 0,
				open_url: `/relationships?node=party:${vendorContact}&view=ref&context=contact&step=${id(49)}`,
			},
			{
				id: id(40),
				what: "Ask Example Supply whether the expansion order can ship before the tenant improvements…",
				why: longWording,
				owner: "joe",
				record_kind: "vendor",
				record_label: "Example Supply",
				due_on: "2001-01-18",
				display_on: "2001-01-18",
				days_late: 0,
				open_url: `/relationships?node=party:${supplier}&view=ref&context=vendor&step=${id(40)}`,
			},
			{
				id: buildingStep,
				what: "Ask about the parking deck",
				why: null,
				owner: "joe",
				record_kind: "building",
				record_label: "Example Tower",
				due_on: "2001-01-19",
				display_on: "2001-01-19",
				days_late: 0,
				open_url: null,
			},
			{
				id: id(32),
				what: "Ask Example Clinic about the expansion",
				why: null,
				owner: "dell",
				record_kind: "vendor",
				record_label: "Example Clinic",
				due_on: "2001-01-20",
				display_on: "2001-01-20",
				days_late: 0,
				open_url: `/relationships?node=party:${clinic}&view=intro&context=lead&step=${id(32)}`,
			},
		]);
	}
});

test("Calendar and Today still show dated steps when open steps have infinite due dates", async (t) => {
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into next_step (id, deal_id, party_id, owner_party_id, what, due_on) values
			('${id(37)}', '${closed}', null, '${alex}', 'No finite due date', 'infinity'),
			('${id(38)}', null, '${clinic}', '${alex}', 'No finite due date', '-infinity');
		commit;
	`);
	try {
		await t.test(
			"Calendar returns the critical dates and finite steps",
			async () => {
				const response = await get("joe");
				assert.equal(response.status, 200);
				const calendar = await response.json();
				assert.ok(isArguments(calendar));
				assert.deepEqual(rowIds(calendar.critical_dates), [
					pastDate,
					date,
					otherDate,
					automatedDate,
					closedDate,
				]);
				assert.deepEqual(
					rowIds(calendar.next_steps),
					[41, 31, 42, 39, 49, 40, 55, 32].map(id),
				);
			},
		);
		await t.test("Today returns the finite reminders", async () => {
			const response = await get("joe", "home/today");
			assert.equal(response.status, 200);
			const body = await response.json();
			assert.ok(isArguments(body) && isArguments(body.reminders));
			assert.equal(body.reminders.state, "ready");
			assert.deepEqual(
				rowIds(body.reminders.late),
				[31, 42, 39, 49, 40, 55, 32].map(id),
			);
		});
	} finally {
		await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			delete from next_step where id in ('${id(37)}', '${id(38)}');
			commit;
		`);
	}
});

test("Calendar can add, move and undo the exact version of a Deal, Lead or Vendor step", async (t) => {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example'),
			('${supplier}', 'company', 'Example Vendor');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${lead}', 'company', 'Example Lead', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'joe', true);
		insert into deal (id, name, owner_user_id) values ('${open}', 'Example Deal', '${alex}');
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_role (party_id, role, stage) values
			('${lead}', 'lead', 'new'), ('${supplier}', 'vendor', null);
		commit;`);
	const partner = { user: "joe" };
	async function readStep(stepId: string) {
		const response = await request(partner, "calendar/critical-dates", {}, {});
		assert.equal(response.status, 200);
		const body: unknown = await response.json();
		assert.ok(isArguments(body) && Array.isArray(body.next_steps));
		const step = body.next_steps
			.filter(isArguments)
			.find(({ id }) => id === stepId);
		assert.ok(step, `Calendar shows step ${stepId}`);
		const { display_on, days_late, ...saved } = step;
		return saved;
	}
	const create = (target: object, due_on: string) =>
		save(partner, "next-steps", {
			...target,
			due_on,
			what: "Example step",
			idempotency_key: randomUUID(),
		});
	for (const [kind, recordId, target] of [
		["deal", open, { deal_id: open }],
		["lead", lead, { party_id: lead }],
		["vendor", supplier, { party_id: supplier }],
	] as const) {
		await t.test(kind, async () => {
			const firstDay = "2030-02-01";
			const movedDay = "2030-02-02";
			const newerDay = "2030-02-03";
			const [created, added] = await create(target, firstDay);
			assert.equal(created, 201);
			const stepId = added.next_step_id;
			assert.ok(typeof stepId === "string");
			const initial = await readStep(stepId);
			assert.ok(typeof added.change_id === "number" && added.change_id > 0);
			assert.deepEqual(
				[
					initial.record_kind,
					initial.record_id,
					initial.change_id,
					initial.movable,
					initial.due_on,
				],
				[kind, recordId, added.change_id, true, firstDay],
			);
			const move = (due_on: string, seen_change_id: unknown) =>
				save(partner, `next-steps/${stepId}/changes`, {
					idempotency_key: randomUUID(),
					due_on,
					seen_change_id,
					strict_version: true,
				});
			const [unchanged, sameDay] = await move(firstDay, initial.change_id);
			assert.deepEqual(
				[unchanged, sameDay.change_id],
				[200, initial.change_id],
			);
			const [duplicate, conflict] = await create(target, newerDay);
			assert.deepEqual(
				[duplicate, conflict.error, conflict.next_step_id],
				[409, "open_step_exists", stepId],
			);
			assert.deepEqual(await readStep(stepId), initial);

			const [moved, movedReceipt] = await move(movedDay, initial.change_id);
			assert.equal(moved, 200);
			assert.notEqual(movedReceipt.change_id, initial.change_id);
			const movedStep = await readStep(stepId);
			assert.deepEqual(
				[movedStep.due_on, movedStep.change_id],
				[movedDay, movedReceipt.change_id],
			);
			const [undone, undoReceipt] = await move(
				firstDay,
				movedReceipt.change_id,
			);
			assert.equal(undone, 200);
			const undoneStep = await readStep(stepId);
			assert.deepEqual(
				[undoneStep.due_on, undoneStep.change_id],
				[firstDay, undoReceipt.change_id],
			);
			const [newer, newerReceipt] = await move(newerDay, undoneStep.change_id);
			assert.equal(newer, 200);
			const [stale, refusal] = await move(firstDay, movedReceipt.change_id);
			assert.deepEqual(
				[stale, refusal.error, refusal.current_version],
				[409, "version_conflict", newerReceipt.change_id],
			);
			const [edited, edit] = await save(
				partner,
				`next-steps/${stepId}/changes`,
				{
					idempotency_key: randomUUID(),
					what: "Updated example step",
					seen_change_id: newerReceipt.change_id,
				},
			);
			assert.equal(edited, 200);
			const [staleAfterEdit, afterEdit] = await move(
				firstDay,
				newerReceipt.change_id,
			);
			assert.deepEqual(
				[staleAfterEdit, afterEdit.error, afterEdit.current_version],
				[409, "version_conflict", edit.change_id],
			);
			const final = await readStep(stepId);
			assert.deepEqual(
				[final.due_on, final.change_id],
				[newerDay, edit.change_id],
			);
		});
	}
});

test("Calendar List keeps confirmed dates from current documents and manual entry", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const original = id(110);
	const replacement = id(111);
	const oldDate = id(112);
	const currentDate = id(113);
	const manualDate = id(114);
	await fixture.db.query(`begin;
		set local engine.user_id = '${alex}';
		insert into party (id, kind, name) values ('${alex}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'joe', true);
		insert into deal (id, name, owner_user_id) values ('${open}', 'Example Lease', '${alex}');
		insert into document_kind values ('loi', 'LOI');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
		values ('${original}', '${open}', 'Example terms.pdf', 'example/terms', 'application/pdf', repeat('a', 64), 42, 'loi');
		insert into critical_date (id, deal_id, document_id, kind, due_on, source)
		values ('${oldDate}', '${open}', '${original}', 'loi_expiry', '2030-01-16', 'Filed terms');
		update critical_date set status = 'open' where id = '${oldDate}';
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${replacement}', '${open}', 'Example revised terms.pdf', 'example/revised', 'application/pdf', repeat('b', 64), 42, 'loi', 2, '${original}');
		insert into critical_date (id, deal_id, document_id, kind, due_on, source) values
			('${currentDate}', '${open}', '${replacement}', 'loi_expiry', '2030-01-17', 'Revised terms'),
			('${manualDate}', '${open}', null, 'due_diligence', '2030-01-18', 'Manual entry');
		update critical_date set status = 'open' where id in ('${currentDate}', '${manualDate}');
		commit;`);

	const list = await nextTransaction(fixture.connectionString, "read", (tx) =>
		readCalendarList(
			tx,
			alex,
			{ owner: "both", group: "time", limit: 10 },
			"2030-01-15T16:00:00Z",
		),
	);
	assert.ok("items" in list);
	assert.deepEqual(
		list.items
			.filter((row) => row.source_kind === "critical_date")
			.map((row) => row.id),
		[currentDate, manualDate],
	);
});

test("Calendar List pages every eligible typed row in either order across Central midnight", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${alex}', 'person', 'Example First Partner'),
			('${casey}', 'person', 'Example Second Partner'),
			('${supplier}', 'company', 'Example Supply');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'joe', true), ('${casey}', 'dell', true);
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party_role (party_id, role) values ('${supplier}', 'vendor');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values ('research', 'Research');
		insert into deal (id, name, kind, owner_user_id) values ('${open}', 'Example Lease', 'lease', '${alex}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${open}', '2029-01-01', 'research');
		insert into next_step (id, deal_id, party_id, owner_party_id, what, due_on, hold_until, resolution)
		values
			('${id(100)}', '${open}', null, '${alex}', 'Held step', '2030-01-14', '2030-02-01', null),
			('${id(101)}', '${open}', null, '${casey}', 'Due today', '2030-01-15', null, null),
			('${id(103)}', '${open}', null, null, 'Unassigned step', null, null, null),
			('${id(104)}', null, '${supplier}', '${alex}', 'Vendor step', '2030-01-23', null, null),
			('${id(109)}', '${open}', null, '${alex}', 'Finished step', '2030-01-15', null, 'done');
		insert into next_step (id, deal_id, owner_party_id, item_title, item_bullets, source_ref, what, due_on)
		values
			('${id(99)}', '${open}', '${alex}', 'First tied step', '[]', 'example-first', 'Follow up', '2030-01-15'),
			('${id(102)}', '${open}', '${alex}', 'Second tied step', '[]', 'example-second', 'Follow up', '2030-01-15');
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${id(98)}', '${open}', 'other', '2030-01-15', 'Example contract'),
			('${id(101)}', '${open}', 'loi_expiry', '2030-01-15', 'Example contract'),
			('${id(105)}', '${open}', 'other', '2030-01-18', 'Example contract'),
			('${id(106)}', '${open}', 'other', '2030-01-28', 'Example contract'),
			('${id(107)}', '${open}', 'other', '2030-01-14', 'Example contract'),
			('${id(108)}', '${open}', 'other', '2030-01-15', 'Example proposal');
		set local engine.job = '';
		set local engine.user_id = '${alex}';
		update critical_date set status = 'open' where id <> '${id(108)}';
		commit;`);

	const midnight = "2030-01-15T06:00:00Z";
	const read = (params: string, now = midnight) => {
		const input = parseCalendarList(new URLSearchParams(params));
		assert.ok(!("status" in input));
		return nextTransaction(fixture.connectionString, "read", (tx) =>
			readCalendarList(tx, alex, input, now),
		);
	};
	const item = (kind: string, n: number, label: string) => [kind, id(n), label];
	const step = (n: number, label: string) => item("next_step", n, label);
	const critical = (n: number, label: string) =>
		item("critical_date", n, label);

	for (const group of ["time", "deal"]) {
		const rows = [];
		let params = `owner=both&group=${group}&limit=2`;
		let pageCount = 0;
		for (;;) {
			const page = await read(params);
			assert.ok("items" in page);
			assert.equal(page.as_of, "2030-01-15");
			assert.ok(page.items.length <= 2);
			rows.push(...page.items);
			pageCount++;
			if (!page.next_cursor) break;
			assert.ok(pageCount < 8, "the cursor advances on every page");
			params = `owner=both&group=${group}&limit=2&cursor=${page.next_cursor}`;
		}
		assert.equal(pageCount, 5);
		const label = group === "time" ? "Today" : "Example Lease";
		assert.deepEqual(
			rows.map((row) => [row.source_kind, row.id, row.group_label]),
			[
				step(100, group === "time" ? "Late" : label),
				critical(98, label),
				critical(101, label),
				step(99, label),
				step(101, label),
				step(102, label),
				critical(105, group === "time" ? "This week" : label),
				...(group === "time"
					? [
							step(104, "Next week"),
							critical(106, "Later"),
							step(103, "No date"),
						]
					: [
							critical(106, label),
							step(103, "Unassigned"),
							step(104, "Other records"),
						]),
			],
		);
		assert.equal(
			rows.find((row) => row.id === id(100))?.hold_until,
			"2030-02-01",
		);
		assert.deepEqual(
			rows
				.filter((row) => row.id === id(101))
				.map(({ beside, beside_source }) => [beside, beside_source]),
			[
				[`deal:${open}`, `critical_date:${id(101)}`],
				[`deal:${open}`, `next_step:${id(101)}`],
			],
		);
		assert.equal(
			rows.find((row) => row.id === id(104))?.beside,
			`vendor:${supplier}`,
		);
	}

	for (const [owner, expected] of [
		["joe", [100, 98, 101, 99, 102, 105, 104, 106]],
		["dell", [101]],
	] as const) {
		const page = await read(`owner=${owner}`);
		assert.ok("items" in page);
		assert.deepEqual(
			page.items.map((row) => row.id),
			expected.map(id),
		);
		assert.ok(page.items.every((row) => row.owner === owner));
	}

	const justBeforeMidnight = "2030-01-15T05:59:59.999Z";
	const beforeMidnight = await read("limit=2", justBeforeMidnight);
	assert.ok("items" in beforeMidnight && beforeMidnight.next_cursor);
	assert.equal(beforeMidnight.as_of, "2030-01-14");
	assert.deepEqual(
		beforeMidnight.items.map(({ source_kind, id, group_label }) => [
			source_kind,
			id,
			group_label,
		]),
		[critical(107, "Today"), step(100, "Today")],
	);
	const stale = await read(`cursor=${beforeMidnight.next_cursor}`);
	assert.ok("status" in stale);
	assert.equal(stale.status, 409);
});
