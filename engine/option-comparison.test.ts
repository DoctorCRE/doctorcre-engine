import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Assumptions,
	compareOptions,
	comparisonCellValues,
	type FiledTerms,
	type OptionInput,
	type OptionResult,
} from "../shared/option-comparison.ts";

const filed = (over: Partial<FiledTerms> = {}): FiledTerms => ({
	rentableSf: 10000,
	rentBasis: "nnn",
	baseRentPerSfYr: 24,
	nnnPerSfYr: 6,
	escalationPct: 0,
	freeRentMonths: 0,
	tiPerSf: 0,
	termMonths: 36,
	occupancyStart: "2027-01-01",
	purchasePrice: null,
	...over,
});
const none: Assumptions = {
	approved: true,
	relocationCost: null,
	financing: null,
	closingCostPct: null,
	ownerOpexPerSfYr: null,
	exitAppreciationPctYr: null,
	sellingCostPct: null,
};
const lease = (
	terms: Partial<FiledTerms> = {},
	assumptions: Partial<Assumptions> = {},
	relocates = false,
): OptionInput => ({
	id: "lease_a",
	label: "Example lease",
	kind: "lease",
	relocates,
	filed: filed(terms),
	assumptions: { ...none, ...assumptions },
});
const purchase = (
	assumptions: Partial<Assumptions> = {},
	terms: Partial<FiledTerms> = {},
): OptionInput => ({
	id: "buy_a",
	label: "Example purchase",
	kind: "purchase",
	relocates: true,
	filed: filed({
		rentBasis: null,
		baseRentPerSfYr: null,
		nnnPerSfYr: null,
		escalationPct: null,
		freeRentMonths: null,
		tiPerSf: null,
		termMonths: null,
		purchasePrice: 2400000,
		...terms,
	}),
	assumptions: {
		approved: true,
		relocationCost: 50000,
		financing: { kind: "loan", ltvPct: 75, ratePct: 6, amortMonths: 300 },
		closingCostPct: 2,
		ownerOpexPerSfYr: 5,
		exitAppreciationPctYr: 3,
		sellingCostPct: 4,
		...assumptions,
	},
});
const only = (input: OptionInput, horizon = 36): OptionResult => {
	const [result] = compareOptions([input], horizon);
	assert.ok(result);
	return result;
};
const line = (result: OptionResult, key: string) => {
	const found = result.lines.find((l) => l.key === key);
	assert.ok(found, key);
	return found;
};
const sum = (values: readonly number[] | null) =>
	values === null ? null : values.reduce((a, b) => a + b, 0);

test("a free-rent period is counted once across schedule, cash timing and total", () => {
	const result = only(lease({ freeRentMonths: 3, tiPerSf: 10 }));
	assert.equal(sum(line(result, "scheduledBaseRent").cents), 72000000);
	assert.equal(sum(line(result, "freeRentAbatement").cents), -6000000);
	assert.equal(sum(line(result, "tiAllowance").cents), -10000000);
	assert.equal(sum(line(result, "opex").cents), 18000000);
	assert.equal(result.totalCents, 72000000 - 6000000 - 10000000 + 18000000);
	assert.equal(result.cashByMonthCents?.[1], 500000);
	assert.equal(result.cashByMonthCents?.[3], 500000);
	assert.equal(result.cashByMonthCents?.[4], 2500000);
	assert.equal(result.cashByMonthCents?.[0], -10000000);
});

test("free rent is capped at the term and may be a partial month", () => {
	assert.equal(
		sum(line(only(lease({ freeRentMonths: 40 })), "freeRentAbatement").cents),
		-72000000,
	);
	assert.equal(
		sum(line(only(lease({ freeRentMonths: 1.5 })), "freeRentAbatement").cents),
		-3000000,
	);
});

test("annual per-foot rent and monthly dollars reconcile exactly", () => {
	const result = only(
		lease({
			rentableSf: 1000,
			baseRentPerSfYr: 30.01,
			termMonths: 24,
			escalationPct: 3,
		}),
		24,
	);
	const rent = line(result, "scheduledBaseRent").cents;
	assert.ok(rent);
	const year1 = rent.slice(1, 13);
	assert.equal(sum(year1), 3001000);
	assert.ok(year1.every((m) => m === 250083 || m === 250084));
	assert.deepEqual(
		result.leaseYears.map(({ year, annualCents }) => [year, annualCents]),
		[
			[1, 3001000],
			[2, 3091030],
		],
	);
	for (const { annualCents, perSfYr } of result.leaseYears)
		assert.equal(Math.round(perSfYr * 1000 * 100), annualCents);
	assert.equal(sum(rent.slice(13, 25)), 3091030);
});

