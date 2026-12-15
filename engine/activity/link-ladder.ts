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
		client_addresses: string[];
		corroborators: string[];
	}[];
	decisions: { deal_id: string; decision: "unlinked" | "dismissed" }[];
	reviewed_deal_id: string | null;
};

export type LinkResult =
	| {
			outcome: "linked";
			deal_id: string;
			rule: "explicit" | "reviewed" | "conversation" | "compound" | "client";
	  }
	| {
			outcome: "review";
			reason:
				| "always_ask"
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
		const added = new Set(
			external_addresses.filter((address) => !known.has(address)),
		);
		const competing = deals.some(
			(deal) =>
				deal.deal_id !== threadDeal &&
				deal.client_addresses.some((address) => added.has(address)),
		);
		return competing
			? { outcome: "review", reason: "participants_expanded" }
			: { outcome: "linked", deal_id: threadDeal, rule: "conversation" };
	}

	const addresses = new Set(external_addresses);
	const corroborators = new Set(item.corroborators);
	const compound = deals.filter(
		(deal) =>
			deal.party_addresses.some((address) => addresses.has(address)) &&
			deal.corroborators.some((value) => corroborators.has(value)),
	);
	const candidates = compound.length
		? compound
		: deals.filter(
				(deal) =>
					deal.cohort === "open" &&
					deal.client_addresses.some((address) => addresses.has(address)),
			);
	const [deal_id, another] = new Set(candidates.map((deal) => deal.deal_id));
	if (another !== undefined)
		return { outcome: "review", reason: "several_deals" };
	return deal_id === undefined
		? { outcome: "review", reason: "no_match" }
		: {
				outcome: "linked",
				deal_id,
				rule: compound.length ? "compound" : "client",
			};
}

type FilingDealOption = {
	deal_id: string;
	name: string;
	client_name: string | null;
	properties: { address: string | null; name: string | null }[];
};
type FilingNamedRecord = { id: string; name: string };
export type FilingChoice = {
	kind: "deal" | "vendor" | "lead" | "new_engagement";
	id: string | null;
	name: string;
	passage: string;
	score: number;
};

