import {
	RADAR_APP_PATH,
	RADAR_CATEGORY_LABELS,
	RADAR_CORRIDORS,
	RADAR_STAGE_LABELS,
	type RadarCard,
	type RadarSnapshot,
} from "../../shared/territory-radar.ts";

const shortDate = new Intl.DateTimeFormat("en-US", {
	timeZone: "UTC",
	month: "short",
	day: "numeric",
});
const longDate = new Intl.DateTimeFormat("en-US", {
	timeZone: "UTC",
	weekday: "long",
	year: "numeric",
	month: "long",
	day: "numeric",
});
const corridorLabels = new Map(
	RADAR_CORRIDORS.map(({ corridor, label }) => [corridor, label]),
);

function cardDetails(card: RadarCard) {
	const movement = card.previous_stage
		? ` (moved from ${RADAR_STAGE_LABELS[card.previous_stage]})`
		: "";
	const state = card.my_state ? ` [${card.my_state}]` : "";
	return `${RADAR_CATEGORY_LABELS[card.category]} · ${RADAR_STAGE_LABELS[card.stage]}${movement}${state}`;
}

export function renderSnapshotEmail({
	snapshot,
	origin,
}: {
	snapshot: RadarSnapshot;
	origin: string;
}) {
	const date = new Date(`${snapshot.week_of}T00:00:00Z`);
	const count = snapshot.top.length;
	const headline = count
		? `${count} don't-miss signal${count === 1 ? "" : "s"}`
		: "quiet week";
	const subject = `Territory Radar: ${headline}, week of ${shortDate.format(date)}`;
	const sections = [`Territory Radar · week of ${longDate.format(date)}`];
	if (snapshot.collector.missing) {
		sections.push(
			"The weekly collector did not report this week, so this snapshot shows only earlier signals.",
		);
	}
	if (count) {
		sections.push(
			[
				"TOP 5 DON'T-MISS",
				...snapshot.top.flatMap((card, index) => [
					`${index + 1}. ${card.title} — ${corridorLabels.get(card.corridor)} · ${cardDetails(card)}`,
					...(card.summary ? [`   ${card.summary}`] : []),
					`   ${card.source_name}: ${card.source_url}`,
				]),
			].join("\n"),
		);
	} else {
		sections.push("No new signals this week.");
	}
	if (snapshot.corridors.length) {
		sections.push(
			[
				"BY CORRIDOR",
				...snapshot.corridors.flatMap(({ label, items, more }) => [
					label,
					...items.flatMap((card) => [
						`- ${card.title} · ${cardDetails(card)}`,
						`  ${card.source_url}`,
					]),
					...(more ? [`  ${more} more in Territory Radar`] : []),
				]),
			].join("\n"),
		);
	}
	if (snapshot.rumor_watch.length) {
		sections.push(
			[
				"RUMOR WATCH (unconfirmed)",
				...snapshot.rumor_watch.map(
					(card) => `- ${card.title} — ${card.source_name}: ${card.source_url}`,
				),
			].join("\n"),
		);
	}
	sections.push(
		`Open Territory Radar: ${new URL(`${RADAR_APP_PATH}?week=${snapshot.week_of}`, origin).href}`,
	);
	return { subject, text: sections.join("\n\n") };
}
