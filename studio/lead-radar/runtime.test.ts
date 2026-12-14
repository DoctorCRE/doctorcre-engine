import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type LeadRadarIngest,
	leadRadarIngestSchema,
} from "../../shared/lead-management.ts";
import { runCostarImport, runDailyOutreach } from "./runtime.ts";

test("Studio posts at most 250 captures per request and retries the same batch", async () => {
	const posted = await importCaptures(501, true);
	assert.deepEqual(
		posted.map(({ items }) => items.length),
		[250, 250, 250, 1],
	);
	assert.deepEqual(posted[0], posted[1]);
	const batches = posted.slice(1);
	assert.equal(new Set(batches.map(({ run_key }) => run_key)).size, 3);
	assert.deepEqual(
		batches.flatMap(({ items }) => items.map(({ name }) => name)),
		Array.from({ length: 501 }, (_, index) => `Example Clinic ${index}`),
	);
	assert.deepEqual(
		batches.map(({ started_at, finished_at }) => [started_at, finished_at]),
		[1, 2, 3].map((offset) => [
			new Date(start).toISOString(),
			new Date(start + offset * 1000).toISOString(),
		]),
	);
});

test("Studio posts one empty batch when the source has no captures", async () => {
	const [batch, ...extra] = await importCaptures(0);
	assert.deepEqual(batch?.items, []);
	assert.deepEqual(extra, []);
});

test("the daily run drafts each partner's outreach batch and logs only counts", async () => {
	const requests: {
		url: string;
		job: string | null;
		partner: string | null;
	}[] = [];
	const batches = await runDailyOutreach({
		env: {
			ENGINE_ORIGIN: "https://engine.example.test",
			ENGINE_ACCESS_CLIENT_ID: "example",
			ENGINE_ACCESS_CLIENT_SECRET: "example",
			LEAD_OUTREACH_PARTNERS: "joe, dell",
		},
		sleep: async () => {},
		fetcher: async (url, init) => {
			const headers = new Headers(init?.headers);
			requests.push({
				url: String(url),
				job: headers.get("Engine-Job"),
				partner: headers.get("Engine-For-User"),
			});
			assert.equal(init?.method, "POST");
			return Response.json({
				schema_version: "lead-daily-outreach.v1",
				date: "2026-12-15",
				state: requests.length === 1 ? "ready" : "paused",
				preview_fingerprint: null,
				approved: 0,
				drafts: [],
			});
		},
	});
	assert.deepEqual(
		requests,
		["joe", "dell"].map((partner) => ({
			url: "https://engine.example.test/jobs/lead-outreach/daily-batch",
			job: "lead_outreach",
			partner,
		})),
	);
	assert.deepEqual(batches, [
		{ partner: "joe", state: "ready", drafts: 0 },
		{ partner: "dell", state: "paused", drafts: 0 },
	]);
});

const start = Date.parse("2026-12-14T10:00:00Z");

async function importCaptures(count: number, retry = false) {
	const posted: LeadRadarIngest[] = [];
	let time = start;
	await runCostarImport({
		csv: [
			"Tenant Name,Address,City,State,Zip,Lease Expiration",
			...Array.from(
				{ length: count },
				(_, index) =>
					`Example Clinic ${index},${index + 1} Example Way,Pensacola,FL,32501,08/2027`,
			),
		].join("\n"),
		env: {
			ENGINE_ORIGIN: "https://engine.example.test",
			ENGINE_ACCESS_CLIENT_ID: "example",
			ENGINE_ACCESS_CLIENT_SECRET: "example",
		},
		now: () => {
			const current = time;
			time += 1000;
			return current;
		},
		sleep: async () => {},
		fetcher: async (url, init) => {
			assert.equal(
				String(url),
				"https://engine.example.test/jobs/lead-radar/ingest",
			);
			assert.equal(init?.method, "POST");
			posted.push(leadRadarIngestSchema.parse(JSON.parse(String(init.body))));
			return retry && posted.length === 1
				? new Response(null, { status: 503 })
				: Response.json({ items_new: posted.at(-1)?.items.length });
		},
	});
	return posted;
}
