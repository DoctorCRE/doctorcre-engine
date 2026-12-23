import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { type Env, Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "./answer.ts";
import { expireDocTurns } from "./doc-queue.ts";
import {
	createDocStandingJobHandlers,
	type DocStandingJobPorts,
	dispatchStandingJobs,
	queueStandingJob,
	readStandingJob,
	reserveStandingJob,
	saveStandingJob,
	settleStandingJob,
} from "./doc-standing-jobs.ts";
import { nextTransaction } from "./next-connection.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { isUuid } from "./uuid.ts";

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

const reserveTurn: DocStandingJobPorts<Env>["reserve"] = async (
	tx,
	{ key, args },
	{ standing },
) => {
	const conversation =
		args.conversation_id ??
		(
			await tx
				.insertInto("doc_conversation")
				.values({ owner_user_id: ACTING_USER })
				.returning("id")
				.executeTakeFirstOrThrow()
		).id;
	const turn = await tx
		.insertInto("doc_turn")
		.values({
			owner_user_id: ACTING_USER,
			conversation_id: conversation,
			idempotency_key: key,
			request_hash: "example",
			question: args.question,
			context: { standing_job: standing },
			position: 1,
			state: "queued",
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return { turn };
};

const newChatJob = { ...weekly, destination: { kind: "new_chat" } };

function standingJobRoutes() {
	const handlers = createDocStandingJobHandlers({
		reject(status, error, fields) {
			throw new SaveRefusal(new Refusal(status, error, fields && { fields }));
		},
		transact: (_c, action) => transact(action),
		transactWithExpiry: (_c, action) =>
			transact(async (tx) => {
				await expireDocTurns(tx, ACTING_USER);
				return action(tx);
			}),
		contextId: z
			.string()
			.refine(isUuid)
			.transform((id) => id.toLowerCase()),
		reserve: reserveTurn,
	});
	return new Hono()
		.onError((error, c) => {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			throw error;
		})
		.get("/standing-jobs", handlers.standingJobList)
		.post("/standing-jobs", (c) => handlers.changeStandingJob(c))
		.post("/standing-jobs/:id", (c) =>
			handlers.changeStandingJob(c, c.req.param("id")),
		)
		.delete("/standing-jobs/:id", handlers.deleteStandingJob)
		.post("/standing-jobs/:id/run-now", handlers.runStandingJobNow);
}

async function expectRefusal(
	response: Response,
	status: number,
	error: string,
	fields?: string[],
) {
	assert.equal(response.status, status);
	const body = await response.json();
	assert.ok(isArguments(body));
	assert.equal(body.error, error);
	assert.deepEqual(body.fields, fields);
}

test("queueStandingJob links the occurrence to its turn in the requested chat exactly once", async () => {
	const now = "2026-03-02T14:30:00.000Z";
	const saved = await transact((tx) => saveStandingJob(tx, weekly, now));
	assert.equal(saved.kind, "saved");
	const key = randomUUID();
	const reserve: typeof reserveTurn = async (tx, request, options) => {
		const {
			rows: [lock],
		} = await sql<{ held: boolean }>`
			select exists (
				select from pg_locks where locktype = 'advisory' and granted
				and pid = pg_backend_pid() and objsubid = 1
				and ((classid::bigint << 32) | objid::bigint) =
					hashtextextended('doc queue ' || ${ACTING_USER}::text, 0)
			) as held`.execute(tx);
		assert.equal(lock?.held, true);
		return reserveTurn(tx, request, options);
	};
	const run = () =>
		transact((tx) => queueStandingJob(reserve, tx, saved.job.id, now, key));
	const result = await run();
	assert.equal(result.kind, "reserved");
	const { rows } = await db.query(
		`select t.conversation_id, t.question, t.context, t.idempotency_key
		from doc_standing_occurrence o join doc_turn t on t.id = o.turn_id
		where o.id = $1`,
		[result.occurrence.id],
	);
	assert.deepEqual(rows, [
		{
			conversation_id: chat,
			question: weekly.instruction,
			context: { standing_job: true },
			idempotency_key: result.occurrence.id,
		},
	]);
	assert.deepEqual(await run(), {
		kind: "replayed",
		occurrence: result.occurrence,
	});
});

test("standing job handlers create, list and update jobs with version checks", async () => {
	const app = standingJobRoutes();
	const post = (path: string, body: unknown) =>
		app.request(path, { method: "POST", body: JSON.stringify(body) });
	const created = await post("/standing-jobs", newChatJob);
	assert.equal(created.status, 201);
	const body = await created.json();
	assert.ok(isArguments(body) && isArguments(body.job));
	const { job } = body;
	assert.ok(isUuid(job.id));
	assert.deepEqual(job, {
		...newChatJob,
		id: job.id,
		version: 1,
		last_run: null,
	});
	const list = await app.request("/standing-jobs");
	assert.equal(list.status, 200);
	const listed = await list.json();
	assert.ok(isArguments(listed) && Array.isArray(listed.jobs));
	assert.deepEqual(
		listed.jobs.find(
			(item: unknown) => isArguments(item) && item.id === job.id,
		),
		job,
	);

	const path = `/standing-jobs/${job.id}`;
	const revision = { ...newChatJob, version: 1, paused: true };
	const updated = await post(
		`/standing-jobs/${job.id.toUpperCase()}`,
		revision,
	);
	assert.equal(updated.status, 200);
	assert.deepEqual(await updated.json(), {
		job: { ...job, version: 2, paused: true },
	});

	await expectRefusal(
		await post("/standing-jobs/bad-id", revision),
		404,
		"not_found",
	);
	await expectRefusal(
		await app.request(path, { method: "POST", body: "{" }),
		400,
		"invalid_json",
	);
	await expectRefusal(
		await post(path, newChatJob),
		422,
		"invalid_field_value",
		["version"],
	);
	await expectRefusal(
		await post(path, { ...revision, instruction: "" }),
		422,
		"invalid_field_value",
	);
	await expectRefusal(
		await post(`/standing-jobs/${randomUUID()}`, revision),
		404,
		"not_found",
	);
	await expectRefusal(await post(path, revision), 409, "version_conflict");
});

test("standing job delete checks the version and distinguishes missing jobs", async () => {
	const app = standingJobRoutes();
	const saved = await transact((tx) =>
		saveStandingJob(tx, newChatJob, "2026-03-02T14:30:00Z"),
	);
	assert.equal(saved.kind, "saved");
	const id = saved.job.id;
	const remove = (id: string, version: number) =>
		app.request(`/standing-jobs/${id}`, {
			method: "DELETE",
			body: JSON.stringify({ version }),
		});
	await expectRefusal(await remove("bad-id", 1), 404, "not_found");
	await expectRefusal(await remove(id, 2), 409, "version_conflict");
	const deleted = await remove(id, 1);
	assert.equal(deleted.status, 204);
	assert.equal(await deleted.text(), "");
	await expectRefusal(await remove(id, 1), 404, "not_found");
});

test("standing job Run now distinguishes a new run, replay, missing job and active run", async () => {
	const app = standingJobRoutes();
	const saved = await transact((tx) =>
		saveStandingJob(tx, newChatJob, "2026-03-02T14:30:00Z"),
	);
	assert.equal(saved.kind, "saved");
	const id = saved.job.id;
	const key = randomUUID();
	const run = (id: string, idempotency_key: string) =>
		app.request(`/standing-jobs/${id}/run-now`, {
			method: "POST",
			body: JSON.stringify({ idempotency_key }),
		});
	const reserved = await run(id, key.toUpperCase());
	assert.equal(reserved.status, 202);
	const body = await reserved.json();
	assert.partialDeepStrictEqual(body, { occurrence: { state: "queued" } });
	const replayed = await run(id, key);
	assert.equal(replayed.status, 200);
	assert.deepEqual(await replayed.json(), body);
	await expectRefusal(await run(randomUUID(), key), 404, "not_found");
	await expectRefusal(await run(id, randomUUID()), 409, "turn_in_progress");
});

test("standing job sweep continues after a watch failure and a turn conflict", async (t) => {
	const target = `lease:${randomUUID()}`;
	const {
		rows: [watch],
	} = await db.query<{ id: string }>(
		`insert into doc_watch (owner_user_id, target, settings)
		values ($1, $2, jsonb_build_object('key', $2::text)) returning id`,
		[joe, target],
	);
	assert.ok(watch);
	await db.query(`create function fail_standing_watch_refresh() returns trigger language plpgsql as $$
		begin raise exception 'Example watch refresh failure'; end
		$$;
		create trigger fail_standing_watch_refresh before update on doc_watch
			for each row when (old.id = '${watch.id}') execute function fail_standing_watch_refresh()`);
	const tick = Date.parse("2026-02-02T14:30:00Z");
	const jobs = [];
	for (const instruction of ["First example", "Second example"]) {
		const saved = await transact((tx) =>
			saveStandingJob(
				tx,
				{ ...newChatJob, instruction },
				"2026-02-01T00:00:00Z",
			),
		);
		assert.equal(saved.kind, "saved");
		jobs.push(saved.job);
	}
	jobs.sort((a, b) => a.id.localeCompare(b.id));
	const [blocked, ready] = jobs;
	assert.ok(blocked && ready);

	class ExampleTurnConflict extends Error {}
	const warn = t.mock.method(console, "warn", () => {});
	const attempted: string[] = [];
	await dispatchStandingJobs(
		{
			reserve(tx, request, options) {
				attempted.push(request.args.question);
				if (request.args.question === blocked.instruction)
					throw new ExampleTurnConflict();
				return reserveTurn(tx, request, options);
			},
			isTurnConflict: (error) => error instanceof ExampleTurnConflict,
			readUnpausedJobs: (tx) =>
				tx
					.selectFrom("doc_standing_job")
					.select("id")
					.where("id", "in", [blocked.id, ready.id])
					.orderBy("id")
					.execute(),
		},
		connectionString,
		tick,
	);
	assert.deepEqual(attempted, [blocked.instruction, ready.instruction]);

	assert.equal(
		(await transact((tx) => readStandingJob(tx, blocked.id)))?.last_run,
		null,
	);
	assert.equal(
		(await transact((tx) => readStandingJob(tx, ready.id)))?.last_run?.state,
		"queued",
	);
	assert.deepEqual(
		warn.mock.calls.map(({ arguments: args }) => args),
		[["Doc watch refresh failed:", "P0001"]],
	);
});
