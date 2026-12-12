import assert from "node:assert/strict";
import { test } from "node:test";
import {
	financingBrief,
	introductionStandings,
	type LenderCandidate,
	type LenderTerm,
	matchLenders,
	NO_COMMITMENT,
	withDatedTermsWithheld,
} from "./financing.ts";

const fresh = { due_on: "2027-03-01", stale: false };
const dated = { due_on: "2026-11-01", stale: true };

function lender(
	name: string,
	overrides: Partial<LenderCandidate> = {},
): LenderCandidate {
	return {
		party_id: `id-${name}`,
		name,
		on_deal: false,
		verticals: ["Dental"],
		market: "inside",
		programs: ["Example Program"],
		deals_worked: 0,
		deals_closed: 0,
		...overrides,
	};
}

function term(
	owner: LenderCandidate,
	overrides: Partial<LenderTerm> = {},
): LenderTerm {
	return {
		vendor_party_id: owner.party_id,
		loan_program: "Example Program",
		measure: "loan_amount",
		unit: "usd",
		amount: "250000",
		freshness: fresh,
		...overrides,
	};
}

const need = { verticals: ["Dental"], deal_value: 900000 };

test("a dated program is flagged for reconfirmation and its terms are not returned", () => {
	const bank = lender("Example Bank");
	const [match] = matchLenders(
		need,
		[bank],
		[term(bank, { freshness: dated })],
	);
	assert.deepEqual(match?.programs, [
		{
			loan_program: "Example Program",
			terms: [],
			reconfirm:
				"Ask Example Bank to reconfirm Example Program before quoting it. No current sourced terms are on file for this deal.",
		},
	]);
});

test("a program with no sourced terms, such as an expired one, asks for reconfirmation", () => {
	const [match] = matchLenders(need, [lender("Example Bank")], []);
	assert.match(
		match?.programs[0]?.reconfirm ?? "",
		/reconfirm Example Program/,
	);
});

test("a term never checked counts as dated", () => {
	const bank = lender("Example Bank");
	const [match] = matchLenders(need, [bank], [term(bank, { freshness: null })]);
	assert.deepEqual(match?.programs[0]?.terms, []);
});

test("a current program keeps its terms and a mixed program still asks to reconfirm", () => {
	const bank = lender("Example Bank");
	const current = term(bank);
	const [clean] = matchLenders(need, [bank], [current]);
	assert.deepEqual(clean?.programs[0], {
		loan_program: "Example Program",
		terms: [current],
		reconfirm: null,
	});
	const [mixed] = matchLenders(
		need,
		[bank],
		[current, term(bank, { freshness: dated, amount: "999999" })],
	);
	assert.deepEqual(mixed?.programs[0]?.terms, [current]);
	assert.ok(mixed?.programs[0]?.reconfirm);
});

test("another lender's term never lands on a program of the same name", () => {
	const [first, second] = [
		lender("Example Bank"),
		lender("Example Credit Union"),
	];
	const matches = matchLenders(need, [first, second], [term(first)]);
	assert.equal(
		matches.find((m) => m.name === second.name)?.programs[0]?.terms.length,
		0,
	);
});

test("matching weighs vertical, geography and size and keeps a lender already on the deal", () => {
	const wrongVertical = lender("Vertical Bank", { verticals: ["Veterinary"] });
	const wrongPlace = lender("Place Bank", { market: "outside" });
	const tooBig = lender("Size Bank");
	const onDeal = lender("Deal Bank", { market: "outside", on_deal: true });
	const unknown = lender("Unknown Bank", { verticals: [], market: "unknown" });
	const good = lender("Good Bank", { deals_closed: 2 });
	const matches = matchLenders(
		need,
		[wrongVertical, wrongPlace, tooBig, onDeal, unknown, good],
		[term(tooBig, { amount: "2000000" }), term(good), term(onDeal)],
	);
	assert.deepEqual(
		matches.map(({ name }) => name),
		["Deal Bank", "Good Bank", "Unknown Bank"],
	);
	assert.deepEqual(matches[1]?.fit, {
		vertical: "match",
		geography: "match",
		size: "match",
	});
	assert.deepEqual(matches[2]?.fit, {
		vertical: "unknown",
		geography: "unknown",
		size: "unknown",
	});
});

test("only counts from a lender's track record reach a match", () => {
	const bank = lender("Example Bank", { deals_worked: 3, deals_closed: 2 });
	const withHistory = {
		...bank,
		recent_entries: [{ summary: "Closed for Example Other Clinic" }],
		introductions: [{ to_name: "Example Other Clinic", note: "Private" }],
	};
	const matches = matchLenders(need, [withHistory], [term(bank)]);
	assert.equal(matches[0]?.deals_worked, 3);
	assert.equal(JSON.stringify(matches).includes("Example Other Clinic"), false);
	assert.equal(JSON.stringify(matches).includes("Private"), false);
});

test("a referral stays a referral until a partner confirms the evidence", () => {
	assert.deepEqual(
		introductionStandings([
			{ vendor_id: "a", name: "Example Appraiser", confirmed: false },
			{ vendor_id: "b", name: "Example Counsel", confirmed: false },
			{ vendor_id: "b", name: "Example Counsel", confirmed: true },
		]),
		[
			{
				vendor_id: "a",
				name: "Example Appraiser",
				standing: "referral",
				prompt:
					"Example Appraiser is a referral, not an introduction. Verify the evidence before recording or drafting an introduction.",
			},
			{
				vendor_id: "b",
				name: "Example Counsel",
				standing: "introduced",
				prompt: null,
			},
		],
	);
});

test("no matched lender asks to verify financing instead of assuming cash", () => {
	const brief = financingBrief(matchLenders(need, [], []), []);
	assert.equal(brief.status, "verify_financing");
	assert.deepEqual(brief.prompts, [
		"No lender is matched to this deal. Verify how the client will finance the purchase. Do not assume an all-cash purchase.",
	]);
});

test("the brief requests the PFS through the secure exchange and promises no lending", () => {
	const bank = lender("Example Bank");
	const brief = financingBrief(
		matchLenders(need, [bank], [term(bank, { freshness: dated })]),
		[{ vendor_id: "a", name: "Example Appraiser", confirmed: false }],
	);
	assert.deepEqual(
		[
			brief.pfs_request.template_key,
			brief.pfs_request.channel,
			brief.pfs_request.review,
		],
		["financials", "secure_exchange", "partner"],
	);
	assert.equal(brief.notice, NO_COMMITMENT);
	const { notice: _notice, ...drafted } = brief;
	assert.doesNotMatch(
		JSON.stringify(drafted),
		/\b(approved|pre-?approved|commit(ted|ment)|guarantee[ds]?|assured|qualif(y|ied))\b/i,
	);
});

test("dated lender figures are withheld and other revisions pass through", () => {
	const revision = {
		kind: "lender_term",
		notes: "Rate table",
		amount: "250000",
		upper_amount: "500000",
		denominator: "1",
		denominator_unit: "usd",
		ratio: "250000",
		freshness: dated,
	};
	assert.deepEqual(withDatedTermsWithheld(revision), {
		...revision,
		notes: null,
		amount: null,
		upper_amount: null,
		denominator: null,
		denominator_unit: null,
		ratio: null,
		reconfirm:
			"Dated lender terms. Do not quote any figure as current. Ask the lender to reconfirm them.",
	});
	const current = { ...revision, freshness: fresh };
	assert.equal(withDatedTermsWithheld(current), current);
	const rule = { ...revision, kind: "rule_of_thumb" };
	assert.equal(withDatedTermsWithheld(rule), rule);
});
