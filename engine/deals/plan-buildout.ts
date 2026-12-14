import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import {
	type Allowance,
	type Bid,
	type BuildoutDraft,
	type BuildoutFile,
	type BuildoutFlag,
	type DatedEvidence,
	type DealBuildout,
	dollars,
	type Occupancy,
	type Responsibility,
	type Timing,
	type TradeAnswer,
} from "../../shared/buildout.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../uuid.ts";

type Area = { sf: number; basis: string | null };
type Terms = { ti_per_sf: number | null; other_terms: string | null };
export type BuildoutFacts = {
	deal: string;
	lease:
		| (Terms & {
				version: number;
				commencement_on: string | null;
				rent_starts_on: string | null;
				rent_days_after_delivery: number | null;
				area: Area | null;
		  })
		| null;
	offer:
		| (Terms & {
				round: number;
				commencement_on: string | null;
				commencement_days_after_delivery: number | null;
		  })
		| null;
	parties: {
		role: "contractor" | "landlord";
		name: string;
		email: string | null;
	}[];
	move_in_on: string | null;
	files: (BuildoutFile & { pages: string[] | null })[];
};
type Filed = BuildoutFacts["files"][number];

const TRADES: [string, RegExp][] = [
	["Demolition", /\bdemo(?:lition)?\b/i],
	["Framing and drywall", /\b(?:framing|drywall|partitions?)\b/i],
	["Electrical", /\belectric(?:al)?\b/i],
	["Plumbing", /\bplumbing\b/i],
	["HVAC", /\b(?:hvac|mechanical)\b/i],
	["Fire protection", /\b(?:fire\s+(?:protection|alarm)|sprinklers?)\b/i],
	["Flooring", /\b(?:flooring|carpet|lvt)\b/i],
	["Ceilings", /\bceilings?\b/i],
	["Painting", /\bpaint(?:ing)?\b/i],
	["Millwork", /\b(?:millwork|casework|cabinetry)\b/i],
	["Doors and hardware", /\bdoors?\b/i],
	["Low voltage", /\b(?:low\s+voltage|data\s+cabling)\b/i],
	["Medical gas", /\bmed(?:ical)?\s+gas\b/i],
	["X-ray shielding", /\b(?:x-?ray|lead[-\s]lin(?:ed|ing)|shielding)\b/i],
	["Permits", /\bpermits?\b/i],
];

// File names separate words with underscores, hyphens and dots as often as with spaces.
const FILE_CLASSES = {
	estoppel: /estoppel/i,
	change_order: /change\s+order/i,
	// Invoices, pay applications and draw requests ask for money; only a paid invoice or a receipt shows it changed hands.
	paid_invoices: /(?<!\bnot\s)\bpaid\b|\breceipts?\b|proof\s+of\s+payment/i,
	lien_waivers: /lien\s+waiver|lien\s+release/i,
	certificate_of_occupancy: /certificate\s+of\s+occupancy|occupancy\s+permit/i,
	delivery: /deliver|substantial\s+completion|possession/i,
	bid: /\b(?:bids?|quotes?|estimates?|pricing)\b/i,
} as const;
type FileClass = keyof typeof FILE_CLASSES;
// The partners file their own commission invoices beside the deal's build-out records.
const COMMISSION = /commission/i;
// A loose PostgreSQL prefilter on file names; FILE_CLASSES decides what each file is.
// Each keyword keeps its own newest files, so a run of invoices cannot crowd out the bids.
const FILE_NAMES =
	"(estoppel|change order|paid|receipt|payment|lien|occupancy|deliver|completion|possession|bid|quote|estimate|pricing)";
const FILES_PER_NAME = 24;

const words = (name: string) => name.replace(/[_.-]+/g, " ");
const classOf = ({ name }: Filed): FileClass | null =>
	COMMISSION.test(name)
		? null
		: ((Object.keys(FILE_CLASSES) as FileClass[]).find((kind) =>
				FILE_CLASSES[kind].test(words(name)),
			) ?? null);
