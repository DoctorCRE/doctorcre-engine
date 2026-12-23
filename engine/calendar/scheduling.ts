import type { MeetingSlot } from "../../shared/vendor-focus.ts";
import { isInstant } from "../calendar-date.ts";
import { type Meeting, meetingsFromSnapshot } from "./meetings.ts";

type Section = NonNullable<ReturnType<typeof meetingsFromSnapshot>>;
type Shown = Extract<Section, { sources: unknown }>;

const DAY_MS = 86_400_000;
const MINIMUM_MS = 30 * 60_000;
// Gaps the snapshot reports that still leave its stored meetings complete.
const HARMLESS = new Set([
	"responses_unverified",
	"group_invites_not_shown",
	"recurring_unverified",
	"follow_up_trimmed",
	"ended_trimmed",
	"canceled_hidden",
]);

const iso = (ms: number) => new Date(ms).toISOString();

function harmless(warning: unknown) {
	if (typeof warning !== "object" || warning === null || !("code" in warning))
		return false;
	const count = "count" in warning ? warning.count : undefined;
	const counted =
		count === undefined ||
		(typeof count === "number" && Number.isSafeInteger(count) && count >= 1);
	return (
		typeof warning.code === "string" && HARMLESS.has(warning.code) && counted
	);
}

function complete(snapshot: object, section: Shown, now: number) {
	const warnings = "warnings" in snapshot ? snapshot.warnings : undefined;
	return (
		section.sources.outlook_calendar.state !== "stale" &&
		Date.parse(section.observed_at) <= now &&
		!("malformed_items" in section) &&
		section.items.length < 100 &&
		section.items.every(
			(m) => !m.time_changed && !m.conflict && m.end > m.start,
		) &&
		(warnings === undefined ||
			(Array.isArray(warnings) && warnings.every(harmless)))
	);
}

function openings(
	meetings: readonly Pick<Meeting, "start" | "end">[],
	from: number,
	to: number,
) {
	const found: { start: string; end: string }[] = [];
	const gap = (start: number, end: number) => {
		if (end - start >= MINIMUM_MS)
			found.push({ start: iso(start), end: iso(end) });
	};
	const busy = meetings
		.map((m) => [Date.parse(m.start), Date.parse(m.end)] as const)
		.filter(([start, end]) => end > start && start < to && end > from)
		.sort((a, b) => a[0] - b[0]);
	let cursor = from;
	for (const [start, end] of busy) {
		gap(cursor, Math.min(start, to));
		cursor = Math.max(cursor, Math.min(end, to));
	}
	gap(cursor, to);
	return found;
}

// Candidate openings of half an hour or more in the next day, offered only
// when the snapshot leaves no stored meeting in doubt.
export function scheduling(snapshot: unknown, section: Section, now: Date) {
	const from = now.getTime();
	const to = from + DAY_MS;
	const context = {
		window: { start: iso(from), end: iso(to) },
		minimum_duration_minutes: 30,
		note: "Candidate openings from stored meetings, not confirmed availability. May include overnight hours. Check Outlook before booking.",
	};
	const unavailable = (reason: string) => ({
		...context,
		state: "unavailable",
		reason,
		items: [],
	});
	if (!("sources" in section) || typeof snapshot !== "object" || !snapshot)
		return unavailable("source_unavailable");
	if (!complete(snapshot, section, from))
		return unavailable("calendar_coverage_insufficient");
	const items = openings(section.items, from, to);
	const state = !items.length
		? "empty"
		: section.state === "partial"
			? "partial"
			: "ready";
	return { ...context, state, items };
}

const CENTRAL = "America/Chicago";
const centralDate = new Intl.DateTimeFormat("en-CA", { timeZone: CENTRAL });
const centralTime = new Intl.DateTimeFormat("en-US", {
	timeZone: CENTRAL,
	hourCycle: "h23",
	hour: "2-digit",
	minute: "2-digit",
	weekday: "short",
});

export const focusDay = (now: Date | number) => centralDate.format(now);

export function focusAgenda(snapshot: unknown, now: Date) {
	if (typeof snapshot !== "object" || !snapshot) return null;
	const section = meetingsFromSnapshot(snapshot, now, {
		fromMs: now.getTime(),
		untilMs: Number.POSITIVE_INFINITY,
		reviews: false,
	});
	return section &&
		"sources" in section &&
		complete(snapshot, section, now.getTime())
		? section
		: null;
}

function focusMeal(time: number): MeetingSlot["meal"] | null {
	const parts = centralTime.formatToParts(time);
	const day = parts.find(({ type }) => type === "weekday")?.value;
	if (day !== "Wed" && day !== "Thu") return null;
	const minutes =
		Number(parts.find(({ type }) => type === "hour")?.value) * 60 +
		Number(parts.find(({ type }) => type === "minute")?.value);
	if (minutes >= 510 && minutes < 630) return "coffee";
	if (minutes >= 690 && minutes < 810) return "lunch";
	return null;
}

export function focusMeetingSlot(
	snapshot: unknown,
	now: Date,
	tourDays: readonly string[],
): MeetingSlot | null {
	if (
		typeof snapshot !== "object" ||
		!snapshot ||
		!("window_start" in snapshot) ||
		!("window_end" in snapshot) ||
		!isInstant(snapshot.window_start) ||
		!isInstant(snapshot.window_end)
	)
		return null;
	const section = focusAgenda(snapshot, now);
	if (!section) return null;
	const first = Math.max(now.getTime() + 1, Date.parse(snapshot.window_start));
	const last = Math.min(
		now.getTime() + 8 * DAY_MS,
		Date.parse(snapshot.window_end),
	);
	if (!(last > first)) return null;
	const stopDay = iso(Date.parse(focusDay(now)) + 7 * DAY_MS).slice(0, 10);
	for (const { start, end } of openings(section.items, first, last)) {
		const until = Date.parse(end);
		let time = Math.ceil(Date.parse(start) / MINIMUM_MS) * MINIMUM_MS;
		for (; time + MINIMUM_MS <= until; time += MINIMUM_MS) {
			const day = focusDay(time);
			if (day >= stopDay) return null;
			if (tourDays.includes(day)) continue;
			const meal = focusMeal(time);
			if (meal) return { start: iso(time), end: iso(time + MINIMUM_MS), meal };
		}
	}
	return null;
}
