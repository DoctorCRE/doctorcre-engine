import { type Expression, sql } from "kysely";
import type {
	PlaybookRepresentation,
	RepresentationFile,
} from "../../shared/deal-playbook.ts";
import type {
	DealRequirements,
	IntakeCheck,
	IntakeContact,
	IntakeDraft,
	PlanIntakePrep,
	ProfessionalRole,
} from "../../shared/deals.ts";
import type { SourcedRevision } from "../knowledge/market.ts";
import { agreementOf, representationOf } from "./representation.ts";
import { spaceNeedOrder } from "./space-needs.ts";

type Party = IntakeContact & { role: string };

type Guidance = Pick<
	SourcedRevision,
	"title" | "notes" | "sources" | "freshness"
>;

export type IntakeSubject = {
	id: string;
	name: string;
	owner: string | null;
	kind: string | null;
	reason: string | null;
	client_name: string | null;
	client_email: string | null;
	participants: Party[];
	market: string | null;
	market_agent: string | null;
	account_name: string | null;
	account_owner: string | null;
	target_move_in_on: string | null;
	renews_lease: { address: string; expiration_on: string | null } | null;
	properties: { id: string }[];
	checklist: {
		phases: {
			items: {
				id: string;
				label: string;
				status: string;
				guidance?: Guidance[];
			}[];
		}[];
	};
};

type SpaceNeed = Omit<DealRequirements, "market_id" | "target_move_in_on"> & {
	market: string | null;
};

export type IntakeFacts = {
	representation: PlaybookRepresentation;
	need: SpaceNeed | null;
};

type Category = "lease" | "renewal" | "purchase" | "land" | "build" | "other";

const INTAKE_STEPS = new Set([
	"representation",
	"requirements",
	"market_survey",
	"financing_prework",
	"purchase_lease_analysis",
	"current_lease_abstraction",
	"renewal_analysis",
	"feasibility",
]);
const LATER_PHASES = new Set([
	"legal",
	"due_diligence",
	"closing",
	"closed",
	"invoiced",
]);
const FINANCED = new Set<Category>(["purchase", "land", "build"]);
const CLIENT_SIDE = new Set(["client_contact"]);
const LISTING_SIDE = new Set([
	"listing_agent",
	"property_owner",
	"landlord_rep",
]);

const ROLES: {
	role: ProfessionalRole;
	label: string;
	slugs: string[];
	fits: Category[];
	reason: string;
}[] = [
	{
		role: "attorney",
		label: "Attorney",
		slugs: ["attorney"],
		fits: ["lease", "renewal", "purchase", "land", "build", "other"],
		reason: "Reviews the LOI and the final agreement before the client signs.",
	},
	{
		role: "lender",
		label: "Lender",
		slugs: ["lender"],
		fits: ["purchase", "land", "build"],
		reason: "Pre-qualifies the client so offers rest on real financing.",
	},
	{
		role: "title",
		label: "Title and escrow",
		slugs: ["title"],
		fits: ["purchase", "land"],
		reason: "Opens title and holds earnest money once a contract is signed.",
	},
	{
		role: "cpa",
		label: "CPA",
		slugs: ["cpa", "accountant"],
		fits: ["purchase", "land", "build"],
		reason: "Advises on the buying entity and the purchase structure.",
	},
	{
		role: "contractor",
		label: "Contractor",
		slugs: ["contractor"],
		fits: ["lease", "build"],
		reason: "Prices the build-out so improvement terms match real costs.",
	},
	{
		role: "architect",
		label: "Architect",
		slugs: ["architect"],
		fits: ["lease", "land", "build"],
		reason: "Tests each space against the practice's layout before touring.",
	},
	{
		role: "equipment_it",
		label: "Equipment and IT",
		slugs: ["equipment", "it", "technology"],
		fits: ["lease", "build"],
		reason: "Plans equipment, power and cabling needs ahead of the move.",
	},
];

const KIND_LABELS: Record<string, string> = {
	lease: "Lease",
	purchase: "Purchase",
	land: "Land",
	sale_leaseback: "Sale-leaseback",
	build_to_suit: "Build-to-suit",
	other: "Other",
};
const REASON_LABELS: Record<string, string> = {
	start_up: "Start-up",
	relocation: "Relocation",
	expansion: "Expansion",
	renewal: "Renewal",
	additional_office: "Additional office",
};

const partner = (slug: string | null) =>
	slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : "the owner";
const sf = (value: number) => value.toLocaleString("en-US");
const emailsOf = (parties: IntakeContact[]) =>
	parties.flatMap(({ email }) => (email ? [email] : []));
const contactOf = ({ name, email, phone }: Party): IntakeContact => ({
	name,
	email,
	phone,
});

