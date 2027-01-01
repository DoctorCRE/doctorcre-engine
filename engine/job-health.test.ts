import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, before, mock, type TestContext, test } from "node:test";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import type { SystemJobs } from "../shared/system-jobs.ts";
import { dispatchDocBackup } from "./doc-backup.ts";
import {
	checkDocQueues,
	checkStoppedJobsAndAlert,
	runTrackedJob,
} from "./job-health.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save, writerUrl } = doorTest();
const [joe, dell, sender] = [randomUUID(), randomUUID(), randomUUID()];
const T = Date.parse("2026-12-01T15:00:00.000Z");
const at = (minutes: number) => new Date(T + minutes * 60_000);
const iso = (minutes: number) => at(minutes).toISOString();
const privateText = "Example Clinic at 12 Example Street refused";

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Joe Example'), ('${dell}', 'person', 'Dell Example'),
			('${sender}', 'person', 'Example Sender');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_email (party_id, address, label, is_primary) values
			('${joe}', 'joe@example.test', 'work', true), ('${dell}', 'dell@example.test', 'work', true);
		commit;`);
});
after(cleanup);

const emptyLedger = () =>
	db.query("delete from job_run; delete from job_health");
const health = async () =>
	(
		await db.query(`select h.job_name, h.source, u.slug as owner, h.last_outcome, h.last_failure_kind,
			h.consecutive_failures, h.commit_sha, h.expected_interval_minutes, h.alert_open,
			h.last_ok_at is not null as has_ok,
			exists (select from job_run r where r.job_name = h.job_name and r.outcome = 'failed') as has_failed
		from job_health h left join app_user u on u.id = h.owner_user_id order by h.job_name`)
	).rows;
const ledger = async () =>
	(
		await db.query(
			"select job_name, outcome, failure_kind, commit_sha from job_run order by started_at, job_name",
		)
	).rows;

test("the job run ledger migration double-applies with zero drift and gives the client portal nothing", async (t) => {
	const fresh = copyTest();
	await fresh.setup();
	t.after(fresh.cleanup);
	const describe = async () => ({
		catalog: (await readOntologyCatalog(fresh.db)).filter(({ object }) =>
			/^next\.job_(health|run)$/.test(object),
		),
		indexes: (
			await fresh.db.query(
				"select indexname, indexdef from pg_indexes where schemaname = 'next' and tablename in ('job_health', 'job_run') order by indexname",
			)
		).rows,
		policies: (
			await fresh.db.query(
				"select tablename, policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'next' and tablename in ('job_health', 'job_run') order by policyname",
			)
		).rows,
		access: (
			await fresh.db.query(
				`select relname, relrowsecurity, relacl::text[] as acl,
					(select array_agg(attname || ':' || attacl::text order by attname) from pg_attribute
						where attrelid = c.oid and attacl is not null) as column_acl
				from pg_class c where relnamespace = 'next'::regnamespace and relname in ('job_health', 'job_run')
				order by relname`,
			)
		).rows,
		job: (
			await fresh.db.query(
				"select slug, label from next.job where slug = 'job_health'",
			)
		).rows,
	});
	const folded = await describe();
	assert.equal(folded.catalog.length > 0, true);
	assert.deepEqual(folded.job, [{ slug: "job_health", label: "Job health" }]);
	await fresh.db.query(
		"drop table next.job_run, next.job_health; delete from next.job where slug = 'job_health'",
	);
	const migration = await readSchema("add-job-run-ledger.sql");
	await fresh.db.query(migration);
	await fresh.db.query(migration);
	assert.deepEqual(await describe(), folded);

	const { rows } = await fresh.db.query(`
		select r.rolname, t.name,
			has_table_privilege(r.rolname, 'next.' || t.name, 'select') as can_read,
			has_any_column_privilege(r.rolname, 'next.' || t.name, 'insert') as can_add
		from pg_roles r, unnest(array['job_health', 'job_run']) t(name)
		where r.rolname in ('client_portal', 'client_portal_preview', 'engine_client_portal')
		order by 1, 2`);
	assert.equal(rows.length, 6);
	for (const row of rows)
		assert.deepEqual(
			{ ...row, can_read: false, can_add: false },
			row,
			`${row.rolname} reaches ${row.name}`,
		);
});

test("a tracked Engine job records each run and keeps only a safe failure kind", async () => {
	await emptyLedger();
	const track = (minutes: number, run: () => Promise<string>) =>
		runTrackedJob(
			writerUrl,
			{
				jobName: "morning_digest",
				expectedIntervalMinutes: 240,
				now: () => at(minutes),
			},
			run,
		);
	const warn = mock.method(console, "warn", () => {});
	assert.equal(await track(0, async () => "sent"), "sent");
	assert.equal(
		await track(15, async () => {
			throw Object.assign(new Error(privateText), { code: "23505" });
		}),
		undefined,
	);
	assert.equal(
		await track(30, async () => {
			throw new TypeError(privateText);
		}),
		undefined,
	);
	assert.deepEqual(await health(), [
		{
			job_name: "morning_digest",
			source: "engine_cron",
			owner: null,
			last_outcome: "failed",
			last_failure_kind: "TypeError",
			consecutive_failures: 2,
			commit_sha: null,
			expected_interval_minutes: 240,
			alert_open: false,
			has_ok: true,
			has_failed: true,
		},
	]);
	await track(45, async () => "sent");
	assert.partialDeepStrictEqual(await health(), [
		{
			last_outcome: "ok",
			last_failure_kind: null,
			consecutive_failures: 0,
			has_failed: true,
		},
	]);
	assert.deepEqual(await ledger(), [
		{
			job_name: "morning_digest",
			outcome: "ok",
			failure_kind: null,
			commit_sha: null,
		},
		{
			job_name: "morning_digest",
			outcome: "failed",
			failure_kind: "23505",
			commit_sha: null,
		},
		{
			job_name: "morning_digest",
			outcome: "failed",
			failure_kind: "TypeError",
			commit_sha: null,
		},
		{
			job_name: "morning_digest",
			outcome: "ok",
			failure_kind: null,
			commit_sha: null,
		},
	]);
	assert.doesNotMatch(
		JSON.stringify([
			(await db.query("select * from job_health")).rows,
			(await db.query("select * from job_run")).rows,
			warn.mock.calls.map((call) => call.arguments),
		]),
		/Example/,
	);
	warn.mock.restore();
});

test("a tracked job's runs older than thirty days leave the ledger", async () => {
	await emptyLedger();
	const track = (minutes: number) =>
		runTrackedJob(
			writerUrl,
			{
				jobName: "territory_radar",
				expectedIntervalMinutes: 240,
				now: () => at(minutes),
			},
			async () => undefined,
		);
	await track(-31 * 24 * 60);
	await track(-29 * 24 * 60);
	await track(0);
	assert.equal((await ledger()).length, 2);
});

test("a job still finishes when its run cannot be recorded", async () => {
	const unreachable = new URL(writerUrl);
	unreachable.pathname = "/no_such_database";
	const warn = mock.method(console, "warn", () => {});
	try {
		assert.equal(
			await runTrackedJob(
				unreachable.href,
				{ jobName: "paid_ads", expectedIntervalMinutes: 240 },
				async () => "done",
			),
			"done",
		);
		assert.deepEqual(
			warn.mock.calls.map((call) => call.arguments),
			[["Job health record failed:", "3D000"]],
		);
	} finally {
		warn.mock.restore();
	}
});

const heartbeat = (
	body: object,
	caller = { job: "job_health", for_user: "dell" },
) => save(caller, "heartbeat", body);

test("the Mac heartbeat door records a Mac job's run, its owner and commit, and refuses unsafe input", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: T });
	await emptyLedger();
	assert.deepEqual(
		await heartbeat({
			job_name: "mail_capture",
			outcome: "ok",
			commit_sha: "abc1234",
			expected_interval_minutes: 30,
			started_at: iso(-2),
			finished_at: iso(-1),
		}),
		[200, { recorded: true }],
	);
	assert.deepEqual(
		await heartbeat({
			job_name: "mail_capture",
			outcome: "failed",
			failure_kind: "ECONNRESET",
			commit_sha: "abc1234",
			expected_interval_minutes: 30,
		}),
		[200, { recorded: true }],
	);
	assert.deepEqual(
		await heartbeat(
			{ job_name: "studio.backup", outcome: "failed" },
			{ job: "job_health", for_user: "joe" },
		),
		[200, { recorded: true }],
	);
	assert.deepEqual(await health(), [
		{
			job_name: "mail_capture",
			source: "mac_job",
			owner: "dell",
			last_outcome: "failed",
			last_failure_kind: "ECONNRESET",
			consecutive_failures: 1,
			commit_sha: "abc1234",
			expected_interval_minutes: 30,
			alert_open: false,
			has_ok: true,
			has_failed: true,
		},
		{
			job_name: "studio.backup",
			source: "mac_job",
			owner: "joe",
			last_outcome: "failed",
			last_failure_kind: "unknown",
			consecutive_failures: 1,
			commit_sha: null,
			expected_interval_minutes: null,
			alert_open: false,
			has_ok: false,
			has_failed: true,
		},
	]);
	for (const body of [
		{ job_name: "mail_capture", outcome: "failed", failure_kind: privateText },
		{ job_name: "Mail Capture", outcome: "ok" },
		{ job_name: "mail_capture", outcome: "ok", failure_kind: "ECONNRESET" },
		{ job_name: "mail_capture", outcome: "ok", commit_sha: "not-a-sha" },
		{ job_name: "mail_capture", outcome: "ok", expected_interval_minutes: 0 },
		{ job_name: "mail_capture", outcome: "ok", note: privateText },
		{
			job_name: "mail_capture",
			outcome: "ok",
			started_at: iso(5),
			finished_at: iso(1),
		},
	]) {
		const [status] = await heartbeat(body);
		assert.equal(status, 400, JSON.stringify(body));
	}
	assert.equal(
		(
			await heartbeat(
				{ job_name: "mail_capture", outcome: "ok" },
				{ job: "not_a_job", for_user: "dell" },
			)
		)[0],
		403,
	);
	assert.equal((await ledger()).length, 3);

	const replayed = {
		job_name: "studio.backup",
		outcome: "failed",
		started_at: iso(5),
		finished_at: iso(6),
	};
	const joeCaller = { job: "job_health", for_user: "joe" };
	assert.deepEqual(await heartbeat(replayed, joeCaller), [
		200,
		{ recorded: true },
	]);
	assert.deepEqual(await heartbeat(replayed, joeCaller), [
		200,
		{ recorded: true },
	]);
	assert.partialDeepStrictEqual(await health(), [
		{ job_name: "mail_capture" },
		{ job_name: "studio.backup", consecutive_failures: 2 },
	]);
	assert.equal((await ledger()).length, 4);
});

test("System and Marketing report the same failed LinkedIn sync despite a successful heartbeat", async (t) => {
	await emptyLedger();
	mock.timers.enable({ apis: ["Date"], now: T });
	t.after(() => mock.timers.reset());
	for (const owner of ["joe", "dell"]) {
		assert.deepEqual(
			await heartbeat(
				{
					job_name: "marketing_linkedin",
					outcome: "ok",
					started_at: iso(-30),
					finished_at: iso(-9),
					expected_interval_minutes: 1440,
				},
				{ job: "job_health", for_user: owner },
			),
			[200, { recorded: true }],
		);
	}
	await db.query(
		`insert into metric_sync (source, owner_party_id, run_on, started_at, finished_at, outcome, posts_read, error)
		values ('linkedin_chrome', $1, '2026-11-30', $3, $3, 'ok', 1, null),
			('linkedin_chrome', $1, '2026-12-01', $4, $5, 'failed', 0, 'chrome_timeout'),
			('linkedin_chrome', $2, '2026-12-01', $4, $5, 'ok', 1, null)`,
		[joe, dell, iso(-1440), iso(-29), iso(-10)],
	);
	t.after(() =>
		db.query("delete from metric_sync where owner_party_id in ($1, $2)", [
			joe,
			dell,
		]),
	);

	const read = (path: string) =>
		request({ user: "dell" }, path, { method: "GET" });
	const marketing = await read("marketing/syncs");
	assert.equal(marketing.status, 200);
	const { syncs } = (await marketing.json()) as {
		syncs: { owner: { slug: string } }[];
	};
	assert.partialDeepStrictEqual(
		syncs.toSorted((a, b) => a.owner.slug.localeCompare(b.owner.slug)),
		[
			{ owner: { slug: "dell" }, outcome: "ok" },
			{ owner: { slug: "joe" }, outcome: "failed", error: "chrome_timeout" },
		],
	);
	const system = await read("job-runs/system");
	assert.equal(system.status, 200);
	assert.partialDeepStrictEqual(await system.json(), {
		jobs: [
			{ owner_slug: "dell", status: "healthy" },
			{
				owner_slug: "joe",
				status: "failing",
				last_run_at: iso(-10),
				last_failed_at: iso(-10),
				last_ok_at: iso(-1440),
				last_failure_kind: "chrome_timeout",
				consecutive_failures: 1,
			},
		],
	});

	mock.timers.tick(24 * 60 * 60_000);
	await db.query(
		`insert into metric_sync (source, owner_party_id, run_on, started_at, finished_at, outcome, posts_read)
		values ('linkedin_chrome', $1, '2026-12-02', $2, $2, 'ok', 1)`,
		[joe, iso(1430)],
	);
	assert.partialDeepStrictEqual(await (await read("job-runs/system")).json(), {
		jobs: [
			{ owner_slug: "dell", status: "healthy" },
			{ owner_slug: "joe", status: "healthy", consecutive_failures: 0 },
		],
	});
});

test("System jobs need a signed-in partner and read each job's health in plain words", async (t) => {
	await emptyLedger();
	mock.timers.enable({ apis: ["Date"], now: T });
	t.after(() => mock.timers.reset());
	const minutesAgo = (minutes: number) => iso(-minutes);
	const recent = minutesAgo(10);
	await db.query(
		`insert into job_health (job_name, source, owner_user_id, last_started_at, last_finished_at, last_ok_at,
			last_outcome, last_failure_kind, consecutive_failures, commit_sha, expected_interval_minutes, alert_open)
		values
			('morning_digest', 'engine_cron', null, $1, $1, $1, 'ok', null, 0, null, 240, false),
			('paid_ads', 'engine_cron', null, $1, $1, $3, 'failed', '57P01', 2, null, 240, true),
			('mail_capture', 'mac_job', $4, $2, $2, $2, 'ok', null, 0, 'abc1234', 240, false)`,
		[recent, minutesAgo(600), minutesAgo(40), dell],
	);
	await db.query(
		`insert into job_run (job_name, source, started_at, finished_at, outcome, failure_kind)
		values ('paid_ads', 'engine_cron', $1, $1, 'failed', '57P01')`,
		[recent],
	);
	const signedOut = await request(
		{ job: "job_health" },
		"/api/engine/job-runs/system",
		{ method: "GET" },
	);
	assert.equal(signedOut.status, 401);
	const response = await request({ user: "dell" }, "job-runs/system", {
		method: "GET",
	});
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Cache-Control"), "private, no-store");
	const body = (await response.json()) as SystemJobs;
	assert.equal(body.checked_at, iso(0));
	assert.deepEqual(
		body.jobs.map(
			(job: { label: string; status: string; owner_slug: string | null }) => [
				job.label,
				job.owner_slug,
				job.status,
			],
		),
		[
			["Mail capture", "dell", "overdue"],
			["Morning summary", null, "healthy"],
			["Paid ads", null, "failing"],
		],
	);
	const [mac, , failing] = body.jobs;
	assert.ok(mac && failing);
	assert.deepEqual(Object.keys(failing).sort(), [
		"alert_open",
		"commit_sha",
		"consecutive_failures",
		"expected_interval_minutes",
		"job_name",
		"label",
		"last_failed_at",
		"last_failure_kind",
		"last_ok_at",
		"last_run_at",
		"owner_slug",
		"source",
		"status",
	]);
	assert.partialDeepStrictEqual(failing, {
		job_name: "paid_ads",
		source: "engine_cron",
		consecutive_failures: 2,
		last_failure_kind: "57P01",
		last_failed_at: recent,
		expected_interval_minutes: 240,
		alert_open: true,
	});
	assert.equal(mac.last_failed_at, null);
	assert.equal(mac.commit_sha, "abc1234");
});

type Mail = { to: unknown; subject: string; text?: string; from: unknown };
const mailbox = (sent: Mail[]): Pick<SendEmail, "send"> => ({
	send: async (message: EmailMessage | EmailMessageBuilder) => {
		assert.ok("subject" in message);
		const { to, subject, text, from } = message;
		sent.push({ to, subject, ...(text !== undefined && { text }), from });
		return { messageId: "example" };
	},
});
const mailEnv = (sent: Mail[], touched: Set<string>) =>
	new Proxy(
		{
			DATABASE_WRITER: { connectionString: writerUrl },
			PARTNER_APP_ORIGIN: "https://app.example.test",
			PORTAL_MAIL: mailbox(sent),
		},
		{
			get(target, key, receiver) {
				if (typeof key === "string") touched.add(key);
				return Reflect.get(target, key, receiver);
			},
		},
	);

test("a stopped job emails Joe alone, waits six hours before repeating, and sends one recovery note", async () => {
	await emptyLedger();
	const sent: Mail[] = [];
	const touched = new Set<string>();
	const env = mailEnv(sent, touched);
	const fail = (minutes: number) =>
		runTrackedJob(
			writerUrl,
			{
				jobName: "morning_digest",
				expectedIntervalMinutes: 240,
				now: () => at(minutes),
			},
			async () => {
				throw Object.assign(new Error(privateText), { code: "57P01" });
			},
		);
	const warn = mock.method(console, "warn", () => {});
	await fail(-30);
	await fail(-15);
	warn.mock.restore();
	await heartbeat({
		job_name: "mail_capture",
		outcome: "ok",
		commit_sha: "abc1234",
		expected_interval_minutes: 60,
		started_at: iso(-8 * 60),
		finished_at: iso(-8 * 60),
	});

	await checkStoppedJobsAndAlert(env, at(0));
	assert.equal(sent.length, 1);
	const [stopped] = sent;
	assert.ok(stopped);
	assert.equal(stopped.to, "joe@example.test");
	assert.deepEqual(stopped.from, {
		name: "DoctorCRE System health",
		email: "portal@doctorcre.com",
	});
	assert.equal(stopped.subject, "DoctorCRE: 2 jobs stopped");
	assert.equal(
		stopped.text,
		[
			"These jobs need a look:",
			"",
			"- Mail capture for Dell (Mac): no good run for 8 hours; it should run every 60 minutes. Commit abc1234.",
			"- Morning summary (Engine): failed 2 runs in a row. Reason: 57P01.",
			"",
			"System health: https://app.example.test/status",
		].join("\n"),
	);
	assert.doesNotMatch(JSON.stringify(sent), /Example|dell@example/);
	assert.deepEqual(
		(await health()).map(({ job_name, alert_open }) => [job_name, alert_open]),
		[
			["mail_capture", true],
			["morning_digest", true],
		],
	);

	await checkStoppedJobsAndAlert(env, at(60));
	await checkStoppedJobsAndAlert(env, at(5 * 60 + 59));
	assert.equal(sent.length, 1);
	await checkStoppedJobsAndAlert(env, at(6 * 60));
	assert.equal(sent.length, 2);
	assert.equal(sent[1]?.subject, "DoctorCRE: 2 jobs stopped");

	await runTrackedJob(
		writerUrl,
		{
			jobName: "morning_digest",
			expectedIntervalMinutes: 240,
			now: () => at(6 * 60 + 5),
		},
		async () => "sent",
	);
	await checkStoppedJobsAndAlert(env, at(6 * 60 + 15));
	assert.equal(sent.length, 3);
	assert.equal(sent[2]?.subject, "DoctorCRE: Morning summary is running again");
	assert.equal(
		sent[2]?.text,
		[
			"Running again:",
			"",
			"- Morning summary (Engine)",
			"",
			"System health: https://app.example.test/status",
		].join("\n"),
	);
	await checkStoppedJobsAndAlert(env, at(6 * 60 + 30));
	assert.equal(sent.length, 3);
	assert.deepEqual([...touched].sort(), [
		"DATABASE_WRITER",
		"ENGINE_ENVIRONMENT",
		"PARTNER_APP_ORIGIN",
		"PORTAL_MAIL",
		"PORTAL_MAIL_SENDER",
	]);
});

async function queueDocJobs(
	t: TestContext,
	owner: string,
	waiting: { judgment?: number; work?: number },
) {
	const [activity, event] = [randomUUID(), randomUUID()];
	const old = (sql: string) =>
		db.query(`begin; set local engine.job = 'old_system'; ${sql} commit;`);
	t.after(() =>
		old(`delete from doc_work where event_id = '${event}';
			delete from doc_event where id = '${event}';
			delete from doc_judgment_job where activity_id = '${activity}';`),
	);
	if (waiting.judgment !== undefined)
		await old(`
			insert into activity (id, kind, happened_at) values ('${activity}', 'email', '${iso(0)}');
			insert into activity_about (activity_id, party_id) values ('${activity}', '${sender}');
			insert into email (activity_id, message_id, sender, subject, body)
				values ('${activity}', '${activity}', 'sender@example.test', 'Example', 'Example body');
			insert into email_mailbox (activity_id, user_id) values ('${activity}', '${owner}');
			insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind, created_at)
				values ('${owner}', '${activity}', gen_random_uuid(), 'email_summary', '${iso(-waiting.judgment)}');`);
	if (waiting.work !== undefined)
		await old(`
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values ('${event}', '${event}', 'weekly_practice_list', '${owner}', 'practice', '${owner}', '1');
			insert into doc_work (event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents, created_at)
				values ('${event}', '${owner}', 60, 0, '${iso(-waiting.work)}');`);
	return { activity, event };
}

const queueHealth = async () =>
	(await health())
		.filter(({ job_name }) => job_name.startsWith("doc_"))
		.map(({ job_name, owner, last_outcome }) => [job_name, owner, last_outcome])
		.sort();

test("a partner's Doc queue turns unhealthy once mail waits two hours or work waits a day", async (t) => {
	await emptyLedger();
	await queueDocJobs(t, joe, { judgment: 119, work: 24 * 60 - 1 });
	await queueDocJobs(t, dell, { judgment: 121, work: 24 * 60 + 1 });
	await checkDocQueues(writerUrl, at(0), 240);
	assert.deepEqual(await queueHealth(), [
		["doc_judgment_queue", "dell", "failed"],
		["doc_judgment_queue", "joe", "ok"],
		["doc_work_queue", "dell", "failed"],
		["doc_work_queue", "joe", "ok"],
	]);
});

test("a stalled Doc queue emails Joe which partner's Mac to check, even while the backup dispatch runs cleanly", async (t) => {
	await emptyLedger();
	const { activity } = await queueDocJobs(t, dell, { judgment: 9 * 24 * 60 });
	await runTrackedJob(
		writerUrl,
		{ jobName: "doc_backup", expectedIntervalMinutes: 240, now: () => at(0) },
		() => dispatchDocBackup({ DOC_BACKUP: "false" }),
	);
	const sent: Mail[] = [];
	const env = mailEnv(sent, new Set());
	await checkDocQueues(writerUrl, at(0), 240);
	await checkStoppedJobsAndAlert(env, at(0));
	assert.equal(sent[0]?.to, "joe@example.test");
	assert.equal(sent[0]?.subject, "DoctorCRE: Doc mail queue stopped");
	assert.match(
		sent[0]?.text ?? "",
		/- Doc mail queue for Dell \(Engine\): a job has waited more than 2 hours\. Check that Dell's Mac is on and Doc is running\./,
	);
	mock.timers.enable({ apis: ["Date"], now: T });
	t.after(() => mock.timers.reset());
	const response = await request({ user: "dell" }, "job-runs/system", {
		method: "GET",
	});
	const { jobs } = (await response.json()) as SystemJobs;
	assert.deepEqual(
		jobs.map(({ label, owner_slug, status }) => [label, owner_slug, status]),
		[
			["Doc backup dispatch", null, "healthy"],
			["Doc mail queue", "dell", "failing"],
			["Doc mail queue", "joe", "healthy"],
			["Doc work queue", "dell", "healthy"],
			["Doc work queue", "joe", "healthy"],
		],
	);

	await db.query("delete from doc_judgment_job where activity_id = $1", [
		activity,
	]);
	await checkDocQueues(writerUrl, at(15), 240);
	await checkStoppedJobsAndAlert(env, at(15));
	assert.equal(sent[1]?.subject, "DoctorCRE: Doc mail queue is running again");
});

test("a claim its Mac abandoned counts as waiting, and a retried job waits from its last failure", async (t) => {
	await emptyLedger();
	const abandoned = await queueDocJobs(t, joe, { judgment: 180 });
	await db.query(
		`update doc_judgment_job set state = 'working', claim_id = uuidv7(),
			claim_until = $2, claim_source_hash = '\\x00' where activity_id = $1`,
		[abandoned.activity, iso(5)],
	);
	const retried = await queueDocJobs(t, dell, { judgment: 180 });
	await db.query(
		`insert into job_run (job_name, source, owner_user_id, started_at, finished_at, outcome, failure_kind)
		select 'doc_judgment.' || id, 'mac_job', owner_user_id, $2, $2, 'failed', 'judgment_failed'
		from doc_judgment_job where activity_id = $1`,
		[retried.activity, iso(-60)],
	);
	const mail = async () =>
		(await queueHealth()).filter(([name]) => name === "doc_judgment_queue");
	await checkDocQueues(writerUrl, at(0), 240);
	assert.deepEqual(await mail(), [
		["doc_judgment_queue", "dell", "ok"],
		["doc_judgment_queue", "joe", "ok"],
	]);
	await checkDocQueues(writerUrl, at(6), 240);
	assert.deepEqual(await mail(), [
		["doc_judgment_queue", "dell", "ok"],
		["doc_judgment_queue", "joe", "failed"],
	]);
});

test("overlapping ticks email a stopped job once", async () => {
	await emptyLedger();
	const warn = mock.method(console, "warn", () => {});
	for (const minutes of [-30, -15])
		await runTrackedJob(
			writerUrl,
			{
				jobName: "meta_sync",
				expectedIntervalMinutes: 240,
				now: () => at(minutes),
			},
			async () => {
				throw new TypeError(privateText);
			},
		);
	warn.mock.restore();
	const sent: Mail[] = [];
	const env = mailEnv(sent, new Set());
	await Promise.all([
		checkStoppedJobsAndAlert(env, at(0)),
		checkStoppedJobsAndAlert(env, at(0)),
		checkStoppedJobsAndAlert(env, at(1)),
	]);
	assert.deepEqual(
		sent.map(({ subject }) => subject),
		["DoctorCRE: Meta insights sync stopped"],
	);
});

test("a stopped job stays marked for the next tick when the email cannot leave", async () => {
	await emptyLedger();
	const warn = mock.method(console, "warn", () => {});
	for (const minutes of [-30, -15])
		await runTrackedJob(
			writerUrl,
			{
				jobName: "paid_ads",
				expectedIntervalMinutes: 240,
				now: () => at(minutes),
			},
			async () => {
				throw new TypeError(privateText);
			},
		);
	warn.mock.restore();
	const refusing = {
		DATABASE_WRITER: { connectionString: writerUrl },
		PARTNER_APP_ORIGIN: "https://app.example.test",
		PORTAL_MAIL: {
			send: async () => {
				throw new Error("synthetic mail outage");
			},
		},
	};
	await assert.rejects(checkStoppedJobsAndAlert(refusing, at(0)));
	assert.deepEqual(
		(await health()).map(({ alert_open }) => alert_open),
		[false],
	);
});

async function scheduledTick(
	t: TestContext,
	connectionString: string,
	sent: Mail[] = [],
) {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			return specifier === "cloudflare:workers"
				? {
						url: "data:text/javascript,export class WorkerEntrypoint {}",
						shortCircuit: true,
					}
				: nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { default: worker } = await import("./worker-entry.ts");
	t.mock.method(console, "warn", () => {});
	return (at: string) =>
		worker.scheduled(
			{
				cron: "*/15 * * * *",
				scheduledTime: Date.parse(at),
				noRetry() {},
			},
			{
				DATABASE_WRITER: { connectionString },
				PARTNER_APP_ORIGIN: "https://app.example.test",
				PORTAL_MAIL: mailbox(sent),
			} as unknown as Parameters<typeof worker.scheduled>[1],
		);
}

test("the scheduled sweep records every tracked Engine job and then checks for stopped jobs", async (t) => {
	await emptyLedger();
	const sent: Mail[] = [];
	const tick = await scheduledTick(t, writerUrl, sent);
	await db.query(`insert into job_health (job_name, source, last_started_at, last_finished_at, last_outcome,
			last_failure_kind, consecutive_failures, expected_interval_minutes)
		values ('studio.backup', 'mac_job', now() - interval '1 hour', now() - interval '1 hour', 'failed', 'unknown', 2, 60)`);
	const { activity } = await queueDocJobs(t, joe, { judgment: 180 });
	await db.query(
		"update doc_judgment_job set state = 'failed' where activity_id = $1",
		[activity],
	);
	await db.query(
		`insert into job_run (job_name, source, owner_user_id, started_at, finished_at, outcome, failure_kind)
		select 'doc_judgment.' || id, 'mac_job', owner_user_id, now() - interval '20 minutes',
			now() - interval '20 minutes', 'failed', 'judgment_failed'
		from doc_judgment_job where activity_id = $1`,
		[activity],
	);
	await tick("2026-12-22T16:00:00Z");
	assert.deepEqual(
		(
			await db.query(
				"select state from doc_judgment_job where activity_id = $1",
				[activity],
			)
		).rows,
		[{ state: "queued" }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select job_name from job_health where source = 'engine_cron' order by job_name",
			)
		).rows.map(({ job_name }) => job_name),
		[
			"attention_alerts",
			"contract_date_warnings",
			"direct_publisher",
			"doc_backup",
			"doc_judgment_queue",
			"doc_judgment_queue",
			"doc_judgment_retries",
			"doc_morning_lists",
			"doc_question_files",
			"doc_standing_jobs",
			"document_extractions",
			"doc_work_queue",
			"doc_work_queue",
			"marketing_publisher",
			"marketing_review_close",
			"meta_sync",
			"morning_digest",
			"nightly_checklist",
			"paid_ads",
			"reply_deadline",
			"territory_radar",
			"workflow_suggestions",
		],
	);
	const { rows: dealJobs } = await db.query(`
		select h.job_name, h.last_outcome, r.outcome as run_outcome
		from job_health h join job_run r
			on r.job_name = h.job_name and r.started_at = h.last_started_at
		where r.source = 'engine_cron'
			and h.job_name in ('attention_alerts', 'nightly_checklist', 'workflow_suggestions')
		order by h.job_name`);
	assert.deepEqual(
		dealJobs,
		["attention_alerts", "nightly_checklist", "workflow_suggestions"].map(
			(job_name) => ({ job_name, last_outcome: "ok", run_outcome: "ok" }),
		),
	);
	assert.deepEqual(
		sent
			.filter(({ subject }) => subject.startsWith("DoctorCRE:"))
			.map(({ to, subject }) => [to, subject]),
		[["joe@example.test", "DoctorCRE: Studio backup stopped"]],
	);
});

async function dealSweepFixture(t: TestContext) {
	const fixture = doorTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const [owner, deal] = [randomUUID(), randomUUID()];
	const write = (statements: string) =>
		fixture.db.query(`begin;
		set local engine.job = 'old_system';
		${statements}
		commit;`);
	await write(`
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Owner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into deal (id, name, kind, owner_user_id)
			values ('${deal}', 'Example Lease', 'lease', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${deal}', '2026-01-01T12:00:00Z', 'negotiation');`);
	const tick = await scheduledTick(t, fixture.writerUrl);
	return { db: fixture.db, save: fixture.save, deal, owner, write, tick };
}

