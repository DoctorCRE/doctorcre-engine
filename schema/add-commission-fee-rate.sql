begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

alter table commission add column if not exists fee_rate numeric(6, 5) check (fee_rate > 0 and fee_rate <= 1);
grant update (fee_rate) on commission to engine;

commit;
