import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { withSnapshot } from "../../scripts/test-database.ts";
import worker from "../test-worker.ts";

const signedIn = {
	fetch: async () =>
		Response.json({
			actor: { slug: "leads-route-partner", display: "Example Partner" },
			csrf_token: "made-up-csrf",
		}),
};
const request = (path: string) => (search: string, connectionString: string) =>
	worker.request(
		`https://app.example.test/api/engine/${path}${search}`,
		{ headers: { Cookie: "__Host-example_session=made-up-session" } },
		{ TEST_SESSION: signedIn, DATABASE: { connectionString } },
	);
const board = request("leads");
const quiet = request("quiet-follow-ups");
const counts = request("leads/counts");
const callList = request("leads/call-list");

async function refusal(response: Response) {
	const { correlation_id, ...body } = (await response.json()) as {
		correlation_id: string;
	};
	assert.match(correlation_id, /^[0-9a-f-]{36}$/);
	return [response.status, body];
}

const reserved = {
	error: "caller_authority_field_forbidden",
	hint: "Remove caller-supplied authority fields.",
};

const generic = {
	error: "unhandled_verb_failure",
	hint: "The operation failed. Quote the correlation_id when reporting it.",
};

test("the Call list takes its owner from the signed-in session", async () => {
	assert.deepEqual(
		await refusal(
			await callList("?owner_slug=joe", "postgres://made-up@127.0.0.1:1/none"),
		),
		[
			400,
			{
				error: "unregistered_operation_fields",
				hint: "Remove fields outside the documented input.",
				fields: ["owner_slug"],
			},
		],
	);
	await withSnapshot(async (url) => {
		assert.deepEqual(await refusal(await callList("", url)), [
			422,
			{
				error: "unauthenticated",
				hint: "The authenticated actor could not be resolved.",
			},
		]);
	}, process.env.TEST_COPY_SNAPSHOT);
});

test("lead counts take no fields and answer only a known partner", () =>
	withSnapshot(async (url) => {
		assert.deepEqual(
			await refusal(
				await counts("?owner_slug=joe", "postgres://made-up@127.0.0.1:1/none"),
			),
			[
				400,
				{
					error: "unregistered_operation_fields",
					hint: "Remove fields outside the documented input.",
					fields: ["owner_slug"],
				},
			],
		);
		assert.deepEqual(await refusal(await counts("", url)), [
			422,
			{
				error: "unauthenticated",
				hint: "The authenticated actor could not be resolved.",
			},
		]);
		const db = new pg.Client({
			connectionString: url,
			options: "-c search_path=next",
		});
		await db.connect();
		try {
			await db.query(`select set_config('engine.job', 'old_system', false);
				with p as (insert into party (kind, name) values ('person', 'Example Partner') returning id)
				insert into app_user (id, slug) select id, 'leads-route-partner' from p;
				insert into how_found (slug, label) values ('referral', 'Referral'), ('inbound', 'Inbound');
				insert into role (slug, label) values ('lead', 'Lead');
				insert into stage (role, slug, label) values ('lead', 'new', 'New');
				with p as (insert into party (kind, name, how_found)
					values ('person', 'Example', 'referral') returning id)
				insert into party_role (party_id, role, stage, created_at)
					select id, 'lead', 'new', '2020-01-01' from p;
				with p as (insert into party (kind, name, how_found)
					values ('person', 'Example Inbound', 'inbound') returning id)
				insert into party_role (party_id, role, stage)
					select id, 'lead', 'new' from p`);
		} finally {
			await db.end();
		}
		const response = await counts("", url);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			schema_version: "lead-counts.v1",
			new_from_email: 0,
			follow_ups_late: 1,
			outreach_active: 0,
			hot_leads: 1,
			engaged: 0,
			etl_sent: 0,
		});
		const groupPath = "/api/engine/leads?workspace=leads&group=hot-leads";
		const anonymous = await worker.request(
			`https://app.example.test${groupPath}`,
			{},
			{
				TEST_SESSION: signedIn,
				DATABASE: { connectionString: url },
			},
		);
		assert.equal(anonymous.status, 401);
		const grouped = await board("?workspace=leads&group=hot-leads", url);
		assert.equal(grouped.status, 200);
		const result = (await grouped.json()) as { leads: { name: string }[] };
		assert.deepEqual(
			result.leads.map(({ name }) => name),
			["Example Inbound"],
		);
		for (const group of ["unknown", "hot-leads&group=engaged"])
			assert.equal(
				(await board(`?workspace=leads&group=${group}`, url)).status,
				400,
			);
	}, process.env.TEST_COPY_SNAPSHOT));

