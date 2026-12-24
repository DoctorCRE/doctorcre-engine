import { type Expression, sql, type Transaction } from "kysely";
import type {
	AttentionTier,
	ReleasedAttentionItem,
} from "./attention-sweeps.ts";
import { readStoredAgenda } from "./calendar/next-agenda.ts";
import { attempt } from "./calendar/snapshot.ts";
import { criticalDateLabel } from "./deals/checklist.ts";
import { readFlaggedBoardDeals } from "./deals/next-board.ts";
import { finishedVersion, partsOwned, sourceVersion } from "./doc-work.ts";
import { readHomeAttentionInbox, type SnapshotBundle } from "./home-inbox.ts";
import {
	authorizedProposalRoutes,
	readApprovedReplyWork,
} from "./home-inbox-review.ts";
import {
	currentOccurrence,
	linkMeetings,
	meetingId,
	type Occurrence,
	prepMeetings,
} from "./home-meeting-prep.ts";
import { dealStepUrl } from "./home-steps.ts";
import {
	emailsOf,
	type MeetingMatch,
	meetingMatchesSql,
} from "./home-today.ts";
import type { DB } from "./next-database.d.ts";
import { isOpenOrdinaryStep } from "./ordinary-step.ts";
import { activityDay, daysUntil } from "./plain-activity.ts";
import { docEventDeal, docWorkSuperseded } from "./superseded-prompts.ts";

export type AttentionSource = {
	ref: { kind: "attention_item"; id: string };
	label: string;
	href: string;
};

type Tx = Transaction<DB>;
type Candidate = {
	created_at: string;
	estimated_fee?: number | null;
	start_at?: string;
	urgent?: "Partner ask" | "Blocked deal" | "Reply needs attention" | undefined;
	date_id?: string | undefined;
	record: AttentionSource;
	kind:
		| "deal"
		| "follow_up"
		| "email"
		| "doc_work"
		| "critical_date"
		| "meeting_prep";
	tier: AttentionTier | null;
	ball_user_id: string | null;
	ball_display_name: string | null;
	due_on: string | null;
	deal_id?: string;
	record_name?: string;
	activity_id?: string;
	attention?: { reason: string; since: string };
	suggestion_ids?: string[];
};

function attentionSource(
	id: string,
	label: string,
	href: string,
): AttentionSource {
	return { ref: { kind: "attention_item", id }, label, href };
}

type Inbox = Awaited<ReturnType<typeof readHomeAttentionInbox>>;
type HomeCard = Inbox["cards"][number];

function moveLink(card: HomeCard, review: boolean, ask: boolean) {
	if (review || ask) return `/inbox/card/${encodeURIComponent(card.item_id)}`;
	if (card.action_id && card.deal_id)
		return dealStepUrl(card.deal_id, card.action_id);
	return card.open_url;
}

function releaseRank(item?: ReleasedAttentionItem) {
	const tier = item?.tier ?? null;
	if (item?.source_kind === "partner_ask")
		return { tier, urgent: "Partner ask" } as const;
	if (tier === 1 && item?.source_kind === "reply_draft")
		return { tier, urgent: "Reply needs attention" } as const;
	return { tier };
}

function moveTarget(card: HomeCard, released?: ReleasedAttentionItem) {
	const review = "proposal_id" in card || "reply_draft_id" in card;
	// Proposal asks use the exact review card to enforce the mailbox check.
	if (review && "partner_ask" in card) return null;
	const href = moveLink(card, review, released?.source_kind === "partner_ask");
	if (!href) return null;
	const email =
		review &&
		"source_activity" in card &&
		card.source_activity?.kind === "email"
			? card.source_activity.id
			: null;
	const date_id =
		"checklist_item_ref" in card
			? card.checklist_item_ref?.match(
					/^(?:critical-date|contract-date-warning):([^:]+)/,
				)?.[1]
			: undefined;
	return {
		record: attentionSource(card.source_id, card.title, href),
		kind: email
			? "email"
			: released?.source_kind === "home_update"
				? "deal"
				: "follow_up",
		date_id,
		...(email && { activity_id: email }),
	} as const;
}

