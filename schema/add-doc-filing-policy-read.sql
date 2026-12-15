begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create or replace function mail_filing_choice() returns text
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select coalesce(a.locked_choice, p.choice, 'current_rules')
	from app_user u cross join doc_action_policy a
	left join doc_action_preference p on p.action_kind = a.action_kind and p.owner_user_id = u.id
	where current_setting('engine.job', true) = 'mail_capture'
		and u.id = nullif(current_setting('engine.user_id', true), '')::uuid
		and u.is_account_partner and a.action_kind = 'filing'
$$;
revoke execute on function mail_filing_choice() from public, engine_reader;
grant execute on function mail_filing_choice() to engine;

create or replace function settle_filing_proposals() returns trigger
language plpgsql as $$
begin
	if current_setting('engine.attention_holder_settlement', true) = 'selected_only' then return null; end if;
	update proposal p set status = 'superseded'
	where activity_id = new.activity_id and status = 'pending' and kind in ('file_to_deal', 'possible_new_deal')
		and (current_setting('engine.attention_holder_settlement', true) is distinct from 'on' or p.ball_user_id = knowledge_partner()
			and proposal_partner_can_route(p, knowledge_partner()));
	return null;
end $$;

commit;
