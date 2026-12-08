begin;
set local search_path = next;

create table territory_radar_run (
	id uuid primary key default gen_random_uuid(),
	run_key uuid not null unique,
	collector_version text not null,
	started_at timestamptz not null,
	finished_at timestamptz not null,
	received_at timestamptz not null default now(),
	request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
	items_received integer not null check (items_received between 0 and 2000)
);

create index territory_radar_run_finished on territory_radar_run (finished_at desc, id desc);

create table territory_radar_source (
	id text primary key,
	name text not null,
	jurisdiction text,
	adapter text check (adapter in ('civicclerk', 'nwfwmd-json', 'arcgis-rest', 'rss', 'html-index', 'shpda-http')),
	url text check (url ~ '^https?://'),
	params jsonb not null default '{}' check (jsonb_typeof(params) = 'object'),
	corridors text[] not null default '{}' check (
		corridors <@ array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay',
			'eastern-shore', 'south-baldwin', 'mobile', 'tallahassee', 'dothan']
	),
	signal_tier smallint check (signal_tier between 1 and 5),
	default_confidence text check (default_confidence in ('official', 'reported', 'rumor')),
	access text not null check (access in ('open', 'gated')),
	enabled boolean not null,
	open_alternative text,
	last_run_id uuid references territory_radar_run (id),
	last_status text check (last_status in ('ok', 'failed', 'skipped')),
	last_ok_at timestamptz,
	last_error_kind text check (last_error_kind in ('blocked', 'timeout', 'shape_changed', 'truncated', 'http_error')),
	items_last_run integer check (items_last_run >= 0),
	constraint territory_radar_source_gated_stays_off check (access <> 'gated' or not enabled),
	constraint territory_radar_source_open_config check (
		access <> 'open' or (adapter is not null and url is not null and jurisdiction is not null
			and cardinality(corridors) > 0 and signal_tier is not null and default_confidence is not null)
	),
	constraint territory_radar_source_gated_alternative check (access <> 'gated' or open_alternative is not null)
);

create table territory_radar_item (
	id uuid primary key default gen_random_uuid(),
	fingerprint text not null unique check (fingerprint ~ '^[0-9a-f]{64}$'),
	story_key text not null check (story_key ~ '^[0-9a-f]{64}$'),
	source_id text not null references territory_radar_source (id),
	first_run_id uuid not null references territory_radar_run (id),
	last_run_id uuid not null references territory_radar_run (id),
	external_id text not null,
	corridor text not null check (corridor in ('pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay',
		'eastern-shore', 'south-baldwin', 'mobile', 'tallahassee', 'dothan')),
	market_id uuid references market (id),
	jurisdiction text not null,
	category text not null check (category in ('medical', 'mixed_use', 'restaurant', 'retail', 'hospitality',
		'multifamily', 'industrial', 'office', 'infrastructure', 'land_sale', 'other')),
	stage text not null check (stage in ('rumored', 'announced', 'pre_application', 'filed', 'hearing_scheduled',
		'approved', 'permitted', 'under_construction', 'land_sold', 'withdrawn')),
	previous_stage text check (previous_stage in ('rumored', 'announced', 'pre_application', 'filed', 'hearing_scheduled',
		'approved', 'permitted', 'under_construction', 'land_sold', 'withdrawn')),
	stage_changed_at timestamptz,
	signal_tier smallint not null check (signal_tier between 1 and 5),
	confidence text not null check (confidence in ('official', 'reported', 'rumor')),
	relevance smallint not null check (relevance between 0 and 100),
	title text not null check (char_length(title) between 1 and 200),
	summary text not null check (char_length(summary) <= 1000),
	location_text text check (char_length(location_text) <= 200),
	source_url text not null check (source_url ~ '^https?://'),
	source_name text not null,
	published_at timestamptz,
	detected_at timestamptz not null,
	updated_at timestamptz not null,
	constraint territory_radar_item_stage_change_whole check ((previous_stage is null) = (stage_changed_at is null))
);

