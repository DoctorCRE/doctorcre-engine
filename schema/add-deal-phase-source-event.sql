\set ON_ERROR_STOP on

set search_path = next, pg_temp;
set lock_timeout = '50ms';
set statement_timeout = '250ms';
set idle_in_transaction_session_timeout = '250ms';
set transaction_timeout = '500ms';

-- Keep the existing deal read's phase payload while the history read adopts the source separately.
create or replace function everything_about_deal(wanted uuid) returns jsonb
language sql stable
begin atomic
	select jsonb_build_object(
		'deal', to_jsonb(d),
		'phases', (
			select coalesce(jsonb_agg(to_jsonb(c) - array['deal_id', 'call_activity_id', 'call_kind', 'call_move_id', 'source_event_id']
				order by c.happened_at), '[]')
			from deal_phase_change c
			where c.deal_id = d.id
		),
		'properties', (
			select coalesce(jsonb_agg(to_jsonb(p) order by p.address), '[]')
			from deal_property dp join property p on p.id = dp.property_id
			where dp.deal_id = d.id
		),
		'parties', (
			select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('role', dp.role) order by dp.role, p.name), '[]')
			from deal_party dp join party p on p.id = dp.party_id
			where dp.deal_id = d.id
		),
		'offers', (
			select coalesce(jsonb_agg(to_jsonb(o) - array['deal_id', 'import_source', 'import_id', 'import_record'] || jsonb_build_object('documents', (
				select coalesce(jsonb_agg(to_jsonb(doc) order by doc.name, doc.id), '[]')
				from offer_document od join document doc on doc.id = od.document_id
				where od.offer_id = o.id
			), 'claims', (
				select coalesce(jsonb_agg(to_jsonb(c) - 'offer_id' order by c.claim_type), '[]')
				from offer_claim c
				where c.offer_id = o.id
			)) order by o.round), '[]')
			from offer o
			where o.deal_id = d.id
		),
		'activity', (
			select coalesce(jsonb_agg(activity_entry(a) order by a.happened_at, a.id), '[]')
			from activity_about aa join activity a on a.id = aa.activity_id
			where aa.deal_id = d.id
		),
		'next_steps', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['deal_id', 'party_id', 'property_id', 'call_activity_id',
				'call_kind', 'call_evidence_quote', 'call_contact_party_id', 'home_step_id', 'home_call_follow_up_id']
				order by s.due_on nulls last, s.id), '[]')
			from next_step s
			where s.deal_id = d.id
		),
		'critical_dates', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_id' order by c.due_on, c.id), '[]')
			from critical_date c
			where c.deal_id = d.id and c.status = 'open'
		),
		'critical_date_proposals', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_id' order by c.due_on, c.id), '[]')
			from critical_date c
			where c.deal_id = d.id and c.status = 'proposed'
		),
		'earlier_parties', (
			select coalesce(jsonb_agg(to_jsonb(e) - 'deal_id' || jsonb_build_object('party', to_jsonb(p))
				order by e.ended_at, e.id), '[]')
			from imported_deal_party e join party p on p.id = e.party_id
			where e.deal_id = d.id
		),
		'earlier_owners', (
			select coalesce(jsonb_agg(to_jsonb(o) - 'deal_id' order by o.ended_at, o.id), '[]')
			from imported_deal_owner o
			where o.deal_id = d.id
		),
		'history', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_party_deal_id' order by c.changed_at, c.id), '[]')
			from change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id)
				or c.table_name = 'deal_party' and c.deal_party_deal_id = d.id
		),
		'imported_deal_history', coalesce((select events from deal_imported_history h where h.deal_id = d.id), '[]'),
		'imported_history', (
			select coalesce(jsonb_agg(to_jsonb(c) order by c.changed_at, c.id), '[]')
			from imported_change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id)
		)
	)
	from deal d
	where d.id = wanted;
end;

-- Provenance-only updates preserve stamps, history and the current phase.
do $$
declare
	phase_fields constant text := 'deal_id, happened_at, phase, reason, call_activity_id, call_move_id,
		changed_by_user_id, changed_by_job, changed_for_user_id, changed_at';
begin
	if not exists (select from pg_attribute where attrelid = 'deal_phase_change'::regclass
		and attname = 'source_event_id' and not attisdropped) then
		alter table deal_phase_change add column source_event_id uuid;
	end if;
	if exists (select from pg_trigger where tgrelid = 'deal_phase_change'::regclass
		and tgname = 'stamp_change' and tgattr = ''::int2vector) then
		execute format('create or replace trigger stamp_change before insert or update of %s on deal_phase_change
			for each row execute function stamp_change()', phase_fields);
		execute format('create or replace trigger record_change after insert or update of %s or delete on deal_phase_change
			for each row execute function record_change(''deal_id'', ''happened_at'')', phase_fields);
		execute format('create or replace trigger zz_lock_county_mutation after insert or update of %s or delete on deal_phase_change
			for each row execute function lock_county_mutation()', phase_fields);
	end if;
end $$;

reset transaction_timeout;
set statement_timeout = '15s';

select 'drop index concurrently next.deal_phase_change_source_event'
from pg_index
where indexrelid = to_regclass('next.deal_phase_change_source_event') and not indisvalid
\gexec

create unique index concurrently if not exists deal_phase_change_source_event
	on deal_phase_change (deal_id, source_event_id) where source_event_id is not null;
