-- Deploy the engine that supports both Home count revisions before publishing revision 2.
-- Run after exact-version approval with engine.user_id set to the approving partner.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = '';
set local engine.for_user_id = '';

do $$
declare
	prior_release text;
begin
	if not exists (select from app_user where id = nullif(current_setting('engine.user_id', true), '')::uuid
		and is_account_partner) then
		raise check_violation using message = 'Supply the partner who approved this exact revision';
	end if;
	if exists (select from ontology_release where key = 'open-deals-2' and published_at is not null) then
		return;
	end if;
	select key into strict prior_release from ontology_release where active for update;
	if not exists (select from ontology_release_revision
		where release_key = prior_release and kind = 'metric' and key = 'open_deals' and version = 1) then
		raise check_violation using message = 'Open deals revision 1 must be active to publish revision 2';
	end if;

	update ontology_revision set status = 'approved'
		where kind = 'metric' and key = 'open_deals' and version = 2
			and status = 'proposed' and reason = 'Match the Local Deals open count on Home (#1608).';
	if not found then
		raise check_violation using message = 'Supply the proposed open deals revision 2 for #1608';
	end if;
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'open-deals-2', kind, key, version from ontology_release_revision
		where release_key = prior_release and (kind, key) <> ('metric', 'open_deals');
	insert into ontology_release_revision (release_key, kind, key, version)
		values ('open-deals-2', 'metric', 'open_deals', 2);
	update ontology_release set active = false where key = prior_release;
	update ontology_release set effective_on = (now() at time zone 'America/Chicago')::date, active = true
		where key = 'open-deals-2';
end $$;

commit;
