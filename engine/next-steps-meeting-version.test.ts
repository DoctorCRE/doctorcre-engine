import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { doorTest } from "./test-door.ts";

test("a matching meeting checks the observed step version before returning its insertion receipt", async () => {
	const { db, setup, cleanup, save } = doorTest();
	const alex = "00000000-0000-4000-8000-000000000001";
	const deal_id = "00000000-0000-4000-8000-000000000010";
	const caller = { job: "agent", for_user: "alex" };
	const path = "/jobs/next-steps";
	const meeting = {
		deal_id,
		meeting_ref: "a1b2c3d4e5f60708",
		what: "Send the example site plan",
	};

	await setup();
	try {
		await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example');
			insert into app_user (id, slug) values ('${alex}', 'alex');
			insert into deal (id, name, owner_user_id) values ('${deal_id}', 'Example Deal', '${alex}');
			commit;`);
		const [created, first] = await save(caller, path, {
			...meeting,
			idempotency_key: randomUUID(),
		});
		assert.equal(created, 201, JSON.stringify(first));
		const { next_step_id, change_id } = first;
		assert.equal(typeof next_step_id, "string");
		assert.equal(typeof change_id, "number");

		const [edited, edit] = await save(
			caller,
			`${path}/${next_step_id}/changes`,
			{
				idempotency_key: randomUUID(),
				seen_change_id: change_id,
				what: "Send the updated example site plan",
			},
		);
		assert.equal(edited, 200, JSON.stringify(edit));
		assert.equal(typeof edit.change_id, "number");
		assert.notEqual(edit.change_id, change_id);

		const replacement = {
			...meeting,
			idempotency_key: randomUUID(),
			replaces: "current",
		};
		for (const seen_current_step of [null, { next_step_id, change_id }]) {
			assert.partialDeepStrictEqual(
				await save(caller, path, { ...replacement, seen_current_step }),
				[409, { error: "version_conflict", current_version: edit.change_id }],
			);
		}

		const current = {
			...replacement,
			seen_current_step: { next_step_id, change_id: edit.change_id },
		};
		assert.deepEqual(await save(caller, path, current), [201, first]);
		assert.deepEqual(await save(caller, path, current), [
			201,
			{ ...first, replayed: true },
		]);
		const { rows } = await db.query(
			"select id, what, status, source_ref from next_step",
		);
		assert.deepEqual(rows, [
			{
				id: next_step_id,
				what: "Send the updated example site plan",
				status: "open",
				source_ref: "meeting:a1b2c3d4e5f60708",
			},
		]);
	} finally {
		await cleanup();
	}
});
