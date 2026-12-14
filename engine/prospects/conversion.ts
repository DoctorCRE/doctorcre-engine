import { sql, type Transaction } from "kysely";
import type { ConvertDealProspectRequest } from "../../shared/deals.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";
import { latestChange } from "../seen-change.ts";
export const conversionReview = sql`jsonb_build_object(

	'client', (select jsonb_build_object('id', c.id, 'name', c.name)
		from party c where c.id = r.lead_client_id),
	'practice', (select company.name from party_company pc join party company on company.id = pc.company_id
		where pc.person_id = p.id and pc.ended_on is null
		order by pc.started_on desc nulls last, company.id limit 1),
	'city', p.city, 'estimated_lease_on', r.estimated_lease_on, 'lease_estimate_source', r.lease_estimate_source,
	'inquiry', (select jsonb_build_object('practice', i.practice_name, 'city', i.city,
			'timing', i.timing, 'received_at', i.received_at, 'offer', o.label)
		from marketing_inquiry i join inquiry_offer o on o.slug = i.offer
		where i.party_id = p.id order by i.received_at desc, i.id desc limit 1)
)`;

export async function checkConversion(
	tx: Transaction<DB>,
	request: ConvertDealProspectRequest,
	linked: string | null,
) {
	const { prospect_id: id, seen_prospect_change_id: seen } = request;
	if (
		linked &&
		(!("client_id" in request) || linked !== request.client_id.toLowerCase())
	)
		throw new SaveRefusal(new Refusal(409, "link_conflict"));
	if (
		seen !== undefined &&
		seen !==
			((await latestChange(tx, "party_role", {
				party_id: id.toLowerCase(),
				role: "lead",
			})) ?? 0)
	)
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	if ("client" in request) {
		const match = await tx
			.selectFrom("party")
			.select("id")
			.where("kind", "=", request.client.kind)
			.where(
				sql<boolean>`lower(btrim(name)) = lower(btrim(${request.client.name}))`,
			)
			.limit(1)
			.executeTakeFirst();
		if (match) throw new SaveRefusal(new Refusal(409, "party_exists"));
	}
}
