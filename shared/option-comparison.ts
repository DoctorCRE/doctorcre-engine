// Compares purchase, lease and renewal options on one monthly timeline in whole cents.
// Month 0 is the upfront cash at occupancy or closing; months 1..horizon follow.
// Anything not filed or approved stays null and reaches the total as unknown, never zero.
import { decimal, divide, multiply, toNumber } from "./scaled-decimal.ts";

type Basis = "filed" | "assumption";

export type FiledTerms = {
	readonly rentableSf: number | null;
	readonly rentBasis: "nnn" | "gross" | null;
	readonly baseRentPerSfYr: number | null;
	readonly nnnPerSfYr: number | null;
	readonly escalationPct: number | null;
	readonly freeRentMonths: number | null;
	readonly tiPerSf: number | null;
	readonly termMonths: number | null;
	readonly occupancyStart: string | null;
	readonly purchasePrice: number | null;
};

type Financing =
	| { readonly kind: "cash" }
	| {
			readonly kind: "loan";
			readonly ltvPct: number | null;
			readonly ratePct: number | null;
			readonly amortMonths: number | null;
	  };

export type Assumptions = {
	readonly approved: boolean;
	readonly relocationCost: number | null;
	readonly financing: Financing | null;
	readonly closingCostPct: number | null;
	readonly ownerOpexPerSfYr: number | null;
	readonly exitAppreciationPctYr: number | null;
	readonly sellingCostPct: number | null;
};

export type OptionInput = {
	readonly id: string;
	readonly label: string;
	readonly kind: "purchase" | "lease" | "renewal";
	readonly relocates: boolean;
	readonly filed: FiledTerms;
	readonly assumptions: Assumptions;
};

type Line = {
	readonly key: string;
	readonly label: string;
	readonly basis: Basis;
	readonly cents: readonly number[] | null;
	readonly missing: readonly string[];
};

type Sensitivity = {
	readonly key: string;
	readonly label: string;
	readonly deltaCents: number | null;
};

export type OptionResult = {
	readonly id: string;
	readonly label: string;
	readonly kind: OptionInput["kind"];
	readonly horizonMonths: number;
	readonly filed: FiledTerms;
	readonly lines: readonly Line[];
	readonly missing: readonly string[];
	readonly totalCents: number | null;
	readonly cashByMonthCents: readonly number[] | null;
	readonly cashByYearCents: readonly number[] | null;
	readonly leaseYears: readonly {
		readonly year: number;
		readonly annualCents: number;
		readonly perSfYr: number;
	}[];
	readonly startOffsetMonths: number | null;
	readonly sensitivity: readonly Sensitivity[];
};

const hundred = decimal(100);
const one = decimal(1);
const toWholeCents = (exact: bigint) => toNumber(exact, 0);
// Exact decimal dollars to whole cents.
const centsFromDollars = (value: number) =>
	toWholeCents(multiply(decimal(value), hundred));
const percent = (value: number) => divide(decimal(value), hundred);
const total = (values: readonly number[]) =>
	values.reduce((sum, value) => sum + value, 0);
const timeline = (horizon: number) =>
	Array.from({ length: horizon + 1 }, () => 0);
const upfront = (cents: number, horizon: number) => [
	cents,
	...timeline(horizon).slice(1),
];
const power = (base: bigint, times: number) =>
	Array.from({ length: times }).reduce<bigint>(
		(result) => multiply(result, base),
		one,
	);
// Percent of a whole-cent amount, rounded to a cent.
const share = (cents: number, pct: number) =>
	toWholeCents(multiply(decimal(cents), percent(pct)));

// Splits a yearly or monthly total so the parts add back to it exactly.
function splitCents(cents: number, parts: number) {
	const base = Math.floor(cents / parts);
	const extra = cents - base * parts;
	return Array.from(
		{ length: parts },
		(_, index) => base + (index < extra ? 1 : 0),
	);
}

// A line is known only with cents; otherwise it carries why it is unknown.
function line(
	key: string,
	label: string,
	basis: Basis,
	missing: readonly string[],
	cents: number[] | null,
): Line {
	return cents && !missing.length
		? { key, label, basis, cents, missing: [] }
		: { key, label, basis, cents: null, missing };
}

function lacking(entries: readonly (readonly [string, unknown])[]) {
	return entries.flatMap(([name, value]) => (value === null ? [name] : []));
}

function monthly(
	horizon: number,
	months: number,
	yearlyCents: (year: number) => number,
) {
	const cents = timeline(horizon);
	for (let month = 1; month <= Math.min(months, horizon); month++) {
		const year = Math.ceil(month / 12);
		cents[month] = splitCents(yearlyCents(year), 12)[(month - 1) % 12] ?? 0;
	}
	return cents;
}

