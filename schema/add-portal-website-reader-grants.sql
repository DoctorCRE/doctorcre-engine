begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

drop policy if exists portal_website_release_reader on portal_release;
create policy portal_website_release_reader on portal_release
	for select to engine_reader using (kind = 'website_revision');
grant select (id, deal_id, kind, released_at, withdrawn_at) on portal_release to engine_reader;

drop policy if exists portal_website_redirect_reader on portal_website_redirect;
create policy portal_website_redirect_reader on portal_website_redirect
	for select to engine_reader using (disabled_at is null);
grant select (id, deal_id, disabled_at) on portal_website_redirect to engine_reader;

commit;
