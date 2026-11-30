import { Hono } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { answerNextRead, Refusal, refuse } from "./answer.ts";
import { isCalendarDate } from "./calendar-date.ts";
import type { JsonObject } from "./database.d.ts";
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
import type { DatabaseEnv } from "./reader.ts";
import { fit, isInstant, isUuid, optional } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

const LIMIT = 100;

type PersonalTab = "tour_feedback" | "asks";
type UpdatesTab = PersonalTab | "client_portal";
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
};

function parseUpdatesQuery(
	tabs: string[],
	filters: string[],
	cursors: string[],
) {
	const [tab] = tabs;
	const [unread] = filters;
	const [cursor] = cursors;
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
	if (cursors.length > 1) return invalid("before");
	const unreadOnly = unread === "true";
	const scope = `${tab ?? "all"}~${unreadOnly ? "unread" : "all"}`;
	const paged =
		tab !== undefined || unread !== undefined || cursor !== undefined;
	const query = { tab, unreadOnly, scope, paged };
	if (cursor === undefined) return query;
	const [cursorTab, cursorFilter, time, id, ...extra] = cursor.split("~");
	if (
		`${cursorTab}~${cursorFilter}` !== scope ||
		!isInstant(time) ||
		!isUuid(id) ||
		extra.length
	)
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
	};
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

export const updates = new Hono<DatabaseEnv>()
	.get("/updates", async (c) => {
		const query = parseUpdatesQuery(
			c.req.queries("tab") ?? [],
			c.req.queries("unread_only") ?? [],
			c.req.queries("before") ?? [],
		);
		if (query instanceof Refusal) return refuse(c, query);
		return answerNextRead(c, "read-updates", (db, userId) =>
			query.tab === "client_portal"
				? Promise.resolve({ available: false })
				: readUpdates(db, userId, { ...query, tab: query.tab }),
		);
	})
	.get("/updates/count", (c) =>
		answerNextRead(c, "read-updates", (db, userId) =>
			unreadCount(db, sql`${userId}::uuid`),
		),
	)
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
