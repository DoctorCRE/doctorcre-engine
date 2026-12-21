import assert from "node:assert/strict";
import { once } from "node:events";
import { mock, type TestContext, test } from "node:test";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { z } from "zod";
import { withSnapshot } from "../../scripts/test-database.ts";
import {
	DEAL_BOARD_VERSION,
	DEAL_ITEMS_VERSION,
	DEAL_TIMELINE_VERSION,
	type DealBoard,
	type LegacyDealTimeline,
} from "../../shared/deals.ts";
import { activityDay } from "../../shared/plain-activity.ts";
import { PARTNERS } from "../clients/read.ts";
import type { DB } from "../database.d.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { readSnapshot } from "../reader.ts";
import { doorTest } from "../test-door.ts";
import { countDriverCalls } from "../test-driver-calls.ts";
import { readWithPlans } from "../test-read-plan.ts";
import worker from "../test-worker.ts";
import { readBoard } from "./board.ts";
import { readCaptureQueue } from "./capture-queue.ts";
import { readDealDetail } from "./detail.ts";
import {
	normalizeBoardPhase,
	OPEN_BOARD_PHASES,
	readNextBoard,
} from "./next-board.ts";
import { readFilingDeals, readHomeDeals } from "./next-read.ts";

const cookie = "__Host-example_session=made-up-session";
const signedIn = (slug: string) => ({
	fetch: async () =>
		Response.json({
			actor: { slug, display: "Example Partner" },
			csrf_token: "made-up-csrf",
		}),
});

const reads = [
	["/deals", "deal-room-board"],
	["/deals/Example", "get-deal-room"],
	["/deals/filing-options", "deal-room-board"],
	["/client-fit", "ideal-client-profile"],
	["/capture-queue", "capture-queue"],
	["/find?query=Example", "find"],
	["/invoices", "read-invoice-tracker"],
] as const;
const failedRead = (verb: string) => ({
	error: "unhandled_verb_failure",
	hint: "The operation failed. Quote the correlation_id when reporting it.",
	verb,
});

function checkedBody<T>(body: unknown, shape: z.ZodType<T>) {
	assert.deepEqual(body, shape.parse(body));
	return body;
}

async function refused(
	response: Response,
	status: number,
	expected: Record<string, unknown>,
): Promise<string> {
	assert.equal(response.status, status);
	const text = await response.text();
	const { correlation_id } = JSON.parse(text);
	assert.match(correlation_id, /^[0-9a-f-]{36}$/);
	const { error, ...rest } = expected;
	assert.equal(text, JSON.stringify({ error, correlation_id, ...rest }));
	return correlation_id;
}

