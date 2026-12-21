import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Hono } from "hono";
import pg from "pg";
import {
	answerNextRead,
	checkFields,
	hasToolCallMarkup,
	logFailure,
	Refusal,
	refuse,
} from "./answer.ts";
import type { DatabaseEnv } from "./reader.ts";
import worker from "./test-worker.ts";

function assertFailureLog(
	calls: readonly { arguments: unknown[] }[],
	expected: Record<string, unknown>,
) {
	assert.equal(calls.length, 1);
	const [call] = calls;
	assert(call);
	assert.equal(call.arguments.length, 1);
	const [line] = call.arguments;
	assert(typeof line === "string");
	assert.deepEqual(JSON.parse(line), { event: "engine_failure", ...expected });
}

async function responseReference(response: Response) {
	const body = await response.json();
	assert(body && typeof body === "object" && "correlation_id" in body);
	const id = body.correlation_id;
	assert(typeof id === "string");
	assert.match(id, /^[\da-f-]{36}$/);
	return id;
}

for (const [status, id] of [
	[500, "283ac897-c1b6-4cba-aee5-196bc1150222"],
	[503, undefined],
] as const) {
	test(`a ${status} refusal logs its response reference and route`, async (t) => {
		const warnings = t.mock.method(console, "warn", () => {});
		const path = "/results";
		const verb = "read-open-deals";
		const error = "unhandled_verb_failure";
		const router = new Hono().post(path, (c) =>
			refuse(c, new Refusal(status, error, { verb }), id),
		);
		const response = await router.request(`${path}?token=secret&name=Example`, {
			method: "POST",
		});
		assert.equal(response.status, status);
		const correlation_id = await responseReference(response);
		if (id) assert.equal(correlation_id, id);
		assertFailureLog(warnings.mock.calls, {
			correlation_id,
			status,
			error,
			method: "POST",
			path,
			verb,
		});
	});
}

test("client refusals do not log a server failure", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const errors = t.mock.method(console, "error", () => {});
	for (const status of [400, 404, 422] as const) {
		const router = new Hono().get("/results", (c) =>
			refuse(c, new Refusal(status, "invalid_number")),
		);
		assert.equal((await router.request("/results")).status, status);
	}
	assert.equal(warnings.mock.callCount(), 0);
	assert.equal(errors.mock.callCount(), 0);
});

test("a generic route logs an unmatched placeholder", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const error = "unhandled_verb_failure";
	const id = "283ac897-c1b6-4cba-aee5-196bc1150222";
	const router = new Hono().all("*", (c) => {
		logFailure(c, new Refusal(500, error), id);
		return c.body(null, 500);
	});
	await router.request("/abc1234?token=secret");
	assertFailureLog(warnings.mock.calls, {
		correlation_id: id,
		status: 500,
		error,
		method: "GET",
		path: "unmatched",
	});
});

for (const [status, kind] of [
	[500, "08006"],
	[503, "unknown"],
] as const) {
	test(`a ${status} read failure logs only its response reference and safe metadata`, async (t) => {
		const warnings = t.mock.method(console, "warn", () => {});
		const errors = t.mock.method(console, "error", () => {});
		const connect = t.mock.method(pg.Pool.prototype, "connect", async () => {
			throw Object.assign(new Error("SELECT private_note FROM example_deal"), {
				code: "08006",
			});
		});
		const path = "/deals";
		const verb = "read-open-deals";
		const router = new Hono<DatabaseEnv>().get(path, (c) => {
			c.set("partner", { slug: "fixture-partner", display: "Fixture Partner" });
			return answerNextRead(c, verb, async () => []);
		});
		const response = await router.request(
			`${path}?token=secret&name=Example`,
			undefined,
			status === 500
				? {
						DATABASE: { connectionString: "postgres://example.test/fixture" },
					}
				: {},
		);
		assert.equal(response.status, status);
		assert.equal(connect.mock.callCount(), status === 500 ? 1 : 0);
		const correlation_id = await responseReference(response);
		assert.equal(errors.mock.callCount(), 0);
		assertFailureLog(warnings.mock.calls, {
			correlation_id,
			status,
			error: "unhandled_verb_failure",
			method: "GET",
			path,
			verb,
			kind,
		});
	});
}

const signedIn = {
	fetch: async () =>
		Response.json({
			actor: { slug: "gate-partner", display: "Example Partner" },
			csrf_token: "made-up-csrf",
		}),
};

async function answered(path: string) {
	const response = await worker.request(
		`https://app.example.test/api/engine${path}`,
		{ headers: { Cookie: "__Host-example_session=made-up-session" } },
		{
			TEST_SESSION: signedIn,
			DATABASE: { connectionString: "postgres://made-up@127.0.0.1:1/none" },
		},
	);
	const { correlation_id: _, ...body } = (await response.json()) as Record<
		string,
		unknown
	>;
	return [response.status, body];
}