// Share of month `month` that is abated when the first `free` months are free.
function abatedShare(free: number, month: number) {
	const left = decimal(free) - BigInt(month - 1) * one;
	return left < 0n ? 0n : left > one ? one : left;
}

function leaseLines({ filed: terms }: OptionInput, horizon: number): Line[] {
	const { rentableSf: area, termMonths, freeRentMonths, tiPerSf } = terms;
	const perSf = terms.baseRentPerSfYr;
	const noArea = lacking([["rentable area", area]]);
	const rentMissing = [
		...noArea,
		...lacking([
			["base rent", perSf],
			["term", termMonths],
		]),
		...(termMonths !== null && termMonths > 12 && terms.escalationPct === null
			? ["escalation %"]
			: []),
	];
	const stepUp = one + percent(terms.escalationPct ?? 0);
	const scheduled =
		area === null || perSf === null || termMonths === null
			? null
			: monthly(horizon, termMonths, (year) =>
					toWholeCents(
						multiply(
							multiply(multiply(decimal(area), decimal(perSf)), hundred),
							power(stepUp, year - 1),
						),
					),
				);
	const scheduledLine = line(
		"scheduledBaseRent",
		"Scheduled base rent",
		"filed",
		rentMissing,
		scheduled,
	);

	const nnn = terms.nnnPerSfYr;
	const opexMissing =
		terms.rentBasis === null
			? ["rent basis"]
			: terms.rentBasis === "nnn"
				? [
						...noArea,
						...lacking([
							["NNN", nnn],
							["term", termMonths],
						]),
					]
				: lacking([["term", termMonths]]);
	const opexCents =
		termMonths === null
			? null
			: terms.rentBasis === "nnn" && nnn !== null && area !== null
				? monthly(horizon, termMonths, () =>
						toWholeCents(
							multiply(multiply(decimal(nnn), decimal(area)), hundred),
						),
					)
				: timeline(horizon);

	return [
		scheduledLine,
		line(
			"freeRentAbatement",
			"Free rent",
			"filed",
			[...rentMissing, ...lacking([["free rent", freeRentMonths]])],
			scheduledLine.cents && freeRentMonths !== null
				? scheduledLine.cents.map((cents, month) =>
						month === 0
							? 0
							: -toWholeCents(
									multiply(decimal(cents), abatedShare(freeRentMonths, month)),
								),
					)
				: null,
		),
		line("opex", "Operating expenses", "filed", opexMissing, opexCents),
		line(
			"tiAllowance",
			"TI allowance",
			"filed",
			[...lacking([["TI allowance", tiPerSf]]), ...noArea],
			tiPerSf !== null && area !== null
				? upfront(
						-toWholeCents(
							multiply(multiply(decimal(tiPerSf), decimal(area)), hundred),
						),
						horizon,
					)
				: null,
		),
	];
}

function loanSchedule(
	loan: number,
	ratePct: number,
	amortMonths: number,
	horizon: number,
) {
	const monthlyRate = divide(decimal(ratePct), decimal(1200));
	const growth = power(one + monthlyRate, amortMonths);
	const payment =
		monthlyRate === 0n
			? toWholeCents(divide(decimal(loan), decimal(amortMonths)))
			: toWholeCents(
					divide(
						multiply(multiply(decimal(loan), monthlyRate), growth),
						growth - one,
					),
				);
	const payments = timeline(horizon);
	let balance = loan;
	for (let month = 1; month <= Math.min(horizon, amortMonths); month++) {
		const interest = toWholeCents(multiply(decimal(balance), monthlyRate));
		const due = month === amortMonths ? balance + interest : payment;
		payments[month] = due;
		balance -= due - interest;
	}
	return { payments, balance };
}

// Cash buys with no loan; a loan needs every term; no financing at all stays unknown.
function financingLines(
	{ financing }: Assumptions,
	priceCents: number | null,
	horizon: number,
	approvedOnly: (missing: readonly string[]) => readonly string[],
) {
	const loan = financing?.kind === "loan" ? financing : null;
	const missing = approvedOnly([
		...(financing ? [] : ["financing"]),
		...(priceCents === null ? ["purchase price"] : []),
		...(loan
			? lacking([
					["loan to value", loan.ltvPct],
					["loan rate", loan.ratePct],
					["amortization", loan.amortMonths],
				])
			: []),
	]);
	const borrowed =
		loan && priceCents !== null && loan.ltvPct !== null
			? share(priceCents, loan.ltvPct)
			: 0;
	const schedule =
		loan && loan.ratePct !== null && loan.amortMonths !== null
			? loanSchedule(borrowed, loan.ratePct, loan.amortMonths, horizon)
			: { payments: timeline(horizon), balance: 0 };
	const ready = !missing.length;
	return {
		balance: ready ? schedule.balance : null,
		lines: [
			line(
				"loanProceeds",
				"Loan proceeds",
				"assumption",
				missing,
				ready ? upfront(-borrowed, horizon) : null,
			),
			line(
				"debtService",
				"Debt service",
				"assumption",
				missing,
				ready ? schedule.payments : null,
			),
		],
	};
}