async function seed(url: string) {
	// pg.Pool's end() resolves before its sockets close, and withSnapshot's
	// forced drop would then kill a still-open connection with an error nothing
	// listens for. Closing waits for every connection to end.
	const pool = new pg.Pool({ connectionString: url });
	const closed: Promise<unknown>[] = [];
	pool.on("connect", (client) => closed.push(once(client, "end")));
	const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
	const close = async () => {
		await db.destroy();
		await Promise.all(closed);
	};
	try {
		const actor = await db
			.insertInto("actor")
			.values({
				slug: "routes-agent",
				kind: "human",
				display_name: "Example A",
			})
			.returning("id")
			.executeTakeFirstOrThrow();
		const audit = { created_by: actor.id, updated_by: actor.id };
		await db
			.insertInto("contact_state")
			.values({ slug: "active", label: "Example", contactable: true, sort: 1 })
			.execute();
		await db
			.insertInto("client_status")
			.values({ slug: "routes-active", label: "Example active" })
			.execute();
		await db
			.insertInto("deal_type_ref")
			.values({ slug: "routes-lease", label: "Example lease", sort: 1 })
			.execute();
		await db
			.insertInto("deal_phase")
			.values({ slug: "routes-open", label: "Example open" })
			.execute();
		const party = (name: string) =>
			db
				.insertInto("party")
				.values({ kind: "person", name, ...audit })
				.returning("id")
				.executeTakeFirstOrThrow();
		const client = await db
			.insertInto("client")
			.values({
				party_id: (await party("Dr. Ada Example (Example Clinic)")).id,
				status: "routes-active",
				roster_ref: "C-9001",
				...audit,
			})
			.returning("id")
			.executeTakeFirstOrThrow();
		const deal = (name: string) =>
			db
				.insertInto("deal")
				.values({
					client_id: client.id,
					name,
					deal_type: "routes-lease",
					phase: "routes-open",
					...audit,
				})
				.returning("id")
				.executeTakeFirstOrThrow();
		const first = await deal("Example Route Deal");
		await deal("Example Route/Slash Deal");
		await deal("Example Twin Deal A");
		await deal("Example Twin Deal B");
		const other = await db
			.insertInto("actor")
			.values({
				slug: "routes-other",
				kind: "human",
				display_name: "Example B",
			})
			.returning("id")
			.executeTakeFirstOrThrow();
		const session = async (started_by: string) =>
			(
				await db
					.insertInto("deal_review_session")
					.values({ workspace_kind: "team", started_by })
					.returning("id")
					.executeTakeFirstOrThrow()
			).id;
		const sessions = {
			"routes-agent": await session(actor.id),
			"routes-other": await session(other.id),
		};
		await sql`with s as (insert into capture_session (nonce, device_id, actor_id,
			mode, started_at, consent_announced_at, session_token_hash, expires_at, state_at)
			values ('example-nonce', 'example-device', ${actor.id}, 'meeting', now(), now(),
			'example-hash', now() + interval '1 hour', now()) returning id)
			insert into capture_candidate (session_id, idempotency_key, batch_hash,
			item_index, kind, payload, evidence_quote, confidence)
			select id, 'example-key', 'example-batch', 0, 'next_step',
			${JSON.stringify({ deal: first.id })}, 'Example quote', 0.75 from s`.execute(
			db,
		);
		const survivor = await db
			.insertInto("client")
			.values({ party_id: (await party("Example Survivor")).id, ...audit })
			.returning("id")
			.executeTakeFirstOrThrow();
		return {
			deal: first.id,
			sessions,
			mergeClient: () =>
				db
					.updateTable("client")
					.set({ merged_into: survivor.id })
					.where("id", "=", client.id)
					.execute(),
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
}

test("the deals routes answer from one snapshot and refuse like the old system", async (t) => {
	await withSnapshot(async (url) => {
		const rows = await seed(url);
		const get = (path: string, slug = "routes-agent") =>
			worker.request(
				`https://app.example.test/api/engine${path}`,
				{ headers: { Cookie: cookie } },
				{ TEST_SESSION: signedIn(slug), DATABASE: { connectionString: url } },
			);
		const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
		try {
			await t.test(
				"a signed-in partner gets the board and the deal",
				async () => {
					for (const query of ["", "?workspace=team", "?workspace=all"]) {
						const response = await get(`/deals${query}`);
						assert.equal(response.status, 200);
						assert.equal(response.headers.get("Cache-Control"), "no-store");
						assert.match(
							response.headers.get("Server-Timing") ?? "",
							/^db;dur=\d/,
						);
						const workspace = new URLSearchParams(query).get("workspace");
						const board: unknown = await response.json();
						assert.partialDeepStrictEqual(board, {
							schema_version: DEAL_BOARD_VERSION,
							actor: "routes-agent",
						} satisfies Pick<DealBoard, "schema_version" | "actor">);
						if (!query)
							assert.partialDeepStrictEqual(board, {
								deals: [{ id: rows.deal }],
							});
						assert.deepEqual(
							board,
							plain(
								await readSnapshot(url, (db) =>
									readBoard(db, {
										partner: "routes-agent",
										workspace: workspace as "team" | null,
									}),
								),
							),
						);
					}
					const detail = await readSnapshot(url, (db) =>
						readDealDetail(db, rows.deal),
					);
					assert.ok(!("error" in detail));
					const response = await get(`/deals/${rows.deal}`);
					assert.equal(response.status, 200);
					assert.equal(response.headers.get("Cache-Control"), "no-store");
					assert.match(
						response.headers.get("Server-Timing") ?? "",
						/^db;dur=\d/,
					);
					const timeline: unknown = await response.json();
					assert.partialDeepStrictEqual(timeline, {
						deal_id: rows.deal,
						schema_version: DEAL_TIMELINE_VERSION,
						item_schema_version: DEAL_ITEMS_VERSION,
					} satisfies Pick<
						LegacyDealTimeline,
						"deal_id" | "schema_version" | "item_schema_version"
					>);
					assert.deepEqual(timeline, plain(detail));
					const slashed = await get(
						`/deals/${encodeURIComponent("Example Route/Slash Deal")}`,
					);
					assert.equal(slashed.status, 200);
					assert.equal(
						(await slashed.json<LegacyDealTimeline>()).name,
						"Example Route/Slash Deal",
					);
				},
			);

			await t.test("a signed-in partner gets the capture queue", async () => {
				const response = await get("/capture-queue");
				assert.equal(response.status, 200);
				assert.equal(response.headers.get("Cache-Control"), "no-store");
				const text = await response.text();
				assert.match(
					text,
					/"confidence":0\.75,"deal_name":"Example Route Deal"/,
				);
				assert.equal(
					text,
					JSON.stringify(await readSnapshot(url, readCaptureQueue)),
				);
			});

			await t.test(
				"a partner with no actor record is refused for every read",
				async () => {
					const expected = {
						error: "unauthenticated",
						hint: "The authenticated actor could not be resolved.",
					};
					await refused(await get("/deals", "no-such-partner"), 422, expected);
					await refused(
						await get(`/deals/${rows.deal}`, "no-such-partner"),
						422,
						expected,
					);
					for (const path of ["/capture-queue", "/invoices"])
						await refused(await get(path, "no-such-partner"), 422, expected);
				},
			);

			await t.test("bad board input refuses with the old payload", async () => {
				for (const workspace of ["", "everyone"])
					await refused(await get(`/deals?workspace=${workspace}`), 400, {
						error: "value_not_in_declared_vocabulary",
						hint: "Use a value from the field's documented vocabulary.",
						allowed_values: ["team", "national_account", "all"],
						fields: ["workspace"],
					});
				await refused(await get("/deals?account_client_id=not-a-uuid"), 400, {
					error: "database_refused_the_statement",
					hint: "The operation could not be completed. Quote the correlation_id when reporting it.",
				});
			});

			await t.test(
				"each partner's board carries their own open review session",
				async () => {
					for (const [slug, id] of Object.entries(rows.sessions)) {
						const board = await (await get("/deals", slug)).json<DealBoard>();
						assert.equal(board.open_session?.session_id, id);
					}
				},
			);

			await t.test(
				"each deal refusal maps to its status and old payload",
				async () => {
					await refused(await get("/deals/No%20Such%20Example"), 404, {
						error: "unhandled_verb_failure",
						hint: "The operation failed. Quote the correlation_id when reporting it.",
					});
					await refused(await get("/deals/"), 400, {
						error: "missing_required",
						hint: "Supply the named required fields from the tool's documented input.",
						fields: ["deal"],
					});
					await refused(await get("/deals/C-9001"), 422, {
						error: "not_a_deal",
						hint: "Choose a deal record, not a client or lead.",
					});
					const twins = await get("/deals/Example%20Twin");
					assert.equal(twins.status, 409);
					const { candidates, correlation_id, ...rest } = checkedBody(
						await twins.json(),
						z.looseObject({
							candidates: z.array(z.looseObject({ name: z.string() })),
							correlation_id: z.string(),
						}),
					);
					assert.match(correlation_id, /^[0-9a-f-]{36}$/);
					assert.deepEqual(rest, {
						error: "needs_disambiguation",
						hint: "Choose an exact record reference from the candidates before retrying.",
					});
					assert.deepEqual(candidates.map((c) => c.name).sort(), [
						"Example Twin Deal A",
						"Example Twin Deal B",
					]);
					assert.ok(candidates[0]);
					assert.deepEqual(candidates[0], {
						name: candidates[0].name,
						phase: "routes-open",
						client_ref: "C-9001",
					});
					await rows.mergeClient();
					await refused(await get(`/deals/${rows.deal}`), 404, {
						error: "not_found",
						hint: "The requested record was not found.",
					});
				},
			);
		} finally {
			await rows.close();
		}
	});
});

// Out of order, so the refusal must sort them.
const RESERVED = [
	"writes_records",
	"tenant",
	"actor",
	"call_models",
	"sponsoring_human_slug",
	"action_authority",
	"tenant_id",
	"profile",
	"organization_tenant_id",
	"capability",
	"write",
	"sponsor",
	"actions",
	"audience",
	"calls_models",
	"authorization_class",
	"human_slug",
	"identity",
	"runtime_principal",
	"action",
	"capabilities",
	"allowed_actions",
	"sponsoring_human_id",
	"authorization",
	"action_authorities",
];

test("the deal reads refuse reserved fields, then a bad workspace, then unknown fields, before any read", async () => {
	const warnings = mock.method(console, "warn", () => {});
	const get = (path: string) =>
		worker.request(
			`https://app.example.test/api/engine${path}`,
			{ headers: { Cookie: cookie } },
			{
				TEST_SESSION: signedIn("routes-agent"),
				DATABASE: { connectionString: "postgres://made-up@127.0.0.1:1/none" },
			},
		);
	const reserved = {
		error: "caller_authority_field_forbidden",
		hint: "Remove caller-supplied authority fields.",
	};
	const unknown = {
		error: "unregistered_operation_fields",
		hint: "Remove fields outside the documented input.",
	};
	const missingDeal = {
		error: "missing_required",
		hint: "Supply the named required fields from the tool's documented input.",
		fields: ["deal"],
	};
	const everyReserved = RESERVED.map((name) => `${name}=x`).join("&");
	try {
		for (const [path, documented, read] of [
			[
				"/deals",
				"workspace=team&account_client_id=x",
				failedRead("deal-room-board"),
			],
			["/deals/Example", "deal=x", failedRead("get-deal-room")],
			["/deals/", "deal=x", missingDeal],
			[
				"/client-fit",
				"vertical=x&city=x&state=x",
				failedRead("ideal-client-profile"),
			],
			["/capture-queue", "", failedRead("capture-queue")],
			["/invoices", "", failedRead("read-invoice-tracker")],
		] as const) {
			await refused(
				await get(`${path}?${documented}&b=1&a=2&a=3&%24bad=4`),
				400,
				{
					...unknown,
					fields: ["a", "b"],
				},
			);
			await refused(await get(`${path}?%24bad=1`), 400, {
				...unknown,
				fields: [],
			});
			await refused(await get(`${path}?b=1&tenant=x&actor=y&actor=z`), 403, {
				...reserved,
				fields: ["actor", "tenant"],
			});
			await refused(await get(`${path}?${everyReserved}`), 403, {
				...reserved,
				fields: [
					"action",
					"action_authorities",
					"action_authority",
					"actions",
					"actor",
					"allowed_actions",
					"audience",
					"authorization",
					"authorization_class",
					"call_models",
					"calls_models",
					"capabilities",
					"capability",
					"human_slug",
					"identity",
					"organization_tenant_id",
					"profile",
					"runtime_principal",
					"sponsor",
					"sponsoring_human_id",
				],
			});
			const passed = await get(`${path}?${documented}`);
			await refused(passed, path === "/deals/" ? 400 : 500, read);
		}
		await refused(await get("/deals?workspace=everyone&b=1&profile=x"), 403, {
			...reserved,
			fields: ["profile"],
		});
		await refused(await get("/deals?workspace=everyone&b=1"), 400, {
			error: "value_not_in_declared_vocabulary",
			hint: "Use a value from the field's documented vocabulary.",
			allowed_values: ["team", "national_account", "all"],
			fields: ["workspace"],
		});
	} finally {
		warnings.mock.restore();
	}
});

test("without a database binding every read answers 503", async () => {
	for (const [path, verb] of reads) {
		const response = await worker.request(
			`https://app.example.test/api/engine${path}`,
			{ headers: { Cookie: cookie } },
			{ TEST_SESSION: signedIn("routes-agent") },
		);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		await refused(response, 503, failedRead(verb));
	}
});

test("a request with no session is refused before any read", async () => {
	let sessionChecks = 0;
	for (const [path] of reads) {
		const response = await worker.request(
			`https://app.example.test/api/engine${path}`,
			{},
			{
				TEST_SESSION: {
					fetch: async () => {
						sessionChecks++;
						return Response.json({});
					},
				},
				DATABASE: { connectionString: "postgres://made-up@127.0.0.1:1/none" },
			},
		);
		assert.equal(response.status, 401);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		assert.equal(
			await response.text(),
			'{"error":"unauthorized","state":"sign_in_required"}',
		);
	}
	assert.equal(sessionChecks, 0);
});

test("a failed read answers a fixed body and logs no input", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	for (const [path, verb] of [
		[
			"/deals?account_client_id=0f0e0d0c-0b0a-4908-8706-050403020100",
			"deal-room-board",
		],
		["/deals/Secret%20Example%20Name", "get-deal-room"],
		...reads.slice(2),
	]) {
		const response = await worker.request(
			`https://app.example.test/api/engine${path}`,
			{ headers: { Cookie: cookie } },
			{
				TEST_SESSION: signedIn("routes-agent"),
				DATABASE: { connectionString: "postgres://made-up@127.0.0.1:1/none" },
			},
		);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const correlation_id = await refused(response, 500, failedRead(verb));
		assert.equal(warnings.mock.callCount(), 1);
		const args = warnings.mock.calls.at(0)?.arguments;
		assert(args && args.length === 1);
		const [line] = args;
		assert(typeof line === "string");
		const route =
			verb === "get-deal-room" ? "/deals/:deal{.+}" : path.split("?")[0];
		assert.deepEqual(JSON.parse(line), {
			event: "engine_failure",
			correlation_id,
			status: 500,
			error: "unhandled_verb_failure",
			method: "GET",
			path: `/api/engine${route}`,
			verb,
			kind: "Error",
		});
		warnings.mock.resetCalls();
	}
});

const boardId = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joeId = boardId(1);
const dellId = boardId(2);
const localClient = boardId(3);
const nationalLocation = boardId(4);
const nationalAccount = boardId(5);
const joeDeal = boardId(10);
const dellDeal = boardId(11);
const unplaced = boardId(12);
const parked = boardId(13);
const national = boardId(14);
const contactOnly = boardId(15);
const closed = boardId(16);
const step = boardId(17);
const arrived = boardId(18);
const lost = boardId(19);
const otherLocation = boardId(20);
const otherAccount = boardId(21);
const otherNational = boardId(22);
const nationalClosed = boardId(23);
const nationalLost = boardId(24);
const teamDeals = [joeDeal, dellDeal, unplaced, parked];
const teamBoard = "deals?workspace=team";
const localMetric =
	"ontology/metrics/open_deals?surface=local_deals&owner=all&shortcut=all";
const metricView = "next_partner.ontology_metric_definition";
const boardKeys = [
	"accounts",
	"actor",
	"closed_deals",
	"deals",
	"lost_deals",
	"open_session",
	"schema_version",
];
const openBoardKeys = [
	"accounts",
	"actor",
	"closed_counts",
	"deals",
	"open_session",
	"schema_version",
];

const boardRow = z.looseObject({ id: z.string() });
const boardShape = z.looseObject({
	actor: z.string(),
	deals: z.array(boardRow.extend({ name: z.string() })),
	closed_deals: z.array(boardRow).optional(),
	lost_deals: z.array(boardRow).optional(),
	closed_counts: z
		.object({ all: z.number(), by_owner: z.record(z.string(), z.number()) })
		.optional(),
	accounts: z.array(z.unknown()),
});

async function dealsBoardFixture(t: TestContext) {
	const fixture = doorTest();
	const { db, request } = fixture;
	await fixture.setup();
	t.after(async () => {
		await db.query("rollback");
		await fixture.cleanup();
	});

	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client'), ('client_contact', 'Client contact'),
			('national_account', 'National account');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('pending', 'Prospective Client'),
			('research', 'Research'), ('unplaced', 'Example unplaced'),
			('closed', 'Closed'), ('dead', 'Lost');
		insert into party (id, kind, name, how_found) values
			('${joeId}', 'person', 'Example Partner One', null),
			('${dellId}', 'person', 'Example Partner Two', null),
			('${localClient}', 'company', 'Example Local Client', 'referral'),
			('${nationalLocation}', 'company', 'Example National Location', 'referral'),
			('${nationalAccount}', 'company', 'Example National Account', null),
			('${boardId(6)}', 'person', 'Example Client Contact', null);
		insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true), ('${dellId}', 'dell', true);
		set local engine.job = '';
		set local engine.user_id = '${joeId}';
		insert into party_role (party_id, role) values
			('${localClient}', 'client'), ('${nationalLocation}', 'client'),
			('${nationalAccount}', 'national_account');
		insert into client (party_id) values ('${localClient}'), ('${nationalLocation}');
		insert into national_account (party_id) values ('${nationalAccount}');
		insert into client_brand (location_id, brand_id, started_on)
			values ('${nationalLocation}', '${nationalAccount}', '2020-01-01');
		insert into deal (id, name, owner_user_id, created_at, parking_reason) values
			('${joeDeal}', 'Example first local deal', '${joeId}', '2020-01-01', null),
			('${dellDeal}', 'Example second local deal', '${dellId}', '2020-01-01', null),
			('${unplaced}', 'Example unplaced deal', '${joeId}', '2020-01-01', null),
			('${parked}', 'Example parked deal', '${joeId}', '2020-01-01', 'client_paused'),
			('${national}', 'Example national deal', '${dellId}', '2020-01-01', null),
			('${contactOnly}', 'Example contact-only deal', '${joeId}', '2020-01-01', null),
			('${closed}', 'Example closed deal', '${dellId}', '2020-01-01', null);
		insert into deal_party (deal_id, party_id, role)
			select id, case when id = '${national}' then '${nationalLocation}'::uuid
				else '${localClient}'::uuid end, 'client'
			from deal where id <> '${contactOnly}';
		insert into deal_party (deal_id, party_id, role)
			values ('${contactOnly}', '${boardId(6)}', 'client_contact');
		insert into deal_phase_change (deal_id, phase, happened_at)
			select id, case id when '${joeDeal}' then 'research' when '${unplaced}' then 'unplaced'
				when '${closed}' then 'closed' else 'pending' end, '2020-01-02 12:00Z' from deal;
		insert into next_step (id, deal_id, owner_party_id, what)
			values ('${step}', '${joeDeal}', '${joeId}', 'Example request the survey');
		commit;
	`);

	const get = async (path: string, user = "joe") => {
		const response = await request(
			{ user },
			path,
			{ method: "GET" },
			{
				DEALS_READ_SCHEMA: "next",
			},
		);
		const body: unknown = await response.json();
		assert.equal(response.status, 200, JSON.stringify(body));
		return body;
	};
	const getBoard = async (path: string, user?: string) =>
		checkedBody(await get(path, user), boardShape);
	return { ...fixture, get, getBoard };
}

const publishOpenDealsRevisionTwo = `
	insert into ontology_revision (kind, key, version, label, definition, effective_on, reason)
		select kind, key, 2, label, definition, effective_on, 'Example definition revision'
		from ontology_revision where kind = 'metric' and key = 'open_deals' and version = 1;
	insert into ontology_metric (key, version, read_key, grain_key, scope_inputs, time_inputs,
		date_basis, unit, empty_result, scope_definitions)
		select key, 2, read_key, grain_key, scope_inputs, time_inputs, date_basis,
			unit, empty_result, scope_definitions
		from ontology_metric where key = 'open_deals' and version = 1;
	insert into ontology_source (kind, key, version, source_kind, reference)
		select kind, key, 2, source_kind, reference from ontology_source
		where kind = 'metric' and key = 'open_deals' and version = 1;
	update ontology_revision set status = 'proposed'
		where kind = 'metric' and key = 'open_deals' and version = 2;
	update ontology_revision set status = 'approved'
		where kind = 'metric' and key = 'open_deals' and version = 2;
	insert into ontology_release (key, effective_on)
		select 'example-open-deals-2', effective_on from ontology_release where key = 'open-deals-1';
	insert into ontology_release_revision (release_key, kind, key, version) values
		('example-open-deals-2', 'concept', 'deal', 1), ('example-open-deals-2', 'metric', 'open_deals', 2);
	update ontology_release set active = false where key = 'open-deals-1';
	update ontology_release set active = true where key = 'example-open-deals-2';
`;

function boardInventory(board: z.infer<typeof boardShape>) {
	return {
		open: board.deals.map(({ id }) => id).sort(),
		closed: (board.closed_deals ?? []).map(({ id }) => id).sort(),
		lost: (board.lost_deals ?? []).map(({ id }) => id).sort(),
		accounts: board.accounts,
	};
}

function accountCard(account_client_id: string, account_name: string) {
	return {
		account_client_id,
		account_name,
		account_owner: null,
		base_version: 0,
		account_client_ref: null,
		open_deals: 1,
		parked_deals: 0,
		attention_deals: 0,
		overdue_deals: 0,
		stale_deals: 1,
	};
}

const nationalCard = accountCard(nationalAccount, "Example National Account");

test("a signed-in partner can choose the exact roster owner for a suggested step", async (t) => {
	const { db, get, request, save } = await dealsBoardFixture(t);
	const otherUser = boardId(25);
	const activity = boardId(26);
	const proposal = boardId(27);
	await db.query(`begin;
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${joeId}';
		insert into party (id, kind, name) values ('${otherUser}', 'person', 'Example Other User');
		insert into app_user (id, slug) values ('${otherUser}', 'example-other-user');
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', '2020-01-02 12:00Z');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${joeDeal}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${activity}', 'example-roster@example.test', 'example-sender@example.test', 'Example follow-up', 'Example follow-up needed');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${joeId}');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, proposed_by_job, evidence, what, owner_party_id)
		values ('${proposal}', 'next_step', '${activity}', 'email', '${joeDeal}', 'mail_capture', 'Example follow-up needed', 'Example ask for the study', '${joeId}');
		commit;`);
	const route = "deals/step-owners";
	for (const user of ["joe", "dell"]) {
		assert.deepEqual(await get(route, user), [
			{ owner_party_id: dellId, slug: "dell", label: "Dell" },
			{ owner_party_id: joeId, slug: "joe", label: "Joe" },
		]);
	}
	const signedOut = await request({ user: "joe" }, route, {
		method: "GET",
		headers: { Cookie: "" },
	});
	assert.equal(signedOut.status, 401);
	assert.partialDeepStrictEqual(
		await save({ user: "joe" }, `${route}?owner=dell`, {}, "GET"),
		[400, { error: "unregistered_operation_fields" }],
	);
	const decide = (idempotency_key: string, owner_party_id: string) =>
		save({ user: "joe" }, `proposals/${proposal}/decision`, {
			idempotency_key,
			decision: "accept",
			edits: { owner_party_id },
		});
	assert.partialDeepStrictEqual(await decide(boardId(28), joeId), [
		409,
		{ error: "open_step_exists", next_step_id: step },
	]);
	assert.deepEqual(
		(await db.query("select status from proposal where id = $1", [proposal]))
			.rows,
		[{ status: "pending" }],
	);
	assert.partialDeepStrictEqual(await decide(boardId(29), dellId), [
		200,
		{ status: "accepted", created: { next_step_id: proposal } },
	]);
	assert.deepEqual(
		(
			await db.query("select owner_party_id from next_step where id = $1", [
				proposal,
			])
		).rows,
		[{ owner_party_id: dellId }],
	);
});

test("Deal holder badges include only proposals whose source the viewer can access", async (t) => {
	const { db, get, readerUrl, request } = await dealsBoardFixture(t);
	const [shared, privateMail, publicProposal, privateProposal] = [
		61, 62, 63, 64,
	].map(boardId);
	await db.query(`begin;
		set local engine.job = 'mail_capture'; set local engine.user_id = '${joeId}';
		insert into activity (id, kind, happened_at) values
			('${shared}', 'email', '2026-01-02T12:00Z'), ('${privateMail}', 'email', '2026-01-03T12:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
		select id, id || '@example.test', 'sender@example.test', 'Example plan', 'Please review the plan.'
		from activity where id in ('${shared}', '${privateMail}');
		insert into activity_about (activity_id, party_id) values
			('${shared}', '${localClient}'), ('${privateMail}', '${localClient}');
		insert into email_mailbox (activity_id, user_id) values
			('${shared}', '${joeId}'), ('${shared}', '${dellId}'), ('${privateMail}', '${joeId}');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, proposed_by_job, evidence, what)
		values ('${publicProposal}', 'next_step', '${shared}', 'email', '${joeDeal}',
			'mail_capture', 'Public example evidence', 'Review the shared plan'),
			('${privateProposal}', 'next_step', '${privateMail}', 'email', '${joeDeal}',
			'mail_capture', 'Private example evidence', 'Review the private plan');
		commit;`);
	const [firstPartner, secondPartner] = PARTNERS;
	const overviewCalls: number[] = [];
	const counted = async <T>(read: () => Promise<T>) => {
		const { result, calls } = await countDriverCalls(t, readerUrl, read);
		overviewCalls.push(calls);
		return result;
	};
	const detail = (user: (typeof PARTNERS)[number], deal = joeDeal) =>
		counted(async () =>
			checkedBody(
				await get(`deals/${deal}`, user),
				z.looseObject({
					proposal_ball_holders: z.array(z.unknown()),
					email_follow_ups: z.array(z.unknown()),
				}),
			),
		);
	const sharedBadge = {
		proposal_id: publicProposal,
		user_id: joeId,
		display_name: "Example Partner One",
		routing_revision: "0",
	};
	assert.deepEqual((await detail(firstPartner)).proposal_ball_holders, [
		sharedBadge,
		{ ...sharedBadge, proposal_id: privateProposal },
	]);
	const observer = await detail(secondPartner);
	assert.deepEqual(observer.proposal_ball_holders, [sharedBadge]);
	assert.deepEqual(observer.email_follow_ups, []);
	assert.equal(
		JSON.stringify(observer).includes("Private example evidence"),
		false,
	);
	const quiet = await detail(firstPartner, dellDeal);
	assert.deepEqual(
		[quiet.proposal_ball_holders, quiet.email_follow_ups],
		[[], []],
	);
	const missing = await counted(() =>
		request(
			{ user: firstPartner },
			`deals/${boardId(65)}`,
			{ method: "GET" },
			{ DEALS_READ_SCHEMA: "next" },
		),
	);
	assert.equal(missing.status, 404);
	assert.deepEqual(overviewCalls, [7, 7, 6, 6]);
});

test("filing options match the ordered open board for both partners", async (t) => {
	const { db, get, getBoard, request, readerUrl } = await dealsBoardFixture(t);
	const initial = await getBoard("deals");
	assert.deepEqual(await get("deals/filing-options"), {
		deals: initial.deals.map(({ id, name }) => ({ id, name })),
	});
	await db.query(`begin;
		set local engine.user_id = '${joeId}';
		insert into deal (id, name, owner_user_id) values ('${lost}', 'Example lost deal', '${joeId}');
		insert into deal_party (deal_id, party_id, role) values ('${lost}', '${localClient}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at, reason)
			values ('${lost}', 'dead', now(), 'Example no longer looking');
		update next_step set due_on = '2099-06-01', what = 'Call C-123' where id = '${step}';
		insert into next_step (deal_id, owner_party_id, what, due_on) values
			('${dellDeal}', '${dellId}', 'Example earlier step', '2099-03-01'),
			('${national}', '${joeId}', 'Example earliest step', '2099-02-01');
		insert into critical_date (deal_id, kind, due_on, source)
			values ('${joeDeal}', 'other', (now() at time zone 'America/Chicago')::date + 2, 'Example contract');
		commit;`);
	for (const user of ["joe", "dell"]) {
		const board = await getBoard("deals", user);
		const options = await get("deals/filing-options", user);
		assert.deepEqual(options, {
			deals: board.deals.map(({ id, name }) => ({ id, name })),
		});
		assert.deepEqual(
			board.deals.map(({ id }) => id),
			[joeDeal, national, dellDeal, parked, unplaced],
		);
		assert.ok(JSON.stringify(options).length < JSON.stringify(board).length);
	}
	const invalid = await request(
		{ user: "joe" },
		"deals/filing-options?workspace=team",
		{},
	);
	assert.equal(invalid.status, 400);
	const unknown = await request(
		{ user: "unknown" },
		"deals/filing-options",
		{},
	);
	assert.equal(unknown.status, 422);

	const board = await readWithPlans(
		readerUrl,
		joeId,
		(tx) => readNextBoard(tx, { partner: "joe" }),
		() => true,
	);
	const picker = await readWithPlans(
		readerUrl,
		joeId,
		readFilingDeals,
		() => true,
	);
	assert.equal(picker.queries.length, 1);
	assert.ok(picker.queries.length < board.queries.length);
	const heavy =
		/workflow_plan_for_deal|deal_plan_date|timeline|commission|deal_invoice|deal_state/i;
	assert.match(board.queries.map((q) => q.sql).join(" "), heavy);
	assert.doesNotMatch(picker.queries.map((q) => q.sql).join(" "), heavy);
	const buffers = (plans: typeof picker.plans) =>
		plans.reduce(
			(total, plan) =>
				total + plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
			0,
		);
	assert.ok(buffers(picker.plans) < buffers(board.plans));
	t.diagnostic(
		`Board and filing options: ${board.queries.length} vs ${picker.queries.length} queries, ${buffers(board.plans)} vs ${buffers(picker.plans)} shared buffers`,
	);
});

const glanceBoard = z.looseObject({
	deals: z.array(
		z.looseObject({
			id: z.string(),
			name: z.string(),
			owner: z.string(),
			phase: z.string().nullable(),
			workspace_kind: z.string(),
			operating_state: z.string(),
			open_actions: z.array(
				z.looseObject({
					description: z.string(),
					due_on: z.string().nullable(),
				}),
			),
			last_step: z
				.looseObject({
					summary: z.string().nullable(),
					occurred_at: z.string(),
				})
				.nullable(),
			last_touch: z.string().nullable(),
		}),
	),
});

test("Home reads open deal context and meeting choices without the board", async (t) => {
	const { db, get, request, readerUrl } = await dealsBoardFixture(t);
	const [solo, soloClient, call, note, meeting, imported] = [
		30, 31, 32, 33, 34, 35,
	].map(boardId);
	await db.query(`begin;
		set local engine.user_id = '${joeId}';
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into party (id, kind, name, how_found) values ('${soloClient}', 'company', 'Example Solo Client', 'referral');
		insert into party_role (party_id, role) values ('${soloClient}', 'client');
		insert into client (party_id) values ('${soloClient}');
		insert into deal (id, name, owner_user_id) values
			('${solo}', 'Example solo deal', '${dellId}'), ('${lost}', 'Example lost deal', '${joeId}');
		insert into deal_party (deal_id, party_id, role) values
			('${solo}', '${soloClient}', 'client'), ('${lost}', '${localClient}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at, reason) values
			('${solo}', 'negotiation', '2020-01-02 12:00Z', null),
			('${lost}', 'dead', '2020-01-03 12:00Z', 'Example no longer looking');
		insert into phase (slug, label) values ('Closed', 'Example imported closed');
		insert into deal (id, name, owner_user_id) values ('${imported}', 'Example imported deal', '${joeId}');
		insert into deal_party (deal_id, party_id, role) values ('${imported}', '${localClient}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${imported}', 'research', '2020-01-02 12:00Z');
		insert into imported_deal_board (deal_id, phase, phase_at) values ('${imported}', 'Closed', '2020-01-02 12:00Z');
		update next_step set what = '  Example request the survey  ' where id = '${step}';
		insert into next_step (deal_id, party_id, owner_party_id, what, due_on) values
			('${joeDeal}', null, '${dellId}', ' ', '2099-01-05'),
			(null, '${soloClient}', '${dellId}', 'Example call the solo client', '2099-02-01'),
			(null, '${localClient}', '${joeId}', 'Example shared client step', '2099-02-02');
		insert into activity (id, kind, happened_at, summary, reached) values
			('${call}', 'call', '2026-11-25 02:30Z', ' Example reviewed the plans. ', true),
			('${note}', 'note', '2026-11-26 12:00Z', 'Example private note', null),
			('${meeting}', 'meeting', '2026-11-20 15:00Z', null, null);
		insert into activity_about (activity_id, deal_id) values
			('${call}', '${joeDeal}'), ('${note}', '${joeDeal}'), ('${meeting}', '${dellDeal}');
		commit;`);

	const glance = (deal: z.infer<typeof glanceBoard>["deals"][number]) => {
		const column = normalizeBoardPhase(deal.phase);
		const action = deal.open_actions.find(({ description }) =>
			description.trim(),
		);
		const summary = deal.last_step?.summary?.trim();
		return {
			id: deal.id,
			name: deal.name,
			owner: deal.owner,
			phase:
				deal.workspace_kind === "team" &&
				OPEN_BOARD_PHASES.some((phase) => phase === column)
					? column
					: null,
			next: action
				? { text: action.description.trim(), due: action.due_on }
				: null,
			last:
				summary && deal.last_step
					? { text: summary, day: activityDay(deal.last_step.occurred_at) }
					: deal.last_touch && { text: null, day: deal.last_touch },
		};
	};
	for (const user of ["joe", "dell"]) {
		const board = checkedBody(await get("deals", user), glanceBoard);
		const home = await get("deals/home-context", user);
		assert.deepEqual(home, {
			deals: board.deals
				.filter(
					({ operating_state, phase }) =>
						operating_state === "active" && phase?.toLowerCase() !== "closed",
				)
				.map(glance)
				.sort((a, b) => a.name.localeCompare(b.name)),
		});
	}
	assert.deepEqual(await get("deals/home-context"), {
		deals: [
			{
				id: joeDeal,
				name: "Example first local deal",
				owner: "joe",
				phase: "research",
				next: { text: "Example request the survey", due: null },
				last: { text: "Example reviewed the plans.", day: "2026-11-24" },
			},
			{
				id: national,
				name: "Example national deal",
				owner: "dell",
				phase: null,
				next: null,
				last: null,
			},
			{
				id: dellDeal,
				name: "Example second local deal",
				owner: "dell",
				phase: "pending",
				next: null,
				last: { text: null, day: "2026-11-20" },
			},
			{
				id: solo,
				name: "Example solo deal",
				owner: "dell",
				phase: "negotiation",
				next: { text: "Example call the solo client", due: "2099-02-01" },
				last: null,
			},
			{
				id: unplaced,
				name: "Example unplaced deal",
				owner: "joe",
				phase: null,
				next: null,
				last: null,
			},
		],
	});

	const signedOut = await request({ user: "joe" }, "deals/home-context", {
		method: "GET",
		headers: { Cookie: "" },
	});
	assert.equal(signedOut.status, 401);
	const unknown = await request({ user: "unknown" }, "deals/home-context", {});
	assert.equal(unknown.status, 422);
	const extra = await request(
		{ user: "joe" },
		"deals/home-context?workspace=team",
		{},
	);
	assert.equal(extra.status, 400);

	const board = await readWithPlans(
		readerUrl,
		joeId,
		(tx) => readNextBoard(tx, { partner: "joe", workspace: "team" }),
		() => true,
	);
	const home = await readWithPlans(readerUrl, joeId, readHomeDeals, () => true);
	assert.equal(home.queries.length, 1);
	const buffers = (plans: typeof home.plans) =>
		plans.reduce(
			(total, plan) =>
				total + plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
			0,
		);
	assert.ok(buffers(home.plans) < buffers(board.plans) / 2);
	t.diagnostic(
		`Team board and Home deals: ${board.queries.length} vs ${home.queries.length} queries, ${buffers(board.plans)} vs ${buffers(home.plans)} shared buffers`,
	);
});

test("both partners get the published Local Deals count with the team board rows", async (t) => {
	const { db, get, getBoard } = await dealsBoardFixture(t);
	await db.query(`
		begin;
		set local engine.user_id = '${joeId}';
		${publishOpenDealsRevisionTwo}
		commit;
	`);
	const centralDay = async () =>
		(
			await db.query<{ day: string }>(
				"select (now() at time zone 'America/Chicago')::date::text as day",
			)
		).rows[0]?.day;

	for (const user of ["joe", "dell"]) {
		let day = await centralDay();
		let board = await getBoard(teamBoard, user);
		let metric = await get(localMetric, user);
		const after = await centralDay();
		// A request on each side of midnight would compare different business days.
		if (day !== after) {
			day = after;
			board = await getBoard(teamBoard, user);
			metric = await get(localMetric, user);
		}
		assert.deepEqual(
			metric,
			{
				key: "open_deals",
				surface: "local_deals",
				scope: { owner: "all", shortcut: "all" },
				business_day: day,
				count: 2,
				parked_count: 1,
				unit: "deals",
				revision: 2,
			},
			user,
		);
		assert.equal(board.actor, user);
		assert.deepEqual(
			boardInventory(board),
			{
				open: teamDeals,
				closed: [],
				lost: [],
				accounts: [nationalCard],
			},
			user,
		);
		assert.deepEqual(
			board.closed_counts,
			{ all: 1, by_owner: { dell: 1 } },
			user,
		);
		assert.partialDeepStrictEqual(board, {
			deals: [
				{
					id: joeDeal,
					owner: "joe",
					open_actions: [
						{
							id: step,
							owner: "joe",
							item_id: `next_action:${step}`,
							description: "Example request the survey",
							due_on: null,
						},
					],
					next_step_required: false,
				},
			],
		});
		assert.deepEqual(board.open_deals, metric, user);
	}
});

test("the board and metric use one PostgreSQL snapshot across a concurrent publication", async (t) => {
	const { db, getBoard, readerUrl } = await dealsBoardFixture(t);
	const reader = new URL(readerUrl).username;
	const query = pg.Client.prototype.query;
	type TransactionState = {
		pid: number;
		virtualxid: string;
		isolation: string;
		read_only: string;
	};
	const reads: { fields: string[]; transaction: TransactionState }[] = [];
	const observe = async (client: pg.Client, args: unknown[]) => {
		const result: pg.QueryResult = await Reflect.apply(query, client, args);
		if (result.command !== "SELECT") return result;
		const probe: pg.QueryResult<TransactionState> = await Reflect.apply(
			query,
			client,
			[
				`
			select pg_backend_pid() as pid, virtualxid,
				current_setting('transaction_isolation') as isolation,
				current_setting('transaction_read_only') as read_only
			from pg_locks where locktype = 'virtualxid' and granted and pid = pg_backend_pid()
		`,
			],
		);
		const [transaction] = probe.rows;
		assert.ok(transaction);
		reads.push({ fields: result.fields.map(({ name }) => name), transaction });

		// The first real SELECT has taken the reader's snapshot. Hold its result
		// until an independent connection commits the row and release together.
		if (reads.length === 1) {
			await db.query(`
				begin;
				set local engine.user_id = '${joeId}';
				insert into deal (id, name, owner_user_id, created_at)
					values ('${arrived}', 'Example newly eligible deal', '${joeId}', '2020-01-01');
				insert into deal_party (deal_id, party_id, role)
					values ('${arrived}', '${localClient}', 'client');
				insert into deal_phase_change (deal_id, phase, happened_at)
					values ('${arrived}', 'research', '2020-01-02 12:00Z');
				${publishOpenDealsRevisionTwo}
				commit;
			`);
		}
		return result;
	};
	const observer = t.mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			return this.user === reader
				? observe(this, args)
				: Reflect.apply(query, this, args);
		},
	);

	let before: Awaited<ReturnType<typeof getBoard>>;
	try {
		before = await getBoard(`${teamBoard}&include=all`);
	} finally {
		observer.mock.restore();
	}
	const after = await getBoard(`${teamBoard}&include=all`);
	const priorRows = {
		open: teamDeals,
		closed: [closed],
		lost: [],
		accounts: [nationalCard],
	};
	assert.deepEqual(boardInventory(before), priorRows);
	assert.deepEqual(boardInventory(after), {
		...priorRows,
		open: [...teamDeals, arrived],
	});
	const { transaction } = reads[0] ?? {};
	assert.ok(transaction?.virtualxid);
	assert.equal(transaction.isolation, "repeatable read");
	assert.equal(transaction.read_only, "on");
	for (const read of reads) assert.deepEqual(read.transaction, transaction);
	assert.ok(
		reads.some(({ fields }) =>
			["deals", "closed_deals", "lost_deals", "accounts"].every((field) =>
				fields.includes(field),
			),
		),
		"PostgreSQL read the open board rows",
	);
	assert.ok(
		reads.some(
			({ fields }) =>
				fields.includes("revision") && fields.includes("scope_definitions"),
		),
		"PostgreSQL did not read the active open-deals definition",
	);
	assert.ok(
		reads.every(
			({ fields }) =>
				!["owner", "phase", "operating_state"].every((field) =>
					fields.includes(field),
				),
		),
		"PostgreSQL reused the board rows for the Local Deals headline",
	);
	assert.partialDeepStrictEqual(before.open_deals, { count: 2, revision: 1 });
	assert.partialDeepStrictEqual(after.open_deals, { count: 3, revision: 2 });
});

const unavailableDefinitions = [
	{
		reason: "the definition view is absent",
		change: `drop view ${metricView}`,
		code: "42P01",
	},
	{
		reason: "the reader is denied SELECT on the definition view",
		change: `revoke select on ${metricView} from engine_reader`,
		code: "42501",
	},
	{
		reason: "no open-deals definition is active",
		change:
			"update ontology_release set active = false where key = 'open-deals-1'",
		code: null,
	},
];

for (const { reason, change, code } of unavailableDefinitions) {
	test(`the team board keeps all rows and cards when ${reason}`, async (t) => {
		const { db, getBoard } = await dealsBoardFixture(t);
		await db.query(`
			begin;
			set local engine.user_id = '${joeId}';
			insert into deal (id, name, owner_user_id)
				values ('${lost}', 'Example lost deal', '${dellId}');
			insert into deal_party (deal_id, party_id, role) values ('${lost}', '${localClient}', 'client');
			insert into deal_phase_change (deal_id, phase, happened_at, reason)
				values ('${lost}', 'dead', '2020-01-02 12:00Z', 'Example no longer looking');
			commit;
		`);
		const healthy = await getBoard(`${teamBoard}&include=all`);
		assert.deepEqual(boardInventory(healthy), {
			open: teamDeals,
			closed: [closed],
			lost: [lost],
			accounts: [nationalCard],
		});
		await db.query(change);
		await db.query("begin; set local role engine_reader");
		try {
			const definition = db.query(
				`select revision from ${metricView} where key = 'open_deals'`,
			);
			if (code) await assert.rejects(definition, { code });
			else assert.deepEqual((await definition).rows, []);
		} finally {
			await db.query("rollback");
		}
		const degraded = await getBoard(`${teamBoard}&include=all`);
		assert.deepEqual(boardInventory(degraded), boardInventory(healthy));
		assert.deepEqual(degraded.open_deals, { status: "unavailable" });
		assert.partialDeepStrictEqual(healthy.open_deals, {
			count: 2,
			parked_count: 1,
			revision: 1,
		});
	});
}

test("only the next-schema team board adds the metric across the signed-in workspace reads", async (t) => {
	const { db, getBoard, request, connectionString, readerUrl } =
		await dealsBoardFixture(t);
	await db.query(`
		begin;
		set local engine.user_id = '${joeId}';
		insert into party (id, kind, name, how_found) values
			('${otherLocation}', 'company', 'Example Other Location', 'referral'),
			('${otherAccount}', 'company', 'Example Other Account', null);
		insert into party_role (party_id, role) values
			('${otherLocation}', 'client'), ('${otherAccount}', 'national_account');
		insert into client (party_id) values ('${otherLocation}');
		insert into national_account (party_id) values ('${otherAccount}');
		insert into client_brand (location_id, brand_id, started_on)
			values ('${otherLocation}', '${otherAccount}', '2020-01-01');
		insert into deal (id, name, owner_user_id, created_at)
			values ('${otherNational}', 'Example other national deal', '${dellId}', '2020-01-01'),
				('${nationalClosed}', 'Example national closed deal', '${dellId}', '2020-01-01'),
				('${nationalLost}', 'Example national lost deal', '${dellId}', '2020-01-01');
		insert into deal_party (deal_id, party_id, role) values
			('${otherNational}', '${otherLocation}', 'client'),
			('${nationalClosed}', '${otherLocation}', 'client'),
			('${nationalLost}', '${otherLocation}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at, reason) values
			('${otherNational}', 'pending', '2020-01-02 12:00Z', null),
			('${nationalClosed}', 'closed', '2020-01-02 12:00Z', null),
			('${nationalLost}', 'dead', '2020-01-02 12:00Z', 'Example no longer looking');

		insert into public.actor (id, slug, kind, display_name)
			values ('${joeId}', 'joe', 'human', 'Example Partner One');
		insert into public.contact_state (slug, label, contactable, sort)
			values ('active', 'Example active', true, 1);
		insert into public.client_type (slug, label) values ('national_account', 'Example account');
		insert into public.party (id, kind, name, org_id, created_by, updated_by) values
			('${localClient}', 'org', 'Example Legacy Client', null, '${joeId}', '${joeId}'),
			('${nationalAccount}', 'org', 'Example Legacy Account', null, '${joeId}', '${joeId}'),
			('${nationalLocation}', 'org', 'Example Legacy Location', '${nationalAccount}', '${joeId}', '${joeId}');
		insert into public.client (id, party_id, client_type, created_by, updated_by) values
			('${localClient}', '${localClient}', null, '${joeId}', '${joeId}'),
			('${nationalAccount}', '${nationalAccount}', 'national_account', '${joeId}', '${joeId}'),
			('${nationalLocation}', '${nationalLocation}', null, '${joeId}', '${joeId}');
		insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Example lease', 1);
		insert into public.deal_phase (slug, label) values ('research', 'Example research');
		insert into public.deal (id, name, client_id, deal_type, phase, owner, created_by, updated_by) values
			('${joeDeal}', 'Example legacy local deal', '${localClient}', 'lease', 'research', 'joe', '${joeId}', '${joeId}'),
			('${national}', 'Example legacy national deal', '${nationalLocation}', 'lease', 'research', 'joe', '${joeId}', '${joeId}');
		commit;
	`);

	const legacy = async (path: string) => {
		const response = await worker.request(
			`https://engine.example.test/api/engine/${path}`,
			{ headers: { Cookie: cookie } },
			{ TEST_SESSION: signedIn("joe"), DATABASE: { connectionString } },
		);
		assert.equal(response.status, 200);
		return checkedBody(await response.json(), boardShape);
	};
	const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
	for (const [path, workspace, open] of [
		["deals", "all", [joeDeal, national]],
		["deals?workspace=all", "all", [joeDeal, national]],
		[teamBoard, "team", [joeDeal]],
		["deals?workspace=national_account", "national_account", [national]],
	] as const) {
		const board = await legacy(path);
		assert.deepEqual(Object.keys(board).sort(), boardKeys, path);
		assert.deepEqual(boardInventory(board).open, open, path);
		assert.deepEqual(
			board,
			plain(
				await readSnapshot(connectionString, (tx) =>
					readBoard(tx, { partner: "joe", workspace }),
				),
			),
		);
	}

	const accounts = [
		nationalCard,
		accountCard(otherAccount, "Example Other Account"),
	];
	const defaultBoard = await getBoard("deals");
	const allBoard = await getBoard("deals?workspace=all");
	assert.deepEqual(defaultBoard, allBoard);
	assert.deepEqual(Object.keys(defaultBoard).sort(), openBoardKeys);
	assert.deepEqual(defaultBoard.closed_counts, {
		all: 2,
		by_owner: { dell: 2 },
	});
	const fullAllBoard = await getBoard("deals?workspace=all&include=all");
	for (const [
		board,
		workspace,
		account_client_id,
		open,
		closedIds,
		lostIds,
	] of [
		[
			fullAllBoard,
			"all",
			null,
			[...teamDeals, national, otherNational],
			[closed, nationalClosed],
			[nationalLost],
		],
		[
			await getBoard("deals?workspace=national_account&include=all"),
			"national_account",
			null,
			[national, otherNational],
			[nationalClosed],
			[nationalLost],
		],
		[
			await getBoard(
				`deals?workspace=national_account&account_client_id=${nationalAccount}&include=all`,
			),
			"national_account",
			nationalAccount,
			[national],
			[],
			[],
		],
	] as const) {
		assert.deepEqual(Object.keys(board).sort(), boardKeys);
		assert.deepEqual(boardInventory(board), {
			open,
			closed: closedIds,
			lost: lostIds,
			accounts,
		});
		assert.deepEqual(
			board,
			plain(
				await nextPartnerRead(readerUrl, "joe", (tx) =>
					readNextBoard(tx, {
						partner: "joe",
						workspace,
						account_client_id,
						include: "all",
					}),
				),
			),
		);
	}

	const closedOnly = await getBoard("deals?workspace=all&include=closed");
	assert.deepEqual(closedOnly.deals, []);
	assert.deepEqual(closedOnly.closed_deals, fullAllBoard.closed_deals);
	assert.equal(closedOnly.lost_deals, undefined);
	assert.deepEqual(closedOnly.accounts, []);

	const lostOnly = await getBoard("deals?workspace=all&include=lost");
	assert.deepEqual(lostOnly.deals, []);
	assert.equal(lostOnly.closed_deals, undefined);
	assert.deepEqual(lostOnly.lost_deals, fullAllBoard.lost_deals);
	assert.deepEqual(lostOnly.accounts, []);

	const badInclude = await request(
		{ user: "joe" },
		"deals?include=bogus",
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(badInclude.status, 400);

	const { open_deals, ...team } = await getBoard(teamBoard);
	assert.deepEqual(Object.keys(team).sort(), openBoardKeys);
	assert.deepEqual(boardInventory(team), {
		open: teamDeals,
		closed: [],
		lost: [],
		accounts,
	});
	assert.deepEqual(team.closed_counts, { all: 1, by_owner: { dell: 1 } });
	assert.partialDeepStrictEqual(open_deals, {
		count: 2,
		parked_count: 1,
		revision: 1,
	});

	const teamForAccount = await getBoard(
		`${teamBoard}&account_client_id=${nationalAccount}`,
	);
	assert.deepEqual(boardInventory(teamForAccount), {
		open: [],
		closed: [],
		lost: [],
		accounts,
	});
	assert.deepEqual(teamForAccount.open_deals, open_deals);
});

