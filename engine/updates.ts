import { Hono } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import type { UpdatesCount, UpdatesPage } from "../shared/updates.ts";
import { answerNextRead, Refusal, refuse } from "./answer.ts";
import {
	type AttentionTier,
	readActionableDocAttention,
	readReleasedAttention,
	visibleAttention,
} from "./attention-sweeps.ts";
import { isCalendarDate } from "./calendar-date.ts";
import type { JsonObject } from "./database.d.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import {
	homeUpdateAvailable,
	homeUpdateScope,
	markPartnerAsksRead,
	readHomeUpdates,
	readPartnerAsks,
	type UpdatePosition,
	unreadAskCount,
} from "./home-inbox-reviews-updates.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import type { DatabaseEnv } from "./reader.ts";
import { fit, isInstant, isUuid, optional } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

const LIMIT = 100;

type PersonalTab = "tour_feedback" | "asks";
type UpdatesTab = PersonalTab | "client_portal";
const isAttentionTier = (
	value: string | undefined,
): AttentionTier | undefined =>
	value === "1" ? 1 : value === "2" ? 2 : undefined;
const isPersonalTab = (value: unknown): value is PersonalTab =>
	value === "tour_feedback" || value === "asks";

const unreadCount = async (
	db: Transaction<DB>,
	user: RawBuilder<string>,
	kind?: "tour_feedback",
) => {
	const {
		rows: [count],
	} = await sql<{ unread_count: number }>`
		select count(*)::int as unread_count from next_partner.home_update u
		where ${homeUpdateScope(db, user, kind)} and u.read_at is null
	`.execute(db);
	if (!count) throw new Error("Unread updates were uncounted");
	return count;
};

type UpdatesQuery = {
	tab: PersonalTab | undefined;
	unreadOnly: boolean;
	before?: UpdatePosition;
	paged: boolean;
	tier?: AttentionTier;
};

function parseUpdatesQuery(
	tabs: string[],
	filters: string[],
	cursors: string[],
	tiers: string[],
) {
	const [tab] = tabs;
	const [unread] = filters;
	const [cursor] = cursors;
	const tier = isAttentionTier(tiers[0]);
	const validTab = (
		value: string | undefined,
	): value is UpdatesTab | undefined =>
		value === undefined || value === "client_portal" || isPersonalTab(value);
	const invalid = (field: string) =>
		new Refusal(400, "invalid_field_value", { fields: [field] });
	if (tabs.length > 1 || !validTab(tab)) return invalid("tab");
	if (
		filters.length > 1 ||
		(unread !== undefined && unread !== "true" && unread !== "false")
	)
		return invalid("unread_only");
	if (tiers.length && (!tier || tiers.length > 1))
		return invalid("attention_tier");
	if (cursors.length > 1) return invalid("before");
	const unreadOnly = unread === "true";
	const scope = `${tab ?? "all"}~${unreadOnly ? "unread" : "all"}${tier ? `~tier-${tier}` : ""}`;
	const paged =
		tab !== undefined ||
		unread !== undefined ||
		cursor !== undefined ||
		tier !== undefined;
	const query = { tab, unreadOnly, scope, paged, ...(tier && { tier }) };
	if (cursor === undefined) return query;
	const parts = cursor.split("~");
	const id = parts.pop();
	const time = parts.pop();
	if (parts.join("~") !== scope || !isInstant(time) || !isUuid(id))
		return invalid("before");
	return { ...query, before: { time, id } };
}

async function readUpdates(
	db: Transaction<DB>,
	userId: string,
	{ tab, unreadOnly, before, scope, paged }: UpdatesQuery & { scope: string },
) {
	const page = { unreadOnly, before };
	const read =
		tab === "asks"
			? await readPartnerAsks(db, userId, { limit: LIMIT + 1, page })
			: await readHomeUpdates(db, userId, LIMIT + 1, "updates", undefined, {
					...page,
					kind: tab,
				});
	const { unread_count } =
		tab === "asks"
			? { unread_count: await unreadAskCount(db, userId) }
			: await unreadCount(db, sql`${userId}::uuid`, tab);
	const last = read.length > LIMIT ? read[LIMIT - 1] : undefined;
	return {
		unread_count,
		updates: read.slice(0, LIMIT).map(({ page_time: _, ...row }) => row),
		...((paged || last) && {
			next_before: last ? `${scope}~${last.page_time}~${last.source_id}` : null,
		}),
	} satisfies UpdatesPage<{ source_id: string }>;
}

