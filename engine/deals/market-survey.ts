import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import { type CsvField, csvRecords } from "../../shared/csv.ts";
import type { MarketSurvey, SurveyOption } from "../../shared/market-survey.ts";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isStoredText, isUuid } from "../request-shape.ts";

const day = z.iso.date().refine((value) => !value.startsWith("0000-"));
const surveyRequest = z.strictObject({
	subject_property_id: z
		.custom<string>(isUuid)
		.transform((id) => id.toLowerCase()),
	as_of: day,
	preferred_by: day.optional(),
	file: z
		.strictObject({ name: z.custom<string>(isStoredText), csv: z.string() })
		.optional(),
});
type SurveyRequest = z.infer<typeof surveyRequest>;

function inventory(db: Transaction<DB>, deal: string, date: string) {
	return db
		.selectFrom("deal_property as dp")
		.innerJoin("property as p", "p.id", "dp.property_id")
		.where("dp.deal_id", "=", deal)
		.select(["p.id", "p.address", "p.building_type", "p.county_fips"])
		.select((eb) => [
			jsonArrayFrom(
				eb
					.selectFrom("suite")
					.select(["id", "label", "area_sf"])
					.whereRef("property_id", "=", "p.id")
					.orderBy("label")
					.orderBy("id"),
			).as("suites"),
			jsonArrayFrom(
				eb
					.selectFrom("building_ownership as b")
					.innerJoin("party", "party.id", "b.party_id")
					.select(["b.party_id", "party.name", "b.source"])
					.whereRef("b.property_id", "=", "p.id")
					.where("b.kind", "in", ["listing_agent", "landlord_rep"])
					.where((q) =>
						q.or([
							q("b.started_on", "is", null),
							q("b.started_on", "<=", date),
						]),
					)
					.where((q) =>
						q.or([q("b.ended_on", "is", null), q("b.ended_on", ">=", date)]),
					)
					.orderBy("b.id"),
			).as("brokers"),
		])
		.orderBy("p.address")
		.orderBy("p.id")
		.execute();
}
type Building = Awaited<ReturnType<typeof inventory>>[number];

function needs(db: Transaction<DB>, deal: string) {
	return db
		.selectFrom("space_need as n")
		.where("n.deal_id", "=", deal)
		.select([
			"n.id",
			"n.name",
			"n.min_sf",
			"n.max_sf",
			"n.max_rate_sf_yr",
			"n.must_haves",
			"n.space_type",
			"n.market_id",
		])
		.select((eb) =>
			jsonArrayFrom(
				eb
					.selectFrom("market_county")
					.select("county_fips")
					.whereRef("market_id", "=", "n.market_id"),
			).as("counties"),
		)
		.orderBy("n.name")
		.orderBy("n.id")
		.execute();
}
type Need = Awaited<ReturnType<typeof needs>>[number];

