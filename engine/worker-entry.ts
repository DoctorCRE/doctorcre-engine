import { WorkerEntrypoint } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { z } from "zod";
import { DOOR_HEADER, INTERNAL_DOOR_ORIGIN, routeAppDoor } from "./app-door.ts";
import { partnerPortal } from "./client-portal/entrypoint.ts";
import { type PortalBindings, routePortal } from "./client-portal/router.ts";
import { sweepDealAttentionAlerts } from "./deals/attention-alerts.ts";
import {
	redeemWebsiteGrant,
	verifyWebsitePassword,
} from "./deals/client-website-access.ts";
import {
	type ContractDateWarningBindings,
	runContractDateWarnings,
} from "./deals/date-warnings.ts";
import type { DocumentBucket } from "./deals/document-files.ts";
import {
	type DocumentConverter,
	readUnreadDocuments,
} from "./deals/document-reading.ts";
import { queueChecklistReminders } from "./deals/notification-reads.ts";
import { proposeWorkflowSuggestions } from "./deals/workflow-suggestions.ts";
import { dispatchStandingJobs } from "./doc.ts";
import { cleanQuestionFiles } from "./doc-attachments.ts";
import {
	type DocBackupBindings,
	dispatchClaudeBackup,
	dispatchDocBackup,
	dispatchDueDocBackup,
} from "./doc-backup.ts";
import { buildDailyDocBriefs } from "./doc-brief.ts";
import { retryFailedJudgments } from "./doc-queue-judgment.ts";
import { wakePhonePush } from "./doc-skill-push.ts";
import { failureKind } from "./failure.ts";
import {
	checkDocQueues,
	checkStoppedJobsAndAlert,
	runTrackedJob,
} from "./job-health.ts";
import type { Audience, NoticeInput, WorkDue } from "./live/core.ts";
import { livePublishContext, livePublishStore } from "./live/publish.ts";
import {
	dueReplyDelivery,
	reconcileReplyDeadline,
} from "./live/reply-delivery.ts";
import { runPaidAds } from "./marketing/ads/guard.ts";
import { runPublisher } from "./marketing/bridge.ts";
import { runDirectPublisher } from "./marketing/direct-publisher.ts";
import type { InquiryBindings } from "./marketing/inquiries/page.ts";
import { routeInquiry } from "./marketing/inquiries/router.ts";
import { type MetaSyncBindings, runMetaSync } from "./marketing/meta-sync.ts";
import { runReviewClose } from "./marketing/review-close.ts";
import {
	type MorningDigestBindings,
	runMorningDigest,
} from "./morning-digest.ts";
import { nextTransaction } from "./next-connection.ts";
import { runNextSave } from "./next-save.ts";
import { buildWeeklyDocLists } from "./opportunities/doc-weekly.ts";
import { runPhonePushAlarm } from "./phone-push/alarm.ts";
import { admitPhonePush } from "./phone-push/outbox.ts";
import type { PhonePushBindings } from "./phone-push/routes.ts";
import { scheduledAlertSenders } from "./phone-push/scheduled.ts";
import { phonePushConfig } from "./phone-push/web-push.ts";
import type { WriterEnv } from "./save.ts";
import { runTerritoryRadar } from "./territory-radar/delivery.ts";
import { type CallAccess, weeklyCallAccess } from "./weekly-call/session.ts";
import worker, {
	partnerApp,
	recordWorkerStart,
	type WorkerEnv,
} from "./worker.ts";

export { ClientPortal } from "./client-portal/entrypoint.ts";
export { LiveChannel } from "./live/channel.ts";
export { MarketingInquiry } from "./marketing/inquiries/entrypoint.ts";

const chicagoTime = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	weekday: "short",
	hour: "numeric",
	minute: "numeric",
	hourCycle: "h23",
});
const chicagoDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
});
const urlNamespace = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");

