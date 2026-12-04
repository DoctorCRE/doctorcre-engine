import { sql } from "kysely";
import { sendPortalInvite } from "../../client-portal/notices.ts";
import { nextTransaction } from "../../next-connection.ts";
import { isUuid } from "../../uuid.ts";
import {
	notFound,
	type PartnerPortalContext,
	partnerPortalRequest,
	readJson,
	unavailable,
} from "./access.ts";
import { websiteParityDraft } from "./websites-parity.ts";

/** SH-3 live kinds follow their row; SH-4 pinned kinds name one exact version. */
const releasable = {
	deal_summary: (deal: string, subject: string) =>
		sql`select id from deal where id = ${subject} and id = ${deal}`,
	next_step: (deal: string, subject: string) =>
		sql`select id from next_step where id = ${subject} and deal_id = ${deal} and status = 'open'`,
	critical_date: (deal: string, subject: string) =>
		sql`select id from critical_date where id = ${subject} and deal_id = ${deal}`,
	document_version: (deal: string, subject: string) =>
		sql`select id from document where id = ${subject} and deal_id = ${deal}`,
	client_copy: (deal: string, subject: string) =>
		sql`select id from playbook_snapshot where id = ${subject} and deal_id = ${deal} and released_at is not null`,
	tour_revision: (deal: string, subject: string) =>
		sql`select r.id from portal_tour_revision r join tour_plan p on p.id = r.tour_plan_id
			where r.id = ${subject} and p.deal_id = ${deal}`,
};
type ReleaseKind = keyof typeof releasable;
const isReleaseKind = (value: unknown): value is ReleaseKind =>
	typeof value === "string" && Object.hasOwn(releasable, value);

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
function sharingState(connection: string, deal: string) {
	return nextTransaction(connection, "save", async (tx) => {
		const { rows: contacts } = await sql<{
			party_id: string;
			name: string;
			emails: { id: string; address: string }[];
			email_id: string | null;
			enrolled: boolean;
		}>`
			select p.id as party_id, p.name,
				coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'address', e.address) order by e.is_primary desc, e.address)
					from party_email e where e.party_id = p.id), '[]') as emails,
				c.email_id,
				exists (select from portal_enrollment e where (e.deal_id, e.party_id) = (${deal}, p.id) and e.revoked_at is null)
					and c.revoked_at is null as enrolled
			from party p
			left join portal_contact c on c.party_id = p.id
			where p.id in (select party_id from deal_party where deal_id = ${deal} and role in ('client', 'client_contact'))
			order by p.name, p.id`.execute(tx);
		const releases = await tx
			.selectFrom("portal_release")
			.select(["id", "kind", "subject_id", "released_at"])
			.where("deal_id", "=", deal)
			.where("withdrawn_at", "is", null)
			.orderBy("released_at")
			.execute();
		const { rows: shareable } = await sql<{
			kind: ReleaseKind;
			subject_id: string;
			label: string;
			due_on: string | null;
		}>`
			select 'deal_summary' as kind, id as subject_id, 'Where things stand' as label, null::date as due_on from deal where id = ${deal}
			union all select 'next_step', id, what, due_on from next_step where deal_id = ${deal} and status = 'open'
			union all select 'critical_date', id, kind, due_on from critical_date where deal_id = ${deal} and status not in ('dropped', 'passed')
			union all select 'document_version', id, name, null from document where deal_id = ${deal}
			union all select 'client_copy', id, 'Client copy', released_at::date from playbook_snapshot where deal_id = ${deal} and released_at is not null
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
export function releaseItem(stamp: Stamp, kind: ReleaseKind, subject: string) {
	return asPartner(stamp, async (tx) => {
		const { rows } = await sql<{ id: string }>`
			with subject as (${releasable[kind](stamp.deal, subject)}),
			added as (
				insert into portal_release (deal_id, kind, subject_id, released_by)
				select ${stamp.deal}, ${kind}, id, ${stamp.user} from subject
				on conflict (deal_id, kind, subject_id) where withdrawn_at is null and subject_id is not null do nothing
				returning id
			)
			select id from added
			union all
			select r.id from portal_release r join subject s on s.id = r.subject_id
			where (r.deal_id, r.kind) = (${stamp.deal}, ${kind}) and r.withdrawn_at is null
			limit 1`.execute(tx);
		return rows[0]?.id;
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
			...(await sharingState(portal.connection, portal.deal)),
		});
	if (c.req.method !== "POST") return notFound(c);
	const body = await readJson(c);
	const party = body.get("party");
	if (action === "enroll") {
		const email = body.get("email");
		if (!isUuid(party) || !isUuid(email)) return notFound(c);
		const result = await enrollContact(portal, party, email);
		if (result === "not_found") return notFound(c);
		if (result === "mailbox_taken")
			return c.json({ error: "mailbox_taken" }, 409);
		if (body.get("invite") === true)
			c.executionCtx.waitUntil(
				sendPortalInvite(c.env, portal.deal, party).catch(() => {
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
		const id =
			isReleaseKind(kind) && isUuid(subject)
				? await releaseItem(portal, kind, subject)
				: undefined;
		return id ? c.json({ id }, 201) : notFound(c);
	}
	const withdrawn = /^releases\/([^/]+)\/withdraw$/.exec(action)?.[1];
	return isUuid(withdrawn) && (await withdrawRelease(portal, withdrawn))
		? c.body(null, 204)
		: notFound(c);
}
