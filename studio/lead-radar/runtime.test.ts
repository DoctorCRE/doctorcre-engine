import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type LeadRadarIngest,
	leadRadarEnrichSchema,
	leadRadarIngestSchema,
} from "../../shared/lead-management.ts";
import { leadRadarClient } from "./engine-client.ts";
import { runEnrichContacts } from "./enrich-contact.ts";
import {
	runCostarImport,
	runDaily,
	runDailyOutreach,
	runNppesWeekly,
	runWeekly,
} from "./runtime.ts";

const engineEnv = {
	ENGINE_ORIGIN: "https://engine.example.test",
	ENGINE_ACCESS_CLIENT_ID: "example",
	ENGINE_ACCESS_CLIENT_SECRET: "example",
};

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

test("a throwing NPPES collector reports failure through the Lead Radar job", async () => {
	const reports: Record<string, unknown>[] = [];
	await assert.rejects(
		runNppesWeekly({
			env: engineEnv,
			now: () => start,
			sleep: async () => {},
			fetcher: async (url, init) => {
				if (new URL(String(url)).hostname === "download.cms.gov")
					throw Error("Synthetic exception detail");
				assert.equal(
					String(url),
					"https://engine.example.test/jobs/lead-radar/ingest",
				);
				assert.equal(init?.method, "POST");
				assert.equal(new Headers(init.headers).get("Engine-Job"), "lead_radar");
				reports.push(JSON.parse(String(init.body)));
				return Response.json({});
			},
		}),
		/Synthetic exception detail/,
	);
	assert.equal(reports.length, 1);
	assert.ok(reports[0]);
	const { run_key, ...report } = reports[0];
	assert.ok(typeof run_key === "string");
	assert.match(run_key, /^[a-f0-9-]{36}$/);
	assert.deepEqual(report, {
		schema_version: "lead-radar-ingest.v1",
		source_id: "nppes-weekly",
		started_at: new Date(start).toISOString(),
		finished_at: new Date(start).toISOString(),
		status: "failed",
		items: [],
	});
});

test("the weekly run still collects and reports other sources when a failure report is refused", async () => {
	const collected: string[] = [];
	const reported: string[] = [];
	await assert.rejects(
		runWeekly({
			env: engineEnv,
			now: () => start,
			sleep: async () => {},
			fetcher: async (input, init) => {
				const { hostname, pathname } = new URL(String(input));
				if (hostname === "download.cms.gov" || hostname === "data.cms.gov") {
					collected.push(hostname);
					throw Error("Synthetic collector error");
				}
				if (pathname === "/jobs/lead-radar/sources")
					return Response.json({ sources: [] });
				if (pathname === "/jobs/lead-radar/email-checks/pending")
					return Response.json({ emails: [] });
				assert.equal(pathname, "/jobs/lead-radar/ingest");
				const report = leadRadarIngestSchema.parse(
					JSON.parse(String(init?.body)),
				);
				assert.equal(report.status, "failed");
				reported.push(report.source_id);
				return report.source_id === "nppes-weekly"
					? new Response(null, { status: 403 })
					: Response.json({});
			},
		}),
		{ message: "Lead Radar jobs failed", code: "nppes_failed:pecos_failed" },
	);
	assert.deepEqual(collected, ["download.cms.gov", "data.cms.gov"]);
	assert.deepEqual(reported, ["nppes-weekly", "pecos-quarterly"]);
});

test("the daily run names a Sunbiz refusal in its failure kind and still runs the other jobs", async () => {
	const requested = new Set<string>();
	await assert.rejects(
		runDaily({
			env: engineEnv,
			now: () => start,
			sleep: async () => {},
			fetcher: async (input) => {
				const { pathname } = new URL(String(input));
				requested.add(pathname);
				if (pathname === "/jobs/lead-radar/sources")
					return Response.json({ sources: [] });
				if (pathname === "/jobs/lead-radar/ingest") return Response.json({});
				throw Error("Synthetic outage");
			},
		}),
		(error: unknown) => {
			assert.ok(error instanceof AggregateError);
			assert.match(
				String(Reflect.get(error, "code")),
				/^sunbiz_credentials_missing:contacts_failed:/,
			);
			return true;
		},
	);
	assert.ok(requested.has("/jobs/lead-outreach/daily-batch"));
});

