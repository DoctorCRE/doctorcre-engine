import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { dispatchDocSkillPush } from "./doc-skill-push.ts";
import { workingDocTurn } from "./test-doc-skill-update.ts";
import { doorTest } from "./test-door.ts";

test("Doc skill push leaves eligible events unreserved without a sink", async () => {
	const fixture = doorTest();
	await fixture.setup();
	try {
		const owner = randomUUID();
		await fixture.db.query(`begin; set local engine.job = 'old_system';
			insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
			insert into app_user (id, slug) values ('${owner}', 'joe');
			insert into user_preference (user_id, time_zone, push_to_device) values ('${owner}', 'UTC', true);
			commit;`);
		const turn = await workingDocTurn(
			fixture.db,
			fixture.writerUrl,
			owner,
			"deal",
		);
		assert.equal(await turn.finish("result"), 204);
		const bindings = {
			DATABASE_WRITER: { connectionString: fixture.writerUrl },
		};
		await dispatchDocSkillPush(bindings);
		const { rows } = await fixture.db.query(
			"select event_key, reserved_at from doc_skill_push_event where user_id = $1",
			[owner],
		);
		assert.deepEqual(rows, [{ event_key: turn.turn_id, reserved_at: null }]);
		const delivered: unknown[] = [];
		await dispatchDocSkillPush({
			...bindings,
			DOC_SKILL_PUSH: {
				deliver: async (event) => {
					delivered.push(event);
				},
			},
		});
		assert.deepEqual(delivered, [
			{
				user_id: owner,
				event_key: turn.turn_id,
				kind: "doc_skill_result",
				title: "Doc's result is ready",
				open_url: `/doc-chats?chat=${turn.conversation_id}&turn=${turn.turn_id}`,
				doc_skill: {
					target: turn.target,
					conversation_id: turn.conversation_id,
					turn_id: turn.turn_id,
				},
			},
		]);
	} finally {
		await fixture.db.query("rollback");
		await fixture.cleanup();
	}
});
