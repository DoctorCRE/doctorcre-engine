import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { isoMillis } from "../answer.ts";
import {
	displayedEarlierEmailText,
	readHomeEmailThread,
	sourceInMailbox,
} from "../home-email-thread.ts";
import type { DB } from "../next-database.d.ts";
import { isUuid } from "../uuid.ts";

const PAGE_SIZE = 20;
const fields = z.enum(["message", "earlier_text", "summary"]);
const cursorShape = z.object({
	at: z.iso.datetime({ precision: 6 }),
	activity_id: z.string().refine(isUuid),
	field: fields,
	occurrence: z.int().min(1).max(1_000_000_000),
});
type FindCursor = z.infer<typeof cursorShape>;

export const activityFindQuery = z
	.string()
	.trim()
	.min(1)
	.max(120)
	.refine((query) => !query.includes("\0"));

export function decodeActivityFindCursor(value: string) {
	if (value.length > 300 || !z.base64url().safeParse(value).success)
		return null;
	try {
		const json: unknown = JSON.parse(
			Buffer.from(value, "base64url").toString(),
		);
		const parsed = cursorShape.safeParse(json);
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

type ActivityField = {
	activity_id: string;
	kind: "email" | "note" | "call";
	happened_at: string;
	field: z.infer<typeof fields>;
	text: string;
	revision: string;
};

async function activityFields(
	db: Transaction<DB>,
	userId: string,
	deal: string,
	activity?: string,
) {
	const byId = activity ? sql`and a.id = ${activity}` : sql``;
	// Only open conversations with a possible duplicate. The thread reader chooses the display copy.
	const { rows: conversations } = await sql<{
		source_id: string;
		filed_ids: string[];
	}>`
		select min(e.activity_id::text) as source_id, array_agg(e.activity_id) as filed_ids
		from activity_about ab
		join activity a on a.id = ab.activity_id
		join email e on e.activity_id = a.id
		join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${userId}
		where ab.deal_id = ${deal} ${byId}
			and exists (
				select from email other
				join activity sent on sent.id = other.activity_id
				join email_mailbox mailbox on mailbox.activity_id = other.activity_id and mailbox.user_id = m.user_id
				where other.conversation_id = e.conversation_id and other.activity_id <> e.activity_id
					and other.sender = e.sender and other.subject = e.subject and sent.happened_at = a.happened_at
			)
		group by e.conversation_id
	`.execute(db);
	const suppressed: string[] = [];
	for (const { source_id, filed_ids } of conversations) {
		const { thread } = await readHomeEmailThread(db, userId, source_id);
		const displayed = new Set(thread.map(({ activity_id }) => activity_id));
		for (const id of filed_ids) {
			if (!displayed.has(id)) suppressed.push(id);
		}
	}

	return sql`
		select a.id as activity_id, a.kind, a.happened_at, source.field, source.text
		from activity_about ab join activity a on a.id = ab.activity_id
		left join email e on e.activity_id = a.id
		cross join lateral (values
			('message', coalesce(e.authored, e.body)),
			('earlier_text', ${displayedEarlierEmailText(sql.ref("e.history"))}),
			('summary', case when a.kind in ('note', 'call') then a.summary end)
		) source(field, text)
		where ab.deal_id = ${deal}
			and (a.kind in ('note', 'call') or (a.kind = 'email'
				and ${sourceInMailbox(sql.ref("a.id"), userId, { requireMailbox: true })}))
			and source.text is not null
			and a.id <> all(${suppressed}::uuid[])
			${byId}
	`;
}

const revision = sql`encode(sha256(convert_to(source.text, 'UTF8')), 'hex')`;
const happenedAt = isoMillis(sql.ref("source.happened_at"));
const cursorTime = sql`to_char(source.happened_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export async function readDealActivityMatches(
	db: Transaction<DB>,
	userId: string,
	{
		deal,
		query,
		cursor,
	}: { deal: string; query: string; cursor: FindCursor | null },
) {
	if (
		!(await db
			.selectFrom("deal")
			.select("id")
			.where("id", "=", deal)
			.executeTakeFirst())
	)
		return null;
	const firstOccurrence = cursor
		? sql`case when (source.happened_at, source.activity_id, source.field) =
			(${cursor.at}::timestamptz, ${cursor.activity_id}::uuid, ${cursor.field})
			then ${cursor.occurrence}::int + 1 else 1 end`
		: sql`1`;
	const length = Array.from(query).length;
	const { rows } = await sql<
		Omit<ActivityField, "text"> & {
			at: string;
			occurrence: number;
			offset: number;
			excerpt: string;
		}
	>`
		with candidates as materialized (
			select source.*, ${firstOccurrence} as first_occurrence
			from (${await activityFields(db, userId, deal)}) source
			where regexp_instr(source.text, ${query}, 1, ${firstOccurrence}, 0, 'iq') > 0
				${
					cursor
						? sql`and (source.happened_at, source.activity_id, source.field) <=
					(${cursor.at}::timestamptz, ${cursor.activity_id}::uuid, ${cursor.field})`
						: sql``
				}
			order by source.happened_at desc, source.activity_id desc, source.field desc
			limit ${PAGE_SIZE + 1}
		)
		select source.activity_id, source.kind, ${happenedAt} as happened_at, ${cursorTime} as at,
			source.field, ${revision} as revision, n.occurrence, hit.position - 1 as offset,
			substring(source.text from greatest(1, hit.position - 60)
				for least(60, hit.position - 1) + ${length}::int + 60) as excerpt
		from candidates source
		cross join lateral generate_series(source.first_occurrence, source.first_occurrence + ${PAGE_SIZE}::int) n(occurrence)
		cross join lateral (select regexp_instr(source.text, ${query}, 1, n.occurrence, 0, 'iq')) hit(position)
		where hit.position > 0
		order by source.happened_at desc, source.activity_id desc, source.field desc, n.occurrence
		limit ${PAGE_SIZE + 1}
	`.execute(db);
	const page = rows.slice(0, PAGE_SIZE);
	const last = rows.length > PAGE_SIZE ? page.at(-1) : undefined;
	return {
		matches: page.map(
			({
				activity_id,
				kind,
				happened_at,
				excerpt,
				field,
				revision,
				occurrence,
				offset,
			}) => ({
				activity_id,
				kind,
				happened_at,
				excerpt,
				match: { field, occurrence, offset, length, revision },
			}),
		),
		next_cursor: last
			? Buffer.from(
					JSON.stringify({
						at: last.at,
						activity_id: last.activity_id,
						field: last.field,
						occurrence: last.occurrence,
					} satisfies FindCursor),
				).toString("base64url")
			: null,
	};
}

export async function readDealActivityMatchSource(
	db: Transaction<DB>,
	userId: string,
	{ deal, activity }: { deal: string; activity: string },
) {
	const { rows } = await sql<ActivityField>`
		select source.activity_id, source.kind, ${happenedAt} as happened_at,
			source.field, source.text, ${revision} as revision
		from (${await activityFields(db, userId, deal, activity)}) source
		order by source.field desc
	`.execute(db);
	const first = rows[0];
	return first
		? {
				activity_id: first.activity_id,
				kind: first.kind,
				happened_at: first.happened_at,
				fields: rows.map(({ field, text, revision }) => ({
					field,
					text,
					revision,
				})),
			}
		: null;
}
