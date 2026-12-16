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
const siteAction =
	/\b(?:groundbreaking|(?:broke|breaks?|breaking) ground|construction|site plan|rezon(?:e|ing)|building permit|certificate of need|CON)\b/i;
const relocation =
	/\b(?:relocat(?:e[sd]?|ing|ion) (?:(?!remote work\b|work from home\b|billing team\b)[\w'-]+ ){0,4}(?:practice|office|clinic|location|facility|building|campus|headquarters|site|center|hospital)|(?:practice|office|clinic|facility|building|campus|headquarters) relocation)\b/i;
const plannedSite =
	/\b(?:new|second|additional) (?:location|office|clinic|building|facility|campus|site|center|hospital)\b/i;
const physicalSite =
	/\b(?:open(?:s|ed|ing)?|expand(?:s|ed|ing)?|adds?|builds?) (?:of )?(?:(?:a|an|its|their|the|another|new|first|second|third|additional|larger|medical|dental|healthcare|outpatient|urgent care) )*(?:location|office|clinic|building|facility|campus|site|center|hospital)\b(?! (?:hours|schedule|staff(?:ing)?|providers?|doctors?|services?)\b)|\b(?:facility|office|clinic|building|campus|hospital) (?:expansion|opening)\b/i;
const realEstate =
	/\b(?:leas(?:e[sd]?|ing)|purchas(?:e[sd]?|ing)|acquir(?:e[sd]?|ing)|bought) (?:[\w,-]+ ){0,5}(?:space|property|building|facility|office)\b/i;
const serviceChange =
	/\b(?:(?:expand(?:s|ed|ing)?|adds?|extend(?:s|ed|ing)?) (?:\w+ ){0,4}(?:hours|schedule|staff(?:ing)?|providers?|doctors?|services?)|(?:evening|weekend|extended) hours|hires?)\b/i;

function localOpening(item: RadarIngestItem) {
	const text = `${item.title} ${item.summary}`.replace(/\s+/g, " ");
	if (
		item.confidence === "rumor" ||
		item.stage === "withdrawn" ||
		!(
			siteAction.test(text) ||
			relocation.test(text) ||
			physicalSite.test(text) ||
			realEstate.test(text) ||
			(plannedSite.test(text) && !serviceChange.test(text))
		) ||
		(item.category !== "medical" && !practice.test(text)) ||
		!/^https?:\/\//.test(item.source_url) ||
		!URL.canParse(item.source_url)
	)
		return false;
	const location = ` ${item.jurisdiction} ${item.location_text ?? ""} ${text} `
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
		!Object.keys(counties).some(
			(corridor) =>
				corridor !== item.corridor &&
				corridor.includes("-") &&
				location.includes(` ${corridor.replaceAll("-", " ")} `),
		) &&
		!corridorPlaces.some(
			({ corridor, place }) =>
				corridor !== item.corridor && location.includes(` ${place} `),
		)
	);
}

const generic = new Set(
	`the and of for at dr dental dentist dentistry clinic medical health healthcare care
	associates practice center partners group llc inc pa pc pllc bay gulf coast emerald
	optometry chiropractic podiatry veterinary pediatrics dermatology orthodontics cardiology
	ophthalmology radiology oncology therapy psychiatry psychology audiology pharmacy surgery
	urology neurology endodontics periodontics prosthodontics primary urgent family medicine
	internal physical behavioral oral`.split(/\s+/),
);

const words = (column: string) =>
	sql`trim(regexp_replace(lower(${sql.ref(column)}), '[^[:alnum:]]+', ' ', 'g'))`;

const practiceNames = sql`
	select c.name, null as city, null as county_fips
	union all select p.name, p.city, p.county_fips from party p where p.id = c.promoted_party_id
	union all select firm.name, firm.city, firm.county_fips from party_company pc join party firm on firm.id = pc.company_id
		where pc.person_id = c.promoted_party_id and pc.ended_on is null`;

// Keep the same title check when an item changes after the original link.
export const matchingPracticeNames = sql`
	select names.city, names.county_fips from (${practiceNames}) names
	where strpos(' ' || ${words("i.title")} || ' ', ' ' || ${words("names.name")} || ' ') > 0
		and (
			select count(distinct token) >= 2 and bool_or(token <> all(${[...generic]}::text[]))
			from unnest(string_to_array(${words("names.name")}, ' ')) token
			where length(token) >= 3 and token ~ '[[:alpha:]]'
				and token not in ('the', 'and', 'for', 'llc', 'inc', 'pllc', 'llp', 'ltd', 'corp')
		)
`;

type CandidateEntry = { id: string; name: string };

function tokens(value: string) {
	return value
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

function rarestToken(parts: string[], frequency: Map<string, number>) {
	let key: string | undefined;
	let fewest = Infinity;
	for (const part of parts) {
		const count = frequency.get(part);
		if (!count) return;
		if (
			count < fewest &&
			part.length >= 3 &&
			!generic.has(part) &&
			/\p{L}/u.test(part)
		) {
			key = part;
			fewest = count;
		}
	}
	return key;
}

async function candidateIndex(tx: Transaction<DB>, titles: string[][]) {
	const frequency = new Map<string, number>();
	for (const title of titles) {
		for (const token of new Set(title))
			frequency.set(token, (frequency.get(token) ?? 0) + 1);
	}
	const { rows } = await sql<CandidateEntry>`
		select c.id, names.name
		from candidate c cross join lateral (${practiceNames}) names
		where c.status in ('unreviewed', 'promoted')
			and not exists (select from active_do_not_contact h where h.party_id = c.promoted_party_id)
	`.execute(tx);

	const index = new Map<string, CandidateEntry[]>();
	for (const { id, name } of rows) {
		const parts = tokens(name);
		const key = rarestToken(parts, frequency);
		if (!key) continue;
		const entries = index.get(key) ?? [];
		entries.push({ id, name: ` ${parts.join(" ")} ` });
		index.set(key, entries);
	}
	return index;
}

export async function linkPracticeRadarSignals(
	tx: Transaction<DB>,
	savedItems: RadarIngestItem[],
) {
	const openings = savedItems.filter(localOpening);
	if (!openings.length) return;
	const titles = openings.map((item) => tokens(item.title));
	const index = await candidateIndex(tx, titles);
	const links = openings.flatMap(({ fingerprint, corridor }, n) => {
		const [fips, county] = counties[corridor];
		const title = titles[n] ?? [];
		const phrase = ` ${title.join(" ")} `;
		const ids = new Set<string>();
		for (const token of new Set(title)) {
			for (const entry of index.get(token) ?? []) {
				if (phrase.includes(entry.name)) ids.add(entry.id);
			}
		}
		return [...ids].map((candidate_id) => ({
			fingerprint,
			fips,
			county,
			candidate_id,
		}));
	});
	if (!links.length) return;
	await sql`
		with openings as materialized (
			select i.*, place.fips, place.county, place.candidate_id
			from jsonb_to_recordset(${JSON.stringify(links)}::jsonb) place(fingerprint text, fips text, county text, candidate_id uuid)
			join territory_radar_item i using (fingerprint)
			where ${activeRadar}
		)
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
		select c.id, 'territory-radar', 'practice_location_added', (i.detected_at at time zone 'America/Chicago')::date,
			i.title, i.source_url, jsonb_build_object('radar_item_id', i.id::text, 'fingerprint', i.fingerprint,
				'corridor', i.corridor, 'stage', i.stage)
		from openings i
		join candidate c on c.id = i.candidate_id
		left join party p on p.id = c.promoted_party_id
		cross join lateral (select candidate_field(c.source_row, array['market_id']) as market_id,
			lower(candidate_field(c.source_row, array['corridor'])) as corridor) geo
		cross join lateral (${matchingPracticeNames}) matched
		where c.status in ('unreviewed', 'promoted')
			and not exists (select from active_do_not_contact h where h.party_id = p.id)
			and coalesce(c.county, c.city, p.county_fips, p.city, matched.county_fips, matched.city,
				geo.market_id, geo.corridor) is not null
			and (geo.corridor is null or replace(geo.corridor, ' ', '-') = i.corridor)
			and (geo.market_id is null or lower(geo.market_id) = i.market_id::text)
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
