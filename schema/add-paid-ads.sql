begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table ad (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	created_by_user_id uuid not null references app_user,
	post_id uuid not null,
	post_platform text not null default 'facebook' check (post_platform = 'facebook'),
	name text not null check (name ~ '\S' and length(name) <= 80),
	status text not null default 'draft'
		check (status in ('draft', 'approved', 'launching', 'live', 'paused', 'stopped', 'ended', 'failed', 'discarded')),
	reason text check (reason ~ '\S'),
	launch_claimed_at timestamptz,
	launch_claimed_until timestamptz,
	final_at timestamptz,
	constraint ad_promotes_facebook_post foreign key (post_id, post_platform) references post (id, platform),
	constraint ad_stopped_or_failed_says_why check ((status in ('stopped', 'failed')) = (reason is not null)),
	constraint ad_final_at check ((status in ('stopped', 'ended', 'failed', 'discarded')) = (final_at is not null)),
	unique (id, post_id)
);

create table ad_version (
	ad_id uuid not null,
	version smallint not null check (version >= 1),
	previous_version smallint generated always as (nullif(version - 1, 0)) stored,
	created_at timestamptz not null default now(),
	created_by_user_id uuid not null references app_user,
	post_id uuid not null,
	text_version smallint not null,
	headline text not null check (headline ~ '^\S(.*\S)?$' and length(headline) <= 40),
	call_to_action text not null check (call_to_action in ('LEARN_MORE', 'CONTACT_US', 'SIGN_UP')),
	special_ad_category text not null default 'none'
		constraint ad_version_special_ad_category check (special_ad_category in ('none', 'housing')),
	audience jsonb not null check (jsonb_typeof(audience) = 'object'),
	placements text[] not null check (
		case when array_ndims(placements) = 1 then
			cardinality(placements) between 1 and 2
			and array_position(placements, null) is null
			and placements <@ array['facebook', 'instagram']
			and (cardinality(placements) = 1 or placements[array_lower(placements, 1)] <> placements[array_upper(placements, 1)])
		else false end
	),
	starts_at timestamptz not null,
	ends_at timestamptz not null,
	daily_cap_cents bigint not null constraint ad_version_daily_cap_floor check (daily_cap_cents >= 1000),
	lifetime_cap_cents bigint not null constraint ad_version_lifetime_cap_floor check (lifetime_cap_cents >= 10000),
	constraint ad_version_daily_within_lifetime check (daily_cap_cents <= lifetime_cap_cents),
	-- The flight is 90 elapsed days, even when a session uses a time zone with daylight saving.
	constraint ad_version_flight check (ends_at > starts_at and ends_at <= starts_at + interval '2160 hours'),
	primary key (ad_id, version),
	foreign key (ad_id, previous_version) references ad_version (ad_id, version),
	foreign key (ad_id, post_id) references ad (id, post_id),
	foreign key (post_id, text_version) references post_text (post_id, version)
);

create table ad_approval (
	ad_id uuid primary key references ad,
	version smallint not null,
	approved_by_user_id uuid not null,
	by_account_partner boolean generated always as (true) stored,
	approved_at timestamptz not null default now(),
	foreign key (ad_id, version) references ad_version (ad_id, version),
	constraint ad_approval_by_account_partner foreign key (approved_by_user_id, by_account_partner)
		references app_user (id, is_account_partner)
);

create table ad_spend_ceiling (
	month date primary key constraint ad_spend_ceiling_month_start check (month = date_trunc('month', month::timestamp)::date),
	ceiling_cents bigint not null check (ceiling_cents >= 10000)
);

create table ad_handoff (
	ad_id uuid not null references ad,
	step text not null check (step in ('campaign', 'ad_set', 'image', 'creative', 'ad', 'verified', 'activated', 'archived')),
	external_id text not null check (external_id ~ '\S'),
	recorded_at timestamptz not null default now(),
	primary key (ad_id, step)
);

create table ad_control (
	id uuid primary key default gen_random_uuid(),
	ad_id uuid not null references ad,
	action text not null check (action in ('pause', 'resume', 'stop')),
	requested_by_user_id uuid references app_user,
	guard_reason text check (guard_reason in ('lifetime_cap', 'daily_cap', 'monthly_ceiling', 'meta_disapproved')),
	requested_at timestamptz not null default now(),
	outcome text not null default 'pending' check (outcome in ('pending', 'applied', 'refused', 'superseded')),
	settled_at timestamptz,
	constraint ad_control_one_asker check (num_nonnulls(requested_by_user_id, guard_reason) = 1),
	constraint ad_control_settled check ((outcome = 'pending') = (settled_at is null))
);

