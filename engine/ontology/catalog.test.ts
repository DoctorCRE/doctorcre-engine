import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
	catalogCoverage,
	readOntologyCatalog,
} from "../../scripts/ontology-catalog.ts";
import { loadNextSection } from "../../scripts/test-database.ts";
import {
	beforeBrokerageSplits,
	beforePartyReferrals,
	copyTest,
	PRE_DIRECT_FILING_SETTLEMENT,
	PRE_PARTY_MAIL_FILING,
	RAW_PHASE_CLIENT_STATUS,
	readSchema,
} from "../test-copy.ts";

const template = process.env.TEST_SNAPSHOT;
assert.ok(template, "Run npm run check");
const { db, setup, cleanup, connectionString } = copyTest({ template });
before(async () => {
	await setup();
	const schema = await readSchema("next.sql");
	await loadNextSection(
		connectionString,
		schema.replace(
			"is_account_partner boolean not null default false",
			"is_account_partner boolean generated always as (slug in ('joe', 'dell')) stored",
		),
	);
	// Rewind the current database to the schema the historical publications describe.
	await beforeBrokerageSplits(db);
	await beforePartyReferrals(db);
	await db.query(`
		drop function next.graduate_client_lead() cascade;
		drop function next.active_lead_on_deal(uuid);
		alter table next.lead_email_source drop constraint lead_email_source_prospect_identity,
			add constraint lead_email_source_prospect_identity check ((
		jsonb_typeof(prospect) = 'object'
		and jsonb_typeof(prospect->'name') = 'string' and prospect->>'name' ~ '\\S'
		and (
			(jsonb_typeof(prospect->'email') = 'string'
				and pg_input_is_valid(prospect->>'email', pg_typeof(null::email_address)::text))
			or (jsonb_typeof(prospect->'phone') = 'string'
				and pg_input_is_valid(prospect->>'phone', pg_typeof(null::phone_number)::text))
			or (jsonb_typeof(prospect->'street_address') = 'string' and prospect->>'street_address' ~ '\\S'
				and jsonb_typeof(prospect->'city') = 'string' and prospect->>'city' ~ '\\S')
		)
	) is true);
		alter table next.activity drop constraint activity_kind_check,
			add constraint activity_kind_check check (kind in ('email', 'call', 'meeting', 'note'));
		alter table next.proposal drop constraint proposal_activity_kind_check,
			add constraint proposal_activity_kind_check check (activity_kind in ('email', 'call', 'meeting') or (activity_kind = 'note' and kind = 'next_step_done')),
			drop constraint proposal_stated_phase,
			add constraint proposal_stated_phase check (case when phase_stated then kind = 'phase_move' and activity_kind in ('call', 'meeting') else phase_on is null end),
			drop constraint proposal_merged_step_decided,
			add constraint proposal_merged_step_decided check (merged_step_id is null or (kind = 'next_step' and status = 'accepted'));
		drop function next.lock_commission_closed_shares(), next.sync_commission_closed_shares(),
			next.commission_closed_shares_when_closed() cascade;
		alter table next.commission drop column fee_rate, drop column closed_closing_share,
			drop column closed_agent_share;
		alter table next.proposal drop column doc_work_id;
		alter table next.reply_draft drop column doc_work_id;
		drop trigger keep_weekly_draft on next.doc_email_draft;
		drop trigger weekly_update_ready on next.doc_work;
		drop table next.weekly_update, next.weekly_call_excerpt, next.weekly_call_part, next.weekly_call_input,
			next.weekly_call_deal_owner, next.weekly_call_deal, next.weekly_call;
		drop function next.weekly_source_set(jsonb), next.keep_weekly_call(), next.keep_weekly_evidence(),
			next.keep_weekly_call_input(), next.keep_weekly_call_part(), next.keep_weekly_call_excerpt(),
			next.check_weekly_excerpt_note(), next.keep_weekly_update(), next.check_weekly_update_work(),
			next.keep_weekly_draft();
		drop function next.doc_brief_work();
		drop function next.undo_doc_handled_deal_contact(uuid), next.row_is_referenced(regclass, jsonb, regclass[]),
			next.doc_handled_deal_contact_state(next.doc_handled_deal_contact),
			next.doc_work_insert_stands(text, jsonb, timestamptz);
		drop table next.doc_handled_deal_contact;
		drop function next.doc_handled_deal_fact_state(next.doc_handled_deal_fact),
			next.write_auto_deal_fact(uuid, text, text), next.undo_doc_handled_deal_fact(uuid);
		drop table next.doc_handled_playbook_step, next.doc_handled_deal_fact;
		drop function next.tick_workflow_step_progress(uuid), next.undo_doc_handled_playbook_step(uuid);
		drop table next.doc_brief, next.doc_event, next.doc_work;
		delete from next.job where slug = 'doc_work';
		drop table next.doc_deal_decision, next.doc_debrief_draft, next.doc_nudge_draft;
		drop function next.check_doc_decision_source(), next.keep_doc_decision_links(),
			next.lock_debrief_ask(uuid), next.doc_note_has_other_ask(uuid, uuid),
			next.doc_nudge_controls(uuid, text, timestamptz, uuid, text, text),
			next.lock_doc_deal_sources(uuid, uuid, uuid[], uuid[]),
			next.doc_release_matches(uuid, integer, text, uuid),
			next.doc_deal_evidence(uuid, uuid, text, text);
		alter table next.critical_date drop constraint critical_date_document_on_deal;
		drop index next.critical_date_document_once;
		drop view next_partner.lease_projection;
		drop table next.document_extraction_projection;
		drop index next.document_extraction_latest_pdf;
		drop table next.doc_memory_note, next.doc_exclusion_rule;
		drop table next.doc_draft_rewrite, next.doc_preference_signal, next.doc_preference_learning;
		drop table next.doc_voice_curator, next.doc_voice_private, next.doc_voice_house;
		drop table next.doc_handled_mail, next.first_time_sender_email;
		drop table next.deal_mail_change, next.home_vendor_focus;
		drop function next.payment_receipt_email_target(next.payment_receipt_email);
		drop table next.payment_receipt_email, next.payment_receipt_mailbox;
		drop table if exists next.territory_radar_delivery, next.territory_radar_item,
			next.territory_radar_partner_state, next.territory_radar_run,
			next.territory_radar_snapshot, next.territory_radar_source;
		drop table next.job_run, next.job_health;
		delete from next.job where slug = 'job_health';
		drop table next.lead_opportunity_review;
		drop function next.check_opportunity_review_source(), next.opportunity_review_source_accessible(uuid);
		drop table if exists next.lead_walkin_log, next.lead_outreach_control,
			next.lead_outreach_draft_edit, next.lead_outreach_send, next.lead_sequence_enrollment,
			next.lead_sequence_step, next.lead_sequence,
			next.candidate_email_check, next.candidate_signal,
			next.lead_radar_run, next.lead_radar_source;
		alter table next.candidate
			drop column if exists play_category,
			drop column if exists vertical,
			drop column if exists action_channel,
			drop column if exists county,
			drop column if exists state,
			drop column if exists city;
		drop function if exists next.candidate_action_channel(jsonb, date),
			next.candidate_play(jsonb, date),
			next.candidate_vertical(jsonb),
			next.candidate_county(jsonb),
			next.candidate_state(jsonb),
			next.candidate_city(jsonb),
			next.candidate_field(jsonb, text[]);
		delete from next.change where changed_by_job in ('lead_radar', 'lead_outreach');
		delete from next.job where slug in ('territory_radar', 'territory_radar_mail', 'lead_radar', 'lead_outreach');
		drop index next.doc_turn_question_trgm, next.doc_turn_answer_text_trgm;
		drop trigger stamp_doc_turn_answer on next.doc_turn;
		drop function next.stamp_doc_turn_answer();
		alter table next.doc_turn drop column answered_at;
		alter table next.doc_conversation drop column archived_at, drop column pinned_at,
			drop column seen_at, drop column title;
		${RAW_PHASE_CLIENT_STATUS};
		${PRE_PARTY_MAIL_FILING}
		${PRE_DIRECT_FILING_SETTLEMENT};
		drop view next.deal_state;
		drop function next.deal_step_evidence(uuid);
		drop table next.call_purpose, next.calendar_occurrence;
		drop policy call_capture_todo_read on next.todo;
		drop table next.call_capture_effect, next.call_capture_recipient, next.call_capture_deal,
			next.call_capture_session;
		drop function next.keep_call_capture_batch_hashes();
		drop table next.doc_grant, next.doc_approval_request;
		drop table next.doc_preference, next.doc_preference_option, next.doc_preference_key;
		drop table next.deal_watch_delivery, next.deal_watch_subscription, next.deal_watch_cursor,
			next.partner_push_event;
		alter table next.doc_turn rename constraint doc_turn_check1 to doc_turn_check;
		create or replace trigger stamp_change before insert or update on next.deal_phase_change
			for each row execute function next.stamp_change();
		create or replace trigger record_change after insert or update or delete on next.deal_phase_change
			for each row execute function next.record_change('deal_id', 'happened_at');
		revoke execute on function next.propose_critical_dates(uuid) from engine;
		create or replace view next.deal_invoiced as
		select deal_id, min(invoiced_on) as invoiced_on
		from (select deal_id, invoiced_on from next.commission_payment where invoiced_on is not null
			union all select deal_id, invoiced_on from next.imported_deal_invoiced) dated
		group by deal_id;
		drop trigger sync_deal_invoice on next.imported_deal_invoiced;
		drop trigger sync_deal_invoice_on_insert on next.commission_payment;
		drop trigger sync_deal_invoice_on_change on next.commission_payment;
		drop trigger sync_deal_invoice_on_delete on next.commission_payment;
		drop table next.deal_invoice;
		drop function next.sync_deal_invoice(), next.check_deal_invoice_payment_day();
		drop function next.marketing_guidance(uuid);
		alter table next.post drop column guidance_hash;
		drop function next.marketing_week(uuid,date), next.marketing_day_7_averages(timestamptz);
		drop function next.post_latest_quality_checks(uuid), next.post_rotation_conflicts(uuid), next.posts_at_day_7(timestamptz);
		drop function next.post_day_7(timestamptz);
		drop table next.marketing_inquiry_response, next.marketing_inquiry_seen, next.marketing_inquiry, next.marketing_attribution,
			next.inquiry_page_view, next.link_click, next.tracked_link, next.inquiry_offer,
			next.ad, next.ad_version, next.ad_approval, next.ad_handoff, next.ad_control,
			next.ad_spend_ceiling, next.ad_spend_reading;
		drop function next.marketing_inquiry_never_changes(), next.marketing_inquiry_new_lead_attributed();
		delete from next.job where slug = 'marketing_inquiry';
		drop table next.post_visual_revision;
		drop trigger post_visual_revision_holds_post on next.post;
		drop function next.post_visual_revision_holds_post();
		alter table next.post drop column paused_at;
		revoke update (scheduled_at) on next.post from engine;
		revoke update (document_id, content_type) on next.post_media from engine;
		drop function next.ad_month_commitment(date);
		drop function next.marketing_attribution_party_found_by_post();
		drop trigger idea_source_approved on next.post;
		drop trigger post_approval_reasons on next.post;
		drop trigger post_checked_before_auto on next.post;
		drop trigger post_checked_before_auto on next.post_media;
		drop trigger post_rotation on next.post;
		drop trigger post_rotation on next.post_media;
		drop trigger post_media_instagram_jpeg on next.post_media;
		drop trigger post_review_approved_by_partner on next.post_review;
		drop trigger if exists post_approved_before_scheduled on next.post_text;
		drop trigger post_final on next.post;
		drop index next.post_review_once;
		create unique index post_review_once on next.post_review (post_id, outcome) where outcome <> 'edited';
		drop table next.idea_scope, next.idea_source, next.rotation_rule, next.post_quality_check;
		drop trigger if exists post_approved_before_scheduled on next.post;
		drop trigger if exists post_flagged_never_scheduled on next.post;
		drop function if exists next.post_flagged_never_scheduled();
		drop trigger post_engine_publishes_from on next.post;
		drop trigger post_blotato_before_engine_publishes_from on next.post;
		drop trigger social_account_one_publisher on next.social_account;
		drop function next.post_blotato_before_engine_publishes_from(), next.social_account_one_publisher();
		alter table next.social_account drop column x_owned_by_partner;
		alter table next.post drop column x_reply_to;
		drop table next.brand_term;
		delete from next.platform_format where (platform, format) = ('facebook', 'photo_set');
		insert into next.platform_format values ('x', 'video');
		alter table next.idea drop column builds_on_idea_id, drop column what_changed, drop column is_exploration;
		alter table next.design_template drop column format, drop column document_id, drop column introduced_on,
			drop column retired_on, drop column is_approved;
		alter table next.post drop column approval_mode, drop column approval_reasons, drop column rotation_override_note,
			drop column external_publisher, drop constraint post_status_check,
			add constraint post_status_check check (status in ('scheduled', 'publishing', 'published', 'failed', 'cancelled'));
		create trigger post_engine_publishes_from before insert or update of status on next.post
			for each row when (new.status in ('scheduled', 'publishing')) execute function next.post_engine_publishes_from();
		create trigger post_final before update on next.post
			for each row when (old.status in ('published', 'failed', 'cancelled') and old.* is distinct from new.*)
			execute function next.post_final();
		alter table next.post_review drop constraint post_review_outcome_check,
			drop constraint post_review_text_version_check, drop constraint post_review_edit_names_its_text,
			drop constraint post_review_post_id_outcome_text_version_key,
			add constraint post_review_outcome_check check (outcome in ('edited', 'cancelled', 'no_response')),
			add constraint post_review_text_version_check check (text_version > 1),
			add constraint post_review_edit_names_its_text check ((outcome = 'edited') = (text_version is not null)),
			add unique (post_id, text_version);
		do $$
		begin
			execute 'drop function ' || (
				select string_agg(oid::regprocedure::text, ', ') from pg_proc
				where pronamespace = 'next'::regnamespace and starts_with(proname, 'portal_')
			) || ' cascade';
			execute 'drop table ' || (
				select string_agg(oid::regclass::text, ', ') from pg_class
				where relnamespace = 'next'::regnamespace and relkind = 'r' and starts_with(relname, 'portal_')
			) || ' cascade';
		end $$;
		drop table next.deal_presentation_crop, next.deal_presentation_revision, next.presentation_approved_brand;
		revoke update (disabled_at, password_hash, changed_at) on next.deal_client_website from engine;
		drop view next.deal_client_website_published_contents;
		drop table next.deal_client_website_photo_approval, next.deal_client_website_property,
			next.deal_client_website_revision;
		drop function next.guard_client_website_member(), next.guard_client_website_revision();
		alter table next.party_email drop constraint party_email_id_party_id_key;
		delete from next.job where slug = 'client_portal';
		drop table next.doc_local_filing;
		alter table next.doc_link drop column protocol_version;
		alter table next.doc_link drop column id, drop column local_folder;
		drop table next.doc_provider_thread, next.doc_ontology_revision;
		alter table next.ontology_release_revision drop constraint ontology_release_revision_exact_member;
		drop trigger keep_doc_working_state on next.doc_turn;
		drop function next.keep_doc_working_state();
		alter table next.doc_turn drop column working_state;
		drop type next.doc_native_provider;
		drop function next.valid_doc_working_state(jsonb), next.valid_doc_observed_sources(jsonb);
		drop function next.lock_knowledge_draft_sources(jsonb);
		drop function next.deal_active_concepts(uuid), next.live_knowledge_revision(uuid, date),
			next.knowledge_source_accessible_to(uuid, uuid, uuid, uuid),
			next.guard_knowledge_supersession() cascade;
		drop table next.knowledge_concept_link, next.company_document_template;
		drop view next_partner.deal_watch_change;
		alter table next.change drop column saved_in;
		do $$ begin
			execute replace(replace(pg_get_functiondef('next.record_change()'::regprocedure),
				', saved_in)', ')'), ', pg_current_xact_id());', ');');
		end $$;
		drop table next.morning_digest_delivery, next.morning_digest_preference;
		drop function next.propose_marketing_lesson(uuid,text,text,text,text[]);
		drop table next.post_handoff;
		drop table next.metric_sync;
		drop trigger resolve_proposal_ask on next.proposal;
		drop trigger require_handoff_ask on next.proposal;
		drop trigger zz_keep_attention_proposal_route on next.proposal;
		drop trigger reconcile_proposal_release on next.proposal;
		drop trigger zz_reconcile_mailbox_proposals on next.email_mailbox;
		drop function next.attention_proposal_routes(), next.can_read_proposal_ask(uuid, boolean) cascade;
		drop function next.attention_proposal_holder(next.proposal),
			next.proposal_partner_can_route(next.proposal, uuid), next.keep_attention_proposal_route(),
			next.require_handoff_ask(), next.resolve_proposal_ask(),
			next.keep_morning_digest_sweep(), next.reserve_attention_sweep(uuid, timestamptz, timestamptz, uuid),
			next.attention_sweep_window(date, time), next.next_attention_sweep(uuid, timestamptz),
			next.reconcile_proposal_release(), next.reconcile_mailbox_proposals(), next.prune_record_visit_snapshots();
		alter table next.proposal drop column ball_user_id, drop column ball_is_account_partner,
			drop column routing_revision;
		alter table next.user_preference drop column sweep_times, drop column sweep_holds_enabled;
		drop function next.valid_sweep_times(time[]);
		drop table next.attention_interrupt_delivery, next.attention_sweep_delivery,
			next.attention_release_assignment, next.record_visit_snapshot;
		drop table next.record_seen_change, next.record_seen, next.deal_field_restore,
			next.activity_document_citation, next.deal_document_comment;
		drop function next.record_seen_monotonic(), next.keep_activity_document_citation(),
			next.keep_deal_document_comment(),
			next.check_deal_document_anchor(uuid, uuid, text, uuid, integer, text);
		drop table next.contract_date_warning, next.contract_date_warning_preference;
		drop function next.valid_warning_offsets(smallint[]);
		drop table next.corporate_vendor_category, next.corporate_vendor;
		drop function next.corporate_vendor_promotion(), next.trimmed_texts(text[]);
		alter table next.role drop constraint role_category;
		drop table next.email_template_part, next.email_template_variant, next.email_template_trigger,
			next.email_template;
		drop table next.claude_proposal;
		drop function next.guard_claude_proposal(), next.lock_claude_proposal_grant(text, text, text),
			next.lock_claude_decision_grant(uuid, uuid, text, text);
		alter table next.next_step drop column completion_outcome;
		drop function next.settle_next_step_by_email(uuid, uuid, text, text, text);
		drop trigger settle_doc_standing_turn on next.doc_turn;
		drop trigger bind_doc_turn_attachments on next.doc_turn;
		drop function next.settle_doc_standing_turn(), next.bind_doc_turn_attachments();
		drop table next.doc_watch;
		drop function next.mail_filing_choice();
		drop table next.doc_standing_occurrence, next.doc_standing_job, next.doc_turn_attachment,
			next.doc_action_preference, next.doc_action_policy;
		alter table next.doc_turn drop column has_question_files;
		drop trigger admit_doc_skill_push on next.home_update;
		drop function next.admit_doc_skill_push();
		drop table next.doc_skill_push_event;
		drop function next.keep_doc_push_sweep_window();
		drop policy home_update_engine on next.home_update;
		alter table next.home_update disable row level security;
		do $$
		declare
			change_view text := pg_get_viewdef('next_partner.change');
		begin
			drop view next_partner.change, next_partner.home_update;
			alter table next.home_update
				drop column lead_id, drop column vendor_id, drop column doc_conversation_id,
				drop column doc_turn_id, drop column doc_child_job_id, drop column event_key,
				drop column lead_role, drop column vendor_role,
				alter column deal_id set not null,
				drop constraint home_update_kind_check,
				add constraint home_update_kind_check check (kind in ('update', 'tour_feedback'));
			create view next_partner.home_update with (security_barrier = true) as
				select visible.* from next.home_update u left join next.next_step s on s.deal_id = u.deal_id
					and 'deal-item:' || s.id = u.checklist_item_ref
				cross join lateral jsonb_populate_record(u, jsonb_build_object('what',
					case when u.checklist_item_ref like 'deal-item:%' and s.id is null
						then 'A deal checklist item is due. Open the deal checklist for details.'
						else u.what end)) visible
				where u.user_id = nullif(current_setting('engine.user_id', true), '')::uuid;
			execute 'create view next_partner.change with (security_barrier = true) as ' || change_view;
		end $$;
		grant select on next_partner.home_update to engine, engine_reader;
		grant select on next_partner.change to engine_reader;
		drop table next.doc_child_job;
		drop index next.doc_turn_child_parent;
		drop table next.doc_email_draft cascade;
		alter table next.document_extraction drop column lead_document_id, alter column deal_id set not null;
		drop table next.lead_document;
		drop trigger keep_lead_document_scope on next.document;
		drop function next.lead_document_stored(), next.keep_lead_document_scope();
		drop function next.vendor_outreach_session(uuid);
		drop table next.doc_skill_session;
		drop function next.read_doc_chat_share(uuid), next.doc_share_visible_turns(jsonb, uuid),
			next.read_doc_chat_share_v2(uuid), next.doc_share_visible_turns_v2(jsonb, uuid);
		drop table next.doc_chat_share;
		drop trigger remember_doc_share_sources on next.doc_turn;
		drop function next.remember_doc_share_sources();
		alter table next.doc_turn drop column continuity_sources_complete, drop column share_sources;
		alter table next.doc_conversation drop column forked_from_turn_id, drop column forked_from_conversation_id;
		drop trigger check_doc_waiting_question on next.doc_turn;
		drop function next.check_doc_waiting_question();
		drop index next.doc_turn_one_waiting;
		revoke update (question, request_hash, cancelled_while_waiting) on next.doc_turn from engine;
		alter table next.doc_turn drop column cancelled_while_waiting,
			drop constraint doc_turn_progress, drop constraint doc_turn_claim_state,
			add constraint doc_turn_claim_state check (
				(state = 'working' and claim_id is not null and claim_until is not null
					and answer is null and claim_state is not null and jsonb_typeof(claim_state) = 'object')
				or (state in ('queued', 'failed', 'answered') and claim_id is null and claim_until is null
					and claim_state is null and ((state = 'answered') = (answer is not null)))
			);
		do $$
		declare
			step_view text := regexp_replace(pg_get_viewdef('next_partner.next_step'),
				',[[:space:]]+(s[.])?repeat_cadence,[[:space:]]+(s[.])?repeat_predecessor_id,[[:space:]]+(s[.])?purpose', '');
			deal_date_view text := pg_get_viewdef('next_partner.deal_next_date');
		begin
			drop view next_partner.deal_next_date, next_partner.next_step;
			execute 'create view next_partner.next_step as ' || step_view;
			execute 'create view next_partner.deal_next_date as ' || deal_date_view;
		end $$;
		grant select on next_partner.next_step, next_partner.deal_next_date to engine_reader;
		alter table next.next_step drop column purpose;
		alter table next.proposal drop column mail_event;
		drop view next_partner.next_step_items;
		drop trigger set_next_step_items on next.next_step;
		alter table next.next_step drop column step_items;
		drop function next.sync_next_step_items(), next.step_items_from_bullets(jsonb, jsonb);
		drop trigger set_next_step_repeat_anchor on next.next_step;
		create or replace trigger next_step_default_owner before insert on next.next_step
			for each row when (new.owner_party_id is null) execute function next.next_step_default_owner();
		alter table next.next_step drop column repeat_cadence, drop column repeat_anchor_on, drop column repeat_predecessor_id;
		drop function next.set_next_step_repeat_anchor(), next.complete_next_step(uuid, timestamptz, text),
			next.complete_next_step(uuid, timestamptz, text, text),
			next.next_step_repeat_due(date, date, text);
		drop table next.follow_up_dispatch;
		drop policy doc_judgment_follow_up_queue on next.doc_judgment_job;
		drop policy doc_judgment_follow_up_read on next.doc_judgment_job;
		drop policy doc_judgment_follow_up_worker on next.doc_judgment_job;
		drop policy doc_judgment_insert_scope on next.doc_judgment_job;
		alter policy doc_judgment_owner on next.doc_judgment_job to engine using (
			owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and nullif(current_setting('engine.job', true), '') is null
		);
		revoke insert (owner_user_id, activity_id, idempotency_key, kind, follow_up_deal_id)
			on next.doc_judgment_job from engine;
		drop index next.doc_judgment_job_one_follow_up;
		alter table next.doc_judgment_job drop column follow_up_deal_id,
			drop constraint doc_judgment_job_kind_check,
			add constraint doc_judgment_job_kind_check
				check (kind in ('email_summary', 'email_filing', 'email_split', 'introduction'));
		drop table next.partner_ask;
		drop function next.keep_proposal_ask();
		drop table next.updates_filing_check;
		drop index next.next_step_id_party_id, next.next_step_one_open_per_owner;
		create unique index next_step_one_open_per_owner on next.next_step (deal_id, party_id, owner_party_id)
			nulls not distinct where status = 'open' and item_title is null and owner_party_id is not null and property_id is null;
		drop trigger email_reply_review_lock on next.email;
		drop table next.reply_draft_sent_capture, next.reply_draft_release, next.reply_draft_review_basis;
		drop function next.email_reply_review_lock(), next.keep_reply_draft_release_facts(),
			next.lock_reply_review_conversation(text), next.lock_reply_sent_mailbox(uuid),
			next.reconcile_reply_sent_capture(uuid, text), next.record_reply_sent_capture(uuid, text, text, timestamptz, uuid);
		alter table next.tour_plan drop column planned_start_time;
		alter table next.tour_stop drop column planned_start_time;
		drop trigger clear_party_county_on_city_change on next.party;
		drop function next.clear_party_county_on_city_change();
		alter table next.party drop column county_fips;
		drop table next.census_county;
		drop function next.workflow_steps_for_deal(uuid) cascade;
		drop function next.draft_workflow_knowledge(text, jsonb, jsonb, jsonb, text[]);
		drop function next.lock_shared_knowledge_draft(uuid, integer), next.release_playbook_snapshot(uuid, uuid, text, text);
		drop table next.doc_knowledge_revision, next.playbook_snapshot_revision, next.playbook_snapshot;
		drop function next.lock_county_mutation(), next.check_county_mutation(),
			next.guard_deal_target_town(), next.merge_deal_town_agent(),
			next.merge_lender_term_program(), next.settle_workflow_proposal(),
			next.confirm_deal_town(uuid, uuid, uuid, text, next.county_fips, date, timestamptz, text, text, uuid, jsonb),
			next.reopen_deal_todo(uuid, text), next.write_deal_todo_skip(uuid, text, text),
			next.write_deal_todo_result(uuid, text, text, text) cascade;
		drop function next.router_deal_workflow_todos(uuid),
			next.write_auto_deal_todo_result(uuid, text, text, text, timestamptz);
		alter table next.deal drop column market_city cascade;
		alter table next.market_city drop column retired_on cascade;
		drop policy home_mark_knowledge_owner on next.home_mark;
		alter table next.home_mark disable row level security;
		alter table next.home_mark
			alter column item_id set expression as (coalesce(next_step_id, call_follow_up_id, home_update_id, proposal_id, reply_draft_id)),
			alter column item_kind set expression as (
				case when next_step_id is not null then 'next_step'
					when call_follow_up_id is not null then 'call_follow_up'
					when home_update_id is not null then 'home_update'
					when proposal_id is not null then 'proposal'
					when reply_draft_id is not null then 'reply_draft' end);
		alter table next.home_mark
			drop column knowledge_revision_id, drop column town_confirmation_id,
			drop constraint home_mark_drop_kind, drop constraint home_mark_knowledge_disposition,
			add constraint home_mark_one_item check (num_nonnulls(next_step_id, call_follow_up_id, home_update_id, proposal_id, reply_draft_id) = 1),
			add constraint home_mark_drop_kind check (disposition is distinct from 'dropped' or item_kind in ('call_follow_up', 'home_update', 'reply_draft'));
		drop table next.deal_todo_mail_proof, next.deal_todo_progress, next.playbook_completion, next.playbook_override,
			next.property_market_city, next.deal_town_history, next.deal_town_history_agent cascade;
		drop function next.review_vendor_practice_type(uuid, text, text, text);
		drop policy exclude_knowledge_change on next.change;
		drop function next.knowledge_partner(), next.knowledge_business_day(),
			next.knowledge_deal_geography_matches(uuid, uuid, text), next.workflow_calendar_active() cascade;
		revoke select (deal_id, phase, happened_at) on next_partner.deal_phase_change from engine;
		create constraint trigger deal_plan_date_workflow_todo after update of kind, reason on next.deal
			for each row when (old.kind is distinct from new.kind or old.reason is distinct from new.reason)
			execute function next.check_deal_plan_todo();
		create constraint trigger deal_plan_date_workflow_todo after insert or update on next.deal_plan_date
			for each row execute function next.check_deal_plan_todo();
		drop trigger merge_knowledge_client on next.party_role;
		drop trigger merge_vendor_practice_type on next.vendor_vertical;
		alter table next.party_role drop column practice_stage;
		alter table next.vendor_vertical drop column practice_type;
		grant insert on next.vendor_vertical to engine;
		alter table next.change drop column coalesced_into;
		alter table next.change disable row level security;
		drop policy legacy_receipt on next.save_receipt;
		alter table next.save_receipt disable row level security;
		alter table next.save_receipt drop column knowledge_item_id, drop column knowledge_user_id;
		grant insert on next.save_receipt to engine;
		drop view next.workflow_suggestion;
		drop trigger replace_pending_step on next.proposal;
		drop index next.proposal_one_pending_email_step;
		drop function next.replace_pending_step();
		drop trigger withdraw_workflow_suggestion on next.proposal;
		drop function next.withdraw_workflow_suggestion();
		create or replace trigger decide_proposal before insert or update of status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason on next.proposal
			for each row when (new.status <> 'superseded' and new.filed_vendor_id is null) execute function next.decide_proposal();
		alter table next.proposal drop constraint proposal_status_check, drop constraint proposal_decision_whole, drop column withdrawn_reason,
			add constraint proposal_status_check check (status in ('pending', 'accepted', 'dismissed', 'superseded')),
			add constraint proposal_decision_whole check (
				(status = 'pending' and decided_by_user_id is null and decided_at is null)
				or (status in ('accepted', 'dismissed') and decided_by_user_id is not null and decided_at is not null)
				or (status = 'superseded' and decided_at is not null and kind in ('file_to_deal', 'possible_new_deal')));
		alter table next.proposal drop column todo_key;
		drop table next.knowledge_import_reconciliation, next.knowledge_item, next.knowledge_revision, next.knowledge_source,
			next.knowledge_topic, next.knowledge_revision_topic, next.knowledge_supersession,
			next.knowledge_concept_synonym, next.knowledge_concept, next.practice_stage, next.workflow,
			next.todo, next.playbook_step, next.knowledge_scope cascade;
		drop function next.valid_playbook_gates(jsonb), next.valid_playbook_proofs(jsonb), next.valid_playbook_resources(jsonb), next.guard_playbook_gates();
		revoke execute on function next.valid_evidence_locators(text[]) from engine;
		revoke execute on function next.workflow_baseline() from engine_reader;
		alter table next.client_vertical drop constraint client_vertical_listed_type;
		drop function next.copied_practice_type(text);
		drop table next.practice_type;
	`);
	const migration = await readSchema("add-doc-model-choice.sql");
	await db.query(migration);
	await db.query(migration);
});
after(cleanup);

