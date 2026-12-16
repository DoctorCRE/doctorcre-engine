import {
	RADAR_CORRIDORS,
	type RadarCorridor,
	type RadarSource,
	type RadarSources,
} from "../../shared/territory-radar.ts";
import type { RadarSignal } from "./http.ts";

const counties: readonly [string, string, ...RadarCorridor[]][] = [
	["12033", "escambia", "pensacola"],
	["12113", "santa rosa", "santa-rosa"],
	["12091", "okaloosa", "okaloosa"],
	["12131", "walton", "south-walton"],
	["12005", "bay", "bay"],
	["01003", "baldwin", "eastern-shore", "south-baldwin"],
	["01097", "mobile", "mobile"],
	["12073", "leon", "tallahassee"],
	["01069", "houston", "dothan"],
];

// 2020 Census ZIP tabulation areas entirely within one of the six Florida counties.
const floridaCountiesByZip: readonly [string, string][] = [
	["12005", "32401 32403 32404 32405 32407 32408 32409 32410 32444"],
	[
		"12033",
		"32501 32502 32503 32504 32505 32506 32507 32508 32509 32511 32512 32514 32526 32533 32534 32535 32568 32577",
	],
	[
		"12073",
		"32301 32303 32304 32305 32306 32307 32308 32309 32310 32311 32312 32313 32317 32399",
	],
	["12091", "32536 32541 32542 32544 32547 32548 32569 32579 32580"],
	["12113", "32530 32563 32565 32566 32570 32571 32583"],
	["12131", "32433 32435 32439 32459 32461 32550"],
];
const floridaZipFips = new Map(
	floridaCountiesByZip.flatMap(([fips, zips]) =>
		zips.split(" ").map((zip) => [zip, fips] as const),
	),
);

function normalize(text = "") {
	return text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

const corridorCities = new Map(
	RADAR_CORRIDORS.flatMap(({ corridor, label }) =>
		label
			.split(" · ")
			.filter((part) => !["Escambia", "Leon", "Houston County"].includes(part))
			.map((part) => [normalize(part), corridor] as const),
	),
);

function countyCorridors(fips: string) {
	const [, , ...corridors] = counties.find(([id]) => id === fips) ?? [];
	return corridors;
}

function matchPlace(names: Iterable<string>, city: string, text: string) {
	let longest = "";
	for (const name of names) {
		const place = normalize(name);
		if (
			place &&
			(city ? city === place : text.includes(` ${place} `)) &&
			place.length > longest.length
		) {
			longest = place;
		}
	}
	return longest;
}

function matchCounty(
	signal: Pick<RadarSignal, "county" | "jurisdiction">,
	text: string,
	zip: string | null,
) {
	const county = normalize(signal.county ?? signal.jurisdiction).replace(
		/ county$/,
		"",
	);
	return (
		counties.find(
			([fips, name]) =>
				county === fips ||
				county === name ||
				(!county && text.includes(` ${name} county `)),
		)?.[0] ??
		floridaZipFips.get(zip ?? "") ??
		county
	);
}

function countyForCorridor(corridor: RadarCorridor) {
	const [first, second] = counties.filter(
		([fips, , ...corridors]) =>
			/^[0-9]{5}$/.test(fips) && corridors.includes(corridor),
	);
	return second ? null : (first?.[0] ?? null);
}

function marketCities(market: RadarSources["markets"][number] | undefined) {
	return [
		...new Set(
			market?.cities.flatMap((name) => {
				const corridor = corridorCities.get(normalize(name));
				return corridor ? [corridor] : [];
			}),
		),
	];
}

function inferCorridors(
	city: string,
	text: string,
	county: string,
	cityMarket: RadarSources["markets"][number] | undefined,
) {
	const directCity = corridorCities.get(
		matchPlace(corridorCities.keys(), city, text),
	);
	if (directCity) return [directCity];
	const cities = marketCities(cityMarket);
	if (cities.length === 1) return cities;
	const directCounty = countyCorridors(county);
	if (directCounty.length) return directCounty;
	return [...new Set(cityMarket?.county_fips.flatMap(countyCorridors))];
}

export function placeSignal({
	source,
	signal,
	markets,
}: {
	source: Pick<RadarSource, "corridors">;
	signal: Partial<
		Pick<
			RadarSignal,
			| "city"
			| "county"
			| "corridor"
			| "jurisdiction"
			| "location_text"
			| "summary"
			| "title"
			| "zip"
		>
	>;
	markets: RadarSources["markets"];
}) {
	const text = ` ${normalize(`${signal.title ?? ""} ${signal.summary ?? ""} ${signal.location_text ?? ""}`)} `;
	const city = normalize(signal.city);
	const zip =
		/^(\d{5})(?:-\d{4})?$/.exec(signal.zip?.trim() ?? "")?.[1] ?? null;
	const county = matchCounty(signal, text, zip);
	const [cityMatch] = markets
		.map((market) => ({ market, city: matchPlace(market.cities, city, text) }))
		.filter((match) => match.city)
		.sort((a, b) => b.city.length - a.city.length);
	const allowed = new Set(source.corridors);
	const candidates = inferCorridors(
		city,
		text,
		county,
		cityMatch?.market,
	).filter((corridor) => allowed.has(corridor));
	const corridor =
		source.corridors.length === 1
			? source.corridors[0]
			: signal.corridor && allowed.has(signal.corridor)
				? signal.corridor
				: candidates.length === 1
					? candidates[0]
					: undefined;
	if (!corridor) return null;
	const countyMarkets = markets.filter((market) =>
		market.county_fips.includes(county),
	);
	const market =
		cityMatch?.market ??
		(countyMarkets.length === 1 ? countyMarkets[0] : undefined);
	return {
		corridor,
		market_id: market?.id ?? null,
		county_fips: /^[0-9]{5}$/.test(county)
			? county
			: countyForCorridor(corridor),
		zip,
	};
}
