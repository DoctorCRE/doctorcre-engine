-- Keep Central wall-clock planning times as HH:MM, with older times left unknown (#1644).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table tour_plan add column if not exists planned_start_time text check (planned_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
alter table tour_stop add column if not exists planned_start_time text check (planned_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

grant update (planned_start_time) on tour_plan to engine;

commit;
