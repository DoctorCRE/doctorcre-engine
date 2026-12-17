import { type LivePublishEnv, publishLiveNotices } from "../live/publish.ts";

export type WeeklyLiveEnv = { Bindings: LivePublishEnv };

// Weekly tables carry no change trigger, so each committed save tells every tab to reread the call.
export async function announceCall(
	env: LivePublishEnv,
	response: Response,
	callId: string,
) {
	if (response.ok)
		await publishLiveNotices(env, [
			{
				topic: "weekly_call",
				id: callId,
				version: null,
				audience: { kind: "tabs" },
			},
		]);
	return response;
}
