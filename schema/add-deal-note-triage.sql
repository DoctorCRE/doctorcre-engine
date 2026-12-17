-- Doc triages a partner's quick note on a deal (#3643). Run as the owner: psql -X -v ON_ERROR_STOP=1 -f schema/add-deal-note-triage.sql
begin;
set local search_path = next, pg_temp;

alter table doc_event drop constraint if exists doc_event_kind_check,
	add constraint doc_event_kind_check check (kind in (
		'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
		'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
		'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added'
	)) not valid;
alter table doc_event validate constraint doc_event_kind_check;
alter table doc_preference_signal drop constraint if exists doc_preference_signal_job_kind_check,
	add constraint doc_preference_signal_job_kind_check check (job_kind in (
	'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
	'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
	'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added'
)) not valid;
alter table doc_preference_signal validate constraint doc_preference_signal_job_kind_check;

commit;
