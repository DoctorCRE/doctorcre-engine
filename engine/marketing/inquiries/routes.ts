import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal } from "../../answer.ts";
import { contactHolds } from "../../contact-holds.ts";
import { nextPartnerRead } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import type { NextSaveEnv } from "../../next-door.ts";
import { ACTING_USER, runNextSave } from "../../next-save.ts";
import { DATABASE_UNAVAILABLE } from "../../reader.ts";
import { SaveRefusal } from "../../save.ts";
import { isUuid } from "../../uuid.ts";
import { disputed, held, replied, responseOwners } from "./policy.ts";
import { type InquiryFacts, responseInput, responsePlan } from "./response.ts";

const listQuery = z.strictObject({
	scope: z.tuple([z.literal("response")]).optional(),
});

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

const responseEvents = sql`
	select jsonb_agg(jsonb_build_object('action', r.action, 'recorded_at', r.recorded_at,
		'detail', r.detail) order by r.revision)
	from marketing_inquiry_response r where r.inquiry_id = i.id`;

const responseFields = sql`,
	exists (select from marketing_inquiry_seen s where s.inquiry_id = i.id) as seen,
	jsonb_build_object(
		'held', ${held},
		'review', person.id is null or owners.conflict or ${disputed} or not exists (
			select from app_user u where u.id = ${ACTING_USER} and u.is_account_partner
		),
		'owner', owners.name, 'mine', owners.id = ${ACTING_USER},
		'replied', ${replied},
		'events', coalesce((${responseEvents}), '[]')
	) as policy`;

const inquiryList = (responses: boolean, id?: string) => sql<{
	inquiries: InquiryFacts[];
}>`
	${responses ? sql`with holds as materialized (${contactHolds})` : sql``}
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
		${responses ? responseFields : sql``}
	from marketing_inquiry i join inquiry_offer o on o.slug = i.offer
	join tracked_link l on l.code = i.link_code join post on post.id = i.post_id
	left join idea on idea.id = post.idea_id left join ad on ad.id = l.ad_id
	left join party person on person.id = i.party_id
	${responses ? responseOwners : sql``}
	where ${id ? sql`i.id = ${id}` : responses ? sql`not exists (select from marketing_inquiry_response r where r.inquiry_id = i.id and r.action = 'delivered')` : sql`not exists (select from marketing_inquiry_seen s where s.inquiry_id = i.id)`}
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

async function respond(c: Context<NextSaveEnv>) {
	const id = c.req.param("id")?.toLowerCase() ?? "";
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	const access = partner(c, "DATABASE_WRITER");
	if (access instanceof Response) return access;
	const input = responseInput.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!input.success) return c.json({ error: "invalid_request" }, 400);
	const { action, detail, revision } = input.data;
	try {
		const saved = await runNextSave(
			access.connectionString,
			{
				stamp: { user: access.user },
				verb: "marketing.inquiry.response",
				partnerReceipt: true,
				args: {
					inquiry_id: id,
					action,
					detail: detail ?? null,
					revision,
					idempotency_key: input.data.idempotency_key,
				},
			},
			async (tx) => {
				// Serialize competing partners, then read current restrictions and state.
				await sql`select id from marketing_inquiry where id = ${id} for update`.execute(
					tx,
				);
				const facts = (await inquiryList(true, id).execute(tx)).rows[0]
					?.inquiries[0];
				if (!facts) throw new SaveRefusal(new Refusal(404, "not_found"));
				const plan = responsePlan(facts, new Date());
				if (plan.revision !== revision || !plan.actions.includes(action))
					throw new SaveRefusal(new Refusal(409, "version_conflict"));
				if (action === "opt_out") {
					await sql`insert into do_not_contact (party_id, reason)
					select party_id, 'Opted out on inquiry response' from marketing_inquiry where id = ${id}
					on conflict (party_id) do update set until_date = null`.execute(tx);
				}
				await sql`insert into marketing_inquiry_response(inquiry_id,revision,responder_id,action,detail)
				values (${id},${revision + 1},${ACTING_USER},${action},${detail ?? null})`.execute(
					tx,
				);
				return { inquiry_id: id, revision: revision + 1 };
			},
		);
		return c.json(saved);
	} catch (error) {
		if (!(error instanceof SaveRefusal)) throw error;
		return c.json({ error: error.refusal.error }, error.refusal.status);
	}
}

async function listInquiries(db: Transaction<DB>, responses: boolean) {
	const rows =
		(await inquiryList(responses).execute(db)).rows[0]?.inquiries ?? [];
	if (!responses) return rows;
	const now = new Date();
	return rows.map(({ policy, ...request }) => ({
		...request,
		response: responsePlan({ ...request, policy }, now),
	}));
}

export const marketingInquiries = new Hono<NextSaveEnv>()
	.get("/marketing/inquiries", async (c) => {
		const access = partner(c, "DATABASE");
		if (access instanceof Response) return access;
		const query = listQuery.safeParse(c.req.queries());
		if (!query.success) return c.json({ error: "invalid_request" }, 400);
		const inquiries = await nextPartnerRead(
			access.connectionString,
			access.user,
			async (db, viewer) =>
				viewer ? listInquiries(db, query.data.scope !== undefined) : undefined,
		);
		return inquiries
			? c.json({ inquiries })
			: c.json({ error: "unauthenticated" }, 422);
	})
	.post("/marketing/inquiries/:id/seen", markSeen)
	.post("/marketing/inquiries/:id/response", respond);