type OlderSuggestion = {
	id: string;
	title: string;
	activity_id: string | null;
	routing_revision: string;
};

type WorkflowRow = {
	created_at: string;
	estimated_fee: number | null;
	id: string;
	what: string | null;
	due_on: string | null;
	record_name: string;
	ball_user_id: string;
	ball_display_name: string;
	changed_at: string;
};

function shelveOlderSuggestion(
	byItem: Map<string, ReleasedAttentionItem>,
	older: Map<string, OlderSuggestion>,
	cutoff: number,
	id: string,
	title: string,
	activity_id: string | null = null,
) {
	const item = byItem.get(`suggestion:${id}`);
	if (
		item?.source_kind !== "proposal" ||
		item.routing_revision === null ||
		Date.parse(item.created_at) > cutoff
	)
		return false;
	older.set(id, {
		id,
		title,
		activity_id,
		routing_revision: item.routing_revision,
	});
	return true;
}

async function readHomeMoveProposals(
	db: Tx,
	partnerId: string,
	releasedProposalIds: string[],
	olderCardIds: string[],
) {
	const versions = new Map<string, string>();
	if (!releasedProposalIds.length && !olderCardIds.length)
		return { workflows: [] as WorkflowRow[], versions };
	const {
		rows: [batch],
	} = await sql<{
		workflows: WorkflowRow[];
		versions: { id: string; changed_at: string }[];
	}>`
		select
			${
				releasedProposalIds.length
					? sql`coalesce((
				select jsonb_agg(to_jsonb(w)) from (
					select p.created_at::text as created_at, fee.expected::float8 as estimated_fee,
						p.id, p.what, p.due_on::text as due_on, d.name as record_name,
						route.ball_user_id, route.ball_display_name, p.changed_at::text as changed_at
					from proposal p
					join ${authorizedProposalRoutes} route on route.proposal_id = p.id
					join deal d on d.id = p.deal_id
					left join commission fee on fee.deal_id = p.deal_id
					where p.kind = 'workflow_step'
						and route.ball_user_id = ${partnerId}::uuid
						and p.id = any(${releasedProposalIds}::uuid[])
				) w
			), '[]'::jsonb)`
					: sql`'[]'::jsonb`
			} as workflows,
			${
				olderCardIds.length
					? sql`coalesce((
				select jsonb_agg(jsonb_build_object('id', id, 'changed_at', changed_at::text))
				from proposal
				where id = any(${olderCardIds}::uuid[])
			), '[]'::jsonb)`
					: sql`'[]'::jsonb`
			} as versions
	`.execute(db);
	const workflows = batch?.workflows ?? [];
	for (const row of batch?.versions ?? []) versions.set(row.id, row.changed_at);
	for (const workflow of workflows)
		versions.set(workflow.id, workflow.changed_at);
	return { workflows, versions };
}

function cardToMove(
	card: Inbox["cards"][number],
	byItem: Map<string, ReleasedAttentionItem>,
	stepCreatedAt: Map<string, string>,
	partnerId: string,
): Candidate[] {
	if (card.section !== "inbox") return [];
	const completion =
		"completion_review" in card ? card.completion_review : null;
	const released = byItem.get(
		completion ? `suggestion:${completion.proposal_id}` : card.item_id,
	);
	if (
		(!released &&
			!card.action_id &&
			!("kind" in card && card.kind === "tour_feedback")) ||
		(released?.source_kind === "home_update" && !released.unseen)
	)
		return [];
	const target = moveTarget(card, released);
	if (!target) return [];
	const priority =
		card.merged_source_ids
			.map((id) => byItem.get(`suggestion:${id}`))
			.find((item) => item?.tier === 1) ?? released;
	return [
		{
			...target,
			...releaseRank(priority),
			created_at:
				(card.action_id && stepCreatedAt.get(card.action_id)) ||
				released?.created_at ||
				card.activity_at,
			estimated_fee: card.estimated_fee ?? null,
			ball_user_id: "ball_user_id" in card ? card.ball_user_id : partnerId,
			ball_display_name:
				"ball_display_name" in card ? card.ball_display_name : null,
			due_on: card.due_on,
			...(card.context_label && { record_name: card.context_label }),
		},
	];
}

