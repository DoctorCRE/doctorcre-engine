-- Install before deploying the Home partner ask reader and writers.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create unique index if not exists next_step_id_party_id on next_step (id, party_id);

create table if not exists partner_ask (
	id uuid primary key,
	created_at timestamptz not null default now(),
	author_id uuid not null,
	recipient_id uuid not null,
	is_account_partner boolean generated always as (true) stored,
	target_kind text not null,
	deal_id uuid,
	party_id uuid references party,
	note_id uuid,
	note_kind text generated always as ('note') stored,
	step_id uuid,
	assignment_change_id bigint references change,
	first_read_at timestamptz,
	resolved_at timestamptz,
	reply_id uuid,
	result_step_id uuid,
	result_step_change_id bigint references change,
	foreign key (author_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (recipient_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (party_id, target_kind) references party_role (party_id, role) deferrable initially deferred,
	foreign key (note_id, note_kind) references activity (id, kind) on delete cascade,
	foreign key (note_id, deal_id) references activity_about (activity_id, deal_id) on delete cascade,
	foreign key (note_id, party_id) references activity_about (activity_id, party_id) deferrable initially deferred,
	foreign key (step_id, deal_id) references next_step (id, deal_id) on delete cascade,
	foreign key (step_id, party_id) references next_step (id, party_id) on delete cascade deferrable initially deferred,
	foreign key (reply_id, note_kind) references activity (id, kind) on delete cascade,
	foreign key (reply_id, deal_id) references activity_about (activity_id, deal_id) on delete cascade,
	foreign key (reply_id, party_id) references activity_about (activity_id, party_id) deferrable initially deferred,
	foreign key (result_step_id, deal_id) references next_step (id, deal_id) on delete cascade,
	foreign key (result_step_id, party_id) references next_step (id, party_id) on delete cascade deferrable initially deferred,
	unique (note_id, recipient_id),
	unique (assignment_change_id, recipient_id),
	constraint partner_ask_distinct_partners check (author_id <> recipient_id),
	constraint partner_ask_target check (
		(target_kind = 'deal' and deal_id is not null and party_id is null)
		or (target_kind in ('lead', 'vendor') and party_id is not null and deal_id is null)),
	constraint partner_ask_source check (
		num_nonnulls(note_id, step_id) = 1 and (step_id is null) = (assignment_change_id is null)),
	constraint partner_ask_resolution check (
		(result_step_id is null) = (result_step_change_id is null)
		and ((resolved_at is null and num_nonnulls(reply_id, result_step_id) = 0)
			or (resolved_at is not null and first_read_at is not null and note_id is not null
				and num_nonnulls(reply_id, result_step_id) = 1)))
);

create index if not exists partner_ask_recipient_feed on partner_ask (recipient_id, created_at desc, id);
create index if not exists partner_ask_source_step on partner_ask (step_id) where step_id is not null;
create index if not exists partner_ask_reply on partner_ask (reply_id) where reply_id is not null;
create index if not exists partner_ask_result_step on partner_ask (result_step_id) where result_step_id is not null;
create index if not exists partner_ask_target_role on partner_ask (party_id, target_kind) where party_id is not null;

alter table partner_ask enable row level security;
drop policy if exists partner_ask_recipient on partner_ask;
create policy partner_ask_recipient on partner_ask for select to engine, engine_reader
	using (recipient_id = knowledge_partner());
drop policy if exists partner_ask_author on partner_ask;
create policy partner_ask_author on partner_ask for insert to engine
	with check (author_id = knowledge_partner());
drop policy if exists partner_ask_recipient_update on partner_ask;
create policy partner_ask_recipient_update on partner_ask for update to engine
	using (recipient_id = knowledge_partner());

grant select on partner_ask to engine, engine_reader;
grant insert (id, author_id, recipient_id, target_kind, deal_id, party_id, note_id, step_id, assignment_change_id)
	on partner_ask to engine;
grant update (first_read_at, resolved_at, reply_id, result_step_id, result_step_change_id)
	on partner_ask to engine;

commit;
