-- Propose the fixed Doc paths. Publication requires separate exact-version approval (#1889).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = 'publisher';
set local engine.user_id = '';
set local engine.for_user_id = '';

insert into ontology_item (kind, key) values ('concept', 'knowledge_item');
insert into ontology_revision (kind, key, version, label, definition, effective_on)
values ('concept', 'knowledge_item', 1, 'Knowledge item', 'A versioned playbook or guidance item.',
	(now() at time zone 'America/Chicago')::date);
insert into ontology_concept (key, version, visibility) values ('knowledge_item', 1, 'partner');
insert into ontology_storage (key, version, storage_object, storage_kind, identity_columns)
values ('knowledge_item', 1, 'next.knowledge_item', 'table', '{id}');
insert into ontology_source (kind, key, version, source_kind, reference)
values ('concept', 'knowledge_item', 1, 'schema', 'next.knowledge_item');
update ontology_revision set status = 'proposed'
where (kind, key, version) = ('concept', 'knowledge_item', 1);

create temporary table doc_ontology_path (
	key text primary key, label text, definition text, source_key text, target_key text,
	minimum integer, maximum integer, selector jsonb, read_key text, source_object text
) on commit drop;
insert into doc_ontology_path values
	('deal_owner', 'Deal owner', 'The user who owns the deal.', 'deal', 'app_user', 1, 1,
		'{"field":"owner_user_id"}', 'read', 'next.deal'),
	('deal_client', 'Deal client', 'The client recorded in the client role on this deal.', 'deal', 'client', 0, 1,
		'{"role":"client"}', 'read', 'next.deal_party'),
	('deal_listing_agents', 'Listing agents', 'Participants recorded as listing agents on this deal.', 'deal', 'listing_agent', 0, null,
		'{"role":"listing_agent"}', 'read', 'next.deal_party'),
	('deal_open_steps', 'Open next steps', 'The open next steps on this deal.', 'deal', 'next_step', 0, null,
		'{"status":"open"}', 'read', 'next.next_step'),
	('deal_recent_activity', 'Recent deal activity', 'Up to five recent non-mail activities about this deal.', 'deal', 'activity', 0, null,
		'{"exclude_kind":"email","limit":5}', 'read', 'next.activity_about'),
	('client_linked_deals', 'Client deals', 'Deals recorded for the client or for a currently linked client.', 'client', 'deal', 0, null,
		'{"role":"client","links":"current"}', 'read', 'next.party_company'),
	('deal_properties', 'Deal properties', 'Properties directly linked to this deal.', 'deal', 'property', 0, null,
		'{}', 'read', 'next.deal_property'),
	('deal_follow_up_playbook', 'Deal follow-up playbook', 'The approved playbook selected for the deal follow-up.', 'deal', 'knowledge_item', 0, 1,
		'{"topic":"deal_follow_up"}', 'read_playbook', 'next.knowledge_item'),
	('deal_follow_up_guidance', 'Deal follow-up guidance', 'Approved guidance for the recorded traits of this deal.', 'deal', 'knowledge_item', 0, null,
		'{"topic":"deal_follow_up"}', 'read_guidance', 'next.knowledge_item');

insert into ontology_item (kind, key)
select 'relationship', key from doc_ontology_path;
insert into ontology_revision (kind, key, version, label, definition, effective_on)
select 'relationship', key, 1, label, definition, (now() at time zone 'America/Chicago')::date
from doc_ontology_path;
insert into ontology_relationship (key, version, source_key, target_key, direction, minimum, maximum, selector, read_key)
select key, 1, source_key, target_key, 'forward', minimum, maximum, selector, read_key
from doc_ontology_path;
insert into ontology_source (kind, key, version, source_kind, reference)
select 'relationship', key, 1, 'schema', source_object from doc_ontology_path
union all
select 'relationship', key, 1, 'read', read_key from doc_ontology_path;
update ontology_revision r set status = 'proposed'
from doc_ontology_path p where (r.kind, r.key, r.version) = ('relationship', p.key, 1);

commit;
