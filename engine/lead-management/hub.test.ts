import assert from "node:assert/strict";
import { test } from "node:test";
import { leadSopsSchema } from "../../shared/lead-management.ts";
import { classifyCandidate } from "./classify.ts";
import { candidateQuery, parseCoStar } from "./hub.ts";
import { leadSops } from "./sops.ts";

const asOf = new Date("2027-01-01");

test("CoStar import handles quoted values, CRLF, and month precision", () => {
	const [item] = parseCoStar(
		'Tenant Name,Tenant ID,Property Address,City,State,Lease Expiration,Phone\r\n"Example, ""Dental""",01,Example Suite,Example City,FL,4/18/2028,850-555-0101\r\n',
		asOf,
	);
	assert.ok(item);
	assert.equal(item.name, 'Example, "Dental"');
	assert.equal(item.source_key, "costar:01");
	assert.equal(item.estimated_lease_on, "2028-04-01");
	assert.equal(
		item.lease_estimate_source,
		"CoStar lease-event estimate, month precision",
	);
	assert.equal(
		classifyCandidate(item, new Date("2027-01-01")).action_channel,
		"walk_in",
	);
});

test("CoStar rejects incomplete records and invalid lease months", () => {
	assert.throws(
		() => parseCoStar('Tenant,Address\n"Example Suite', asOf),
		/invalid_csv/,
	);
	assert.throws(
		() =>
			parseCoStar(
				"Tenant,Address,Lease Expiration\nExample,Example Suite,2028-13",
				asOf,
			),
		/invalid_lease_date/,
	);
});

test("candidate pages accept the approved filters and cap the page at 50", () => {
	assert.equal(
		candidateQuery.parse({
			play: "associate",
			vertical: "medical",
			email_status: "verified",
		}).limit,
		50,
	);
	assert.equal(candidateQuery.safeParse({ limit: "51" }).success, false);
	assert.equal(
		candidateQuery.safeParse({ action_channel: "cold_phone" }).success,
		false,
	);
});

test("SOPs have valid, reachable decision and instruction steps", () => {
	for (const sop of leadSopsSchema.parse(leadSops).sops) {
		const steps = new Map(sop.steps.map((step) => [step.id, step]));
		const pending = [sop.entry_step_id];
		const visited = new Set<string>();
		while (pending.length) {
			const id = pending.pop();
			if (!id || visited.has(id)) continue;
			const step = steps.get(id);
			assert.ok(step, id);
			visited.add(id);
			if (step.kind === "decision")
				pending.push(...step.choices.map(({ next_step_id }) => next_step_id));
			else if (step.next_step_id) pending.push(step.next_step_id);
		}
		assert.equal(visited.size, sop.steps.length);
	}
});
