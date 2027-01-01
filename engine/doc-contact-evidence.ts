import {
	type DealContactRole,
	dealContactRoles,
} from "../shared/doc-handled.ts";
import type { DocWorkDealContact } from "../shared/doc-work.ts";
import { beforeEmailHistory } from "../shared/email-history.ts";
import { rankFilingChoices } from "./activity/link-ladder.ts";
import { type Phone, phoneNumber } from "./parties/contact.ts";
import { phoneInBody } from "./parties/contact-enrichment.ts";

export type EvidenceMail = {
	activity_id: string;
	sender: string;
	sender_name: string | null;
	subject: string;
	/** What its sender wrote, which may still carry quoted history. */
	written: string;
	/** A partner sent it to this one outside person. */
	sole_recipient: string | null;
};
export type EvidenceDeal = {
	deal_id: string;
	/** Another deal holds the same email, so the evidence has to name this one. */
	shared_source: boolean;
	open_deals: Parameters<typeof rankFilingChoices>[0]["deals"];
};
export type ProvenContact = {
	phone: Phone | null;
	company: string | null;
	title: string | null;
};

const tidy = (text: string) => text.normalize("NFKC").replace(/[‘’]/g, "'");
const flat = (text: string) => tidy(text).replace(/\s+/g, " ").trim();
const holds = (text: string, part: string) =>
	flat(text).toLowerCase().includes(flat(part).toLowerCase());
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const honorific = /^(?:dr|mr|mrs|ms|prof)\.?\s+/i;
export type NameParts = { first: string; last: string };
export function nameParts(name: string): NameParts | undefined {
	const [lead = "", next = ""] = tidy(name)
		.replace(/\(.*?\)/g, " ")
		.split(",")
		.map((part) => part.trim().replace(honorific, ""));
	// "Roe, Jane" puts the last name first, while "Jane Roe, Esq." adds a credential.
	const words = (/\s/.test(lead) ? lead : `${next} ${lead}`)
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean);
	const [first, last] = [words[0], words.at(-1)];
	const word = /^\p{L}[\p{L}'-]+$/u;
	return words.length >= 2 &&
		first &&
		last &&
		word.test(first) &&
		word.test(last)
		? { first, last }
		: undefined;
}
export function sameName(a: string, b: NameParts) {
	const parts = nameParts(a);
	return parts?.first === b.first && parts.last === b.last;
}

const sharedInbox =
	/^(?:info|office|admin|contact|hello|team|support|help|mail|staff|hr|reception|front-?desk|scheduling|sales|marketing|leasing|rentals?|listings?|brokers?|agents?|property|properties|management|manager|legal|title|escrow|closings?|loans?|lending|accounts?|accounting|billing|inquir(?:y|ies))[+._-]?\d*@/;
export const isSharedInbox = (email: string) => sharedInbox.test(email);

function addressFits(email: string, { first, last }: NameParts) {
	const local = email.slice(0, email.indexOf("@")).replace(/[^a-z]/g, "");
	const letters = (name: string) => name.replace(/[^a-z]/g, "");
	return (
		(letters(last).length >= 3 && local.includes(letters(last))) ||
		local === letters(first)
	);
}

const addresses = (text: string) =>
	flat(text)
		.toLowerCase()
		.match(/[^\s<>()[\],;:"]+@[^\s<>()[\],;:"]+/g) ?? [];

function identityHolds(
	{ identity, email }: DocWorkDealContact,
	name: NameParts,
	mail: EvidenceMail,
	mails: EvidenceMail[],
) {
	const headers = mails.flatMap(({ sender, sender_name }) =>
		sender === email && sender_name && !sender_name.includes("@")
			? [sender_name]
			: [],
	);
	const named = addresses(identity.quote);
	return (
		new RegExp(
			`(?<![\\p{L}'-])${escaped(name.first)}\\b[^,;:@]{0,30}?(?<![\\p{L}'-])${escaped(name.last)}(?![\\p{L}'-])`,
			"iu",
		).test(flat(identity.quote)) &&
		headers.every((header) => sameName(header, name)) &&
		named.every((address) => address.replace(/\.$/, "") === email) &&
		(named.length > 0 ||
			addressFits(email, name) ||
			(mail.sender === email && headers.length > 0))
	);
}

