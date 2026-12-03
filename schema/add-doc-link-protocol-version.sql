begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_link add column protocol_version integer
	constraint doc_link_protocol_version check (protocol_version >= 0);
grant update (protocol_version) on doc_link to engine;

commit;