test("quiet follow-ups refuse reserved fields, then unknown fields, then bad numbers, then a bad owner, before any read", async () => {
	const unread = "postgres://made-up@127.0.0.1:1/none";
	const refused = async (search: string) =>
		refusal(await quiet(search, unread));
	assert.deepEqual(await refused("?lead_days=x&b=1&tenant=1&actor=2&actor=3"), [
		403,
		{ ...reserved, fields: ["actor", "tenant"] },
	]);
	const unknown = {
		error: "unregistered_operation_fields",
		hint: "Remove fields outside the documented input.",
	};
	assert.deepEqual(await refused("?lead_days=x&b=1&a=2&a=3&%24bad=4"), [
		400,
		{ ...unknown, fields: ["a", "b"] },
	]);
	const number = (field: string) => [
		400,
		{
			error: "invalid_number",
			hint: "Supply a numeric value for the named fields.",
			fields: [field],
		},
	];
	assert.deepEqual(
		await refused("?vendor_days=x&lead_days=x"),
		number("lead_days"),
	);
	assert.deepEqual(await refused("?lead_days="), number("lead_days"));
	assert.deepEqual(await refused("?lead_days=Infinity"), number("lead_days"));
	assert.deepEqual(await refused("?vendor_days=%20"), number("vendor_days"));
	assert.deepEqual(await refused("?vendor_days=1&owner_slug=%20"), [
		422,
		generic,
	]);
	assert.deepEqual(await refused(`?owner_slug=${"a".repeat(101)}`), [
		422,
		generic,
	]);
});

test("quiet follow-ups answer with the old cadence, date text and refusals", () =>
	withSnapshot(async (url) => {
		const db = new pg.Client({
			connectionString: url,
			options: "-c search_path=next",
		});
		await db.connect();
		try {
			await db.query(`select set_config('engine.job', 'old_system', false);
				with p as (insert into party (kind, name) values ('person', 'Example Partner') returning id)
				insert into app_user (id, slug) select id, 'leads-route-partner' from p;
				insert into how_found (slug, label) values ('referral', 'Referral');
				insert into role (slug, label) values ('lead', 'Lead');
				insert into stage (role, slug, label) values ('lead', 'new', 'New')`);
			await db.query(`with p as (
					insert into party (kind, name, how_found) values ('person', 'Example', 'referral') returning id),
				r as (insert into party_role (party_id, role, stage, owner_user_id)
					select p.id, 'lead', 'new', u.id from p, app_user u),
				o as (insert into outside_id (source, value, party_id)
					select 'old_system_lead', id::text, id from p)
				insert into next_step (id, party_id, what, due_on)
					select md5('old_system:lead:' || id || ':follow_up')::uuid, id, 'Imported lead follow-up', '2020-01-05' from p`);
			const answered = async (search: string) => {
				const response = await quiet(search, url);
				assert.equal(response.status, 200);
				return (await response.json()) as {
					cadence: unknown;
					proposals: {
						next_action_date: string;
						due_on: string;
						owner: string;
					}[];
				};
			};
			const plain = await answered("");
			assert.deepEqual(plain.cadence, { lead_days: 45, vendor_days: 90 });
			assert.deepEqual(
				plain.proposals.map((p) => [p.next_action_date, p.due_on, p.owner]),
				[["2020-01-05", "2020-01-05", "leads-route-partner"]],
			);
			assert.deepEqual((await answered("?owner_slug=nobody")).proposals, []);
			// The old system checked neither whole numbers nor the 1 to 365 range.
			assert.deepEqual(
				(await answered("?lead_days=%2030%20&vendor_days=0&owner_slug=nobody"))
					.cadence,
				{ lead_days: 30, vendor_days: 0 },
			);
			assert.deepEqual(await refusal(await quiet("?lead_days=2.5", url)), [
				400,
				{
					error: "database_refused_the_statement",
					hint: "The operation could not be completed. Quote the correlation_id when reporting it.",
				},
			]);
			assert.deepEqual(
				await refusal(await quiet("?lead_days=99999999999", url)),
				[500, { ...generic, verb: "quiet-follow-ups" }],
			);
			await db.query(`with p as (
					insert into party (kind, name, how_found)
						select 'person', 'Example', 'referral' from generate_series(1, 1000)
						returning id)
				insert into party_role (party_id, role, stage, owner_user_id, created_at)
					select p.id, 'lead', 'new', u.id, '2020-01-01' from p, app_user u`);
			assert.deepEqual(await refusal(await quiet("", url)), [422, generic]);
		} finally {
			await db.end();
		}
	}, process.env.TEST_COPY_SNAPSHOT));

