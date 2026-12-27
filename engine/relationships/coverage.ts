import type { Transaction } from "kysely";
import { z } from "zod";
import {
	type Exclusions,
	type Named,
	recordId,
} from "../../shared/relationships-core.ts";
import type {
	CoverageBook,
	CoverageBookQuery,
	CoverageFirmRow,
	CoverageImpact,
	OriginReviewPage,
} from "../../shared/relationships-coverage.ts";
import type { ReviewQuery } from "../../shared/relationships-review.ts";
import type {
	Candidate,
	SeatRow,
	SeatState,
} from "../../shared/relationships-team.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidatesFrom,
	notExcluded,
	readCandidateFactsForSeats,
} from "./candidates.ts";
import { readNextUnanswered, readOrigins, readOriginTotals } from "./origin.ts";
import { readSeatRecords, type SeatKey } from "./team-seats.ts";

const PAGE_SIZE = 50;
const invalid = () => new Refusal(400, "invalid_field_value");

const needsProvider: ReadonlySet<SeatState> = new Set([
	"open",
	"wants_names",
	"names_offered",
]);

/** `names` are the seat's eligible people before anyone is left out. */
type CoveredSeat = { seat: SeatRow; names: Candidate[] };

async function readCoveredSeats(
	db: Transaction<DB>,
	{ kind, owner }: CoverageBookQuery,
): Promise<CoveredSeat[]> {
	const seats = (await readSeatRecords(db)).filter(
		({ seat }) =>
			needsProvider.has(seat.state) &&
			(!kind || seat.service === kind) &&
			(!owner || seat.owner === owner),
	);
	const keys = seats.map(({ seat }) => ({
		deal_id: seat.deal.id,
		service: seat.service,
	}));
	const keyOf = ({ deal_id, service }: SeatKey) => `${deal_id}:${service}`;
	const facts = Map.groupBy(await readCandidateFactsForSeats(db, keys), keyOf);
	return seats.map(({ seat }) => {
		const rows = facts.get(
			keyOf({ deal_id: seat.deal.id, service: seat.service }),
		);
		const { shown, rest } = candidatesFrom(rows ?? [], {
			people: [],
			firms: [],
		});
		return { seat, names: [...shown, ...rest] };
	});
}

/** Finds seats and firms before anyone is left out, so a seat an exclusion empties stays found. */
function search(covered: readonly CoveredSeat[], q = "") {
	const wanted = q.toLowerCase();
	const matches = ({ name }: Named) => name.toLowerCase().includes(wanted);
	const seats: CoveredSeat[] = [];
	const firms = new Map<string, Named>();
	for (const each of covered) {
		const { deal, client } = each.seat;
		const wholeSeat = matches(deal) || (client !== null && matches(client));
		const people = each.names.filter((person) => wholeSeat || matches(person));
		const found = [
			...people.flatMap((person) => person.firms),
			...each.names.flatMap((person) => person.firms).filter(matches),
		];
		if (wholeSeat || people.length || found.length) seats.push(each);
		for (const firm of found) firms.set(firm.id, firm);
	}
	return { seats, firms: [...firms.values()] };
}

/** What leaving this firm out does, given everyone else already left out. */
function firmRow(
	firm: Named,
	seats: readonly CoveredSeat[],
	{ people, firms }: Exclusions,
): CoverageFirmRow {
	const available = notExcluded({
		people,
		firms: firms.filter((id) => id.toLowerCase() !== firm.id),
	});
	const elsewhere = notExcluded({ people: [], firms: [firm.id] });
	const dependent = seats
		.map(({ seat: { deal }, names }) => ({
			deal,
			names: names.filter(available),
		}))
		.filter(({ names }) => !names.every(elsewhere));
	const lost = dependent.filter(({ names }) => !names.some(elsewhere));
	return {
		firm,
		seats_dependent: dependent.length,
		seats_lost_if_excluded: lost.length,
		deals_dependent: new Set(dependent.map(({ deal }) => deal.id)).size,
		deals_lost_if_excluded: new Set(lost.map(({ deal }) => deal.id)).size,
	};
}