test("signed-in Calendar List scopes cursors and rereads the exact typed source for Open beside", async (t) => {
	const { db, request, save } = await dealsBoardFixture(t);
	const sourceId = step;
	await db.query(`begin;
		set local engine.user_id = '${joeId}';
		update next_step set due_on = '2099-06-01' where id = '${sourceId}';
		insert into critical_date (id, deal_id, kind, due_on, source)
		values ('${sourceId}', '${joeDeal}', 'other', '2099-06-01', 'Example contract');
		update critical_date set status = 'open' where id = '${sourceId}';
		commit;`);
	const path = "calendar/list";
	const caller = { user: "joe" };
	const get = (query = "") => save(caller, path + query, {}, "GET");
	assert.equal(
		(await request(caller, path, { headers: { Cookie: "" } })).status,
		401,
	);
	for (const query of [
		"owner=wrong",
		"group=time&group=deal",
		"cursor=broken",
		"limit=0",
		"source=next_step:wrong",
		"unexpected=1",
	]) {
		assert.equal((await get(`?${query}`))[0], 400, query);
	}

	const [status, first] = await get("?owner=joe&group=deal&limit=1");
	assert.equal(status, 200);
	assert.equal(first.schema_version, "calendar-list.v1");
	assert.ok(typeof first.next_cursor === "string");
	const cursor = first.next_cursor;
	for (const query of ["owner=dell&group=deal", "owner=joe&group=time"]) {
		assert.partialDeepStrictEqual(await get(`?${query}&cursor=${cursor}`), [
			409,
			{ error: "invalid_field_value", reason: "cursor_scope_changed" },
		]);
	}
	const [freshStatus, fresh] = await get("?owner=joe&group=deal&limit=1");
	assert.equal(freshStatus, 200);
	assert.deepEqual(fresh.items, first.items);

	for (const kind of ["next_step", "critical_date"]) {
		const source = `${kind}:${sourceId}`;
		const [exactStatus, exact] = await get(`?source=${source}`);
		assert.equal(exactStatus, 200);
		assert.deepEqual(exact.next_cursor, null);
		assert.partialDeepStrictEqual(exact.items, [
			{
				id: sourceId,
				source_kind: kind,
				record_kind: "deal",
				record_id: joeDeal,
				beside: `deal:${joeDeal}`,
				beside_source: source,
			},
		]);
		assert.equal((await get(`?owner=dell&source=${source}`))[0], 404);
		assert.equal((await get(`?cursor=${cursor}&source=${source}`))[0], 400);
	}
});