const STREET_TYPES: Record<string, string> = {
	st: "street",
	ave: "avenue",
	rd: "road",
	blvd: "boulevard",
	dr: "drive",
	ln: "lane",
	pkwy: "parkway",
	ct: "court",
	pl: "place",
	hwy: "highway",
};
const anyCase = (word: string) =>
	[...word]
		.map((letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`)
		.join("");
const STREET_TYPE_WORDS = [
	...Object.keys(STREET_TYPES),
	...Object.values(STREET_TYPES),
	"way",
]
	.map(anyCase)
	.join("|");
// A street name starts with a capital or digit, so "2 pm CT" and "10 years in place" are not addresses.
const STREET_NAME_WORD = `(?!(?:${anyCase("am")}|${anyCase("pm")})\\b)[A-Z0-9][A-Za-z0-9'.]*`;
const STREET_ADDRESS = new RegExp(
	`\\b\\d{1,6}\\s+(?:${STREET_NAME_WORD}\\s+){1,3}?(?:${STREET_TYPE_WORDS})\\b`,
	"g",
);
const UNIT_DESIGNATOR =
	/\s+(?:(?:suite|ste|unit|apt|floor|fl|bldg|building)\b|#).*$/i;
const LEGAL_SUFFIX =
	/\b(?:llc|inc|corp|co|ltd|pllc|pc|pa|lp|group|partners)\b/gi;
const ADDRESS_SCORE = 3;
const NAME_SCORE = 1;
const NEW_SITE_SCORE = 2;

const words = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.split(/\s+/)
		.filter(Boolean);

function normalizedStreet(address: string) {
	const [street = ""] = address.split(",");
	return words(street.replace(UNIT_DESIGNATOR, ""))
		.map((word) => STREET_TYPES[word] ?? word)
		.join(" ");
}

// A brand reads the same with or without its legal suffix or a trailing site name.
function brandAliases(name: string | null) {
	if (!name) return [];
	const [brand = ""] = name.split(/\s+[-–—]\s+/);
	return [
		...new Set(
			[name, brand].map((alias) =>
				words(alias.replace(LEGAL_SUFFIX, " ")).join(" "),
			),
		),
	].filter((alias) => alias.length >= 4);
}

function passagesOf(text: string) {
	return text
		.split(/(?<=[.!?])\s+|\n+/)
		.map((passage) => passage.trim())
		.filter(Boolean);
}

const mentions = (passage: string, alias: string) =>
	` ${words(passage).join(" ")} `.includes(` ${alias} `);
const streetsIn = (passage: string) =>
	[...passage.matchAll(STREET_ADDRESS)].map(([address]) =>
		normalizedStreet(address),
	);

// The first passage with the highest score, or null when none scores.
function strongest(passages: string[], score: (passage: string) => number) {
	let found: { passage: string; score: number } | null = null;
	for (const passage of passages) {
		const points = score(passage);
		if (points > (found?.score ?? 0)) found = { passage, score: points };
	}
	return found;
}

const nameScore = (aliases: string[]) => (passage: string) =>
	aliases.some((alias) => mentions(passage, alias)) ? NAME_SCORE : 0;

const streetsOf = (deal: FilingDealOption) =>
	deal.properties.flatMap(({ address }) =>
		address ? [normalizedStreet(address)] : [],
	);

function dealChoice(deal: FilingDealOption, passages: string[]) {
	const streets = streetsOf(deal);
	const top =
		strongest(passages, (passage) =>
			streetsIn(passage).some((street) => streets.includes(street))
				? ADDRESS_SCORE
				: 0,
		) ??
		strongest(
			passages,
			nameScore([
				...brandAliases(deal.client_name),
				...brandAliases(deal.name),
			]),
		);
	return top
		? [{ kind: "deal", id: deal.deal_id, name: deal.name, ...top } as const]
		: [];
}

function recordChoice(
	kind: "vendor" | "lead",
	record: FilingNamedRecord,
	passages: string[],
) {
	const found = strongest(passages, nameScore(brandAliases(record.name)));
	return found ? [{ kind, id: record.id, name: record.name, ...found }] : [];
}

function newSiteChoices(passages: string[], known: Set<string>) {
	const seen = new Set(known);
	return passages.flatMap((passage) =>
		[...passage.matchAll(STREET_ADDRESS)].flatMap(([address]) => {
			const street = normalizedStreet(address);
			if (seen.has(street)) return [];
			seen.add(street);
			return [
				{
					kind: "new_engagement",
					id: null,
					name: address,
					passage,
					score: NEW_SITE_SCORE,
				} as const,
			];
		}),
	);
}

// Ranks where one email could be filed. Nothing here files automatically.
export function rankFilingChoices({
	text,
	deals,
	vendors,
	leads,
}: {
	text: string;
	deals: FilingDealOption[];
	vendors: FilingNamedRecord[];
	leads: FilingNamedRecord[];
}): FilingChoice[] {
	const passages = passagesOf(text);
	const choices: FilingChoice[] = [
		...deals.flatMap((deal) => dealChoice(deal, passages)),
		...vendors.flatMap((vendor) => recordChoice("vendor", vendor, passages)),
		...leads.flatMap((lead) => recordChoice("lead", lead, passages)),
		...newSiteChoices(passages, new Set(deals.flatMap(streetsOf))),
	];
	return choices
		.map((choice, index) => ({ choice, index }))
		.sort(
			(a, b) =>
				b.choice.score - a.choice.score ||
				passages.indexOf(a.choice.passage) -
					passages.indexOf(b.choice.passage) ||
				a.index - b.index,
		)
		.map(({ choice }) => choice);
}

// Competing locations, or a site no open deal covers, always go to a person.
export const needsFilingReview = (choices: FilingChoice[]) =>
	choices.some(({ kind }) => kind === "new_engagement") ||
	choices.filter(({ kind }) => kind === "deal").length > 1;