type Catalog = Awaited<ReturnType<typeof readOntologyCatalog>>;
async function coverageGaps(
	catalog?: Catalog,
	releaseKey: string | null = null,
) {
	// The historical publication predates the knowledge store's deal history index.
	const objects =
		catalog ??
		(await readOntologyCatalog(db)).filter(
			({ object, name }) =>
				object !== "next.change" || name !== "deal_party_deal_id",
		);
	return (await catalogCoverage(db, objects, releaseKey)).gaps;
}

async function inCatalog(run: () => Promise<void>) {
	await db.query("begin; set local search_path = pg_catalog");
	try {
		await run();
	} finally {
		await db.query("rollback");
	}
}

async function assertActiveCoverage() {
	assert.deepEqual(await coverageGaps(), []);
}

const modelChoiceReason = "Doc model choice (#1507)";

async function provisionApprovalPartner() {
	await db.query(`
		set local search_path = next, pg_temp;
		set local engine.job = 'publisher';
		insert into party (id, kind, name) values ('eeeeeeee-0000-4000-8000-000000000001', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('eeeeeeee-0000-4000-8000-000000000001', 'joe');
	`);
}

async function approveModelChoiceFixture() {
	await provisionApprovalPartner();
	await db.query("set local engine.job = ''");
	const approval = await readSchema("approve-doc-model-choice.sql");
	await db.query(approval);
	await db.query(approval);
	await db.query("set local search_path = pg_catalog");
}

