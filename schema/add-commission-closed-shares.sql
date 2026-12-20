-- Freeze commission split rates at deal close (#3769) and backfill existing closed deals.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

alter table commission add column if not exists closed_closing_share numeric(6, 5) check (closed_closing_share between 0.5 and 1);
alter table commission add column if not exists closed_agent_share numeric(6, 5) check (closed_agent_share > 0 and closed_agent_share <= 1);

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
		coalesce(
			m.closing_share,
			case when closed.deal_id is not null then m.closed_closing_share else ladder.closing_share end
		) as closing_share,
		case when b.brokerage_party_id is null then 1
			else coalesce(
				m.agent_share,
				case when closed.deal_id is not null then m.closed_agent_share else b.agent_share end
			)
		end as agent_share,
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

-- Serialize frozen-rate writes before locking any commission row so concurrent closes and
-- gross corrections cannot deadlock or freeze against a stale prior-volume snapshot.
create or replace function lock_commission_closed_shares() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	perform pg_advisory_xact_lock(hashtextextended('commission_closed_shares', 0));
	return null;
end $$;
revoke execute on function lock_commission_closed_shares() from public;

-- Freeze ladder rates when a deal closes (or when its commission row is created while closed),
-- clear them when it reopens, and recompute later closed deals' brokerage share when an earlier
-- closed deal's recorded gross is entered, corrected or removed.
create or replace function sync_commission_closed_shares() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	target uuid := case when tg_op = 'DELETE' then old.deal_id else new.deal_id end;
	closed_owner uuid;
	closed_number bigint;
	current_closing numeric(6, 5);
	current_agent numeric(6, 5);
	prior_vol numeric;
begin
	if tg_table_name = 'commission' then
		select owner_user_id, number into closed_owner, closed_number
		from commission_closed_deal where deal_id = target;
		if closed_owner is null then
			return null;
		end if;
		if tg_op = 'INSERT' then
			select coalesce(sum(gross), 0) into prior_vol
			from commission_closed_deal
			where owner_user_id = closed_owner and number < closed_number;
			update commission m
			set closed_closing_share = coalesce(m.closed_closing_share, frozen.closing_share),
				closed_agent_share = coalesce(m.closed_agent_share, frozen.agent_share)
			from (
				select
					(select closing_share from commission_tier
					 where user_id = closed_owner and from_deal <= closed_number
					 order by from_deal desc limit 1) as closing_share,
					(select agent_share from brokerage_split_tier
					 where user_id = closed_owner and from_volume <= prior_vol
					 order by from_volume desc limit 1) as agent_share
			) frozen
			where m.deal_id = target
				and (m.closed_closing_share is distinct from coalesce(m.closed_closing_share, frozen.closing_share)
					or m.closed_agent_share is distinct from coalesce(m.closed_agent_share, frozen.agent_share));
		end if;
		if (tg_op = 'INSERT' and new.gross is not null)
			or (tg_op = 'UPDATE' and old.gross is distinct from new.gross)
			or (tg_op = 'DELETE' and old.gross is not null) then
			with closed as (
				select deal_id, owner_user_id, number,
					coalesce(sum(gross) over (partition by owner_user_id order by number
						rows between unbounded preceding and 1 preceding), 0) as prior_volume
				from commission_closed_deal
				where owner_user_id = closed_owner
			),
			recomputed as (
				select c.deal_id, b.agent_share
				from closed c
				left join lateral (
					select agent_share from brokerage_split_tier
					where user_id = c.owner_user_id and from_volume <= c.prior_volume
					order by from_volume desc limit 1
				) b on true
				where c.number > closed_number
			)
			update commission m
			set closed_agent_share = r.agent_share
			from recomputed r
			where m.deal_id = r.deal_id
				and m.closed_agent_share is distinct from r.agent_share;
		end if;
		return null;
	end if;

	select closed_closing_share, closed_agent_share into current_closing, current_agent
	from commission where deal_id = target;
	if not found then
		return null;
	end if;
	select owner_user_id, number into closed_owner, closed_number
	from commission_closed_deal where deal_id = target;
	if closed_owner is null then
		if current_closing is null and current_agent is null then
			return null;
		end if;
		perform pg_advisory_xact_lock(hashtextextended('commission_closed_shares', 0));
		update commission
		set closed_closing_share = null, closed_agent_share = null
		where deal_id = target
			and (closed_closing_share is not null or closed_agent_share is not null);
		return null;
	end if;
	if current_closing is not null then
		return null;
	end if;
	perform pg_advisory_xact_lock(hashtextextended('commission_closed_shares', 0));
	-- Re-read closed position after taking the lock so a concurrent gross update is visible.
	select owner_user_id, number into closed_owner, closed_number
	from commission_closed_deal where deal_id = target;
	if closed_owner is null then
		return null;
	end if;
	select coalesce(sum(gross), 0) into prior_vol
	from commission_closed_deal
	where owner_user_id = closed_owner and number < closed_number;
	update commission m
	set closed_closing_share = coalesce(m.closed_closing_share, frozen.closing_share),
		closed_agent_share = coalesce(m.closed_agent_share, frozen.agent_share)
	from (
		select
			(select closing_share from commission_tier
			 where user_id = closed_owner and from_deal <= closed_number
			 order by from_deal desc limit 1) as closing_share,
			(select agent_share from brokerage_split_tier
			 where user_id = closed_owner and from_volume <= prior_vol
			 order by from_volume desc limit 1) as agent_share
	) frozen
	where m.deal_id = target
		and (m.closed_closing_share is distinct from coalesce(m.closed_closing_share, frozen.closing_share)
			or m.closed_agent_share is distinct from coalesce(m.closed_agent_share, frozen.agent_share));
	return null;
end $$;
revoke execute on function sync_commission_closed_shares() from public;

create or replace function commission_closed_shares_when_closed() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	target uuid := case when tg_op = 'DELETE' then old.deal_id else new.deal_id end;
begin
	if exists (
		select from commission m
		where m.deal_id = target
			and (m.closed_closing_share is not null or m.closed_agent_share is not null)
			and not exists (select from commission_closed_deal c where c.deal_id = m.deal_id)
	) then
		raise exception 'frozen commission shares belong only to a closed deal'
			using errcode = 'check_violation', constraint = 'commission_closed_shares_when_closed';
	end if;
	return null;
end $$;
revoke execute on function commission_closed_shares_when_closed() from public;

create or replace trigger commission_closed_shares_lock before insert or update or delete on commission
	for each statement execute function lock_commission_closed_shares();
create or replace trigger commission_closed_shares_sync after insert or update of gross or delete on commission
	for each row execute function sync_commission_closed_shares();
create or replace trigger commission_closed_shares_sync after insert or update or delete on deal_phase_change
	for each row execute function sync_commission_closed_shares();
create or replace trigger commission_closed_shares_sync after insert or update or delete on imported_deal_board
	for each row execute function sync_commission_closed_shares();
drop trigger if exists commission_closed_shares_when_closed on commission;
create constraint trigger commission_closed_shares_when_closed after insert or update of closed_closing_share, closed_agent_share on commission
	for each row execute function commission_closed_shares_when_closed();
drop trigger if exists commission_closed_shares_when_closed on deal_phase_change;
create constraint trigger commission_closed_shares_when_closed after insert or update or delete on deal_phase_change
	for each row execute function commission_closed_shares_when_closed();
drop trigger if exists commission_closed_shares_when_closed on imported_deal_board;
create constraint trigger commission_closed_shares_when_closed after insert or update or delete on imported_deal_board
	for each row execute function commission_closed_shares_when_closed();

-- One-time idempotent backfill for existing closed deals that already have a commission row.
select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);

