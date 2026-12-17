import { sql, type Transaction } from "kysely";
import {
	type AttentionTier,
	type ReleasedAttentionItem,
	readReleasedAttention,
	visibleAttention,
} from "./attention-sweeps.ts";
import { readStoredAgenda } from "./calendar/next-agenda.ts";
import { attempt } from "./calendar/snapshot.ts";
import { criticalDateLabel } from "./deals/checklist.ts";
import { readFlaggedBoardDeals } from "./deals/next-board.ts";
import { readHomeAttentionInbox, readHomeInbox } from "./home-inbox.ts";
import {
	authorizedProposalRoutes,
	readApprovedReplyWork,
} from "./home-inbox-review.ts";
import {
	datedPartnerSteps,
	dealStepUrl,
	stepItemId,
	visibleLeadReminder,
} from "./home-steps.ts";
import { readAgendaPreps } from "./home-today.ts";
import type { DB } from "./next-database.d.ts";
import { activityDay, daysUntil } from "./plain-activity.ts";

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
	record_name?: string;
	activity_id?: string;
	attention?: { reason: string; since: string };
};

function attentionSource(
	id: string,
	label: string,
	href: string,
): AttentionSource {
	return { ref: { kind: "attention_item", id }, label, href };
}

async function leadReminders(
	db: Tx,
	partnerId: string,
	at: string,
	cleared: ReadonlySet<string>,
) {
	const now = sql`${at}::timestamptz`;
	const { rows } = await sql<{
		id: string;
		party_id: string;
		name: string;
		due_on: string;
		created_at: string;
	}>`
		select s.id, s.party_id, p.name, s.due_on, s.created_at
		${datedPartnerSteps(now)}
			and s.owner_party_id = ${partnerId}::uuid and ${visibleLeadReminder(now)}
	`.execute(db);
	return rows.flatMap(({ id, party_id, name, due_on, created_at }) => {
		const item_id = stepItemId({ id, call_follow_up: false });
		if (cleared.has(item_id)) return [];
		return [
			{
				item_id,
				source_id: id,
				action_id: id,
				section: "inbox",
				title: "Follow up",
				context_label: name,
				open_url: `/leads/${party_id}?step=${id}`,
				activity_at: created_at,
				due_on,
				deal_id: null,
				estimated_fee: null,
				merged_source_ids: [id],
			},
		];
	});
}

// The calendar-free dashboard predates lead reminders. A lead with another
// role can already have a card, so keep one move per Home item.
async function homeWithoutCalendar(
	db: Tx,
	partnerId: string,
	at: string,
	cleared: ReadonlySet<string> = new Set(),
	approvedWork?: readonly string[],
) {
	const home = await readHomeInbox(
		db,
		partnerId,
		"home-inbox.v5",
		at,
		undefined,
		true,
		cleared,
		approvedWork,
	);
	const attention = await readReleasedAttention(db, partnerId, at);
	const leads = await leadReminders(db, partnerId, at, cleared);
	const leadIds = new Set(leads.map((card) => card.item_id));
	const cards = "reminders" in home ? home.reminders.items : [];
	return {
		cards: [...cards.filter((card) => !leadIds.has(card.item_id)), ...leads],
		attention: visibleAttention(attention, cleared),
	};
}

type Inbox = Awaited<
	ReturnType<typeof readHomeAttentionInbox | typeof homeWithoutCalendar>
>;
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

async function versionedSuggestions(
	db: Tx,
	older: Map<string, OlderSuggestion>,
) {
	if (!older.size) return [];
	const rows = await db
		.selectFrom("proposal")
		.select(["id", "changed_at"])
		.where("id", "in", [...older.keys()])
		.limit(older.size)
		.execute();
	const versions = new Map(rows.map(({ id, changed_at }) => [id, changed_at]));
	return [...older.values()].flatMap((item) => {
		const version = versions.get(item.id);
		return version ? [{ ...item, version }] : [];
	});
}

