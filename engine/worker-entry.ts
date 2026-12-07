import { WorkerEntrypoint } from "cloudflare:workers";
import { partnerPortal } from "./client-portal/entrypoint.ts";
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
import { type MetaSyncBindings, runMetaSync } from "./marketing/meta-sync.ts";
import { runReviewClose } from "./marketing/review-close.ts";
import {
	type MorningDigestBindings,
	runMorningDigest,
} from "./morning-digest.ts";
import { runPhonePushAlarm } from "./phone-push/alarm.ts";
import type { PhonePushBindings } from "./phone-push/routes.ts";
import type { WriterEnv } from "./save.ts";
import worker, {
	partnerApp,
	recordWorkerStart,
	type WorkerEnv,
} from "./worker.ts";

export { ClientPortal } from "./client-portal/entrypoint.ts";
export { LiveChannel } from "./live/channel.ts";
export { MarketingInquiry } from "./marketing/inquiries/entrypoint.ts";

export default Object.assign(worker, {
	scheduled(
		controller: ScheduledController,
		env: DocBackupBindings &
			ContractDateWarningBindings &
			MorningDigestBindings &
			MetaSyncBindings &
			Parameters<typeof runPublisher>[0] &
			Parameters<typeof runDirectPublisher>[0] &
			Parameters<typeof runPaidAds>[0] & {
				DEAL_DOCUMENTS?: Parameters<typeof cleanQuestionFiles>[0];
			} & Pick<WorkerEnv["Bindings"], "LIVE_CHANNEL">,
	) {
		controller.noRetry();
		const scheduledAt = new Date(controller.scheduledTime);
		const dispatch = () =>
			Promise.all([
				dispatchDocBackup(env, true),
				runReviewClose(env, scheduledAt)
					.catch((error: unknown) =>
						console.warn("Marketing review close failed:", failureKind(error)),
					)
					.then(() =>
						Promise.all([
							runPublisher(env).catch((error: unknown) =>
								console.warn("Marketing publisher failed:", failureKind(error)),
							),
							runDirectPublisher(env).catch((error: unknown) =>
								console.warn("Direct publisher failed:", failureKind(error)),
							),
						]),
					),
				runMetaSync(env, scheduledAt).catch((error: unknown) => {
					console.warn("Meta insights sync failed:", failureKind(error));
				}),
				runPaidAds(env, scheduledAt).catch((error: unknown) => {
					console.warn("Paid ads failed:", failureKind(error));
				}),
				reconcileReplyDeadline(env.DATABASE_WRITER?.connectionString, env),
				env.DATABASE_WRITER &&
					dispatchStandingJobs(
						env.DATABASE_WRITER.connectionString,
						controller.scheduledTime,
						env.LIVE_CHANNEL,
					).catch((error: unknown) => {
						console.warn(
							"Doc standing job dispatch failed:",
							failureKind(error),
						);
					}),
				cleanQuestionFiles(env.DEAL_DOCUMENTS).catch((error: unknown) => {
					console.warn("Doc question file cleanup failed:", failureKind(error));
				}),
				wakePhonePush(env, scheduledAt.getTime()),
				runContractDateWarnings(env, scheduledAt)
					.catch((error: unknown) => {
						console.warn(
							"Contract date warnings dispatch failed:",
							failureKind(error),
						);
					})
					.then(() =>
						runMorningDigest(env, scheduledAt).catch((error: unknown) => {
							console.warn(
								"Morning summary dispatch failed:",
								failureKind(error),
							);
						}),
					),
			]);
		return livePublishContext.run(env, dispatch);
	},
});

export class LiveDoor extends WorkerEntrypoint<
	DocBackupBindings &
		PhonePushBindings &
		Pick<MorningDigestBindings, "ATTENTION_SWEEP_PUSH">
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
				groupQuiet: Boolean(this.env.ATTENTION_SWEEP_PUSH),
			}),
		);
	}

	macGone(userId: string) {
		return livePublishContext.run(this.env, () =>
			dispatchClaudeBackup(this.env, { owners: [userId] }),
		);
	}
}

export class PartnerApp extends WorkerEntrypoint<WorkerEnv["Bindings"]> {
	fetch(request: Request) {
		const { pathname } = new URL(request.url);
		if (
			/^\/api\/engine\/deals\/[^/]+\/client-portal(?:\/|$)/.test(pathname) ||
			(request.method === "POST" && pathname === "/auth/signout")
		) {
			recordWorkerStart();
			return livePublishContext.run(this.env, () =>
				partnerPortal.fetch(request, this.env, this.ctx),
			);
		}
		return partnerApp.fetch(request, this.env, this.ctx);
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
