import {
	RADAR_CATEGORY_LABELS,
	RADAR_CORRIDORS,
	RADAR_EDITION_FRONT_BRIEFS,
	RADAR_EDITION_MASTHEAD,
	RADAR_STAGE_LABELS,
	type RadarCard,
	type RadarCorridor,
	type RadarEdition,
	type RadarEditionRead,
	type RadarSnapshot,
	type RadarStage,
} from "../../shared/territory-radar.ts";

/** The next public step after each reported stage, so a laid-out story ends on something a partner can check. */
const NEXT_TO_WATCH: Record<RadarStage, string> = {
	rumored: "A filing or an official announcement would confirm or rule it out.",
	announced:
		"A site plan or permit application would put the plan on the public record.",
	pre_application: "A formal application usually follows an early review.",
	filed: "A hearing date on the public agenda comes next.",
	hearing_scheduled: "The hearing can approve, defer or deny the request.",
	approved: "Building permits are the next public step after an approval.",
	permitted:
		"Site work is the first visible sign that construction is starting.",
	under_construction:
		"An opening date or the first tenant announcement comes next.",
	land_sold:
		"A site plan or rezoning request from the buyer would show what comes next.",
	withdrawn: "A revised application would put the site back on the record.",
};

const corridorLabel = (corridor: RadarCorridor) =>
	RADAR_CORRIDORS.find((entry) => entry.corridor === corridor)?.label ??
	corridor;

const DANGLING_END =
	/(?:[,;:\-–—]+|\s+(?:the|a|an|and|or|of|in|to|for|with|on|at|by|from|as|that|which|into|per))$/i;

/** Agenda numbering, code-section prefixes and mid-phrase 200-char cuts read as filing noise in a headline. */
export function radarHeadline(title: string) {
	const base = title
		.replace(/^\s*(?:\d+(?:\.\d+)+|\d+[.)]|[A-Za-z][.)])\s+/, "")
		.replace(/^ERP\b[^:]*:\s*/i, "")
		.replace(/^FPID\s+No\.?\s+[\d-]+[,:]?\s+/i, "")
		.replace(/^SR\s+\d+\s*\(([^)]+)\)\s+3R\s+(from\s+.+)$/i, "$1 road work, $2")
		.replace(
			/^(Certificate of Need application AL\d{4}-\d+:)\s*[,;:–—-]+\s*/i,
			"$1 ",
		)
		.replace(/\s*:\s*$/, "")
		.trim();
	if (!base) return title;
	const hardCut =
		title.trim().length >= 198 &&
		!/(?:[.!?…]|\(Certificate of Need application AL\d{4}-\d+\))$/i.test(base);
	const phraseCut =
		/,\s+(?:the|a|an|and|or|of|in|to|for|with|on|at|by|from)$/i.test(base);
	if (!hardCut && !phraseCut) return base;
	let clipped = hardCut ? base.replace(/\s+\S+$/, "") : base;
	while (DANGLING_END.test(clipped)) {
		const next = clipped.replace(DANGLING_END, "").trimEnd();
		if (!next || next === clipped) break;
		clipped = next;
	}
	return clipped ? `${clipped}…` : base;
}

/** The summary's first sentences, cut at a sentence or word boundary when still too long. */
function lede(text: string, sentences: number, max = 320) {
	const clean = text
		.replace(/\s+/g, " ")
		.trim()
		// A period before a lowercase word, as in "Example Rd. near", does not end a sentence.
		.split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)
		.slice(0, sentences)
		.join(" ");
	if (clean.length <= max) return clean;
	const cut = clean.slice(0, max);
	const sentence = cut.lastIndexOf(". ");
	return sentence > 80
		? cut.slice(0, sentence + 1)
		: `${cut.replace(/\s+\S*$/, "")}…`;
}

/** The stage as the source reported it; a change names both stages without calling it progress. */
function reportedStage(card: RadarCard) {
	const previous =
		card.previous_stage && card.previous_stage !== card.stage
			? ` (previously ${RADAR_STAGE_LABELS[card.previous_stage].toLowerCase()})`
			: "";
	const stage = RADAR_STAGE_LABELS[card.stage];
	const alabama = /^Alabama SHPDA\b/i.test(card.source_name);
	const source = alabama
		? "the Alabama health planning agency"
		: card.source_name;
	const attribution = alabama && card.stage === "filed" ? " with " : ", per ";
	return `${stage}${attribution}${source}${previous}.`;
}

function story(card: RadarCard, sentences: number) {
	const headline = radarHeadline(card.title);
	const proposal = /^Certificate of Need application AL\d{4}-\d+:/i.test(
		card.title,
	)
		? card.summary.search(/\bproposes to\b/i)
		: -1;
	const summary = lede(card.summary.slice(Math.max(0, proposal)), sentences);
	return {
		headline,
		kicker: `${corridorLabel(card.corridor)} · ${RADAR_CATEGORY_LABELS[card.category]}`,
		corridor: card.corridor,
		category: card.category,
		writeup: [summary !== headline && summary, reportedStage(card)]
			.filter(Boolean)
			.join(" "),
		why_it_matters: NEXT_TO_WATCH[card.stage],
		item_ids: [card.item_id],
	};
}

const count = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

/** A plain newspaper laid out from the week's ranked signals, for any week without an editorial edition. */
export function fallbackEdition(snapshot: RadarSnapshot): RadarEdition {
	const [lead, ...briefs] = snapshot.top;
	return {
		masthead: RADAR_EDITION_MASTHEAD,
		editors_note: `${count(snapshot.counts.stories, "story", "stories")} this week.`,
		lead_story: lead ? story(lead, 3) : null,
		briefs: briefs
			.slice(0, RADAR_EDITION_FRONT_BRIEFS)
			.map((card) => story(card, 1)),
		corridor_dispatches: snapshot.corridors.flatMap(
			({ corridor, label, items }) => {
				const headlines = items
					.map(({ title }) => radarHeadline(title))
					.filter(
						(title) =>
							!DANGLING_END.test(title.replace(/[.!?]$/, "")) &&
							!/(?:…|\.\.\.)$/.test(title),
					)
					.slice(0, 3);
				return headlines.length
					? [
							{
								corridor,
								headline: `Around ${label}`,
								writeup: headlines.join("\n"),
								item_ids: items.map(({ item_id }) => item_id),
							},
						]
					: [];
			},
		),
		rumor_mill: snapshot.rumor_watch.map((card) => ({
			headline: radarHeadline(card.title),
			corridor: card.corridor,
			writeup: [
				lede(card.summary, 1),
				`Unconfirmed talk via ${card.source_name}.`,
			]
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