function purchaseLines(
	{ filed, assumptions: a }: OptionInput,
	horizon: number,
): Line[] {
	const { rentableSf: area, purchasePrice } = filed;
	const priceCents =
		purchasePrice === null ? null : centsFromDollars(purchasePrice);
	const approvedOnly = (missing: readonly string[]) =>
		a.approved ? missing : [...missing, "approved assumptions"];
	const noPrice = priceCents === null ? ["purchase price"] : [];
	const operating = a.ownerOpexPerSfYr;
	const operatingYearly =
		operating !== null && area !== null
			? toWholeCents(
					multiply(multiply(decimal(operating), decimal(area)), hundred),
				)
			: null;

	const financing = financingLines(a, priceCents, horizon, approvedOnly);
	const exitMissing = approvedOnly([
		...lacking([
			["exit appreciation", a.exitAppreciationPctYr],
			["selling cost %", a.sellingCostPct],
		]),
		...noPrice,
		...(financing.balance === null ? ["financing"] : []),
	]);
	const exitCents =
		priceCents !== null &&
		a.exitAppreciationPctYr !== null &&
		a.sellingCostPct !== null &&
		financing.balance !== null
			? exitCash(
					priceCents,
					a.exitAppreciationPctYr,
					a.sellingCostPct,
					financing.balance,
					horizon,
				)
			: null;
	return [
		line(
			"purchasePrice",
			"Purchase price",
			"filed",
			noPrice,
			priceCents === null ? null : upfront(priceCents, horizon),
		),
		line(
			"closingCosts",
			"Closing costs",
			"assumption",
			approvedOnly([
				...lacking([["closing cost %", a.closingCostPct]]),
				...noPrice,
			]),
			priceCents !== null && a.closingCostPct !== null
				? upfront(share(priceCents, a.closingCostPct), horizon)
				: null,
		),
		...financing.lines,
		line(
			"ownerOpex",
			"Owner operating cost",
			"assumption",
			approvedOnly(
				lacking([
					["owner operating cost", operating],
					["rentable area", area],
				]),
			),
			operatingYearly === null
				? null
				: monthly(horizon, horizon, () => operatingYearly),
		),
		line("exitProceeds", "Exit proceeds", "assumption", exitMissing, exitCents),
	];
}

// Appreciation compounds each whole year and accrues pro rata for the months after.
function exitCash(
	priceCents: number,
	appreciationPct: number,
	sellingPct: number,
	balance: number,
	horizon: number,
) {
	const yearly = percent(appreciationPct);
	const partYear = divide(multiply(yearly, decimal(horizon % 12)), decimal(12));
	const factor = multiply(
		power(one + yearly, Math.floor(horizon / 12)),
		one + partYear,
	);
	const sale = toWholeCents(multiply(decimal(priceCents), factor));
	const cash = timeline(horizon);
	cash[horizon] = -(sale - share(sale, sellingPct) - balance);
	return cash;
}

function relocationLine(
	{ relocates, assumptions }: OptionInput,
	horizon: number,
): Line[] {
	if (!relocates) return [];
	const { relocationCost, approved } = assumptions;
	return [
		line(
			"relocation",
			"Relocation",
			"assumption",
			[
				...lacking([["relocation cost", relocationCost]]),
				...(approved ? [] : ["approved assumptions"]),
			],
			relocationCost === null
				? null
				: upfront(centsFromDollars(relocationCost), horizon),
		),
	];
}

function leaseYears(
	scheduled: Line | undefined,
	terms: FiledTerms,
	horizon: number,
) {
	const cents = scheduled?.cents;
	const area = terms.rentableSf;
	if (!cents || !area || terms.termMonths === null) return [];
	const leaseMonths = Math.min(terms.termMonths, horizon);
	const years = Math.ceil(leaseMonths / 12);
	return Array.from({ length: years }, (_, index) => {
		const annualCents = total(cents.slice(index * 12 + 1, index * 12 + 13));
		const months = Math.min(12, leaseMonths - index * 12);
		return {
			year: index + 1,
			annualCents,
			perSfYr: toNumber(
				divide(
					multiply(decimal(annualCents), decimal(12)),
					multiply(multiply(decimal(area), hundred), decimal(months)),
				),
			),
		};
	}).filter(({ annualCents }) => annualCents > 0);
}

