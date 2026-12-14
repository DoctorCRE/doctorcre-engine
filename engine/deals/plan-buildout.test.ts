import assert from "node:assert/strict";
import { test } from "node:test";
import { type BuildoutFacts, buildoutOf } from "./plan-buildout.ts";

const lease: NonNullable<BuildoutFacts["lease"]> = {
	version: 2,
	ti_per_sf: 40,
	commencement_on: "2027-03-01",
	rent_starts_on: null,
	rent_days_after_delivery: 90,
	other_terms:
		"Landlord's Work: Landlord shall deliver the HVAC and electrical service to the premises at Landlord's cost. Tenant's Work: Tenant shall install plumbing and flooring at Tenant's expense.",
	area: { sf: 2500, basis: "rentable" },
};
const offer: NonNullable<BuildoutFacts["offer"]> = {
	round: 3,
	ti_per_sf: 40,
	commencement_on: null,
	commencement_days_after_delivery: 90,
	other_terms: null,
};

const facts = (overrides: Partial<BuildoutFacts> = {}): BuildoutFacts => ({
	deal: "Example Dental Lease",
	lease,
	offer,
	parties: [
		{
			role: "contractor",
			name: "Example Builders",
			email: "bids@example.test",
		},
		{
			role: "landlord",
			name: "Example Landlord LLC",
			email: "lease@example.test",
		},
	],
	move_in_on: null,
	files: [
		{
			id: "bid-a",
			name: "Example Builders bid.pdf",
			pages: [
				"Example Builders proposal\nElectrical ..... $30,000\nPlumbing: $12,500 (excludes fixtures)\nFlooring $8,000\nTotal $50,500",
			],
		},
		{
			id: "bid-b",
			name: "Other Contractor quote.pdf",
			pages: [
				"Electrical $28,000\nHVAC $22,000.50\nPlumbing - excluded\nExclusions: medical gas, low voltage\nBase bid total $50,000.50",
			],
		},
	],
	...overrides,
});

const bid = (buildout: ReturnType<typeof buildoutOf>, id: string) => {
	const found = buildout.bids.find(({ file }) => file.id === id);
	assert.ok(found, `bid ${id} is compared`);
	return found;
};

test("two bids covering different trades keep each other's missing trades open, never $0", () => {
	const buildout = buildoutOf(facts());
	const a = bid(buildout, "bid-a");
	const b = bid(buildout, "bid-b");
	assert.deepEqual(a.answers.HVAC, { state: "open" });
	assert.deepEqual(a.answers.Plumbing, { state: "excluded" });
	assert.deepEqual(a.exclusions, ["Plumbing: $12,500 (excludes fixtures)"]);
	assert.deepEqual(a.answers["Medical gas"], { state: "open" });
	assert.deepEqual(b.answers.Flooring, { state: "open" });
	assert.deepEqual(b.answers.Plumbing, { state: "excluded" });
	assert.deepEqual(a.open_trades, [
		"HVAC",
		"Low voltage",
		"Medical gas",
		"Plumbing",
	]);
	assert.deepEqual(b.open_trades, [
		"Flooring",
		"Low voltage",
		"Medical gas",
		"Plumbing",
	]);
	for (const each of buildout.bids)
		for (const trade of each.open_trades)
			assert.notDeepEqual(each.answers[trade], { state: "priced", cents: 0 });
	assert.deepEqual(b.exclusions, [
		"Plumbing - excluded",
		"Exclusions: medical gas, low voltage",
	]);
	assert.ok(
		buildout.flags.some(
			(flag) =>
				flag.kind === "unpriced_trades" &&
				flag.bid === "Other Contractor quote.pdf" &&
				flag.trades.includes("Flooring"),
		),
	);
});

test("a stated total wins; without one the priced lines are summed", () => {
	const buildout = buildoutOf(
		facts({
			files: [
				{
					id: "bid-c",
					name: "Bid C.pdf",
					pages: ["Electrical $1,000.25", "Painting $2,000"],
				},
			],
		}),
	);
	assert.equal(bid(buildout, "bid-c").total_cents, 300_025);
	assert.equal(bid(buildoutOf(facts()), "bid-b").total_cents, 5_000_050);
});

