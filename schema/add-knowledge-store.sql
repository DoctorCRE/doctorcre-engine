begin;
set local search_path = next, pg_temp;

alter table market_city add column retired_on date check (isfinite(retired_on));
grant update (retired_on) on market_city to engine;
alter table deal add column market_city text,
	add foreign key (market_id, market_city) references market_city (market_id, city),
	add check (market_city is null or market_id is not null);
grant update (market_city) on deal to engine;

create table property_market_city (
	property_id uuid not null references property,
	market_id uuid not null,
	city text not null,
	source_locator text not null check (source_locator ~ '\S'),
	observed_on date not null check (isfinite(observed_on)),
	last_checked_on date not null check (isfinite(last_checked_on)),
	confirmed_address text not null check (confirmed_address ~ '\S'),
	confirmed_county_fips county_fips not null,
	primary key (property_id, market_id),
	foreign key (market_id, city) references market_city (market_id, city),
	check (observed_on <= last_checked_on)
);

create table deal_town_history (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	property_id uuid not null references property,
	market_id uuid not null,
	city text not null,
	confirmed_county_fips county_fips not null,
	closed_on date not null check (isfinite(closed_on)),
	close_phase_at timestamptz,
	import_key text check (import_key ~ '\S'),
	evidence_locator text not null check (evidence_locator ~ '\S'),
	confirmed_by_user_id uuid not null,
	confirmer_is_partner boolean generated always as (true) stored,
	confirmed_at timestamptz not null default statement_timestamp(),
	supersedes_id uuid unique references deal_town_history,
	foreign key (confirmed_by_user_id, confirmer_is_partner) references app_user (id, is_account_partner),
	foreign key (market_id, city) references market_city (market_id, city),
	foreign key (deal_id, close_phase_at) references deal_phase_change (deal_id, happened_at),
	check (num_nonnulls(close_phase_at, import_key) = 1)
);
create unique index deal_town_history_original on deal_town_history
	(deal_id, property_id, close_phase_at, import_key) nulls not distinct where supersedes_id is null;

create function valid_evidence_locators(locators text[]) returns boolean
language sql immutable
return cardinality(locators) > 0 and not exists (
	select from unnest(locators) locator where locator is null or locator !~ '\S'
);

create table deal_town_history_agent (
	history_id uuid not null references deal_town_history,
	party_id uuid not null references party,
	evidence_locators text[] not null check (valid_evidence_locators(evidence_locators)),
	primary key (history_id, party_id)
);

create table knowledge_import_reconciliation (
	source_key text primary key check (source_key ~ '\S'),
	source_fingerprint text not null check (source_fingerprint ~ '^[0-9a-f]{64}$'),
	disposition text not null check (disposition in ('represented', 'archived', 'unresolved'))
);
revoke all on knowledge_import_reconciliation from public, engine, engine_reader;

create table knowledge_item (
	id uuid primary key default gen_random_uuid(),
	kind text not null check (kind in ('workflow', 'playbook', 'rule_of_thumb', 'market_observation',
		'lender_term', 'company_rule', 'doctrine', 'procedure', 'rubric', 'lesson')),
	private_to_user_id uuid,
	owner_is_partner boolean generated always as (true) stored,
	foreign key (private_to_user_id, owner_is_partner) references app_user (id, is_account_partner),
	check (kind <> 'workflow' or private_to_user_id is null)
);

create table knowledge_revision (
	item_id uuid not null references knowledge_item,
	version integer not null check (version > 0),
	title text not null check (title ~ '\S'),
	notes text check (notes ~ '\S'),
	status text not null default 'draft'
		check (status in ('draft', 'proposed', 'approved', 'declined', 'retired', 'reference')),
	effective_on date check (isfinite(effective_on)),
	last_checked_on date check (isfinite(last_checked_on)),
	approved_by_user_id uuid,
	approved_at timestamptz check (isfinite(approved_at)),
	approver_is_partner boolean generated always as (true) stored,
	import_key text unique check (import_key ~ '\S'),
	measure text,
	unit text,
	amount numeric,
	upper_amount numeric,
	denominator numeric,
	denominator_unit text,
	age_band text,
	vendor_party_id uuid,
	loan_program text,
	expires_on date check (isfinite(expires_on)),
	foreign key (vendor_party_id, loan_program) references vendor_loan_program match full on update cascade,
	primary key (item_id, version),
	foreign key (approved_by_user_id, approver_is_partner) references app_user (id, is_account_partner),
	check (case when status in ('approved', 'retired') then
		num_nonnulls(effective_on, last_checked_on, approved_by_user_id, approved_at) = 4
		else num_nonnulls(approved_by_user_id, approved_at) = 0 end)
);

create unique index knowledge_revision_one_proposal on knowledge_revision (item_id)
	where status = 'proposed';

create table knowledge_source (
	id uuid primary key default gen_random_uuid(),
	item_id uuid not null,
	version integer not null,
	observed_on date check (isfinite(observed_on)),
	locator text check (locator ~ '\S'),
	document_id uuid references document,
	activity_id uuid references activity,
	deal_id uuid references deal,
	foreign key (item_id, version) references knowledge_revision,
	check (num_nonnulls(locator, document_id, activity_id, deal_id) = 1),
	unique nulls not distinct (item_id, version, locator, document_id, activity_id, deal_id)
);

create table knowledge_topic (
	slug text primary key check (slug ~ '^[a-z][a-z0-9_]*$'),
	label text not null unique check (label ~ '\S')
);

create table knowledge_revision_topic (
	item_id uuid not null,
	version integer not null,
	topic text not null references knowledge_topic,
	primary key (item_id, version, topic),
	foreign key (item_id, version) references knowledge_revision
);

create function knowledge_partner() returns uuid
language sql stable
return (
	select id from app_user
	where id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner
		and nullif(current_setting('engine.job', true), '') is null
);

create function knowledge_business_day() returns date
language sql stable
return (now() at time zone 'America/Chicago')::date;

alter table knowledge_revision add column home_review_id uuid not null default gen_random_uuid() unique;
alter table property_market_city add column home_review_id uuid not null default gen_random_uuid() unique;

alter table home_mark
	add column knowledge_revision_id uuid references knowledge_revision (home_review_id),
	add column town_confirmation_id uuid references property_market_city (home_review_id);
alter table home_mark
	alter column item_id set expression as (coalesce(next_step_id, call_follow_up_id, home_update_id, proposal_id, reply_draft_id,
		knowledge_revision_id, town_confirmation_id)),
	alter column item_kind set expression as (
		case when next_step_id is not null then 'next_step'
			when call_follow_up_id is not null then 'call_follow_up'
			when home_update_id is not null then 'home_update'
			when proposal_id is not null then 'proposal'
			when reply_draft_id is not null then 'reply_draft'
			when knowledge_revision_id is not null then 'knowledge_revision'
			when town_confirmation_id is not null then 'town_confirmation' end),
	drop constraint home_mark_one_item,
	drop constraint home_mark_drop_kind,
	add constraint home_mark_one_item check (num_nonnulls(next_step_id, call_follow_up_id, home_update_id,
		proposal_id, reply_draft_id, knowledge_revision_id, town_confirmation_id) = 1),
	add constraint home_mark_drop_kind check (disposition is distinct from 'dropped' or item_kind in (
		'call_follow_up', 'home_update', 'reply_draft', 'knowledge_revision', 'town_confirmation')),
	add constraint home_mark_knowledge_disposition check (
		item_kind not in ('knowledge_revision', 'town_confirmation') or waiting_on_party_id is null);
alter table home_mark enable row level security;
create policy home_mark_knowledge_owner on home_mark to engine, engine_reader using (
	item_kind not in ('knowledge_revision', 'town_confirmation') or user_id = knowledge_partner()
) with check (
	item_kind not in ('knowledge_revision', 'town_confirmation') or user_id = knowledge_partner() and (
		knowledge_revision_id is not null and exists (
			select from knowledge_revision r where r.home_review_id = knowledge_revision_id)
		or town_confirmation_id is not null and exists (
			select from property_market_city t where t.home_review_id = town_confirmation_id)
	)
);

create function valid_knowledge_amounts(metric text, quantity numeric, upper_quantity numeric, base_quantity numeric)
returns boolean language sql immutable
return (
	quantity >= 0 and quantity < 'Infinity'::numeric
	and (upper_quantity is null or (upper_quantity > quantity and upper_quantity < 'Infinity'::numeric))
	and (metric not in ('practice_count', 'population', 'households', 'median_household_income', 'age_band_population')
		or upper_quantity is null)
	and (metric not in ('practice_count', 'population', 'households', 'age_band_population', 'loan_term')
		or quantity = trunc(quantity) and (upper_quantity is null or upper_quantity = trunc(upper_quantity)))
	and (metric <> 'loan_term' or quantity > 0)
	and (metric <> 'ltv' or coalesce(upper_quantity, quantity) <= 1)
	and case when metric = 'vacant_area' then
		base_quantity > 0 and base_quantity < 'Infinity'::numeric
			and coalesce(upper_quantity, quantity) <= base_quantity
		else base_quantity is null end
);

create function check_knowledge_measure(item_kind text, r knowledge_revision) returns void
language plpgsql as $$
begin
	if item_kind not in ('rule_of_thumb', 'market_observation', 'lender_term') then
		if num_nonnulls(r.measure, r.unit, r.amount, r.upper_amount, r.denominator, r.denominator_unit,
			r.age_band, r.vendor_party_id, r.loan_program, r.expires_on) = 0 then
			return;
		end if;
	elsif r.amount is not null and valid_knowledge_amounts(r.measure, r.amount, r.upper_amount, r.denominator)
		and (r.measure = 'age_band_population' and r.age_band in ('0_17','18_34','35_54','55_64','65_plus')
			or r.measure <> 'age_band_population' and r.age_band is null)
		and (r.measure = 'vacant_area' and r.denominator_unit = 'square_feet'
			or r.measure <> 'vacant_area' and r.denominator_unit is null)
		and (case item_kind
			when 'rule_of_thumb' then
				(r.measure, r.unit) = ('space_per_operatory', 'square_feet_per_operatory')
				and num_nonnulls(r.vendor_party_id, r.loan_program, r.expires_on) = 0
			when 'market_observation' then
				(r.measure, r.unit) in (('asking_rent', 'usd_per_square_foot_per_year'),
					('vacant_area', 'square_feet'), ('practice_count', 'practice_locations'),
					('population', 'people'), ('households', 'households'),
					('median_household_income', 'usd'), ('age_band_population', 'people'))
				and num_nonnulls(r.vendor_party_id, r.loan_program, r.expires_on) = 0
			when 'lender_term' then
				(r.measure, r.unit) in (('loan_amount', 'usd'), ('loan_term', 'months'),
					('ltv', 'fraction'), ('minimum_dscr', 'ratio'))
				and num_nonnulls(r.vendor_party_id, r.loan_program) = 2
				and (r.expires_on is null or r.effective_on is null or r.expires_on > r.effective_on)
			end) then
		return;
	end if;
	raise exception 'Knowledge measure, unit, or value is invalid' using errcode = 'check_violation';
end $$;

create function knowledge_owner_copy() returns boolean
language sql stable
return current_setting('engine.job', true) is not distinct from 'old_system' and pg_has_role(
	coalesce(nullif(current_setting('role', true), 'none'), session_user::text)::name,
	(select relowner from pg_class where oid = 'knowledge_revision'::regclass), 'USAGE'
);

create function guard_knowledge_revision() returns trigger
language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	copying boolean := new.import_key is not null and knowledge_owner_copy();
	item knowledge_item;
	latest integer;