with closed as (
	select deal_id, owner_user_id, number,
		coalesce(sum(gross) over (partition by owner_user_id order by number
			rows between unbounded preceding and 1 preceding), 0) as prior_volume
	from commission_closed_deal
),
frozen as (
	select c.deal_id, ladder.closing_share, b.agent_share
	from closed c
	join commission m on m.deal_id = c.deal_id
	left join lateral (
		select closing_share from commission_tier
		where user_id = c.owner_user_id and from_deal <= c.number
		order by from_deal desc limit 1
	) ladder on true
	left join lateral (
		select agent_share from brokerage_split_tier
		where user_id = c.owner_user_id and from_volume <= c.prior_volume
		order by from_volume desc limit 1
	) b on true
	where (m.closed_closing_share is null and ladder.closing_share is not null)
		or (m.closed_agent_share is null and b.agent_share is not null)
)
update commission m
set closed_closing_share = coalesce(m.closed_closing_share, f.closing_share),
	closed_agent_share = coalesce(m.closed_agent_share, f.agent_share)
from frozen f
where m.deal_id = f.deal_id;

commit;

/*
-- Read-only preflight (run BEFORE applying this file; record row_count and split_md5):
set local search_path = next, pg_catalog;
select
	count(*) as split_rows,
	count(distinct deal_id) as deals_with_split,
	md5(coalesce(string_agg(
		concat_ws('|', deal_id, party_id, kind, coalesce(share::text, ''), coalesce(amount::text, '')),
		E'\n' order by deal_id, kind, party_id
	), '')) as split_md5
from commission_split;

select
	count(*) as closed_deals_with_commission,
	count(*) filter (where m.gross is not null) as closed_deals_with_gross
from commission_closed_deal c
join commission m on m.deal_id = c.deal_id;

-- Read-only readback (run AFTER applying this file):
-- 1. split_rows, deals_with_split, and split_md5 MUST match preflight identically:
set local search_path = next, pg_catalog;
select
	count(*) as split_rows,
	count(distinct deal_id) as deals_with_split,
	md5(coalesce(string_agg(
		concat_ws('|', deal_id, party_id, kind, coalesce(share::text, ''), coalesce(amount::text, '')),
		E'\n' order by deal_id, kind, party_id
	), '')) as split_md5
from commission_split;

-- 2. Invariant and backfill completeness checks (every count MUST be 0):
with closed as (
	select deal_id, owner_user_id, number,
		coalesce(sum(gross) over (partition by owner_user_id order by number
			rows between unbounded preceding and 1 preceding), 0) as prior_volume
	from commission_closed_deal
)
select
	(select count(*) from commission m
	 where (m.closed_closing_share is not null or m.closed_agent_share is not null)
	   and not exists (select from commission_closed_deal c where c.deal_id = m.deal_id)) as open_with_frozen,
	(select count(*) from closed c
	 join commission m on m.deal_id = c.deal_id
	 left join lateral (
		select closing_share from commission_tier
		where user_id = c.owner_user_id and from_deal <= c.number
		order by from_deal desc limit 1
	 ) ladder on true
	 left join lateral (
		select agent_share from brokerage_split_tier
		where user_id = c.owner_user_id and from_volume <= c.prior_volume
		order by from_volume desc limit 1
	 ) b on true
	 where m.closed_closing_share is distinct from ladder.closing_share
	    or m.closed_agent_share is distinct from b.agent_share) as closed_mismatch;
*/
