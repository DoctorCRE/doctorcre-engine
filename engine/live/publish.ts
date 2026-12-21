import { AsyncLocalStorage } from "node:async_hooks";
import { failureKind } from "../failure.ts";
import type { NoticeInput } from "./core.ts";
import type { LiveChannelBinding } from "./session.ts";

export type LivePublishEnv = {
	LIVE_CHANNEL?: LiveChannelBinding | undefined;
	waitUntil?: ((work: Promise<unknown>) => void) | undefined;
};

export const livePublishContext = new AsyncLocalStorage<LivePublishEnv>();

export function livePublishStore(
	env: LivePublishEnv | undefined,
	waitUntil: LivePublishEnv["waitUntil"],
): LivePublishEnv {
	return {
		get LIVE_CHANNEL() {
			return env?.LIVE_CHANNEL;
		},
		waitUntil,
	};
}

export function scheduleLivePublish(
	live: LivePublishEnv,
	work: () => Promise<void>,
) {
	if (!live.waitUntil) return work();
	live.waitUntil(
		Promise.resolve()
			.then(work)
			.catch((error: unknown) =>
				console.error({
					event: "live_publish_failed",
					error: failureKind(error),
				}),
			),
	);
}

type PublishFailure = { status: number } | { error: string };
type PublishPolicy = {
	attempts?: number;
	timeoutMs?: number;
	random?: () => number;
	sleep?: (ms: number) => Promise<void>;
	reportFailure?: (
		failure: {
			event: "live_publish_failed";
			attempts: number;
			notice_count: number;
		} & PublishFailure,
	) => void;
};

export async function publishLiveNotices(
	env: LivePublishEnv,
	notices: readonly NoticeInput[],
	replyDueAt?: number,
	phonePushDueAt?: number,
	{
		attempts = 3,
		timeoutMs = 5_000,
		random = Math.random,
		sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
		reportFailure = (failure) => console.error(failure),
	}: PublishPolicy = {},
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
	let failure: PublishFailure = { error: "unknown" };
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			const response = await binding.getByName("partners").fetch(
				new Request("https://live-channel.internal/publish", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body,
					signal: AbortSignal.timeout(timeoutMs),
				}),
			);
			if (response.ok) return;
			failure = { status: response.status };
		} catch (error) {
			failure = { error: failureKind(error) };
		}
		if (attempt < attempts) {
			const backoffMs = Math.min(1_000, 100 * 2 ** (attempt - 1));
			const jitteredDelayMs = Math.floor(random() * backoffMs);
			await sleep(jitteredDelayMs);
		}
	}
	reportFailure({
		event: "live_publish_failed",
		attempts,
		notice_count: notices.length,
		...failure,
	});
}
