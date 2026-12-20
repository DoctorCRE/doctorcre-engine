import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import { Hono } from "hono";
import { sql } from "kysely";
import {
	RADAR_INGEST_VERSION,
	type RadarIngestItem,
} from "../shared/territory-radar.ts";
import { docRoutes } from "./doc.ts";
import { readHomeInbox } from "./home-inbox.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import {
	opportunityDatabase,
	weeklyFixture as weekly,
} from "./opportunities/fixture.ts";
import {
	readOpportunityProfile,
	readOpportunityReminders,
} from "./opportunities/week.ts";
import { isArguments } from "./save-door.ts";
import { saveRadarBatch } from "./territory-radar/ingest.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save, writerUrl } = doorTest();
const owner = randomUUID();
const other = randomUUID();
const client = randomUUID();
const contact = randomUUID();
const deal = randomUUID();
const call = randomUUID();
const ordinary = randomUUID();
const meeting = randomUUID();
const proposal = randomUUID();
const meetingDeal = randomUUID();
const lostDeal = randomUUID();
const otherDealStep = randomUUID();
const completedDealStep = randomUUID();
const building = randomUUID();
const sharedBuilding = randomUUID();
const buildingStep = randomUUID();
const completedBuildingStep = randomUUID();
const sharedBuildingStep = randomUUID();
const followUp = randomUUID();
const held = randomUUID();
const leaseReminder = randomUUID();
const pastLeaseReminder = randomUUID();
const completed = randomUUID();
const completedWithoutTime = randomUUID();
const completedEightDaysAgo = randomUUID();
const canceled = randomUUID();
const otherStep = randomUUID();
const formerlyHidden = randomUUID();
const path = "home/inbox";
const reader = { HOME_INBOX_READ_SCHEMA: "next" };
const user = { user: "example-partner" };
const titleCharacters = new Intl.Segmenter("en", { granularity: "grapheme" });

async function seedHome(db: ReturnType<typeof doorTest>["db"]) {
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('vendor', 'Vendor'), ('lead', 'Lead'), ('client', 'Client');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'), ('${other}', 'person', 'Other Partner'),
			('${client}', 'company', 'Example Dental'), ('${contact}', 'person', 'Dr. Example');
		insert into app_user (id, slug) values ('${owner}', '${user.user}'), ('${other}', 'other-partner');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental, Springfield', '${owner}');
		insert into deal (id, name, owner_user_id) values ('${meetingDeal}', 'Example Renewal', '${owner}');
		insert into deal (id, name, owner_user_id) values ('${lostDeal}', 'Example Lost Deal', '${owner}');
		insert into phase (slug, label) values ('dead', 'Dead');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
			values ('${lostDeal}', now(), 'dead', 'Client withdrew');
		insert into property (id, address) values
			('${building}', '100 Example Way'), ('${sharedBuilding}', '200 Example Way');
		insert into deal_property (deal_id, property_id) values
			('${deal}', '${building}'), ('${lostDeal}', '${building}'),
			('${deal}', '${sharedBuilding}'), ('${meetingDeal}', '${sharedBuilding}');
		insert into activity (id, kind, happened_at, from_party_id, summary) values
			('${call}', 'call', '2026-11-17 22:30+00', '${contact}', 'Discussed the suite.'),
			('${meeting}', 'meeting', '2026-11-17 17:00+00', '${contact}', 'Discussed renewal.');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		insert into next_step (id, deal_id, owner_party_id, what, item_title, source_ref, call_activity_id, call_evidence_quote)
			values ('${followUp}', '${deal}', '${owner}', 'Call Dr. Example about the second-floor suite', 'Call about suite',
				'call-example', '${call}', 'Please send the floor plan.');
		insert into next_step (id, party_id, owner_party_id, what, due_on, hold_until, resolution, done_at, resolution_reason) values
			('${ordinary}', '${client}', '${owner}', 'Send the lease', '2026-11-19', null, null, null, null),
			('${held}', '${contact}', '${owner}', 'HOLD — Call about the suite', null, '2999-04-01', null, null, null),
			('${completed}', '${client}', '${owner}', 'Check the budget', null, null, 'done', now() - interval '1 hour', null),
			('${completedWithoutTime}', '${client}', '${owner}', 'Review the floor plan', null, null, 'done', null, null),
			('${completedEightDaysAgo}', '${client}', '${owner}', 'Confirm the suite number', null, null, 'done', now() - interval '8 days', null),
			('${canceled}', '${client}', '${owner}', 'Tour the suite', null, null, 'cancelled', null, 'Client paused'),
			('${otherStep}', '${client}', '${other}', 'Arrange a tour', null, null, null, null, null);
		insert into next_step (id, deal_id, owner_party_id, what)
			values ('${formerlyHidden}', '${deal}', '${owner}', 'Check the lease term'),
				('${otherDealStep}', '${meetingDeal}', '${other}', 'Confirm the renewal terms');
		insert into next_step (id, deal_id, owner_party_id, what, due_on, item_title, source_ref, created_at) values
			('${leaseReminder}', '${deal}', '${owner}',
				'Lease event — Example Dental, Springfield, est. December 1, 2026. Last window before leverage is gone.',
				'2026-11-19', 'Lease event', 'lease-example', '2026-11-21T12:00Z'),
			('${pastLeaseReminder}', '${deal}', '${owner}',
				'Lease event — Example Dental, Springfield, est. October 1, 2026. The estimated renewal window has passed. Confirm renewal plans.',
				'2026-11-19', 'Lease event', 'past-lease-example', '2026-11-21T12:00Z');
		insert into next_step (id, deal_id, owner_party_id, what, resolution, done_at) values
			('${completedDealStep}', '${meetingDeal}', '${other}', 'Check the renewal budget', 'done', now());
		insert into next_step (id, property_id, owner_party_id, what, resolution, done_at) values
			('${buildingStep}', '${building}', '${other}', 'Check the building access', null, null),
			('${completedBuildingStep}', '${building}', '${other}', 'Confirm the suite', 'done', now()),
			('${sharedBuildingStep}', '${sharedBuilding}', '${other}', 'Check the site plan', null, null);
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until) values
			('${owner}', '${ordinary}', 'snoozed', '2999-01-01T00:00Z'),
			('${owner}', '${held}', 'snoozed', '2000-01-01T00:00Z');
		insert into public.actor (id, slug, kind, display_name) values ('${owner}', '${user.user}', 'human', 'Example Partner');
		insert into outside_id (source, value, party_id) values ('old_system', '${owner}', '${owner}');
		insert into public.next_action (id, subject_type, subject_id, owner_id, description, status, created_by)
			values ('${formerlyHidden}', 'deal', '${deal}', '${owner}', 'Check the lease term', 'open', '${owner}');
		insert into ops.home_inbox_disposition (actor_id, item_id, disposition, snoozed_until, source_version, material_version, updated_at)
			values ('${owner}', 'next_action:${formerlyHidden}', 'settled', null, '1', 'm', '2026-10-04');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${proposal}', 'next_step', '${meeting}', 'meeting', 'The meeting started at 2026-11-06T01:00:00Z.',
				'old_system', '${meetingDeal}', 'Check renewal dates on Thursday 2026-11-05', '${owner}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		update proposal set status = 'accepted' where id = '${proposal}';
		commit;`);
	const copyPreferences = await readSchema("copy-preferences.sql");
	await db.query(`begin; ${copyPreferences}; commit;`);
}
before(async () => {
	await setup();
	await seedHome(db);
});
async function homeFixture(t: TestContext) {
	const fixture = doorTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	await seedHome(fixture.db);
	return fixture;
}
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function inbox(caller = user) {
	const response = await request(caller, path, { method: "GET" }, reader);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result) && Array.isArray(result.items));
	assert.partialDeepStrictEqual(result, {
		ok: true,
		schema_version: "home-inbox.v5",
		home_mark_drop: true,
		home_proposal_drop: true,
		truncated: false,
	});
	assert.equal(Object.hasOwn(result, "auto_settle_enabled"), false);
	const items = result.items.filter(isArguments);
	for (const item of items) {
		assert.ok(typeof item.title === "string");
		assert.ok([...titleCharacters.segment(item.title)].length <= 90);
		assert.equal(Object.hasOwn(item, "auto_settled"), false);
		assert.equal(Object.hasOwn(item, "explicit_unsettle"), false);
	}
	return new Map(items.map((item) => [item.source_id, item]));
}

test("dashboard counts only eligible cards and separates waiting from deal and vendor reminders", async (t) => {
	const { db, request } = await homeFixture(t);
	const viewer = randomUUID();
	const dashboardDeal = randomUUID();
	const [vendor, lead, sleepingLead, client] = Array.from(
		{ length: 4 },
		randomUUID,
	);
	const [
		open,
		dueToday,
		future,
		held,
		done,
		vendorStep,
		leadStep,
		sleepingLeadStep,
		clientStep,
		buildingTask,
		checklist,
		feedback,
		note,
		review,
		reviewedStep,
	] = Array.from({ length: 15 }, randomUUID);
	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${viewer}', 'person', 'Dashboard Viewer'), ('${vendor}', 'company', 'Example Surveyors'),
			('${lead}', 'person', 'Example Lead'), ('${sleepingLead}', 'person', 'Another Example Lead'),
			('${client}', 'company', 'Example Company');
		update party set how_found = 'referral' where id in ('${lead}', '${sleepingLead}');
		insert into app_user (id, slug, is_account_partner) values ('${viewer}', 'partner_a', true);
		insert into party_role (party_id, role, stage) values
			('${vendor}', 'vendor', null), ('${lead}', 'lead', 'new'), ('${sleepingLead}', 'lead', 'new'),
			('${lead}', 'client', null);
		insert into deal (id, name, owner_user_id) values ('${dashboardDeal}', 'Example Dashboard Deal', '${viewer}');
		insert into deal_party (deal_id, party_id, role) values ('${dashboardDeal}', '${lead}', 'client');
		insert into phase (slug, label) values ('touring', 'Touring');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dashboardDeal}', '2026-01-02', 'touring');
		insert into commission (deal_id, expected) values ('${dashboardDeal}', 18500.25), ('${deal}', 42000);
		insert into space_need (id, deal_id, name, created_at, min_sf, max_sf) values
			('00000000-0000-4000-8000-000000000001', '${dashboardDeal}', 'Earlier tie', '2026-01-01', 1500, 2500),
			('00000000-0000-4000-8000-000000000002', '${dashboardDeal}', 'Selected range', '2026-01-01', 2000.5, null),
			('00000000-0000-4000-8000-000000000003', '${dashboardDeal}', 'Unspecified size', '2026-01-02', null, null);
		with day as (select (now() at time zone 'America/Chicago')::date as today)
		insert into next_step (id, owner_party_id, deal_id, party_id, what, due_on, hold_until, item_title, source_ref, resolution, done_at)
		select v.id::uuid, '${viewer}', v.deal_id::uuid, v.party_id::uuid,
			'Check the plan', day.today + days, day.today + hold, v.title, v.src,
			v.resolution, case when v.resolution = 'done' then now() end
		from day cross join (values
			('${open}', '${dashboardDeal}', null, -3, null, 'Check Site Plan', 'present', null),
			('${dueToday}', '${dashboardDeal}', null, 0, null, 'Check Site Plan', 'today', null),
			('${future}', '${dashboardDeal}', null, 1, null, 'Confirm Site Visit', 'future', null),
			('${held}', '${meetingDeal}', null, null, 2, null, null, null),
			('${done}', '${deal}', null, -2, null, null, null, 'done'),
			('${vendorStep}', null, '${vendor}', -1, null, null, null, null),
			('${leadStep}', null, '${lead}', -2, null, null, null, null),
			('${sleepingLeadStep}', null, '${sleepingLead}', 0, 1, null, null, null),
			('${clientStep}', null, '${client}', -2, null, null, null, null)
		) v(id, deal_id, party_id, days, hold, title, src, resolution);
		insert into next_step (id, property_id, owner_party_id, what, due_on)
			values ('${buildingTask}', '${sharedBuilding}', '${viewer}', 'Check site access',
				(now() at time zone 'America/Chicago')::date - 2);
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until) values
			('${viewer}', '${sleepingLeadStep}', 'snoozed', '2999-01-01');
		insert into home_update (user_id, deal_id, what, created_at)
			select '${viewer}', '${deal}', 'Informational update ' || g, now() + interval '1 hour'
			from generate_series(1, 1001) g;
		insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on)
			values ('${checklist}', '${viewer}', '${deal}', 'Check the plans', 'survey/item', '2001-01-01');
		insert into home_update (user_id, deal_id, what, checklist_item_ref, due_on)
			select '${viewer}', deal_id, what, 'deal-item:' || id, due_on
			from next_step where id in ('${open}', '${future}');
		insert into home_update (id, user_id, deal_id, kind, property_id, what)
			values ('${feedback}', '${viewer}', '${deal}', 'tour_feedback', '${building}', 'Parking felt tight');
		insert into activity (id, kind, happened_at, summary)
			values ('${note}', 'note', now(), 'The site plan was checked.');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${dashboardDeal}');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const caller = { user: "partner_a" };
	const read = async (contract = "") => {
		const response = await request(
			caller,
			`${path}?view=dashboard${contract && `&contract=${contract}`}`,
			{ method: "GET" },
			reader,
		);
		assert.equal(response.status, 200);
		const result: unknown = await response.json();
		assert.ok(
			isArguments(result) &&
				isArguments(result.reminders) &&
				isArguments(result.waiting),
		);
		assert.equal(result.schema_version, contract || "home-inbox.v5");
		const group = (value: Record<string, unknown>) => {
			assert.ok(Array.isArray(value.items));
			assert.equal(value.count, value.items.length);
			const items = new Map(
				value.items.filter(isArguments).map((card) => [card.source_id, card]),
			);
			assert.equal(items.size, value.count);
			return items;
		};
		return {
			reminders: group(result.reminders),
			waiting: group(result.waiting),
			inbox: isArguments(result.inbox) ? group(result.inbox) : null,
		};
	};
	const { reminders, waiting } = await read();
	assert.deepEqual(
		new Set(reminders.keys()),
		new Set([
			open,
			dueToday,
			vendorStep,
			leadStep,
			buildingTask,
			checklist,
			feedback,
		]),
	);
	assert.deepEqual([...waiting.keys()], [held]);
	// The lead is also the client on one active deal, so its task joins Home with that deal's context.
	assert.partialDeepStrictEqual(reminders.get(leadStep), {
		deal_id: null,
		display_deal: { id: dashboardDeal, name: "Example Dashboard Deal" },
		days_late: 2,
	});
	assert.partialDeepStrictEqual(reminders.get(open), {
		item_id: `next_action:${open}`,
		card_id: `next_action:${open}`,
		open_url: `/deals?deal=${dashboardDeal}&focus=next-step&step=${open}`,
		days_late: 3,
		late_label: "3 days late",
	});
	assert.partialDeepStrictEqual(reminders.get(vendorStep), {
		days_late: 1,
		late_label: "1 day late",
	});
	assert.partialDeepStrictEqual(reminders.get(dueToday), {
		item_id: `next_action:${dueToday}`,
		days_late: null,
		late_label: null,
	});
	assert.partialDeepStrictEqual(reminders.get(buildingTask), {
		days_late: null,
		late_label: null,
		open_url: null,
	});
	assert.partialDeepStrictEqual(reminders.get(feedback), {
		open_url: `/deals?deal=${deal}&property=${building}`,
	});
	assert.partialDeepStrictEqual(waiting.get(held), {
		waiting_reason: "On hold",
		primary_action: null,
		days_late: null,
	});
	assert.equal(waiting.get(held)?.returns_at, waiting.get(held)?.hold_until);
	const next = await read();
	assert.deepEqual([...next.reminders.values()], [...reminders.values()]);
	assert.deepEqual([...next.waiting.values()], [...waiting.values()]);
	assert.equal(next.inbox, null);

	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${viewer}', true);
		insert into next_step (id, deal_id, owner_party_id, what, due_on)
			values ('${reviewedStep}', '${dashboardDeal}', '${viewer}', 'Check the plan',
				(now() at time zone 'America/Chicago')::date - 2);
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id, next_step_id, evidence)
			values ('${review}', 'next_step_done', '${note}', 'note', 'old_system', '${dashboardDeal}', '${reviewedStep}', 'The site plan was checked.');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const split = await read("home-inbox.v6");
	assert.deepEqual(
		new Set(split.reminders.keys()),
		new Set([open, dueToday, vendorStep, leadStep, buildingTask, checklist]),
	);
	assert.deepEqual(new Set(split.inbox?.keys()), new Set([review, feedback]));
	const stakes = {
		deal_phase: "Touring",
		estimated_fee: 18500.25,
		target_size_min_sf: 2000.5,
		target_size_max_sf: null,
	};
	assert.partialDeepStrictEqual(split.reminders.get(open), stakes);
	assert.partialDeepStrictEqual(split.reminders.get(checklist), {
		estimated_fee: 42000,
	});
	assert.partialDeepStrictEqual(split.waiting.get(held), {
		deal_phase: null,
		estimated_fee: null,
		target_size_min_sf: null,
		target_size_max_sf: null,
	});
	assert.equal(
		Object.hasOwn(split.reminders.get(vendorStep) ?? {}, "estimated_fee"),
		false,
	);
	assert.partialDeepStrictEqual(split.inbox?.get(review), {
		...stakes,
		item_id: `next_action:${reviewedStep}`,
		kind_label: "Task",
		tile: "inbox",
	});
	assert.ok(
		[...split.reminders.values()].every((card) => card.tile === "reminders"),
	);
	assert.deepEqual(
		[...split.waiting.values()],
		[{ ...waiting.get(held), task_category: "Deals", contact: null }],
	);
	const merged = await read();
	assert.equal(
		merged.reminders.size,
		split.reminders.size + (split.inbox?.size ?? 0),
	);

	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${viewer}', true);
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
			values ('${viewer}', '${reviewedStep}', 'snoozed', '2999-01-01');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const snoozed = await read("home-inbox.v6");
	assert.equal(snoozed.inbox?.has(review), false);
	assert.partialDeepStrictEqual(snoozed.waiting.get(reviewedStep), {
		waiting_reason: "Snoozed",
		tile: "inbox",
	});
});

test("a call step names the matching relationship role only in its caption", async (t) => {
	const { db, request } = await homeFixture(t);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-11-18T18:00Z"),
	});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party_role (party_id, role) values ('${contact}', 'vendor'); commit;`);
	const response = await request(
		user,
		`${path}?view=dashboard&contract=home-inbox.v6`,
		{ method: "GET" },
		reader,
	);
	const result: unknown = await response.json();
	assert.ok(
		isArguments(result) &&
			isArguments(result.reminders) &&
			Array.isArray(result.reminders.items),
	);
	const card = result.reminders.items
		.filter(isArguments)
		.find((item) => item.source_id === followUp);
	assert.match(String(card?.why), /Call with Vendor yesterday\./);
	assert.partialDeepStrictEqual(card?.source_activity, {
		contact: "Dr. Example",
		quote: "Please send the floor plan.",
	});
});

