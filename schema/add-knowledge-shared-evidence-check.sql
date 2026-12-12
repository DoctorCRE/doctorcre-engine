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
grant execute on function knowledge_shared_evidence_missing(uuid, integer) to engine;

commit;
