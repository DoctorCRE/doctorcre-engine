import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	PracticeDiagnostics,
	PracticeSource,
} from "../shared/practice-diagnostics.ts";
import {
	SOURCE_HEALTH_V2,
	type SourceReading,
} from "../shared/source-health.ts";
import type { SystemJobs } from "../shared/system-jobs.ts";
import {
	answerNextRead,
	checkFields,
	isoMillis,
	Refusal,
	refuse,
} from "./answer.ts";
import { readHydrationGaps } from "./deal-data-hydration/diagnostics.ts";
import { docLinkOnline, docLinkRecentlySeen } from "./doc-link.ts";
import { readDocScoreboard } from "./doc-scoreboard.ts";
import { failureKind } from "./failure.ts";
import { readJobHealth, systemJob } from "./job-health.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { WriterEnv } from "./save.ts";
import {
	type DocHealth,
	freshness,
	type MailHeartbeat,
	mailFreshness,
	readSourceHealth,
} from "./source-health.ts";
import { readDuplicateEffects, readReviewDiagnostics } from "./who-did-what.ts";

type JobRunsEnv = WriterEnv & {
	Bindings: { LIVE_CHANNEL?: LiveChannelBinding };
};

async function readOutlookRuns(db: Transaction<DB>, userId: string) {
	const lastMailChange = sql`(select c.changed_at from change c
		where c.changed_by_job = 'mail_capture' and c.changed_for_user_id = u.id
			and c.table_name in ('email_mailbox', 'activity_about', 'proposal')
			and case c.table_name
				when 'email_mailbox' then c.action = 'insert' and c.record ->> 'user_id' = u.id::text
				when 'activity_about' then c.action = 'insert' and exists (
					select from email_mailbox m where m.user_id = u.id
						and m.activity_id = (c.record ->> 'activity_id')::uuid
				)
				when 'proposal' then c.action = 'update' and c.new_value ->> 'superseded_reason' = 'Moved to Leads'
			end
		order by c.changed_at desc limit 1)`;
	// The copy preserves the filing stamp on the link and audits the insert as old_system.
	const lastMailFiling = sql`(select max(a.changed_at) from activity_about a
		join email_mailbox m on m.activity_id = a.activity_id and m.user_id = u.id
		where a.changed_by_job = 'mail_capture' and a.changed_for_user_id = u.id)`;
	const lastMailSave = sql`greatest(${lastMailChange}, ${lastMailFiling})`;
	const {
		rows: [runs],
	} = await sql<{
		id: string;
		mail: string | null;
		mail_heartbeat: MailHeartbeat | null;
		calendar: string | null;
	}>`
		select u.id, ${isoMillis(lastMailSave)} as mail, ${isoMillis(sql.ref("a.observed_at"))} as calendar,
			case when h.id is not null then jsonb_build_object(
				'last_ok_at', ${isoMillis(sql.ref("h.last_ok_at"))}, 'last_outcome', h.last_outcome,
				'expected_interval_minutes', h.expected_interval_minutes) end as mail_heartbeat
		from app_user u left join calendar_agenda a on a.user_id = u.id
			left join job_health h on h.job_name = 'mail_capture' and h.owner_user_id = u.id
		where u.id = ${userId}::uuid and u.is_account_partner
	`.execute(db);
	return runs;
}

function readDocHeartbeat(connectionString: string, userId: string) {
	// The Doc Link owner policy grants access through engine, while engine_reader has no grant.
	return nextTransaction(connectionString, "job", async (db) => {
		await setNextReadViewer(db, userId);
		return db
			.selectFrom("doc_link")
			.select([
				"credential_hash",
				isoMillis(sql.ref("last_seen_at")).as("last_seen_at"),
				docLinkRecentlySeen.as("recently_seen"),
			])
			.where("owner_user_id", "=", userId)
			.executeTakeFirst();
	});
}

async function readDocHealth(
	connectionString: string | undefined,
	liveChannel: LiveChannelBinding | undefined,
	userId: string,
): Promise<DocHealth> {
	if (!connectionString) return { last_seen_at: null, online: false };
	const link = await readDocHeartbeat(connectionString, userId).catch(
		(error) => {
			console.warn("Doc heartbeat read failed:", failureKind(error));
			return undefined;
		},
	);
	if (!link) return { last_seen_at: null, online: false };
	const online = await docLinkOnline(
		liveChannel,
		link.credential_hash,
		link.recently_seen,
	).catch((error) => {
		console.warn("Doc live presence check failed:", failureKind(error));
		return false;
	});
	return { last_seen_at: link.last_seen_at, online };
}

// Both stamps are UTC ISO strings with milliseconds, so text order is time order.
const latest = (a: string | null, b: string | null) =>
	a && b ? (a > b ? a : b) : (a ?? b);

