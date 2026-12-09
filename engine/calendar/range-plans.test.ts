import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readNextCalendarDates } from "../deals/calendar.ts";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { readCalendarMeetings } from "./range.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const client = id(3);
const attendeeOne = id(4);
const attendeeTwo = id(5);
const assistant = id(6);
const openDeal = id(10);
const secondDeal = id(11);
const property = id(20);
const tour = id(30);
const now = "2026-01-15T15:00:00Z";
const windowRange = { from: "2026-01-15", to: "2026-01-25" };

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into phase values ('research', 'Research');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Partner One', null),
			('${dell}', 'person', 'Example Partner Two', null),
			('${client}', 'company', 'Example Client Co', 'referral'),
			('${attendeeOne}', 'person', 'Dr. Example One', null),
			('${attendeeTwo}', 'person', 'Dr. Example Two', 'referral'),
			('${assistant}', 'person', 'Example Assistant', null);
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${assistant}', 'claude', default);
		insert into party_email (party_id, address, label, is_primary) values
			('${attendeeOne}', 'one@example.test', 'work', true),
			('${attendeeTwo}', 'two@example.test', 'work', true);
		insert into party_company (person_id, company_id) values
			('${attendeeOne}', '${client}');
		insert into party_role (party_id, role) values ('${client}', 'client'), ('${attendeeTwo}', 'client');
		insert into deal (id, name, owner_user_id) values
			('${openDeal}', 'Example Open Deal', '${joe}'),
			('${secondDeal}', 'Example Second Deal', '${dell}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${openDeal}', '2026-01-01T12:00:00Z', 'research'),
			('${secondDeal}', '2026-01-01T12:00:00Z', 'research');
		insert into deal_party (deal_id, party_id, role) values
			('${openDeal}', '${client}', 'client'),
			('${secondDeal}', '${attendeeTwo}', 'client');
		insert into property (id, address) values ('${property}', '100 Example Way');
		insert into tour_plan (id, deal_id, planned_on) values ('${tour}', '${openDeal}', '2026-01-18');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${tour}', '${property}', 1);
		insert into deal (id, name, owner_user_id)
			select md5('example-busy-deal-' || n)::uuid, 'Example Busy Deal ' || n, '${dell}'
			from generate_series(1, 30) n;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select md5('example-busy-deal-' || n)::uuid, '2026-01-01T12:00:00Z', 'research'
			from generate_series(1, 30) n;
		insert into tour_plan (id, deal_id, planned_on)
			select md5('example-busy-tour-' || n)::uuid, md5('example-busy-deal-' || n)::uuid, date '2026-03-01' + n % 10
			from generate_series(1, 30) n;
		insert into tour_stop (tour_plan_id, property_id, position)
			select md5('example-busy-tour-' || n)::uuid, '${property}', position
			from generate_series(1, 30) n, generate_series(1, 1 + n % 3) position;
		insert into critical_date (deal_id, kind, due_on, source)
			select md5('example-busy-deal-' || n)::uuid, 'other', date '2026-03-01' + n, 'Example date'
			from generate_series(1, 30) n;
		insert into calendar_agenda (user_id, observed_at, snapshot) values
			('${joe}', '2026-01-15T14:00:00Z', jsonb_build_object(
				'schema', 'carr-calendar-agenda.v1',
				'observed_at', '2026-01-15T14:00:00Z',
				'items', jsonb_build_array(jsonb_build_object(
					'title', 'Joe Lease Review',
					'start', '2026-01-15T16:00:00Z',
					'end', '2026-01-15T17:00:00Z',
					'attendees', jsonb_build_array(jsonb_build_object('name', 'Dr. Example One', 'email', 'one@example.test'))
				)),
				'follow_up_reviews', jsonb_build_array(),
				'warnings', jsonb_build_array()
			)),
			('${dell}', '2026-01-15T14:00:00Z', jsonb_build_object(
				'schema', 'carr-calendar-agenda.v1',
				'observed_at', '2026-01-15T14:00:00Z',
				'items', jsonb_build_array(jsonb_build_object(
					'title', 'Dell Solo Meeting',
					'start', '2026-01-16T16:00:00Z',
					'end', '2026-01-16T17:00:00Z',
					'attendees', jsonb_build_array()
				)),
				'follow_up_reviews', jsonb_build_array(),
				'warnings', jsonb_build_array()
			));
		commit;
		analyze;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("Calendar meetings range avoids SAVEPOINT statements on the hot path and batches partner reads", async () => {
	const joeRun = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readCalendarMeetings(tx, joe, windowRange, now),
		(statement) => /^\s*(with|select)\b/i.test(statement.sql),
	);
	assert.ok("meetings" in joeRun.result);
	const savepoints = joeRun.queries.filter((q) => /savepoint/i.test(q.sql));
	assert.equal(
		savepoints.length,
		0,
		`expected 0 SAVEPOINT statements on hot path, got ${savepoints.length}`,
	);
	assert.ok(
		joeRun.queries.length <= 4,
		`expected <= 4 statements on hot path, got ${joeRun.queries.length}`,
	);

	// Exact parity and partner visibility.
	const dellRun = await readWithPlans(
		readerUrl,
		dell,
		(tx) => readCalendarMeetings(tx, dell, windowRange, now),
		() => false,
	);
	assert.deepEqual(dellRun.result, joeRun.result);
	assert.deepEqual(
		joeRun.result.meetings.map((m) => [
			m.partner,
			m.state,
			m.items.map((i) => [i.title, i.context_label, i.open_url]),
		]),
		[
			["dell", "ready", [["Dell Solo Meeting", null, null]]],
			[
				"joe",
				"ready",
				[["Joe Lease Review", "Example Open Deal", `/deals?deal=${openDeal}`]],
			],
		],
	);
	assert.equal(joeRun.result.tours.state, "ready");
	assert.deepEqual(
		joeRun.result.tours.items.map((item) => item.id),
		[tour],
	);
});

