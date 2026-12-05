import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import type {
	RelationshipEdge,
	RelationshipNode,
} from "../../shared/relationships.ts";
import { projectNetwork } from "./network.ts";

const options = { seed: 20261205, numRuns: 100 };
const observed = new Date("2026-12-05T18:00:00Z");

function contact(id: string): RelationshipNode {
	return {
		id,
		record_id: id,
		name: id,
		kind: "contact",
		territory: null,
		verticals: [],
		owner: null,
		summary: null,
		contact_state: "active",
	};
}

test("an introduction in either direction suppresses only suggestions for that pair", () => {
	const introduction: RelationshipEdge = {
		id: "first",
		from: "party:origin",
		to: "party:recipient",
		via: "party:broker",
		kind: "can_introduce",
		when: "2026-12-01",
		detail: "Met at the example event",
		summary: "Offer to introduce",
	};
	const independent = { ...introduction, id: "second", to: "party:other" };
	const nodes = [
		"party:origin",
		"party:recipient",
		"party:broker",
		"party:other",
	].map(contact);
	fc.assert(
		fc.property(
			fc.constantFrom(
				"introduced",
				"intro",
				"intro_received",
				"intro_requested",
			),
			fc.boolean(),
			(kind, reverse) => {
				const recorded = {
					...introduction,
					id: "recorded",
					kind,
					from: reverse ? introduction.to : introduction.from,
					to: reverse ? introduction.from : introduction.to,
				};
				const edges = [independent, introduction];
				const suggestions = (links: RelationshipEdge[]) =>
					projectNetwork(
						{ nodes, edges: links, referrals: [] },
						observed,
					).suggestions.map(({ id }) => id);
				assert.deepEqual(suggestions(edges), ["first", "second"]);
				assert.deepEqual(suggestions([recorded, ...edges]), ["second"]);
				assert.deepEqual(suggestions([...edges.toReversed(), recorded]), [
					"second",
				]);
			},
		),
		options,
	);
});

test("unresolved referrals do not dilute the win rate of decided referrals", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 0, max: 10_000 }),
			fc.integer({ min: 0, max: 10_000 }),
			fc.integer({ min: 1, max: 10_000 }),
			(won, lost, unresolved) => {
				const row = { node_id: "party:broker", won, lost, deals: won + lost };
				const projected = projectNetwork(
					{
						nodes: [contact(row.node_id)],
						edges: [],
						referrals: [{ ...row, deals: row.deals + unresolved }],
					},
					observed,
				);
				assert.deepEqual(projected.referrals, [
					{
						...row,
						deals: row.deals + unresolved,
						win_rate: row.deals === 0 ? null : won / row.deals,
					},
				]);
			},
		),
		options,
	);
});