const textOf = ({ pages }: Filed) => (pages ?? []).join("\n");
const readable = (file: Filed) => /\S/.test(textOf(file));
const everyPageRead = ({ pages }: Filed) =>
	Boolean(pages?.length) && (pages ?? []).every((page) => /\S/.test(page));
const fileOf = ({ id, name }: Filed): BuildoutFile => ({ id, name });

// A minus touching the dollar sign or accounting parentheses mark a credit.
const MONEY =
	/(?:(\()\s*|([-−]))?\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(\s*\))?/g;
const amountsIn = (text: string) =>
	[...text.matchAll(MONEY)].map((found) => {
		const [whole, open, minus, units = "", fraction = ""] = found;
		const cents =
			Number(units.replaceAll(",", "")) * 100 + Number(fraction.padEnd(2, "0"));
		return {
			cents: (open && found[5]) || minus ? -cents : cents,
			end: found.index + whole.length,
		};
	});
const centsOf = (text: string) => amountsIn(text)[0]?.cents ?? null;
// An order that also states contract sums is left unread rather than guessed.
const changeOf = (file: Filed) => {
	const [only, ...others] = new Set(
		amountsIn(textOf(file)).map(({ cents }) => cents),
	);
	return only !== undefined && !others.length ? only : null;
};

const EXCLUDED =
	/\b(?:excluded|exclusions?|exclude[sd]?|not\s+included|by\s+others|by\s+(?:owner|landlord|tenant)|n\/a)\b/i;
const INCLUDED = /\bincluded\b/i;
const TOTAL = /\b(?:total|base\s+bid|lump\s+sum)\b/i;
const tradesIn = (line: string) =>
	TRADES.flatMap(([trade, pattern]) => (pattern.test(line) ? [trade] : []));

// A price outranks a note that the trade is included, which outranks an exclusion or a bare mention.
const RANK: Record<TradeAnswer["state"], number> = {
	open: 0,
	excluded: 1,
	included: 2,
	priced: 3,
};
function answer(
	answers: Map<string, TradeAnswer>,
	trade: string,
	next: TradeAnswer,
) {
	const now = answers.get(trade);
	if (now?.state === "priced" && next.state === "priced")
		answers.set(trade, { state: "priced", cents: now.cents + next.cents });
	else if (!now || RANK[next.state] > RANK[now.state]) answers.set(trade, next);
}

const stateOf = (line: string) =>
	EXCLUDED.test(line)
		? ("excluded" as const)
		: INCLUDED.test(line)
			? ("included" as const)
			: ("open" as const);
function answerLine(
	answers: Map<string, TradeAnswer>,
	line: string,
	[first, ...rest]: [string, ...string[]],
	cents: number | null,
) {
	const state = stateOf(line);
	// A priced line keeps its price even when it notes what the price leaves out.
	answer(
		answers,
		first,
		cents === null ? { state } : { state: "priced", cents },
	);
	for (const trade of rest) answer(answers, trade, { state });
}
const pricedSum = (answers: Map<string, TradeAnswer>) => {
	const priced = [...answers.values()].flatMap((found) =>
		found.state === "priced" ? [found.cents] : [],
	);
	return priced.length ? priced.reduce((sum, cents) => sum + cents) : null;
};

function readBid(file: Filed) {
	const answers = new Map<string, TradeAnswer>();
	const lines = textOf(file)
		.split("\n")
		.map((line) => line.trim());
	let stated: number | null = null;
	for (const line of lines) {
		const trades = tradesIn(line);
		// $0 is never a price; the trade stays open or excluded.
		const cents = centsOf(line) || null;
		if (trades[0])
			answerLine(answers, line, [trades[0], ...trades.slice(1)], cents);
		else if (cents !== null && TOTAL.test(line)) stated = cents;
	}
	return {
		answers,
		exclusions: lines.filter((line) => EXCLUDED.test(line)),
		total: stated ?? pricedSum(answers),
	};
}