begin
	select * into item from knowledge_item where id = new.item_id for update;
	if tg_op = 'UPDATE' and new.vendor_party_id is distinct from old.vendor_party_id
		and new.vendor_party_id = merge_survivor(old.vendor_party_id)
		and (to_jsonb(new) - array['vendor_party_id', 'approver_is_partner']) =
			(to_jsonb(old) - array['vendor_party_id', 'approver_is_partner']) then
		return new;
	end if;
	if not found or (item.private_to_user_id is not null and item.private_to_user_id is distinct from partner
		and not copying) then
		raise exception 'Knowledge item unavailable' using errcode = 'no_data_found';
	end if;
	perform check_knowledge_measure(item.kind, new);
	if tg_op = 'UPDATE' and new.status in ('approved', 'retired') then
		perform lock_knowledge_scope_markets(new.item_id);
	end if;
	select version into latest from knowledge_revision where item_id = new.item_id order by version desc limit 1;
	if tg_op = 'INSERT' then
		if new.status <> 'draft' or (new.version is not null and new.version <> coalesce(latest, 0) + 1) then
			raise exception 'Knowledge revisions start as the next draft' using errcode = 'check_violation';
		end if;
		if exists (
			select from knowledge_revision where (item_id, version) = (new.item_id, latest)
				and (status = 'proposed' or status = 'draft' and partner is null)
		) then
			raise exception 'Knowledge item already has a pending revision' using errcode = 'unique_violation';
		end if;
		new.version := coalesce(latest, 0) + 1;
		new.approved_by_user_id := null;
		new.approved_at := null;
		return new;
	end if;

	if old.version <> latest then
		raise exception 'Knowledge revision is stale' using errcode = 'no_data_found';
	end if;
	if (new.item_id, new.version, new.import_key) is distinct from (old.item_id, old.version, old.import_key)
		or old.status not in ('draft', 'proposed') then
		raise exception 'Knowledge revision is sealed or stale' using errcode = 'check_violation';
	end if;
	if old.status = 'proposed' and (new.title, new.notes, new.measure, new.unit, new.amount, new.upper_amount, new.denominator,
		new.denominator_unit, new.age_band, new.vendor_party_id, new.loan_program, new.expires_on)
		is distinct from (old.title, old.notes, old.measure, old.unit, old.amount, old.upper_amount,
			old.denominator, old.denominator_unit, old.age_band, old.vendor_party_id, old.loan_program, old.expires_on) then
		raise exception 'Knowledge proposal content is sealed' using errcode = 'check_violation';
	end if;
	if copying and old.status = 'draft' and new.status = 'reference' then
		return new;
	end if;
	if new.status <> old.status and (partner is null or not (
		old.status = 'draft' and ((item.kind = 'lesson' and new.status = 'reference')
			or (item.kind <> 'lesson' and new.status = 'proposed'))
		or old.status = 'proposed' and (new.status in ('approved', 'declined')
			or (new.status = 'retired' and item.kind <> 'workflow'))
	)) or (old.status = 'proposed' and new.status = 'proposed') then
		raise exception 'Knowledge transition requires an eligible revision and a direct partner'
			using errcode = 'check_violation';
	end if;

	new.approved_by_user_id := case when new.status in ('approved', 'retired') then partner end;
	new.approved_at := case when new.status in ('approved', 'retired') then statement_timestamp() end;
	return new;
end $$;

create function check_knowledge_revision() returns trigger
language plpgsql security definer as $$
declare
	item_kind text;
	prior_date date;
begin
	select kind into item_kind from knowledge_item where id = new.item_id;
	if (item_kind in ('doctrine', 'playbook', 'lesson', 'company_rule', 'procedure', 'rubric')
		or new.status = 'retired') and new.notes is null then
		raise exception 'Knowledge revision needs notes' using errcode = 'check_violation';
	end if;
	if item_kind = 'company_rule' and new.status in ('proposed', 'approved') and not exists (
		select from knowledge_scope where (item_id, version) = (new.item_id, new.version)
	) then
		raise exception 'Company rule needs a scope' using errcode = 'check_violation';
	end if;
	if new.status in ('approved', 'retired') then
		if item_kind = 'lesson' then
			raise exception 'Knowledge kind cannot be approved' using errcode = 'check_violation';
		end if;
		if not exists (select from knowledge_revision_topic where (item_id, version) = (new.item_id, new.version)) then
			raise exception 'Knowledge revision needs a topic' using errcode = 'check_violation';
		end if;
		if new.last_checked_on > (new.approved_at at time zone 'America/Chicago')::date
			or not exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version))
			or exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version)
				and observed_on > new.last_checked_on) then
			raise exception 'Knowledge revision needs a source checked by approval' using errcode = 'check_violation';
		end if;
		if new.status = 'approved' then
			perform check_knowledge_scope_approval(new.item_id, new.version, new.measure, item_kind);
		end if;
		if item_kind = 'market_observation' then
			perform check_observation_counties(new.item_id);
		end if;
		select max(effective_on) into prior_date from knowledge_revision
		where item_id = new.item_id and version < new.version and status in ('approved', 'retired');
		if new.effective_on < prior_date or (new.status = 'retired' and prior_date is null) then
			raise exception 'Knowledge effective dates must follow the revision chain' using errcode = 'check_violation';
		end if;
	end if;
	return null;
end $$;

create trigger guard_knowledge_revision before insert or update on knowledge_revision
	for each row execute function guard_knowledge_revision();
create constraint trigger check_knowledge_revision after update on knowledge_revision
	deferrable initially deferred for each row when (old.status is distinct from new.status)
	execute function check_knowledge_revision();
create function decide_knowledge_revision(wanted_item uuid, wanted_version integer, expected_status text,
	result_status text, effective_day date default null, checked_day date default null)
returns knowledge_revision
language plpgsql as $$
declare
	saved knowledge_revision;
begin
	if knowledge_partner() is null or result_status not in ('proposed', 'reference', 'approved', 'declined', 'retired') then
		raise exception 'Knowledge revision unavailable' using errcode = 'no_data_found';
	end if;
	update knowledge_revision
	set status = result_status, effective_on = effective_day, last_checked_on = checked_day
	where (item_id, version, status) = (wanted_item, wanted_version, expected_status)
		and version = (select max(r.version) from knowledge_revision r where r.item_id = wanted_item)
	returning * into saved;
	if not found then
		raise exception 'Knowledge revision unavailable' using errcode = 'no_data_found';
	end if;
	return saved;
end $$;

create function knowledge_source_accessible(source_activity uuid, source_document uuid) returns boolean
language sql stable
begin atomic
	select (source_activity is null or not exists (select from email where activity_id = source_activity)
		or exists (select from email_mailbox where activity_id = source_activity and user_id = knowledge_partner()))
	and (source_document is null or exists (
		select from document d where d.id = source_document and (
			d.deal_id is not null or exists (select from party_document pd where pd.document_id = d.id)
			or not exists (select from email_document ed where ed.document_id = d.id)
				and not exists (select from reply_draft_document dd where dd.document_id = d.id)
			or exists (select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
				where ed.document_id = d.id and m.user_id = knowledge_partner())
			or exists (select from reply_draft_document dd join reply_draft r on r.id = dd.reply_draft_id
				where dd.document_id = d.id and r.owner_user_id = knowledge_partner())
		)
	));
end;

create function current_knowledge_revision(wanted_item uuid, on_day date default knowledge_business_day())
returns setof knowledge_revision
language sql stable as $$
	select current_revision.* from (
		select r.* from knowledge_revision r
		where r.item_id = wanted_item and r.status in ('approved', 'retired') and r.effective_on <= on_day
		order by r.version desc limit 1
	) current_revision where status = 'approved' and (expires_on is null or on_day < expires_on) and exists (
		select from knowledge_source source where (source.item_id, source.version) =
			(current_revision.item_id, current_revision.version)
			and knowledge_source_accessible(source.activity_id, source.document_id)
	);
$$;

-- The stored UUID lets the deal history lookup use the index with row security active.
-- This rewrites change, which measured 28,040 rows and 29 MB in staging.
alter table change add column deal_party_deal_id uuid generated always as
	(case when table_name = 'deal_party' then (record ->> 'deal_id')::uuid end) stored;
drop index change_deal_party;
create index change_deal_party on change (deal_party_deal_id) where table_name = 'deal_party';

-- Keep both history reads in step with next.sql.
create or replace function everything_about_deal(wanted uuid) returns jsonb
language sql stable
begin atomic
	select jsonb_build_object(
		'deal', to_jsonb(d),
		'phases', (
			select coalesce(jsonb_agg(to_jsonb(c) - array['deal_id', 'call_activity_id', 'call_kind', 'call_move_id']
				order by c.happened_at), '[]')
			from deal_phase_change c
			where c.deal_id = d.id
		),
		'properties', (
			select coalesce(jsonb_agg(to_jsonb(p) order by p.address), '[]')
			from deal_property dp join property p on p.id = dp.property_id
			where dp.deal_id = d.id
		),
		'parties', (
			select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('role', dp.role) order by dp.role, p.name), '[]')
			from deal_party dp join party p on p.id = dp.party_id
			where dp.deal_id = d.id
		),
		'offers', (
			select coalesce(jsonb_agg(to_jsonb(o) - array['deal_id', 'import_source', 'import_id', 'import_record'] || jsonb_build_object('documents', (
				select coalesce(jsonb_agg(to_jsonb(doc) order by doc.name, doc.id), '[]')
				from offer_document od join document doc on doc.id = od.document_id
				where od.offer_id = o.id
			), 'claims', (
				select coalesce(jsonb_agg(to_jsonb(c) - 'offer_id' order by c.claim_type), '[]')
				from offer_claim c
				where c.offer_id = o.id
			)) order by o.round), '[]')
			from offer o
			where o.deal_id = d.id
		),
		'activity', (
			select coalesce(jsonb_agg(activity_entry(a) order by a.happened_at, a.id), '[]')
			from activity_about aa join activity a on a.id = aa.activity_id
			where aa.deal_id = d.id
		),
		'next_steps', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['deal_id', 'party_id', 'property_id', 'call_activity_id',
				'call_kind', 'call_evidence_quote', 'call_contact_party_id', 'home_step_id', 'home_call_follow_up_id']
				order by s.due_on nulls last, s.id), '[]')
			from next_step s
			where s.deal_id = d.id
		),
		'critical_dates', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_id' order by c.due_on, c.id), '[]')
			from critical_date c
			where c.deal_id = d.id and c.status = 'open'
		),
		'critical_date_proposals', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_id' order by c.due_on, c.id), '[]')
			from critical_date c
			where c.deal_id = d.id and c.status = 'proposed'
		),
		'earlier_parties', (
			select coalesce(jsonb_agg(to_jsonb(e) - 'deal_id' || jsonb_build_object('party', to_jsonb(p))
				order by e.ended_at, e.id), '[]')
			from imported_deal_party e join party p on p.id = e.party_id
			where e.deal_id = d.id
		),
		'earlier_owners', (
			select coalesce(jsonb_agg(to_jsonb(o) - 'deal_id' order by o.ended_at, o.id), '[]')
			from imported_deal_owner o
			where o.deal_id = d.id
		),
		'history', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_party_deal_id' order by c.changed_at, c.id), '[]')
			from change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id)
				or c.table_name = 'deal_party' and c.deal_party_deal_id = d.id
		),
		'imported_deal_history', coalesce((select events from deal_imported_history h where h.deal_id = d.id), '[]'),
		'imported_history', (
			select coalesce(jsonb_agg(to_jsonb(c) order by c.changed_at, c.id), '[]')
			from imported_change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id)
		)
	)
	from deal d
	where d.id = wanted;
end;

