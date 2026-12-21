import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { withSnapshot } from "../../scripts/test-database.ts";
import worker from "../test-worker.ts";

const signedIn = {
	fetch: async () =>
		Response.json({
			actor: { slug: "find-route-partner", display: "Example Partner" },
			csrf_token: "made-up-csrf",
		}),
};
const find = (search: string, connectionString: string) =>
	worker.request(
		`https://app.example.test/api/engine/find${search}`,
		{ headers: { Cookie: "__Host-example_session=made-up-session" } },
		{ TEST_SESSION: signedIn, DATABASE: { connectionString } },
	);

test("find refuses reserved fields, then unknown fields, then a missing query, before any read", async () => {
	const unread = "postgres://made-up@127.0.0.1:1/none";
	const refused = async (
		search: string,
		expected: Record<string, unknown>,
		status = 400,
	) => {
		const response = await find(search, unread);
		assert.equal(response.status, status);
		const { correlation_id, ...body } = (await response.json()) as {
			correlation_id: string;
		};
		assert.match(correlation_id, /^[0-9a-f-]{36}$/);
		assert.deepEqual(body, expected);
	};
	const unknown = {
		error: "unregistered_operation_fields",
		hint: "Remove fields outside the documented input.",
	};
	await refused("?query=Example&b=1&a=2&a=3&%24bad=4", {
		...unknown,
		fields: ["a", "b"],
	});
	await refused("?%24bad=1", { ...unknown, fields: [] });
	await refused(
		"?organization_tenant_id=x&a=1",
		{
			error: "caller_authority_field_forbidden",
			hint: "Remove caller-supplied authority fields.",
			fields: ["organization_tenant_id"],
		},
		403,
	);
	const missing = {
		error: "missing_required",
		hint: "Supply the named required fields from the tool's documented input.",
		fields: ["query"],
	};
	await refused("", missing);
	await refused("?query=", missing);
});

test("find reads the query untrimmed, and the first of a repeated query", () =>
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
				insert into app_user (id, slug) select id, 'find-route-partner' from p;
				insert into deal (name, owner_user_id)
					select 'Example Route Lease', id from app_user where slug = 'find-route-partner';
			`);
		} finally {
			await db.end();
		}
		const deals = async (search: string) => {
			const response = await find(search, url);
			assert.equal(response.status, 200);
			const found = (await response.json()) as { deals: { name: string }[] };
			return found.deals.map((d) => d.name);
		};
		assert.deepEqual(await deals("?query=Lease"), ["Example Route Lease"]);
		assert.deepEqual(await deals("?query=Lease%20"), []);
		assert.deepEqual(await deals("?query=+Route+"), ["Example Route Lease"]);
		assert.deepEqual(await deals("?query=&query="), ["Example Route Lease"]);
	}, process.env.TEST_COPY_SNAPSHOT));
