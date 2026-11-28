-- Run only after exact-version approval, with engine.user_id set to the approving partner (#1547).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = '';
set local engine.for_user_id = '';

do $$
declare
	privilege_key constant text := 'table_privilege:next_partner.ontology_connections:engine_reader';
	prior_release text;
begin
	if not exists (select from app_user where id = nullif(current_setting('engine.user_id', true), '')::uuid
		and is_account_partner) then
		raise check_violation using message = 'Supply the partner who approved this exact revision';
	end if;
	select key into strict prior_release from ontology_release where active for update;
	update ontology_revision set status = 'approved'
		where kind = 'rule' and key = privilege_key and version = 1 and status = 'proposed';
	insert into ontology_release (key, effective_on)
		values ('connections-1', (now() at time zone 'America/Chicago')::date);
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'connections-1', kind, key, version from ontology_release_revision where release_key = prior_release;
	insert into ontology_release_revision (release_key, kind, key, version)
		values ('connections-1', 'rule', privilege_key, 1);
	update ontology_release set active = false where key = prior_release;
	update ontology_release set active = true where key = 'connections-1';
end $$;
commit;