test("a partial final lease year carries only its months", () => {
	const result = only(lease({ termMonths: 18, escalationPct: 0 }), 18);
	assert.equal(sum(line(result, "scheduledBaseRent").cents), 36000000);
	assert.deepEqual(
		result.leaseYears.map(({ year }) => year),
		[1, 2],
	);
});

test("a partial lease year reports its annualized rate per foot", () => {
	const eighteen = only(lease({ termMonths: 18, escalationPct: 0 }), 18);
	assert.deepEqual(
		eighteen.leaseYears.map(({ year, perSfYr }) => [year, perSfYr]),
		[
			[1, 24],
			[2, 24],
		],
	);
	const six = only(lease({ termMonths: 6, escalationPct: 0 }), 36);
	assert.deepEqual(
		six.leaseYears.map(({ perSfYr }) => perSfYr),
		[24],
	);
	assert.equal(
		comparisonCellValues([six])["lease_a.year_1_base_rent_per_sf"],
		24,
	);
});

test("zero rentable area gives no lease years instead of crashing", () => {
	const result = only(lease({ rentableSf: 0 }));
	assert.deepEqual(result.leaseYears, []);
});

test("an unpriced option blanks every year cash cell", () => {
	const result = only(lease({ nnnPerSfYr: null }), 30);
	assert.equal(result.cashByYearCents, null);
	const cells = comparisonCellValues([result]);
	for (const year of [1, 2, 3])
		assert.equal(cells[`lease_a.year_${year}_cash`], null, `year ${year}`);
	assert.ok(!("lease_a.year_4_cash" in cells));
});

test("missing expense inputs stay unknown instead of zero", () => {
	const noNnn = only(lease({ nnnPerSfYr: null }));
	assert.equal(line(noNnn, "opex").cents, null);
	assert.deepEqual(line(noNnn, "opex").missing, ["NNN"]);
	assert.equal(noNnn.totalCents, null);
	assert.equal(noNnn.cashByMonthCents, null);
	assert.ok(noNnn.missing.includes("NNN"));
	assert.notEqual(line(noNnn, "scheduledBaseRent").cents, null);

	const noBasis = only(lease({ rentBasis: null }));
	assert.equal(line(noBasis, "opex").cents, null);
	assert.equal(noBasis.totalCents, null);

	const gross = only(lease({ rentBasis: "gross", nnnPerSfYr: null }));
	assert.equal(sum(line(gross, "opex").cents), 0);
	assert.equal(gross.totalCents, 72000000);

	const noTi = only(lease({ tiPerSf: null }));
	assert.equal(noTi.totalCents, null);
	const noFree = only(lease({ freeRentMonths: null }));
	assert.equal(noFree.totalCents, null);
	const noEscalation = only(lease({ escalationPct: null }));
	assert.equal(noEscalation.totalCents, null);
	assert.ok(noEscalation.missing.includes("escalation %"));
	const noArea = only(lease({ rentableSf: null }));
	assert.equal(noArea.totalCents, null);
	assert.ok(noArea.missing.includes("rentable area"));
});

test("a term shorter than the horizon leaves the later months unknown", () => {
	const result = only(lease({ termMonths: 24 }), 36);
	assert.equal(result.totalCents, null);
	assert.ok(result.missing.includes("cost after month 24"));
	assert.equal(only(lease({ termMonths: 36 }), 24).totalCents !== null, true);
});

test("missing debt and financing inputs stay unknown, never an assumed cash purchase", () => {
	const noFinancing = only(purchase({ financing: null }));
	assert.equal(line(noFinancing, "loanProceeds").cents, null);
	assert.equal(line(noFinancing, "debtService").cents, null);
	assert.equal(noFinancing.totalCents, null);
	assert.ok(noFinancing.missing.includes("financing"));

	const noRate = only(
		purchase({
			financing: { kind: "loan", ltvPct: 75, ratePct: null, amortMonths: 300 },
		}),
	);
	assert.equal(line(noRate, "debtService").cents, null);
	assert.equal(noRate.totalCents, null);
	assert.ok(noRate.missing.includes("loan rate"));

	const noOpex = only(purchase({ ownerOpexPerSfYr: null }));
	assert.equal(line(noOpex, "ownerOpex").cents, null);
	assert.equal(noOpex.totalCents, null);

	const cash = only(purchase({ financing: { kind: "cash" } }));
	assert.equal(sum(line(cash, "debtService").cents), 0);
	assert.equal(sum(line(cash, "loanProceeds").cents), 0);
	assert.notEqual(cash.totalCents, null);

	assert.equal(only(purchase({ relocationCost: null })).totalCents, null);
	assert.equal(
		only(purchase({ exitAppreciationPctYr: null })).totalCents,
		null,
	);
	assert.equal(only(purchase({ sellingCostPct: null })).totalCents, null);
	assert.equal(only(purchase({ closingCostPct: null })).totalCents, null);
});