test("a per-square-foot allowance multiplies by the leased area; a lump sum stands alone", () => {
	const perSf = buildoutOf(facts()).allowance;
	assert.deepEqual(perSf, {
		unit: "per_sf",
		per_sf_cents: 4000,
		area_sf: 2500,
		area_basis: "rentable",
		total_cents: 10_000_000,
		source: "Lease version 2",
	});
	const lump = buildoutOf(
		facts({
			lease: {
				...lease,
				ti_per_sf: null,
				other_terms:
					"Landlord provides a tenant improvement allowance of $75,000.",
			},
		}),
	).allowance;
	assert.deepEqual(lump, {
		unit: "lump_sum",
		total_cents: 7_500_000,
		source: "Lease version 2",
	});
	const unknownArea = buildoutOf(facts({ lease: { ...lease, area: null } }));
	assert.equal(
		unknownArea.allowance?.unit === "per_sf" &&
			unknownArea.allowance.total_cents,
		null,
	);
	assert.ok(unknownArea.flags.some(({ kind }) => kind === "area_missing"));
	assert.deepEqual(bid(unknownArea, "bid-a").overage, {
		state: "unknown",
		missing: "allowance",
	});
});

test("an allowance stated per square foot in the terms is not read as a lump sum", () => {
	const { allowance } = buildoutOf(
		facts({
			lease: {
				...lease,
				ti_per_sf: null,
				other_terms:
					"Tenant improvement allowance of $45.50 per rentable square foot.",
			},
		}),
	);
	assert.equal(allowance?.unit, "per_sf");
	assert.equal(
		allowance?.unit === "per_sf" && allowance.total_cents,
		11_375_000,
	);
});

test("change orders add to each bid's cost and overage counts open trades as a floor", () => {
	const buildout = buildoutOf(
		facts({
			lease: { ...lease, ti_per_sf: 20 },
			files: [
				...facts().files,
				{
					id: "co-1",
					name: "Change order 1.pdf",
					pages: ["Change order amount: $2,500"],
				},
				{ id: "co-2", name: "Change order 2.pdf", pages: null },
			],
		}),
	);
	assert.deepEqual(
		buildout.change_orders.map(({ file, cents }) => [file.id, cents]),
		[
			["co-1", 250_000],
			["co-2", null],
		],
	);
	// $50,500 + $2,500 against 2,500 sf at $20 ($50,000).
	assert.deepEqual(bid(buildout, "bid-a").overage, {
		state: "over",
		cents: 300_000,
		at_least: true,
	});
	assert.ok(
		buildout.flags.some(
			(flag) =>
				flag.kind === "over_allowance" &&
				flag.bid === "Example Builders bid.pdf" &&
				flag.cents === 300_000 &&
				flag.at_least,
		),
	);
});

test("a complete bid inside the allowance says so exactly", () => {
	const buildout = buildoutOf(
		facts({
			files: [
				{
					id: "only",
					name: "Only bid.pdf",
					pages: ["Electrical $30,000\nPainting $10,000"],
				},
			],
		}),
	);
	assert.deepEqual(bid(buildout, "only").overage, {
		state: "within",
		remaining_cents: 6_000_000,
		complete: true,
	});
});

test("reimbursement proof lists what is on file and what is still needed", () => {
	const buildout = buildoutOf(
		facts({
			files: [
				...facts().files,
				{ id: "waiver", name: "Final lien waiver.pdf", pages: null },
				{
					id: "commission",
					name: "Paid commission invoice receipt.pdf",
					pages: null,
				},
			],
		}),
	);
	assert.deepEqual(
		buildout.proof.map(({ need, files }) => [need, files.map(({ id }) => id)]),
		[
			["paid_invoices", []],
			["lien_waivers", ["waiver"]],
			["certificate_of_occupancy", []],
		],
	);
});

test("landlord and tenant work come from the lease terms; unnamed trades stay unassigned", () => {
	const { trades, flags } = buildoutOf(facts());
	const of = (name: string) => trades.find(({ trade }) => trade === name);
	assert.equal(of("HVAC")?.responsibility, "landlord");
	assert.equal(of("Electrical")?.responsibility, "landlord");
	assert.equal(of("Plumbing")?.responsibility, "tenant");
	assert.equal(of("Medical gas")?.responsibility, "unassigned");
	assert.ok(
		flags.some(
			(flag) =>
				flag.kind === "tenant_work" &&
				flag.trades.join() === "Flooring,Plumbing",
		),
	);
	assert.ok(
		flags.some(
			(flag) =>
				flag.kind === "unassigned_work" &&
				flag.trades.join() === "Low voltage,Medical gas",
		),
	);
});

