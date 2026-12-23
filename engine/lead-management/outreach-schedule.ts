import { createHash } from "node:crypto";
import { type RawBuilder, sql } from "kysely";
import {
	OUTREACH_GAP_MAX_MINUTES,
	OUTREACH_GAP_MIN_MINUTES,
	OUTREACH_HARD_CAP,
} from "../../shared/lead-management.ts";

export const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const CENTRAL = "America/Chicago";
const WINDOWS = [
	[465, 675],
	[810, 1260],
] as const;

type ScheduleTouch = {
	enrollment_id: string;
	step_order: number;
	delay_days: number;
};

function wallTime(timeZone: string) {
	const format = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	return (instant: number) => {
		const parts = new Map(
			format
				.formatToParts(instant)
				.map(({ type, value }) => [type, Number(value)]),
		);
		return Date.UTC(
			parts.get("year") ?? 0,
			(parts.get("month") ?? 1) - 1,
			parts.get("day") ?? 1,
			parts.get("hour") ?? 0,
			parts.get("minute") ?? 0,
		);
	};
}

const calendarDay = (wall: number) => Math.floor(wall / DAY) * DAY;
const centralWallTime = wallTime(CENTRAL);

export function inOutreachWindow(at: Date) {
	const local = centralWallTime(at.getTime());
	const weekday = new Date(local).getUTCDay();
	const minute = (local - calendarDay(local)) / MINUTE;
	return (
		weekday > 0 &&
		weekday < 6 &&
		WINDOWS.some(([start, end]) => minute >= start && minute <= end)
	);
}

function jitter(key: string) {
	const width = OUTREACH_GAP_MAX_MINUTES - OUTREACH_GAP_MIN_MINUTES + 1;
	return (
		OUTREACH_GAP_MIN_MINUTES +
		(createHash("sha256").update(key).digest().readUInt16BE() % width)
	);
}

function nextMinute(wall: number) {
	return wall % (30 * MINUTE) === 0 ? wall + MINUTE : wall;
}

function findWindowSlot({
	day,
	window: [startMinute, endMinute],
	earliest,
	previous,
	gap,
	reserved,
}: {
	day: number;
	window: readonly [number, number];
	earliest: number;
	previous: number;
	gap: number;
	reserved: readonly number[];
}) {
	const start = day + startMinute * MINUTE;
	const end = day + endMinute * MINUTE;
	const sameWindow = previous >= start && previous <= end;
	const minGap = OUTREACH_GAP_MIN_MINUTES * MINUTE;
	const maxGap = OUTREACH_GAP_MAX_MINUTES * MINUTE;
	const lower = Math.max(earliest, start, previous + minGap);
	const preferred = Math.max(
		lower,
		sameWindow ? previous + gap * MINUTE : start + (gap % 13) * MINUTE,
	);
	const fits = (time: number) =>
		reserved.every((other) => Math.abs(other - time) >= minGap);
	const target = nextMinute(preferred);
	if (
		target <= end &&
		(!sameWindow || target <= previous + maxGap) &&
		fits(target)
	)
		return target;
	const upper = Math.min(end, sameWindow ? previous + maxGap : end);
	for (let time = lower; time <= upper; time += MINUTE)
		if (time % (30 * MINUTE) !== 0 && fits(time)) return time;
	return null;
}