function categoryOf({ kind, reason }: IntakeSubject): Category {
	if (reason === "renewal") return "renewal";
	if (kind === "purchase" || kind === "sale_leaseback") return "purchase";
	if (kind === "land") return "land";
	if (kind === "build_to_suit") return "build";
	if (kind === "lease" || (kind === null && reason !== null)) return "lease";
	return "other";
}

const stepsOf = ({ checklist }: IntakeSubject) =>
	checklist.phases.flatMap(({ items }) => items);

function representationState({
	agreement,
	skip_reason,
}: PlaybookRepresentation): PlanIntakePrep["representation"] {
	if (agreement.status === "executed")
		return {
			state: "signed",
			detail: `Signed ETL on file: ${agreement.signed.name}.`,
		};
	if (skip_reason !== null)
		return { state: "skipped", detail: `Skipped: ${skip_reason}` };
	if (agreement.status === "none")
		return { state: "missing", detail: "No ETL on file." };
	return {
		state: "awaiting_signature",
		detail: `Sent and awaiting signature: ${agreement.sent.name}.`,
	};
}

function welcomeRecipients(subject: IntakeSubject): IntakeContact[] {
	const client: IntakeContact[] = subject.client_name
		? [{ name: subject.client_name, email: subject.client_email, phone: null }]
		: [];
	return [
		...client,
		...subject.participants
			.filter(({ role }) => CLIENT_SIDE.has(role))
			.map(contactOf),
	];
}

function holdsOf(
	subject: IntakeSubject,
	facts: IntakeFacts,
	recipients: IntakeContact[],
) {
	return [
		facts.representation.outreach === "unconfirmed" &&
			(facts.representation.agreement.status === "none"
				? "No ETL is signed or waived. Hold welcome and listing-side outreach until a partner settles it."
				: "The ETL is not signed yet. Hold welcome and listing-side outreach until it is."),
		!subject.client_name && "No client on this deal yet.",
		subject.client_name &&
			!emailsOf(recipients).length &&
			"No reviewed client email on file. The welcome note is copy only.",
	].filter((hold): hold is string => Boolean(hold));
}

type Fact = PlanIntakePrep["feasibility"]["verified"][number];
type Question = PlanIntakePrep["feasibility"]["unverified"][number];
type Feasibility = { verified: Fact[]; unverified: Question[] };

function dealTypeFact({ kind, reason }: IntakeSubject): Fact[] {
	const parts = [
		kind && (KIND_LABELS[kind] ?? kind),
		reason && (REASON_LABELS[reason] ?? reason),
	].filter((part): part is string => Boolean(part));
	return parts.length
		? [{ label: "Deal type", value: parts.join(" · "), source: "Deal record" }]
		: [];
}

function sizeValue({ min_sf, max_sf }: SpaceNeed) {
	if (min_sf === null) return max_sf === null ? null : `up to ${sf(max_sf)} SF`;
	if (max_sf === null) return `at least ${sf(min_sf)} SF`;
	return min_sf === max_sf
		? `${sf(min_sf)} SF`
		: `${sf(min_sf)}–${sf(max_sf)} SF`;
}

function needFacts(need: SpaceNeed | null, category: Category): Fact[] {
	if (!need) return [];
	const source = `Space need “${need.name}”`;
	const rent =
		need.max_rate_sf_yr !== null &&
		(category === "lease" || category === "renewal")
			? `Up to $${need.max_rate_sf_yr.toFixed(2)}/SF/yr`
			: null;
	return (
		[
			["Size", sizeValue(need)],
			["Space type", need.space_type],
			["Rent budget", rent],
			["Must-haves", need.must_haves],
		] as const
	).flatMap(([label, value]) => (value ? [{ label, value, source }] : []));
}

function timingFacts(subject: IntakeSubject): Fact[] {
	const lease = subject.renews_lease;
	return [
		...(subject.target_move_in_on
			? [
					{
						label: "Target move-in",
						value: subject.target_move_in_on,
						source: "Plan date",
					},
				]
			: []),
		...(lease?.expiration_on
			? [
					{
						label: "Current lease ends",
						value: lease.expiration_on,
						source: `Lease at ${lease.address}`,
					},
				]
			: []),
	];
}

// A lender on the deal is not pre-qualification, so the Financing question stays open.
function lenderFact(subject: IntakeSubject): Fact[] {
	const lenders = subject.participants.filter(({ role }) => role === "lender");
	return lenders.length
		? [
				{
					label: "Lender on file",
					value: lenders.map(({ name }) => name).join(", "),
					source: "Deal participants",
				},
			]
		: [];
}

