-- Part of DoctorCRE/doctorcre-app#1774. Apply after approval of this file's SHA-256.
begin;
set local search_path = next, pg_temp;
select set_config('engine.job', 'agent', true), set_config('engine.user_id', '', true);

with regions as (
	select
		array['Pensacola', 'Pace', 'Milton', 'Gulf Breeze', 'Navarre', 'Crestview',
			'Fort Walton Beach', 'Niceville', 'Destin', 'Miramar Beach', 'Freeport',
			'30A / Santa Rosa Beach', 'Panama City Beach', 'Panama City', 'Tallahassee'] as panhandle,
		array['Mobile', 'Eastern Shore', 'Orange Beach / Gulf Shores', 'Dothan'] as south_alabama
),
matches as (
	select match.*
	from regions r
	cross join lateral (values
		(array['Alabama', 'Alabama (statewide; incl. Mobile/Baldwin/Dothan)', 'AL  - lives in GA'], array['01'], null),
		(array['Florida', 'FL', 'Florida (based Tampa)', 'Foridda'], array['12'], null),
		(array['AL FL'], array['01', '12'], null),
		(array['AL GA FL'], array['01', '12', '13'], null),
		(array['GA/AL'], array['01', '13'], null),
		(array['TN AL'], array['01', '47'], null),
		(array['Alabama and FL Panhandle', 'Alabama/FL Panhandle',
			'All of Alabama + a few MS counties + FL Panhandle'], array['01'], r.panhandle),
		(array['FL Panhandle (Pensacola–Tallahassee) + AL + GA'], array['01', '13'], r.panhandle),
		(array['National', 'nationwide', 'Nationwide', 'National (based California)',
			'Nationwide | located in Pcola', 'Eastern US', 'Southeast', 'SE', 'SE Region', 'Southesast'],
			null, r.south_alabama || r.panhandle),
		(array['FL Panhandle', 'Florida Panhandle', 'Panhandle', 'Panhandle of FL', 'Panhandle of Florida',
			'Auburn/FL panhandle', 'Destin / Panhandle', 'Panhandle / Pensacola', 'Pensacola / Northwest Florida',
			'Pensacola | Panhandle', 'SW FL / Panhandle'], null, r.panhandle),
		(array['South AL', 'Wiregrass Area and South AL', 'Gulf Coast and South AL'], null, r.south_alabama),
		(array['Lower Alabama', 'Lower Alabama / Mobile'], null, array['Mobile', 'Eastern Shore', 'Orange Beach / Gulf Shores']),
		(array['South AL and FL Panhandle', 'South AL/Panhandle FL', 'South Alabama/FL Panhandle',
			'Panhandle / South AL', 'Panhandle/South AL', 'S AL and FL panhandle', 'S AL/FL Panhandle'],
			null, r.south_alabama || r.panhandle),
		(array['Santa Rosa Beach', 'Inlet Beach, FL'], null, array['30A / Santa Rosa Beach']),
		(array['Crestview'], null, array['Crestview']),
		(array['Crestview-FWB'], null, array['Crestview', 'Fort Walton Beach']),
		(array['Destin', 'Destin FL'], null, array['Destin']),
		-- The label names Niceville as the vendor's base.
		(array['Destin to PCB - Niceville based'], null,
			array['Destin', 'Miramar Beach', '30A / Santa Rosa Beach', 'Panama City Beach', 'Niceville']),
		(array['Eastern Shore', 'Fairhope AL'], null, array['Eastern Shore']),
		(array['Eastern Shore | Pcola'], null, array['Eastern Shore', 'Pensacola']),
		(array['FWB'], null, array['Fort Walton Beach']),
		(array['FWB Destin'], null, array['Fort Walton Beach', 'Destin']),
		(array['Freeport'], null, array['Freeport']),
		(array['Ft Walton to Eastern Shore'], null,
			array['Eastern Shore', 'Orange Beach / Gulf Shores', 'Pensacola', 'Pace', 'Milton',
				'Gulf Breeze', 'Navarre', 'Crestview', 'Niceville', 'Fort Walton Beach']),
		(array['Gulf Breeze'], null, array['Gulf Breeze']),
		(array['Milton'], null, array['Milton']),
		(array['Miramar Beach'], null, array['Miramar Beach']),
		(array['Mobile', 'Mobile AL', 'Mobile Area', 'Jackson MS / Mobile'], null, array['Mobile']),
		(array['Niceville'], null, array['Niceville']),
		(array['Pace'], null, array['Pace']),
		(array['Panama City'], null, array['Panama City']),
		(array['PCB'], null, array['Panama City Beach']),
		(array['Pcola & PCB'], null, array['Pensacola', 'Panama City Beach']),
		(array['Pensacola'], null, array['Pensacola']),
		(array['Pensacola Navarre'], null, array['Pensacola', 'Navarre']),
		(array['Pensacola | Pace'], null, array['Pensacola', 'Pace']),
		(array['Tallahassee', 'Tallahasssee', 'Tallahassee + South Georgia'], null, array['Tallahassee'])
	) match(labels, states, markets)
)
insert into territory_piece (territory_id, state_fips, market_id)
select t.id, piece.state_fips, piece.market_id
from public.vendor old_vendor
join territory t
	on t.id = md5('old_system:vendor_territory:' || old_vendor.id)::uuid
	and t.name = old_vendor.territory
join matches on t.name = any(matches.labels)
cross join lateral (
	select code::state_fips, null::uuid from unnest(matches.states) as state(code)
	union all
	-- A missing named market violates territory_piece_one_kind and rolls back the file.
	select null::state_fips, (select id from market where market.name = named.name)
	from unnest(matches.markets) as named(name)
) piece(state_fips, market_id)
where exists (
	select from party_territory pt
	join party_role pr on pr.party_id = pt.party_id and pr.role = 'vendor'
	where pt.territory_id = t.id
		and (pt.ended_on is null or pt.ended_on >= (now() at time zone 'America/Chicago')::date)
)
and not exists (select from territory_piece p where p.territory_id = t.id)
on conflict on constraint territory_piece_once do nothing;

commit;
