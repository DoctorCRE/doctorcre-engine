import { z } from "zod";
import type { RadarCorridor } from "../../../shared/territory-radar.ts";
import {
	fetchRadarJson,
	type RadarHttp,
	readSource,
	type SourceFor,
} from "../http.ts";

const corridors = new Map<string, RadarCorridor>([
	["Escambia", "pensacola"],
	["Santa Rosa", "santa-rosa"],
	["Okaloosa", "okaloosa"],
	["Walton", "south-walton"],
	["Bay", "bay"],
	["Leon", "tallahassee"],
]);

const rowsSchema = z.array(
	z.object({
		fullAppNo: z.string().min(1),
		appType: z.string(),
		county: z.string().nullish(),
		projectName: z.string().nullish(),
		receivedDate: z.iso.date().nullish(),
	}),
);

export function nwfwmdSignals({ rows }: { rows: z.infer<typeof rowsSchema> }) {
	return rows.flatMap((row) => {
		const corridor = corridors.get(row.county ?? "");
		if (
			!row.appType.startsWith("ERP") ||
			!corridor ||
			!row.projectName ||
			!row.receivedDate
		)
			return [];
		return [
			{
				external_id: row.fullAppNo,
				title: `${row.appType}: ${row.projectName}`,
				corridor,
				jurisdiction: `${row.county} County`,
				published_at: `${row.receivedDate}T00:00:00Z`,
			},
		];
	});
}

export function readNwfwmdSource(
	source: SourceFor<"nwfwmd-json">,
	http: RadarHttp,
) {
	return readSource(async () => ({
		status: "ok",
		error_kind: null,
		signals: nwfwmdSignals({
			rows: rowsSchema.parse(await fetchRadarJson(source.url, http)),
		}).map((signal) => ({ ...signal, source_url: source.url })),
	}));
}
