-- Territory Radar Wave 2: seven open sources verified live on 2026-12-09. Run after add-territory-radar.sql.
-- A source already present is kept, so this can run again.
begin;
set local search_path = next;

insert into territory_radar_source
	(id, name, jurisdiction, adapter, url, params, corridors, signal_tier, default_confidence, access, enabled)
values
	('rss-ballinger', 'Ballinger Publishing', 'Ballinger Publishing', 'rss', 'https://www.ballingerpublishing.com/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa'], 4, 'reported', 'open', true),
	('html-pensacola-dib', 'Pensacola Downtown Improvement Board news', 'Pensacola Downtown Improvement Board', 'html-index', 'https://downtownpensacola.com/news', '{"link_pattern":"(?:/news/(?!p\\d+$)[^/?#]+)"}', array['pensacola'], 4, 'reported', 'open', true),
	('html-triumph-gulf-coast', 'Triumph Gulf Coast public meetings', 'Triumph Gulf Coast', 'html-index', 'https://www.myfloridatriumph.com/meetings/', '{"link_pattern":"(?:/meeting-documents/\\d+/?|\\.pdf(?:[?#]|$))"}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 2, 'official', 'open', true),
	('gnews-baptist-health', 'ebaptisthealthcare.org via Google News', 'Baptist Health Care', 'rss', 'https://news.google.com/rss/search?q=site:ebaptisthealthcare.org+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa'], 5, 'reported', 'open', true),
	('gnews-infirmary-health', 'infirmaryhealth.org via Google News', 'Infirmary Health', 'rss', 'https://news.google.com/rss/search?q=site:infirmaryhealth.org+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore', 'south-baldwin'], 5, 'reported', 'open', true),
	('gnews-usa-health', 'usahealthsystem.com via Google News', 'USA Health', 'rss', 'https://news.google.com/rss/search?q=site:usahealthsystem.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore'], 5, 'reported', 'open', true),
	('gnews-ascension-sacred-heart', 'ascension.org Pensacola via Google News', 'Ascension Sacred Heart', 'rss', 'https://news.google.com/rss/search?q=site:ascension.org+Pensacola+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 5, 'reported', 'open', true)
on conflict (id) do nothing;

update territory_radar_source
set open_alternative = 'gnews-baptist-health, gnews-infirmary-health, gnews-usa-health, gnews-ascension-sacred-heart'
where id = 'gated-health-system-news';

commit;
