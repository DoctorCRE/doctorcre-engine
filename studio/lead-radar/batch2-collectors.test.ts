import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
	leadRadarEnrichSchema,
	leadRadarIngestSchema,
} from "../../shared/lead-management.ts";
import type { LeadRadarItem } from "../../shared/lead-management-wire.ts";
import { leadRadarClient } from "./engine-client.ts";
import { publicLookup, runEnrichContacts } from "./enrich-contact.ts";
import { runPecosQuarterly } from "./pecos.ts";
import { runFlDohImport, runVerifyEmails } from "./runtime.ts";
import { runSunbizDaily } from "./sunbiz.ts";

const ENGINE = "https://engine.example.test";
const ENV = {
	ENGINE_ORIGIN: ENGINE,
	ENGINE_ACCESS_CLIENT_ID: "fixture-client",
	ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
};
const NOW = Date.parse("2026-12-07T13:00:00Z");
const CMS = "https://data.cms.gov";
const ENROLLMENT = "Medicare Fee-For-Service Public Provider Enrollment";
const REASSIGNMENT = "Revalidation Reassignment List";

function enrollment(id: string, npi: string, state = "FL", organization = "") {
	return {
		ENRLMT_ID: id,
		NPI: npi,
		PECOS_ASCT_CNTL_ID: organization ? "group-2" : "",
		ORG_NAME: organization,
		FIRST_NAME: "Example",
		LAST_NAME: "Clinician",
		STATE_CD: state,
	};
}

function reassignment(npi: string, group: string, groupEnrollment = "") {
	return {
		"Individual NPI": npi,
		"Group PAC ID": group,
		"Group Enrollment ID": groupEnrollment,
		"Individual State Code": "FL",
		"Individual First Name": "Example",
		"Individual Last Name": "Clinician",
	};
}

const allEnrollments = [
	enrollment("existing", "1000000001"),
	enrollment("new-person", "1000000002"),
	enrollment("new-group", "1000000003", "FL", "Example Dental Group"),
	enrollment("excluded", "1000000004", "AL"),
];

function cmsFixture(
	mode:
		| "normal"
		| "first"
		| "columns"
		| "err"
		| "absent"
		| "external" = "normal",
) {
	const calls: string[] = [];
	const catalogEntry = (
		title: string,
		date: string,
		id: string,
		addresses: boolean,
	) => ({
		title: `${title} : ${date}`,
		modified: date,
		distribution: [
			{
				format: "API",
				accessURL: `${CMS}/data-api/v1/dataset/${id}/data`,
				resourcesAPI: addresses
					? `${CMS}/data-api/v1/dataset-resources/${id}`
					: undefined,
				description: "latest",
			},
			{ format: "API", accessURL: "https://unexpected.example.test/alias" },
		],
	});
	const fixture: typeof fetch = async (input, init) => {
		const url = new URL(String(input));
		const headers = new Headers(init?.headers);
		assert.equal(url.origin, CMS);
		assert.equal(init?.redirect, "manual");
		assert.ok(init?.signal instanceof AbortSignal);
		assert.equal(headers.get("Authorization"), null);
		assert.equal(headers.get("CF-Access-Client-Secret"), null);
		calls.push(url.pathname);
		if (url.pathname === "/data.json") {
			const enrollmentEntry = catalogEntry(
				ENROLLMENT,
				"2026-10-01",
				"enrollment-new",
				true,
			);
			if (mode === "external") {
				enrollmentEntry.distribution[0] = {
					format: "API",
					accessURL: "https://unexpected.example.test/data",
					resourcesAPI: undefined,
					description: "latest",
				};
			}
			return Response.json({
				dataset: [
					...(mode === "absent" ? [] : [enrollmentEntry]),
					catalogEntry(REASSIGNMENT, "2026-12-01", "group-new", false),
					...(mode === "first"
						? []
						: [
								...(mode === "absent"
									? []
									: [
											catalogEntry(
												ENROLLMENT,
												"2026-07-01",
												"enrollment-old",
												true,
											),
										]),
								catalogEntry(REASSIGNMENT, "2026-11-01", "group-old", false),
							]),
				],
			});
		}
		if (url.pathname.startsWith("/data-api/v1/dataset-resources/")) {
			const id = url.pathname.split("/").pop();
			return Response.json({
				data: [{ name: "Address Sub-File", downloadURL: `${CMS}/files/${id}` }],
			});
		}
		if (url.pathname.startsWith("/files/")) {
			assert.match(url.pathname, /enrollment-(new|old)$/);
			return new Response(
				[
					"ENRLMT_ID,CITY_NAME,STATE_CD,ZIP_CD",
					"existing,Example City,FL,32501",
					"new-person,Example City,FL,32501",
					"new-group,Example City,FL,32501",
					"excluded,Example City,AL,35203",
				].join("\n"),
			);
		}
		const id = url.pathname.split("/").at(-2);
		const stateColumn = id?.startsWith("group")
			? "Individual State Code"
			: "STATE_CD";
		const state = url.searchParams.get(`filter[${stateColumn}]`);
		assert.ok(state === "AL" || state === "FL");
		assert.equal(url.searchParams.get("size"), "5000");
		assert.equal(url.searchParams.get("offset"), "0");
		if (id === "enrollment-old")
			return Response.json(state === "FL" ? allEnrollments.slice(0, 1) : []);
		if (id === "enrollment-new")
			return Response.json(
				allEnrollments.filter((row) => row.STATE_CD === state),
			);
		if (id === "group-old")
			return Response.json(
				state === "FL" ? [reassignment("1000000001", "group-1")] : [],
			);
		assert.equal(id, "group-new");
		if (mode === "err") return new Response(null, { status: 503 });
		if (mode === "columns") return Response.json([{ "Unknown Column": "" }]);
		return Response.json(
			state === "FL"
				? [
						reassignment("1000000001", "group-2", "new-group"),
						reassignment("1000000002", "group-2", "new-group"),
						reassignment("1000000005", "group-unseen"),
					]
				: [],
		);
	};
	return { fixture, calls };
}

