import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal } from "../../answer.ts";
import type { JsonObject } from "../../database.d.ts";
import { nextPartnerRead } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import type { NextSaveEnv } from "../../next-door.ts";
import { ACTING_USER, runNextSave } from "../../next-save.ts";
import { DATABASE_UNAVAILABLE } from "../../reader.ts";
import { SaveRefusal } from "../../save.ts";
import { isUuid } from "../../uuid.ts";

const seenBody = z.strictObject({
	idempotency_key: z
		.string()
		.refine(isUuid)
		.transform((id) => id.toLowerCase()),
});

// Matches are recomputed at read time, so a merge or a new contact shows at once.
const matches = sql`select coalesce(jsonb_agg(jsonb_build_object(
	'party_id', m.party_id, 'name', p.name, 'matched_on', m.matched_on
) order by p.name, m.party_id, m.matched_on), '[]')
from (
	select party_id, 'email' as matched_on from party_email where address = i.email
	union select party_id, 'phone' from party_phone where number = i.phone
) m join party p on p.id = m.party_id`;

const unseenInquiries = sql<{ inquiries: JsonObject[] }>`
	select coalesce(jsonb_agg(to_jsonb(r) order by r.received_at desc, r.id desc), '[]') as inquiries
	from (select i.id, i.received_at,
		jsonb_build_object('slug', o.slug, 'label', o.label) as offer,
		jsonb_build_object('post_id', i.post_id, 'platform', post.platform, 'post_name', idea.angle,
			'ad_id', l.ad_id, 'ad_name', ad.name) as source,
		i.outcome,
		case when i.outcome <> 'needs_review'
			then jsonb_build_object('party_id', person.id, 'name', person.name) end as party,
		case when i.outcome = 'needs_review' then (${matches}) else '[]' end as matches,
		i.name, i.email, i.phone, i.practice_name, i.practice_type, i.city, i.timing, i.note,
		i.heard_about, i.brief_opt_in, i.sms_opt_in
	from marketing_inquiry i join inquiry_offer o on o.slug = i.offer
	join tracked_link l on l.code = i.link_code join post on post.id = i.post_id
	left join idea on idea.id = post.idea_id left join ad on ad.id = l.ad_id
	left join party person on person.id = i.party_id
	where not exists (select from marketing_inquiry_seen s where s.inquiry_id = i.id)
	order by i.received_at desc, i.id desc
	limit 200) r`;

function partner(
	c: Context<NextSaveEnv>,
	binding: "DATABASE" | "DATABASE_WRITER",
) {
	const database = c.env?.[binding];
	if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
	const user = c.get("stamp")?.user;
	if (!user) return c.json({ error: "unauthenticated" }, 422);
	return { connectionString: database.connectionString, user };
}

async function seenRow(tx: Transaction<DB>, inquiryId: string) {
	const inquiry = await tx
		.selectFrom("marketing_inquiry")
		.select("id")
		.where("id", "=", inquiryId)
		.executeTakeFirst();
	if (!inquiry) throw new SaveRefusal(new Refusal(404, "not_found"));
	await tx
		.insertInto("marketing_inquiry_seen")
		.values({ inquiry_id: inquiryId, seen_by_user_id: ACTING_USER })
		.onConflict((conflict) => conflict.column("inquiry_id").doNothing())
		.execute();
	return tx
		.selectFrom("marketing_inquiry_seen as s")
		.innerJoin("app_user as u", "u.id", "s.seen_by_user_id")
		.select(["s.inquiry_id", "u.slug as seen_by", "s.seen_at"])
		.where("s.inquiry_id", "=", inquiryId)
		.executeTakeFirstOrThrow();
}

async function markSeen(c: Context<NextSaveEnv>) {
	const id = c.req.param("id") ?? "";
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	const access = partner(c, "DATABASE_WRITER");
	if (access instanceof Response) return access;
	const body = seenBody.safeParse(await c.req.json().catch(() => undefined));
	if (!body.success) return c.json({ error: "invalid_request" }, 400);
	const inquiryId = id.toLowerCase();
	try {
		const { replayed: _replayed, ...seen } = await runNextSave(
			access.connectionString,
			{
				stamp: { user: access.user },
				verb: "marketing.inquiry.seen",
				args: {
					idempotency_key: body.data.idempotency_key,
					inquiry_id: inquiryId,
				},
				partnerReceipt: true,
			},
			(tx) => seenRow(tx, inquiryId),
		);
		return c.json(seen);
	} catch (error) {
		if (!(error instanceof SaveRefusal)) throw error;
		if (error.refusal.error === "actor_not_provisioned")
			return c.json({ error: "unauthenticated" }, 422);
		return c.json({ error: error.refusal.error }, error.refusal.status);
	}
}

export const marketingInquiries = new Hono<NextSaveEnv>()
	.get("/marketing/inquiries", async (c) => {
		const access = partner(c, "DATABASE");
		if (access instanceof Response) return access;
		const inquiries = await nextPartnerRead(
			access.connectionString,
			access.user,
			async (db, viewer) =>
				viewer
					? (await unseenInquiries.execute(db)).rows[0]?.inquiries
					: undefined,
		);
		return inquiries
			? c.json({ inquiries })
			: c.json({ error: "unauthenticated" }, 422);
	})
	.post("/marketing/inquiries/:id/seen", markSeen);
