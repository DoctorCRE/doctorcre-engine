begin;
set local search_path = next, pg_temp;
set local engine.job = 'old_system';

create function pg_temp.fixture_id(kind text, n integer) returns uuid
	language sql immutable as $$ select md5(kind || ':' || n)::uuid $$;

insert into party (id, kind, name) values
	(pg_temp.fixture_id('partner', 1), 'person', 'Joe'),
	(pg_temp.fixture_id('partner', 2), 'person', 'Dell');
insert into app_user (id, slug, is_account_partner) values
	(pg_temp.fixture_id('partner', 1), 'joe', true), (pg_temp.fixture_id('partner', 2), 'dell', true);
set local engine.job = '';
select set_config('engine.user_id', pg_temp.fixture_id('partner', 1)::text, true);

insert into how_found values ('referral', 'Referral');
insert into role (slug, label) values
	('client', 'Client'), ('lead', 'Lead'), ('vendor', 'Vendor'), ('client_contact', 'Client contact');
insert into stage (role, slug, label) values ('lead', 'new', 'New');
insert into phase (slug, label)
	select distinct phase, initcap(replace(phase, '_', ' '))
	from workflow_baseline() where 'lease' = any(templates);
insert into deal_kind (slug, label) values ('lease', 'Lease');
insert into knowledge_item (id, kind) values (pg_temp.fixture_id('workflow', 1), 'workflow');
insert into workflow (id, deal_kind, selector)
	values (pg_temp.fixture_id('workflow', 1), 'lease', 'standard');
insert into knowledge_revision (item_id, title)
	values (pg_temp.fixture_id('workflow', 1), 'Example lease workflow');
insert into knowledge_revision_topic (item_id, version, topic)
	values (pg_temp.fixture_id('workflow', 1), 1, 'deal_workflow');
insert into knowledge_source (item_id, version, locator)
	values (pg_temp.fixture_id('workflow', 1), 1, 'Example lease playbook');
insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
	select pg_temp.fixture_id('workflow', 1), 1, todo_key, phase,
		row_number() over (partition by phase order by placement), label, true
	from workflow_baseline() where 'lease' = any(templates);
select from decide_knowledge_revision(pg_temp.fixture_id('workflow', 1), 1, 'draft', 'proposed');
select from decide_knowledge_revision(pg_temp.fixture_id('workflow', 1), 1, 'proposed', 'approved',
	'2026-01-01', '2026-01-01');
insert into party (id, kind, name, how_found)
	select pg_temp.fixture_id('party', n), case when n <= 100 or n > 200 then 'company' else 'person' end,
		'Example party ' || n, 'referral' from generate_series(1, 260) n;
insert into party_role (party_id, role, owner_user_id, stage)
	select pg_temp.fixture_id('party', n),
		case when n <= 100 then 'client' when n <= 200 then 'lead' else 'vendor' end,
		case when n > 100 then pg_temp.fixture_id('partner', 1 + n % 2) end,
		case when n between 101 and 200 then 'new' end
	from generate_series(1, 260) n;
insert into party_email (id, party_id, address, label)
	select pg_temp.fixture_id('email-address', n), pg_temp.fixture_id('party', n),
		'fixture-' || n || '@example.test', 'work'
	from generate_series(101, 200) n;
insert into client (party_id, owner_user_id)
	select pg_temp.fixture_id('party', n), pg_temp.fixture_id('partner', 1 + n % 2)
	from generate_series(1, 100) n;
insert into deal (id, name, kind, owner_user_id, created_at)
	select pg_temp.fixture_id('deal', n), 'Example deal ' || n, 'lease',
		pg_temp.fixture_id('partner', 1 + n % 2), '2026-01-01'::date + n
	from generate_series(1, 100) n;
insert into deal_party (deal_id, party_id, role, created_at)
	select pg_temp.fixture_id('deal', n), pg_temp.fixture_id('party', n), 'client', '2026-01-01'::date + n
	from generate_series(1, 100) n;
insert into deal_party (deal_id, party_id, role, created_at)
	select pg_temp.fixture_id('deal', n), pg_temp.fixture_id('party', 201 + n % 60), 'vendor', '2026-01-01'::date + n
	from generate_series(1, 100) n;
