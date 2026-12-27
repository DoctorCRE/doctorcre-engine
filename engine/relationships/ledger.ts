import type { Transaction } from "kysely";
import { z } from "zod";
import {
	type Action,
	type Decision,
	day,
	type PartySubject,
	recordId,
} from "../../shared/relationships-core.ts";
import type {
	RefBody,
	RefBook,
	RefBookQuery,
	SourceCounts,
	SourceRow,
} from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import { focusDay } from "../calendar/scheduling.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { readCallBrief } from "./brief.ts";
import { contactFact, readLastContact } from "./contact-evidence.ts";
import { dayText } from "./intro-options.ts";
import {
	readContactDays,
	readCredit,
	readMatchingSources,
	readOfferEvents,
	readSource,
	type Source,
	sourceKinds,
} from "./ledger-facts.ts";
import { type StripEvent, stripOf } from "./ledger-strip.ts";
import { lineageOf, type Referral } from "./lineage.ts";

const PAGE_SIZE = 50;

type Credit = Awaited<ReturnType<typeof readCredit>>;
type RankedSource = Source & {
	counts: SourceCounts;
	last_referral_on: string | null;
};

const contactSentence = (off_system: boolean, on: string | null | undefined) =>
	off_system
		? "In touch in person"
		: on
			? `Last contact ${dayText(on)}`
			: "No contact on record";

function countsOf(
	{ id, offered, chosen }: Source,
	given: readonly Referral[],
	{ toConfirm }: Credit,
): SourceCounts {
	return {
		offered,
		chosen,
		referred: given.length,
		to_confirm: toConfirm.get(id) ?? 0,
	};
}

const cursorShape = z.tuple([
	z.int().nonnegative(),
	day.nullable(),
	z.string(),
	recordId,
]);
type Cursor = z.infer<typeof cursorShape>;

const cursorOf = (source: RankedSource): Cursor => [
	sourceKinds.indexOf(source.kind),
	source.last_referral_on,
	source.name,
	source.id,
];

function readCursor(given: string): Cursor | undefined {
	try {
		return cursorShape.safeParse(JSON.parse(given)).data;
	} catch (error) {
		if (error instanceof SyntaxError) return undefined;
		throw error;
	}
}

/** By role, then the latest referral first and undated last. */
const compare = (a: Cursor, b: Cursor) =>
	a[0] - b[0] ||
	(b[1] ?? "").localeCompare(a[1] ?? "") ||
	a[2].localeCompare(b[2]) ||
	a[3].localeCompare(b[3]);

export async function readRefBook(
	db: Transaction<DB>,
	query: RefBookQuery,
): Promise<RefBook | Refusal> {
	const cursor = query.cursor ? readCursor(query.cursor) : undefined;
	if (query.cursor && !cursor) return new Refusal(400, "invalid_field_value");
	const credit = await readCredit(db);
	const given = Map.groupBy(credit.referrals, ({ source }) => source.id);
	const matching = await readMatchingSources(db, query, [
		...given.keys(),
		...credit.toConfirm.keys(),
	]);
	const sources = matching
		.map((source): RankedSource => {
			const referrals = given.get(source.id) ?? [];
			return {
				...source,
				counts: countsOf(source, referrals, credit),
				last_referral_on: referrals.at(-1)?.on ?? null,
			};
		})
		.sort((a, b) => compare(cursorOf(a), cursorOf(b)));
	const remaining = cursor
		? sources.filter((source) => compare(cursorOf(source), cursor) > 0)
		: sources;
	const page = remaining.slice(0, PAGE_SIZE);
	const contacts = await readContactDays(
		db,
		page.map(({ id }) => id),
	);
	const rows = page.map((source): SourceRow => {
		const { id, name, kind, owner, level, off_system, counts } = source;
		const contact = contacts.find(({ party_id }) => party_id === id);
		return {
			party: { id, name },
			kind,
			owner,
			level,
			off_system,
			counts,
			last_referral_on: source.last_referral_on,
			last_contact_on: contact?.on ?? null,
			sentence: contactSentence(off_system, contact?.on),
		};
	});
	const last = page.at(-1);
	return {
		view: "ref",
		mode: "sources",
		groups: sourceKinds.flatMap((kind) => {
			const count = sources.filter((source) => source.kind === kind).length;
			return count
				? [{ kind, count, rows: rows.filter((row) => row.kind === kind) }]
				: [];
		}),
		total: sources.length,
		next_cursor:
			last && remaining.length > PAGE_SIZE
				? JSON.stringify(cursorOf(last))
				: null,
	};
}

const deals = (count: number) => `${count} ${count === 1 ? "deal" : "deals"}`;

function actionsFor({ kind, off_system }: Source): Action[] {
	const outcome: Action = {
		command: "outcome",
		label: "Record what they said",
		blocked: null,
	};
	return kind === "vendor"
		? [
				outcome,
				{
					command: "off-system",
					label: off_system ? "Back on the system" : "Mark off the system",
					blocked: null,
				},
			]
		: [outcome];
}

/** The source is known to hold the role it names. Both partners read the same answer. */
export async function readRefDecision(
	db: Transaction<DB>,
	subject: PartySubject,
	readCall = readCallBrief,
): Promise<Decision<RefBody> | Refusal> {
	const call = await readCall(db, subject);
	if (call instanceof Refusal) return call;
	const source = await readSource(db, subject.id, subject.context);
	if (!source) return new Refusal(404, "not_found");
	const { id, name, firms, owner, level, off_system } = source;
	const credit = await readCredit(db);
	const given = credit.referrals.filter(
		(referral) => referral.source.id === id,
	);
	const counts = countsOf(source, given, credit);
	const contact = await readLastContact(db, id);
	const events = [
		...given.map(({ on }): StripEvent => ({ kind: "referral", on, count: 1 })),
		...(await readContactDays(db, [id])).map(
			({ on, count }): StripEvent => ({ kind: "contact", on, count }),
		),
		...(await readOfferEvents(db, id)),
		...call.outcomes.map(
			({ kind, happened_on }): StripEvent => ({
				kind: kind === "thanked" ? "thanks" : "reply",
				on: happened_on,
				count: 1,
			}),
		),
	];
	return {
		view: "ref",
		subject,
		headline: counts.referred
			? `${name} referred ${deals(counts.referred)}`
			: `No referral on record from ${name}`,
		reason: [
			counts.to_confirm ? `${deals(counts.to_confirm)} to confirm.` : "",
			`${contactSentence(off_system, contact?.on)}.`,
		]
			.filter(Boolean)
			.join(" "),
		limit: null,
		facts: contact && !off_system ? [contactFact(contact)] : [],
		actions: actionsFor(source),
		body: {
			source: { id, name, firms, owner, level, off_system, counts },
			strip: stripOf(focusDay(Date.now()), events),
			lineage: lineageOf({ id, name }, credit.referrals),
			contact,
			...call,
		},
		version: sortedHash({
			outcome: call.outcome_version,
			off_system: call.off_system_version,
		}),
	};
}
