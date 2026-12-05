import { z } from "zod";
import type { LiveChannelBinding } from "./session.ts";

const timestamp = z.int().nonnegative();
const workTimer = z.object({
	userId: z.guid(),
	workId: z.guid(),
	dueAt: timestamp,
});
export const timerRequests = z.array(
	z.discriminatedUnion("kind", [
		workTimer.extend({
			kind: z.literal("backup"),
			queue: z.enum(["turn", "mail"]),
		}),
		workTimer.extend({
			kind: z.literal("claim_expiry"),
			queue: z.enum(["turn", "mail", "child"]),
		}),
		z.object({ kind: z.literal("sweep"), dueAt: timestamp }),
	]),
);
export type TimerRequest = z.infer<typeof timerRequests>[number];
export type WorkTimer = Exclude<TimerRequest, { kind: "sweep" }>;

export async function requestTimers(
	binding: LiveChannelBinding,
	timers: readonly TimerRequest[],
) {
	const response = await binding.getByName("partners").fetch(
		new Request("https://live-channel.internal/timers", {
			method: "POST",
			signal: AbortSignal.timeout(5_000),
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(timers),
		}),
	);
	if (!response.ok) throw new Error("Live timer request failed");
}

export const minuteMs = 60_000;
export const backupGraceMinutes = 2;

const centralDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
const centralOffset = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	timeZoneName: "shortOffset",
});

export function nextCentralDay(now: number) {
	const date = Date.parse(`${centralDate.format(now)}T00:00:00Z`) + 86_400_000;
	// At UTC midnight it is still the previous evening in Central time, before any DST change.
	const offset = centralOffset
		.formatToParts(date)
		.find(({ type }) => type === "timeZoneName")?.value;
	const utcHours = offset === "GMT-5" ? 5 : 6;
	return {
		day: new Date(date).toISOString().slice(0, 10),
		dueAt: date + utcHours * 60 * minuteMs,
	};
}