async function installInTransaction(name: string) {
	await db.query((await readSchema(name)).replace(/^begin;$|^commit;$/gm, ""));
}

test("the model choice migration can run twice and leaves the successor proposed", async () => {
	const { rows } = await db.query(
		`
		select distinct r.status, l.active, l.published_at
		from next.ontology_revision r cross join next.ontology_release l
		where r.reason = $1 and l.key = 'doc-model-choice-1'
	`,
		[modelChoiceReason],
	);
	assert.deepEqual(rows, [
		{ status: "proposed", active: false, published_at: null },
	]);
});

test("the Publisher cannot approve the model choice successor", () =>
	inCatalog(async () => {
		await provisionApprovalPartner();
		await assert.rejects(
			db.query(await readSchema("approve-doc-model-choice.sql")),
			{
				code: "23514",
				message: "A signed-in partner decides ontology proposals",
			},
		);
	}));

test("the first publication still matches its original catalog seed", () =>
	inCatalog(async () => {
		const migration = await readSchema("add-ontology.sql");
		const snapshot = migration.split("$ontology_catalog$")[1];
		assert.ok(snapshot, "Missing the original catalog seed");
		const seed: Catalog = JSON.parse(snapshot);
		assert.deepEqual(await coverageGaps(seed, "open-deals-1"), []);
	}));