test("delivery-based rent start stays relative until a filed record evidences delivery", () => {
	const relative = buildoutOf(facts());
	assert.deepEqual(relative.rent_start, {
		basis: "after_delivery",
		days: 90,
		source: "Lease version 2",
	});
	assert.equal(relative.delivery, null);
	assert.ok(
		relative.flags.some(
			(flag) => flag.kind === "rent_waits_on_delivery" && flag.days === 90,
		),
	);
	const undated = buildoutOf(
		facts({
			files: [
				{
					id: "notice",
					name: "Delivery notice.pdf",
					pages: ["Premises ready soon."],
				},
			],
		}),
	);
	assert.equal(undated.rent_start.basis, "after_delivery");
	const delivered = buildoutOf(
		facts({
			files: [
				{
					id: "notice",
					name: "Delivery notice.pdf",
					pages: ["Landlord delivered the premises on January 15, 2027."],
				},
			],
		}),
	);
	assert.deepEqual(delivered.rent_start, {
		basis: "delivered",
		days: 90,
		on: "2027-04-15",
		source: "Lease version 2",
		delivery: { on: "2027-01-15", source: "Delivery notice.pdf" },
	});
});

test("occupancy stays distinct from rent start and commencement", () => {
	const planned = buildoutOf(
		facts({
			move_in_on: "2027-06-01",
			lease: {
				...lease,
				rent_starts_on: "2027-05-01",
				rent_days_after_delivery: null,
			},
		}),
	);
	assert.deepEqual(planned.occupancy, { state: "planned", on: "2027-06-01" });
	assert.deepEqual(planned.rent_start, {
		basis: "fixed",
		on: "2027-05-01",
		source: "Lease version 2",
	});
	assert.deepEqual(planned.commencement, {
		basis: "fixed",
		on: "2027-03-01",
		source: "Lease version 2",
	});
	assert.ok(
		planned.flags.some(
			(flag) => flag.kind === "rent_before_occupancy" && flag.days === 31,
		),
	);
	const evidenced = buildoutOf(
		facts({
			move_in_on: "2027-06-01",
			files: [
				{
					id: "co",
					name: "Certificate of occupancy.pdf",
					pages: ["Issued 05/20/2027"],
				},
			],
		}),
	);
	assert.deepEqual(evidenced.occupancy, {
		state: "evidenced",
		on: "2027-05-20",
		source: "Certificate of occupancy.pdf",
	});
	assert.equal(evidenced.rent_start.basis, "after_delivery");
	const offerOnly = buildoutOf(facts({ lease: null }));
	assert.deepEqual(offerOnly.commencement, {
		basis: "after_delivery",
		days: 90,
		source: "Accepted round 3",
	});
	assert.deepEqual(offerOnly.rent_start, { basis: "unknown" });
});

test("lease and offer allowances that differ are flagged for reconciling", () => {
	const { flags, offer_allowance } = buildoutOf(
		facts({ offer: { ...offer, ti_per_sf: 35 } }),
	);
	assert.equal(
		offer_allowance?.unit === "per_sf" && offer_allowance.per_sf_cents,
		3500,
	);
	assert.ok(flags.some(({ kind }) => kind === "allowance_mismatch"));
	assert.ok(
		!buildoutOf(facts()).flags.some(
			({ kind }) => kind === "allowance_mismatch",
		),
	);
});

test("missing-bid and estoppel requests are drafts that ask for pricing and facts only", () => {
	const { drafts } = buildoutOf(facts());
	const missing = drafts.filter(({ kind }) => kind === "missing_bid");
	assert.deepEqual(
		missing.map(({ to, emails }) => [to, emails]),
		[
			["Example Builders", ["bids@example.test"]],
			["Contractor", []],
		],
	);
	assert.match(missing[0]?.body ?? "", /HVAC/);
	assert.match(missing[1]?.body ?? "", /Flooring/);
	const estoppel = drafts.find(({ kind }) => kind === "estoppel");
	assert.equal(estoppel?.to, "Example Landlord LLC");
	assert.deepEqual(estoppel?.emails, ["lease@example.test"]);
	assert.match(estoppel?.body ?? "", /\$100,000\.00/);
	for (const draft of drafts)
		assert.doesNotMatch(
			`${draft.subject}\n${draft.body}`,
			/\b(?:approv\w*|award\w*|authoriz\w*|release\w*|disburs\w*|proceed)\b/i,
		);
	const filed = buildoutOf(
		facts({ files: [{ id: "est", name: "Signed estoppel.pdf", pages: null }] }),
	);
	assert.deepEqual(filed.estoppels, [
		{ id: "est", name: "Signed estoppel.pdf" },
	]);
	assert.ok(!filed.drafts.some(({ kind }) => kind === "estoppel"));
});

