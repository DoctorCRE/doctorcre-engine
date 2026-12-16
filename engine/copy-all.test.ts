import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest, readSchema } from "./test-copy.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// Run the retired copy SQL in dependency order with synthetic owner inputs.
const order: [file: string, input?: string][] = [
	["copy-parties.sql"],
	[
		"copy-markets.sql",
		`create temp table copy_market_county (market_slug text not null, county_fips text not null) on commit drop;
 insert into copy_market_county values ('example-bay', '01001');`,
	],
	[
		"copy-leads-clients.sql",
		`create temp table copy_how_found (old_type text, source text, how_found text, primary key (old_type, source)) on commit drop;
 insert into copy_how_found values ('lead', 'Example referral', 'referral'), ('client', 'Example referral', 'referral');`,
	],
	["copy-client-research.sql"],
	[
		"copy-national-account-owners.sql",
		`create temp table copy_account_owner_date (account_client_id uuid primary key, started_on date not null) on commit drop;
 insert into copy_account_owner_date values ('${id(23)}', '2024-03-01');`,
	],
	[
		"copy-client-brands.sql",
		`create temp table copy_client_brand_date (location_client_id uuid primary key, started_on date not null) on commit drop;
 insert into copy_client_brand_date values ('${id(20)}', '2024-01-01');`,
	],
	["copy-candidates-drafts.sql"],
	["copy-vendors.sql"],
	["copy-buildings.sql"],
	["copy-deals.sql"],
	["copy-market-agent-sources.sql"],
	["copy-client-websites.sql"],
	["copy-vendors.sql"],
	["copy-leases.sql"],
	["copy-critical-dates.sql"],
	["copy-deal-files.sql"],
	["copy-deal-file-text.sql"],
	["copy-client-files.sql"],
	[
		"copy-commissions.sql",
		`insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
 values ('${id(1)}', 1, '${id(2)}', 0.6), ('${id(2)}', 1, '${id(1)}', 0.6) on conflict do nothing;`,
	],
	["copy-invoice-emails.sql"],
	["copy-space-needs.sql"],
	["copy-activity.sql"],
	["copy-emails.sql"],
	["copy-email-summaries.sql"],
	["copy-attachment-emails.sql"],
	["copy-reply-drafts.sql"],
	["copy-calls.sql"],
	["copy-meetings.sql"],
	["copy-lead-stage-moves.sql"],
	["copy-deal-next-steps.sql"],
	["copy-call-suggestions.sql"],
	["copy-meeting-suggestions.sql"],
	["copy-email-suggestions.sql"],
	["copy-preferences.sql"],
	["copy-home-updates.sql"],
	["copy-change-history.sql"],
];

const summaryHash = `sha256:${"a".repeat(64)}`;
const newerSummaryHash = `sha256:${"b".repeat(64)}`;

