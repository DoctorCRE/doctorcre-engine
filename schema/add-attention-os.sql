begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;
set constraints all immediate;

-- Partner Attention OS. Keep this section in step with add-attention-os.sql.
alter table proposal
	add column if not exists ball_user_id uuid references app_user,
	add column if not exists routing_revision bigint not null default 0 check (routing_revision >= 0),
	add column if not exists ball_is_account_partner boolean generated always as (true) stored;
do $$ begin
	if not exists (select from pg_constraint where conrelid = 'proposal'::regclass and conname = 'proposal_ball_partner') then
		alter table proposal add constraint proposal_ball_partner
			foreign key (ball_user_id, ball_is_account_partner) references app_user (id, is_account_partner);
	end if;
end $$;

create or replace function proposal_partner_can_route(p proposal, partner_id uuid) returns boolean
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select exists (select from app_user where id = partner_id and is_account_partner)
		and case
		when p.kind = 'email_lead' then exists (
			select from candidate c left join email e on e.message_id = c.source_row->>'message_id'
			where c.id = p.candidate_id and (p.status <> 'pending' or c.status = 'unreviewed') and c.source = 'outlook-intake'
				and c.changed_for_user_id = partner_id
				and (e.activity_id is null or exists (
					select from email_mailbox m where (m.activity_id, m.user_id) = (e.activity_id, partner_id))))
		when p.activity_kind = 'email' then
			exists (select from email_mailbox m where (m.activity_id, m.user_id) = (p.activity_id, partner_id))
			or (p.proposed_by_job = 'old_system' and p.changed_for_user_id = partner_id
				and not exists (select from email_mailbox where activity_id = p.activity_id)
				and not exists (select from change where table_name = 'email_mailbox' and action = 'delete'
					and record @> jsonb_build_object('activity_id', p.activity_id)))
		when p.activity_kind = 'meeting' then coalesce(p.changed_for_user_id = partner_id, false) or exists (
			select from activity a where a.id = p.activity_id and partner_id in (a.changed_by_user_id, a.changed_for_user_id))
		else true end
		and (p.kind <> 'next_step_done' or p.status <> 'pending' or exists (
			select from next_step s where s.id = p.next_step_id and s.status = 'open' and s.owner_party_id = partner_id));
$$;

create or replace function attention_proposal_holder(p proposal) returns uuid
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select u.id
	from app_user u
	left join deal d on d.id = p.deal_id
	left join activity a on a.id = p.activity_id and a.kind = 'call'
	left join lateral (
		select array_agg(distinct pe.party_id) as partners
		from email_recipient r join party_email pe on pe.address = r.address
		join app_user addressed on addressed.id = pe.party_id and addressed.is_account_partner
		where p.deal_id is null and r.activity_id = p.activity_id and r.kind = 'to'
	) addressed on true
	where p.status = 'pending' and u.is_account_partner and proposal_partner_can_route(p, u.id)
	order by (u.id = p.ball_user_id) desc nulls last,
		(u.id = case when p.kind = 'next_step' then p.owner_party_id end) desc nulls last,
		(u.id = case when a.id is not null then coalesce(a.call_owner_user_id,
			case when p.proposed_by_job = 'old_system' then p.changed_for_user_id end) end) desc nulls last,
		(u.id = d.owner_user_id) desc nulls last,
		(cardinality(addressed.partners) = 1 and u.id = addressed.partners[1]) desc nulls last,
		u.id
	limit 1;
$$;

