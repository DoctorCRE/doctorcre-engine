import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	PracticeDiagnostics,
	PracticeSource,
} from "../shared/practice-diagnostics.ts";
import { SOURCE_HEALTH_V2 } from "../shared/source-health.ts";
import {
	answerNextRead,
	checkFields,
	isoMillis,
	Refusal,
	refuse,
} from "./answer.ts";
import { readHydrationGaps } from "./deal-data-hydration/diagnostics.ts";
import { failureKind } from "./failure.ts";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { WriterEnv } from "./save.ts";
import { freshness, readSourceHealth } from "./source-health.ts";
import { readDuplicateEffects, readReviewDiagnostics } from "./who-did-what.ts";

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
	} = await sql<{ id: string; mail: string | null; calendar: string | null }>`
		select u.id, ${isoMillis(lastMailSave)} as mail, ${isoMillis(sql.ref("a.observed_at"))} as calendar
		from app_user u left join calendar_agenda a on a.user_id = u.id
		where u.id = ${userId}::uuid and u.is_account_partner
	`.execute(db);
	return runs;
}

function readDocHeartbeat(connectionString: string, userId: string) {
	// The Doc Link owner policy grants access through engine, while engine_reader has no grant.
	return nextTransaction(connectionString, "job", async (db) => {
		await setNextReadViewer(db, userId);
		const link = await db
			.selectFrom("doc_link")
			.select(isoMillis(sql.ref("last_seen_at")).as("last_seen_at"))
			.where("owner_user_id", "=", userId)
			.executeTakeFirst();
		return link?.last_seen_at ?? null;
	});
}

export const jobRuns = new Hono<WriterEnv>().get("/job-runs", async (c) => {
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
					last_success_at: outlook.mail,
					source:
						"Latest recorded Outlook mail save. Quiet runs with no new mail do not advance it.",
				},
				{
					job: "calendar",
					last_success_at: outlook.calendar,
					source: "Observation time of the latest stored Outlook agenda.",
				},
				{
					job: "doc",
					last_success_at: doc,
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
		const writer = c.env.DATABASE_WRITER;
		const doc = writer
			? await readDocHeartbeat(writer.connectionString, id).catch((error) => {
					console.warn("Doc heartbeat read failed:", failureKind(error));
					return null;
				})
			: null;
		return readSourceHealth(
			db,
			outlook,
			doc,
			params.get("contract") === SOURCE_HEALTH_V2,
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
	const reading = (
		last: string | null,
		hours: number,
		quiet: "unknown" | "behind",
	): PracticeSource => {
		const { status, last_success_at } = freshness(
			now,
			last,
			hours * 3_600_000,
			quiet,
		);
		return { status, last_success_at };
	};
	return {
		mail: reading(capture?.mailbox ? outlook.mail : null, 24, "unknown"),
		calendar: reading(outlook.calendar, 18, "behind"),
		calls: reading(capture?.calls ?? null, 24, "unknown"),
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
