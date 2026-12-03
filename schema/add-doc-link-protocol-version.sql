begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_link add column if not exists protocol_version integer;
do $$
begin
	if not exists (
		select 1 from pg_constraint
		where conrelid = 'next.doc_link'::regclass
			and conname = 'doc_link_protocol_version'
	) then
		alter table doc_link add constraint doc_link_protocol_version check (protocol_version >= 0);
	end if;
end $$;
grant update (protocol_version) on doc_link to engine;

commit;
