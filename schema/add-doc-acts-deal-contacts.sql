begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- #4449: background doc_work links an outside participant a filed email proves, and adds the contact when no record
-- holds them, under Doc handled with Undo.
create table if not exists doc_handled_deal_contact (
	id uuid primary key default gen_random_uuid(),
	doc_work_id uuid not null references doc_work (id),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	deal_id uuid not null references deal (id),
	-- Emptied when Undo removes the record, so a party still named here is one that remains.
	party_id uuid references party (id) on delete set null,
	party_name text not null check (party_name ~ '\S' and char_length(party_name) <= 120),
	email email_address not null,
	role text not null references role (slug)
		check (role in ('listing_agent', 'attorney', 'lender', 'property_owner', 'landlord_rep', 'developer', 'client_contact')),
	created_contact boolean not null,
	created_company_id uuid references party (id) on delete set null,
	company_name text check (company_name ~ '\S' and char_length(company_name) <= 120),
	identity_quote text not null check (identity_quote ~ '\S' and char_length(identity_quote) <= 500),
	identity_activity_id uuid not null references activity (id),
	role_quote text not null check (role_quote ~ '\S' and char_length(role_quote) <= 500),
	role_activity_id uuid not null references activity (id),
	source_activity_id uuid not null references activity (id),
	handled_at timestamptz not null default now() check (isfinite(handled_at)),
	undone_at timestamptz check (undone_at is null or isfinite(undone_at)),
	undone_by_user_id uuid references app_user (id),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	unique (doc_work_id, deal_id, email),
	constraint doc_handled_deal_contact_company_with_contact check (
		(created_company_id is null or company_name is not null) and (company_name is null or created_contact)),
	constraint doc_handled_deal_contact_undone check ((undone_at is null) = (undone_by_user_id is null))
);
create index if not exists doc_handled_deal_contact_owner on doc_handled_deal_contact (owner_user_id, handled_at desc, id desc);
create index if not exists doc_handled_deal_contact_deal on doc_handled_deal_contact (deal_id, email);

alter table doc_handled_deal_contact enable row level security;
drop policy if exists doc_handled_deal_contact_owner on doc_handled_deal_contact;
create policy doc_handled_deal_contact_owner on doc_handled_deal_contact
	for select to engine, engine_reader
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_deal_contact_job_read on doc_handled_deal_contact;
create policy doc_handled_deal_contact_job_read on doc_handled_deal_contact
	for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
drop policy if exists doc_handled_deal_contact_job on doc_handled_deal_contact;
create policy doc_handled_deal_contact_job on doc_handled_deal_contact
	for insert to engine
	with check (
		current_setting('engine.job', true) = 'doc_work'
		and undone_at is null
		and undone_by_user_id is null
		and exists (
			select from doc_work w
			where w.id = doc_handled_deal_contact.doc_work_id
				and w.owner_user_id = doc_handled_deal_contact.owner_user_id
				and w.state = 'working'
		)
	);
revoke all on doc_handled_deal_contact from public, engine_reader;
grant select on doc_handled_deal_contact to engine, engine_reader;
grant insert on doc_handled_deal_contact to engine;

-- A receipt and the rows it covers share one transaction time, so no row needs its own revision kept beside it.
create or replace function doc_work_insert_stands(p_table text, p_record jsonb, p_at timestamptz)
returns boolean
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select coalesce((
		select c.action = 'insert' and c.changed_by_job = 'doc_work' and c.changed_by_user_id is null and c.changed_at = p_at
		from change c
		where c.table_name = p_table and c.record = p_record
		order by c.id desc limit 1
	), false)
$$;
revoke all on function doc_work_insert_stands(text, jsonb, timestamptz) from public;
grant execute on function doc_work_insert_stands(text, jsonb, timestamptz) to engine, engine_reader;

create or replace function doc_handled_deal_contact_state(handled doc_handled_deal_contact)
returns text
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select case
		when handled.undone_at is not null then 'undone'
		when doc_work_insert_stands('deal_party', jsonb_build_object(
			'deal_id', handled.deal_id, 'party_id', handled.party_id, 'role', handled.role), handled.handled_at) then 'applied'
		else 'changed'
	end
$$;
revoke all on function doc_handled_deal_contact_state(doc_handled_deal_contact) from public;
grant execute on function doc_handled_deal_contact_state(doc_handled_deal_contact) to engine, engine_reader;

-- Read from the catalog, so a table added later also keeps a record it points at, whatever its own delete rule.
create or replace function row_is_referenced(p_table regclass, p_row jsonb, p_except regclass[])
returns boolean
language plpgsql stable set search_path = pg_catalog, next, pg_temp as $$
declare
	pointer record;
	found_row boolean;