create or replace function everything_about_party(wanted uuid) returns jsonb
language sql stable
begin atomic
	with subject as (
		select * from party where id = coalesce((select survivor_id from merged_party where id = wanted), wanted)
	), records as (
		select jsonb_build_object('id', id) as record from subject
		union all
		select jsonb_build_object('id', m.id) from merged_party m
		where m.survivor_id = (select id from subject)
	)
	select jsonb_build_object(
		'party', to_jsonb(p),
		'history', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_party_deal_id' order by c.changed_at, c.id), '[]')
			from change c join records r on r.record = c.record where c.table_name = 'party'
		),
		'imported_history', (
			select coalesce(jsonb_agg(to_jsonb(c) order by c.changed_at, c.id), '[]')
			from imported_change c join records r on r.record = c.record where c.table_name = 'party'
		),
		'do_not_contact', (
			select to_jsonb(r) - 'party_id' || jsonb_build_object('active', a.party_id is not null)
			from do_not_contact r left join active_do_not_contact a using (party_id) where r.party_id = p.id
		),
		'outreach_draft', (
			select to_jsonb(d) - array['party_id', 'role', 'requires_human_send', 'dispatchable']
			from lead_contact_draft d where d.party_id = p.id
		),
		'brands', (
			select coalesce(jsonb_agg(to_jsonb(b) - 'brand_kind'
				|| jsonb_build_object('party', to_jsonb(other)) order by b.started_on, b.id), '[]')
			from client_brand b join party other on other.id = case when b.location_id = p.id then b.brand_id else b.location_id end
			where p.id in (b.location_id, b.brand_id)
		),
		'national_account_owners', (
			select coalesce(jsonb_agg(to_jsonb(o) - 'owner_is_partner'
				|| jsonb_build_object('party', to_jsonb(other)) order by o.started_on, o.id), '[]')
			from national_account_owner o join party other on other.id = case when o.account_id = p.id then o.owner_id else o.account_id end
			where p.id in (o.account_id, o.owner_id)
		),
		'leases', (
			select coalesce(jsonb_agg(to_jsonb(l) - array['party_id', 'client_role'] || jsonb_build_object(
				'property', to_jsonb(pr), 'versions', (
					select coalesce(jsonb_agg(to_jsonb(v) - array['lease_id', 'previous_version'] || jsonb_build_object(
						'document', (select to_jsonb(doc) from document doc where doc.id = v.document_id),
						'suites', (
							select coalesce(jsonb_agg(to_jsonb(s) order by s.label nulls last, s.id), '[]')
							from lease_suite ls join suite s on s.id = ls.suite_id where ls.lease_version_id = v.id
						), 'options', (
							select coalesce(jsonb_agg(to_jsonb(o) - 'lease_version_id' order by o.number), '[]')
							from lease_option o where o.lease_version_id = v.id
						)) order by v.version), '[]')
					from lease_version v where v.lease_id = l.id
				)) order by pr.address, l.id), '[]')
			from lease l join property pr on pr.id = l.property_id where l.party_id = p.id
		),
		'emails', (
			select coalesce(jsonb_agg(to_jsonb(e) - 'party_id' order by e.is_primary desc, e.address, e.id), '[]')
			from party_email e where e.party_id = p.id
		),
		'phones', (
			select coalesce(jsonb_agg(to_jsonb(n) - 'party_id'
				order by n.is_primary desc, n.number, n.extension nulls last, n.id), '[]')
			from party_phone n where n.party_id = p.id
		),
		'companies', (
			select coalesce(jsonb_agg(to_jsonb(c) - array['person_kind', 'company_kind'] || jsonb_build_object(
				'party', to_jsonb(other))
				order by c.started_on nulls last, c.id), '[]')
			from party_company c join party other on other.id = case when c.person_id = p.id then c.company_id else c.person_id end
			where p.id in (c.person_id, c.company_id)
		),
		'roles', (
			select coalesce(jsonb_agg(to_jsonb(r) - 'party_id' || jsonb_build_object('client', (
				select to_jsonb(c) - array['party_id', 'role'] || jsonb_build_object('current_status', cs.status)
				from client c join client_status cs using (party_id) where c.party_id = p.id and r.role = 'client'
			)) order by r.role), '[]')
			from party_role r where r.party_id = p.id
		),
		'specialties', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['person_id', 'person_kind'] order by s.specialty), '[]')
			from party_specialty s where s.person_id = p.id
		),
		'territories', (
			select coalesce(jsonb_agg(to_jsonb(pt) - 'party_id' || jsonb_build_object('territory', to_jsonb(t) || jsonb_build_object(
				'pieces', (
					select coalesce(jsonb_agg(to_jsonb(piece) - 'territory_id' || jsonb_build_object('market', to_jsonb(m))
						order by piece.state_fips nulls last, m.name nulls last, piece.miles nulls last, piece.id), '[]')
					from territory_piece piece left join market m on m.id = piece.market_id where piece.territory_id = t.id
				))) order by pt.started_on nulls last, pt.id), '[]')
			from party_territory pt join territory t on t.id = pt.territory_id where pt.party_id = p.id
		),
		'vendor_verticals', (
			select coalesce(jsonb_agg(to_jsonb(v) - array['party_id', 'role'] order by v.vertical), '[]')
			from vendor_vertical v where v.party_id = p.id
		),
		'vendor_loan_programs', (
			select coalesce(jsonb_agg(to_jsonb(l) - array['party_id', 'role'] order by l.loan_program), '[]')
			from vendor_loan_program l where l.party_id = p.id
		),
		'deals', (
			select coalesce(jsonb_agg(to_jsonb(d) || jsonb_build_object('role', dp.role)
				order by d.name, d.id, dp.role), '[]')
			from deal_party dp join deal d on d.id = dp.deal_id where dp.party_id = p.id
		),
		'links', (
			select coalesce(jsonb_agg(to_jsonb(l) || jsonb_build_object('party', to_jsonb(other)) order by l.kind, l.started_on nulls last, l.id), '[]')
			from party_link l join party other on other.id = case when l.party_id = p.id then l.other_party_id else l.party_id end
			where p.id in (l.party_id, l.other_party_id)
		),
		'introductions', (
			select coalesce(jsonb_agg(to_jsonb(i) - 'vendor_role' || jsonb_build_object('party', to_jsonb(other))
				order by i.introduced_on nulls last, i.id), '[]')
			from introduction i join party other on other.id = case when i.vendor_id = p.id then i.introduced_party_id else i.vendor_id end
			where p.id in (i.vendor_id, i.introduced_party_id)
		),
		'activity', (
			select coalesce(jsonb_agg(activity_entry(a) order by a.happened_at, a.id), '[]')
			from activity_about aa join activity a on a.id = aa.activity_id where aa.party_id = p.id
		),
		'next_steps', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['deal_id', 'party_id', 'property_id', 'call_activity_id',
				'call_kind', 'call_evidence_quote', 'call_contact_party_id', 'home_step_id', 'home_call_follow_up_id']
				order by s.due_on nulls last, s.id), '[]')
			from next_step s where s.party_id = p.id
		),
		'proposals', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['deal_id', 'party_id', 'property_id']
				order by s.created_at, s.id), '[]')
			from proposal s where s.party_id = p.id and s.status = 'pending'
		)
	)
	from subject p;
end;

alter table change enable row level security;
create policy exclude_knowledge_change on change for select to engine using (
	table_name not in ('knowledge_item', 'knowledge_revision', 'knowledge_source', 'knowledge_topic', 'knowledge_revision_topic',
		'knowledge_scope', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history', 'deal_town_history_agent',
		'deal_todo_progress', 'playbook_completion', 'playbook_override')
	and (table_name <> 'home_mark' or coalesce(record ->> 'item_kind', '') not in ('knowledge_revision', 'town_confirmation')
		or record ->> 'user_id' = knowledge_partner()::text)
);

alter table save_receipt add column knowledge_item_id uuid references knowledge_item;
alter table save_receipt enable row level security;
create policy legacy_receipt on save_receipt to engine, engine_reader using (knowledge_item_id is null);
revoke insert on save_receipt from engine;
grant insert (idempotency_key, created_at, verb, request_hash, answer) on save_receipt to engine;

alter table save_receipt add column knowledge_user_id uuid references app_user;
alter policy legacy_receipt on save_receipt using (knowledge_item_id is null and knowledge_user_id is null);
create policy knowledge_decision_receipt on save_receipt to engine using (
	knowledge_user_id = knowledge_partner()
	and (knowledge_item_id is null or exists (select from knowledge_item where id = knowledge_item_id))
);
grant insert (knowledge_item_id, knowledge_user_id) on save_receipt to engine;

create function protect_knowledge_history() returns void
language sql as $$
create or replace view next_partner.change with (security_barrier = true) as
	select c.id, c.table_name, c.record, c.action,
		case when c.table_name = 'home_update' then c.old_value - 'what' else c.old_value end as old_value,
		case when c.table_name = 'home_update' then c.new_value - 'what' else c.new_value end as new_value,
		c.merge_of, c.changed_by_user_id, c.changed_by_job, c.changed_for_user_id, c.changed_at
	from change c
	where case
	when c.table_name = 'lead_stage_move' then exists (
		select from lead_stage_move m left join next_partner.activity a on a.id = m.activity_id
		where m.id = (c.record ->> 'id')::uuid and (m.activity_id is null or a.id is not null))
	when c.table_name = 'home_update' then exists (
		select from next_partner.home_update u where u.id = (c.record ->> 'id')::uuid)
	when c.table_name = 'home_mark' and c.record ->> 'item_kind' in ('knowledge_revision', 'town_confirmation')
		then c.record ->> 'user_id' = current_setting('engine.user_id', true)
			and nullif(current_setting('engine.job', true), '') is null
	else c.table_name not in ('knowledge_item', 'knowledge_revision', 'knowledge_source', 'knowledge_topic', 'knowledge_revision_topic',
		'knowledge_scope', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history', 'deal_town_history_agent',
		'deal_todo_progress', 'playbook_completion', 'playbook_override') end;
$$;

