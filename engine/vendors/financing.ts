import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { vendorMarkets, vendorTerritories } from "./markets.ts";

type Freshness = { due_on: string; stale: boolean } | null;
type Fit = "match" | "unknown" | "mismatch";

export type LenderTerm = {
	vendor_party_id: string | null;
	loan_program: string | null;
	measure: string | null;
	unit: string | null;
	amount: string | null;
	freshness: Freshness;
};

type Figures = {
	kind: string;
	notes: string | null;
	amount: string | null;
	upper_amount: string | null;
	denominator: string | null;
	denominator_unit: string | null;
	ratio: string | null;
	freshness: Freshness;
};

export type FinancingNeed = {
	verticals: string[];
	deal_value: number | null;
};

export type LenderCandidate = {
	party_id: string;
	name: string;
	on_deal: boolean;
	verticals: string[];
	market: "inside" | "outside" | "unknown";
	programs: string[];
	deals_worked: number;
	deals_closed: number;
};

export type Referral = {
	vendor_id: string;
	name: string;
	confirmed: boolean;
};

export const RECONFIRM_WITH_LENDER =
	"Dated lender terms. Do not quote any figure as current. Ask the lender to reconfirm them.";
export const NO_COMMITMENT =
	"Sourced program terms are not a commitment to lend. Do not tell the client financing is approved, committed or assured.";
const VERIFY_FINANCING =
	"No lender is matched to this deal. Verify how the client will finance the purchase. Do not assume an all-cash purchase.";
const PFS_REQUEST = {
	template_key: "financials",
	channel: "secure_exchange",
	review: "partner",
	instruction:
		"Ask the client for the personal financial statement through the secure exchange. Do not request it by plain email. A partner reviews the draft before it is sent.",
} as const;
const INTRODUCTION_REVIEW =
	"Draft each specialist introduction on its own. A partner approves it before it is sent.";

// A term never checked has no date to stand on, so it is as dated as one past its check.
export const isDatedTerm = ({ freshness }: Pick<LenderTerm, "freshness">) =>
	freshness === null || freshness.stale;

export function withDatedTermsWithheld<T extends Figures>(
	revision: T,
): T & { reconfirm?: string } {
	if (revision.kind !== "lender_term" || !isDatedTerm(revision))
		return revision;
	return {
		...revision,
		notes: null,
		amount: null,
		upper_amount: null,
		denominator: null,
		denominator_unit: null,
		ratio: null,
		reconfirm: RECONFIRM_WITH_LENDER,
	};
}

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function verticalFit(need: string[], offered: string[]): Fit {
	if (!need.length || !offered.length) return "unknown";
	return need.some((wanted) => offered.some((v) => sameText(v, wanted)))
		? "match"
		: "mismatch";
}

function sizeFit(dealValue: number | null, current: LenderTerm[]): Fit {
	const loans = current.flatMap(({ measure, unit, amount }) =>
		measure === "loan_amount" && unit === "usd" && amount !== null
			? [Number(amount)]
			: [],
	);
	if (dealValue === null || !loans.length) return "unknown";
	return loans.some((loan) => loan <= dealValue) ? "match" : "mismatch";
}

const marketFit = (market: LenderCandidate["market"]): Fit =>
	market === "inside" ? "match" : market === "outside" ? "mismatch" : "unknown";

export type LenderProgram<T> = {
	loan_program: string;
	terms: T[];
	reconfirm: string | null;
};

export type LenderMatch<T> = {
	party_id: string;
	name: string;
	on_deal: boolean;
	fit: { vertical: Fit; geography: Fit; size: Fit };
	deals_worked: number;
	deals_closed: number;
	programs: LenderProgram<T>[];
	reconfirm: string | null;
};

function programsOf<T extends LenderTerm>(
	lender: LenderCandidate,
	terms: T[],
): LenderProgram<T>[] {
	return lender.programs.map((loan_program) => {
		const own = terms.filter(
			(term) =>
				term.vendor_party_id === lender.party_id &&
				term.loan_program === loan_program,
		);
		const current = own.filter((term) => !isDatedTerm(term));
		const dated = current.length < own.length || !current.length;
		return {
			loan_program,
			terms: current,
			reconfirm: dated
				? `Ask ${lender.name} to reconfirm ${loan_program} before quoting it. No current sourced terms are on file for this deal.`
				: null,
		};
	});
}