test("the v6 dashboard keeps call follow-ups in Reminders and refuses a contract on the flat list", async () => {
	const response = await request(
		user,
		`${path}?view=dashboard&contract=home-inbox.v6`,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result) && isArguments(result.reminders));
	assert.ok(Array.isArray(result.reminders.items));
	assert.partialDeepStrictEqual(
		result.reminders.items.find(
			(card) => isArguments(card) && card.source_id === followUp,
		),
		{ kind_label: "Call follow-up", tile: "reminders" },
	);
	for (const query of [
		"contract=home-inbox.v6",
		"view=dashboard&contract=home-inbox.v5",
	]) {
		const refused = await request(
			user,
			`${path}?${query}`,
			{ method: "GET" },
			reader,
		);
		assert.equal(refused.status, 400);
	}
});

test("v6 Home lists the partner's ten most overdue quiet leads and vendors with their last contact", async (t) => {
	const { db, request } = await homeFixture(t);
	const leads = Array.from({ length: 11 }, randomUUID);
	const [vendor, otherLead] = [randomUUID(), randomUUID()];
	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name, how_found) values
			('${vendor}', 'company', 'Example Quiet Vendor', 'referral'),
			('${otherLead}', 'person', 'Example Other Lead', 'referral');
		insert into party (id, kind, name, how_found)
			select id::uuid, 'person', 'Example Quiet Lead ' || n, 'referral'
			from unnest('{${leads}}'::text[]) with ordinality l(id, n);
		insert into party_role (party_id, role, stage, owner_user_id, created_at)
			select id::uuid, 'lead', 'new', '${owner}', '2020-01-01 18:00+00'::timestamptz + (n - 1) * interval '1 day'
			from unnest('{${leads}}'::text[]) with ordinality l(id, n);
		insert into party_role (party_id, role, stage, owner_user_id, created_at) values
			('${otherLead}', 'lead', 'new', '${other}', '2019-01-01 18:00+00');
		insert into party_role (party_id, role, owner_user_id, created_at) values
			('${vendor}', 'vendor', '${owner}', '2019-01-01 18:00+00');
		with contact as (
			insert into activity (kind, happened_at, summary)
			values ('meeting', '2020-01-01 19:00+00', 'Toured the suite.') returning id
		)
		insert into activity_about (activity_id, party_id) select id, '${leads[0]}' from contact;
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const response = await request(
		user,
		`${path}?view=dashboard&contract=home-inbox.v6`,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result) && Array.isArray(result.quiet_follow_ups));
	const quiet = result.quiet_follow_ups.filter(isArguments);
	assert.deepEqual(
		quiet.map((row) => row.subject_id),
		[vendor, ...leads.slice(0, 9)],
	);
	assert.partialDeepStrictEqual(quiet.slice(0, 2), [
		{
			subject_type: "vendor",
			contact: { kind: "company", name: "Example Quiet Vendor" },
			party_id: vendor,
			name: "Example Quiet Vendor",
			owner: user.user,
			last_contact_on: null,
			last_contact_kind: null,
			last_contact_summary: null,
			due_on: "2019-04-01",
			open_url: `/relationships?node=party:${vendor}`,
		},
		{
			subject_type: "lead",
			party_id: leads[0],
			name: "Example Quiet Lead 1",
			last_contact_on: "2020-01-01",
			last_contact_kind: "meeting",
			last_contact_summary: "Toured the suite.",
			due_on: "2020-02-15",
			open_url: `/leads?lead=${leads[0]}`,
		},
	]);
	assert.ok(
		quiet.every(
			(row, i) =>
				typeof row.days_overdue === "number" &&
				row.days_overdue >= Number(quiet[i + 1]?.days_overdue ?? 0),
		),
	);
});

