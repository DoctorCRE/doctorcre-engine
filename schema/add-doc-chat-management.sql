begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_conversation
	add column if not exists title text constraint doc_conversation_title check (
		length(btrim(title)) between 1 and 120 and title = btrim(title)),
	add column if not exists pinned_at timestamptz,
	add column if not exists archived_at timestamptz,
	add column if not exists seen_at timestamptz;

grant update (title, pinned_at, archived_at, seen_at) on doc_conversation to engine;

alter table doc_turn add column if not exists answered_at timestamptz;

create or replace function stamp_doc_turn_answer() returns trigger language plpgsql as $$
begin
	if new.state = 'answered' and (tg_op = 'INSERT' or old.state <> 'answered') then
		new.answered_at := coalesce(new.answered_at, clock_timestamp());
	end if;
	return new;
end;
$$;
revoke all on function stamp_doc_turn_answer() from public;
create or replace trigger stamp_doc_turn_answer before insert or update of state on doc_turn
	for each row execute function stamp_doc_turn_answer();

create index if not exists doc_conversation_title_trgm on doc_conversation using gin (title public.gin_trgm_ops);
create index if not exists doc_turn_question_trgm on doc_turn using gin (question public.gin_trgm_ops)
	where state <> 'cancelled';
create index if not exists doc_turn_answer_text_trgm on doc_turn using gin ((answer ->> 'text') public.gin_trgm_ops)
	where state <> 'cancelled';

commit;
