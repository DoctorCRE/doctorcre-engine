\set ON_ERROR_STOP on
set search_path = next, pg_temp;
set lock_timeout = '50ms';
set statement_timeout = '250ms';
set idle_in_transaction_session_timeout = '250ms';
set transaction_timeout = '500ms';

create or replace view next_partner.deal_phase_change as
	select m.deal_id, m.happened_at, m.phase, m.reason,
		m.call_activity_id, m.call_move_id, m.call_kind, m.changed_by_user_id, m.changed_by_job,
		m.changed_for_user_id, m.changed_at, m.source_event_id
	from deal_phase_change m;
