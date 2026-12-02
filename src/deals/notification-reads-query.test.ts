import assert from "node:assert/strict";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import worker from "../worker.ts";

test("the watch door validates snapshot cursors before accessing the database binding", async (t) => {
	const team = "https://watch.example.cloudflareaccess.com";
	const audience = "made-up-watch-audience";
	const { publicKey, privateKey } = await generateKeyPair("RS256", {
		extractable: true,
	});
	const kid = "made-up-watch-key";
	const key = await exportJWK(publicKey);
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({ keys: [{ ...key, kid }] }),
	);
	const token = await new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid })
		.setIssuer(team)
		.setAudience(audience)
		.setExpirationTime("5 minutes")
		.sign(privateKey);

	const read = async (cursor: string) => {
		let databaseAccesses = 0;
		const response = await worker.request(
			`/jobs/deal-watches/deal/00000000-0000-4000-8000-000000000001?subscriber=joe&after_snapshot=${encodeURIComponent(cursor)}`,
			{
				headers: { "Cf-Access-Jwt-Assertion": token, "Engine-Job": "cadence" },
			},
			{
				ACCESS_TEAM_DOMAIN: team,
				JOBS_ACCESS_AUD: audience,
				get DATABASE() {
					databaseAccesses++;
					return undefined;
				},
			},
		);
		return {
			status: response.status,
			body: await response.json(),
			databaseAccesses,
		};
	};

	for (const cursor of [
		"",
		"yesterday",
		"initial\0",
		"3:4:\0",
		"3:4:\n",
		"0:0:",
		"1:1:",
		"2:2:",
		"9:8:",
		"3:4:4",
		"3:4:2",
		"3:10:6,5",
		"3:10:5,5",
		"3:5:4,",
		"03:5:",
		"3:05:",
		"3:5:03",
		"3:18446744073709551616:",
	]) {
		await t.test(`rejects ${JSON.stringify(cursor)}`, async () => {
			const { status, body, databaseAccesses } = await read(cursor);
			assert.equal(databaseAccesses, 0);
			assert.equal(status, 400);
			assert.partialDeepStrictEqual(body, { error: "invalid_field_value" });
		});
	}

	for (const cursor of [
		"initial",
		"3:3:",
		"3:5:3,4",
		"18446744073709551615:18446744073709551615:",
		"3:18446744073709551615:18446744073709551613,18446744073709551614",
	]) {
		await t.test(`accepts ${JSON.stringify(cursor)}`, async () => {
			const { status, body, databaseAccesses } = await read(cursor);
			assert.equal(databaseAccesses, 1);
			assert.equal(status, 503);
			assert.partialDeepStrictEqual(body, { error: "database_unavailable" });
		});
	}
});
