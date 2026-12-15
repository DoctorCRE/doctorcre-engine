import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { parseCoStar } from "../../shared/costar-csv.ts";
import { csvRows } from "../../shared/csv.ts";
import { leadRadarIngestSchema } from "../../shared/lead-management.ts";
import {
	NPPES_INDEX_URL,
	readNppesZip,
	selectWeeklyFile,
	type WeeklyFile,
} from "./nppes.ts";
import { runCostarImport, runNppesWeekly, runVerifyEmails } from "./runtime.ts";
import {
	HttpApiVerifier,
	LocalMxVerifier,
	verifierFromEnv,
} from "./verify-email.ts";

const NOW = Date.parse("2026-12-11T18:00:00Z");
const ENV = {
	ENGINE_ORIGIN: "https://engine.example.test",
	ENGINE_ACCESS_CLIENT_ID: "client-id",
	ENGINE_ACCESS_CLIENT_SECRET: "client-secret",
};
const CMS = "https://download.cms.gov/nppes/";
const WEEKLY = "NPPES_Data_Dissemination_112326_112926_Weekly_V2.zip";

function zip(files: Record<string, string>) {
	const parts: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const [name, text] of Object.entries(files)) {
		const data = Buffer.from(text);
		const packed = deflateRawSync(data);
		const label = Buffer.from(name);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(8, 8);
		local.writeUInt32LE(crc32(data), 14);
		local.writeUInt32LE(packed.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(label.length, 26);
		const entry = Buffer.alloc(46);
		entry.writeUInt32LE(0x02014b50, 0);
		entry.writeUInt16LE(8, 10);
		entry.writeUInt32LE(crc32(data), 16);
		entry.writeUInt32LE(packed.length, 20);
		entry.writeUInt32LE(data.length, 24);
		entry.writeUInt16LE(label.length, 28);
		entry.writeUInt32LE(offset, 42);
		parts.push(local, label, packed);
		central.push(entry, label);
		offset += 30 + label.length + packed.length;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(central.length / 2, 8);
	end.writeUInt16LE(central.length / 2, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...parts, directory, end]));
}

const NPPES_COLUMNS = [
	"NPI",
	"Entity Type Code",
	"Provider Organization Name (Legal Business Name)",
	"Provider Last Name (Legal Name)",
	"Provider First Name",
	"Provider Credential Text",
	"Provider First Line Business Practice Location Address",
	"Provider Business Practice Location Address City Name",
	"Provider Business Practice Location Address State Name",
	"Provider Business Practice Location Address Postal Code",
	"Provider Enumeration Date",
	"NPI Deactivation Date",
	"Healthcare Provider Taxonomy Code_1",
	"Healthcare Provider Primary Taxonomy Switch_1",
	"Healthcare Provider Taxonomy Code_2",
	"Healthcare Provider Primary Taxonomy Switch_2",
];

const nppesCsv = [
	NPPES_COLUMNS,
	// Florida Panhandle dental organization, primary taxonomy in slot 2.
	[
		"1000000001",
		"2",
		"Example Smile Studio, PLLC",
		"",
		"",
		"",
		"100 Example Ave",
		"PENSACOLA",
		"FL",
		"325010000",
		"11/25/2026",
		"",
		"174400000X",
		"N",
		"1223G0001X",
		"Y",
	],
	// South Alabama optometrist.
	[
		"1000000002",
		"1",
		"",
		"Sample",
		"Avery",
		"OD",
		"200 Sample St",
		"MOBILE",
		"AL",
		"36608",
		"11/27/2026",
		"",
		"152W00000X",
		"Y",
		"",
		"",
	],
	// Hospital in territory is excluded.
	[
		"1000000003",
		"2",
		"Example General Hospital",
		"",
		"",
		"",
		"300 Example Blvd",
		"MOBILE",
		"AL",
		"36617",
		"11/26/2026",
		"",
		"282N00000X",
		"Y",
		"",
		"",
	],
	// Outside the territory.
	[
		"1000000004",
		"1",
		"",
		"Outside",
		"Jordan",
		"DDS",
		"400 Sample Rd",
		"ORLANDO",
		"FL",
		"32801",
		"11/26/2026",
		"",
		"1223G0001X",
		"Y",
		"",
		"",
	],
	// Updated record enumerated before the file's week.
	[
		"1000000005",
		"1",
		"",
		"Earlier",
		"Casey",
		"DMD",
		"500 Sample Rd",
		"PENSACOLA",
		"FL",
		"32503",
		"03/02/2019",
		"",
		"1223G0001X",
		"Y",
		"",
		"",
	],
	// Deactivated.
	[
		"1000000006",
		"1",
		"",
		"Closed",
		"Riley",
		"DC",
		"600 Sample Rd",
		"DOTHAN",
		"AL",
		"36301",
		"11/26/2026",
		"11/28/2026",
		"111N00000X",
		"Y",
		"",
		"",
	],
	// Unrecognized specialty in Houston County, Alabama.
	[
		"1000000007",
		"1",
		"",
		"Example",
		"Morgan",
		"",
		"700 Sample Rd",
		"DOTHAN",
		"AL",
		"36303",
		"11/28/2026",
		"",
		"171100000X",
		"Y",
		"",
		"",
	],
]
	.map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","))
	.join("\r\n");

