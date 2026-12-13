begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A responder belongs to one request. An additional offer is a separate request.
create table if not exists marketing_inquiry_response (
	inquiry_id uuid not null references marketing_inquiry,
	revision integer not null check (revision > 0),
	responder_id uuid not null references app_user,
	action text not null check (action in ('claim', 'zone', 'email', 'call', 'text', 'reached', 'replied', 'opt_out', 'prepared', 'reviewed', 'delivered')),
	recorded_at timestamptz not null default clock_timestamp(),
	detail text check (detail ~ '\S' and length(detail) <= 300),
	primary key (inquiry_id, revision),
	check ((revision = 1) = (action = 'claim')),
	check ((action in ('zone', 'prepared', 'delivered')) = (detail is not null)),
	check (action <> 'zone' or detail in ('America/New_York', 'America/Chicago')),
	unique (inquiry_id, responder_id, revision),
	first_revision integer generated always as (1) stored,
	foreign key (inquiry_id, responder_id, first_revision)
		references marketing_inquiry_response (inquiry_id, responder_id, revision)
);
create unique index if not exists marketing_inquiry_once on marketing_inquiry_response (inquiry_id, action)
	where action in ('reached', 'replied', 'opt_out', 'prepared', 'reviewed', 'delivered');
grant select on marketing_inquiry_response to engine, engine_reader;
grant insert (inquiry_id, revision, responder_id, action, detail) on marketing_inquiry_response to engine;

commit;
