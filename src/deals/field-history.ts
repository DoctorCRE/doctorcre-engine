import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { isoMillis } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { seededWithoutMove } from "./plan-read.ts";

type PhaseChange = {
	change_id: string;
	prior_phase: string | null;
	phase: string;
	changed_at: string;
	who: string | null;
	job: string | null;
	source: { kind: "call" | "invoice_email"; id: string } | null;
};

type DealPhaseHistory = {
	deal_id: string;
	field: "phase";
	changes: PhaseChange[];
};

export async function readDealPhaseHistory(
	db: Transaction<DB>,
	dealId: string,
) {
	const { rows } = await sql<DealPhaseHistory>`
		select d.id as deal_id, 'phase' as field, ${jsonArrayFrom(sql<PhaseChange>`(
			select c.id::text as change_id, p.prior_phase, p.phase,
				${isoMillis(sql.ref("p.changed_at"))} as changed_at,
				author.name as who, p.changed_by_job as job,
				case
					when p.call_activity_id is not null then
						jsonb_build_object('kind', 'call', 'id', p.call_activity_id)
					when invoice.id is not null then
						jsonb_build_object('kind', 'invoice_email', 'id', invoice.id)
				end as source
			from (
				select p.*, lag(p.phase) over (order by p.happened_at) as prior_phase
				from deal_phase_change p where p.deal_id = d.id
			) p
			join change c on c.table_name = 'deal_phase_change' and c.action = 'insert'
				and c.record ->> 'deal_id' = d.id::text
				and (c.record ->> 'happened_at')::timestamptz = p.happened_at
			left join party author on author.id = p.changed_by_user_id
			left join lateral (
				select min(i.id::text) as id from invoice_email i
				where i.deal_id = d.id and i.applied_phase_at = p.happened_at
				having count(*) = 1
			) invoice on true
			where p.prior_phase is distinct from p.phase and not ${seededWithoutMove}
			order by p.happened_at desc
		)`)} as changes
		from deal d where d.id = ${dealId}
	`.execute(db);
	return rows[0];
}
