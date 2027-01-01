import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { SystemJob, SystemJobStatus } from "../shared/system-jobs.ts";
import { isoMillis, Refusal, refuse } from "./answer.ts";
import {
	type PortalMailSenderBindings,
	portalMailSender,
} from "./client-portal/mail.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { judgmentRun } from "./doc-queue-judgment.ts";
import { failureKind } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { type Stamp, stampNextSave } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";

const ENGINE_JOB_LABELS = {
	attention_alerts: "Deal attention alerts",
	contract_date_warnings: "Contract date warnings",
	direct_publisher: "Direct publisher",
	doc_backup: "Doc backup dispatch",
	doc_judgment_retries: "Doc mail retries",
	doc_morning_lists: "Doc morning lists",
	doc_question_files: "Doc question file cleanup",
	doc_standing_jobs: "Doc standing job dispatch",
	document_extractions: "Filed document reading",
	marketing_publisher: "Marketing publisher",
	marketing_review_close: "Marketing review close",
	meta_sync: "Meta insights sync",
	morning_digest: "Morning summary",
	nightly_checklist: "Deal checklist reminders",
	paid_ads: "Paid ads",
	reply_deadline: "Reply deadline check",
	territory_radar: "Territory Radar",
	workflow_suggestions: "Deal workflow suggestions",
} as const;
type EngineJob = keyof typeof ENGINE_JOB_LABELS;
const DOC_QUEUES = {
	doc_judgment_queue: { label: "Doc mail queue", hours: 2 },
	doc_work_queue: { label: "Doc work queue", hours: 24 },
} as const;
type DocQueue = keyof typeof DOC_QUEUES;
const docQueueHours = new Map<string, number>(
	Object.entries(DOC_QUEUES).map(([name, { hours }]) => [name, hours]),
);
const engineJobLabels = new Map<string, string>([
	...Object.entries(ENGINE_JOB_LABELS),
	...Object.entries(DOC_QUEUES).map(([name, { label }]): [string, string] => [
		name,
		label,
	]),
]);

const JOB_NAME = /^[a-z0-9][a-z0-9_.-]{0,79}$/;
const FAILURE_KIND = /^[A-Za-z0-9_.:-]{1,80}$/;
const COMMIT_SHA = /^[0-9a-f]{7,40}$/;
const HEALTH_STAMP = { job: "job_health" } as const;
const KEEP_RUNS = "30 days";
const OVERDUE_GRACE = 1.5;
const FAILING_AFTER = 2;
const REMIND_AFTER_MS = 6 * 3_600_000;

type JobRun = {
	jobName: string;
	source: SystemJob["source"];
	startedAt: Date;
	finishedAt: Date;
	outcome: "ok" | "failed";
	failureKind: string | null;
	commitSha: string | null;
	expectedIntervalMinutes: number | null;
};

// The run's owner is the partner the stamp works for, if any. A replayed run changes nothing.
function saveJobRun(writer: string, stamp: Stamp, run: JobRun) {
	return nextTransaction(writer, "save", async (tx) => {
		const owner = await stampNextSave(tx, stamp);
		const recorded = await sql`
			insert into job_run (job_name, source, owner_user_id, started_at, finished_at, outcome, failure_kind, commit_sha)
			values (${run.jobName}, ${run.source}, ${owner}, ${run.startedAt}, ${run.finishedAt},
				${run.outcome}, ${run.failureKind}, ${run.commitSha})
			on conflict (job_name, owner_user_id, started_at) do nothing
			returning id`.execute(tx);
		if (recorded.rows.length === 0) return;
		const ok = run.outcome === "ok";
		await sql`
			insert into job_health (job_name, source, owner_user_id, last_started_at, last_finished_at,
				last_ok_at, last_outcome, last_failure_kind, consecutive_failures,
				commit_sha, expected_interval_minutes, updated_at)
			values (${run.jobName}, ${run.source}, ${owner}, ${run.startedAt}, ${run.finishedAt},
				${ok ? run.finishedAt : null}, ${run.outcome},
				${run.failureKind}, ${ok ? 0 : 1}, ${run.commitSha}, ${run.expectedIntervalMinutes}, now())
			on conflict (job_name, owner_user_id) do update set
				source = excluded.source,
				last_started_at = excluded.last_started_at,
				last_finished_at = excluded.last_finished_at,
				last_ok_at = coalesce(excluded.last_ok_at, job_health.last_ok_at),
				last_outcome = excluded.last_outcome,
				last_failure_kind = excluded.last_failure_kind,
				consecutive_failures = case when excluded.last_outcome = 'ok' then 0
					else job_health.consecutive_failures + 1 end,
				commit_sha = excluded.commit_sha,
				expected_interval_minutes = excluded.expected_interval_minutes,
				updated_at = excluded.updated_at`.execute(tx);
		await sql`
			delete from job_run where job_name = ${run.jobName}
				and started_at < ${run.finishedAt}::timestamptz - ${KEEP_RUNS}::interval`.execute(
			tx,
		);
	});
}

