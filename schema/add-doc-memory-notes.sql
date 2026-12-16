begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_memory_note (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null default next.knowledge_partner() references app_user(id),
	key text not null default 'memory_note' check (key = 'memory_note'),
	scope text not null default 'personal' check (scope = 'personal'),
	note text not null constraint doc_memory_note_text check (
		char_length(note) between 1 and 500 and note ~ '^\S' and note ~ '\S$'),
	created_at timestamptz not null default now()
);

create index if not exists doc_memory_note_owner_recent on doc_memory_note (owner_user_id, created_at desc, id desc);

alter table doc_memory_note enable row level security;
drop policy if exists doc_memory_note_read on doc_memory_note;
create policy doc_memory_note_read on doc_memory_note for select to engine
	using (owner_user_id = next.knowledge_partner() and nullif(current_setting('engine.job', true), '') is null);
drop policy if exists doc_memory_note_add on doc_memory_note;
create policy doc_memory_note_add on doc_memory_note for insert to engine
	with check (owner_user_id = next.knowledge_partner() and nullif(current_setting('engine.job', true), '') is null);
drop policy if exists doc_memory_note_remove on doc_memory_note;
create policy doc_memory_note_remove on doc_memory_note for delete to engine
	using (owner_user_id = next.knowledge_partner() and nullif(current_setting('engine.job', true), '') is null);

revoke all on doc_memory_note from public, engine_reader;
grant select, delete on doc_memory_note to engine;
grant insert (note) on doc_memory_note to engine;
commit;