// One made-up snapshot of today's system: two partners and a clinic client leasing a suite, with its vendor and a lead.
const OLD = `
create table public.email_message_summary (activity_id uuid not null references public.activity, source_hash text not null,
 generator_version text not null, status text not null, text text, provenance jsonb not null, updated_at timestamptz not null,
 primary key (activity_id, source_hash, generator_version));
create table ops.meeting_action (meeting_id uuid, action_number integer, state text not null, current_revision integer not null,
 decided_revision integer, decided_by_actor uuid, decided_at timestamptz, disposition text, assignee_actor uuid, operation_key uuid,
 primary key (meeting_id, action_number));
create table ops.meeting_action_revision (id uuid primary key, meeting_id uuid not null, action_number integer not null, revision integer not null,
 summary text not null, command jsonb, basis text not null, source text not null, proposed_by_actor uuid not null, created_at timestamptz not null);
create table ops.meeting_action_decision_request (idempotency_key uuid primary key, request jsonb not null);
create table public.email_lead_exclusion (mailbox_owner text not null, message_hash text not null, recorded_at timestamptz not null default now(),
 primary key (mailbox_owner, message_hash));
create table ops.requirement_reply_proposal (id uuid primary key, activity_id uuid not null, attachment_id uuid not null, created_at timestamptz not null);
create table ops.notification (id uuid primary key, subject_type text not null, subject_ref text not null, event_ref uuid not null,
 event_source text not null, recipient_actor uuid not null, reason text not null, severity text not null, deep_link text not null,
 dedupe_key text not null, created_at timestamptz not null);
create table ops.notification_read (notification_id uuid references ops.notification, recipient_actor uuid not null,
 read_at timestamptz not null, primary key (notification_id, recipient_actor));

insert into public.actor (id, slug, kind, display_name) values
 ('${id(1)}', 'partner_one', 'human', 'Example Partner One'),
 ('${id(2)}', 'dell', 'human', 'Example Partner Two'),
 ('${id(3)}', 'example-mail', 'automation', 'Example mail job');
insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Example active', true, 1),
 ('do_not_contact', 'Example do not contact', false, 2);
insert into public.party (id, kind, name, created_by, updated_by, created_at, updated_at, email, phone, title, org_id, city) values
 ('${id(10)}', 'org', 'Example Clinic Group', '${id(1)}', '${id(1)}', '2024-01-01', '2024-02-01', null, null, null, null, null),
 ('${id(11)}', 'person', 'Example Doctor', '${id(1)}', '${id(1)}', '2024-01-02', '2024-02-02', 'doctor@example.com', '217-555-0100', 'Owner', '${id(10)}', 'Example City'),
 ('${id(12)}', 'org', 'Example Builders', '${id(1)}', '${id(1)}', '2024-01-03', '2024-02-03', null, null, null, null, null),
 ('${id(13)}', 'org', 'Example Landlord', '${id(1)}', '${id(1)}', '2024-01-04', '2024-02-04', null, null, null, null, null),
 ('${id(14)}', 'person', 'Example Prospect', '${id(1)}', '${id(1)}', '2024-01-05', '2024-02-05', null, null, null, null, null);
insert into public.party (id, kind, name, created_by, updated_by, deleted_at) values
 ('${id(15)}', 'person', 'Example Removed', '${id(1)}', '${id(1)}', '2024-06-01');
update public.party set specialty = 'Dentistry' where id = '${id(11)}';
update public.party set contact_state = 'do_not_contact', contact_state_reason = 'Example asked us to stop',
 contact_state_set_by = '${id(1)}', contact_state_set_at = '2024-03-01' where id = '${id(13)}';
insert into public.party (id, kind, name, created_by, updated_by, created_at, updated_at) values
 ('${id(16)}', 'org', 'Example National Brand', '${id(1)}', '${id(1)}', '2024-01-06', '2024-02-06');
update public.party set org_id = '${id(16)}' where id = '${id(10)}';
update public.party set npi = '9000000015' where id = '${id(10)}';
insert into public.client_type (slug, label) values ('national_account', 'Example account');
insert into public.client_status (slug, label) values ('active_deal', 'Example active deal');
insert into public.client (id, party_id, status, client_type, acquisition_source, owner_id, created_by, updated_by, created_at, updated_at, vertical, subtype) values
 ('${id(20)}', '${id(10)}', 'active_deal', null, 'Example referral', '${id(2)}', '${id(1)}', '${id(1)}', '2024-01-01', '2024-02-01', E'\t dEnTiStRy \n', ' Example subtype '),
 ('${id(23)}', '${id(16)}', 'active_deal', 'national_account', 'Example referral', null, '${id(1)}', '${id(1)}', '2024-01-06', '2024-02-06', null, null);
insert into public.client (id, party_id, created_by, updated_by, merged_into, vertical)
 values ('${id(25)}', '${id(10)}', '${id(1)}', '${id(1)}', '${id(20)}', 'Dental');
insert into public.record_flag (id, subject_type, subject_id, kind, value, source, observed_at, expires_on, created_by) values
 ('${id(150)}', 'client', '${id(25)}', 'research_note', '{"found":true,"finding":"Example finding","evidence":{"pages":[1,2]}}',
  'https://example.test/research', '2025-01-06', '2027-01-06', '${id(1)}'),
 ('${id(151)}', 'client', '${id(20)}', 'verified', '{"found":true}', 'Example source', '2025-01-06', null, '${id(1)}'),
 ('${id(152)}', 'lead', '${id(21)}', 'research_note', '{"found":true}', 'Example source', '2025-01-06', null, '${id(1)}'),
 ('${id(153)}', 'client', '${id(999)}', 'leadership', '{"found":false}', 'Example source', '2025-01-06', null, '${id(1)}'),
 ('${id(154)}', 'client', '${id(20)}', 'entity_filing', '{"found":false,"searched_for":"Example filing"}',
  'Example registry locator', '2025-01-07', null, '${id(1)}'),
 ('${id(155)}', 'client', '${id(20)}', 'practice_research', '["Example invalid finding"]',
  'Example source', '2025-01-07', null, '${id(1)}'),
 ('${id(156)}', 'client', '${id(25)}', 'npi', '{"found":true,"individual_npi":9000000015,"organisation_npi":9000000023}',
  'Example registry entry 23', '2025-01-07', null, '${id(1)}'),
 ('${id(157)}', 'client', '${id(20)}', 'npi', '{"found":true,"npi":"9000000015"}',
  'Example source', '2025-01-07', null, '${id(1)}'),
 ('${id(158)}', 'client', '${id(20)}', 'npi', '{"found":false,"searched_for":"Example search"}',
  'Example source', '2025-01-07', null, '${id(1)}'),
 ('${id(159)}', 'client', '${id(20)}', 'address', '{"found":true,"street":"1 Example Place"}',
  'Example source', '2025-01-07', null, '${id(1)}'),
 ('${id(160)}', 'client', '${id(20)}', 'social', '{"found":true,"instagram":"https://social.example/example"}',
  'Example source', '2025-01-07', null, '${id(1)}'),
 ('${id(161)}', 'client', '${id(20)}', 'website', '{"found":true,"website":"https://office.example"}',
  'https://office.example/about', '2025-01-07', null, '${id(1)}');
insert into public.national_account_owner (account_client_id, owner_actor_id, set_by) values ('${id(23)}', '${id(2)}', '${id(1)}');
insert into public.lead_stage (slug, label) values ('qualified', 'Example qualified');
insert into public.lead (id, party_id, stage, source_type, created_by, updated_by, created_at, updated_at) values
 ('${id(21)}', '${id(14)}', 'qualified', 'Example referral', '${id(1)}', '${id(1)}', '2024-01-05', '2024-02-05');
insert into public.vendor_category (slug, label, sort) values ('gc', 'Example contractor', 1);
insert into public.vendor_disposition (slug, label, workable, sort) values ('active', 'Example active', true, 1);
insert into public.vendor (id, party_id, category, category_slug, owner_id, created_by, updated_by, created_at, updated_at) values
 ('${id(22)}', '${id(12)}', 'Example contractor', 'gc', '${id(1)}', '${id(1)}', '${id(1)}', '2024-01-03', '2024-02-03');
insert into public.vendor_market (slug, name, kind, boundary, source, reviewed_by, reviewed_at) values
 ('example-bay', 'Example Bay', 'market', 'Example counties', 'Example review', '${id(1)}', '2025-01-01');
insert into public.vendor_market_membership (market_slug, vendor_id, office_presence, source, reviewed_by, reviewed_at) values
 ('example-bay', '${id(22)}', true, 'Example review', '${id(1)}', '2025-01-02');
insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Example lease', 1);
insert into public.deal_phase (slug, label) values ('negotiation', 'Example negotiation'), ('closed', 'Example closed');
insert into public.participant_role (slug, label) values ('landlord_side', 'Example landlord');
insert into public.deal (id, client_id, name, deal_type, phase, owner, city, created_by, updated_by, created_at, updated_at) values
 ('${id(30)}', '${id(20)}', 'Example clinic lease', 'lease', 'negotiation', 'partner_one', 'Example Bay', '${id(1)}', '${id(1)}', '2025-01-01', '2025-02-01');
insert into public.deal (id, client_id, name, deal_type, phase, owner, city, invoiced_on, created_by, updated_by, created_at, updated_at) values
 ('${id(34)}', '${id(20)}', 'Example closed lease', 'lease', 'closed', 'partner_one', 'Example Elsewhere', '2025-03-01', '${id(1)}', '${id(1)}', '2024-06-01', '2025-03-02');
insert into public.event (id, subject_type, subject_id, field, old_value, new_value, occurred_at, actor_id, verb, cause) values
 ('${id(31)}', 'deal', '${id(30)}', 'phase', null, '{"phase":"negotiation"}', '2025-01-02', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(35)}', 'deal', '${id(34)}', 'phase', null, '{"phase":"negotiation"}', '2024-06-02', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(36)}', 'deal', '${id(34)}', 'phase', '{"phase":"negotiation"}', '{"phase":"closed"}', '2025-03-02T12:00Z', '${id(3)}', 'update-deal', 'automation_job'),
 ('${id(37)}', 'deal', '${id(34)}', 'invoiced_on', '{"invoiced_on":null}', '{"invoiced_on":"2025-03-01"}', '2025-03-02T12:00Z', '${id(3)}', 'update-deal', 'ingest_email');
update public.event set sponsoring_human_slug = 'partner_one' where id = '${id(37)}';
insert into public.event (id, subject_type, subject_id, field, new_value, occurred_at, actor_id, verb, cause) values
 ('${id(130)}', 'deal', '${id(30)}', 'checklist_ping', '{"checklist_item_id":"example-floor-plan","due_on":"2025-01-10"}',
 '2025-01-03', '${id(3)}', 'ping-deal-checklist', 'automation_job'),
 ('${id(140)}', 'deal', '${id(30)}', 'checklist_ping', '{"checklist_item_id":"example-floor-plan","due_on":"2025-02-30"}',
 '2025-01-03', '${id(3)}', 'ping-deal-checklist', 'automation_job');
insert into ops.notification (id, subject_type, subject_ref, event_ref, event_source, recipient_actor, reason, severity, deep_link, dedupe_key, created_at) values
 ('${id(131)}', 'deal', '${id(30)}', '${id(130)}', 'event', '${id(1)}', 'Review the floor plan.', 'action_required', '/notifications', 'deal-checklist:example', '2025-01-03'),
 ('${id(132)}', 'loop', 'example', '${id(130)}', 'event', '${id(1)}', 'Example work alert.', 'action_required', '/notifications', 'loop:example', '2025-01-03');
insert into ops.notification (id, subject_type, subject_ref, event_ref, event_source, recipient_actor, reason, severity, deep_link, dedupe_key, created_at)
select notification_id::uuid, 'deal', subject_ref, event_ref::uuid, 'event', recipient::uuid, reason,
 'action_required', '/notifications', 'deal-checklist:refused:' || notification_id, '2025-01-03'
from (values
 ('${id(141)}', '${id(999)}', '${id(130)}', '${id(1)}', 'Review the plan.'),
 ('${id(142)}', '${id(30)}', '${id(130)}', '${id(3)}', 'Review the plan.'),
 ('${id(143)}', '${id(30)}', '${id(999)}', '${id(1)}', 'Review the plan.'),
 ('${id(144)}', '${id(30)}', '${id(130)}', '${id(1)}', ' '),
 ('${id(145)}', '${id(30)}', '${id(130)}', '${id(1)}', 'Review the plan.'),
 ('${id(146)}', '${id(30)}', '${id(140)}', '${id(1)}', 'Review the plan.')
) refused(notification_id, subject_ref, event_ref, recipient, reason);
insert into ops.notification_read (notification_id, recipient_actor, read_at) values
 ('${id(131)}', '${id(1)}', '2025-01-04'), ('${id(145)}', '${id(1)}', '2025-01-02');
insert into public.deal_participant (deal_id, party_id, role, set_by) values ('${id(30)}', '${id(13)}', 'landlord_side', '${id(1)}');
insert into public.negotiation_round (id, deal_id, round_no, side, proposed_on, created_at, created_by) values
 ('${id(32)}', '${id(30)}', 1, 'tenant', '2025-01-10', '2025-01-10', '${id(1)}');
update public.vendor set verticals = '{dental}', loan_programs = '{construction}';
update public.vendor set deal_evidence = '[{"deal_id": "${id(30)}", "role": "worked", "occurred_at": "2025-01-20T00:00:00Z", "evidence_ref": "Example worked"}]';
insert into public.party_link_kind (slug, label, sort) values ('referral', 'Example referral', 1), ('knows', 'Example knows', 2);
insert into public.party_link (id, from_party, to_party, kind, source, created_by, created_at, occurred_on, note) values
 ('${id(33)}', '${id(12)}', '${id(10)}', 'referral', 'example', '${id(1)}', '2024-12-01', '2024-12-01', 'Example referral note'),
 ('${id(38)}', '${id(11)}', '${id(14)}', 'knows', 'example', '${id(1)}', '2024-12-03', '2024-12-03', 'Example acquaintance');
insert into public.negotiation_claim_type (slug, label, falsifiable, reversal_test, sort) values ('annual', 'Example annual floor', false, 'Example test', 1);
insert into public.negotiation_claim (id, round_id, claim_type, stated_floor, stated_floor_basis, quote, source, created_by, created_at) values
 ('${id(39)}', '${id(32)}', 'annual', 31, 'usd_sf_yr', 'Example stated floor', 'stated', '${id(1)}', '2025-01-10');
insert into public.party_link_deal (link_id, deal_id, referred_by, note, created_by, created_at) values
 ('${id(33)}', '${id(30)}', '${id(12)}', 'Example deal referral', '${id(1)}', '2024-12-02');
insert into public.building (id, address, city, state, zip, created_by, updated_by, created_at, updated_at) values
 ('${id(40)}', '100 Example Way', 'Example City', 'TX', '75000', '${id(1)}', '${id(1)}', '2024-01-01', '2024-02-01');
insert into public.space (id, building_id, suite, created_by, updated_by, created_at) values
 ('${id(41)}', '${id(40)}', 'Suite 100', '${id(1)}', '${id(1)}', '2024-03-01');
insert into public.building_ownership (id, building_id, party_id, kind, source, created_at, created_by) values
 ('${id(42)}', '${id(40)}', '${id(13)}', 'owner', 'stated', '2024-03-02', '${id(1)}');
insert into public.premises (id, deal_id, label, created_by) values ('${id(43)}', '${id(30)}', 'Example suite', '${id(1)}');
insert into public.premises_space values ('${id(43)}', '${id(41)}');
insert into public.attachment (id, subject_type, subject_id, r2_key, filename, mime, sha256, bytes, created_by) values
 ('${id(53)}', 'client', '${id(20)}', 'client/53.pdf', 'Example client file.pdf', 'application/pdf', '${"5".repeat(64)}', 1000, '${id(1)}'),
 ('${id(50)}', 'deal', '${id(30)}', 'leases/50.pdf', 'Example lease.pdf', 'application/pdf', '${"5".repeat(64)}', 1000, '${id(1)}');
insert into public.lease (id, deal_id, client_id, premises_id, doc_attachment, expiration_on, created_by, created_at, updated_at) values
 ('${id(51)}', '${id(30)}', '${id(20)}', '${id(43)}', '${id(50)}', '2030-01-31', '${id(1)}', '2025-01-01', '2025-03-01');
insert into public.critical_date (id, deal_id, kind, due_on, note, source, status, created_at, created_by, updated_at) values
 ('${id(60)}', '${id(30)}', 'lease_end', '2030-01-31', 'Example note', 'Example source', 'open', '2025-01-01', '${id(1)}', '2025-02-01');
insert into public.commission (id, deal_id, status, gross_amount, created_at, updated_at, created_by) values
 ('${id(70)}', '${id(30)}', 'expected', 1000, '2025-01-01', '2025-02-01', '${id(1)}');
insert into public.commission (id, deal_id, status, gross_amount, invoiced_on, received_on, created_at, updated_at, created_by) values
 ('${id(71)}', '${id(34)}', 'received', 500, '2025-03-01', '2025-04-01', '2025-03-02', '2025-04-01', '${id(1)}');
insert into public.space_search (id, client_id, deal_id, spec, created_by, created_at) values
 ('${id(80)}', '${id(20)}', '${id(30)}', '{"min_sf": 1000, "max_sf": 2000}', '${id(1)}', '2025-01-01');
insert into public.deal_client_need (id, deal_id, vendor_id, description, applicability, source_ref, source_revision, observed_at, fresh_until,
 restriction, withdrawn, revision, approved_revision, approved_client_id, approved_by, approved_at, created_by, updated_by, updated_at) values
 ('${id(81)}', '${id(30)}', '${id(22)}', 'Example requirement', 'For this suite', 'Example source', 'v1', '2025-01-01', '2099-01-01',
 'allowed', false, 1, 1, '${id(20)}', '${id(1)}', '2025-01-02', '${id(1)}', '${id(1)}', '2025-01-02');
insert into public.attachment (id, subject_type, subject_id, r2_key, filename, mime, sha256, bytes, created_by) values
 ('${id(52)}', 'deal', '${id(30)}', 'files/52.pdf', 'Example plan.pdf', 'application/pdf', '${"6".repeat(64)}', 2000, '${id(1)}');
insert into ops.deal_document_text (document_ref, entity_ref, content_hash, text_format_version, status, pages, text_hash, created_at) values
 ('${id(52)}', '${id(30)}', '${"6".repeat(64)}', 'page-text.v1', 'produced', '["Example page"]', 'example-digest', '2025-03-01');
insert into public.activity_kind (slug, label, is_contact) values ('call', 'Example call', true), ('email_in', 'Example email', true);
insert into public.lead_stage (slug, label) values ('new', 'Example new'), ('outreach_active', 'Example outreach');
insert into public.lead_lane (slug, label) values ('example_lane', 'Example lane');
update public.lead set lane = 'example_lane';
insert into public.lead (id, party_id, stage, suppressed, source_type, created_by, updated_by, created_at, updated_at) values
 ('${id(24)}', '${id(11)}', 'new', true, 'Example referral', '${id(1)}', '${id(1)}', '2024-01-05', '2024-02-05');
insert into public.activity_kind (slug, label, is_contact) values ('note', 'Example note', false);
insert into public.activity (id, kind, occurred_at, actor_id, summary, lead_id, source) values
 ('${id(166)}', 'note', '2024-06-01', '${id(1)}', 'last-touch stamp (imported)', '${id(21)}', 'import');
insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary, deal_id, client_id, lead_id) values
 ('${id(82)}', 'call', '2025-01-03', '2025-01-03', '2025-01-03', '${id(1)}', 'Example call', '${id(30)}', '${id(20)}', null),
 ('${id(83)}', 'call', '2025-01-05', '2025-01-05', '2025-01-05', '${id(1)}', 'Example prospect call', null, null, '${id(21)}');
insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary, detail, email_source, deal_id, client_id)
 select v, 'email_in', '2025-01-06', '2025-01-06', '2025-01-06', '${id(3)}', 'Email from Example Doctor: Example tour', 'Example email text',
  '{"mailbox_owner": "partner_one", "sender_email": "doctor@example.com"}', d, c
 from (values ('${id(120)}'::uuid, '${id(30)}'::uuid, null::uuid), ('${id(121)}', null, '${id(20)}')) f(v, d, c);
insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary, email_source, deal_id) values
 ('${id(124)}', 'email_in', '2025-01-07', '2025-01-07', '2025-01-07', '${id(3)}', 'Example email without sender', null, '${id(30)}'),
 ('${id(125)}', 'email_in', '2025-01-08', '2025-01-08', '2025-01-08', '${id(3)}', 'Example separate email',
  '{"mailbox_owner": "partner_one", "sender_email": "doctor@example.com"}', '${id(30)}');
insert into public.email_message_summary values
 ('${id(120)}', '${summaryHash}', 'example.v1', 'unavailable', null, '{"reason":"empty_message"}', '2025-01-09 01:00:00Z'),
 ('${id(120)}', '${newerSummaryHash}', 'example.v1', 'available', 'The sender asks to tour on Friday.', '{"model":"example-model"}', '2025-01-08'),
 ('${id(121)}', '${summaryHash}', 'example.v1', 'available', 'The sender asks to tour.', '{"model":"example-model","evidence":"Example email text"}', '2025-01-07 00:00:00.123456Z'),
 ('${id(124)}', '${summaryHash}', 'example.v1', 'available', 'An email without a sender.', '{"model":"example-model"}', '2025-01-08'),
 ('${id(125)}', '${summaryHash}', 'example.v1', 'unavailable', null, '{"reason":"generation_failed"}', '2025-01-09');
insert into ops.requirement_reply_proposal values ('${id(122)}', '${id(120)}', '${id(52)}', '2025-01-06');
insert into public.email_proposal (id, kind, activity_id, evidence_quote, owner, confidence, created_by, draft_subject, draft_body)
 values ('${id(123)}', 'reply_draft', '${id(120)}', 'Example asks to tour', 'partner_one', 0.9, '${id(3)}', 'Re: Example tour', 'Example reply');
insert into public.deal_note (id, deal_id, kind, text, actor_id, created_at) values
 ('${id(84)}', '${id(30)}', 'note', 'Example deal note', '${id(1)}', '2025-01-04');
insert into public.event (id, actor_id, verb, subject_type, subject_id, field, old_value, new_value, cause, occurred_at) values
 ('${id(93)}', '${id(1)}', 'add-deal-note', 'deal', '${id(30)}', 'note', null, '{"note": "Example deal note"}', 'human_stated', '2025-01-04'),
 ('${id(94)}', '${id(1)}', 'update-party', 'party', '${id(10)}', 'name', '{"name": "Example Clinic"}', '{"name": "Example Clinic Group"}', 'human_stated', '2024-01-15');
insert into public.lead_stage_move (id, lead_id, from_stage, to_stage, activity_id, evidence_ref, strength, status, created_by, created_at, reason) values
 ('${id(85)}', '${id(21)}', 'new', 'qualified', '${id(83)}', 'Example evidence', 'strong', 'applied', '${id(1)}', '2025-01-05', 'Example reason'),
 ('${id(92)}', '${id(21)}', 'qualified', 'outreach_active', '${id(83)}', 'Example reply', 'weak', 'proposed', '${id(3)}', '2025-01-06', 'Example proposal');
insert into public.candidate_pool (id, source, source_key, source_seq, source_row, name, score_basis, status, created_by, updated_by, created_at, updated_at) values
 ('${id(86)}', 'Example pool', 'key-86', 1, '{}', 'Example candidate', 'Example qualification', 'pool', '${id(1)}', '${id(1)}', '2025-01-01', '2025-01-02');
insert into public.lead_contact_draft (id, lead_id, party_id, owner_id, subject, body, scheduled_for, time_zone, created_by, created_at) values
 ('${id(87)}', '${id(21)}', '${id(14)}', '${id(1)}', 'Example subject', 'Example body', '2025-04-01', 'America/Chicago', '${id(1)}', '2025-01-01');
insert into public.next_action (id, subject_type, subject_id, owner_id, description, status, created_by) values
 ('${id(88)}', 'lead', '${id(21)}', '${id(3)}', 'Example step', 'open', '${id(1)}'),
 ('${id(89)}', 'deal', '${id(30)}', '${id(3)}', 'Example deal step', 'open', '${id(1)}'),
 ('${id(96)}', 'vendor', '${id(22)}', '${id(3)}', 'Example vendor step', 'open', '${id(1)}'),
 ('${id(97)}', 'client', '${id(20)}', '${id(3)}', 'Example cancelled step', 'dropped', '${id(1)}');
insert into ops.home_inbox_disposition (actor_id, item_id, disposition, snoozed_until, source_version, material_version, updated_at) values
 ('${id(1)}', 'next_action:${id(89)}', 'snoozed', '2026-12-01', '1', 'm', '2026-10-04'),
 ('${id(1)}', 'next_action:${id(96)}', 'settled', null, '1', 'm', '2026-10-04');
insert into public.deal_invoice_email (id, evidence_ref, from_address, deal_name, client_name, property_address, occurred_at, email_date, created_by, status,
 deal_id, prior_phase, phase_event_id, invoice_event_id, applied_at, applied_by, reason) values
 ('${id(90)}', 'local-mail:example-90', 'billing@example.test', 'Example clinic lease', 'Example Clinic Group', '100 Example Way',
 '2025-03-01T12:00:00Z', '2025-03-01', '${id(3)}', 'captured', null, null, null, null, null, null, null),
 ('${id(91)}', 'local-mail:example-91', 'billing@example.test', 'Example closed lease', 'Example Clinic Group', '100 Example Way',
 '2025-03-01T12:00:00Z', '2025-03-01', '${id(3)}', 'applied', '${id(34)}', 'negotiation', '${id(36)}', '${id(37)}', '2025-03-02T12:00Z', '${id(3)}', 'Example invoice');
insert into public.event (id, actor_id, verb, subject_type, subject_id, new_value, cause, occurred_at, sponsoring_human_slug)
 select ('00000000-0000-4000-8000-1' || right(id::text, 11))::uuid, '${id(3)}', 'record-deal-invoice', 'deal_invoice_email', id, jsonb_build_object('evidence_ref', evidence_ref, 'email_date', '2025-03-01'),
 'ingest_email', '2025-03-01T12:00:00Z', 'partner_one' from public.deal_invoice_email;
insert into ops.notification_preference (actor, device_opt_in, quiet_hours_start, quiet_hours_end, timezone, version) values
 ('${id(1)}', true, '22:00', '06:00', 'America/Chicago', 1);
insert into ops.home_waiting (actor_id, item_id, identity_kind, identity_id, reason, evidence, version, updated_at) values
 ('${id(1)}', 'next_action:${id(88)}', 'party', '${id(14)}', 'Example reply', '["Example evidence"]', 1, '2026-10-05');
insert into public.capture_session (id, nonce, device_id, actor_id, mode, started_at, consent_announced_at, session_token_hash, expires_at, state, state_at, post_call)
 values ('${id(95)}', 'nonce-95', 'phone-import', '${id(1)}', 'meeting', '2025-01-06', '2025-01-06', 'token-95', '2025-02-06', 'done', '2025-01-06', true);
insert into public.phone_call_session (id, owner_id, sha256, byte_count, duration_seconds, mime_type, started_at, consent_announced_at, projection)
 values ('${id(95)}', '${id(1)}', '${"7".repeat(64)}', 1000, 60, 'audio/mp4', '2025-01-06', '2025-01-06', '{"summary": "Example call summary", "decisions": [], "open_questions": []}');
insert into public.capture_post_call_candidate (session_id, idempotency_key, batch_hash, item_index, kind, deal_id, assignee_slug, action_description, evidence_quote, confidence)
 values ('${id(95)}', 'key-95', 'batch', 0, 'assigned_action', '${id(30)}', 'partner_one', 'Example action', 'Example quote', 0.9);
insert into ops.meeting (id, organization_tenant_id, source_system, native_id, native_id_epoch, activation_intent, title, started_by_actor, started_at)
 values ('${id(110)}', 'example-tenant', 'example-app', 'meeting-110', '1', 'one_tap_user_activation', 'Example planning meeting', '${id(1)}', '2023-01-01');
insert into ops.meeting_note (id, meeting_id, note_number, revision, body, author_actor, author_instance, created_at)
 values ('${id(111)}', '${id(110)}', 1, 1, 'Example planning note', '${id(1)}', 'example-device', '2023-01-01 01:00Z');
insert into public.email_proposal (id, kind, deal_id, activity_id, evidence_quote, task_text, next_date, owner, confidence, created_by)
 values ('${id(122)}', 'next_step', '${id(30)}', '${id(121)}', 'Example quote', 'Example email step', '2025-02-01', 'partner_one', 0.9, '${id(3)}');
insert into public.email_lead_exclusion (mailbox_owner, message_hash) values ('partner_one', '${"8".repeat(64)}');
insert into ops.meeting_action values ('${id(110)}', 1, 'proposed', 1, null, null, null, null, null, null);
insert into ops.meeting_action_revision values ('${id(112)}', '${id(110)}', 1, 1, 'Example planning action',
 '{"verb": "set-next-action", "args": {"ref": "${id(30)}", "description": "Example planning step"}}', 'tentative_discussion', 'participant', '${id(1)}', '2023-01-01 02:00Z');
`;