const only = (id: string, name: string, pages: string[] | null) => ({
	files: [{ id, name, pages }],
});

test("a trade named without a price stays open even when no other bid names it", () => {
	const buildout = buildoutOf(
		facts(only("tbd", "TBD bid.pdf", ["Electrical $11,000\nHVAC TBD"])),
	);
	const tbd = bid(buildout, "tbd");
	assert.deepEqual(tbd.answers.HVAC, { state: "open" });
	assert.deepEqual(tbd.open_trades, ["HVAC"]);
	assert.match(
		buildout.drafts.find(({ kind }) => kind === "missing_bid")?.body ?? "",
		/HVAC/,
	);
});

test("a $0 exclusion leaves the trade excluded and open, not priced", () => {
	const zero = bid(
		buildoutOf(
			facts(
				only("zero", "Zero bid.pdf", ["Electrical $10,000\nHVAC excluded $0"]),
			),
		),
		"zero",
	);
	assert.deepEqual(zero.answers.HVAC, { state: "excluded" });
	assert.deepEqual(zero.open_trades, ["HVAC"]);
	assert.equal(zero.total_cents, 1_000_000);
});

test("a blank page keeps the bid's overage a floor", () => {
	const blank = buildoutOf(
		facts({
			lease: { ...lease, ti_per_sf: 10 },
			...only("blank", "Blank page bid.pdf", [
				"Electrical $30,000\nTotal $30,000",
				" ",
			]),
		}),
	);
	assert.deepEqual(bid(blank, "blank").overage, {
		state: "over",
		cents: 500_000,
		at_least: true,
	});
});

test("several lines for one trade add up instead of the last replacing the rest", () => {
	const split = bid(
		buildoutOf(
			facts(
				only("split", "Split bid.pdf", [
					"Electrical rough-in $6,000\nElectrical trim $5,000\nExclusions: electrical permits",
				]),
			),
		),
		"split",
	);
	assert.deepEqual(split.answers.Electrical, {
		state: "priced",
		cents: 1_100_000,
	});
	assert.deepEqual(split.answers.Permits, { state: "excluded" });
	assert.equal(split.total_cents, 1_100_000);
});

test("a change-order credit lowers exposure and a multi-amount order stays unread", () => {
	const buildout = buildoutOf(
		facts({
			lease: { ...lease, ti_per_sf: 20 },
			files: [
				{
					id: "only",
					name: "Only bid.pdf",
					pages: ["Electrical $30,000\nPainting $10,000"],
				},
				{
					id: "credit",
					name: "Change order 1.pdf",
					pages: ["Credit: -$2,000"],
				},
				{
					id: "deduct",
					name: "Change order 2.pdf",
					pages: ["Deduct ($1,000)"],
				},
				{
					id: "many",
					name: "Change order 3.pdf",
					pages: [
						"Original contract $11,000\nThis change $500\nRevised contract total $11,500",
					],
				},
			],
		}),
	);
	assert.deepEqual(
		buildout.change_orders.map(({ file, cents }) => [file.id, cents]),
		[
			["credit", -200_000],
			["deduct", -100_000],
			["many", null],
		],
	);
	// $40,000 less $3,000 of credits against $50,000, with one order unread.
	assert.deepEqual(bid(buildout, "only").overage, {
		state: "within",
		remaining_cents: 1_300_000,
		complete: false,
	});
});

test("an abbreviated per-square-foot unit survives sentence splitting", () => {
	for (const unit of ["sq. ft.", "s.f.", "r.s.f."]) {
		const buildout = buildoutOf(
			facts({
				lease: {
					...lease,
					ti_per_sf: null,
					other_terms: `Tenant improvement allowance of $45 per ${unit} Landlord shall install HVAC.`,
				},
			}),
		);
		assert.equal(buildout.allowance?.unit, "per_sf", unit);
		assert.equal(buildout.allowance?.total_cents, 11_250_000, unit);
		assert.match(
			buildout.drafts.find(({ kind }) => kind === "estoppel")?.body ?? "",
			/\$112,500\.00/,
		);
	}
});