-- The read role can only request routes scoped to its own signed-in partner.
-- Set-based form of proposal_partner_can_route(p, knowledge_partner()) and proposal_partner_can_route(p, p.ball_user_id):
-- each source lists the partners it routes to once, and a proposal needs both the signed-in partner and its holder there.
create or replace function attention_proposal_routes()
returns table (proposal_id uuid, deal_id uuid, ball_user_id uuid, routing_revision bigint)
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with pending as (
		select p.*, k.id as partner_id
		from app_user k
		join proposal p on p.status = 'pending'
		join app_user holder on holder.id = p.ball_user_id and holder.is_account_partner
		where k.id = knowledge_partner()
	), routable (proposal_id, user_id) as (
		select p.id, c.changed_for_user_id
		from pending p
		join candidate c on c.id = p.candidate_id
		left join email e on e.message_id = c.source_row->>'message_id'
		where c.status = 'unreviewed' and c.source = 'outlook-intake'
			and (e.activity_id is null or exists (
				select from email_mailbox m where (m.activity_id, m.user_id) = (e.activity_id, c.changed_for_user_id)))
		union all
		select p.id, m.user_id
		from pending p
		join email_mailbox m on m.activity_id = p.activity_id
		where p.activity_kind = 'email'
		union all
		select p.id, p.changed_for_user_id
		from pending p
		where p.activity_kind = 'email' and p.proposed_by_job = 'old_system'
			and p.changed_for_user_id is not null
			and not exists (select from email_mailbox where activity_id = p.activity_id)
			and not exists (select from change where table_name = 'email_mailbox' and action = 'delete'
				and record @> jsonb_build_object('activity_id', p.activity_id))
		union all
		select p.id, u.id
		from pending p
		left join activity a on a.id = p.activity_id
		cross join lateral (values (p.changed_for_user_id), (a.changed_by_user_id), (a.changed_for_user_id)) u (id)
		where p.activity_kind = 'meeting'
		union all
		select p.id, u.id
		from pending p
		cross join lateral (values (p.partner_id), (p.ball_user_id)) u (id)
		where p.kind <> 'email_lead' and p.activity_kind is distinct from 'email' and p.activity_kind is distinct from 'meeting'
	)
	select p.id, p.deal_id, p.ball_user_id, p.routing_revision
	from pending p
	where (p.id, p.partner_id) in (select * from routable) and (p.id, p.ball_user_id) in (select * from routable)
		and (p.kind <> 'next_step_done' or exists (
			select from next_step s
			where s.id = p.next_step_id and s.status = 'open' and s.owner_party_id = p.partner_id and s.owner_party_id = p.ball_user_id));
$$;

create or replace function keep_attention_proposal_route() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid;
begin
	if tg_op = 'INSERT' then
		new.ball_user_id := attention_proposal_holder(new);
		new.routing_revision := 0;
	elsif new.ball_user_id is distinct from old.ball_user_id then
		actor := knowledge_partner();
		if old.status <> 'pending' or new.status <> 'pending' then
			raise check_violation using constraint = 'proposal_handoff';
		end if;
		if pg_trigger_depth() > 1 and new.ball_user_id is not distinct from attention_proposal_holder(old) then
			-- A mailbox change reroutes the proposal without taking ownership of its source.
			new.changed_by_user_id := old.changed_by_user_id;
			new.changed_by_job := old.changed_by_job;
			new.changed_for_user_id := old.changed_for_user_id;
			new.changed_at := old.changed_at;
		elsif (actor is not null and actor = old.ball_user_id and proposal_partner_can_route(old, actor)
			and new.ball_user_id is distinct from actor and proposal_partner_can_route(old, new.ball_user_id)) is not true then
			raise check_violation using constraint = 'proposal_handoff';
		end if;
		new.routing_revision := old.routing_revision + 1;
	elsif new.routing_revision is distinct from old.routing_revision then
		raise check_violation using constraint = 'proposal_routing_revision_check';
	end if;
	return new;
end $$;

alter table partner_ask
	add column if not exists proposal_id uuid references proposal on delete cascade,
	drop constraint partner_ask_target,
	drop constraint partner_ask_source,
	drop constraint partner_ask_resolution,
	add constraint partner_ask_target check (
		(target_kind = 'deal' and deal_id is not null and party_id is null)
		or (target_kind in ('lead', 'vendor') and party_id is not null and deal_id is null)
		or (target_kind = 'proposal' and proposal_id is not null and deal_id is null and party_id is null)),
	add constraint partner_ask_source check (
		num_nonnulls(note_id, step_id, proposal_id) = 1 and (step_id is null) = (assignment_change_id is null)),
	add constraint partner_ask_resolution check (
		(result_step_id is null) = (result_step_change_id is null)
		and (
			(num_nonnulls(reply_id, result_step_id) = 0 and (resolved_at is null or proposal_id is not null))
			or (resolved_at is not null and first_read_at is not null and note_id is not null
				and num_nonnulls(reply_id, result_step_id) = 1)));
create index if not exists partner_ask_proposal on partner_ask (proposal_id) where proposal_id is not null;
create unique index if not exists partner_ask_one_open_proposal on partner_ask (proposal_id)
	where proposal_id is not null and resolved_at is null;