// A scheduled job's failure is recorded and logged, never thrown, so one job cannot stop the sweep.
export async function runTrackedJob<T>(
	writer: string | undefined,
	{
		jobName,
		expectedIntervalMinutes,
		now = () => new Date(),
	}: { jobName: EngineJob; expectedIntervalMinutes: number; now?: () => Date },
	job: () => Promise<T>,
): Promise<T | undefined> {
	const startedAt = now();
	let result: T | undefined;
	let failure: string | null = null;
	try {
		result = await job();
	} catch (error) {
		failure = failureKind(error);
		console.warn(`${ENGINE_JOB_LABELS[jobName]} failed:`, failure);
	}
	if (writer)
		await saveJobRun(writer, HEALTH_STAMP, {
			jobName,
			source: "engine_cron",
			startedAt,
			finishedAt: now(),
			outcome: failure ? "failed" : "ok",
			failureKind: failure,
			commitSha: null,
			expectedIntervalMinutes,
		}).catch((error) =>
			console.warn("Job health record failed:", failureKind(error)),
		);
	return result;
}

const heartbeat = z
	.strictObject({
		job_name: z.string().regex(JOB_NAME),
		outcome: z.enum(["ok", "failed"]),
		failure_kind: z.string().regex(FAILURE_KIND).optional(),
		commit_sha: z.string().regex(COMMIT_SHA).optional(),
		expected_interval_minutes: z.int().min(1).max(43_200).optional(),
		started_at: z.iso.datetime({ offset: true }).optional(),
		finished_at: z.iso.datetime({ offset: true }).optional(),
	})
	.refine(({ outcome, failure_kind }) => outcome === "failed" || !failure_kind);