test("an estimated delivery and an unissued certificate are not evidence", () => {
	const buildout = buildoutOf(
		facts({
			files: [
				{
					id: "schedule",
					name: "Delivery schedule.pdf",
					pages: ["Estimated delivery: 2027-04-01"],
				},
				{
					id: "co",
					name: "Certificate of occupancy.pdf",
					pages: ["Dated 2027-03-15\nStatus: Not issued"],
				},
				{
					id: "co-app",
					name: "Certificate of occupancy application.pdf",
					pages: ["Submitted 2027-03-20"],
				},
			],
		}),
	);
	assert.equal(buildout.delivery, null);
	assert.equal(buildout.rent_start.basis, "after_delivery");
	assert.deepEqual(buildout.occupancy, { state: "unknown" });
	assert.match(
		buildout.drafts.find(({ kind }) => kind === "estoppel")?.body ?? "",
		/Rent start: 90 days after delivery/,
	);
});

test("draw requests, pay applications and unpaid invoices are not proof of payment", () => {
	const { proof } = buildoutOf(
		facts({
			files: [
				{ id: "unpaid", name: "Unpaid invoice.pdf", pages: null },
				{ id: "not-paid", name: "Invoice_not_paid.pdf", pages: null },
				{ id: "draw", name: "Draw request 1.pdf", pages: null },
				{ id: "app", name: "Pay application 2.pdf", pages: null },
				{ id: "paid", name: "Paid_invoice_3.pdf", pages: null },
				{ id: "receipt", name: "Payment receipt.pdf", pages: null },
			],
		}),
	);
	assert.deepEqual(
		proof[0]?.files.map(({ id }) => id),
		["paid", "receipt"],
	);
});

test("a negated duty assigns no one the trade", () => {
	const { trades } = buildoutOf(
		facts({
			lease: {
				...lease,
				other_terms:
					"Tenant shall not perform electrical work. Landlord shall install HVAC at Landlord's cost, not to exceed $5,000.",
			},
		}),
	);
	const of = (name: string) =>
		trades.find(({ trade }) => trade === name)?.responsibility;
	assert.equal(of("Electrical"), "unassigned");
	assert.equal(of("HVAC"), "landlord");
});

test("a price belongs to the scope it follows, not to the trades its notes exclude or include", () => {
	for (const line of [
		"Plumbing $8,000 (excludes electrical)",
		"Plumbing (excludes electrical) $8,000",
		"Plumbing $8,000 excluding electrical",
		"Plumbing $8,000, except electrical",
		"Plumbing $8,000 not including electrical",
		"Plumbing $8,000 (electrical by others)",
		"Plumbing $8,000 - electrical excluded",
		"Plumbing $8,000\nElectrical by others $4,000",
	]) {
		const read = bid(
			buildoutOf(facts(only("inline", "Inline bid.pdf", [line]))),
			"inline",
		);
		assert.deepEqual(
			read.answers.Plumbing,
			{ state: "priced", cents: 800_000 },
			line,
		);
		assert.deepEqual(read.answers.Electrical, { state: "excluded" }, line);
		assert.deepEqual(read.open_trades, ["Electrical"], line);
		assert.deepEqual(read.exclusions, [line.split("\n").at(-1)], line);
		assert.equal(read.total_cents, 800_000, line);
	}
	const noted = bid(
		buildoutOf(
			facts(
				only("noted", "Noted bid.pdf", [
					"Electrical $5,000 (permits included)\nPainting $1,000\nPlumbing including fixtures $8,000\nCeilings included",
				]),
			),
		),
		"noted",
	);
	assert.deepEqual(noted.answers.Electrical, { state: "open" });
	assert.deepEqual(noted.answers.Permits, { state: "open" });
	assert.deepEqual(noted.answers.Painting, { state: "priced", cents: 100_000 });
	assert.deepEqual(noted.answers.Plumbing, { state: "priced", cents: 800_000 });
	assert.deepEqual(noted.answers.Ceilings, { state: "included" });
	assert.equal(noted.total_cents, 1_400_000);
});

test("an including note keeps the price and an exclusion naming no other trade leaves the line's trade unpriced", () => {
	const read = (pages: string) => {
		const buildout = buildoutOf(
			facts({
				lease: { ...lease, ti_per_sf: 4 },
				...only("q", "Qualified bid.pdf", [pages]),
			}),
		);
		return { buildout, read: bid(buildout, "q") };
	};
	const including = read(
		"Electrical $9,250\nPlumbing including fixtures $8,000",
	);
	assert.deepEqual(including.read.answers.Plumbing, {
		state: "priced",
		cents: 800_000,
	});
	assert.equal(including.read.total_cents, 1_725_000);
	assert.deepEqual(including.read.overage, {
		state: "over",
		cents: 725_000,
		at_least: false,
	});
	for (const [note, state] of [
		["(not included)", "excluded"],
		["(excluded)", "excluded"],
		["excluded", "excluded"],
		["(not priced)", "open"],
		["(TBD)", "open"],
	] as const) {
		const line = `Plumbing $8,000\nElectrical $5,000 ${note}`;
		const { buildout, read: qualified } = read(line);
		assert.deepEqual(qualified.answers.Electrical, { state }, line);
		assert.deepEqual(qualified.open_trades, ["Electrical"], line);
		assert.equal(qualified.total_cents, 800_000, line);
		assert.deepEqual(
			qualified.overage,
			{ state: "within", remaining_cents: 200_000, complete: false },
			line,
		);
		assert.match(
			buildout.drafts.find(({ kind }) => kind === "missing_bid")?.body ?? "",
			/Electrical/,
			line,
		);
	}
});

