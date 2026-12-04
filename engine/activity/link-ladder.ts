export type LinkFacts = {
	item: {
		mailbox: string;
		occurred_on: string;
		conversation_id: string | null;
		external_addresses: string[];
		explicit_deal_id: string | null;
		corroborators: string[];
	};
	conversation: {
		mailbox: string;
		deal_id: string;
		occurred_on: string;
		external_addresses: string[];
	}[];
	deals: {
		deal_id: string;
		cohort: "open" | "closed_won" | "lost";
		party_addresses: string[];
		corroborators: string[];
	}[];
	decisions: { deal_id: string; decision: "unlinked" | "dismissed" }[];
	reviewed_deal_id: string | null;
};

export type LinkResult =
	| {
			outcome: "linked";
			deal_id: string;
			rule: "explicit" | "reviewed" | "conversation" | "compound";
	  }
	| {
			outcome: "review";
			reason:
				| "remembered_decision"
				| "participants_expanded"
				| "several_deals"
				| "no_match";
	  }
	| { outcome: "conflict"; code: "link_conflict"; reviewed_deal_id: string };

const CONVERSATION_WINDOW = 180 * 86_400_000;

export function linkLadder({
	item,
	conversation,
	deals,
	decisions,
	reviewed_deal_id,
}: LinkFacts): LinkResult {
	const { explicit_deal_id, external_addresses } = item;
	if (explicit_deal_id !== null) {
		if (reviewed_deal_id !== null && reviewed_deal_id !== explicit_deal_id)
			return { outcome: "conflict", code: "link_conflict", reviewed_deal_id };
		return { outcome: "linked", deal_id: explicit_deal_id, rule: "explicit" };
	}
	if (reviewed_deal_id !== null)
		return { outcome: "linked", deal_id: reviewed_deal_id, rule: "reviewed" };
	if (decisions.length)
		return { outcome: "review", reason: "remembered_decision" };

	const on = Date.parse(item.occurred_on);
	const prior =
		item.conversation_id === null
			? []
			: conversation.filter((row) => {
					const age = on - Date.parse(row.occurred_on);
					return (
						row.mailbox === item.mailbox &&
						age >= 0 &&
						age <= CONVERSATION_WINDOW
					);
				});
	const [threadDeal, anotherThreadDeal] = new Set(
		prior.map((row) => row.deal_id),
	);
	if (anotherThreadDeal !== undefined)
		return { outcome: "review", reason: "several_deals" };
	if (threadDeal !== undefined) {
		const known = new Set(prior.flatMap((row) => row.external_addresses));
		return external_addresses.every((address) => known.has(address))
			? { outcome: "linked", deal_id: threadDeal, rule: "conversation" }
			: { outcome: "review", reason: "participants_expanded" };
	}

	const addresses = new Set(external_addresses);
	const corroborators = new Set(item.corroborators);
	const [deal_id, another] = new Set(
		deals
			.filter(
				(deal) =>
					deal.party_addresses.some((address) => addresses.has(address)) &&
					deal.corroborators.some((value) => corroborators.has(value)),
			)
			.map((deal) => deal.deal_id),
	);
	if (another !== undefined)
		return { outcome: "review", reason: "several_deals" };
	return deal_id === undefined
		? { outcome: "review", reason: "no_match" }
		: { outcome: "linked", deal_id, rule: "compound" };
}
