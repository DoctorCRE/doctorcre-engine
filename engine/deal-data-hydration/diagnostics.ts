import { sql, type Transaction } from "kysely";
import type { PracticeRepair } from "../../shared/practice-diagnostics.ts";
import type { DB } from "../next-database.d.ts";

export async function readHydrationGaps(db: Transaction<DB>) {
	const { rows } = await sql<PracticeRepair & { total: number }>`
		with revisions as (
			select distinct on (item_id) item_id, version, title, status
			from knowledge_revision
			order by item_id, version desc
		), repairs (kind, key, label, href) as (
			select 'missing_client', d.id::text, d.name, '/deals?deal=' || d.id
			from deal d where not exists (
				select from deal_party p where p.deal_id = d.id and p.role = 'client'
			)
			union all
			select 'missing_deal_kind', d.id::text, d.name, '/deals?deal=' || d.id
			from deal d where d.kind is null
			union all
			select 'missing_deal_proof', d.id || ':' || p.todo_key, d.name || ' · ' || replace(p.todo_key, '_', ' '),
				'/deals?deal=' || d.id
			from deal_todo_progress p join todo t on t.key = p.todo_key join deal d on d.id = p.deal_id
			where p.completed_at is not null and t.completion_mode = 'evidence' and not exists (
				select from deal_step_evidence(p.deal_id) e where e.todo_key = p.todo_key
			)
			union all
			select 'missing_knowledge_proof', r.item_id || ':' || r.version, r.title,
				'/knowledge?item=' || r.item_id || '&version=' || r.version
			-- Approved revisions without an accessible source are outside native review visibility.
			from revisions r where r.status in ('draft', 'proposed') and not exists (
				select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version)
			)
		), ranked as (
			select *, count(*) over (partition by kind)::int as total,
				row_number() over (partition by kind order by label, key) as position
			from repairs
		)
		select kind, key, label, href, total from ranked where position <= 10 order by kind, position
	`.execute(db);
	const total = (kind: PracticeRepair["kind"]) =>
		rows.find((row) => row.kind === kind)?.total ?? 0;
	return {
		missing_links: total("missing_client"),
		incomplete_deals: total("missing_deal_kind"),
		proof_gaps: total("missing_deal_proof") + total("missing_knowledge_proof"),
		repairs: rows.map(({ total: _, ...repair }) => repair),
	};
}
