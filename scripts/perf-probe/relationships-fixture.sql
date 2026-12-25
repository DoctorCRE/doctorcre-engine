begin;
set local search_path = next, pg_temp;
select set_config('engine.user_id', pg_temp.fixture_id('partner', 1)::text, true);

insert into role (slug, label, category_of) values ('attorney', 'Attorney', 'vendor');
insert into market (id, name) values (pg_temp.fixture_id('market', 1), 'Example market');
insert into market_county (market_id, county_fips) values (pg_temp.fixture_id('market', 1), '37119');
insert into territory (id, name) values (pg_temp.fixture_id('territory', 1), 'Example territory');
insert into territory_piece (territory_id, market_id)
	values (pg_temp.fixture_id('territory', 1), pg_temp.fixture_id('market', 1));
update deal set market_id = pg_temp.fixture_id('market', 1)
	where id in (select pg_temp.fixture_id('deal', n) from generate_series(1, 40) n);
insert into deal_phase_change (deal_id, happened_at, phase)
	select pg_temp.fixture_id('deal', n), '2026-05-01', 'legal' from generate_series(1, 40) n;
insert into party_role (party_id, role)
	select pg_temp.fixture_id('party', n), 'attorney' from generate_series(201, 210) n;
update party_role set relationship_level = 1
	where role = 'vendor' and party_id in (select party_id from party_role where role = 'attorney');
insert into party_territory (party_id, territory_id)
	select party_id, pg_temp.fixture_id('territory', 1) from party_role where role = 'attorney';
insert into party_territory_review (party_territory_id, has_office, source)
	select id, true, 'Fixture review' from party_territory;

insert into party (id, kind, name, how_found)
	values (pg_temp.fixture_id('source', 1), 'person', 'Example source', 'referral');
insert into deal_origin (deal_id, client_party_id, kind, source_party_id)
	values (pg_temp.fixture_id('deal', 41), pg_temp.fixture_id('party', 41), 'referred', pg_temp.fixture_id('source', 1));

insert into party_email (party_id, address, label) values
	(pg_temp.fixture_id('partner', 1), 'joe@example.test', 'work'),
	(pg_temp.fixture_id('party', 2), 'fixture-client@example.test', 'work'),
	(pg_temp.fixture_id('party', 201), 'fixture-vendor@example.test', 'work');
update email set sender = 'joe@example.test', body = 'Looping in Example party 201.'
	where activity_id = pg_temp.fixture_id('activity', 1);
insert into email_recipient (activity_id, position, address, kind) values
	(pg_temp.fixture_id('activity', 1), 0, 'fixture-client@example.test', 'to'),
	(pg_temp.fixture_id('activity', 1), 1, 'fixture-vendor@example.test', 'cc');
insert into doc_judgment_job (id, owner_user_id, activity_id, idempotency_key, kind, state, result)
	select pg_temp.fixture_id('claim', 1), pg_temp.fixture_id('partner', 2), a.id,
		pg_temp.fixture_id('claim', 1), 'introduction', 'answered', jsonb_build_object(
			'introduced_on', (a.happened_at at time zone 'America/Chicago')::date,
			'introductions', jsonb_build_array(jsonb_build_object(
				'vendor_id', pg_temp.fixture_id('party', 201), 'introduced_party_id', pg_temp.fixture_id('party', 2),
				'introduced_by_user_id', pg_temp.fixture_id('partner', 1), 'made_by', 'team',
				'deal_id', pg_temp.fixture_id('deal', 2), 'quote', e.body
			))
		)
	from activity a join email e on e.activity_id = a.id where a.id = pg_temp.fixture_id('activity', 1);
commit;
analyze;
