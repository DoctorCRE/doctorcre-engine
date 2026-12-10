begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

-- The read role can only request routes scoped to its own signed-in partner.
-- Set-based form of proposal_partner_can_route(p, knowledge_partner()) and proposal_partner_can_route(p, p.ball_user_id):
-- each source lists the partners it routes to once, and a proposal needs both the signed-in partner and its holder there.
create or replace function attention_proposal_routes()
returns table (proposal_id uuid, deal_id uuid, ball_user_id uuid, routing_revision bigint)
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with pending as (
		select p.*, k.id as partner_id
		from app_user k
		join proposal p on p.status = 'pending'
		join app_user holder on holder.id = p.ball_user_id and holder.is_account_partner
		where k.id = knowledge_partner()
	), routable (proposal_id, user_id) as (
		select p.id, c.changed_for_user_id
		from pending p
		join candidate c on c.id = p.candidate_id
		left join email e on e.message_id = c.source_row->>'message_id'
		where c.status = 'unreviewed' and c.source = 'outlook-intake'
			and (e.activity_id is null or exists (
				select from email_mailbox m where (m.activity_id, m.user_id) = (e.activity_id, c.changed_for_user_id)))
		union all
		select p.id, m.user_id
		from pending p
		join email_mailbox m on m.activity_id = p.activity_id
		where p.activity_kind = 'email'
		union all
		select p.id, p.changed_for_user_id
		from pending p
		where p.activity_kind = 'email' and p.proposed_by_job = 'old_system'
			and p.changed_for_user_id is not null
			and not exists (select from email_mailbox where activity_id = p.activity_id)
			and not exists (select from change where table_name = 'email_mailbox' and action = 'delete'
				and record @> jsonb_build_object('activity_id', p.activity_id))
		union all
		select p.id, u.id
		from pending p
		left join activity a on a.id = p.activity_id
		cross join lateral (values (p.changed_for_user_id), (a.changed_by_user_id), (a.changed_for_user_id)) u (id)
		where p.activity_kind = 'meeting'
		union all
		select p.id, u.id
		from pending p
		cross join lateral (values (p.partner_id), (p.ball_user_id)) u (id)
		where p.kind <> 'email_lead' and p.activity_kind is distinct from 'email' and p.activity_kind is distinct from 'meeting'
	)
	select p.id, p.deal_id, p.ball_user_id, p.routing_revision
	from pending p
	where (p.id, p.partner_id) in (select * from routable) and (p.id, p.ball_user_id) in (select * from routable)
		and (p.kind <> 'next_step_done' or exists (
			select from next_step s
			where s.id = p.next_step_id and s.status = 'open' and s.owner_party_id = p.partner_id and s.owner_party_id = p.ball_user_id));
$$;

revoke execute on function attention_proposal_routes() from public;
grant execute on function attention_proposal_routes() to engine, engine_reader;
commit;
