import { sql, type Transaction } from "kysely";
import { matchingDealGuidance, scopeRank } from "../doc-knowledge.ts";
import {
	accessibleRevisionSources,
	dealKnowledgeTraits,
	dealMarketObservations,
	type Observation,
	type SourcedRevision,
	sourcedRevisionFields,
} from "../knowledge/market.ts";
import type { DB } from "../next-database.d.ts";
import { selectNextDeals } from "./next-board.ts";

type ClientFitFilters = {
	vertical: string | null;
	city: string | null;
	state: string | null;
};
type Evidence = { deal_id: string; closed_on: string; deal_name: string };

const PROFILE_LIMIT = 1000;

export async function readClientFit(
	db: Transaction<DB>,
	filters: ClientFitFilters,
) {
	const profiles = await profilesOf(db, filters).execute();
	// The old system refused rather than cut the list short.
	if (profiles.length > PROFILE_LIMIT)
		return { error: "too_many_profiles" } as const;
	return {
		schema_version: "ideal-client-profile.v1",
		coverage: "recorded_closed_won_only",
		profiles: profiles.map((profile) => ({
			...profile,
			// The preceding App requires a nonempty hypothesis during rollout.
			hypothesis: "Completed wins",
		})),
	};
}

// Census ANSI state codes mapped to the USPS abbreviations used by the state filter.
const stateCodes = `{
	"01":"AL", "02":"AK", "04":"AZ", "05":"AR", "06":"CA", "08":"CO", "09":"CT",
	"10":"DE", "11":"DC", "12":"FL", "13":"GA", "15":"HI", "16":"ID", "17":"IL",
	"18":"IN", "19":"IA", "20":"KS", "21":"KY", "22":"LA", "23":"ME", "24":"MD",
	"25":"MA", "26":"MI", "27":"MN", "28":"MS", "29":"MO", "30":"MT", "31":"NE",
	"32":"NV", "33":"NH", "34":"NJ", "35":"NM", "36":"NY", "37":"NC", "38":"ND",
	"39":"OH", "40":"OK", "41":"OR", "42":"PA", "44":"RI", "45":"SC", "46":"SD",
	"47":"TN", "48":"TX", "49":"UT", "50":"VT", "51":"VA", "53":"WA", "54":"WV",
	"55":"WI", "56":"WY", "60":"AS", "66":"GU", "69":"MP", "72":"PR", "78":"VI"
}`;

// A copied win often carries its date only on the invoice or the move into closed.
const closedOn = sql<string>`coalesce(d.closed_on, d.invoiced_on, d.phase_entered_on)::date`;

const wins = (db: Transaction<DB>) =>
	db
		.selectFrom(selectNextDeals(db).as("d"))
		.leftJoin("client_vertical as cv", "cv.party_id", "d.client_id")
		.leftJoin("lease", "lease.deal_id", "d.id")
		.leftJoin("property as premises", "premises.id", "lease.property_id")
		.select([
			"d.id",
			"d.name",
			"d.client_id",
			"d.type as deal_type",
			sql<string>`${closedOn}::text`.as("closed_on"),
			"d.market as city",
			sql<
				string | null
			>`${stateCodes}::jsonb ->> coalesce(left(premises.county_fips, 2),
				(select min(left(mc.county_fips, 2)) from market_county mc where mc.market_id = d.market_id
					having count(distinct left(mc.county_fips, 2)) = 1))`.as("state"),
			sql<
				string | null
			>`coalesce(cv.vertical, (select string_agg(nullif(s.label, ''), ', ' order by s.label)
				from party_specialty ps join specialty s on s.slug = ps.specialty
				where ps.person_id = d.client_id))`.as("vertical"),
		])
		.where("d.client_id", "is not", null)
		.where("d.phase", "=", "closed")
		.where("d.outcome", "=", "won")
		.where(
			closedOn,
			"<=",
			sql<string>`(now() at time zone 'America/Chicago')::date`,
		);

const profilesOf = (
	db: Transaction<DB>,
	{ vertical, city, state }: ClientFitFilters,
) =>
	db
		.with("wins", () => wins(db))
		.selectFrom("wins")
		.select((eb) => [
			"vertical",
			"deal_type",
			"city",
			"state",
			eb.cast<number>(eb.fn.countAll(), "integer").as("won_deals"),
			eb
				.cast<number>(eb.fn.count("client_id").distinct(), "integer")
				.as("clients"),
			sql<
				Evidence[]
			>`jsonb_agg(jsonb_build_object('deal_id', id, 'closed_on', closed_on, 'deal_name', name) order by closed_on, id)`.as(
				"evidence",
			),
		])
		.$if(vertical !== null, (q) => q.where("vertical", "=", vertical))
		.$if(city !== null, (q) => q.where("city", "=", city))
		.$if(state !== null, (q) => q.where("state", "=", state))
		.groupBy(["vertical", "deal_type", "city", "state"])
		.orderBy("won_deals", "desc")
		.orderBy("vertical")
		.orderBy("deal_type")
		.orderBy("city")
		.orderBy("state")
		.limit(PROFILE_LIMIT + 1);

