import type { DealContactRole } from "../shared/doc-handled.ts";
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

const between =
	"(?:(?!(?:not|never|no|formerly|former|previously|previous|assistant|assisting|associate|with|at|to|for|of|from|under)\\b)[\\p{L}'&-]+ ){0,5}?";
// "Jane's the agent" says who she is, while "Jane's agent" is someone else.
const being =
	"(?:'m|'re|'s(?= (?:the|an?|our|your|their)\\b)| am| is| are| will be| serve as| serves as| act as| acts as| am acting as| is acting as) ";
const premises =
	"(?:property|building|space|suite|site|parcel|land|project|development)";
const roleNouns: Record<DealContactRole, string> = {
	listing_agent:
		"(?:(?:listing|leasing|selling) (?:agent|broker|representative)|(?:landlord|seller|owner)(?:'s)? (?:agent|broker))",
	attorney: "(?:attorney|lawyer|counsel)",
	lender: "(?:lender|loan officer|banker)",
	landlord: "(?:landlord|lessor|owner)",
	developer: "developer",
	client_contact:
		"(?:point of contact|contact|office manager|practice manager|practice administrator)",
};
const roleActs: Partial<Record<DealContactRole, string>> = {
	listing_agent: `(?:listing|list|marketing|market) (?:the|this|our) ${premises}`,
	lender: `(?:financing|funding) (?:the|this|your) (?:${premises}|loan|purchase|acquisition)`,
	landlord: `own (?:the|this) ${premises}`,
	developer: `developing (?:the|this|our) ${premises}`,
};
// "The owner's attorney" is not the owner, and "listing agent assistant" is not the agent.
const wholeRole =
	"\\b(?!'s|-| (?:agent|broker|rep|representative|attorney|counsel|assistant|associate|side)\\b)";
const supportTitle =
	/\b(?:assistant|associate|paralegal|secretary|coordinator|intern)\b/i;

function roleStated(
	{ role, email, identity, title }: DocWorkDealContact,
	{ first, last }: NameParts,
	mail: EvidenceMail,
	sentence: string,
) {
	const named = `(?:${escaped(first)} (?:\\p{L}\\.? )?${escaped(last)}|(?:mr|mrs|ms|dr)\\.? ${escaped(last)})`;
	// A helper's "we" speaks for the office, not for a role of their own.
	const helper = supportTitle.test(`${identity.quote} ${title?.quote ?? ""}`);
	const speaker =
		mail.sender === email
			? [helper ? "i" : "(?:i|we)"]
			: mail.sole_recipient === email
				? ["you"]
				: [];
	const person = `(?<![\\p{L}'-])(?:${[named, ...speaker].join("|")})`;
	const noun = `${roleNouns[role]}${wholeRole}`;
	const owned = `(?:the|our|my|your|their|[\\p{L}-]+'s) ${between}${noun}`;
	const act = roleActs[role];
	return [
		`${person}${being}${between}${noun}`,
		`(?<![\\p{L}'-])${owned}(?:,| is| will be|:)? ${named}(?![\\p{L}'-])`,
		`(?<![\\p{L}'-])${named}, ${owned}`,
		...(act ? [`${person}(?:${being}| )${act}`] : []),
	].some((pattern) => new RegExp(pattern, "iu").test(sentence));
}

const thisTransaction =
	/\b(?:the|this|our|your|my) (?:[\p{L}'-]+ ){0,3}?(?:property|building|space|suite|site|parcel|land|deal|transaction|purchase|sale|lease|loan|closing|offer|loi|contract|psa|project|development|acquisition|practice|clinic|relocation)\b/iu;
const thisSide =
	/\b(?:the|this|our|your) (?:seller|buyer|landlord|owner|tenant|borrower|client|purchaser)\b/i;
const clientSide =
	/\b(?:our|the) (?:[\p{L}'-]+ ){0,2}?(?:practice|clinic|office|tenant|buyer|client|purchaser)\b/iu;
const otherSide = /\b(?:landlord|seller|lessor|owner|listing|leasing)\b/i;

function aboutThisDeal(
	role: DealContactRole,
	sentence: string,
	{ deal_id, shared_source, open_deals }: EvidenceDeal,
) {
	const mentioned = rankFilingChoices({
		text: "",
		subject: sentence,
		deals: open_deals,
		vendors: [],
		leads: [],
	});
	if (mentioned.some(({ id }) => id !== deal_id)) return false;
	const named = mentioned.length > 0;
	if (shared_source && !named) return false;
	if (role === "client_contact")
		return (named || clientSide.test(sentence)) && !otherSide.test(sentence);
	return (
		named ||
		thisTransaction.test(sentence) ||
		// "I am the owner" alone does not say of what.
		(role !== "landlord" && thisSide.test(sentence))
	);
}

const sentenceEnd =
	/(?<!\b(?:dr|mr|mrs|ms|st|ave|rd|blvd|ste|no|inc|co|\p{L})\.)(?<=[.!?])\s+/iu;
const sentences = (text: string) =>
	tidy(text)
		.split(/\n\s*\n/)
		.flatMap((paragraph) => flat(paragraph).split(sentenceEnd));

/** Checks the quotes against the mail itself. Anything unclear returns undefined and stays for a partner. */
export function provenContact(
	contact: DocWorkDealContact,
	name: NameParts,
	sources: EvidenceMail[],
	deal: EvidenceDeal,
): ProvenContact | undefined {
	const mails = sources.map((mail) => ({
		...mail,
		written: beforeEmailHistory(mail.written),
	}));
	const mailOf = ({ activity_id }: { activity_id: string }) =>
		mails.find((mail) => mail.activity_id === activity_id);
	const { identity, role_evidence, role, email } = contact;
	const [identityMail, roleMail] = [mailOf(identity), mailOf(role_evidence)];
	if (!identityMail || !roleMail) return;
	const sentence = sentences(roleMail.written).find((text) =>
		holds(text, role_evidence.quote),
	);
	if (!sentence) return;
	// The identity has to stand on its own words, not on the sentence that states the role.
	const rest = flat(identityMail.written).replace(
		identityMail === roleMail ? sentence : "",
		"\n",
	);
	if (
		!rest.split("\n").some((text) => holds(text, identity.quote)) ||
		!identityHolds(contact, name, identityMail, mails) ||
		!roleStated(contact, name, roleMail, sentence) ||
		!aboutThisDeal(role, sentence, deal)
	)
		return;
	const ownWords = (field: DocWorkDealContact["phone"]) => {
		const mail = field && mailOf(field);
		return mail?.sender === email && holds(mail.written, field?.quote ?? "")
			? field
			: undefined;
	};
	const stated = (field: DocWorkDealContact["phone"]) => {
		const own = ownWords(field);
		return own && holds(own.quote, own.value) ? flat(own.value) : null;
	};
	const typed = ownWords(contact.phone);
	const phone = typed && phoneNumber(typed.value);
	return {
		phone:
			phone &&
			!/\bfax\b|\bf:/i.test(typed.quote) &&
			phoneInBody(typed.quote, phone.number)
				? phone
				: null,
		company: stated(contact.company),
		title: stated(contact.title),
	};
}