const attentionTitles = {
	partner_ask: "Partner ask",
	reply_draft: "Review reply draft",
	doc_note: "Doc needs your attention",
	doc_child_job: "Doc follow-up needs a retry",
	proposal: "Review suggestion",
	home_update: "Update",
};
async function readAttentionUpdates(
	db: Transaction<DB>,
	userId: string,
	{
		tab,
		unreadOnly,
		before,
		scope,
		tier,
	}: UpdatesQuery & { scope: string; tier: AttentionTier },
	writer?: string,
) {
	const {
		rows: [clock],
	} = await sql<{ at: string; cursor: string | null }>`
		select greatest(now(), ${new Date().toISOString()}::timestamptz)::text as at, to_char(${before?.time ?? null}::timestamptz at time zone 'UTC',
			'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor
	`.execute(db);
	if (!clock) throw new Error("Updates clock unavailable");
	const all = await readReleasedAttention(db, userId, clock.at, tier);
	const doc = writer
		? await readActionableDocAttention(writer, userId, clock.at)
		: undefined;
	const released = doc ? visibleAttention(all, doc.cleared) : all;
	if (doc && tier === 1 && !tab) released.push(...doc.rows);
	const updates =
		tab === "asks" ||
		!released.some((item) => item.source_kind === "home_update")
			? []
			: await readHomeUpdates(db, userId, null, "updates", undefined, {
					kind: tab === "tour_feedback" ? tab : undefined,
				});
	const activeAsks = released.filter(
		(item) => item.source_kind === "partner_ask",
	);
	const asks =
		tab === "tour_feedback" || !activeAsks.length
			? []
			: await readPartnerAsks(db, userId, { page: {} });
	const reviewCards =
		tab ||
		!released.some(
			(item) =>
				item.source_kind === "proposal" || item.source_kind === "reply_draft",
		)
			? []
			: await readHomeReviewCards(
					db,
					userId,
					null,
					false,
					undefined,
					clock.at,
					released,
				);
	const cards = new Map(
		[...updates, ...asks, ...reviewCards].map((card) => [card.item_id, card]),
	);
	const rows = released.flatMap<{
		time: string;
		card: { source_id: string; unseen: boolean; [key: string]: unknown };
	}>((item) => {
		const card = cards.get(item.item_id);
		if (card) {
			const { page_time: _, ...rest } = { page_time: undefined, ...card };
			return [
				{ time: item.created_at, card: { ...rest, unseen: item.unseen } },
			];
		}
		if (
			!item.open_url ||
			tab === "tour_feedback" ||
			(tab === "asks" && item.source_kind !== "partner_ask")
		)
			return [];
		const title = attentionTitles[item.source_kind];
		return [
			{
				time: item.created_at,
				card: {
					item_id: item.item_id,
					source_id: item.source_id,
					proposal_id: item.proposal_id,
					...(item.routing_revision !== null && {
						routing_revision: item.routing_revision,
					}),
					title,
					kind: item.source_kind,
					open_url: item.open_url,
					unseen: item.unseen,
					activity_at: new Date(item.created_at).toISOString(),
				},
			},
		];
	});
	const unread_count = rows.filter(({ card }) => card.unseen).length;
	const page = rows
		.filter(
			({ time, card }) =>
				(!unreadOnly || card.unseen) &&
				(!before ||
					!clock.cursor ||
					time < clock.cursor ||
					(time === clock.cursor && card.source_id > before.id.toLowerCase())),
		)
		.sort(
			(a, b) =>
				b.time.localeCompare(a.time) ||
				a.card.source_id.localeCompare(b.card.source_id),
		);
	const last = page.length > LIMIT ? page[LIMIT - 1] : undefined;
	return {
		unread_count,
		updates: page.slice(0, LIMIT).map(({ card }) => card),
		next_before: last ? `${scope}~${last.time}~${last.card.source_id}` : null,
	} satisfies UpdatesPage<{ source_id: string }>;
}

