-- Apply as the migration owner after partner-auth.sql on existing auth stores.
begin;
set local lock_timeout = '1s';

alter table doctorcre_auth.session add column if not exists read_only boolean not null default false;
alter table doctorcre_auth.session drop constraint if exists session_read_only_short;
alter table doctorcre_auth.session add constraint session_read_only_short
	check (not read_only or "expiresAt" <= "createdAt" + interval '30 minutes') not valid;
alter table doctorcre_auth.session validate constraint session_read_only_short;

commit;