test("PECOS joins practice ZIPs and compares enrollment IDs and prior group assignments", async () => {
	const { fixture, calls } = cmsFixture();
	const batches: LeadRadarItem[][] = [];
	await runPecosQuarterly({
		fetcher: fixture,
		lastOkAt: null,
		ingest: async (items) => batches.push(items),
	});
	assert.ok(calls.includes("/files/enrollment-new"));
	assert.ok(calls.includes("/files/enrollment-old"));
	assert.deepEqual(
		batches[0]?.map((item) => [
			item.source_key,
			item.source_row.play_category,
			item.signals[0]?.signal_kind,
			item.match_only,
		]),
		[
			["pecos:new-person", "associate", "medicare_enrollment", false],
			["pecos:new-group", "startup", "medicare_enrollment", false],
			[
				"pecos-reassign:1000000001:group-2",
				"transition",
				"group_reassignment",
				false,
			],
			[
				"pecos-reassign:1000000002:group-2",
				"associate",
				"group_reassignment",
				false,
			],
			[
				"pecos-reassign:1000000005:group-unseen",
				"associate",
				"group_reassignment",
				true,
			],
		],
	);
	for (const item of batches[0] ?? []) {
		assert.ok(
			leadRadarIngestSchema.shape.items.element.safeParse(item).success,
		);
		assert.equal(item.signals[0]?.payload.npi, item.source_row.npi);
	}
});

test("PECOS treats the first available releases as match-only and skips already collected releases", async () => {
	const first = cmsFixture("first");
	const itemCounts: number[] = [];
	await runPecosQuarterly({
		fetcher: first.fixture,
		lastOkAt: null,
		ingest: async (items) => {
			assert.ok(items.every(({ match_only }) => match_only));
			itemCounts.push(items.length);
		},
	});
	assert.deepEqual(itemCounts, [6]);

	const next = cmsFixture();
	assert.deepEqual(
		await runPecosQuarterly({
			fetcher: next.fixture,
			lastOkAt: "2026-12-01T00:00:00Z",
			ingest: async () => assert.fail("already collected release posted"),
		}),
		{ skipped: "no_new_release" },
	);
	assert.deepEqual(next.calls, ["/data.json"]);
});

test("PECOS refuses failed downloads, changed columns, missing datasets and external distribution hosts before posting", async () => {
	for (const [mode, error] of [
		["columns", /pecos_columns_changed/],
		["err", /pecos_download_failed 503/],
		["absent", /pecos_dataset_missing/],
		["external", /pecos_host_refused/],
	] as const) {
		await assert.rejects(
			runPecosQuarterly({
				fetcher: cmsFixture(mode).fixture,
				lastOkAt: null,
				ingest: async () => assert.fail("partial release posted"),
			}),
			error,
		);
	}
});