const key = (text: string) => text.toLowerCase().trim().replace(/\s+/g, " ");
const addressKey = (address: string) => key(address.replace(/[.,]/g, ""));
const suiteKey = (label: string) =>
	key(label).replace(/^(?:suite\s+|ste\.?\s+|#\s*)/, "");

function dateOf(value: string | null) {
	const us = value?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	const iso = us
		? `${us[3]}-${us[1]?.padStart(2, "0")}-${us[2]?.padStart(2, "0")}`
		: value;
	return isCalendarDate(iso) ? iso : null;
}

function amount(value: string | null) {
	if (!value || !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
		return null;
	const number = Number(value.replaceAll(",", ""));
	return Number.isFinite(number) ? number : null;
}

function annualRate(field: CsvField, size: number | null) {
	const rate = amount(field("rate")?.replace(/^\$/, "") ?? null);
	if (rate === null) return null;
	switch (key(field("rate_basis") ?? "")) {
		case "sf/year":
			return rate;
		case "sf/month":
			return rate * 12;
		case "month":
			return size ? (rate * 12) / size : null;
		default:
			return null;
	}
}

function listings({ file, as_of }: SurveyRequest) {
	const rows = [];
	if (file) {
		for (const field of csvRecords(file.csv, [["address"], ["suite"]])) {
			const address = field("address");
			const suite = field("suite");
			if (!address || !suite) throw new Error("invalid_csv");
			const checked = dateOf(field("checked_on"));
			if (checked && checked > as_of) continue;
			rows.push({ address, suite, field, checked });
		}
	}
	return rows;
}
type Listing = ReturnType<typeof listings>[number];

function facts(
	building: Building | undefined,
	suite: Building["suites"][number] | undefined,
	listing: Listing | undefined,
	conflict: boolean,
	source: string | null,
) {
	const field = conflict ? undefined : listing?.field;
	const size = field?.("size", "area_sf");
	const area = size
		? amount(size.replace(/\s*sf$/i, ""))
		: Number(suite?.area_sf);
	const area_sf = area && area > 0 ? area : null;
	const available = field?.("available", "available_on") ?? null;
	const use = field?.("use_restriction")?.toLowerCase();
	const checked_on = listing?.checked ?? null;
	return {
		property_id: building?.id ?? null,
		address: building?.address ?? listing?.address ?? "",
		suite_id: suite?.id ?? null,
		suite: suite?.label ?? listing?.suite ?? null,
		area_sf,
		rate_sf_yr: field ? annualRate(field, area_sf) : null,
		available_on:
			available?.toLowerCase() === "now" ? checked_on : dateOf(available),
		use_restriction:
			use === "allowed" || use === "prohibited" ? use : "unknown",
		source: listing ? source : null,
		checked_on,
		brokers: building?.brokers ?? [],
	} satisfies Omit<
		SurveyOption,
		"need_id" | "need" | "failed" | "unresolved" | "preference"
	>;
}

function gradeBuilding(building: Building | undefined, need: Need | undefined) {
	const failed: string[] = [];
	const unresolved: string[] = [];
	if (!building) unresolved.push("Building");
	if (!need) unresolved.push("Space requirements");
	if (need?.must_haves) unresolved.push(need.must_haves);
	if (need?.space_type && building) {
		if (!building.building_type) unresolved.push("Space type");
		else if (key(building.building_type) !== key(need.space_type))
			failed.push("Space type");
	}
	if (need?.market_id && building) {
		if (!building.county_fips) unresolved.push("Market");
		else if (
			!need.counties.some((row) => row.county_fips === building.county_fips)
		)
			failed.push("Market");
	}
	return { failed, unresolved };
}

function datePreference(available: string | null, preferred?: string) {
	if (!preferred) return null;
	if (!available) return "unknown";
	return available <= preferred ? "met" : "missed";
}

function grade(
	space: ReturnType<typeof facts>,
	building: Building | undefined,
	need: Need | undefined,
	request: SurveyRequest,
): SurveyOption {
	const { failed, unresolved } = gradeBuilding(building, need);
	const { area_sf, rate_sf_yr, available_on, checked_on, use_restriction } =
		space;
	if (!space.suite) unresolved.push("Suite");
	if (!area_sf) unresolved.push("Size");
	else if (
		area_sf < Number(need?.min_sf ?? 0) ||
		area_sf > Number(need?.max_sf ?? Infinity)
	)
		failed.push("Size");
	if (rate_sf_yr === null) unresolved.push("Rate");
	else if (rate_sf_yr > Number(need?.max_rate_sf_yr ?? Infinity))
		failed.push("Rate");
	if (use_restriction === "unknown") unresolved.push("Use restriction");
	if (use_restriction === "prohibited") failed.push("Use restriction");
	if (!available_on || !checked_on) unresolved.push("Availability");
	else if (Date.parse(request.as_of) - Date.parse(checked_on) > 30 * 86_400_000)
		unresolved.push("Stale availability");
	return {
		...space,
		need_id: need?.id ?? null,
		need: need?.name ?? null,
		failed,
		unresolved,
		preference: datePreference(available_on, request.preferred_by),
	};
}

type Match = {
	building?: Building;
	suite?: Building["suites"][number];
	quotes: Listing[];
};

function* matchSuites(building: Building, rows: Listing[]): Generator<Match> {
	const bySuite = Map.groupBy(rows, (row) => suiteKey(row.suite));
	const suites = Map.groupBy(
		building.suites,
		(suite) => suite.label && suiteKey(suite.label),
	);
	for (const [label, matches] of suites) {
		const unique = label && matches.length === 1;
		const quotes = unique ? (bySuite.get(label) ?? []) : [];
		if (unique) bySuite.delete(label);
		for (const suite of matches) yield { building, suite, quotes };
	}
	for (const [label, quotes] of bySuite) {
		yield suites.has(label) ? { quotes } : { building, quotes };
	}
	if (!building.suites.length && !rows.length) yield { building, quotes: [] };
}

function* matchBuildings(
	buildings: Building[],
	rows: Listing[],
	subject: Building,
): Generator<Match> {
	const byAddress = Map.groupBy(buildings, (b) => addressKey(b.address));
	const byBuilding = Map.groupBy(rows, (row) => addressKey(row.address));
	const excluded = addressKey(subject.address);
	byBuilding.delete(excluded);
	byAddress.delete(excluded);
	for (const [address, matches] of byAddress) {
		const supplied =
			matches.length === 1 ? (byBuilding.get(address) ?? []) : [];
		for (const building of matches) yield* matchSuites(building, supplied);
		if (matches.length === 1) byBuilding.delete(address);
	}
	for (const unmatched of byBuilding.values()) {
		for (const quotes of Map.groupBy(unmatched, (row) =>
			suiteKey(row.suite),
		).values())
			yield { quotes };
	}
}

function project(
	request: SurveyRequest,
	buildings: Building[],
	requirements: Need[],
	rows: Listing[],
) {
	const subject = buildings.find((b) => b.id === request.subject_property_id);
	if (!subject) return new Refusal(404, "not_found");
	const result: MarketSurvey = {
		as_of: request.as_of,
		shortlist: [],
		verification_queue: [],
		rejected: [],
	};
	for (const { building, suite, quotes } of matchBuildings(
		buildings,
		rows,
		subject,
	)) {
		const [listing, next] = quotes;
		const conflict = !!next && listing?.checked === next.checked;
		const space = facts(
			building,
			suite,
			listing,
			conflict,
			request.file?.name ?? null,
		);
		for (const need of requirements.length ? requirements : [undefined]) {
			const option = grade(space, building, need, request);
			if (conflict) option.unresolved.unshift("Conflicting listings");
			if (option.failed.length) result.rejected.push(option);
			else if (option.unresolved.length) result.verification_queue.push(option);
			else result.shortlist.push(option);
		}
	}
	return result;
}

export const marketSurvey = new Hono<DatabaseEnv>().post(
	"/deals/:deal/market-survey",
	bodyLimit({ maxSize: 2 * 1024 * 1024 }),
	async (c): Promise<Response> => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		const input = surveyRequest.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!input.success)
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", {
					fields: input.error.issues.map((issue) => issue.path.join(".")),
				}),
			);
		let rows: Listing[];
		try {
			rows = listings(input.data).sort((a, b) =>
				(b.checked ?? "").localeCompare(a.checked ?? ""),
			);
		} catch (error) {
			if (!(error instanceof Error && error.message === "invalid_csv"))
				throw error;
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["file"] }),
			);
		}
		return answerNextRead(c, "read-market-survey", async (db) =>
			project(
				input.data,
				await inventory(db, deal, input.data.as_of),
				await needs(db, deal),
				rows,
			),
		);
	},
);