do $$ begin
	execute format('alter function protect_knowledge_history() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function protect_knowledge_history() from public;
select protect_knowledge_history();

create table practice_stage (
	slug text primary key check (slug ~ '^[a-z][a-z0-9_]*$'),
	label text not null unique check (label ~ '\S')
);

create table workflow (
	id uuid primary key references knowledge_item,
	deal_kind text not null references deal_kind,
	selector text not null check (selector in ('standard', 'renewal', 'fallback')),
	unique (deal_kind, selector),
	check ((selector <> 'renewal' or deal_kind = 'lease') and (selector <> 'fallback' or deal_kind = 'other'))
);

create table todo (
	key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
	completion_mode text not null check (completion_mode in ('evidence', 'partner_checked', 'timing_only'))
);

create table playbook_step (
	workflow_id uuid not null references workflow,
	version integer not null,
	todo_key text not null references todo,
	phase text not null references phase check (phase in
		('pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed')),
	position integer not null check (position > 0),
	label text not null check (label ~ '\S'),
	common boolean not null,
	notes text check (notes ~ '\S'),
	primary key (workflow_id, version, todo_key),
	unique (workflow_id, version, phase, position) deferrable initially deferred,
	foreign key (workflow_id, version) references knowledge_revision
);

create table knowledge_scope (
	id uuid primary key default gen_random_uuid(),
	item_id uuid not null,
	version integer not null,
	deal_kind text references deal_kind,
	practice_type text references practice_type,
	practice_stage text references practice_stage,
	market_id uuid references market,
	market_city text,
	client_party_id uuid,
	client_role text generated always as ('client') stored,
	deal_id uuid references deal,
	workflow_id uuid references workflow,
	todo_key text references todo,
	foreign key (item_id, version) references knowledge_revision,
	foreign key (client_party_id, client_role) references party_role deferrable initially deferred,
	foreign key (market_id, market_city) references market_city (market_id, city),
	check (market_city is null or market_id is not null),
	check (num_nonnulls(deal_kind, practice_type, practice_stage, market_id, client_party_id,
		deal_id, workflow_id, todo_key) > 0),
	unique nulls not distinct (item_id, version, deal_kind, practice_type, practice_stage, market_id, market_city,
		client_party_id, deal_id, workflow_id, todo_key)
);
create index knowledge_scope_client on knowledge_scope (client_party_id) where client_party_id is not null;

create table deal_todo_progress (
	deal_id uuid not null references deal,
	todo_key text not null references todo (key),
	settled boolean not null default false,
	skip_reason text check (skip_reason ~ '\S'),
	completed_at timestamptz check (isfinite(completed_at)),
	primary key (deal_id, todo_key)
);

create table playbook_completion (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null,
	workflow_id uuid not null,
	version integer not null,
	todo_key text not null,
	completed_at timestamptz not null check (isfinite(completed_at)),
	foreign key (deal_id, todo_key) references deal_todo_progress,
	foreign key (workflow_id, version, todo_key) references playbook_step
);

create table playbook_override (
	id uuid primary key default gen_random_uuid(),
	todo_key text not null references todo (key),
	client_party_id uuid,
	client_role text generated always as ('client') stored,
	deal_id uuid references deal,
	item_id uuid not null,
	version integer not null,
	amount numeric not null,
	upper_amount numeric,
	reason text not null check (reason ~ '\S'),
	ended_at timestamptz check (isfinite(ended_at)),
	foreign key (item_id, version) references knowledge_revision,
	foreign key (client_party_id, client_role) references party_role deferrable initially deferred,
	check (num_nonnulls(client_party_id, deal_id) = 1)
);
create unique index playbook_override_one_live
	on playbook_override (todo_key, client_party_id, deal_id, item_id, version) nulls not distinct where ended_at is null;
create index playbook_override_client on playbook_override (client_party_id) where client_party_id is not null;

alter table change add column coalesced_into jsonb
	check (coalesced_into is null or (action = 'delete' and merge_of is not null));

create function workflow_baseline()
returns table (todo_key text, phase text, label text, templates text[], completion_mode text, placement integer)
language sql immutable
begin atomic
	select * from (values
		('representation', 'research', 'Signed representation agreement', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('requirements', 'research', 'Completed intake and requirements', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('current_lease_abstraction', 'research', 'Current lease abstraction', array['renewal']::text[], 'evidence', 3),
		('purchase_lease_analysis', 'research', 'Purchase versus lease analysis', array['purchase']::text[], 'evidence', 4),
		('financing_prework', 'research', 'Lender and financing pre-work', array['purchase']::text[], 'evidence', 5),
		('market_survey', 'site_selection', 'Market survey and alternatives', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('tour_notes', 'site_selection', 'Tours and tour notes', array['lease', 'purchase']::text[], 'evidence', 2),
		('renewal_analysis', 'site_selection', 'Renewal versus relocation analysis', array['renewal']::text[], 'evidence', 3),
		('loi_submission', 'negotiation', 'RFP / LOI versions and submission', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('loi_grid', 'negotiation', 'Live terms comparison and counters', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('business_terms', 'negotiation', 'Agreed business terms', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 3),
		('contract_draft', 'legal', 'Lease / PSA draft to attorney', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('attorney_comments', 'legal', 'Attorney review and comments', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('legal_review', 'legal', 'Healthcare lease review', array['lease', 'renewal']::text[], 'evidence', 3),
		('ti_scope', 'legal', 'TI scope and bids versus allowance', array['lease', 'renewal']::text[], 'evidence', 4),
		('earnest_money', 'legal', 'Earnest money / escrow', array['purchase']::text[], 'evidence', 5),
		('title_commitment', 'legal', 'Title commitment and review', array['purchase']::text[], 'evidence', 6),
		('inspections', 'legal', 'Client inspections and objections', array['purchase']::text[], 'evidence', 7),
		('survey', 'legal', 'ALTA survey', array['purchase']::text[], 'evidence', 8),
		('environmental', 'legal', 'Environmental review and Phase I / II as needed', array['purchase']::text[], 'evidence', 9),
		('insurance_restrictions', 'legal', 'Insurance, restrictions and seller documents', array['purchase']::text[], 'evidence', 10),
		('appraisal', 'legal', 'Appraisal', array['purchase']::text[], 'evidence', 11),
		('financing_commitment', 'legal', 'Financing commitment', array['purchase']::text[], 'evidence', 12),
		('critical_dates_document', 'legal', 'Attorney critical dates document', array['purchase']::text[], 'evidence', 13),
		('commission_agreement', 'legal', 'Seller commission agreement', array['purchase']::text[], 'evidence', 14),
		('feasibility', 'legal', 'Soil and site feasibility', array[]::text[], 'evidence', 15),
		('entitlements', 'legal', 'Plans, utilities and city approvals', array[]::text[], 'evidence', 16),
		('executed_lease', 'closing', 'Executed lease / amendment', array['lease', 'renewal']::text[], 'evidence', 1),
		('purchase_close', 'closing', 'Purchase closing and executed documents', array['purchase']::text[], 'evidence', 2),
		('commencement_letter', 'closing', 'Commencement letter and possession dates', array['lease', 'renewal']::text[], 'evidence', 3),
		('executed_comp', 'closing', 'Executed comp', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'partner_checked', 4),
		('expiration_recorded', 'closing', 'Lease expiration for renewal', array['lease', 'renewal']::text[], 'evidence', 5),
		('entity_structure', 'closing', 'Entity / lease-back structure for CPA', array['purchase']::text[], 'evidence', 6),
		('move_in', 'closing', 'Move-in', array['lease']::text[], 'partner_checked', 7),
		('check_in_90_day', 'closing', '90-day check-in', array['lease']::text[], 'partner_checked', 8),
		('invoice_recorded', 'closed', 'Invoice', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('commission_received', 'closed', 'Commission received', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2)
	) baseline;
end;

create function guard_workflow() returns trigger
language plpgsql as $$
begin
	if tg_op <> 'INSERT' or not exists (select from knowledge_item where id = new.id and kind = 'workflow') then
		raise exception 'Workflow selector identity stays fixed' using errcode = 'check_violation';
	end if;
	return new;
end $$;

create function guard_todo() returns trigger
language plpgsql as $$
begin
	raise exception 'To-do key and completion mode stay fixed' using errcode = 'check_violation';
end $$;

create trigger guard_workflow before insert or update or delete on workflow
	for each row execute function guard_workflow();
create trigger guard_todo before update or delete on todo
	for each row execute function guard_todo();

create function merge_survivor(duplicate uuid) returns uuid
language sql stable
begin atomic
	select survivor_id from merged_party where id = duplicate
		and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now();
end;

create function guard_knowledge_child() returns trigger
language plpgsql security definer as $$
declare
	item knowledge_item;
	parent_id uuid;
	parent_version integer;
	retained_client uuid;
begin
	if tg_table_name = 'playbook_step' then
		parent_id := case when tg_op = 'INSERT' then new.workflow_id else old.workflow_id end;
	else
		parent_id := case when tg_op = 'INSERT' then new.item_id else old.item_id end;
	end if;
	parent_version := case when tg_op = 'INSERT' then new.version else old.version end;

	select * into item from knowledge_item where id = parent_id for update;
	if not found then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_table_name = 'knowledge_scope' and tg_op <> 'INSERT' then
		retained_client := merge_survivor(old.client_party_id);
		if retained_client is not null and (tg_op = 'DELETE' or (
			new.client_party_id = retained_client
			and to_jsonb(new) - array['client_party_id', 'client_role'] = to_jsonb(old) - array['client_party_id', 'client_role']
		)) then
			return case when tg_op = 'DELETE' then old else new end;
		end if;
	end if;
	if not exists (
		select from knowledge_revision where (item_id, version, status) = (parent_id, parent_version, 'draft')
		and version = (select max(r.version) from knowledge_revision r where r.item_id = parent_id)
		and (item.private_to_user_id is null or item.private_to_user_id = knowledge_partner()
			or import_key is not null and knowledge_owner_copy())
	) then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_op = 'UPDATE' then
		if tg_table_name = 'playbook_step' then
			if new.workflow_id <> parent_id then
				raise exception 'Knowledge step stays on its workflow' using errcode = 'check_violation';
			end if;
		elsif new.item_id <> parent_id then
			raise exception 'Knowledge child stays on its item' using errcode = 'check_violation';
		end if;
		if new.version <> parent_version then
			raise exception 'Knowledge child stays on its version' using errcode = 'check_violation';
		end if;
	end if;
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create trigger guard_knowledge_child before insert or update or delete on knowledge_source
	for each row execute function guard_knowledge_child();
create trigger guard_knowledge_child before insert or update or delete on knowledge_revision_topic
	for each row execute function guard_knowledge_child();

create function guard_workflow_placement() returns trigger
language plpgsql as $$
begin
	if exists (select from todo where key = new.todo_key and completion_mode = 'timing_only') then
		raise exception 'Timing-only to-dos cannot be workflow steps' using errcode = 'check_violation';
	end if;
	return new;
end $$;

create function market_town_current(wanted_market uuid, wanted_city text) returns boolean
language sql stable
return exists (
	select from market_city town where (town.market_id, town.city) = (wanted_market, wanted_city)
	and (town.retired_on is null or town.retired_on > knowledge_business_day())
);

create function property_town_current(saved property_market_city) returns boolean
language sql stable
return market_town_current(saved.market_id, saved.city)
	and exists (
		select from property p join market_county c on c.county_fips = p.county_fips
		where p.id = saved.property_id and p.address = saved.confirmed_address
		and (c.market_id, c.county_fips) = (saved.market_id, saved.confirmed_county_fips)
	);

create function knowledge_deal_closings(wanted_deal uuid) returns setof deal_town_history
language sql stable as $$
	select h.* from deal_town_history h
	join deal_open_name state on state.deal_id = h.deal_id
	left join lateral (select p.phase, p.happened_at from next_partner.deal_phase_change p
		where p.deal_id = h.deal_id order by p.happened_at desc limit 1) latest on true
	left join imported_deal_board imported on imported.deal_id = h.deal_id
		and imported.phase is not null and imported.phase_at is not distinct from latest.happened_at
	where h.deal_id = wanted_deal and state.name_key is null
		and coalesce(imported.phase, latest.phase) is distinct from 'dead'
		and imported.outcome is distinct from 'lost'
		and not exists (select from deal_town_history newer where newer.supersedes_id = h.id);
$$;

create function knowledge_deal_geography_matches(wanted_deal uuid, wanted_market uuid, wanted_city text)
returns boolean language sql stable as $$
	with closing as (select market_id, city from knowledge_deal_closings(wanted_deal))
	select wanted_market is null or exists (
		select from deal d join deal_open_name state on state.deal_id = d.id
		where d.id = wanted_deal and case
			when exists (select from closing) then exists (
				select from closing h where h.market_id = wanted_market
				and (wanted_city is null or h.city = wanted_city))
			else d.market_id = wanted_market and (wanted_city is null or state.name_key is not null
				and market_town_current(wanted_market, wanted_city)
				and case when market_town_current(d.market_id, d.market_city) then d.market_city = wanted_city
					else exists (select from deal_property p where p.deal_id = d.id)
						and not exists (
							select from deal_property p where p.deal_id = d.id and not exists (
								select from property_market_city t where t.property_id = p.property_id
								and (t.market_id, t.city) = (wanted_market, wanted_city) and property_town_current(t)
							)
						)
				end)
		end
	);
$$;

create function check_knowledge_scope_approval(wanted_item uuid, wanted_version integer, metric text, item_kind text)
returns void language plpgsql as $$
begin
	if exists (
		select from knowledge_scope s where (s.item_id, s.version) = (wanted_item, wanted_version)
		and (s.market_city is not null and not market_town_current(s.market_id, s.market_city)
			or s.deal_id is not null and not knowledge_deal_geography_matches(s.deal_id, s.market_id, s.market_city))
	) then
		raise exception 'Knowledge scope requires matching current geography' using errcode = 'check_violation';
	end if;
	if item_kind <> 'market_observation' then return; end if;
	if not exists (
		select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version) and market_id is not null
	) or exists (
		select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version) and market_id is null
	) or not exists (
		select from knowledge_source where (item_id, version) = (wanted_item, wanted_version) and observed_on is not null
	) then
		raise exception 'Market observation requires only market scopes and a dated source' using errcode = 'check_violation';
	end if;
	if metric in ('practice_count', 'population', 'households', 'median_household_income', 'age_band_population')
		and (
			(select count(*) from knowledge_scope where (item_id, version) = (wanted_item, wanted_version)) <> 1
			or exists (
				select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version)
				and ((practice_type is not null) <> (metric = 'practice_count') or
					num_nonnulls(deal_kind, practice_stage, client_party_id, deal_id, workflow_id, todo_key) > 0)
			)
			or (select count(distinct observed_on) from knowledge_source
				where (item_id, version) = (wanted_item, wanted_version)) <> 1
		) then
		raise exception 'Market measure requires one geography, its own category, and one observation date'
			using errcode = 'check_violation';
	end if;
end $$;

create function guard_knowledge_scope() returns trigger
language plpgsql security definer as $$
begin
	if new.deal_id is not null and not knowledge_deal_geography_matches(new.deal_id, new.market_id, new.market_city) then
		-- A merge changes only the client, even if later corrections made the geography stale.
		if tg_op <> 'UPDATE' or merge_survivor(old.client_party_id) is distinct from new.client_party_id
			or new.client_party_id is null then
			raise exception 'Knowledge scope geography does not match the deal' using errcode = 'check_violation';
		end if;
	end if;
	if new.deal_id is not null and (
		new.client_party_id is not null and not exists (select from deal_party
			where deal_id = new.deal_id and role = 'client' and party_id = new.client_party_id)
		or new.deal_kind is not null and not exists (select from deal where id = new.deal_id and kind = new.deal_kind)
	) then
		raise exception 'Knowledge scope selectors do not match the deal' using errcode = 'check_violation';
	end if;
	if exists (select from workflow w where w.id = new.item_id) and (
		num_nonnulls(new.workflow_id, new.deal_kind, new.market_id) <> 0
		or num_nonnulls(new.practice_type, new.practice_stage, new.client_party_id, new.deal_id) = 0
		or not exists (select from playbook_step s where (s.workflow_id, s.version, s.todo_key) =
			(new.item_id, new.version, new.todo_key) and not s.common)
	) then
		raise exception 'Workflow scope must select an added placement' using errcode = 'check_violation';
	end if;
	return new;
end $$;

create trigger guard_knowledge_child before insert or update or delete on playbook_step
	for each row execute function guard_knowledge_child();
create trigger guard_workflow_placement before insert or update of todo_key on playbook_step
	for each row execute function guard_workflow_placement();
create trigger guard_knowledge_child before insert or update or delete on knowledge_scope
	for each row execute function guard_knowledge_child();
create trigger guard_knowledge_scope before insert or update on knowledge_scope
	for each row execute function guard_knowledge_scope();

create function validate_workflow_placements(wanted uuid, wanted_version integer) returns void
language plpgsql as $$
begin
	if exists (
		select from playbook_step step
		where (step.workflow_id, step.version) = (wanted, wanted_version)
			and (step.common = exists (
				select from knowledge_scope s where (s.item_id, s.version, s.todo_key) =
					(wanted, wanted_version, step.todo_key)
			) or step.notes is null and exists (
				select from knowledge_scope s where (s.item_id, s.version, s.todo_key) =
					(wanted, wanted_version, step.todo_key) and num_nonnulls(s.client_party_id, s.deal_id) > 0
			))
	) or exists (
		select from knowledge_scope s where (s.item_id, s.version) = (wanted, wanted_version)
			and not exists (select from playbook_step p where (p.workflow_id, p.version, p.todo_key) =
				(wanted, wanted_version, s.todo_key) and not p.common)
	) then
		raise exception 'Workflow additions need matching selectors and client or deal additions need a reason'
			using errcode = 'check_violation';
	end if;
end $$;

create function check_workflow_approval() returns trigger
language plpgsql security definer as $$
declare
	template text;
	prior_version integer;
begin
	if not exists (select from knowledge_item where id = new.item_id and kind = 'workflow') then return null; end if;
	select case when selector = 'standard' then deal_kind else selector end into template
	from workflow where id = new.item_id;
	if not found then
		raise exception 'Workflow revision needs a selector' using errcode = 'check_violation';
	end if;
	perform validate_workflow_placements(new.item_id, new.version);
	select max(version) into prior_version from knowledge_revision
	where item_id = new.item_id and version < new.version and status = 'approved';
	if not exists (select from playbook_step where (workflow_id, version) = (new.item_id, new.version) and common)
		or exists (
			select todo_key from workflow_baseline() where prior_version is null and template = any(templates)
			union
			select todo_key from playbook_step where (workflow_id, version) = (new.item_id, prior_version) and common
			except
			select todo_key from playbook_step where (workflow_id, version) = (new.item_id, new.version) and common
		) then
		raise exception 'Workflow approval keeps every common to-do' using errcode = 'check_violation';
	end if;
	return null;
end $$;

create constraint trigger check_workflow_approval after update on knowledge_revision deferrable initially deferred
	for each row when (old.status is distinct from new.status and new.status = 'approved')
	execute function check_workflow_approval();

create function merge_knowledge_client() returns trigger
language plpgsql as $$
declare
	survivor uuid;
	link record;
begin
	if not pg_has_role((select relowner from pg_class where oid = tg_relid), 'USAGE') then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	survivor := merge_survivor(old.party_id);
	if survivor is null then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	perform from party_role where party_id = survivor and role = 'client' for update;
	if tg_op = 'DELETE' then
		if exists (select from party_role where party_id = survivor and role = 'client'
			and practice_stage <> old.practice_stage) then
			raise exception 'Settle the different practice stages before merging'
				using errcode = 'check_violation', constraint = 'merge_party_practice_stages';
		end if;
		update party_role set practice_stage = old.practice_stage
		where party_id = survivor and role = 'client' and practice_stage is null and old.practice_stage is not null;
	end if;
	perform merge_playbook_overrides(old.party_id, survivor);
	if not exists (select from knowledge_scope where client_party_id = old.party_id) then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	perform from knowledge_scope where client_party_id in (old.party_id, survivor) order by id for update;
	-- A scope naming both the client and the deal must see the deal's survivor first.
	update deal_party set party_id = survivor where party_id = old.party_id and role = 'client';
	for link in
		select d.id as discarded, s.id as retained from knowledge_scope d join knowledge_scope s
		on (d.item_id, d.version, d.deal_kind, d.practice_type, d.practice_stage, d.market_id, d.market_city,
			d.deal_id, d.workflow_id, d.todo_key) is not distinct from
			(s.item_id, s.version, s.deal_kind, s.practice_type, s.practice_stage, s.market_id, s.market_city,
			s.deal_id, s.workflow_id, s.todo_key)
		where d.client_party_id = old.party_id and s.client_party_id = survivor
	loop
		delete from knowledge_scope where id = link.discarded;
		update change set coalesced_into = jsonb_build_object('id', link.retained)
		where table_name = 'knowledge_scope' and action = 'delete' and merge_of = old.party_id
			and record = jsonb_build_object('id', link.discarded);
	end loop;
	update knowledge_scope set client_party_id = survivor where client_party_id = old.party_id;
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create function recheck_merged_knowledge_client() returns trigger
language plpgsql security definer as $$
begin
	if exists (select from workflow where id = old.item_id)
		and exists (select from knowledge_revision where (item_id, version, status) = (old.item_id, old.version, 'approved')) then
		perform validate_workflow_placements(old.item_id, old.version);
	end if;
	return null;
end $$;

create trigger merge_knowledge_client before update of party_id or delete on party_role
	for each row when (old.role = 'client') execute function merge_knowledge_client();
create constraint trigger recheck_merged_knowledge_client after update or delete on knowledge_scope
	deferrable initially deferred for each row execute function recheck_merged_knowledge_client();

do $$
declare
	tbl regclass;
	keys text;
begin
	foreach tbl in array array['knowledge_item'::regclass, 'knowledge_revision'::regclass,
		'knowledge_source'::regclass, 'knowledge_topic'::regclass, 'knowledge_revision_topic'::regclass,
		'practice_stage'::regclass, 'workflow'::regclass, 'todo'::regclass,
		'playbook_step'::regclass, 'knowledge_scope'::regclass, 'property_market_city'::regclass,
		'deal_town_history'::regclass, 'deal_town_history_agent'::regclass, 'deal_todo_progress'::regclass,
		'playbook_completion'::regclass, 'playbook_override'::regclass] loop
		execute format('alter table %1$s
			add changed_by_user_id uuid references app_user,
			add changed_by_job text references job,
			add changed_for_user_id uuid references app_user,
			add changed_at timestamptz not null,
			add constraint %2$I check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
				and (changed_by_job is not null or changed_for_user_id is null));
			create trigger stamp_change before insert or update on %1$s
				for each row execute function stamp_change()', tbl, (select relname from pg_class where oid = tbl) || '_changed_by_a_user_or_a_job');
		select string_agg(quote_literal(a.attname), ', ' order by k.pos) into keys
		from pg_index i cross join lateral unnest(i.indkey) with ordinality k(attnum, pos)
		join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
		where i.indrelid = tbl and i.indisprimary;
		execute format('create trigger record_change after insert or update or delete on %s
			for each row execute function record_change(%s)', tbl, keys);
		execute format('alter table %1$s enable row level security; alter table %1$s force row level security;
			create policy knowledge_owner on %1$s to %2$I using (true)', tbl, current_user);
	end loop;
end $$;

create policy progress_partner on deal_todo_progress for select to engine, engine_reader using (knowledge_partner() is not null);
create policy completion_partner on playbook_completion to engine, engine_reader using (knowledge_partner() is not null);
create policy override_partner on playbook_override to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (playbook_override.item_id, playbook_override.version))
);
grant select on deal_todo_progress, playbook_completion, playbook_override to engine, engine_reader;
grant insert (deal_id, workflow_id, version, todo_key) on playbook_completion to engine;
grant insert (todo_key, client_party_id, deal_id, item_id, version, amount, upper_amount, reason)
	on playbook_override to engine;
grant update (ended_at) on playbook_override to engine;

create policy property_town_partner on property_market_city to engine, engine_reader using (knowledge_partner() is not null);
create policy closing_town_partner on deal_town_history for select to engine, engine_reader using (knowledge_partner() is not null);
create policy closing_agent_partner on deal_town_history_agent for select to engine, engine_reader using (knowledge_partner() is not null);
grant select on property_market_city, deal_town_history, deal_town_history_agent to engine, engine_reader;
grant insert (property_id, market_id, city, source_locator, observed_on, last_checked_on, confirmed_address,
	confirmed_county_fips) on property_market_city to engine;
grant update (city, source_locator, observed_on, last_checked_on, confirmed_address, confirmed_county_fips)
	on property_market_city to engine;

create policy knowledge_partner_access on knowledge_item to engine, engine_reader using (
	knowledge_partner() is not null and (private_to_user_id is null or private_to_user_id = knowledge_partner())
);
create policy knowledge_partner_access on knowledge_topic for select to engine, engine_reader using (
	knowledge_partner() is not null
);
create policy knowledge_partner_access on knowledge_revision to engine, engine_reader using (
	exists (select from knowledge_item i where i.id = item_id)
);
create policy knowledge_partner_access on knowledge_source to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (knowledge_source.item_id, knowledge_source.version))
);
create policy knowledge_source_record_access on knowledge_source as restrictive for select to engine, engine_reader using (
	knowledge_source_accessible(activity_id, document_id)
);
create policy knowledge_partner_access on knowledge_revision_topic to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) =
		(knowledge_revision_topic.item_id, knowledge_revision_topic.version))
);

grant select on knowledge_item, knowledge_revision, knowledge_source, knowledge_topic, knowledge_revision_topic to engine, engine_reader;
grant insert (kind, private_to_user_id) on knowledge_item to engine;
grant insert (item_id, version, title, notes, status, effective_on, last_checked_on,
	measure, unit, amount, upper_amount, denominator, denominator_unit, age_band, vendor_party_id, loan_program,
	expires_on) on knowledge_revision to engine;
grant update (title, notes, status, effective_on, last_checked_on,
	measure, unit, amount, upper_amount, denominator, denominator_unit, age_band, vendor_party_id, loan_program,
	expires_on) on knowledge_revision to engine;
grant insert (item_id, version, observed_on, locator, document_id, activity_id, deal_id) on knowledge_source to engine;
grant update (observed_on, locator, document_id, activity_id, deal_id) on knowledge_source to engine;
grant insert, delete on knowledge_revision_topic to engine;
grant delete on knowledge_source to engine;

create policy knowledge_workflow_seeded on knowledge_item as restrictive for insert to engine with check (kind <> 'workflow');
create policy knowledge_partner_access on todo for select to engine, engine_reader using (knowledge_partner() is not null);
create policy knowledge_partner_access on workflow for select to engine, engine_reader using (knowledge_partner() is not null);
create policy knowledge_partner_access on practice_stage for select to engine, engine_reader using (knowledge_partner() is not null);
create policy knowledge_partner_access on knowledge_scope to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (knowledge_scope.item_id, knowledge_scope.version))
);
create policy knowledge_partner_access on playbook_step to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (playbook_step.workflow_id, playbook_step.version))
);