create or replace function keep_proposal_ask() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' then
		if (new.proposal_id, new.author_id, new.recipient_id, new.target_kind, new.deal_id, new.party_id)
				is distinct from (old.proposal_id, old.author_id, old.recipient_id, old.target_kind, old.deal_id, old.party_id)
			or (old.first_read_at is not null and new.first_read_at is distinct from old.first_read_at)
			or (old.resolved_at is not null and new.resolved_at is distinct from old.resolved_at) then
			raise check_violation using constraint = 'partner_ask_proposal_history';
		end if;
		return new;
	end if;

	perform from proposal p
	where p.id = new.proposal_id and p.status = 'pending' and p.ball_user_id = new.recipient_id
		and p.routing_revision > 0 and p.changed_by_user_id = new.author_id
		and proposal_partner_can_route(p, new.author_id) and proposal_partner_can_route(p, new.recipient_id)
		and case new.target_kind
			when 'deal' then p.deal_id = new.deal_id
			when 'lead' then p.party_id = new.party_id
			when 'vendor' then coalesce(p.party_id, p.filed_vendor_id) = new.party_id
			when 'proposal' then p.deal_id is null and p.party_id is null
			else false end
	for share;
	if not found or new.resolved_at is not null then
		raise check_violation using constraint = 'partner_ask_pending_proposal';
	end if;
	return new;
end $$;

create or replace function resolve_proposal_ask() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	update partner_ask set resolved_at = clock_timestamp()
	where proposal_id = new.id and resolved_at is null;
	return null;
end $$;

create or replace function require_handoff_ask() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if exists (select from proposal p where p.id = new.id and p.status = 'pending'
			and p.routing_revision = new.routing_revision)
		and not exists (select from partner_ask
			where proposal_id = new.id and recipient_id = new.ball_user_id and resolved_at is null) then
		raise check_violation using constraint = 'proposal_handoff_requires_ask';
	end if;
	return null;
end $$;

create or replace trigger keep_proposal_ask before insert or update on partner_ask
	for each row when (new.proposal_id is not null) execute function keep_proposal_ask();
create or replace trigger resolve_proposal_ask after update of status, ball_user_id on proposal
	for each row when (old.status = 'pending'
		and (new.status <> 'pending' or new.ball_user_id is distinct from old.ball_user_id))
	execute function resolve_proposal_ask();

create or replace function can_read_proposal_ask(id uuid, resolved boolean) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select exists (
		select from proposal p where p.id = can_read_proposal_ask.id
			and proposal_partner_can_route(p, knowledge_partner())
			and (resolved or (p.status = 'pending' and p.ball_user_id = knowledge_partner()))
	);
$$;

alter policy partner_ask_recipient on partner_ask using (
	recipient_id = knowledge_partner()
	and (proposal_id is null or can_read_proposal_ask(proposal_id, resolved_at is not null))
);

revoke execute on function proposal_partner_can_route(proposal, uuid), attention_proposal_holder(proposal),
	attention_proposal_routes(), can_read_proposal_ask(uuid, boolean), keep_attention_proposal_route(), keep_proposal_ask(), resolve_proposal_ask(), require_handoff_ask()
	from public;
grant execute on function proposal_partner_can_route(proposal, uuid), attention_proposal_holder(proposal) to engine;
grant execute on function attention_proposal_routes(), can_read_proposal_ask(uuid, boolean) to engine, engine_reader;
grant update (ball_user_id) on proposal to engine;
grant insert (proposal_id) on partner_ask to engine;

create or replace function valid_sweep_times(times time[]) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp as $$
	select coalesce(array_ndims(times) = 1 and array_lower(times, 1) = 1
		and cardinality(times) between 1 and 4, false)
		and not exists (
			select from generate_subscripts(times, 1) as i
			where times[i] is null or times[i] = time '24:00' or extract(second from times[i]) <> 0
				or times[i] <= times[i - 1]);
$$;

alter table user_preference add column if not exists sweep_times time[] not null
	default array[time '08:00', time '12:30', time '16:30'] check (valid_sweep_times(sweep_times));
grant update (sweep_times) on user_preference to engine;