create index territory_radar_item_detected on territory_radar_item (detected_at desc, id desc);
create index territory_radar_item_changed on territory_radar_item (stage_changed_at) where stage_changed_at is not null;
create index territory_radar_item_story on territory_radar_item (story_key);
create index territory_radar_item_title_trgm on territory_radar_item using gin (title public.gin_trgm_ops);

create table territory_radar_snapshot (
	id uuid primary key default gen_random_uuid(),
	week_of date not null unique check (extract(isodow from week_of) = 1),
	composed_at timestamptz not null,
	latest_run_id uuid references territory_radar_run (id),
	payload jsonb not null check (jsonb_typeof(payload) = 'object'),
	item_count integer not null check (item_count >= 0)
);

create table territory_radar_delivery (
	snapshot_id uuid not null references territory_radar_snapshot (id),
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	status text not null check (status in ('sending', 'sent', 'failed')),
	attempts smallint not null check (attempts between 1 and 3),
	claimed_at timestamptz not null,
	sent_at timestamptz,
	failure_kind text,
	primary key (snapshot_id, user_id),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint territory_radar_delivery_sent_evidence check ((status = 'sent') = (sent_at is not null)),
	constraint territory_radar_delivery_failure_evidence check ((status = 'failed') = (failure_kind is not null))
);

create table territory_radar_partner_state (
	item_id uuid not null references territory_radar_item (id) on delete cascade,
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	state text not null check (state in ('watching', 'pinned', 'dismissed')),
	updated_at timestamptz not null,
	primary key (item_id, user_id),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);

create index territory_radar_partner_state_user on territory_radar_partner_state (user_id, state, item_id);

insert into job (slug, label) values
	('territory_radar', 'Territory Radar collector'),
	('territory_radar_mail', 'Territory Radar Monday email');

grant select on territory_radar_run, territory_radar_source, territory_radar_item,
	territory_radar_snapshot, territory_radar_delivery, territory_radar_partner_state to engine, engine_reader;
grant insert on territory_radar_run, territory_radar_item, territory_radar_snapshot,
	territory_radar_delivery, territory_radar_partner_state to engine;
grant update (last_run_id, last_status, last_ok_at, last_error_kind, items_last_run)
	on territory_radar_source to engine;
grant update (story_key, last_run_id, corridor, market_id, jurisdiction, category, stage,
	previous_stage, stage_changed_at, signal_tier, confidence, relevance, title, summary,
	location_text, source_url, source_name, published_at, updated_at) on territory_radar_item to engine;
grant update (status, attempts, claimed_at, sent_at, failure_kind) on territory_radar_delivery to engine;
grant update (state, updated_at) on territory_radar_partner_state to engine;
grant delete on territory_radar_partner_state to engine;

insert into territory_radar_source
	(id, name, jurisdiction, adapter, url, params, corridors, signal_tier, default_confidence, access, enabled)