test("Calendar meetings and tours degrade independently when table grants are revoked", async () => {
	const healthy = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readCalendarMeetings(tx, joe, windowRange, now),
		() => false,
	);
	assert.ok("meetings" in healthy.result);

	await db.query("revoke select on calendar_agenda from engine_reader");
	try {
		const noAgendas = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readCalendarMeetings(tx, joe, windowRange, now),
			() => false,
		);
		assert.ok("meetings" in noAgendas.result);
		assert.deepEqual(
			noAgendas.result.meetings.map((m) => [m.partner, m.state, m.reason]),
			[
				[
					"dell",
					"unavailable",
					"Example Partner Two's meetings could not be loaded.",
				],
				[
					"joe",
					"unavailable",
					"Example Partner One's meetings could not be loaded.",
				],
			],
		);
		assert.deepEqual(noAgendas.result.tours, healthy.result.tours);
	} finally {
		await db.query("grant select on calendar_agenda to engine_reader");
	}

	await db.query("revoke select on tour_plan from engine_reader");
	try {
		const noTours = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readCalendarMeetings(tx, joe, windowRange, now),
			() => false,
		);
		assert.ok("meetings" in noTours.result);
		assert.deepEqual(noTours.result.meetings, healthy.result.meetings);
		assert.deepEqual(noTours.result.tours, {
			state: "unavailable",
			reason: "Planned tours could not be loaded.",
			items: [],
		});
	} finally {
		await db.query("grant select on tour_plan to engine_reader");
	}

	await db.query("revoke select on party_email from engine_reader");
	try {
		const noMatches = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readCalendarMeetings(tx, joe, windowRange, now),
			() => false,
		);
		assert.ok("meetings" in noMatches.result);
		// Dell has no attendee emails so Dell stays ready while Joe falls back cleanly.
		assert.deepEqual(noMatches.result.meetings[0], healthy.result.meetings[0]);
		assert.deepEqual(
			[
				noMatches.result.meetings[1]?.partner,
				noMatches.result.meetings[1]?.state,
				noMatches.result.meetings[1]?.reason,
			],
			[
				"joe",
				"unavailable",
				"Example Partner One's meetings could not be loaded.",
			],
		);
		assert.deepEqual(noMatches.result.tours, healthy.result.tours);
	} finally {
		await db.query("grant select on party_email to engine_reader");
	}

	const toursOnlyRange = { from: "2026-01-16", to: "2026-01-25" };
	for (const table of ["deal", "deal_state"]) {
		await db.query(`revoke select on ${table} from engine_reader`);
		try {
			const degraded = await readWithPlans(
				readerUrl,
				joe,
				(tx) => readCalendarMeetings(tx, joe, windowRange, now),
				() => false,
			);
			assert.ok("meetings" in degraded.result);
			// Dell has no attendee emails so Dell stays ready while Joe's matches and tours isolate cleanly.
			assert.deepEqual(degraded.result.meetings[0], healthy.result.meetings[0]);
			assert.deepEqual(
				[
					degraded.result.meetings[1]?.partner,
					degraded.result.meetings[1]?.state,
					degraded.result.meetings[1]?.reason,
				],
				[
					"joe",
					"unavailable",
					"Example Partner One's meetings could not be loaded.",
				],
			);
			assert.deepEqual(degraded.result.tours, {
				state: "unavailable",
				reason: "Planned tours could not be loaded.",
				items: [],
			});

			// With zero attendee emails in range, readMeetingMatches does not run; TOUR_TABLES alone must guard tours.
			const toursOnly = await readWithPlans(
				readerUrl,
				joe,
				(tx) => readCalendarMeetings(tx, joe, toursOnlyRange, now),
				() => false,
			);
			assert.ok("meetings" in toursOnly.result);
			assert.deepEqual(
				toursOnly.result.meetings.map((m) => [m.partner, m.state]),
				[
					["dell", "ready"],
					["joe", "empty"],
				],
			);
			assert.deepEqual(toursOnly.result.tours, {
				state: "unavailable",
				reason: "Planned tours could not be loaded.",
				items: [],
			});
		} finally {
			await db.query(`grant select on ${table} to engine_reader`);
		}
	}
});

