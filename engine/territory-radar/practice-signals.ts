import { sql, type Transaction } from "kysely";
import type {
	RadarCorridor,
	RadarIngestItem,
} from "../../shared/territory-radar.ts";
import type { DB } from "../next-database.d.ts";
import { corridorPlaces } from "./matches.ts";
import { activeRadar } from "./noise.ts";

const counties = {
	pensacola: ["12033", "escambia"],
	"santa-rosa": ["12113", "santa rosa"],
	okaloosa: ["12091", "okaloosa"],
	"south-walton": ["12131", "walton"],
	bay: ["12005", "bay"],
	"eastern-shore": ["01003", "baldwin"],
	"south-baldwin": ["01003", "baldwin"],
	mobile: ["01097", "mobile"],
	tallahassee: ["12073", "leon"],
	dothan: ["01069", "houston"],
} satisfies Record<RadarCorridor, [string, string]>;

const practice =
	/\b(?:medical|clinics?|dental|dentistry|health ?care|practice|urgent care|orthodontics|optometry|pediatrics|therapy|veterinary)\b/i;
const opening =
	/\b(?:open(?:s|ed|ing)?(?! (?:registration|enrollment|house|to the public for))|expands?|expanding|expansion|relocat(?:e[sd]?|ing|ion)|adds? (?:an? |a second |another |a new )?location|new (?:clinic|office|practice|location)|coming to|breaks? ground|groundbreaking)\b/i;

function localOpening(item: RadarIngestItem) {
	const text = `${item.title} ${item.summary}`;
	if (
		item.confidence === "rumor" ||
		item.stage === "withdrawn" ||
		!opening.test(text) ||
		(item.category !== "medical" && !practice.test(text)) ||
		!/^https?:\/\//.test(item.source_url) ||
		!URL.canParse(item.source_url)
	)
		return false;
	const location =
		` ${item.jurisdiction} ${item.location_text ?? ""} ${item.title} `
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, " ");
	const [fips] = counties[item.corridor];
	return (
		!Object.values(counties).some(
			([id, name]) =>
				id !== fips &&
				(location.includes(` ${name} county `) ||
					[item.jurisdiction, item.location_text].some(
						(value) => value?.trim().toLowerCase() === name,
					)),
		) &&
		!corridorPlaces.some(
			({ corridor, place }) =>
				corridor !== item.corridor && location.includes(` ${place} `),
		)
	);
}

const generic =
	`the and of for at dr dental dentist dentistry clinic medical health healthcare care associates practice center partners group llc inc pa pc pllc bay gulf coast emerald`.split(
		" ",
	);

const words = (column: string) =>
	sql`trim(regexp_replace(lower(${sql.ref(column)}), '[^[:alnum:]]+', ' ', 'g'))`;

// Keep the same title check when an item changes after the original link.
export const matchingPracticeNames = sql`
	select names.city, names.county_fips from (
		select c.name, null as city, null as county_fips
		union all select p.name, p.city, p.county_fips from party p where p.id = c.promoted_party_id
		union all select firm.name, firm.city, firm.county_fips from party_company pc join party firm on firm.id = pc.company_id
			where pc.person_id = c.promoted_party_id and pc.ended_on is null
	) names
	where strpos(' ' || ${words("i.title")} || ' ', ' ' || ${words("names.name")} || ' ') > 0
		and exists (
			select from unnest(string_to_array(${words("names.name")}, ' ')) token
			where length(token) >= 3 and token <> all(${generic}::text[]) and token ~ '[[:alpha:]]'
			having count(distinct token) >= 2 or max(length(token)) >= 6
		)
`;

export async function linkPracticeRadarSignals(
	tx: Transaction<DB>,
	savedItems: RadarIngestItem[],
) {
	const openings = savedItems.filter(localOpening).map((item) => {
		const [fips, county] = counties[item.corridor];
		return { fingerprint: item.fingerprint, fips, county };
	});
	if (!openings.length) return;
	await sql`
		with openings as materialized (
			select i.*, place.fips, place.county
			from jsonb_to_recordset(${JSON.stringify(openings)}::jsonb) place(fingerprint text, fips text, county text)
			join territory_radar_item i using (fingerprint)
			where ${activeRadar}
		)
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
		select c.id, 'territory-radar', 'practice_location_added', (i.detected_at at time zone 'America/Chicago')::date,
			i.title, i.source_url, jsonb_build_object('radar_item_id', i.id::text, 'fingerprint', i.fingerprint,
				'corridor', i.corridor, 'stage', i.stage)
		from candidate c
		left join party p on p.id = c.promoted_party_id
		cross join openings i
		cross join lateral (${matchingPracticeNames}) matched
		where c.status in ('unreviewed', 'promoted')
			and not exists (select from active_do_not_contact h where h.party_id = p.id)
			and (c.state is null or c.state = case left(i.fips,2) when '12' then 'FL' else 'AL' end)
			and (c.county is null or lower(c.county) in (i.county, i.fips))
			and (p.county_fips is null or p.county_fips = i.fips)
			and (matched.county_fips is null or matched.county_fips = i.fips)
			and (i.market_id is null or not exists (select from market_county where market_id = i.market_id)
				or exists (select from market_county where market_id = i.market_id and county_fips = i.fips))
			and not exists (
				select from unnest(array[c.city, p.city, matched.city]) city_name
				where city_name is not null and not case
					when i.market_id is not null and exists (select from market_city where lower(city) = lower(city_name))
						then exists (select from market_city where market_id = i.market_id and lower(city) = lower(city_name))
					else exists (
						select from jsonb_to_recordset(${JSON.stringify(corridorPlaces)}::jsonb) place(corridor text, place text)
						where place.place = lower(city_name) and place.corridor = i.corridor
					) or exists (
						select from market_city mc join market_county county using (market_id)
						where lower(mc.city) = lower(city_name) and county.county_fips = i.fips
					)
				end
			)
		on conflict do nothing
	`.execute(tx);
}
