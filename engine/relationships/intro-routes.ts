import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { Partner } from "../../shared/directory.ts";
import {
	type Decision,
	type Evidence,
	type Exclusions,
	type Named,
	type PartySubject,
	partyRoles,
	recordId,
} from "../../shared/relationships-core.ts";
import {
	type IntroBody,
	type IntroBook,
	type IntroBookQuery,
	type IntroBookRow,
	introStates,
} from "../../shared/relationships-intro.ts";
import type { LeadRouteSummary } from "../../shared/relationships-record.ts";
import { Refusal } from "../answer.ts";
import { chicagoDay } from "../leads/follow-up-reads.ts";
import type { DB } from "../next-database.d.ts";
import {
	type Link,
	linkOf,
	linkRecipient,
	readMatchingTargets,
	readTarget,
} from "./intro-facts.ts";
import {
	bestWayIn,
	coordinatorOf,
	dayText,
	introDecision,
	introOptions,
	leadRoute,
	linkFact,
	partnerNames,
} from "./intro-options.ts";

const PAGE_SIZE = 50;
const noExclusions: Exclusions = { people: [], firms: [] };
const notFound = () => new Refusal(404, "not_found");

const cursorShape = z.tuple([
	z.int().nonnegative(),
	z.string(),
	recordId,
	z.enum(partyRoles),
]);
type Cursor = z.infer<typeof cursorShape>;

const cursorOf = ({ state, target, kind }: IntroBookRow): Cursor => [
	introStates.indexOf(state),
	target.name,
	target.id,
	kind,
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

export async function readIntroBook(
	db: Transaction<DB>,
	query: IntroBookQuery,
): Promise<IntroBook | Refusal> {
	const cursor = query.cursor ? readCursor(query.cursor) : undefined;
	if (query.cursor && !cursor) return new Refusal(400, "invalid_field_value");
	const { targets, ...facts } = await readMatchingTargets(db, query);
	const rows = targets
		.map((target): IntroBookRow => {
			const { id, name, kind, owner } = target;
			const options = introOptions(
				target,
				facts,
				noExclusions,
				coordinatorOf(target),
			);
			return {
				target: { id, name },
				kind,
				owner,
				...bestWayIn(target, options),
				firms: options.firms,
			};
		})
		.sort((a, b) => compare(cursorOf(a), cursorOf(b)));
	const remaining = cursor
		? rows.filter((row) => compare(cursorOf(row), cursor) > 0)
		: rows;
	const page = remaining.slice(0, PAGE_SIZE);
	const last = page.at(-1);
	return {
		view: "intro",
		mode: "targets",
		groups: introStates.flatMap((state) => {
			const count = rows.filter((row) => row.state === state).length;
			return count
				? [{ state, count, rows: page.filter((row) => row.state === state) }]
				: [];
		}),
		total: rows.length,
		next_cursor:
			last && remaining.length > PAGE_SIZE
				? JSON.stringify(cursorOf(last))
				: null,
	};
}

/** The target is known to hold the role it names. Who asks, answers or uses a name depends on the viewer. */
export async function readIntroDecision(
	db: Transaction<DB>,
	target: PartySubject,
	exclusions: Exclusions,
	viewer: Partner,
): Promise<Decision<IntroBody> | Refusal> {
	const { id, context } = target;
	if (context === "contact") return new Refusal(400, "context_mismatch");
	const found = await readTarget(db, { id, context });
	if (!found) return notFound();
	return introDecision(
		found.target,
		introOptions(found.target, found.facts, exclusions, viewer),
	);
}

/** The best way in to a lead, the same for either partner. */
export async function readLeadRoute(
	db: Transaction<DB>,
	id: string,
): Promise<LeadRouteSummary | null> {
	const found = await readTarget(db, { id, context: "lead" });
	if (!found) return null;
	const { target, facts } = found;
	return leadRoute(
		introOptions(target, facts, noExclusions, coordinatorOf(target)),
	);
}

type LinkRecord = {
	link: Link;
	party: Named;
	other: Named;
	saved_by: Partner | null;
	denied_on: string | null;
};

export async function readLinkEvidence(
	db: Transaction<DB>,
	linkId: string,
): Promise<Evidence | Refusal> {
	const {
		rows: [row],
	} = await sql<LinkRecord>`
		select ${linkOf} as link, jsonb_build_object('id', p.id, 'name', p.name) as party,
			jsonb_build_object('id', o.id, 'name', o.name) as other,
			case when saver.is_account_partner then saver.slug end as saved_by,
			(select ${chicagoDay(sql`max(a.answered_at)`)}::text from connector_ask a
				where a.response = 'doesnt_know' and a.answered_at >= l.created_at
					and ((a.connector_party_id, a.target_party_id) = (l.party_id, l.other_party_id)
						or (l.kind = 'knows' and (a.target_party_id, a.connector_party_id) = (l.party_id, l.other_party_id)))
			) as denied_on
		from party_link l join party p on p.id = l.party_id join party o on o.id = l.other_party_id
		${linkRecipient}
		left join app_user saver on saver.id = l.changed_by_user_id
		where l.id = ${linkId}
	`.execute(db);
	if (!row) return notFound();
	const { link, party, other, saved_by, denied_on } = row;
	const { text, ...fact } = linkFact(link, party.name, other.name);
	return {
		...fact,
		sentence: text,
		provenance: saved_by
			? `${partnerNames[saved_by]} saved this connection.`
			: "A recorded connection.",
		disagreement: denied_on
			? `On ${dayText(denied_on)} the answer was that they don’t know each other.`
			: link.ended_on
				? `This connection ended on ${dayText(link.ended_on)}.`
				: null,
		corrections: [],
	};
}
