-- Territory Radar: read Triumph Gulf Coast grant proposals instead of meeting documents. Run after seed-territory-radar-wave2.sql.
-- The source is set to the same values each time, so this can run again.
begin;
set local search_path = next;

update territory_radar_source
set name = 'Triumph Gulf Coast grant proposals',
	url = 'https://www.myfloridatriumph.com/proposals/current-proposals/',
	params = '{"link_pattern":"(?:/proposal-details/\\d+/?)"}'::jsonb
where id = 'html-triumph-gulf-coast';

commit;