const rooms = [
	{
		unit: "operatory",
		field: "operatories",
		one: "operatory",
		many: "operatories",
	},
	{
		unit: "exam_room",
		field: "exam_rooms",
		one: "exam room",
		many: "exam rooms",
	},
] as const;
type Room = (typeof rooms)[number];
type CountUnit = Room["unit"];
const roomCountedBy = ({ unit }: { unit: string | null }) =>
	rooms.find((room) => unit === `square_feet_per_${room.unit}`);

export type FeasibilityBenchmark = SourcedRevision & { territory: string };
type SpaceNeed = { name: string; min_sf: number | null; max_sf: number | null };
export type FeasibilityInputs = {
	practice_type: string | null;
	practice_stage: string | null;
	territory: string | null;
	counts: Partial<Record<CountUnit, number>>;
	budget_usd: number | null;
	target_opening_on: string | null;
	space_needs: SpaceNeed[];
	benchmarks: FeasibilityBenchmark[];
	population: FeasibilityBenchmark | null;
	practices: FeasibilityBenchmark | null;
	unreadable: string[];
};
type Basis = Pick<
	FeasibilityBenchmark,
	| "item_id"
	| "version"
	| "title"
	| "territory"
	| "effective_on"
	| "last_checked_on"
	| "observed_on"
> & { due_on: string };
// A figure carries numbers only when every input is current and in matching units.
type FigureBase = {
	measure:
		| "practice_area"
		| "people_per_practice"
		| "build_out_cost"
		| "equipment_cost";
	label: string;
	formula: string;
	unit: string;
	territory: string;
	basis: Basis[];
};
type Figure = FigureBase &
	(
		| { status: "ranged"; low: number; high: number; unknowns: [] }
		| { status: "stale" | "unit_mismatch" | "unknown"; unknowns: string[] }
	);

const basisOf = (b: FeasibilityBenchmark): Basis => ({
	item_id: b.item_id,
	version: b.version,
	title: b.title,
	territory: b.territory,
	effective_on: b.effective_on,
	last_checked_on: b.last_checked_on,
	observed_on: b.observed_on,
	due_on: b.freshness.due_on,
});
const staleNote = (b: FeasibilityBenchmark) =>
	`${b.title} was due for review on ${b.freshness.due_on}. Recheck it before quoting a number.`;
const plain = (amount: string) => String(Number(amount));

function areaFigure(
	b: FeasibilityBenchmark,
	counts: FeasibilityInputs["counts"],
): Figure {
	const range = `${plain(b.amount ?? "")}${b.upper_amount ? `–${plain(b.upper_amount)}` : ""}`;
	const room = roomCountedBy(b);
	const base: Omit<FigureBase, "formula"> = {
		measure: "practice_area",
		label: b.title,
		unit: "square_feet",
		territory: b.territory,
		basis: [basisOf(b)],
	};
	if (!room)
		return {
			...base,
			formula: `count × ${range} ${b.unit}`,
			status: "unit_mismatch",
			unknowns: [
				`${b.title} is measured in ${b.unit}, not square feet per counted room.`,
			],
		};
	const count = counts[room.unit];
	const formula = `${count ?? "?"} ${room.many} × ${range} square feet per ${room.one}`;
	if (b.freshness.stale)
		return { ...base, formula, status: "stale", unknowns: [staleNote(b)] };
	if (count === undefined) {
		const recorded = rooms.flatMap((other) =>
			counts[other.unit] === undefined
				? []
				: [`${counts[other.unit]} ${other.many}`],
		);
		return recorded.length
			? {
					...base,
					formula,
					status: "unit_mismatch",
					unknowns: [
						`${b.title} counts ${room.many}, but the practice recorded ${recorded.join(" and ")}.`,
					],
				}
			: {
					...base,
					formula,
					status: "unknown",
					unknowns: [`${capitalized(room.one)} count is not recorded.`],
				};
	}
	const perRoomLow = Number(b.amount);
	const perRoomHigh = Number(b.upper_amount ?? b.amount);
	return {
		...base,
		formula,
		status: "ranged",
		low: count * perRoomLow,
		high: count * perRoomHigh,
		unknowns: [],
	};
}

const capitalized = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

