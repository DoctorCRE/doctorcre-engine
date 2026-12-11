import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import state from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { linkLadder } from "./link-ladder.ts";

const {
	conversation_item,
	conversation_rows,
	ambiguity_item,
	ambiguity_deals,
} = state;
const { cedar, birch } = state.deals;
const cohort = z.enum(["open", "closed_won", "lost"]);
const deals = ambiguity_deals.map((deal) => ({
	...deal,
	cohort: cohort.parse(deal.cohort),
	client_addresses: deal.party_addresses,
}));
const conversation = {
	item: conversation_item,
	conversation: conversation_rows,
	deals: [],
	decisions: [],
	reviewed_deal_id: null,
};
const compound = {
	...conversation,
	item: ambiguity_item,
	conversation: [],
	deals,
};

test("links.same_mailbox_conversation", () => {
	assert.deepEqual(linkLadder(conversation), {
		outcome: "linked",
		deal_id: cedar.deal_id,
		rule: "conversation",
	});
});

test("links.closed_deal_ambiguity", () => {
	assert.deepEqual(linkLadder(compound), {
		outcome: "review",
		reason: "several_deals",
	});
});

test("links.reviewed_conflict", () => {
	assert.deepEqual(
		linkLadder({
			...conversation,
			item: {
				mailbox: state.partners.joe,
				occurred_on: "2026-12-02",
				conversation_id: null,
				external_addresses: ["dr.patel@example-cedar.test"],
				explicit_deal_id: birch.deal_id,
				corroborators: [],
			},
			conversation: [],
			reviewed_deal_id: cedar.deal_id,
		}),
		{
			outcome: "conflict",
			code: "link_conflict",
			reviewed_deal_id: cedar.deal_id,
		},
	);
});

test("conversation uses the preceding 180 days from the acting mailbox", () => {
	const [parent, foreign] = conversation_rows;
	assert.ok(parent && foreign);
	for (const occurred_on of ["2026-06-03", "2026-11-30"]) {
		assert.deepEqual(
			linkLadder({
				...conversation,
				conversation: [{ ...parent, occurred_on }, foreign],
			}),
			{ outcome: "linked", rule: "conversation", deal_id: cedar.deal_id },
		);
	}
	for (const occurred_on of ["2026-06-02", "2026-12-01"]) {
		assert.deepEqual(
			linkLadder({
				...conversation,
				conversation: [{ ...parent, occurred_on }, foreign],
			}),
			{ outcome: "review", reason: "no_match" },
		);
	}
});

test("a conversation accepts new participants unless they are clients of another deal", () => {
	const lender = "added-lender@example.test";
	const client = "added-client@example.test";
	const expanded = {
		...conversation,
		item: {
			...conversation.item,
			external_addresses: [
				...conversation.item.external_addresses,
				lender,
				client,
			],
		},
	};
	const other = {
		deal_id: birch.deal_id,
		cohort: cohort.enum.closed_won,
		party_addresses: [lender, client],
		client_addresses: conversation.item.external_addresses,
		corroborators: [],
	};
	assert.deepEqual(linkLadder({ ...expanded, deals: [other] }), {
		outcome: "linked",
		rule: "conversation",
		deal_id: cedar.deal_id,
	});
	const addedClient = { ...other, client_addresses: [client] };
	assert.deepEqual(linkLadder({ ...expanded, deals: [addedClient] }), {
		outcome: "review",
		reason: "participants_expanded",
	});
	assert.deepEqual(
		linkLadder({
			...expanded,
			deals: [{ ...addedClient, deal_id: cedar.deal_id }],
		}),
		{ outcome: "linked", rule: "conversation", deal_id: cedar.deal_id },
	);
});

test("client filing needs exactly one open deal and yields to compound evidence", () => {
	const [open, closed] = deals;
	assert.ok(open && closed);
	const client = { ...compound, item: { ...compound.item, corroborators: [] } };
	assert.deepEqual(linkLadder(client), {
		outcome: "linked",
		rule: "client",
		deal_id: open.deal_id,
	});
	assert.deepEqual(linkLadder({ ...client, deals: [closed] }), {
		outcome: "review",
		reason: "no_match",
	});
	const reopened = { ...closed, cohort: cohort.enum.open };
	const bothOpen = [open, reopened];
	assert.deepEqual(linkLadder({ ...client, deals: bothOpen }), {
		outcome: "review",
		reason: "several_deals",
	});
	assert.deepEqual(
		linkLadder({
			...compound,
			deals: [open, { ...reopened, corroborators: [] }],
		}),
		{ outcome: "linked", rule: "compound", deal_id: open.deal_id },
	);
	for (const decision of ["unlinked", "dismissed"] as const) {
		assert.deepEqual(
			linkLadder({
				...client,
				decisions: [{ deal_id: open.deal_id, decision }],
			}),
			{ outcome: "review", reason: "remembered_decision" },
		);
	}
});

test("a lost or closed deal qualifies with both facts and remembered decisions block inference", () => {
	const [open, closed] = deals;
	assert.ok(open && closed);
	for (const ended of [closed, { ...closed, cohort: "lost" as const }]) {
		assert.deepEqual(linkLadder({ ...compound, deals: [ended] }), {
			outcome: "linked",
			rule: "compound",
			deal_id: ended.deal_id,
		});
		assert.deepEqual(linkLadder({ ...compound, deals: [open, ended] }), {
			outcome: "review",
			reason: "several_deals",
		});
	}
	for (const decision of ["unlinked", "dismissed"] as const) {
		for (const facts of [conversation, compound]) {
			assert.deepEqual(
				linkLadder({
					...facts,
					decisions: [{ deal_id: birch.deal_id, decision }],
				}),
				{ outcome: "review", reason: "remembered_decision" },
			);
		}
	}
});

test("a reviewed binding stands and an explicit binding precedes remembered decisions", () => {
	const reviewed = { ...conversation, reviewed_deal_id: cedar.deal_id };
	assert.deepEqual(linkLadder(reviewed), {
		outcome: "linked",
		rule: "reviewed",
		deal_id: cedar.deal_id,
	});
	assert.deepEqual(
		linkLadder({
			...reviewed,
			item: { ...reviewed.item, explicit_deal_id: cedar.deal_id },
			decisions: [{ deal_id: birch.deal_id, decision: "dismissed" }],
		}),
		{ outcome: "linked", rule: "explicit", deal_id: cedar.deal_id },
	);
});
