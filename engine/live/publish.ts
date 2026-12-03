import { AsyncLocalStorage } from "node:async_hooks";
import { failureKind } from "../failure.ts";
import type { NoticeInput } from "./core.ts";
import type { LiveChannelBinding } from "./session.ts";

export type LivePublishEnv = { LIVE_CHANNEL?: LiveChannelBinding };

export const livePublishContext = new AsyncLocalStorage<LivePublishEnv>();

export async function publishLiveNotices(
	env: LivePublishEnv,
	notices: readonly NoticeInput[],
	replyDueAt?: number,
	phonePushDueAt?: number,
) {
	const binding = env.LIVE_CHANNEL;
	if (
		!binding ||
		(!notices.length &&
			replyDueAt === undefined &&
			phonePushDueAt === undefined)
	)
		return;
	const body = JSON.stringify({ notices, replyDueAt, phonePushDueAt });
	const attempts = 3;
	let failure: { status: number } | { error: string } | undefined;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			const response = await binding.getByName("partners").fetch(
				new Request("https://live-channel.internal/publish", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body,
				}),
			);
			if (response.ok) return;
			failure = { status: response.status };
		} catch (error) {
			failure = { error: failureKind(error) };
		}
	}
	console.error({
		event: "live_publish_failed",
		attempts,
		notice_count: notices.length,
		...failure,
	});
}