const { db, setup, cleanup } = copyTest();
const rows = async (sql: string) => (await db.query(sql)).rows;
const scripts = await Promise.all(order.map(([file]) => readSchema(file)));

// Each copy runs in its own owner transaction and ends with its correction list.
// A copy that runs twice in the order lists, the second time, what still waits after the copies between.
const runAll = async () => {
	const listed = new Map<string, unknown[][]>();
	for (const [i, [file, input = ""]] of order.entries()) {
		await db.query(
			"begin; select set_config('engine.job', 'old_system', true)",
		);
		await db.query(input);
		const result = await db.query(scripts[i] ?? "");
		assert.ok(Array.isArray(result));
		await db.query("commit");
		if (file === "copy-home-updates.sql") {
			assert.deepEqual(result.at(-2)?.rows, [
				{ kind: "old_work_alert", left_behind: "1" },
			]);
		}
		listed.set(file, result.at(-1)?.rows.map(Object.values) ?? []);
	}
	return [...listed].flatMap(([file, list]) =>
		list.map((row) => [file, ...row]),
	);
};

// Every row of every table in the new schema, change history included.
const everything = async () => {
	const tables = await rows(
		"select table_name from information_schema.tables where table_schema = 'next' and table_type = 'BASE TABLE' order by 1",
	);
	const all: Record<string, unknown> = {};
	for (const { table_name } of tables)
		all[table_name] = (
			await rows(
				`select coalesce(jsonb_agg(t order by t::text), '[]') as rows from next."${table_name}" t`,
			)
		)[0]?.rows;
	return all;
};