grant select on practice_stage, workflow, todo, playbook_step, knowledge_scope to engine, engine_reader;
grant insert (item_id, version, deal_kind, practice_type, practice_stage, market_id, market_city, client_party_id,
	deal_id, workflow_id, todo_key) on knowledge_scope to engine;
grant update (deal_kind, practice_type, practice_stage, market_id, market_city, client_party_id,
	deal_id, workflow_id, todo_key) on knowledge_scope to engine;
grant insert (workflow_id, version, todo_key, phase, position, label, common, notes) on playbook_step to engine;
grant update (phase, position, label, common, notes) on playbook_step to engine;
grant delete on playbook_step, knowledge_scope to engine;

alter table party_role add column practice_stage text references practice_stage
	check (practice_stage is null or role = 'client');
grant update (practice_stage) on party_role to engine;

alter table vendor_vertical add column practice_type text references practice_type;
revoke insert on vendor_vertical from engine;
grant insert (party_id, role, vertical, created_at, changed_by_user_id, changed_by_job, changed_for_user_id, changed_at)
	on vendor_vertical to engine;

create function review_vendor_practice_type(vendor uuid, recorded_label text, expected_key text, reviewed_key text)
returns vendor_vertical
language plpgsql security definer as $$
declare
	saved vendor_vertical;
begin
	if knowledge_partner() is null then
		raise exception 'A partner reviews vendor practice labels' using errcode = 'insufficient_privilege';
	end if;
	update vendor_vertical set practice_type = reviewed_key
	where (party_id, vertical) = (vendor, recorded_label) and practice_type is not distinct from expected_key
	returning * into saved;
	if not found then
		raise exception 'Vendor practice label unavailable or changed' using errcode = 'no_data_found';
	end if;
	return saved;
end $$;

create function merge_vendor_practice_type() returns trigger
language plpgsql as $$
declare
	survivor uuid;
	kept_key text;
begin
	if not pg_has_role((select relowner from pg_class where oid = tg_relid), 'USAGE') then return old; end if;
	survivor := merge_survivor(old.party_id);
	if survivor is null or old.practice_type is null then return old; end if;
	select practice_type into kept_key from vendor_vertical
	where (party_id, vertical) = (survivor, old.vertical) for update;
	if kept_key <> old.practice_type then
		raise exception 'Settle the different reviewed vendor practice types before merging'
			using errcode = 'check_violation', constraint = 'merge_party_vendor_practice_types';
	end if;
	update vendor_vertical set practice_type = old.practice_type
	where (party_id, vertical) = (survivor, old.vertical) and practice_type is null;
	return old;
end $$;

create trigger merge_vendor_practice_type before delete on vendor_vertical
	for each row execute function merge_vendor_practice_type();

create function workflow_for_deal(wanted_deal uuid) returns setof workflow
language sql stable
begin atomic
	select w.* from deal d
	cross join lateral (select case
		when d.renews_lease_id is not null then 'lease'
		when d.kind in ('lease', 'purchase') then d.kind
		when d.kind is null and d.reason in ('start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
		else 'other' end as kind) selected
	join workflow w on w.deal_kind = selected.kind and w.selector = case
		when d.renews_lease_id is not null then 'renewal'
		when selected.kind = 'other' then 'fallback'
		else 'standard' end
	where d.id = wanted_deal and (knowledge_partner() is not null
		or current_setting('engine.job', true) in ('workflow_suggestions', 'attention_alerts'));
end;

create function workflow_steps_for_deal(wanted_deal uuid)
returns table (workflow_id uuid, version integer, selector text, template_state text,
	phase text, "position" integer, todo_key text, label text)
language sql stable security definer
begin atomic
	with subject as (
		select d.id, w.id as workflow_id, w.selector, client.party_id as client_id,
			pt.slug as practice_type, role.practice_stage
		from deal d
		cross join lateral workflow_for_deal(d.id) w
		left join deal_party client on client.deal_id = d.id and client.role = 'client'
		left join party_role role on role.party_id = client.party_id and role.role = 'client'
		left join client_vertical cv on cv.party_id = client.party_id
		left join practice_type pt on pt.label = cv.vertical
		where d.id = wanted_deal
	)
	select s.workflow_id, r.version, s.selector,
		case when s.selector = 'fallback' then 'deal_type_unknown' else 'current' end,
		p.phase, p.position, p.todo_key, p.label
	from subject s cross join lateral current_knowledge_revision(s.workflow_id) r
	join playbook_step p on (p.workflow_id, p.version) = (s.workflow_id, r.version)
	where p.common or exists (select from knowledge_scope scope
		where (scope.item_id, scope.version, scope.todo_key) = (p.workflow_id, p.version, p.todo_key)
			and (scope.client_party_id is null or scope.client_party_id = s.client_id)
			and (scope.deal_id is null or scope.deal_id = s.id)
			and (scope.practice_type is null or scope.practice_type = s.practice_type)
			and (scope.practice_stage is null or scope.practice_stage = s.practice_stage))
	order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
		'due_diligence', 'closing', 'closed'], p.phase), p.position;
