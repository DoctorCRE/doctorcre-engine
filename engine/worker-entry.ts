import { WorkerEntrypoint } from "cloudflare:workers";
import { routeAppDoor } from "./app-door.ts";
import { partnerPortal } from "./client-portal/entrypoint.ts";
import { type PortalBindings, routePortal } from "./client-portal/router.ts";
import {
	redeemWebsiteGrant,
	verifyWebsitePassword,
} from "./deals/client-website-access.ts";
import {
	type ContractDateWarningBindings,
	runContractDateWarnings,
} from "./deals/date-warnings.ts";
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
import type { WorkDue } from "./live/core.ts";
import { livePublishContext } from "./live/publish.ts";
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

const warnScheduledFailure = (job: string) => (error: unknown) =>
	console.warn(`${job} failed:`, failureKind(error));

function buildMorningLists(connection: string, at: Date, monday: boolean) {
	return Promise.all([
		buildDailyDocBriefs(connection, at).catch(
			warnScheduledFailure("Doc daily brief"),
		),
		monday &&
			buildWeeklyDocLists(connection, at).catch(
				warnScheduledFailure("Doc weekly lists"),
			),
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
		return livePublishContext.run(env ?? {}, () =>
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
		// Each tick from 05:30 Central builds whatever the morning run has not built yet.
		const lists =
			writer && hour * 60 + minute >= 5 * 60 + 30
				? buildMorningLists(
						writer,
						scheduledAt,
						parts.some(
							({ type, value }) => type === "weekday" && value === "Mon",
						),
					)
				: undefined;
		if (hour >= 1 && hour < 6) return lists;

		const marketing = async () => {
			await Promise.all([
				runReviewClose(env, scheduledAt)
					.catch(warnScheduledFailure("Marketing review close"))
					.then(() =>
						Promise.all([
							runPublisher(env).catch(
								warnScheduledFailure("Marketing publisher"),
							),
							runDirectPublisher(env).catch(
								warnScheduledFailure("Direct publisher"),
							),
						]),
					),
				runPaidAds(env, scheduledAt).catch(warnScheduledFailure("Paid ads")),
			]);
			await runMetaSync(env, scheduledAt).catch(
				warnScheduledFailure("Meta insights sync"),
			);
		};
		const sweeps = async () => {
			await dispatchDocBackup(env, true);
			await reconcileReplyDeadline(env.DATABASE_WRITER?.connectionString, env);
			if (env.DATABASE_WRITER)
				await dispatchStandingJobs(
					env.DATABASE_WRITER.connectionString,
					controller.scheduledTime,
					env.LIVE_CHANNEL,
				).catch(warnScheduledFailure("Doc standing job dispatch"));
			await cleanQuestionFiles(env.DEAL_DOCUMENTS).catch(
				warnScheduledFailure("Doc question file cleanup"),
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
			await runContractDateWarnings(alerts, scheduledAt).catch(
				warnScheduledFailure("Contract date warnings dispatch"),
			);
			await runMorningDigest(alerts, scheduledAt).catch(
				warnScheduledFailure("Morning summary dispatch"),
			);
			await wakePhonePush(env, scheduledAt.getTime());
		};
		return livePublishContext.run(env, () =>
			Promise.all([
				marketing(),
				sweeps(),
				runTerritoryRadar(env, scheduledAt).catch(
					warnScheduledFailure("Territory Radar"),
				),
				lists,
			]),
		);
	},
};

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