test("checklist ticks share a daily Central receipt with the Mac job", async (t) => {
	const { db, save, deal, write, tick } = await dealSweepFixture(t);
	await write(`
		insert into next_step (deal_id, what, item_title, source_ref, due_on) values
			('${deal}', 'Example checklist', 'First item', 'example:first', '2026-12-22'),
			('${deal}', 'Example checklist', 'Second item', 'example:second', '2026-12-23');`);
	const reminders = async () =>
		(
			await db.query(
				`select due_on::text from home_update
			where deal_id = $1 and changed_by_job = 'nightly_checklist' order by due_on`,
				[deal],
			)
		).rows;
	const receipts = async () =>
		(
			await db.query(`select idempotency_key from save_receipt
			where verb = 'queue-checklist-reminders' order by idempotency_key`)
		).rows;
	const legacyKey = "832fbe59-5e37-52e6-b531-c9aea7abb615";
	await tick("2026-12-22T23:45:00Z");
	assert.deepEqual(await reminders(), [{ due_on: "2026-12-22" }]);
	await tick("2026-12-23T00:00:00Z");
	assert.deepEqual(await reminders(), [{ due_on: "2026-12-22" }]);
	assert.deepEqual(await receipts(), [{ idempotency_key: legacyKey }]);
	assert.deepEqual(
		await save({ job: "nightly_checklist" }, "deals/checklist-reminders", {
			idempotency_key: legacyKey,
			run_date: "2026-12-22",
		}),
		[200, { replayed: true, queued: 1, already_queued: 0 }],
	);
	await tick("2026-12-23T06:00:00Z");
	assert.deepEqual(await reminders(), [
		{ due_on: "2026-12-22" },
		{ due_on: "2026-12-23" },
	]);
	assert.equal((await receipts()).length, 2);
});