test("dashboard shows each copy of a follow-up once and keeps distinct steps apart", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-11-18T18:00Z"),
	});
	const viewer = randomUUID();
	const [maya, sam, lee, pat, otherPat, kim, ana, gus] = Array.from(
		{ length: 8 },
		randomUUID,
	);
	const [jobMaya, jobSam, otherMeeting, partnerLee, patStep, otherPatStep] =
		Array.from({ length: 6 }, randomUUID);
	const [firstVisit, secondVisit, visitMeeting] = Array.from(
		{ length: 3 },
		randomUUID,
	);
	const kimProposal = randomUUID();
	const anaProposal = randomUUID();
	const subject =
		"Quarterly planning review for the Example Dental expansion and parking";
	const meetingWording = `Follow up on the Oct 27 meeting: ${subject}`;
	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${viewer}', 'person', 'Copy Viewer'),
			('${maya}', 'person', 'Maya Example'), ('${sam}', 'person', 'Sam Example'),
			('${lee}', 'person', 'Lee Example'), ('${pat}', 'person', 'Pat Example'),
			('${otherPat}', 'person', 'Pat Example'), ('${kim}', 'person', 'Kim Example'),
			('${ana}', 'person', 'Ana Example'), ('${gus}', 'person', 'Gus Example');
		insert into app_user (id, slug) values ('${viewer}', 'copy-viewer');
		insert into party_role (party_id, role)
			select id, 'vendor' from party where id in
				('${maya}', '${sam}', '${lee}', '${pat}', '${otherPat}', '${kim}', '${ana}', '${gus}');
		insert into next_step (id, party_id, owner_party_id, what, created_at) values
			('${jobMaya}', '${maya}', '${viewer}', '${meetingWording}', '2026-10-28T12:00Z'),
			('${jobSam}', '${sam}', '${viewer}', '${meetingWording}', '2026-10-28T13:00Z'),
			('${otherMeeting}', '${gus}', '${viewer}', 'Follow up on the Oct 28 meeting: ${subject}', '2026-10-29T12:00Z');
		insert into activity (id, kind, happened_at, from_party_id, summary)
			values ('${visitMeeting}', 'meeting', '2026-11-03 16:00+00', '${kim}', 'Site visit.');
		insert into activity_about (activity_id, party_id) values ('${visitMeeting}', '${kim}'), ('${visitMeeting}', '${ana}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id) values
			('${kimProposal}', 'next_step', '${visitMeeting}', 'meeting', 'Asked for the site plan.', 'old_system', '${kim}', 'Send the site plan', '${viewer}'),
			('${anaProposal}', 'next_step', '${visitMeeting}', 'meeting', 'Asked for the site plan.', 'old_system', '${ana}', 'Send the site plan', '${viewer}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${viewer}', true);
		update proposal set status = 'accepted' where id in ('${kimProposal}', '${anaProposal}');
		insert into next_step (id, party_id, owner_party_id, what) values
			('${partnerLee}', '${lee}', '${viewer}', '${meetingWording}'),
			('${patStep}', '${pat}', '${viewer}', 'Send the floor plan'),
			('${otherPatStep}', '${otherPat}', '${viewer}', 'Send the floor plan');
		insert into next_step (id, property_id, owner_party_id, what, created_at) values
			('${firstVisit}', '${building}', '${viewer}', '${meetingWording}', '2026-10-28T12:00Z'),
			('${secondVisit}', '${building}', '${viewer}', '${meetingWording}', '2026-10-28T13:00Z');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const response = await request(
		{ user: "copy-viewer" },
		`${path}?view=dashboard`,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(
		isArguments(result) &&
			isArguments(result.reminders) &&
			Array.isArray(result.reminders.items),
	);
	const cards = new Map(
		result.reminders.items
			.filter(isArguments)
			.map((card) => [card.source_id, card]),
	);
	const [visitLead] = [kimProposal, anaProposal].toSorted();
	const covers = (id: string | undefined) => {
		const { covers } = cards.get(id) ?? {};
		assert.ok(Array.isArray(covers));
		return covers.filter(isArguments).map((cover) => cover.action_id);
	};
	assert.deepEqual(
		new Set(cards.keys()),
		new Set([
			jobSam,
			jobMaya,
			otherMeeting,
			partnerLee,
			patStep,
			otherPatStep,
			secondVisit,
			visitLead,
		]),
	);
	// No meeting is recorded on job-written steps, so their identical wording on two records stays two cards.
	for (const [step, name] of [
		[jobSam, "Sam Example"],
		[jobMaya, "Maya Example"],
	] as const)
		assert.partialDeepStrictEqual(cards.get(step), {
			covers: [
				{ item_id: `next_action:${step}`, action_id: step, record_name: name },
			],
			merged_source_ids: [step],
		});
	assert.partialDeepStrictEqual(cards.get(visitLead), {
		title: "Follow up on the Nov 3 meeting",
		why: "Send the site plan. Asked for the site plan. Meeting on Nov 3.",
	});
	assert.deepEqual(
		new Set(covers(visitLead)),
		new Set([kimProposal, anaProposal]),
	);
	assert.deepEqual(cards.get(visitLead)?.merged_source_ids, covers(visitLead));
	assert.partialDeepStrictEqual(cards.get(secondVisit), {
		title:
			"Follow up on the Oct 27 meeting: Quarterly planning review for the Example Dental…",
	});
	assert.deepEqual(covers(secondVisit), [secondVisit, firstVisit]);
	for (const single of [otherMeeting, partnerLee, patStep, otherPatStep])
		assert.deepEqual(covers(single), [single]);
	assert.partialDeepStrictEqual(cards.get(patStep), {
		title: "Send the floor plan",
		covers: [{ record_name: "Pat Example" }],
	});
});

test("same words and date with different purposes stay two cards while true copies share one", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-11-18T18:00Z"),
	});
	const viewer = randomUUID();
	const [owed, chase, copy] = Array.from({ length: 3 }, randomUUID);
	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${viewer}', 'person', 'Purpose Viewer');
		insert into app_user (id, slug) values ('${viewer}', 'purpose-viewer');
		insert into next_step (id, property_id, owner_party_id, what, due_on, purpose, created_at) values
			('${owed}', '${building}', '${viewer}', 'Send the example plan', '2026-11-17', 'fulfill', '2026-11-01T12:00Z'),
			('${chase}', '${building}', '${viewer}', 'Send the example plan', '2026-11-17', 'follow_up', '2026-11-01T13:00Z'),
			('${copy}', '${building}', '${viewer}', 'Send the example plan', '2026-11-17', 'follow_up', '2026-11-01T14:00Z');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const response = await request(
		{ user: "purpose-viewer" },
		`${path}?view=dashboard`,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result));
	const cards = Object.values(result)
		.filter(isArguments)
		.flatMap((group) => (Array.isArray(group.items) ? group.items : []))
		.filter(isArguments)
		.filter((card) => [owed, chase, copy].some((id) => id === card.action_id));
	assert.deepEqual(
		cards.map(({ action_id, purpose, draft_intent, merged_source_ids }) => ({
			action_id,
			purpose,
			draft_intent,
			merged_source_ids,
		})),
		[
			{
				action_id: owed,
				purpose: "fulfill",
				draft_intent: undefined,
				merged_source_ids: [owed],
			},
			{
				action_id: copy,
				purpose: "follow_up",
				draft_intent: "chase",
				merged_source_ids: [copy, chase],
			},
		].sort(
			(a, b) =>
				cards.findIndex((c) => c.action_id === a.action_id) -
				cards.findIndex((c) => c.action_id === b.action_id),
		),
	);
});