export const jobRuns = new Hono<JobRunsEnv>().get("/job-runs", async (c) => {
	const { DATABASE, DATABASE_WRITER } = c.env;
	const unavailable = () => refuse(c, new Refusal(503, "database_unavailable"));
	if (!DATABASE || !DATABASE_WRITER) return unavailable();
	try {
		const outlook = await nextPartnerRead(
			DATABASE.connectionString,
			c.get("partner").slug,
			async (db, id) => (id ? readOutlookRuns(db, id) : undefined),
		);
		if (!outlook) return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const doc = await readDocHeartbeat(
			DATABASE_WRITER.connectionString,
			outlook.id,
		);
		return c.json({
			jobs: [
				{
					job: "mail",
					last_success_at: latest(
						outlook.mail,
						outlook.mail_heartbeat?.last_ok_at ?? null,
					),
					source:
						"Latest Outlook mail check or recorded mail save. A check that finds no new mail still counts.",
				},
				{
					job: "calendar",
					last_success_at: outlook.calendar,
					source: "Observation time of the latest stored Outlook agenda.",
				},
				{
					job: "doc",
					last_success_at: doc?.last_seen_at ?? null,
					source: "Latest recorded Doc Link heartbeat from the Mac claim door.",
				},
			],
		});
	} catch (error) {
		console.warn("job runs read failed:", failureKind(error));
		return unavailable();
	}
});

jobRuns.get("/job-runs/sources", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const params = new URL(c.req.url).searchParams;
	const invalid = checkFields(params, ["contract"], {
		vocabularies: { contract: [SOURCE_HEALTH_V2] },
	});
	if (invalid) return refuse(c, invalid);
	return answerNextRead(c, "read-source-health", async (db, id) => {
		const outlook = await readOutlookRuns(db, id);
		if (!outlook) return new Refusal(403, "AUTHORIZATION_REFUSED");
		const doc = await readDocHealth(
			c.env.DATABASE_WRITER?.connectionString,
			c.env.LIVE_CHANNEL,
			id,
		);
		return readSourceHealth(
			db,
			outlook,
			doc,
			params.get("contract") === SOURCE_HEALTH_V2,
		);
	});
});

jobRuns.get("/job-runs/system", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const invalid = checkFields(new URL(c.req.url).searchParams, []);
	if (invalid) return refuse(c, invalid);
	const { DATABASE } = c.env;
	if (!DATABASE) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const jobs = await nextPartnerRead(
			DATABASE.connectionString,
			c.get("partner").slug,
			async (db, id) => (id ? readJobHealth(db) : undefined),
		);
		if (!jobs) return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const now = Date.now();
		return c.json({
			checked_at: new Date(now).toISOString(),
			jobs: jobs.map((job) => systemJob(job, now)),
		} satisfies SystemJobs);
	} catch (error) {
		console.warn("System jobs read failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
});

jobRuns.get("/job-runs/doc-scoreboard", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const invalid = checkFields(new URL(c.req.url).searchParams, []);
	if (invalid) return refuse(c, invalid);
	return answerNextRead(c, "read-doc-scoreboard", async (_db, id) => {
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return new Refusal(503, "database_unavailable");
		return (
			(await readDocScoreboard(writer.connectionString, id)) ??
			new Refusal(403, "AUTHORIZATION_REFUSED")
		);
	});
});

async function practiceSources(
	db: Transaction<DB>,
	outlook: NonNullable<Awaited<ReturnType<typeof readOutlookRuns>>>,
): Promise<PracticeDiagnostics["sources"]> {
	const {
		rows: [capture],
	} = await sql<{ calls: string | null; mailbox: boolean }>`
		select exists (select from email_mailbox where user_id = ${outlook.id}::uuid) as mailbox,
			${isoMillis(sql`(select max(c.changed_at) from change c
				join activity a on a.id::text = c.record ->> 'id' and a.kind = 'call'
				where c.table_name = 'activity' and c.action = 'insert'
				and c.changed_by_job = 'call_capture' and c.changed_for_user_id = ${outlook.id}::uuid)`)} as calls
	`.execute(db);
	const now = Date.now();
	const hour = 3_600_000;
	const shown = ({
		status,
		last_success_at,
	}: SourceReading): PracticeSource => ({
		status,
		last_success_at,
	});
	const mailbox = capture?.mailbox ? outlook.mail : null;
	return {
		mail: shown(mailFreshness(now, mailbox, outlook.mail_heartbeat)),
		calendar: shown(freshness(now, outlook.calendar, 18 * hour)),
		calls: shown(freshness(now, capture?.calls ?? null, 24 * hour, "unknown")),
	};
}

jobRuns.get("/job-runs/practice-diagnostics", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const invalid = checkFields(new URL(c.req.url).searchParams, []);
	if (invalid) return refuse(c, invalid);
	return answerNextRead(c, "read-practice-diagnostics", async (db, id) => {
		const outlook = await readOutlookRuns(db, id);
		if (!outlook) return new Refusal(403, "AUTHORIZATION_REFUSED");
		const { repairs: gaps, ...hydration } = await readHydrationGaps(db);
		const {
			repairs: reviews,
			oldest_pending,
			...reviewCounts
		} = await readReviewDiagnostics(db, id);
		const { repairs: duplicateSteps, duplicate_effects } =
			await readDuplicateEffects(db);
		return {
			counts: { ...hydration, ...reviewCounts, duplicate_effects },
			oldest_pending,
			sources: await practiceSources(db, outlook),
			repairs: [...reviews, ...gaps, ...duplicateSteps],
		} satisfies PracticeDiagnostics;
	});
});