test("the published inventory matches the installed catalog in both directions", () =>
	inCatalog(async () => {
		await approveModelChoiceFixture();
		await assertActiveCoverage();
	}));

test("Doc chat management publishes exactly its catalog changes with partner approval", () =>
	inCatalog(async () => {
		await approveModelChoiceFixture();
		await installInTransaction("add-doc-chat-management.sql");
		await installInTransaction("propose-doc-chat-management-ontology.sql");
		await installInTransaction("propose-doc-chat-management-ontology.sql");
		await db.query("set local search_path = pg_catalog");
		const pending = await coverageGaps();
		assert.equal(pending.length, 11);
		assert.ok(pending.every((gap) => gap.startsWith("Unmapped ")));

		const approval = await readSchema(
			"approve-doc-chat-management-ontology.sql",
		);
		await db.query("savepoint publisher_approval");
		await assert.rejects(db.query(approval), {
			code: "23514",
			message: "A signed-in partner decides ontology proposals",
		});
		await db.query("rollback to savepoint publisher_approval");
		await db.query(
			"set local engine.job = ''; set local engine.user_id = 'eeeeeeee-0000-4000-8000-000000000001'",
		);
		await db.query(approval);
		await db.query(approval);
		await db.query("set local search_path = pg_catalog");
		await assertActiveCoverage();
		assert.deepEqual(
			await coverageGaps(undefined, "doc-model-choice-1"),
			pending,
		);
	}));