function peoplePerPractice(inputs: FeasibilityInputs): Figure {
	const { population, practices } = inputs;
	const kind = inputs.practice_type ?? "practice";
	const base: FigureBase = {
		measure: "people_per_practice",
		label: `People per ${kind} practice location`,
		unit: "people_per_practice_location",
		territory:
			population?.territory ?? inputs.territory ?? "No market recorded",
		basis: [population, practices].flatMap((b) => (b ? [basisOf(b)] : [])),
		formula: `${population?.amount ?? "?"} people ÷ ${practices?.amount ?? "?"} ${kind} practice locations`,
	};
	if (!population || !practices)
		return {
			...base,
			status: "unknown",
			unknowns: [
				...(population
					? []
					: ["No approved population count for this market."]),
				...(practices
					? []
					: [`No approved ${kind} practice count for this market.`]),
			],
		};
	if (population.unit !== "people" || practices.unit !== "practice_locations")
		return {
			...base,
			status: "unit_mismatch",
			unknowns: [
				`Population is in ${population.unit} and practices in ${practices.unit}.`,
			],
		};
	const stale = [population, practices].filter((b) => b.freshness.stale);
	if (stale.length)
		return { ...base, status: "stale", unknowns: stale.map(staleNote) };
	const people = Number(population.amount);
	const locations = Number(practices.amount);
	if (locations === 0)
		return {
			...base,
			status: "unknown",
			unknowns: [`No ${kind} practice locations are counted in this market.`],
		};
	const ratio = Math.round(people / locations);
	return { ...base, status: "ranged", low: ratio, high: ratio, unknowns: [] };
}

function unbenchmarked(
	measure: "build_out_cost" | "equipment_cost",
	territory: string,
	room: Room | undefined,
): Figure {
	const [label, formula] =
		measure === "build_out_cost"
			? ["Build-out cost", "square feet × build-out cost per square foot"]
			: [
					"Equipment cost",
					`${room?.many ?? "rooms"} × equipment cost per ${room?.one ?? "room"}`,
				];
	return {
		measure,
		label,
		formula,
		unit: "usd",
		territory,
		basis: [],
		status: "unknown",
		unknowns: [`No approved ${label.toLowerCase()} benchmark.`],
	};
}

function outsideRange(needs: SpaceNeed[], figure: Figure) {
	if (figure.status !== "ranged") return [];
	return needs
		.filter(
			({ min_sf, max_sf }) =>
				(max_sf !== null && max_sf < figure.low) ||
				(min_sf !== null && min_sf > figure.high),
		)
		.map(
			(need) =>
				`Recorded space need ${need.name} (${need.min_sf ?? "?"}–${need.max_sf ?? "?"} square feet) falls outside ${figure.label} (${figure.low}–${figure.high}). Confirm the requirements.`,
		);
}

export function feasibilityBrief(inputs: FeasibilityInputs) {
	const territory = inputs.territory ?? "No market recorded";
	const areas = inputs.benchmarks.map((b) => areaFigure(b, inputs.counts));
	const needed = rooms.filter((room) =>
		inputs.benchmarks.some((b) => roomCountedBy(b) === room),
	);
	const figures = [
		...areas,
		peoplePerPractice(inputs),
		unbenchmarked("build_out_cost", territory, needed[0]),
		unbenchmarked("equipment_cost", territory, needed[0]),
	];
	const missingCounts = needed.length
		? needed.flatMap((room) =>
				inputs.counts[room.unit] === undefined ? [room.many] : [],
			)
		: Object.keys(inputs.counts).length
			? []
			: ["operatories or exam rooms"];
	return {
		schema_version: "practice-feasibility.v1",
		practice: {
			practice_type: inputs.practice_type,
			practice_stage: inputs.practice_stage,
		},
		territory,
		inputs: {
			counts: inputs.counts,
			budget_usd: inputs.budget_usd,
			target_opening_on: inputs.target_opening_on,
			space_needs: inputs.space_needs,
		},
		figures,
		questions: [
			...(inputs.practice_type ? [] : ["What kind of practice is this?"]),
			...(inputs.practice_stage ? [] : ["What stage is the practice in?"]),
			...(inputs.territory ? [] : ["Which market will the practice open in?"]),
			...missingCounts.map(
				(count) => `How many ${count} will the practice need?`,
			),
			...(inputs.budget_usd === null ? ["What is the opening budget?"] : []),
			...(inputs.target_opening_on === null
				? ["When does the practice want to open?"]
				: []),
		],
		research: [
			...(inputs.benchmarks.length
				? []
				: [
						`No approved space-per-room benchmark applies to ${inputs.practice_type ?? "this practice"}.`,
					]),
			...figures.flatMap((figure) =>
				figure.status === "stale" || figure.status === "unit_mismatch"
					? figure.unknowns
					: [],
			),
			...areas.flatMap((figure) => outsideRange(inputs.space_needs, figure)),
			...inputs.unreadable.map(
				(field) => `The recorded ${field} is not a usable value.`,
			),
		],
	};
}

