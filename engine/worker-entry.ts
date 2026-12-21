import { WorkerEntrypoint } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { routeAppDoor } from "./app-door.ts";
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
import { wakePhonePush } from "./doc-skill-push.ts";
import { failureKind } from "./failure.ts";
import { checkStoppedJobsAndAlert, runTrackedJob } from "./job-health.ts";
import type { WorkDue } from "./live/core.ts";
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
import { weeklyCallAccess } from "./weekly-call/session.ts";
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

type FetchEnv = WorkerEnv["Bindings"] & PortalBindings & InquiryBindings;
type FetchContext = Parameters<typeof worker.fetch>[2];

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
			}) ?? worker.fetch(request, env, ctx)
		);
	},
	scheduled(
		controller: ScheduledController,
		env: DocBackupBindings &
			ContractDateWarningBindings &
			MorningDigestBindings &
			PhonePushBindings &
			MetaSyncBindings &
			Parameters<typeof runPublisher>[0] &
			Parameters<typeof runDirectPublisher>[0] &
			Parameters<typeof runPaidAds>[0] &
			Parameters<typeof runTerritoryRadar>[0] & {
				DEAL_DOCUMENTS?: Parameters<typeof cleanQuestionFiles>[0];
			} & Pick<WorkerEnv["Bindings"], "LIVE_CHANNEL">,
	) {
		controller.noRetry();
		const scheduledAt = new Date(controller.scheduledTime);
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
			await tracked("reply_deadline", () =>
				reconcileReplyDeadline(writer, env),
			);
			if (writer)
				await tracked("doc_standing_jobs", () =>
					dispatchStandingJobs(
						writer,
						controller.scheduledTime,
						env.LIVE_CHANNEL,
					),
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
				lists,
			]);
			// Runs were stamped with the clock, so the check reads the clock too.
			await checkStoppedJobsAndAlert(env, new Date()).catch(
				warnScheduledFailure("Stopped job check"),
			);
		});
	},
};

// The hub awaits these RPCs, so keep notice delivery within their lifetime.
export class LiveDoor extends WorkerEntrypoint<
	DocBackupBindings & PhonePushBindings
> {
	dueReplies(from: number, now: number) {
		const connection = this.env.DATABASE_WRITER?.connectionString;
		if (!connection) throw new Error("Reply delivery database unavailable");
		return dueReplyDelivery(connection, from, now);
	}

	due(items: readonly WorkDue[], allowBackup: boolean) {
		return livePublishContext.run(this.env, () =>
			dispatchDueDocBackup(this.env, items, allowBackup),
		);
	}

	phonePush() {
		return livePublishContext.run(this.env, () =>
			runPhonePushAlarm(this.env, {
				armEarlier: (when) => wakePhonePush(this.env, when),
				groupQuiet: true,
			}),
		);
	}

	// The live hub's check on each call join and renewal, never per motion.
	callAccess(partner: string, callId: string) {
		const connection = this.env.DATABASE_WRITER?.connectionString;
		if (!connection) throw new Error("Weekly call database unavailable");
		return weeklyCallAccess(connection, partner, callId);
	}

	macGone(userId: string) {
		return livePublishContext.run(this.env, () =>
			dispatchClaudeBackup(this.env, { owners: [userId] }),
		);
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