end;

create function workflow_calendar_active() returns boolean
language sql stable security definer
begin atomic
	select exists (select from pg_constraint where conrelid = 'proposal'::regclass
		and conname = 'workflow_proposal_requires_key' and convalidated);
end;

create function workflow_plan_for_deal(wanted_deal uuid) returns jsonb
language sql stable security definer
begin atomic
	select jsonb_build_object(
		'id', w.id, 'version', r.version, 'selector', w.selector, 'deal_kind', w.deal_kind,
		'state', case when not cutover.active then 'approval_pending'
			when r.version is not null then 'current'
			when exists (select from knowledge_revision past where past.item_id = w.id
				and past.status in ('approved', 'retired') and past.effective_on <= knowledge_business_day())
			then 'unavailable' else 'approval_pending' end,
		'steps', case when r.version is null then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object(
			'todo_key', s.todo_key, 'phase', s.phase, 'position', s.position, 'label', s.label,
			'completion_mode', todo.completion_mode,
			'notes', case when knowledge_partner() is not null then step.notes end,
			'skipped', p.skip_reason is not null,
			'skip_reason', case when knowledge_partner() is not null then p.skip_reason end,
			'finished_on', (p.completed_at at time zone 'America/Chicago')::date,
			'settled', coalesce(p.settled, false))
			order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
				'due_diligence', 'closing', 'closed'], s.phase), s.position), '[]')
		from workflow_steps_for_deal(wanted_deal) s
		join playbook_step step on (step.workflow_id, step.version, step.todo_key) =
			(s.workflow_id, s.version, s.todo_key)
		join todo on todo.key = s.todo_key
		left join deal_todo_progress p on (p.deal_id, p.todo_key) = (wanted_deal, s.todo_key)) end
	)
	from workflow_for_deal(wanted_deal) w
	cross join (select workflow_calendar_active() as active) cutover
	left join lateral current_knowledge_revision(w.id) r on cutover.active;
end;

-- After reconciliation, saved dates no longer block a change of workflow.
drop trigger deal_plan_date_workflow_todo on deal;
drop trigger deal_plan_date_workflow_todo on deal_plan_date;
create constraint trigger deal_plan_date_workflow_todo after update of kind, reason on deal
	for each row when ((old.kind, old.reason) is distinct from (new.kind, new.reason)
		and not workflow_calendar_active()) execute function check_deal_plan_todo();
create constraint trigger deal_plan_date_workflow_todo after insert or update on deal_plan_date
	for each row when ((workflow_plan_for_deal(new.deal_id) ->> 'state') is distinct from 'current')
	execute function check_deal_plan_todo();

create or replace function write_deal_plan_date(for_deal uuid, plan_todo text, end_on date) returns void
language plpgsql security definer as $$
declare
	selected_plan jsonb;