const nppesZip = zip({
	"npidata_pfile_20261123-20261129_fileheader.csv": NPPES_COLUMNS.join(","),
	"npidata_pfile_20261123-20261129.csv": nppesCsv,
	"othername_pfile_20261123-20261129.csv": "NPI\n",
	"endpoint_pfile_20261123-20261129_fileheader.csv":
		"NPI,Endpoint Type,Endpoint",
	"endpoint_pfile_20261123-20261129.csv": [
		"NPI,Endpoint Type,Endpoint",
		"1000000001,FHIR,https://api.smile.example.test/r4/",
		"1000000001,SOAP,https://service.example.test/",
		"1000000001,REST,https://smile.example.test/api/v1",
		"1000000001,OTHERS,https://m.healthgrades.com/provider/",
		"1000000001,OTHERS,https://facebook.com/example/",
		"1000000001,OTHERS,example.test",
		"1000000001,OTHERS,http://smile.example.test",
		"1000000001,OTHERS,https://smile.example.test",
		"1000000001,OTHERS,https://later.example.test",
		"1000000002,DIRECT,synthetic@direct.example.test",
		"1000000007,OTHERS,http://EXAMPLE-Practice.test/about#hours",
	].join("\n"),
});

const index = `<html><body>
<a href="NPPES_Data_Dissemination_December_2026.zip">Full</a>
<a href="./NPPES_Data_Dissemination_110926_111526_Weekly_V2.zip">Older</a>
<a href="./${WEEKLY}">Week ending 11/29</a>
</body></html>`;

test("NPPES index picks the newest weekly file within 21 days", () => {
	assert.deepEqual(selectWeeklyFile(index, NOW), {
		url: `${CMS}${WEEKLY}`,
		start: "2026-11-23",
		end: "2026-11-29",
	});
	assert.throws(
		() => selectWeeklyFile(index, Date.parse("2026-12-21T12:00:00Z")),
		/nppes_weekly_stale/,
	);
	assert.throws(() => selectWeeklyFile("<html></html>", NOW), /index_changed/);
	assert.throws(
		() =>
			selectWeeklyFile(
				`<a href="https://files.example.test/${WEEKLY}">x</a>`,
				NOW,
			),
		/nppes_host_refused/,
	);
});

test("NPPES weekly keeps new Panhandle and South Alabama providers", () => {
	const file: WeeklyFile = {
		url: `${CMS}${WEEKLY}`,
		start: "2026-11-23",
		end: "2026-11-29",
	};
	const items = readNppesZip(nppesZip, file);
	assert.deepEqual(
		items.map(({ source_key, source_row }) => [
			source_key,
			source_row.play_category,
			source_row.vertical,
			source_row.county,
			source_row.zip,
		]),
		[
			["npi:1000000001", "startup", "dental", "Escambia", "32501"],
			["npi:1000000002", "associate", "optometry", "Mobile", "36608"],
			["npi:1000000007", "unclassified", "other", "Houston", "36303"],
		],
	);
	assert.equal(items[0]?.name, "Example Smile Studio, PLLC");
	assert.equal(items[1]?.name, "Avery Sample, OD");
	assert.deepEqual(items[1]?.signals[0]?.signal_date, "2026-11-27");
	assert.equal(items[0]?.source_row.website_url, "https://smile.example.test/");
	assert.equal(items[1]?.source_row.website_url, undefined);
	assert.equal(items[1]?.source_row.email, undefined);
	assert.equal(items[1]?.signals[0]?.payload.direct_address_present, true);
	assert.equal(
		items[2]?.source_row.website_url,
		"http://example-practice.test/about",
	);
	assert.doesNotMatch(JSON.stringify(items), /synthetic@direct/);
});

