import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { listReadyDocWork, rejectDocWork } from "./doc-work-decisions.ts";
import { nextTransaction } from "./next-connection.ts";
import { runNextSave, stampNextSave } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";
import { doorTest } from "./test-door.ts";

test("concurrent decisions settle one ready item once and replay only the winning key", async (t) => {
	const { db, setup, cleanup, writerUrl } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const id = randomUUID();
	const event = randomUUID();
	const stamp = { user: "partner_a" };
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', '${stamp.user}', true);
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${event}', 'example-work', 'weekly_practice_list', '${owner}', 'practice', '${owner}', 'example-version');
		insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents, title, why_now, finished_at)
			values ('${id}', '${event}', '${owner}', 'ready', 60, 0, 'Review work', 'Example reason', now());
	`);
	const list = await nextTransaction(writerUrl, "job", async (tx) => {
		await stampNextSave(tx, stamp);
		return listReadyDocWork(tx);
	});
	const item = list.items[0];
	assert.ok(item);
	const decide = (idempotency_key: string) => {
		const args = {
			id,
			idempotency_key,
			version: item.version,
			reason: "not_needed",
			note: null,
		} as const;
		return runNextSave(
			writerUrl,
			{ stamp, verb: "doc-work-reject", args, partnerReceipt: true },
			(tx) => rejectDocWork(tx, args),
		);
	};
	const keys = [randomUUID(), randomUUID()];
	const results = await Promise.allSettled(keys.map(decide));
	const winner = results.findIndex((r) => r.status === "fulfilled");
	assert.ok(winner >= 0);
	const settled = results[winner];
	const refused = results[1 - winner];
	assert.ok(settled?.status === "fulfilled");
	assert.ok(refused?.status === "rejected");
	assert.ok(refused.reason instanceof SaveRefusal);
	assert.equal(refused.reason.refusal.extra.error, "changed");
	assert.deepEqual(await decide(keys[winner] as string), {
		replayed: true,
		...settled.value,
	});
	assert.equal(
		(
			await db.query(
				"select from doc_preference_signal where signal = 'rejected_work'",
			)
		).rowCount,
		1,
	);
	assert.equal(
		(await db.query("select from save_receipt where verb = 'doc-work-reject'"))
			.rowCount,
		1,
	);
});
