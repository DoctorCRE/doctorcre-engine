import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { linkCandidate } from "../../scripts/deal-data-hydration/links.ts";
import { compareCandidate } from "../../scripts/deal-data-hydration/reconcile.ts";
import { hydrationFixture } from "./reconcile.test.ts";

test("premises reaches one existing survivor and an audited unlink protects it", async (t) => {
	const { db, fixture, owner, deal, property } = await hydrationFixture(t);
	const old = randomUUID();
	await fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', 'Synthetic property');
		commit`);
	const source = {
		kind: "premises_space",
		record: randomUUID(),
		revision: "snapshot",
	};
	const fact = {
		kind: "property_link",
		deal,
		legacyDeal: deal,
		source,
		vacancy: "reviewed premises",
		premises: randomUUID(),
		space: randomUUID(),
		buildings: [
			{ id: old, merged_into: property },
			{ id: property, merged_into: null },
		],
	};
	const compare = () =>
		db
			.transaction()
			.execute(async (tx) =>
				compareCandidate(tx, await linkCandidate(tx, fact), "local"),
			);
	const first = await compare();
	assert.equal(first.state, "insert");
	assert.equal(first.after.property_id, property);
	await fixture.db.query(`begin; select set_config('engine.user_id','${owner}',true);
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		delete from deal_property where deal_id = '${deal}';
		commit`);
	assert.equal((await compare()).state, "protected");
});