type Filing = {
	change_id: string;
	filed_at: string;
	activity_id: string;
	deal_id: string;
	deal_name: string;
	sender: string;
	sender_name: string | null;
	subject: string;
	checked_at: string | null;
	current_link: boolean;
};

function automaticDealFilings(user: RawBuilder<string>) {
	return sql`
		from change c
		join email e on e.activity_id = (c.record ->> 'activity_id')::uuid
		join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${user}
		join deal d on d.id = (c.record ->> 'deal_id')::uuid
		where c.table_name = 'activity_about' and c.action = 'insert'
			and c.changed_by_job = 'mail_capture'`;
}

async function readFilings(db: Transaction<DB>, userId: string, day: string) {
	const { rows } = await sql<Filing>`
		select c.id::text as change_id, c.changed_at as filed_at,
			e.activity_id, d.id as deal_id, d.name as deal_name,
			e.sender, e.sender_name, e.subject,
			(select checked_at from updates_filing_check f where f.change_id = c.id and f.user_id = m.user_id),
			exists (select from activity_about a where (a.activity_id, a.deal_id) = (e.activity_id, d.id)) as current_link
		${automaticDealFilings(sql`${userId}::uuid`)}
			and c.changed_at >= (${day}::date::timestamp at time zone 'America/Chicago')
			and c.changed_at < ((${day}::date + 1)::timestamp at time zone 'America/Chicago')
		order by c.changed_at desc, c.id desc
	`.execute(db);
	return {
		day,
		checked_count: rows.filter(({ checked_at }) => checked_at !== null).length,
		total_count: rows.length,
		filings: rows.map(({ current_link, checked_at, ...row }) => ({
			...row,
			filed_at: new Date(row.filed_at).toISOString(),
			checked_at: checked_at && new Date(checked_at).toISOString(),
			open_url: current_link
				? `/deals?deal=${row.deal_id}&email=${row.activity_id}`
				: null,
		})),
	};
}

async function checkFiling(tx: Transaction<DB>, id: string) {
	const filing = sql`${automaticDealFilings(ACTING_USER)} and c.id = ${id}::bigint`;
	const inserted = await sql<{ checked_at: string }>`
		insert into updates_filing_check (change_id, user_id)
		select c.id, m.user_id ${filing}
		on conflict (change_id, user_id) do nothing
		returning checked_at
	`.execute(tx);
	let checkedAt: string | null | undefined = inserted.rows[0]?.checked_at;
	if (!checkedAt) {
		const prior = await sql<{ checked_at: string | null }>`
			select (select checked_at from updates_filing_check f where f.change_id = c.id and f.user_id = m.user_id)
			${filing}
		`.execute(tx);
		checkedAt = prior.rows[0]?.checked_at;
	}
	return checkedAt
		? { change_id: id, checked_at: new Date(checkedAt).toISOString() }
		: null;
}

const isUpdateIds = (value: unknown): value is string[] =>
	Array.isArray(value) &&
	value.length > 0 &&
	value.length <= LIMIT &&
	value.every(isUuid);

function parseRead(body: JsonObject) {
	const request = fit(
		body,
		{ idempotency_key: isUuid, update_ids: isUpdateIds },
		["idempotency_key", "update_ids"],
	);
	if (request instanceof Refusal) return request;
	const ids = [...new Set(request.update_ids.map((id) => id.toLowerCase()))];
	return { ...request, update_ids: ids.sort() };
}

// Reading is one-way: an update already read keeps its first read time.
async function markRead(
	tx: Transaction<DB>,
	{ update_ids }: { update_ids: string[] },
) {
	const { rows } = await sql<{ id: string; read_at: string }>`
		with mine as (
			select id, read_at from home_update u
			where id = any(${update_ids}::uuid[]) and user_id = ${ACTING_USER}
				and ${homeUpdateAvailable(tx)}
			order by id
			for no key update
		), marked as (
			update home_update u set read_at = now()
			from mine where u.id = mine.id and u.read_at is null
			returning u.id, u.read_at
		)
		select mine.id, coalesce(marked.read_at, mine.read_at) as read_at
		from mine left join marked using (id)
		order by mine.id
	`.execute(tx);
	if (rows.length !== update_ids.length)
		throw new SaveRefusal(new Refusal(404, "not_found"));
	return {
		ok: true,
		updates: rows.map(({ id, read_at }) => ({
			id,
			read_at: new Date(read_at).toISOString(),
		})),
		...(await unreadCount(tx, ACTING_USER)),
	};
}