function priceOption(input: OptionInput, horizon: number) {
	const lines = [
		...(input.kind === "purchase"
			? purchaseLines(input, horizon)
			: leaseLines(input, horizon)),
		...relocationLine(input, horizon),
	];
	const missing = [...new Set(lines.flatMap((line) => line.missing))];
	const coverage =
		input.kind !== "purchase" &&
		input.filed.termMonths !== null &&
		input.filed.termMonths < horizon
			? [`cost after month ${input.filed.termMonths}`]
			: [];
	const columns = lines.map((line) => line.cents);
	const cash =
		missing.length || coverage.length || columns.some((cents) => cents === null)
			? null
			: Array.from({ length: horizon + 1 }, (_, month) =>
					total(columns.map((cents) => cents?.[month] ?? 0)),
				);
	return { lines, missing: [...missing, ...coverage], cash };
}

function yearBuckets(cash: readonly number[] | null, horizon: number) {
	if (!cash) return null;
	return Array.from({ length: Math.ceil(horizon / 12) }, (_, year) =>
		total(cash.slice(year === 0 ? 0 : year * 12 + 1, year * 12 + 13)),
	);
}

function monthIndex(date: string | null) {
	const match = date?.match(/^(\d{4})-(\d{2})-\d{2}$/);
	return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : null;
}

// Moves a stated input by one exact step, keeping unknown inputs unknown.
const shifted = (value: number | null, step: number) =>
	value === null ? null : toNumber(decimal(value) + decimal(step));

function varied(input: OptionInput, change: string): OptionInput {
	const { filed, assumptions } = input;
	if (change === "rent_plus_1")
		return {
			...input,
			filed: { ...filed, baseRentPerSfYr: shifted(filed.baseRentPerSfYr, 1) },
		};
	if (change === "rate_plus_1" && assumptions.financing?.kind === "loan")
		return {
			...input,
			assumptions: {
				...assumptions,
				financing: {
					...assumptions.financing,
					ratePct: shifted(assumptions.financing.ratePct, 1),
				},
			},
		};
	if (change === "exit_minus_1")
		return {
			...input,
			assumptions: {
				...assumptions,
				exitAppreciationPctYr: shifted(assumptions.exitAppreciationPctYr, -1),
			},
		};
	return input;
}

const sensitivityChanges: Record<
	OptionInput["kind"],
	readonly [string, string][]
> = {
	lease: [["rent_plus_1", "Base rent +$1/SF/yr"]],
	renewal: [["rent_plus_1", "Base rent +$1/SF/yr"]],
	purchase: [
		["rate_plus_1", "Loan rate +1 point"],
		["exit_minus_1", "Exit appreciation −1 point a year"],
	],
};

export function compareOptions(
	options: readonly OptionInput[],
	horizonMonths: number,
): OptionResult[] {
	const starts = options.flatMap(
		(o) => monthIndex(o.filed.occupancyStart) ?? [],
	);
	const earliest = starts.length ? Math.min(...starts) : null;
	const run = (input: OptionInput) => priceOption(input, horizonMonths);
	return options.map((input) => {
		const base = run(input);
		const start = monthIndex(input.filed.occupancyStart);
		const baseTotal = base.cash && total(base.cash);
		return {
			id: input.id,
			label: input.label,
			kind: input.kind,
			horizonMonths,
			filed: input.filed,
			lines: base.lines,
			missing: base.missing,
			totalCents: baseTotal,
			cashByMonthCents: base.cash,
			cashByYearCents: yearBuckets(base.cash, horizonMonths),
			leaseYears: leaseYears(
				base.lines.find((line) => line.key === "scheduledBaseRent"),
				input.filed,
				horizonMonths,
			),
			startOffsetMonths:
				start === null || earliest === null ? null : start - earliest,
			sensitivity: sensitivityChanges[input.kind].map(([key, label]) => {
				const cash = run(varied(input, key)).cash;
				return {
					key,
					label,
					deltaCents:
						baseTotal === null || !cash ? null : total(cash) - baseTotal,
				};
			}),
		};
	});
}

const inDollars = (cents: number | null) =>
	cents === null ? null : cents / 100;

// Template fields named "<option id>.<metric>"; a null value leaves the cell blank.
export function comparisonCellValues(results: readonly OptionResult[]) {
	const cells: Record<string, number | null> = {};
	for (const result of results) {
		const put = (metric: string, cents: number | null) => {
			cells[`${result.id}.${metric}`] = inDollars(cents);
		};
		put("total_cost", result.totalCents);
		const years =
			result.cashByYearCents ??
			Array.from({ length: Math.ceil(result.horizonMonths / 12) }, () => null);
		for (const [year, cents] of years.entries())
			put(`year_${year + 1}_cash`, cents);
		for (const line of result.lines)
			put(line.key, line.cents && total(line.cents));
		for (const { key, deltaCents } of result.sensitivity)
			put(`sensitivity_${key}`, deltaCents);
		cells[`${result.id}.year_1_base_rent_per_sf`] =
			result.leaseYears[0]?.perSfYr ?? null;
	}
	return cells;
}
