import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import worker, { type WorkerEnv } from "./worker.ts";

const team = "https://jobs-test.example.cloudflareaccess.com";
const jobsAudience = "example-jobs-audience";
const verifyAudience = "example-verification-audience";
const studio = "example-studio.access";
const verifier = "example-verifier.access";
const keys = generateKeyPair("RS256", { extractable: true });

before(async () => {
	const jwk = { ...(await exportJWK((await keys).publicKey)), kid: "fixture" };
	mock.method(globalThis, "fetch", async (url: string) => {
		assert.equal(url, `${team}/cdn-cgi/access/certs`);
		return Response.json({ keys: [jwk] });
	});
});
after(() => mock.restoreAll());

async function request({
	principal = studio,
	audience = jobsAudience,
	job = "mail_capture",
	forUser,
	path = "/jobs/live",
	method = "GET",
	bindings,
}: {
	principal?: string | null;
	audience?: string;
	job?: string;
	forUser?: string | undefined;
	path?: string;
	method?: string;
	bindings?: Partial<WorkerEnv["Bindings"]>;
} = {}) {
	const token = await new SignJWT(
		principal === null ? {} : { common_name: principal },
	)
		.setProtectedHeader({ alg: "RS256", kid: "fixture" })
		.setIssuer(team)
		.setAudience(audience)
		.setExpirationTime("5 minutes")
		.sign((await keys).privateKey);
	return worker.request(
		path,
		{
			method,
			headers: {
				"Cf-Access-Jwt-Assertion": token,
				"Engine-Job": job,
				...(forUser !== undefined && { "Engine-For-User": forUser }),
			},
		},
		{
			ACCESS_TEAM_DOMAIN: team,
			JOBS_ACCESS_AUD: jobsAudience,
			AGENT_VERIFY_ACCESS_CLIENT_ID: verifier,
			...bindings,
		},
	);
}

test("jobs authorize the verified Access principal, job, and acting partner", async (t) => {
	const bindings = {
		JOBS_PRINCIPAL_ALLOWLIST: JSON.stringify({
			[verifier]: { jobs: ["agent_verify"] },
			[studio]: { jobs: ["mail_capture"], for_users: ["alex"] },
		}),
	};
	assert.equal((await request({ bindings, forUser: "alex" })).status, 426);
	for (const [name, input, error] of [
		["unmapped principal", { principal: "other.access" }, "forbidden"],
		["absent principal", { principal: null }, "forbidden"],
		["different job", { job: "agent_verify" }, "unknown_job"],
		["different partner", { forUser: "casey" }, "forbidden"],
		["absent partner", { forUser: undefined }, "forbidden"],
	] as const) {
		await t.test(name, async () => {
			const denied = await request({ forUser: "alex", ...input, bindings });
			assert.equal(denied.status, 403);
			assert.partialDeepStrictEqual(await denied.json(), { error });
		});
	}

	const unrestricted = {
		JOBS_PRINCIPAL_ALLOWLIST: JSON.stringify({
			[studio]: { jobs: ["mail_capture"] },
		}),
	};
	assert.equal((await request({ bindings: unrestricted })).status, 426);
	assert.equal(
		(await request({ bindings: unrestricted, forUser: "casey" })).status,
		426,
	);
});

test("the jobs door fails closed on invalid policy and preserves the unset rollout", async () => {
	assert.equal(
		(
			await request({
				principal: null,
				bindings: { JOBS_PRINCIPAL_ALLOWLIST: "" },
			})
		).status,
		426,
	);
	for (const value of [
		"  ",
		"{",
		"null",
		"[]",
		'{"__proto__":null}',
		`{"${studio}":{"jobs":[1]}}`,
		`{"${studio}":{"jobs":["mail_capture"],"for_users":null}}`,
		`{"${studio}":{"jobs":["mail_capture"],"extra":true}}`,
	]) {
		const invalid = await request({
			bindings: { JOBS_PRINCIPAL_ALLOWLIST: value },
		});
		assert.equal(invalid.status, 503, value);
		assert.deepEqual(await invalid.json(), { error: "jobs_unconfigured" });
	}
	assert.equal(
		(await request({ bindings: { JOBS_PRINCIPAL_ALLOWLIST: "{}" } })).status,
		403,
	);
});

test("the verification client and audience are isolated after cutover", async () => {
	const mint = {
		principal: verifier,
		job: "agent_verify",
		path: "/jobs/agent-verify-session",
		method: "POST",
	};
	const bindings = { AGENT_VERIFY_ACCESS_AUD: verifyAudience };
	for (const audience of [verifyAudience, " "]) {
		const wrongAudience = await request({
			...mint,
			bindings: { AGENT_VERIFY_ACCESS_AUD: audience },
		});
		assert.equal(wrongAudience.status, 401);
	}
	const verified = await request({
		...mint,
		bindings,
		audience: verifyAudience,
	});
	assert.equal(verified.status, 400);
	assert.partialDeepStrictEqual(await verified.json(), {
		error: "invalid_json",
	});
	const unmapped = await request({
		...mint,
		audience: verifyAudience,
		bindings: { ...bindings, JOBS_PRINCIPAL_ALLOWLIST: "{}" },
	});
	assert.equal(unmapped.status, 403);
	assert.deepEqual(await unmapped.json(), { error: "forbidden" });
	assert.equal(
		(
			await request({
				...mint,
				bindings,
				audience: verifyAudience,
				principal: studio,
			})
		).status,
		403,
	);
	assert.equal(
		(await request({ principal: verifier, bindings, audience: verifyAudience }))
			.status,
		401,
	);
	const denied = await request({ principal: verifier, bindings });
	assert.equal(denied.status, 403);
	assert.deepEqual(await denied.json(), { error: "forbidden" });
	assert.equal((await request({ bindings })).status, 426);
	assert.equal((await request({ ...mint, bindings: {} })).status, 400);
	assert.equal((await request({ principal: verifier })).status, 426);
});