test("purchase cash timing nets equity, debt service, operating cost and exit", () => {
	const result = only(
		purchase({
			financing: { kind: "loan", ltvPct: 50, ratePct: 0, amortMonths: 120 },
			closingCostPct: 1,
			ownerOpexPerSfYr: 6,
			exitAppreciationPctYr: 0,
			sellingCostPct: 5,
			relocationCost: 100000,
		}),
	);
	assert.equal(line(result, "purchasePrice").cents?.[0], 240000000);
	assert.equal(line(result, "closingCosts").cents?.[0], 2400000);
	assert.equal(line(result, "loanProceeds").cents?.[0], -120000000);
	assert.equal(sum(line(result, "debtService").cents), 36 * 1000000);
	assert.equal(sum(line(result, "ownerOpex").cents), 18000000);
	assert.equal(line(result, "relocation").cents?.[0], 10000000);
	const loanBalance = 120000000 - 36 * 1000000;
	const sale = 240000000;
	assert.equal(
		line(result, "exitProceeds").cents?.[36],
		-(sale - sale * 0.05 - loanBalance),
	);
	assert.equal(result.totalCents, sum(result.cashByMonthCents));
	assert.equal(
		result.totalCents,
		240000000 +
			2400000 -
			120000000 +
			36000000 +
			18000000 +
			10000000 -
			(sale - 12000000 - loanBalance),
	);
});

test("loan interest accrues on the declining balance and the schedule ends the loan", () => {
	const result = only(
		purchase(
			{ financing: { kind: "loan", ltvPct: 100, ratePct: 12, amortMonths: 2 } },
			{ purchasePrice: 1000 },
		),
		2,
	);
	const debt = line(result, "debtService").cents;
	assert.deepEqual(debt, [0, 50751, 50751]);
	assert.equal(line(result, "loanProceeds").cents?.[0], -100000);
	// 3% a year for 2 of 12 months sells at 100,500; 4% selling cost is 4,020; the loan is paid off.
	assert.equal(line(result, "exitProceeds").cents?.[2], -(100500 - 4020));
});

test("unapproved assumptions are not used", () => {
	const result = only(purchase({ approved: false }));
	assert.equal(result.totalCents, null);
	assert.ok(result.missing.includes("approved assumptions"));
	assert.equal(line(result, "debtService").cents, null);
	assert.notEqual(line(result, "purchasePrice").cents, null);
});

test("filed evidence is echoed apart from assumptions and never changes with them", () => {
	const a = only(purchase({ ownerOpexPerSfYr: 5 }));
	const b = only(purchase({ ownerOpexPerSfYr: 9, exitAppreciationPctYr: 7 }));
	assert.deepEqual(a.filed, b.filed);
	assert.deepEqual(line(a, "purchasePrice"), line(b, "purchasePrice"));
	assert.notDeepEqual(line(a, "ownerOpex").cents, line(b, "ownerOpex").cents);
	assert.equal(line(a, "purchasePrice").basis, "filed");
	for (const key of [
		"debtService",
		"ownerOpex",
		"exitProceeds",
		"closingCosts",
		"relocation",
	])
		assert.equal(line(a, key).basis, "assumption", key);
	const leased = only(lease({}, {}, true));
	assert.equal(line(leased, "scheduledBaseRent").basis, "filed");
	assert.equal(line(leased, "relocation").basis, "assumption");
	assert.deepEqual(leased.filed, filed());
});

