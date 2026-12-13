begin;
set local lock_timeout = '1s';
set local search_path = next;

create or replace function knowledge_shared_evidence_missing(wanted_item uuid, wanted_version integer) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select knowledge_partner() is not null
		and exists (select from knowledge_item item where item.id = wanted_item and item.private_to_user_id is null)
		and (
			not exists (select from knowledge_source source
				where (source.item_id, source.version) = (wanted_item, wanted_version))
			or exists (select from knowledge_source source
				where (source.item_id, source.version) = (wanted_item, wanted_version) and exists (
					select from app_user u where u.is_account_partner and not knowledge_source_accessible_to(
						u.id, source.activity_id, source.document_id, source.deal_id)))
		);
$$;

revoke execute on function knowledge_shared_evidence_missing(uuid, integer) from public;

create or replace function require_shared_knowledge_evidence() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if knowledge_shared_evidence_missing(new.item_id, new.version) then
		raise exception 'Shared knowledge needs evidence both partners can open'
			using errcode = 'check_violation', constraint = 'knowledge_shared_evidence';
	end if;
	return new;
end $$;

revoke execute on function require_shared_knowledge_evidence() from public;

create or replace trigger require_shared_knowledge_evidence before update on knowledge_revision
	for each row when (new.status = 'approved' and old.status <> 'approved')
	execute function require_shared_knowledge_evidence();

commit;