test("partner approval replaces the generated partner rule in the active catalog", () =>
	inCatalog(async () => {
		await approveModelChoiceFixture();
		await installInTransaction("allow-additional-account-partners.sql");
		await installInTransaction("propose-account-partner-flag-ontology.sql");
		await installInTransaction("propose-account-partner-flag-ontology.sql");
		await db.query("set local search_path = pg_catalog");
		const pending = [
			'Unmapped ["required","next.app_user","is_account_partner"]',
			'Stale ["generated","next.app_user","is_account_partner"]',
		];
		assert.deepEqual(await coverageGaps(), pending);

		const approval = await readSchema(
			"approve-account-partner-flag-ontology.sql",
		);
		await db.query("savepoint publisher_approval");
		await assert.rejects(db.query(approval), {
			code: "23514",
			message: "A signed-in partner decides ontology proposals",
		});
		await db.query("rollback to savepoint publisher_approval");
		await db.query(
			"set local engine.job = ''; set local engine.user_id = 'eeeeeeee-0000-4000-8000-000000000001'",
		);
		await db.query(approval);
		await db.query(approval);
		await db.query("set local search_path = pg_catalog");
		await assertActiveCoverage();
		const { rows } = await db.query(`
			select version from next.ontology_release_revision
			where release_key = 'account-partner-flag-1'
				and key = 'column:next.app_user:is_account_partner'
		`);
		assert.deepEqual(rows, [{ version: 2 }]);
		assert.deepEqual(
			await coverageGaps(undefined, "doc-model-choice-1"),
			pending,
		);
	}));

