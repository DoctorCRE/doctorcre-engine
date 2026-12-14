export const brokerQuestions = [
	"dimensions",
	"utilities",
	"restrictions",
	"parking",
	"delivery",
	"availability",
	"rate",
	"economic_terms",
	"documents",
] as const;

export type BrokerQuestion = (typeof brokerQuestions)[number];

export const brokerQuestionLabels: Record<BrokerQuestion, string> = {
	dimensions: "Dimensions",
	utilities: "Utilities",
	restrictions: "Use restrictions",
	parking: "Parking",
	delivery: "Delivery condition",
	availability: "Availability",
	rate: "Asking rate and pricing basis",
	economic_terms: "Other economic terms",
	documents: "Flyer and floor plan",
};

const prompts: Record<BrokerQuestion, string> = {
	dimensions:
		"What are the rentable and usable square footage and the suite dimensions?",
	utilities: "What power, water, plumbing and HVAC are in place?",
	restrictions:
		"What uses are permitted, and are there any use restrictions or exclusives?",
	parking: "How many parking spaces come with the suite, and are any reserved?",
	delivery: "In what condition will the space be delivered?",
	availability: "Which suites are available, and when can they be delivered?",
	rate: "What is the asking rate or purchase price? For rent, please specify the billing unit and expense basis (NNN, gross or modified gross).",
	economic_terms:
		"What are the other economic terms, including any expenses, allowances or concessions?",
	documents: "Could you share the current flyer and floor plan?",
};

export type BrokerContact = {
	kind: "listing_agent" | "landlord_rep" | "market_contact";
	id: string;
	name: string;
	email: string | null;
};

type ContactResolution = BrokerContact | { kind: "missing" | "ambiguous" };

export type BrokerDraft = { to: string | null; subject: string; body: string };
export type BrokerPricing = "missing" | "unpriced" | "quoted";

const number = String.raw`\d+(?:,\d{3})*(?:\.\d+)?(?:\s*USD)?`;
const amount = String.raw`(?:\$\s*)?${number}`;
const period = "(?:year|yr|month|mo)";
const area = "(?:sf|psf|square foot)";
const unit = String.raw`(?:/\s*(?:${area}\s*/\s*)?${period}|per\s+(?:${area}\s+(?:per\s+)?)?${period}|monthly|annually)`;
const quotedPrice = new RegExp(
	String.raw`\b(?:monthly rent|annual rent|total purchase price)\s*[:=]?\s*${amount}\b|(?:\$\s*|\b)${number}\s*${unit}\b`,
	"gi",
);

export function quotePricing(quote: string): BrokerPricing {
	const prices = quote.match(quotedPrice) ?? [];
	const dollars = quote.match(/\$\s*(?=\d)/g) ?? [];
	return prices.length > 0 &&
		prices.filter((price) => price.includes("$")).length === dollars.length
		? "quoted"
		: "unpriced";
}

export type BrokerRequestGroup = {
	property: { id: string; address: string };
	contact: ContactResolution;
	open_questions: BrokerQuestion[];
	pricing: BrokerPricing;
	draft: BrokerDraft | null;
};

export type BrokerRequests = { groups: BrokerRequestGroup[] };

export function brokerInquiry(
	address: string,
	to: string | null,
	questions: readonly BrokerQuestion[],
): BrokerDraft | null {
	if (!questions.length) return null;
	const site = address.replace(/\s+/g, " ").trim();
	return {
		to,
		subject: `Questions about ${site}`,
		body: [
			"Hello,",
			`Could you help with a few questions about ${site}?`,
			questions.map((question) => `• ${prompts[question]}`).join("\n"),
			"Thank you.",
		].join("\n\n"),
	};
}

type SourceKind = "reply" | "document";
export type BrokerEvidence = { kind: SourceKind; id: string; quote: string };
export type BrokerClaim = {
	quote: string;
	source: { kind: SourceKind | "suite" | "offer"; id: string };
};

export type BrokerClaimReview = {
	state: "new" | "matches" | "disputed";
	recorded: BrokerClaim | null;
	incoming: BrokerClaim;
	pricing: BrokerPricing | null;
};