// Match Studio's UUIDv5 keys so the Mac and Engine share the daily checklist receipt.
function sweepKey(job: string, period: string) {
	const hash = createHash("sha1")
		.update(urlNamespace)
		.update(`engine|${job}|${period}`)
		.digest("hex");
	const variant = ((Number.parseInt(hash.slice(16, 17), 16) & 3) | 8).toString(
		16,
	);
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

const warnScheduledFailure = (job: string) => (error: unknown) =>
	console.warn(`${job} failed:`, failureKind(error));

// Each tracked job runs on every tick outside the 1 to 6 a.m. Central pause, so a
// healthy job's longest gap is that pause.
const SWEEP_INTERVAL_MINUTES = 240;

async function buildMorningLists(
	connection: string,
	at: Date,
	monday: boolean,
) {
	await Promise.all([
		buildDailyDocBriefs(connection, at),
		monday && buildWeeklyDocLists(connection, at),
	]);
}

type PlacedEngineBinding = {
	fetch: (request: Request) => Promise<Response>;
};
type PlacedDoorEnv = {
	PLACED_ENGINE?: PlacedEngineBinding | undefined;
	APP_DOOR_KEY?: string | undefined;
};
type ScheduledEnv = DocBackupBindings &
	ContractDateWarningBindings &
	MorningDigestBindings &
	PhonePushBindings &
	MetaSyncBindings &
	Parameters<typeof runPublisher>[0] &
	Parameters<typeof runDirectPublisher>[0] &
	Parameters<typeof runPaidAds>[0] &
	Parameters<typeof runTerritoryRadar>[0] & {
		DEAL_DOCUMENTS?: Parameters<typeof cleanQuestionFiles>[0] & DocumentBucket;
		AI?: DocumentConverter;
	} & Pick<WorkerEnv["Bindings"], "LIVE_CHANNEL"> &
	PlacedDoorEnv;
type LiveDoorEnv = DocBackupBindings & PhonePushBindings & PlacedDoorEnv;
type InternalEnv = ScheduledEnv & LiveDoorEnv;
type FetchEnv = WorkerEnv["Bindings"] &
	PortalBindings &
	InquiryBindings &
	InternalEnv;
type FetchContext = Parameters<typeof worker.fetch>[2];

const INTERNAL_PATHS = {
	scheduled: "/_internal/scheduled",
	dueReplies: "/_internal/live/due-replies",
	due: "/_internal/live/due",
	phonePush: "/_internal/live/phone-push",
	callAccess: "/_internal/live/call-access",
	macGone: "/_internal/live/mac-gone",
} as const;

const workTimerFields = {
	key: z.string(),
	userId: z.string(),
	workId: z.string(),
	dueAt: z.number().finite(),
};

const workDueSchema: z.ZodType<WorkDue> = z.discriminatedUnion("kind", [
	z.strictObject({
		...workTimerFields,
		kind: z.literal("backup"),
		queue: z.enum(["turn", "mail"]),
	}),
	z.strictObject({
		...workTimerFields,
		kind: z.literal("claim_expiry"),
		queue: z.enum(["turn", "mail", "child"]),
	}),
	z.strictObject({
		...workTimerFields,
		kind: z.literal("claim_pickup"),
		queue: z.enum(["turn", "mail"]),
	}),
	z.strictObject({
		key: z.string(),
		kind: z.literal("sweep"),
		dueAt: z.number().finite(),
	}),
	z.strictObject({
		key: z.string(),
		kind: z.literal("credit_retry"),
		dueAt: z.number().finite(),
	}),
]);

const audienceSchema: z.ZodType<Audience> = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("tabs") }),
	z.strictObject({ kind: z.literal("user_tabs"), userId: z.string() }),
	z.strictObject({ kind: z.literal("user_mac"), userId: z.string() }),
	z.strictObject({ kind: z.literal("job"), slug: z.string() }),
]);

const noticeInputSchema: z.ZodType<NoticeInput> = z.strictObject({
	topic: z.string(),
	id: z.string(),
	version: z.number().nullable(),
	audience: audienceSchema,
});

const dueRepliesResultSchema = z.strictObject({
	notices: z.array(noticeInputSchema),
	nextReadyAt: z.number().finite().optional(),
});

