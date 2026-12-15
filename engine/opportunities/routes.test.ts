import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "../next-door.ts";
import { weeklyFixture as f, opportunityDatabase } from "./fixture.ts";
import { opportunityRoutes } from "./routes.ts";

test("refuses sign-out, non-Monday reads, held and wrong-owner drafts, and keeps comparison human-send only", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: new Date(f.at) });
	const database = await opportunityDatabase(t);
	const app = new Hono<
		NextSaveEnv & {
			Variables: {
				partner: { slug: string; app_user_id: string; display: string };
			};
		}
	>();
	app.use("*", async (c, next) => {
		const actor = c.req.header("Example-Partner");
		if (actor === "avery" || actor === "blake") {
			c.set("partner", { slug: actor, app_user_id: f[actor], display: actor });
		}
		await next();
	});
	app.route("/api/engine", opportunityRoutes);
	const binding = { connectionString: database.connectionString };
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const request = (path: string, actor?: string, body?: object) =>
		app.request(
			`/api/engine/opportunities/${path}`,
			{
				headers: {
					...(actor ? { "Example-Partner": actor } : {}),
					"Content-Type": "application/json",
				},
				...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
			},
			env,
		);

	assert.equal((await request("week")).status, 403);
	assert.equal((await request("week?week_of=2026-12-15", "avery")).status, 400);
	assert.equal((await request("week?week_of=2026-12-14", "avery")).status, 200);
	const path = (id: string) => `profile/${id}/comparison`;
	const input = {
		idempotency_key: randomUUID(),
		deliverable: "Second-location comparison",
		seen_revision: null,
		subject: "Space comparison",
		body: "Would a comparison of the two locations help?",
	};
	assert.equal((await request(path(f.bayou), "blake", input)).status, 404);
	assert.equal((await request(path(f.harbor), "blake", input)).status, 404);
	assert.equal(
		(await request(path(f.harbor), "lead_radar", input)).status,
		403,
	);
	const preview = await request(
		`${path(f.harbor)}?deliverable=Second-location+comparison`,
		"avery",
	);
	assert.equal(preview.status, 200, await preview.clone().text());
	assert.match(
		await preview.text(),
		/Gulf Breeze.*Navarre.*Needed from the practice/,
	);
	const saved = await request(path(f.harbor), "avery", input);
	assert.equal(saved.status, 200, await saved.clone().text());
	assert.equal(
		(
			await request(path(f.harbor), "avery", {
				...input,
				idempotency_key: randomUUID(),
			})
		).status,
		409,
	);
	const { rows } = await database.db.query(`
		select dispatchable, requires_human_send, approved,
			(select count(*)::int from lead_outreach_send) as sends,
			(select count(*)::int from lead_opportunity_review) as trial_reviews
		from lead_contact_draft
	`);
	assert.deepEqual(rows, [
		{
			dispatchable: false,
			requires_human_send: true,
			approved: false,
			sends: 0,
			trial_reviews: 0,
		},
	]);
});