test("NPPES reads explicit practice websites without an endpoint member", () => {
	const csv = nppesCsv
		.split("\r\n")
		.map(
			(row, index) =>
				`${row},${
					[
						'"Provider Website URL"',
						'"https://EXAMPLE-Practice.test/contact?ref=directory"',
						'"https://directory.zocdoc.com/example"',
					][index] ?? '""'
				}`,
		)
		.join("\r\n");
	const items = readNppesZip(
		zip({ "npidata_pfile_week.csv": csv }),
		selectWeeklyFile(index, NOW),
	);
	assert.deepEqual(
		items.map(({ source_row }) => source_row.website_url),
		["https://example-practice.test/contact", undefined, undefined],
	);
});

test("NPPES rejects social and directory URLs in website endpoints", () => {
	const file = selectWeeklyFile(index, NOW);
	for (const host of [
		"x.com",
		"twitter.com",
		"www.youtube.com",
		"youtu.be",
		"tiktok.com",
		"instagram.com",
		"www.doximity.com",
		"vitals.com",
		"sharecare.com",
		"npidb.org",
		"npiprofile.com",
		"hipaaspace.com",
	]) {
		const items = readNppesZip(
			zip({
				"npidata_pfile_week.csv": nppesCsv,
				"endpoint_pfile_week.csv": `NPI,Endpoint Type,Endpoint\n1000000001,OTHERS,https://${host}/example-practice`,
			}),
			file,
		);
		assert.equal(items[0]?.source_key, "npi:1000000001");
		assert.equal(items[0]?.source_row.website_url, undefined, host);
	}
});

test("CSV rows keep quoted commas, quotes and line breaks", () => {
	assert.deepEqual(
		[...csvRows('﻿a,"b, ""c""",d\r\n"line\nbreak",,\n')],
		[
			["a", 'b, "c"', "d"],
			["line\nbreak", "", ""],
		],
	);
	assert.throws(() => [...csvRows('"open')], /invalid_csv/);
});

const costar = `Tenant Name,Address,Suite,City,State,Zip,Email,Lease Expiration,Occupancy Type
"Example ""Smile"" Studio, PLLC",100 Example Ave,200,Pensacola,FL,32501,Office@Example.test,08/2027,Tenant
Example Eye Care,200 Sample St,,Mobile,AL,36608,,2028-03-15,
Example Owner Clinic,300 Sample Rd,,Daphne,AL,36526,owner@example.test,Dec 2029,Owner Occupied
Example Hospital,400 Sample Blvd,,Mobile,AL,36617,not-an-email,12/31/2026,
Unreadable Lease Dental,,,Pensacola,FL,32501,,unknown,
`;

test("CoStar CSV estimates lease months and routes no-email rows to walk-ins", () => {
	const { items, skipped } = parseCoStar(costar, new Date(NOW));
	assert.equal(skipped, 1);
	assert.deepEqual(
		items.map((item) => [
			item.name,
			item.estimated_lease_on,
			item.source_row.lease_tier,
			item.source_row.play_category,
			item.source_row.occupancy,
			item.source_row.action_channel,
			item.source_row.email,
		]),
		[
			[
				'Example "Smile" Studio, PLLC',
				"2027-08-01",
				"T1",
				"lease_renewal",
				"tenant",
				"email",
				"Office@Example.test",
			],
			[
				"Example Eye Care",
				"2028-03-01",
				"T2",
				"lease_renewal",
				"tenant",
				"walk_in",
				null,
			],
			[
				"Example Owner Clinic",
				"2029-12-01",
				null,
				"expansion",
				"owner_occupier",
				"email",
				"owner@example.test",
			],
			[
				"Example Hospital",
				"2026-12-01",
				"T1",
				"lease_renewal",
				"institutional",
				"walk_in",
				"not-an-email",
			],
		],
	);
	assert.equal(
		items[0]?.lease_estimate_source,
		"CoStar lease-event estimate, month precision",
	);
	for (const item of items)
		assert.ok(
			leadRadarIngestSchema.shape.items.element.safeParse(item).success,
		);
});

function resolver(calls: string[]) {
	return async (domain: string) => {
		calls.push(domain);
		if (domain === "example.test")
			return [
				{ exchange: "backup.example.test", priority: 20 },
				{ exchange: "MX.example.test", priority: 10 },
			];
		const code = domain === "nomx.example.test" ? "ENOTFOUND" : "ETIMEOUT";
		throw Object.assign(new Error(code), { code });
	};
}