test("an unpriced or excluding note outranks an including description, which still counts when nothing qualifies it", () => {
	const read = (line: string) => {
		const buildout = buildoutOf(
			facts({
				lease: { ...lease, ti_per_sf: 4 },
				...only("q", "Qualified bid.pdf", [`Electrical $9,250\n${line}`]),
			}),
		);
		return { buildout, read: bid(buildout, "q") };
	};
	for (const [line, state] of [
		["Plumbing including fixtures (TBD)", "open"],
		["Plumbing including fixtures (not priced)", "open"],
		["Plumbing including fixtures $8,000 (not included)", "excluded"],
	] as const) {
		const { buildout, read: qualified } = read(line);
		assert.deepEqual(qualified.answers.Plumbing, { state }, line);
		assert.deepEqual(qualified.open_trades, ["Plumbing"], line);
		assert.equal(qualified.total_cents, 925_000, line);
		assert.deepEqual(
			qualified.overage,
			{ state: "within", remaining_cents: 75_000, complete: false },
			line,
		);
		assert.match(
			buildout.drafts.find(({ kind }) => kind === "missing_bid")?.body ?? "",
			/Plumbing/,
			line,
		);
	}
	const priced = read("Plumbing including fixtures $8,000").read;
	assert.deepEqual(priced.answers.Plumbing, {
		state: "priced",
		cents: 800_000,
	});
	assert.deepEqual(priced.open_trades, []);
});

test("one price over several trades counts once and leaves each trade open", () => {
	const shared = bid(
		buildoutOf(
			facts(
				only("shared", "Shared bid.pdf", [
					"Electrical and low voltage $5,000\nPainting $1,000",
				]),
			),
		),
		"shared",
	);
	assert.deepEqual(shared.answers.Electrical, { state: "open" });
	assert.deepEqual(shared.answers["Low voltage"], { state: "open" });
	assert.deepEqual(shared.open_trades, ["Electrical", "Low voltage"]);
	assert.equal(shared.total_cents, 600_000);
});

test("a trade total counts once beside its itemized lines and a conflicting total leaves the trade open", () => {
	const read = (pages: string) =>
		bid(buildoutOf(facts(only("t", "Totals bid.pdf", [pages]))), "t");
	for (const word of ["total", "subtotal", "Sub-total"]) {
		const agreed = read(
			`Electrical rough-in $6,000\nElectrical trim $5,000\nElectrical ${word} $11,000\nPainting $1,000`,
		);
		assert.deepEqual(
			agreed.answers.Electrical,
			{ state: "priced", cents: 1_100_000 },
			word,
		);
		assert.equal(agreed.total_cents, 1_200_000, word);
	}
	const alone = read("Electrical total $9,000");
	assert.deepEqual(alone.answers.Electrical, {
		state: "priced",
		cents: 900_000,
	});
	const conflict = read(
		"Electrical rough-in $6,000\nElectrical trim $5,000\nElectrical total $12,000\nPainting $1,000",
	);
	assert.deepEqual(conflict.answers.Electrical, { state: "open" });
	assert.deepEqual(conflict.open_trades, ["Electrical"]);
	assert.equal(conflict.total_cents, 100_000);
	const twoTotals = read("Electrical total $9,000\nElectrical total $8,000");
	assert.deepEqual(twoTotals.answers.Electrical, { state: "open" });
	const shared = read(
		"Electrical $10,000\nPlumbing $10,000\nElectrical and plumbing subtotal $20,000",
	);
	assert.equal(shared.total_cents, 2_000_000);
});