create or replace function attention_sweep_window(day date, wall_time time) returns timestamptz
language sql immutable strict set search_path = pg_catalog, pg_temp as $$
	select case
		when (instant - interval '1 hour') at time zone 'America/Chicago' = wall
			then instant - interval '1 hour'
		when instant at time zone 'America/Chicago' > wall
			then (date_trunc('hour', wall) + interval '1 hour') at time zone 'America/Chicago'
		else instant end
	from (select day + wall_time as wall) local_clock
	cross join lateral (select wall at time zone 'America/Chicago' as instant) utc_clock;
$$;
revoke execute on function valid_sweep_times(time[]), attention_sweep_window(date, time) from public;
grant execute on function valid_sweep_times(time[]), attention_sweep_window(date, time) to engine, engine_reader;

create or replace function next_attention_sweep(partner_id uuid, at timestamptz) returns timestamptz
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select min(window_at)
	from generate_series(0, 1) as days(offset_days)
	cross join lateral unnest(coalesce(
		(select sweep_times from user_preference where user_id = partner_id),
		array[time '08:00', time '12:30', time '16:30']
	)) as hours(wall_time)
	cross join lateral (
		select attention_sweep_window((at at time zone 'America/Chicago')::date + days.offset_days, hours.wall_time) as window_at
	) scheduled
	where window_at > at;
$$;
revoke execute on function next_attention_sweep(uuid, timestamptz) from public;
grant execute on function next_attention_sweep(uuid, timestamptz) to engine;

create table if not exists attention_release_assignment (
	recipient_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	source_kind text not null check (source_kind in ('proposal', 'reply_draft', 'home_update')),
	source_id uuid not null,
	tier smallint not null check (tier in (1, 2)),
	release_at timestamptz check (release_at is null or (isfinite(release_at) and source_kind <> 'home_update')),
	primary key (recipient_id, source_kind, source_id),
	foreign key (recipient_id, is_account_partner) references app_user (id, is_account_partner)
);
create index if not exists attention_release_window on attention_release_assignment (recipient_id, release_at)
	where release_at is not null;
alter table attention_release_assignment enable row level security;
drop policy if exists attention_release_partner on attention_release_assignment;
create policy attention_release_partner on attention_release_assignment to engine, engine_reader
	using (recipient_id = knowledge_partner());
drop policy if exists attention_release_job on attention_release_assignment;
create policy attention_release_job on attention_release_assignment to engine
	using (current_setting('engine.job', true) = 'morning_digest');
revoke all on attention_release_assignment from public, engine_reader;
grant select on attention_release_assignment to engine, engine_reader;
grant insert (recipient_id, source_kind, source_id, tier, release_at) on attention_release_assignment to engine;

create table if not exists attention_sweep_delivery (
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	window_at timestamptz not null check (isfinite(window_at)),
	reserved_at timestamptz not null check (isfinite(reserved_at) and reserved_at >= window_at),
	primary key (user_id, window_at),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);
alter table attention_sweep_delivery enable row level security;
drop policy if exists attention_sweep_job on attention_sweep_delivery;
create policy attention_sweep_job on attention_sweep_delivery to engine
	using (current_setting('engine.job', true) = 'morning_digest');
revoke all on attention_sweep_delivery from public, engine_reader;
grant select on attention_sweep_delivery to engine;
grant insert (user_id, window_at, reserved_at) on attention_sweep_delivery to engine;

create table if not exists attention_interrupt_delivery (
	user_id uuid not null references app_user on delete cascade,
	source_kind text not null check (source_kind in ('partner_ask', 'doc_child_job', 'reply_draft')),
	source_id uuid not null,
	source_revision integer not null default 0 check (
		(source_kind = 'reply_draft' and source_revision > 0)
		or (source_kind <> 'reply_draft' and source_revision = 0)),
	reserved_at timestamptz not null,
	primary key (user_id, source_kind, source_id, source_revision)
);
alter table attention_interrupt_delivery enable row level security;
drop policy if exists attention_interrupt_owner on attention_interrupt_delivery;
create policy attention_interrupt_owner on attention_interrupt_delivery to engine
	using (user_id = knowledge_partner());
revoke all on attention_interrupt_delivery from public, engine_reader;
grant select, insert on attention_interrupt_delivery to engine;

