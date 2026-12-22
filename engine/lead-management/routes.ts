import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { parseCoStar } from "../../shared/costar-csv.ts";
import { parseFlDohLicenses } from "../../shared/fl-doh-csv.ts";
import {
	LEAD_CAMPAIGNS_VERSION,
	LEAD_RADAR_BATCH_LIMIT,
	LEAD_RADAR_INGEST_VERSION,
	type LeadRadarIngest,
} from "../../shared/lead-management.ts";
import {
	EMAIL_VERIFIER_PROVIDERS,
	type EmailVerifierProvider,
	LEAD_HUB_CATEGORIES_V2_VERSION,
	LEAD_PROFILE_V2_VERSION,
} from "../../shared/lead-management-wire.ts";
import { Refusal, refuse } from "../answer.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "../next-door.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import { readOtherPartnerEmail } from "../partner-email.ts";
import { SaveRefusal } from "../save.ts";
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
	ownerLock,
	sequenceEditSchema,
	sequences,
	setOutreachControl,
} from "./campaigns.ts";
import {
	approveDailyOutreach,
	dailyApproveSchema,
	dailyEditSchema,
	dailySkipSchema,
	prepareDailyOutreach,
	readDailyOutreach,
	skipDailyDraft,
	writeDailyDraft,
} from "./daily-outreach.ts";
import {
	candidateQuery,
	candidates,
	categories,
	declineCandidate,
	markProfileDnc,
	promoteCandidate,
} from "./hub.ts";
import {
	ingestLeadRadar,
	LeadManagementError,
	radarSources,
} from "./ingest.ts";
import { leadProfile } from "./profile.ts";
import { campaignRosters, rosterPageQuery } from "./rosters.ts";
import {
	campaignScorecard,
	campaignScorecardWithAttribution,
} from "./scorecard.ts";
import { leadSops } from "./sops.ts";
import {
	logWalkIn,
	officeVisitPlan,
	officeVisitPlanSchema,
	walkInSchema,
} from "./walkin.ts";

type LeadContext = Context<NextSaveEnv>;
type PartnerOperation<Result> = (
	tx: Transaction<DB>,
	owner: string,
) => Promise<Result>;

export const leadManagement = new Hono<NextSaveEnv>();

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

async function actingPartner(tx: Transaction<DB>) {
	const owner = await tx
		.selectFrom("app_user")
		.select("id")
		.where("id", "=", ACTING_USER)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	if (!owner) throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
	return owner.id;
}

async function write<Result>(
	c: LeadContext,
	run: PartnerOperation<Result>,
): Promise<Response> {
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, { user: c.get("partner").slug });
		return run(tx, await actingPartner(tx));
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

function profileId(c: LeadContext, invalidStatus: 400 | 404 = 404) {
	const id = z.guid().safeParse(c.req.param("id"));
	if (!id.success)
		throw new LeadManagementError(
			invalidStatus,
			invalidStatus === 400 ? "invalid_id" : "not_found",
		);
	return id.data;
}

leadManagement.get("/lead-management/categories", (c) => {
	const contract = z
		.literal(LEAD_HUB_CATEGORIES_V2_VERSION)
		.safeParse(c.req.query("contract"));
	if (!contract.success) return read(c, (tx) => categories(tx));
	return read(c, (tx) => categories(tx, contract.data));
});
async function readCandidates(
	c: LeadContext,
	query: ReturnType<typeof candidateQuery.safeParse>,
) {
	if (!query.success) return c.json({ error: "invalid_query" }, 400);
	return read(c, (tx) => candidates(tx, query.data));
}
leadManagement.get("/lead-management/candidates", (c) =>
	readCandidates(c, candidateQuery.safeParse(c.req.query())),
);
leadManagement.post("/lead-management/candidates/search", async (c) =>
	readCandidates(
		c,
		candidateQuery.safeParse(await c.req.json().catch(() => undefined)),
	),
);
leadManagement.get("/lead-management/profile/:id", (c) => {
	const id = profileId(c, 400);
	const contract = z
		.literal(LEAD_PROFILE_V2_VERSION)
		.safeParse(c.req.query("contract"));
	const conversion = z.literal("1").safeParse(c.req.query("conversion"));
	const stageFields = z.literal("1").safeParse(c.req.query("stage_fields"));
	return read(c, (tx) =>
		leadProfile(tx, id, {
			v2: contract.success,
			conversion: conversion.success,
			stageFields: contract.success && stageFields.success,
		}),
	);
});