test("copies share a card only in one Home state and on one record whatever their origin", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-11-18T18:00Z"),
	});
	const { db, request } = await homeFixture(t);
	const viewer = randomUUID();
	const dee = randomUUID();
	const eve = randomUUID();
	const fay = randomUUID();
	const gil = randomUUID();
	const hal = randomUUID();
	const ivy = randomUUID();
	const lunch = randomUUID();
	const snoozeMeeting = randomUUID();
	const holdMeeting = randomUUID();
	const reviewMeeting = randomUUID();
	const siteMeeting = randomUUID();
	const reviewedDeal = randomUUID();
	const plainDeal = randomUUID();
	const site = randomUUID();
	const deeStep = randomUUID();
	const eveStep = randomUUID();
	const fayStep = randomUUID();
	const gilStep = randomUUID();
	const halStep = randomUUID();
	const ivyStep = randomUUID();
	const reviewedStep = randomUUID();
	const plainStep = randomUUID();
	const meetingSiteStep = randomUUID();
	const partnerSiteStep = randomUUID();
	const people = [dee, eve, fay, gil, hal, ivy];
	const suggestion = (
		id: string,
		meeting: string,
		record: string,
		what: string,
	) =>
		`('${id}', 'next_step', '${meeting}', 'meeting', 'Raised in the meeting.', 'old_system', ${record}, '${what}', '${viewer}')`;
	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${viewer}', 'person', 'State Viewer'),
			${people.map((id, n) => `('${id}', 'person', 'State Example ${n}')`).join(", ")};
		insert into app_user (id, slug, is_account_partner) values ('${viewer}', 'partner_a', true);
		insert into party_role (party_id, role) select id, 'vendor' from party where id in (${people.map((id) => `'${id}'`).join(", ")});
		insert into deal (id, name, owner_user_id) values
			('${reviewedDeal}', 'Example Review Deal', '${viewer}'), ('${plainDeal}', 'Example Plain Deal', '${viewer}');
		insert into property (id, address) values ('${site}', '300 Example Way');
		insert into activity (id, kind, happened_at, from_party_id, summary) values
			('${lunch}', 'meeting', '2026-11-05 18:00+00', '${dee}', 'Lunch.'),
			('${snoozeMeeting}', 'meeting', '2026-11-06 18:00+00', '${dee}', 'Snooze.'),
			('${holdMeeting}', 'meeting', '2026-11-07 18:00+00', '${dee}', 'Hold.'),
			('${reviewMeeting}', 'meeting', '2026-11-08 18:00+00', '${dee}', 'Review.'),
			('${siteMeeting}', 'meeting', '2026-11-09 18:00+00', '${dee}', 'Site.');
		insert into activity_about (activity_id, party_id) values
			('${lunch}', '${dee}'), ('${lunch}', '${eve}'), ('${snoozeMeeting}', '${fay}'), ('${snoozeMeeting}', '${gil}'),
			('${holdMeeting}', '${hal}'), ('${holdMeeting}', '${ivy}');
		insert into activity_about (activity_id, deal_id) values ('${reviewMeeting}', '${reviewedDeal}'), ('${reviewMeeting}', '${plainDeal}');
		insert into activity_about (activity_id, property_id) values ('${siteMeeting}', '${site}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id) values
			${suggestion(deeStep, lunch, `'${dee}'`, "Lunch")}, ${suggestion(eveStep, lunch, `'${eve}'`, "Lunch")},
			${suggestion(fayStep, snoozeMeeting, `'${fay}'`, "Send the plan")}, ${suggestion(gilStep, snoozeMeeting, `'${gil}'`, "Send the plan")},
			${suggestion(halStep, holdMeeting, `'${hal}'`, "Send the plan")}, ${suggestion(ivyStep, holdMeeting, `'${ivy}'`, "Send the plan")};
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id) values
			${suggestion(reviewedStep, reviewMeeting, `'${reviewedDeal}'`, "Send the plan")},
			${suggestion(plainStep, reviewMeeting, `'${plainDeal}'`, "Send the plan")};
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, property_id, what, owner_party_id) values
			${suggestion(meetingSiteStep, siteMeeting, `'${site}'`, "Send the plan")};
		select set_config('engine.job', '', true), set_config('engine.user_id', '${viewer}', true);
		update proposal set status = 'accepted' where owner_party_id = '${viewer}';
		insert into next_step (id, property_id, owner_party_id, what) values ('${partnerSiteStep}', '${site}', '${viewer}', 'Send the plan');
		update next_step set hold_until = '2999-01-01' where id = '${ivyStep}';
		update next_step set due_on = '2026-11-01' where id in ('${reviewedStep}', '${plainStep}');
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until) values ('${viewer}', '${gilStep}', 'snoozed', '2999-01-01');
		select set_config('engine.job', 'old_system', true);
		insert into proposal (kind, activity_id, activity_kind, next_step_id, deal_id, evidence, proposed_by_job) values
			('next_step_done', '${reviewMeeting}', 'meeting', '${reviewedStep}', '${reviewedDeal}', 'The plan was sent.', 'old_system');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const response = await request(
		{ user: "partner_a" },
		`${path}?view=dashboard`,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result));
	const cards = new Map(
		[result.reminders, result.waiting].flatMap((list) =>
			isArguments(list) && Array.isArray(list.items)
				? list.items.filter(isArguments).map((card) => [card.item_id, card])
				: [],
		),
	);
	const card = (id: string | undefined) => cards.get(`next_action:${id}`);
	const covers = (id: string | undefined) => {
		const covering = card(id);
		assert.ok(covering && Array.isArray(covering.covers), `card for ${id}`);
		const ids = covering.covers
			.filter(isArguments)
			.map((cover) => cover.action_id);
		assert.deepEqual(covering.merged_source_ids, ids);
		return new Set(ids);
	};
	const [lunchLead] = [deeStep, eveStep].toSorted();
	assert.partialDeepStrictEqual(card(lunchLead), {
		title: "Follow up on the Nov 5 meeting",
		why: "Lunch. Raised in the meeting. Meeting on Nov 5.",
	});
	assert.deepEqual(covers(lunchLead), new Set([deeStep, eveStep]));
	for (const single of [fayStep, gilStep, halStep, ivyStep, plainStep])
		assert.deepEqual(covers(single), new Set([single]));
	assert.equal(card(gilStep)?.disposition, "snoozed");
	assert.equal(card(fayStep)?.disposition, "inbox");
	assert.equal(card(ivyStep)?.section, "held");
	assert.equal(card(reviewedStep)?.primary_action, "Review completion");
	assert.equal(card(reviewedStep)?.covers, undefined);
	assert.equal(card(plainStep)?.primary_action, "Mark done");
	const siteLead = card(partnerSiteStep) ? partnerSiteStep : meetingSiteStep;
	assert.partialDeepStrictEqual(card(siteLead), { title: "Send the plan" });
	assert.deepEqual(
		covers(siteLead),
		new Set([partnerSiteStep, meetingSiteStep]),
	);
});

test("switch off leaves the inbox on CARR and the read refuses a caller-supplied actor", async () => {
	assert.equal((await request(user, path, { method: "GET" })).status, 404);
	assert.equal(
		(
			await request(
				user,
				`${path}?actor=other-partner`,
				{ method: "GET" },
				reader,
			)
		).status,
		403,
	);
});

test("Home reads a partner's steps, holds, completion and marks", async () => {
	const items = await inbox();
	assert.deepEqual(
		{
			completionWithoutTime: items.has(completedWithoutTime),
			completionEightDaysAgo: items.has(completedEightDaysAgo),
		},
		{ completionWithoutTime: false, completionEightDaysAgo: false },
	);
	assert.deepEqual(
		new Set(items.keys()),
		new Set([
			ordinary,
			followUp,
			held,
			completed,
			formerlyHidden,
			proposal,
			leaseReminder,
			pastLeaseReminder,
		]),
	);
	assert.partialDeepStrictEqual(items.get(ordinary), {
		item_id: `next_action:${ordinary}`,
		title: "Send the lease",
		primary_action: "Mark done",
		context_label: "Example Dental",
		due_on: "2026-11-19",
		open_url: `/relationships?node=party:${client}&step=${ordinary}`,
		section: "snoozed",
		snoozed_until: "2999-01-01T00:00:00.000Z",
		action_id: ordinary,
	});
	assert.partialDeepStrictEqual(items.get(held), {
		section: "held",
		hold_until: "2999-04-01T05:00:00.000Z",
		snoozed_until: null,
	});
	assert.partialDeepStrictEqual(items.get(completed), {
		source_state: "done",
		disposition: "inbox",
		section: "done",
	});
	assert.equal(typeof items.get(completed)?.completed_at, "string");
	assert.partialDeepStrictEqual(items.get(formerlyHidden), {
		disposition: "inbox",
		section: "inbox",
	});
	assert.equal(
		(
			await db.query("select from home_mark where next_step_id = $1", [
				formerlyHidden,
			])
		).rowCount,
		0,
	);

	const otherItems = await inbox({ user: "other-partner" });
	assert.deepEqual(
		new Set(otherItems.keys()),
		new Set([
			otherStep,
			otherDealStep,
			completedDealStep,
			buildingStep,
			completedBuildingStep,
			sharedBuildingStep,
		]),
	);
	assert.equal(otherItems.get(otherStep)?.section, "inbox");
});

test("A held follow-up explains the saved hold", async () => {
	assert.partialDeepStrictEqual((await inbox()).get(held), {
		title: "Call about the suite",
		why: "Held until Apr 1, 2999.",
	});
});

test("A lease reminder shows its saved title and full instruction", async () => {
	assert.partialDeepStrictEqual((await inbox()).get(leaseReminder), {
		title: "Lease event",
		why: "Lease event — Example Dental, Springfield, est. December 1, 2026. Last window before leverage is gone. Set Nov 21, 2026.",
		due_on: "2026-11-19",
	});
});

test("A long lease reminder keeps both the event and the saved instruction", async () => {
	assert.partialDeepStrictEqual((await inbox()).get(pastLeaseReminder), {
		title: "Lease event",
		why: "Lease event — Example Dental, Springfield, est. October 1, 2026. The estimated renewal window has passed. Confirm renewal plans. Set Nov 21, 2026.",
		due_on: "2026-11-19",
	});
});

test("a call follow-up appears once with its call, deal and evidence", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-11-18T18:00Z"),
	});
	const item = (await inbox()).get(followUp);
	assert.ok(item);
	assert.equal(Object.hasOwn(item, "source_ref"), false);
	assert.partialDeepStrictEqual(item, {
		item_id: `capture_post_call_action:${followUp}`,
		title: "Call about suite",
		why: "Call Dr. Example about the second-floor suite. Please send the floor plan. Call with Dr. Example yesterday.",
		primary_action: "Mark done",
		kind_label: "Call follow-up",
		section: "inbox",
		open_url: `/calls?session=${call}`,
		deal_id: deal,
		action_id: followUp,
		merged_source_ids: [followUp],
		source_activity: {
			kind: "call",
			id: call,
			happened_at: "2026-11-17T22:30:00.000Z",
			contact: "Dr. Example",
			summary: "Discussed the suite.",
			quote: "Please send the floor plan.",
		},
	});
});

test("a step created by a suggestion keeps the meeting source", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-11-18T18:00Z"),
	});
	assert.partialDeepStrictEqual((await inbox()).get(proposal), {
		title: "Check renewal dates on Thursday, Nov 5, 2026",
		why: "The meeting started at Nov 5, 2026, 7:00 PM. Meeting yesterday.",
		source_activity: { kind: "meeting", id: meeting },
	});
});

