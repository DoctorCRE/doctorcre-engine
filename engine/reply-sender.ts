import { z } from "zod";
import { Refusal } from "./answer.ts";

// No production binding until a disposable Outlook profile has proved both
// the saved-item operation and the exact Sent copy for that mailbox.
export type ReplySenderBindings = {
	OUTLOOK_REPLY_SENDER?: { profiles(mailboxUserId: string): Promise<unknown> };
};

const profile = z.object({
	mailbox_user_id: z.uuid(),
	sender: z.email(),
	saved_item_verified: z.literal(true),
	sent_copy_verified: z.literal(true),
	checked_at: z.iso.datetime(),
	valid_until: z.iso.datetime(),
});
type Sender =
	| { state: "ready"; sender: string }
	| { state: "unavailable" | "stale" | "ambiguous" };

export async function replySender(
	env: ReplySenderBindings,
	mailboxUserId: string,
): Promise<Sender> {
	const unavailable = { state: "unavailable" } as const;
	try {
		const profiles = await env.OUTLOOK_REPLY_SENDER?.profiles(mailboxUserId);
		if (!Array.isArray(profiles) || !profiles.length) return unavailable;
		if (profiles.length !== 1) return { state: "ambiguous" };
		const parsed = profile.safeParse(profiles[0]);
		if (!parsed.success || parsed.data.mailbox_user_id !== mailboxUserId)
			return unavailable;
		const now = Date.now();
		if (
			Date.parse(parsed.data.checked_at) > now ||
			Date.parse(parsed.data.valid_until) <= now
		)
			return { state: "stale" };
		return { state: "ready", sender: parsed.data.sender };
	} catch {
		return unavailable;
	}
}

export async function senderHold(
	env: ReplySenderBindings,
	mailboxUserId: string,
) {
	const { state } = await replySender(env, mailboxUserId);
	return state === "ready"
		? null
		: new Refusal(422, "managed_transport_unavailable", { reason: state });
}