let first: unknown[][];
before(async () => {
	await setup();
	await db.query(`begin; ${OLD} commit;`);
	await db.query(`insert into ops.client_portal (slug, deal_id, client_id, password_hash, created_at, updated_at)
		values ('example-clinic', '${id(30)}', '${id(20)}',
			public.crypt(encode(public.digest('a made-up password', 'sha256'), 'hex'), public.gen_salt('bf', 12)),
			'2025-02-02', '2025-02-03')`);
	first = await runAll();
});
after(cleanup);

const counts = async () =>
	Object.fromEntries(
		await Promise.all(
			Object.keys(copied).map(async (table) => [
				table,
				(await rows(`select count(*)::int as n from ${table}`))[0]?.n,
			]),
		),
	);
// Each table a copy writes holds what the snapshot gave it, so no copy passes by copying nothing.
const copied = {
	party: 8,
	party_email: 1,
	party_phone: 1,
	party_company: 1,
	party_role: 7,
	party_specialty: 1,
	deal_client_website: 1,
	client_vertical: 1,
	client_research: 6,
	client_research_fact: 11,
	specialty: 1,
	do_not_contact: 2,
	client: 2,
	national_account: 1,
	national_account_owner: 1,
	client_brand: 1,
	lead_lane: 1,
	market: 1,
	market_county: 1,
	territory: 1,
	territory_piece: 1,
	party_territory: 1,
	party_territory_review: 1,
	vendor_vertical: 1,
	vendor_loan_program: 1,
	deal: 2,
	deal_party: 4,
	deal_property: 1,
	deal_phase_change: 3,
	imported_deal_invoiced: 1,
	offer: 1,
	offer_claim: 1,
	claim_type: 1,
	party_link: 1,
	introduction: 1,
	property: 1,
	suite: 1,
	building_ownership: 1,
	lease: 1,
	lease_version: 1,
	lease_suite: 1,
	critical_date: 1,
	document: 3,
	party_document: 1,
	document_extraction: 1,
	commission: 2,
	commission_payment: 1,
	invoice_email: 2,
	space_need: 2,
	activity: 7,
	activity_about: 8,
	email: 2,
	email_summary: 4,
	email_document: 1,
	lead_stage_move: 1,
	proposal: 4,
	candidate: 1,
	lead_contact_draft: 1,
	next_step: 4,
	user_preference: 1,
	home_mark: 2,
	home_update: 1,
	imported_change: 5,
};
const corrections = [
	["copy-parties.sql", id(15), "party", "Example Removed", "deleted"],
	[
		"copy-markets.sql",
		"example-bay",
		"market_key",
		"example-bay",
		"no_alias_destination",
	],
	[
		"copy-markets.sql",
		"example-bay",
		"source",
		"Example review",
		"no_typed_destination",
	],
	["copy-leads-clients.sql", id(25), "client", id(20), "merged_client"],
	["copy-client-research.sql", id(153), "research", "client_role_not_copied"],
	["copy-client-research.sql", id(155), "research", "invalid_facts"],
	[
		"copy-client-research.sql",
		id(156),
		"individual_npi",
		"client_already_has_identity_fact",
	],
	[
		"copy-client-research.sql",
		id(157),
		"npi",
		"client_already_has_identity_fact",
	],
	["copy-client-research.sql", id(158), "npi", "no_identity_candidate"],
	["copy-deals.sql", id(34), "market", "Example Elsewhere", "unknown_market"],
	[
		"copy-leases.sql",
		id(51),
		"evidence",
		'{"source": "stated", "status": "legacy_unverified"}',
		"no_typed_destination",
	],
	["copy-deal-files.sql", id(50), "kind", "other", "kind_unclassified"],
	["copy-deal-files.sql", id(52), "kind", "other", "kind_unclassified"],
	["copy-activity.sql", id(166), "kind", "note", "imported_last_touch_stamp"],
	["copy-emails.sql", id(124), "sender", null, "no_message_id_or_sender"],
	[
		"copy-email-summaries.sql",
		id(124),
		"email_summary",
		`example.v1:${summaryHash}`,
		"email_not_copied",
	],
	[
		"copy-calls.sql",
		id(95),
		"recording",
		"7".repeat(64),
		"recording_not_copied",
	],
	["copy-meetings.sql", id(110), "activity", id(110), "about_nothing_copied"],
	[
		"copy-email-suggestions.sql",
		null,
		"message_hash",
		"8".repeat(64),
		"message_not_stored",
	],
	["copy-home-updates.sql", id(141), "deal_id", id(999), "deal_not_copied"],
	[
		"copy-home-updates.sql",
		id(141),
		"event_ref",
		id(130),
		"checklist_item_missing",
	],
	["copy-home-updates.sql", id(142), "user_id", id(3), "recipient_not_a_user"],
	[
		"copy-home-updates.sql",
		id(143),
		"event_ref",
		id(999),
		"checklist_item_missing",
	],
	["copy-home-updates.sql", id(144), "what", null, "blank_update"],
	[
		"copy-home-updates.sql",
		id(145),
		"read_at",
		"2025-01-02 00:00:00+00",
		"read_before_creation",
	],
	[
		"copy-home-updates.sql",
		id(146),
		"due_on",
		"2025-02-30",
		"checklist_due_date_missing_or_invalid",
	],
	["copy-change-history.sql", id(31), "phase", "field_has_no_mapping"],
	["copy-change-history.sql", id(35), "phase", "field_has_no_mapping"],
	["copy-change-history.sql", id(36), "phase", "field_has_no_mapping"],
	["copy-change-history.sql", id(37), "invoiced_on", "field_has_no_mapping"],
	[
		"copy-change-history.sql",
		id(130),
		"checklist_ping",
		"field_has_no_mapping",
	],
	[
		"copy-change-history.sql",
		id(140),
		"checklist_ping",
		"field_has_no_mapping",
	],
	[
		"copy-change-history.sql",
		"00000000-0000-4000-8000-100000000090",
		null,
		"field_has_no_mapping",
	],
	[
		"copy-change-history.sql",
		"00000000-0000-4000-8000-100000000091",
		null,
		"field_has_no_mapping",
	],
];

