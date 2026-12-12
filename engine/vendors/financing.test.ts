import assert from "node:assert/strict";
import { test } from "node:test";
import {
	financingBrief,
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
		upper_amount: null,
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

test("a range of loan sizes only fits a deal inside it", () => {
	const bank = lender("Deal Bank", { on_deal: true });
	const sizeOf = (upper_amount: string | null, deal_value = 900000) =>
		matchLenders(
			{ ...need, deal_value },
			[bank],
			[term(bank, { amount: "100000", upper_amount })],
		)[0]?.fit.size;
	assert.equal(sizeOf("500000"), "mismatch");
	assert.equal(sizeOf("900000"), "match");
	assert.equal(sizeOf("1000000"), "match");
	assert.equal(sizeOf(null), "match");
	assert.equal(sizeOf("500000", 400000), "match");
	assert.equal(sizeOf("500000", 50000), "mismatch");
});

test("no matched lender asks to verify financing instead of assuming cash", () => {
	const brief = financingBrief(matchLenders(need, [], []), []);
	assert.equal(brief.status, "verify_financing");
	assert.deepEqual(brief.prompts, [
		"No lender is matched to this deal. Verify how the client will finance the purchase. Do not assume an all-cash purchase.",
	]);
});

test("financing is verified until a lender is on the deal, even when others fit", () => {
	const listed = lender("Example Bank");
	const attached = lender("Deal Bank", { on_deal: true });
	const unattached = financingBrief(
		matchLenders(need, [listed], [term(listed, { freshness: dated })]),
		[],
	);
	assert.equal(unattached.status, "verify_financing");
	assert.equal(unattached.lenders.length, 1);
	assert.match(
		unattached.prompts[0] ?? "",
		/Do not assume an all-cash purchase/,
	);
	assert.equal(unattached.prompts.length, 2);
	const onDeal = financingBrief(
		matchLenders(need, [listed, attached], [term(listed), term(attached)]),
		[],
	);
	assert.equal(onDeal.status, "lenders_matched");
	assert.deepEqual(onDeal.prompts, []);
});

test("the brief requests the PFS through the secure exchange and promises no lending", () => {
	const bank = lender("Example Bank");
	const brief = financingBrief(
		matchLenders(need, [bank], [term(bank, { freshness: dated })]),
		[{ vendor_id: "a", name: "Example Appraiser" }],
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