// Text that came from someone else, however the mail client or the writer marked it.
const relayMarker =
	/(?:^|\s)-*\s*(?:begin )?(?:forwarded|original) (?:message|e-?mail|mail|note)\b|^\W*(?:fwd?|fw):|(?:^\W*|\s)(?:from|sent):\s+\S/im;
const doubleQuoted = /["“”«»][^"“”«»]*(?:["“”«»]|$)/g;
const singleQuoted =
	/(?<![\p{L}\p{N}.])'(?=\p{L})[^\n]*?(?:(?<=[\p{L}.!?,])'(?!\p{L})|$)/gmu;
/** What the sender wrote in their own voice. A lone mark stands for each quotation, so no words join across it. */
function ownWords(written: string) {
	const text = tidy(beforeEmailHistory(written));
	const marker = text.search(relayMarker);
	return (marker < 0 ? text : text.slice(0, marker))
		.replace(doubleQuoted, '"')
		.replace(singleQuoted, '"');
}

const sentenceEnd =
	/(?<!\b(?:dr|mr|mrs|ms|st|ave|rd|blvd|ste|no|inc|co|\p{L})\.)(?<=[.!?])\s+/iu;
const paragraphs = (text: string) => text.split(/\n\s*\n/).map(flat);
const sentences = (text: string) =>
	paragraphs(text).flatMap((paragraph) => paragraph.split(sentenceEnd));

const closing =
	/^(?:many thanks|thanks|thank you|regards|cheers|sincerely|respectfully|cordially|warmly|talk soon|all the best|best|(?:best|kind|warm|warmest|with) (?:regards|wishes))(?: (?:again|so much|very much|in advance|and regards|\p{Lu}[\p{L}'-]+(?=[,.!])))?[,.!]*$/iu;
const phoneLabel =
	/\b(?:phone|tel|telephone|office|direct|mobile|cell|main|ext|[tpodmcx])\b/gi;
const credential = /^(?:esq|jd|cpa|ccim|sior|mba|phd|dds|dmd|md)\.?$/i;
const pieces = (line: string) => line.split(/\s*[|•·]\s*|,\s+/).filter(Boolean);
const signs = (line: string, name: NameParts) =>
	sameName(pieces(line)[0] ?? "", name) || sameName(line, name);

/** The lines from the person's typed name down to the first gap. */
function signatureLines(text: string, name: NameParts) {
	const lines = text.split("\n").map(flat);
	const start = lines.findLastIndex((line) => signs(line, name));
	if (start < 0) return [];
	const gap = lines.indexOf("", start);
	return lines.slice(start, gap < 0 ? undefined : gap);
}

// A line that talks is not a title or a firm, and the number under it may be anyone's.
const talks = /[.!?:]\s|:$|\b(?:call|reach|dial|text|contact|directly|at)\b/i;
const numbers =
	/(\+?\d[\d\s().-]*\d)(?:\s*(?:x|ext\.?|extension)[\s.:]*(\d{1,6})\b)?/gi;

/** Phone, company and title, read until the first line that is none of them, since what follows may be someone else's. */
function signatureFields(
	{ phone, company, title }: DocWorkDealContact,
	mails: EvidenceMail[],
	name: NameParts,
): ProvenContact {
	const read: ProvenContact = { phone: null, company: null, title: null };
	for (const { activity_id, written } of mails) {
		const given = (field: DocWorkDealContact["phone"]) =>
			field?.activity_id === activity_id && holds(written, field.quote)
				? flat(field.value)
				: undefined;
		const [job, firm] = [given(title), given(company)];
		const line = phoneNumber(given(phone) ?? "");
		const fits = (piece: string) => {
			if (/\d{3}\D{0,3}\d{4}/.test(piece)) {
				const rest = piece.replace(numbers, "").replace(phoneLabel, "");
				if (/\p{L}/u.test(rest)) return false;
				for (const [, number = "", extension = null] of piece.matchAll(numbers))
					if (
						line &&
						phoneInBody(number, line.number) &&
						extension === line.extension
					)
						read.phone = line;
				return true;
			}
			if (talks.test(piece)) return false;
			if (piece === job) read.title = piece;
			else if (piece === firm) read.company = piece;
			else
				return (
					(!piece.includes(",") && sameName(piece, name)) ||
					credential.test(piece) ||
					/^\S+@\S+$|^(?:https?:\/\/|www\.)\S+$/i.test(piece)
				);
			return true;
		};
		signatureLines(written, name).every(
			(text) => fits(text) || pieces(text).every(fits),
		);
	}
	return read;
}

// "Jane's the agent" says who she is, while "Jane's agent" is someone else.
const between =
	"(?:(?!(?:not|never|no|formerly|former|previously|previous|assistant|assisting|associate|with|at|to|for|of|from|under)\\b)[\\p{L}'&-]+ ){0,5}?";
const being =
	"(?:'m|'re|'s(?= (?:the|an?|our|your|their)\\b)| am| is| are| will be| serve as| serves as| act as| acts as| am acting as| is acting as) ";
const premises =
	"(?:property|building|space|suite|site|parcel|land|project|development)";
const roleNouns: Record<DealContactRole, string> = {
	listing_agent:
		"(?:(?:listing|leasing|selling) (?:agent|broker|representative)|(?:seller|owner)(?:'s)? (?:agent|broker))",
	attorney: "(?:attorney|lawyer|counsel)",
	lender: "(?:lender|loan officer|banker)",
	property_owner: "(?:landlord|lessor|owner)",
	landlord_rep:
		"(?:landlord|lessor)(?:'s)? (?:agent|broker|rep|representative)",
	developer: "developer",
	client_contact:
		"(?:point of contact|contact|office manager|practice manager|practice administrator)",
};
const roleActs: Partial<Record<DealContactRole, string>> = {
	listing_agent: `(?:listing|list|marketing|market) (?:the|this|our) ${premises}`,
	lender: `(?:financing|funding) (?:the|this|your) (?:${premises}|loan|purchase|acquisition)`,
	property_owner: `own (?:the|this) ${premises}`,
	developer: `developing (?:the|this|our) ${premises}`,
};
// "The owner's attorney" is not the owner, and "listing agent assistant" is not the agent.
const wholeRole =
	"\\b(?!'s|-| (?:agent|broker|rep|representative|attorney|counsel|assistant|associate|side)\\b)";
// Roles tied to the property itself: a second holder is a conflict, and a deal with several sites has to name one.
const siteRoles: readonly DealContactRole[] = [
	"listing_agent",
	"property_owner",
	"landlord_rep",
	"developer",
];

// Anything that makes the sentence less than a plain statement about today and this place.
const qualified =
	/\b(?:not|never|no longer|cannot|if|unless|whether|once|until|when|would|could|might|should|maybe|perhaps|possibly|probably|potential(?:ly)?|assum\w+|suppos\w+|provided|pending|subject to|in case|in the event|interview\w*|compet\w+|pitch\w*|candidate|considering|former\w*|previous\w*|prior|past|used to|other|another|different|elsewhere|separate|second|neighbou?r\w*|adjacent|next door|nearby|beside|across|except|instead|rather|apart from|ruled out|passed on|closed|last (?:week|month|year)|earlier|unrelated|similar|wrong|believe|think|guess|said|says|wrote|writes|told|claim\w*|according|pretend|imagine|hypothetical\w*)\b|n't\b|["?]/i;
const disputed =
	/\b(?:not|never|no longer|cannot|former\w*|previous\w*|used to|was|were|resigned|replaced|stepp\w+ (?:down|aside))\b|n't\b/i;
const negated = /\b(?:not|never|no longer|no|cannot|without)\b|n't\b/i;
const ruledOut =
	/\b(?:rul(?:e|ed|ing) out|pass(?:ed|ing)? on|off (?:the|our|my|your) (?:table|list|market)|no longer|withdr(?:ew|awn)|dropped|eliminated|removed|excluded|scrapped|fell through|decided against|rejected|terminated|cancell?ed|moved on|out of the running|sold|leased to|already leased|closed (?:last|in|on)|not (?:moving forward|proceeding|pursuing|interested|considering|available|an option|a fit))\b/i;
const pointsBack =
	/\b(?:that|this) (?:one|site|property|building|space|suite|location|address|place)\b/i;
const gone =
	/\b(?:that|this|it|one|site|property|building|space|suite|location|address|place)(?: is|'s| was) (?:out|dead|gone|done|unavailable|off)\b/i;
// Words about someone else's words, on either side of the claim. "Your note" and "I said" are ordinary.
const relayed = new RegExp(
	[
		"(?<!\\b(?:i|we|you)(?: have| just| already)? )\\b(?:said|says|told|wrote|writes|replied|replies|answered|responded|responds|stated|states|explained|confirmed|advised|relayed|passed along)\\b",
		"\\b(?:forwarded|forwarding|pasted|pasting|quot(?:ed|ing)|according to|on behalf of|heard (?:back )?from|as follows|the following|(?:see|is|are|his|her|their|[\\p{L}'-]+'s \\w+) below)\\b",
		"\\b(?:message|note|e-?mail|reply|response|answer|word) from\\b",
		"\\b(?:the|this|that|his|her|their|\\p{L}+'s) (?:\\p{L}+(?:'s)? ){0,2}(?:message|note|e-?mail|reply|response|answer|statement|comment|position|remarks|words)\\b(?! (?:blast|address|list)\\b)",
		"\\bto say\\b",
	].join("|"),
	"iu",
);
// A role that waits on something, or a made-up one. An ordinary "if you have questions" is neither.
const tentative =
	/\b(?:subject to|pending|contingent|conditional(?:ly)?|tentative(?:ly)?|awaiting|waiting (?:on|for)|yet|unless|provided that|assuming|if (?:i|we|they|it|my|our|the|approved|selected|hired|engaged|signed|appointed|confirmed)|once (?:i|we|they|it|my|our|the|approved|signed)|to be (?:approved|confirmed|signed|finalized)|suppose|imagine|hypothetical(?:ly)?|for example|template)\b/i;
const roleTopic =
	/\b(?:appoint\w*|engage(?:d|ment)|assignment|role|listing|represent\w*|agreement|agency|retain\w*|hired?|agent|broker|attorney|counsel|lender|landlord|owner|developer)\b/i;
const mandate =
	/\b(?:appointment|engagement|assignment|listing|representation|agreement|agency)\b/i;
const lapsed =
	/\b(?:expired?|lost|ended|over|lapsed|terminated|cancell?ed|withdrawn|resigned)\b/i;
const retracted =
	/\b(?:not (?:true|correct|accurate)|incorrect|mistaken|by mistake|misspoke|kidding|disregard|scratch that|correction|wrong (?:one|deal|person|building|property|address|site))\b/i;
const helperTitle =
	"(?<!\\b(?:my|our|your) )\\b(?:assistant|paralegal|secretary|coordinator|intern)\\b";

const thisOne = "(?:the|this|our|your|my) (?:subject |entire |whole )?";
const kindOf = "(?:(?:medical|dental|office|retail|commercial) ){0,2}";
const transaction =
	"(?:deal|transaction|purchase|sale|lease|loan|closing|offer|loi|contract|psa|acquisition|relocation)";
const party =
	"(?:seller|buyer|landlord|owner|tenant|borrower|client|purchaser)";
const patient = "(?:practice|clinic|office|tenant|buyer|client|purchaser)";
const objects: Record<DealContactRole, string> = {
	listing_agent: `(?:${premises}|${transaction}|${party})`,
	attorney: `(?:${premises}|${transaction}|${party}|practice|clinic)`,
	lender: `(?:${premises}|${transaction}|${party}|practice|clinic)`,
	property_owner: premises,
	landlord_rep: `(?:${premises}|${transaction})`,
	developer: premises,
	client_contact: patient,
};
// What may follow the place, so "the property next door" and "the purchase of a second clinic" do not pass as this one.
const ends = `(?=$|[.;!)]|,(?! (?:which|that|the one|where|located|near|at|on|in)\\b)| (?:and|so|today|now|this (?:week|month|spring|summer|fall|winter|year))\\b)`;
const onThis = `(?: (?:for|on|in) ${thisOne}(?:${transaction}|${party}))?`;
const elsewhere = new RegExp(
	`\\b(?:other|another|different|second|separate|neighbou?ring|adjacent) (?:\\p{L}+ )?(?:one|deal|address|location|${premises})\\b|\\bnext door\\b|\\bacross the (?:street|road)\\b|\\bdown the (?:street|road)\\b`,
	"iu",
);
const otherSide = /\b(?:landlord|seller|lessor|owner|listing|leasing)\b/i;

const greeting =
	"(?:(?:(?:hi|hello|hey|dear)(?: [\\p{L}.'-]+){0,3}|good (?:morning|afternoon|evening)(?: [\\p{L}.'-]+){0,3})[,!] )?";
const opening =
	"(?:(?:as (?:discussed|mentioned|noted)|yes|again|(?:just )?to confirm|for reference|fyi),? )?";

type Reading = {
	role: DealContactRole;
	name: NameParts;
	email: string;
	/** The person writes for an office or a broker, so "we" and its work are not their own role. */
	helper: boolean;
};
const fullName = ({ first, last }: NameParts) =>
	`(?:${escaped(first)} (?:\\p{L}\\.? )?${escaped(last)}|(?:mr|mrs|ms|dr)\\.? ${escaped(last)})`;
const speaks = ({ email, helper }: Reading, mail: EvidenceMail) =>
	mail.sender === email
		? helper
			? "i"
			: "(?:i|we)"
		: mail.sole_recipient === email
			? "you"
			: undefined;

/** The words after the role, when the sentence plainly gives it to this person. */
function roleStated(reading: Reading, mail: EvidenceMail, sentence: string) {
	const { role, helper } = reading;
	const named = fullName(reading.name);
	const speaker = speaks(reading, mail);
	const noun = `${roleNouns[role]}${wholeRole}`;
	const owned = `(?:the|our|my|your|their|[\\p{L}-]+'s) ${between}${noun}`;
	const act = helper ? undefined : roleActs[role];
	const lead = `^${greeting}${opening}`;
	const person = `${lead}(?:(?:my name is|this is) ${named}(?: (?:with|from|at|of) [^,.;]{1,60}?)?,? and )?(?:${[named, ...(speaker ? [speaker] : [])].join("|")})`;
	const introduced = `${lead}(?:(?:my name is|this is|i am|i'm) )?${named}, ${owned}`;
	for (const [pattern, own] of [
		[`${person}${being}${between}${noun}`, false],
		[introduced, false],
		[
			`(?<![\\p{L}'-])${owned}(?:,| is| will be|:)? ${named}(?![\\p{L}'-])`,
			false,
		],
		...(act ? [[`${person}(?:${being}| )${act}`, true] as const] : []),
	] as const) {
		const found = new RegExp(pattern, "iu").exec(sentence);
		if (found)
			return {
				rest: sentence.slice(found.index + found[0].length),
				/** The work itself names the place, as in "we are marketing the building". */
				placed: own,
			};
	}
	return;
}

const placesIn = (text: string, deals: EvidenceDeal["open_deals"]) =>
	rankFilingChoices({ text: "", subject: text, deals, vendors: [], leads: [] });

/** The open deal, and which of its sites a text names. */
function dealSites({ deal_id, open_deals }: EvidenceDeal) {
	const deal = open_deals.find((open) => open.deal_id === deal_id);
	if (!deal || deal.parked) return;
	const sites = deal.properties.map((property, index) => ({
		deal_id: String(index),
		name: "",
		client_name: null,
		properties: [property],
	}));
	return {
		count: sites.length,
		named: (text: string) =>
			placesIn(text, sites).flatMap(({ kind, id }) =>
				kind === "deal" ? [id] : [],
			),
		names: [
			deal.name,
			deal.client_name,
			...deal.properties.flatMap(({ name, address }) => [name, address]),
		].flatMap((name) => (name?.trim() ? [flat(name).toLowerCase()] : [])),
	};
}
type Sites = NonNullable<ReturnType<typeof dealSites>>;

/** Whether the sentence names this deal's place, only says "the property", or means somewhere else. */
function placeOf(
	role: DealContactRole,
	sentence: string,
	{ rest, placed }: { rest: string; placed: boolean },
	{ deal_id, shared_source, open_deals }: EvidenceDeal,
	sites: Sites,
): "named" | "general" | undefined {
	const mentioned = placesIn(sentence, open_deals);
	if (mentioned.some(({ id }) => id !== deal_id)) return;
	if (role === "client_contact" && otherSide.test(sentence)) return;
	const place = `,? (?:for|of|on|at|with) `;
	const object = `${thisOne}${kindOf}${objects[role]}`;
	const site = new RegExp(
		`^${place}(?:${object} (?:at|on|located at|known as) )?(?:the )?(.+)$`,
		"iu",
	).exec(rest)?.[1];
	const named =
		mentioned.length > 0 &&
		site !== undefined &&
		(/^\d/.test(site) ||
			sites.names.some((name) => site.toLowerCase().startsWith(name)));
	const onSite = siteRoles.includes(role) && sites.count > 1;
	if (onSite && !(named && sites.named(sentence).length)) return;
	if (named) return "named";
	return !shared_source &&
		new RegExp(
			`^${placed ? "" : `${place}${object}`}${onThis}${ends}`,
			"iu",
		).test(rest)
		? "general"
		: undefined;
}

/** "The property" is only this deal's while nothing in the thread is about another place. */
function aboutElsewhere(
	message: string[],
	mails: EvidenceMail[],
	{ deal_id, open_deals }: EvidenceDeal,
) {
	const outside = (text: string) =>
		placesIn(text, open_deals).filter(({ id }) => id !== deal_id);
	return (
		message.some((text) => elsewhere.test(text) || outside(text).length) ||
		mails.some(
			({ subject, written }) =>
				outside(flat(subject)).length ||
				// An office address in a signature is a new place, but never another open deal.
				paragraphs(written).some((text) =>
					outside(text).some(({ kind }) => kind === "deal"),
				),
		)
	);
}

/** A sentence that sets a place aside counts against this one unless it names a different one. */
function setAside(
	claimed: (string | null)[],
	mails: EvidenceMail[],
	{ deal_id, open_deals }: EvidenceDeal,
	sites: Sites,
) {
	return mails.some(({ subject, written }) =>
		[flat(subject), ...sentences(written)].some((text) => {
			const places = sites.named(text);
			const ours =
				claimed.length > 0 && places.some((place) => claimed.includes(place));
			if (ours)
				return negated.test(text) || ruledOut.test(text) || gone.test(text);
			if (places.length && claimed.length) return false;
			if (placesIn(text, open_deals).some(({ id }) => id !== deal_id))
				return false;
			return (
				ruledOut.test(text) ||
				gone.test(text) ||
				(pointsBack.test(text) && negated.test(text))
			);
		}),
	);
}

const properName = "(\\p{Lu}[\\p{L}'-]+ (?:\\p{Lu}\\.? )?\\p{Lu}[\\p{L}'-]+)";
/** Whether someone other than this person is put in the role, by name, by their own "I" or by their signature. */
function heldByAnother(
	{ role, name, email }: Reading,
	mail: EvidenceMail,
	claimed: (string | null)[],
	sites: Sites,
) {
	if (!siteRoles.includes(role)) return false;
	// A listing broker and the landlord's broker are the same seat seen from two sides.
	const seats: DealContactRole[] =
		role === "listing_agent" || role === "landlord_rep"
			? ["listing_agent", "landlord_rep"]
			: [role];
	const otherSite = (text: string) => {
		const places = sites.named(text);
		return (
			claimed.length > 0 &&
			places.length > 0 &&
			!places.some((place) => claimed.includes(place))
		);
	};
	return seats.some((seat) => {
		const noun = `(?i:${roleNouns[seat]})${wholeRole}`;
		const holder = new RegExp(
			`${properName}${being}${between}${noun}|${noun}(?:,| is| will be|:) ${properName}`,
			"u",
		);
		const act = roleActs[seat];
		const claims = new RegExp(
			`\\b(?:i|we|(?:our|my) \\p{L}+)(?:${being}${between}${roleNouns[seat]}${wholeRole}${act ? `|(?:${being}| )${act}` : ""})`,
			"iu",
		);
		const titled = new RegExp(`^${between}${roleNouns[seat]}$`, "iu");
		const text = sentences(mail.written).filter((line) => !otherSite(line));
		return (
			text.some((sentence) => {
				const [, before, after] = holder.exec(sentence) ?? [];
				const other = before ?? after;
				return other && !sameName(other, name);
			}) ||
			(mail.sender !== email &&
				(text.some((sentence) => claims.test(sentence)) ||
					mail.written
						.split("\n")
						.some((line) => pieces(flat(line)).some((p) => titled.test(p)))))
		);
	});
}

/** Anything in the thread that denies the role, gives it to someone else or gives this person a second one. */
function contradicted(
	reading: Reading,
	mails: EvidenceMail[],
	claimed: (string | null)[],
	deal: EvidenceDeal,
	sites: Sites,
) {
	const { role, name } = reading;
	const noun = new RegExp(`\\b${roleNouns[role]}${wholeRole}`, "iu");
	const named = new RegExp(`(?<![\\p{L}'-])${fullName(name)}`, "iu");
	return mails.some((mail) => {
		if (heldByAnother(reading, mail, claimed, sites)) return true;
		const speaker = speaks(reading, mail);
		const theirs = speaker && new RegExp(`\\b${speaker}\\b`, "iu");
		return sentences(mail.written).some((sentence) => {
			if (speaker && retracted.test(sentence)) return true;
			if (tentative.test(sentence) && roleTopic.test(sentence)) return true;
			if (
				mandate.test(sentence) &&
				(lapsed.test(sentence) || negated.test(sentence))
			)
				return true;
			if (
				noun.test(sentence) &&
				disputed.test(sentence) &&
				(named.test(sentence) || theirs?.test(sentence))
			)
				return true;
			return dealContactRoles.some((second) => {
				if (second === role) return false;
				const stated = roleStated({ ...reading, role: second }, mail, sentence);
				return stated && placeOf(second, sentence, stated, deal, sites);
			});
		});
	});
}

/** The sender's lines on each side of the claim, up to the person's own signature. */
function around(sentence: string, text: string, name: NameParts) {
	const at = new RegExp(escaped(sentence).replace(/ /g, "\\s+"), "u").exec(
		text,
	);
	if (!at) return;
	const split = (part: string) => part.split("\n").map(flat).filter(Boolean);
	const after = split(text.slice(at.index + at[0].length));
	const typed = new RegExp(`^${fullName(name)}\\b`, "iu");
	const signed = after.findIndex(
		(line) => signs(line, name) || typed.test(line),
	);
	return {
		before: split(text.slice(0, at.index)),
		after: signed < 0 ? after : after.slice(0, signed),
	};
}
type Around = NonNullable<ReturnType<typeof around>>;

const salutation = /^(?:hi|hello|hey|dear|good)\b/i;
const thanks =
	/\bthank(?:s| you)(?: so much| again)? for (?:the|your) (?:\p{L}+ )?(?:message|note|e-?mail|reply|response)(?=[.,!])/giu;
/** Someone else's words or sign-off around a claim, where the header alone would credit the sender. */
function spokenByAnother({ before, after }: Around, name: NameParts) {
	const signsOff = (line: string) =>
		!closing.test(line) &&
		line.toLowerCase() !== name.first &&
		/^(?:\p{Lu}[\p{L}'-]+|\p{Lu}[\p{L}'-]+ \p{Lu}[^.!?]*)$/u.test(line);
	return (
		before.at(-1)?.endsWith(":") ||
		// Lines are joined, since mail wraps a sentence wherever it likes.
		relayed.test(before.join(" ").replace(thanks, "")) ||
		relayed.test(after.join(" ").replace(thanks, "")) ||
		before.some(
			(line) =>
				!salutation.test(line) &&
				!line.endsWith(",") &&
				!sameName(line, name) &&
				signsOff(line),
		) ||
		after
			.flatMap((line) => line.split(sentenceEnd))
			.some((typedLine) => {
				const line = typedLine.replace(/^[^\p{L}\p{N}]+/u, "");
				const [first = "", ...others] = pieces(line);
				// "Regards, Sam" signs for Sam, whatever word it opens with.
				return closing.test(first) ? others.some(signsOff) : signsOff(line);
			})
	);
}

/** Checks the quotes against the mail itself. Anything unclear returns undefined and stays for a partner. */
export function provenContact(
	contact: DocWorkDealContact,
	name: NameParts,
	sources: EvidenceMail[],
	deal: EvidenceDeal,
): ProvenContact | undefined {
	const sites = dealSites(deal);
	if (!sites) return;
	const mails = sources.map((mail) => ({
		...mail,
		written: ownWords(mail.written),
	}));
	const mailOf = ({ activity_id }: { activity_id: string }) =>
		mails.find((mail) => mail.activity_id === activity_id);
	const { identity, role_evidence, role, email } = contact;
	const [identityMail, roleMail] = [mailOf(identity), mailOf(role_evidence)];
	if (!identityMail || !roleMail) return;
	const sentence = sentences(roleMail.written).find((text) =>
		holds(text, role_evidence.quote),
	);
	if (!sentence || qualified.test(sentence)) return;
	// The identity has to stand on its own words, not on the sentence that states the role.
	const rest = flat(identityMail.written).replace(
		identityMail === roleMail ? sentence : "",
		"\n",
	);
	if (
		!rest.split("\n").some((text) => holds(text, identity.quote)) ||
		!identityHolds(contact, name, identityMail, mails)
	)
		return;
	const own = mails.filter(({ sender }) => sender === email);
	const titled = (title: string) =>
		own.some(({ sender_name, written }) =>
			new RegExp(`${fullName(name)}[\\s\\S]{0,80}?${title}`, "iu").test(
				`${sender_name ?? ""}\n${written}`,
			),
		);
	if (role !== "client_contact" && titled(helperTitle)) return;
	const reading = { role, name, email, helper: titled("\\bassociate\\b") };
	const stated = roleStated(reading, roleMail, sentence);
	const place = stated && placeOf(role, sentence, stated, deal, sites);
	const context = around(sentence, roleMail.written, name);
	if (!place || !context) return;
	const message = [context.before, context.after].map((lines) =>
		lines.join(" "),
	);
	const claimed = sites.named(sentence);
	if (
		message.some((text) => tentative.test(text)) ||
		(roleMail.sender === email && spokenByAnother(context, name)) ||
		(place === "general" && aboutElsewhere(message, mails, deal)) ||
		setAside(claimed, mails, deal, sites) ||
		contradicted(reading, mails, claimed, deal, sites)
	)
		return;
	return signatureFields(contact, own, name);
}