test("every copy runs in order on one snapshot and lists only the expected corrections", async () => {
	assert.deepEqual(first, corrections);
	assert.deepEqual(await counts(), copied);
	assert.deepEqual(
		await rows(`select city from party where id = '${id(11)}'`),
		[{ city: "Example City" }],
	);
	assert.deepEqual(
		await rows(`select w.deal_id, w.created_at::date::text, w.changed_at::date::text,
			w.password_hash = p.password_hash as same_verifier
			from deal_client_website w join ops.client_portal p using (slug)`),
		[
			{
				deal_id: id(30),
				created_at: "2025-02-02",
				changed_at: "2025-02-03",
				same_verifier: true,
			},
		],
	);
	assert.deepEqual(
		await rows(`select new_value ? 'password_hash' as exposed
			from change where table_name = 'deal_client_website'`),
		[{ exposed: false }],
	);
	assert.deepEqual(
		await rows(
			"select id, deal_id, user_id, checklist_item_ref, due_on::text, what, read_at::date::text from home_update",
		),
		[
			{
				id: id(131),
				deal_id: id(30),
				user_id: id(1),
				checklist_item_ref: "example-floor-plan",
				due_on: "2025-01-10",
				what: "Review the floor plan.",
				read_at: "2025-01-04",
			},
		],
	);
	assert.deepEqual(
		await rows("select invoiced_on::text from commission_payment"),
		[{ invoiced_on: "2025-03-01" }],
	);
	assert.deepEqual(
		await rows("select party_id, document_id from party_document"),
		[{ party_id: id(10), document_id: id(53) }],
	);
	assert.deepEqual(
		await rows(`select activity_id from proposal where id = '${id(122)}'`),
		[{ activity_id: id(120) }],
		"a step suggested from a row of an email copied without a Message-ID cites that email",
	);
	assert.deepEqual(
		await rows("select document_id, email_activity_id from email_document"),
		[{ document_id: id(52), email_activity_id: id(120) }],
		"a file names the email without a Message-ID it arrived with",
	);
	assert.deepEqual(
		(
			await rows(
				"select id, owner_party_id, resolution_reason from next_step order by id",
			)
		).map(Object.values),
		[
			[id(88), null, null],
			[id(89), id(1), null],
			[id(96), id(1), null],
			[id(97), id(2), "not recorded before this system"],
		],
	);
});

