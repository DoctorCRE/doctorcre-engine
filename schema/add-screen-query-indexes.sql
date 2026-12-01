begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Project columns directly so PostgreSQL can push predicates through security_barrier and skip next_step when unused.
create or replace view next_partner.home_update with (security_barrier = true) as
	select u.id, u.user_id, u.deal_id, u.kind,
		case when u.checklist_item_ref like 'deal-item:%' then
			case when exists (
				select from next_step s
				where s.deal_id = u.deal_id and 'deal-item:' || s.id = u.checklist_item_ref
			) then u.what
			else 'A deal checklist item is due. Open the deal checklist for details.' end
		else u.what end as what,
		u.checklist_item_ref, u.due_on, u.property_id, u.created_at, u.held_until, u.read_at,
		u.changed_by_user_id, u.changed_by_job, u.changed_for_user_id, u.changed_at,
		u.lead_id, u.vendor_id, u.doc_conversation_id, u.doc_turn_id, u.doc_child_job_id,
		u.event_key, u.lead_role, u.vendor_role
	from home_update u
	where u.user_id = nullif(current_setting('engine.user_id', true), '')::uuid;

-- Screen query indexes for Deals, Home, Updates, Calendar, and Doc queues.
create index if not exists activity_about_by_deal on activity_about (deal_id, activity_id)
	where deal_id is not null;
create index if not exists next_step_by_deal on next_step (deal_id)
	where deal_id is not null;
create index if not exists next_step_by_owner_status on next_step (owner_party_id, status);
create index if not exists proposal_by_deal_status on proposal (deal_id, status)
	where deal_id is not null;
create index if not exists proposal_by_next_step on proposal (next_step_id)
	where next_step_id is not null;
create index if not exists critical_date_by_deal on critical_date (deal_id);
create index if not exists home_update_user_feed on home_update (user_id, created_at desc, id);
create index if not exists change_changed_at on change (changed_at desc, id desc);
create index if not exists imported_change_changed_at on imported_change (changed_at desc, id desc);
create index if not exists change_record_deal on change (table_name, (record ->> 'deal_id'))
	where (record ->> 'deal_id') is not null;
create index if not exists doc_turn_active_by_owner on doc_turn (owner_user_id, state)
	where state in ('queued', 'working', 'waiting');
create index if not exists doc_judgment_job_active_by_owner on doc_judgment_job (owner_user_id, state)
	where state in ('queued', 'working');

commit;
