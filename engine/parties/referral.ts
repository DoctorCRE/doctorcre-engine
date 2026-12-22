import { sql, type Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import { sourceInMailbox } from "../home-email-thread.ts";
import { homeDay } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";

export async function validateReferrer(
	tx: Transaction<DB>,
	referrer: string | null | undefined,
	howFound: string | null | undefined,
	partyId?: string,
) {
	if (!referrer) return;
	if (
		howFound !== "referral" ||
		referrer.toLowerCase() === partyId?.toLowerCase() ||
		!(await tx
			.selectFrom("party")
			.select("id")
			.where("id", "=", referrer)
			.forKeyShare()
			.executeTakeFirst())
	)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: ["referred_by_party_id"],
			}),
		);
}

type Suggestion = {
	party_id: string;
	name: string;
	basis: "introduction" | "email";
	email_subject: string | null;
	happened_on: string | null;
};

// The earliest introduction a vendor made of this party. Row security hides one found in email until it is confirmed.
function introducer(db: Transaction<DB>, id: string) {
	return db
		.selectFrom("introduction as i")
		.innerJoin("party as vp", "vp.id", "i.vendor_id")
		.select([
			"vp.id as party_id",
			"vp.name",
			sql<"introduction">`'introduction'`.as("basis"),
			sql<null>`null`.as("email_subject"),
			sql<string | null>`i.introduced_on::text`.as("happened_on"),
		])
		.where("i.introduced_party_id", "=", id)
		.where("i.made_by", "=", "vendor")
		.orderBy(sql`i.introduced_on asc nulls last`)
		.orderBy("i.id")
		.limit(1)
		.executeTakeFirst();
}

// An affiliation in effect on the partners' day.
function current(link: "pc" | "peer") {
	const [start, end] = [
		sql.ref(`${link}.started_on`),
		sql.ref(`${link}.ended_on`),
	];
	return sql`(${start} is null or ${start} <= ${homeDay}) and (${end} is null or ${end} > ${homeDay})`;
}

// The sender of the earliest mail about this party, its deals or, in the reader's own mailbox, to its address, when
// that address is one vendor's or client's alone, and that sender is neither a partner nor at the party's own company.
async function earliestSender(db: Transaction<DB>, id: string) {
	const { rows } = await sql<Suggestion>`
		with trail as (
			select activity_id from activity_about where party_id = ${id}
			union
			select aa.activity_id from activity_about aa
			join deal_party dp on dp.deal_id = aa.deal_id and dp.role = 'client'
			where dp.party_id = ${id}
			union
			select r.activity_id from email_recipient r
			join party_email pe on pe.address = r.address
			where pe.party_id = ${id}
				and ${sourceInMailbox(sql.ref("r.activity_id"), ACTING_USER, { requireMailbox: true })}
		)
		select s.party_id, p.name, 'email' as basis, nullif(btrim(e.subject), '') as email_subject,
			(a.happened_at at time zone 'America/Chicago')::date::text as happened_on
		from trail t
		join email e on e.activity_id = t.activity_id
		join activity a on a.id = e.activity_id
		join party_email s on s.address = e.sender
		join party p on p.id = s.party_id
		where s.party_id <> ${id}
			and not exists (select from party_email o where o.address = s.address and o.party_id <> s.party_id)
			and not exists (select from app_user u where u.id = s.party_id)
			and exists (select from party_role r where r.party_id = s.party_id and r.role in ('vendor', 'client'))
			and not exists (
				select from party_company pc where ${current("pc")} and (
					(pc.person_id, pc.company_id) in ((${id}, s.party_id), (s.party_id, ${id}))
					or pc.person_id = ${id} and exists (
						select from party_company peer where ${current("peer")}
							and peer.person_id = s.party_id and peer.company_id = pc.company_id)))
		order by a.happened_at, a.id
		limit 1`.execute(db);
	return rows[0];
}

// A likely referrer for a party with none recorded: a recorded introduction first, then the email trail.
export async function referrerSuggestion(db: Transaction<DB>, id: string) {
	const party = await db
		.selectFrom("party")
		.select("referred_by_party_id")
		.where("id", "=", id)
		.executeTakeFirst();
	if (!party) return undefined;
	if (party.referred_by_party_id) return null;
	return (await introducer(db, id)) ?? (await earliestSender(db, id)) ?? null;
}