function impactOf(
	seats: readonly CoveredSeat[],
	exclusions: Exclusions,
): CoverageImpact {
	const available = notExcluded(exclusions);
	const listed = (
		status: CoverageImpact["deals"][number]["status"],
		affected: CoveredSeat[],
	) =>
		affected.map(
			({
				seat: { deal, service, client, market, imported_place, due_on },
			}) => ({
				deal,
				service,
				client,
				market,
				...(imported_place && { imported_place }),
				due_on,
				status,
			}),
		);
	const empty = seats.filter(({ names }) => !names.length);
	const lost = seats.filter(
		({ names }) => names.length && !names.some(available),
	);
	return {
		lost: lost.length,
		already_empty: empty.length,
		deals: [...listed("lost", lost), ...listed("already_empty", empty)],
	};
}

const cursorShape = z.tuple([z.int(), z.int(), z.string(), recordId]);
type Cursor = z.infer<typeof cursorShape>;

/** The counts are negated so that every part sorts upward. */
const cursorOf = (row: CoverageFirmRow): Cursor => [
	-row.seats_lost_if_excluded,
	-row.seats_dependent,
	row.firm.name,
	row.firm.id,
];

function readCursor(given: string): Cursor | undefined {
	try {
		return cursorShape.safeParse(JSON.parse(given)).data;
	} catch (error) {
		if (error instanceof SyntaxError) return undefined;
		throw error;
	}
}

function compare(a: Cursor, b: Cursor) {
	const at = a.findIndex((value, i) => value !== b[i]);
	const [x, y] = [a[at], b[at]];
	return x === undefined || y === undefined ? 0 : x < y ? -1 : 1;
}

export async function readCoverageBook(
	db: Transaction<DB>,
	query: CoverageBookQuery,
): Promise<CoverageBook | Refusal> {
	const cursor = query.cursor ? readCursor(query.cursor) : undefined;
	if (query.cursor && !cursor) return invalid();
	const exclusions = {
		people: query.exclude_people ?? [],
		firms: query.exclude_firms ?? [],
	};
	const { seats, firms } = search(await readCoveredSeats(db, query), query.q);
	const rows = firms
		.map((firm) => firmRow(firm, seats, exclusions))
		.sort((a, b) => compare(cursorOf(a), cursorOf(b)));
	const remaining = cursor
		? rows.filter((row) => compare(cursorOf(row), cursor) > 0)
		: rows;
	const page = remaining.slice(0, PAGE_SIZE);
	const last = page.at(-1);
	return {
		view: "team",
		mode: "coverage",
		firms: page,
		impact: impactOf(seats, exclusions),
		total: rows.length,
		next_cursor:
			last && remaining.length > PAGE_SIZE
				? JSON.stringify(cursorOf(last))
				: null,
	};
}

/** The cursor is the deal just passed, which keeps its place after someone answers it. */
export async function readOriginReview(
	db: Transaction<DB>,
	query: ReviewQuery & { mode: "origins" },
): Promise<OriginReviewPage | Refusal> {
	const passed = query.cursor ? recordId.safeParse(query.cursor).data : null;
	if (passed === undefined) return invalid();
	const totals = await readOriginTotals(db);
	const [next, following] = await readNextUnanswered(db, passed);
	const [origin] = next ? await readOrigins(db, [next.id]) : [];
	return {
		mode: "origins",
		...totals,
		item: origin
			? {
					deal: origin.deal,
					client: origin.client,
					origin,
					facts: origin.suggestions.map(({ fact }) => fact),
				}
			: null,
		remaining: next?.remaining ?? 0,
		next_cursor: next && following?.ahead === next.ahead ? next.id : null,
	};
}
