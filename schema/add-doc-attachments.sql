begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_turn_attachment (
	id uuid primary key default gen_random_uuid(),
	turn_id uuid not null,
	owner_user_id uuid not null,
	kind text not null check (kind in ('pdf', 'photo')),
	expires_at timestamptz not null,
	claim_id uuid,
	constraint doc_turn_attachment_turn foreign key (turn_id, owner_user_id)
		references doc_turn (id, owner_user_id) on delete cascade
);
create index if not exists doc_turn_attachment_turn_id on doc_turn_attachment (turn_id);

alter table doc_turn_attachment enable row level security;
drop policy if exists doc_turn_attachment_bind on doc_turn_attachment;
create policy doc_turn_attachment_bind on doc_turn_attachment for insert to engine with check (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_turn_attachment_read on doc_turn_attachment;
create policy doc_turn_attachment_read on doc_turn_attachment for select to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
	and expires_at > clock_timestamp()
	and exists (
		select from doc_turn t where t.id = turn_id and t.owner_user_id = doc_turn_attachment.owner_user_id
			and t.state = 'working' and t.claim_until > clock_timestamp() + interval '15 seconds'
			and t.claim_id = doc_turn_attachment.claim_id
			and t.claim_id::text = current_setting('engine.doc_attachment_claim', true)
	)
);
revoke all on doc_turn_attachment from public, engine_reader;
grant select on doc_turn_attachment to engine;
grant insert (id, turn_id, owner_user_id, kind, expires_at) on doc_turn_attachment to engine;

commit;
