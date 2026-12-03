import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { evidenceCandidate } from "../../scripts/deal-data-hydration/evidence.ts";
import {
	compareCandidate,
	digest,
	insertCandidate,
} from "../../scripts/deal-data-hydration/reconcile.ts";
import { hydrationFixture } from "./reconcile.test.ts";

test("the importer registers only verified file bytes and preserves version identity", async (t) => {
	const { db, fixture, deal } = await hydrationFixture(t);
	await fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('lease', 'Lease');
		commit`);
	const contents = Buffer.from("Synthetic signed terms");
	const id = randomUUID();
	const fact = {
		kind: "file",
		deal,
		id,
		source: { kind: "attachment", record: id, revision: "snapshot" },
		vacancy: "reviewed file",
		fileKind: "lease",
		name: "Sample lease",
		key: "sample/file",
		contentType: "application/pdf",
		sha256: digest(contents),
		bytes: contents.length,
		version: 1,
		supersedes: null,
		note: null,
	};
	const file = {
		sha256: fact.sha256,
		bytes: contents.length,
		contentType: fact.contentType,
	};
	const good = evidenceCandidate(fact, async () => file, [fact]);
	const missing = evidenceCandidate(fact, async () => null, [fact]);
	const wrong = evidenceCandidate(fact, async () => ({ ...file, bytes: 1 }), [
		fact,
	]);
	await db.transaction().execute(async (tx) => {
		assert.equal(
			(await compareCandidate(tx, missing, "local")).state,
			"unresolved",
		);
		assert.equal(
			(await compareCandidate(tx, wrong, "local")).state,
			"unresolved",
		);
		assert.equal((await compareCandidate(tx, good, "local")).state, "insert");
	});
	await fixture.db.query(
		"select set_config('engine.job', 'old_system', false)",
	);
	await db.transaction().execute(async (tx) => {
		await import("kysely").then(({ sql }) =>
			sql`set local engine.job = 'old_system'`.execute(tx),
		);
		await insertCandidate(tx, good);
		assert.equal(
			(await compareCandidate(tx, good, "local")).state,
			"already_present",
		);
	});
});
