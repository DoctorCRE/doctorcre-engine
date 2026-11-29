begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = 'publisher';
set local engine.user_id = '';
set local engine.for_user_id = '';

do $$
begin
	if exists (select from ontology_release where key = 'open-deals-2') then
		return;
	end if;

	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
		select kind, key, 2, label, definition, 'Match the Local Deals open count on Home (#1608).', date '2026-11-29'
		from ontology_revision where kind = 'metric' and key = 'open_deals' and version = 1;
	insert into ontology_metric (key, version, read_key, grain_key, scope_inputs, time_inputs,
		date_basis, unit, empty_result, scope_definitions)
		select key, 2, read_key, grain_key, scope_inputs, time_inputs,
			'Central business day. The Home parked count uses the Monday review week that contains that day.',
			unit, empty_result, jsonb_set(scope_definitions, '{home}', to_jsonb(
				'Counts local deals in the seven open phase columns for both partners, even when a column is collapsed. Active local deals without a board column remain in Monday review. Parked deals that arrived before the end of the current Central Monday review week have a separate count.'::text))
		from ontology_metric where key = 'open_deals' and version = 1;
	insert into ontology_source (kind, key, version, source_kind, reference)
		select kind, key, 2, source_kind, reference from ontology_source
		where kind = 'metric' and key = 'open_deals' and version = 1;
	insert into ontology_source (kind, key, version, source_kind, reference)
		values ('metric', 'open_deals', 2, 'decision', 'https://github.com/DoctorCRE/doctorcre-engine/issues/1608');
	update ontology_revision set status = 'proposed'
		where kind = 'metric' and key = 'open_deals' and version = 2;
	insert into ontology_release (key, effective_on) values ('open-deals-2', date '2026-11-29');
end $$;

commit;
