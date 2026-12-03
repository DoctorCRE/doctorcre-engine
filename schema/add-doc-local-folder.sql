begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_link add column if not exists id uuid not null default gen_random_uuid() unique;
alter table doc_link add column if not exists local_folder jsonb;
grant update (id, local_folder) on doc_link to engine;

create table if not exists doc_local_filing (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	turn_id uuid not null,
	link_id uuid not null,
	claim_id uuid not null,
	expires_at timestamptz not null,
	mode text not null check (mode in ('local_only', 'both')),
	file jsonb not null,
	inline_bytes jsonb,
	requested_path text not null check (length(requested_path) between 1 and 2048),
	target jsonb,
	approval_id uuid unique,
	deal_receipt jsonb,
	execution_id uuid unique,
	outcome jsonb,
	foreign key (turn_id, owner_user_id) references doc_turn (id, owner_user_id) on delete cascade,
	check (deal_receipt is null or mode = 'both'),
	check (execution_id is null or (approval_id is not null and target is not null and (mode = 'local_only' or deal_receipt is not null)))
);

alter table doc_local_filing enable row level security;
drop policy if exists doc_local_filing_owner on doc_local_filing;
create policy doc_local_filing_owner on doc_local_filing to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_local_filing from public, engine_reader;
grant select, insert on doc_local_filing to engine;
grant update (claim_id, expires_at, requested_path, target, approval_id, deal_receipt, execution_id, outcome) on doc_local_filing to engine;

commit;