const callAccessResultSchema: z.ZodType<CallAccess | null> = z
	.strictObject({
		partner: z.string(),
		deal_ids: z.array(z.string()),
	})
	.nullable();

const scheduledBodySchema = z.strictObject({
	scheduledTime: z.number().finite(),
});
const dueRepliesBodySchema = z.strictObject({
	from: z.number().finite(),
	now: z.number().finite(),
});
const dueBodySchema = z.strictObject({
	items: z.array(workDueSchema),
	allowBackup: z.boolean(),
});
const phonePushBodySchema = z.strictObject({});
const callAccessBodySchema = z.strictObject({
	partner: z.string(),
	callId: z.string(),
});
const macGoneBodySchema = z.strictObject({
	userId: z.string(),
});

function placedTarget(env: PlacedDoorEnv | undefined) {
	if (!env || !("PLACED_ENGINE" in env) || !("APP_DOOR_KEY" in env))
		return null;
	const service = env.PLACED_ENGINE;
	const key = env.APP_DOOR_KEY;
	if (!service || !key?.trim()) return null;
	return { service, key };
}

const SCHEDULED_TIMEOUT_MS = 14 * 60_000;
const LIVE_WORK_TIMEOUT_MS = 5 * 60_000;
const LIVE_READ_TIMEOUT_MS = 30_000;

async function postPlacedInternal(
	target: { service: PlacedEngineBinding; key: string },
	path: string,
	payload: unknown,
	timeoutMs: number,
): Promise<Response> {
	const response = await target.service.fetch(
		new Request(`${INTERNAL_DOOR_ORIGIN}${path}`, {
			method: "POST",
			signal: AbortSignal.timeout(timeoutMs),
			headers: {
				"content-type": "application/json",
				[DOOR_HEADER]: target.key,
			},
			body: JSON.stringify(payload),
		}),
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(
			`Placed Engine internal call ${path} failed with status ${response.status}`,
		);
	}
	return response;
}

async function forwardPlacedJson<T>(
	target: { service: PlacedEngineBinding; key: string },
	path: string,
	payload: unknown,
	schema: z.ZodType<T>,
	timeoutMs: number,
): Promise<T> {
	const response = await postPlacedInternal(target, path, payload, timeoutMs);
	const body: unknown = await response.json();
	const parsed = z
		.strictObject({ ok: z.literal(true), result: schema })
		.safeParse(body);
	if (!parsed.success) {
		throw new Error(
			`Placed Engine internal call ${path} returned invalid JSON`,
		);
	}
	return parsed.data.result;
}