test("Calendar tours and critical dates read each table once, not once per open deal", async () => {
	const runs = [
		await readWithPlans(
			readerUrl,
			joe,
			(tx) =>
				readCalendarMeetings(
					tx,
					joe,
					{ from: "2026-03-01", to: "2026-03-14" },
					now,
				),
			(statement) => /\btour_plan\b/.test(statement.sql),
		),
		await readWithPlans(
			readerUrl,
			joe,
			(tx) => readNextCalendarDates(tx, joe, now),
			(statement) =>
				/^\s*select distinct\b.*\bcritical_date\b/s.test(statement.sql),
		),
	];
	const [tours, dates] = runs;
	assert.ok(tours && "tours" in tours.result);
	assert.equal(tours.result.tours.items.length, 30);
	assert.deepEqual(
		tours.result.tours.items.map((item) => item.stop_count).sort(),
		[...Array(10).fill(1), ...Array(10).fill(2), ...Array(10).fill(3)],
	);
	assert.ok(dates && "critical_dates" in dates.result);
	assert.equal(dates.result.critical_dates.length, 30);
	for (const run of runs) {
		assert.equal(run.plans.length, 1);
		const repeated = run.plans
			.flatMap((plan) => [...planNodes(plan)])
			.filter((node) => node["Relation Name"] && node["Actual Loops"] > 2)
			.map((node) => `${node["Relation Name"]} x${node["Actual Loops"]}`);
		assert.deepEqual(repeated, []);
	}
});