test("running every copy again changes no row or change history and lists the same corrections", async () => {
	const before = await everything();
	const again = await runAll();
	assert.deepEqual(await everything(), before);
	assert.deepEqual(again, corrections);
});

test("client research keeps named facts and follows the surviving client with its practice type", async () => {
	assert.deepEqual(
		await rows(
			`select party_id, vertical, subtype, created_at::date::text, changed_at::date::text, changed_by_user_id from client_vertical`,
		),
		[
			{
				party_id: id(10),
				vertical: "Dental",
				subtype: "Example subtype",
				created_at: "2024-01-01",
				changed_at: "2024-02-01",
				changed_by_user_id: id(1),
			},
		],
	);
	assert.deepEqual(
		await rows(`select r.id, r.party_id, r.kind, r.source, r.found, r.observed_at::date::text, r.expires_on::text,
			r.changed_by_user_id, jsonb_object_agg(f.field, f.value) as facts
			from client_research r join client_research_fact f on f.research_id = r.id
			where r.source <> 'found by research tool' group by r.id order by r.id`),
		[
			{
				id: id(150),
				party_id: id(10),
				kind: "research_note",
				source: "https://example.test/research",
				found: true,
				observed_at: "2025-01-06",
				expires_on: "2027-01-06",
				changed_by_user_id: id(1),
				facts: { finding: "Example finding", evidence: { pages: [1, 2] } },
			},
			{
				id: id(154),
				party_id: id(10),
				kind: "entity_filing",
				source: "Example registry locator",
				found: false,
				observed_at: "2025-01-07",
				expires_on: null,
				changed_by_user_id: id(1),
				facts: { searched_for: "Example filing" },
			},
		],
	);
});

