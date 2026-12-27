begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

grant select (owner_user_id) on deal to portal_projection_owner;
grant select (id, slug, is_account_partner) on app_user to portal_projection_owner;

grant create on schema next to portal_projection_owner;
do $$
declare
	migrator name := current_user;
	previous_role text := current_setting('role');
	can_set_owner boolean := pg_has_role(current_user, 'portal_projection_owner', 'SET');
begin
	if not can_set_owner then
		execute format('grant portal_projection_owner to %I with set true, inherit false', migrator);
	end if;
	set local role portal_projection_owner;

	create or replace view portal_deals with (security_barrier = true) as
	select e.deal_id, d.name,
		case u.slug when 'joe' then 'Joe' when 'dell' then 'Dell' end as partner_first_name
	from portal_enrollment e join deal d on d.id = e.deal_id
	left join app_user u on u.id = d.owner_user_id and u.is_account_partner
	where e.revoked_at is null and e.party_id = portal_session_party();

	perform set_config('role', previous_role, true);
	if not can_set_owner then
		execute format('revoke set option for portal_projection_owner from %I', migrator);
	end if;
end $$;
revoke create on schema next from portal_projection_owner;

commit;