begin
	perform from deal where id = for_deal for update;
	selected_plan := workflow_plan_for_deal(for_deal);
	if plan_todo is null then
		update deal_plan_date set target_on = null
		where deal_id = for_deal and target_on is not null and todo in (
			select step ->> 'todo_key' from jsonb_array_elements(selected_plan -> 'steps') step
			union all
			select b.todo_key from deal d cross join workflow_baseline() b
			cross join lateral (select case
				when d.reason = 'renewal' then 'renewal'
				when coalesce(d.kind, d.reason) in ('lease', 'start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
				when d.kind in ('purchase', 'land') then d.kind
				else 'fallback' end as template) legacy
			where d.id = for_deal and coalesce(selected_plan ->> 'state', 'approval_pending') = 'approval_pending'
				and (case legacy.template when 'land' then 'purchase' else legacy.template end = any(b.templates)
					or (legacy.template = 'land' and b.todo_key in ('feasibility', 'entitlements')))
		);
	else
		if selected_plan ->> 'state' = 'current' and not exists (
			select from jsonb_array_elements(selected_plan -> 'steps') step where step ->> 'todo_key' = plan_todo
		) then
			raise exception 'A plan date belongs to a to-do in the current approved workflow'
				using errcode = 'check_violation', constraint = 'deal_plan_date_workflow_todo';
		end if;
		insert into deal_plan_date (deal_id, todo, target_on) values (for_deal, plan_todo, end_on)
		on conflict (deal_id, todo) do update set target_on = excluded.target_on
		where deal_plan_date.target_on is distinct from excluded.target_on;
	end if;
end $$;

create function lock_county_markets(markets uuid[]) returns void language plpgsql as $$
begin
	perform from market where id = any(markets) order by id for no key update;
	-- Advance the row version for concurrent snapshot transactions and defer the check on the market.
	update market set created_at = created_at where id = any(markets);
end $$;

create function lock_knowledge_scope_markets(wanted_item uuid) returns void language sql
begin atomic
	select lock_county_markets(array(
		select distinct market_id from knowledge_scope where item_id = wanted_item and market_id is not null
	));
end;

create function current_and_future_observation_markets(wanted_item uuid default null) returns setof uuid
language sql stable
begin atomic
	with timeline as (
		select r.*, lead(effective_on) over (partition by r.item_id order by r.version) as next_day
		from knowledge_revision r join knowledge_item i on i.id = r.item_id and i.kind = 'market_observation'
		where r.status in ('approved', 'retired') and (wanted_item is null or r.item_id = wanted_item)
	)
	select distinct s.market_id
	from timeline r join knowledge_scope s using (item_id, version)
	where r.status = 'approved' and (r.next_day is null or r.next_day > greatest(r.effective_on, knowledge_business_day()));
end;

create function market_county_required(wanted_market uuid) returns boolean language sql stable
begin atomic
	select exists (select from current_and_future_observation_markets() m where m = wanted_market)
		or exists (
			select from deal d join deal_open_name state on state.deal_id = d.id and state.name_key is not null
			left join lateral (
				select phase, happened_at from deal_phase_change where deal_id = d.id order by happened_at desc limit 1
			) latest on true
			left join imported_deal_board b on b.deal_id = d.id and b.phase_at is not distinct from latest.happened_at
			where d.market_id = wanted_market and coalesce(b.phase, latest.phase) in
				('site_selection', 'touring', 'negotiation', 'legal', 'due_diligence', 'closing')
		);
end;

create function check_observation_counties(wanted_item uuid) returns void language plpgsql as $$
begin
	if exists (select from current_and_future_observation_markets(wanted_item) m
		where not exists (select from market_county where market_id = m)) then
		raise exception 'A current or future market observation needs a market county' using errcode = 'check_violation';
	end if;
end $$;

create function lock_county_mutation() returns trigger language plpgsql security definer as $$
declare
	previous uuid;
	following uuid;
	previous_deal uuid;
	following_deal uuid;
begin
	if tg_table_name = 'deal' then
		-- A phase writer using an earlier snapshot must retry after the market changes.
		update deal_open_name set name_key = name_key where deal_id = new.id;
	end if;
	if tg_table_name in ('market_county', 'market_city', 'deal') then
		if tg_op <> 'INSERT' then previous := old.market_id; end if;
		if tg_op <> 'DELETE' then following := new.market_id; end if;
	else
		if tg_op <> 'INSERT' then previous_deal := old.deal_id; end if;
		if tg_op <> 'DELETE' then following_deal := new.deal_id; end if;
		perform from deal_open_name where deal_id in (previous_deal, following_deal) order by deal_id for update;
		if tg_table_name = 'deal_phase_change' then
			update deal_open_name set name_key = name_key where deal_id in (previous_deal, following_deal);
		end if;
		select market_id into previous from deal where id = previous_deal;
		select market_id into following from deal where id = following_deal;
	end if;
	perform lock_county_markets(array[previous, following]);
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create function check_county_mutation() returns trigger language plpgsql security definer as $$
begin
	if not exists (select from market_county where market_id = new.id)
		and market_county_required(new.id) then
		raise exception 'A market with a due deal or live observation needs a county' using errcode = 'check_violation';
	end if;
	return null;
end $$;

create constraint trigger check_county_mutation after update of created_at on market
	deferrable initially deferred for each row execute function check_county_mutation();
create trigger lock_county_mutation before update or delete on market_county
	for each row execute function lock_county_mutation();
create trigger lock_county_mutation before update of retired_on on market_city
	for each row when (old.retired_on is distinct from new.retired_on) execute function lock_county_mutation();
create trigger zz_lock_county_deal_insert after insert on deal
	for each row when (new.market_id is not null) execute function lock_county_mutation();
create trigger zz_lock_county_mutation after update of market_id, market_city on deal
	for each row when ((old.market_id, old.market_city) is distinct from (new.market_id, new.market_city))
	execute function lock_county_mutation();
create trigger zz_lock_county_mutation after insert or update or delete on deal_phase_change
	for each row execute function lock_county_mutation();
create trigger zz_lock_county_mutation after update of invoiced_on or delete on commission_payment
	for each row when (old.invoiced_on is not null) execute function lock_county_mutation();

create function guard_deal_target_town() returns trigger language plpgsql security definer as $$
begin
	if new.market_city is not null and not market_town_current(new.market_id, new.market_city) then
		raise exception 'Select a current target town in the deal market' using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger zz_target_town_current after insert or update of market_id, market_city on deal
	for each row execute function guard_deal_target_town();

create function guard_property_town() returns trigger language plpgsql security definer as $$
begin
	perform lock_county_markets(array[new.market_id]);
	perform from property where id = new.property_id for share;
	if knowledge_partner() is null or not property_town_current(new) then
		raise exception 'A partner must confirm the property address, county and current town'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger guard_property_town before insert or update on property_market_city
	for each row execute function guard_property_town();

create function confirm_deal_town(wanted_deal uuid, wanted_property uuid, wanted_market uuid,
	town text, county county_fips, closed_day date, phase_at timestamptz, reviewed_import_key text,
	source text, prior_confirmation uuid, agents jsonb)
returns uuid language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	closed_at timestamptz := coalesce(phase_at, closed_day::timestamp at time zone 'America/Chicago');
	saved uuid;
begin
	if partner is null or (phase_at is not null and not exists (
		select from deal_phase_change where deal_id = wanted_deal and happened_at = phase_at and phase = 'closed'
	)) then
		raise exception 'A partner and verified closing identity are required' using errcode = 'check_violation';
	end if;
	if prior_confirmation is not null and not exists (
		select from deal_town_history h where id = prior_confirmation and
			(h.deal_id, h.property_id, h.close_phase_at, h.import_key) is not distinct from
			(wanted_deal, wanted_property, phase_at, reviewed_import_key)
	) then
		raise exception 'A correction must name the same closing and property' using errcode = 'check_violation';
	end if;
	insert into deal_town_history (deal_id, property_id, market_id, city, confirmed_county_fips, closed_on,
		close_phase_at, import_key, evidence_locator, confirmed_by_user_id, supersedes_id)
	values (wanted_deal, wanted_property, wanted_market, town, county, closed_day, phase_at, reviewed_import_key,
		source, partner, prior_confirmation) returning id into saved;

	insert into deal_town_history_agent (history_id, party_id, evidence_locators)
	select saved, a.party_id, array(select distinct locator from unnest(a.evidence_locators) locator order by locator)
	from jsonb_to_recordset(agents) as a(party_id uuid, evidence_locators text[]);
	if exists (
		select from deal_town_history_agent a where a.history_id = saved
		and not exists (
			select from deal_party p where (p.deal_id, p.party_id, p.role) = (wanted_deal, a.party_id, 'listing_agent')
		) and not exists (
			select from imported_deal_party p
			where (p.deal_id, p.party_id, p.role) = (wanted_deal, a.party_id, 'listing_agent')
			and tstzrange(p.started_at, p.ended_at) @> closed_at
		) and not exists (
			select from change c where c.table_name = 'deal_party' and c.action = 'delete'
			and c.record = jsonb_build_object('deal_id', wanted_deal, 'party_id', a.party_id, 'role', 'listing_agent')
			and (c.old_value ->> 'created_at')::timestamptz <= closed_at and closed_at < c.changed_at
		)
	) then
		raise exception 'Closing evidence must identify a recorded listing agent' using errcode = 'check_violation';
	end if;
	return saved;
end $$;

create function merge_deal_town_agent() returns trigger language plpgsql as $$
declare
	survivor uuid := new.survivor_id;
	link deal_town_history_agent;
begin
	perform from deal_town_history_agent where party_id in (new.id, survivor)
		order by history_id, party_id for update;
	for link in select * from deal_town_history_agent where party_id = new.id loop
		update deal_town_history_agent set evidence_locators = array(
			select distinct locator from unnest(evidence_locators || link.evidence_locators) locator order by locator
		) where (history_id, party_id) = (link.history_id, survivor);
		if found then
			delete from deal_town_history_agent where (history_id, party_id) = (link.history_id, new.id);
			update change set coalesced_into = jsonb_build_object('history_id', link.history_id, 'party_id', survivor)
			where table_name = 'deal_town_history_agent' and action = 'delete' and merge_of = new.id
				and record = jsonb_build_object('history_id', link.history_id, 'party_id', new.id);
		else
			update deal_town_history_agent set party_id = survivor
			where (history_id, party_id) = (link.history_id, new.id);
		end if;
	end loop;
	return null;
end $$;
create trigger merge_deal_town_agent after insert on merged_party
	for each row execute function merge_deal_town_agent();

create function merge_lender_term_program() returns trigger language plpgsql as $$
declare
	survivor uuid;
begin
	if not pg_has_role((select relowner from pg_class where oid = tg_relid), 'USAGE') then return old; end if;
	survivor := merge_survivor(old.party_id);
	if survivor is not null and exists (select from vendor_loan_program
		where party_id = survivor and loan_program = old.loan_program) then
		update knowledge_revision set vendor_party_id = survivor
		where (vendor_party_id, loan_program) = (old.party_id, old.loan_program);
	end if;
	return old;
end $$;
create trigger merge_lender_term_program before delete on vendor_loan_program
	for each row execute function merge_lender_term_program();

alter table proposal add column todo_key text references todo(key)
	check (todo_key is null or kind = 'workflow_step');

alter table proposal
	add column withdrawn_reason text,
	drop constraint proposal_status_check,
	drop constraint proposal_decision_whole,
	add constraint proposal_status_check check (status in ('pending', 'accepted', 'dismissed', 'superseded', 'withdrawn')),
	add constraint proposal_decision_whole check (
		(status = 'pending' and decided_by_user_id is null and decided_at is null)
		or (status in ('accepted', 'dismissed') and decided_by_user_id is not null and decided_at is not null)
		or (status = 'superseded' and decided_at is not null and kind in ('file_to_deal', 'possible_new_deal'))
		or (status = 'withdrawn' and kind = 'workflow_step' and todo_key is not null
			and decided_by_user_id is null and decided_at is not null)),
	add constraint proposal_withdrawn_reason check (
		(status = 'withdrawn') = (withdrawn_reason is not null) and (withdrawn_reason is null or withdrawn_reason ~ '\S'));

create or replace trigger decide_proposal before insert or update of status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason on proposal
	for each row when (new.status not in ('superseded', 'withdrawn') and new.filed_vendor_id is null) execute function decide_proposal();

create function withdraw_workflow_suggestion() returns trigger
language plpgsql as $$
begin
	if tg_op <> 'UPDATE' or old.status <> 'pending' or old.kind <> 'workflow_step' or old.todo_key is null
		or current_setting('engine.job', true) is distinct from 'workflow_suggestions'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise exception 'Only the workflow suggestions job can withdraw a pending keyed suggestion'
			using errcode = 'check_violation', constraint = 'proposal_withdrawal_actor';
	end if;
	new.decided_at := clock_timestamp();
	new.withdrawn_reason := 'To-do is no longer eligible for this deal';
	return new;
end $$;

create trigger withdraw_workflow_suggestion before insert or update of status on proposal
	for each row when (new.status = 'withdrawn') execute function withdraw_workflow_suggestion();

create view workflow_suggestion as
	select id, deal_id, todo_key, status, what, evidence, due_on, created_at
	from proposal where kind = 'workflow_step';
grant select on workflow_suggestion to engine, engine_reader;

create function record_playbook_completion() returns trigger
language plpgsql security definer as $$
begin
	perform from deal where id = new.deal_id for no key update;
	perform from knowledge_item where id = new.workflow_id for share;
	if knowledge_partner() is null or not exists (
		select from workflow_steps_for_deal(new.deal_id) step join todo t on t.key = step.todo_key
		where (step.workflow_id, step.version, step.todo_key) = (new.workflow_id, new.version, new.todo_key)
		and t.completion_mode = 'partner_checked'
	) then
		raise exception 'Completion requires a current, applicable partner-checked to-do'
			using errcode = 'check_violation';
	end if;
	new.completed_at := statement_timestamp();
	insert into deal_todo_progress (deal_id, todo_key, completed_at)
	values (new.deal_id, new.todo_key, new.completed_at)
	on conflict (deal_id, todo_key) do update set completed_at = excluded.completed_at
	where deal_todo_progress.completed_at is null;
	if not found then
		raise exception 'Reopen the to-do before recording a new completion'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger record_playbook_completion before insert on playbook_completion
	for each row execute function record_playbook_completion();

create function complete_deal_todo(wanted_deal uuid, wanted_workflow uuid, wanted_version integer, wanted_todo text)
returns playbook_completion language sql
begin atomic
	insert into playbook_completion (deal_id, workflow_id, version, todo_key)
	values (wanted_deal, wanted_workflow, wanted_version, wanted_todo) returning *;
end;

create function reopen_deal_todo(wanted_deal uuid, wanted_todo text) returns void
language plpgsql security definer as $$
begin
	if knowledge_partner() is null then
		raise exception 'A direct partner must reopen the to-do' using errcode = 'check_violation';
	end if;
	perform from deal where id = wanted_deal for no key update;
	update deal_todo_progress set completed_at = null, skip_reason = null
	where (deal_id, todo_key) = (wanted_deal, wanted_todo)
		and (completed_at is not null or skip_reason is not null);
end $$;

create function write_deal_todo_skip(wanted_deal uuid, wanted_todo text, reason text) returns void
language plpgsql security definer as $$
begin
	perform from deal where id = wanted_deal for no key update;
	if knowledge_partner() is null or not exists (
		select from workflow_steps_for_deal(wanted_deal) w where w.todo_key = wanted_todo
	) then
		raise exception 'A direct partner must skip an applicable to-do' using errcode = 'check_violation';
	end if;
	insert into deal_todo_progress (deal_id, todo_key, skip_reason)
	values (wanted_deal, wanted_todo, reason)
	on conflict (deal_id, todo_key) do update set skip_reason = excluded.skip_reason;
end $$;

create function deal_todo_history(wanted_deal uuid) returns jsonb
language sql stable security definer
begin atomic
	select coalesce(jsonb_agg(jsonb_build_object(
		'todo_key', c.record ->> 'todo_key', 'action', event.action,
		'actor', u.slug, 'changed_at', c.changed_at, 'reason', c.new_value ->> 'skip_reason'
	) order by c.id desc), '[]')
	from change c join app_user u on u.id = c.changed_by_user_id
	cross join lateral (select case
		when c.new_value ->> 'skip_reason' is not null then 'skipped'
		when c.new_value ->> 'completed_at' is not null then 'completed'
		when (c.old_value ->> 'completed_at' is not null and c.new_value @> '{"completed_at":null}')
			or (c.old_value ->> 'skip_reason' is not null and c.new_value @> '{"skip_reason":null}')
			then 'reopened'
	end as action) event
	where knowledge_partner() is not null and c.table_name = 'deal_todo_progress'
		and c.record @> jsonb_build_object('deal_id', wanted_deal) and event.action is not null;
end;

create function settle_workflow_proposal() returns trigger
language plpgsql security definer as $$
begin
	perform from deal where id = new.deal_id for no key update;
	insert into deal_todo_progress (deal_id, todo_key, settled)
	values (new.deal_id, new.todo_key, true)
	on conflict (deal_id, todo_key) do update set settled = true where not deal_todo_progress.settled;
	return null;
end $$;
create trigger settle_workflow_proposal after update of status on proposal
	for each row when (old.status = 'pending' and new.status in ('accepted', 'dismissed') and new.todo_key is not null)
	execute function settle_workflow_proposal();

create function guard_playbook_override() returns trigger
language plpgsql security definer as $$
begin
	if tg_op = 'UPDATE' and new.client_party_id = merge_survivor(old.client_party_id)
		and (to_jsonb(new) - array['client_party_id', 'client_role']) =
			(to_jsonb(old) - array['client_party_id', 'client_role']) then
		return new;
	end if;
	if knowledge_partner() is null then
		raise exception 'A direct partner must change the override' using errcode = 'check_violation';
	end if;
	if tg_op = 'UPDATE' then
		if old.ended_at is not null or new.ended_at is null then
			raise exception 'An override can only be ended' using errcode = 'check_violation';
		end if;
		new.ended_at := statement_timestamp();
		return new;
	end if;
	if new.ended_at is not null or not exists (
		select from current_knowledge_revision(new.item_id) r join knowledge_item i on i.id = r.item_id
		where (i.private_to_user_id is null or i.private_to_user_id = knowledge_partner()) and r.version = new.version and r.measure is not null
		and valid_knowledge_amounts(r.measure, new.amount, new.upper_amount, r.denominator)
	) or not exists (select from todo where key = new.todo_key and completion_mode <> 'timing_only') then
		raise exception 'An override must pin an approved quantitative revision and valid values'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger guard_playbook_override before insert or update on playbook_override
	for each row execute function guard_playbook_override();

create function merge_playbook_overrides(duplicate uuid, survivor uuid) returns void
language plpgsql as $$
declare
	link record;
begin
	perform from playbook_override where client_party_id in (duplicate, survivor) order by id for update;
	for link in
		select d.id as discarded, s.id as retained,
			(d.amount, d.upper_amount, d.reason) is distinct from (s.amount, s.upper_amount, s.reason) as conflict
		from playbook_override d join playbook_override s using (todo_key, item_id, version)
		where d.client_party_id = duplicate and s.client_party_id = survivor
			and d.ended_at is null and s.ended_at is null
	loop
		if link.conflict then
			raise exception 'Settle the different client override values before merging' using errcode = 'check_violation';
		end if;
		delete from playbook_override where id = link.discarded;
		update change set coalesced_into = jsonb_build_object('id', link.retained)
		where table_name = 'playbook_override' and action = 'delete' and merge_of = duplicate
			and record = jsonb_build_object('id', link.discarded);
	end loop;
	update playbook_override set client_party_id = survivor where client_party_id = duplicate;
end $$;

create function workflow_todo_suppressed(wanted_deal uuid, wanted_todo text) returns boolean
language sql stable security definer
begin atomic
	select exists (
		select from deal_todo_progress p
		where (p.deal_id, p.todo_key) = (wanted_deal, wanted_todo)
			and (p.settled or p.skip_reason is not null or p.completed_at is not null)
			and exists (select from workflow_steps_for_deal(wanted_deal) s where s.todo_key = wanted_todo)
	);
end;

create function seed_knowledge_workflows() returns void
language plpgsql as $$
declare
	seed record;
	new_id uuid;
	actor text := coalesce(current_setting('engine.user_id', true), '');
	acting_job text := coalesce(current_setting('engine.job', true), '');
begin
	lock table workflow in share row exclusive mode;
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'old_system', true);
	for seed in
		select candidate.* from (values
			('lease', 'standard', 'lease', 'Standard lease workflow'),
			('purchase', 'standard', 'purchase', 'Standard purchase workflow'),
			('lease', 'renewal', 'renewal', 'Recorded lease renewal workflow'),
			('other', 'fallback', 'fallback', 'Fallback deal workflow')
		) candidate (kind, selector, template, title)
		join deal_kind k on k.slug = candidate.kind
		where not exists (select from workflow w where (w.deal_kind, w.selector) = (candidate.kind, candidate.selector))
	loop
		insert into knowledge_item (kind) values ('workflow') returning id into new_id;
		insert into workflow (id, deal_kind, selector) values (new_id, seed.kind, seed.selector);
		insert into knowledge_revision (item_id, title) values (new_id, seed.title);
		insert into knowledge_revision_topic (item_id, version, topic)
		values (new_id, 1, 'deal_workflow'), (new_id, 1, 'deal_follow_up');
		insert into knowledge_source (item_id, version, locator)
		values (new_id, 1, 'DoctorCRE/doctorcre-engine@ef5d20882d0f5b3aecd40bcdcf9c30c636f0dc17:src/deals/checklist.ts');
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select new_id, 1, todo_key, phase, row_number() over (partition by phase order by placement), label, true
		from workflow_baseline() where seed.template = any(templates);
	end loop;
	perform set_config('engine.user_id', actor, true);
	perform set_config('engine.job', acting_job, true);
end $$;

insert into job (slug, label) values ('workflow_knowledge_draft', 'Workflow suggestions knowledge drafts');

create function draft_workflow_knowledge(kind text, revision jsonb, sources jsonb, scopes jsonb, topics text[])
returns table (item_id uuid, version integer)
language plpgsql security definer as $$
declare
	saved_item uuid;
	saved_version integer;