insert into deal_phase_change (deal_id, happened_at, phase)
	select pg_temp.fixture_id('deal', n), '2026-01-01'::date + n, 'negotiation'
	from generate_series(1, 100) n;
insert into next_step (id, deal_id, what, owner_party_id, due_on, created_at, resolution, done_at)
	select pg_temp.fixture_id('step', n), pg_temp.fixture_id('deal', 1 + n % 100),
		'Review example step ' || n, pg_temp.fixture_id('partner', 1 + (n - 1) / 100 % 2), (now() at time zone 'America/Chicago')::date + n % 14,
		'2026-01-01'::date + n % 100, case when n > 200 then 'done' end,
		case when n > 200 then '2026-05-01'::timestamptz end from generate_series(1, 400) n;
insert into home_update (id, user_id, deal_id, what, created_at)
	select pg_temp.fixture_id('update', n), pg_temp.fixture_id('partner', 1 + n % 2),
		pg_temp.fixture_id('deal', 1 + n % 100), 'Example update ' || n,
		'2026-01-01'::timestamptz + n * interval '1 minute' from generate_series(1, 400) n;

insert into activity (id, kind, happened_at, from_party_id, summary)
	select pg_temp.fixture_id('activity', n), case when n <= 900 then 'email' else 'meeting' end,
		'2026-01-01'::timestamptz + n * interval '30 minutes', pg_temp.fixture_id('party', 101 + n % 100),
		'Example activity ' || n from generate_series(1, 1000) n;
insert into activity_about (activity_id, deal_id)
	select pg_temp.fixture_id('activity', n), pg_temp.fixture_id('deal', 1 + n % 100)
	from generate_series(1, 1000) n;
insert into email (activity_id, message_id, conversation_id, sender, subject, body)
	select pg_temp.fixture_id('activity', n), '<fixture-' || n || '@example.test>', 'fixture-' || n % 150,
		'fixture-' || (101 + n % 100) || '@example.test', 'Example subject ' || n,
		'Please review this example lease.' from generate_series(1, 900) n;
insert into email_mailbox (activity_id, user_id)
	select pg_temp.fixture_id('activity', n), pg_temp.fixture_id('partner', 1 + n % 2)
	from generate_series(1, 900) n;
set local engine.job = 'old_system';
set local engine.user_id = '';
insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence, created_at, due_on)
	select pg_temp.fixture_id('proposal', n), 'next_step', pg_temp.fixture_id('activity', n), 'email',
		pg_temp.fixture_id('deal', 1 + n % 100), pg_temp.fixture_id('partner', 1 + n % 2), 'old_system',
		'Review the example lease', 'Please review this example lease.',
		'2026-01-01'::timestamptz + n * interval '30 minutes', (now() at time zone 'America/Chicago')::date + n % 14
	from generate_series(1, 100) n;
set local engine.job = '';
select set_config('engine.user_id', pg_temp.fixture_id('partner', 1)::text, true);
insert into critical_date (id, deal_id, kind, due_on, source)
	select pg_temp.fixture_id('date', n), pg_temp.fixture_id('deal', n), 'loi_expiry', (now() at time zone 'America/Chicago')::date + n % 30,
		'Example source'
	from generate_series(1, 100) n;

update critical_date set status = 'open';

