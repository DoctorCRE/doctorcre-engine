import { beforeEmailHistory } from "../leads/email-history.ts";

export type LinkFacts = {
	choices?: FilingChoice[];
	internal?: boolean;
	excluded?: boolean;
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
		parked?: boolean;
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
			rule:
				| "studio"
				| "explicit"
				| "reviewed"
				| "conversation"
				| "compound"
				| "client";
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

export function linkLadder(facts: LinkFacts): LinkResult {
	const prior = existingLink(facts);
	if (
		facts.item.explicit_deal_id ||
		facts.reviewed_deal_id ||
		facts.decisions.length
	)
		return prior;
	if (facts.excluded) return { outcome: "review", reason: "no_match" };
	const choices = facts.choices ?? [];
	if (prior.outcome === "review" && prior.reason !== "no_match") return prior;
	const winner = choices.find((c) => c.kind === "deal")?.id;
	if (
		needsFilingReview(choices) ||
		(winner && prior.outcome === "linked" && winner !== prior.deal_id)
	)
		return { outcome: "review", reason: "several_deals" };
	if (prior.outcome === "linked" || !winner) return prior;
	return { outcome: "linked", deal_id: winner, rule: "studio" };
}

export function existingLink({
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
	const siblings =
		item.conversation_id === null
			? []
			: conversation.filter(
					(row) =>
						Math.abs(on - Date.parse(row.occurred_on)) <= CONVERSATION_WINDOW,
				);
	const earlier = siblings.filter((row) => row.occurred_on <= item.occurred_on);
	const prior = earlier.length ? earlier : siblings;
	const [threadDeal, anotherThreadDeal] = new Set(
		prior.map((row) => row.deal_id),
	);
	if (anotherThreadDeal !== undefined)
		return { outcome: "review", reason: "several_deals" };
	const addresses = new Set(external_addresses);
	const corroborators = new Set(item.corroborators);
	const compound = deals.filter(
		(deal) =>
			deal.party_addresses.some((address) => addresses.has(address)) &&
			deal.corroborators.some((value) => corroborators.has(value)),
	);
	if (threadDeal !== undefined) {
		if (compound.some((deal) => deal.deal_id !== threadDeal))
			return { outcome: "review", reason: "several_deals" };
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

	const candidates = compound.length
		? compound
		: deals.filter(
				(deal) =>
					deal.cohort === "open" &&
					!deal.parked &&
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

type Client = {
	name: string;
	kind: "company" | "person";
	surname?: string | null;
};
type FilingDealOption = {
	clients?: Client[];
	practices?: { domain: string; id: string }[];
	client_addresses?: string[];
	parked?: boolean;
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
	cir: "circle",
	ter: "terrace",
	trl: "trail",
};
const directions: Record<string, string> = {
	n: "north",
	s: "south",
	e: "east",
	w: "west",
	ne: "northeast",
	nw: "northwest",
	se: "southeast",
	sw: "southwest",
};
const streetTypes = [
	...Object.keys(STREET_TYPES),
	...Object.values(STREET_TYPES),
	"way",
	"loop",
].join("|");
const streetWord =
	"(?!(?:[ap]\\.?m|years?|months?|days?|hours?|minutes?|options?|weeks?|seconds?)\\b)[\\p{L}\\d][\\p{L}\\d'’-]*\\.?";
const direction = [
	"[ns]\\.[ew]",
	...Object.keys(directions),
	...Object.values(directions),
].join("|");
const STREET_ADDRESS = new RegExp(
	`\\b\\d{1,6}[ \\t]+(?!\\d+\\b)(?:${streetWord}[ \\t]+){1,5}?(?:${streetTypes})\\b(?:\\.?[ \\t]+(?:${direction})\\b)?`,
	"giu",
);
const FILENAME_STREET = new RegExp(
	`\\b\\d{1,6}(?:-(?!\\d+\\b)[\\p{L}\\d'’]+){1,5}?-(?:${streetTypes})\\b(?:-(?:${direction})\\b)?`,
	"giu",
);
const sentenceBreak = new RegExp(
	`(?<!\\b(?:Dr|[A-Z]|[ap]\\.m)\\.)(?<=[.!?])(?!\\s+(?:${direction})\\b)\\s+`,
	"i",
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
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.split(/\s+/)
		.filter(Boolean);

function streetAddresses(text: string) {
	const spaced = text.match(STREET_ADDRESS) ?? [];
	const joined = text.replaceAll("_", "-").match(FILENAME_STREET) ?? [];
	return [...spaced, ...joined.map((address) => address.replaceAll("-", " "))];
}

function normalizedStreet(address: string) {
	const [street = ""] = address.split(",");
	const addressLine =
		streetAddresses(street)[0] ?? street.replace(UNIT_DESIGNATOR, "");
	return words(addressLine.replace(/\b([ns])\.([ew])$/i, "$1$2"))
		.map((word) => directions[word] ?? STREET_TYPES[word] ?? word)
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

const transaction =
	/\b(?:lease|leasing|transaction|property|tour|offer|loi|contract|floor ?plan|closing|purchase|sale|new site|renewal|proposal|site visit)\b/i;
const contact =
	/(?:\b(?:listing broker|broker associate|commercial broker|realtor|cell|mobile|tel|fax|phone|direct|office address|mailing address)\b|@|www\.|\d{3}[-. )]+\d{3}[-. ]\d{4})/i;
const closing =
	/^(?:--|(?:thanks|thank you|best|best regards|kind regards|regards|sincerely|cheers)[,.!]?|sent from my .*)$/i;

const venue =
	/^(?:location|where|venue|meeting location|office|mailing address|office address)\s*:/i;

const buildingSuffix =
	/(?:\s+(?:medical|building|center|centre|plaza|office|suite|property))+$/;

function contactStreet(lines: string[], i: number) {
	return (
		/^\d/.test(lines[i] ?? "") &&
		(contact.test(lines[i - 1] ?? "") || contact.test(lines[i + 1] ?? ""))
	);
}

function contactBlockStarts(lines: string[], aliases: ReadonlySet<string>) {
	const separator = lines.lastIndexOf("");
	const start = Math.max(separator + 1, lines.length - 8);
	let index = lines.findLastIndex((line) => contact.test(line));
	if (index < start)
		return { contactStart: lines.length, trailingContactStart: lines.length };
	while (index > start) {
		const above = lines[index - 1] ?? "";
		if (
			!contact.test(above) &&
			!contactStreet(lines, index - 1) &&
			!bareAlias(above, aliases)
		)
			break;
		index--;
	}
	return { contactStart: index, trailingContactStart: start };
}

function bareAlias(line: string, aliases: ReadonlySet<string>) {
	const name = words(line.replace(LEGAL_SUFFIX, " ")).join(" ");
	const building = name.replace(buildingSuffix, "");
	return (
		aliases.has(name) ||
		aliases.has(dealAlias(line)) ||
		aliases.has(building) ||
		aliases.has(building.replace(/ leasing$/, ""))
	);
}

function passagesOf(
	text: string,
	subject: string,
	aliases: ReadonlySet<string>,
) {
	const lines = beforeEmailHistory(text)
		.trimEnd()
		.split(/\r?\n/)
		.map((line) => line.trim());
	const end = lines.findIndex(
		(line, i) => line === "--" || (lines.length - i <= 8 && closing.test(line)),
	);
	const recent = end < 0 ? lines : lines.slice(0, end);
	const { contactStart, trailingContactStart } = contactBlockStarts(
		recent,
		aliases,
	);
	let previous = "";
	const passages = recent.flatMap((line, i) => {
		if (!line || line.startsWith(">")) return [];
		const wrapped = transaction.test(previous) && !/[.!?]$/.test(previous);
		const inBlock = i >= contactStart;
		const label = i >= trailingContactStart && bareAlias(line, aliases);
		previous = label ? "" : line;
		if (!wrapped && label) return [];
		if (!wrapped && !transaction.test(line)) {
			if (
				inBlock ||
				contact.test(line) ||
				venue.test(line) ||
				contactStreet(recent, i)
			)
				return [];
		}
		return line.split(sentenceBreak);
	});
	return subject &&
		(!/^(?:(?:re|fwd?)\s*:\s*)*(?:location|venue|where)\s*:/i.test(subject) ||
			transaction.test(subject))
		? [subject, ...passages]
		: passages;
}

const generic =
	/^(?:new|client|company|commercial|leasing|space|retail|industrial|warehouse|building|center|centre|plaza|office|medical|suite|property|deal|dental|practice|group|clinic|meeting|floor|plan|lease|update|project|the|and|of)$/;
function distinctive(alias: string) {
	return (
		alias.length >= 6 &&
		alias.split(" ").some((word) => !generic.test(word) && word.length >= 3)
	);
}

function personAliases(client: Client, subject: string) {
	const clean = client.name
		.trim()
		.replace(/^dr\.?\s+/i, "")
		.replace(
			/(?:[,\s]+(?:d\.?d\.?s|d\.?m\.?d|m\.?d|d\.?o|o\.?d|d\.?v\.?m|p\.?a|a\.?p\.?r\.?n)\.?)+$/i,
			"",
		);
	const parts = clean.split(/\s+/);
	const full = words(clean).join(" ");
	if (parts.length < 2 || !distinctive(full)) return [];
	const aliases = [full];
	const rest = parts.slice(1);
	if (/^\p{L}\.?$/u.test(rest[0] ?? "")) rest.shift();
	const surname =
		client.surname ??
		(!clean.includes(",") &&
		(/^\p{L}+(?:[-'’]\p{L}+)*$/u.test(rest.join(" ")) ||
			/^(?:van|von|de|del|da|di|la|le|du)(?: (?:de|der|la|den))? \p{L}+$/iu.test(
				rest.join(" "),
			))
			? rest.join(" ")
			: "");
	const alias = words(surname).join(" ");
	if (
		alias.length >= 3 &&
		!generic.test(alias) &&
		!/^(?:dds|dmd|dvm|aprn|jr|sr|iii|iv)$/.test(alias) &&
		(transaction.test(subject) || /\b(?:meet(?:ing)?|call)\b/i.test(subject)) &&
		mentions(subject, alias)
	)
		aliases.push(alias);
	return aliases;
}

function dealAlias(name: string) {
	const parts = words(name.replace(LEGAL_SUFFIX, " "));
	if (parts.at(-1) === "trust") parts.pop();
	const meaningful = parts.filter((word) => !/^(?:the|and|of)$/.test(word));
	return meaningful.length >= 2 ? parts.join(" ") : words(name).join(" ");
}

function aliasesOf(deal: FilingDealOption, subject: string) {
	const clients =
		deal.clients ??
		(deal.client_name
			? [{ name: deal.client_name, kind: "company" as const }]
			: []);
	const names = [
		deal.name,
		...clients.filter((c) => c.kind === "company").map((c) => c.name),
	];
	const brands = names.map(dealAlias).filter(distinctive);
	const buildings = deal.properties
		.flatMap((p) =>
			brandAliases(p.name).map((name) => name.replace(buildingSuffix, "")),
		)
		.filter(distinctive);
	return [
		...brands,
		...buildings,
		...clients.flatMap((c) =>
			c.kind === "person" ? personAliases(c, subject) : [],
		),
	];
}

const mentions = (passage: string, alias: string) =>
	` ${words(passage).join(" ")} `.includes(` ${alias} `);
type Passage = {
	text: string;
	normalized: string;
	streets: { address: string; street: string }[];
};

function parsePassage(text: string): Passage {
	return {
		text,
		normalized: ` ${words(text).join(" ")} `,
		streets: streetAddresses(text).map((address) => ({
			address,
			street: normalizedStreet(address),
		})),
	};
}

function namedPassage(passages: Passage[], aliases: string[]) {
	return passages.find((p) =>
		aliases.some((alias) => p.normalized.includes(` ${alias} `)),
	)?.text;
}

const streetsOf = (deal: FilingDealOption) =>
	deal.properties.flatMap(({ address }) =>
		address && address.trim().length >= 8 ? [normalizedStreet(address)] : [],
	);

function dealChoice(
	deal: FilingDealOption,
	passages: Passage[],
	aliases: string[],
	address: string | undefined,
) {
	const streets = streetsOf(deal);
	const site = passages.find((p) =>
		p.streets.some((s) => streets.includes(s.street)),
	);
	const passage = site?.text ?? namedPassage(passages, aliases) ?? address;
	return passage
		? [
				{
					kind: "deal",
					id: deal.deal_id,
					name: deal.name,
					passage,
					score: site ? ADDRESS_SCORE : NAME_SCORE,
				} as const,
			]
		: [];
}

function recordChoice(
	kind: "vendor" | "lead",
	record: FilingNamedRecord,
	passages: Passage[],
) {
	const passage = namedPassage(passages, brandAliases(record.name));
	return passage
		? [{ kind, id: record.id, name: record.name, passage, score: NAME_SCORE }]
		: [];
}

function newSiteChoices(passages: Passage[], known: Set<string>) {
	return passages.flatMap((p) =>
		p.streets.flatMap(({ address, street }) => {
			if (address.length < 8 || known.has(street)) return [];
			known.add(street);
			return [
				{
					kind: "new_engagement",
					id: null,
					name: address,
					passage: p.text,
					score: NEW_SITE_SCORE,
				} as const,
			];
		}),
	);
}

const personalDomains = new Set(
	"carr.us gmail.com googlemail.com yahoo.com outlook.com hotmail.com live.com icloud.com me.com aol.com comcast.net att.net bellsouth.net cox.net verizon.net proton.me protonmail.com".split(
		" ",
	),
);

// Ranks where one email could be filed. Nothing here files automatically.
export function matchFiling({
	text,
	subject,
	sender,
	addresses = [],
	deals,
	vendors,
	leads,
}: {
	text: string;
	subject?: string;
	sender?: string;
	addresses?: string[];
	deals: FilingDealOption[];
	vendors: FilingNamedRecord[];
	leads: FilingNamedRecord[];
}) {
	const title = subject ?? text.split("\n")[0] ?? "";
	const domain = sender?.toLowerCase().split("@")[1];
	const active = deals.filter((d) => !d.parked);
	const namedDeals = active.map((deal) => ({
		deal,
		aliases: aliasesOf(deal, title),
	}));
	const aliases = new Set(namedDeals.flatMap((entry) => entry.aliases));
	const lines = passagesOf(text, subject ?? "", aliases);
	const passages = lines.map(parsePassage);
	const practices =
		domain && !personalDomains.has(domain)
			? active.flatMap((d) =>
					(d.practices ?? [])
						.filter((p) => p.domain === domain)
						.map((p) => ({ deal: d.deal_id, id: p.id })),
				)
			: [];
	const matchingDeals = new Set(practices.map((p) => p.deal));
	const supported =
		matchingDeals.size > 1 || new Set(practices.map((p) => p.id)).size === 1;
	const addressFor = (d: FilingDealOption) =>
		addresses.find((a) => d.client_addresses?.includes(a)) ??
		(supported && matchingDeals.has(d.deal_id) ? sender : undefined);
	const choices: FilingChoice[] = [
		...namedDeals.flatMap(({ deal, aliases }) =>
			dealChoice(deal, passages, aliases, addressFor(deal)),
		),
		...vendors.flatMap((vendor) => recordChoice("vendor", vendor, passages)),
		...leads.flatMap((lead) => recordChoice("lead", lead, passages)),
		...newSiteChoices(passages, new Set(active.flatMap(streetsOf))),
	];
	const ranked = choices
		.map((choice, index) => ({ choice, index }))
		.sort(
			(a, b) =>
				b.choice.score - a.choice.score ||
				lines.indexOf(a.choice.passage) - lines.indexOf(b.choice.passage) ||
				a.index - b.index,
		)
		.map(({ choice }) => choice);
	const streets = new Set(
		passages.flatMap((p) => p.streets.map((s) => s.street)),
	);
	return {
		choices: ranked,
		mentionsStreet: (address: string) => streets.has(normalizedStreet(address)),
	};
}

export function rankFilingChoices(input: Parameters<typeof matchFiling>[0]) {
	return matchFiling(input).choices;
}

// Competing locations, or a site no open deal covers, always go to a person.
export const needsFilingReview = (choices: FilingChoice[]) =>
	choices.some(({ kind }) => kind === "new_engagement") ||
	choices.filter(({ kind }) => kind === "deal").length > 1;