begin
	if current_setting('engine.job', true) is distinct from 'workflow_suggestions' or kind = 'workflow' then
		raise exception 'Workflow knowledge draft unavailable' using errcode = 'insufficient_privilege';
	end if;
	if coalesce(jsonb_array_length(sources), 0) = 0 or exists (
		select from jsonb_populate_recordset(null::knowledge_source, sources) s
		where not knowledge_source_accessible(s.activity_id, s.document_id)
	) then
		raise exception 'Workflow knowledge draft needs shared sources' using errcode = 'check_violation';
	end if;

	perform set_config('engine.job', 'workflow_knowledge_draft', true);
	insert into knowledge_item (kind) values (kind) returning id into saved_item;
	insert into knowledge_revision as saved (item_id, title, notes, measure, unit, amount, upper_amount, denominator,
		denominator_unit, age_band, vendor_party_id, loan_program, expires_on)
	select saved_item, r.title, r.notes, r.measure, r.unit, r.amount, r.upper_amount, r.denominator,
		r.denominator_unit, r.age_band, r.vendor_party_id, r.loan_program, r.expires_on
	from jsonb_populate_record(null::knowledge_revision, revision) r
	returning saved.version into saved_version;
	insert into knowledge_source (item_id, version, locator, observed_on, document_id, activity_id, deal_id)
	select saved_item, saved_version, s.locator, s.observed_on, s.document_id, s.activity_id, s.deal_id
	from jsonb_populate_recordset(null::knowledge_source, sources) s;
	insert into knowledge_scope (item_id, version, deal_kind, practice_type, practice_stage, market_id,
		market_city, client_party_id, deal_id, workflow_id, todo_key)
	select saved_item, saved_version, s.deal_kind, s.practice_type, s.practice_stage, s.market_id,
		s.market_city, s.client_party_id, s.deal_id, s.workflow_id, s.todo_key
	from jsonb_populate_recordset(null::knowledge_scope, scopes) s;
	insert into knowledge_revision_topic (item_id, version, topic)
	select saved_item, saved_version, topic from unnest(topics) topic;
	perform set_config('engine.job', 'workflow_suggestions', true);
	return query select saved_item, saved_version;
end $$;

do $$
declare
	routine regprocedure;
	actor text := coalesce(current_setting('engine.user_id', true), '');
	acting_job text := coalesce(current_setting('engine.job', true), '');
begin
	foreach routine in array array['knowledge_partner()'::regprocedure, 'knowledge_business_day()'::regprocedure,
		'knowledge_owner_copy()'::regprocedure,
		'guard_knowledge_revision()'::regprocedure, 'guard_knowledge_child()'::regprocedure,
		'check_knowledge_revision()'::regprocedure,
		'draft_workflow_knowledge(text,jsonb,jsonb,jsonb,text[])'::regprocedure,
		'decide_knowledge_revision(uuid,integer,text,text,date,date)'::regprocedure,
		'current_knowledge_revision(uuid,date)'::regprocedure, 'knowledge_source_accessible(uuid,uuid)'::regprocedure,
		'workflow_baseline()'::regprocedure, 'guard_workflow()'::regprocedure,
		'guard_todo()'::regprocedure, 'merge_survivor(uuid)'::regprocedure, 'guard_workflow_placement()'::regprocedure,
		'guard_knowledge_scope()'::regprocedure, 'validate_workflow_placements(uuid,integer)'::regprocedure,
		'check_workflow_approval()'::regprocedure, 'merge_knowledge_client()'::regprocedure,
		'recheck_merged_knowledge_client()'::regprocedure, 'seed_knowledge_workflows()'::regprocedure,
		'review_vendor_practice_type(uuid,text,text,text)'::regprocedure, 'merge_vendor_practice_type()'::regprocedure,
		'valid_knowledge_amounts(text,numeric,numeric,numeric)'::regprocedure,
		'check_knowledge_measure(text,knowledge_revision)'::regprocedure, 'valid_evidence_locators(text[])'::regprocedure,
		'market_town_current(uuid,text)'::regprocedure, 'property_town_current(property_market_city)'::regprocedure,
		'knowledge_deal_closings(uuid)'::regprocedure, 'knowledge_deal_geography_matches(uuid,uuid,text)'::regprocedure,
		'check_knowledge_scope_approval(uuid,integer,text,text)'::regprocedure,
		'guard_property_town()'::regprocedure, 'guard_deal_target_town()'::regprocedure,
		'confirm_deal_town(uuid,uuid,uuid,text,county_fips,date,timestamptz,text,text,uuid,jsonb)'::regprocedure,
		'merge_deal_town_agent()'::regprocedure, 'merge_lender_term_program()'::regprocedure,
		'lock_county_markets(uuid[])'::regprocedure, 'lock_knowledge_scope_markets(uuid)'::regprocedure,
		'current_and_future_observation_markets(uuid)'::regprocedure, 'market_county_required(uuid)'::regprocedure,
		'check_observation_counties(uuid)'::regprocedure, 'lock_county_mutation()'::regprocedure,
		'check_county_mutation()'::regprocedure,
		'record_playbook_completion()'::regprocedure, 'complete_deal_todo(uuid,uuid,integer,text)'::regprocedure,
		'reopen_deal_todo(uuid,text)'::regprocedure, 'write_deal_todo_skip(uuid,text,text)'::regprocedure,
		'deal_todo_history(uuid)'::regprocedure, 'withdraw_workflow_suggestion()'::regprocedure,
		'settle_workflow_proposal()'::regprocedure, 'guard_playbook_override()'::regprocedure,
		'merge_playbook_overrides(uuid,uuid)'::regprocedure, 'workflow_todo_suppressed(uuid,text)'::regprocedure,
		'workflow_steps_for_deal(uuid)'::regprocedure, 'workflow_for_deal(uuid)'::regprocedure,
		'workflow_plan_for_deal(uuid)'::regprocedure, 'workflow_calendar_active()'::regprocedure,
		'write_deal_plan_date(uuid,text,date)'::regprocedure] loop
		execute format('alter function %s set search_path = pg_catalog, %I, pg_temp', routine, current_schema());
		execute format('revoke execute on function %s from public', routine);
	end loop;
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'old_system', true);
	insert into knowledge_topic (slug, label) values ('deal_workflow', 'Deal workflow'), ('deal_follow_up', 'Deal follow-up'),
		('email_reply', 'Email reply'), ('email_filing', 'Email filing');
	insert into todo (key, completion_mode)
	select todo_key, completion_mode from workflow_baseline()
	union select 'before_research', 'timing_only'
	union select todo, 'timing_only' from typical_length t
		where t.todo not in (select todo_key from workflow_baseline());
	perform set_config('engine.user_id', actor, true);
	perform set_config('engine.job', acting_job, true);
end $$;

grant execute on function knowledge_partner(), knowledge_business_day(), current_knowledge_revision(uuid,date),
	knowledge_source_accessible(uuid,uuid) to engine, engine_reader;
grant select (deal_id, phase, happened_at) on next_partner.deal_phase_change to engine;
grant execute on function confirm_deal_town(uuid,uuid,uuid,text,county_fips,date,timestamptz,text,text,uuid,jsonb) to engine;
grant execute on function property_town_current(property_market_city), market_town_current(uuid,text),
	knowledge_deal_closings(uuid), knowledge_deal_geography_matches(uuid,uuid,text)
	to engine, engine_reader;
grant execute on function draft_workflow_knowledge(text,jsonb,jsonb,jsonb,text[]) to engine;
grant execute on function decide_knowledge_revision(uuid,integer,text,text,date,date) to engine;
grant execute on function review_vendor_practice_type(uuid,text,text,text) to engine;
grant execute on function complete_deal_todo(uuid,uuid,integer,text), reopen_deal_todo(uuid,text),
	write_deal_todo_skip(uuid,text,text), workflow_todo_suppressed(uuid,text) to engine;
grant execute on function deal_todo_history(uuid) to engine, engine_reader;
grant execute on function workflow_steps_for_deal(uuid), workflow_plan_for_deal(uuid) to engine, engine_reader;
grant execute on function workflow_calendar_active() to engine;
grant execute on function knowledge_deal_geography_matches(uuid,uuid,text) to engine, engine_reader;

alter table typical_length add foreign key (todo) references todo(key);
alter table deal_plan_date add foreign key (todo) references todo(key) deferrable initially deferred;
select seed_knowledge_workflows();

create function lock_shared_knowledge_draft(wanted_item uuid, expected_version integer)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	item_kind text;
	latest knowledge_revision;
begin
	if knowledge_partner() is null then return null; end if;
	select kind into item_kind from knowledge_item
	where id = wanted_item and private_to_user_id is null for update;
	if not found then return null; end if;
	select * into latest from knowledge_revision where item_id = wanted_item order by version desc limit 1;
	if latest.version is distinct from expected_version or latest.status = 'proposed' then
		raise exception 'Knowledge revision is stale or already proposed' using errcode = 'no_data_found';
	end if;
	if exists (
		select from knowledge_source s where (s.item_id, s.version) = (wanted_item, expected_version)
			and not knowledge_source_accessible(s.activity_id, s.document_id)
	) then
		raise exception 'Knowledge revision has hidden rows' using errcode = '42501';
	end if;
	return item_kind;
end $$;
revoke all on function lock_shared_knowledge_draft(uuid,integer) from public;
grant execute on function lock_shared_knowledge_draft(uuid,integer) to engine;

-- Partner-authored workflow drafts can introduce manual to-dos.
create policy partner_checked_todo_insert on todo for insert to engine with check (
	knowledge_partner() is not null and completion_mode = 'partner_checked'
);
grant insert (key, completion_mode) on todo to engine;

create table doc_knowledge_revision (
	turn_id uuid not null references doc_turn on delete cascade,
	item_id uuid not null,
	version integer not null,
	primary key (turn_id, item_id, version),
	foreign key (item_id, version) references knowledge_revision
);
create index doc_knowledge_revision_evidence on doc_knowledge_revision (item_id, version);
alter table doc_knowledge_revision enable row level security;
create policy doc_knowledge_owner on doc_knowledge_revision to engine using (
	exists (select from doc_turn t where t.id = turn_id and t.state = 'answered')
	and exists (select from knowledge_revision r where (r.item_id, r.version) =
		(doc_knowledge_revision.item_id, doc_knowledge_revision.version) and r.status = 'approved')
);
grant select, insert on doc_knowledge_revision to engine;

create table playbook_snapshot (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	prepared_by_user_id uuid not null default knowledge_partner() references app_user,
	prepared_at timestamptz not null default statement_timestamp(),
	content text not null check (content <> ''),
	input_hash text not null check (input_hash ~ '^[a-f0-9]{64}$'),
	released_by_user_id uuid references app_user,
	released_at timestamptz,
	check ((released_at is null) = (released_by_user_id is null) and released_at >= prepared_at)
);
create index playbook_snapshot_deal on playbook_snapshot (deal_id);

create table playbook_snapshot_revision (
	snapshot_id uuid not null references playbook_snapshot,
	item_id uuid not null,
	version integer not null,
	primary key (snapshot_id, item_id, version),
	foreign key (item_id, version) references knowledge_revision
);
create index playbook_snapshot_revision_evidence on playbook_snapshot_revision (item_id, version);

alter table playbook_snapshot enable row level security;
alter table playbook_snapshot_revision enable row level security;
create policy snapshot_partner_read on playbook_snapshot for select to engine, engine_reader using (
	knowledge_partner() is not null and exists (select from deal d where d.id = deal_id)
);
create policy snapshot_partner_prepare on playbook_snapshot for insert to engine with check (
	prepared_by_user_id = knowledge_partner() and released_at is null
	and exists (select from deal d where d.id = deal_id)
);
create policy snapshot_pin_read on playbook_snapshot_revision for select to engine using (
	exists (select from playbook_snapshot p where p.id = snapshot_id)
);
create policy snapshot_pin_prepare on playbook_snapshot_revision for insert to engine with check (
	exists (select from playbook_snapshot p where p.id = snapshot_id and p.released_at is null
		and p.prepared_by_user_id = knowledge_partner() and p.xmin = pg_current_xact_id()::xid)
	and exists (select from knowledge_item i
		cross join lateral current_knowledge_revision(i.id) r
		where i.private_to_user_id is null and (r.item_id, r.version) =
			(playbook_snapshot_revision.item_id, playbook_snapshot_revision.version))
);
grant select on playbook_snapshot to engine, engine_reader;
grant insert (deal_id, content, input_hash) on playbook_snapshot to engine;
grant select, insert on playbook_snapshot_revision to engine;

create function release_playbook_snapshot(wanted_deal uuid, wanted_snapshot uuid, rendered text, rendered_hash text)
returns boolean
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	saved playbook_snapshot;
	partner uuid := knowledge_partner();
begin
	if partner is null then return false; end if;
	select * into saved from playbook_snapshot where (id, deal_id) = (wanted_snapshot, wanted_deal) for update;
	if not found or saved.content is distinct from rendered or saved.input_hash is distinct from rendered_hash
		or not exists (select from playbook_snapshot_revision where snapshot_id = saved.id)
		or exists (
			select from playbook_snapshot_revision p join knowledge_item i on i.id = p.item_id
			where p.snapshot_id = saved.id and (i.private_to_user_id is not null or not exists (
				select from current_knowledge_revision(i.id) r where r.version = p.version
					and (i.kind = 'workflow' or least(r.expires_on, r.last_checked_on +
						case when r.measure in ('asking_rent', 'vacant_area') or i.kind = 'lender_term'
							then 90 else 365 end) > knowledge_business_day())
			))
		) then return false;
	end if;
	update playbook_snapshot set released_by_user_id = partner, released_at = statement_timestamp()
	where id = saved.id and released_at is null;
	return true;
end $$;
revoke all on function release_playbook_snapshot(uuid,uuid,text,text) from public;
grant execute on function release_playbook_snapshot(uuid,uuid,text,text) to engine;


commit;