function questionsOf(
	subject: IntakeSubject,
	category: Category,
	known: Set<string>,
): Question[] {
	const leasing = category === "lease" || category === "renewal";
	const asks: [string, string, boolean][] = [
		[
			"Renew or relocate",
			"Is the client renewing in place or relocating?",
			category === "lease" && subject.reason === null,
		],
		[
			"Size",
			"How many square feet does the practice need?",
			category !== "other",
		],
		[
			"Rent budget",
			"What rent per square foot can the client support?",
			leasing,
		],
		[
			"Purchase budget",
			"What price and down payment can the client support?",
			category === "purchase" || category === "land",
		],
		[
			"Target move-in",
			"When does the client need to be open in the new space?",
			category !== "other",
		],
		[
			"Financing",
			"Has a lender pre-qualified the client?",
			FINANCED.has(category),
		],
	];
	return asks.flatMap(([label, question, applies]) =>
		applies && !known.has(label) ? [{ label, question }] : [],
	);
}

function feasibilityOf(
	subject: IntakeSubject,
	need: SpaceNeed | null,
	category: Category,
): Feasibility {
	const verified = [
		...dealTypeFact(subject),
		...needFacts(need, category),
		...timingFacts(subject),
		...(FINANCED.has(category) ? lenderFact(subject) : []),
	];
	const known = new Set(verified.map(({ label }) => label));
	return { verified, unverified: questionsOf(subject, category, known) };
}

function guidanceOf(subject: IntakeSubject): PlanIntakePrep["guidance"] {
	return stepsOf(subject)
		.filter(({ id }) => INTAKE_STEPS.has(id))
		.flatMap(({ label, guidance = [] }) =>
			guidance.map(({ title, notes, sources, freshness }) => ({
				step: label,
				title,
				notes,
				sources,
				freshness,
			})),
		);
}

function introductionTo(
	subject: IntakeSubject,
	label: string,
	professionals: IntakeContact[],
	client: IntakeContact[],
): IntakeDraft {
	const deal = subject.name;
	const role = label.toLowerCase();
	// Representation may be unsigned and the client has not agreed, so the professional sees no names.
	if (professionals.length)
		return {
			to: professionals.map(({ name }) => name).join(", "),
			emails: emailsOf(professionals),
			subject: `Availability for a new ${role} engagement`,
			body: [
				"Hello,",
				"",
				`We may have a client who needs a ${role}. Are you available for new work, and does it sound like a fit?`,
				"We will share details once the client agrees to an introduction.",
				"",
				`Thank you,\n${partner(subject.owner)}`,
			].join("\n"),
		};
	return {
		to: client.map(({ name }) => name).join(", ") || "Client",
		emails: emailsOf(client),
		subject: `${deal}: ${role} introduction`,
		body: [
			"Hello,",
			"",
			`As we start on ${deal}, it would help to have a ${role} involved early.`,
			"Would you like an introduction to one we have worked with, or do you already have someone in mind?",
			"",
			`Thank you,\n${partner(subject.owner)}`,
		].join("\n"),
	};
}

function teamOf(
	subject: IntakeSubject,
	category: Category,
	client: IntakeContact[],
): PlanIntakePrep["team"] {
	return ROLES.flatMap((spec) => {
		const onDeal = subject.participants
			.filter(({ role: slug }) => spec.slugs.includes(slug))
			.map(contactOf);
		if (!spec.fits.includes(category) && !onDeal.length) return [];
		return [
			{
				role: spec.role,
				label: spec.label,
				reason: spec.reason,
				on_deal: onDeal,
				introduction: introductionTo(subject, spec.label, onDeal, client),
			},
		];
	});
}

function nationalChecks(subject: IntakeSubject): IntakeCheck[] {
	if (!subject.account_name) return [];
	return [
		{
			label: "National account",
			state: "verify",
			detail: `Part of ${subject.account_name}. Coordinate with ${partner(subject.account_owner)} before outreach.`,
		},
		subject.market_agent
			? { label: "Market agent", state: "ready", detail: subject.market_agent }
			: {
					label: "Market agent",
					state: "missing",
					detail: "No market agent assigned.",
				},
	];
}

function surveyCheck(
	subject: IntakeSubject,
	need: SpaceNeed | null,
	category: Category,
	market: string | null,
): IntakeCheck {
	const surveyed = stepsOf(subject).some(
		({ id, status }) => id === "market_survey" && status === "complete",
	);
	if (surveyed)
		return {
			label: "Market survey",
			state: "ready",
			detail: "Market survey recorded.",
		};
	const rentBudget = category === "lease" || category === "renewal";
	const gaps = [
		!(need?.min_sf ?? need?.max_sf) && "size",
		!market && "target market",
		rentBudget && need?.max_rate_sf_yr == null && "rent budget",
		!subject.properties.length && "property being priced",
	].filter((gap): gap is string => Boolean(gap));
	return gaps.length
		? {
				label: "Market survey",
				state: "missing",
				detail: `Missing survey inputs: ${gaps.join(", ")}.`,
			}
		: {
				label: "Market survey",
				state: "verify",
				detail: "Inputs are on file. No survey recorded yet.",
			};
}

