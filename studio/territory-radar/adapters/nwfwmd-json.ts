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
		appType: z.string().nullish(),
		ruleTpAlias: z.string().nullish(),
		cntyNm: z.string().nullish(),
		projNm: z.string().nullish(),
		recvDt: z.string().nullish(),
		county: z.string().nullish(),
		projectName: z.string().nullish(),
		receivedDate: z.iso.date().nullish(),
	}),
);

export function nwfwmdSignals({ rows }: { rows: z.infer<typeof rowsSchema> }) {
	return rows.flatMap((row) => {
		const county = (row.cntyNm ?? row.county)?.trim().replace(/ county$/i, "");
		const district = [...corridors].find(
			([name]) => name.toLowerCase() === county?.toLowerCase(),
		);
		const type = (row.ruleTpAlias ?? row.appType)?.trim();
		const project = (row.projNm ?? row.projectName)?.trim();
		const date = z.iso
			.date()
			.safeParse((row.recvDt ?? row.receivedDate)?.split(" ")[0]);
		if (!type?.startsWith("ERP") || !district || !project || !date.success)
			return [];
		const [name, corridor] = district;
		return [
			{
				external_id: row.fullAppNo,
				title: `${type}: ${project}`,
				corridor,
				jurisdiction: `${name} County`,
				published_at: `${date.data}T00:00:00Z`,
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
