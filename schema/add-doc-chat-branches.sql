begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_conversation
	add column if not exists forked_from_turn_id uuid,
	add column if not exists forked_from_conversation_id uuid;

do $$
begin
	if not exists (select from pg_constraint
		where conrelid = 'doc_conversation'::regclass and conname = 'doc_conversation_fork_pair') then
		alter table doc_conversation
			add constraint doc_conversation_fork_pair check (
				(forked_from_turn_id is null) = (forked_from_conversation_id is null)
				and id is distinct from forked_from_conversation_id),
			add constraint doc_conversation_forked_from_chat foreign key (forked_from_conversation_id, owner_user_id)
				references doc_conversation (id, owner_user_id),
			add constraint doc_conversation_forked_from_turn foreign key (forked_from_turn_id, owner_user_id)
				references doc_turn (id, owner_user_id) deferrable;
	end if;
end;
$$;

create index if not exists doc_conversation_forked_from on doc_conversation (forked_from_turn_id)
	where forked_from_turn_id is not null;

commit;
