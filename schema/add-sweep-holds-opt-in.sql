begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table user_preference
	add column if not exists sweep_holds_enabled boolean not null default false;
grant update (sweep_holds_enabled) on user_preference to engine;

alter table attention_release_assignment
	add column if not exists unseen_when_immediate boolean not null default false;
grant insert (unseen_when_immediate) on attention_release_assignment to engine;

create or replace function reconcile_proposal_release() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	sweep_holds boolean;
begin
	perform pg_advisory_xact_lock(hashtextextended('user_preference:' || new.ball_user_id, 0));
	select coalesce((select sweep_holds_enabled from user_preference where user_id = new.ball_user_id), false)
		into sweep_holds;
	insert into attention_release_assignment (
		recipient_id, source_kind, source_id, tier, release_at, unseen_when_immediate
	)
	values (
		new.ball_user_id,
		'proposal',
		new.id,
		2,
		case when sweep_holds then next_attention_sweep(new.ball_user_id, statement_timestamp()) else null end,
		not sweep_holds
	)
	on conflict do nothing;
	return null;
end $$;

revoke execute on function reconcile_proposal_release() from public;

commit;
