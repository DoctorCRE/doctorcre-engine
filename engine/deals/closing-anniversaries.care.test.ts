import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	type CareFacts,
	type CarePrompt,
	careDraft,
	careOf,
} from "../../shared/client-care.ts";
import { doorTest } from "../test-door.ts";

const facts = (over: Partial<CareFacts> = {}): CareFacts => ({
	today: "2025-04-15",
	closed_on: "2025-03-01",
	lease: true,
	move_in: {
		recorded_on: null,
		target_on: null,
		skipped: false,
	},
	check_in: { done: false, skipped: false, target_on: null },
	anniversary: null,
	hold: null,
	...over,
});
const movedIn = (on: string): CareFacts["move_in"] => ({
	recorded_on: on,
	target_on: null,
	skipped: false,
});

test("a recorded April 1 move-in suggests the 90-day check-in on June 30", () => {
	assert.deepEqual(careOf(facts({ move_in: movedIn("2025-04-01") })), {
		move_in: { basis: "recorded", on: "2025-04-01" },
		check_in: { basis: "from_move_in", on: "2025-06-30" },
		anniversary: null,
		held: null,
		prompts: ["punch_list", "check_in"],
	});
});

test("an explicit check-in date governs over the move-in count", () => {
	const care = careOf(
		facts({
			move_in: movedIn("2025-04-01"),
			check_in: { done: false, skipped: false, target_on: "2025-07-20" },
		}),
	);
	assert.deepEqual(care?.check_in, { basis: "target", on: "2025-07-20" });
});

test("a forecast move-in stays a forecast and sets no check-in date", () => {
	const care = careOf(
		facts({
			move_in: {
				recorded_on: null,
				target_on: "2025-05-01",
				skipped: false,
			},
		}),
	);
	assert.deepEqual(care, {
		move_in: { basis: "forecast", on: "2025-05-01" },
		check_in: null,
		anniversary: null,
		held: null,
		prompts: ["move_in_questions"],
	});
});

test("testimonial and referral asks join two weeks before the check-in", () => {
	const at = (today: string) =>
		careOf(facts({ today, move_in: movedIn("2025-04-01") }))?.prompts;
	assert.deepEqual(at("2025-06-15"), ["punch_list", "check_in"]);
	assert.deepEqual(at("2025-06-16"), [
		"punch_list",
		"check_in",
		"testimonial",
		"referral",
	]);
	assert.deepEqual(at("2025-08-01"), [
		"punch_list",
		"check_in",
		"testimonial",
		"referral",
	]);
});

test("a finished or skipped check-in, a skipped move-in, an old closing or a purchase leave no care", () => {
	const anniversary = { on: "2025-04-20", years: 1 };
	for (const over of [
		{
			move_in: movedIn("2025-04-01"),
			check_in: { done: true, skipped: false, target_on: null },
			anniversary,
		},
		{
			move_in: movedIn("2025-04-01"),
			check_in: { done: false, skipped: true, target_on: null },
			anniversary,
		},
		{
			move_in: {
				recorded_on: null,
				target_on: "2025-05-01",
				skipped: true,
			},
		},
		{ closed_on: "2024-04-14" },
		{ lease: false },
	] satisfies Partial<CareFacts>[])
		assert.equal(careOf(facts(over)), null, JSON.stringify(over));
	assert.notEqual(careOf(facts({ closed_on: "2024-04-15" })), null);
});

test("an anniversary alone still offers its note", () => {
	assert.deepEqual(
		careOf(
			facts({
				lease: false,
				anniversary: { on: "2025-04-20", years: 3 },
			}),
		),
		{
			move_in: null,
			check_in: null,
			anniversary: { on: "2025-04-20", years: 3 },
			held: null,
			prompts: ["anniversary_note"],
		},
	);
});

test("a contact hold or quiet period keeps the dates and offers no outreach", () => {
	for (const hold of [
		{ reason: "do_not_contact" },
		{ reason: "quiet_period", until_on: "2025-09-01" },
	] as const) {
		const care = careOf(
			facts({
				move_in: movedIn("2025-04-01"),
				anniversary: { on: "2025-04-20", years: 1 },
				hold,
			}),
		);
		assert.deepEqual(care?.held, hold);
		assert.deepEqual(care?.prompts, []);
		assert.equal(care?.check_in?.on, "2025-06-30");
	}
});