test("the party county mappings reach the inventory only after partner approval", () =>
	inCatalog(async () => {
		await installInTransaction("add-party-county.sql");
		await approveModelChoiceFixture();
		await installInTransaction("propose-party-county-ontology.sql");
		await installInTransaction("propose-party-county-ontology.sql");
		await db.query("set local search_path = pg_catalog");
		const pendingGaps = await coverageGaps();
		assert.equal(pendingGaps.length, 14);
		const approval = await readSchema("approve-party-county-ontology.sql");
		await db.query("savepoint publisher_approval");
		await assert.rejects(db.query(approval), {
			code: "23514",
			message: "A signed-in partner decides ontology proposals",
		});
		await db.query("rollback to savepoint publisher_approval");
		await db.query(
			"set local engine.job = ''; set local engine.user_id = 'eeeeeeee-0000-4000-8000-000000000001'",
		);
		await db.query(approval);
		await db.query(approval);
		await db.query("set local search_path = pg_catalog");
		await assertActiveCoverage();
		assert.deepEqual(
			await coverageGaps(undefined, "doc-model-choice-1"),
			pendingGaps,
		);
	}));

test("party county approval refuses a substitute for an expected rule", () =>
	inCatalog(async () => {
		await installInTransaction("add-party-county.sql");
		await approveModelChoiceFixture();
		await installInTransaction("propose-party-county-ontology.sql");
		await db.query(`
			set local engine.job = '';
			set local engine.user_id = 'eeeeeeee-0000-4000-8000-000000000001';
			update ontology_revision set status = 'declined'
			where key = 'constraint:next.census_county:census_county_state_check';
			insert into ontology_item values ('rule', 'constraint:next.census_county:example_rule');
			insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
			values ('rule', 'constraint:next.census_county:example_rule', 1,
				'Example rule', 'Example definition.', 'Party county (#1370).', date '2026-11-29');
			insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
			values ('constraint:next.census_county:example_rule', 1, 'next.census_county', 'example_rule', '{}');
			insert into ontology_source (kind, key, version, source_kind, reference)
			values ('rule', 'constraint:next.census_county:example_rule', 1, 'schema', 'next.census_county.example_rule');
			update ontology_revision set status = 'proposed'
			where key = 'constraint:next.census_county:example_rule';
			savepoint before_county_approval;
		`);
		await assert.rejects(
			db.query(await readSchema("approve-party-county-ontology.sql")),
			{
				code: "23514",
				message:
					"Party county approval requires all 14 reviewed catalog revisions",
			},
		);
		await db.query("rollback to savepoint before_county_approval");
		assert.deepEqual(
			(await db.query("select key from ontology_release where active")).rows,
			[{ key: "doc-model-choice-1" }],
		);
		assert.deepEqual(
			(
				await db.query(
					`select status, count(*)::int as count from ontology_revision
				where reason = $1 group by status order by status`,
					["Party county (#1370)."],
				)
			).rows,
			[
				{ status: "declined", count: 1 },
				{ status: "proposed", count: 14 },
			],
		);
	}));