// The App trims the same members from its own cards, so both name the next filing or suggestion as the card's anchor.
function withoutAsked(card: HomeCard, asked: ReadonlySet<string>): HomeCard[] {
	if (
		card.section !== "inbox" ||
		!("suggestions" in card) ||
		!card.suggestions?.some(({ id }) => asked.has(id))
	)
		return [card];
	const suggestions = card.suggestions.filter(({ id }) => !asked.has(id));
	const rest = {
		...card,
		suggestions,
		merged_source_ids: card.merged_source_ids.filter((id) => !asked.has(id)),
	};
	if (!asked.has(card.source_id)) return [rest];
	const next = card.filing_members?.[0]?.proposal_id ?? suggestions[0]?.id;
	return next
		? [{ ...rest, item_id: `suggestion:${next}`, source_id: next }]
		: [];
}

async function homeMoves(
	db: Tx,
	partnerId: string,
	{ cards, attention, stepCreatedAt }: Inbox,
	at: string,
	asked: ReadonlySet<string>,
) {
	const byItem = new Map(attention.map((item) => [item.item_id, item]));
	for (const item of attention)
		if (item.proposal_id) byItem.set(`suggestion:${item.proposal_id}`, item);

	const cutoff = Date.parse(at) - 21 * 86_400_000;
	const older = new Map<string, OlderSuggestion>();
	for (const card of cards) {
		if (card.section !== "inbox" || !("suggestions" in card)) continue;
		for (const suggestion of card.suggestions ?? [])
			shelveOlderSuggestion(byItem, older, cutoff, suggestion.id, card.title);
		for (const filing of card.filing_members ?? [])
			shelveOlderSuggestion(
				byItem,
				older,
				cutoff,
				filing.proposal_id,
				filing.subject || card.title,
				filing.activity_id,
			);
	}
	for (const id of older.keys()) byItem.delete(`suggestion:${id}`);
	const releasedProposalIds = attention
		.map((item) => item.proposal_id)
		.filter((id) => id !== null);
	const { workflows, versions } = await readHomeMoveProposals(
		db,
		partnerId,
		releasedProposalIds,
		[...older.keys()],
	);
	const items = cards
		.flatMap((card) => withoutAsked(card, asked))
		.flatMap((card) => cardToMove(card, byItem, stepCreatedAt, partnerId));
	const moves: Candidate[] = [
		...items,
		...workflows
			.filter(
				({ id, what }) =>
					!shelveOlderSuggestion(
						byItem,
						older,
						cutoff,
						id,
						what ?? "Review suggestion",
					),
			)
			.map(({ id, what, changed_at: _changed, ...facts }) => {
				const itemId = `suggestion:${id}`;
				return {
					record: attentionSource(
						id,
						what ?? "Review suggestion",
						`/inbox/card/${encodeURIComponent(itemId)}?exact=1`,
					),
					kind: "follow_up",
					...releaseRank(byItem.get(itemId)),
					...facts,
				} satisfies Candidate;
			}),
	];
	const older_suggestions = [...older.values()].flatMap((item) => {
		const version = versions.get(item.id);
		return version ? [{ ...item, version }] : [];
	});
	return { moves, older_suggestions };
}

async function flaggedDeals(db: Tx, partner: string): Promise<Candidate[]> {
	const deals = await readFlaggedBoardDeals(
		db,
		{ workspace: "all", account: null },
		partner,
	);
	const blocked = new Set<string>();
	// A deal flagged for an imminent date with no open step and no pending proposal is blocked.
	const maybeBlocked = deals
		.filter(
			(deal) =>
				deal.operating_state === "active" &&
				deal.attention.reason === "Date due within 7d",
		)
		.map((deal) => deal.id);
	if (maybeBlocked.length) {
		const { rows } = await sql<{ id: string }>`
			select id from unnest(${maybeBlocked}::uuid[]) as d(id)
			where not exists (
				select from next_step s where s.deal_id = d.id and ${isOpenOrdinaryStep("s")}
			) and not exists (
				select from proposal p where p.deal_id = d.id and p.status = 'pending'
			)
		`.execute(db);
		for (const row of rows) blocked.add(row.id);
	}
	return deals.map(({ id, name, attention }) => ({
		record: attentionSource(id, name, `/deals?deal=${id}`),
		kind: "deal",
		tier: blocked.has(id) ? 1 : null,
		created_at: attention.since,
		ball_user_id: null,
		ball_display_name: null,
		due_on: null,
		attention,
	}));
}

