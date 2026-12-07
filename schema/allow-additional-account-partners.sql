begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

lock table app_user in access exclusive mode;

do $$
begin
	if exists (
		select from pg_attribute
		where attrelid = 'app_user'::regclass and attname = 'is_account_partner' and attgenerated = 's'
	) then
		alter table app_user alter column is_account_partner drop expression;
	end if;
end $$;

alter table app_user
	alter column is_account_partner set default false,
	alter column is_account_partner set not null;

commit;
