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
	const connections = ["knows", "works_with"].map((kind) => ({
		...introduction,
		id: kind,
		kind,
	}));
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
			fc.constantFrom(null, "party:broker", "party:other"),
			(kind, reverse, via) => {
				const recorded = {
					...introduction,
					id: "recorded",
					kind,
					from: reverse ? introduction.to : introduction.from,
					to: reverse ? introduction.from : introduction.to,
					via,
				};
				const edges = [independent, introduction, ...connections];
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

test("recording a connection again never changes the drawn graph", () => {
	const people = ["party:a", "party:b", "party:c"];
	const person = fc.constantFrom(...people);
	const edge = fc.record(
		{
			id: fc.integer({ min: 0, max: 99 }).map((n) => `link:${n}`),
			from: person,
			to: person,
			via: fc.option(person, { nil: null }),
			kind: fc.constantFrom(
				"knows",
				"works_with",
				"can_introduce",
				"introduced",
			),
			when: fc.option(fc.constantFrom("2026-01-01", "2026-01-02"), {
				nil: null,
			}),
			detail: fc.option(fc.constantFrom("Met at an event", "Knows them well"), {
				nil: null,
			}),
			summary: fc.option(fc.constantFrom("Met", "Knows them"), { nil: null }),
		},
		{ noNullPrototype: true },
	);
	fc.assert(
		fc.property(
			fc.uniqueArray(edge, { selector: ({ id }) => id, maxLength: 12 }),
			fc.array(fc.tuple(fc.nat(), fc.boolean()), { maxLength: 12 }),
			(edges, copies) => {
				const again = copies.flatMap(([n, reverse]) => {
					const original = edges[n % Math.max(edges.length, 1)];
					if (!original) return [];
					const flip =
						reverse && ["knows", "works_with"].includes(original.kind);
					return [
						{
							...original,
							id: `zz:${n}`,
							from: flip ? original.to : original.from,
							to: flip ? original.from : original.to,
						},
					];
				});
				const project = (links: RelationshipEdge[]) =>
					projectNetwork(
						{ nodes: people.map(contact), edges: links, referrals: [] },
						observed,
					);
				const { edges: drawn, suggestions } = project(edges);
				assert.deepEqual(project([...edges, ...again]).edges, drawn);
				assert.deepEqual(
					project([...again, ...edges]).suggestions,
					suggestions,
				);
			},
		),
		options,
	);
});