test("Home keeps separate vendor follow-ups from the same meeting", async () => {
	const steps = ["Amber", "Birch", "Cedar", "Dawn"].map((name, index) => ({
		id: randomUUID(),
		party: randomUUID(),
		name,
		what: `Planning meeting: Call ${name}${index === 0 ? " (T-041)" : ""}`,
	}));
	await db.query(`begin; select set_config('engine.job', 'old_system', true);`);
	for (const step of steps) {
		await db.query(
			"insert into party (id, kind, name) values ($1, 'company', $2)",
			[step.party, step.name],
		);
		await db.query(
			"insert into party_role (party_id, role) values ($1, 'vendor')",
			[step.party],
		);
		await db.query(
			"insert into next_step (id, party_id, owner_party_id, what, due_on) values ($1, $2, $3, $4, '2026-11-19')",
			[step.id, step.party, other, step.what],
		);
	}
	await db.query("commit");
	const items = await inbox({ user: "other-partner" });
	for (const step of steps) {
		assert.partialDeepStrictEqual(items.get(step.id), {
			title: `Planning meeting: Call ${step.name}`,
			open_url: `/relationships?node=party:${step.party}&step=${step.id}`,
		});
	}
});

test("Home keeps undated steps and cleans their titles without rewriting saved wording", async () => {
	const examples = (
		[
			["L-223: **Call** about the suite", "Call about the suite"],
			[
				"Email about the report (V-ABC-012), then call.",
				"Email about the report, then call.",
			],
			["T-3 months — Confirm lease timing", "Confirm lease timing"],
			[
				"Check in with Example Vendor (T-137).",
				"Check in with Example Vendor.",
			],
			["Review the floor plan [loop #25]", "Review the floor plan"],
			[
				"Call (L-223, due Friday) about the suite",
				"Call (due Friday) about the suite",
			],
			[
				"Call (due Friday, C-026) about the suite",
				"Call (due Friday) about the suite",
			],
			[
				"Call (— if available) about the suite",
				"Call (— if available) about the suite",
			],
			[
				"Review the [plan](https://example.test/plan) with _the client_.",
				"Review the plan (https://example.test/plan) with the client.",
			],
			["Draft the lease amendment", "Draft the lease amendment"],
			[
				"Schedule the next check-in with the office manager",
				"Schedule the next check-in with the office manager",
			],
			["Schedule the next follow-up", "Schedule the next follow-up"],
			["L-456 — Timing", "Timing"],
			[
				"Review follow-up: Refer a broker to Maya Reed",
				"Refer a broker to Maya Reed",
			],
			["NONE — Check in after June", "Check in after June"],
			["C-026", ""],
		] as const
	).map(([what, title]) => ({
		id: randomUUID(),
		party: randomUUID(),
		what,
		title,
	}));
	await db.query(`begin; select set_config('engine.job', 'old_system', true);`);
	for (const { id, party, what } of examples) {
		await db.query(
			"insert into party (id, kind, name) values ($1, 'company', 'Example Vendor')",
			[party],
		);
		await db.query(
			"insert into party_role (party_id, role) values ($1, 'vendor')",
			[party],
		);
		await db.query(
			"insert into next_step (id, party_id, owner_party_id, what, created_at) values ($1, $2, $3, $4, '2026-11-17T12:00Z')",
			[id, party, other, what],
		);
	}
	await db.query("commit");
	const response = await request(
		{ user: "other-partner" },
		path,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result) && Array.isArray(result.items));
	const items = result.items.filter(isArguments);
	for (const example of examples) {
		assert.partialDeepStrictEqual(
			items.filter((item) => item.source_id === example.id),
			[
				{
					title: example.title || "Next step",
					why: "Set Nov 17, 2026.",
					primary_action: "Mark done",
					due_on: null,
					open_url: `/relationships?node=party:${example.party}&step=${example.id}`,
				},
			],
		);
		assert.deepEqual(
			(
				await db.query("select what, status from next_step where id = $1", [
					example.id,
				])
			).rows,
			[{ what: example.what, status: "open" }],
		);
	}
	assert.equal(Object.hasOwn(result, "unexplained_step_count"), false);
});

const longAction =
	"Confirm the accessibility requirements for the proposed suite with the landlord and ask for the revised drawing in writing";
const accentedAction =
	"Send the revised plan to Rene\u0301e at Example Lost Deal with the extra icons 📐 📍 📎 🗂 🏢 🔑";
for (const [scenario, what, title] of [
	[
		"a long step with two sentences",
		`Send the site plan. ${longAction}.`,
		"Send the site plan. Confirm the accessibility requirements for the proposed suite with…",
	],
	[
		"a long instruction",
		longAction,
		"Confirm the accessibility requirements for the proposed suite with the landlord and ask…",
	],
	[
		"an initial in a long instruction",
		"Send the revised floor plan to Á. Morgan and include the accessibility notes from the most recent walkthrough",
		"Send the revised floor plan to Á. Morgan and include the accessibility notes from the…",
	],
	[
		"a long call with common abbreviations",
		`Call Dr. Example and Mr. Reed at St. Example Inc. about the plan. ${longAction}.`,
		"Call Dr. Example and Mr. Reed at St. Example Inc. about the plan. Confirm the…",
	],
	[
		"a call from the office",
		"Call from the office at noon",
		"Call from the office at noon",
	],
	[
		"a forwarded email",
		"Forward the email from Morgan to the landlord",
		"Forward the email from Morgan to the landlord",
	],
	[
		"a copied sender label",
		"Email from Morgan Example",
		"Email from Morgan Example",
	],
	[
		"a copied receipt label",
		"Email received from Morgan",
		"Email received from Morgan",
	],
	[
		"a step starting with Forward",
		"Forward the revised floor plan to Morgan",
		"Forward the revised floor plan to Morgan",
	],
	[
		"a short step with two sentences",
		"Call Á. Morgan. Confirm the date.",
		"Call Á. Morgan. Confirm the date.",
	],
	["copied wording with an ellipsis", "Send the plan...", "Send the plan..."],
	[
		"a copied status label",
		"Follow-up set for Morgan Example",
		"Follow-up set for Morgan Example",
	],
	[
		"stacked copied prefixes",
		"REVIEWER DECIDE: review follow-up: Send the plan",
		"Send the plan",
	],
	["an action with an accented name and emoji", accentedAction, accentedAction],
] as const) {
	test(`Home keeps the saved wording across title and why for ${scenario}`, async () => {
		const step = randomUUID();
		await db.query("begin");
		try {
			await db.query("select set_config('engine.job', 'old_system', true)");
			await db.query(
				"insert into next_step (id, deal_id, owner_party_id, what) values ($1, $2, $3, $4)",
				[step, lostDeal, other, what],
			);
			await db.query("commit");
			const card = (await inbox({ user: "other-partner" })).get(step);
			assert.ok(card);
			assert.equal(card.title, title);
			assert.ok(typeof card.why === "string");
			const firstWords = title.endsWith("…") ? what : "Set ";
			assert.ok(card.why.startsWith(firstWords), card.why);
		} finally {
			await db.query("rollback");
			await db.query("begin");
			await db.query("select set_config('engine.job', 'old_system', true)");
			await db.query("delete from next_step where id = $1", [step]);
			await db.query("commit");
		}
	});
}

test("the focused deal step names its creator and source after a later edit", async () => {
	await db.query(`begin;
		select set_config('engine.user_id', '${other}', true);
		update next_step set due_on = '2026-12-02' where id = '${proposal}';
	commit;`);
	const response = await request(
		user,
		`deals/${meetingDeal}`,
		{ method: "GET" },
		{
			DEALS_READ_SCHEMA: "next",
		},
	);
	assert.equal(response.status, 200);
	const page: unknown = await response.json();
	assert.ok(isArguments(page) && Array.isArray(page.next_actions));
	const step: unknown = page.next_actions.find(
		(row: unknown) => isArguments(row) && row.id === proposal,
	);
	assert.ok(isArguments(step) && typeof step.set_at === "string");
	assert.partialDeepStrictEqual(step, {
		due_on: "2026-12-02",
		set_by: "Example Partner",
		set_from: "meeting",
	});
	assert.ok(Number.isFinite(Date.parse(step.set_at)));
});

