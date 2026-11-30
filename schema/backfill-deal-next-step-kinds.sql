-- Run with psql as the next schema owner after add-deal-next-step-kinds.sql.
\set ON_ERROR_STOP on
begin;
set local search_path = next, pg_temp;
set local engine.copy_step_kind_backfill = 'on';
\ir copy-deal-next-steps.sql
commit;
