begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table metric_sync (
	source text not null check (source in ('meta_insights', 'linkedin_chrome')),
	run_on date not null,
	started_at timestamptz not null,
	finished_at timestamptz not null check (finished_at >= started_at),
	outcome text not null check (outcome in ('ok', 'partial', 'failed', 'needs_sign_in')),
	posts_read integer not null check (posts_read >= 0),
	error text check (error ~ '\S'),
	constraint metric_sync_failed_has_error check (outcome <> 'failed' or error is not null),
	primary key (source, run_on)
);

grant select, insert on metric_sync to engine;
grant select on metric_sync to engine_reader;
commit;
