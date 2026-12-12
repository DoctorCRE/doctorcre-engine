import { sql, type Transaction } from "kysely";
import { LEAD_COUNTS_VERSION, type LeadCounts } from "../../shared/leads.ts";
import { heldParties } from "../contact-holds.ts";
import type { DB } from "../next-database.d.ts";
import { STAGE_ORDER } from "./board.ts";
import { chicagoDay } from "./follow-up-reads.ts";
import { DEFAULT_CADENCE, dueQuietSubjects } from "./quiet-follow-ups.ts";

// The Leads board's stages before any filter; Archived shows only when chosen.
const BOARD_STAGES = STAGE_ORDER.filter((stage) => stage !== "archived");
const HOT_LEAD_DAYS = 60;
// Opportunity is the closest lead-stage milestone to a send, which isn't recorded on leads.
const ETL_SENT_STAGE = "opportunity";

export async function readLeadCounts(
	db: Transaction<DB>,
	{ hotLeadDays = HOT_LEAD_DAYS } = {},
): Promise<LeadCounts> {
	const since = sql`now() - make_interval(hours => ${hotLeadDays * 24})`;
	const { rows } = await sql<Omit<LeadCounts, "schema_version">>`with late as (
			select q.party_id from (${dueQuietSubjects(DEFAULT_CADENCE, null, "lead")}) q
			where q.due_on < ${chicagoDay(sql`now()`)}
		)
		select count(*) filter (where exists (select from lead_email_attention a
				where a.party_id = r.party_id and a.acknowledged_at is null))::int as new_from_email,
			count(*) filter (where r.party_id in (select party_id from late))::int as follow_ups_late,
			count(*) filter (where r.stage = 'outreach_active')::int as outreach_active,
			count(*) filter (where
				(p.how_found = 'inbound' and r.created_at between ${since} and now())
				or exists (select from activity_about link
					join lead_email_source source on (source.activity_id, source.party_id) = (link.activity_id, link.party_id)
					join activity a on a.id = link.activity_id
					where link.party_id = r.party_id and a.happened_at between ${since} and now())
				or exists (select from marketing_inquiry i
					where i.party_id = r.party_id and i.received_at between ${since} and now())
			)::int as hot_leads,
			count(*) filter (where exists (select from activity_about link
				join activity a on a.id = link.activity_id
				where link.party_id = r.party_id and a.happened_at between r.created_at and now()
					and (a.kind = 'meeting' or (a.kind = 'call' and a.reached)
						or (a.kind = 'email' and a.from_party_id = r.party_id
							and not exists (select from lead_email_source source where source.activity_id = a.id)))
			))::int as engaged,
			count(*) filter (where r.stage = ${ETL_SENT_STAGE})::int as etl_sent
		from party_role r join party p on p.id = r.party_id
		where r.role = 'lead' and r.stage = any(${BOARD_STAGES}::text[])
			and r.lead_client_id is null
			and not exists (select from client c where c.party_id = r.party_id)
			and not exists (select from deal_party d where d.party_id = r.party_id
				and d.role in ('client', 'client_contact'))
			and not exists (select from (${heldParties}) dnc where dnc.party_id = r.party_id)`.execute(
		db,
	);
	const [counts] = rows;
	if (!counts) throw new Error("Lead counts query returned no row");
	return { schema_version: LEAD_COUNTS_VERSION, ...counts };
}
