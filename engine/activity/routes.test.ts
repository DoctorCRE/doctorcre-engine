import assert from "node:assert/strict";
import { test } from "node:test";
import { doorTest } from "../test-door.ts";
import worker from "../test-worker.ts";

const signedIn = {
	fetch: async () =>
		Response.json({
			actor: { slug: "activity-route-partner", display: "Example Partner" },
			csrf_token: "made-up-csrf",
		}),
};
const recent = (search: string, connectionString: string) =>
	worker.request(
		`https://app.example.test/api/engine/recent-activity${search}`,
		{ headers: { Cookie: "__Host-example_session=made-up-session" } },
		{ TEST_SESSION: signedIn, DATABASE: { connectionString } },
	);
const refusal = async (response: Response) => {
	const { correlation_id, ...body } = (await response.json()) as {
		correlation_id: string;
	};
	assert.match(correlation_id, /^[0-9a-f-]{36}$/);
	return [response.status, body];
};

test("bad input is refused in the old door's order, before any read", async () => {
	const unread = "postgres://made-up@127.0.0.1:1/none";
	const refused = async (search: string) =>
		refusal(await recent(search, unread));
	const unknown = (fields: string[]) => [
		400,
		{
			error: "unregistered_operation_fields",
			hint: "Remove fields outside the documented input.",
			fields,
		},
	];
	const markup = (field: string) => [
		400,
		{
			error: "tool_call_markup_in_value",
			hint: "Remove tool-call markup from the named fields.",
			fields: [field],
		},
	];
	const number = [
		400,
		{
			error: "invalid_number",
			hint: "Supply a numeric value for the named fields.",
			fields: ["limit"],
		},
	];
	const missing = [
		400,
		{
			error: "missing_required",
			hint: "Supply the named required fields from the tool's documented input.",
			fields: ["query"],
		},
	];
	const generic = [
		422,
		{
			error: "unhandled_verb_failure",
			hint: "The operation failed. Quote the correlation_id when reporting it.",
		},
	];
	assert.deepEqual(
		await refused("?query=Example&b=1&a=2&%24x=3"),
		unknown(["a", "b"]),
	);
	assert.deepEqual(await refused("?limit=x&extra=1"), unknown(["extra"]));
	assert.deepEqual(
		await refused("?query=a%3C%2Fquery%3E&limit=x"),
		markup("query"),
	);
	assert.deepEqual(
		await refused("?query=a%60%3Cinvoke%0A%60"),
		markup("query"),
	);
	assert.deepEqual(await refused("?limit=%3C%2Flimit%3E"), markup("limit"));
	assert.deepEqual(await refused("?limit=abc"), number);
	assert.deepEqual(await refused("?query=Example&limit=%20"), number);
	assert.deepEqual(await refused("?query="), missing);
	assert.deepEqual(await refused("?query=%20%20"), generic);
	assert.deepEqual(await refused(`?query=${"a".repeat(201)}`), generic);
	for (const limit of ["0", "51", "2.5"])
		assert.deepEqual(await refused(`?query=Example&limit=${limit}`), generic);
});

test("Recent Activity trims the query and finds a deal in next", async (t) => {
	const { db, setup, cleanup, request } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = "00000000-0000-4000-8000-000000000001";
	const deal = "00000000-0000-4000-8000-000000000002";
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Lease', '${owner}');
	`);
	const response = await request(
		{ user: "joe" },
		"recent-activity?query=%20example%20LEASE%20&limit=5",
		{ method: "GET" },
	);
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		state: "completed",
		query: "example LEASE",
		catch_up: { subject: { type: "deal", id: deal } },
	});
});