create unique index ad_control_one_pending on ad_control (ad_id) where outcome = 'pending';

create table ad_spend_reading (
	ad_id uuid not null references ad,
	day date not null,
	read_at timestamptz not null default now(),
	spend_cents bigint not null check (spend_cents >= 0),
	impressions bigint not null check (impressions >= 0),
	link_clicks bigint not null check (link_clicks >= 0),
	primary key (ad_id, day, read_at)
);

alter table tracked_link add column ad_id uuid,
	add constraint tracked_link_ad_promotes_post foreign key (ad_id, post_id) references ad (id, post_id) not valid,
	add constraint tracked_link_one_per_ad unique (ad_id);
alter table tracked_link validate constraint tracked_link_ad_promotes_post;

create function ad_status_moves() returns trigger
language plpgsql as $$
begin
	if not (case tg_op
		when 'INSERT' then new.status = 'draft'
		else old.status = new.status
			or old.status = 'draft' and new.status in ('approved', 'discarded')
			or old.status = 'approved' and new.status in ('launching', 'discarded', 'stopped')
			or old.status = 'launching' and new.status in ('live', 'failed', 'stopped')
			or old.status = 'live' and new.status in ('paused', 'stopped', 'ended')
			or old.status = 'paused' and new.status in ('live', 'stopped', 'ended')
	end) then
		raise exception 'ad status cannot move from its previous state'
			using errcode = 'check_violation', constraint = 'ad_status_moves';
	end if;
	return new;
end $$;

create trigger ad_status_moves before insert or update of status on ad
	for each row execute function ad_status_moves();

create function ad_never_changes() returns trigger
language plpgsql as $$
begin
	raise exception 'the ad record cannot change'
		using errcode = 'check_violation', constraint = tg_name;
end $$;

create trigger ad_final before update or delete on ad
	for each row when (old.status in ('stopped', 'ended', 'failed', 'discarded'))
	execute function ad_never_changes();
create trigger ad_version_never_changes before update or delete on ad_version
	for each row execute function ad_never_changes();
create trigger ad_approval_never_changes before update or delete on ad_approval
	for each row execute function ad_never_changes();

create function ad_version_while_draft() returns trigger
language plpgsql as $$
begin
	perform from ad where id = new.ad_id and status = 'draft' for no key update;
	if not found then
		raise exception 'ad versions can only be saved while the ad is a draft'
			using errcode = 'check_violation', constraint = 'ad_version_while_draft';
	end if;
	return new;
end $$;

create trigger ad_version_while_draft before insert on ad_version
	for each row execute function ad_version_while_draft();

create function ad_approval_latest_version() returns trigger
language plpgsql as $$
begin
	-- Share the parent lock with version inserts so an edit cannot race the approval.
	perform from ad where id = new.ad_id for no key update;
	if new.version is distinct from (select max(version) from ad_version where ad_id = new.ad_id) then
		raise exception 'only the latest version can be approved'
			using errcode = 'check_violation', constraint = 'ad_approval_latest_version';
	end if;
	return new;
end $$;

create trigger ad_approval_latest_version before insert on ad_approval
	for each row execute function ad_approval_latest_version();

create function ad_approval_starts_ahead() returns trigger
language plpgsql as $$
begin
	if exists (select from ad_version where (ad_id, version) = (new.ad_id, new.version) and starts_at <= new.approved_at) then
		raise exception 'the approved flight must start after approval'
			using errcode = 'check_violation', constraint = 'ad_approval_starts_ahead';
	end if;
	return new;
end $$;

create trigger ad_approval_starts_ahead before insert on ad_approval
	for each row execute function ad_approval_starts_ahead();

create function ad_approved_has_approval() returns trigger
language plpgsql as $$
declare
	ad_key uuid;
	ad_status text;
	has_approval boolean;
begin
	if tg_table_name = 'ad' then
		ad_key := new.id;
	else
		ad_key := new.ad_id;
	end if;
	select status into ad_status from ad where id = ad_key;
	select exists (select from ad_approval where ad_id = ad_key) into has_approval;
	if (ad_status = 'draft' and has_approval) or
		(ad_status not in ('draft', 'discarded') and not has_approval) then
		raise exception 'the ad status and approval must agree'
			using errcode = 'check_violation', constraint = 'ad_approved_has_approval';
	end if;
	return null;
