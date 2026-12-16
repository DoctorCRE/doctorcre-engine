begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = 'old_system';
set local engine.user_id = '';

create or replace function workflow_baseline()
returns table (todo_key text, phase text, label text, templates text[], completion_mode text, placement integer)
language sql immutable
begin atomic
	select * from (values
		('representation', 'research', 'Signed representation agreement', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('requirements', 'research', 'Completed intake and requirements', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('current_lease_abstraction', 'research', 'Current lease abstraction', array['renewal']::text[], 'evidence', 3),
		('purchase_lease_analysis', 'research', 'Purchase versus lease analysis', array['purchase']::text[], 'evidence', 4),
		('financing_prework', 'research', 'Lender and financing pre-work', array['purchase']::text[], 'evidence', 5),
		('market_survey', 'site_selection', 'Market survey and alternatives', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('tour_notes', 'site_selection', 'Tours and tour notes', array['lease', 'purchase']::text[], 'evidence', 2),
		('renewal_analysis', 'site_selection', 'Renewal versus relocation analysis', array['renewal']::text[], 'evidence', 3),
		('loi_submission', 'negotiation', 'RFP / LOI versions and submission', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('loi_grid', 'negotiation', 'Live terms comparison and counters', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('business_terms', 'negotiation', 'Agreed business terms', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 3),
		('contract_draft', 'legal', 'Lease / PSA draft to attorney', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('attorney_comments', 'legal', 'Attorney review and comments', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('legal_review', 'legal', 'Healthcare lease review', array['lease', 'renewal']::text[], 'evidence', 3),
		('ti_scope', 'legal', 'TI scope and bids versus allowance', array['lease', 'renewal']::text[], 'evidence', 4),
		('earnest_money', 'legal', 'Earnest money / escrow', array['purchase']::text[], 'evidence', 5),
		('title_commitment', 'legal', 'Title commitment and review', array['purchase']::text[], 'evidence', 6),
		('inspections', 'legal', 'Client inspections and objections', array['purchase']::text[], 'evidence', 7),
		('survey', 'legal', 'ALTA survey', array['purchase']::text[], 'evidence', 8),
		('environmental', 'legal', 'Environmental review and Phase I / II as needed', array['purchase']::text[], 'evidence', 9),
		('insurance_restrictions', 'legal', 'Insurance, restrictions and seller documents', array['purchase']::text[], 'evidence', 10),
		('appraisal', 'legal', 'Appraisal', array['purchase']::text[], 'evidence', 11),
		('financing_commitment', 'legal', 'Financing commitment', array['purchase']::text[], 'evidence', 12),
		('critical_dates_document', 'legal', 'Attorney critical dates document', array['purchase']::text[], 'evidence', 13),
		('commission_agreement', 'legal', 'Seller commission agreement', array['purchase']::text[], 'evidence', 14),
		('feasibility', 'legal', 'Soil and site feasibility', array[]::text[], 'evidence', 15),
		('entitlements', 'legal', 'Plans, utilities and city approvals', array[]::text[], 'evidence', 16),
		('executed_lease', 'closing', 'Executed lease / amendment', array['lease', 'renewal']::text[], 'evidence', 1),
		('purchase_close', 'closing', 'Purchase closing and executed documents', array['purchase']::text[], 'evidence', 2),
		('commencement_letter', 'closing', 'Commencement letter and possession dates', array['lease', 'renewal']::text[], 'evidence', 3),
		('executed_comp', 'closing', 'Executed comp', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'partner_checked', 4),
		('expiration_recorded', 'closing', 'Lease expiration for renewal', array['lease', 'renewal']::text[], 'evidence', 5),
		('entity_structure', 'closing', 'Entity / lease-back structure for CPA', array['purchase']::text[], 'evidence', 6),
		('move_in', 'closing', 'Move-in', array['lease']::text[], 'partner_checked', 7),
		('check_in_90_day', 'closing', '90-day check-in', array['lease']::text[], 'partner_checked', 8),
		('invoice_recorded', 'closed', 'Invoice', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('commission_received', 'closed', 'Commission received', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('testimonial_request', 'closed', 'Ask client for testimonial', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'partner_checked', 3),
		('referral_thank_you', 'closed', 'Thank referral source', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'partner_checked', 4)
	) baseline;
end;
alter function workflow_baseline() set search_path = pg_catalog, next, pg_temp;

create or replace function check_deal_plan_todo() returns trigger
language plpgsql as $$
declare
	deal_kind text;
	deal_reason text;
	workflow text;
	todos text[];
begin
	if tg_table_name = 'deal' then
		deal_kind := new.kind;
		deal_reason := new.reason;
		select array_agg(todo) into todos from deal_plan_date where deal_id = new.id and target_on is not null;
	else
		if tg_op = 'UPDATE' and new.target_on is null and (new.deal_id, new.todo) = (old.deal_id, old.todo) then
			return null;
		end if;
		-- A row lock alone lets a workflow edit use an older snapshot of its dates.
		-- This no-op write creates a new row version without restamping the deal.
		update deal d set kind = d.kind where d.id = new.deal_id
			returning d.kind, d.reason into deal_kind, deal_reason;
		todos := array[new.todo];
	end if;
	workflow := case when deal_reason = 'renewal' then 'renewal'
		when deal_kind in ('lease', 'renewal', 'purchase', 'land') then deal_kind
		when deal_kind is null and deal_reason in ('start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
		else 'fallback' end;
	if exists (
		select from unnest(todos) as date_todo(todo)
		where not exists (
			select from (values
				(array['lease', 'renewal', 'purchase', 'land'], array[
					'representation', 'requirements', 'market_survey', 'loi_submission', 'loi_grid', 'business_terms',
					'contract_draft', 'attorney_comments', 'executed_comp', 'invoice_recorded', 'commission_received']),
				(array['lease', 'renewal', 'purchase', 'land', 'fallback'], array['testimonial_request', 'referral_thank_you']),
				(array['lease', 'purchase', 'land'], array['tour_notes']),
				(array['lease', 'renewal'], array['legal_review', 'ti_scope', 'executed_lease', 'commencement_letter', 'expiration_recorded']),
				(array['lease'], array['move_in', 'check_in_90_day']),
				(array['renewal'], array['current_lease_abstraction', 'renewal_analysis']),
				(array['purchase', 'land'], array[
					'purchase_lease_analysis', 'financing_prework', 'earnest_money', 'title_commitment', 'inspections',
					'survey', 'environmental', 'insurance_restrictions', 'appraisal', 'financing_commitment',
					'critical_dates_document', 'commission_agreement', 'purchase_close', 'entity_structure']),
				(array['land'], array['feasibility', 'entitlements'])
			) as checklist(kinds, slugs)
			where workflow = any(kinds) and date_todo.todo = any(slugs)
		)
	) then
		raise exception 'a plan date belongs to a to-do in the deal''s workflow'
			using errcode = 'check_violation', constraint = 'deal_plan_date_workflow_todo';
	end if;
	return null;
end $$;
alter function check_deal_plan_todo() set search_path = next, pg_temp;

insert into todo (key, completion_mode)
select todo_key, completion_mode from workflow_baseline()
where todo_key in ('testimonial_request', 'referral_thank_you')
on conflict (key) do nothing;

do $$
declare
	seeded uuid;
	prior knowledge_revision;
	next_version integer;
	follow_up record;
begin
	for seeded in
		select w.id from workflow w join knowledge_item i on i.id = w.id
		where (w.deal_kind, w.selector) in (
			('lease', 'standard'), ('purchase', 'standard'), ('lease', 'renewal'), ('other', 'fallback')
		)
		order by w.id for update of i
	loop
		-- Draft as the migration job so the existing revision guard protects pending partner work.
		perform set_config('engine.user_id', '', true);
		perform set_config('engine.job', 'old_system', true);
		select * into prior from live_knowledge_revision(seeded);
		if not found or 2 = (
			select count(*) from playbook_step
			where (workflow_id, version) = (seeded, prior.version)
				and todo_key in ('testimonial_request', 'referral_thank_you')
		) then continue; end if;

		insert into knowledge_revision (item_id, title, notes, measure, unit, amount, upper_amount, denominator,
			denominator_unit, age_band, vendor_party_id, loan_program, expires_on, gate_on, playbook_gates)
		values (seeded, prior.title, prior.notes, prior.measure, prior.unit, prior.amount, prior.upper_amount,
			prior.denominator, prior.denominator_unit, prior.age_band, prior.vendor_party_id, prior.loan_program,
			prior.expires_on, prior.gate_on, prior.playbook_gates)
		returning version into next_version;

		insert into knowledge_revision_topic (item_id, version, topic)
		select item_id, next_version, topic from knowledge_revision_topic
		where (item_id, version) = (seeded, prior.version);

		insert into knowledge_source (item_id, version, observed_on, locator, document_id, activity_id, deal_id)
		select item_id, next_version, observed_on, locator, document_id, activity_id, deal_id from knowledge_source
		where (item_id, version) = (seeded, prior.version);

		insert into knowledge_supersession (item_id, version, supersedes_item_id)
		select item_id, next_version, supersedes_item_id from knowledge_supersession
		where (item_id, version) = (seeded, prior.version);

		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common, notes,
			owner_role, track, subtasks, coaching, resources)
		select workflow_id, next_version, todo_key, phase, position, label, common, notes,
			owner_role, track, subtasks, coaching, resources
		from playbook_step where (workflow_id, version) = (seeded, prior.version);

		insert into knowledge_scope (item_id, version, deal_kind, practice_type, practice_stage,
			market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept)
		select item_id, next_version, deal_kind, practice_type, practice_stage,
			market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept
		from knowledge_scope where (item_id, version) = (seeded, prior.version);

		for follow_up in
			select b.* from workflow_baseline() b
			where b.todo_key in ('testimonial_request', 'referral_thank_you')
				and not exists (
					select from playbook_step s where (s.workflow_id, s.version, s.todo_key) =
						(seeded, next_version, b.todo_key)
				)
			order by b.placement
		loop
			insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
			select seeded, next_version, follow_up.todo_key, follow_up.phase,
				case when bool_or(s.position = follow_up.placement) then greatest(max(s.position), 4) + 1
					else follow_up.placement end,
				follow_up.label, true
			from playbook_step s
			where (s.workflow_id, s.version, s.phase) = (seeded, next_version, follow_up.phase);
		end loop;

		perform set_config('engine.job', '', true);
		perform set_config('engine.user_id', prior.approved_by_user_id::text, true);
		perform decide_knowledge_revision(seeded, next_version, 'draft', 'proposed');
		perform decide_knowledge_revision(seeded, next_version, 'proposed', 'approved', prior.effective_on, prior.last_checked_on);
	end loop;
end $$;

commit;
