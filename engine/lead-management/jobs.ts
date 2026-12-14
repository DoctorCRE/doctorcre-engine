import { createHash } from "node:crypto";
import { Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import {
	LEAD_RADAR_BATCH_LIMIT,
	leadRadarEnrichSchema,
	leadRadarIngestSchema,
} from "../../shared/lead-management.ts";
import { Refusal, refuse } from "../answer.ts";
import { contactHolds } from "../contact-holds.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import { clearedCandidate, isProspect } from "../prospect-eligibility.ts";
import { SaveRefusal } from "../save.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import {
	dueOutreach,
	receiptSchema,
	recordOutreachReceipt,
	saveEmailChecks,
} from "./campaigns.ts";
import { prepareDailyOutreach } from "./daily-outreach.ts";
import { enrichContacts, pendingEnrichment } from "./enrich.ts";
import { sourceEmail } from "./hub.ts";
import {
	emailChecksSchema,
	ingestLeadRadar,
	LEAD_RADAR_TERRITORY,
	LeadManagementError,
	radarSources,
} from "./ingest.ts";

export const leadManagementJobs = new Hono<NextSaveEnv>();

leadManagementJobs.onError((error, c) => {
	if (error instanceof LeadManagementError)
		return c.json({ error: error.code }, error.status);
	if (error instanceof SaveRefusal) return refuse(c, error.refusal);
	console.warn("Lead management job failed:", failureKind(error));
	return c.json({ error: "database_unavailable" }, 503);
});

leadManagementJobs.use("/lead-radar/*", async (c, next) => {
	c.header("Cache-Control", "no-store");
	if (c.get("stamp")?.job !== "lead_radar")
		return refuse(c, new Refusal(403, "unknown_job"));
	await next();
});
leadManagementJobs.use("/lead-outreach/*", async (c, next) => {
	c.header("Cache-Control", "no-store");
	const stamp = c.get("stamp");
	if (stamp?.job !== "lead_outreach" || !stamp.for_user)
		return refuse(c, new Refusal(403, "unknown_job"));
	await next();
});

leadManagementJobs.get("/lead-radar/sources", async (c) => {
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const sources = await nextTransaction(writer, "job", (tx) =>
		radarSources(tx, true),
	);
	return c.json({
		sources: sources.map((source) => ({
			...source,
			last_ok_at: source.last_ok_at && radarTimestamp(source.last_ok_at),
		})),
		territory: LEAD_RADAR_TERRITORY,
	});
});

leadManagementJobs.post("/lead-radar/ingest", async (c) => {
	const body = await c.req.text();
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return c.json({ error: "invalid_batch" }, 400);
	}
	const batch = leadRadarIngestSchema.safeParse(json);
	if (!batch.success || body.includes("\\u0000"))
		return c.json({ error: "invalid_batch" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const receipt = await nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, c.get("stamp"));
		return ingestLeadRadar(
			tx,
			batch.data,
			createHash("sha256").update(body).digest("hex"),
		);
	});
	return c.json(receipt);
});

const enrichmentLimit = z.coerce.number().int().min(1).max(50).default(50);