const MONTHS = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
];
const DATES = [
	/\b(\d{4})-(\d{2})-(\d{2})\b/,
	/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/,
	/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i,
] as const;
const iso = (year: number, month: number, day: number) => {
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
		? date.toISOString().slice(0, 10)
		: null;
};
function dateIn(text: string) {
	const found = DATES.flatMap((pattern, index) => {
		const match = pattern.exec(text);
		if (!match) return [];
		const [, a = "", b = "", c = ""] = match;
		const on =
			index === 0
				? iso(+a, +b, +c)
				: index === 1
					? iso(+c, +a, +b)
					: iso(+c, MONTHS.indexOf(a.slice(0, 3).toLowerCase()) + 1, +b);
		return on ? [{ at: match.index, on }] : [];
	});
	return found.sort((x, y) => x.at - y.at)[0]?.on ?? null;
}

const DELIVERED_LINE = /deliver|possession|substantial\s+completion/i;
// Estimates, promises and applications date a plan, not a finished milestone.
const TENTATIVE =
	/\b(?:estimated?|anticipated|expected|projected|target(?:ed)?|scheduled|planned|tentative|proposed|pending|appl(?:ied|ication)|will|shall|to\s+be)\b/i;
const UNDONE = /\bnot\s+(?:yet\s+)?(?:issued|delivered|complete[d]?)\b/i;
function evidence(files: Filed[], onLine: RegExp | null): DatedEvidence | null {
	for (const file of files) {
		if (TENTATIVE.test(words(file.name)) || UNDONE.test(textOf(file))) continue;
		const lines = textOf(file)
			.split("\n")
			.filter(
				(line) => (!onLine || onLine.test(line)) && !TENTATIVE.test(line),
			);
		const on = dateIn(lines.join("\n"));
		if (on) return { on, source: file.name };
	}
	return null;
}

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
		.toISOString()
		.slice(0, 10);
const daysBetween = (from: string, to: string) =>
	Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

function timing(
	on: string | null,
	days: number | null,
	source: string,
	delivery: DatedEvidence | null,
): Timing {
	if (on) return { basis: "fixed", on, source };
	if (days === null) return { basis: "unknown" };
	return delivery
		? {
				basis: "delivered",
				days,
				on: addDays(delivery.on, days),
				source,
				delivery,
			}
		: { basis: "after_delivery", days, source };
}

// A period ends a sentence only before a capital, so "sq. ft." and "s.f." stay whole.
const sentencesOf = (text: string | null) =>
	text?.split(/(?<=;)\s+|(?<=\.)\s+(?=[A-Z])|\n+/) ?? [];
const PER_SF =
	/^\s*(?:\/|per)\s*(?:rentable\s+|usable\s+)?(?:sq(?:uare)?\.?\s*(?:ft|feet|foot)|[ru]?\.?s\.?\s?f)\b/i;
function statedAllowance(text: string | null) {
	for (const sentence of sentencesOf(text)) {
		const [amount] = amountsIn(sentence);
		if (!amount || !/allowance/i.test(sentence)) continue;
		return {
			per_sf: PER_SF.test(sentence.slice(amount.end)),
			cents: amount.cents,
		};
	}
	return null;
}

function allowanceOf(
	terms: Terms | null,
	source: string,
	area: Area | null,
): Allowance | null {
	if (!terms) return null;
	const stated = statedAllowance(terms.other_terms);
	const rate =
		terms.ti_per_sf === null
			? stated?.per_sf
				? stated.cents
				: null
			: Math.round(terms.ti_per_sf * 100);
	if (rate !== null)
		return {
			unit: "per_sf",
			per_sf_cents: rate,
			area_sf: area?.sf ?? null,
			area_basis: area?.basis ?? null,
			total_cents: area ? Math.round(rate * area.sf) : null,
			source,
		};
	return stated
		? { unit: "lump_sum", total_cents: stated.cents, source }
		: null;
}

