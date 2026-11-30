begin;
set local lock_timeout = '1s';

alter table doctorcre_auth.session add column if not exists last_seen_at timestamptz;
grant update (last_seen_at) on doctorcre_auth.session to engine_partner_auth;

commit;
