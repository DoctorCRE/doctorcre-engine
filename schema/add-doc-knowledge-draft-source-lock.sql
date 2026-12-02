begin;
set local lock_timeout = '1s';
set local search_path = next;

create or replace function lock_knowledge_draft_sources(sources jsonb) returns boolean
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	activities uuid[];
	documents uuid[];
	deals uuid[];
	emails uuid[];
	partner_count integer;
	locked_count integer;
begin
	select array_agg(distinct activity_id) filter (where activity_id is not null),
		array_agg(distinct document_id) filter (where document_id is not null),
		array_agg(distinct deal_id) filter (where deal_id is not null)
	into activities, documents, deals
	from jsonb_to_recordset(sources) as source(activity_id uuid, document_id uuid, deal_id uuid);

	if knowledge_partner() is null then
		return false;
	end if;
	if activities is null and documents is null and deals is null then
		return true;
	end if;

	perform from app_user where is_account_partner order by id for share;
	get diagnostics partner_count = row_count;
	if partner_count < 2 then
		return false;
	end if;

	perform from deal where id = any(deals) order by id for key share;
	get diagnostics locked_count = row_count;
	if locked_count <> coalesce(cardinality(deals), 0) then
		return false;
	end if;

	-- Exclusive row locks hold back inserts of foreign-key links that can change access.
	perform from activity where id = any(activities) order by id for update;
	get diagnostics locked_count = row_count;
	if locked_count <> coalesce(cardinality(activities), 0) then
		return false;
	end if;

	perform from document where id = any(documents) order by id for update;
	get diagnostics locked_count = row_count;
	if locked_count <> coalesce(cardinality(documents), 0) then
		return false;
	end if;

	perform from party_document where document_id = any(documents)
		order by party_id, document_id for share;
	emails := coalesce(activities, '{}') || array(
		select email_activity_id from email_document where document_id = any(documents)
		order by email_activity_id, document_id for share
	);
	perform from reply_draft_document where document_id = any(documents)
		order by reply_draft_id, document_id for share;
	perform from reply_draft r where exists (
		select from reply_draft_document d where d.reply_draft_id = r.id and d.document_id = any(documents)
	) order by r.id for share;
	perform from email where activity_id = any(emails) order by activity_id for update;
	perform from email_mailbox where activity_id = any(emails)
		order by activity_id, user_id for share;
	return true;
end;
$$;

revoke execute on function lock_knowledge_draft_sources(jsonb) from public;
grant execute on function lock_knowledge_draft_sources(jsonb) to engine;

commit;