end $$;

create constraint trigger ad_approved_has_approval after insert or update of status on ad
	deferrable initially deferred for each row execute function ad_approved_has_approval();
create constraint trigger ad_approved_has_approval after insert on ad_approval
	deferrable initially deferred for each row execute function ad_approved_has_approval();

create function ad_month_commitment(first_day date) returns numeric
language sql stable as $$
	with bounds as (
		select (first_day + interval '1 month')::date as next_month
	)
	select coalesce((
		select sum(v.lifetime_cap_cents)
		from ad a join ad_approval p on p.ad_id = a.id
		join ad_version v on (v.ad_id, v.version) = (p.ad_id, p.version)
		where a.status in ('approved', 'launching', 'live', 'paused')
			and v.starts_at < bounds.next_month::timestamp at time zone 'America/Chicago'
			and v.ends_at > first_day::timestamp at time zone 'America/Chicago'
	), 0) + coalesce((
		select sum(latest.spend_cents)
		from (
			select distinct on (r.ad_id, r.day) r.spend_cents
			from ad_spend_reading r join ad a on a.id = r.ad_id
			where a.status in ('stopped', 'ended', 'failed')
				and r.day >= first_day and r.day < bounds.next_month
			order by r.ad_id, r.day, r.read_at desc
		) latest
	), 0)
	from bounds;
$$;

create function ad_approval_within_ceiling() returns trigger
language plpgsql security definer as $$
declare
	flight record;
	flight_month date;
	ceiling bigint;
	ceilings bigint[] := '{}';
	months date[] := '{}';
	missing text[] := '{}';
	exceeded text[] := '{}';
begin
	select starts_at at time zone 'America/Chicago' as starts_at,
		ends_at at time zone 'America/Chicago' as ends_at
	into strict flight from ad_version where (ad_id, version) = (new.ad_id, new.version);

	for flight_month in
		select m::date
		from generate_series(date_trunc('month', flight.starts_at),
			date_trunc('month', flight.ends_at), interval '1 month') m
		where m < flight.ends_at
		order by m
	loop
		-- Lock in calendar order. Only the trigger owner can take these row locks.
		select ceiling_cents into ceiling from ad_spend_ceiling where month = flight_month for update;
		if not found then
			missing := array_append(missing, to_char(flight_month, 'YYYY-MM'));
		end if;
		months := array_append(months, flight_month);
		ceilings := array_append(ceilings, ceiling);
	end loop;
	if cardinality(missing) > 0 then
		raise exception 'the flight needs a ceiling for every month'
			using errcode = 'check_violation', constraint = 'ad_approval_needs_ceiling',
				detail = to_json(missing)::text;
	end if;

	for i in 1..cardinality(months) loop
		if ad_month_commitment(months[i]) > ceilings[i] then
			exceeded := array_append(exceeded, to_char(months[i], 'YYYY-MM'));
		end if;
	end loop;
	if cardinality(exceeded) > 0 then
		raise exception 'the flight would exceed the monthly ceiling'
			using errcode = 'check_violation', constraint = 'ad_approval_within_ceiling',
				detail = to_json(exceeded)::text;
	end if;
	return null;
end $$;

create constraint trigger ad_approval_within_ceiling after insert on ad_approval
	deferrable initially deferred for each row execute function ad_approval_within_ceiling();

do $$ begin
	execute format('alter function ad_approval_within_ceiling() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function ad_status_moves(), ad_never_changes(), ad_version_while_draft(),
	ad_approval_latest_version(), ad_approval_starts_ahead(), ad_approved_has_approval(),
	ad_approval_within_ceiling(), ad_month_commitment(date) from public;

grant execute on function ad_month_commitment(date) to engine, engine_reader;
grant select on ad, ad_version, ad_approval, ad_handoff, ad_control, ad_spend_reading, ad_spend_ceiling to engine, engine_reader;
grant insert on ad, ad_version, ad_approval, ad_handoff, ad_control, ad_spend_reading to engine;
grant update (status, reason, launch_claimed_at, launch_claimed_until, final_at) on ad to engine;
grant update (outcome, settled_at) on ad_control to engine;

commit;