export function scheduleStaggeredSends<Touch extends ScheduleTouch>({
	sends,
	dailyCap,
	startAt,
	timeZone = CENTRAL,
	occupied = [],
}: {
	sends: readonly Touch[];
	dailyCap: number;
	startAt: Date;
	timeZone?: string;
	occupied?: readonly string[];
}): (Touch & { scheduled_for: string })[] {
	if (dailyCap <= 0 || !sends.length) return [];
	const cap = Math.min(dailyCap, OUTREACH_HARD_CAP);
	const toWall = wallTime(timeZone);
	const utc = (wall: number) => wall + (wall - toWall(wall));
	const firstAt = toWall(Math.ceil(startAt.getTime() / MINUTE) * MINUTE);
	const saved = occupied.map((iso) => toWall(Date.parse(iso)));
	const dayCounts = new Map<number, number>();
	for (const date of saved) {
		const day = calendarDay(date);
		dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
	}
	// Append after today's last reservation. Future reservations still leave room for earlier batches.
	const firstDay = calendarDay(firstAt);
	let previous = Math.max(
		-Infinity,
		...saved.filter(
			(date) => calendarDay(date) === firstDay && date <= firstAt,
		),
	);
	const byDay = Map.groupBy(saved, calendarDay);
	const pending = [
		...Map.groupBy(sends, ({ enrollment_id }) => enrollment_id).values(),
	].map((touches) => touches.sort((a, b) => a.step_order - b.step_order));
	const started = new Map<string, number>();
	const scheduled: (Touch & { scheduled_for: string })[] = [];

	function slot(earliest: number, gap: number) {
		for (let day = calendarDay(earliest); ; day += DAY) {
			const weekday = new Date(day).getUTCDay();
			if (!weekday || weekday === 6 || (dayCounts.get(day) ?? 0) >= cap)
				continue;
			const reserved = byDay.get(day) ?? [];
			for (const window of WINDOWS) {
				const found = findWindowSlot({
					day,
					window,
					earliest,
					previous,
					gap,
					reserved,
				});
				if (found !== null) return found;
			}
		}
	}

	while (pending.length) {
		const earliestAt = (touch: Touch) => {
			const first = started.get(touch.enrollment_id);
			return first === undefined
				? firstAt
				: Math.max(firstAt, calendarDay(first) + touch.delay_days * DAY);
		};
		pending.sort((left, right) => {
			const a = left[0];
			const b = right[0];
			if (!a || !b) return 0;
			return (
				earliestAt(a) - earliestAt(b) ||
				a.step_order - b.step_order ||
				a.enrollment_id.localeCompare(b.enrollment_id)
			);
		});
		const touches = pending[0];
		const touch = touches?.shift();
		if (!touch) break;
		if (!touches?.length) pending.shift();
		previous = slot(
			earliestAt(touch),
			jitter(`${touch.enrollment_id}:${touch.step_order}`),
		);
		const day = calendarDay(previous);
		dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
		if (!started.has(touch.enrollment_id))
			started.set(touch.enrollment_id, previous);
		scheduled.push({
			...touch,
			scheduled_for: new Date(utc(previous)).toISOString(),
		});
	}
	return scheduled;
}

const OUTREACH_FOLLOW_UP_HOLD_REASON =
	"Held: follow-ups wait until they can be sent as a reply in the original conversation";
const OUTREACH_FOLLOW_UP_DRAFT_HOLD_REASON =
	"Held: follow-up waits for Doc to draft a fresh message from Touch 1";
// Owner ruling 2026-12-20 (#3774, #3812): follow-ups stay held until threaded Outlook reply
// sending lands (#3768), and even after threading turns on, a static template may never send.
const THREADED_FOLLOW_UP_RELEASE_ENABLED = false;

export function canReleaseOutreachStep(
	stepOrder: RawBuilder<unknown>,
	personalizedAt: RawBuilder<unknown>,
) {
	return sql`(${stepOrder} = 1 or (${THREADED_FOLLOW_UP_RELEASE_ENABLED}::boolean and ${stepOrder} > 1 and ${personalizedAt} is not null))`;
}

export function outreachSendHoldReason(
	stepOrder: RawBuilder<unknown>,
	status?: RawBuilder<unknown>,
	personalizedAt?: RawBuilder<unknown>,
) {
	const pending = status
		? sql`${status} in ('queued', 'dispatched') and `
		: sql``;
	if (!THREADED_FOLLOW_UP_RELEASE_ENABLED) {
		return sql<string | null>`case when ${pending}${stepOrder} > 1
			then ${OUTREACH_FOLLOW_UP_HOLD_REASON} else null end`;
	}
	const missingDraft = personalizedAt
		? sql`${personalizedAt} is null`
		: sql`true`;
	return sql<
		string | null
	>`case when ${pending}${stepOrder} > 1 and ${missingDraft}
		then ${OUTREACH_FOLLOW_UP_DRAFT_HOLD_REASON} else null end`;
}
