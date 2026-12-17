import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { readCalendarMeetings } from "../calendar/range.ts";
import {
	homeUpdateScope,
	readHomeUpdates,
} from "../home-inbox-reviews-updates.ts";
import { datedPartnerSteps, stepTargetFields } from "../home-steps.ts";
import { readHomeToday, readMeetings } from "../home-today.ts";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { readCalendarList, readNextCalendarDates } from "./calendar.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const client = id(3);
const attendee = id(4);
const property = id(5);
const openDeal = id(6);
const parkedDeal = id(7);
const closedDeal = id(8);
const invoicedDeal = id(9);
const openChecklistStep = id(10);
const openUpdate = id(11);
const parkedUpdate = id(12);
const dellUpdate = id(13);
const openCriticalDate = id(14);
const parkedCriticalDate = id(15);
const closedCriticalDate = id(16);
const buildingStep = id(17);
const parkedDealStep = id(18);
const closedDealStep = id(19);
const openTour = id(20);
const parkedTour = id(21);
const closedTour = id(22);
const closedExecutionDate = id(23);

const HEAVY_BOARD_TABLES = new Set([
	"activity_about",
	"client_brand",
	"invoice_email",
	"national_account",
	"national_account_owner",
]);

const now = "2026-01-15T15:00:00Z";
const today = "2026-01-15";

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase values
			('negotiation', 'Negotiation'),
			('closed', 'Closed'),
			('dead', 'Dead');
		insert into role values ('client', 'Client'), ('client_contact', 'Client contact');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Partner One'),
			('${dell}', 'person', 'Example Partner Two'),
			('${client}', 'company', 'Example Client Co'),
			('${attendee}', 'person', 'Example Attendee');
		update party set how_found = 'referral' where id = '${client}';
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		set local engine.user_id = '${joe}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id, owner_user_id) values ('${client}', '${joe}');
		insert into party_email (party_id, address, label, is_primary) values
			('${attendee}', 'attendee@example.test', 'work', true);
		insert into property (id, name, address) values
			('${property}', 'Example Plaza', '100 Example Ave');
		insert into deal (id, name, owner_user_id) values
			('${openDeal}', 'Example Open Deal', '${joe}'),
			('${closedDeal}', 'Example Closed Deal', '${joe}'),
			('${invoicedDeal}', 'Example Invoiced Deal', '${joe}');
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${parkedDeal}', 'Example Parked Deal', '${dell}', 'client_paused');
		insert into deal_party (deal_id, party_id, role) values
			('${openDeal}', '${client}', 'client'),
			('${parkedDeal}', '${client}', 'client'),
			('${closedDeal}', '${client}', 'client'),
			('${invoicedDeal}', '${client}', 'client'),
			('${openDeal}', '${attendee}', 'client_contact'),
			('${parkedDeal}', '${attendee}', 'client_contact'),
			('${closedDeal}', '${attendee}', 'client_contact');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${openDeal}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${parkedDeal}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${closedDeal}', '2026-01-02T12:00:00Z', 'closed'),
			('${invoicedDeal}', '2026-01-01T12:00:00Z', 'negotiation');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values
			('${invoicedDeal}', '2026-01-03');
		insert into deal_property (deal_id, property_id) values
			('${openDeal}', '${property}'),
			('${closedDeal}', '${property}');
		insert into next_step (id, deal_id, what, item_title, source_ref, owner_party_id, due_on) values
			('${openChecklistStep}', '${openDeal}', 'Check lease draft', 'Lease draft', 'example-checklist', '${joe}', '2026-01-14');
		insert into next_step (id, property_id, what, owner_party_id, due_on) values
			('${buildingStep}', '${property}', 'Call property manager', '${joe}', '2026-01-15');
		insert into next_step (id, deal_id, what, owner_party_id, due_on) values
			('${parkedDealStep}', '${parkedDeal}', 'Check parked deal', '${joe}', '2026-01-15'),
			('${closedDealStep}', '${closedDeal}', 'Check closed deal', '${joe}', '2026-01-15');
		insert into tour_plan (id, deal_id, planned_on) values
			('${openTour}', '${openDeal}', '2026-01-18'),
			('${parkedTour}', '${parkedDeal}', '2026-01-19'),
			('${closedTour}', '${closedDeal}', '2026-01-20');
		insert into tour_stop (tour_plan_id, property_id, position) values
			('${openTour}', '${property}', 1),
			('${parkedTour}', '${property}', 1),
			('${closedTour}', '${property}', 1);
		insert into home_update (id, user_id, deal_id, kind, what, checklist_item_ref, due_on) values
			('${openUpdate}', '${joe}', '${openDeal}', 'update', 'Checklist item due', 'deal-item:${openChecklistStep}', '2026-01-14'),
			('${parkedUpdate}', '${joe}', '${parkedDeal}', 'update', 'Parked item due', 'deal-item:${openChecklistStep}', '2026-01-14'),
			('${dellUpdate}', '${dell}', '${openDeal}', 'update', 'Partner update', 'deal-item:${openChecklistStep}', '2026-01-14');
		insert into critical_date (id, deal_id, kind, due_on, status, source) values
			('${openCriticalDate}', '${openDeal}', 'loi_expiry', '2026-01-20', 'proposed', 'partner'),
			('${parkedCriticalDate}', '${parkedDeal}', 'loi_expiry', '2026-01-21', 'proposed', 'partner'),
			('${closedCriticalDate}', '${closedDeal}', 'lease_end', '2026-01-22', 'proposed', 'partner'),
			('${closedExecutionDate}', '${closedDeal}', 'loi_expiry', '2026-01-23', 'proposed', 'partner');
		set local engine.job = '';
		update critical_date set status = 'open'
			where id in ('${openCriticalDate}', '${parkedCriticalDate}', '${closedCriticalDate}', '${closedExecutionDate}');
		set local engine.job = 'old_system';
		insert into calendar_agenda (user_id, observed_at, snapshot) values (
			'${joe}', '2026-01-15T14:00:00Z',
			jsonb_build_object(
				'schema', 'carr-calendar-agenda.v1',
				'observed_at', '2026-01-15T14:00:00Z',
				'items', jsonb_build_array(
					jsonb_build_object(
						'title', 'Example Check-In',
						'start', '2026-01-15T16:00:00Z',
						'end', '2026-01-15T17:00:00Z',
						'organizer', jsonb_build_object('name', 'Example Attendee', 'email', 'attendee@example.test'),
						'attendees', jsonb_build_array()
					)
				),
				'follow_up_reviews', jsonb_build_array(),
				'warnings', jsonb_build_array()
			)
		);
		create temporary table noise_deals on commit drop as
			select md5('example noise deal ' || n)::uuid as id, n from generate_series(1, 200) n;
		insert into deal (id, name, owner_user_id)
			select id, 'Example Noise Deal ' || n, '${joe}' from noise_deals;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select id, '2026-01-01T12:00:00Z', 'negotiation' from noise_deals;
		commit;
		analyze;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

