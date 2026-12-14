import {
	RADAR_CATEGORY_LABELS,
	RADAR_CORRIDORS,
	RADAR_EDITION_BRIEFS,
	RADAR_EDITION_MASTHEAD,
	RADAR_STAGE_LABELS,
	type RadarCard,
	type RadarCategory,
	type RadarCorridor,
	type RadarEdition,
	type RadarEditionRead,
	type RadarSnapshot,
} from "../../shared/territory-radar.ts";

const WHY_IT_MATTERS: Record<RadarCategory, string> = {
	medical:
		"Hospital and clinic growth brings patients, staff and referrals, and the medical offices nearby feel that demand first.",
	mixed_use:
		"Homes, shops and offices on one site keep the surrounding blocks busy from the morning coffee run to the evening crowd.",
	restaurant:
		"A busy restaurant or drive-thru brings daily car traffic and free evening eyeballs to every sign on the corner.",
	retail:
		"Retail anchors and entertainment venues pull steady weekend and evening crowds past the storefronts and offices beside them.",
	hospitality:
		"New rooms mean visitors who eat, shop and need care close by, which lifts the whole corridor.",
	multifamily:
		"New rooftops become patients and customers, so services within a short drive gain demand.",
	industrial:
		"Warehouse and plant jobs add weekday commuters who need care, food and services nearby.",
	office:
		"Office moves change where professionals park all day and which corners they pass on the way.",
	infrastructure:
		"Road and utility work changes how traffic reaches a corridor and which sites become easy to visit.",
	land_sale:
		"A land sale is often the first public sign of what gets built next.",
	other: "Worth a look for how it could change traffic and visibility nearby.",
};

const corridorLabel = (corridor: RadarCorridor) =>
	RADAR_CORRIDORS.find((entry) => entry.corridor === corridor)?.label ??
	corridor;

/** Agenda numbering and code-section prefixes read as filing noise in a headline. */
export function radarHeadline(title: string) {
	const headline = title
		.replace(/^\s*(?:\d+(?:\.\d+)+|\d+[.)]|[A-Za-z][.)])\s+/, "")
		.replace(/\s*:\s*$/, "")
		.trim();
	return headline || title;
}

function lede(text: string, max = 320) {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= max) return clean;
	const cut = clean.slice(0, max);
	const sentence = cut.lastIndexOf(". ");
	return sentence > 80
		? cut.slice(0, sentence + 1)
		: `${cut.replace(/\s+\S*$/, "")}…`;
}

function story(card: RadarCard) {
	const moved =
		card.previous_stage && card.previous_stage !== card.stage
			? `, up from ${RADAR_STAGE_LABELS[card.previous_stage].toLowerCase()}`
			: "";
	return {
		headline: radarHeadline(card.title),
		kicker: `${corridorLabel(card.corridor)} · ${RADAR_CATEGORY_LABELS[card.category]}`,
		corridor: card.corridor,
		category: card.category,
		writeup: [
			lede(card.summary),
			`${RADAR_STAGE_LABELS[card.stage]}${moved}, per ${card.source_name}.`,
		]
			.filter(Boolean)
			.join(" "),
		why_it_matters: WHY_IT_MATTERS[card.category],
		item_ids: [card.item_id],
	};
}

const count = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

/** A plain newspaper laid out from the week's ranked signals, for any week without an editorial edition. */
export function fallbackEdition(snapshot: RadarSnapshot): RadarEdition {
	const [lead, ...briefs] = snapshot.top;
	const corridors = snapshot.corridors.filter(({ items }) => items.length);
	const places = new Set(
		[...snapshot.top, ...corridors.flatMap(({ items }) => items)].map(
			({ corridor }) => corridor,
		),
	).size;
	const rumors = snapshot.rumor_watch.length;
	const editors_note = [
		lead
			? `Radar tracked ${count(snapshot.counts.stories, "story", "stories")} across ${count(places, "corridor", "corridors")} this week. Leading the edition: ${radarHeadline(lead.title)} in ${corridorLabel(lead.corridor)}.`
			: "A quiet week on the public record. Every source is still watched, and All Signals holds the full archive.",
		rumors
			? `${count(rumors, "unconfirmed whisper rounds", "unconfirmed whispers round")} out the Rumor Mill.`
			: "",
	]
		.filter(Boolean)
		.join(" ");
	return {
		masthead: RADAR_EDITION_MASTHEAD,
		editors_note,
		lead_story: lead ? story(lead) : null,
		briefs: briefs.slice(0, RADAR_EDITION_BRIEFS).map(story),
		corridor_dispatches: corridors.map(({ corridor, label, items, more }) => ({
			corridor,
			headline: `Around ${label}`,
			writeup: [
				`On the record this week: ${items
					.slice(0, 3)
					.map(
						(card) =>
							`${radarHeadline(card.title)} (${RADAR_STAGE_LABELS[card.stage].toLowerCase()})`,
					)
					.join("; ")}.`,
				items.length + more > 3
					? `${count(items.length + more - 3, "more signal waits", "more signals wait")} in All Signals.`
					: "",
			]
				.filter(Boolean)
				.join(" "),
			item_ids: items.map(({ item_id }) => item_id),
		})),
		rumor_mill: snapshot.rumor_watch.map((card) => ({
			headline: radarHeadline(card.title),
			corridor: card.corridor,
			writeup: [lede(card.summary), `Unconfirmed talk via ${card.source_name}.`]
				.filter(Boolean)
				.join(" "),
			item_ids: [card.item_id],
		})),
		composed_by: "fallback",
		composed_at: snapshot.window.to,
	};
}

/**
 * One partner's edition: each story carries the cards it cites that the partner still sees, and a story
 * whose every source was dismissed leaves that partner's paper; the first surviving front-page story leads.
 */
export function editionRead(
	edition: RadarEdition,
	cardFor: (itemId: string) => RadarCard | undefined,
): RadarEditionRead {
	const sourced = <Story extends { item_ids: string[] }>(stories: Story[]) =>
		stories.flatMap(({ item_ids, ...entry }) => {
			const sources = [
				...new Map(
					item_ids.flatMap((id) => {
						const card = cardFor(id);
						return card ? [[card.item_id, card] as const] : [];
					}),
				).values(),
			];
			return sources.length ? [{ ...entry, sources }] : [];
		});
	const [lead_story = null, ...briefs] = sourced([
		...(edition.lead_story ? [edition.lead_story] : []),
		...edition.briefs,
	]);
	return {
		...edition,
		lead_story,
		briefs,
		corridor_dispatches: sourced(edition.corridor_dispatches),
		rumor_mill: sourced(edition.rumor_mill),
	};
}
