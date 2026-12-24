import assert from "node:assert/strict";
import { test } from "node:test";
import {
	deal,
	dell,
	joe,
	noClientDeal,
	otherDeal,
	teamScenario,
} from "../relationships/team.test-support.ts";
import { readServiceNeeds } from "./service-needs.ts";

test("service needs retain individual open steps and preserve vendor-focus scope", async (t) => {
	const { read, seed } = await teamScenario(t);
	const day = "2026-12-24";
	const ownerSteps = await read((db) =>
		readServiceNeeds(db, day, { focusOwner: joe }),
	);
	assert.deepEqual(
		ownerSteps.map(({ deal_id, todo, service, due }) => [
			deal_id,
			todo,
			service,
			due,
		]),
		[
			[deal, "financing_prework", "lender", "2026-12-30"],
			[deal, "introduce_lenders", "lender", "2027-01-05"],
		],
	);
	assert.deepEqual(
		await read((db) => readServiceNeeds(db, day, { focusOwner: dell })),
		[],
	);
	const unknown = await read((db) =>
		readServiceNeeds(db, day, { dealIds: [otherDeal, noClientDeal] }),
	);
	assert.deepEqual(
		new Set(unknown.map((need) => need.deal_id)),
		new Set([otherDeal, noClientDeal]),
	);
	await seed(`insert into deal_todo_progress (deal_id,todo_key,skip_reason)
		values ('${deal}','financing_prework','Already covered');`);
	const remaining = await read((db) =>
		readServiceNeeds(db, day, { dealIds: [deal] }),
	);
	assert.deepEqual(
		remaining.map((step) => [step.todo, step.due]),
		[["introduce_lenders", "2027-01-05"]],
	);
});
