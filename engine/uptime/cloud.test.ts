import assert from "node:assert/strict";
import { test } from "node:test";
import { runEdgeLiveness } from "./cloud.ts";

const app = "https://app.doctorcre.com/app-release";
const health = "https://engine.example.invalid/health";
const share = "https://share.doctorcre.com/";
const ping = "https://hc-ping.com/00000000-0000-0000-0000-000000000001";
const now = Date.parse("2026-12-03T17:10:00Z");
const env = { DOCTORCRE_LIVENESS_ENGINE_ORIGIN: new URL(health).origin };
const release = {
	service: "doctorcre-app",
	environment: "production",
	source_commit: "a".repeat(40),
	provider_version_id: "fixture",
	route_contract: { schema: "doctorcre-app-routes.v1", version: "1.0.0" },
};

function fixture(
	overrides: (url: string, init?: RequestInit) => Response | undefined = () =>
		undefined,
) {
	const calls: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const url = String(input);
		calls.push(url);
		assert.equal(init?.redirect, "manual");
		const response = overrides(url, init);
		if (response) return response;
		if (url === app) return Response.json(release);
		if (url === health) return Response.json({ ok: true, version: "fixture" });
		if (url === share) {
			assert.equal(init?.method, "HEAD");
			return new Response(null, {
				status: 404,
				headers: { "Cache-Control": "no-store" },
			});
		}
		assert.fail(`Unexpected probe ${url}`);
	};
	return { calls, fetcher };
}

test("checks the App release, Engine health and share root without credentials", async () => {
	const { calls, fetcher } = fixture();
	const result = await runEdgeLiveness(env, fetcher, now);
	assert.deepEqual(calls.toSorted(), [app, health, share].toSorted());
	assert.deepEqual(
		result.checks.map(({ name, ok }) => [name, ok]),
		[
			["app-release", true],
			["engine-health", true],
			["share-health", true],
		],
	);
	assert.equal(result.ok, true);
	assert.equal(result.delivery, "skipped");
});

test("reports bad release metadata, Engine errors and share redirects as failures", async () => {
	const { fetcher } = fixture((url) => {
		if (url === app) return Response.json({ ...release, route_contract: {} });
		if (url === health)
			return new Response("fixture private response", { status: 503 });
		if (url === share)
			return Response.redirect("https://other.example.invalid");
	});
	const result = await runEdgeLiveness(env, fetcher, now);
	assert.equal(result.ok, false);
	assert.deepEqual(
		result.checks.map(({ reason }) => reason),
		["wrong_shape", "http_503", "http_302"],
	);
	assert.doesNotMatch(
		JSON.stringify(result),
		/fixture private response|other\.example/,
	);
});

for (const [response, reason] of [
	[new Response(null, { status: 404 }), "wrong_headers"],
	[new Response(null, { status: 200 }), "http_200"],
] as const) {
	test(`fails the share root when it answers ${reason}`, async () => {
		const { fetcher } = fixture((url) =>
			url === share ? response : undefined,
		);
		const result = await runEdgeLiveness(env, fetcher, now);
		assert.equal(result.ok, false);
		assert.deepEqual(
			result.checks.find(({ name }) => name === "share-health"),
			{ name: "share-health", ok: false, reason },
		);
	});
}

test("probes the configured Engine jobs door with read-only Access credentials", async () => {
	const jobs = "https://jobs.example.invalid";
	const { fetcher } = fixture((url, init) => {
		if (!url.startsWith(jobs)) return;
		assert.equal(
			url,
			`${jobs}/jobs/cadence?collection=next_steps&status=open&limit=1`,
		);
		assert.equal(init?.method ?? "GET", "GET");
		assert.deepEqual(init?.headers, {
			"CF-Access-Client-Id": "fixture-id",
			"CF-Access-Client-Secret": "fixture-token",
			"Engine-Job": "cadence",
		});
		return Response.json({ items: [], next_cursor: null });
	});
	const result = await runEdgeLiveness(
		{
			...env,
			DOCTORCRE_LIVENESS_ENGINE_JOBS_ORIGIN: jobs,
			DOCTORCRE_LIVENESS_ACCESS_CLIENT_ID: "fixture-id",
			DOCTORCRE_LIVENESS_ACCESS_CLIENT_SECRET: "fixture-token",
		},
		fetcher,
		now,
	);
	assert.equal(result.ok, true);
	assert.equal(
		result.checks.find(({ name }) => name === "engine-jobs")?.ok,
		true,
	);
	assert.doesNotMatch(JSON.stringify(result), /fixture-id|fixture-token/);
});

test("reports a partial Access configuration during the quiet window", async () => {
	const { fetcher } = fixture();
	const result = await runEdgeLiveness(
		{
			...env,
			DOCTORCRE_LIVENESS_ACCESS_CLIENT_ID: "fixture-id",
		},
		fetcher,
		Date.parse("2026-12-03T11:10:00Z"),
	);
	assert.equal(result.ok, false);
	assert.deepEqual(
		result.checks.find(({ name }) => name === "engine-jobs"),
		{
			name: "engine-jobs",
			ok: false,
			reason: "unconfigured",
		},
	);
});

test("sends failed and recovered samples to the same Healthchecks check", async () => {
	let healthy = false;
	const { calls, fetcher } = fixture((url, init) => {
		if (url === app && !healthy)
			return new Response("fixture private fault", { status: 500 });
		if (url !== ping && url !== `${ping}/fail`) return;
		assert.equal(init?.method, "POST");
		assert.doesNotMatch(String(init?.body), /fixture private fault|hc-ping/);
		return new Response("OK");
	});
	const config = { ...env, DOCTORCRE_LIVENESS_HEALTHCHECKS_PING_URL: ping };
	const failure = await runEdgeLiveness(config, fetcher, now);
	healthy = true;
	const recovery = await runEdgeLiveness(config, fetcher, now);
	assert.equal(failure.ok, false);
	assert.equal(recovery.ok, true);
	assert.equal(failure.delivery, "accepted");
	assert.equal(recovery.delivery, "accepted");
	assert.deepEqual(
		calls.filter((url) => url.startsWith(ping)),
		[`${ping}/fail`, ping],
	);
});

test("fails safely when Healthchecks cannot accept the report", async () => {
	const { fetcher } = fixture((url) =>
		url === ping ? new Response("OK (not found)") : undefined,
	);
	const result = await runEdgeLiveness(
		{ ...env, DOCTORCRE_LIVENESS_HEALTHCHECKS_PING_URL: ping },
		fetcher,
		now,
	);
	assert.equal(result.ok, false);
	assert.equal(result.delivery, "failed");
	assert.doesNotMatch(JSON.stringify(result), /not found|hc-ping/);
});