function runScheduledWork(scheduledTime: number, env: ScheduledEnv) {
	const scheduledAt = new Date(scheduledTime);
	const parts = chicagoTime.formatToParts(scheduledAt);
	const hour = Number(parts.find(({ type }) => type === "hour")?.value);
	const minute = Number(parts.find(({ type }) => type === "minute")?.value);
	const writer = env.DATABASE_WRITER?.connectionString;
	const tracked = <T>(
		jobName: Parameters<typeof runTrackedJob>[1]["jobName"],
		job: () => Promise<T>,
	) =>
		runTrackedJob(
			writer,
			{ jobName, expectedIntervalMinutes: SWEEP_INTERVAL_MINUTES },
			job,
		);
	// Each tick from 05:30 Central builds whatever the morning run has not built yet.
	const lists =
		writer && hour * 60 + minute >= 5 * 60 + 30
			? tracked("doc_morning_lists", () =>
					buildMorningLists(
						writer,
						scheduledAt,
						parts.some(
							({ type, value }) => type === "weekday" && value === "Mon",
						),
					),
				)
			: undefined;
	if (hour >= 1 && hour < 6) return lists;

	const marketing = async () => {
		await Promise.all([
			tracked("marketing_review_close", () =>
				runReviewClose(env, scheduledAt),
			).then(() =>
				Promise.all([
					tracked("marketing_publisher", () => runPublisher(env)),
					tracked("direct_publisher", () => runDirectPublisher(env)),
				]),
			),
			tracked("paid_ads", () => runPaidAds(env, scheduledAt)),
		]);
		await tracked("meta_sync", () => runMetaSync(env, scheduledAt));
	};
	const sweeps = async () => {
		await tracked("doc_backup", () => dispatchDocBackup(env, true));
		if (writer) {
			// Retries wait from their failure, so the age check runs before they requeue.
			await checkDocQueues(writer, new Date(), SWEEP_INTERVAL_MINUTES).catch(
				warnScheduledFailure("Doc queue check"),
			);
			await tracked("doc_judgment_retries", () =>
				retryFailedJudgments(writer, env.LIVE_CHANNEL),
			);
		}
		await tracked("reply_deadline", () => reconcileReplyDeadline(writer, env));
		if (writer)
			await tracked("doc_standing_jobs", () =>
				dispatchStandingJobs(writer, scheduledTime, env.LIVE_CHANNEL),
			);
		await tracked("doc_question_files", () =>
			cleanQuestionFiles(env.DEAL_DOCUMENTS),
		);
		const target = await phonePushConfig(env).catch(
			warnScheduledFailure("Phone push configuration"),
		);
		const senders =
			writer && target
				? scheduledAlertSenders(scheduledAt, async (event) => {
						await nextTransaction(writer, "save", (tx) =>
							admitPhonePush(
								tx,
								event,
								target.origin,
								target.keyVersion,
								scheduledAt,
							),
						);
					})
				: {};
		const alerts = { ...senders, ...env };
		await tracked("contract_date_warnings", () =>
			runContractDateWarnings(alerts, scheduledAt),
		);
		await tracked("morning_digest", () =>
			runMorningDigest(alerts, scheduledAt),
		);
		if (writer) {
			const run_date = chicagoDate.format(scheduledAt);
			const tick = scheduledAt.toISOString();
			await tracked("nightly_checklist", () =>
				runNextSave(
					writer,
					{
						stamp: { job: "nightly_checklist" },
						verb: "queue-checklist-reminders",
						args: {
							idempotency_key: sweepKey("nightly_checklist", run_date),
							run_date,
						},
					},
					(tx) => queueChecklistReminders(tx, { run_date }),
				),
			);
			await tracked("workflow_suggestions", () =>
				runNextSave(
					writer,
					{
						stamp: { job: "workflow_suggestions" },
						verb: "propose-workflow-suggestions",
						args: { idempotency_key: sweepKey("workflow_suggestions", tick) },
					},
					proposeWorkflowSuggestions,
				),
			);
			await tracked("attention_alerts", () =>
				runNextSave(
					writer,
					{
						stamp: { job: "attention_alerts" },
						verb: "sweep-deal-attention-alerts",
						args: { idempotency_key: sweepKey("attention_alerts", tick) },
					},
					(tx) => sweepDealAttentionAlerts(tx, scheduledAt),
				),
			);
		}
		await wakePhonePush(env, scheduledAt.getTime());
	};
	// Keep notice delivery within the scheduled job's lifetime.
	return livePublishContext.run(env, async () => {
		await Promise.all([
			marketing(),
			sweeps(),
			tracked("territory_radar", () => runTerritoryRadar(env, scheduledAt)),
			tracked("document_extractions", async () => {
				const { AI, DEAL_DOCUMENTS } = env;
				if (writer && AI && DEAL_DOCUMENTS)
					await readUnreadDocuments({ AI, DEAL_DOCUMENTS, writer });
			}),
			lists,
		]);
		// Runs were stamped with the clock, so the check reads the clock too.
		await checkStoppedJobsAndAlert(env, new Date()).catch(
			warnScheduledFailure("Stopped job check"),
		);
	});
}

function runDueReplies(env: LiveDoorEnv, from: number, now: number) {
	const connection = env.DATABASE_WRITER?.connectionString;
	if (!connection) throw new Error("Reply delivery database unavailable");
	return dueReplyDelivery(connection, from, now);
}

function runDue(
	env: LiveDoorEnv,
	items: readonly WorkDue[],
	allowBackup: boolean,
) {
	return livePublishContext.run(env, () =>
		dispatchDueDocBackup(env, items, allowBackup),
	);
}