begin
	for pointer in
		select c.conrelid::regclass as tbl,
			string_agg(format('%I = ($1 ->> %L)::%s', a.attname, target.attname, format_type(target.atttypid, null)), ' and ') as matches
		from pg_constraint c
		cross join lateral unnest(c.conkey, c.confkey) as key (col, target_col)
		join pg_attribute a on a.attrelid = c.conrelid and a.attnum = key.col
		join pg_attribute target on target.attrelid = c.confrelid and target.attnum = key.target_col
		where c.contype = 'f' and c.confrelid = p_table and c.conrelid <> all (p_except)
		group by c.oid, c.conrelid
	loop
		execute format('select exists (select from %s where %s)', pointer.tbl, pointer.matches) into found_row using p_row;
		if found_row then
			return true;
		end if;
	end loop;
	return false;
end $$;
revoke all on function row_is_referenced(regclass, jsonb, regclass[]) from public;

create or replace function undo_doc_handled_deal_contact(p_id uuid)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	partner uuid := knowledge_partner();
	handled doc_handled_deal_contact;
	link deal_party;
	contact party;
	company party;
begin
	if partner is null then
		raise insufficient_privilege using message = 'only a direct partner can undo a linked deal contact';
	end if;
	select * into handled from doc_handled_deal_contact
	where id = p_id and owner_user_id = partner;
	if not found then
		return 'not_found';
	end if;
	perform from deal where id = handled.deal_id for no key update;
	-- Held, so until this ends nothing new can point at a record it removes.
	perform from party where id in (handled.party_id, handled.created_company_id) order by id for update;
	select * into handled from doc_handled_deal_contact
	where id = p_id and owner_user_id = partner for update;
	if handled.undone_at is not null then
		return 'already_undone';
	end if;
	-- Every row is locked before its history is read, so a change saved while this waited counts.
	select * into link from deal_party
	where (deal_id, party_id, role) = (handled.deal_id, handled.party_id, handled.role) for update;
	if not found or doc_handled_deal_contact_state(handled) <> 'applied' then
		return 'version_conflict';
	end if;
	perform from party_email where party_id = handled.party_id for update;
	perform from party_phone where party_id = handled.party_id for update;
	perform from party_company where person_id = handled.party_id for update;
	if row_is_referenced('deal_party', to_jsonb(link), '{}') then
		return 'version_conflict';
	end if;
	delete from deal_party where (deal_id, party_id, role) = (link.deal_id, link.party_id, link.role);
	update doc_handled_deal_contact
	set undone_at = now(), undone_by_user_id = partner
	where id = p_id;

	select * into contact from party where id = handled.party_id;
	if handled.created_contact
		and doc_work_insert_stands('party', jsonb_build_object('id', contact.id), handled.handled_at)
		and not exists (
			select from (
				select 'party_email' as tbl, id from party_email where party_id = contact.id
				union all select 'party_phone', id from party_phone where party_id = contact.id
				union all select 'party_company', id from party_company where person_id = contact.id
			) child
			where not doc_work_insert_stands(child.tbl, jsonb_build_object('id', child.id), handled.handled_at)
		)
		-- A fact a partner took off the contact is an edit too, though no row is left to show it.
		and not exists (
			select from change c
			where c.table_name in ('party_email', 'party_phone', 'party_company') and c.action = 'delete'
				and contact.id::text in (c.old_value ->> 'party_id', c.old_value ->> 'person_id')
		)
		and not row_is_referenced('party', to_jsonb(contact),
			array['party_email', 'party_phone', 'party_company', 'doc_handled_deal_contact']::regclass[]) then
		delete from party_email where party_id = contact.id;
		delete from party_phone where party_id = contact.id;
		delete from party_company where person_id = contact.id;
		delete from party where id = contact.id;
	end if;

	select * into company from party where id = handled.created_company_id;
	if found
		and doc_work_insert_stands('party', jsonb_build_object('id', company.id), handled.handled_at)
		and not row_is_referenced('party', to_jsonb(company), array['doc_handled_deal_contact']::regclass[]) then
		delete from party where id = company.id;
	end if;
	return 'undone';
end $$;
revoke all on function undo_doc_handled_deal_contact(uuid) from public;
grant execute on function undo_doc_handled_deal_contact(uuid) to engine;

alter table doc_preference_signal drop constraint if exists doc_preference_signal_source,
	add constraint doc_preference_signal_source check (
		case when signal in ('rejected_work', 'edited_before_approve') then
			job_kind is not null and source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
		else job_kind is null and case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip', 'undo_playbook_step', 'undo_deal_fact', 'undo_deal_contact') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end end
	) not valid;
commit;

alter table next.doc_preference_signal validate constraint doc_preference_signal_source;
