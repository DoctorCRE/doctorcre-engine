\set ON_ERROR_STOP on
set search_path = next, pg_temp;

select format('drop index concurrently %s', indexrelid::regclass)
from pg_index
where not indisvalid and indexrelid in (
	to_regclass('next.candidate_signal_non_radar_unique'),
	to_regclass('next.candidate_signal_practice_radar_unique')
)
\gexec

create unique index concurrently if not exists candidate_signal_non_radar_unique
	on candidate_signal (candidate_id, source_id, signal_kind, signal_date) nulls not distinct
	where signal_kind <> 'practice_location_added';
create unique index concurrently if not exists candidate_signal_practice_radar_unique
	on candidate_signal (candidate_id, (payload ->> 'radar_item_id'))
	where signal_kind = 'practice_location_added' and (payload ->> 'radar_item_id') is not null;

begin;
set local lock_timeout = '1s';

update territory_radar_source set
	url = 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1',
	params = params || '{"layer_url":"https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1","where":"DISTRICT = ''NWD''"}'::jsonb
where id = 'fdep-erp-nwd';

update territory_radar_source set
	url = 'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0',
	params = params || '{"layer_url":"https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0","where":"CO_NO IN (13, 27, 47, 56, 67, 76) AND DOR_UC IN (''010'', ''050'', ''051'', ''052'', ''053'', ''054'', ''055'', ''056'', ''057'', ''058'', ''059'', ''060'', ''061'', ''062'', ''063'', ''064'', ''065'', ''066'', ''067'', ''068'', ''069'') AND SALE_YR1 = EXTRACT(YEAR FROM CURRENT_DATE)"}'::jsonb
where id = 'floridagio-cadastral';

update territory_radar_source set
	url = 'https://www.fdot.gov/contracts/district-offices/d3/lettings',
	params = params || '{"link_pattern":"(?:/d3/lettings?|/projects?(?:/|[-_])|\\.pdf(?:[?#]|$))"}'::jsonb
where id = 'html-fdot-d3';

update territory_radar_source set
	params = params || '{"link_pattern":"(?:/news-item/|/news/|/press-releases?/|/blog/)"}'::jsonb
where id = 'html-oneokaloosa';

update territory_radar_source set
	params = params || '{"link_pattern":"(?:/\\d{4}/\\d{2}/\\d{2}/|/news/|/press-releases?/|/blog/)"}'::jsonb
where id = 'html-stirling-news';

update territory_radar_source set
	url = 'https://www.floridawesteda.com/news-media-center/',
	params = params || '{"link_pattern":"^https?://(?:www\\.)?floridawesteda\\.com/(?:news/|press-releases?/|blog/)?[a-z0-9]+(?:-[a-z0-9]+)+/?(?:[?#]|$)"}'::jsonb
where id = 'html-floridawest';

update territory_radar_source set
	url = 'https://bayeda.com/news/',
	params = params || '{"link_pattern":"^https?://(?:www\\.)?bayeda\\.com/(?:news/|press-releases?/|blog/)?[a-z0-9]+(?:-[a-z0-9]+)+/?(?:[?#]|$)"}'::jsonb
where id = 'html-bay-edc';

update territory_radar_source set
	url = 'https://baldwinalliance.com/news/',
	params = params || '{"link_pattern":"^https?://(?:www\\.)?baldwinalliance\\.com/(?:news/|press-releases?/|blog/)?[a-z0-9]+(?:-[a-z0-9]+)+/?(?:[?#]|$)"}'::jsonb
where id = 'html-baldwin-eda';

insert into lead_radar_source (id, name, adapter, enabled, cadence) values
	('territory-radar', 'Territory Radar', 'territory-radar', false, 'manual')
on conflict (id) do nothing;

do $$
declare
	rec record;
begin
	for rec in
		select c.conname from pg_constraint c
		where c.conrelid = 'next.candidate_signal'::regclass and c.contype = 'u'
			and array(
				select a.attname::text
				from unnest(c.conkey) with ordinality as k(attnum, position)
				join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
				order by k.position
			) = array['candidate_id', 'source_id', 'signal_kind', 'signal_date']
	loop
		execute format('alter table next.candidate_signal drop constraint %I', rec.conname);
	end loop;
end $$;

commit;
