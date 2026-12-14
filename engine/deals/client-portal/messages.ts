import { sql } from "kysely";
import { sendMessageNotices } from "../../client-portal/notices.ts";
import { nextTransaction } from "../../next-connection.ts";
import {
	notFound,
	type PartnerPortalContext,
	partnerPortalRequest,
	readJson,
	unavailable,
} from "./access.ts";

type ThreadMessage = {
	id: string;
	author: string | null;
	author_party_id: string | null;
	author_kind: "client" | "broker";
	body: string;
	sent_at: string;
};

/** Each contact who wrote since the last partner message, once, so differing replies all get an answer. */
function awaitingReply(messages: ThreadMessage[]) {
	const answered = messages.findLastIndex(
		({ author_kind }) => author_kind === "broker",
	);
	const waiting = new Map<string, string>();
	for (const { author_party_id, author } of messages.slice(answered + 1))
		if (author_party_id && !waiting.has(author_party_id))
			waiting.set(author_party_id, author ?? "");
	return [...waiting.values()];
}

/** MS-1. The client thread and the names the "Visible to" line shows. */
export async function partnerThread(connection: string, deal: string) {
	const thread = await nextTransaction(connection, "save", async (tx) => {
		const { rows: visibleTo } = await sql<{ name: string }>`
			select p.name from portal_enrollment e
			join portal_contact c on c.party_id = e.party_id and c.revoked_at is null
			join party p on p.id = e.party_id
			where e.deal_id = ${deal} and e.revoked_at is null
			order by p.name, p.id`.execute(tx);
		const { rows: messages } = await sql<ThreadMessage>`
			select m.id, p.name as author, m.author_party_id,
				case when m.author_user_id is null then 'client' else 'broker' end as author_kind,
				m.body, m.sent_at
			from portal_message m left join party p on p.id = coalesce(m.author_party_id, m.author_user_id)
			where m.deal_id = ${deal}
			order by m.sent_at, m.id`.execute(tx);
		return { visible_to: visibleTo.map(({ name }) => name), messages };
	});
	return { ...thread, awaiting_reply: awaitingReply(thread.messages) };
}

/** MS-5. The message and its Activity row commit together; client notices follow the commit. */
export function sendPartnerMessage(
	connection: string,
	deal: string,
	user: string,
	body: string,
) {
	return nextTransaction(connection, "save", async (tx) => {
		await sql`select set_config('engine.user_id', ${user}, true)`.execute(tx);
		const { rows } = await sql<{ id: string }>`
			with entry as (
				insert into activity (kind, happened_at, summary)
				select 'note', statement_timestamp(), 'Sent a client portal message' from deal where id = ${deal}
				returning id
			), about as (
				insert into activity_about (activity_id, deal_id) select id, ${deal} from entry
			)
			insert into portal_message (deal_id, author_user_id, body, activity_id)
			select ${deal}, ${user}, ${body}, id from entry
			returning id`.execute(tx);
		return rows[0]?.id;
	});
}

export async function partnerPortalMessages(c: PartnerPortalContext) {
	const portal = partnerPortalRequest(c);
	if (!portal) return unavailable(c);
	c.header("Cache-Control", "private, no-store");
	const action = c.req.path.split("/client-portal/messages/")[1];
	if (c.req.method === "GET" && action === "thread")
		return c.json(await partnerThread(portal.connection, portal.deal));
	if (c.req.method !== "POST" || action !== "send") return notFound(c);
	const body = (await readJson(c)).get("body");
	if (typeof body !== "string" || !/\S/.test(body))
		return c.json({ error: "invalid_request" }, 400);
	const id = await sendPartnerMessage(
		portal.connection,
		portal.deal,
		portal.user,
		body.replace(/\r\n?/g, "\n"),
	);
	if (!id) return notFound(c);
	c.executionCtx.waitUntil(
		sendMessageNotices(c.env, id).catch(() => {
			console.warn("Portal message notice unavailable");
		}),
	);
	return c.json({ id }, 201);
}
