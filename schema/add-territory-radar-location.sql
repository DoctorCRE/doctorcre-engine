begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table next.territory_radar_item
  add column if not exists county_fips text,
  add column if not exists zip text,
  add column if not exists parcel_id text,
  drop constraint if exists territory_radar_item_county_fips,
  add constraint territory_radar_item_county_fips check (county_fips ~ '^[0-9]{5}$') not valid,
  drop constraint if exists territory_radar_item_zip,
  add constraint territory_radar_item_zip check (zip ~ '^[0-9]{5}$') not valid,
  drop constraint if exists territory_radar_item_parcel_id,
  add constraint territory_radar_item_parcel_id check (char_length(parcel_id) between 1 and 80 and parcel_id = btrim(parcel_id)) not valid;

grant update (county_fips, zip, parcel_id) on next.territory_radar_item to engine;

commit;

begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table next.territory_radar_item
  validate constraint territory_radar_item_county_fips,
  validate constraint territory_radar_item_zip,
  validate constraint territory_radar_item_parcel_id;

commit;
