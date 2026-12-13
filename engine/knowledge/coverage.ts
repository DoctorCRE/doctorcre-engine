import { sql, type Transaction } from "kysely";
import type { KnowledgeCoverage } from "../../shared/knowledge-coverage.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";

// Use the same effective revision and accessible sources as Doc. A topic may
// have older approvals even when no revision can guide work today.
export async function readKnowledgeCoverage(db: Transaction<DB>) {
	const {
		rows: [coverage],
	} = await sql<KnowledgeCoverage>`
			with shared as materialized (
				select i.id, l.version, l.playbook_gates, (
					select coalesce(max(version) filter (
						where status = 'reference'
							or (status in ('approved', 'retired') and effective_on <= knowledge_business_day())
					), max(version))
					from knowledge_revision where item_id = i.id
				) as coverage_version
				from knowledge_item i left join lateral live_knowledge_revision(i.id) l on true
				where i.private_to_user_id is null
			), by_topic as (
				select t.slug as topic, t.label, count(*) filter (where r.version = i.version) as live,
					count(*) filter (where r.status = 'reference') as reference,
					count(*) filter (where r.status = 'approved' and r.expires_on <= knowledge_business_day()) as expired,
					count(*) filter (where r.status in ('draft', 'proposed')) as unreviewed
				from knowledge_topic t
				left join (knowledge_revision_topic rt
					join shared i on (i.id, i.coverage_version) = (rt.item_id, rt.version)
					join knowledge_revision r on (r.item_id, r.version) = (rt.item_id, rt.version)
						and (r.status in ('draft', 'proposed') or exists (
							select from knowledge_source src where (src.item_id, src.version) = (r.item_id, r.version)
						)))
					on rt.topic = t.slug
				group by t.slug, t.label
			), expected(deal_kind, selector) as (
				values ('lease', 'standard'), ('lease', 'renewal'), ('purchase', 'standard'), ('other', 'fallback')
			), branches as (
				select deal_kind, selector, i.version, coalesce(jsonb_array_length(i.playbook_gates), 0) as gates,
					count(s.todo_key) as steps,
					coalesce(array_agg(s.label order by s.phase, s.position) filter (
						where cardinality(s.subtasks) = 0 and cardinality(s.coaching) = 0 and s.notes is null
							and not exists (select from jsonb_array_elements(s.resources) j where j->>'guidance' ~ '\\S')), '{}') as no_instructions,
					coalesce(array_agg(s.label order by s.phase, s.position) filter (
						where exists (select from jsonb_array_elements(s.resources) j
							where j ? 'template_key' and not exists (select from company_document_template d
								where d.key = j->>'template_key' and d.retired_on is null))), '{}') as missing_templates
				from expected full join workflow w using (deal_kind, selector)
				left join shared i on i.id = w.id
				left join playbook_step s on (s.workflow_id, s.version) = (i.id, i.version)
				group by deal_kind, selector, i.version, i.playbook_gates
			), email as (
				select e.name, h.template_key is null or count(v.id) = 0 or bool_or(
					not exists (select from email_template_part p where p.variant_id = v.id and p.field = 'subject')
					or not exists (select from email_template_part p where p.variant_id = v.id and p.field = 'body')
				) as incomplete
				from email_template e left join email_template_trigger h on h.template_key = e.key
				left join email_template_variant v on v.template_key = e.key
				group by e.key, h.template_key
			)
			select knowledge_business_day()::text as day,
				coalesce((select json_agg(t order by t.live > 0, t.label, t.topic) from by_topic t), '[]') as topics,
				(select json_agg(b order by b.deal_kind, b.selector) from branches b) as branches,
				(select count(*)::int from company_document_template where retired_on is null) as documents,
				(select count(*)::int from email) as email_keys,
				array(select name from email where incomplete order by name) as incomplete_email
			where knowledge_partner() is not null
		`.execute(db);
	return coverage ?? new Refusal(403, "AUTHORIZATION_REFUSED");
}
