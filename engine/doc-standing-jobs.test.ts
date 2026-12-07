import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	readStandingJob,
	reserveStandingJob,
	saveStandingJob,
	settleStandingJob,
} from "./doc-standing-jobs.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { copyTest, readSchema } from "./test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const joe = randomUUID();
const dell = randomUUID();
const chat = randomUUID();
const foreignChat = randomUUID();
const weekly = {
	instruction: "Review late next steps",
	schedule: { kind: "weekly", weekdays: [1], time: "08:30" },
	destination: { kind: "existing_chat", conversation_id: chat },
	paused: false,
};
const transact = <T>(
	run: Parameters<typeof nextTransaction<T>>[2],
	user = "joe",
) =>
	nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user });
		return run(tx);
	});

before(async () => {
	await setup();
	const { rows } = await db.query<{ relation: string | null }>(
		"select to_regclass('next.doc_standing_job') as relation",
	);
	if (!rows[0]?.relation)
		await db.query(await readSchema("add-doc-standing-jobs.sql"));
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example One'), ('${dell}', 'person', 'Example Two');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into doc_conversation (id, owner_user_id) values
			('${chat}', '${joe}'), ('${foreignChat}', '${dell}');
		commit;`);
});
after(cleanup);

test("standing jobs coalesce to the latest Central occurrence while a Mac is away", async () => {
	const saved = await transact((tx) =>
		saveStandingJob(tx, weekly, "2026-03-02T05:00:00Z"),
	);
	assert.equal(saved.kind, "saved");
	const job = saved.job;
	const now = "2026-03-17T00:00:00Z";
	const run = () => transact((tx) => reserveStandingJob(tx, job.id, now));
	const first = await run();
	assert.equal(first.kind, "reserved");
	assert.equal(
		new Date(first.occurrence.scheduled_for ?? "").toISOString(),
		"2026-03-16T13:30:00.000Z",
	);
	assert.equal(first.occurrence.skipped, 2);
	assert.equal(first.occurrence.state, "queued");
	assert.deepEqual(first.occurrence.destination, weekly.destination);
	assert.deepEqual(await run(), { kind: "active" });
	assert.deepEqual(
		await transact((tx) => reserveStandingJob(tx, job.id, now, randomUUID())),
		{ kind: "active" },
	);
	assert.deepEqual(
		await transact((tx) => reserveStandingJob(tx, job.id, now), "dell"),
		{ kind: "not_found" },
	);
	assert.equal(
		await transact((tx) =>
			settleStandingJob(tx, first.occurrence.id, foreignChat, now),
		),
		null,
	);

	const finished = await transact((tx) =>
		settleStandingJob(tx, first.occurrence.id, chat, now),
	);
	assert.equal(finished?.state, "completed");
	assert.ok(finished);
	assert.equal(finished.result_conversation_id, chat);
	assert.deepEqual(await transact((tx) => readStandingJob(tx, job.id)), {
		...job,
		last_run: finished,
	});
	assert.deepEqual(await run(), { kind: "not_due" });
});

test("standing jobs honor exact one-time delivery and replay a paused manual run", async () => {
	const once = {
		...weekly,
		schedule: { kind: "once", start_on: "2026-11-30", start_time: "08:30" },
		destination: { kind: "new_chat" },
	};
	const saved = await transact((tx) =>
		saveStandingJob(tx, once, "2026-11-29T21:00:00Z"),
	);
	assert.equal(saved.kind, "saved");
	assert.deepEqual(saved.job.schedule, once.schedule);
	const job = saved.job;
	const now = "2026-11-30T14:30:00Z";
	assert.deepEqual(
		await transact((tx) =>
			reserveStandingJob(tx, job.id, "2026-11-30T14:29:59Z"),
		),
		{ kind: "not_due" },
	);
	const due = await transact((tx) => reserveStandingJob(tx, job.id, now));
	assert.equal(due.kind, "reserved");
	assert.equal(due.occurrence.skipped, 0);
	assert.deepEqual(due.occurrence.destination, once.destination);
	const edited = await transact((tx) =>
		saveStandingJob(
			tx,
			{ ...once, paused: true, instruction: "Check the late steps" },
			now,
			{ id: job.id, version: job.version },
		),
	);
	assert.equal(edited.kind, "saved");
	assert.equal(edited.job.version, job.version + 1);
	assert.equal(edited.job.last_run?.instruction, once.instruction);
	const existing = await transact((tx) =>
		settleStandingJob(tx, due.occurrence.id, chat, now),
	);
	assert.equal(existing?.result_conversation_id, chat);
	assert.deepEqual(
		await transact((tx) => reserveStandingJob(tx, job.id, now)),
		{ kind: "not_due" },
	);

	const key = randomUUID();
	const manual = await transact((tx) =>
		reserveStandingJob(tx, job.id, now, key),
	);
	assert.equal(manual.kind, "reserved");
	assert.equal(manual.occurrence.scheduled_for, null);
	assert.equal(manual.occurrence.instruction, "Check the late steps");
	assert.equal(manual.occurrence.job_version, edited.job.version);
	assert.deepEqual(
		await transact((tx) => reserveStandingJob(tx, job.id, now, randomUUID())),
		{ kind: "active" },
	);
	const failed = await transact((tx) =>
		settleStandingJob(tx, manual.occurrence.id, null, now),
	);
	assert.equal(failed?.state, "failed");
	assert.deepEqual(
		await transact((tx) =>
			reserveStandingJob(tx, job.id, "2026-12-01T14:30:00Z", key),
		),
		{ kind: "replayed", occurrence: failed },
	);
});

test("standing jobs reject malformed schedules and foreign destinations", async () => {
	const now = "2026-11-29T21:00:00Z";
	for (const schedule of [
		{ kind: "once", start_on: "2026-02-30", start_time: "08:30" },
		{ kind: "weekly", weekdays: [], time: "08:30" },
		{ kind: "weekly", weekdays: [1, 1], time: "08:30" },
		{ kind: "weekly", weekdays: [1, 8], time: "08:30" },
		{ kind: "weekly", weekdays: [1], time: "24:00" },
		{ kind: "weekly", weekdays: [1], time: "08:30", time_zone: "UTC" },
	]) {
		assert.deepEqual(
			await transact((tx) => saveStandingJob(tx, { ...weekly, schedule }, now)),
			{ kind: "invalid" },
		);
	}
	assert.deepEqual(
		await transact((tx) =>
			saveStandingJob(
				tx,
				{
					...weekly,
					destination: { kind: "existing_chat", conversation_id: foreignChat },
				},
				now,
			),
		),
		{ kind: "not_found" },
	);
});

test("standing jobs count all selected weekdays and reserve one run across concurrent ticks", async () => {
	const saved = await transact((tx) =>
		saveStandingJob(
			tx,
			{
				...weekly,
				schedule: { kind: "weekly", weekdays: [7, 1, 3], time: "18:00" },
			},
			"2026-10-31T00:00:00Z",
		),
	);
	assert.equal(saved.kind, "saved");
	assert.deepEqual(saved.job.schedule, {
		kind: "weekly",
		weekdays: [1, 3, 7],
		time: "18:00",
	});
	const ticks = await Promise.all([
		transact((tx) =>
			reserveStandingJob(tx, saved.job.id, "2026-11-09T00:00:00Z"),
		),
		transact((tx) =>
			reserveStandingJob(tx, saved.job.id, "2026-11-09T00:00:00Z"),
		),
	]);
	assert.deepEqual(ticks.map(({ kind }) => kind).sort(), [
		"active",
		"reserved",
	]);
	const reserved = ticks.find((tick) => tick.kind === "reserved");
	assert.equal(reserved?.kind, "reserved");
	assert.equal(
		new Date(reserved.occurrence.scheduled_for ?? "").toISOString(),
		"2026-11-09T00:00:00.000Z",
	);
	assert.equal(reserved.occurrence.skipped, 3);

	await assert.rejects(
		db.query("update doc_standing_job set weekday_mask = 0 where id = $1", [
			saved.job.id,
		]),
		{ code: "23514", constraint: "doc_standing_job_schedule" },
	);
	await assert.rejects(
		db.query(
			`insert into doc_standing_occurrence
		(job_id, owner_user_id, job_version, instruction, manual_key, skipped, queued_at)
		values ($1, $2, 1, 'Review', $3, 0, '2026-11-09T00:00:00Z')`,
			[saved.job.id, joe, randomUUID()],
		),
		{ code: "23505", constraint: "doc_standing_occurrence_one_active" },
	);
});