export type ReadyWorkRow = {
	id: string;
	title: string | null;
	created_at: string;
	estimated_fee: number | null;
	deal_id: string | null;
	deal_name: string | null;
	due_on: string | null;
	suggestion_ids: string[];
};

/** Ready work with the suggested steps it decides itself. Changed or shared work refuses a decision, so it claims none. */
export function readyWorkSql(
	partnerId: string | Expression<string>,
	includeWeekly = false,
) {
	return sql<ReadyWorkRow>`
		select w.id, w.title, w.created_at::text as created_at, fee.expected::float8 as estimated_fee,
			resolved.deal_id, d.name as deal_name, asked.due_on::text as due_on,
			coalesce(asked.ids, '{}') as suggestion_ids
		from doc_work w
		join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
		cross join lateral (select ${docEventDeal("e")} as deal_id) resolved
		left join deal d on d.id = resolved.deal_id
		left join commission fee on e.record_kind = 'deal' and fee.deal_id = e.record_id
		left join lateral (
			select array_agg(p.id order by p.id) as ids, min(p.due_on) as due_on
			from proposal p
			where p.doc_work_id = w.id and p.kind = 'next_step' and p.status = 'pending'
				and not exists (select from partner_ask ask where ask.proposal_id = p.id and ask.resolved_at is null)
		) asked on e.kind <> 'weekly_update' and asked.ids is not null
			and ${partsOwned} and ${sourceVersion()} = ${finishedVersion}
		where w.owner_user_id = ${partnerId} and w.state = 'ready'
			and not ${docWorkSuperseded("w", "e")}
			${
				includeWeekly
					? sql`and e.kind not in ('weekly_call', 'outreach_followup_draft') and (e.kind <> 'weekly_update' or exists (
						select u.id from weekly_update u
						join doc_email_draft d on d.id = u.turn_id and d.owner_user_id = u.owner_user_id
						where u.event_id = e.id and u.owner_user_id = w.owner_user_id and u.retired_at is null
					))`
					: sql`and e.kind not in ('weekly_call', 'weekly_update', 'outreach_followup_draft')`
			}
	`;
}

function mapReadyWork(work: ReadyWorkRow[], partnerId: string): Candidate[] {
	return work.map(({ id, title, deal_id, deal_name, ...facts }) => ({
		record: attentionSource(id, title ?? "Review Doc work", "/"),
		kind: "doc_work",
		ball_user_id: partnerId,
		ball_display_name: null,
		tier: null,
		...facts,
		...(deal_id && { deal_id }),
		...(deal_name && { record_name: deal_name }),
	}));
}

async function readyWork(
	db: Tx,
	partnerId: string,
	includeWeekly = false,
): Promise<Candidate[]> {
	const { rows } = await readyWorkSql(
		sql`${partnerId}::uuid`,
		includeWeekly,
	).execute(db);
	return mapReadyWork(rows, partnerId);
}

const HOME_CRITICAL_DATE_HORIZON_DAYS = 30;