function parseReadAll(body: JsonObject) {
	return fit(body, { idempotency_key: isUuid, tab: optional(isPersonalTab) }, [
		"idempotency_key",
	]);
}

async function markAllRead(
	tx: Transaction<DB>,
	{ tab }: { tab?: PersonalTab },
) {
	const cutoff = await sql<{ cutoff: string }>`select now() as cutoff`.execute(
		tx,
	);
	const marked =
		tab === "asks"
			? undefined
			: await sql`
		with mine as (
			select u.id from home_update u
			where ${homeUpdateScope(tx, ACTING_USER, tab)} and u.read_at is null and u.created_at <= now()
			order by u.id
			for no key update
		)
		update home_update u set read_at = now()
		from mine where u.id = mine.id
	`.execute(tx);
	const asks = tab === "tour_feedback" ? 0 : await markPartnerAsksRead(tx);
	const stamp = cutoff.rows[0];
	if (!stamp) throw new Error("Missing update cutoff");
	return {
		ok: true,
		cutoff: new Date(stamp.cutoff).toISOString(),
		marked_count: Number(marked?.numAffectedRows ?? 0) + asks,
	};
}

export const updates = new Hono<
	DatabaseEnv & {
		Bindings: NextSaveEnv["Bindings"];
		Variables: Partial<PartnerSessionEnv["Variables"]>;
	}
>()
	.get("/updates", async (c) => {
		const query = parseUpdatesQuery(
			c.req.queries("tab") ?? [],
			c.req.queries("unread_only") ?? [],
			c.req.queries("before") ?? [],
			c.req.queries("attention_tier") ?? [],
		);
		if (query instanceof Refusal) return refuse(c, query);
		return answerNextRead(c, "read-updates", (db, userId) =>
			query.tab === "client_portal"
				? Promise.resolve({ available: false })
				: query.tier
					? readAttentionUpdates(
							db,
							userId,
							{ ...query, tab: query.tab, tier: query.tier },
							c.get("partnerSession")?.readOnly || c.req.queries("cover")
								? undefined
								: c.env.DATABASE_WRITER?.connectionString,
						)
					: readUpdates(db, userId, { ...query, tab: query.tab }),
		);
	})
	.get("/updates/count", async (c) => {
		const query = parseUpdatesQuery(
			[],
			[],
			[],
			c.req.queries("attention_tier") ?? [],
		);
		if (query instanceof Refusal) return refuse(c, query);
		return answerNextRead(c, "read-updates", async (db, userId) => {
			if (!query.tier) return unreadCount(db, sql`${userId}::uuid`);
			const { unread_count } = await readAttentionUpdates(
				db,
				userId,
				{ ...query, tab: undefined, tier: query.tier },
				c.get("partnerSession")?.readOnly || c.req.queries("cover")
					? undefined
					: c.env.DATABASE_WRITER?.connectionString,
			);
			return { unread_count } satisfies UpdatesCount;
		});
	})
	.get("/updates/filings", async (c) => {
		const [day, ...extra] = c.req.queries("day") ?? [];
		if (!isCalendarDate(day) || day < "0001-01-01" || extra.length)
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["day"] }),
			);
		return answerNextRead(c, "read-updates", (db, userId) =>
			readFilings(db, userId, day),
		);
	});

export const updateReads = new Hono<NextSaveEnv>()
	.post("/updates/read", (c) =>
		answerNextSave(c, "mark-updates-read", parseRead, markRead),
	)
	.post("/updates/read-all", (c) =>
		answerNextSave(c, "mark-all-updates-read", parseReadAll, markAllRead),
	)
	.post("/updates/filings/:change_id/check", async (c) => {
		const id = c.req.param("change_id");
		if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n)
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["change_id"] }),
			);
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const checked = await nextTransaction(
				writer.connectionString,
				"save",
				async (tx) => {
					await stampNextSave(tx, c.get("stamp"));
					return checkFiling(tx, id);
				},
			);
			return checked
				? c.json(checked)
				: refuse(c, new Refusal(404, "not_found"));
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	});
