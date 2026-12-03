-- Run after the exact revision approval and paired comparison, as the approving partner (#1889).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = '';
set local engine.for_user_id = '';

do $$
declare
	path_keys constant text[] := array[
		'deal_owner', 'deal_client', 'deal_listing_agents', 'deal_open_steps', 'deal_recent_activity',
		'client_linked_deals', 'deal_properties', 'deal_follow_up_playbook', 'deal_follow_up_guidance'
	];
	prior_release text;
	decided integer;
begin
	if not exists (select from app_user where id = nullif(current_setting('engine.user_id', true), '')::uuid
		and is_account_partner) then
		raise check_violation using message = 'Supply the partner who approved the exact Doc path revisions';
	end if;
	select key into strict prior_release from ontology_release where active for update;
	if exists (
		select from (values
			('deal_owner', 'deal', 'app_user', 1, 1, '{"field":"owner_user_id"}'::jsonb, 'read'),
			('deal_client', 'deal', 'client', 0, 1, '{"role":"client"}', 'read'),
			('deal_listing_agents', 'deal', 'listing_agent', 0, null, '{"role":"listing_agent"}', 'read'),
			('deal_open_steps', 'deal', 'next_step', 0, null, '{"status":"open"}', 'read'),
			('deal_recent_activity', 'deal', 'activity', 0, null, '{"exclude_kind":"email","limit":5}', 'read'),
			('client_linked_deals', 'client', 'deal', 0, null, '{"role":"client","links":"current"}', 'read'),
			('deal_properties', 'deal', 'property', 0, null, '{}', 'read'),
			('deal_follow_up_playbook', 'deal', 'knowledge_item', 0, 1, '{"topic":"deal_follow_up"}', 'read_playbook'),
			('deal_follow_up_guidance', 'deal', 'knowledge_item', 0, null, '{"topic":"deal_follow_up"}', 'read_guidance')
		) expected(key, source_key, target_key, minimum, maximum, selector, read_key)
		left join ontology_relationship r on (r.key, r.version) = (expected.key, 1)
		where (r.source_key, r.target_key, r.minimum, r.maximum, r.selector, r.read_key, r.direction)
			is distinct from (expected.source_key, expected.target_key, expected.minimum, expected.maximum,
				expected.selector, expected.read_key, 'forward'::text)
	) then
		raise check_violation using message = 'The exact Doc path revisions must match the callable readers';
	end if;
	update ontology_revision set status = 'approved'
		where (kind, key, version, status) = ('concept', 'knowledge_item', 1, 'proposed');
	if not found then
		raise check_violation using message = 'Supply the proposed Knowledge item revision 1';
	end if;
	update ontology_revision set status = 'approved'
		where kind = 'relationship' and key = any(path_keys) and version = 1 and status = 'proposed';
	get diagnostics decided = row_count;
	if decided <> cardinality(path_keys) then
		raise check_violation using message = 'Supply every proposed Doc path revision 1';
	end if;
	insert into ontology_release (key, effective_on)
		values ('doc-reasoning-1', (now() at time zone 'America/Chicago')::date);
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-reasoning-1', kind, key, version from ontology_release_revision where release_key = prior_release;
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-reasoning-1', 'relationship', key, 1 from unnest(path_keys) as key;
	insert into ontology_release_revision (release_key, kind, key, version)
		values ('doc-reasoning-1', 'concept', 'knowledge_item', 1);
	update ontology_release set active = false where key = prior_release;
	update ontology_release set active = true where key = 'doc-reasoning-1';
end $$;

commit;
