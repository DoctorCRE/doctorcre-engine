begin;
set local search_path = next, pg_catalog;

create or replace function marketing_guidance(account uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with audience as (
		select p.id, p.kind = 'company' as shared
		from social_account a join party p on p.id = a.owner_party_id
		where a.id = account
			and (p.kind = 'company' or exists (select from app_user u where u.id = p.id and u.is_account_partner))
			and (
				current_setting('engine.job', true) = 'intake'
				or (knowledge_partner() is not null and (p.kind = 'company' or p.id = knowledge_partner()))
			)
	), marketing as (
		select item_id, version, min(case when item_id = 'd0c00001-0000-4000-8000-000000000017'::uuid
			then 'marketing_voice' else topic end) as topic
		from knowledge_revision_topic
		where (item_id <> 'd0c00001-0000-4000-8000-000000000017'::uuid
			and topic in ('marketing_claims','marketing_voice','marketing_playbook','marketing_visuals','marketing_learning'))
			or (item_id = 'd0c00001-0000-4000-8000-000000000017'::uuid and topic = 'doc_behavior')
		group by item_id, version
	), candidates as (
		select item_id from marketing
		union select s.item_id from knowledge_supersession s join marketing m on m.item_id = s.supersedes_item_id
	), current_rules as materialized (
		select i.kind, r.item_id, r.version, r.title, r.notes, r.status, r.gate_on,
			r.last_checked_on + case when i.kind = 'lender_term' or r.measure in ('asking_rent', 'vacant_area')
				then 90 else 365 end as review_due
		from audience a join knowledge_item i on i.private_to_user_id is null or i.private_to_user_id = a.id
		join candidates c on c.item_id = i.id
		cross join lateral (
			select r.* from knowledge_revision r
			where r.item_id = i.id and r.status in ('approved', 'retired') and r.effective_on <= knowledge_business_day()
			order by r.version desc limit 1
		) r
		where r.status = 'approved' and (r.expires_on is null or r.expires_on > knowledge_business_day())
			and (i.id <> 'd0c00001-0000-4000-8000-000000000017'::uuid
				or (i.kind = 'procedure' and i.private_to_user_id is null))
			and exists (select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version))
			and not exists (
				select from knowledge_source s cross join app_user viewer
				where (s.item_id, s.version) = (r.item_id, r.version)
					and viewer.is_account_partner and (a.shared or viewer.id = a.id
						or i.id = 'd0c00001-0000-4000-8000-000000000017'::uuid)
					and not knowledge_source_accessible_to(viewer.id, s.activity_id, s.document_id, s.deal_id)
			)
	), applicable as (
		select r.item_id, r.version, r.status, r.title, r.notes, r.kind, t.topic
		from current_rules r join marketing t using (item_id, version)
		where r.review_due > knowledge_business_day()
			and (r.kind <> 'company_rule' or 'marketing_post' = any(r.gate_on))
			and not exists (
				select from knowledge_supersession s join current_rules newer using (item_id, version)
				where s.supersedes_item_id = r.item_id
			)
			-- An organic slot has no trusted deal, practice, market or workflow selectors, so only an unscoped rule
			-- or one scoped to every deal kind and nothing else applies.
			and not exists (
				select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
					and num_nonnulls(s.practice_type, s.practice_stage, s.market_id, s.client_party_id, s.deal_id,
						s.workflow_id, s.todo_key, s.phase, s.concept) > 0
			)
			and (
				not exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version))
				or not exists (
					select from deal_kind k where not exists (
						select from knowledge_scope s where (s.item_id, s.version, s.deal_kind) = (r.item_id, r.version, k.slug)
					)
				)
			)
	)
	select coalesce(jsonb_agg(a order by a.item_id), '[]') from applicable a;
$$;

revoke execute on function marketing_guidance(uuid) from public;
grant execute on function marketing_guidance(uuid) to engine;

commit;