async function homeMoves(
	db: Tx,
	partnerId: string,
	{ cards, attention }: Inbox,
	at: string,
) {
	const byItem = new Map(attention.map((item) => [item.item_id, item]));
	for (const item of attention)
		if (item.proposal_id) byItem.set(`suggestion:${item.proposal_id}`, item);

	const cutoff = Date.parse(at) - 21 * 86_400_000;
	const older = new Map<string, OlderSuggestion>();
	function shelve(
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

	for (const card of cards) {
		if (card.section !== "inbox") continue;
		if ("suggestions" in card) {
			for (const suggestion of card.suggestions ?? [])
				shelve(suggestion.id, card.title);
			for (const filing of card.filing_members ?? [])
				shelve(
					filing.proposal_id,
					filing.subject || card.title,
					filing.activity_id,
				);
		}
	}
	for (const id of older.keys()) byItem.delete(`suggestion:${id}`);
	const releasedProposalIds = attention
		.map((item) => item.proposal_id)
		.filter((id) => id !== null);
	const workflows = await db
		.selectFrom("proposal as p")
		.innerJoin(
			authorizedProposalRoutes.as("route"),
			"route.proposal_id",
			"p.id",
		)
		.innerJoin("deal as d", "d.id", "p.deal_id")
		.leftJoin("commission as fee", "fee.deal_id", "p.deal_id")
		.select([
			"p.created_at",
			sql<number | null>`fee.expected::float8`.as("estimated_fee"),
			"p.id",
			"p.what",
			"p.due_on",
			"d.name as record_name",
			"route.ball_user_id",
			"route.ball_display_name",
		])
		.where("p.kind", "=", "workflow_step")
		.where("route.ball_user_id", "=", partnerId)
		.where(sql<boolean>`p.id = any(${releasedProposalIds}::uuid[])`)
		.execute();

	const steps = await db
		.selectFrom("next_step")
		.select(["id", "created_at"])
		.where("owner_party_id", "=", partnerId)
		.where(
			sql<boolean>`id = any(${cards.flatMap((card) => card.action_id ?? [])}::uuid[])`,
		)
		.execute();
	const created = new Map(steps.map((step) => [step.id, step.created_at]));
	const items = cards.flatMap<Candidate>((card) => {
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
					(card.action_id && created.get(card.action_id)) ||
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
	});
	const moves: Candidate[] = [
		...items,
		...workflows
			.filter(({ id, what }) => !shelve(id, what ?? "Review suggestion"))
			.map(({ id, what, ...facts }) => {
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
	return { moves, older_suggestions: await versionedSuggestions(db, older) };
}

async function flaggedDeals(db: Tx, partner: string): Promise<Candidate[]> {
	const deals = await readFlaggedBoardDeals(
		db,
		{ workspace: "all", account: null },
		partner,
	);
	const active = deals
		.filter((deal) => deal.operating_state === "active")
		.map((deal) => deal.id);
	const { rows } = await sql<{ id: string }>`
		select id from unnest(${active}::uuid[]) as d(id)
		where not exists (
			select from next_step s where s.deal_id = d.id and s.status = 'open' and s.item_title is null
		) and not exists (
			select from proposal p where p.deal_id = d.id and p.status = 'pending'
		)
	`.execute(db);
	const blocked = new Set(rows.map((row) => row.id));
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

async function readyWork(
	db: Tx,
	partnerId: string,
	includeWeekly = false,
): Promise<Candidate[]> {
	let query = db
		.selectFrom("doc_work as w")
		.innerJoin("doc_event as e", (join) =>
			join
				.onRef("e.id", "=", "w.event_id")
				.onRef("e.owner_user_id", "=", "w.owner_user_id"),
		)
		.leftJoin("commission as fee", (join) =>
			join
				.on("e.record_kind", "=", "deal")
				.onRef("fee.deal_id", "=", "e.record_id"),
		)
		.select([
			"w.id",
			"w.title",
			"w.created_at",
			sql<number | null>`fee.expected::float8`.as("estimated_fee"),
		])
		.where("w.owner_user_id", "=", partnerId)
		.where("w.state", "=", "ready");
	if (includeWeekly) {
		query = query.where("e.kind", "<>", "weekly_call").where((eb) =>
			eb.or([
				eb("e.kind", "<>", "weekly_update"),
				eb.exists(
					eb
						.selectFrom("weekly_update as u")
						.innerJoin("doc_email_draft as d", (join) =>
							join
								.onRef("d.id", "=", "u.turn_id")
								.onRef("d.owner_user_id", "=", "u.owner_user_id"),
						)
						.select("u.id")
						.whereRef("u.event_id", "=", "e.id")
						.whereRef("u.owner_user_id", "=", "w.owner_user_id")
						.where("u.retired_at", "is", null),
				),
			]),
		);
	} else {
		query = query.where("e.kind", "not in", ["weekly_call", "weekly_update"]);
	}
	const work = await query.execute();
	return work.map(({ id, title, ...facts }) => ({
		record: attentionSource(id, title ?? "Review Doc work", "/"),
		kind: "doc_work",
		ball_user_id: partnerId,
		ball_display_name: null,
		tier: null,
		due_on: null,
		...facts,
	}));
}

async function confirmedDates(db: Tx, partnerId: string): Promise<Candidate[]> {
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
	const { briefs } = await readAgendaPreps(db, partnerId, agenda, at);
	return briefs.map(
		({ meeting_id, subject, start_at, deal_id, deal_name }) => ({
			record: attentionSource(meeting_id, subject, `/deals?deal=${deal_id}`),
			kind: "meeting_prep",
			record_name: deal_name,
			ball_user_id: partnerId,
			ball_display_name: null,
			tier: null,
			due_on: activityDay(start_at),
			created_at: agenda.observed_at,
			start_at,
		}),
	);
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

export async function readRankedHome(
	db: Tx,
	partnerId: string,
	partner: string,
	at: string,
	cleared?: ReadonlySet<string>,
	ownerDb: Tx = db,
	options: { includeWeekly?: boolean } = {},
) {
	const unavailable_sources: string[] = [];
	async function source(
		tx: Tx,
		name: string,
		load: () => Promise<Candidate[]>,
	) {
		const rows = await attempt(tx, load);
		if (!rows) unavailable_sources.push(name);
		return rows ?? [];
	}
	const meetings = await attempt(db, () => meetingPreps(db, partnerId, at));
	if (!meetings) unavailable_sources.push("meeting_preps");
	const home = await attempt(db, async () => {
		const readInbox = meetings ? readHomeAttentionInbox : homeWithoutCalendar;
		const approvedWork = await attempt(ownerDb, () =>
			readApprovedReplyWork(ownerDb, partnerId),
		);
		return homeMoves(
			db,
			partnerId,
			await readInbox(db, partnerId, at, cleared, approvedWork ?? []),
			at,
		);
	});
	if (!home) unavailable_sources.push("home");
	const work = await source(ownerDb, "doc_work", () =>
		readyWork(ownerDb, partnerId, options.includeWeekly),
	);
	const dates = await source(db, "critical_dates", () =>
		confirmedDates(db, partnerId),
	);
	const deals = await source(db, "deals", () => flaggedDeals(db, partner));
	const confirmed = new Set(dates.map((date) => date.record.ref.id));
	const today = activityDay(at);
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
