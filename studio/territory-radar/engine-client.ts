import { z } from "zod";
import {
	RADAR_CORRIDORS,
	RADAR_EDITION_VERSION,
	RADAR_RECEIPT_VERSION,
	RADAR_RECENT_VERSION,
	RADAR_STAGE_LABELS,
	type RadarEdition,
	type RadarIngestBatch,
	type RadarReceipt,
	type RadarRecent,
	radarEditionInputSchema,
	radarIngestBatchSchema,
	radarSourcesSchema,
} from "../../shared/territory-radar.ts";

const access = z.object({
	ENGINE_ORIGIN: z.url({ protocol: /^https$/ }),
	ENGINE_ACCESS_CLIENT_ID: z.string().min(1),
	ENGINE_ACCESS_CLIENT_SECRET: z.string().min(1),
});

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const recent = z.strictObject({
	schema_version: z.literal(RADAR_RECENT_VERSION),
	items: z.array(
		z.strictObject({
			fingerprint: hash,
			story_key: hash,
			corridor: z.enum(RADAR_CORRIDORS.map(({ corridor }) => corridor)),
			title: z.string(),
			stage: z.custom<RadarRecent["items"][number]["stage"]>(
				(value) =>
					typeof value === "string" && Object.hasOwn(RADAR_STAGE_LABELS, value),
			),
		}),
	),
}) satisfies z.ZodType<RadarRecent>;

const receipt = z.strictObject({
	schema_version: z.literal(RADAR_RECEIPT_VERSION),
	run_id: z.uuid(),
	items_new: z.int().nonnegative(),
	items_updated: z.int().nonnegative(),
	stage_changes: z.int().nonnegative(),
	replayed: z.boolean(),
}) satisfies z.ZodType<RadarReceipt>;

const editionReceipt = z.strictObject({
	week_of: z.iso.date(),
	dropped_item_ids: z.int().nonnegative(),
});

const RETRY_DELAYS = [300_000, 300_000, 300_000];

class HttpStatusError extends Error {
	readonly retryable: boolean;

	constructor(pathname: string, status: number) {
		super(`${pathname} returned ${status}`);
		this.retryable = status === 408 || status === 429 || status >= 500;
	}
}

async function retryRequest<T>(
	send: () => Promise<T>,
	sleep: (ms: number) => Promise<void>,
) {
	for (const delay of RETRY_DELAYS) {
		try {
			return await send();
		} catch (error) {
			if (error instanceof HttpStatusError && !error.retryable) throw error;
			await sleep(delay);
		}
	}
	return send();
}

export function territoryRadarClient(
	env: Record<string, string | undefined>,
	fetcher: typeof fetch,
	sleep: (ms: number) => Promise<void>,
) {
	const config = access.parse(env);
	const headers = {
		"CF-Access-Client-Id": config.ENGINE_ACCESS_CLIENT_ID,
		"CF-Access-Client-Secret": config.ENGINE_ACCESS_CLIENT_SECRET,
		"Engine-Job": "territory_radar",
	};

	async function request<T>(
		endpoint: "sources" | "recent" | "ingest" | "edition",
		schema: z.ZodType<T>,
		body?: string,
	) {
		const url = new URL(
			`/jobs/territory-radar/${endpoint}`,
			config.ENGINE_ORIGIN,
		);
		const init: RequestInit =
			body === undefined
				? { headers, redirect: "manual" }
				: {
						method: "POST",
						body,
						headers: { ...headers, "Content-Type": "application/json" },
						redirect: "manual",
					};
		async function send() {
			const response = await fetcher(url, init);
			if (response.ok) return response.text();
			await response.body?.cancel();
			throw new HttpStatusError(url.pathname, response.status);
		}
		const payload = await retryRequest(send, sleep);
		return schema.parse(JSON.parse(payload));
	}

	return {
		sources: () => request("sources", radarSourcesSchema),
		recent: () => request("recent", recent),
		ingest: (batch: RadarIngestBatch) =>
			request(
				"ingest",
				receipt,
				JSON.stringify(radarIngestBatchSchema.parse(batch)),
			),
		editionInput: () => request("edition", radarEditionInputSchema),
		publishEdition: (week_of: string, edition: RadarEdition) =>
			request(
				"edition",
				editionReceipt,
				JSON.stringify({
					schema_version: RADAR_EDITION_VERSION,
					week_of,
					edition,
				}),
			),
	};
}