test("identity candidates preserve their locators and keep numeric NPIs as digits", async () => {
	assert.deepEqual(
		await rows(`select f.field, f.value, locator.value as locator from client_research r
			join client_research_fact f on f.research_id = r.id and f.field = r.kind
			left join client_research_fact locator on locator.research_id = r.id and locator.field = 'locator'
			where r.party_id = '${id(10)}' and r.source = 'found by research tool' and r.found
			order by f.field`),
		[
			{
				field: "address",
				value: { street: "1 Example Place" },
				locator: "Example source",
			},
			{
				field: "npi",
				value: { organisation_npi: "9000000023" },
				locator: "Example registry entry 23",
			},
			{
				field: "social",
				value: { instagram: "https://social.example/example" },
				locator: "Example source",
			},
			{
				field: "website",
				value: { website: "https://office.example" },
				locator: "https://office.example/about",
			},
		],
	);
	assert.deepEqual(await rows(`select npi from party where id = '${id(10)}'`), [
		{ npi: "9000000015" },
	]);
});

test("a practice type copied before subtypes were supported picks up its subtype", async () => {
	await db.query("begin");
	try {
		await db.query(`select set_config('engine.job', 'old_system', true);
			update client_vertical set subtype = null where party_id = '${id(10)}'`);
		await db.query(await readSchema("copy-client-research.sql"));
		assert.deepEqual(await rows("select subtype from client_vertical"), [
			{ subtype: "Example subtype" },
		]);
	} finally {
		await db.query("rollback");
	}
});

