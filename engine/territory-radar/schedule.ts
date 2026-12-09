import {
	RADAR_SEND_FROM,
	RADAR_SEND_UNTIL,
} from "../../shared/territory-radar.ts";

const chicago = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

function localParts(at: Date | string) {
	return Object.fromEntries(
		chicago.formatToParts(new Date(at)).map(({ type, value }) => [type, value]),
	);
}

export function radarWeekOf({ at }: { at: Date | string }) {
	const { year, month, day } = localParts(at);
	const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
	return date.toISOString().slice(0, 10);
}

export function radarDeliveryDue({ at }: { at: Date | string }) {
	const { year, month, day, hour, minute } = localParts(at);
	const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
	if (date.getUTCDay() !== 1) return "not_monday";
	const time = `${hour}:${minute}`;
	if (time < RADAR_SEND_FROM) return "too_early";
	if (time >= RADAR_SEND_UNTIL) return "too_late";
	return "due";
}

function mondayCutoff(date: string) {
	const utc = new Date(`${date}T${RADAR_SEND_FROM}:00Z`);
	const { year, month, day, hour, minute } = localParts(utc);
	const wall = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00Z`);
	return new Date(2 * utc.getTime() - wall).toISOString().replace(".000Z", "Z");
}

export function radarSnapshotWindow(weekOf: string) {
	const previous = new Date(`${weekOf}T00:00:00Z`);
	previous.setUTCDate(previous.getUTCDate() - 7);
	return {
		from: mondayCutoff(previous.toISOString().slice(0, 10)),
		to: mondayCutoff(weekOf),
	};
}
