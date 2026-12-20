-- Let background Doc draft cold outreach follow-ups fresh from practice facts and Touch 1 (#3812).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table lead_outreach_send add column if not exists personalized_at timestamptz;
alter table lead_outreach_send drop constraint if exists lead_outreach_send_personalized;
alter table lead_outreach_send add constraint lead_outreach_send_personalized check (
	personalized_at is null or (step_order > 1 and isfinite(personalized_at)
		and (sent_at is null or personalized_at <= sent_at))
) not valid;
grant update (scheduled_for, status, sent_at, sent_item_id, sent_message_id, failure_reason,
	subject, body, body_sha256, personalized_at) on lead_outreach_send to engine;

alter table doc_event drop constraint if exists doc_event_kind_check,
	add constraint doc_event_kind_check check (kind in (
		'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
		'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
		'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added',
		'outreach_followup_draft'
	)) not valid;
alter table doc_preference_signal drop constraint if exists doc_preference_signal_job_kind_check,
	add constraint doc_preference_signal_job_kind_check check (job_kind in (
		'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
		'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
		'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added',
		'outreach_followup_draft'
	)) not valid;
commit;

alter table next.lead_outreach_send validate constraint lead_outreach_send_personalized;
alter table next.doc_event validate constraint doc_event_kind_check;
alter table next.doc_preference_signal validate constraint doc_preference_signal_job_kind_check;