const allowanceText = (allowance: Allowance) =>
	allowance.unit === "lump_sum"
		? `${dollars(allowance.total_cents)} lump sum`
		: `${dollars(allowance.per_sf_cents)} per sq ft`;
const areaText = (sf: number | null, basis: string | null) =>
	sf === null
		? "an unrecorded area"
		: [sf.toLocaleString("en-US"), basis, "sq ft"].filter(Boolean).join(" ");
const sameAllowance = (a: Allowance, b: Allowance) =>
	a.unit === "per_sf" && b.unit === "per_sf"
		? a.per_sf_cents === b.per_sf_cents
		: a.unit === b.unit && a.total_cents === b.total_cents;

const LANDLORD_WORK =
	/\blandlord(?:'s|’s)?\s+work\b|\blandlord\s+(?:shall|will)\b|\bat\s+landlord(?:'s|’s)\s+(?:sole\s+)?(?:cost|expense)|\bturn-?key\b/i;
const TENANT_WORK =
	/\btenant(?:'s|’s)?\s+work\b|\btenant\s+(?:shall|will)\b|\bat\s+tenant(?:'s|’s)\s+(?:sole\s+)?(?:cost|expense)/i;
// "Not to exceed" caps a cost; any other "not" denies a duty, so that sentence assigns no one.
const NEGATED = /\bnot\b(?!\s+to\s+exceed)|n['’]t\b|\bnever\b/i;
function responsibilities(text: string | null, trades: string[]) {
	const found = new Map<string, Set<Responsibility>>();
	for (const sentence of sentencesOf(text)) {
		if (NEGATED.test(sentence)) continue;
		const landlord = LANDLORD_WORK.test(sentence);
		if (landlord === TENANT_WORK.test(sentence)) continue;
		for (const trade of tradesIn(sentence))
			found.set(
				trade,
				(found.get(trade) ?? new Set()).add(landlord ? "landlord" : "tenant"),
			);
	}
	return trades.map((trade) => {
		const sides = [...(found.get(trade) ?? [])];
		const responsibility: Responsibility =
			sides.length === 1 && sides[0] ? sides[0] : "unassigned";
		return { trade, responsibility };
	});
}

function overageOf(
	total: number | null,
	allowance: Allowance | null,
	complete: boolean,
	changeOrders: number,
): Bid["overage"] {
	if (allowance?.total_cents == null)
		return { state: "unknown", missing: "allowance" };
	if (total === null) return { state: "unknown", missing: "price" };
	const over = total + changeOrders - allowance.total_cents;
	return over > 0
		? { state: "over", cents: over, at_least: !complete }
		: { state: "within", remaining_cents: -over, complete };
}

const timingText = (value: Timing) =>
	value.basis === "fixed"
		? value.on
		: value.basis === "after_delivery"
			? `${value.days} days after delivery`
			: value.basis === "delivered"
				? `${value.on} (${value.days} days after delivery on ${value.delivery.on})`
				: "please confirm";
const list = (lines: string[]) => lines.map((line) => `- ${line}`);

function bidRequest(
	deal: string,
	bid: Bid,
	email: string | null,
): BuildoutDraft {
	return {
		kind: "missing_bid",
		to: bid.contractor ?? "Contractor",
		emails: email ? [email] : [],
		subject: `${deal}: pricing for open trades`,
		body: [
			"Hello,",
			"",
			`Thank you for your pricing on ${deal} (${bid.file.name}).`,
			"",
			"Please price these trades, or confirm they are not in your scope:",
			...list(bid.open_trades),
			...(bid.exclusions.length
				? ["", "Exclusions listed in your pricing:", ...list(bid.exclusions)]
				: []),
			"",
			"A line-item price for each trade lets us compare the bids side by side.",
			"",
			"Thank you.",
		].join("\n"),
	};
}

function estoppelRequest(
	facts: BuildoutFacts,
	buildout: Pick<DealBuildout, "allowance" | "commencement" | "rent_start">,
): BuildoutDraft {
	const landlord = facts.parties.find(({ role }) => role === "landlord");
	const { allowance } = buildout;
	const amount = !allowance
		? "please confirm the amount"
		: allowance.unit === "lump_sum" || allowance.total_cents === null
			? allowanceText(allowance)
			: `${dollars(allowance.total_cents)} (${allowanceText(allowance)} on ${areaText(allowance.area_sf, allowance.area_basis)})`;
	return {
		kind: "estoppel",
		to: landlord?.name ?? "Landlord",
		emails: landlord?.email ? [landlord.email] : [],
		subject: `${facts.deal}: estoppel certificate`,
		body: [
			"Hello,",
			"",
			`Please complete an estoppel certificate for ${facts.deal} confirming:`,
			...list([
				"The lease and any amendments are in full effect, with no known defaults.",
				`Commencement: ${timingText(buildout.commencement)}`,
				`Rent start: ${timingText(buildout.rent_start)}`,
				`Tenant improvement allowance: ${amount}, with the amount paid to date and the amount remaining`,
				"Whether Landlord's Work is complete, and the date the premises were delivered",
			]),
			"",
			"Please return a signed copy.",
			"",
			"Thank you.",
		].join("\n"),
	};
}

type Contractor = BuildoutFacts["parties"][number];
type Comparison = Omit<DealBuildout, "flags" | "drafts">;

function compareBids(
	files: Filed[],
	change_orders: Comparison["change_orders"],
	allowance: Allowance | null,
	contractors: Contractor[],
): Bid[] {
	const read = files.map((file) => ({ file, ...readBid(file) }));
	const union = [
		...new Set(read.flatMap(({ answers }) => [...answers.keys()])),
	].sort((a, b) => a.localeCompare(b));
	const changeOrderCents = change_orders.reduce(
		(sum, { cents }) => sum + (cents ?? 0),
		0,
	);
	const changeOrdersRead = change_orders.every(({ cents }) => cents !== null);
	return read.map(({ file, answers, exclusions, total }) => {
		const open_trades = union.filter((trade) => {
			const state = answers.get(trade)?.state;
			return state !== "priced" && state !== "included";
		});
		const named = `${file.name}\n${textOf(file)}`.toLowerCase();
		return {
			file: fileOf(file),
			contractor:
				contractors.find(({ name }) => named.includes(name.toLowerCase()))
					?.name ?? null,
			readable: readable(file),
			total_cents: total,
			answers: Object.fromEntries(
				union.map((trade) => [trade, answers.get(trade) ?? { state: "open" }]),
			),
			open_trades,
			exclusions,
			overage: overageOf(
				total,
				allowance,
				!open_trades.length && changeOrdersRead && everyPageRead(file),
				changeOrderCents,
			),
		};
	});
}

function datesOf(
	{ lease, offer, move_in_on }: BuildoutFacts,
	filesOf: (kind: FileClass) => Filed[],
) {
	const delivery = evidence(filesOf("delivery"), DELIVERED_LINE);
	const leaseSource = `Lease version ${lease?.version}`;
	const rent_start: Timing = lease
		? timing(
				lease.rent_starts_on,
				lease.rent_days_after_delivery,
				leaseSource,
				delivery,
			)
		: { basis: "unknown" };
	const commencement =
		lease?.commencement_on || !offer
			? timing(lease?.commencement_on ?? null, null, leaseSource, delivery)
			: timing(
					offer.commencement_on,
					offer.commencement_days_after_delivery,
					`Accepted round ${offer.round}`,
					delivery,
				);
	const occupied = evidence(filesOf("certificate_of_occupancy"), null);
	const occupancy: Occupancy = occupied
		? { state: "evidenced", ...occupied }
		: move_in_on
			? { state: "planned", on: move_in_on }
			: { state: "unknown" };
	return { delivery, rent_start, commencement, occupancy };
}

function allowanceFlags({ allowance, offer_allowance }: Comparison) {
	const flags: BuildoutFlag[] = [];
	if (
		allowance &&
		offer_allowance &&
		!sameAllowance(allowance, offer_allowance)
	)
		flags.push({
			kind: "allowance_mismatch",
			lease: allowanceText(allowance),
			offer: allowanceText(offer_allowance),
		});
	const current = allowance ?? offer_allowance;
	if (current?.unit === "per_sf" && current.area_sf === null)
		flags.push({ kind: "area_missing" });
	return flags;
}

const bidFlags = ({ bids }: Comparison) =>
	bids.flatMap(({ file, open_trades, overage }): BuildoutFlag[] => [
		...(open_trades.length
			? [
					{
						kind: "unpriced_trades" as const,
						bid: file.name,
						trades: open_trades,
					},
				]
			: []),
		...(overage.state === "over"
			? [
					{
						kind: "over_allowance" as const,
						bid: file.name,
						cents: overage.cents,
						at_least: overage.at_least,
					},
				]
			: []),
	]);

const workFlags = ({ trades }: Comparison) =>
	(["tenant", "unassigned"] as const).flatMap((side): BuildoutFlag[] => {
		const named = trades.flatMap(({ trade, responsibility }) =>
			responsibility === side ? [trade] : [],
		);
		if (!named.length) return [];
		return [
			{
				kind: side === "tenant" ? "tenant_work" : "unassigned_work",
				trades: named,
			},
		];
	});

function rentFlags({ rent_start, occupancy }: Comparison): BuildoutFlag[] {
	if (rent_start.basis === "after_delivery")
		return [{ kind: "rent_waits_on_delivery", days: rent_start.days }];
	if (rent_start.basis === "unknown" || occupancy.state === "unknown")
		return [];
	return rent_start.on < occupancy.on
		? [
				{
					kind: "rent_before_occupancy",
					days: daysBetween(rent_start.on, occupancy.on),
				},
			]
		: [];
}

function draftsOf(facts: BuildoutFacts, comparison: Comparison) {
	const { bids, estoppels, allowance, offer_allowance } = comparison;
	const email = (contractor: string | null) =>
		facts.parties.find(
			({ role, name }) => role === "contractor" && name === contractor,
		)?.email ?? null;
	return [
		...bids
			.filter(({ open_trades }) => open_trades.length)
			.map((bid) => bidRequest(facts.deal, bid, email(bid.contractor))),
		...(facts.lease && !estoppels.length
			? [
					estoppelRequest(facts, {
						...comparison,
						allowance: allowance ?? offer_allowance,
					}),
				]
			: []),
	];
}

/** Lines up build-out and TI exposure from the deal's lease, accepted offer and filed records. */
export function buildoutOf(facts: BuildoutFacts): DealBuildout {
	const { lease, offer } = facts;
	const byClass = Map.groupBy(facts.files, (file) => classOf(file) ?? "none");
	const filesOf = (kind: FileClass) => byClass.get(kind) ?? [];
	const area = lease?.area ?? null;
	const allowance = allowanceOf(lease, `Lease version ${lease?.version}`, area);
	const offer_allowance = allowanceOf(
		offer,
		`Accepted round ${offer?.round}`,
		area,
	);
	const change_orders = filesOf("change_order").map((file) => ({
		file: fileOf(file),
		cents: changeOf(file),
	}));
	const bids = compareBids(
		filesOf("bid"),
		change_orders,
		allowance ?? offer_allowance,
		facts.parties.filter(({ role }) => role === "contractor"),
	);
	const comparison: Comparison = {
		allowance,
		offer_allowance,
		trades: responsibilities(
			lease?.other_terms ?? offer?.other_terms ?? null,
			Object.keys(bids[0]?.answers ?? {}),
		),
		bids,
		change_orders,
		proof: (
			["paid_invoices", "lien_waivers", "certificate_of_occupancy"] as const
		).map((need) => ({ need, files: filesOf(need).map(fileOf) })),
		...datesOf(facts, filesOf),
		estoppels: filesOf("estoppel").map(fileOf),
	};
	return {
		...comparison,
		flags: [
			...allowanceFlags(comparison),
			...bidFlags(comparison),
			...workFlags(comparison),
			...rentFlags(comparison),
		],
		drafts: draftsOf(facts, comparison),
	};
}

async function readBuildoutFacts(
	db: Transaction<DB>,
	deal: string,
): Promise<BuildoutFacts | undefined> {
	const email = (party: ReturnType<typeof sql.ref>) => sql`(select e.address
		from party_email e where e.party_id = ${party}
		order by e.is_primary desc, e.created_at desc, e.id desc limit 1)`;
	const {
		rows: [facts],
	} = await sql<BuildoutFacts>`
		select d.name as deal,
			(select jsonb_build_object('version', l.version, 'ti_per_sf', l.ti_per_sf::float8,
				'other_terms', l.other_terms, 'commencement_on', l.commencement_on::text,
				'rent_starts_on', l.rent_starts_on::text, 'rent_days_after_delivery', l.rent_days_after_delivery,
				'area', (select case when count(*) > 0 and count(*) = count(s.area_sf) then jsonb_build_object(
						'sf', sum(s.area_sf)::float8,
						'basis', case when count(distinct s.area_basis) = 1 then min(s.area_basis) end) end
					from lease_suite ls join suite s on s.id = ls.suite_id where ls.lease_version_id = l.id))
				from current_lease l where l.deal_id = d.id) as lease,
			(select jsonb_build_object('round', o.round, 'ti_per_sf', o.ti_per_sf::float8,
				'other_terms', o.other_terms, 'commencement_on', o.commencement_on::text,
				'commencement_days_after_delivery', o.commencement_days_after_delivery)
				from offer o where o.deal_id = d.id and o.status = 'accepted') as offer,
			(select coalesce(jsonb_agg(jsonb_build_object('role', dp.role, 'name', p.name,
				'email', ${email(sql.ref("p.id"))}) order by dp.role, p.name, p.id), '[]')
				from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role in ('contractor', 'landlord')) as parties,
			(select target_on::text from deal_plan_date where deal_id = d.id and todo = 'move_in') as move_in_on,
			(select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'pages', t.pages)
				order by f.created_at desc, f.id desc), '[]')
				from (select f.id, f.name, f.created_at, row_number() over (
						partition by substring(n.words from ${FILE_NAMES}) order by f.created_at desc, f.id desc) as nth
					from document f cross join lateral (select lower(regexp_replace(f.name, '[_.-]+', ' ', 'g')) as words) n
					where f.deal_id = d.id
						and not exists (select from document newer where newer.supersedes_id = f.id)
						and n.words ~ ${FILE_NAMES}) f
				left join lateral (select e.pages from document_extraction e
					where e.document_id = f.id and e.status = 'produced'
					order by e.extracted_at desc, e.id desc limit 1) t on true
				where f.nth <= ${FILES_PER_NAME}) as files
		from deal d where d.id = ${deal}::uuid
	`.execute(db);
	return facts;
}

export const dealBuildout = new Hono<DatabaseEnv>().get(
	"/buildout/:deal",
	async (c): Promise<Response> => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		return answerNextRead(c, "read-market-terms", async (db) => {
			const facts = await readBuildoutFacts(db, deal);
			return facts ? buildoutOf(facts) : new Refusal(404, "not_found");
		});
	},
);