test("PECOS advances the offset after a full state page", async () => {
	const base = cmsFixture();
	const offsets: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const url = new URL(String(input));
		if (
			url.pathname.endsWith("/enrollment-new/data") &&
			url.searchParams.get("filter[STATE_CD]") === "FL"
		) {
			const offset = url.searchParams.get("offset") ?? "";
			offsets.push(offset);
			return Response.json(
				offset === "0"
					? Array.from({ length: 5000 }, () => allEnrollments[0])
					: allEnrollments.slice(1, 3),
			);
		}
		return base.fixture(input, init);
	};
	await runPecosQuarterly({ fetcher, lastOkAt: null, ingest: async () => [] });
	assert.deepEqual(offsets, ["0", "5000"]);
});

const HOST_KEY = Buffer.from("synthetic-host-key");
const SSH_ENV = {
	SUNBIZ_SFTP_USER: "fixture-user",
	SUNBIZ_SFTP_PASSWORD: "fixture-password",
	SUNBIZ_SFTP_HOST_KEY: `SHA256:${createHash("sha256").update(HOST_KEY).digest("base64").replace(/=$/, "")}`,
};
const corp = (
	id: string,
	name: string,
	state: string,
	zip: string,
	status = "A",
) =>
	id.padEnd(12) +
	name.padEnd(192) +
	status +
	"FLAL".padEnd(15) +
	"100 Example Street".padEnd(84) +
	"Example City".padEnd(28) +
	state +
	zip.padEnd(138) +
	"12042026".padEnd(72) +
	"Example Agent".padEnd(42);
const filings = [
	corp("TST000000001", "EXAMPLE DENTAL PLLC", "FL", "32502"),
	corp("TST000000002", "SAMPLE DDS PA", "FL", "32541"),
	corp("TST000000003", "EXAMPLE LAW PLLC", "FL", "32502"),
	corp("TST000000004", "EXAMPLE CLINIC", "FL", "32801"),
	corp("TST000000005", "EXAMPLE EYE CARE", "FL", "32502", "I"),
	corp("TST000000006", "EXAMPLE URGENT CARE", "AL", "32502"),
	corp("TST000000007", "SAMPLE DENTAL PLLC", "  ", "32550"),
	corp("TST000000008", "SAMPLE DDS PLLC", "GA", "32540"),
].join("\r\n");

test("Sunbiz reads completed filing days, skips missing files and emits only active Panhandle healthcare entities", async () => {
	const paths: string[] = [];
	const batches: LeadRadarItem[][] = [];
	let closed = false;
	const result = await runSunbizDaily({
		env: SSH_ENV,
		now: NOW,
		lastOkAt: "2026-12-04T13:00:00Z",
		createClient: () => ({
			on: () => {},
			connect: async (config) => {
				assert.equal(config.host, "sftp.floridados.gov");
				assert.equal(config.port, 22);
				assert.equal(config.username, SSH_ENV.SUNBIZ_SFTP_USER);
				assert.equal(config.password, SSH_ENV.SUNBIZ_SFTP_PASSWORD);
				assert.equal(config.hostVerifier(HOST_KEY), true);
			},
			exists: async (path) => {
				paths.push(path);
				return path.endsWith("1204c.txt") ? "-" : false;
			},
			createReadStream: () => Readable.from([Buffer.from(filings, "latin1")]),
			end: async () => {
				closed = true;
			},
		}),
		ingest: async (items) => {
			assert.ok(closed);
			return batches.push(items);
		},
	});
	assert.deepEqual(paths, ["doc/cor/20261204c.txt", "doc/cor/20261205c.txt"]);
	assert.equal(result.files, 1);
	assert.deepEqual(
		batches[0]?.map((item) => [
			item.source_key,
			item.source_row.vertical,
			item.source_row.play_category,
			item.source_row.kind,
			item.signals[0]?.signal_date,
			item.signals[0]?.source_url,
			item.source_row.state,
			item.source_row.zip,
		]),
		[
			[
				"sunbiz:TST000000001",
				"dental",
				"startup",
				"company",
				"2026-12-04",
				"https://search.sunbiz.org/Inquiry/CorporationSearch/ByDocumentNumber?directionType=Initial&inquirytype=DocumentNumber&searchNameOrder=TST000000001",
				"FL",
				"32502",
			],
			[
				"sunbiz:TST000000002",
				"dental",
				"startup",
				"company",
				"2026-12-04",
				"https://search.sunbiz.org/Inquiry/CorporationSearch/ByDocumentNumber?directionType=Initial&inquirytype=DocumentNumber&searchNameOrder=TST000000002",
				"FL",
				"32541",
			],
			[
				"sunbiz:TST000000007",
				"dental",
				"startup",
				"company",
				"2026-12-04",
				"https://search.sunbiz.org/Inquiry/CorporationSearch/ByDocumentNumber?directionType=Initial&inquirytype=DocumentNumber&searchNameOrder=TST000000007",
				"FL",
				"32550",
			],
		],
	);
});

