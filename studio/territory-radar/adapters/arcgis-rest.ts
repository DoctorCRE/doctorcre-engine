import { z } from "zod";
import {
	fetchRadarJson,
	type RadarHttp,
	type RadarSignal,
	readSource,
	type SourceFor,
	utcTimestamp,
} from "../http.ts";

export function arcgisPages({
	max_record_count,
	page_size,
	cap_records,
	total,
}: {
	max_record_count: number;
	page_size: number;
	cap_records: number;
	total: number;
}) {
	const size = Math.min(page_size, max_record_count);
	const end = Math.min(total, cap_records);
	const pages = [];
	for (let offset = 0; size > 0 && offset < end; offset += size) {
		pages.push({
			resultOffset: offset,
			resultRecordCount: Math.min(size, end - offset),
		});
	}
	return { pages, truncated: total > cap_records };
}

const layerSchema = z.object({
	maxRecordCount: z.int().positive(),
});

const countSchema = z.object({ count: z.int().nonnegative() });

const recordSchema = z.object({
	OBJECTID: z.int(),
	PROJECT_NAME: z.string().nullish(),
	CITY: z.string().nullish(),
	ZIP5: z.union([z.string(), z.number()]).nullish(),
	RECEIVED_DATE: z.union([z.string(), z.number()]).nullish(),
	PARCEL_ID: z.string().nullish(),
	CO_NO: z.union([z.string(), z.number()]).nullish(),
	PHY_ADDR1: z.string().nullish(),
	PHY_CITY: z.string().nullish(),
	PHY_ZIPCD: z.union([z.string(), z.number()]).nullish(),
});

const pageSchema = z.object({
	features: z.array(z.object({ attributes: recordSchema })),
});

type Feature = z.infer<typeof recordSchema>;
type ArcgisSource = SourceFor<"arcgis-rest">;

function filterAt(source: ArcgisSource, startedAt: string): string {
	const date = new Date(startedAt);
	if (source.id === "fdep-erp-nwd") {
		date.setUTCDate(date.getUTCDate() - 14);
		return (
			source.params.where +
			" AND RECEIVED_DATE >= DATE '" +
			date.toISOString().slice(0, 10) +
			"'"
		);
	}
	if (source.id === "floridagio-cadastral") {
		const year = new Intl.DateTimeFormat("en-US", {
			year: "numeric",
			timeZone: "America/Chicago",
		}).format(date);
		return `${source.params.where} AND SALE_YR1 = ${year}`;
	}
	return source.params.where;
}

function queryUrl(address: string, params: Record<string, string>): URL {
	const url = new URL(address);
	for (const [key, value] of Object.entries(params))
		url.searchParams.set(key, value);
	return url;
}

// Florida DOR county numbers in CO_NO differ from Census county FIPS.
const cadastralCountyFips = new Map([
	["13", "12005"],
	["27", "12033"],
	["47", "12073"],
	["56", "12091"],
	["67", "12113"],
	["76", "12131"],
]);

function signalFor(feature: Feature, source: ArcgisSource): RadarSignal {
	const sourceUrl = queryUrl(source.url, {
		f: "pjson",
		objectIds: String(feature.OBJECTID),
		outFields: source.params.out_fields.join(","),
		returnGeometry: "false",
	}).href;
	if (source.id === "floridagio-cadastral") {
		const address = feature.PHY_ADDR1?.trim();
		const parcel = feature.PARCEL_ID?.trim();
		const county = cadastralCountyFips.get(String(feature.CO_NO));
		const title = address
			? `Land sale at ${address}`
			: `Land sale, parcel ${parcel || feature.OBJECTID}`;
		return {
			external_id: String(feature.OBJECTID),
			title,
			source_url: sourceUrl,
			category: "land_sale",
			stage: "land_sold",
			...(county ? { county } : {}),
			...(address ? { location_text: address } : {}),
			...(feature.PHY_CITY ? { city: feature.PHY_CITY } : {}),
			...(feature.PHY_ZIPCD != null ? { zip: String(feature.PHY_ZIPCD) } : {}),
		};
	}
	const published =
		feature.RECEIVED_DATE == null
			? undefined
			: utcTimestamp(feature.RECEIVED_DATE);
	return {
		external_id: String(feature.OBJECTID),
		title:
			feature.PROJECT_NAME?.trim() ||
			`Environmental resource permit ${feature.OBJECTID}`,
		source_url: sourceUrl,
		...(feature.CITY ? { city: feature.CITY } : {}),
		...(feature.ZIP5 != null ? { zip: String(feature.ZIP5) } : {}),
		...(published ? { published_at: published } : {}),
	};
}

export function readArcgisSource(
	source: ArcgisSource,
	http: RadarHttp,
	startedAt = new Date().toISOString(),
) {
	return readSource(async () => {
		const layer = layerSchema.parse(
			await fetchRadarJson(
				queryUrl(source.params.layer_url, { f: "json" }),
				http,
				60_000,
			),
		);
		const where = filterAt(source, startedAt);
		const { count } = countSchema.parse(
			await fetchRadarJson(
				queryUrl(source.url, { f: "json", where, returnCountOnly: "true" }),
				http,
				60_000,
			),
		);
		const { pages, truncated } = arcgisPages({
			...source.params,
			max_record_count: layer.maxRecordCount,
			total: count,
		});
		const signals: RadarSignal[] = [];
		for (const page of pages) {
			const url = queryUrl(source.url, {
				f: "json",
				where,
				outFields: source.params.out_fields.join(","),
				returnGeometry: "false",
				orderByFields: "OBJECTID",
				resultOffset: String(page.resultOffset),
				resultRecordCount: String(page.resultRecordCount),
			});
			const { features } = pageSchema.parse(
				await fetchRadarJson(url, http, 60_000),
			);
			for (const { attributes } of features.slice(0, page.resultRecordCount)) {
				signals.push(signalFor(attributes, source));
			}
		}
		return {
			status: "ok",
			error_kind: truncated ? "truncated" : null,
			signals,
		};
	});
}
