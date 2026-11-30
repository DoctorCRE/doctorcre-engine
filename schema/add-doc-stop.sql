begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_turn
	add column if not exists cancelled_while_waiting boolean not null default false,
	drop constraint if exists doc_turn_claim_state,
	drop constraint if exists doc_turn_cancelled_while_waiting,
	drop constraint if exists doc_turn_progress,
	add constraint doc_turn_claim_state check (
		(state = 'working' and claim_id is not null and claim_until is not null
			and answer is null and claim_state is not null and jsonb_typeof(claim_state) = 'object')
		or (state in ('queued', 'waiting', 'failed', 'answered', 'cancelled')
			and claim_id is null and claim_until is null and claim_state is null
			and ((state = 'answered') = (answer is not null)))
	),
	add constraint doc_turn_cancelled_while_waiting check (not cancelled_while_waiting or state = 'cancelled'),
	add constraint doc_turn_progress check (
		not (claim_state ? 'progress')
		or coalesce(
			jsonb_typeof(claim_state -> 'progress') = 'object'
			and jsonb_typeof(claim_state #> '{progress,text}') = 'string'
			and char_length(claim_state #>> '{progress,text}') <= 8000,
			false
		)
	);

create unique index if not exists doc_turn_one_waiting on doc_turn (conversation_id) where state = 'waiting';

create or replace function check_doc_waiting_question() returns trigger language plpgsql as $$
begin
	if old.state <> 'waiting' or new.state <> 'waiting' then
		raise check_violation using constraint = 'doc_turn_waiting_question',
			message = 'Only a waiting Doc question can be edited';
	end if;
	return new;
end;
$$;
revoke all on function check_doc_waiting_question() from public;
drop trigger if exists check_doc_waiting_question on doc_turn;
create trigger check_doc_waiting_question before update of question on doc_turn
	for each row when (old.question is distinct from new.question)
	execute function check_doc_waiting_question();

grant update (question, request_hash, cancelled_while_waiting) on doc_turn to engine;

commit;