// A Mac job reports each run here, naming itself and the partner it works for.
export const jobHealthJobs = new Hono<NextSaveEnv>().post(
	"/heartbeat",
	async (c) => {
		const writer = c.env.DATABASE_WRITER?.connectionString;
		const input = heartbeat.safeParse(await c.req.json().catch(() => null));
		if (!input.success) return refuse(c, new Refusal(400, "invalid_json"));
		const body = input.data;
		const now = new Date();
		const finishedAt = body.finished_at ? new Date(body.finished_at) : now;
		const startedAt = body.started_at ? new Date(body.started_at) : finishedAt;
		if (startedAt > finishedAt)
			return refuse(c, new Refusal(400, "invalid_range"));
		if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			await saveJobRun(writer, c.get("stamp"), {
				jobName: body.job_name,
				source: "mac_job",
				startedAt,
				finishedAt,
				outcome: body.outcome,
				failureKind:
					body.outcome === "failed" ? (body.failure_kind ?? "unknown") : null,
				commitSha: body.commit_sha ?? null,
				expectedIntervalMinutes: body.expected_interval_minutes ?? null,
			});
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			console.warn("Job heartbeat failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
		return c.json({ recorded: true });
	},
);

type JobHealth = {
	id: string;
	job_name: string;
	source: SystemJob["source"];
	owner_slug: string | null;
	last_started_at: string;
	last_finished_at: string;
	last_ok_at: string | null;
	last_failed_at: string | null;
	last_failure_kind: string | null;
	consecutive_failures: number;
	commit_sha: string | null;
	expected_interval_minutes: number | null;
	alert_open: boolean;
	last_alerted_at: string | null;
	sync_failure: {
		finished_at: string;
		last_ok_at: string | null;
		kind: string;
		consecutive_failures: number;
	} | null;
};

export async function readJobHealth(db: Transaction<DB>) {
	const at = (column: string) => isoMillis(sql.ref(`h.${column}`));
	// The ledger keeps thirty days of runs, so an older failure reads as none.
	const lastFailed = sql`(select r.finished_at from job_run r
		where r.job_name = h.job_name and r.owner_user_id is not distinct from h.owner_user_id
			and r.outcome = 'failed'
		order by r.started_at desc limit 1)`;
	const { rows } = await sql<JobHealth>`
		select h.id, h.job_name, h.source, u.slug as owner_slug,
			${at("last_started_at")} as last_started_at, ${at("last_finished_at")} as last_finished_at,
			${at("last_ok_at")} as last_ok_at, ${isoMillis(lastFailed)} as last_failed_at,
			h.last_failure_kind, h.consecutive_failures, h.commit_sha, h.expected_interval_minutes,
			h.alert_open, ${at("last_alerted_at")} as last_alerted_at, failure.details as sync_failure
		from job_health h left join app_user u on u.id = h.owner_user_id
		left join lateral (
			select m.source, m.owner_party_id, m.run_on, m.finished_at, m.outcome, m.error
			from metric_sync m
			where h.job_name = 'marketing_linkedin' and m.source = 'linkedin_chrome'
				and m.owner_party_id is not distinct from h.owner_user_id
			order by m.run_on desc limit 1
		) sync on sync.finished_at >= h.last_started_at and sync.outcome in ('failed', 'needs_sign_in')
		left join lateral (
			select m.run_on, m.finished_at
			from metric_sync m
			where m.source = sync.source and m.owner_party_id is not distinct from sync.owner_party_id
				and m.outcome in ('ok', 'partial') and m.run_on < sync.run_on
			order by m.run_on desc limit 1
		) good on true
		left join lateral (
			select jsonb_build_object(
				'finished_at', ${isoMillis(sql.ref("sync.finished_at"))},
				'last_ok_at', ${isoMillis(sql.ref("good.finished_at"))},
				'kind', coalesce(sync.error, sync.outcome),
				'consecutive_failures', (select count(*) from metric_sync m
					where m.source = sync.source and m.owner_party_id is not distinct from sync.owner_party_id
						and m.run_on > coalesce(good.run_on, '-infinity'::date))
			) as details where sync.run_on is not null
		) failure on true
		order by h.job_name, u.slug nulls first
		limit 200`.execute(db);
	return rows;
}

const lastGoodRun = (job: JobHealth) =>
	Date.parse(job.last_ok_at ?? job.last_started_at);

function jobStatus(job: JobHealth, now: number): SystemJobStatus {
	// A queue fails its check only after hours of waiting, so one reading is enough.
	const failingAfter = docQueueHours.has(job.job_name) ? 1 : FAILING_AFTER;
	if (job.consecutive_failures >= failingAfter) return "failing";
	const interval = job.expected_interval_minutes;
	if (interval && now - lastGoodRun(job) > interval * 60_000 * OVERDUE_GRACE)
		return "overdue";
	return "healthy";
}

const capitalized = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

const jobLabel = (name: string) =>
	engineJobLabels.get(name) ?? capitalized(name.replace(/[_.-]+/g, " "));

export function systemJob(job: JobHealth, now: number): SystemJob {
	// The heartbeat records submission of the sync, which can succeed even when Chrome fails.
	const sync = job.sync_failure;
	return {
		job_name: job.job_name,
		label: jobLabel(job.job_name),
		source: job.source,
		owner_slug: job.owner_slug,
		status: sync ? "failing" : jobStatus(job, now),
		last_run_at: sync?.finished_at ?? job.last_finished_at,
		last_ok_at: sync ? sync.last_ok_at : job.last_ok_at,
		last_failed_at: sync?.finished_at ?? job.last_failed_at,
		consecutive_failures:
			sync?.consecutive_failures ?? job.consecutive_failures,
		last_failure_kind: sync
			? FAILURE_KIND.test(sync.kind)
				? sync.kind
				: "unknown"
			: job.last_failure_kind,
		commit_sha: job.commit_sha,
		expected_interval_minutes: job.expected_interval_minutes,
		alert_open: job.alert_open,
	};
}

type AlertChange = "stopped" | "recovered";

function alertChange(job: JobHealth, now: number): AlertChange | null {
	if (jobStatus(job, now) === "healthy")
		return job.alert_open ? "recovered" : null;
	const quiet =
		job.alert_open &&
		job.last_alerted_at !== null &&
		now - Date.parse(job.last_alerted_at) < REMIND_AFTER_MS;
	return quiet ? null : "stopped";
}

function duration(ms: number) {
	const minutes = Math.round(ms / 60_000);
	if (minutes < 120) return `${minutes} minutes`;
	const hours = Math.round(minutes / 60);
	return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
}

function jobTitle(job: JobHealth) {
	const owner = job.owner_slug ? ` for ${capitalized(job.owner_slug)}` : "";
	const source = job.source === "mac_job" ? "Mac" : "Engine";
	return `${jobLabel(job.job_name)}${owner} (${source})`;
}

function failingProblem(job: JobHealth) {
	const hours = docQueueHours.get(job.job_name);
	if (hours === undefined)
		return `failed ${job.consecutive_failures} runs in a row. Reason: ${job.last_failure_kind}.`;
	return `a job has waited more than ${hours} hours. Check that ${capitalized(job.owner_slug ?? "the partner")}'s Mac is on and Doc is running.`;
}

function stoppedLine(job: JobHealth, now: number) {
	const problem =
		jobStatus(job, now) === "failing"
			? failingProblem(job)
			: `no good run for ${duration(now - lastGoodRun(job))}; it should run every ${duration((job.expected_interval_minutes ?? 0) * 60_000)}.`;
	const commit = job.commit_sha ? ` Commit ${job.commit_sha.slice(0, 7)}.` : "";
	return `- ${jobTitle(job)}: ${problem}${commit}`;
}

function jobCount(jobs: JobHealth[], one: string, many: string) {
	const [first] = jobs;
	return jobs.length === 1 && first
		? `${jobLabel(first.job_name)} ${one}`
		: `${jobs.length} jobs ${many}`;
}

const section = (title: string, lines: string[]) =>
	lines.length ? [title, "", ...lines, ""] : [];

function alertEmail(
	stopped: JobHealth[],
	recovered: JobHealth[],
	origin: string,
	now: number,
) {
	const subject = stopped.length
		? jobCount(stopped, "stopped", "stopped")
		: jobCount(recovered, "is running again", "are running again");
	return {
		subject: `DoctorCRE: ${subject}`,
		text: [
			...section(
				"These jobs need a look:",
				stopped.map((job) => stoppedLine(job, now)),
			),
			...section(
				"Running again:",
				recovered.map((job) => `- ${jobTitle(job)}`),
			),
			`System health: ${origin}/status`,
		].join("\n"),
	};
}

// A queued job, or one whose claim lapsed, is waiting. A retried judgment waits from its last failure.
function readStalledQueues(writer: string, owner: string, now: Date) {
	return docLinkOwnerTransaction(writer, owner, async (tx) => {
		const waiting = sql`owner_user_id = ${owner}
			and (state = 'queued' or (state = 'working' and claim_until <= ${now}))`;
		const before = (queue: DocQueue) =>
			sql`${now}::timestamptz - ${DOC_QUEUES[queue].hours} * interval '1 hour'`;
		const { rows } = await sql<Record<DocQueue, boolean>>`
			select exists (
				select from doc_judgment_job j where ${waiting} and coalesce((
					select max(r.finished_at) from job_run r where r.job_name = ${judgmentRun(sql`j.id`)}
				), j.created_at) < ${before("doc_judgment_queue")}
			) as doc_judgment_queue, exists (
				select from doc_work where ${waiting} and created_at < ${before("doc_work_queue")}
			) as doc_work_queue`.execute(tx);
		return rows[0];
	});
}

// Each partner's queue has its own health row, so a clean or switched-off backup dispatch cannot hide a stall.
export async function checkDocQueues(
	writer: string,
	now: Date,
	expectedIntervalMinutes: number,
) {
	const partners = await nextTransaction(writer, "job", (tx) =>
		tx
			.selectFrom("app_user")
			.select(["id", "slug"])
			.where("is_account_partner", "=", true)
			.orderBy("slug")
			.execute(),
	);
	for (const { id, slug } of partners) {
		const stalled = await readStalledQueues(writer, id, now);
		for (const queue of ["doc_judgment_queue", "doc_work_queue"] as const)
			await saveJobRun(
				writer,
				{ ...HEALTH_STAMP, for_user: slug },
				{
					jobName: queue,
					source: "engine_cron",
					startedAt: now,
					finishedAt: now,
					outcome: stalled?.[queue] ? "failed" : "ok",
					failureKind: stalled?.[queue]
						? `waiting_over_${DOC_QUEUES[queue].hours}_hours`
						: null,
					commitSha: null,
					expectedIntervalMinutes,
				},
			);
	}
}

function healthTransaction<T>(
	writer: string,
	run: (tx: Transaction<DB>) => Promise<T>,
) {
	return nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, HEALTH_STAMP);
		return run(tx);
	});
}

