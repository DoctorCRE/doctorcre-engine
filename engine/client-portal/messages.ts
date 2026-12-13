import { sql } from "kysely";
import { isUuid } from "../uuid.ts";
import { portalBase, portalUnread, portalViewer } from "./home.ts";
import { announcePortalActivity } from "./notices.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound, readForm, redirectPortal } from "./session.ts";

const invalid = () =>
	Response.json({ error: "invalid_request" }, { status: 400 });

/** MS-2 and MS-3. One thread per deal, shared by every enrolled contact. */
export async function portalMessages(ctx: PortalRouteContext) {
	const viewer = await portalViewer(ctx);
	const deal = viewer.deals.find(({ id }) => id === ctx.deal);
	if (!deal) return portalNotFound();
	return ctx.request.method === "POST"
		? sendMessage(ctx, deal.id)
		: Response.json({ viewer, deal, ...(await readThread(ctx, deal.id)) });
}

async function readThread(
	{ db, session, request }: PortalRouteContext,
	deal: string,
) {
	const messages = await db
		.selectFrom("portal_messages")
		.select(["id", "author", "author_kind", "body", "sent_at"])
		.where("deal_id", "=", deal)
		.orderBy("sent_at")
		.orderBy("id")
		.execute();
	const access = await db
		.selectNoFrom([
			portalUnread(deal).as("unread"),
			sql<boolean>`portal_can_write(${deal})`.as("writable"),
			(session.kind === "client"
				? db
						.selectFrom("portal_message_seen")
						.select("last_seen_at")
						.where("deal_id", "=", deal)
				: sql<null>`null`
			).as("last_seen_at"),
		])
		.executeTakeFirstOrThrow();
	const writable = session.kind === "client" && access.writable;
	// MS-7. Only a real client read moves the marker, and only while the deal takes writes.
	if (writable && request.method === "GET")
		await sql`
			insert into portal_message_seen (deal_id, party_id) values (${deal}, portal_session_party())
			on conflict (deal_id, party_id) do update set last_seen_at = statement_timestamp()`.execute(
			db,
		);
	return {
		last_seen_at: access.last_seen_at,
		unread: access.unread,
		messages,
		composer: writable
			? { csrf: session.csrf, idempotency_key: crypto.randomUUID() }
			: null,
	};
}

async function sendMessage(ctx: PortalRouteContext, deal: string) {
	const form = await readForm(ctx.request);
	const body = form?.get("body");
	const key = form?.get("idempotency_key");
	if (typeof body !== "string" || !/\S/.test(body) || !isUuid(key))
		return invalid();
	const { rows } = await sql<{
		message_id: string;
		activity_id: string;
		created: boolean;
	}>`
		select message_id, activity_id, created
		from portal_send_message(${ctx.session.digest}, ${deal}, ${body.replace(/\r\n?/g, "\n")}, ${key})`.execute(
		ctx.db,
	);
	const sent = rows[0];
	if (!sent) return portalNotFound();
	return {
		response: redirectPortal(`/deals/${deal}/messages`),
		afterCommit: () =>
			sent.created
				? announcePortalActivity(ctx.env, sent.activity_id)
				: Promise.resolve(),
	};
}

/** MS-6. The emailed link names a message, never a credential, and lands on its thread. */
export async function portalMessageLink(ctx: PortalRouteContext) {
	const message = await ctx.db
		.selectFrom("portal_messages")
		.select("deal_id")
		.where("id", "=", ctx.id ?? "")
		.executeTakeFirst();
	return message?.deal_id
		? redirectPortal(`${portalBase(ctx)}/deals/${message.deal_id}/messages`)
		: portalNotFound();
}