alter table doc_skill_push_event
	add column if not exists sweep_window_at timestamptz,
	add column if not exists sweep_deliver_after timestamptz,
	add column if not exists sweep_exempt boolean not null default true,
	alter column sweep_exempt set default false,
	drop constraint if exists doc_skill_push_event_sweep_window,
	add constraint doc_skill_push_event_sweep_window check (
		(sweep_window_at is null and sweep_deliver_after is null)
		or (not sweep_exempt and sweep_window_at is not null and sweep_deliver_after is not null
			and isfinite(sweep_window_at) and isfinite(sweep_deliver_after) and sweep_deliver_after >= sweep_window_at));
create index if not exists doc_skill_push_event_sweep_pending on doc_skill_push_event (user_id, sweep_window_at, sweep_deliver_after)
	where sweep_window_at is not null and reserved_at is null;
drop policy if exists doc_skill_push_event_sweep_job on doc_skill_push_event;
create policy doc_skill_push_event_sweep_job on doc_skill_push_event to engine
	using (current_setting('engine.job', true) = 'morning_digest');
revoke insert on doc_skill_push_event from engine;
grant insert (user_id, event_key, reserved_at) on doc_skill_push_event to engine;
grant update (sweep_window_at, sweep_deliver_after, sweep_exempt) on doc_skill_push_event to engine;

create or replace function keep_doc_push_sweep_window() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
	if (old.sweep_exempt or old.sweep_window_at is not null or old.reserved_at is not null)
		and (new.sweep_window_at, new.sweep_deliver_after, new.sweep_exempt)
			is distinct from (old.sweep_window_at, old.sweep_deliver_after, old.sweep_exempt) then
		raise check_violation using constraint = 'doc_skill_push_event_sweep_window';
	end if;
	if new.sweep_window_at is not null and new.reserved_at is distinct from old.reserved_at
		and (old.reserved_at is not null or new.reserved_at < new.sweep_deliver_after
			or (current_setting('engine.job', true) is distinct from 'morning_digest'
				and next.knowledge_partner() is distinct from new.user_id)) then
		raise check_violation using constraint = 'doc_skill_push_event_sweep_reservation';
	end if;
	return new;
end $$;
revoke execute on function keep_doc_push_sweep_window() from public;
create or replace trigger keep_doc_push_sweep_window before update on doc_skill_push_event
	for each row execute function keep_doc_push_sweep_window();

alter table morning_digest_delivery
	add column if not exists sweep_window_at timestamptz,
	drop constraint morning_digest_delivery_push_state_check,
	drop constraint morning_digest_delivery_push_reserved,
	drop constraint if exists morning_digest_delivery_sweep,
	add constraint morning_digest_delivery_sweep foreign key (user_id, sweep_window_at) references attention_sweep_delivery,
	add constraint morning_digest_delivery_push_state_check
		check (push_state in ('pending', 'retry_ready', 'reserved', 'delivered', 'skipped', 'cancelled', 'combined')),
	add constraint morning_digest_delivery_push_reserved check (
		(sweep_window_at is null and (
			(push_state in ('reserved', 'delivered') and push_reserved_at is not null and push_payload is not null and push_attempt_count >= 1)
			or (push_state = 'retry_ready' and push_reserved_at is null and push_delivered_at is null and push_payload is not null and push_attempt_count >= 1)
			or (push_state in ('pending', 'skipped', 'cancelled') and push_reserved_at is null and push_delivered_at is null)
		)) or (push_state = 'combined' and sweep_window_at is not null
			and push_reserved_at is not null and push_reserved_at >= sweep_window_at));
create unique index if not exists morning_digest_one_per_sweep on morning_digest_delivery (user_id, sweep_window_at)
	where sweep_window_at is not null;

create or replace function keep_morning_digest_sweep() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
	if (old.sweep_window_at is not null and (new.sweep_window_at, new.push_reserved_at)
			is distinct from (old.sweep_window_at, old.push_reserved_at))
		or (new.sweep_window_at is not null and old.sweep_window_at is null
			and old.push_state not in ('pending', 'retry_ready')) then
		raise check_violation using constraint = 'morning_digest_delivery_sweep';
	end if;
	return new;
end $$;
revoke execute on function keep_morning_digest_sweep() from public;
create or replace trigger keep_morning_digest_sweep before update on morning_digest_delivery
	for each row execute function keep_morning_digest_sweep();
grant update (sweep_window_at) on morning_digest_delivery to engine;