type JobAlertBindings = PortalMailSenderBindings & {
	DATABASE_WRITER?: { connectionString: string };
	PORTAL_MAIL?: Pick<SendEmail, "send">;
	PARTNER_APP_ORIGIN?: string;
};

// Stopped-job news goes to Joe by email only, never to a phone.
export async function checkStoppedJobsAndAlert(
	env: JobAlertBindings,
	now: Date,
) {
	const writer = env.DATABASE_WRITER?.connectionString;
	const mail = env.PORTAL_MAIL;
	const origin = env.PARTNER_APP_ORIGIN;
	if (!writer || !mail || !origin) return;
	const { jobs, address } = await nextTransaction(writer, "job", async (tx) => {
		const {
			rows: [joe],
		} = await sql<{ address: string | null }>`
			select (select address from party_email where party_id = u.id
				order by is_primary desc, created_at, id limit 1) as address
			from app_user u where u.slug = 'joe' and u.is_account_partner`.execute(
			tx,
		);
		return { jobs: await readJobHealth(tx), address: joe?.address };
	});
	const at = now.getTime();
	const changed = jobs.map((job) => [job, alertChange(job, at)] as const);
	const stopped = changed.flatMap(([job, change]) =>
		change === "stopped" ? [job] : [],
	);
	const recovered = changed.flatMap(([job, change]) =>
		change === "recovered" ? [job] : [],
	);
	if (!address || !(stopped.length || recovered.length)) return;
	const stoppedIds = stopped.map(({ id }) => id);
	const recoveredIds = recovered.map(({ id }) => id);
	// Each job is claimed before the email leaves, so overlapping ticks send it once.
	const claimed = await healthTransaction(writer, async (tx) => {
		const { rows } = await sql<{ id: string }>`
			update job_health set alert_open = (id = any(${stoppedIds}::uuid[])),
				last_alerted_at = case when id = any(${stoppedIds}::uuid[]) then ${now} else last_alerted_at end
			where id in (select id from job_health
				where (id = any(${stoppedIds}::uuid[])
						and (not alert_open or last_alerted_at <= ${new Date(at - REMIND_AFTER_MS)}))
					or (id = any(${recoveredIds}::uuid[]) and alert_open)
				for update skip locked)
			returning id`.execute(tx);
		return rows.map(({ id }) => id);
	});
	if (claimed.length === 0) return;
	const mine = (job: JobHealth) => claimed.includes(job.id);
	try {
		await mail.send({
			from: { name: "DoctorCRE System health", email: portalMailSender(env) },
			to: address,
			...alertEmail(stopped.filter(mine), recovered.filter(mine), origin, at),
		});
	} catch (error) {
		// An email that never left reopens its jobs for the next tick.
		const prior = jobs
			.filter(mine)
			.map(({ id, alert_open, last_alerted_at }) => ({
				id,
				alert_open,
				last_alerted_at,
			}));
		await healthTransaction(writer, (tx) =>
			sql`
				update job_health h set alert_open = prior.alert_open, last_alerted_at = prior.last_alerted_at
				from jsonb_to_recordset(${JSON.stringify(prior)}::jsonb)
					as prior (id uuid, alert_open boolean, last_alerted_at timestamptz)
				where h.id = prior.id`.execute(tx),
		);
		throw error;
	}
}
