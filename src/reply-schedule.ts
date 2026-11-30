import { Refusal } from "./answer.ts";

const day = 86_400_000;
const iso = (milliseconds: number) => new Date(milliseconds).toISOString();
const localMinute = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

export function resolveReplySchedule(
	{ choice, local_time }: Record<string, string>,
	time_zone: string,
	now: number,
) {
	if (
		(choice === "pick" && (!local_time || !localMinute.test(local_time))) ||
		(choice !== "pick" &&
			(local_time !== undefined ||
				(choice !== "tomorrow" && choice !== "monday")))
	)
		return new Refusal(400, "invalid_field_value", {
			fields: ["choice", "local_time"],
		});

	const pickAgain = new Refusal(422, "pick_another_send_time");
	let formatter: Intl.DateTimeFormat;
	try {
		formatter = new Intl.DateTimeFormat("en-CA", {
			timeZone: time_zone,
			calendar: "iso8601",
			numberingSystem: "latn",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
		});
	} catch {
		return pickAgain;
	}
	const localAt = (instant: number) => {
		const parts = Object.fromEntries(
			formatter.formatToParts(instant).map(({ type, value }) => [type, value]),
		);
		return `${parts.year?.padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
	};
	const resolve = (local: string) => {
		const naive = Date.parse(`${local}:00Z`);
		if (!Number.isFinite(naive) || iso(naive).slice(0, 16) !== local) return;
		// Sample both sides of the local day, then round-trip each possible offset.
		const offsets = new Set(
			[-day, 0, day].map((shift) => {
				const sample = naive + shift;
				return Date.parse(`${localAt(sample)}Z`) - sample;
			}),
		);
		const matches = [...offsets]
			.map((offset) => naive - offset)
			.filter(
				(instant) =>
					Number.isFinite(instant) && localAt(instant) === `${local}:00`,
			);
		return matches.length === 1 ? matches[0] : undefined;
	};

	let instant: number | undefined;
	if (choice === "pick" && local_time) {
		instant = resolve(local_time);
	} else {
		const localDay = Date.parse(`${localAt(now).slice(0, 10)}T00:00:00Z`);
		const offset =
			choice === "tomorrow" ? 1 : (8 - new Date(localDay).getUTCDay()) % 7;
		const atEight = (days: number) =>
			resolve(`${iso(localDay + days * day).slice(0, 10)}T08:00`);
		instant = atEight(offset);
		if (choice === "monday" && instant !== undefined && instant <= now)
			instant = atEight(offset + 7);
	}
	return instant !== undefined && instant > now
		? { scheduled_for: iso(instant), time_zone }
		: pickAgain;
}