test("Doc preferences extend the published model choice catalog", () =>
	inCatalog(async () => {
		const migration = await readSchema("add-doc-preferences.sql");
		const approval = await readSchema("approve-doc-preferences.sql");
		await db.query("savepoint before_preferences");
		await db.query(migration.replace(/^begin;\n|\ncommit;\n$/g, ""));
		await assert.rejects(db.query(approval), {
			code: "23514",
			message: "Publish the model choice successor before Doc preferences",
		});
		await db.query("rollback to savepoint before_preferences");
		await approveModelChoiceFixture();
		await db.query(migration.replace(/^begin;\n|\ncommit;\n$/g, ""));
		await db.query("set local engine.job = ''");
		await db.query(approval);
		await db.query(approval);
		await db.query("set local search_path = pg_catalog");
		await assertActiveCoverage();
		const { rows } = await db.query(`
			select key, active, published_at is not null as published
			from next.ontology_release order by key
		`);
		assert.deepEqual(rows, [
			{ key: "doc-model-choice-1", active: false, published: true },
			{ key: "doc-preferences-s7", active: true, published: true },
			{ key: "open-deals-1", active: false, published: true },
		]);
	}));

test("an approved successor can cover a new column without changing the original release", () =>
	inCatalog(async () => {
		await approveModelChoiceFixture();
		await db.query(`
			set local search_path = next, pg_temp;
			alter table deal add column example_column text;
			insert into ontology_item values ('attribute', 'column:next.deal:example_column');
			insert into ontology_revision (kind, key, version, label, definition, effective_on)
				values ('attribute', 'column:next.deal:example_column', 1, 'Example column', 'Example definition.', '2026-11-28');
			insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
				values ('column:next.deal:example_column', 1, 'concept', 'deal', 'next.deal', 'example_column', 'text', 'No value is recorded.');
			insert into ontology_source (kind, key, version, source_kind, reference)
				values ('attribute', 'column:next.deal:example_column', 1, 'schema', 'next.deal.example_column');
			update ontology_revision set status = 'proposed' where key = 'column:next.deal:example_column';
			update ontology_revision set status = 'approved' where key = 'column:next.deal:example_column';
			insert into ontology_release (key, effective_on) values ('successor', '2026-11-28');
			insert into ontology_release_revision (release_key, kind, key, version)
				select 'successor', kind, key, version from ontology_release_revision where release_key = 'doc-model-choice-1';
			insert into ontology_release_revision (release_key, kind, key, version)
				values ('successor', 'attribute', 'column:next.deal:example_column', 1);
			update ontology_release set active = false where key = 'doc-model-choice-1';
			update ontology_release set active = true where key = 'successor';
			set local search_path = pg_catalog;
		`);
		await assertActiveCoverage();
		const { rowCount } = await db.query(`
			select from next.ontology_release_revision
			where release_key = 'open-deals-1' and key = 'column:next.deal:example_column'
		`);
		assert.equal(rowCount, 0);
	}));

test("the full installed comparison includes later generated columns and refuses an unknown release", () =>
	inCatalog(async () => {
		await approveModelChoiceFixture();
		const catalog = await readOntologyCatalog(db);
		const report = await catalogCoverage(db, catalog);
		assert.equal(report.release, "doc-model-choice-1");
		assert.equal(report.installed, catalog.length);
		assert.deepEqual(report.gaps, [
			'Unmapped ["column","next.change","deal_party_deal_id"]',
			'Unmapped ["generated","next.change","deal_party_deal_id"]',
		]);
		await assert.rejects(
			catalogCoverage(db, catalog, "example-unknown"),
			/No matching published ontology release/,
		);
	}));

test("coverage reports exact new and stale table, column, foreign key, and constraint identities", () =>
	inCatalog(async () => {
		await db.query(`
			create table next.example_unmapped (id uuid primary key);
			alter table next.deal add column example_column text;
			alter table next.deal add constraint example_fk foreign key (id) references next.example_unmapped;
			alter table next.deal add constraint example_check check (name <> '');
			alter table next.deal drop constraint deal_parking_note_when_parked;
		`);
		const gaps = await coverageGaps();
		for (const gap of [
			'Unmapped ["table","next.example_unmapped",""]',
			'Unmapped ["column","next.deal","example_column"]',
			'Unmapped ["foreign_key","next.deal","example_fk"]',
			'Unmapped ["constraint","next.deal","example_check"]',
			'Stale ["constraint","next.deal","deal_parking_note_when_parked"]',
		])
			assert.ok(gaps.includes(gap), gap);
	}));

test("reapplying the migration leaves the approved revision pinned", async () => {
	await db.query(await readSchema("add-ontology.sql"));
	const { rows } = await db.query(`
		select release, key, revision from next_partner.ontology_metric_definition
	`);
	assert.deepEqual(rows, [
		{ release: "open-deals-1", key: "open_deals", revision: 1 },
	]);
});