test("the next workflow tick proposes after a step finishes and keeps one pending proposal", async (t) => {
	const { db, deal, owner, write, tick } = await dealSweepFixture(t);
	const step = randomUUID();
	await write(`insert into next_step (id, deal_id, what, owner_party_id)
		values ('${step}', '${deal}', 'Send the RFP', '${owner}');`);
	const proposals = async () =>
		(
			await db.query(
				`select id, status, todo_key from proposal
			where deal_id = $1 and kind = 'workflow_step'`,
				[deal],
			)
		).rows;
	await tick("2026-12-22T16:15:00Z");
	assert.deepEqual(await proposals(), []);
	await write(`update next_step set resolution = 'done', done_at = '2026-12-22T16:15:00Z'
		where id = '${step}';`);
	await tick("2026-12-22T16:30:00Z");
	const pending = await proposals();
	assert.deepEqual(
		pending.map(({ status, todo_key }) => ({ status, todo_key })),
		[{ status: "pending", todo_key: "loi_submission" }],
	);
	await tick("2026-12-22T16:45:00Z");
	assert.deepEqual(await proposals(), pending);
});

test("attention ticks alert a newly late deal once", async (t) => {
	const { db, deal, owner, write, tick } = await dealSweepFixture(t);
	const alerts = async () =>
		(
			await db.query(
				`select id, user_id, what from home_update
			where deal_id = $1 and changed_by_job = 'attention_alerts'`,
				[deal],
			)
		).rows;
	await tick("2026-12-22T16:15:00Z");
	assert.deepEqual(await alerts(), []);
	await write(`insert into next_step (deal_id, what, owner_party_id, due_on)
		values ('${deal}', 'Send the RFP', '${owner}', '2000-01-01');`);
	await tick("2026-12-22T16:30:00Z");
	const alerted = await alerts();
	assert.deepEqual(
		alerted.map(({ user_id, what }) => ({ user_id, what })),
		[{ user_id: owner, what: "Late step" }],
	);
	await tick("2026-12-22T16:45:00Z");
	assert.deepEqual(await alerts(), alerted);
});
