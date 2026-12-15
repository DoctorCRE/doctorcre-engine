begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

create table if not exists brokerage_split_tier (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	user_id uuid not null references app_user,
	brokerage_party_id uuid not null references party,
	from_volume numeric(14, 2) check (from_volume >= 0),
	agent_share numeric(6, 5) not null check (agent_share > 0 and agent_share <= 1),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint brokerage_split_tier_changed_by_a_user_or_a_job check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
		and (changed_by_job is not null or changed_for_user_id is null)),
	unique (user_id, from_volume)
);
create unique index if not exists brokerage_split_tier_one_unset on brokerage_split_tier (user_id) where from_volume is null;

create or replace trigger stamp_change before insert or update on brokerage_split_tier
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on brokerage_split_tier
	for each row execute function record_change('id');

create or replace function brokerage_split_holds() returns trigger
language plpgsql as $$
declare
	owner_id uuid := coalesce(new.user_id, old.user_id);
begin
	perform pg_advisory_xact_lock(hashtextextended('brokerage_split_tier ' || owner_id, 0));
	if exists (
		select from (
			select from_volume, brokerage_party_id, agent_share,
				lag(agent_share) over (order by from_volume nulls last) as prior_share
			from brokerage_split_tier where user_id = owner_id
		) tiers
		having count(*) > 0 and (min(from_volume) is distinct from 0
			or count(distinct brokerage_party_id) <> 1 or bool_or(agent_share < prior_share))
	) then
		raise exception 'brokerage tiers start at zero, never decrease and name one company'
			using errcode = 'check_violation', constraint = 'brokerage_split_steps_up';
	end if;
	return null;
end $$;

drop trigger if exists brokerage_split_holds on brokerage_split_tier;
create constraint trigger brokerage_split_holds after insert or update or delete on brokerage_split_tier
	initially deferred for each row execute function brokerage_split_holds();

alter table commission add column if not exists agent_share numeric(6, 5) check (agent_share > 0 and agent_share <= 1);

-- Settings and projected splits must count the same closures, including invoiced imports.
create or replace view commission_closed_deal as
	select d.id as deal_id, d.owner_user_id, coalesce(m.gross, 0) as gross,
	row_number() over (partition by d.owner_user_id
		order by coalesce(imported.closed_on::timestamp at time zone 'America/Chicago', closure.happened_at), d.id) as number
	from deal d
	left join commission m on m.deal_id = d.id
	left join imported_deal_board imported on imported.deal_id = d.id
		and imported.phase = 'invoiced' and imported.outcome = 'won' and imported.closed_on is not null
		and not exists (
			select from deal_phase_change where deal_id = d.id and phase not in ('closed', 'invoiced')
				and happened_at > coalesce(imported.phase_at, '-infinity')
		)
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase <> 'closed'
		order by happened_at desc limit 1
	) last_nonclosed on true
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase = 'closed'
			and (last_nonclosed.happened_at is null or happened_at > last_nonclosed.happened_at)
		order by happened_at limit 1
	) closure on true
	where imported.closed_on is not null or closure.happened_at is not null;

create or replace view commission_split as
with closed as (
	select *, coalesce(sum(gross) over (partition by owner_user_id order by number
		rows between unbounded preceding and 1 preceding), 0) as prior_volume
	from commission_closed_deal
),
volume as (
	select owner_user_id, count(*) as closed_count, sum(gross) as total
	from closed group by owner_user_id
),
rates as (
	select m.deal_id, d.owner_user_id, ladder.partner_user_id, b.brokerage_party_id,
		coalesce(m.closing_share, ladder.closing_share) as closing_share,
		case when b.brokerage_party_id is null then 1 else coalesce(m.agent_share, b.agent_share) end as agent_share,
		coalesce((select sum(share) from commission_share where deal_id = m.deal_id), 0) as outside
	from commission m
	join deal d on d.id = m.deal_id
	left join closed on closed.deal_id = m.deal_id
	left join volume v on v.owner_user_id = d.owner_user_id
	join lateral (
		select partner_user_id, closing_share from commission_tier
		where user_id = d.owner_user_id and from_deal <= coalesce(closed.number, v.closed_count + 1, 1)
		order by from_deal desc limit 1
	) ladder on true
	left join lateral (
		select brokerage_party_id, agent_share from brokerage_split_tier
		where user_id = d.owner_user_id and from_volume <= coalesce(closed.prior_volume, v.total, 0)
		order by from_volume desc limit 1
	) b on true
),
users as (
	select *, case when outside <= closing_share then closing_share - outside end as remainder,
		case when outside <= closing_share then 1 - closing_share end as partner_share
	from rates
),
parts as (
	select s.deal_id, s.party_id, s.kind, s.share, 0 as part, s.id
	from commission_share s join users u on u.deal_id = s.deal_id
	union all
	select deal_id, owner_user_id, 'closing_user', remainder * agent_share, 1, null from users
	union all
	select deal_id, partner_user_id, 'partner', partner_share, 2, null from users
	union all
	select deal_id, brokerage_party_id, 'closing_brokerage', remainder * (1 - agent_share), 3, null
	from users where brokerage_party_id is not null
),
running as (
	select p.*, coalesce(m.gross, m.expected) as basis,
		sum(p.share) over (partition by p.deal_id order by p.part, p.id) as cumulative
	from parts p join commission m using (deal_id)
)
-- Each part gets the cents it adds to the running total.
select deal_id, party_id, kind, share,
	round(basis * cumulative, 2) - round(basis * (cumulative - share), 2) as amount
from running;

grant select, insert, delete on brokerage_split_tier to engine;
grant select on brokerage_split_tier to engine_reader;
grant select on commission_closed_deal to engine, engine_reader;
grant update (from_volume, agent_share, brokerage_party_id) on brokerage_split_tier to engine;
grant update (agent_share) on commission to engine;

commit;
