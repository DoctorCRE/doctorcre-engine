import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	resendPortalInvite,
	retryableNotice,
	retryPortalNotice,
	sendPortalInvite,
} from "../../client-portal/notices.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import { isUuid } from "../../uuid.ts";
import {
	notFound,
	type PartnerPortalContext,
	partnerPortalRequest,
	readJson,
	unavailable,
} from "./access.ts";
import { websiteParityDraft } from "./websites-parity.ts";

/**
 * SH-3 live kinds follow their row; SH-4 pinned kinds name one exact version.
 * A client copy is absent: it reaches the portal only through its revalidated portal release.
 */
const releasable = {
	deal_summary: (deal: string, subject: string) =>
		sql`select id from deal where id = ${subject} and id = ${deal}`,
	next_step: (deal: string, subject: string) =>
		sql`select id from next_step where id = ${subject} and deal_id = ${deal} and status = 'open'`,
	critical_date: (deal: string, subject: string) =>
		sql`select id from critical_date where id = ${subject} and deal_id = ${deal}`,
	document_version: (deal: string, subject: string) =>
		sql`select id from document where id = ${subject} and deal_id = ${deal}`,
	property: (deal: string, subject: string) =>
		sql`select property_id as id from deal_property where deal_id = ${deal} and property_id = ${subject}`,
	tour_revision: (deal: string, subject: string) =>
		sql`select r.id from portal_tour_revision r join tour_plan p on p.id = r.tour_plan_id
			where r.id = ${subject} and p.deal_id = ${deal}`,
};
type ReleaseKind = keyof typeof releasable;
const isReleaseKind = (value: unknown): value is ReleaseKind =>
	typeof value === "string" && Object.hasOwn(releasable, value);

const propertyCosts = z.number().nonnegative().transform(String).nullish();
const propertyFacts = z.object({
	base_rent_psf_year: propertyCosts,
	estimated_opex_psf_year: propertyCosts,
	rentable_sq_ft: z.int32().positive().nullish(),
	cost_as_of_on: z.iso.date().nullish(),
	build_out_contribution: z.string().nullish(),
	parking_summary: z.string().nullish(),
	space_notes: z.string().nullish(),
	suite_label: z.string().nullish(),
});

type Stamp = { connection: string; deal: string; user: string };

function asPartner<T>(
	{ connection, user }: Stamp,
	run: Parameters<typeof nextTransaction<T>>[2],
) {
	return nextTransaction(connection, "save", async (tx) => {
		await sql`select set_config('engine.user_id', ${user}, true)`.execute(tx);
		return run(tx);
	});
}

