import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const alex = { user: "joe" };
const blair = { user: "dell" };

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${randomUUID()}', 'person', 'Alex Example');
		insert into app_user (id, slug, is_account_partner) select id, '${alex.user}', true from party where name = 'Alex Example';
		insert into party (id, kind, name) values ('${randomUUID()}', 'person', 'Blair Example');
		insert into app_user (id, slug, is_account_partner) select id, '${blair.user}', true from party where name = 'Blair Example';
		commit;`);
});
after(cleanup);

const read = async (caller: typeof alex) => {
	const [status, body] = await save(caller, "preferences", {}, "GET");
	assert.equal(status, 200);
	return body;
};

const preferences = {
	time_zone: "America/New_York",
	quiet_from: "22:00",
	quiet_until: "07:00",
	push_to_device: true,
	sweep_times: ["09:00", "13:00", "17:00"],
	sweep_holds_enabled: true,
};

test("A partner with no saved preferences reads the defaults", async () => {
	assert.deepEqual(await read(blair), {
		time_zone: "America/Chicago",
		quiet_from: null,
		quiet_until: null,
		push_to_device: false,
		sweep_times: ["08:00", "12:30", "16:30"],
		sweep_holds_enabled: false,
		base_version: 0,
	});
});

test("Saving preferences checks the zone, quiet hours and version", async () => {
	const refused = async (change: object, error: string, status = 400) => {
		const [code, body] = await save(alex, "preferences", {
			idempotency_key: randomUUID(),
			base_version: 0,
			...preferences,
			...change,
		});
		assert.equal(code, status);
		assert.equal(body.error, error);
		return body;
	};
	assert.deepEqual(
		(await refused({ time_zone: "Mars/Olympus" }, "invalid_field_value"))
			.fields,
		["time_zone"],
	);
	await refused({ quiet_until: "22:00" }, "invalid_field_value");
	await refused({ quiet_until: null }, "invalid_field_value");
	await refused({ quiet_from: "24:00" }, "invalid_field_value");
	for (const sweep_times of [
		[],
		["08:00", "08:00"],
		["13:00", "08:00"],
		["08:00:01"],
		["06:00", "07:00", "08:00", "09:00", "10:00"],
		["24:00"],
		["8:00"],
		null,
	]) {
		assert.deepEqual(
			(await refused({ sweep_times }, "invalid_field_value")).fields,
			["sweep_times"],
		);
	}
	for (const sweep_holds_enabled of [null, "true", 1]) {
		assert.deepEqual(
			(await refused({ sweep_holds_enabled }, "invalid_field_value")).fields,
			["sweep_holds_enabled"],
		);
	}

	const request = {
		idempotency_key: randomUUID(),
		base_version: 0,
		...preferences,
	};
	const [status, saved] = await save(alex, "preferences", request);
	assert.equal(status, 200);
	assert.equal(typeof saved.base_version, "number");
	assert.deepEqual(await read(alex), {
		...preferences,
		base_version: saved.base_version,
	});
	assert.deepEqual((await read(blair)).time_zone, "America/Chicago");

	assert.deepEqual(
		(await refused({ push_to_device: false }, "version_conflict", 409))
			.current_version,
		saved.base_version,
	);
	const { sweep_times, sweep_holds_enabled, ...oldApp } = preferences;
	const [, cleared] = await save(alex, "preferences", {
		idempotency_key: randomUUID(),
		base_version: saved.base_version,
		...oldApp,
		quiet_from: null,
		quiet_until: null,
	});
	assert.equal((await read(alex)).quiet_from, null);
	assert.deepEqual(cleared.sweep_times, sweep_times);
	assert.equal(cleared.sweep_holds_enabled, sweep_holds_enabled);
	assert.deepEqual(await save(alex, "preferences", request), [
		200,
		{ ...saved, replayed: true },
	]);
	assert.ok(Number(cleared.base_version) > Number(saved.base_version));

	const [offStatus, turnedOff] = await save(alex, "preferences", {
		idempotency_key: randomUUID(),
		base_version: cleared.base_version,
		...oldApp,
		quiet_from: null,
		quiet_until: null,
		sweep_holds_enabled: false,
	});
	assert.equal(offStatus, 200);
	assert.equal(turnedOff.sweep_holds_enabled, false);
	assert.equal((await read(alex)).sweep_holds_enabled, false);

	// First save omitting sweep_holds_enabled defaults to false for backwards compatibility.
	const [blairStatus, blairSaved] = await save(blair, "preferences", {
		idempotency_key: randomUUID(),
		base_version: 0,
		time_zone: "America/Chicago",
		quiet_from: null,
		quiet_until: null,
		push_to_device: false,
	});
	assert.equal(blairStatus, 200);
	assert.equal(blairSaved.sweep_holds_enabled, false);
	assert.equal((await read(blair)).sweep_holds_enabled, false);
});

test("Morning summary preferences default off, validate morning Central times, and enforce revision concurrency", async (t) => {
	const readMorning = async (caller: typeof alex) => {
		const [status, body] = await save(
			caller,
			"preferences/morning-summary",
			{},
			"GET",
		);
		assert.equal(status, 200, JSON.stringify(body));
		return body;
	};

	// Default off at 07:30 Central with revision 0 and quiet-hours context.
	assert.deepEqual(await readMorning(blair), {
		enabled: false,
		delivery_time: "07:30",
		cutoff_time: "12:00",
		effective_from: null,
		revision: 0,
		push_to_device: false,
		quiet_from: null,
		quiet_until: null,
		time_zone: "America/Chicago",
	});

	// Reject noon (12:00) and afternoon/malformed times; only strictly before 12:00 is valid.
	for (const badTime of [
		"12:00",
		"12:01",
		"15:30",
		"24:00",
		"7:30",
		"morning",
	]) {
		const [badStatus, badBody] = await save(
			alex,
			"preferences/morning-summary",
			{
				idempotency_key: randomUUID(),
				enabled: true,
				delivery_time: badTime,
			},
		);
		assert.equal(badStatus, 400, badTime);
		assert.equal(badBody.error, "invalid_field_value");
		assert.deepEqual(badBody.fields, ["delivery_time"]);
	}

	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-06-10T11:00:00Z"),
	});
	const key = randomUUID();
	const [saveStatus, saved] = await save(alex, "preferences/morning-summary", {
		idempotency_key: key,
		enabled: true,
		delivery_time: "07:45",
		expected_revision: 0,
	});
	assert.equal(saveStatus, 200, JSON.stringify(saved));
	assert.deepEqual(saved, {
		ok: true,
		enabled: true,
		delivery_time: "07:45",
		cutoff_time: "12:00",
		effective_from: "2026-06-10T11:00:00.000Z",
		revision: 1,
		push_to_device: true,
		quiet_from: null,
		quiet_until: null,
		time_zone: "America/New_York",
	});
	assert.deepEqual(await readMorning(alex), {
		enabled: true,
		delivery_time: "07:45",
		cutoff_time: "12:00",
		effective_from: "2026-06-10T11:00:00.000Z",
		revision: 1,
		push_to_device: true,
		quiet_from: null,
		quiet_until: null,
		time_zone: "America/New_York",
	});
	// Partner isolation: Blair stays at default off.
	assert.equal((await readMorning(blair)).enabled, false);
	assert.equal((await readMorning(blair)).revision, 0);

	// Idempotent replay returns the saved receipt without incrementing revision.
	const [replayStatus, replayed] = await save(
		alex,
		"preferences/morning-summary",
		{
			idempotency_key: key,
			enabled: true,
			delivery_time: "07:45",
			expected_revision: 0,
		},
	);
	assert.equal(replayStatus, 200);
	assert.equal(replayed.replayed, true);
	assert.equal(replayed.revision, 1);

	// Stale expected_revision is refused with 409 version_conflict.
	const [conflictStatus, conflict] = await save(
		alex,
		"preferences/morning-summary",
		{
			idempotency_key: randomUUID(),
			enabled: false,
			expected_revision: 0,
		},
	);
	assert.equal(conflictStatus, 409);
	assert.equal(conflict.error, "version_conflict");
	assert.equal(conflict.current_revision, 1);

	// Saving a new delivery_time advances effective_from and increments revision; omitting expected_revision succeeds.
	t.mock.timers.setTime(Date.parse("2026-06-10T12:15:00Z"));
	const [updateStatus, updated] = await save(
		alex,
		"preferences/morning-summary",
		{
			idempotency_key: randomUUID(),
			enabled: true,
			delivery_time: "11:59",
		},
	);
	assert.equal(updateStatus, 200);
	assert.equal(updated.revision, 2);
	assert.equal(updated.delivery_time, "11:59");
	assert.equal(updated.effective_from, "2026-06-10T12:15:00.000Z");
});