function marketOf(
	subject: IntakeSubject,
	need: SpaceNeed | null,
	category: Category,
): IntakeCheck[] {
	const market = need?.market ?? subject.market;
	const criteria = [need?.space_type, need?.must_haves]
		.filter(Boolean)
		.join(" · ");
	const listing = subject.participants.filter(({ role }) =>
		LISTING_SIDE.has(role),
	);
	return [
		...nationalChecks(subject),
		market
			? { label: "Target market", state: "ready", detail: market }
			: {
					label: "Target market",
					state: "missing",
					detail: "No target market or submarket recorded.",
				},
		criteria
			? { label: "Location criteria", state: "ready", detail: criteria }
			: {
					label: "Location criteria",
					state: "missing",
					detail: "No space type or must-haves recorded.",
				},
		...(subject.properties.length
			? [
					listing.length
						? {
								label: "Listing side",
								state: "ready" as const,
								detail: listing.map(({ name }) => name).join(", "),
							}
						: {
								label: "Listing side",
								state: "verify" as const,
								detail:
									"No listing agent or owner on file for the properties in play.",
							},
				]
			: []),
		surveyCheck(subject, need, category, market),
	];
}

function welcomeOf(
	subject: IntakeSubject,
	recipients: IntakeContact[],
	feasibility: Feasibility,
): IntakeDraft {
	const questions = feasibility.unverified.map(
		({ question }, index) => `${index + 1}. ${question}`,
	);
	return {
		to: recipients.map(({ name }) => name).join(", ") || "Client",
		emails: emailsOf(recipients),
		subject: `${subject.name}: welcome`,
		body: [
			"Hello,",
			"",
			`Thank you for trusting us with ${subject.name}. We look forward to working with you.`,
			...(questions.length
				? ["", "To get started, could you confirm:", ...questions]
				: []),
			"",
			`Thank you,\n${partner(subject.owner)}`,
		].join("\n"),
	};
}

/** Builds intake prep from what the deal page already read plus the representation and space need. */
export function intakePrepOf(
	subject: IntakeSubject,
	facts: IntakeFacts,
): PlanIntakePrep {
	const category = categoryOf(subject);
	const recipients = welcomeRecipients(subject);
	const feasibility = feasibilityOf(subject, facts.need, category);
	return {
		representation: representationState(facts.representation),
		holds: holdsOf(subject, facts, recipients),
		welcome: welcomeOf(subject, recipients, feasibility),
		feasibility,
		guidance: guidanceOf(subject),
		team: teamOf(subject, category, recipients),
		market: marketOf(subject, facts.need, category),
	};
}

type Scope = {
	cohort: string | null;
	parked: boolean | null;
	phase: string | null;
};

// Later phases belong to the closing room.
const applies = ({ cohort, parked, phase }: Scope) =>
	cohort === "open" && !parked && !LATER_PHASES.has(phase ?? "");

/** What the signed-in deal page reads for intake prep, inside its one query. */
export type IntakeRecords = {
	agreements: (RepresentationFile & { kind: string })[];
	skip_reason: string | null;
	need: (SpaceNeed & { market_id: string | null; from_vendor: boolean }) | null;
};

// Newest filing first, as agreementOf expects.
export const intakeRecordsOf = (
	deal: Expression<string>,
) => sql<IntakeRecords>`json_build_object(
	'agreements', coalesce((
		select json_agg(json_build_object('document_id', f.id, 'name', f.name, 'version', f.version, 'kind', f.kind)
			order by f.created_at desc, (f.kind = 'signed_representation_agreement') desc, f.id)
		from document f
		where f.deal_id = ${deal} and f.kind in ('representation_agreement', 'signed_representation_agreement')
	), '[]'),
	'skip_reason', (select p.skip_reason from deal_todo_progress p
		where p.deal_id = ${deal} and p.todo_key = 'representation'),
	'need', (select json_build_object('name', n.name, 'min_sf', n.min_sf::float8, 'max_sf', n.max_sf::float8,
			'space_type', n.space_type, 'max_rate_sf_yr', n.max_rate_sf_yr::float8, 'market', m.name,
			'market_id', n.market_id, 'from_vendor', n.vendor_id is not null,
			'must_haves', n.must_haves)
		from space_need n left join market m on m.id = n.market_id
		where n.deal_id = ${deal}
		order by ${spaceNeedOrder}
		limit 1)
)`;

export function intakePrepFor(
	subject: IntakeSubject & Scope,
	records: IntakeRecords | null,
): PlanIntakePrep | undefined {
	if (!records || !applies(subject)) return;
	return intakePrepOf(subject, {
		representation: representationOf(
			agreementOf(records.agreements),
			records.skip_reason,
		),
		need: records.need,
	});
}