/** Everything the partner tab needs to enroll contacts and choose what the client sees. */
function sharingState(stamp: Stamp) {
	const { deal } = stamp;
	return asPartner(stamp, async (tx) => {
		const { rows: contacts } = await sql<{
			party_id: string;
			name: string;
			emails: { id: string; address: string }[];
			email_id: string | null;
			enrolled: boolean;
			invited_at: string | null;
			last_email_at: string | null;
			last_email_kind: string | null;
			last_email_status: string | null;
			last_sign_in_at: string | null;
			failed_notices: {
				count: number;
				notices: { id: string; kind: string }[];
			};
		}>`
			select p.id as party_id, p.name,
				coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'address', e.address) order by e.is_primary desc, e.address)
					from party_email e where e.party_id = p.id), '[]') as emails,
				c.email_id,
				e.id is not null as enrolled,
				(select max(sent_at) from portal_mail_delivery
					where (deal_id, party_id) = (e.deal_id, e.party_id) and kind = 'invite') as invited_at,
				latest.email_at as last_email_at, latest.kind as last_email_kind, latest.status as last_email_status,
				sign_in.last_sign_in_at,
				(select jsonb_build_object('count', count(*),
					'notices', coalesce(jsonb_agg(jsonb_build_object('id', delivery.id, 'kind', delivery.kind)
						order by delivery.attempted_at, delivery.id), '[]'::jsonb))
					from portal_mail_delivery delivery
					where (delivery.deal_id, delivery.party_id) = (e.deal_id, e.party_id) and ${retryableNotice}) as failed_notices
			from party p
			left join portal_contact c on c.party_id = p.id
			left join portal_enrollment e on (e.deal_id, e.party_id) = (${deal}, c.party_id)
				and e.revoked_at is null and c.revoked_at is null
			left join (
				select s.party_id, max(s.created_at) as last_sign_in_at
				from portal_session s join portal_enrollment enrolled on enrolled.party_id = s.party_id
				where enrolled.deal_id = ${deal} and enrolled.revoked_at is null and s.kind = 'client'
				group by s.party_id
			) sign_in on sign_in.party_id = e.party_id
			left join lateral (
				select coalesce(sent_at, attempted_at) as email_at, kind, status
				from portal_mail_delivery
				where party_id = e.party_id and (deal_id = e.deal_id or deal_id is null)
				order by attempted_at desc, id desc limit 1
			) latest on true
			where p.id in (select party_id from deal_party where deal_id = ${deal} and role in ('client', 'client_contact'))
			order by p.name, p.id`.execute(tx);
		const releases = await tx
			.selectFrom("portal_release")
			.select(["id", "kind", "subject_id", "released_at"])
			.where("deal_id", "=", deal)
			.where("withdrawn_at", "is", null)
			.orderBy("released_at")
			.orderBy("id")
			.execute();
		const { rows: shareable } = await sql<{
			kind: ReleaseKind | "client_copy";
			subject_id: string;
			label: string;
			due_on: string | null;
		}>`
			select 'deal_summary' as kind, id as subject_id, 'Where things stand' as label, null::date as due_on from deal where id = ${deal}
			union all select 'next_step', id, what, due_on from next_step where deal_id = ${deal} and status = 'open'
			union all select 'critical_date', id, kind, due_on from critical_date where deal_id = ${deal} and status not in ('dropped', 'passed')
			union all select 'document_version', id, name, null from document where deal_id = ${deal}
			union all select 'client_copy', id, 'Client copy', released_at::date from playbook_snapshot where deal_id = ${deal} and released_at is not null
			union all select 'property', p.id, coalesce(p.name, p.address), null
				from deal_property dp join property p on p.id = dp.property_id where dp.deal_id = ${deal}
			order by 1, 4 nulls last, 3, 2`.execute(tx);
		const draft = await websiteParityDraft(tx, deal).executeTakeFirst();
		return {
			contacts,
			releases,
			shareable,
			website_parity_revision: draft?.revision ?? null,
		};
	});
}

/**
 * SH-1. Enrolls one client or client-contact party on this deal with one of its own emails.
 * A mailbox that already belongs to another portal contact is refused (DB-2).
 */
export function enrollContact(
	stamp: Stamp,
	party: string,
	email: string,
): Promise<"enrolled" | "not_found" | "mailbox_taken"> {
	return asPartner(stamp, async (tx) => {
		const role = await tx
			.selectFrom("deal_party")
			.innerJoin("party_email", "party_email.party_id", "deal_party.party_id")
			.select("deal_party.role")
			.where("deal_party.deal_id", "=", stamp.deal)
			.where("deal_party.party_id", "=", party)
			.where("deal_party.role", "in", ["client", "client_contact"])
			.where("party_email.id", "=", email)
			.orderBy("deal_party.role")
			.executeTakeFirst();
		if (!role) return "not_found";
		const { rows } = await sql<{ party_id: string }>`
			select c.party_id from portal_contact c join party_email e on e.id = c.email_id
			where c.party_id <> ${party} and lower(e.address) = (select lower(address) from party_email where id = ${email})`.execute(
			tx,
		);
		if (rows.length) return "mailbox_taken";
		await sql`
			insert into portal_contact (party_id, email_id) values (${party}, ${email})
			on conflict (party_id) do update set email_id = excluded.email_id, revoked_at = null`.execute(
			tx,
		);
		await sql`
			insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values (${stamp.deal}, ${party}, ${role.role}, ${stamp.user})
			on conflict (party_id, deal_id) where revoked_at is null do nothing`.execute(
			tx,
		);
		return "enrolled";
	});
}

/** SH-7. A partner can end a contact's access to this deal before the 90 days run out. */
function endEnrollment(stamp: Stamp, party: string) {
	return asPartner(stamp, async (tx) => {
		const ended = await tx
			.updateTable("portal_enrollment")
			.set({ revoked_at: sql`statement_timestamp()` })
			.where("deal_id", "=", stamp.deal)
			.where("party_id", "=", party)
			.where("revoked_at", "is", null)
			.executeTakeFirst();
		return Number(ended.numUpdatedRows) > 0;
	});
}