leadManagement.get("/lead-management/sops", (c) => c.json(leadSops));
leadManagement.get("/lead-management/sources", (c) =>
	read(c, async (tx) => {
		const [sources, runs, emailChecks, verifier] = await Promise.all([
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
			sql<{ provider: EmailVerifierProvider; checked_at: string }>`
				select provider, checked_at from candidate_email_check
				where provider = any(${[...EMAIL_VERIFIER_PROVIDERS]}::text[])
				order by checked_at desc, email limit 1
			`
				.execute(tx)
				.then(({ rows }) => rows[0]),
		]);
		return {
			verifier: verifier
				? {
						provider: verifier.provider,
						paid: verifier.provider !== "local-mx",
						last_checked_at: radarTimestamp(verifier.checked_at),
					}
				: null,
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
leadManagement.post("/lead-management/walk-ins/plan", async (c) => {
	const input = officeVisitPlanSchema.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!input.success) return c.json({ error: "invalid_body" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	return c.json(
		await nextTransaction(writer, "job", async (tx) => {
			await stampNextSave(tx, { user: c.get("partner").slug });
			return officeVisitPlan(tx, input.data);
		}),
	);
});
leadManagement.post(
	"/lead-management/walk-ins",
	withBody(walkInSchema, logWalkIn),
);

function parseImport<T>(
	csv: string,
	now: Date,
	parse: (text: string, asOf: Date) => T,
): T {
	if (csv.includes("\0")) throw new LeadManagementError(400, "invalid_csv");
	try {
		return parse(csv, now);
	} catch (error) {
		if (error instanceof Error && error.message === "invalid_csv")
			throw new LeadManagementError(400, "invalid_csv");
		throw error;
	}
}

function ingestImport(
	tx: Transaction<DB>,
	source_id: string,
	items: LeadRadarIngest["items"],
	now: Date,
	requestHash: string,
) {
	return ingestLeadRadar(
		tx,
		{
			schema_version: LEAD_RADAR_INGEST_VERSION,
			run_key: crypto.randomUUID(),
			source_id,
			started_at: now.toISOString(),
			finished_at: now.toISOString(),
			items,
		},
		requestHash,
	);
}

leadManagement.post(
	"/lead-management/imports/costar",
	bodyLimit({
		maxSize: 2 * 1024 * 1024,
		onError: (c) => c.text("Payload Too Large", 413),
	}),
	async (c) => {
		const csv = await c.req.text();
		const now = new Date();
		const { items, skipped } = parseImport(csv, now, parseCoStar);
		const hash = createHash("sha256").update(csv).digest("hex");
		return write(c, async (tx) => ({
			...(await ingestImport(tx, "costar-lease-csv", items, now, hash)),
			skipped,
		}));
	},
);

leadManagement.post(
	"/lead-management/imports/fl-doh",
	bodyLimit({
		maxSize: 8 * 1024 * 1024,
		onError: (c) => c.text("Payload Too Large", 413),
	}),
	async (c) => {
		const csv = await c.req.text();
		const now = new Date();
		const { items, ...counts } = parseImport(csv, now, parseFlDohLicenses);
		if (!items.length) return c.json({ runs: [], ...counts });
		const hash = createHash("sha256").update(csv).digest("hex");
		return write(c, async (tx) => {
			const runs = [];
			for (
				let offset = 0;
				offset < items.length;
				offset += LEAD_RADAR_BATCH_LIMIT
			) {
				runs.push(
					await ingestImport(
						tx,
						"fl-doh-licensure",
						items.slice(offset, offset + LEAD_RADAR_BATCH_LIMIT),
						now,
						hash,
					),
				);
			}
			return { runs, ...counts };
		});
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
leadManagement.get("/lead-management/campaigns/scorecard", (c) => {
	const attribution = z
		.literal("attribution")
		.safeParse(c.req.query("include"));
	return read(
		c,
		attribution.success ? campaignScorecardWithAttribution : campaignScorecard,
	);
});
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
leadManagement.get("/lead-management/outreach/partner-cc", (c) =>
	read(c, async (tx, owner) => ({
		cc: await readOtherPartnerEmail(tx, owner),
	})),
);
leadManagement.get("/lead-management/campaigns/rosters", async (c) => {
	const page = rosterPageQuery.safeParse(c.req.query());
	if (!page.success) return c.json({ error: "invalid_query" }, 400);
	return read(c, (tx) => campaignRosters(tx, page.data));
});
// The read never drafts, so a read-only session can open Home; drafting is its own write.
leadManagement.get("/lead-management/outreach/daily-batch", (c) =>
	read(c, (tx, owner) => readDailyOutreach(tx, owner)),
);
leadManagement.post("/lead-management/outreach/daily-batch/prepare", (c) =>
	write(c, (tx, owner) => prepareDailyOutreach(tx, owner)),
);
leadManagement.post(
	"/lead-management/outreach/daily-batch/skip",
	withBody(dailySkipSchema, (tx, owner, input) =>
		skipDailyDraft(tx, owner, input),
	),
);
leadManagement.post(
	"/lead-management/outreach/daily-batch/edit",
	userStamp,
	async (c) => {
		const { data } = dailyEditSchema.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!data) return c.json({ error: "invalid_body" }, 400);
		if (!("idempotency_key" in data))
			return write(c, async (tx, owner) => {
				await writeDailyDraft(tx, owner, data);
				return readDailyOutreach(tx, owner);
			});
		return answerNextSave(
			c,
			"daily-outreach-draft-edit",
			() => data,
			async (tx, input) => {
				await writeDailyDraft(tx, await actingPartner(tx), input);
				return { enrollment_id: input.enrollment_id };
			},
			200,
			undefined,
			{ partnerReceipt: true },
			async (tx) => {
				const owner = await actingPartner(tx);
				await ownerLock(tx, owner);
				return readDailyOutreach(tx, owner);
			},
		);
	},
);
leadManagement.post(
	"/lead-management/outreach/daily-batch/approve",
	withBody(dailyApproveSchema, (tx, owner, input) =>
		approveDailyOutreach(tx, owner, input),
	),
);