// Meeting prep reads only the linked deals' activity, which activity_about_by_deal serves at scale.
const linkedDealsOnly = (node: Parameters<typeof planNodes>[0]) =>
	node["Relation Name"] === "activity_about" &&
	[node["Index Cond"], node.Filter].some((cond) =>
		cond?.startsWith("(deal_id = ANY ("),
	);

function assertNoHeavyScans(
	label: string,
	plans: Parameters<typeof planNodes>[0][],
	maxPhaseLoops: number,
	allowed: (node: Parameters<typeof planNodes>[0]) => boolean = () => false,
) {
	const tables = new Set<string>();
	const phaseLoops: number[] = [];
	for (const plan of plans) {
		for (const node of planNodes(plan)) {
			if (node["Relation Name"] && !allowed(node))
				tables.add(node["Relation Name"]);
			if (
				node["Node Type"] === "Limit" &&
				[...planNodes(node)].some(
					(child) => child["Relation Name"] === "deal_phase_change",
				)
			) {
				phaseLoops.push(node["Actual Loops"]);
			}
		}
	}
	for (const forbidden of HEAVY_BOARD_TABLES) {
		assert.equal(
			tables.has(forbidden),
			false,
			`${label} should not scan ${forbidden}`,
		);
	}
	assert.ok(
		phaseLoops.every((loops) => loops <= maxPhaseLoops),
		`${label} deal_phase_change loops (${phaseLoops.join(",")}) exceeded ${maxPhaseLoops}`,
	);
}

