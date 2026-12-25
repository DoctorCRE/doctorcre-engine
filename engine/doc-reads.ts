import { type Expression, type NotNull, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import type { Workspace } from "../shared/deals.ts";
import { type DocMeetingSource, docMeetingHref } from "../shared/doc.ts";
import { partyMapHref } from "../shared/relationships-core-wire.ts";
import { isoMillis, Refusal } from "./answer.ts";
import type { Meeting } from "./calendar/meetings.ts";
import { readCalendarMeetings } from "./calendar/range.ts";
import { BusinessRefusal, readNextClient } from "./clients/read.ts";
import type { JsonObject } from "./database.d.ts";
import { readNextCalendarDates } from "./deals/calendar.ts";
import { leaseDecisions, readLeasesEnding } from "./deals/client-leases.ts";
import { documentClauseHref } from "./deals/document-comments.ts";
import { readNextBoard } from "./deals/next-board.ts";
import {
	nextDealDetailQuery,
	readNextDealDetail,
} from "./deals/next-detail.ts";
import { criticalDatesOf } from "./deals/plan-read.ts";
import { readBrokerageContext } from "./doc-knowledge-gates.ts";
import { docChoice } from "./doc-models.ts";
import { playbookChoiceField } from "./doc-playbook-choice.ts";
import type { RecordSkill } from "./doc-skill-results.ts";
import { containing, docText } from "./doc-text.ts";
import { checkInWording } from "./home-steps.ts";
import { nextInvoiceEntries } from "./invoices.ts";
import { hashedUuid } from "./lead-management/campaigns.ts";
import {
	briefOpportunity,
	readOutreachResearch,
} from "./lead-management/doc-tool.ts";
import { readNextLeadDetail } from "./leads/detail.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { readOldRecordNames } from "./old-record-names.ts";
import { selectDealPathState } from "./ontology/connections.ts";
import { centralWeek } from "./opportunities/timing.ts";
import {
	readOpportunityProfile,
	readOpportunityWeek,
} from "./opportunities/week.ts";
import { isArguments } from "./save-door.ts";
import {
	partySearchDealIds,
	readSearchRecords,
	searchableLead,
} from "./search/records.ts";
import { isUuid, UUID } from "./uuid.ts";

const recordKind = z.enum(["deal", "lead", "client"]);
type RecordKind = z.infer<typeof recordKind>;
type RecordSourceKind = RecordKind | "contact";
export const docRecordPick = z.strictObject({
	kind: recordKind,
	id: z
		.string()
		.refine(isUuid)
		.transform((id) => id.toLowerCase()),
});
export const comparisonContext = z
	.strictObject({
		kind: z.literal("comparison"),
		records: z.tuple([docRecordPick, docRecordPick]),
	})
	.refine(
		({ records: [first, second] }) =>
			first.kind === second.kind && first.id !== second.id,
	);
export type ComparisonPicks = z.infer<typeof comparisonContext>["records"];

const exactId = docRecordPick.shape.id;
export const catchUpContext = z.strictObject({
	kind: z.literal("deal"),
	id: exactId,
	skill: z.literal("catch_me_up"),
	...playbookChoiceField,
});
export const tourStopKind = z.enum([
	"status",
	"last_offer",
	"late_work",
	"look_closely",
]);
export const tourAskContext = z.strictObject({
	kind: z.literal("deal"),
	id: exactId,
	tour_turn_id: exactId,
	tour_stop: tourStopKind,
});
const tourStop = z.strictObject({
	kind: tourStopKind,
	text: z.string(),
	sources: z.array(
		z.strictObject({
			ref: z.strictObject({ kind: z.literal("deal"), id: exactId }),
			label: z.string(),
			href: z.string(),
		}),
	),
});
const savedTourStops = z.array(tourStop);
const opinionMetadata = {
	second_opinion_of: exactId,
	opinion_model: docChoice,
};
// Opinions can read the exact tour deal without generating or reusing saved stops.
export const boundTourAskContext = z.union([
	tourAskContext.extend({ tour_evidence: tourStop }),
	tourAskContext.extend(opinionMetadata),
	catchUpContext.extend(opinionMetadata),
]);

export async function readSavedDealTour(
	db: Transaction<DB>,
	deal: string,
	turn?: string,
) {
	const {
		rows: [saved],
	} = await sql<{
		turn_id: string;
		saved_at: string;
		stops: unknown;
		rewrite_suggested: boolean;
	}>`
		select t.id as turn_id, t.answer ->> 'tour_saved_at' as saved_at,
			t.answer -> 'stops' as stops,
			exists (select from activity_about a where a.deal_id = s.deal_id
				and a.created_at > (t.answer ->> 'tour_saved_at')::timestamptz) as rewrite_suggested
		from doc_skill_session s
		join doc_turn t on t.conversation_id = s.conversation_id and t.owner_user_id = s.owner_user_id
		where s.owner_user_id = ${ACTING_USER} and s.deal_id = ${deal} and s.skill = 'catch_me_up'
			and t.state = 'answered' and t.answer ? 'tour_saved_at'
			${turn ? sql`and t.id = ${turn}` : sql``}
		order by t.position desc limit 1
	`.execute(db);
	if (!saved) return null;
	return {
		...saved,
		stops: savedTourStops.parse(saved.stops).map((stop) => ({
			...stop,
			ask_about_this: {
				kind: "deal" as const,
				id: deal,
				tour_turn_id: saved.turn_id,
				tour_stop: stop.kind,
			},
		})),
	};
}

export async function readDealDiscrepancies(db: Transaction<DB>, id: string) {
	const notes = await db
		.selectFrom("activity_about as link")
		.innerJoin("activity as a", "a.id", "link.activity_id")
		.select(["a.id", "a.happened_at", "a.summary"])
		.where("link.deal_id", "=", id)
		.where("a.kind", "=", "note")
		.where("a.summary", "is not", null)
		.$narrowType<{ summary: NotNull }>()
		.orderBy("a.happened_at")
		.orderBy("a.id")
		.execute();
	const open: { note: (typeof notes)[number]; topic: string }[] = [];
	for (const note of notes) {
		const text = note.summary.trim().toLowerCase().replace(/\s+/g, " ");
		const discrepancy = /^discrepancy\s*:\s*(.+)$/.exec(text)?.[1];
		if (discrepancy) {
			open.push({ note, topic: discrepancy.replace(/\s+differs\b.*$/, "") });
			continue;
		}
		const named = /^settled\s*:\s*(.+)$/.exec(text)?.[1];
		const topic = named?.replace(/\s+confirmed\b.*$/, "");
		const bare = /^settled(?:\s*—|$)/.test(text);
		if (!bare && !topic) continue;
		const index = open.findLastIndex(
			(entry) =>
				entry.note.happened_at !== note.happened_at &&
				(bare || entry.topic === topic),
		);
		if (index !== -1) open.splice(index, 1);
	}
	return open.reverse().map(({ note }) => note);
}

export async function readCatchUpDeal(db: Transaction<DB>, id: string) {
	const deal = await db
		.selectFrom(nextDealDetailQuery(db, id).as("detail"))
		.select([
			"phase",
			"owner",
			"operating_state",
			"next_actions",
			"offers",
			"thread",
			"activities",
			"correspondence",
			"today",
		])
		.executeTakeFirst();
	if (!deal) return null;
	const {
		phase,
		owner,
		operating_state,
		next_actions,
		offers,
		thread,
		activities,
		correspondence,
		today,
	} = deal;
	const recentActivity = new Map(
		activities
			.slice(0, 5)
			.map(({ id, occurred_at, summary }) => [
				id,
				{ happened_at: occurred_at, summary },
			]),
	);
	for (const { activity_id, happened_at, subject } of correspondence
		.filter((entry) => entry.kind === "email")
		.slice(0, 5)) {
		if (recentActivity.get(activity_id)?.summary == null)
			recentActivity.set(activity_id, { happened_at, summary: subject });
	}
	return {
		phase,
		owner,
		operating_state,
		brokerage_context: await readBrokerageContext(db, id),
		last_offer: offers.at(-1) ?? null,
		late_work: next_actions.filter(
			({ status, due_on, hold_until }) =>
				status === "open" &&
				due_on !== null &&
				due_on < today &&
				(hold_until === null || hold_until <= today),
		),
		activity: [
			...thread.slice(0, 5).map(({ created_at, text }) => ({
				happened_at: created_at,
				summary: text,
			})),
			...recentActivity.values(),
		]
			.sort(
				(a, b) => +new Date(b.happened_at ?? 0) - +new Date(a.happened_at ?? 0),
			)
			.slice(0, 5),
	};
}

export type Source<Kind extends RecordSourceKind | "email" = RecordSourceKind> =
	{
		ref: { kind: Kind; id: string };
		label: string;
		href: string;
	};

export type DocMatch = Source & {
	city: string | null;
	deal_count?: number;
	phase?: string | null;
	owner?: string | null;
};

const recordLink = {
	deal: "/deals?deal=",
	lead: "/leads?lead=",
	client: "/clients?record=",
	contact: "/relationships?node=party:",
};

const shareVersion = z.number().int().positive().optional();
const shareRef = z.object({
	kind: z.string(),
	id: exactId,
	version: shareVersion,
});
const sharingContext = z.union([
	comparisonContext,
	z.strictObject({
		kind: z.enum(["deal", "lead", "client", "email"]),
		id: exactId,
	}),
	z.strictObject({
		kind: z.literal("deal"),
		id: exactId,
		workflow: z.literal("deal_follow_up"),
	}),
	z.strictObject({
		kind: z.literal("email"),
		id: exactId,
		workflow: z.literal("email_reply"),
	}),
]);
const privateEmailProposal = z.object({
	proposal: z.union([
		z.object({
			kind: z.enum(["new_email", "new_email_revision", "reply_draft"]),
		}),
		z.object({
			kind: z.literal("save_plan"),
			lines: z
				.array(z.unknown())
				.refine((lines) =>
					lines.some(
						(line) =>
							z.object({ kind: z.literal("requirement_email") }).safeParse(line)
								.success,
					),
				),
		}),
	]),
});
const recordSkillAnswer = z.union([
	z.object({ artifact: z.object({ kind: z.literal("website_preview") }) }),
	z.object({
		proposal: z.object({
			kind: z.enum(["website_publish", "loi_comparison", "presentation_edit"]),
		}),
	}),
]);
const shareAnswer = z.object({
	kind: z.enum(["answer", "clarification", "refusal"]),
	text: z.string(),
	sources: z.array(
		z.object({
			ref: shareRef.omit({ version: true }),
			label: z.string(),
			version: shareVersion,
		}),
	),
});

type ShareTurn = {
	has_question_files: boolean;
	id: string;
	created_at: string;
	question: string;
	answer: unknown;
	context: unknown;
	share_sources: unknown;
	continuity_sources_complete: boolean;
};

export function prepareDocShareTurn(turn: ShareTurn) {
	if (
		turn.has_question_files ||
		recordSkillAnswer.safeParse(turn.answer).success ||
		(isArguments(turn.answer) && turn.answer.ontology_observed !== undefined) ||
		privateEmailProposal.safeParse(turn.answer).success
	)
		return { evidence: null, view: null };
	const answer = shareAnswer.safeParse(turn.answer).data;
	const captured = z.array(shareRef).safeParse(turn.share_sources).data;
	const context = sharingContext.safeParse(turn.context).data;
	if (!answer || !captured || (turn.context !== null && !context))
		return { evidence: null, view: null };
	const selected = !context
		? []
		: "records" in context
			? context.records
			: [context];
	const sources = answer.sources.map(({ ref, label, version }) => {
		const kind = sharedRecordKind.safeParse(ref.kind).data;
		if (ref.kind === "knowledge" && version)
			return {
				ref,
				label,
				version,
				href: `/api/engine/knowledge/${ref.id}/${version}`,
			};
		return { ref, label, href: kind ? recordLink[kind] + ref.id : "" };
	});
	return {
		...(turn.continuity_sources_complete && {
			continuity_sources_complete: true,
		}),
		evidence: [
			...captured,
			...selected.map(({ kind, id }) => ({ kind, id })),
			...sources.map(({ ref, version }) =>
				version ? { ...ref, version } : ref,
			),
		],
		view: {
			id: turn.id,
			created_at: turn.created_at,
			question: turn.question,
			answer: { kind: answer.kind, text: answer.text, sources, proposal: null },
		},
	};
}

const sharedRecordKind = z.enum(["deal", "lead", "client", "contact"]);
const projectedShareTurn = z.object({
	continuity_sources_complete: z.literal(true).optional(),
	evidence: z.array(shareRef),
	view: z.object({
		id: exactId,
		created_at: z.string(),
		question: z.string(),
		answer: shareAnswer.extend({
			sources: z.array(
				shareAnswer.shape.sources.element.extend({ href: z.string() }),
			),
			proposal: z.null(),
		}),
	}),
});

export const projectedShare = z.object({
	turns: z.array(projectedShareTurn),
	withheld_turn_count: z.number().int().nonnegative(),
});

function recordSource(
	kind: RecordSourceKind,
	id: string,
	label: string,
	key = id,
): Source {
	return {
		ref: { kind, id },
		label,
		href: recordLink[kind] + encodeURIComponent(key),
	};
}

const match = (
	kind: RecordSourceKind,
	id: string,
	label: string,
	key = id,
	city: string | null = null,
) => ({
	...recordSource(kind, id, label, key),
	city,
});

export async function readDocDealBoard(
	db: Transaction<DB>,
	partner: string,
	workspace: Workspace = "all",
	portalOrigin?: string | null,
) {
	const board = await readNextBoard(
		db,
		{ partner, workspace, include: "all" },
		portalOrigin,
	);
	const groups = [
		["open", board.deals],
		["closed", board.closed_deals ?? []],
		["lost", board.lost_deals ?? []],
	] as const;
	return {
		items: groups.flatMap(([cohort, rows]) =>
			rows.map(({ id, name, owner, phase, operating_state, market }) => ({
				id,
				name,
				cohort,
				owner,
				phase,
				operating_state,
				market,
				citation: recordSource("deal", id, name),
			})),
		),
	};
}

type DateBounds = { from?: string | undefined; to?: string | undefined };

function withinDates(on: string | null, { from, to }: DateBounds) {
	return (
		on !== null &&
		(from === undefined || on >= from) &&
		(to === undefined || on <= to)
	);
}

export async function readDocCriticalDates(
	db: Transaction<DB>,
	viewer: string,
	range: DateBounds,
) {
	const calendar = await readNextCalendarDates(db, viewer);
	if (calendar instanceof Refusal) return { status: "unavailable", items: [] };
	return {
		items: calendar.critical_dates
			.filter(({ due_on }) => withinDates(due_on, range))
			.map((row) => ({
				...row,
				citation: recordSource("deal", row.deal_id, row.deal_name),
			})),
	};
}

const meetingDay = new Intl.DateTimeFormat("fr-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

const meetingTitle = (title: string) => title.replace(/\s+/g, " ");

export function docMeetingId({
	key,
	start,
	title,
}: Pick<Meeting, "key" | "start" | "title">) {
	return hashedUuid(
		key
			? ["meeting", key]
			: ["meeting", start, meetingTitle(title).toLowerCase()],
	);
}

export async function readDocCalendarMeetings(
	db: Transaction<DB>,
	viewer: string,
	range: { from: string; to: string },
) {
	const calendar = await readCalendarMeetings(
		db,
		viewer,
		range,
		new Date().toISOString(),
	);
	if (calendar instanceof Refusal) return { status: "unavailable", items: [] };
	type Item = Pick<
		(typeof calendar.meetings)[number]["items"][number],
		| "title"
		| "start"
		| "end"
		| "all_day"
		| "location"
		| "context_label"
		| "open_url"
	> & {
		owners: string[];
		citation: DocMeetingSource;
	};
	const meetings = new Map<string, Item>();
	const calendars = calendar.meetings.map(({ items, partner, ...status }) => {
		for (const meeting of items) {
			const id = docMeetingId(meeting);
			const known = meetings.get(id);
			if (known) {
				if (!known.owners.includes(partner)) known.owners.push(partner);
				continue;
			}
			const { start, end, all_day, location, context_label, open_url } =
				meeting;
			const title = meetingTitle(meeting.title);
			meetings.set(id, {
				title,
				start,
				end,
				all_day,
				location,
				context_label,
				open_url,
				owners: [partner],
				citation: {
					ref: { kind: "meeting", id },
					label: title,
					href: docMeetingHref(meetingDay.format(new Date(start))),
				},
			});
		}
		return { partner, ...status };
	});
	const items = [...meetings.values()].sort(
		(a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title),
	);
	return { calendars, items };
}

async function bookPartySources(db: Transaction<DB>, ids: string[]) {
	const { rows } = await sql<{
		id: string;
		name: string;
		kind: "client" | "lead";
	}>`
		select p.id, p.name, case when c.party_id is not null then 'client' else 'lead' end as kind
		from party p
		left join client c on c.party_id = p.id
		left join party_role r on r.party_id = p.id and ${searchableLead}
		where p.id = any(${ids}::uuid[]) and (c.party_id is not null or r.party_id is not null)
	`.execute(db);
	return new Map(
		rows.map(({ id, name, kind }) => [id, recordSource(kind, id, name)]),
	);
}

export async function readDocLeases(
	db: Transaction<DB>,
	list: "ending" | "decisions",
	range: DateBounds,
) {
	const asOf = new Date();
	const rows =
		list === "ending"
			? await readLeasesEnding(db, asOf)
			: await leaseDecisions(db, asOf).execute();
	const matching = rows.filter((row) =>
		withinDates(
			("notice_on" in row ? row.notice_on : null) ?? row.expiration_on,
			range,
		),
	);
	const sources = await bookPartySources(
		db,
		matching.map(({ tenant_party_id }) => tenant_party_id),
	);
	return {
		items: matching.flatMap((row) => {
			const renewal = row.renewed_by;
			const citation =
				sources.get(row.tenant_party_id) ??
				(renewal && recordSource("deal", renewal.deal_id, renewal.name));
			return citation ? [{ ...row, citation }] : [];
		}),
	};
}

export async function readDocOpportunityWeek(
	db: Transaction<DB>,
	viewer: string,
) {
	const at = new Date().toISOString();
	const { practices, follow_ups, replies, prepared, week_of, unavailable } =
		await readOpportunityWeek(db, viewer, centralWeek(at), at);
	const rows = [
		...practices.map((row) => ({
			row,
			section: "practices",
			party: row.id,
			href: row.href,
		})),
		...follow_ups.map((row) => ({
			row,
			section: "follow_ups",
			party: row.party_id,
			href: `/leads/${row.party_id}`,
		})),
		...replies.map((row) => ({
			row,
			section: "replies",
			party: row.href.slice("/leads/".length),
			href: row.href,
		})),
		...prepared.map((row) => ({
			row,
			section: "prepared",
			party: row.href.slice("/leads/".length),
			href: row.href,
		})),
	];
	const sources = await bookPartySources(
		db,
		rows.map(({ party }) => party),
	);
	return {
		week_of,
		unavailable,
		items: rows.flatMap(({ row, section, party, href }) => {
			const citation = sources.get(party);
			return citation
				? [
						{
							...row,
							section,
							citation: {
								...citation,
								href: citation.ref.kind === "client" ? citation.href : href,
							},
						},
					]
				: [];
		}),
	};
}

export async function readDocOpportunity(
	db: Transaction<DB>,
	viewer: string,
	pick: { kind: "lead" | "client"; id: string },
) {
	const citation = await readDocRecordPick(db, pick);
	if (!citation) return null;
	const at = new Date().toISOString();
	const profile = await readOpportunityProfile(
		db,
		viewer,
		pick.id,
		centralWeek(at),
		at,
	);
	return profile ? { brief: briefOpportunity(profile), citation } : null;
}

export async function readDocUnpaidInvoices(db: Transaction<DB>) {
	const rows = await nextInvoiceEntries(db)
		.where("p.received_on", "is", null)
		.where((eb) =>
			eb.or([
				eb("i.invoiced_on", "is not", null),
				eb.and([eb("p.id", "is", null), eb("d.invoiced_on", "is not", null)]),
			]),
		)
		.orderBy("d.name")
		.orderBy("i.invoiced_on")
		.orderBy("p.id")
		.orderBy("d.id")
		.execute();
	return {
		items: rows.map((row) => ({
			...row,
			citation: recordSource("deal", row.deal_id, row.name),
		})),
	};
}

const activePartyCompanies = (db: Transaction<DB>) =>
	db
		.selectFrom("party_company as pc")
		.where(sql<boolean>`(pc.started_on is null or pc.started_on <= current_date)
			and (pc.ended_on is null or pc.ended_on > current_date)`);

export function selectDocClientContacts(db: Transaction<DB>) {
	return activePartyCompanies(db)
		.innerJoin("client as c", "c.party_id", "pc.company_id")
		.select("pc.person_id as id");
}

export const primaryPartyContact = (party: Expression<string>) => [
	sql<string | null>`(select address from party_email where party_id = ${party}
		order by is_primary desc, address limit 1)`.as("email"),
	sql<string | null>`(select number from party_phone where party_id = ${party}
		order by is_primary desc, number limit 1)`.as("phone"),
];

const contactTitle = sql<
	string | null
>`case when count(distinct pc.title) = 1 then min(pc.title) end`.as("title");

const readCompanyContacts = (db: Transaction<DB>, company: string) =>
	activePartyCompanies(db)
		.innerJoin("party as p", "p.id", "pc.person_id")
		.where("pc.company_id", "=", company)
		.select((eb) => [
			"p.id",
			"p.name",
			contactTitle,
			...primaryPartyContact(eb.ref("p.id")),
		])
		.groupBy(["p.id", "p.name"])
		.orderBy("p.name")
		.orderBy("p.id")
		.execute();

function readClientContact(db: Transaction<DB>, id: string) {
	const affiliations = activePartyCompanies(db).where("pc.person_id", "=", id);
	return db
		.selectFrom("party as p")
		.select((eb) => [
			"p.name",
			affiliations.select(contactTitle).as("title"),
			...primaryPartyContact(eb.ref("p.id")),
			jsonArrayFrom(
				affiliations
					.innerJoin("party as company", "company.id", "pc.company_id")
					.select(["company.id", "company.name"])
					.distinct()
					.orderBy("company.name")
					.orderBy("company.id"),
			).as("companies"),
		])
		.where("p.id", "=", id)
		.where((eb) =>
			eb.exists(selectDocClientContacts(db).where("pc.person_id", "=", id)),
		)
		.executeTakeFirst();
}

export async function readDocRecordPick(
	db: Transaction<DB>,
	{ kind, id }: { kind: RecordKind; id: string },
): Promise<Source | null> {
	const queries = {
		deal: sql`select name, id::text as key from deal where id = ${id}`,
		client: sql`select p.name, p.id::text as key
			from party p join client c on c.party_id = p.id where p.id = ${id}`,
		lead: sql`select p.name, coalesce((
			select min(value) from outside_id where party_id = p.id and source = 'old_system_lead'
		), p.id::text) as key
		from party p join party_role r on r.party_id = p.id
		where p.id = ${id} and ${searchableLead}`,
	};
	const {
		rows: [record],
	} = await sql<{ name: string; key: string }>`${queries[kind]}`.execute(db);
	if (!record) return null;
	const { ref, label, href } = match(kind, id, record.name, record.key);
	return { ref, label, href };
}

export async function findDocRecords(
	db: Transaction<DB>,
	query: string,
	kind: RecordKind | "all",
	{ includeContacts = false } = {},
) {
	const { deals, parties } = await readSearchRecords(db, query);
	if (!deals || !parties) throw new Error("Doc search returned no result");
	const include = (candidate: RecordKind) =>
		kind === "all" || kind === candidate;
	const matches = include("deal")
		? deals.map(({ id, name }) => match("deal", id, name))
		: [];
	const contactCandidates = includeContacts
		? parties
				.filter(
					({ kind, lead_id, roles }) =>
						kind === "person" && !lead_id && !roles.includes("client"),
				)
				.map(({ id }) => id)
		: [];
	const contacts = new Set(
		contactCandidates.length
			? (
					await selectDocClientContacts(db)
						.where("pc.person_id", "in", contactCandidates)
						.execute()
				).map(({ id }) => id)
			: [],
	);
	for (const { id, name, city, lead_id, roles } of parties) {
		if (lead_id && include("lead"))
			matches.push(match("lead", id, name, lead_id, city));
		if (roles.includes("client") && include("client"))
			matches.push(match("client", id, name, id, city));
		if (contacts.has(id))
			matches.push({
				...match("contact", id, name, id, city),
				href: partyMapHref(id, roles.includes("vendor") ? "vendor" : "contact"),
			});
	}
	return matches.slice(0, 10);
}

export async function describeDocMatches(
	db: Transaction<DB>,
	choices: DocMatch[],
	clarifying = false,
	{ includePartyCounts = true } = {},
): Promise<DocMatch[]> {
	const deals = clarifying
		? choices.filter(({ ref }) => ref.kind === "deal").map(({ ref }) => ref.id)
		: [];
	const hints = deals.length
		? await sql<{ id: string; phase: string | null; owner: string | null }>`
			select d.id, coalesce(p.label, matches.phase) as phase, owner.name as owner
			from (${selectDealPathState(db).where("state.deal_id", "in", deals)}) matches
			join deal d on d.id = matches.deal_id
			left join phase p on p.slug = matches.phase
			left join party owner on owner.id = d.owner_user_id
		`.execute(db)
		: { rows: [] };
	const dealHints = new Map(hints.rows.map(({ id, ...hint }) => [id, hint]));
	const parties = includePartyCounts
		? choices.filter(({ ref }) => ref.kind !== "deal").map(({ ref }) => ref.id)
		: [];
	const { rows } = parties.length
		? await sql<{ id: string; deal_count: number }>`
		select id, (select count(distinct deal_id)::integer from (${partySearchDealIds(sql`matches.id`)}) deals) as deal_count
		from (select distinct unnest(${parties}::uuid[]) as id) matches
	`.execute(db)
		: { rows: [] };
	const counts = new Map(rows.map(({ id, deal_count }) => [id, deal_count]));
	return choices.map((choice) => {
		if (choice.ref.kind === "deal")
			return { ...choice, ...dealHints.get(choice.ref.id) };
		const count = counts.get(choice.ref.id);
		return count === undefined ? choice : { ...choice, deal_count: count };
	});
}

async function recordFacts(
	db: Transaction<DB>,
	source: Source,
	partner: string,
	skill?: RecordSkill["skill"],
	portalOrigin?: string | null,
) {
	const { kind, id } = source.ref;
	switch (kind) {
		case "deal": {
			const deal = await readNextDealDetail(db, id, undefined, portalOrigin);
			if ("error" in deal) return null;
			// The deal detail's owner is a sign-in name; Doc names people as leads and clients do.
			const { owner, market } = await db
				.selectFrom("deal")
				.innerJoin("party", "party.id", "deal.owner_user_id")
				.leftJoin("market", "market.id", "deal.market_id")
				.select(["party.name as owner", "market.name as market"])
				.where("deal.id", "=", id)
				.executeTakeFirstOrThrow();
			const { client_id, client_name, participants } = deal;
			const namedParticipants = participants
				.map(({ party_id, role, name, email, phone }) => ({
					id: party_id,
					role,
					name,
					email,
					phone,
				}))
				.sort(
					(a, b) =>
						a.role.localeCompare(b.role) ||
						a.name.localeCompare(b.name) ||
						a.id.localeCompare(b.id),
				);
			const dealContacts = namedParticipants
				.filter(({ role }) => role === "client_contact")
				.map(({ id, name, email, phone }) => ({
					id,
					name,
					email,
					phone,
					source: "deal" as const,
				}));
			const dealContactIds = new Set(dealContacts.map(({ id }) => id));
			const companyContacts =
				client_id === null ? [] : await readCompanyContacts(db, client_id);
			const critical_dates = await criticalDatesOf(db, sql.val(id))
				.leftJoin("lease_version as lv", "lv.id", "cd.lease_version_id")
				.leftJoin("document as source_doc", (join) =>
					join.on((eb) =>
						eb(
							"source_doc.id",
							"=",
							eb.fn.coalesce("lv.document_id", "cd.document_id"),
						),
					),
				)
				.select([
					"source_doc.id as document_id",
					"source_doc.name as document_name",
				])
				.execute();
			const workflow_steps = deal.checklist.phases.flatMap(({ items }) =>
				items.flatMap(({ settlement, evidence_ref }) => {
					if (!settlement) return [];
					return [
						{
							...settlement,
							...(settlement.todo_key === "executed_lease" &&
								settlement.state === "proved_on_day" && { evidence_ref }),
						},
					];
				}),
			);
			const requirements =
				skill === "client_website" || skill === "requirement_email"
					? await db
							.selectFrom("space_need as n")
							.leftJoin("market as m", "m.id", "n.market_id")
							.select([
								"n.name",
								"n.min_sf",
								"n.max_sf",
								"n.space_type",
								"n.max_rate_sf_yr",
								"n.must_haves",
								"m.name as market",
							])
							.where("n.deal_id", "=", id)
							.orderBy("n.created_at")
							.orderBy("n.id")
							.execute()
					: undefined;
			const documents =
				skill === "compare_lois" ||
				skill === "client_website" ||
				skill === "presentation"
					? await db
							.selectFrom("document as d")
							.select([
								"d.id as document_id",
								"d.name",
								"d.kind",
								"d.version",
								"d.sha256",
								"d.supersedes_id",
								sql<string | null>`(select e.id from document_extraction e
						where e.document_id = d.id and e.deal_id = d.deal_id and e.status = 'produced'
						order by e.extracted_at desc, e.id desc limit 1)`.as(
									"extraction_id",
								),
							])
							.where("d.deal_id", "=", id)
							.$if(skill === "compare_lois", (query) =>
								query.where("d.kind", "=", "loi"),
							)
							.orderBy("d.created_at", "desc")
							.orderBy("d.id")
							.execute()
					: undefined;
			return {
				owner,
				phase: deal.phase,
				outcome: deal.outcome,
				closed_on: deal.closed_on,
				invoiced_on: deal.invoiced_on,
				workflow_steps,
				critical_dates: critical_dates.map(
					({ document_id, document_name, ...date }) => ({
						...date,
						...(document_id && {
							document: { id: document_id, name: document_name },
						}),
					}),
				),
				brokerage_context: await readBrokerageContext(db, id),
				client:
					client_id !== null && client_name !== null
						? { id: client_id, name: client_name }
						: null,
				participants: namedParticipants,
				client_contacts: [
					...dealContacts,
					...companyContacts
						.filter(({ id }) => !dealContactIds.has(id))
						.map(({ id, name, email, phone }) => ({
							id,
							name,
							email,
							phone,
							source: "client_company" as const,
						})),
				],
				...(requirements && {
					requirements,
					market,
					market_agents: participants
						.filter(({ role }) => role === "market_agent")
						.map(({ party_id, name }) => ({ party_id, name })),
				}),
				...(documents && { documents }),
				...(skill === "client_website" && {
					properties: deal.properties,
					client_portal_url: deal.client_portal_url,
				}),
				listing_agents: participants
					.filter(({ role }) => role === "listing_agent")
					.map(({ party_id, name }) => ({ id: party_id, name })),
			};
		}
		case "lead": {
			const lead = await readNextLeadDetail(
				db,
				id,
				{ correspondence: null, stageHistory: null },
				{ exact: true },
			);
			if (lead.error) throw new Error("Doc lead read failed");
			if (!("detail" in lead) || lead.detail?.party_id !== id) return null;
			const contact = lead.detail.reachability.source_inputs;
			return {
				owner: lead.detail.owner_label ?? null,
				stage: lead.detail.stage_label ?? lead.detail.stage,
				email: lead.detail.email ?? null,
				phone: contact?.phone ?? contact?.cell ?? null,
				research: await readOutreachResearch(db, id),
				...(skill === "lead_outreach" && {
					contact: lead.detail.reachability,
					recent_contact: lead.detail.correspondence
						.slice(0, 5)
						.map(({ id, kind, occurred_at, summary, connected }) => ({
							id,
							kind,
							occurred_at,
							summary,
							connected,
						})),
				}),
			};
		}
		case "client": {
			try {
				const { record } = await readNextClient(db, partner, id, null, {
					observedAt: new Date(),
					correlationId: crypto.randomUUID(),
				});
				return {
					owner: record.owner_label,
					status: record.recorded_status,
					email: record.email ?? null,
					phone: record.phone ?? null,
					cell: record.cell ?? null,
					contacts: await readCompanyContacts(db, record.party_id),
				};
			} catch (error) {
				if (
					error instanceof BusinessRefusal &&
					error.body.error === "RECORD_NOT_FOUND"
				)
					return null;
				throw error;
			}
		}
		case "contact":
			return (await readClientContact(db, id)) ?? null;
	}
}

export async function readDocRecord(
	db: Transaction<DB>,
	source: Source,
	partner: string,
	skill?: RecordSkill["skill"],
	portalOrigin?: string | null,
) {
	const facts = await recordFacts(db, source, partner, skill, portalOrigin);
	if (!facts) return null;
	const { kind, id } = source.ref;
	const target = kind === "deal" ? "deal_id" : "party_id";
	const targetColumn = sql.ref(target);
	const {
		rows: [related],
	} = await sql<{ next_steps: { what: string }[]; activity: JsonObject[] }>`
		select
			(select coalesce(jsonb_agg(to_jsonb(step)), '[]') from (
				select s.what, s.due_on, owner.name as owner
				from next_step s left join party owner on owner.id = s.owner_party_id
				where s.${targetColumn} = ${id} and s.status = 'open'
				order by s.due_on, s.id
			) step) as next_steps,
			(select coalesce(jsonb_agg(to_jsonb(entry)), '[]') from (
				select a.kind, a.happened_at, a.summary
				from activity_about link join activity a on a.id = link.activity_id
				where link.${targetColumn} = ${id} and a.kind <> 'email' and a.summary is not null
				order by a.happened_at desc, a.id desc limit 5
			) entry) as activity
	`.execute(db);
	if (!related) throw new Error("Doc record read returned no row");
	const names = await readOldRecordNames(
		db,
		related.next_steps.map(({ what }) => what),
	);
	return {
		name: source.label,
		...facts,
		...related,
		next_steps: related.next_steps.map((step) => ({
			...step,
			what: checkInWording(step.what, names),
		})),
	};
}

export const documentSearchInput = z.strictObject({
	query: docText.optional(),
	deal_id: z
		.string()
		.regex(UUID)
		.transform((id) => id.toLowerCase())
		.optional(),
	kind: z.string().trim().min(1).max(64).optional(),
	limit: z.int().min(1).max(20).default(10),
});

const extracted = (status: string) =>
	sql`exists (select from document_extraction e where e.document_id = doc.id and e.status = ${status})`;
// A scan with no text layer must reach Doc as unread, never as an empty but successful read.
const textReview = sql<
	"readable" | "needs_ocr_or_transcription" | "unreadable" | null
>`case when ${extracted("produced")} then 'readable'
	when ${extracted("no_text")} then 'needs_ocr_or_transcription'
	when ${extracted("unavailable")} then 'unreadable' end`;

// Both partners share deal files; an unfiled attachment can be private mail, so it stays out.
export async function findDocDocuments(
	db: Transaction<DB>,
	{ query, deal_id, kind, limit }: z.infer<typeof documentSearchInput>,
) {
	const term = query && containing(query);
	const rows = await db
		.selectFrom("document as doc")
		.innerJoin("deal as d", "d.id", "doc.deal_id")
		.leftJoin("document_kind as k", "k.slug", "doc.kind")
		.where((eb) =>
			eb.and([
				eb.not(
					eb.exists(
						eb
							.selectFrom("document as newer")
							.whereRef("newer.supersedes_id", "=", "doc.id"),
					),
				),
				...(term
					? [
							eb.or([
								eb("doc.name", "ilike", term),
								eb("k.label", "ilike", term),
							]),
						]
					: []),
				...(deal_id ? [eb("doc.deal_id", "=", deal_id)] : []),
				...(kind
					? [
							eb.or([
								eb("doc.kind", "=", kind),
								eb(eb.fn("lower", ["k.label"]), "=", kind.toLowerCase()),
							]),
						]
					: []),
			]),
		)
		.select((eb) => [
			"doc.id",
			"doc.name",
			"doc.kind",
			"doc.content_type",
			sql<number | null>`doc.bytes::float8`.as("bytes"),
			eb.ref("doc.deal_id").$notNull().as("deal_id"),
			"d.name as deal_name",
			isoMillis(eb.ref("doc.created_at")).as("created_at"),
			eb
				.selectFrom("document_extraction as text")
				.select("text.id")
				.whereRef("text.document_id", "=", "doc.id")
				.where("text.status", "=", "produced")
				.orderBy("text.extracted_at", "desc")
				.orderBy("text.id", "desc")
				.limit(1)
				.as("extraction_id"),
			textReview.as("text_review"),
		])
		.orderBy("doc.created_at", "desc")
		.orderBy("doc.id", "desc")
		.limit(limit)
		.execute();
	return rows.map((row) => ({
		record: {
			ref: { kind: "document" as const, id: row.id },
			label: row.name,
			href: row.extraction_id
				? documentClauseHref(row.deal_id, row.id, row.extraction_id, 1)
				: `/deals?deal=${row.deal_id}`,
		},
		...row,
	}));
}