test("a partner approval and a complete release are required to replace the active definition", () =>
	inCatalog(async () => {
		await db.query(`
			set local search_path = next, pg_temp;
			set local engine.job = 'publisher';
			insert into party (id, kind, name) values ('eeeeeeee-0000-4000-8000-000000000001', 'person', 'Example Partner');
			insert into app_user (id, slug) values ('eeeeeeee-0000-4000-8000-000000000001', 'joe');
		`);
		const refuse = async (statement: string, code: string) => {
			await db.query("savepoint attempt");
			try {
				await assert.rejects(db.query(statement), { code });
			} finally {
				await db.query(
					"rollback to savepoint attempt; release savepoint attempt",
				);
			}
		};
		const revise = (version: number) => `
			insert into ontology_revision (kind, key, version, label, definition, effective_on, reason)
			values ('metric', 'open_deals', ${version}, 'What counts as open', 'Example revision.',
				'2026-11-28', 'Example changed wording')
		`;
		await refuse(revise(3), "23514");
		await db.query(revise(2));
		await refuse(
			"update ontology_revision set status = 'proposed' where key = 'open_deals' and version = 2",
			"23514",
		);
		await db.query(`
			insert into ontology_metric (key, version, read_key, grain_key, scope_inputs, time_inputs,
				date_basis, unit, empty_result, scope_definitions)
			select key, 2, read_key, grain_key, scope_inputs, time_inputs, date_basis, unit, empty_result, scope_definitions
				from ontology_metric where key = 'open_deals' and version = 1;
			insert into ontology_source (kind, key, version, source_kind, reference)
				values ('metric', 'open_deals', 2, 'read', 'open_deals.v1');
			update ontology_revision set status = 'proposed' where key = 'open_deals' and version = 2;
			insert into ontology_release (key, effective_on) values ('example-release', '2026-11-28');
		`);
		const approve =
			"update ontology_revision set status = 'approved' where key = 'open_deals' and version = 2";
		const pin = `insert into ontology_release_revision (release_key, kind, key, version)
			values ('example-release', 'metric', 'open_deals', 2)`;
		await refuse(
			"delete from ontology_source where key = 'open_deals' and version = 2",
			"23514",
		);
		await refuse(pin, "23503");
		await refuse(approve, "23514");
		await db.query(`
			set local engine.job = ''; set local engine.user_id = 'eeeeeeee-0000-4000-8000-000000000001';
			${approve}; ${pin};
		`);
		assert.equal(
			(
				await db.query(
					"select revision from next_partner.ontology_metric_definition",
				)
			).rows[0]?.revision,
			1,
		);
		await refuse(
			"update ontology_release set active = true where key = 'example-release'",
			"23514",
		);
		await db.query(`
			insert into ontology_release_revision (release_key, kind, key, version)
				values ('example-release', 'concept', 'deal', 1);
			update ontology_release set active = false where key = 'open-deals-1';
			update ontology_release set active = true where key = 'example-release';
		`);
		const current = await db.query(
			"select release, revision, label from next_partner.ontology_metric_definition",
		);
		assert.deepEqual(current.rows, [
			{ release: "example-release", revision: 2, label: "What counts as open" },
		]);
		await refuse(
			"delete from ontology_release_revision where release_key = 'open-deals-1' and key = 'open_deals'",
			"23514",
		);
		const history = await db.query(`
			select r.version, r.label from ontology_release_revision m join ontology_revision r using (kind, key, version)
			where m.release_key = 'open-deals-1' and m.key = 'open_deals'
		`);
		assert.deepEqual(history.rows, [{ version: 1, label: "Open deals" }]);
	}));

test("Doc approvals extend the Doc preferences catalog with Joe's approval", () =>
	inCatalog(async () => {
		await approveModelChoiceFixture();
		await installInTransaction("add-doc-preferences.sql");
		await db.query("set local engine.job = ''");
		await db.query(await readSchema("approve-doc-preferences.sql"));

		await installInTransaction("add-doc-approval.sql");
		await installInTransaction("add-doc-approval.sql");
		const approval = await readSchema("approve-doc-approval.sql");
		await db.query("savepoint publisher_approval");
		await assert.rejects(db.query(approval), {
			code: "23514",
			message: "A signed-in partner decides ontology proposals",
		});
		await db.query("rollback to savepoint publisher_approval");
		await db.query("set local engine.job = ''");
		await db.query(approval);
		await db.query(approval);
		await db.query("set local search_path = pg_catalog");
		await assertActiveCoverage();
		const { rows } = await db.query(`
			select distinct u.slug from next.ontology_revision r
			join next.app_user u on u.id = r.decided_by_user_id
			where r.reason = 'Doc approval requests and grants (S3).' and r.status = 'approved'
		`);
		assert.deepEqual(rows, [{ slug: "joe" }]);
	}));

test("practice types fold old values and publish their catalog only after approval", () =>
	inCatalog(async () => {
		await approveModelChoiceFixture();
		await installInTransaction("add-doc-preferences.sql");
		await db.query("set local engine.job = ''");
		await db.query(await readSchema("approve-doc-preferences.sql"));
		await installInTransaction("add-doc-approval.sql");
		await db.query("set local engine.job = ''");
		await db.query(await readSchema("approve-doc-approval.sql"));
		const dental = "eeeeeeee-0000-4000-8000-000000000002";
		const unset = "eeeeeeee-0000-4000-8000-000000000003";
		const other = "eeeeeeee-0000-4000-8000-000000000004";
		await db.query(`
			set local search_path = next, pg_temp;
			set local engine.job = 'old_system';
			insert into role (slug, label) values ('client', 'Client');
			insert into party (id, kind, name) values
				('${dental}', 'company', 'Example Dental Office'),
				('${unset}', 'company', 'Example Unclassified Office'),
				('${other}', 'company', 'Example Fitness Studio');
			insert into party_role (party_id, role) values ('${dental}', 'client'), ('${unset}', 'client'), ('${other}', 'client');
			insert into client_vertical (party_id, vertical, subtype) values
				('${dental}', 'dEnTiStRy', 'Example subtype'),
				('${unset}', 'Example education', 'Example subtype'),
				('${other}', 'Fitness', null);
		`);
		await installInTransaction("add-client-practice-types.sql");
		assert.deepEqual(
			(
				await db.query(
					"select party_id, vertical, subtype from next.client_vertical order by party_id",
				)
			).rows,
			[
				{ party_id: dental, vertical: "Dental", subtype: "Example subtype" },
				{ party_id: other, vertical: "Other", subtype: null },
			],
		);
		const releaseState = () =>
			db.query(`
				select l.active, r.status, u.slug as decided_by
				from next.ontology_release l
				cross join next.ontology_revision r
				left join next.app_user u on r.decided_by_user_id = u.id
				where l.key = 'client-practice-types-1' and r.key = 'practice_type'
			`);
		assert.deepEqual((await releaseState()).rows, [
			{ active: false, status: "proposed", decided_by: null },
		]);
		const approval = await readSchema("approve-client-practice-types.sql");
		await db.query("savepoint publisher_approval");
		await assert.rejects(db.query(approval), {
			code: "23514",
			message: "A signed-in partner decides ontology proposals",
		});
		await db.query("rollback to savepoint publisher_approval");
		await db.query("set local engine.job = ''");
		await db.query(approval);
		await db.query(approval);
		assert.deepEqual((await releaseState()).rows, [
			{ active: true, status: "approved", decided_by: "joe" },
		]);
		await db.query("set local search_path = pg_catalog");
		await assertActiveCoverage();
	}));

test("the ontology catalog discovers the six radar tables with their record identities", async () => {
	const fresh = copyTest();
	try {
		await fresh.setup();
		const catalog = await readOntologyCatalog(fresh.db);
		const radarTables = catalog
			.filter(
				({ kind, object }) =>
					kind === "table" && object.startsWith("next.territory_radar_"),
			)
			.sort((left, right) => left.object.localeCompare(right.object))
			.map(({ object, binding }) => [object, binding]);
		assert.deepEqual(radarTables, [
			[
				"next.territory_radar_delivery",
				{ identity: ["snapshot_id", "user_id"] },
			],
			["next.territory_radar_item", { identity: ["id"] }],
			[
				"next.territory_radar_partner_state",
				{ identity: ["item_id", "user_id"] },
			],
			["next.territory_radar_run", { identity: ["id"] }],
			["next.territory_radar_snapshot", { identity: ["id"] }],
			["next.territory_radar_source", { identity: ["id"] }],
		]);
	} finally {
		await fresh.cleanup();
	}
});