create or replace function reserve_attention_sweep(recipient uuid, window_at timestamptz, attempt_at timestamptz,
	summary_id uuid default null) returns boolean
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if summary_id is not null then
		perform from morning_digest_delivery
		where id = summary_id and user_id = recipient and push_state in ('pending', 'retry_ready')
			and summary_on = (attempt_at at time zone 'America/Chicago')::date
			and (attempt_at at time zone 'America/Chicago')::time < time '12:00'
		for update;
		if not found then return false; end if;
	end if;
	insert into attention_sweep_delivery (user_id, window_at, reserved_at)
	values (recipient, window_at, attempt_at) on conflict do nothing;
	if not found then return false; end if;
	if summary_id is not null then
		update morning_digest_delivery
		set push_state = 'combined', sweep_window_at = reserve_attention_sweep.window_at,
			push_reserved_at = attempt_at, push_error = null
		where id = summary_id;
	end if;
	return true;
end $$;
revoke execute on function reserve_attention_sweep(uuid, timestamptz, timestamptz, uuid) from public;
grant execute on function reserve_attention_sweep(uuid, timestamptz, timestamptz, uuid) to engine;

create table if not exists record_visit_snapshot (
	token text primary key check (token collate "C" ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	record_kind text not null check (record_kind in ('deal', 'lead', 'client', 'vendor')),
	record_id uuid not null,
	native_change_ids bigint[] not null check (case
		when cardinality(native_change_ids) = 0 then true
		when array_ndims(native_change_ids) = 1 and array_lower(native_change_ids, 1) = 1
			then array_position(native_change_ids, null) is null and 0 < all (native_change_ids)
		else false end),
	imported_keys uuid[] not null check (case
		when cardinality(imported_keys) = 0 then true
		when array_ndims(imported_keys) = 1 and array_lower(imported_keys, 1) = 1
			then array_position(imported_keys, null) is null
		else false end),
	snapshot_change_id bigint not null check (snapshot_change_id >= 0),
	is_baseline boolean not null,
	created_at timestamptz not null default statement_timestamp(),
	expires_at timestamptz not null default (statement_timestamp() + interval '24 hours'),
	constraint record_visit_snapshot_lifetime check (
		isfinite(created_at) and isfinite(expires_at) and expires_at - created_at = interval '24 hours'),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);
create index if not exists record_visit_snapshot_expiry on record_visit_snapshot (user_id, expires_at);
create index if not exists record_visit_snapshot_global_expiry on record_visit_snapshot (expires_at);
alter table record_visit_snapshot enable row level security;
drop policy if exists record_visit_snapshot_read on record_visit_snapshot;
create policy record_visit_snapshot_read on record_visit_snapshot for select to engine
	using (user_id = knowledge_partner() and expires_at > statement_timestamp());
drop policy if exists record_visit_snapshot_create on record_visit_snapshot;
create policy record_visit_snapshot_create on record_visit_snapshot for insert to engine
	with check (user_id = knowledge_partner() and expires_at > statement_timestamp());
revoke all on record_visit_snapshot from public, engine_reader;
grant select on record_visit_snapshot to engine;
grant insert (token, user_id, record_kind, record_id, native_change_ids, imported_keys,
	snapshot_change_id, is_baseline) on record_visit_snapshot to engine;

create or replace function prune_record_visit_snapshots() returns integer
language sql volatile security definer set search_path = pg_catalog, next, pg_temp as $$
	with expired as (
		select token from record_visit_snapshot
		where expires_at <= statement_timestamp()
			and (user_id = knowledge_partner() or current_setting('engine.job', true) = 'morning_digest')
		order by expires_at limit 256 for update skip locked
	), removed as (
		delete from record_visit_snapshot s using expired e where s.token = e.token returning 1
	)
	select count(*)::integer from removed;
$$;
revoke execute on function prune_record_visit_snapshots() from public;
grant execute on function prune_record_visit_snapshots() to engine;

create or replace function protect_knowledge_history() returns void
language sql as $$
create or replace view next_partner.change with (security_barrier = true) as
	select c.id, c.table_name, c.record, c.action,
		case when c.table_name = 'home_update' then c.old_value - 'what'
			when c.table_name = 'proposal' then c.old_value - array['ball_user_id', 'routing_revision', 'ball_is_account_partner']
			else c.old_value end as old_value,
		case when c.table_name = 'home_update' then c.new_value - 'what'
			when c.table_name = 'proposal' then c.new_value - array['ball_user_id', 'routing_revision', 'ball_is_account_partner']
			else c.new_value end as new_value,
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
		'knowledge_scope', 'knowledge_concept', 'knowledge_concept_synonym', 'knowledge_concept_link', 'knowledge_supersession',
		'company_document_template', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history',
		'deal_town_history_agent', 'deal_todo_progress', 'playbook_completion', 'playbook_override') end;