values
	('civicclerk-pensacolafl', 'City of Pensacola meetings', 'City of Pensacola', 'civicclerk', 'https://pensacolafl.api.civicclerk.com/v1/Events', '{"tenant":"pensacolafl","category_ids":[26,27,28,31,32,35,36,37,38,50,51,56,60,64]}', array['pensacola'], 1, 'official', 'open', true),
	('civicclerk-escambiacofl', 'Escambia County meetings', 'Escambia County', 'civicclerk', 'https://escambiacofl.api.civicclerk.com/v1/Events', '{"tenant":"escambiacofl","category_ids":[26,32,36,39,41]}', array['pensacola'], 1, 'official', 'open', true),
	('civicclerk-santarosacofl', 'Santa Rosa County meetings', 'Santa Rosa County', 'civicclerk', 'https://santarosacofl.api.civicclerk.com/v1/Events', '{"tenant":"santarosacofl","category_ids":[26,27,28]}', array['santa-rosa'], 1, 'official', 'open', true),
	('civicclerk-miltonfl', 'City of Milton meetings', 'City of Milton', 'civicclerk', 'https://miltonfl.api.civicclerk.com/v1/Events', '{"tenant":"miltonfl","category_ids":[24,27,28,30,32]}', array['santa-rosa'], 1, 'official', 'open', true),
	('civicclerk-crestviewfl', 'City of Crestview meetings', 'City of Crestview', 'civicclerk', 'https://crestviewfl.api.civicclerk.com/v1/Events', '{"tenant":"crestviewfl","category_ids":[24,27,28]}', array['okaloosa'], 1, 'official', 'open', true),
	('civicclerk-destinfl', 'City of Destin meetings', 'City of Destin', 'civicclerk', 'https://destinfl.api.civicclerk.com/v1/Events', '{"tenant":"destinfl","category_ids":[27,29,34,36,43]}', array['okaloosa'], 1, 'official', 'open', true),
	('civicclerk-daphneal', 'City of Daphne meetings', 'City of Daphne', 'civicclerk', 'https://daphneal.api.civicclerk.com/v1/Events', '{"tenant":"daphneal","category_ids":[26,32,33]}', array['eastern-shore'], 1, 'official', 'open', true),
	('civicclerk-fairhopeal', 'City of Fairhope meetings', 'City of Fairhope', 'civicclerk', 'https://fairhopeal.api.civicclerk.com/v1/Events', '{"tenant":"fairhopeal","category_ids":[26,27,28]}', array['eastern-shore'], 1, 'official', 'open', true),
	('civicclerk-orangebeachal', 'City of Orange Beach meetings', 'City of Orange Beach', 'civicclerk', 'https://orangebeachal.api.civicclerk.com/v1/Events', '{"tenant":"orangebeachal","category_ids":[26,27,30]}', array['south-baldwin'], 1, 'official', 'open', true),
	('civicclerk-mobileal', 'City of Mobile meetings', 'City of Mobile', 'civicclerk', 'https://mobileal.api.civicclerk.com/v1/Events', '{"tenant":"mobileal","category_ids":[26]}', array['mobile'], 1, 'official', 'open', true),
	('civicclerk-tallahasseefl', 'Tallahassee-Leon County meetings', 'Tallahassee-Leon County', 'civicclerk', 'https://tallahasseefl.api.civicclerk.com/v1/Events', '{"tenant":"tallahasseefl","category_ids":[28,29,30,33,34]}', array['tallahassee'], 1, 'official', 'open', true),
	('nwfwmd-notices-of-receipt', 'NWFWMD Notices of Receipt', 'Northwest Florida Water Management District', 'nwfwmd-json', 'https://permitting.sjrwmd.com/restapi-nw/api/custom/search/NWRcptNoticesList/', '{}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 2, 'official', 'open', true),
	('fdep-erp-nwd', 'FDEP Environmental Resource Permits, NW District', 'Florida Department of Environmental Protection', 'arcgis-rest', 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1/query', '{"layer_url":"https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1/query","where":"DISTRICT = ''NWD'' AND RECEIVED_DATE >= CURRENT_TIMESTAMP - INTERVAL ''14'' DAY","out_fields":["OBJECTID","APPLICATION_ID","PERMIT_ID","PROJECT_NAME","PERMIT_TYPE","PERMIT_STATUS","STREET_ADDRESS","CITY","ZIP5","RECEIVED_DATE","DOCUMENTS"],"page_size":500,"cap_records":2000}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 2, 'official', 'open', true),
	('shpda-con-announcements', 'Alabama SHPDA CON announcements and CONRB meetings', 'Alabama State Health Planning and Development Agency', 'shpda-http', 'http://shpda.alabama.gov/Announcements/certificateofneed/conannouncements.aspx', '{}', array['eastern-shore', 'south-baldwin', 'mobile', 'dothan'], 2, 'official', 'open', true),
	('floridagio-cadastral', 'Florida Statewide Cadastral', 'Florida', 'arcgis-rest', 'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query', '{"layer_url":"https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query","where":"CO_NO IN (13, 27, 47, 56, 67, 76) AND DOR_UC IN (''0010'', ''0050'', ''0051'', ''0052'', ''0053'', ''0054'', ''0055'', ''0056'', ''0057'', ''0058'', ''0059'', ''0060'', ''0061'', ''0062'', ''0063'', ''0064'', ''0065'', ''0066'', ''0067'', ''0068'', ''0069'') AND SALE_YR1 = EXTRACT(YEAR FROM CURRENT_DATE)","out_fields":["OBJECTID","CO_NO","PARCEL_ID","DOR_UC","SALE_YR1","SALE_MO1","SALE_PRC1","PHY_ADDR1","PHY_CITY","PHY_ZIPCD","LND_SQFOOT"],"page_size":200,"cap_records":1000}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 3, 'official', 'open', true),
	('rss-ricksblog', 'Rick''s Blog', 'Rick''s Blog', 'rss', 'https://ricksblog.biz/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa'], 4, 'reported', 'open', true),
	('rss-inweekly', 'Inweekly', 'Inweekly', 'rss', 'https://inweekly.net/feed/', '{"strip_publisher":false}', array['pensacola'], 4, 'reported', 'open', true),
	('rss-getthecoast', 'Get The Coast', 'Get The Coast', 'rss', 'https://getthecoast.com/feed/', '{"strip_publisher":false}', array['santa-rosa', 'okaloosa', 'south-walton'], 4, 'reported', 'open', true),
	('rss-northescambia', 'NorthEscambia.com', 'NorthEscambia.com', 'rss', 'https://www.northescambia.com/feed', '{"strip_publisher":false}', array['pensacola'], 4, 'reported', 'open', true),
	('rss-850business', '850 Business Magazine', '850 Business Magazine', 'rss', 'https://www.850businessmagazine.com/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 4, 'reported', 'open', true),
	('rss-wkrg', 'WKRG', 'WKRG', 'rss', 'https://www.wkrg.com/feed/', '{"strip_publisher":false}', array['mobile', 'eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('rss-fox10', 'FOX10', 'FOX10', 'rss', 'https://www.fox10tv.com/arc/outboundfeeds/rss/?outputType=xml', '{"strip_publisher":false}', array['mobile', 'eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('rss-alcom-business', 'AL.com business', 'AL.com business', 'rss', 'https://www.al.com/arc/outboundfeeds/rss/category/business/', '{"strip_publisher":false}', array['mobile', 'eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('rss-tallahasseereports', 'Tallahassee Reports', 'Tallahassee Reports', 'rss', 'https://www.tallahasseereports.com/feed/', '{"strip_publisher":false}', array['tallahassee'], 4, 'reported', 'open', true),
	('rss-mobilechamber', 'Mobile Chamber', 'Mobile Chamber', 'rss', 'https://www.mobilechamber.com/feed/', '{"strip_publisher":false}', array['mobile'], 4, 'reported', 'open', true),
	('rss-naipensacola', 'NAI Pensacola', 'NAI Pensacola', 'rss', 'https://naipensacola.com/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa', 'okaloosa'], 5, 'reported', 'open', true),
	('gnews-pnj', 'pnj.com via Google News', 'pnj.com', 'rss', 'https://news.google.com/rss/search?q=site:pnj.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa'], 4, 'reported', 'open', true),
	('gnews-nwfdailynews', 'nwfdailynews.com via Google News', 'nwfdailynews.com', 'rss', 'https://news.google.com/rss/search?q=site:nwfdailynews.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['okaloosa', 'south-walton'], 4, 'reported', 'open', true),
	('gnews-newsherald', 'newsherald.com via Google News', 'newsherald.com', 'rss', 'https://news.google.com/rss/search?q=site:newsherald.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['bay'], 4, 'reported', 'open', true),
	('gnews-destinlog', 'thedestinlog.com via Google News', 'thedestinlog.com', 'rss', 'https://news.google.com/rss/search?q=site:thedestinlog.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['okaloosa', 'south-walton'], 4, 'reported', 'open', true),
	('gnews-tallahassee', 'tallahassee.com via Google News', 'tallahassee.com', 'rss', 'https://news.google.com/rss/search?q=site:tallahassee.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['tallahassee'], 4, 'reported', 'open', true),
	('gnews-dothaneagle', 'dothaneagle.com via Google News', 'dothaneagle.com', 'rss', 'https://news.google.com/rss/search?q=site:dothaneagle.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['dothan'], 4, 'reported', 'open', true),
	('gnews-midbaynews', 'midbaynews.com via Google News', 'midbaynews.com', 'rss', 'https://news.google.com/rss/search?q=site:midbaynews.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['okaloosa'], 4, 'reported', 'open', true),
	('gnews-businessalabama', 'businessalabama.com via Google News', 'businessalabama.com', 'rss', 'https://news.google.com/rss/search?q=site:businessalabama.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore', 'south-baldwin', 'dothan'], 4, 'reported', 'open', true),
	('gnews-lagniappe', 'lagniappemobile.com via Google News', 'lagniappemobile.com', 'rss', 'https://news.google.com/rss/search?q=site:lagniappemobile.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore'], 4, 'reported', 'open', true),
	('gnews-gulfcoastmedia', 'gulfcoastmedia.com via Google News', 'gulfcoastmedia.com', 'rss', 'https://news.google.com/rss/search?q=site:gulfcoastmedia.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('gnews-floridatrend', 'floridatrend.com via Google News', 'floridatrend.com', 'rss', 'https://news.google.com/rss/search?q=site:floridatrend.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 4, 'reported', 'open', true),
	('gnews-850business', '850businessmagazine.com via Google News', '850businessmagazine.com', 'rss', 'https://news.google.com/rss/search?q=site:850businessmagazine.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 4, 'reported', 'open', true),
	('html-okaloosa-iqm2', 'Okaloosa County board calendar', 'Okaloosa County board calendar', 'html-index', 'https://okaloosacountyfl.iqm2.com/Citizens/Calendar.aspx', '{"link_pattern":"(?:Detail_Meeting|FileOpen|MeetingView|\\.pdf(?:[?#]|$))"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-fwb-iqm2', 'City of Fort Walton Beach meetings', 'City of Fort Walton Beach meetings', 'html-index', 'https://fortwaltonbeachcityfl.iqm2.com/Citizens/Calendar.aspx', '{"link_pattern":"(?:Detail_Meeting|FileOpen|MeetingView|\\.pdf(?:[?#]|$))"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-niceville-agendas', 'City of Niceville Agenda Center (incl. TRC, Planning Commission)', 'City of Niceville Agenda Center (incl. TRC, Planning Commission)', 'html-index', 'https://www.cityofniceville.org/agendacenter', '{"link_pattern":"(?:/agendacenter/(?:viewfile|data|agendas)|/documentcenter/view/)"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-okaloosa-growth', 'Okaloosa Growth Management news and development orders', 'Okaloosa Growth Management news and development orders', 'html-index', 'https://myokaloosa.gov/gm/news', '{"link_pattern":"(?:development[-_/ ]orders?|/gm/news/|\\.pdf(?:[?#]|$))"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-walton-civicweb', 'Walton County meetings (Design Review Board, planning workshops)', 'Walton County meetings (Design Review Board, planning workshops)', 'html-index', 'https://walton.civicweb.net/Portal/MeetingTypeList.aspx', '{"link_pattern":"(?:Meeting(?:TypeList|Information|Schedule)|\\.pdf(?:[?#]|$))"}', array['south-walton'], 1, 'official', 'open', true),
	('html-gulfshores-agendas', 'City of Gulf Shores Agenda Center', 'City of Gulf Shores Agenda Center', 'html-index', 'https://www.gulfshoresal.gov/AgendaCenter', '{"link_pattern":"(?:/agendacenter/(?:viewfile|data|agendas)|/documentcenter/view/)"}', array['south-baldwin'], 1, 'official', 'open', true),
	('html-foley-agendas', 'City of Foley boards and council agendas', 'City of Foley boards and council agendas', 'html-index', 'https://cityoffoley.org/city-boards/agenda-and-minutes/', '{"link_pattern":"(?:agenda[^/]*\\.pdf|/city-boards/[^/]+/(?:agenda|meeting))"}', array['south-baldwin'], 1, 'official', 'open', true),
	('html-baldwin-planning', 'Baldwin County Planning Commission and BOA agendas', 'Baldwin County Planning Commission and BOA agendas', 'html-index', 'https://www.baldwincountyal.gov/services/planning-zoning/meeting-agenda', '{"link_pattern":"(?:agenda|\\.pdf(?:[?#]|$))"}', array['eastern-shore', 'south-baldwin'], 1, 'official', 'open', true),
	('html-dothan-agendas', 'City of Dothan Agenda Center', 'City of Dothan Agenda Center', 'html-index', 'https://dothan.org/AgendaCenter', '{"link_pattern":"(?:/agendacenter/(?:viewfile|data|agendas)|/documentcenter/view/)"}', array['dothan'], 1, 'official', 'open', true),
	('html-fdot-d3', 'FDOT District 3 project notices', 'FDOT District 3 project notices', 'html-index', 'https://www.nwflroads.com/', '{"link_pattern":"(?:project(?:s|[-_ ]details?)|\\.pdf(?:[?#]|$))"}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 2, 'official', 'open', true),
	('html-floridawest', 'FloridaWest EDC', 'FloridaWest EDC', 'html-index', 'https://www.floridawest.org/', '{"link_pattern":"(?:/news/|/press-releases?/|/blog/)"}', array['pensacola'], 4, 'reported', 'open', true),
	('html-santarosa-edo', 'Santa Rosa EDO', 'Santa Rosa EDO', 'html-index', 'https://www.santarosaedo.com/', '{"link_pattern":"(?:/news/|/press-releases?/|/blog/)"}', array['santa-rosa'], 4, 'reported', 'open', true),
	('html-oneokaloosa', 'One Okaloosa EDC', 'One Okaloosa EDC', 'html-index', 'https://www.oneokaloosa.org/news', '{"link_pattern":"(?:/news/|/press-releases?/|/blog/)"}', array['okaloosa'], 4, 'reported', 'open', true),
	('html-bay-edc', 'Bay EDC', 'Bay EDC', 'html-index', 'https://www.bayedc.org/', '{"link_pattern":"(?:/news/|/press-releases?/|/blog/)"}', array['bay'], 4, 'reported', 'open', true),
	('html-baldwin-eda', 'Baldwin EDA', 'Baldwin EDA', 'html-index', 'https://www.baldwineda.com/', '{"link_pattern":"(?:/news/|/press-releases?/|/blog/)"}', array['eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('html-stirling-news', 'Stirling Properties news', 'Stirling Properties news', 'html-index', 'https://www.stirlingprop.com/news', '{"link_pattern":"(?:/news/|/press-releases?/|/blog/)"}', array['pensacola'], 5, 'reported', 'open', true);

insert into territory_radar_source (id, name, open_alternative, access, enabled) values
	('gated-gannett-articles', 'gannett articles', 'Google News site: feeds above', 'gated', false),
	('gated-waltonsun-news', 'waltonsun news', 'rss-getthecoast, gnews-destinlog', 'gated', false),
	('gated-reddit', 'reddit', 'None automated', 'gated', false),
	('gated-sunbiz-search', 'sunbiz search', 'Sunbiz quarterly bulk files (not in Wave 1, see questions)', 'gated', false),
	('gated-okaloosa-walton-bay-appraisers', 'okaloosa walton bay appraisers', 'floridagio-cadastral', 'gated', false),
	('gated-pcb-agendas', 'pcb agendas', 'None found: open gap for Panama City Beach', 'gated', false),
	('gated-leon-county-drc', 'leon county drc', 'civicclerk-tallahasseefl (joint Planning Commission)', 'gated', false),
	('gated-legistar-pensacola', 'legistar pensacola', 'civicclerk-pensacolafl (current meetings); Legistar is the 2017–Oct 2023 archive only', 'gated', false),
	('gated-mid-bay-business-feeds', 'mid bay business feeds', 'gnews-midbaynews, gnews-businessalabama', 'gated', false),
	('gated-health-system-news', 'health system news', 'Google News site: searches (not in Wave 1)', 'gated', false),
	('gated-permit-portals', 'permit portals', 'Agendas and state filings above', 'gated', false),
	('gated-oev-growdothan', 'oev growdothan', 'gnews-tallahassee, gnews-dothaneagle', 'gated', false);

commit;
