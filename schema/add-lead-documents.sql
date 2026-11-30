begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists lead_document (
	document_id uuid primary key references document,
	lead_id uuid not null references party,
	kind text not null references document_kind,
	version integer not null default 1 check (version >= 1),
	supersedes_id uuid unique,
	previous_version integer generated always as (nullif(version - 1, 0)) stored,
	unique (document_id, lead_id, kind, version),
	constraint lead_document_version_has_predecessor check ((version = 1) = (supersedes_id is null)),
	constraint lead_document_previous_version foreign key (supersedes_id, lead_id, kind, previous_version)
		references lead_document (document_id, lead_id, kind, version)
);
create index if not exists lead_document_lead_id_idx on lead_document (lead_id);

create or replace function lead_document_stored() returns trigger
language plpgsql as $$
begin
	perform from party where id = new.lead_id for key share;
	if not exists (select from party_role where party_id = new.lead_id and role = 'lead' for key share)
		or not exists (select from document where id = new.document_id
			and deal_id is null and r2_bucket = 'deal_documents'
			and content_type ~ '\S' and sha256 is not null and bytes is not null for share) then
		raise exception 'a lead document links a lead to a stored file'
			using errcode = 'check_violation', constraint = 'lead_document_stored';
	end if;
	return new;
end $$;
revoke execute on function lead_document_stored() from public;

create or replace trigger lead_document_stored before insert on lead_document
	for each row execute function lead_document_stored();

create or replace function keep_lead_document_scope() returns trigger
language plpgsql as $$
begin
	if exists (select from lead_document where document_id = new.id) then
		raise exception 'a filed lead document keeps its record'
			using errcode = 'check_violation', constraint = 'lead_document_keeps_record';
	end if;
	return new;
end $$;
revoke execute on function keep_lead_document_scope() from public;

create or replace trigger keep_lead_document_scope before update of deal_id on document
	for each row when (old.deal_id is null and new.deal_id is not null)
	execute function keep_lead_document_scope();

-- A deal-less extraction must refer to a filed lead document.
alter table document_extraction
	alter column deal_id drop not null,
	add column if not exists lead_document_id uuid generated always as (
		case when deal_id is null then document_id end
	) stored references lead_document (document_id);

grant select on lead_document to engine, engine_reader;
grant insert (document_id, lead_id, kind, version, supersedes_id) on lead_document to engine;

commit;