test("a change order is read only when it states exactly one amount", () => {
	const { change_orders } = buildoutOf(
		facts({
			files: [
				{
					id: "equal",
					name: "Change order 1.pdf",
					pages: ["Electrical $500\nPlumbing $500"],
				},
				{
					id: "summed",
					name: "Change order 2.pdf",
					pages: ["Electrical $500\nPlumbing $500\nTotal $1,000"],
				},
				{
					id: "off",
					name: "Change order 3.pdf",
					pages: ["Electrical $500\nTotal $700"],
				},
				{
					id: "sums",
					name: "Change order 4.pdf",
					pages: [
						"Original contract $11,000\nThis change $500\nRevised contract total $11,500",
					],
				},
				{ id: "repeat", name: "Change order 5.pdf", pages: ["$500", "$500"] },
				{
					id: "two-totals",
					name: "Change order 6.pdf",
					pages: [
						"This change $500\nChange order total $500\nRevised contract total $11,500",
					],
				},
			],
		}),
	);
	assert.deepEqual(
		change_orders.map(({ file, cents }) => [file.id, cents]),
		[
			["equal", null],
			["summed", null],
			["off", null],
			["sums", null],
			["repeat", null],
			["two-totals", null],
		],
	);
});

test("dotted area units in any case never split the allowance sentence", () => {
	for (const terms of [
		"Tenant shall receive a TI allowance of $45 per Sq. Ft. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 per SQ. FT. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 per Sq.Ft. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 per S.F. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 per R.S.F. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 per U.S.F. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 per N.R.S.F. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 P.S.F. Landlord shall install HVAC.",
		"Tenant shall receive a TI allowance of $45 PSF. Landlord shall install HVAC.",
	]) {
		const buildout = buildoutOf(
			facts({ lease: { ...lease, ti_per_sf: null, other_terms: terms } }),
		);
		assert.equal(buildout.allowance?.unit, "per_sf", terms);
		assert.equal(buildout.allowance?.total_cents, 11_250_000, terms);
		assert.equal(
			buildout.trades.find(({ trade }) => trade === "HVAC")?.responsibility,
			"landlord",
			terms,
		);
	}
});

test("headings, wrapped lines and file names that leave a milestone unsettled are not evidence", () => {
	const unsettled = buildoutOf(
		facts({
			files: [
				{
					id: "1",
					name: "Delivery schedule.pdf",
					pages: ["Estimated dates\nDelivery: 2027-04-01"],
				},
				{
					id: "2",
					name: "Delivery letter.pdf",
					pages: ["Landlord shall\ndeliver on 2027-04-01"],
				},
				{
					id: "3",
					name: "Delivery update.pdf",
					pages: ["Premises delivery: 2027-04-01"],
				},
				{
					id: "4",
					name: "Delivery projection.pdf",
					pages: ["Projected\nPremises delivered 2027-04-01"],
				},
				{
					id: "4b",
					name: "Delivery letter 2.pdf",
					pages: ["The premises will be\ndelivered on 2027-04-01."],
				},
				{
					id: "4c",
					name: "Delivery schedule rev 2.pdf",
					pages: ["Substantial completion 2027-04-01"],
				},
				{
					id: "4d",
					name: "Delivery notice.pdf",
					pages: [
						"Premises delivered on 2027-04-01. Rent shall start 30 days later.",
					],
				},
				{
					id: "5",
					name: "Certificate of occupancy.pdf",
					pages: [
						"Application for certificate of occupancy\nSubmitted: 2027-04-01",
					],
				},
				{
					id: "6",
					name: "Certificate of occupancy - not issued.pdf",
					pages: ["Certificate of occupancy\nIssued 2027-04-01"],
				},
				{
					id: "7",
					name: "Certificate of occupancy draft.pdf",
					pages: ["Issued 2027-04-01"],
				},
				{
					id: "8",
					name: "Occupancy permit.pdf",
					pages: ["Issue pending\n2027-04-01"],
				},
			],
		}),
	);
	assert.equal(unsettled.delivery, null);
	assert.equal(unsettled.rent_start.basis, "after_delivery");
	assert.deepEqual(unsettled.occupancy, { state: "unknown" });
	assert.deepEqual(
		unsettled.proof.find(({ need }) => need === "certificate_of_occupancy")
			?.files,
		[],
	);
	const settled = buildoutOf(
		facts({
			files: [
				{
					id: "notice",
					name: "Delivery notice.pdf",
					pages: [
						"Landlord delivered the premises\non January 15, 2027. Rent starts 90 days later.",
					],
				},
				{
					id: "co",
					name: "Certificate of occupancy.pdf",
					pages: ["Certificate of occupancy\nDate issued:\n05/20/2027"],
				},
			],
		}),
	);
	assert.deepEqual(settled.delivery, {
		on: "2027-01-15",
		source: "Delivery notice.pdf",
	});
	assert.deepEqual(settled.occupancy, {
		state: "evidenced",
		on: "2027-05-20",
		source: "Certificate of occupancy.pdf",
	});
	const inspected = buildoutOf(
		facts(
			only("co", "Certificate of occupancy.pdf", [
				"Certificate of occupancy\nInspection: 2027-04-01",
			]),
		),
	);
	assert.deepEqual(inspected.occupancy, { state: "unknown" });
});

