begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- The suggestions job may say why a to-do went stale, such as the proof that finished it.
create or replace function withdraw_workflow_suggestion() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op <> 'UPDATE' or old.status <> 'pending' or old.kind <> 'workflow_step' or old.todo_key is null
		or current_setting('engine.job', true) is distinct from 'workflow_suggestions'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise exception 'Only the workflow suggestions job can withdraw a pending keyed suggestion'
			using errcode = 'check_violation', constraint = 'proposal_withdrawal_actor';
	end if;
	new.decided_at := clock_timestamp();
	new.withdrawn_reason := coalesce(new.withdrawn_reason, 'To-do is no longer eligible for this deal');
	return new;
end $$;

-- A reason can only be written as part of the withdrawal itself.
create or replace trigger withdraw_workflow_suggestion before insert or update of status, withdrawn_reason on proposal
	for each row when (new.status = 'withdrawn') execute function withdraw_workflow_suggestion();
grant update (withdrawn_reason) on proposal to engine;

commit;
