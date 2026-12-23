import assert from "node:assert/strict";
import { test } from "node:test";
import { doorTest } from "../test-door.ts";
import worker from "../test-worker.ts";

const CORRELATION = "0b3c2a6e-1d4f-4a5b-9c8d-7e6f5a4b3c2d";
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const unread = "postgres://made-up@127.0.0.1:1/none";

const get = (
	search: string,
	{ slug = "joe", database = unread as string | null, method = "GET" } = {},
) =>
	worker.request(
		`https://app.example.test/api/engine/clients${search}`,
		{
			method,
			headers: {
				Cookie: "__Host-example_session=made-up-session",
				"x-correlation-id": ` ${CORRELATION.toUpperCase()} `,
			},
		},
		{
			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug, display: "Example Partner" },
						csrf_token: "made-up-csrf",
					}),
			},
			...(database ? { DATABASE: { connectionString: database } } : {}),
		},
	);

async function body(response: Response) {
	const text = await response.text();
	return { status: response.status, text, json: JSON.parse(text) };
}

test("the client directory describes the recorded client and deal status", async (t) => {
	const { db, setup, cleanup, request } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${id(1)}', 'person', 'Joe Example');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'joe', true);
		commit;`);
	const answer = await request(
		{ user: "joe" },
		"clients?contract=vendor-directory.v2",
		{ method: "GET" },
		{},
	);
	assert.equal(answer.status, 200);
	assert.partialDeepStrictEqual(await answer.json(), {
		recorded_field_note: "Reflects client deals and recorded status.",
		source: { safe_explanation: "Live database read; valid 60s." },
	});
});

test("the client list refuses bad inputs with the old bodies, in the old order", async () => {
	const invalid = (detail: object) => ({ error: "QUERY_INVALID", detail });
	const cases: [string, number, object, object?][] = [
		["?b=1&scope=x", 400, invalid({ parameter: "b", reason: "unsupported" })],
		[
			"?territory=x",
			400,
			invalid({ parameter: "territory", reason: "unsupported" }),
		],
		["?viewer=dell&scope=x", 403, { error: "AUTHORIZATION_REFUSED" }],
		[
			"?contract=vendor-directory.v3",
			400,
			invalid({ parameter: "contract", reason: "unsupported_value" }),
		],
		[
			"?page=0&scope=all",
			400,
			invalid({ parameter: "scope", reason: "unsupported_value" }),
		],
		[
			`?q=${"x".repeat(81)}`,
			400,
			invalid({ parameter: "q", reason: "too_long", limit: 80 }),
		],
		["?q=a%01b", 400, invalid({ parameter: "q", reason: "malformed" })],
		[
			"?owner=example",
			400,
			invalid({ parameter: "owner", reason: "unsupported_value" }),
		],
		[
			"?sort=relationship",
			400,
			invalid({ parameter: "sort", reason: "unsupported_value" }),
		],
		["?page=01", 400, invalid({ parameter: "page", reason: "malformed" })],
		[
			"?page=201",
			400,
			invalid({ parameter: "page", reason: "out_of_bounds", limit: 200 }),
		],
		[
			"?status=-x&type=any",
			400,
			invalid({ parameter: "status", reason: "malformed" }),
		],
		["?type=a%20b", 400, invalid({ parameter: "type", reason: "malformed" })],
		[
			"?pipeline=none",
			400,
			invalid({ parameter: "pipeline", reason: "unsupported_value" }),
		],
		["?scope=x", 503, { error: "DEPENDENCY_UNAVAILABLE" }, { database: null }],
		[
			"?scope=x",
			400,
			invalid({ parameter: "scope", reason: "unsupported_value" }),
			{ slug: "example" },
		],
		["", 403, { error: "AUTHORIZATION_REFUSED" }, { slug: "example" }],
		["?viewer=joe&q=%20&page=", 503, { error: "DEPENDENCY_UNAVAILABLE" }],
	];
	for (const [search, status, expected, options] of cases) {
		const answer = await body(await get(search, options));
		assert.deepEqual(
			[answer.status, answer.text],
			[status, JSON.stringify(expected)],
			search,
		);
	}
});

test("a client's details refuse bad paths and inputs with the old bodies, in the old order", async () => {
	const invalid = (detail: object) => ({ error: "QUERY_INVALID", detail });
	const notFound = { error: "not_found" };
	const cases: [string, number, object, object?][] = [
		["/", 404, notFound],
		["/example", 404, notFound],
		[`/${id(1)}x`, 404, notFound],
		[`/${id(1)}/history`, 404, notFound],
		[`/${id(1).slice(0, -1)}%31`, 404, notFound, { database: null }],
		[`/${id(1).replace("-", "%2D")}`, 404, notFound, { database: null }],
		["/example", 404, notFound, { database: null, slug: "example" }],
		[`/${id(1)}`, 503, { error: "DEPENDENCY_UNAVAILABLE" }, { database: null }],
		[
			`/${id(1)}?scope=mine`,
			400,
			invalid({ parameter: "scope", reason: "unsupported" }),
		],
		[
			`/${id(1)}?viewer=dell&contract=x`,
			403,
			{ error: "AUTHORIZATION_REFUSED" },
		],
		[
			`/${id(1)}?contract=vendor-directory.v4`,
			400,
			invalid({ parameter: "contract", reason: "unsupported_value" }),
		],
		[
			`/${id(1)}?contract=x`,
			400,
			invalid({ parameter: "contract", reason: "unsupported_value" }),
			{ slug: "example" },
		],
		[`/${id(1)}`, 403, { error: "AUTHORIZATION_REFUSED" }, { slug: "example" }],
		[
			`/${id(1)}?viewer=joe&contract=`,
			503,
			{ error: "DEPENDENCY_UNAVAILABLE" },
		],
	];
	for (const [path, status, expected, options] of cases) {
		const answer = await body(await get(path, options));
		assert.deepEqual(
			[answer.status, answer.text],
			[status, JSON.stringify(expected)],
			path,
		);
	}
});
