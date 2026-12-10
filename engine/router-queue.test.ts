import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "./next-door.ts";
import { routerQueue } from "./router-queue.ts";
import { doorTest } from "./test-door.ts";

const app = new Hono<NextSaveEnv>()
	.use("*", async (c, next) => {
		c.set("stamp", { job: "example", for_user: "example" });
		await next();
	})
	.route("/", routerQueue);

test("the router queue refuses repeated, unknown and malformed paging fields", async () => {
	for (const query of [
		"days=3&days=4",
		"limit=5&limit=6",
		"limit=0x20",
		"limit=1.5",
		"count=3",
		"after=wrong",
	]) {
		const response = await app.request(`/router-queue?${query}`, {}, {});
		assert.equal(response.status, 400, query);
	}
	assert.equal(
		(await app.request("/router-queue?days=3&limit=20", {}, {})).status,
		503,
	);
});

test("the router queue names the records on open steps, including closed deals and parties without deals", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const party = randomUUID();
	const openDeal = randomUUID();
	const closedDeal = randomUUID();
	await db.query(`
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'),
			('${party}', 'person', 'Example Contact');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true);
		insert into deal (id, name, owner_user_id) values
			('${openDeal}', 'Example Open Deal', '${owner}'),
			('${closedDeal}', 'Example Closed Deal', '${owner}');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${closedDeal}', '2026-01-01', 'closed');
		insert into next_step (owner_party_id, deal_id, party_id, what, due_on, created_at) values
			('${owner}', '${openDeal}', null, 'Send the example plan', '2026-01-05', '2026-01-02'),
			('${owner}', '${closedDeal}', null, 'Collect the example commission balance', null, '2026-01-03'),
			('${owner}', null, '${party}', 'Send the example survey', null, '2026-01-04');
	`);

	const [status, body] = await save(
		{ job: "mail_capture", for_user: "example" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.ok(Array.isArray(body.open_deals));
	assert.equal(body.open_deals.length, 1);
	assert.partialDeepStrictEqual(body.open_deals, [{ deal_id: openDeal }]);
	assert.partialDeepStrictEqual(body.open_steps, [
		{
			deal_id: openDeal,
			deal_name: "Example Open Deal",
			party_id: null,
			party_name: null,
			what: "Send the example plan",
			due_on: "2026-01-05",
		},
		{
			deal_id: closedDeal,
			deal_name: "Example Closed Deal",
			party_id: null,
			party_name: null,
		},
		{
			deal_id: null,
			deal_name: null,
			party_id: party,
			party_name: "Example Contact",
		},
	]);
});