test("Home shows a verified partner's first name as the step setter", async (t) => {
	const fixture = await homeFixture(t);
	const step = randomUUID();
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		update party set name = 'Joe Example' where id = '${owner}';
		update app_user set slug = 'joe', is_account_partner = true where id = '${owner}';
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		insert into next_step (id, deal_id, owner_party_id, what)
			values ('${step}', '${lostDeal}', '${owner}', 'Check the plan');
		commit;`);
	const response = await fixture.request(
		{ user: "joe" },
		path,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && Array.isArray(body.items));
	const card: unknown = body.items.find(
		(item: unknown) => isArguments(item) && item.source_id === step,
	);
	assert.ok(isArguments(card));
	assert.equal(card.why, "Set by Joe.");
});

test("each partner's Home link names their open step on the same deal", async () => {
	const ownerItems = await inbox();
	const otherItems = await inbox({ user: "other-partner" });
	assert.deepEqual(
		[
			ownerItems.get(proposal)?.open_url,
			otherItems.get(otherDealStep)?.open_url,
		],
		[
			`/deals?deal=${meetingDeal}&focus=next-step&step=${proposal}`,
			`/deals?deal=${meetingDeal}&focus=next-step&step=${otherDealStep}`,
		],
	);
	assert.equal(
		otherItems.get(completedDealStep)?.open_url,
		`/deals?deal=${meetingDeal}&focus=next-step&step=${completedDealStep}`,
	);
});

test("open and done building-only steps link to their building's sole open deal", async () => {
	const items = await inbox({ user: "other-partner" });
	assert.equal(items.get(buildingStep)?.open_url, `/deals?deal=${deal}`);
	assert.partialDeepStrictEqual(items.get(completedBuildingStep), {
		source_state: "done",
		disposition: "inbox",
		section: "done",
		open_url: `/deals?deal=${deal}`,
	});
	assert.equal(items.get(sharedBuildingStep)?.open_url, null);
});

test("a partner can undo their own current completion after reloading Home", async () => {
	const step = randomUUID();
	const party = randomUUID();
	await db.query(`begin;
		select set_config('engine.user_id', '${owner}', true);
		insert into party (id, kind, name) values ('${party}', 'person', 'Example Contact');
		insert into next_step (id, party_id, owner_party_id, what)
			values ('${step}', '${party}', '${owner}', 'Confirm sample terms');
		commit;`);
	const before = (await inbox()).get(step);
	const [status, receipt] = await save(user, `next-steps/${step}/end`, {
		idempotency_key: randomUUID(),
		base_version: before?.action_version,
		resolution: "done",
	});
	assert.equal(status, 200);
	const done = await inbox();
	assert.equal(done.get(completed)?.undo_completion, false);
	assert.partialDeepStrictEqual(done.get(step), {
		section: "done",
		action_version: receipt.change_id,
		undo_completion: true,
	});
	const [reopened] = await save(user, `next-steps/${step}/reopen`, {
		idempotency_key: randomUUID(),
		base_version: done.get(step)?.action_version,
	});
	assert.equal(reopened, 200);
	assert.partialDeepStrictEqual((await inbox()).get(step), {
		source_state: "needs_attention",
		undo_completion: false,
	});
});

test("covered Home names the other partner and exposes only exact ordinary shared steps", async (t) => {
	const [partnerA, partnerB] = [randomUUID(), randomUUID()];
	const [firstDeal, secondDeal, thirdDeal] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const [meeting, call, email] = [randomUUID(), randomUUID(), randomUUID()];
	const [ordinary, followUp, emailStep] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const secondOrdinary = randomUUID();
	const [draft, conversation, jobNotice] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const note = "Private mailbox evidence";
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'Example Partner A'), ('${partnerB}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		insert into party_email (party_id, address, label, is_primary) values ('${partnerA}', 'copy@example.test', 'work', true);
		insert into deal (id, name, owner_user_id) values
			('${firstDeal}', 'Example First Deal', '${partnerB}'),
			('${secondDeal}', 'Example Second Deal', '${partnerB}'),
			('${thirdDeal}', 'Example Third Deal', '${partnerB}');
		insert into commission (deal_id, expected) values ('${firstDeal}', 24000);
		insert into activity (id, kind, happened_at) values
			('${meeting}', 'meeting', '2026-01-02T12:00Z'),
			('${call}', 'call', '2026-01-02T12:00Z'),
			('${email}', 'email', '2026-01-02T12:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', '<${email}@example.test>', 'sender@example.test', '${note}', '${note}');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partnerB}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${partnerB}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${email}', '${partnerB}', 'old_system', '${note}', '${note}', '${note}');
		insert into doc_conversation (id, owner_user_id) values ('${conversation}', '${partnerB}');
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
			values ('${conversation}', '${partnerB}', 1, '${randomUUID()}', 'example', 'Private Doc question', 'queued');
		insert into activity_about (activity_id, deal_id) values
			('${meeting}', '${firstDeal}'), ('${meeting}', '${secondDeal}'),
			('${meeting}', '${deal}'), ('${call}', '${secondDeal}');
		insert into home_update (id, user_id, deal_id, what)
			values ('${jobNotice}', '${partnerB}', '${firstDeal}', 'Private Home notice');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${ordinary}', 'next_step', '${meeting}', 'meeting', 'Discussed access.', 'old_system',
					'${firstDeal}', 'Send the floor plan', '${partnerB}'),
				('${followUp}', 'next_step', '${meeting}', 'meeting', 'Discussed access.', 'old_system',
					'${secondDeal}', 'Send the floor plan', '${partnerB}'),
				('${secondOrdinary}', 'next_step', '${meeting}', 'meeting', 'Discussed access.', 'old_system',
					'${deal}', 'Send the floor plan', '${partnerB}'),
				('${emailStep}', 'next_step', '${email}', 'email', '${note}', 'old_system',
					'${thirdDeal}', 'Check the suite', '${partnerB}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${partnerB}', true);
		update proposal set status = 'accepted' where id in ('${ordinary}', '${followUp}', '${secondOrdinary}', '${emailStep}');
		update next_step set call_activity_id = '${call}', call_evidence_quote = 'Check access' where id = '${followUp}';
		commit;`);
	const dashboard = `${path}?view=dashboard&contract=home-inbox.v6`;
	const caller = { user: "partner_a" };
	const otherCaller = { user: "partner_b" };
	const get = (route: string, session = caller) =>
		request(session, route, { method: "GET" }, reader);
	const readDashboard = async (route: string, session = caller) => {
		const response = await get(route, session);
		assert.equal(response.status, 200, await response.clone().text());
		return response.json<{
			cover?: { user_id: string; name: string };
			reminders: {
				count: number;
				items: {
					action_id: string;
					covers: {
						action_id: string;
						action_version: number;
						record_name: string;
					}[];
				}[];
			};
			inbox: { count: number; items: { item_id: string }[] };
			waiting: {
				count: number;
				items: { action_id: string; item_id?: string }[];
			};
		}>();
	};
	const own = await readDashboard(dashboard, otherCaller);
	const mixed = own.reminders.items.find((card) =>
		card.covers.some((copy) => copy.action_id === ordinary),
	);
	assert.deepEqual(
		mixed?.covers.map((copy) => copy.action_id).sort(),
		[ordinary, followUp, secondOrdinary].sort(),
	);
	assert.ok(
		own.inbox.items.some((item) => item.item_id === `reply_draft:${draft}`),
	);
	await db.query(`begin; select set_config('engine.user_id', '${partnerB}', true);
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${partnerB}', '${ordinary}', 'snoozed', '2999-01-01T00:00Z'); commit;`);
	const ownMarked = await readDashboard(dashboard, otherCaller);
	assert.ok(
		ownMarked.waiting.items.some((item) => item.action_id === ordinary),
	);
	const covered = await readDashboard(`${dashboard}&cover=other`);
	assert.deepEqual(covered.cover, {
		user_id: partnerB,
		name: "Example Partner B",
	});
	assert.deepEqual(covered.inbox, { count: 0, items: [] });
	assert.deepEqual(covered.waiting, { count: 0, items: [] });
	assert.deepEqual(
		covered.reminders.items
			.flatMap((item) => item.covers.map((copy) => copy.action_id))
			.sort(),
		[ordinary, secondOrdinary, emailStep].sort(),
	);
	const visible = covered.reminders.items.find((item) =>
		item.covers.some((copy) => copy.action_id === ordinary),
	);
	assert.deepEqual(
		visible?.covers.map((copy) => copy.action_id).sort(),
		[ordinary, secondOrdinary].sort(),
	);
	const exact = visible?.covers.find((copy) => copy.action_id === ordinary);
	assert.ok(exact && exact.action_version > 0);
	assert.partialDeepStrictEqual(exact, {
		action_id: ordinary,
		record_name: "Example First Deal",
	});
	for (const privateValue of [
		note,
		email,
		draft,
		jobNotice,
		"2999-01-01",
		followUp,
	]) {
		assert.ok(!JSON.stringify(covered).includes(privateValue), privateValue);
	}

	const exactPath = `home/cards/next_action:${ordinary}?cover=other`;
	const exactResult = await get(exactPath);
	assert.equal(exactResult.status, 200);
	assert.partialDeepStrictEqual(await exactResult.json(), {
		action_id: ordinary,
		covers: [exact],
		deal_phase: null,
		estimated_fee: 24000,
		target_size_min_sf: null,
		target_size_max_sf: null,
	});
	for (const route of [
		`home/cards/capture_post_call_action:${followUp}?cover=other`,
		`home/cards/reply_draft:${draft}?cover=other`,
		`home/cards/reply_draft:${draft}`,
		`deals/${firstDeal}/emails/${email}`,
	]) {
		const refused = await get(route);
		assert.equal(refused.status, 404, route);
		assert.doesNotMatch(await refused.text(), /Private mailbox evidence/);
	}
	const foreignDraft = await get(`reply-drafts/${draft}`);
	assert.equal(foreignDraft.status, 403);
	assert.doesNotMatch(await foreignDraft.text(), /Private mailbox evidence/);
	assert.equal((await get(`reply-drafts/${draft}`, otherCaller)).status, 200);
	const doc = docRoutes();
	const docRead = (slug: string) => {
		const signedIn = new Hono<
			typeof doc extends Hono<infer Env> ? Env : never
		>();
		signedIn.use("*", async (c, next) => {
			c.set("partner", { slug, display: "Example Partner" });
			await next();
		});
		signedIn.route("/", doc);
		return signedIn.request(`/conversations/${conversation}`, undefined, {
			DATABASE_WRITER: { connectionString: writerUrl },
		});
	};
	const foreignDoc = await docRead(caller.user);
	assert.equal(foreignDoc.status, 404);
	assert.doesNotMatch(await foreignDoc.text(), /Private Doc question/);
	const ownDoc = await docRead(otherCaller.user);
	assert.equal(ownDoc.status, 200);
	assert.match(await ownDoc.text(), /Private Doc question/);

	const [refused, refusal] = await save(caller, `next-steps/${followUp}/take`, {
		idempotency_key: randomUUID(),
		base_version: mixed?.covers.find((copy) => copy.action_id === followUp)
			?.action_version,
	});
	assert.deepEqual([refused, refusal.error], [404, "not_found"]);
	assert.equal(
		(
			await save(caller, `next-steps/${ordinary}/take`, {
				idempotency_key: randomUUID(),
				base_version: exact.action_version,
			})
		)[0],
		200,
	);
	assert.equal((await get(exactPath)).status, 404);
	assert.equal(
		(await get(`home/cards/next_action:${secondOrdinary}?cover=other`)).status,
		200,
	);
	const returned = await readDashboard(dashboard);
	assert.equal(returned.cover, undefined);
	assert.ok(
		returned.reminders.items.some((item) => item.action_id === ordinary),
	);
	const reverse = await readDashboard(`${dashboard}&cover=other`, otherCaller);
	assert.deepEqual(reverse.cover, {
		user_id: partnerA,
		name: "Example Partner A",
	});
	assert.ok(
		reverse.reminders.items.some((item) => item.action_id === ordinary),
	);

	const [leading, decision, outgoing, lookalike, attempt, claim] = Array.from(
		{ length: 6 },
		randomUUID,
	);
	await db.query(`begin;
		set local engine.job = 'old_system';
		update email set conversation_id = 'sample-private-thread' where activity_id = '${email}';
		insert into activity (id, kind, happened_at) values
			('${leading}', 'email', '2026-01-03T12:00Z'),
			('${outgoing}', 'email', '2026-01-04T12:00Z'),
			('${lookalike}', 'email', '2026-01-04T12:00Z');
		insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			select id, '<' || id || '@example.test>', 'sender@example.test',
				'Same subject', 'Same body', 'sample-private-thread'
			from activity where id in ('${leading}', '${outgoing}', '${lookalike}');
		insert into email_mailbox (activity_id, user_id)
			values ('${leading}', '${partnerB}'), ('${outgoing}', '${partnerB}'), ('${lookalike}', '${partnerB}');
		insert into activity_about (activity_id, party_id)
			values ('${leading}', '${partnerB}'), ('${outgoing}', '${partnerB}'), ('${lookalike}', '${partnerB}');
		commit;`);
	const [approved] = await save(
		otherCaller,
		`reply-drafts/${draft}/submission`,
		{
			idempotency_key: randomUUID(),
			version: 1,
			delivery_contract: "managed",
			subject: "Same subject",
			body: "Same body",
			to: "sender@example.test",
			cc: "copy@example.test",
			document_ids: [],
		},
	);
	assert.equal(approved, 200);
	const waiting = await readDashboard(dashboard, otherCaller);
	assert.partialDeepStrictEqual(
		waiting.waiting.items.find(
			(item) => item.item_id === `reply_draft:${draft}`,
		),
		{
			send_outcome: {
				draft_id: draft,
				version: 2,
				outcome: "pending",
				retry_eligible: false,
			},
		},
	);
	const captureJob = { job: "mail_capture", for_user: otherCaller.user };
	const [claimed, lease] = await save(
		captureJob,
		`reply-drafts/${draft}/claim`,
		{
			idempotency_key: randomUUID(),
			version: 2,
		},
	);
	assert.equal(claimed, 200);
	const failedAttempt = randomUUID();
	const reason = "Outlook stopped before submission";
	const [failed] = await save(captureJob, `reply-drafts/${draft}/failure`, {
		idempotency_key: randomUUID(),
		version: 2,
		attempt_id: failedAttempt,
		claim_token: lease.claim_token,
		kind: "not_submitted",
		reason,
		failed_at: "2026-01-04T12:00:00Z",
	});
	assert.equal(failed, 200);
	const failedHome = await readDashboard(dashboard, otherCaller);
	assert.partialDeepStrictEqual(
		failedHome.inbox.items.find(
			(item) => item.item_id === `reply_draft:${draft}`,
		),
		{
			send_outcome: {
				draft_id: draft,
				version: 2,
				attempt_id: failedAttempt,
				outcome: "failed",
				failure_reason: reason,
				retry_eligible: true,
			},
			primary_action: "Review delivery",
		},
	);
	const [retried] = await save(otherCaller, `reply-drafts/${draft}/retry`, {
		idempotency_key: randomUUID(),
		version: 2,
		previous_attempt_id: failedAttempt,
		attempt_id: attempt,
	});
	assert.equal(retried, 200);

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id)
			values ('${decision}', 'file_to_deal', '${leading}', 'email', 'Same body', 'old_system', '${thirdDeal}');
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${partnerB}';
		update reply_draft_release set attempt_id = '${attempt}', claim_token = '${claim}',
			claim_expires_at = now(), dispatched_at = now(), binding_id = 'sample-private-binding'
		where draft_id = '${draft}' and approved_revision = 3;
		select record_reply_sent_capture('${partnerB}', 'sample-private-sent', 'sample-private-binding', now(), '${outgoing}');
		commit;`);
	const read = async (route: string) => {
		const result = await get(route, otherCaller);
		assert.equal(result.status, 200, route);
		const body: unknown = await result.json();
		assert.ok(isArguments(body));
		return body;
	};
	const card = await read(`home/cards/suggestion:${decision}`);
	const send_outcome = {
		outcome: "confirmed_sent",
		draft_id: draft,
		version: 3,
		attempt_id: attempt,
		email_activity_id: outgoing,
		failure_reason: null,
		retry_eligible: false,
	};
	assert.equal(card.send_outcome, undefined);
	assert.partialDeepStrictEqual(card, {
		source_activity: { id: leading },
		fallback_reply_draft: {
			id: draft,
			source_activity_id: email,
			send_outcome,
		},
	});
	const exactCard = await read(`home/cards/reply_draft:${draft}`);
	assert.partialDeepStrictEqual(exactCard, {
		fallback_reply_draft: {
			id: draft,
			source_activity_id: email,
			send_outcome,
		},
	});
	const thread = await read(`proposals/${decision}`);
	assert.ok(Array.isArray(thread.thread));
	const rows = thread.thread.filter(isArguments);
	assert.deepEqual(
		rows.find((row) => row.activity_id === outgoing)?.send_outcome,
		send_outcome,
	);
	assert.equal(
		rows.find((row) => row.activity_id === leading)?.send_outcome,
		undefined,
	);
	assert.equal(
		rows.find((row) => row.activity_id === lookalike)?.send_outcome,
		undefined,
	);
	const coveredWithSend = await readDashboard(`${dashboard}&cover=other`);
	assert.doesNotMatch(
		JSON.stringify(coveredWithSend),
		new RegExp(`${attempt}|${outgoing}|${draft}|send_outcome`),
	);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into user_preference (user_id, time_zone, sweep_holds_enabled)
		select $1, 'America/Chicago', true from stamp
		on conflict (user_id) do update set sweep_holds_enabled = true`,
		[partnerB],
	);
	t.after(async () => {
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			update user_preference set sweep_holds_enabled = false from stamp where user_id = $1`,
			[partnerB],
		);
	});
	const [stored, successor] = await save(captureJob, "reply-drafts", {
		idempotency_key: randomUUID(),
		activity_id: leading,
		subject: "Reply to the newer email",
		body: "New draft text",
		evidence: "Same body",
	});
	assert.equal(stored, 201);
	const nextHome = await readDashboard(dashboard, otherCaller);
	assert.ok(
		nextHome.inbox.items.every(
			(item) => item.item_id !== `reply_draft:${successor.draft_id}`,
		),
	);
	assert.partialDeepStrictEqual(await read(`home/cards/reply_draft:${draft}`), {
		fallback_reply_draft: { id: draft, send_outcome },
	});

	await db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where activity_id = '${email}' and user_id = '${partnerB}'; commit`);
	for (const route of [
		`home/cards/reply_draft:${draft}`,
		`reply-drafts/${draft}`,
	]) {
		const hidden = await get(route, otherCaller);
		assert.equal(hidden.status, 404, route);
		assert.doesNotMatch(
			await hidden.text(),
			/Private mailbox evidence|send_outcome/,
		);
	}
});

