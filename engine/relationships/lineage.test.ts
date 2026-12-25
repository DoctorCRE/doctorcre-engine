import assert from "node:assert/strict";
import { test } from "node:test";
import type { Named } from "../../shared/relationships-core.ts";
import type { LineageNode } from "../../shared/relationships-ref.ts";
import { lineageOf, type Referral } from "./lineage.ts";

const party = (letter: string): Named => ({
	id: `party-${letter}`,
	name: `Example ${letter}`,
});
let opened = 0;
const referral = (source: string, client: string): Referral => {
	opened += 1;
	return {
		source: party(source),
		client: party(client),
		deal: { id: `deal-${opened}`, name: `Example Deal ${opened}` },
		on: "2026-03-01",
	};
};

type Outline = { [name: string]: Outline | "repeated" };
const outline = ({ children }: LineageNode): Outline =>
	Object.fromEntries(
		children.map((child) => [
			child.party.name.replace("Example ", ""),
			child.repeated ? "repeated" : outline(child),
		]),
	);

test("a lineage that comes back to its source stops there and counts each deal once", () => {
	const [first, second, third] = [
		referral("S", "X"),
		referral("X", "Y"),
		referral("Y", "S"),
	];
	assert.ok(first && second && third);
	assert.deepEqual(lineageOf(party("S"), [first, second, third]), {
		credited_deals: 3,
		root: {
			party: party("S"),
			repeated: false,
			deals: [{ ...first.deal, client: party("X") }],
			children: [
				{
					party: party("X"),
					repeated: false,
					deals: [{ ...second.deal, client: party("Y") }],
					children: [
						{
							party: party("Y"),
							repeated: false,
							deals: [{ ...third.deal, client: party("S") }],
							children: [
								{ party: party("S"), repeated: true, deals: [], children: [] },
							],
						},
					],
				},
			],
		},
	});
});

test("a party two branches reach is opened nearest the source, and its deals count once", () => {
	const { root, credited_deals } = lineageOf(party("S"), [
		referral("S", "X"),
		referral("S", "Y"),
		referral("X", "Y"),
		referral("Y", "Z"),
	]);
	assert.deepEqual(outline(root), { X: { Y: "repeated" }, Y: { Z: {} } });
	assert.equal(credited_deals, 4);
});

test("a client referred on two deals is one branch with both deals", () => {
	const twice = [referral("S", "X"), referral("S", "X")];
	const { root, credited_deals } = lineageOf(party("S"), [
		...twice,
		referral("Other", "X"),
	]);
	assert.deepEqual(outline(root), { X: {} });
	assert.deepEqual(
		root.deals.map(({ id }) => id),
		twice.map(({ deal }) => deal.id),
	);
	assert.equal(credited_deals, 2);
});

test("a source with no referrals is a lineage of one", () => {
	assert.deepEqual(lineageOf(party("S"), [referral("X", "S")]), {
		root: { party: party("S"), repeated: false, deals: [], children: [] },
		credited_deals: 0,
	});
});
