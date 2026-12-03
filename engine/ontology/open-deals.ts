import { type Expression, sql, type Transaction } from "kysely";
import { z } from "zod";
import { attempt } from "../calendar/snapshot.ts";
import { PARTNERS } from "../clients/read.ts";
import {
	countsAsOpenDeal,
	isOpenBoardDeal,
	nextBoardQuery,
	readLocalBoardHeadlineRows,
	selectNextDeals,
} from "../deals/next-board.ts";
import { ENDED_PHASES } from "../deals/shared.ts";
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

export type OpenDealsScope = z.infer<typeof openDealsScope>;

const openDealsRevision = z.literal([1, 2]);
type OpenDealsRevision = z.infer<typeof openDealsRevision>;

export const selectReviewDeals = (db: Transaction<DB>) =>
	selectNextDeals(db)
		.where("c.party_id", "is not", null)
		.select("d.created_at as arrived_at");

export const reviewWeekEnd = (week: Expression<unknown>) =>
	sql`((${week}::date + 7)::timestamp at time zone 'America/Chicago')`;

function readHomeDealCounts(
	db: Transaction<DB>,
	week: string,
	revision: OpenDealsRevision,
) {
	const arrivedBeforeWeekEnd = sql<boolean>`arrived_at < ${reviewWeekEnd(sql.val(week))}`;
	const countsAsOpen =
		revision === 1
			? sql<boolean>`operating_state = 'active' and ${arrivedBeforeWeekEnd}`
			: countsAsOpenDeal;
	return db
		.selectFrom(selectReviewDeals(db).as("board"))
		.where(isOpenBoardDeal)
		.where("account_client_id", "is", null)
		.select([
			sql<number>`count(*) filter (where ${countsAsOpen})::int`.as("count"),
			sql<number>`count(*) filter (where operating_state = 'parked'
				and ${arrivedBeforeWeekEnd})::int`.as("parked_count"),
		])
		.executeTakeFirstOrThrow();
}

async function countBoardDeals(
	db: Transaction<DB>,
	scope: Exclude<OpenDealsScope, { surface: "home" }>,
) {
	if (scope.surface === "national_accounts") {
		return nextBoardQuery(db, {
			workspace: "national_account",
			account: scope.account_client_id,
		})
			.clearOrderBy()
			.clearSelect()
			.select([
				sql<number>`count(*) filter (where ${countsAsOpenDeal})::int`.as(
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
		else if (deal.open) count++;
	}
	return { count, parked_count };
}

const openDealsRead = "open_deals.v1";

const metricDefinition = z.object({
	key: z.literal("open_deals"),
	revision: openDealsRevision,
	label: z.string(),
	definition: z.string(),
	effective_on: z.iso.date(),
	release: z.string(),
	read_key: z.literal(openDealsRead),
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
	const {
		rows: [definition],
	} = await sql<unknown>`
		select key, revision, label, definition, effective_on::text, release,
			read_key, grain_key, scope_inputs, time_inputs, date_basis,
			unit, empty_result, scope_definitions, sources
		from next_partner.ontology_metric_definition where key = 'open_deals'
	`.execute(db);
	const result = metricDefinition.safeParse(definition);
	return result.success ? result.data : null;
}

export async function readOpenDealsDay(db: Transaction<DB>) {
	const {
		rows: [day],
	} = await sql<{ today: string; monday: string }>`
		select today::text as today, date_trunc('week', today::timestamp)::date::text as monday
		from (select (now() at time zone 'America/Chicago')::date as today) d
	`.execute(db);
	if (!day) throw new Error("Business day unavailable");
	return day;
}

export async function readOpenDeals(
	db: Transaction<DB>,
	scope: OpenDealsScope,
	definition: Pick<z.infer<typeof metricDefinition>, "revision" | "unit">,
	day: Awaited<ReturnType<typeof readOpenDealsDay>>,
	boardCounts?: { count: number; parked_count: number },
) {
	const { surface, ...normalizedScope } = scope;
	const counts =
		scope.surface === "home"
			? await readHomeDealCounts(db, day.monday, definition.revision)
			: (boardCounts ?? (await countBoardDeals(db, scope)));
	return {
		key: "open_deals",
		revision: definition.revision,
		surface,
		scope: normalizedScope,
		business_day: day.today,
		...counts,
		unit: definition.unit,
	};
}

export async function readLocalOpenDeals(
	db: Transaction<DB>,
	boardCounts?: { count: number; parked_count: number },
) {
	return (
		(await attempt(db, async () => {
			const definition = await readOpenDealsDefinition(db);
			return (
				definition &&
				readOpenDeals(
					db,
					{ surface: "local_deals", owner: "all", shortcut: "all" },
					definition,
					await readOpenDealsDay(db),
					boardCounts,
				)
			);
		})) ?? { status: "unavailable" as const }
	);
}

export async function canReadOpenDealsScope(
	db: Transaction<DB>,
	scope: OpenDealsScope,
) {
	if (scope.surface !== "national_accounts" || scope.account_client_id === null)
		return true;
	return Boolean(
		await db
			.selectFrom("national_account as account")
			.innerJoin("party", "party.id", "account.party_id")
			.select("account.party_id")
			.where("account.party_id", "=", scope.account_client_id)
			.executeTakeFirst(),
	);
}