$$;

do $$ begin
	execute format('alter function protect_knowledge_history() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function protect_knowledge_history() from public;
select protect_knowledge_history();

do $$ begin
	if not exists (
		select from pg_trigger where tgrelid = 'proposal'::regclass and tgname = 'zz_keep_attention_proposal_route'
	) then
		-- Routing existing rows must keep their original proposal stamps and audit history.
		alter table proposal disable trigger stamp_change;
		alter table proposal disable trigger record_change;
		update proposal p set ball_user_id = attention_proposal_holder(p) where p.status = 'pending';
		alter table proposal enable trigger record_change;
		alter table proposal enable trigger stamp_change;

		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		select ball_user_id, 'proposal', id, 2, null::timestamptz
		from proposal where status = 'pending' and ball_user_id is not null and kind <> 'workflow_step'
		union all
		select r.owner_user_id, 'reply_draft', r.id, 2, null
		from reply_draft r join app_user u on u.id = r.owner_user_id
		where u.is_account_partner and r.status in ('pending', 'approved', 'failed')
			and (r.status <> 'pending' or exists (
				select from email_mailbox m where m.activity_id = r.email_activity_id))
		on conflict do nothing;
	end if;
end $$;

drop trigger if exists require_handoff_ask on proposal;
create constraint trigger require_handoff_ask after update on proposal deferrable initially deferred
	for each row when (old.ball_user_id is distinct from new.ball_user_id and pg_trigger_depth() = 0)
	execute function require_handoff_ask();

create or replace trigger zz_keep_attention_proposal_route before insert or update of ball_user_id, routing_revision on proposal
	for each row execute function keep_attention_proposal_route();

create or replace function reconcile_proposal_release() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	perform pg_advisory_xact_lock(hashtextextended('user_preference:' || new.ball_user_id, 0));
	insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
	values (new.ball_user_id, 'proposal', new.id, 2, next_attention_sweep(new.ball_user_id, statement_timestamp()))
	on conflict do nothing;
	return null;
end $$;

-- Old Worker mailbox changes keep work released during pre-apply.
create or replace trigger reconcile_proposal_release after update of ball_user_id on proposal
	for each row when (old.ball_user_id is distinct from new.ball_user_id
		and new.ball_user_id is not null and new.kind <> 'workflow_step'
		and current_setting('engine.attention_sweep_holds', true) = 'on')
	execute function reconcile_proposal_release();

create or replace function reconcile_mailbox_proposals() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	source_id uuid := coalesce(new.activity_id, old.activity_id);
	message text;
begin
	select coalesce(message_id, activity_id::text) into message from email where activity_id = source_id;
	if message is null then return null; end if;
	perform pg_advisory_xact_lock(hashtextextended('email ' || message, 0));
	update proposal p set ball_user_id = attention_proposal_holder(p)
	where p.status = 'pending'
		and (p.activity_id = source_id or (p.kind = 'email_lead' and exists (
			select from candidate c where c.id = p.candidate_id and c.source_row->>'message_id' = message)))
		and p.ball_user_id is distinct from attention_proposal_holder(p);
	return null;
end $$;

create or replace trigger zz_reconcile_mailbox_proposals after insert or delete on email_mailbox
	for each row execute function reconcile_mailbox_proposals();

revoke execute on function reconcile_proposal_release(), reconcile_mailbox_proposals() from public;

create or replace function settle_filing_proposals() returns trigger
language plpgsql as $$
begin
	update proposal p set status = 'superseded'
	where activity_id = new.activity_id and status = 'pending' and kind in ('file_to_deal', 'possible_new_deal')
		and (current_setting('engine.attention_holder_settlement', true) is distinct from 'on' or p.ball_user_id = knowledge_partner()
			and proposal_partner_can_route(p, knowledge_partner()));
	return null;
end $$;

commit;