function practiceWebsiteRuns() {
	const reports: LeadRadarIngest[] = [];
	const followingJobs: string[] = [];
	const run = (pending: Response | undefined, now = start) =>
		runDaily({
			env: engineEnv,
			now: () => now,
			sleep: async () => {},
			fetcher: async (input, init) => {
				const { origin, pathname } = new URL(String(input));
				assert.equal(origin, engineEnv.ENGINE_ORIGIN);
				switch (pathname) {
					case "/jobs/lead-radar/sources":
						return Response.json({
							sources: [
								{
									id: "sunbiz-fl-daily",
									last_ok_at: new Date(now).toISOString(),
								},
							],
						});
					case "/jobs/lead-radar/enrich/pending":
						if (!pending) throw Error("Synthetic contact lookup failure");
						return pending;
					case "/jobs/lead-radar/ingest":
						assert.equal(init?.method, "POST");
						assert.equal(
							new Headers(init.headers).get("Engine-Job"),
							"lead_radar",
						);
						reports.push(
							leadRadarIngestSchema.parse(JSON.parse(String(init.body))),
						);
						return Response.json({});
					case "/jobs/lead-radar/email-checks/pending":
						followingJobs.push(pathname);
						return Response.json({ emails: [] });
					case "/jobs/lead-outreach/daily-batch":
						followingJobs.push(pathname);
						return Response.json({
							schema_version: "lead-daily-outreach.v1",
							date: "2026-12-14",
							state: "paused",
							preview_fingerprint: null,
							approved: 0,
							drafts: [],
						});
					default:
						throw Error(`Unexpected synthetic request to ${pathname}`);
				}
			},
		});
	return { run, reports, followingJobs };
}

test("Practice Website Check reports refused or thrown lookups and the daily run continues", async (t) => {
	for (const [name, pending] of [
		["refused", new Response(null, { status: 403 })],
		["thrown", undefined],
	] as const) {
		await t.test(name, async () => {
			const { run, reports, followingJobs } = practiceWebsiteRuns();
			await assert.rejects(run(pending), /Lead Radar jobs failed/);
			assert.deepEqual(followingJobs, [
				"/jobs/lead-radar/email-checks/pending",
				"/jobs/lead-outreach/daily-batch",
			]);
			assert.deepEqual(
				reports.map(({ source_id, status, items }) => ({
					source_id,
					status,
					items,
				})),
				[{ source_id: "practice-website", status: "failed", items: [] }],
			);
		});
	}
});