function runPhonePush(env: LiveDoorEnv) {
	return livePublishContext.run(env, () =>
		runPhonePushAlarm(env, {
			armEarlier: (when) => wakePhonePush(env, when),
			groupQuiet: true,
		}),
	);
}

function runCallAccess(env: LiveDoorEnv, partner: string, callId: string) {
	const connection = env.DATABASE_WRITER?.connectionString;
	if (!connection) throw new Error("Weekly call database unavailable");
	return weeklyCallAccess(connection, partner, callId);
}

function runMacGone(env: LiveDoorEnv, userId: string) {
	return livePublishContext.run(env, () =>
		dispatchClaudeBackup(env, { owners: [userId] }),
	);
}

type InternalHandler = (body: unknown, env: InternalEnv) => Promise<Response>;

function jsonRoute<T>(
	schema: z.ZodType<T>,
	run: (input: T, env: InternalEnv) => unknown,
	noContent = false,
): InternalHandler {
	return async (body, env) => {
		const parsed = schema.safeParse(body);
		if (!parsed.success)
			return Response.json({ error: "invalid_payload" }, { status: 400 });
		const result = await run(parsed.data, env);
		return noContent
			? new Response(null, { status: 204 })
			: Response.json({ ok: true, result });
	};
}

const internalRoutes: ReadonlyMap<string, InternalHandler> = new Map([
	[
		INTERNAL_PATHS.scheduled,
		jsonRoute(
			scheduledBodySchema,
			({ scheduledTime }, env) => runScheduledWork(scheduledTime, env),
			true,
		),
	],
	[
		INTERNAL_PATHS.dueReplies,
		jsonRoute(dueRepliesBodySchema, ({ from, now }, env) =>
			runDueReplies(env, from, now),
		),
	],
	[
		INTERNAL_PATHS.due,
		jsonRoute(dueBodySchema, ({ items, allowBackup }, env) =>
			runDue(env, items, allowBackup),
		),
	],
	[
		INTERNAL_PATHS.phonePush,
		jsonRoute(phonePushBodySchema, (_input, env) => runPhonePush(env), true),
	],
	[
		INTERNAL_PATHS.callAccess,
		jsonRoute(callAccessBodySchema, ({ partner, callId }, env) =>
			runCallAccess(env, partner, callId),
		),
	],
	[
		INTERNAL_PATHS.macGone,
		jsonRoute(macGoneBodySchema, ({ userId }, env) => runMacGone(env, userId)),
	],
]);

async function routeInternalDoor(
	request: Request,
	env: InternalEnv,
): Promise<Response> {
	const { pathname } = new URL(request.url);
	const handler = internalRoutes.get(pathname);
	if (!handler) return new Response("Not found", { status: 404 });
	if (request.method !== "POST")
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "POST" },
		});
	let body: unknown;
	try {
		const raw: unknown = await request.json();
		body = raw;
	} catch {
		return Response.json({ error: "invalid_payload" }, { status: 400 });
	}
	try {
		return await handler(body, env);
	} catch (error) {
		console.warn(
			`Internal placed call ${pathname} failed:`,
			failureKind(error),
		);
		return Response.json({ error: "internal_error" }, { status: 500 });
	}
}

function routePartnerApp(
	request: Request,
	env: Parameters<typeof partnerApp.fetch>[1],
	ctx?: FetchContext,
) {
	const { pathname } = new URL(request.url);
	if (
		/^\/api\/engine\/deals\/[^/]+\/client-portal(?:\/|$)/.test(pathname) ||
		(request.method === "POST" && pathname === "/auth/signout")
	) {
		recordWorkerStart();
		const live = livePublishStore(
			env,
			ctx ? (work) => ctx.waitUntil(work) : undefined,
		);
		return livePublishContext.run(live, () =>
			partnerPortal.fetch(request, env, ctx),
		);
	}
	return partnerApp.fetch(request, env, ctx);
}

