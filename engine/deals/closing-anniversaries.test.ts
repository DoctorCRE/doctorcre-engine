import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const reader = { user: "example-reader" };
const owner = { user: "example-owner" };
const clientId = randomUUID();
const leapDeal = randomUUID();
const marchDeal = randomUUID();
const path = "closing-anniversaries";

before(async () => {
	await setup();
	await db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into phase values ('closed', 'Closed'), ('invoiced', 'Invoiced'),
			('dead', 'Dead'), ('research', 'Research');
		insert into party (name, kind)
			values ('Example Reader', 'person'), ('Example Owner', 'person');
		insert into app_user (id, slug)
			select id, case name when 'Example Reader' then 'example-reader' else 'example-owner' end
			from party where name in ('Example Reader', 'Example Owner');
		insert into party (id, name, kind, how_found)
			values ('${clientId}', 'Example Clinic', 'company', 'referral');
		insert into party_role (party_id, role) values ('${clientId}', 'client');
		insert into deal_kind values ('other', 'Other') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id)
			select f.id, f.name, f.kind, u.id from app_user u
			cross join (values
				('${marchDeal}'::uuid, 'Example March purchase', null),
				('${leapDeal}'::uuid, 'Example Leap Day lease', null),
				(gen_random_uuid(), 'Example Following day', null),
				(gen_random_uuid(), 'Example Without a client', null),
				(gen_random_uuid(), 'Example Without a date', null),
				(gen_random_uuid(), 'Example Lost deal', null),
				(gen_random_uuid(), 'Example Unknown outcome', null),
				(gen_random_uuid(), 'Example Open deal', null),
				(gen_random_uuid(), 'Example New closing', null),
				(gen_random_uuid(), 'Example Clinic - Refinance - Example Bank - LRF', 'other'),
				(gen_random_uuid(), 'Example Clinic - Bank Referral Fee', 'other')
			) f(id, name, kind) where u.slug = 'example-owner';
		insert into deal_party (deal_id, party_id, role)
			select id, '${clientId}', 'client' from deal where name <> 'Example Without a client';
		-- Each excluded deal's anniversary would change one test's answer if it leaked in.
		insert into imported_deal_board (deal_id, phase, outcome, closed_on)
			select d.id, f.phase, f.outcome, f.closed_on::date from deal d
			join (values
				('Example Leap Day lease', 'invoiced', 'won', '2020-02-29'),
				('Example Following day', 'closed', 'won', '2021-03-31'),
				('Example Without a client', 'closed', 'won', '2021-04-10'),
				('Example Without a date', 'closed', 'won', null),
				('Example Lost deal', 'closed', 'lost', '2021-03-10'),
				('Example Unknown outcome', 'closed', null, '2021-07-15'),
				('Example Open deal', 'research', null, null),
				('Example New closing', 'closed', 'won', '2025-02-28'),
				('Example Clinic - Refinance - Example Bank - LRF', 'closed', 'won', '2021-03-15'),
				('Example Clinic - Bank Referral Fee', 'closed', 'won', '2021-04-02')
			) f(name, phase, outcome, closed_on) using (name);
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${marchDeal}', '2021-03-31T02:00:00Z', 'closed');
		commit;
	`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("uses Chicago midnight and includes both ends of the 30-day window", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-01T05:59:59Z"),
	});
	assert.deepEqual(await save(reader, path, {}, "GET"), [
		200,
		[
			{
				client_id: clientId,
				client_name: "Example Clinic",
				deal_id: leapDeal,
				deal_name: "Example Leap Day lease",
				closed_on: "2020-02-29",
				anniversary_on: "2025-02-28",
				years: 5,
				days_until: 0,
			},
			{
				client_id: clientId,
				client_name: "Example Clinic",
				deal_id: marchDeal,
				deal_name: "Example March purchase",
				closed_on: "2021-03-30",
				anniversary_on: "2025-03-30",
				years: 4,
				days_until: 30,
			},
		],
	]);
	t.mock.timers.setTime(Date.parse("2025-03-01T06:00:00Z"));
	assert.partialDeepStrictEqual(await save(reader, path, {}, "GET"), [
		200,
		[
			{ deal_id: marchDeal, days_until: 29 },
			{ deal_name: "Example Following day", days_until: 30 },
		],
	]);
});

test("keeps February 29 in leap years", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2024-02-28T12:00:00Z"),
	});
	assert.partialDeepStrictEqual(await save(owner, path, {}, "GET"), [
		200,
		[
			{
				deal_id: leapDeal,
				anniversary_on: "2024-02-29",
				years: 4,
				days_until: 1,
			},
		],
	]);
});

test("returns an empty list when the window has no anniversaries", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-07-01T12:00:00Z"),
	});
	assert.deepEqual(await save(reader, path, {}, "GET"), [200, []]);
});

test("requires a provisioned partner and takes no caller-supplied date", async () => {
	const signedOut = await request(reader, path, {
		method: "GET",
		headers: { Cookie: "" },
	});
	assert.equal(signedOut.status, 401);
	assert.partialDeepStrictEqual(
		await save({ user: "unprovisioned-example" }, path, {}, "GET"),
		[422, { error: "unauthenticated" }],
	);
	assert.partialDeepStrictEqual(
		await save(reader, `${path}?as_of=2025-02-28`, {}, "GET"),
		[400, { error: "unregistered_operation_fields" }],
	);
});

test("next names the first anniversary after the window, from Chicago midnight", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-01T05:59:59Z"),
	});
	assert.deepEqual(await save(reader, `${path}/next`, {}, "GET"), [
		200,
		{ next_anniversary_on: "2025-03-31" },
	]);
	t.mock.timers.setTime(Date.parse("2025-03-01T06:00:00Z"));
	assert.deepEqual(await save(owner, `${path}/next`, {}, "GET"), [
		200,
		{ next_anniversary_on: "2026-02-28" },
	]);
});

test("next answers null when no closed-won deal has a client", async () => {
	const links = (statement: string) =>
		db.query(`begin; select set_config('engine.job', 'old_system', true);
			${statement}; commit;`);
	await links(`delete from deal_party where party_id = '${clientId}'`);
	try {
		assert.deepEqual(await save(reader, `${path}/next`, {}, "GET"), [
			200,
			{ next_anniversary_on: null },
		]);
	} finally {
		await links(`insert into deal_party (deal_id, party_id, role)
			select id, '${clientId}', 'client' from deal where name <> 'Example Without a client'`);
	}
});

test("next keeps February 29 in leap years", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2023-12-15T12:00:00Z"),
	});
	assert.deepEqual(await save(reader, `${path}/next`, {}, "GET"), [
		200,
		{ next_anniversary_on: "2024-02-29" },
	]);
});

test("next requires a provisioned partner and takes no fields", async () => {
	const signedOut = await request(reader, `${path}/next`, {
		method: "GET",
		headers: { Cookie: "" },
	});
	assert.equal(signedOut.status, 401);
	assert.partialDeepStrictEqual(
		await save({ user: "unprovisioned-example" }, `${path}/next`, {}, "GET"),
		[422, { error: "unauthenticated" }],
	);
	assert.partialDeepStrictEqual(
		await save(reader, `${path}/next?as_of=2025-02-28`, {}, "GET"),
		[400, { error: "unregistered_operation_fields" }],
	);
});