leadManagementJobs.get("/lead-radar/enrich/pending", async (c) => {
	const limit = enrichmentLimit.safeParse(c.req.query("limit"));
	if (!limit.success) return c.json({ error: "invalid_query" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	return c.json(
		await nextTransaction(writer, "job", (tx) =>
			pendingEnrichment(tx, limit.data),
		),
	);
});

leadManagementJobs.post("/lead-radar/enrich", async (c) => {
	const batch = leadRadarEnrichSchema.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!batch.success) return c.json({ error: "invalid_enrichment" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	return c.json(
		await nextTransaction(writer, "save", async (tx) => {
			await stampNextSave(tx, c.get("stamp"));
			return enrichContacts(tx, batch.data);
		}),
	);
});

const pendingLimit = z.coerce
	.number()
	.int()
	.min(1)
	.max(LEAD_RADAR_BATCH_LIMIT)
	.default(500);

const pendingEmailChecks = z.object({
	limit: pendingLimit,
	upgrade: z.literal("enrolled").optional(),
});

leadManagementJobs.get("/lead-radar/email-checks/pending", async (c) => {
	const query = pendingEmailChecks.safeParse(c.req.query());
	if (!query.success) return c.json({ error: "invalid_query" }, 400);
	const { limit, upgrade } = query.data;
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const { rows } = await nextTransaction(writer, "job", (tx) =>
		(upgrade === "enrolled"
			? sql<{ email: string }>`
		select e.recipient_email as email from lead_sequence_enrollment e
		join candidate_email_check ch on ch.email = e.recipient_email
		left join lateral (
			select changed_at, id from change
			where table_name = 'lead_sequence_enrollment' and record = jsonb_build_object('id', e.id)
				and action = 'insert'
			order by id limit 1
		) created on true
		where e.status in ('draft_batch', 'active') and ch.status = 'mx_ok'
		order by coalesce(created.changed_at, e.changed_at) desc, created.id desc nulls last, e.id desc limit ${limit}
	`
			: sql<{ email: string }>`
		with worked_addresses as (
			-- Match the exact address selected by campaign enrollment (primary first, then address).
			select distinct on (r.party_id) a.address::text as email
			from party_role r join party_email a on a.party_id = r.party_id
			where r.role = 'lead' and ${isProspect(sql.ref("r.party_id"))}
			order by r.party_id, a.is_primary desc, a.address
		), addresses as (
			select btrim(${sourceEmail}) as email from candidate c where c.status = 'unreviewed' and ${clearedCandidate}
			union
			select email from worked_addresses
		)
		select a.email from addresses a
		where a.email like '%@%' and a.email !~ '[[:space:]]'
			and not exists (select from candidate_email_check ch where ch.email = a.email and ch.status <> 'unverified')
			and not exists (select from (${contactHolds}) h where h.address = a.email)
			and not exists (select from lead_sequence_enrollment e where e.recipient_email = a.email
				and e.status in ('draft_batch', 'active'))
		order by email limit ${limit}
	`
		).execute(tx),
	);
	return c.json({
		emails: rows.map(({ email }) => email),
	});
});

leadManagementJobs.post("/lead-radar/email-checks", async (c) => {
	const checks = emailChecksSchema.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!checks.success) return c.json({ error: "invalid_email_checks" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, c.get("stamp"));
		return saveEmailChecks(tx, checks.data);
	});
	return c.json(result);
});

const dueQuery = z.strictObject({
	owner: z.string().optional(),
	limit: z.coerce.number().int().min(1).max(3).default(3),
});

async function stampedOwner(
	tx: Parameters<typeof stampNextSave>[0],
	stamp: Parameters<typeof stampNextSave>[1],
) {
	await stampNextSave(tx, stamp);
	const {
		rows: [owner],
	} = await sql<{ id: string }>`
		select id from app_user where id = ${ACTING_USER} and is_account_partner
	`.execute(tx);
	if (!owner) throw new SaveRefusal(new Refusal(403, "unknown_job"));
	return owner.id;
}

leadManagementJobs.get("/lead-outreach/due", async (c) => {
	const query = dueQuery.safeParse(c.req.query());
	if (!query.success) return c.json({ error: "invalid_query" }, 400);
	const stamp = c.get("stamp");
	if (
		query.data.owner &&
		(!("for_user" in stamp) || query.data.owner !== stamp.for_user)
	)
		return refuse(c, new Refusal(403, "not_mailbox_owner"));
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextTransaction(writer, "job", async (tx) =>
		dueOutreach(tx, await stampedOwner(tx, stamp), query.data.limit),
	);
	return c.json(result);
});

leadManagementJobs.post("/lead-outreach/sends/:id/receipt", async (c) => {
	const id = z.uuid().safeParse(c.req.param("id"));
	if (!id.success) return c.json({ error: "not_found" }, 404);
	const receipt = receiptSchema.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!receipt.success) return c.json({ error: "invalid_receipt" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const stamp = c.get("stamp");
	const result = await nextTransaction(writer, "save", async (tx) =>
		recordOutreachReceipt(
			tx,
			await stampedOwner(tx, stamp),
			id.data,
			receipt.data,
		),
	);
	return c.json(result);
});

leadManagementJobs.post("/lead-outreach/daily-batch", async (c) => {
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const stamp = c.get("stamp");
	const result = await nextTransaction(writer, "save", async (tx) =>
		prepareDailyOutreach(tx, await stampedOwner(tx, stamp)),
	);
	return c.json(result);
});