export default {
	...worker,
	fetch(
		request: Request,
		env?: FetchEnv | Parameters<typeof worker.fetch>[1],
		ctx?: FetchContext,
	) {
		const waitUntil = (work: Promise<unknown>) => ctx?.waitUntil(work);
		return (
			routeAppDoor(request, env, {
				partner: (forwarded) => routePartnerApp(forwarded, env, ctx),
				portal: (forwarded) =>
					routePortal(forwarded, env as PortalBindings, waitUntil),
				inquiry: (forwarded) =>
					routeInquiry(forwarded, env as InquiryBindings, { waitUntil }),
				internal: (forwarded) =>
					routeInternalDoor(forwarded, (env ?? {}) as InternalEnv),
			}) ?? worker.fetch(request, env, ctx)
		);
	},
	scheduled(controller: ScheduledController, env: ScheduledEnv) {
		controller.noRetry();
		const target = placedTarget(env);
		if (target) {
			return postPlacedInternal(
				target,
				INTERNAL_PATHS.scheduled,
				{ scheduledTime: controller.scheduledTime },
				SCHEDULED_TIMEOUT_MS,
			).then(() => undefined);
		}
		return runScheduledWork(controller.scheduledTime, env);
	},
};

// The hub awaits these RPCs, so keep notice delivery within their lifetime.
export class LiveDoor extends WorkerEntrypoint<LiveDoorEnv> {
	async dueReplies(from: number, now: number) {
		const target = placedTarget(this.env);
		if (target) {
			const result = await forwardPlacedJson(
				target,
				INTERNAL_PATHS.dueReplies,
				{ from, now },
				dueRepliesResultSchema,
				LIVE_READ_TIMEOUT_MS,
			);
			return { notices: result.notices, nextReadyAt: result.nextReadyAt };
		}
		return runDueReplies(this.env, from, now);
	}

	due(items: readonly WorkDue[], allowBackup: boolean) {
		const target = placedTarget(this.env);
		if (target) {
			return forwardPlacedJson(
				target,
				INTERNAL_PATHS.due,
				{ items, allowBackup },
				z.boolean(),
				LIVE_WORK_TIMEOUT_MS,
			);
		}
		return runDue(this.env, items, allowBackup);
	}

	async phonePush() {
		const target = placedTarget(this.env);
		if (target) {
			await postPlacedInternal(
				target,
				INTERNAL_PATHS.phonePush,
				{},
				LIVE_WORK_TIMEOUT_MS,
			);
			return;
		}
		return runPhonePush(this.env);
	}

	// The live hub's check on each call join and renewal, never per motion.
	callAccess(partner: string, callId: string) {
		const target = placedTarget(this.env);
		if (target) {
			return forwardPlacedJson(
				target,
				INTERNAL_PATHS.callAccess,
				{ partner, callId },
				callAccessResultSchema,
				LIVE_READ_TIMEOUT_MS,
			);
		}
		return runCallAccess(this.env, partner, callId);
	}

	macGone(userId: string) {
		const target = placedTarget(this.env);
		if (target) {
			return forwardPlacedJson(
				target,
				INTERNAL_PATHS.macGone,
				{ userId },
				z.boolean(),
				LIVE_WORK_TIMEOUT_MS,
			);
		}
		return runMacGone(this.env, userId);
	}
}

export class PartnerApp extends WorkerEntrypoint<WorkerEnv["Bindings"]> {
	fetch(request: Request) {
		return routePartnerApp(request, this.env, this.ctx);
	}
}

export class ClientWebsiteAccess extends WorkerEntrypoint<
	WriterEnv["Bindings"]
> {
	verifyPassword(slug: string, password: string) {
		return this.#access((connection) =>
			verifyWebsitePassword(connection, slug, password),
		);
	}

	redeemGrant(slug: string, grant: string) {
		return this.#access((connection) =>
			redeemWebsiteGrant(connection, slug, grant),
		);
	}

	async #access(check: (connection: string) => Promise<boolean>) {
		recordWorkerStart();
		const writer = this.env.DATABASE_WRITER;
		if (!writer) throw new Error("Client website database unavailable");
		try {
			return await check(writer.connectionString);
		} catch (error) {
			console.warn("client website access failed:", failureKind(error));
			throw new Error("Client website database unavailable");
		}
	}
}