test("Updates read and unread count avoid full board scans and keep partner isolation", async () => {
	const joeRun = await readWithPlans(
		readerUrl,
		joe,
		async (tx) => {
			const updates = await readHomeUpdates(tx, joe, 100, "updates");
			const { rows } = await sql<{ unread_count: number }>`
				select count(*)::int as unread_count from next_partner.home_update u
				where ${homeUpdateScope(tx, sql`${joe}::uuid`)} and u.read_at is null
			`.execute(tx);
			return { updates, unread_count: rows[0]?.unread_count ?? 0 };
		},
		() => true,
	);
	assertNoHeavyScans("Updates", joeRun.plans, 4);
	assert.deepEqual(
		joeRun.result.updates.map((u) => u.source_id),
		[openUpdate],
	);
	assert.equal(joeRun.result.unread_count, 1);

	const dellRun = await readWithPlans(
		readerUrl,
		dell,
		(tx) => readHomeUpdates(tx, dell, 100, "updates"),
		() => true,
	);
	assert.deepEqual(
		dellRun.result.map((u) => u.source_id),
		[dellUpdate],
	);
});

test("Home meetings and stepTargetFields avoid full board scans and preserve parked open deals", async () => {
	const meetingsRun = await readWithPlans(
		readerUrl,
		joe,
		(tx) =>
			readMeetings(
				tx,
				joe,
				{
					today,
					now_at: now,
					from_at: "2026-01-15T06:00:00Z",
					until_at: "2026-01-16T06:00:00Z",
				},
				false,
			),
		() => true,
	);
	assertNoHeavyScans("Home meetings", meetingsRun.plans, 6);
	assert.equal(meetingsRun.result.state, "ready");
	assert.deepEqual(
		meetingsRun.result.items[0]?.possible_deals.map((d) => d.id),
		[openDeal, parkedDeal],
	);

	const stepRun = await readWithPlans(
		readerUrl,
		joe,
		async (tx) => {
			const { rows } = await sql<{
				id: string;
				building_deal_id: string | null;
			}>`
				select s.id, ${stepTargetFields(tx, sql`${today}::date`)}
				${datedPartnerSteps(sql`${now}::timestamptz`)}
				and s.id = ${buildingStep}::uuid
			`.execute(tx);
			return rows;
		},
		() => true,
	);
	assertNoHeavyScans("stepTargetFields", stepRun.plans, 4);
	assert.equal(stepRun.result[0]?.building_deal_id, openDeal);
});

test("Calendar dates and list avoid full board scans and include confirmed post-close dates on won deals but not their execution dates", async () => {
	const datesRun = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextCalendarDates(tx, joe, now),
		() => true,
	);
	assertNoHeavyScans("Calendar dates", datesRun.plans, 6);
	assert.ok("critical_dates" in datesRun.result);
	assert.deepEqual(
		datesRun.result.critical_dates.map((d) => d.id),
		[openCriticalDate, closedCriticalDate],
	);

	const listRun = await readWithPlans(
		readerUrl,
		dell,
		(tx) =>
			readCalendarList(
				tx,
				dell,
				{ owner: "both", group: "time", limit: 50 },
				now,
			),
		() => true,
	);
	assertNoHeavyScans("Calendar list", listRun.plans, 6);
	assert.ok("items" in listRun.result);
	assert.deepEqual(
		listRun.result.items
			.filter((item) => item.source_kind === "critical_date")
			.map((item) => item.id),
		[openCriticalDate, closedCriticalDate],
	);
});

test("Home Today and Calendar meetings/tours avoid full board scans and preserve parked vs ended deal semantics", async () => {
	const explainSelect = (statement: { sql: string }) =>
		/^\s*(with|select)\b/i.test(statement.sql);
	const todayRun = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readHomeToday(tx, joe, "all", now),
		explainSelect,
	);
	assertNoHeavyScans("Home Today", todayRun.plans, 8, linkedDealsOnly);
	assert.ok("reminders" in todayRun.result);
	const upcoming = new Map(
		todayRun.result.reminders.upcoming.map((item) => [item.id, item]),
	);
	assert.equal(upcoming.get(parkedDealStep)?.deal_ended, undefined);
	assert.equal(upcoming.get(closedDealStep)?.deal_ended, true);
	assert.equal(upcoming.get(buildingStep)?.open_url, `/deals?deal=${openDeal}`);

	const rangeRun = await readWithPlans(
		readerUrl,
		dell,
		(tx) =>
			readCalendarMeetings(
				tx,
				dell,
				{ from: "2026-01-15", to: "2026-01-25" },
				now,
			),
		explainSelect,
	);
	assertNoHeavyScans("Calendar range", rangeRun.plans, 8);
	assert.ok("tours" in rangeRun.result);
	assert.deepEqual(
		rangeRun.result.tours.items.map((tour) => tour.id),
		[openTour, parkedTour],
	);
});
