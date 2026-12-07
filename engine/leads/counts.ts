import { sql, type Transaction } from "kysely";
import { LEAD_COUNTS_VERSION, type LeadCounts } from "../../shared/leads.ts";
import type { DB } from "../next-database.d.ts";
import { STAGE_ORDER } from "./board.ts";
import { chicagoDay } from "./follow-up-reads.ts";
import { DEFAULT_CADENCE, dueQuietSubjects } from "./quiet-follow-ups.ts";

// The Leads board's stages before any filter; Archived shows only when chosen.
const BOARD_STAGES = STAGE_ORDER.filter((stage) => stage !== "archived");

// The board's New from email and Follow-up late badges and its Outreach Active
// column, counted over the leads it shows unfiltered.
export async function readLeadCounts(db: Transaction<DB>): Promise<LeadCounts> {
	const { rows } = await sql<Omit<LeadCounts, "schema_version">>`with late as (
			select q.party_id from (${dueQuietSubjects(DEFAULT_CADENCE, null, "lead")}) q
			where q.due_on < ${chicagoDay(sql`now()`)}
		)
		select count(*) filter (where exists (select from lead_email_attention a
				where a.party_id = r.party_id and a.acknowledged_at is null))::int as new_from_email,
			count(*) filter (where r.party_id in (select party_id from late))::int as follow_ups_late,
			count(*) filter (where r.stage = 'outreach_active')::int as outreach_active
		from party_role r
		where r.role = 'lead' and r.stage = any(${BOARD_STAGES}::text[])
			and r.lead_client_id is null
			and not exists (select from client c where c.party_id = r.party_id)
			and not exists (select from deal_party d where d.party_id = r.party_id
				and d.role in ('client', 'client_contact'))
			and not exists (select from active_do_not_contact dnc where dnc.party_id = r.party_id)`.execute(
		db,
	);
	const [counts] = rows;
	if (!counts) throw new Error("Lead counts query returned no row");
	return { schema_version: LEAD_COUNTS_VERSION, ...counts };
}
