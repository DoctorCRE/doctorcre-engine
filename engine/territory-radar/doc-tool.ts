import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	RADAR_CATEGORY_LABELS,
	RADAR_CORRIDORS,
	type RadarItem,
} from "../../shared/territory-radar.ts";
import type { DB } from "../next-database.d.ts";
import { activeRadar } from "./noise.ts";

const stopwords = new Set(
	"what whats is are the a an any new coming to in on at of for near around about there anything developments development projects project going up county city me show tell happening planned plans".split(
		" ",
	),
);
const streetForms = [
	["rd", "road"],
	["st", "street"],
	["ave", "avenue"],
	["hwy", "highway"],
	["blvd", "boulevard"],
	["dr", "drive"],
	["pkwy", "parkway"],
	["ln", "lane"],
];

export function radarSearchTerms({ query }: { query: string }): string[][] {
	const words =
		query
			.toLowerCase()
			.replace(/['’]/gu, "")
			.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
	return words
		.filter((word) => !stopwords.has(word))
		.map((word) => streetForms.find((forms) => forms.includes(word)) ?? [word]);
}

/** One predicate per term, against item alias `i`, with apostrophes dropped on both sides. */
export function radarSearchFilters(query: string) {
	return radarSearchTerms({ query }).map((forms) => {
		const patterns = forms.map((form) => `%${form}%`);
		return sql`translate(
			concat_ws(' ', i.title, i.summary, i.location_text, i.jurisdiction, i.source_name), '''’', ''
		) ilike any(${patterns}::text[])`;
	});
}

export const radarSearchInput = z.strictObject({
	query: z.string(),
	corridor: z.enum(RADAR_CORRIDORS.map(({ corridor }) => corridor)).optional(),
	category: z.enum(Object.keys(RADAR_CATEGORY_LABELS)).optional(),
	since_days: z.int().min(1).max(365).default(90),
	limit: z.int().min(1).max(20).default(10),
});

export async function searchTerritoryRadar(
	db: Transaction<DB>,
	partnerId: string,
	input: z.infer<typeof radarSearchInput>,
): Promise<RadarItem[]> {
	const { query, corridor, category, since_days, limit } = input;
	const { rows } = await sql<RadarItem>`
		select i.id, i.story_key, i.source_id, i.source_name, i.source_url, i.corridor,
			i.market_id, i.jurisdiction, i.category, i.stage, i.previous_stage,
			i.stage_changed_at, i.confidence, i.signal_tier, i.relevance, i.title,
			i.summary, i.location_text, i.published_at, i.detected_at, s.state as my_state
		from next.territory_radar_item i
		left join next.territory_radar_partner_state s on s.item_id = i.id and s.user_id = ${partnerId}
		where ${activeRadar} and s.state is distinct from 'dismissed'
			and i.detected_at >= now() - make_interval(days => ${since_days})
			${corridor ? sql`and i.corridor = ${corridor}` : sql``}
			${category ? sql`and i.category = ${category}` : sql``}
			${sql.join(
				radarSearchFilters(query).map((filter) => sql`and ${filter}`),
				sql` `,
			)}
		order by i.detected_at desc, i.id desc
		limit ${limit}
	`.execute(db);
	return rows.map((item) => ({
		...item,
		detected_at: new Date(item.detected_at).toISOString(),
		published_at:
			item.published_at && new Date(item.published_at).toISOString(),
		stage_changed_at:
			item.stage_changed_at && new Date(item.stage_changed_at).toISOString(),
	}));
}
