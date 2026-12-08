import { z } from "zod";
import {
	fetchRadarJson,
	type RadarHttp,
	readSource,
	type SourceFor,
	utcTimestamp,
} from "../http.ts";

const fileSchema = z.object({
	fileId: z.int(),
	type: z.string(),
	streamUrl: z.url({ protocol: /^https?$/ }).nullish(),
});

const eventsSchema = z.array(
	z.object({
		id: z.int(),
		categoryId: z.int().nullish(),
		eventName: z.string(),
		startDateTime: z.iso.datetime({ offset: true, local: true }),
		publishedFiles: z.array(fileSchema).nullish(),
	}),
);
type CivicEvent = z.infer<typeof eventsSchema>[number];

export function civicClerkSignals({
	tenant,
	category_ids,
	events,
}: {
	tenant: string;
	category_ids: number[];
	events: CivicEvent[];
}) {
	const categories = new Set(category_ids);
	return events.flatMap((event) => {
		if (event.categoryId == null || !categories.has(event.categoryId))
			return [];
		const files = event.publishedFiles ?? [];
		const eligible = files.filter((file) => file.streamUrl);
		const selected =
			eligible.find((file) => file.type === "Agenda Packet") ??
			eligible.find((file) => file.type === "Agenda");
		if (!selected?.streamUrl) return [];
		const start = event.startDateTime;
		const published = utcTimestamp(
			/(?:Z|[+-]\d\d:\d\d)$/.test(start) ? start : `${start}Z`,
		);
		if (!published) return [];
		return [
			{
				external_id: `${event.id}:${selected.fileId}`,
				title: `${event.eventName} agenda, ${start.slice(0, 10)}`,
				published_at: published,
				source_url: selected.streamUrl,
				pdf: true as const,
				tenant,
			},
		];
	});
}

export function readCivicClerkSource(
	source: SourceFor<"civicclerk">,
	http: RadarHttp,
	startedAt: string,
) {
	return readSource(async () => {
		const day = 86_400_000;
		const start = Date.parse(startedAt);
		const from = new Date(start - 7 * day).toISOString();
		const until = new Date(start + 45 * day).toISOString();
		const pageSize = 100;
		const url = new URL(source.url);
		url.searchParams.set(
			"$filter",
			`startDateTime ge ${from} and startDateTime le ${until}`,
		);
		url.searchParams.set("$orderby", "startDateTime asc");
		url.searchParams.set("$top", String(pageSize));

		const events: CivicEvent[] = [];
		for (let offset = 0; ; offset += pageSize) {
			url.searchParams.set("$skip", String(offset));
			const page = await fetchRadarJson(url, http);
			const rows = eventsSchema.parse(
				Array.isArray(page)
					? page
					: z.object({ value: z.unknown() }).parse(page).value,
			);
			events.push(...rows);
			if (rows.length < pageSize) break;
		}
		return {
			status: "ok",
			error_kind: null,
			signals: civicClerkSignals({ ...source.params, events }),
		};
	});
}