test("drafts speak for the partner without echoing internal deal file names and never call DoctorCRE a brokerage", () => {
	const internalName = "Example Practice - Relocation - Suite 200";
	const expectedOpening: Record<CarePrompt, string> = {
		move_in_questions:
			"Checking in as you get ready to move into your new space.",
		punch_list:
			"Now that you are in your new space, is anything still open on this list?",
		check_in:
			"It has been about three months since you moved in. How is the space working for your practice?",
		testimonial: "It was a pleasure helping you find your new space.",
		referral:
			"If you know another practice owner thinking about space, we would be glad to help them the same way.",
		anniversary_note:
			"It has been 2 years since you moved in. Congratulations!",
	};
	for (const [prompt, opening] of Object.entries(expectedOpening) as [
		CarePrompt,
		string,
	][]) {
		const text = careDraft(prompt, {
			deal_name: internalName,
			partner: "Dell",
			anniversary_years: 2,
		});
		assert.match(text, /^Hi,\n/);
		assert.match(text, /\nThanks,\nDell$/);
		assert.doesNotMatch(text, /brokerage|DoctorCRE/i);
		assert.ok(!text.includes(internalName), `${prompt} echoed deal_name`);
		assert.ok(text.includes(opening), `${prompt} opening mismatch: ${text}`);
	}
	assert.match(
		careDraft("anniversary_note", {
			deal_name: internalName,
			partner: null,
			anniversary_years: 1,
		}),
		/It has been a year since you moved in\. Congratulations![\s\S]*\nThanks$/,
	);
	assert.match(
		careDraft("anniversary_note", {
			deal_name: internalName,
			partner: null,
			anniversary_years: null,
		}),
		/It has been a few years since you moved in\. Congratulations!/,
	);
	assert.match(
		careDraft("punch_list", {
			deal_name: internalName,
			partner: null,
			anniversary_years: null,
		}),
		/- Certificate of occupancy on file/,
	);
});

const { db, setup, cleanup, request, save } = doorTest();
const joe = randomUUID();
const clinic = randomUUID();
const heldClinic = randomUUID();
const quietClinic = randomUUID();
const member = randomUUID();
// Fixed ids keep the order of rows that share a care day.
const fixed = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
const ids = {
	held: fixed(11),
	quiet: fixed(12),
	recorded: fixed(13),
	forecast: fixed(14),
	target: fixed(15),
	done: fixed(16),
	lost: fixed(17),
	purchase: fixed(18),
	waived: fixed(19),
	member: fixed(20),
	skipped: fixed(21),
	lrf: fixed(22),
	loanReferral: fixed(23),
	otherRealEstate: fixed(24),
};
const path = "closing-anniversaries/care";