test("an invoice whose name or text says it is unpaid is not proof of payment", () => {
	const { proof } = buildoutOf(
		facts({
			files: [
				{ id: "1", name: "Invoice not yet paid.pdf", pages: null },
				{ id: "2", name: "Invoice - never paid.pdf", pages: null },
				{ id: "3", name: "Invoice_still_not_paid.pdf", pages: null },
				{ id: "4", name: "Invoice has not been paid.pdf", pages: null },
				{ id: "5", name: "Awaiting payment receipt.pdf", pages: null },
				{
					id: "6",
					name: "Paid invoice 4.pdf",
					pages: ["Status: pending payment"],
				},
				{ id: "7", name: "Paid invoice 5.pdf", pages: ["Status: not\npaid"] },
				{
					id: "paid",
					name: "Paid invoice 6.pdf",
					pages: ["Paid in full 2027-02-01"],
				},
			],
		}),
	);
	assert.deepEqual(
		proof[0]?.files.map(({ id }) => id),
		["paid"],
	);
});

test("a sentence that disclaims a duty assigns no one, while cost caps still assign", () => {
	const { trades } = buildoutOf(
		facts({
			lease: {
				...lease,
				other_terms: [
					"Tenant shall have no responsibility for electrical work.",
					"Tenant is not responsible for plumbing.",
					"Landlord shall have no obligation to provide flooring.",
					"Medical gas is excluded from Landlord's Work.",
					"Landlord shall install HVAC at no cost to Tenant, not to exceed $5,000.",
					"Tenant's Work: low voltage cabling.",
				].join(" "),
			},
		}),
	);
	assert.deepEqual(
		Object.fromEntries(
			trades.map(({ trade, responsibility }) => [trade, responsibility]),
		),
		{
			Electrical: "unassigned",
			Flooring: "unassigned",
			HVAC: "landlord",
			"Low voltage": "tenant",
			"Medical gas": "unassigned",
			Plumbing: "unassigned",
		},
	);
});

test("a milestone date comes only from the one date in the sentence that says it happened", () => {
	const delivered = (...pages: string[][]) =>
		buildoutOf(
			facts({
				files: pages.map((each, index) => ({
					id: `notice-${index}`,
					name: `Delivery notice ${index}.pdf`,
					pages: each,
				})),
			}),
		).delivery?.on ?? null;
	assert.equal(
		delivered(["Date: 2027-04-10\nPremises delivered on 2027-04-01."]),
		"2027-04-01",
	);
	assert.equal(
		delivered(["Date: 2027-04-10", "Premises delivered on 2027-04-01."]),
		"2027-04-01",
	);
	assert.equal(delivered(["Date: 2027-04-10\nPremises delivered."]), null);
	assert.equal(
		delivered(["Premises delivered on 2027-04-01\nDate: 2027-04-10"]),
		"2027-04-01",
	);
	assert.equal(
		delivered(
			["Premises delivered on 2027-04-01."],
			["Premises delivered on 2027-04-01, and keys returned 2027-04-03."],
		),
		null,
	);
	assert.equal(
		delivered([
			"Premises delivered on 2027-04-01, and keys returned 2027-04-03.",
		]),
		null,
	);
	assert.equal(
		delivered(
			["Premises delivered on 2027-04-01."],
			["Premises delivered on 2027-04-02."],
		),
		null,
	);
	assert.equal(
		delivered(
			["Premises delivered on 2027-04-01."],
			["Landlord tendered the premises on April 1, 2027."],
		),
		"2027-04-01",
	);
	const occupancy = (page: string) =>
		buildoutOf(facts(only("co", "Certificate of occupancy.pdf", [page])))
			.occupancy;
	for (const page of [
		"Certificate of occupancy\nInspection date: 2027-04-01\nIssued on 2027-04-10.",
		"Certificate of occupancy\nInspection date: 2027-04-01\nDate issued: 2027-04-10",
	])
		assert.deepEqual(
			occupancy(page),
			{
				state: "evidenced",
				on: "2027-04-10",
				source: "Certificate of occupancy.pdf",
			},
			page,
		);
});