test("a renewal that stays put needs no relocation assumption and a relocating lease does", () => {
	const stay = only({ ...lease(), kind: "renewal", relocates: false });
	assert.equal(
		stay.lines.some((l) => l.key === "relocation"),
		false,
	);
	assert.notEqual(stay.totalCents, null);
	const move = only(lease({}, { relocationCost: null }, true));
	assert.equal(move.totalCents, null);
	assert.ok(move.missing.includes("relocation cost"));
	assert.equal(
		only(lease({}, { relocationCost: 25000 }, true)).totalCents,
		72000000 + 18000000 + 2500000,
	);
});

test("options share one horizon and year buckets add up to the total", () => {
	const results = compareOptions(
		[
			lease(),
			{
				...lease(),
				id: "lease_b",
				filed: filed({ occupancyStart: "2027-04-01" }),
			},
		],
		36,
	);
	for (const r of results) {
		assert.equal(r.horizonMonths, 36);
		assert.equal(r.cashByYearCents?.length, 3);
		assert.equal(sum(r.cashByYearCents), r.totalCents);
	}
	assert.deepEqual(
		results.map((r) => r.startOffsetMonths),
		[0, 3],
	);
	const unknownStart = compareOptions([lease({ occupancyStart: null })], 36);
	assert.equal(unknownStart[0]?.startOffsetMonths, null);
});

test("sensitivity re-prices the option without touching the base", () => {
	const result = only(lease({ freeRentMonths: 0 }));
	const rent = result.sensitivity.find((s) => s.key === "rent_plus_1");
	assert.equal(rent?.deltaCents, 1000000 * 3);
	const unknown = only(lease({ nnnPerSfYr: null }));
	assert.equal(
		unknown.sensitivity.every((s) => s.deltaCents === null),
		true,
	);
	const bought = only(purchase());
	assert.deepEqual(
		bought.sensitivity.map((s) => s.key),
		["rate_plus_1", "exit_minus_1"],
	);
	for (const s of bought.sensitivity) assert.notEqual(s.deltaCents, null);
	assert.ok((bought.sensitivity[0]?.deltaCents ?? 0) > 0);
	assert.ok((bought.sensitivity[1]?.deltaCents ?? 0) > 0);
});

test("escalation is only required once the term passes one year", () => {
	assert.notEqual(
		only(lease({ termMonths: 12, escalationPct: null }), 12).totalCents,
		null,
	);
	assert.equal(
		only(lease({ termMonths: 13, escalationPct: null }), 13).totalCents,
		null,
	);
});

test("the final loan payment clears the rounded balance", () => {
	const result = only(
		purchase(
			{
				financing: { kind: "loan", ltvPct: 100, ratePct: 12, amortMonths: 3 },
				exitAppreciationPctYr: 0,
				sellingCostPct: 0,
			},
			{ purchasePrice: 1000 },
		),
		3,
	);
	assert.deepEqual(line(result, "debtService").cents, [0, 34002, 34002, 34003]);
	assert.equal(line(result, "exitProceeds").cents?.[3], -100000);
});

test("unapproved relocation cost is not used and costs never spill past the horizon", () => {
	assert.equal(
		only(lease({}, { approved: false, relocationCost: 25000 }, true))
			.totalCents,
		null,
	);
	const long = only(lease({ termMonths: 48 }), 36);
	assert.equal(long.cashByMonthCents?.length, 37);
	assert.equal(line(long, "scheduledBaseRent").cents?.length, 37);
	assert.equal(long.totalCents, 72000000 + 18000000);
});

test("loan sensitivity is exactly one rate point", () => {
	const at6 = only(purchase());
	const at7 = only(
		purchase({
			financing: { kind: "loan", ltvPct: 75, ratePct: 7, amortMonths: 300 },
		}),
	);
	assert.equal(
		at6.sensitivity[0]?.deltaCents,
		(at7.totalCents ?? 0) - (at6.totalCents ?? 0),
	);
});

test("exit value compounds whole years and accrues the part year pro rata", () => {
	const result = only(
		purchase(
			{
				financing: { kind: "cash" },
				exitAppreciationPctYr: 3,
				sellingCostPct: 0,
			},
			{ purchasePrice: 1000 },
		),
		20,
	);
	assert.equal(line(result, "exitProceeds").cents?.[20], -105060);
});

test("lease years stop at the end of the term", () => {
	assert.deepEqual(
		only(lease({ termMonths: 12 }), 12).leaseYears.map(({ year }) => year),
		[1],
	);
	const short = only(lease({ termMonths: 12 }), 36);
	assert.deepEqual(
		short.leaseYears.map(({ year }) => year),
		[1],
	);
});