async function confirmedDates(
	db: Tx,
	partnerId: string,
	today: string,
): Promise<Candidate[]> {
	const dates = await db
		.selectFrom("critical_date as cd")
		.innerJoin("deal as d", "d.id", "cd.deal_id")
		.select([
			"cd.id",
			"cd.kind",
			"cd.due_on",
			"cd.created_at",
			"cd.deal_id",
			"d.name",
		])
		.where("d.owner_user_id", "=", partnerId)
		.where("cd.status", "=", "open")
		.where(
			sql<boolean>`cd.due_on <= ${today}::date + ${sql.lit(HOME_CRITICAL_DATE_HORIZON_DAYS)}`,
		)
		.execute();
	return dates.map(({ id, kind, name, deal_id, due_on, created_at }) => ({
		record: attentionSource(
			id,
			criticalDateLabel(kind),
			`/deals?deal=${deal_id}`,
		),
		kind: "critical_date",
		record_name: name,
		ball_user_id: partnerId,
		ball_display_name: null,
		tier: null,
		due_on,
		created_at,
	}));
}

async function meetingPreps(
	db: Tx,
	partnerId: string,
	at: string,
): Promise<Candidate[]> {
	const agenda = await readStoredAgenda(db, partnerId);
	if (!agenda) return [];
	const { upcoming } = prepMeetings(agenda, at);
	if (!upcoming.length) return [];
	const addresses = [...new Set(upcoming.flatMap(emailsOf))];
	const keys = upcoming.flatMap((meeting) => meeting.key ?? []);
	const {
		rows: [bundle],
	} = await sql<{
		matches: MeetingMatch[];
		occurrences: Occurrence[];
	}>`
		select
			coalesce((select jsonb_agg(m) from (${meetingMatchesSql(db, addresses)}) m), '[]'::jsonb) as matches,
			coalesce((
				select jsonb_agg(o) from calendar_occurrence o
				where o.user_id = ${partnerId}::uuid and o.key = any(${keys}::text[])
			), '[]'::jsonb) as occurrences
	`.execute(db);
	const occurrences = new Map(bundle?.occurrences.map((row) => [row.key, row]));
	const linked = await linkMeetings(db, upcoming, bundle?.matches ?? [], at);
	return linked.flatMap(({ meeting, deal }) => {
		const occurrence = meeting.key ? occurrences.get(meeting.key) : undefined;
		if (occurrence && !currentOccurrence(meeting, occurrence, at)) return [];
		return {
			record: attentionSource(
				meetingId(meeting),
				meeting.title,
				`/deals?deal=${deal.deal_id}`,
			),
			kind: "meeting_prep",
			record_name: deal.deal_name,
			ball_user_id: partnerId,
			ball_display_name: null,
			tier: null,
			due_on: activityDay(meeting.start),
			created_at: agenda.observed_at,
			start_at: meeting.start,
		} satisfies Candidate;
	});
}

function priority(item: Candidate, days: number | null) {
	if (
		(item.kind === "critical_date" || item.date_id) &&
		days !== null &&
		days >= 0 &&
		days <= 3
	)
		return [
			1,
			0,
			days === 0
				? "Confirmed date today"
				: `Confirmed date in ${days} ${days === 1 ? "day" : "days"}`,
		] as const;
	if (item.tier === 1) return [1, 0, item.urgent ?? "Blocked deal"] as const;
	if (days !== null && days < 0)
		return [
			2,
			days,
			`${-days} ${days === -1 ? "day" : "days"} overdue`,
		] as const;
	if (days === 0)
		return [
			3,
			item.start_at ? Date.parse(item.start_at) : Infinity,
			"Due today",
		] as const;
	if (item.estimated_fee)
		return [
			4,
			-item.estimated_fee,
			`Estimated fee $${item.estimated_fee.toLocaleString("en-US")}`,
		] as const;
	return [5, 0, `Waiting since ${activityDay(item.created_at)}`] as const;
}

function rank(item: Candidate, today: string) {
	const days = item.due_on ? daysUntil(today, item.due_on) : null;
	const [bucket, order, rank_reason] = priority(item, days);
	const { created_at, urgent, date_id, ...facts } = item;
	return {
		bucket,
		order,
		age: Date.parse(created_at),
		row: {
			...facts,
			tier: bucket === 1 ? (1 as const) : item.tier,
			days_late: days !== null && days < 0 ? -days : null,
			rank_reason,
		},
	};
}