const markup = (fields: string[]) => [
	400,
	{
		error: "tool_call_markup_in_value",
		hint: "Remove tool-call markup from the named fields.",
		fields,
	},
];
const number = (field: string) => [
	400,
	{
		error: "invalid_number",
		hint: "Supply a numeric value for the named fields.",
		fields: [field],
	},
];
const vocabulary = (allowed: string[]) => [
	400,
	{
		error: "value_not_in_declared_vocabulary",
		hint: "Use a value from the field's documented vocabulary.",
		allowed_values: allowed,
		fields: ["workspace"],
	},
];
const generic = (status: number) => [
	status,
	{
		error: "unhandled_verb_failure",
		hint: "The operation failed. Quote the correlation_id when reporting it.",
	},
];
const read = (verb: string) => [
	500,
	{
		error: "unhandled_verb_failure",
		hint: "The operation failed. Quote the correlation_id when reporting it.",
		verb,
	},
];
const json = (value: unknown) => encodeURIComponent(JSON.stringify(value));

test("every read refuses tool-call markup and repeated fields as the old gate did", async () => {
	const warnings = mock.method(console, "warn", () => {});
	try {
		for (const [path, expected] of [
			[
				"/deals?account_client_id=x%3C%2Faccount_client_id%3E",
				markup(["account_client_id"]),
			],
			[
				"/deals?workspace=bogus&account_client_id=%3C%2Faccount_client_id%3E",
				vocabulary(["team", "national_account", "all"]),
			],
			[
				"/deals?workspace=team&workspace=team",
				vocabulary(["team", "national_account", "all"]),
			],
			["/deals/x%3C%2Fdeal%3E", markup(["deal"])],
			["/deals/Example?deal=x%3C%2Fdeal%3E", read("get-deal-room")],
			[
				"/client-fit?state=a%20%3Cparameter%20name%3D%22x%22%3E",
				markup(["state"]),
			],
			["/find?query=a%20%3C%2Finvoke%3E", markup(["query"])],
			["/find?query=quoted%20%60%3Cinvoke%3E%60%20prose", read("find")],
			["/recent-activity?query=Example&limit=5&limit=5", number("limit")],
			["/recent-activity?query=Example&query=Example", generic(422)],
			[
				"/leads?stage_history_cursor=%3C%2Fstage_history_cursor%3E",
				markup(["stage_history_cursor"]),
			],
			[`/leads?correspondence_cursor=${json({ id: "x</id>" })}`, markup([])],
			[
				`/leads?correspondence_cursor=${json({ id: "</correspondence_cursor>" })}`,
				generic(400),
			],
			["/leads?workspace=leads&workspace=leads", vocabulary(["leads"])],
			[
				"/quiet-follow-ups?owner_slug=%3C%2Fowner_slug%3E",
				markup(["owner_slug"]),
			],
			[
				"/quiet-follow-ups?lead_days=x&owner_slug=%3C%2Fowner_slug%3E",
				number("lead_days"),
			],
			["/quiet-follow-ups?lead_days=5&lead_days=5", number("lead_days")],
			["/quiet-follow-ups?owner_slug=a&owner_slug=a", generic(422)],
			[
				"/reasons-to-reach-out?before_id=%3C%2Fbefore_id%3E",
				markup(["before_id"]),
			],
			["/reasons-to-reach-out?before_id=9&before_id=9", generic(400)],
		] as const)
			assert.deepEqual(await answered(path), expected, path);
	} finally {
		warnings.mock.restore();
	}
});

// Expected answers are the old looksLikeToolCallMarkup's on the same input.
test("a close_ field's own closing tag drops the prefix once, as the old door's did", () => {
	for (const [field, value, refused] of [
		["close_outcome", "</outcome>", true],
		["close_outcome", "done </outcome> next", true],
		["close_outcome", "</close_outcome>", false],
		["close_", "</>", true],
		["close_", "</close_>", false],
		["close_close_x", "</close_x>", true],
		["close_close_x", "</x>", false],
		["close_close_x", "</close_close_x>", false],
		["CLOSE_outcome", "</outcome>", false],
		["CLOSE_outcome", "</CLOSE_outcome>", true],
		["Close_outcome", "</outcome>", false],
		["note_close_x", "</x>", false],
		["note_close_x", "</note_close_x>", true],
		["close_outcome", "", false],
		["close_outcome", "`<parameter` quoted", false],
		["close_outcome", "<parameter name", true],
	] as const)
		assert.equal(hasToolCallMarkup(field, value), refused, `${field} ${value}`);

	const marked = (field: string, value: string) =>
		checkFields(new URLSearchParams({ [field]: value }), [field], {
			objects: { filter: ["close_outcome"] },
		})?.extra.fields;
	assert.deepEqual(marked("close_outcome", "</outcome>"), ["close_outcome"]);
	assert.deepEqual(
		marked("filter", JSON.stringify({ close_outcome: "</outcome>" })),
		[],
	);
});
