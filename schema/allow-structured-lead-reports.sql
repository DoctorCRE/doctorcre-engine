begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table lead_email_source drop constraint if exists lead_email_source_prospect_identity,
	add constraint lead_email_source_prospect_identity check ((
		jsonb_typeof(prospect) = 'object'
		and jsonb_typeof(prospect->'name') = 'string' and prospect->>'name' ~ '\S'
		and (
			(jsonb_typeof(prospect->'email') = 'string'
				and pg_input_is_valid(prospect->>'email', pg_typeof(null::email_address)::text))
			or (jsonb_typeof(prospect->'phone') = 'string'
				and pg_input_is_valid(prospect->>'phone', pg_typeof(null::phone_number)::text))
			or (jsonb_typeof(prospect->'street_address') = 'string' and prospect->>'street_address' ~ '\S'
				and jsonb_typeof(prospect->'city') = 'string' and prospect->>'city' ~ '\S')
			or (prospect->>'kind' = 'person' and evidence like '%Lead Report%Contact:%'
				and jsonb_typeof(prospect->'practice') = 'string' and prospect->>'practice' ~ '\S'
				and jsonb_typeof(prospect->'reported_specialty') = 'string' and prospect->>'reported_specialty' ~ '\S')
		)
	) is true) not valid;
alter table lead_email_source validate constraint lead_email_source_prospect_identity;

commit;
