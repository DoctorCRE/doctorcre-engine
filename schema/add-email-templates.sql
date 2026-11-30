begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- The brokerage's standard client emails. Template text stays out of this repo; scripts/load-email-templates.ts loads it.
create table if not exists email_template (
	key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
	name text not null check (name ~ '\S')
);

-- When Doc drafts each template, and for whom. Stored only; firing on phase events is #1652.
create table if not exists email_template_trigger (
	template_key text primary key references email_template,
	phase text check (phase in ('pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed')),
	event text check (event ~ '^[a-z][a-z0-9_]*$'),
	deal_kind text check (deal_kind in ('lease', 'purchase')),
	recipients text[] not null check (cardinality(recipients) between 1 and 2 and recipients
		<@ array['client', 'vendor', 'landlord_or_seller_broker', 'closing_agent', 'event_contact']),
	copies text[] not null default '{}' check (copies <@ array['deal_partner']),
	constraint email_template_trigger_when check (num_nonnulls(phase, event) > 0)
);

-- One wording of a template for one combination of deal facts. An empty fact fits every deal.
create table if not exists email_template_variant (
	id uuid primary key default gen_random_uuid(),
	template_key text not null references email_template,
	property_type text check (property_type in ('building', 'condo', 'land')),
	financing text check (financing in ('financed', 'cash')),
	space text check (space in ('existing', 'new_construction')),
	tone text check (tone in ('warm', 'cold')),
	source_file text not null check (source_file ~ '^[^/\\]+\.emltpl$'),
	constraint email_template_variant_once unique nulls not distinct (template_key, property_type, financing, space, tone)
);

-- A variant's subject and body in order: plain text, a FILL slot naming what fills it, or a CHOOSE between options.
create table if not exists email_template_part (
	variant_id uuid not null references email_template_variant on delete cascade,
	field text not null check (field in ('subject', 'body')),
	position integer not null check (position >= 0),
	kind text not null check (kind in ('text', 'fill', 'choose')),
	text text,
	label text,
	fills_from text check (fills_from ~ '^(deal\.(name|property_address|partner_name)|party\.[a-z][a-z0-9_]*\.(name|first_name|email)|date\.[a-z][a-z0-9_]*)$'),
	options text[],
	primary key (variant_id, field, position),
	constraint email_template_part_shape check (coalesce(case kind
		when 'text' then text <> '' and num_nulls(label, fills_from, options) = 3
		when 'fill' then label ~ '\S' and text is null and options is null
		when 'choose' then cardinality(options) >= 2 and array_ndims(options) = 1
			and array_position(options, null) is null and num_nulls(text, label, fills_from) = 3
	end, false))
);

insert into email_template (key, name) values
	('agency_follow_up', 'Agency agreement follow-up'),
	('vendor_meeting_request', 'Vendor meeting request'),
	('vendor_introduction', 'Vendor introduction'),
	('rfp_loi', 'RFP / LOI'),
	('financials', 'Financials (PFS)'),
	('due_diligence_timeline', 'Due diligence timeline'),
	('lease_execution', 'Lease execution'),
	('closing_documents', 'Closing documents'),
	('closing_statement', 'Closing statement to client'),
	('testimonial_request', 'Testimonial request'),
	('lease_renewal', 'Lease renewal'),
	('estoppel_certificate', 'Estoppel certificate'),
	('speaking_opportunities', 'Speaking opportunities')
on conflict (key) do nothing;

insert into email_template_trigger (template_key, phase, event, deal_kind, recipients, copies) values
	('agency_follow_up', 'research', 'representation_agreement_sent', null, '{client}', '{}'),
	('vendor_meeting_request', null, 'partner_asks_to_meet_vendor', null, '{vendor}', '{}'),
	('vendor_introduction', null, 'vendor_added_to_deal', null, '{client,vendor}', '{}'),
	('rfp_loi', 'negotiation', null, null, '{landlord_or_seller_broker}', '{}'),
	('financials', 'negotiation', 'landlord_asks_for_financials', null, '{client}', '{}'),
	('due_diligence_timeline', 'due_diligence', null, 'purchase', '{client}', '{deal_partner}'),
	('lease_execution', 'closing', 'attorney_clears_lease', 'lease', '{client}', '{}'),
	('closing_documents', 'closing', null, null, '{closing_agent}', '{}'),
	('closing_statement', null, 'closing_statement_arrives', null, '{client}', '{}'),
	('testimonial_request', 'closed', null, null, '{client}', '{}'),
	('lease_renewal', null, 'lease_end_in_renewal_window', null, '{client}', '{}'),
	('estoppel_certificate', null, 'client_forwards_estoppel_request', null, '{client}', '{}'),
	('speaking_opportunities', null, 'on_request', null, '{event_contact}', '{}')
on conflict (template_key) do update
set phase = excluded.phase, event = excluded.event, deal_kind = excluded.deal_kind,
	recipients = excluded.recipients, copies = excluded.copies
where (email_template_trigger.phase, email_template_trigger.event, email_template_trigger.deal_kind,
	email_template_trigger.recipients, email_template_trigger.copies)
	is distinct from (excluded.phase, excluded.event, excluded.deal_kind, excluded.recipients, excluded.copies);

revoke all on email_template, email_template_trigger, email_template_variant, email_template_part from public;
grant select on email_template, email_template_trigger, email_template_variant, email_template_part to engine, engine_reader;

commit;