test("LocalMxVerifier classifies syntax, disposable, role and MX results", async () => {
	const calls: string[] = [];
	const verifier = new LocalMxVerifier(resolver(calls), () => NOW);
	const status = async (email: string) => {
		const check = await verifier.verify(email);
		return check && [check.status, check.reason, check.mx_host];
	};
	assert.deepEqual(await status("Doctor@Example.test"), [
		"mx_ok",
		null,
		"mx.example.test",
	]);
	assert.deepEqual(await status("associate@example.test"), [
		"mx_ok",
		null,
		"mx.example.test",
	]);
	assert.deepEqual(await status("not-an-email"), ["invalid", "syntax", null]);
	assert.deepEqual(await status("a..b@example.test"), [
		"invalid",
		"syntax",
		null,
	]);
	const disposableHost = ["mailinator", "com"].join(".");
	assert.deepEqual(await status(`doc@${disposableHost}`), [
		"invalid",
		"disposable_domain",
		null,
	]);
	assert.deepEqual(await status("frontdesk@example.test"), [
		"role_address",
		"role_address",
		null,
	]);
	assert.deepEqual(await status("kim..typo@example.test"), [
		"invalid",
		"syntax",
		null,
	]);
	assert.deepEqual(await status("a#b@example.test"), [
		"invalid",
		"syntax",
		null,
	]);
	assert.deepEqual(await status("doc@nomx.example.test"), [
		"invalid",
		"no_mx",
		null,
	]);
	assert.equal(await status("doc@flaky.example.test"), null);
	assert.deepEqual(calls, [
		"example.test",
		"nomx.example.test",
		"flaky.example.test",
	]);
});

function jsonFetcher(answers: Record<string, unknown>, seen: URL[] = []) {
	return (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		seen.push(url);
		const answer = answers[url.hostname];
		return answer === undefined
			? new Response("{}", { status: 500 })
			: Response.json(answer);
	}) as typeof fetch;
}

test("HttpApiVerifier maps each provider's answer", async () => {
	const seen: URL[] = [];
	const verify = (
		provider: "millionverifier" | "neverbounce" | "zerobounce",
		answer: unknown,
		email = "doctor@example.test",
	) =>
		new HttpApiVerifier(
			provider,
			"key",
			jsonFetcher(
				{
					"api.millionverifier.com": answer,
					"api.neverbounce.com": answer,
					"api.zerobounce.net": answer,
				},
				seen,
			),
			() => NOW,
		)
			.verify(email)
			.then((check) => check && [check.status, check.provider]);
	assert.deepEqual(
		await verify("millionverifier", { result: "ok", role: false }),
		["verified", "millionverifier"],
	);
	assert.deepEqual(await verify("millionverifier", { result: "invalid" }), [
		"invalid",
		"millionverifier",
	]);
	assert.deepEqual(
		await verify("neverbounce", {
			status: "success",
			result: "valid",
			flags: ["role_account"],
		}),
		["role_address", "neverbounce"],
	);
	assert.deepEqual(
		await verify("neverbounce", { status: "success", result: "unknown" }),
		null,
	);
	assert.deepEqual(await verify("zerobounce", { status: "valid" }), [
		"verified",
		"zerobounce",
	]);
	assert.deepEqual(await verify("zerobounce", { status: "catch-all" }), [
		"mx_ok",
		"zerobounce",
	]);
	const calls = seen.length;
	assert.deepEqual(
		await verify("zerobounce", { status: "valid" }, "billing@example.test"),
		["role_address", "zerobounce"],
	);
	assert.equal(seen.length, calls);
	const failing = new HttpApiVerifier(
		"neverbounce",
		"key",
		jsonFetcher({}),
		() => NOW,
	);
	assert.equal(await failing.verify("doctor@example.test"), null);
});