before(async () => {
	await setup();
	await db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into phase values ('closed', 'Closed'), ('invoiced', 'Invoiced');
		insert into deal_kind values ('lease', 'Lease'), ('purchase', 'Purchase'), ('other', 'Other') on conflict do nothing;
		insert into todo (key, completion_mode) values
			('move_in', 'partner_checked'), ('check_in_90_day', 'partner_checked') on conflict do nothing;
		insert into party (id, name, kind) values ('${joe}', 'Example Joe', 'person');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into party (id, name, kind, how_found) values
			('${clinic}', 'Example Clinic', 'company', 'referral'),
			('${heldClinic}', 'Example Held Clinic', 'company', 'referral'),
			('${quietClinic}', 'Example Quiet Clinic', 'company', 'referral'),
			('${member}', 'Example Member', 'person', 'referral');
		insert into party_role (party_id, role)
			select unnest(array['${clinic}', '${heldClinic}', '${quietClinic}', '${member}']::uuid[]), 'client';
		insert into party_company (person_id, company_id, started_on) values
			('${member}', '${heldClinic}', '2020-01-01');
		insert into do_not_contact (party_id, reason, until_date) values
			('${heldClinic}', 'Example asked for no contact', null),
			('${quietClinic}', 'Example quiet while they settle in', '2099-01-01');
		insert into deal (id, name, kind, owner_user_id) values
			('${ids.recorded}', 'Example Recorded Suite', 'lease', '${joe}'),
			('${ids.forecast}', 'Example Forecast Suite', 'lease', '${joe}'),
			('${ids.target}', 'Example Target Suite', 'lease', '${joe}'),
			('${ids.done}', 'Example Checked Suite', 'lease', '${joe}'),
			('${ids.lost}', 'Example Lost Suite', 'lease', '${joe}'),
			('${ids.held}', 'Example Held Suite', 'lease', '${joe}'),
			('${ids.quiet}', 'Example Quiet Suite', 'lease', '${joe}'),
			('${ids.purchase}', 'Example Purchase Building', 'purchase', '${joe}'),
			('${ids.waived}', 'Example Waived Suite', 'lease', '${joe}'),
			('${ids.member}', 'Example Member Suite', 'lease', '${joe}'),
			('${ids.skipped}', 'Example Skipped Check-in Suite', 'lease', '${joe}'),
			('${ids.lrf}', 'Example Clinic - Refinance - Example Bank - LRF', 'other', '${joe}'),
			('${ids.loanReferral}', 'Example Clinic - Loan Referral Fee', 'other', '${joe}'),
			('${ids.otherRealEstate}', 'Example Other Building Redevelopment', 'other', '${joe}');
		insert into deal_party (deal_id, party_id, role) select id,
			case id when '${ids.held}' then '${heldClinic}'::uuid
				when '${ids.quiet}' then '${quietClinic}'::uuid
				when '${ids.member}' then '${member}'::uuid else '${clinic}'::uuid end, 'client'
			from deal;
		insert into imported_deal_board (deal_id, phase, outcome, closed_on)
			select id, 'closed', case id when '${ids.lost}' then 'lost' else 'won' end, '2025-03-01'
			from deal;
		insert into deal_todo_progress (deal_id, todo_key, completed_at)
			select id, 'move_in', timestamptz '2025-04-01 12:00 America/Chicago' from deal
			where id <> all(array['${ids.forecast}', '${ids.purchase}', '${ids.lrf}', '${ids.loanReferral}', '${ids.otherRealEstate}']::uuid[]);
		update deal_todo_progress set skip_reason = 'Example move-in waived'
			where deal_id = '${ids.waived}';
		insert into deal_todo_progress (deal_id, todo_key, completed_at) values
			('${ids.done}', 'check_in_90_day', timestamptz '2025-06-29 12:00 America/Chicago');
		insert into deal_todo_progress (deal_id, todo_key, skip_reason) values
			('${ids.skipped}', 'check_in_90_day', 'Example check-in waived');
		insert into deal_plan_date (deal_id, todo, target_on) values
			('${ids.forecast}', 'move_in', '2025-07-15'),
			('${ids.target}', 'check_in_90_day', '2025-07-20');
		commit;
	`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("care lists won leases from recorded facts and holds, and nothing for lost or finished deals", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-06-20T17:00:00Z"),
	});
	const [status, rows] = await save({ user: "joe" }, path, {}, "GET");
	assert.equal(status, 200);
	assert.ok(Array.isArray(rows));
	const base = {
		client_id: clinic,
		client_name: "Example Clinic",
		closed_on: "2025-03-01",
		partner: "Joe",
		anniversary: null,
		held: null,
	};
	const recorded = { basis: "recorded", on: "2025-04-01" };
	const fromMoveIn = { basis: "from_move_in", on: "2025-06-30" };
	assert.deepEqual(rows, [
		{
			...base,
			deal_id: ids.held,
			deal_name: "Example Held Suite",
			client_id: heldClinic,
			client_name: "Example Held Clinic",
			move_in: recorded,
			check_in: fromMoveIn,
			held: { reason: "do_not_contact" },
			prompts: [],
		},
		{
			...base,
			deal_id: ids.quiet,
			deal_name: "Example Quiet Suite",
			client_id: quietClinic,
			client_name: "Example Quiet Clinic",
			move_in: recorded,
			check_in: fromMoveIn,
			held: { reason: "quiet_period", until_on: "2099-01-01" },
			prompts: [],
		},
		{
			...base,
			deal_id: ids.recorded,
			deal_name: "Example Recorded Suite",
			move_in: recorded,
			check_in: fromMoveIn,
			prompts: ["punch_list", "check_in", "testimonial", "referral"],
		},
		{
			...base,
			deal_id: ids.member,
			deal_name: "Example Member Suite",
			client_id: member,
			client_name: "Example Member",
			move_in: recorded,
			check_in: fromMoveIn,
			held: { reason: "do_not_contact" },
			prompts: [],
		},
		{
			...base,
			deal_id: ids.forecast,
			deal_name: "Example Forecast Suite",
			move_in: { basis: "forecast", on: "2025-07-15" },
			check_in: null,
			prompts: ["move_in_questions"],
		},
		{
			...base,
			deal_id: ids.target,
			deal_name: "Example Target Suite",
			move_in: recorded,
			check_in: { basis: "target", on: "2025-07-20" },
			prompts: ["punch_list", "check_in"],
		},
	]);
});

test("care adds the anniversary note for any won deal in the window unless its check-in is finished or skipped", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-02-15T17:00:00Z"),
	});
	const [, rows] = await save({ user: "joe" }, path, {}, "GET");
	assert.ok(Array.isArray(rows));
	const notes = rows.filter((row: { prompts: string[] }) =>
		row.prompts.includes("anniversary_note"),
	);
	assert.deepEqual(
		notes
			.map((row: { deal_name: string; anniversary: unknown }) => [
				row.deal_name,
				row.anniversary,
			])
			.sort(),
		[
			"Example Forecast Suite",
			"Example Other Building Redevelopment",
			"Example Purchase Building",
			"Example Recorded Suite",
			"Example Target Suite",
			"Example Waived Suite",
		]
			.map((name) => [name, { on: "2026-03-01", years: 1 }])
			.sort(),
	);
	const shown = new Set(rows.map((row: { deal_id: string }) => row.deal_id));
	for (const id of [ids.lost, ids.done, ids.skipped, ids.lrf, ids.loanReferral])
		assert.ok(!shown.has(id), id);
});

test("care requires a provisioned partner and takes no fields", async () => {
	const signedOut = await request({ user: "joe" }, path, {
		method: "GET",
		headers: { Cookie: "" },
	});
	assert.equal(signedOut.status, 401);
	assert.partialDeepStrictEqual(
		await save({ user: "joe" }, `${path}?as_of=2025-02-28`, {}, "GET"),
		[400, { error: "unregistered_operation_fields" }],
	);
});
