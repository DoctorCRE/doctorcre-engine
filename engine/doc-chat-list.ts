import type { Context, Env } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DocConversation, DocConversationList } from "../shared/doc.ts";
import type { Refusal } from "./answer.ts";
import type { DB } from "./next-database.d.ts";
import type { PartnerSession } from "./partner-auth.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

type DocTransaction = Transaction<DB>;

type ChatReject = (
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
) => never;

export type Conversation = Required<DocConversation> & {
	custom_title: string | null;
	pinned_at: string | null;
	archived_at: string | null;
	last_message_at: string;
	state: "working" | "waiting_ok" | null;
};

export type DocChatListPorts<E extends Env> = {
	reject: ChatReject;
	transact: <T>(
		c: Context<E>,
		action: (tx: DocTransaction) => Promise<T>,
	) => Promise<T>;
	recordDocTurnChange: (tx: DocTransaction, id: string) => void;
	branchHistory: (id: string | RawBuilder<unknown>) => RawBuilder<unknown>;
	branchTurnFilter: RawBuilder<unknown>;
	turnsOnBranch: RawBuilder<unknown>;
	actingUser: RawBuilder<string>;
};

export const firstTurn = sql`select id, question from doc_turn
	where conversation_id = c.id and owner_user_id = c.owner_user_id
	order by position limit 1`;

export const conversationTitleLength = 80;
export const chatManagementFields = sql`c.title as custom_title,
	to_jsonb(c.pinned_at) #>> '{}' as pinned_at,
	to_jsonb(c.archived_at) #>> '{}' as archived_at`;
export const conversationTitle = sql`coalesce(c.title,
	case when length(first.question) <= ${conversationTitleLength} then first.question
	else coalesce(
		substring(left(first.question, ${conversationTitleLength + 1}) from '^(.+?[.!?])[[:space:]]'),
		substring(left(first.question, ${conversationTitleLength + 1}) from '^(.*[^[:space:]])[[:space:]]'),
		left(first.question, ${conversationTitleLength})
	) end) as title`;

export const chatPageSize = 30;
export const chatTitle = z.strictObject({
	title: z
		.string()
		.trim()
		.refine((title) => [...title].length <= 120 && !title.includes("\0"))
		.transform((title) => title || null)
		.nullable(),
});

