begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table user_preference
	add column if not exists sweep_holds_enabled boolean not null default false;
grant update (sweep_holds_enabled) on user_preference to engine;

create or replace function reconcile_proposal_release() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	perform pg_advisory_xact_lock(hashtextextended('user_preference:' || new.ball_user_id, 0));
	insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
	values (
		new.ball_user_id,
		'proposal',
		new.id,
		2,
		case
			when coalesce((select sweep_holds_enabled from user_preference where user_id = new.ball_user_id), false)
				then next_attention_sweep(new.ball_user_id, statement_timestamp())
			else null
		end
	)
	on conflict do nothing;
	return null;
end $$;

revoke execute on function reconcile_proposal_release() from public;

commit;
