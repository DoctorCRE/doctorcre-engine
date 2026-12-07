begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

do $$
begin
	if exists (select from ontology_release where key = 'account-partner-flag-1') then
		return;
	end if;
	perform set_config('engine.job', 'publisher', true);
	perform set_config('engine.user_id', '', true);

	insert into ontology_item (kind, key)
		values ('rule', 'required:next.app_user:is_account_partner');
	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on) values
		('attribute', 'column:next.app_user:is_account_partner', 2, 'Account partner',
			'Whether the user holds account partner access.', 'Account partner flag (#2135).', date '2026-12-07'),
		('rule', 'required:next.app_user:is_account_partner', 1, 'Account partner status required',
			'Each user has an explicit account partner status.', 'Account partner flag (#2135).', date '2026-12-07');
	insert into ontology_source (kind, key, version, source_kind, reference) values
		('attribute', 'column:next.app_user:is_account_partner', 2, 'schema', 'next.app_user:column:is_account_partner'),
		('rule', 'required:next.app_user:is_account_partner', 1, 'schema', 'next.app_user:required:is_account_partner');
	insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
		values ('column:next.app_user:is_account_partner', 2, 'concept', 'app_user', 'next.app_user',
			'is_account_partner', 'boolean', 'A value is required.');
	insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
		values ('required:next.app_user:is_account_partner', 1, 'next.app_user',
			'is_account_partner', '{"column":"is_account_partner"}');

	update ontology_revision set status = 'proposed'
		where (kind, key, version) in (
			('attribute', 'column:next.app_user:is_account_partner', 2),
			('rule', 'required:next.app_user:is_account_partner', 1)
		);
	insert into ontology_release (key, effective_on) values ('account-partner-flag-1', date '2026-12-07');
end $$;

commit;