insert into calendar_agenda (user_id, observed_at, snapshot)
	select pg_temp.fixture_id('partner', partner), '2026-01-19T09:00:00Z',
		json_build_object('schema', 'carr-calendar-agenda.v1', 'observed_at', '2026-01-19T09:00:00Z',
			'items', json_agg(json_build_object(
				'start', to_char('2026-01-19 15:00'::timestamp + n * interval '6 hours', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
				'end', to_char('2026-01-19 16:00'::timestamp + n * interval '6 hours', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
				'title', 'Example meeting ' || n,
				'attendees', json_build_array(json_build_object('name', 'Example attendee',
					'email', 'fixture-' || (100 + n) || '@example.test')))
				order by n), 'follow_up_reviews', '[]'::json, 'warnings', '[]'::json)
	from generate_series(1, 2) partner cross join generate_series(1, 20) n group by partner;

insert into property (id, address)
	values (pg_temp.fixture_id('property', 1), '100 Example Way');
insert into tour_plan (id, deal_id, planned_on)
	select pg_temp.fixture_id('tour', n), pg_temp.fixture_id('deal', n),
		'2026-01-19'::date + n from generate_series(1, 10) n;
insert into tour_stop (tour_plan_id, property_id, position)
	select pg_temp.fixture_id('tour', n), pg_temp.fixture_id('property', 1), 1
	from generate_series(1, 10) n;

insert into doc_conversation (id, owner_user_id, created_at)
	select pg_temp.fixture_id('chat', n), pg_temp.fixture_id('partner', 1), '2026-01-01'::date + n
	from generate_series(1, 10) n;
insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, created_at)
	select pg_temp.fixture_id('turn', n), pg_temp.fixture_id('chat', 1 + (n - 1) / 3),
		pg_temp.fixture_id('partner', 1), 1 + (n - 1) % 3, pg_temp.fixture_id('turn', n),
		'fixture-' || n, 'Example question ' || n, 'failed', '2026-01-01'::date + n
	from generate_series(1, 30) n;

insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
	values ('fixture-joe', pg_temp.fixture_id('partner', 1), 'Joe', 'joe@example.test', true, now(), now());
insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
	values ('fixture-account', 'fixture-joe', 'google', 'fixture-google', now(), now());
insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt", "createdAt", "updatedAt", "expiresAt", last_seen_at)
	values ('fixture-session', 'fixture-joe', 'fixture-token', 'https://app.example.test', 'fixture-csrf',
		now(), now(), now(), now() + interval '1 hour', now());

insert into deal_party (deal_id, party_id, role)
	values (pg_temp.fixture_id('deal', 2), pg_temp.fixture_id('party', 101), 'client_contact');
insert into portal_contact (party_id, email_id)
	values (pg_temp.fixture_id('party', 101), pg_temp.fixture_id('email-address', 101));
insert into portal_enrollment (id, deal_id, party_id, deal_party_role, enrolled_by)
	values (pg_temp.fixture_id('enrollment', 1), pg_temp.fixture_id('deal', 2),
		pg_temp.fixture_id('party', 101), 'client_contact', pg_temp.fixture_id('partner', 1));
insert into portal_session (digest, kind, party_id, email_id, expires_at)
	values (encode(sha256(convert_to(repeat('a', 43), 'UTF8')), 'hex'), 'client',
		pg_temp.fixture_id('party', 101), pg_temp.fixture_id('email-address', 101), now() + interval '1 day');
insert into portal_document_request (id, deal_id, party_id, label, requested_by, state)
	values (pg_temp.fixture_id('request', 1), pg_temp.fixture_id('deal', 2), pg_temp.fixture_id('party', 101),
		'Example site plan', pg_temp.fixture_id('partner', 1), 'in_review');
insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256, mime, state, created_at)
	values (pg_temp.fixture_id('upload', 1), pg_temp.fixture_id('request', 1), pg_temp.fixture_id('deal', 2),
		pg_temp.fixture_id('party', 101), pg_temp.fixture_id('attempt', 1),
		'portal-quarantine/' || pg_temp.fixture_id('upload', 1), 10, repeat('a', 64), 'application/pdf', 'in_review', '2026-02-01');
insert into document_kind (slug, label) values ('fixture', 'Example file');
insert into document (id, deal_id, kind, name, bytes, content_type, r2_key, r2_bucket, sha256)
	values (pg_temp.fixture_id('document', 1), pg_temp.fixture_id('deal', 2), 'fixture',
		'Example site plan.pdf', 10, 'application/pdf', 'fixture/site-plan.pdf', 'deal_documents', repeat('a', 64));
insert into portal_release (id, deal_id, kind, subject_id, released_by, released_at)
	select pg_temp.fixture_id('release', n), pg_temp.fixture_id('deal', 2), kind, subject,
		pg_temp.fixture_id('partner', 1), '2026-02-01'
	from (values (1, 'document_version', pg_temp.fixture_id('document', 1)),
		(2, 'critical_date', pg_temp.fixture_id('date', 2)),
		(3, 'next_step', pg_temp.fixture_id('step', 1))) item(n, kind, subject);
commit;
analyze;