test("the board refuses reserved fields, then a bad workspace, then unknown fields, then a malformed or leadless cursor, before any read", async () => {
	const unread = "postgres://made-up@127.0.0.1:1/none";
	const refused = async (search: string) =>
		refusal(await board(search, unread));
	assert.deepEqual(await refused("?workspace=deals&b=1&profile=x"), [
		403,
		{ ...reserved, fields: ["profile"] },
	]);
	assert.deepEqual(await refused("?workspace=deals&b=1"), [
		400,
		{
			error: "value_not_in_declared_vocabulary",
			hint: "Use a value from the field's documented vocabulary.",
			allowed_values: ["leads"],
			fields: ["workspace"],
		},
	]);
	assert.deepEqual(await refused("?workspace=leads&b=1&a=2&%24bad=3"), [
		400,
		{
			error: "unregistered_operation_fields",
			hint: "Remove fields outside the documented input.",
			fields: ["a", "b"],
		},
	]);
	assert.deepEqual(await refused("?stage_history_cursor=12"), [400, generic]);
	assert.deepEqual(await refused("?correspondence_cursor="), [400, generic]);
	const lead = "workspace=leads&lead_id=00000000-0000-4000-8000-000000000001";
	const id = "00000000-0000-4000-8000-000000000002";
	for (const cursor of [
		"not-json",
		"12",
		JSON.stringify([id, "2026-03-01T12:00:00Z"]),
		JSON.stringify({ id, occurred_at: "2026-03-01T12:00:00Z", extra: 1 }),
		JSON.stringify({ id: "not-a-uuid", occurred_at: "2026-03-01T12:00:00Z" }),
		JSON.stringify({ id, occurred_at: "2026-02-30T12:00:00Z" }),
		JSON.stringify({ id, occurred_at: "2026-03-01 12:00:00Z" }),
		JSON.stringify({ id, occurred_at: "2026-03-01T12:00:00.1234567Z" }),
	])
		assert.deepEqual(
			await refused(
				`?${lead}&correspondence_cursor=${encodeURIComponent(cursor)}`,
			),
			[400, generic],
			cursor,
		);
	for (const cursor of ["", "-1", "9223372036854775808", `{"id":"${id}"}`])
		assert.deepEqual(
			await refused(
				`?${lead}&stage_history_cursor=${encodeURIComponent(cursor)}`,
			),
			[400, generic],
			cursor,
		);
	assert.deepEqual(await refused(`?lead_id=${id}&stage_history_cursor=12`), [
		400,
		generic,
	]);
	assert.deepEqual(
		await refused("?workspace=leads&lead_id=&stage_history_cursor=12"),
		[400, generic],
	);
});

test("the lead detail pages correspondence by its returned cursor", () =>
	withSnapshot(async (url) => {
		const db = new pg.Client({
			connectionString: url,
			options: "-c search_path=next",
		});
		await db.connect();
		try {
			await db.query(`
				select set_config('engine.job', 'old_system', false);
				with p as (insert into party (kind, name) values ('person', 'Example Partner') returning id)
				insert into app_user (id, slug) select id, 'leads-route-partner' from p;
				insert into how_found (slug, label) values ('referral', 'Referral');
				insert into role (slug, label) values ('lead', 'Lead');
				insert into stage (role, slug, label) values ('lead', 'new', 'New');
			`);
			const {
				rows: [lead],
			} = await db.query<{ id: string }>(`
				with p as (insert into party (kind, name, how_found) values ('company', 'Example Route Lead', 'referral') returning id),
				r as (insert into party_role (party_id, role, stage) select id, 'lead', 'new' from p),
				a as (insert into activity (kind, happened_at, summary)
					select 'call', '2026-03-01 12:00:00.5+00'::timestamptz - n * interval '1 minute', 'Example call'
					from generate_series(1, 101) n returning id),
				links as (insert into activity_about (activity_id, party_id) select a.id, p.id from a, p)
				select id from p
			`);
			assert.ok(lead);
			type Opened = {
				detail: {
					id: string;
					correspondence: { id: string }[];
					correspondence_page: { next_cursor: object | null };
				} | null;
			};
			const open = async (params: URLSearchParams) => {
				const response = await board(`?${params}`, url);
				assert.equal(response.status, 200);
				return (await response.json()) as Opened;
			};
			const requested = lead.id.toUpperCase();
			const params = new URLSearchParams({
				workspace: "leads",
				lead_id: requested,
			});
			const first = (await open(params)).detail;
			assert.equal(first?.id, requested);
			assert.equal(first.correspondence.length, 100);
			const cursor = first.correspondence_page.next_cursor;
			assert.deepEqual(cursor, {
				occurred_at: "2026-03-01T10:20:00.5+00:00",
				id: first.correspondence.at(-1)?.id,
			});
			params.set("correspondence_cursor", JSON.stringify(cursor));
			const last = (await open(params)).detail;
			assert.equal(last?.correspondence.length, 1);
			assert.equal(last.correspondence_page.next_cursor, null);
		} finally {
			await db.end();
		}
	}, process.env.TEST_COPY_SNAPSHOT));

test("the retired Territory read returns 404", async () => {
	const response = await request("territory-state-board")(
		"?unused=1",
		"postgres://made-up@127.0.0.1:1/none",
	);
	assert.equal(response.status, 404);
});
