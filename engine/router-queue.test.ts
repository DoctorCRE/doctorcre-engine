import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "./next-door.ts";
import { routerQueue } from "./router-queue.ts";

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
