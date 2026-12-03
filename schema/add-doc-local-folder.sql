begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_link add column if not exists id uuid not null default gen_random_uuid() unique;
alter table doc_link add column if not exists local_folder jsonb;
grant update (id, local_folder) on doc_link to engine;

commit;