test("verifier choice follows the environment", () => {
	const deps = {
		fetcher: jsonFetcher({}),
		resolveMx: resolver([]),
		now: () => NOW,
	};
	assert.ok(verifierFromEnv({}, deps) instanceof LocalMxVerifier);
	assert.ok(
		verifierFromEnv(
			{ EMAIL_VERIFY_PROVIDER: "ZeroBounce", EMAIL_VERIFY_API_KEY: "k" },
			deps,
		) instanceof HttpApiVerifier,
	);
	assert.throws(
		() => verifierFromEnv({ EMAIL_VERIFY_PROVIDER: "zerobounce" }, deps),
		/provider_invalid/,
	);
	assert.throws(
		() =>
			verifierFromEnv(
				{ EMAIL_VERIFY_PROVIDER: "other", EMAIL_VERIFY_API_KEY: "k" },
				deps,
			),
		/provider_invalid/,
	);
});

function studio(routes: Record<string, (body: unknown) => Response>) {
	const requests: { path: string; headers: Headers; body: unknown }[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		requests.push({
			path: url.pathname + url.search,
			headers: new Headers(init?.headers),
			body,
		});
		const route = routes[url.href] ?? routes[url.pathname];
		assert.ok(route, `unexpected request ${url.href}`);
		return route(body);
	}) as typeof fetch;
	return { requests, fetcher };
}

test("weekly run ingests NPPES rows and resends the same run_key after a transient failure", async () => {
	const statuses = [503, 200];
	const { requests, fetcher } = studio({
		[NPPES_INDEX_URL]: () => new Response(index),
		[`${CMS}${WEEKLY}`]: () => new Response(nppesZip),
		"/jobs/lead-radar/ingest": () =>
			Response.json({ replayed: false }, { status: statuses.shift() ?? 200 }),
	});
	const delays: number[] = [];
	const receipts = await runNppesWeekly({
		env: ENV,
		fetcher,
		now: () => NOW,
		sleep: async (ms) => {
			delays.push(ms);
		},
	});
	assert.deepEqual(receipts, [{ replayed: false }]);
	assert.deepEqual(delays, [300_000]);
	const posts = requests.filter(
		({ path }) => path === "/jobs/lead-radar/ingest",
	);
	assert.equal(posts.length, 2);
	assert.deepEqual(posts[0]?.body, posts[1]?.body);
	assert.equal(posts[0]?.headers.get("Engine-Job"), "lead_radar");
	assert.equal(posts[0]?.headers.get("CF-Access-Client-Id"), "client-id");
	const batch = leadRadarIngestSchema.parse(posts[0]?.body);
	assert.equal(batch.source_id, "nppes-weekly");
	assert.equal(batch.items.length, 3);
});

test("CoStar CLI posts the shared parser's byte-equivalent items and skips an unreadable lease", async () => {
	const { requests, fetcher } = studio({
		"/jobs/lead-radar/ingest": () => Response.json({ id: "synthetic" }),
	});
	const result = await runCostarImport({
		env: ENV,
		csv: costar,
		fetcher,
		now: () => NOW,
		sleep: async () => assert.fail("unexpected retry"),
	});
	const expected = parseCoStar(costar, new Date(NOW));
	const posted = leadRadarIngestSchema.parse(requests[0]?.body);
	assert.deepEqual(
		posted.items,
		expected.items.map((item) => ({ ...item, match_only: false })),
	);
	assert.equal(result.skipped, 1);
});

test("a refused ingest is not retried", async () => {
	const { requests, fetcher } = studio({
		"/jobs/lead-radar/ingest": () =>
			Response.json({ error: "run_conflict" }, { status: 409 }),
	});
	await assert.rejects(
		runCostarImport({
			env: ENV,
			csv: costar,
			fetcher,
			now: () => NOW,
			sleep: async () => {},
		}),
		/returned 409/,
	);
	assert.equal(requests.length, 1);
});

test("verify-emails posts only decided checks", async () => {
	const { requests, fetcher } = studio({
		"/jobs/lead-radar/email-checks/pending": () =>
			Response.json({
				emails: [
					"doctor@example.test",
					"info@example.test",
					"doc@flaky.example.test",
				],
			}),
		"/jobs/lead-radar/email-checks": () => Response.json({ saved: 2 }),
	});
	const result = await runVerifyEmails({
		env: ENV,
		fetcher,
		now: () => NOW,
		resolveMx: resolver([]),
	});
	assert.deepEqual(result, { checked: 2, undecided: 1, receipt: { saved: 2 } });
	assert.equal(
		requests[0]?.path,
		"/jobs/lead-radar/email-checks/pending?limit=500",
	);
	assert.partialDeepStrictEqual(requests[1]?.body, {
		checks: [
			{ email: "doctor@example.test", status: "mx_ok" },
			{ email: "info@example.test", status: "role_address" },
		],
	});
});