type Fact = { field: string; value: unknown };
type DealFeasibility = {
	practice_type: string | null;
	practice_stage: string | null;
	market_id: string | null;
	facts: Fact[];
	space_needs: SpaceNeed[];
	benchmarks: FeasibilityBenchmark[];
};

const factFields = [
	...rooms.map(({ field }) => field),
	"opening_budget_usd",
	"target_opening_on",
];

const benchmarksFor = sql`
	select to_jsonb(b) - 'scope_rank' from (
		select ${sourcedRevisionFields}, scope.rank as scope_rank,
			coalesce(scope.territory, 'All markets') as territory
		from knowledge_item i
		cross join lateral live_knowledge_revision(i.id) r
		cross join lateral (${accessibleRevisionSources}) source
		left join lateral (
			select ${scopeRank} as rank, m.name || coalesce(' · ' || s.market_city, '') as territory
			from knowledge_scope s left join market m on m.id = s.market_id
			where (s.item_id, s.version) = (r.item_id, r.version) and ${matchingDealGuidance}
			order by rank desc limit 1
		) scope on true
		where i.kind = 'rule_of_thumb' and (scope.rank is not null or not exists (
			select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)))
	) b order by b.scope_rank desc nulls last, b.title, b.item_id`;

const positiveWhole = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const positiveAmount = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value > 0;
const calendarDay = (value: unknown): value is string =>
	typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

function practiceFacts(facts: Fact[]) {
	const unreadable: string[] = [];
	const read = <T>(field: string, valid: (value: unknown) => value is T) => {
		const fact = facts.find((f) => f.field === field);
		if (!fact) return null;
		if (valid(fact.value)) return fact.value;
		unreadable.push(field);
		return null;
	};
	const counts: Partial<Record<CountUnit, number>> = {};
	for (const room of rooms) {
		const count = read(room.field, positiveWhole);
		if (count !== null) counts[room.unit] = count;
	}
	return {
		counts,
		budget_usd: read("opening_budget_usd", positiveAmount),
		target_opening_on: read("target_opening_on", calendarDay),
		unreadable,
	};
}

function marketCounts(
	market: NonNullable<Awaited<ReturnType<typeof dealMarketObservations>>>,
	practice_type: string | null,
) {
	const { location, observations } = market;
	const named = (o: Observation): FeasibilityBenchmark => ({
		...o,
		territory: [location.market.name, o.market_city]
			.filter(Boolean)
			.join(" · "),
	});
	const at = (city: string | null) => {
		const current = observations.filter(
			(o) => !o.historical && o.market_city === city,
		);
		const population = current.find((o) => o.measure === "population");
		const practices = current.find(
			(o) =>
				o.measure === "practice_count" && o.practice_type === practice_type,
		);
		return {
			population: population ? named(population) : null,
			practices: practices ? named(practices) : null,
		};
	};
	const town = location.town ? at(location.town.city) : null;
	return town?.population && town.practices ? town : at(null);
}

export async function readPracticeFeasibility(
	db: Transaction<DB>,
	deal_id: string,
) {
	const {
		rows: [deal],
	} = await sql<DealFeasibility>`
		select traits.practice_type, traits.practice_stage, d.market_id,
			array(select jsonb_build_object('field', f.field, 'value', f.value) from (
				select distinct on (f.field) f.field, f.value
				from client_research r join client_research_fact f on f.research_id = r.id
				where r.party_id = traits.client_party_id and r.kind = 'practice_profile' and r.found
					and r.role = 'client'
					and (r.expires_on is null or r.expires_on > knowledge_business_day())
					and f.field = any(${factFields}::text[])
				order by f.field, r.observed_at desc, r.id
			) f) as facts,
			array(select jsonb_build_object('name', n.name, 'min_sf', n.min_sf, 'max_sf', n.max_sf)
				from space_need n where n.deal_id = d.id order by n.name, n.id) as space_needs,
			array(${benchmarksFor}) as benchmarks
		from (${dealKnowledgeTraits(sql.val(deal_id))}) traits
		join deal d on d.id = traits.deal_id
		order by traits.client_party_id nulls last limit 1
	`.execute(db);
	if (!deal) return null;
	const market = deal.market_id
		? await dealMarketObservations(db, deal.market_id, deal_id)
		: null;
	return feasibilityBrief({
		practice_type: deal.practice_type,
		practice_stage: deal.practice_stage,
		territory: market
			? [market.location.market.name, market.location.town?.city]
					.filter(Boolean)
					.join(" · ")
			: null,
		space_needs: deal.space_needs,
		benchmarks: deal.benchmarks,
		...practiceFacts(deal.facts),
		...(market
			? marketCounts(market, deal.practice_type)
			: { population: null, practices: null }),
	});
}