export function matchLenders<T extends LenderTerm>(
	need: FinancingNeed,
	candidates: LenderCandidate[],
	terms: T[],
): LenderMatch<T>[] {
	const matches = candidates.flatMap((lender) => {
		const programs = programsOf(lender, terms);
		const fit = {
			vertical: verticalFit(need.verticals, lender.verticals),
			geography: marketFit(lender.market),
			size: sizeFit(
				need.deal_value,
				programs.flatMap((program) => program.terms),
			),
		};
		const fits = Object.values(fit);
		if (!lender.on_deal && fits.includes("mismatch")) return [];
		return [
			{
				party_id: lender.party_id,
				name: lender.name,
				on_deal: lender.on_deal,
				fit,
				deals_worked: lender.deals_worked,
				deals_closed: lender.deals_closed,
				programs,
				reconfirm: programs.length
					? null
					: `No loan program is on file for ${lender.name}. Ask for its current terms before quoting anything.`,
				score: fits.filter((f) => f === "match").length,
			},
		];
	});
	return matches
		.sort(
			(a, b) =>
				Number(b.on_deal) - Number(a.on_deal) ||
				b.score - a.score ||
				b.deals_closed - a.deals_closed ||
				a.name.localeCompare(b.name) ||
				a.party_id.localeCompare(b.party_id),
		)
		.map(({ score: _score, ...match }) => match);
}

export type IntroductionStanding = {
	vendor_id: string;
	name: string;
	standing: "introduced" | "referral";
	prompt: string | null;
};

// A referral found in mail stays a referral until a partner confirms the evidence.
export function introductionStandings(
	referrals: Referral[],
): IntroductionStanding[] {
	const byVendor = new Map<string, Referral>();
	for (const referral of referrals) {
		const seen = byVendor.get(referral.vendor_id);
		byVendor.set(referral.vendor_id, {
			...referral,
			confirmed: referral.confirmed || (seen?.confirmed ?? false),
		});
	}
	return [...byVendor.values()].map(({ vendor_id, name, confirmed }) => ({
		vendor_id,
		name,
		standing: confirmed ? "introduced" : "referral",
		prompt: confirmed
			? null
			: `${name} is a referral, not an introduction. Verify the evidence before recording or drafting an introduction.`,
	}));
}

export function financingBrief<T extends LenderTerm>(
	matches: LenderMatch<T>[],
	referrals: Referral[],
) {
	const prompts = matches.length
		? matches.flatMap(({ reconfirm, programs }) => [
				...(reconfirm ? [reconfirm] : []),
				...programs.flatMap((program) =>
					program.reconfirm ? [program.reconfirm] : [],
				),
			])
		: [VERIFY_FINANCING];
	return {
		status: matches.length
			? ("lenders_matched" as const)
			: ("verify_financing" as const),
		prompts,
		lenders: matches,
		pfs_request: PFS_REQUEST,
		introductions: introductionStandings(referrals),
		introduction_review: INTRODUCTION_REVIEW,
		notice: NO_COMMITMENT,
	};
}

export async function readFinancingContext(
	db: Transaction<DB>,
	dealId: string,
) {
	const { rows: needs } = await sql<FinancingNeed>`
		select coalesce(array_agg(cv.vertical order by cv.vertical)
				filter (where cv.vertical is not null), '{}') as verticals,
			d.closed_value::float8 as deal_value
		from deal d
		left join deal_party client on client.deal_id = d.id and client.role = 'client'
		left join client_vertical cv on cv.party_id = client.party_id
		where d.id = ${dealId}::uuid
		group by d.id`.execute(db);
	const { rows: candidates } = await sql<LenderCandidate>`
		select p.id as party_id, p.name,
			exists (select from deal_party dp where dp.deal_id = d.id and dp.party_id = p.id) as on_deal,
			array(select vv.vertical from vendor_vertical vv where vv.party_id = p.id order by vv.vertical) as verticals,
			case when d.market_id is null or not exists (${vendorTerritories(sql.ref("p.id"))}) then 'unknown'
				when exists (select from (${vendorMarkets(sql.ref("p.id"))}) m where m.id = d.market_id) then 'inside'
				else 'outside' end as market,
			array(select lp.loan_program from vendor_loan_program lp
				where lp.party_id = p.id order by lp.loan_program) as programs,
			coalesce(t.deals_worked, 0)::int as deals_worked,
			coalesce(t.deals_closed, 0)::int as deals_closed
		from deal d
		cross join party p
		join party_role pr on pr.party_id = p.id and pr.role = 'vendor'
		left join vendor_track_record t on t.party_id = p.id
		where d.id = ${dealId}::uuid
			and (exists (select from vendor_loan_program lp where lp.party_id = p.id)
				or exists (select from party_role lr where lr.party_id = p.id and lr.role = 'lender'))
		order by p.name, p.id
		limit 100`.execute(db);
	const { rows: referrals } = await sql<Referral>`
		select i.vendor_id, p.name, i.confirmed
		from introduction i join party p on p.id = i.vendor_id
		where i.deal_id = ${dealId}::uuid
		order by i.created_at, i.id`.execute(db);
	return {
		need: needs[0] ?? { verticals: [], deal_value: null },
		candidates,
		referrals,
	};
}
