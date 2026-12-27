import { z } from "zod";
import {
	type FailureKind,
	failureKindOf,
	fetchRadarJson,
	type RadarHttp,
	type RadarSignal,
	readSource,
	type SourceFor,
	SourceShapeError,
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
	DOR_UC: z.union([z.string(), z.number()]).nullish(),
	CO_NO: z.union([z.string(), z.number()]).nullish(),
	PHY_ADDR1: z.string().nullish(),
	PHY_CITY: z.string().nullish(),
	PHY_ZIPCD: z.union([z.string(), z.number()]).nullish(),
});

const pageSchema = z.object({
	features: z.array(z.object({ attributes: recordSchema })),
});

const arcgisErrorSchema = z.object({
	error: z.object({ code: z.number(), message: z.string() }),
});

class ArcgisRequestError extends Error {
	readonly kind: "timeout" | "http_error";

	constructor(code: number, message: string) {
		super(`ArcGIS error ${code}`);
		this.kind =
			code === 504 || /timed?\s*out/i.test(message) ? "timeout" : "http_error";
	}
}

type Feature = z.infer<typeof recordSchema>;
type ArcgisSource = SourceFor<"arcgis-rest">;

function filterAt(source: ArcgisSource, startedAt: string): string {
	const date = new Date(startedAt);
	const where = source.params.where;
	if (source.id !== "fdep-erp-nwd") return where;
	date.setUTCDate(date.getUTCDate() - 14);
	const district = where.replace(
		/\s+AND\s+RECEIVED_DATE\s*>=\s*(?:CURRENT_TIMESTAMP\s*-\s*INTERVAL\s*'14'\s*DAY|DATE\s*'[^']+')/gi,
		"",
	);
	return /\bRECEIVED_DATE\b/i.test(district)
		? district
		: `${district} AND RECEIVED_DATE >= DATE '${date.toISOString().slice(0, 10)}'`;
}

function queryUrl(address: string, params: Record<string, string>): URL {
	const url = new URL(address);
	url.pathname = url.pathname.replace(/(?:\/query)?\/?$/i, "/query");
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

function signalFor(
	feature: Feature,
	source: ArcgisSource,
): RadarSignal | undefined {
	const sourceUrl = queryUrl(source.url, {
		f: "pjson",
		objectIds: String(feature.OBJECTID),
		outFields: source.params.out_fields.join(","),
		returnGeometry: "false",
	}).href;
	if (source.id === "floridagio-cadastral") {
		const raw = feature.PHY_ADDR1?.trim();
		if (!raw || !/^\d{1,6}\s+(?:\p{L}|\d+(?:st|nd|rd|th)\b)/iu.test(raw))
			return;
		const address = raw
			.toLowerCase()
			.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
		const parcel = feature.PARCEL_ID?.trim();
		const county = cadastralCountyFips.get(String(feature.CO_NO));
		return {
			external_id: String(feature.OBJECTID),
			title: `Land sale at ${address}`,
			source_url: sourceUrl,
			category: "land_sale",
			stage: "land_sold",
			...(county ? { county } : {}),
			...(parcel ? { parcel_id: parcel } : {}),
			location_text: address,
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

async function readPage(
	source: ArcgisSource,
	http: RadarHttp,
	where: string,
	offset: number,
	size: number,
) {
	const url = queryUrl(source.url, {
		f: "json",
		where,
		outFields: source.params.out_fields.join(","),
		returnGeometry: "false",
		orderByFields: "OBJECTID",
		resultOffset: String(offset),
		resultRecordCount: String(size),
	});
	const cadastral = source.id === "floridagio-cadastral";
	const body = await fetchRadarJson(url, http, cadastral ? 30_000 : 60_000);
	if (cadastral) {
		const result = arcgisErrorSchema.safeParse(body);
		if (result.success) {
			const { code, message } = result.data.error;
			throw new ArcgisRequestError(code, message);
		}
	}
	const { features } = pageSchema.parse(body);
	return features.map(({ attributes }) => attributes);
}

function configuredNumbers(where: string, field: "CO_NO" | "DOR_UC") {
	const match = new RegExp(
		`\\b${field}\\s*(?:IN\\s*\\(([^)]+)\\)|=\\s*'?(\\d+)'?)`,
		"i",
	).exec(where);
	const values = match?.[1] ?? match?.[2];
	if (!values) throw new SourceShapeError();
	return new Set(
		values.split(",").map((value) => Number(value.trim().replaceAll("'", ""))),
	);
}

function cadastralFailureKind(error: unknown): FailureKind | null {
	if (error instanceof ArcgisRequestError) return error.kind;
	return failureKindOf(error);
}

async function cadastralSales(
	source: ArcgisSource,
	http: RadarHttp,
	startedAt: string,
	size: number,
) {
	const { where, cap_records } = source.params;
	const counties = configuredNumbers(where, "CO_NO");
	const uses = configuredNumbers(where, "DOR_UC");
	const year = new Intl.DateTimeFormat("en-US", {
		year: "numeric",
		timeZone: "America/Chicago",
	}).format(new Date(startedAt));
	const signals: RadarSignal[] = [];
	const pagesPerCounty = 2;
	let truncated = false;
	let lastFailure: FailureKind | null = null;
	scan: for (const county of counties) {
		const filter = `CO_NO = ${county} AND SALE_YR1 = ${year}`;
		try {
			for (let page = 0; page < pagesPerCounty; page++) {
				const rows = await readPage(source, http, filter, page * size, size);
				const sales = rows
					.filter((row) => uses.has(Number(row.DOR_UC)))
					.map((row) => signalFor(row, source))
					.filter((signal) => signal !== undefined);
				signals.push(...sales.slice(0, cap_records - signals.length));
				if (signals.length === cap_records) {
					truncated = true;
					break scan;
				}
				if (rows.length < size) break;
				if (page + 1 === pagesPerCounty) truncated = true;
			}
		} catch (error) {
			const kind = cadastralFailureKind(error);
			if (kind === null) throw error;
			console.warn("territory-radar: cadastral county skipped", county, kind);
			lastFailure = kind;
		}
	}
	if (lastFailure !== null) {
		return { status: "failed" as const, error_kind: lastFailure, signals };
	}
	return {
		status: "ok" as const,
		error_kind: truncated ? ("truncated" as const) : null,
		signals,
	};
}

export function readArcgisSource(
	source: ArcgisSource,
	http: RadarHttp,
	startedAt = new Date().toISOString(),
) {
	return readSource(async () => {
		const metadata = new URL(source.params.layer_url);
		metadata.searchParams.set("f", "json");
		metadata.pathname = metadata.pathname.replace(/\/query\/?$/i, "");
		const layer = layerSchema.parse(
			await fetchRadarJson(metadata, http, 60_000),
		);
		if (source.id === "floridagio-cadastral") {
			const size = Math.min(source.params.page_size, layer.maxRecordCount);
			return cadastralSales(source, http, startedAt, size);
		}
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
			const rows = await readPage(
				source,
				http,
				where,
				page.resultOffset,
				page.resultRecordCount,
			);
			for (const row of rows.slice(0, page.resultRecordCount)) {
				const signal = signalFor(row, source);
				if (signal) signals.push(signal);
			}
		}
		return {
			status: "ok",
			error_kind: truncated ? "truncated" : null,
			signals,
		};
	});
}
