import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { LEAD_CAMPAIGNS_VERSION } from "../../shared/lead-management.ts";
import { Refusal, refuse } from "../answer.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import { SaveRefusal, type WriterEnv } from "../save.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import {
	approveCampaign,
	approveSchema,
	controlSchema,
	editSequence,
	enrollCampaign,
	enrollmentSchema,
	outreachControl,
	outreachQueue,
	sequenceEditSchema,
	sequences,
	setOutreachControl,
} from "./campaigns.ts";
import {
	candidateQuery,
	candidates,
	categories,
	coStarBatch,
	declineCandidate,
	logWalkIn,
	markProfileDnc,
	promoteCandidate,
	walkInSchema,
} from "./hub.ts";
import {
	ingestLeadRadar,
	LeadManagementError,
	radarSources,
} from "./ingest.ts";
import { leadProfile } from "./profile.ts";
import { leadSops } from "./sops.ts";

type LeadContext = Context<WriterEnv>;
type PartnerOperation<Result> = (
	tx: Transaction<DB>,
	owner: string,
) => Promise<Result>;

export const leadManagement = new Hono<WriterEnv>();

leadManagement.use("/lead-management/*", async (c, next) => {
	c.header("Cache-Control", "private, no-store");
	if (!c.get("partner"))
		return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
	await next();
});
leadManagement.onError((error, c) => {
	if (error instanceof LeadManagementError)
		return c.json({ error: error.code }, error.status);
	if (error instanceof SaveRefusal) return refuse(c, error.refusal);
	console.warn("Lead management partner request failed:", failureKind(error));
	return c.json({ error: "database_unavailable" }, 503);
});

async function read<Result>(
	c: LeadContext,
	run: PartnerOperation<Result>,
): Promise<Response> {
	const connection = c.env.DATABASE?.connectionString;
	if (!connection) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextPartnerRead(
		connection,
		c.get("partner").slug,
		(tx, owner) => {
			if (!owner)
				throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
			return run(tx, owner);
		},
	);
	return result === null ? c.json({ error: "not_found" }, 404) : c.json(result);
}

async function write<Result>(
	c: LeadContext,
	run: PartnerOperation<Result>,
): Promise<Response> {
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, { user: c.get("partner").slug });
		const {
			rows: [owner],
		} = await sql<{ id: string }>`
			select id from app_user where id = ${ACTING_USER} and is_account_partner
		`.execute(tx);
		if (!owner)
			throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
		return run(tx, owner.id);
	});
	return c.json(result);
}

function withBody<Input>(
	schema: z.ZodType<Input>,
	run: (tx: Transaction<DB>, owner: string, data: Input) => Promise<unknown>,
) {
	return async (c: LeadContext) => {
		const body = schema.safeParse(await c.req.json().catch(() => undefined));
		if (!body.success) return c.json({ error: "invalid_body" }, 400);
		return write(c, (tx, owner) => run(tx, owner, body.data));
	};
}

function profileId(c: LeadContext) {
	const id = z.uuid().safeParse(c.req.param("id"));
	if (!id.success) throw new LeadManagementError(404, "not_found");
	return id.data;
}

leadManagement.get("/lead-management/categories", (c) => read(c, categories));
leadManagement.get("/lead-management/candidates", async (c) => {
	const query = candidateQuery.safeParse(c.req.query());
	if (!query.success) return c.json({ error: "invalid_query" }, 400);
	return read(c, (tx) => candidates(tx, query.data));
});
leadManagement.get("/lead-management/profile/:id", (c) => {
	const id = profileId(c);
	return read(c, (tx) => leadProfile(tx, id));
});

leadManagement.get("/lead-management/sops", (c) => c.json(leadSops));
leadManagement.get("/lead-management/sources", (c) =>
	read(c, async (tx) => {
		const [sources, runs, emailChecks] = await Promise.all([
			radarSources(tx, false),
			sql<{
				id: string;
				source_id: string;
				finished_at: string;
				items_new: number;
				items_updated: number;
				signals_added: number;
			}>`select id, source_id, finished_at, items_new, items_updated, signals_added
			from lead_radar_run order by finished_at desc, id desc limit 20`.execute(
				tx,
			),
			sql<{
				status: string;
				count: number;
			}>`select status, count(*)::int from candidate_email_check group by status limit 20`.execute(
				tx,
			),
		]);
		return {
			sources: sources.map((source) => ({
				...source,
				last_ok_at: source.last_ok_at && radarTimestamp(source.last_ok_at),
			})),
			runs: runs.rows.map((run) => ({
				...run,
				finished_at: radarTimestamp(run.finished_at),
			})),
			email_checks: Object.fromEntries(
				emailChecks.rows.map(({ status, count }) => [status, count]),
			),
		};
	}),
);

leadManagement.post("/lead-management/candidates/:id/promote", (c) => {
	const id = profileId(c);
	return write(c, (tx, owner) =>
		promoteCandidate(tx, { id, owner, stage: "new" }),
	);
});

const reasonSchema = z.strictObject({
	reason: z
		.string()
		.trim()
		.min(1)
		.refine((text) => !text.includes("\0")),
});
leadManagement.post("/lead-management/candidates/:id/decline", async (c) => {
	const id = profileId(c);
	const body = reasonSchema.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!body.success) return c.json({ error: "invalid_body" }, 400);
	return write(c, (tx) => declineCandidate(tx, id, body.data.reason));
});

leadManagement.post("/lead-management/profile/:id/dnc", async (c) => {
	const id = profileId(c);
	const body = reasonSchema.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!body.success) return c.json({ error: "invalid_body" }, 400);
	return write(c, (tx) => markProfileDnc(tx, id, body.data.reason));
});
leadManagement.post(
	"/lead-management/walk-ins",
	withBody(walkInSchema, logWalkIn),
);

leadManagement.post(
	"/lead-management/imports/costar",
	bodyLimit({ maxSize: 2 * 1024 * 1024 }),
	async (c) => {
		const csv = await c.req.text();
		if (csv.includes("\0")) return c.json({ error: "invalid_csv" }, 400);
		const batch = coStarBatch(csv);
		return write(c, (tx) =>
			ingestLeadRadar(
				tx,
				batch,
				createHash("sha256").update(csv).digest("hex"),
			),
		);
	},
);

leadManagement.get("/lead-management/sequences", (c) =>
	read(c, async (tx) => ({
		schema_version: LEAD_CAMPAIGNS_VERSION,
		sequences: await sequences(tx),
	})),
);
leadManagement.post(
	"/lead-management/sequences",
	withBody(sequenceEditSchema, (tx, _owner, input) => editSequence(tx, input)),
);
leadManagement.post(
	"/lead-management/campaigns/enroll",
	withBody(enrollmentSchema, enrollCampaign),
);
leadManagement.post(
	"/lead-management/campaigns/approve-batch",
	withBody(approveSchema, approveCampaign),
);
leadManagement.get("/lead-management/outreach/control", (c) =>
	read(c, async (tx, owner) => ({ control: await outreachControl(tx, owner) })),
);
leadManagement.post(
	"/lead-management/outreach/control",
	withBody(controlSchema, setOutreachControl),
);
leadManagement.get("/lead-management/outreach/queue", (c) =>
	read(c, outreachQueue),
);