test("Sunbiz names a wrong fingerprint, a refused login and a refused SFTP session before reading or posting", async () => {
	const cases = [
		{
			key: Buffer.from("different"),
			signsIn: false,
			code: "sunbiz_host_key_mismatch",
		},
		{ key: HOST_KEY, signsIn: false, code: "sunbiz_login_failed" },
		{ key: HOST_KEY, signsIn: true, code: "sunbiz_sftp_refused" },
	];
	for (const { key, signsIn, code } of cases) {
		const cause = new Error("synthetic connection failure");
		let ready = () => {};
		await assert.rejects(
			runSunbizDaily({
				env: SSH_ENV,
				now: NOW,
				lastOkAt: null,
				createClient: () => ({
					on: (_event, listener) => {
						ready = listener;
					},
					connect: async (config) => {
						if (config.hostVerifier(key) && signsIn) ready();
						throw cause;
					},
					exists: async () => assert.fail("file checked after refusal"),
					createReadStream: () => assert.fail("file opened after refusal"),
					end: async () => {
						if (signsIn) throw new Error("synthetic close failure");
					},
				}),
				ingest: async () => assert.fail("refused batch posted"),
			}),
			(error: unknown) => {
				const refusal =
					error instanceof AggregateError ? error.errors[0] : error;
				assert.equal(refusal.code, code);
				assert.equal(refusal.cause, cause);
				return true;
			},
		);
	}
});

test("Sunbiz without credentials says so instead of reporting a login failure", async () => {
	await assert.rejects(
		runSunbizDaily({
			env: {},
			now: NOW,
			lastOkAt: null,
			createClient: () => assert.fail("connected without credentials"),
			ingest: async () => assert.fail("posted without credentials"),
		}),
		{ code: "sunbiz_credentials_missing" },
	);
});

test("Sunbiz stops an oversized stream before posting and closes the session", async () => {
	const chunk = Buffer.alloc(8 * 2 ** 20);
	let closed = false;
	await assert.rejects(
		runSunbizDaily({
			env: SSH_ENV,
			now: NOW,
			lastOkAt: null,
			createClient: () => ({
				on: () => {},
				connect: async () => {},
				exists: async () => "-",
				createReadStream: () =>
					Readable.from(Array.from({ length: 9 }, () => chunk)),
				end: async () => {
					closed = true;
				},
			}),
			ingest: async () => assert.fail("oversized file posted"),
		}),
		/sunbiz_file_too_large/,
	);
	assert.ok(closed);
});

const LICENSE_ROWS = [
	[
		"Profession",
		"License Number",
		"Status",
		"Original Issue Date",
		"Practice ZIP",
		"Name",
	],
	["Dentist", "TEST1", "Clear", "2026-12-03", "32501", "Example Dentist"],
	[
		"Dental Office",
		"TEST2",
		"Active",
		"2026-12-04",
		"32401",
		"Example Dental Office",
	],
	["Dentist", "TEST3", "Inactive", "2026-12-03", "32501", "Example Inactive"],
	["Dentist", "TEST4", "Clear", "2026-01-03", "32501", "Example Old"],
	["Dentist", "TEST5", "Active", "2026-12-03", "32801", "Example Orlando"],
];

test("Florida licensure import posts identical rows for CSV and TSV, and does not open an empty run", async () => {
	const batches: ReturnType<typeof leadRadarIngestSchema.parse>[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		assert.equal(String(input), `${ENGINE}/jobs/lead-radar/ingest`);
		batches.push(leadRadarIngestSchema.parse(JSON.parse(String(init?.body))));
		return Response.json({ items_new: 2 });
	};
	for (const sep of [",", "\t"]) {
		const result = await runFlDohImport({
			env: ENV,
			fetcher,
			now: () => NOW,
			sleep: async () => assert.fail("unexpected retry"),
			csv: LICENSE_ROWS.map((row) => row.join(sep)).join("\n"),
		});
		assert.deepEqual(result, {
			runs: [{ items_new: 2 }],
			read: 5,
			kept: 2,
			skipped: 3,
		});
	}
	assert.equal(batches[0]?.source_id, "fl-doh-licensure");
	assert.deepEqual(batches[0]?.items, batches[1]?.items);
	assert.deepEqual(
		batches[0]?.items.map((item) => [
			item.source_key,
			item.source_row.play_category,
		]),
		[
			["fl-doh:dentist:TEST1", "associate"],
			["fl-doh:dental-office:TEST2", "startup"],
		],
	);
	const empty = await runFlDohImport({
		env: ENV,
		fetcher,
		now: () => NOW,
		sleep: async () => assert.fail("unexpected retry"),
		csv: LICENSE_ROWS[0]?.join(",") ?? "",
	});
	assert.deepEqual(empty, { runs: [], read: 0, kept: 0, skipped: 0 });
	assert.equal(batches.length, 2);
});