/** SH-3 and SH-4. Sharing the same subject again returns the live release. */
export async function releaseSubject(
	tx: Transaction<DB>,
	{ deal, user }: Pick<Stamp, "deal" | "user">,
	kind: ReleaseKind,
	subject: string,
) {
	const { rows } = await sql<{ id: string }>`
		with subject as (${releasable[kind](deal, subject)}),
		added as (
			insert into portal_release (deal_id, kind, subject_id, released_by)
			select ${deal}, ${kind}, id, ${user} from subject
			on conflict (deal_id, kind, subject_id) where withdrawn_at is null and subject_id is not null do nothing
			returning id
		)
		select id from added
		union all
		select r.id from portal_release r join subject s on s.id = r.subject_id
		where (r.deal_id, r.kind) = (${deal}, ${kind}) and r.withdrawn_at is null
		limit 1`.execute(tx);
	return rows[0]?.id;
}

export function releaseItem(
	stamp: Stamp,
	kind: ReleaseKind,
	subject: string,
	facts?: z.output<typeof propertyFacts>,
) {
	return asPartner(stamp, async (tx) => {
		const id = await releaseSubject(tx, stamp, kind, subject);
		if (id && kind === "property" && facts && Object.keys(facts).length)
			await tx
				.updateTable("portal_release")
				.set(facts)
				.where("id", "=", id)
				.execute();
		return id;
	});
}

/** SH-5. The next portal read, download and count drops the item. */
export function withdrawRelease(stamp: Stamp, release: string) {
	return asPartner(stamp, async (tx) => {
		const withdrawn = await tx
			.updateTable("portal_release")
			.set({ withdrawn_at: sql`statement_timestamp()` })
			.where("id", "=", release)
			.where("deal_id", "=", stamp.deal)
			.where("withdrawn_at", "is", null)
			.executeTakeFirst();
		return Number(withdrawn.numUpdatedRows) > 0;
	});
}

export async function partnerPortalSharing(c: PartnerPortalContext) {
	const portal = partnerPortalRequest(c);
	if (!portal) return unavailable(c);
	c.header("Cache-Control", "private, no-store");
	const action = c.req.path.split("/client-portal/sharing/")[1] ?? "";
	if (c.req.method === "GET" && action === "state")
		return c.json({
			portal_url: `${portal.origin}/deals/${portal.deal}`,
			...(await sharingState(portal)),
		});
	if (c.req.method !== "POST") return notFound(c);
	const body = await readJson(c);
	const party = body.get("party");
	if (action === "resend-invite" || action === "retry-notice") {
		if (c.get("partnerSession").readOnly)
			return c.json({ error: "read_only_session" }, 403);
		if (!isUuid(party)) return notFound(c);
		const id = body.get("delivery");
		const delivery =
			action === "resend-invite"
				? await resendPortalInvite(c.env, portal.deal, party, portal.user)
				: isUuid(id) &&
					(await retryPortalNotice(c.env, portal.deal, party, id));
		return delivery ? c.json(delivery) : notFound(c);
	}
	if (action === "enroll") {
		const email = body.get("email");
		if (!isUuid(party) || !isUuid(email)) return notFound(c);
		const result = await enrollContact(portal, party, email);
		if (result === "not_found") return notFound(c);
		if (result === "mailbox_taken")
			return c.json({ error: "mailbox_taken" }, 409);
		if (body.get("invite") === true)
			c.executionCtx.waitUntil(
				sendPortalInvite(c.env, portal.deal, party, portal.user).catch(() => {
					console.warn("Portal invite unavailable");
				}),
			);
		return c.body(null, 204);
	}
	if (action === "unenroll")
		return isUuid(party) && (await endEnrollment(portal, party))
			? c.body(null, 204)
			: notFound(c);
	if (action === "releases") {
		const kind = body.get("kind");
		const subject = body.get("subject");
		if (!isReleaseKind(kind) || !isUuid(subject)) return notFound(c);
		const facts = propertyFacts.safeParse(
			kind === "property" ? Object.fromEntries(body) : {},
		);
		if (!facts.success) return c.json({ error: "invalid_request" }, 400);
		const id = await releaseItem(portal, kind, subject, facts.data);
		return id ? c.json({ id }, 201) : notFound(c);
	}
	const withdrawn = /^releases\/([^/]+)\/withdraw$/.exec(action)?.[1];
	return isUuid(withdrawn) && (await withdrawRelease(portal, withdrawn))
		? c.body(null, 204)
		: notFound(c);
}