test("a successful Practice Website Check reports recovery when there are no contacts to check", async () => {
	const { run, reports } = practiceWebsiteRuns();
	await assert.rejects(
		run(new Response(null, { status: 403 })),
		/Lead Radar jobs failed/,
	);
	const recovered = new Date(start + 86_400_000);
	await run(Response.json({ candidates: [] }), recovered.getTime());
	assert.deepEqual(
		reports.map(({ source_id, status, items, finished_at }) => ({
			source_id,
			status,
			items,
			finished_at,
		})),
		[
			{
				source_id: "practice-website",
				status: "failed",
				items: [],
				finished_at: new Date(start).toISOString(),
			},
			{
				source_id: "practice-website",
				status: undefined,
				items: [],
				finished_at: recovered.toISOString(),
			},
		],
	);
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

test("contact enrichment uses only a worked lead's explicit site or unique practice domain", async () => {
	const target = (
		last: number,
		website_url: string | null,
		email_domains: string[],
	) => ({
		party_id: `00000000-0000-4000-8000-00000000000${last}`,
		candidate_id: `00000000-0000-4000-8000-00000000001${last}`,
		name: "Example Practice",
		city: "Example City",
		state: "FL",
		phone: "850-555-0184",
		website_url,
		email_domains,
	});
	const leads = [
		target(1, "http://explicit.test/", ["ambiguous.test", "other.test"]),
		target(2, null, ["practice.test", "gmail.com", "sub.outlook.com"]),
		target(3, null, ["one.test", "two.test"]),
		target(4, null, ["gmail.com"]),
		target(5, "https://directory.yelp.com/practice", []),
		target(6, "https://127.0.0.1/", []),
		target(7, "https://blocked.test/", []),
		target(8, "https://redirect.test/", []),
	];
	const posted: ReturnType<typeof leadRadarEnrichSchema.parse>["items"] = [];
	const visited: string[] = [];
	const verified: string[] = [];
	const engine = leadRadarClient(
		{
			ENGINE_ORIGIN: "https://engine.example.test",
			ENGINE_ACCESS_CLIENT_ID: "example",
			ENGINE_ACCESS_CLIENT_SECRET: "example",
		},
		async (input, init) => {
			const url = new URL(String(input));
			assert.equal(url.origin, "https://engine.example.test");
			if (url.pathname.endsWith("/pending"))
				return Response.json({ candidates: [], worked_leads: leads });
			assert.equal(url.pathname, "/jobs/lead-radar/enrich");
			posted.push(
				...leadRadarEnrichSchema.parse(JSON.parse(String(init?.body))).items,
			);
			return Response.json({ updated: 1 });
		},
		async () => assert.fail("unexpected retry"),
	);
	const result = await runEnrichContacts({
		engine,
		verifier: {
			verify: async (email) => {
				verified.push(email);
				return {
					email,
					status: "verified",
					provider: "millionverifier",
					checked_at: new Date(start).toISOString(),
					mx_host: null,
					reason: null,
				};
			},
		},
		fetchPage: async (url) => {
			visited.push(url.href);
			if (url.pathname === "/robots.txt") return { status: 404 };
			if (url.hostname === "blocked.test") return { status: 403 };
			if (url.hostname === "redirect.test")
				return { status: 302, location: "https://outside.test/" };
			return {
				status: 200,
				contentType: "text/html",
				body:
					url.hostname === "practice.test" && url.pathname === "/contact"
						? "clinician@practice.test"
						: "Example Practice",
			};
		},
	});
	assert.deepEqual(verified, ["clinician@practice.test"]);
	assert.deepEqual(visited, [
		"https://explicit.test/robots.txt",
		"https://explicit.test/",
		"https://explicit.test/contact",
		"https://practice.test/robots.txt",
		"https://practice.test/",
		"https://practice.test/contact",
		"https://blocked.test/robots.txt",
		"https://blocked.test/",
		"https://redirect.test/robots.txt",
		"https://redirect.test/",
	]);
	assert.deepEqual(
		posted.map((item) => [
			"party_id" in item && item.party_id,
			item.candidate_id,
			item.website_url,
			item.email,
		]),
		[
			[
				leads[0]?.party_id,
				leads[0]?.candidate_id,
				"https://explicit.test/",
				null,
			],
			[
				leads[1]?.party_id,
				leads[1]?.candidate_id,
				"https://practice.test",
				"clinician@practice.test",
			],
			[
				leads[6]?.party_id,
				leads[6]?.candidate_id,
				"https://blocked.test/",
				null,
			],
		],
	);
	assert.equal(posted[1]?.found_on_url, "https://practice.test/contact");
	assert.equal(result.checked, 2);
	assert.deepEqual(
		result.skipped.map(({ party_id, reason }) => [party_id, reason]),
		leads
			.slice(2)
			.map(({ party_id, website_url }) => [
				party_id,
				website_url === "https://blocked.test/" ? "challenge" : "unavailable",
			]),
	);
});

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