test("v6 Home includes a warm reply until that partner logs follow-up", async (t) => {
	const { db, request } = await homeFixture(t);
	const enrollment = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'lead_outreach';
		with sequence as (
			insert into lead_sequence (slug, name, play_category)
			values ('home-warm-example', 'Example Sequence', 'associate') returning id
		)
		insert into lead_sequence_enrollment (id, sequence_id, party_id, owner_user_id,
			recipient_email, batch_id, status, stopped_at)
		select '${enrollment}', id, '${contact}', '${owner}', 'warm-home@example.test',
			gen_random_uuid(), 'stopped_reply', now() - interval '1 day' from sequence;
		commit;
	`);
	const read = async () => {
		const response = await request(
			user,
			`${path}?view=dashboard&contract=home-inbox.v6`,
			{ method: "GET" },
			reader,
		);
		assert.equal(response.status, 200, await response.clone().text());
		return (await response.json<{ warm_replies: unknown[] }>()).warm_replies;
	};
	assert.partialDeepStrictEqual(await read(), [
		{
			enrollment_id: enrollment,
			contact: { kind: "person", name: "Dr. Example" },
			party_id: contact,
			open_url: `/leads/${contact}`,
		},
	]);
	await db.query(`
		begin;
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		with contact as (
			insert into activity (kind, happened_at, from_party_id, summary)
			values ('note', now(), '${owner}', 'Followed up') returning id
		)
		insert into activity_about (activity_id, party_id)
		select id, '${contact}' from contact;
		commit;
	`);
	assert.deepEqual(await read(), []);
});

test("Your Moves keeps ordinary vendor steps visible without assuming outreach", async (t) => {
	const { db, request } = await homeFixture(t);
	const person = randomUUID();
	const company = randomUUID();
	const hunt = randomUUID();
	const lunch = randomUUID();
	const dealHunt = randomUUID();
	const lender = randomUUID();
	const introduced = randomUUID();
	const met = randomUUID();
	const lenderStep = randomUUID();
	const introducedStep = randomUUID();
	const metStep = randomUUID();
	const action = formerlyHidden;
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${person}', 'person', 'Alex Rivera'), ('${company}', 'company', 'Example Advisors');
		insert into party_company (person_id, company_id) values
			('${person}', '${company}'), ('${contact}', '${company}');
		update party set how_found = 'referral' where id in ('${company}', '${contact}');
		insert into party_role (party_id, role) values
			('${company}', 'vendor'), ('${company}', 'client'), ('${contact}', 'client');
		update next_step set what = 'Review lead paint', hold_until = null where id = '${held}';
		insert into next_step (id, party_id, owner_party_id, what) values
			('${hunt}', '${person}', '${owner}', 'First contact with a vendor. Do not start vendor hunt.'),
			('${lunch}', '${company}', '${owner}', 'Do not schedule lunch');
		update next_step set what = 'Check the lease. Confirm the revised term with the team.' where id = '${action}';
		update next_step set call_contact_party_id = '${person}', item_title = null,
			what = 'Send parking study to landlord. Confirm receipt tomorrow.' where id = '${followUp}';
		insert into next_step (id, deal_id, owner_party_id, what, item_title, source_ref, call_activity_id, call_evidence_quote)
			values ('${dealHunt}', '${deal}', '${owner}', 'Do not start vendor hunt', 'Find a surveyor', 'vendor_hunt_2',
				'${call}', 'Check the survey requirements.');
		insert into role (slug, label, category_of) values ('lender', 'Lender', 'vendor');
		insert into party (id, kind, name) values
			('${lender}', 'company', 'Example Lending'), ('${introduced}', 'company', 'Example Movers'),
			('${met}', 'person', 'Sam Example');
		insert into party_role (party_id, role, relationship_level) values
			('${lender}', 'vendor', null), ('${lender}', 'lender', null),
			('${introduced}', 'vendor', 2), ('${met}', 'vendor', 0);
		insert into activity_about (activity_id, party_id) values ('${meeting}', '${met}');
		insert into next_step (id, party_id, owner_party_id, what) values
			('${lenderStep}', '${lender}', '${owner}', 'Ask about rates'),
			('${introducedStep}', '${introduced}', '${owner}', 'Ask about rates'),
			('${metStep}', '${met}', '${owner}', 'Ask about rates');
		commit;`);
	const response = await request(
		user,
		`${path}?view=dashboard&contract=home-inbox.v6`,
		{ method: "GET" },
		reader,
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(
		isArguments(result) &&
			isArguments(result.reminders) &&
			Array.isArray(result.reminders.items),
	);
	const cards = result.reminders.items.filter(isArguments);
	const card = (id: string) => cards.find((row) => row.action_id === id);
	assert.equal(cards.filter((row) => row.action_id === hunt).length, 1);
	assert.partialDeepStrictEqual(card(hunt), {
		task_category: "Vendor Hunt",
		vendor_party_id: company,
		title: "First contact with a vendor",
		contact: null,
	});
	assert.match(String(card(hunt)?.why), /Do not start vendor hunt/);
	assert.partialDeepStrictEqual(card(lunch), {
		task_category: "Vendor Hunt",
		title: "Do not schedule lunch",
		contact: null,
	});
	// A service category is not a second business role, and warmth comes only from a touch or an established level.
	assert.equal(card(lenderStep)?.task_category, "Vendor Hunt");
	assert.equal(card(introducedStep)?.task_category, "Vendor Nurture");
	assert.equal(card(metStep)?.task_category, "Vendor Nurture");
	assert.partialDeepStrictEqual(card(held), {
		task_category: "Clients",
		title: "Review lead paint",
		contact: null,
	});
	assert.equal(card(action)?.task_category, "Deals");
	assert.equal(card(action)?.title, "Check the lease");
	assert.match(String(card(action)?.why), /Confirm the revised term/);
	assert.partialDeepStrictEqual(card(followUp), {
		task_category: "Deals",
		title: "Send parking study to landlord",
		context_label: "Example Dental, Springfield",
		contact: null,
	});
	assert.match(String(card(followUp)?.why), /Confirm receipt tomorrow/);
	assert.partialDeepStrictEqual(card(dealHunt), {
		task_category: "Deals",
		contact: null,
	});
});

