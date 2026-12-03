import { type LivePublishEnv, publishLiveNotices } from "./live/publish.ts";

export function wakePhonePush(env: LivePublishEnv, when: number) {
	return publishLiveNotices(env, [], undefined, when);
}
