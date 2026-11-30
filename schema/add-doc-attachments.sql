begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_turn add column if not exists has_question_files boolean not null default false;

create table if not exists doc_turn_attachment (
	id uuid primary key default gen_random_uuid(),
	turn_id uuid not null,
	owner_user_id uuid not null,
	position smallint not null check (position between 1 and 4),
	name text not null check (name ~ '\S' and char_length(name) <= 255),
	content_type text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
	bytes integer not null check (bytes between 1 and 5000000),
	sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
	r2_key text not null,
	expires_at timestamptz not null,
	claim_id uuid,
	link_hash text,
	unique (turn_id, position),
	constraint doc_turn_attachment_claim check ((claim_id is null) = (link_hash is null)),
	constraint doc_turn_attachment_turn foreign key (turn_id, owner_user_id)
		references doc_turn (id, owner_user_id) on delete cascade
);

alter table doc_turn_attachment enable row level security;
drop policy if exists doc_turn_attachment_bind on doc_turn_attachment;
create policy doc_turn_attachment_bind on doc_turn_attachment for insert to engine with check (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
	and exists (
		select from doc_turn t where t.id = turn_id and t.owner_user_id = doc_turn_attachment.owner_user_id
			and t.has_question_files and t.state in ('queued', 'waiting')
	)
);
drop policy if exists doc_turn_attachment_read on doc_turn_attachment;
create policy doc_turn_attachment_read on doc_turn_attachment for select to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
	and claim_id::text = current_setting('engine.doc_attachment_claim', true)
	and link_hash = current_setting('engine.doc_link_hash', true)
	and expires_at > clock_timestamp()
	and exists (
		select from doc_turn t where t.id = turn_id and t.owner_user_id = doc_turn_attachment.owner_user_id
			and t.state = 'working' and t.claim_until > clock_timestamp() + interval '15 seconds'
			and t.claim_id = doc_turn_attachment.claim_id
			and not (t.claim_state @> '{"cancel_requested":true}'::jsonb)
	)
);
revoke all on doc_turn_attachment from public, engine_reader;
grant select (id, turn_id, position, name, content_type, bytes, r2_key, sha256) on doc_turn_attachment to engine;
grant insert (id, turn_id, owner_user_id, position, name, content_type, bytes, r2_key, sha256, expires_at)
	on doc_turn_attachment to engine;

create or replace function bind_doc_turn_attachments() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	update doc_turn_attachment set claim_id = new.claim_id, link_hash = l.credential_hash
	from doc_link l
	where turn_id = new.id and doc_turn_attachment.owner_user_id = new.owner_user_id
		and doc_turn_attachment.claim_id is null and expires_at > clock_timestamp()
		and l.owner_user_id = new.owner_user_id
		and l.credential_hash = current_setting('engine.doc_link_hash', true)
		and new.owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid;
	return null;
end $$;
revoke all on function bind_doc_turn_attachments() from public;
drop trigger if exists bind_doc_turn_attachments on doc_turn;
create trigger bind_doc_turn_attachments after update of claim_id on doc_turn
	for each row when (new.has_question_files and new.claim_id is not null
		and new.claim_state @> '{"prompt_released":false}'::jsonb)
	execute function bind_doc_turn_attachments();

commit;