test("A client's own task joins Home with its one active deal and keeps that deal's task", async (t) => {
	const { db, request } = await homeFixture(t);
	const practice = randomUUID();
	const active = randomUUID();
	const paused = randomUUID();
	const partyTask = randomUUID();
	const dealTask = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name, how_found) values ('${practice}', 'company', 'Example Family Dental', 'referral');
		insert into party_role (party_id, role) values ('${practice}', 'client');
		insert into deal (id, name, owner_user_id) values
			('${active}', 'Example Family Dental Lease', '${owner}'), ('${paused}', 'Example Family Dental Expansion', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${active}', '${practice}', 'client');
		insert into next_step (id, party_id, owner_party_id, what) values
			('${partyTask}', '${practice}', '${owner}', 'Send the practice the parking count');
		insert into next_step (id, deal_id, owner_party_id, what) values
			('${dealTask}', '${active}', '${owner}', 'Confirm the lease term');
		commit;`);
	const reminders = async () => {
		const response = await request(
			user,
			`${path}?view=dashboard&contract=home-inbox.v6`,
			{ method: "GET" },
			reader,
		);
		assert.equal(response.status, 200);
		const result: unknown = await response.json();
		assert.ok(
			isArguments(result) &&
				isArguments(result.reminders) &&
				Array.isArray(result.reminders.items),
		);
		const cards = result.reminders.items.filter(isArguments);
		return (id: string) => cards.filter((card) => card.action_id === id);
	};
	const shown = await reminders();
	assert.equal(shown(partyTask).length, 1);
	assert.partialDeepStrictEqual(shown(partyTask)[0], {
		item_id: `next_action:${partyTask}`,
		deal_id: null,
		display_deal: { id: active, name: "Example Family Dental Lease" },
		task_category: "Deals",
		context_label: "Example Family Dental",
		merged_source_ids: [partyTask],
	});
	assert.partialDeepStrictEqual(shown(dealTask), [
		{ deal_id: active, merged_source_ids: [dealTask] },
	]);

	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into deal_party (deal_id, party_id, role) values ('${paused}', '${practice}', 'client');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		update deal set parking_reason = 'client_paused', parked_at = now() where id = '${paused}';
		commit;`);
	const doubtful = await reminders();
	assert.deepEqual(
		doubtful(partyTask),
		[],
		"a second open deal, even parked, leaves the client task unmatched",
	);
	assert.equal(doubtful(dealTask).length, 1);
});

test("Home shows the same dated lead reminder before and after snooze and keeps held work research only", async (t) => {
	const fixture = await opportunityDatabase(t);
	const dashboard = async (slug: string, userId: string, at: string) => {
		const result = await nextPartnerRead(fixture.connectionString, slug, (tx) =>
			readHomeInbox(tx, userId, "home-inbox.v6", at),
		);
		assert.equal(result.schema_version, "home-inbox.v6");
		return result;
	};
	const avery = (at = weekly.at) => dashboard("avery", weekly.avery, at);
	const blake = (at = weekly.at) => dashboard("blake", weekly.blake, at);
	const harborKey = `next_action:${weekly.proposal}`;
	const bayouKey = `next_action:${weekly.held}`;
	const followUp = (read: Awaited<ReturnType<typeof dashboard>>, key: string) =>
		read.reminders.items.filter(({ item_id }) => item_id === key);

	const first = await avery();
	const early = followUp(first, harborKey);
	const source = {
		label: "Surfaced early: Navarre location added Dec 9",
		href: "https://public.example.test/announcement",
		on: "2026-12-09",
	};
	assert.equal(early.length, 1);
	assert.partialDeepStrictEqual(early[0], {
		card_id: harborKey,
		action_id: weekly.proposal,
		title: "Follow up",
		due_on: "2027-03-01",
		open_url: `/leads/${weekly.harbor}?step=${weekly.proposal}`,
		surfaced_early: source,
	});
	assert.ok(
		!first.quiet_follow_ups?.some(({ party_id }) => party_id === weekly.harbor),
	);
	const {
		rows: [announcement],
	} = await fixture.db.query<RadarIngestItem>(
		`select fingerprint, story_key, source_id, external_id, corridor, market_id, jurisdiction, category, stage,
			signal_tier, confidence, relevance, title, summary, location_text, source_url, source_name,
			published_at::text, detected_at::text from territory_radar_item where id = $1`,
		[weekly.radar],
	);
	assert.ok(announcement);
	await fixture.db.query(
		`update territory_radar_source set access = 'open', enabled = true, adapter = 'rss',
			url = 'https://public.example.test/announcements', jurisdiction = 'Santa Rosa',
			corridors = '{santa-rosa}', signal_tier = 1, default_confidence = 'official' where id = $1`,
		[announcement.source_id],
	);
	const ingest = (day: string, location: string) =>
		nextTransaction(fixture.connectionString, "save", async (tx) => {
			await sql`set local engine.job = 'territory_radar'`.execute(tx);
			return saveRadarBatch(
				tx,
				{
					schema_version: RADAR_INGEST_VERSION,
					run_key: randomUUID(),
					collector_version: "test",
					started_at: `${day}T15:00:00Z`,
					finished_at: `${day}T15:10:00Z`,
					sources: [],
					items: [
						{
							...announcement,
							location_text: location,
							detected_at: `${day}T15:05:00Z`,
						},
					],
				},
				"d".repeat(64),
			);
		});
	const replay = await ingest("2026-12-11", "Navarre");
	assert.partialDeepStrictEqual(replay, {
		items_new: 0,
		items_updated: 1,
		stage_changes: 0,
	});
	assert.deepEqual(followUp(await avery(), harborKey), early);
	await t.test(
		"identical Radar ingest keeps the observation date",
		async () => {
			const {
				rows: [row],
			} = await fixture.db.query(
				"select updated_at from territory_radar_item where id = $1",
				[weekly.radar],
			);
			assert.equal(row.updated_at.toISOString(), "2026-12-09T15:00:00.000Z");
		},
	);
	assert.deepEqual(followUp(await blake(), bayouKey), []);
	assert.deepEqual(followUp(await blake(), harborKey), []);

	await fixture.db.query(`
		set engine.user_id = '${weekly.avery}';
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${weekly.avery}', '${weekly.proposal}', 'snoozed', '2026-12-21T15:00Z')
	`);
	const snoozed = await avery();
	assert.deepEqual(followUp(snoozed, harborKey), []);
	assert.equal(
		snoozed.waiting.items.filter(({ item_id }) => item_id === harborKey).length,
		1,
	);
	const returned = followUp(await avery("2026-12-21T15:00Z"), harborKey);
	assert.equal(returned.length, 1);
	assert.partialDeepStrictEqual(returned[0], { surfaced_early: source });

	const due = followUp(await blake("2027-01-11T15:00Z"), bayouKey);
	assert.equal(due.length, 1);
	assert.partialDeepStrictEqual(due[0], {
		title: "Follow up",
		research_only: true,
		due_on: "2027-01-11",
		contact: null,
	});
	const held = due[0];
	assert.ok(held && "why" in held && typeof held.why === "string");
	assert.match(held.why, /Do not contact · Research only/);
	assert.ok(!("surfaced_early" in held));

	await t.test(
		"same-stage Radar correction dates the original source on the new observation",
		async () => {
			await ingest("2026-12-12", "Milton");
			const expected = {
				...source,
				on: "2026-12-12",
				label: "Surfaced early: Milton location added Dec 12",
			};
			const [returned] = followUp(
				await avery("2026-12-21T15:00:00Z"),
				harborKey,
			);
			assert.partialDeepStrictEqual(returned, { surfaced_early: expected });
			await nextPartnerRead(fixture.connectionString, "avery", async (tx) => {
				const profile = await readOpportunityProfile(
					tx,
					weekly.avery,
					weekly.harbor,
					weekly.week,
					weekly.at,
				);
				assert.partialDeepStrictEqual(
					profile?.changes.find(({ kind }) => kind === "practice_change"),
					{
						on: expected.on,
						href: expected.href,
					},
				);
				const earlier = await readOpportunityProfile(
					tx,
					weekly.avery,
					weekly.harbor,
					weekly.week,
					"2026-12-11T18:00:00Z",
				);
				assert.ok(
					!earlier?.changes.some(({ kind }) => kind === "practice_change"),
				);
			});
		},
	);
});

test("a hold through a shared secondary address makes both reminder surfaces research only", async (t) => {
	const fixture = await opportunityDatabase(t);
	await fixture.db.query(`
		set engine.user_id = '${weekly.avery}';
		insert into party_email (party_id, address, label, is_primary) values
			('${weekly.harbor}', 'shared@example.test', 'work', false),
			('${weekly.bayou}', 'shared@example.test', 'work', false);
	`);
	await nextPartnerRead(fixture.connectionString, "avery", async (tx) => {
		const home = await readHomeInbox(
			tx,
			weekly.avery,
			"home-inbox.v6",
			weekly.at,
		);
		assert.equal(home.schema_version, "home-inbox.v6");
		assert.partialDeepStrictEqual(
			home.reminders.items.find(
				({ action_id }) => action_id === weekly.proposal,
			),
			{
				research_only: true,
				contact: null,
			},
		);
		const reminders = await readOpportunityReminders(
			tx,
			weekly.avery,
			weekly.at,
		);
		assert.partialDeepStrictEqual(
			reminders.find(({ step_id }) => step_id === weekly.proposal),
			{ research_only: true },
		);
	});
});