type Ranked = ReturnType<typeof rank>;
function compare(a: Ranked, b: Ranked) {
	return (
		a.bucket - b.bucket ||
		a.order - b.order ||
		a.age - b.age ||
		a.row.record.ref.id.localeCompare(b.row.record.ref.id)
	);
}

const DOC_RANK_SAVEPOINTS = [
	{
		save: sql`savepoint doc_rank_0`,
		rollback: sql`rollback to savepoint doc_rank_0`,
	},
	{
		save: sql`savepoint doc_rank_1`,
		rollback: sql`rollback to savepoint doc_rank_1`,
	},
	{
		save: sql`savepoint doc_rank_2`,
		rollback: sql`rollback to savepoint doc_rank_2`,
	},
	{
		save: sql`savepoint doc_rank_3`,
		rollback: sql`rollback to savepoint doc_rank_3`,
	},
] as const;

export async function readRankedHome(
	db: Tx,
	partnerId: string,
	partner: string,
	at: string,
	cleared?: ReadonlySet<string> | (() => Promise<ReadonlySet<string>>),
	ownerDb: Tx = db,
	options: {
		includeWeekly?: boolean;
		approvedWork?: readonly string[] | (() => Promise<readonly string[]>);
		readyWork?: ReadyWorkRow[] | (() => Promise<ReadyWorkRow[]>);
		releaseSavepoints?: boolean;
		snapshot?: SnapshotBundle | undefined;
	} = {},
) {
	const unavailable_sources: string[] = [];
	const releaseSavepoints = options.releaseSavepoints ?? true;
	let savepoints = 0;
	async function attemptDb<T>(load: () => Promise<T>): Promise<T | null> {
		const sp = DOC_RANK_SAVEPOINTS[savepoints++];
		if (!sp) return attempt(db, load);
		await sp.save.execute(db);
		try {
			return await load();
		} catch {
			await sp.rollback.execute(db);
			return null;
		}
	}
	async function source(
		tx: Tx,
		name: string,
		load: () => Promise<Candidate[]>,
	) {
		const rows = tx === db ? await attemptDb(load) : await attempt(tx, load);
		if (!rows) unavailable_sources.push(name);
		return rows ?? [];
	}
	const meetings = await attemptDb(() => meetingPreps(db, partnerId, at));
	if (!meetings) unavailable_sources.push("meeting_preps");
	const work = options.readyWork
		? mapReadyWork(
				typeof options.readyWork === "function"
					? await options.readyWork()
					: options.readyWork,
				partnerId,
			)
		: await source(ownerDb, "doc_work", () =>
				readyWork(ownerDb, partnerId, options.includeWeekly),
			);
	const asked = new Set(work.flatMap((item) => item.suggestion_ids ?? []));
	const home = await attemptDb(async () => {
		const approvedWork =
			typeof options.approvedWork === "function"
				? await options.approvedWork()
				: (options.approvedWork ??
					(await attempt(ownerDb, () =>
						readApprovedReplyWork(ownerDb, partnerId),
					)) ??
					[]);
		return homeMoves(
			db,
			partnerId,
			await readHomeAttentionInbox(
				db,
				partnerId,
				at,
				cleared,
				approvedWork,
				options.snapshot,
			),
			at,
			asked,
		);
	});
	if (!home) unavailable_sources.push("home");
	const today = activityDay(at);
	const dates = await source(db, "critical_dates", () =>
		confirmedDates(db, partnerId, today),
	);
	const deals = await source(db, "deals", () => flaggedDeals(db, partner));
	if (releaseSavepoints && savepoints > 0)
		await sql`release savepoint doc_rank_0`.execute(db);
	const confirmed = new Set(dates.map((date) => date.record.ref.id));
	const items = [
		...(home?.moves ?? []).filter(
			(move) => !move.date_id || !confirmed.has(move.date_id),
		),
		...work,
		...dates,
		...(meetings ?? []),
		...deals,
	]
		.map((item) => rank(item, today))
		.sort(compare)
		.map(({ row }) => row);
	return {
		items,
		older_suggestions: home?.older_suggestions ?? [],
		unavailable_sources,
	};
}
