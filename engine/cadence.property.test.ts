import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { Hono } from "hono";
import { z } from "zod";
import { cadence } from "./cadence.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { copyTest } from "./test-copy.ts";

const options = { seed: 20261205, numRuns: 25 };
const vendors = Array.from(
	{ length: 12 },
	(_, index) =>
		`00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
);
const page = z.object({
	items: z.array(z.object({ id: z.string() })),
	next_cursor: z.string().nullable(),
});

test("cadence cursor pages partition the vendor list in UUID order", async (t) => {
	const { db, connectionString, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into job values ('cadence', 'Example cadence');
		insert into role values ('vendor', 'Vendor');
	`);
	await db.query(
		`with parties as (
			insert into party (id, kind, name)
			select id, 'company', 'Example Vendor' from unnest($1::uuid[]) as input(id)
			returning id
		)
		insert into party_role (party_id, role) select id, 'vendor' from parties`,
		[vendors.toReversed()],
	);
	await db.query("commit");
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("stamp", { job: "cadence" });
		await next();
	});
	app.route("/", cadence);

	await fc.assert(
		fc.asyncProperty(
			fc.integer({ min: 1, max: vendors.length + 1 }),
			async (limit) => {
				let after: string | null = null;
				for (let start = 0; start < vendors.length; start += limit) {
					const params = new URLSearchParams({
						collection: "vendors",
						limit: String(limit),
					});
					if (after !== null) params.set("after", after);
					const response = await app.request(
						`/cadence?${params}`,
						{},
						{
							DATABASE: { connectionString },
						},
					);
					assert.equal(response.status, 200);
					const expected = vendors.slice(start, start + limit);
					const cursor =
						start + limit < vendors.length ? (expected.at(-1) ?? null) : null;
					const { items, next_cursor } = page.parse(await response.json());
					assert.deepEqual(
						items.map(({ id }) => id),
						expected,
					);
					assert.equal(next_cursor, cursor);
					after = next_cursor;
				}
			},
		),
		options,
	);
});
