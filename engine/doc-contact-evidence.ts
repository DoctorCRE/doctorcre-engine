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

/** Phone, company and title, read until the first line that is none of them, since what follows may be someone else's. */
function signatureFields(
	{ phone, company, title }: DocWorkDealContact,
	mails: EvidenceMail[],
	name: NameParts,
): ProvenContact {
	const read: ProvenContact = { phone: null, company: null, title: null };
	const wanted = phone && phoneNumber(phone.value);
	for (const { activity_id, written } of mails) {
		const given = (field: DocWorkDealContact["phone"]) =>
			field?.activity_id === activity_id &&
			holds(written, field.quote) &&
			holds(field.quote, field.value)
				? flat(field.value)
				: undefined;
		const [job, firm] = [given(title), given(company)];
		const fits = (piece: string) => {
			if (piece === job) read.title = piece;
			else if (piece === firm) read.company = piece;
			else if (/\d{3}\D{0,3}\d{4}/.test(piece)) {
				if (piece.replace(phoneLabel, "").search(/\p{L}/u) >= 0) return false;
				if (
					wanted &&
					phone?.activity_id === activity_id &&
					phoneInBody(piece, wanted.number)
				)
					read.phone = wanted;
			} else
				return (
					signs(piece, name) ||
					credential.test(piece) ||
					/^\S+@\S+$|^(?:https?:\/\/|www\.)\S+$/i.test(piece)
				);
			return true;
		};
		signatureLines(written, name).every(
			(line) => fits(line) || pieces(line).every(fits),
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
const ruledOut =
	/\b(?:rul(?:e|ed|ing) out|pass(?:ed|ing)? on|off the (?:table|list|market)|no longer|withdr(?:ew|awn)|dropped|eliminated|fell through|decided against|rejected|terminated|cancell?ed|moved on|out of the running|sold|leased to|already leased|closed (?:last|in|on)|not (?:moving forward|proceeding|pursuing|interested|considering|available|an option|a fit))\b/i;
const relayed =
	/(?<!\bi )\b(?:said|says|told|wrote|writes)\b|\b(?:forwarded|forwarding|pasted|pasting|quot(?:ed|ing)|(?:message|note|e-?mail|reply|response|word) from|according to|on behalf of)\b/i;
const retracted =
	/\b(?:not (?:true|correct|accurate)|incorrect|mistaken|by mistake|misspoke|kidding|disregard|scratch that|correction)\b/i;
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

const streetsIn = (
	text: string,
	deals: EvidenceDeal["open_deals"],
): (string | null)[] =>
	rankFilingChoices({ text: "", subject: text, deals, vendors: [], leads: [] })
		.filter(({ kind }) => kind === "deal")
		.map(({ id }) => id);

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
		named: (text: string) => streetsIn(text, sites),
		names: [
			deal.name,
			deal.client_name,
			...deal.properties.flatMap(({ name, address }) => [name, address]),
		].flatMap((name) => (name?.trim() ? [flat(name).toLowerCase()] : [])),
	};
}
type Sites = NonNullable<ReturnType<typeof dealSites>>;

function aboutThisDeal(
	role: DealContactRole,
	sentence: string,
	{ rest, placed }: { rest: string; placed: boolean },
	{ deal_id, shared_source, open_deals }: EvidenceDeal,
	sites: Sites,
) {
	const mentioned = rankFilingChoices({
		text: "",
		subject: sentence,
		deals: open_deals,
		vendors: [],
		leads: [],
	});
	if (mentioned.some(({ id }) => id !== deal_id)) return false;
	if (role === "client_contact" && otherSide.test(sentence)) return false;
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
	if (onSite && !(named && sites.named(sentence).length)) return false;
	if (named) return true;
	return (
		!shared_source &&
		new RegExp(
			`^${placed ? "" : `${place}${object}`}${onThis}${ends}`,
			"iu",
		).test(rest)
	);
}

/** A passage that sets aside the site the role names, or the deal when neither names a site. */
function setAside(sentence: string, mails: EvidenceMail[], sites: Sites) {
	const claimed = sites.named(sentence);
	const general = new RegExp(
		`\\b${thisOne}${kindOf}(?:${premises}|${transaction})\\b`,
		"iu",
	);
	return mails
		.flatMap(({ written }) => paragraphs(written))
		.some((paragraph) =>
			paragraph.split(sentenceEnd).some((text) => {
				if (!ruledOut.test(text)) return false;
				const own = sites.named(text);
				const places = own.length ? own : sites.named(paragraph);
				return places.length && claimed.length
					? places.some((place) => claimed.includes(place))
					: places.length > 0 || general.test(text);
			}),
		);
}

/** Another sentence in the thread that denies the role, gives it to someone else or gives this person a second one. */
function contradicted(
	reading: Reading,
	mails: EvidenceMail[],
	deal: EvidenceDeal,
	sites: Sites,
) {
	const { role, name } = reading;
	const noun = new RegExp(`\\b${roleNouns[role]}${wholeRole}`, "iu");
	const named = new RegExp(`(?<![\\p{L}'-])${fullName(name)}`, "iu");
	const holder = siteRoles.includes(role)
		? new RegExp(
				`(\\p{Lu}[\\p{L}'-]+ (?:\\p{Lu}\\.? )?\\p{Lu}[\\p{L}'-]+)${being}${between}${roleNouns[role]}\\b|${roleNouns[role]}(?:,| is| will be|:) (\\p{Lu}[\\p{L}'-]+ (?:\\p{Lu}\\.? )?\\p{Lu}[\\p{L}'-]+)`,
				"u",
			)
		: undefined;
	return mails.some((mail) => {
		const speaker = speaks(reading, mail);
		const theirs = speaker && new RegExp(`\\b${speaker}\\b`, "iu");
		return sentences(mail.written).some((sentence) => {
			if (speaker && retracted.test(sentence)) return true;
			const [, before, after] = holder?.exec(sentence) ?? [];
			const other = before ?? after;
			if (other && !sameName(other, name)) return true;
			if (
				noun.test(sentence) &&
				disputed.test(sentence) &&
				(named.test(sentence) || theirs?.test(sentence))
			)
				return true;
			return dealContactRoles.some((second) => {
				if (second === role) return false;
				const stated = roleStated({ ...reading, role: second }, mail, sentence);
				return stated && aboutThisDeal(second, sentence, stated, deal, sites);
			});
		});
	});
}

/** Someone else's words or sign-off around a first-person claim, where the header alone would credit the sender. */
function spokenByAnother(sentence: string, text: string, name: NameParts) {
	const at = new RegExp(escaped(sentence).replace(/ /g, "\\s+"), "u").exec(
		text,
	);
	if (!at) return true;
	const before = text.slice(0, at.index).trimEnd();
	const after = text
		.slice(at.index + at[0].length)
		.split("\n")
		.flatMap((line) => flat(line).split(sentenceEnd))
		.filter(Boolean);
	const typed = new RegExp(`^${fullName(name)}\\b`, "iu");
	const signed = after.findIndex(
		(line) => signs(line, name) || typed.test(line),
	);
	const message = signed < 0 ? after : after.slice(0, signed);
	const signsOff = (line: string) =>
		!closing.test(line) &&
		line.toLowerCase() !== name.first &&
		/^(?:\p{Lu}[\p{L}'-]+|\p{Lu}[\p{L}'-]+ \p{Lu}[^.!?]*)$/u.test(line);
	return (
		before.endsWith(":") ||
		relayed.test([before, ...message].join("\n")) ||
		message.some((typedLine) => {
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
	if (
		!stated ||
		!aboutThisDeal(role, sentence, stated, deal, sites) ||
		(roleMail.sender === email &&
			spokenByAnother(sentence, roleMail.written, name)) ||
		setAside(sentence, mails, sites) ||
		contradicted(reading, mails, deal, sites)
	)
		return;
	return signatureFields(contact, own, name);
}
