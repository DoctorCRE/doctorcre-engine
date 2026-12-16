import {
	type RawBuilder,
	type Selectable,
	sql,
	type Transaction,
} from "kysely";
import type {
	DocumentExtraction,
	DocumentText,
	DocumentTextRequest,
} from "../../shared/documents.ts";
import {
	EVIDENCE_LIMIT,
	type LeadBoardEntry,
	type LeadCorrespondenceCursor,
	type LeadDetail,
	type LeadDetailFields,
	type LeadFinding,
	type LeadWorkspace,
	type NextLeadCorrespondence,
	type NextLeadDetail,
	type NextLeadWorkspace,
} from "../../shared/leads.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { readFiledSendOutcomes } from "../home-email-thread.ts";
import type { DB as NextDB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import {
	nameOldRecords,
	readOldRecordNames,
	recordLinks,
} from "../old-record-names.ts";
import { asText, inJsonbOrder, type Reader } from "../reader.ts";
import { searchableLead } from "../search/records.ts";
import { UUID } from "../uuid.ts";
import {
	type NextLeadBoardRow,
	nextLeadBoardRows,
	nextLeadWorkspace,
	readLeadBoard,
} from "./board.ts";
import { isVisibleLeadNote } from "./note-noise.ts";

export type HistoryCursors = {
	correspondence: LeadCorrespondenceCursor | null;
	stageHistory: string | null;
};

const INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const BIGINT_MAX = 9223372036854775807n;
const NEXT_STEP: Record<
	LeadBoardEntry["reachability"]["research_state"],
	string
> = {
	needs_review: "Check discrepancies against original sources before work.",
	verified: "Verify cited sources and practice decision before drafting.",
	needs_research: "Log website, registry and filing findings, including none.",
};

function correspondenceCursor(text: string) {
	let cursor: unknown;
	try {
		cursor = JSON.parse(text);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return undefined;
	}
	if (
		typeof cursor !== "object" ||
		cursor === null ||
		Array.isArray(cursor) ||
		Object.keys(cursor).length !== 2 ||
		!("id" in cursor && "occurred_at" in cursor)
	)
		return undefined;
	const { id, occurred_at } = cursor;
	return typeof id === "string" &&
		UUID.test(id) &&
		typeof occurred_at === "string" &&
		INSTANT.test(occurred_at) &&
		isCalendarDate(occurred_at.slice(0, 10)) &&
		Number.isFinite(Date.parse(occurred_at))
		? { occurred_at, id }
		: undefined;
}

const isStageCursor = (text: string) =>
	/^[0-9]{1,19}$/.test(text) && BigInt(text) <= BIGINT_MAX;

// The correspondence cursor is the JSON of the last page's `next_cursor`.
// A cursor is refused when malformed, or sent without a lead to open.
export function historyCursors(
	params: URLSearchParams,
): HistoryCursors | undefined {
	const correspondence = params.get("correspondence_cursor");
	const stageHistory = params.get("stage_history_cursor");
	if (correspondence === null && stageHistory === null)
		return { correspondence: null, stageHistory: null };
	if (!params.get("lead_id") || params.get("workspace") !== "leads")
		return undefined;
	const parsed =
		correspondence === null ? null : correspondenceCursor(correspondence);
	return parsed === undefined ||
		(stageHistory !== null && !isStageCursor(stageHistory))
		? undefined
		: { correspondence: parsed, stageHistory };
}

type OpenedLead = {
	id: string;
	fields: LeadDetailFields;
	doc_jobs_installed: boolean;
};

// Each page fetches one row past 100 to tell whether an older page exists.
// The old detail also re-sent `est_lease_event` and `segment` from `lead`,
// the same values the board row already carries.
const detailFields = (
	sources: {
		lead: RawBuilder<unknown>;
		correspondence: RawBuilder<unknown>;
		stages: RawBuilder<unknown>;
		sourceEmail: RawBuilder<unknown>;
		docJobsInstalled: RawBuilder<boolean>;
	},
	{ correspondence, stageHistory }: HistoryCursors,
	stageOrder: "mutation_order" | "occurred_at" = "mutation_order",
) => {
	const byTime = stageOrder === "occurred_at";
	const stageDescending = byTime
		? sql`occurred_at desc, mutation_order desc`
		: sql`mutation_order desc`;
	const stageAscending = byTime
		? sql`e.occurred_at, e.mutation_order`
		: sql`e.mutation_order`;
	const beforeStageCursor = byTime
		? sql`(occurred_at, mutation_order) < (select occurred_at, mutation_order
			from stage_history where mutation_order = ${stageHistory}::bigint)`
		: sql`mutation_order < ${stageHistory}::bigint`;
	return sql<OpenedLead>`with opened_lead as materialized (${sources.lead}),
	correspondence as materialized (
		${sources.correspondence}
	), correspondence_tail as materialized (
		select * from correspondence where ${correspondence?.occurred_at ?? null}::timestamptz is null
			or (occurred_at, id) < (${correspondence?.occurred_at ?? null}::timestamptz, ${correspondence?.id ?? null}::uuid)
		order by occurred_at desc, id desc limit 101
	), correspondence_page as materialized (
		select * from correspondence_tail order by occurred_at desc, id desc limit 100
	), stage_history as materialized (
		${sources.stages}
	), stage_tail as materialized (
		select * from stage_history where ${stageHistory}::bigint is null or ${beforeStageCursor}
		order by ${stageDescending} limit 101
	), stage_page as materialized (
		select * from stage_tail order by ${stageDescending} limit 100
	) select l.id, jsonb_build_object('phone', l.phone, 'email', l.email, 'notes', l.notes,
		'correspondence_coverage', 'captured_entries_only', 'history_limit', 100,
		'source_email', (select to_jsonb(a) - 'lead_id' from correspondence a
			where a.id = (${sources.sourceEmail})),
		'correspondence', coalesce((select jsonb_agg(to_jsonb(a) - 'lead_id' order by a.occurred_at desc, a.id desc)
			from correspondence_page a), '[]'),
		'stage_history', coalesce((select jsonb_agg(to_jsonb(e) - 'lead_id'
				|| jsonb_build_object('mutation_order', e.mutation_order::text)
				order by ${stageDescending}) from stage_page e), '[]'),
		'correspondence_page', jsonb_build_object('total', (select count(*) from correspondence),
			'has_more', (select count(*) > 100 from correspondence_tail),
			'next_cursor', case when (select count(*) > 100 from correspondence_tail) then
				(select jsonb_build_object('occurred_at', a.occurred_at, 'id', a.id)
				from correspondence_page a order by a.occurred_at, a.id limit 1) end),
		'stage_history_page', jsonb_build_object('total', (select count(*) from stage_history),
			'has_more', (select count(*) > 100 from stage_tail),
			'next_cursor', case when (select count(*) > 100 from stage_tail) then
				(select e.mutation_order::text from stage_page e order by ${stageAscending} limit 1) end)
	) as fields, ${sources.docJobsInstalled} as doc_jobs_installed
	from opened_lead l`;
};

const legacyDetail = (leadId: string) => ({
	sourceEmail: sql`select null::uuid`,
	docJobsInstalled: sql<boolean>`false`,
	lead: sql`select l.id, p.phone, p.email,
		case when ${isVisibleLeadNote(sql.ref("l.notes"))} then l.notes end as notes
		from lead l join party p on p.id = l.party_id where l.id = ${leadId}::uuid`,
	correspondence: sql`select * from v_lead_workspace_correspondence where lead_id = ${leadId}::uuid`,
	stages: sql`select * from v_lead_workspace_stage_history where lead_id = ${leadId}::uuid`,
});

const nextDetail = {
	sourceEmail: sql`select activity_id from lead_email_attention where party_id = l.id`,
	docJobsInstalled: sql<boolean>`to_regclass('next.doc_child_job') is not null`,
	lead: sql`select (b.contact->>'party_id')::uuid as id, b.contact->>'phone' as phone,
		b.contact->>'email' as email, null::text as notes`,
	correspondence: sql`select a.id, a.kind, a.happened_at as occurred_at, a.reached as connected,
		coalesce(es.text, a.summary, e.subject) as summary, e.body as detail, a.changed_by_job as source
	from opened_lead l join activity_about link on link.party_id = l.id
	join activity a on a.id = link.activity_id
	left join email e on e.activity_id = a.id
	left join email_current_summary es on es.activity_id = a.id
	where a.kind in ('email', 'call', 'meeting')`,
	stages: sql`with moves as (
		select m.id::text as event_id, c.id as mutation_order, m.changed_at as occurred_at,
			m.from_stage as prior_stage, m.to_stage as stage, m.reason
		from opened_lead l join lead_stage_move m on m.party_id = l.id
		join change c on c.table_name = 'lead_stage_move' and c.record = jsonb_build_object('id', m.id)
			and c.action = 'insert'
	), history as (
		select c.id::text as event_id, c.id as mutation_order, c.changed_at as occurred_at,
			c.old_value->>'stage' as prior_stage, c.new_value->>'stage' as stage,
			c.new_value->>'reason' as reason
		from opened_lead l join change c on c.table_name = 'party_role'
			and c.record = jsonb_build_object('party_id', l.id, 'role', 'lead')
		where c.new_value->>'stage' is not null and (c.action = 'update' or c.new_value ? 'reason')
	), entries as (
		select * from moves union all
		select h.* from history h where not exists (select from moves m
			where m.occurred_at = h.occurred_at and m.prior_stage = h.prior_stage and m.stage = h.stage)
	)
	select event_id, mutation_order, occurred_at, reason,
		case when prior_stage = 'nurture' then 'nurture_drip' else prior_stage end as prior_stage,
		case when stage = 'nurture' then 'nurture_drip' else stage end as stage
	from entries`,
};

// The old detail merged the board row and the detail fields as one jsonb
// object, then appended the advice, the label and the research summary.
function openLead<Lead extends LeadBoardEntry>(
	lead: Lead,
	fields: LeadDetailFields,
) {
	const { handling_advice, strategy, reachability, ...row } = lead;
	return {
		...inJsonbOrder({ ...row, ...fields }),
		handling_advice,
		strategy,
		reachability,
		research: {
			state: reachability.research_state,
			evidence: reachability.evidence,
			coverage: "recorded_findings_only",
			external_search_performed: false,
			next_step: NEXT_STEP[reachability.research_state],
		},
	} satisfies LeadDetail;
}

// The whole board with one lead opened. A lead off the board opens as null.
export async function readLeadDetail(
	db: Reader,
	leadId: string,
	cursors: HistoryCursors,
) {
	// The id cast runs first, so a malformed id is refused before any board
	// limit, as in the old single statement.
	const [opened] = (
		await detailFields(legacyDetail(leadId), cursors).execute(db)
	).rows;
	const board = await readLeadBoard(db);
	if ("error" in board) return board;
	const lead = board.leads.find((l) => l.id === opened?.id);
	return {
		...board,
		detail: opened && lead ? openLead(lead, opened.fields) : null,
	} satisfies LeadWorkspace & { detail: LeadDetail | null };
}

const filedLeadDocuments = (db: Transaction<NextDB>, lead: string) =>
	db
		.selectFrom("lead_document as filed")
		.innerJoin("document as doc", "doc.id", "filed.document_id")
		.where("filed.lead_id", "=", lead);

export async function readNextLeadDocumentText(
	db: Transaction<NextDB>,
	{
		lead,
		document,
		extraction,
	}: { lead: string; document: string } & Partial<DocumentTextRequest>,
): Promise<DocumentText | DocumentExtraction | null> {
	const extractionId = extraction?.id ?? null;
	const file = await filedLeadDocuments(db, lead)
		.innerJoin("party_role as r", "r.party_id", "filed.lead_id")
		.where(searchableLead)
		.where("doc.id", "=", document)
		.leftJoinLateral(
			(eb) => {
				const produced = eb
					.selectFrom("document_extraction as text")
					.select(["text.id", "text.pages"])
					.whereRef("text.document_id", "=", "doc.id")
					.where("text.deal_id", "is", null)
					.where("text.status", "=", "produced")
					.orderBy("text.extracted_at", "desc")
					.orderBy("text.id", "desc")
					.limit(1);
				return (
					extractionId === null
						? produced
						: produced.where("text.id", "=", extractionId)
				).as("selected");
			},
			(join) => join.onTrue(),
		)
		.select((eb) => [
			"doc.id as document_id",
			eb.ref("doc.sha256").$notNull().as("content_hash"),
			"selected.id as extraction_id",
			"selected.pages",
		])
		.executeTakeFirst();
	if (!file || (extractionId !== null && file.extraction_id === null))
		return null;
	const pages = file.pages ?? [];
	return extraction
		? ({ ...file, pages } satisfies DocumentExtraction)
		: { pages };
}

type LeadInquiry = Pick<
	Selectable<NextDB["marketing_inquiry"]>,
	| "id"
	| "received_at"
	| "outcome"
	| "name"
	| "email"
	| "phone"
	| "practice_name"
	| "practice_type"
	| "city"
	| "timing"
	| "note"
	| "heard_about"
	| "brief_opt_in"
	| "sms_opt_in"
> & {
	seen: boolean;
	fulfillment?: "prepared" | "reviewed" | "delivered";
	offer: { slug: string; label: string };
	source: {
		post_id: string;
		post_name: string | null;
		platform: string;
		ad_id: string | null;
		ad_name: string | null;
	};
	party: { party_id: string; name: string };
};

type PracticeResearch = Pick<
	LeadFinding,
	"flag_id" | "source" | "observed_at"
> & {
	addresses: unknown[];
	websites: unknown[];
};

function practiceValues(keys: string[]) {
	const records = [
		sql`source_row`,
		sql`source_row->'pool'`,
		sql`source_row->'row'`,
	];
	const values = records.flatMap((record) =>
		keys.map((key) => sql`(${record})->${sql.lit(key)}`),
	);
	return sql`jsonb_build_array(${sql.join(values)})`;
}

const practiceResearch = sql`select coalesce(jsonb_agg(c order by observed_at desc, flag_id), '[]')
from (
	select id as flag_id, source, created_at as observed_at,
		${practiceValues(["street_address", "practice_address", "property_address", "address"])} as addresses,
		${practiceValues(["website_url", "website"])} as websites
	from candidate where status = 'promoted' and promoted_party_id = opened.id
	order by created_at desc, id limit ${EVIDENCE_LIMIT}
) c`;

function practiceFinding({
	addresses,
	websites,
	...source
}: PracticeResearch): LeadFinding[] {
	const text = (value: unknown) =>
		typeof value === "string" ? value.trim() : "";
	const address = addresses
		.map(text)
		.find((value) => value && !/^[^\s@]+@[^\s@]+$/.test(value));
	const website = websites
		.map(text)
		.find((value) => /^https?:\/\//i.test(value) && URL.parse(value)?.hostname);
	if (!address && !website) return [];
	return [
		{
			...source,
			kind: "practice",
			found: true,
			expired: false,
			expires_on: null,
			proposes_correction: false,
			value: { ...(address && { address }), ...(website && { website }) },
		},
	];
}

const leadInquiries = sql`select coalesce(jsonb_agg(jsonb_build_object(
	'id', i.id, 'received_at', i.received_at, 'outcome', i.outcome,
	'seen', exists (select 1 from marketing_inquiry_seen s where s.inquiry_id = i.id),
	'offer', jsonb_build_object('slug', o.slug, 'label', o.label),
	'source', jsonb_build_object('post_id', i.post_id, 'post_name', idea.angle, 'platform', p.platform,
		'ad_id', l.ad_id, 'ad_name', a.name),
	'party', jsonb_build_object('party_id', person.id, 'name', person.name),
	'name', i.name, 'email', i.email, 'phone', i.phone, 'practice_name', i.practice_name,
	'practice_type', i.practice_type, 'city', i.city, 'timing', i.timing, 'note', i.note,
	'heard_about', i.heard_about, 'brief_opt_in', i.brief_opt_in, 'sms_opt_in', i.sms_opt_in
) || coalesce((
	select jsonb_build_object('fulfillment', r.action)
	from marketing_inquiry_response r where r.inquiry_id = i.id and r.action in ('prepared','reviewed','delivered')
	order by r.revision desc limit 1
), '{}'::jsonb) order by i.received_at desc, i.id desc), '[]')
from marketing_inquiry i join inquiry_offer o on o.slug = i.offer
join tracked_link l on l.code = i.link_code join post p on p.id = i.post_id
join party person on person.id = i.party_id
left join idea on idea.id = p.idea_id left join ad a on a.id = l.ad_id
where i.party_id = opened.id`;

function readLeadNotes(db: Transaction<NextDB>, partyId: string) {
	return db
		.selectFrom("activity_about as link")
		.innerJoin("activity as a", "a.id", "link.activity_id")
		.leftJoin("party as author", (join) =>
			join.on((eb) =>
				eb(
					"author.id",
					"=",
					eb.fn.coalesce("a.from_party_id", "a.changed_by_user_id"),
				),
			),
		)
		.leftJoin("app_user as author_user", "author_user.id", "author.id")
		.select([
			"a.id",
			"a.summary",
			"a.happened_at as occurred_at",
			sql<
				string | null
			>`case when author_user.is_account_partner and author_user.slug in ('joe', 'dell')
				and lower(split_part(btrim(author.name), ' ', 1)) = author_user.slug
				then initcap(author_user.slug) else author.name end`.as("author_name"),
		])
		.where("link.party_id", "=", partyId)
		.where("a.kind", "=", "note")
		.where((eb) => isVisibleLeadNote(eb.ref("a.summary")))
		.orderBy("a.happened_at", "desc")
		.orderBy("a.id", "desc")
		.execute();
}

async function readLeadFiles(
	db: Transaction<NextDB>,
	partyId: string,
	docJobsInstalled: boolean,
) {
	const documents = await filedLeadDocuments(db, partyId)
		.innerJoin("party_role as r", "r.party_id", "filed.lead_id")
		.where(searchableLead)
		.leftJoin("app_user as by", "by.id", "doc.changed_by_user_id")
		.select((eb) => [
			"doc.id",
			"doc.name",
			"filed.kind",
			"doc.note",
			"filed.version",
			"doc.content_type",
			eb.ref("doc.bytes").$castTo<number>().as("bytes"),
			eb.fn.coalesce("by.slug", "doc.changed_by_job").as("actor"),
			asText(eb.ref("doc.created_at")).as("prepared_at"),
		])
		.orderBy("doc.created_at", "desc")
		.orderBy("doc.id")
		.execute();
	const doc_results = docJobsInstalled
		? await db
				.selectFrom("doc_child_job")
				.select(["id as job_id", "result_text as text", "result_href as href"])
				.where("lead_id", "=", partyId)
				.where("owner_user_id", "=", ACTING_USER)
				.where("state", "=", "ready")
				.where(sql<boolean>`exists (
			select from party_role r where r.party_id = ${partyId} and ${searchableLead}
		)`)
				.orderBy("queue_position", "desc")
				.orderBy("id")
				.execute()
		: [];
	return { documents, doc_results };
}

export async function readNextLeadDetail(
	db: Transaction<NextDB>,
	leadId: string,
	cursors: HistoryCursors,
	{ exact = false } = {},
) {
	const normalized = leadId.toLowerCase();
	const partyId = exact
		? sql`${normalized}::uuid`
		: sql`coalesce(
			(select party_id from outside_id where source = 'old_system_lead' and value = ${normalized}),
			${normalized}::uuid)`;
	const { rows } = await sql<
		NextLeadBoardRow &
			OpenedLead & {
				inquiries: LeadInquiry[];
				county: string | null;
				practice: PracticeResearch[];
			}
	>`
		with lead_board as materialized (${nextLeadBoardRows(partyId)})
		select b.*, opened.*, (${leadInquiries}) as inquiries, county.name as county,
			(${practiceResearch}) as practice from lead_board b
		cross join lateral (${detailFields(nextDetail, cursors, "occurred_at")}) opened
		join party p on p.id = opened.id
		left join census_county county on county.county_fips = p.county_fips
		limit 1`.execute(db);
	const [opened] = rows;
	const board = await nextLeadWorkspace(db, rows);
	if ("error" in board) return board;
	const [lead] = board.leads;
	if (!opened || !lead)
		return { ...board, detail: null } satisfies NextLeadWorkspace & {
			detail: NextLeadDetail | null;
		};
	const note_entries = await readLeadNotes(db, opened.id);
	const notes =
		note_entries.find(({ summary }) => summary !== null)?.summary ?? null;
	const names = await readOldRecordNames(db, [notes]);
	const { correspondence, source_email } = opened.fields;
	const sendOutcomes = await readFiledSendOutcomes(db, [
		...correspondence
			.filter(({ kind }) => kind === "email")
			.map(({ id }) => id),
		...(source_email ? [source_email.id] : []),
	]);
	const marked = (entry: NextLeadCorrespondence): NextLeadCorrespondence => {
		const send_outcome = sendOutcomes.get(entry.id);
		return send_outcome ? { ...entry, send_outcome } : entry;
	};
	const files = await readLeadFiles(db, opened.id, opened.doc_jobs_installed);
	const detail = openLead(
		{ ...lead, id: leadId },
		{
			...opened.fields,
			correspondence: correspondence.map(marked),
			source_email: source_email && marked(source_email),
			notes: notes && nameOldRecords(notes, names),
		},
	);
	return {
		...board,
		detail: {
			...detail,
			county: opened.county,
			inquiries: opened.inquiries,
			...files,
			note_entries,
			record_links: recordLinks(names),
			plans: (detail.notes ?? "")
				.replace(
					/^[ \t]*(?:\[(?:web sweep \d{1,2}\/\d{1,2} · finder conf (?:LOW|MEDIUM|HIGH) · verify: UNVERIFIED(?: \([^)\r\n]*\))?|finder conf (?:LOW|MEDIUM|HIGH))\](?=[ \t]|\r?$)[ \t]*)+/gim,
					"",
				)
				.trim(),
			handling_advice: null,
			research: {
				...detail.research,
				evidence: [
					...detail.research.evidence,
					...opened.practice.flatMap(practiceFinding),
				],
				next_step:
					detail.research.state === "needs_research"
						? "Save findings from practice website, registry and filings."
						: detail.research.next_step,
			},
		},
	} satisfies NextLeadWorkspace & {
		detail: (NextLeadDetail & { inquiries: LeadInquiry[] }) | null;
	};
}
