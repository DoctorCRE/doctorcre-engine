import { sql, type Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

export type DateReview = "superseded" | "conflict" | "overdue";

// Each caller aliases critical_date as cd. An unanswered round on a different
// property is independent. An explicit counter can also change properties.
const currentDocument = sql<boolean>`not exists (select from document where supersedes_id = cd.document_id)`;
export const documentProposal = sql<boolean>`(cd.status = 'proposed' and cd.document_id is not null and ${currentDocument})`;

export const currentDateSource = sql<boolean>`(
	(cd.document_id is null or ${currentDocument})
	and (cd.offer_id is null or exists (
		select from offer o where o.id = cd.offer_id and o.status = 'open' and o.expires_on = cd.due_on
			and not exists (
				select from offer later where later.deal_id = o.deal_id and later.round > o.round
					and (later.answers_round = o.round or later.property_id = o.property_id)
			)
	))
	and (cd.lease_version_id is null or exists (
		select from current_lease l where l.id = cd.lease_version_id
			and (l.deal_id = cd.deal_id or l.lease_id = (select renews_lease_id from deal where id = cd.deal_id))
	))
)`;

export const dateSourceReference = sql<string | null>`case
	when cd.document_id is not null then (
		select name || ' · Version ' || version from document where id = cd.document_id)
	when cd.offer_id is not null then (select 'Offer round ' || round from offer where id = cd.offer_id)
	when cd.lease_version_id is not null then (
		select 'Lease version ' || version || coalesce(' · Option ' || cd.option_number, '')
		from lease_version where id = cd.lease_version_id)
end`;

const conflictingDate = sql<boolean>`
	(cd.document_id is not null or cd.offer_id is not null or cd.lease_version_id is not null)
	and prior.deal_id = cd.deal_id and prior.kind = cd.kind and prior.status = 'open'
	and (
		cd.document_id is not null
		or (prior.offer_id is null and prior.lease_version_id is null)
		or exists (select from offer a join offer b using (property_id)
			where a.id = cd.offer_id and b.id = prior.offer_id)
		or (prior.option_number is not distinct from cd.option_number and exists (
			select from lease_version a join lease_version b using (lease_id)
			where a.id = cd.lease_version_id and b.id = prior.lease_version_id))
	)`;

export const dateReviewReason = sql<DateReview | null>`case
	when cd.status not in ('proposed', 'open') then null
	when not ${currentDateSource} then 'superseded'
	when cd.status = 'open' then null
	when exists (select from critical_date prior where ${conflictingDate}) then 'conflict'
	when cd.due_on < (now() at time zone 'America/Chicago')::date then 'overdue'
end`;

export async function checkDateProposal(
	tx: Transaction<DB>,
	id: string,
	replacePrior?: boolean,
) {
	// Queue behind incoming offer and lease saves. Re-read the source after acquiring the deal lock.
	await sql`select id from deal where id = (select deal_id from critical_date where id = ${id}) for update`.execute(
		tx,
	);
	const row = await tx
		.selectFrom("critical_date as cd")
		.select(["cd.status", dateReviewReason.as("review_reason")])
		.where("cd.id", "=", id)
		.forUpdate()
		.executeTakeFirst();
	if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (
		row.status !== "proposed" ||
		row.review_reason === "superseded" ||
		(row.review_reason === "conflict" && replacePrior !== true)
	)
		throw new SaveRefusal(new Refusal(409, "version_conflict", row));
	if (row.review_reason !== "conflict") return [];
	return tx
		.selectFrom(["critical_date as cd", "critical_date as prior"])
		.select("prior.id")
		.where("cd.id", "=", id)
		.where(conflictingDate)
		.orderBy("prior.id")
		.forUpdate("prior")
		.execute();
}

export async function proposeRenewalDates(tx: Transaction<DB>, dealId: string) {
	await sql`select propose_critical_dates(d.id) from deal d
		where d.id = ${dealId} and d.renews_lease_id is not null`.execute(tx);
}
