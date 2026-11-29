import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { PARTNERS } from "../clients/read.ts";
import {
	nextBoardQuery,
	OPEN_BOARD_PHASES,
	readLocalBoardHeadlineRows,
} from "../deals/next-board.ts";
import { ENDED_PHASES } from "../deals/shared.ts";
import { sqlState } from "../failure.ts";
import { readHomeDealCounts } from "../monday-review/deals.ts";
import type { DB } from "../next-database.d.ts";
import { UUID } from "../uuid.ts";

export const openDealsScope = z.discriminatedUnion("surface", [
	z.strictObject({
		surface: z.literal("local_deals"),
		owner: z.enum(["all", ...PARTNERS]).default("all"),
		shortcut: z.enum(["all", "flagged", "no-next-step"]).default("all"),
	}),
	z.strictObject({ surface: z.literal("home") }),
	z.strictObject({
		surface: z.literal("national_accounts"),
		account_client_id: z
			.string()
			.regex(UUID)
			.toLowerCase()
			.nullable()
			.default(null),
	}),
]);

type Scope = z.infer<typeof openDealsScope>;
// The board also accepts a stored phase that already matches its display value.
const openPhases = new Set<string>([
	...OPEN_BOARD_PHASES,
	"On Deck",
	"Research",
	"Site selection",
	"Negotiation",
	"Legal",
	"Diligence",
	"Closing",
]);

async function countDeals(db: Transaction<DB>, scope: Scope, week: string) {
	if (scope.surface === "home") return readHomeDealCounts(db, week);
	if (scope.surface === "national_accounts") {
		return nextBoardQuery(db, {
			workspace: "national_account",
			account: scope.account_client_id,
		})
			.clearOrderBy()
			.clearSelect()
			.select([
				sql<number>`count(*) filter (where operating_state = 'active')::int`.as(
					"count",
				),
				sql<number>`count(*) filter (where operating_state = 'parked')::int`.as(
					"parked_count",
				),
			])
			.executeTakeFirstOrThrow();
	}
	const deals = await readLocalBoardHeadlineRows(db, scope.shortcut);
	let count = 0;
	let parked_count = 0;
	for (const deal of deals) {
		if (deal.phase && ENDED_PHASES.includes(deal.phase.toLowerCase())) continue;
		if (scope.owner !== "all" && scope.owner !== deal.owner) continue;
		if (deal.operating_state === "parked") parked_count++;
		else if (deal.phase && openPhases.has(deal.phase)) count++;
	}
	return { count, parked_count };
}

const metricDefinition = z.object({
	key: z.literal("open_deals"),
	revision: z.int().positive(),
	label: z.string(),
	definition: z.string(),
	effective_on: z.iso.date(),
	release: z.string(),
	read_key: z.literal("open_deals.v1"),
	grain_key: z.string(),
	scope_inputs: z.array(z.string()),
	time_inputs: z.array(z.string()),
	date_basis: z.string(),
	unit: z.literal("deals"),
	empty_result: z.literal(0),
	scope_definitions: z.object({
		local_deals: z.string(),
		home: z.string(),
		national_accounts: z.string(),
	}),
	sources: z
		.array(
			z.object({
				kind: z.enum(["schema", "read", "decision"]),
				reference: z.string(),
			}),
		)
		.min(1),
});

export async function readOpenDealsDefinition(db: Transaction<DB>) {
	// A missing view would otherwise abort the snapshot shared with the review.
	await sql`savepoint open_deals_definition`.execute(db);
	let definition: unknown;
	try {
		({
			rows: [definition],
		} = await sql<unknown>`
			select key, revision, label, definition, effective_on::text, release,
				read_key, grain_key, scope_inputs, time_inputs, date_basis,
				unit, empty_result, scope_definitions, sources
			from next_partner.ontology_metric_definition where key = 'open_deals'
		`.execute(db));
	} catch (error) {
		if (sqlState(error) !== "42P01") throw error;
		await sql`rollback to savepoint open_deals_definition`.execute(db);
	}
	await sql`release savepoint open_deals_definition`.execute(db);
	const result = metricDefinition.safeParse(definition);
	return result.success ? result.data : null;
}

type BusinessDay = { today: string; monday: string };

export async function readOpenDealsDay(
	db: Transaction<DB>,
): Promise<BusinessDay> {
	const {
		rows: [day],
	} = await sql<BusinessDay>`
		select today::text as today, date_trunc('week', today::timestamp)::date::text as monday
		from (select (now() at time zone 'America/Chicago')::date as today) d
	`.execute(db);
	if (!day) throw new Error("Business day unavailable");
	return day;
}

export async function readOpenDeals(
	db: Transaction<DB>,
	scope: Scope,
	day: BusinessDay,
) {
	const definition = await readOpenDealsDefinition(db);
	if (!definition) return null;
	const { surface, ...normalizedScope } = scope;
	return {
		key: "open_deals",
		revision: definition.revision,
		surface,
		scope: normalizedScope,
		business_day: day.today,
		...(await countDeals(db, scope, day.monday)),
		unit: definition.unit,
	};
}