test("an unmapped copy leaves the client without a practice type", async () => {
	await db.query("begin");
	try {
		await db.query(`set local engine.job = 'old_system';
			delete from client_vertical where party_id = '${id(10)}';
			update public.client set vertical = 'Example education' where id in ('${id(20)}', '${id(25)}');`);
		await db.query(await readSchema("copy-client-research.sql"));
		assert.deepEqual(await rows("select vertical from client_vertical"), []);
	} finally {
		await db.query("rollback");
	}
});

test("conflicting practice types wait without replacing a copied value", async () => {
	await db.query("begin");
	try {
		await db.query(
			`update public.client set vertical = 'Optometry' where id = '${id(25)}'`,
		);
		const result = await db.query(await readSchema("copy-client-research.sql"));
		assert.ok(Array.isArray(result));
		assert.deepEqual(
			result
				.at(-1)
				?.rows.filter((row: { field: string }) => row.field === "vertical")
				.map(Object.values),
			[
				[id(20), "vertical", "conflicting_verticals"],
				[id(25), "vertical", "conflicting_verticals"],
				[id(25), "vertical", "existing_vertical_differs"],
			],
		);
		assert.deepEqual(await rows("select vertical from client_vertical"), [
			{ vertical: "Dental" },
		]);
	} finally {
		await db.query("rollback");
	}
});

test("conflicting source subtypes are listed while the shared practice type copies", async () => {
	await db.query("begin");
	try {
		await db.query(`select set_config('engine.job', 'old_system', true);
			delete from client_vertical where party_id = '${id(10)}';
			update public.client set subtype = 'Example different subtype' where id = '${id(25)}'`);
		const result = await db.query(await readSchema("copy-client-research.sql"));
		assert.ok(Array.isArray(result));
		assert.deepEqual(
			result
				.at(-1)
				?.rows.filter((row: { field: string }) => row.field === "subtype"),
			[
				{ old_id: id(20), field: "subtype", reason: "conflicting_subtypes" },
				{ old_id: id(25), field: "subtype", reason: "conflicting_subtypes" },
			],
		);
		assert.deepEqual(
			await rows("select vertical, subtype from client_vertical"),
			[{ vertical: "Dental", subtype: null }],
		);
	} finally {
		await db.query("rollback");
	}
});

test("a different already-copied subtype is listed and kept", async () => {
	await db.query("begin");
	try {
		await db.query(
			`update public.client set subtype = 'Example different subtype' where id = '${id(20)}'`,
		);
		const result = await db.query(await readSchema("copy-client-research.sql"));
		assert.ok(Array.isArray(result));
		assert.deepEqual(
			result
				.at(-1)
				?.rows.filter((row: { field: string }) => row.field === "subtype"),
			[
				{
					old_id: id(20),
					field: "subtype",
					reason: "existing_subtype_differs",
				},
			],
		);
		assert.deepEqual(await rows("select subtype from client_vertical"), [
			{ subtype: "Example subtype" },
		]);
	} finally {
		await db.query("rollback");
	}
});

test("email results retain their original record and the newest available text becomes current", async () => {
	assert.deepEqual(
		await rows(`select s.source_activity_id, s.source_hash, s.activity_id,
			(s.status, s.text, s.provenance, s.recorded_at) is not distinct from
			(m.status, m.text, m.provenance, m.updated_at) as unchanged
			from email_summary s join public.email_message_summary m
			on (s.source_activity_id, s.source_hash, s.generator_version) = (m.activity_id, m.source_hash, m.generator_version)
			order by s.source_activity_id, s.source_hash`),
		[
			{
				source_activity_id: id(120),
				source_hash: summaryHash,
				activity_id: id(120),
				unchanged: true,
			},
			{
				source_activity_id: id(120),
				source_hash: newerSummaryHash,
				activity_id: id(120),
				unchanged: true,
			},
			{
				source_activity_id: id(121),
				source_hash: summaryHash,
				activity_id: id(120),
				unchanged: true,
			},
			{
				source_activity_id: id(125),
				source_hash: summaryHash,
				activity_id: id(125),
				unchanged: true,
			},
		],
	);
	assert.deepEqual(
		await rows("select activity_id, text from email_current_summary"),
		[{ activity_id: id(120), text: "The sender asks to tour on Friday." }],
	);
});

test("a changed source result is listed and the first copied result stays", async () => {
	await db.query("begin");
	try {
		await db.query(
			`update public.email_message_summary set text = 'The sender wants to reschedule.'
			where activity_id = $1 and source_hash = $2`,
			[id(120), newerSummaryHash],
		);
		const results = await db.query(
			await readSchema("copy-email-summaries.sql"),
		);
		assert.ok(Array.isArray(results));
		assert.deepEqual(results.at(-1)?.rows, [
			{
				old_id: id(120),
				field: "email_summary",
				value: `example.v1:${newerSummaryHash}`,
				reason: "summary_copy_conflict",
			},
			{
				old_id: id(124),
				field: "email_summary",
				value: `example.v1:${summaryHash}`,
				reason: "email_not_copied",
			},
		]);
		assert.deepEqual(await rows("select text from email_current_summary"), [
			{ text: "The sender asks to tour on Friday." },
		]);
	} finally {
		await db.query("rollback");
	}
});

test("an email with a stored summary cannot be deleted", async () => {
	await db.query("begin");
	try {
		await db.query(`select set_config('engine.job', 'old_system', true);
			insert into activity (id, kind, happened_at) values ('${id(126)}', 'email', '2025-01-06');
			insert into activity_about (activity_id, deal_id) values ('${id(126)}', '${id(30)}');
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${id(126)}', '<example-summary@example.com>', 'doctor@example.com', 'Example subject', 'Example body');
			insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, provenance, recorded_at)
			values ('${id(126)}', '${id(126)}', '${summaryHash}', 'example.v1', 'unavailable', '{"reason":"empty_message"}', '2025-01-06');
			set constraints all immediate;`);
		await assert.rejects(
			db.query("delete from email where activity_id = $1", [id(126)]),
			{ code: "23503", constraint: "email_summary_activity_id_fkey" },
		);
	} finally {
		await db.query("rollback");
	}
});

test("imported history excludes the invoice event represented by a copied payment change", async () => {
	assert.deepEqual(
		await rows(`select item ->> 'id' as id
			from jsonb_array_elements(everything_about_deal('${id(34)}')->'imported_deal_history') item
			where item ->> 'id' = '${id(37)}'`),
		[],
	);
});