const ids = [
	"11111111-1111-4111-8111-111111111111",
	"22222222-2222-4222-8222-222222222222",
	"33333333-3333-4333-8333-333333333333",
	"44444444-4444-4444-8444-444444444444",
	"55555555-5555-4555-8555-555555555555",
] as const;

test("website enrichment honors robots and redirect boundaries, sends one wire batch and skips challenges before verifying", async () => {
	const candidates = [
		{ id: ids[0], website_url: "https://practice.example.test/provider" },
		{ id: ids[1], website_url: "https://none.example.test" },
		{ id: ids[2], website_url: "https://challenge.example.test" },
		{ id: ids[3], website_url: "https://redirect.example.test" },
		{ id: ids[4], website_url: "https://captcha.example.test" },
	];
	const posts: ReturnType<typeof leadRadarEnrichSchema.parse>[] = [];
	const engine = leadRadarClient(
		ENV,
		async (input, init) => {
			const url = new URL(String(input));
			assert.equal(url.origin, ENGINE);
			assert.equal(new Headers(init?.headers).get("Engine-Job"), "lead_radar");
			if (url.pathname.endsWith("/pending")) {
				assert.equal(url.search, "?limit=50");
				return Response.json({ candidates });
			}
			assert.equal(url.pathname, "/jobs/lead-radar/enrich");
			posts.push(leadRadarEnrichSchema.parse(JSON.parse(String(init?.body))));
			return Response.json({ saved: 1 });
		},
		async () => assert.fail("unexpected retry"),
	);
	const visited: string[] = [];
	const verified: string[] = [];
	const found = "clinician@practice.example.test";
	const result = await runEnrichContacts({
		engine,
		verifier: {
			verify: async (email) => {
				verified.push(email);
				return {
					email,
					status: "mx_ok",
					provider: "local-mx",
					checked_at: new Date(NOW).toISOString(),
					mx_host: "mx.example.test",
					reason: null,
				};
			},
		},
		fetchPage: async (url) => {
			visited.push(url.href);
			const name = url.hostname.split(".")[0];
			if (url.pathname === "/robots.txt")
				return name === "none" || name === "front"
					? {
							status: 200,
							contentType: "text/plain",
							body: "User-agent: *\nDisallow: /contact",
						}
					: { status: 404 };
			if (name === "redirect")
				return { status: 301, location: "https://outside.test/" };
			if (name === "practice" && url.pathname === "/")
				return { status: 302, location: "https://front.example.test/home" };
			if (name === "front")
				return {
					status: 200,
					contentType: "text/html",
					body: `<script>hidden@practice.example.test</script><a href="mailto:info@practice.example.test">Reception</a> <a href="mailto:outside@outside.test">Outside</a> <a href="mailto:${found}?subject=Hello">Clinician</a>`,
				};
			if (name === "challenge" && url.pathname === "/contact")
				return { status: 403 };
			if (name === "captcha")
				return {
					status: 200,
					contentType: "text/html",
					body: 'Verify that you are human <div class="h-captcha"></div>',
				};
			return {
				status: 200,
				contentType: "text/html",
				body: name === "challenge" ? found : "Example clinic",
			};
		},
	});
	assert.equal(posts.length, 1);
	assert.deepEqual(
		posts[0]?.items.map(({ candidate_id, email, found_on_url }) => [
			candidate_id,
			email,
			found_on_url,
		]),
		[
			[ids[0], found, "https://front.example.test/home"],
			[ids[1], null, null],
			[ids[2], null, null],
			[ids[4], null, null],
		],
	);
	assert.deepEqual(verified, [found]);
	assert.deepEqual(result.skipped, [
		{ candidate_id: ids[2], reason: "challenge" },
		{ candidate_id: ids[3], reason: "unavailable" },
		{ candidate_id: ids[4], reason: "challenge" },
	]);
	assert.ok(
		visited.some((url) => url === "https://front.example.test/robots.txt"),
	);
	assert.ok(
		!visited.some((url) => url === "https://none.example.test/contact"),
	);
	assert.ok(!visited.some((url) => url === "https://outside.test/"));
	assert.ok(
		!visited.some((url) => url === "https://captcha.example.test/contact"),
	);
});

