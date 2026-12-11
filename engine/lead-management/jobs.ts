import { createHash } from "node:crypto";
import { Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import {
	LEAD_RADAR_BATCH_LIMIT,
	leadRadarIngestSchema,
} from "../../shared/lead-management.ts";
import { Refusal, refuse } from "../answer.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";
import {
	dueOutreach,
	receiptSchema,
	recordOutreachReceipt,
} from "./campaigns.ts";
import { sourceEmail } from "./hub.ts";
import {
	emailChecksSchema,
	ingestLeadRadar,
	LEAD_RADAR_TERRITORY,
	LeadManagementError,
	radarSources,
	saveEmailChecks,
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
	return c.json({ sources, territory: LEAD_RADAR_TERRITORY });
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

const pendingLimit = z.coerce
	.number()
	.int()
	.min(1)
	.max(LEAD_RADAR_BATCH_LIMIT)
	.default(500);

leadManagementJobs.get("/lead-radar/email-checks/pending", async (c) => {
	const limit = pendingLimit.safeParse(c.req.query("limit"));
	if (!limit.success) return c.json({ error: "invalid_query" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const { rows } = await nextTransaction(writer, "job", (tx) =>
		sql<{ email: string }>`
		select distinct btrim(${sourceEmail}) as email from candidate c
		where c.status = 'unreviewed' and btrim(${sourceEmail}) ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[a-z]{2,}$'
			and not exists (select from candidate_email_check e where e.email = btrim(${sourceEmail})
				and e.status <> 'unverified')
		order by email limit ${limit.data}
	`.execute(tx),
	);
	return c.json({
		emails: rows.flatMap(({ email }) =>
			z.email().safeParse(email).success ? [email] : [],
		),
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