export function createDocChatListHandlers<E extends Env>({
	reject,
	transact,
	recordDocTurnChange,
	branchHistory,
	branchTurnFilter,
	turnsOnBranch,
	actingUser,
}: DocChatListPorts<E>) {
	const latestTurn = (
		conversation: string | RawBuilder<unknown>,
	) => sql`select id, created_at, state, answer from doc_turn
		where conversation_id = ${conversation} and owner_user_id = ${actingUser}
			and not cancelled_while_waiting
		order by position desc limit 1`;

	function changeChat<T>(
		shape: z.ZodType<T>,
		set: (body: T) => RawBuilder<unknown>,
	) {
		return async (c: Context<E>) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			const body: unknown = await c.req.json().catch(() => null);
			if (!isArguments(body)) return reject(400, "invalid_json");
			const parsed = shape.safeParse(body);
			if (!parsed.success)
				return reject(
					400,
					"invalid_field_value",
					parsed.error.issues.flatMap((issue) =>
						issue.code === "unrecognized_keys"
							? issue.keys
							: issue.path.map(String),
					),
				);
			return c.json(
				await transact(c, async (tx) => {
					const {
						rows: [chat],
					} = await sql<{ id: string; turn_id: string | null }>`
						update doc_conversation c set ${set(parsed.data)}
						where c.id = ${id} and c.owner_user_id = ${actingUser}
						returning c.id, (select id from (${latestTurn(sql`c.id`)}) latest) as turn_id
					`.execute(tx);
					if (!chat) return reject(404, "not_found");
					if (chat.turn_id) recordDocTurnChange(tx, chat.turn_id);
					return { id: chat.id };
				}),
			);
		};
	}

	// A search hit carries into each fork that keeps the matching turn.
	const chatSearch = (pattern: string) => sql`
		matching_turns(chat_id, position) as (
			select conversation_id, position from doc_turn
			where owner_user_id = ${actingUser} and state <> 'cancelled'
				and (question ilike ${pattern} or answer ->> 'text' ilike ${pattern})
			union
			select child.id, m.position
			from matching_turns m
			join doc_turn anchor on anchor.conversation_id = m.chat_id and anchor.position > m.position
			join doc_conversation child on child.forked_from_turn_id = anchor.id
				and child.owner_user_id = anchor.owner_user_id
			where child.owner_user_id = ${actingUser}
		),
		matching_chats(id) as (
			select chat_id from matching_turns
			union
			select id from doc_conversation where owner_user_id = ${actingUser} and title ilike ${pattern}
		),`;

	function chatVisibility(session: PartnerSession, id: RawBuilder<unknown>) {
		return session?.readOnly
			? sql`and not exists (
					${branchHistory(id)}
					select ${turnsOnBranch} and t.context ? 'home_note'
				)`
			: sql``;
	}

	async function chatCursor(
		tx: DocTransaction,
		before: string,
		visibility: RawBuilder<unknown>,
	) {
		if (!isUuid(before)) return reject(404, "not_found");
		const {
			rows: [anchor],
		} = await sql<{ created_at: string; pinned_at: string | null }>`
			select latest.created_at::text as created_at, c.pinned_at::text as pinned_at
			from doc_conversation c
			cross join lateral (${latestTurn(sql`c.id`)}) latest
			where c.owner_user_id = ${actingUser} and c.id = ${before} ${visibility}
		`.execute(tx);
		if (!anchor) return reject(404, "not_found");
		return sql`and (
			chat.pinned_at is not null, coalesce(chat.pinned_at, '-infinity'), latest.created_at, chat.id
		) < (
			${anchor.pinned_at !== null}, ${anchor.pinned_at ?? "-infinity"}::timestamptz,
			${anchor.created_at}::timestamptz, ${before}::uuid
		)`;
	}

	async function listChats(
		tx: DocTransaction,
		{
			before,
			ids: requestedIds,
			archived,
			q,
		}: Record<string, string | undefined>,
		session: PartnerSession,
	): Promise<
		Omit<DocConversationList, "conversations"> & {
			conversations: (Conversation & { unseen: boolean })[];
		}
	> {
		const ids = requestedIds?.split(",");
		if (
			ids &&
			(ids.length > chatPageSize ||
				ids.some((id) => !isUuid(id)) ||
				before !== undefined)
		)
			return reject(400, "invalid_field_value", ["ids"]);
		const query = q?.trim();
		if (query && ([...query].length > 200 || query.includes("\0")))
			return reject(400, "invalid_field_value", ["q"]);
		const pattern = query && `%${query.replace(/[\\%_]/g, "\\$&")}%`;
		const selected = ids
			? sql`and chat.id = any(${ids}::uuid[])`
			: archived === "1" || archived === "true"
				? sql`and chat.archived_at is not null`
				: sql`and chat.archived_at is null`;
		const cursor =
			before === undefined
				? sql``
				: await chatCursor(tx, before, chatVisibility(session, sql`c.id`));
		// Limit conversations to the visible page before computing titles and branch status.
		const { rows } = await sql<Conversation & { unseen: boolean }>`
			with recursive ${pattern ? chatSearch(pattern) : sql``} page as materialized (
				select chat.id, chat.owner_user_id, chat.created_at, chat.forked_from_turn_id,
					chat.title, chat.pinned_at, chat.archived_at, chat.seen_at,
					latest.created_at as latest_created_at,
					latest.state as latest_state,
					latest.answer as latest_answer
				from doc_conversation chat
				cross join lateral (${latestTurn(sql`chat.id`)}) latest
				where chat.owner_user_id = ${actingUser} ${cursor} ${selected}
					${chatVisibility(session, sql`chat.id`)}
					${pattern ? sql`and chat.id in (select id from matching_chats)` : sql``}
				order by chat.pinned_at desc nulls last, latest.created_at desc, chat.id desc
				limit ${chatPageSize + 1}
			),
			branch(root_id, chat_id, before_position, fork) as (
				select id, id, null::integer, forked_from_turn_id
				from page
				union all
				select b.root_id, c.id, anchor.position, c.forked_from_turn_id
				from branch b
				join doc_turn anchor on anchor.id = b.fork
				join doc_conversation c on c.id = anchor.conversation_id
				where b.fork is not null and c.owner_user_id = ${actingUser}
			),
			branch_status as (
				select b.root_id as id, max(coalesce(t.answered_at, t.created_at)) as latest_answered_at,
					bool_or(t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object') as waiting_ok
				from branch b
				join doc_turn t on t.conversation_id = b.chat_id
				where ${branchTurnFilter} and t.state = 'answered'
				group by b.root_id
			)
			select c.id, to_jsonb(c.created_at) #>> '{}' as created_at,
				${conversationTitle}, ${chatManagementFields},
				to_jsonb(c.latest_created_at) #>> '{}' as last_message_at,
				b.latest_answered_at is not null and
					(c.seen_at is null or b.latest_answered_at > c.seen_at) as unseen,
				case when c.latest_state in ('queued', 'working', 'waiting') then 'working'
					when c.latest_answer ->> 'kind' = 'clarification' or b.waiting_ok then 'waiting_ok'
				end as state
			from page c
			cross join lateral (${firstTurn}) first
			left join branch_status b on b.id = c.id
			order by c.pinned_at desc nulls last, c.latest_created_at desc, c.id desc
		`.execute(tx);
		return {
			conversations: rows.slice(0, chatPageSize),
			next_before: rows[chatPageSize]
				? (rows[chatPageSize - 1]?.id ?? null)
				: null,
		};
	}

	async function lockChat(tx: DocTransaction, id: string) {
		const { rows } = await sql`select id from doc_conversation
			where id = ${id} and owner_user_id = ${actingUser} for no key update`.execute(
			tx,
		);
		if (!rows.length) reject(404, "not_found");
	}

	return {
		latestTurn,
		chatVisibility,
		changeChat,
		listChats,
		lockChat,
	};
}