test("any blocking HTTP status on robots.txt stops the website check", async () => {
	for (const status of [401, 403, 429, 503]) {
		const requests: string[] = [];
		const result = await runEnrichContacts({
			engine: {
				pendingContacts: async () => [
					{ id: ids[0], website_url: "https://practice.example.test" },
				],
				enrich: async ({ items }) => {
					assert.deepEqual(items, [
						{
							candidate_id: ids[0],
							website_url: "https://practice.example.test",
							email: null,
							check: null,
							found_on_url: null,
						},
					]);
					return { updated: 0 };
				},
			},
			verifier: {
				verify: async () => assert.fail("challenged candidate checked"),
			},
			fetchPage: async (url) => {
				requests.push(url.pathname);
				return { status };
			},
		});
		assert.deepEqual(requests, ["/robots.txt"]);
		assert.deepEqual(result.skipped, [
			{ candidate_id: ids[0], reason: "challenge" },
		]);
	}
});

test("website DNS lookup pins a public address and refuses special-use and mixed answers", async () => {
	const addresses = [
		["10.0.0.5", 4],
		["127.0.0.1", 4],
		["169.254.4.1", 4],
		["100.64.0.1", 4],
		["224.0.0.1", 4],
		["240.0.0.1", 4],
		["192.0.2.1", 4],
		["::1", 6],
		["::ffff:8.8.8.8", 6],
		["fc00::1", 6],
		["fe80::1", 6],
		["ff02::1", 6],
		["2001:db8::1", 6],
	] as const;
	const publicAnswer = { address: "8.8.8.8", family: 4 };
	for (const [address, family] of addresses) {
		const lookup = publicLookup(async () => [
			publicAnswer,
			{ address, family },
		]);
		await assert.rejects(
			new Promise((resolve, reject) => {
				lookup("practice.example.test", { all: true }, (error, result) =>
					error ? reject(error) : resolve(result),
				);
			}),
			/enrich_dns_refused/,
		);
	}
	const lookup = publicLookup(async (hostname) => {
		assert.equal(hostname, "practice.example.test");
		return [publicAnswer, { address: "2606:4700::1", family: 6 }];
	});
	const selected = await new Promise((resolve, reject) => {
		lookup("practice.example.test", { all: true }, (error, result) =>
			error ? reject(error) : resolve(result),
		);
	});
	assert.deepEqual(selected, [publicAnswer]);
});

test("only paid mode reads the enrolled queue and posts the provider's check", async () => {
	const calls: string[] = [];
	const request: typeof fetch = async (input, init) => {
		const url = new URL(String(input));
		calls.push(url.pathname + url.search);
		if (url.hostname !== "engine.example.test") {
			assert.equal(url.hostname, "api.millionverifier.com");
			assert.equal(url.searchParams.get("email"), "clinician@example.test");
			return Response.json({ result: "invalid" });
		}
		if (url.pathname.endsWith("/pending"))
			return Response.json({ emails: ["clinician@example.test"] });
		assert.partialDeepStrictEqual(JSON.parse(String(init?.body)), {
			checks: [
				{
					email: "clinician@example.test",
					provider: "millionverifier",
					status: "invalid",
				},
			],
		});
		return Response.json({ updated: 1 });
	};
	assert.equal(
		await runVerifyEmails({
			env: ENV,
			fetcher: request,
			now: () => NOW,
			upgrade: true,
		}),
		null,
	);
	assert.deepEqual(calls, []);
	const result = await runVerifyEmails({
		env: {
			...ENV,
			EMAIL_VERIFY_PROVIDER: "millionverifier",
			EMAIL_VERIFY_API_KEY: "test-api-key",
		},
		fetcher: request,
		sleep: async () => assert.fail("unexpected retry"),
		now: () => NOW,
		upgrade: true,
	});
	assert.deepEqual(result, {
		checked: 1,
		undecided: 0,
		receipt: { updated: 1 },
	});
	assert.equal(
		calls[0],
		"/jobs/lead-radar/email-checks/pending?upgrade=enrolled",
	);
	assert.equal(calls.length, 3);
});
