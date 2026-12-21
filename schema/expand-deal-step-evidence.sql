\set ON_ERROR_STOP on
set lock_timeout = '1s';

-- An interrupted concurrent build can leave an invalid index under this name.
select 'drop index concurrently next.document_step_evidence_by_deal'
from pg_index
where indexrelid = to_regclass('next.document_step_evidence_by_deal') and not indisvalid
\gexec

create index concurrently if not exists document_step_evidence_by_deal on next.document (deal_id)
	where kind in ('loi', 'counter', 'lease', 'amendment');

reset lock_timeout;

begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create or replace function deal_step_evidence(wanted_deal uuid)
returns table (todo_key text, source_kind text, source_id text, occurred_on date, detail text)
language sql stable security definer
set search_path = pg_catalog, next, pg_temp
begin atomic
	with payments as (
		select id, amount, received_on from commission_payment where deal_id = wanted_deal
	), paid as (
		select p.id, p.received_on, count(*) over () as installment_count
		from payments p
		where exists (
			select from commission c where c.deal_id = wanted_deal and c.gross = (select sum(amount) from payments)
		) and not exists (
			select from payments unpaid where received_on is null or not isfinite(received_on)
		)
	), leases as (
		select l.id, l.lease_id, l.executed_on, l.commencement_on, l.expiration_on, doc.name
		from current_lease l join document doc on doc.id = l.document_id
		where l.deal_id = wanted_deal
	), tours as (
		select t.id, t.planned_on, t.completed_activity_id from tour_plan t
		where t.deal_id = wanted_deal and t.cancelled_at is null
	)
	select evidence.todo_key, evidence.source_kind, evidence.source_id, evidence.occurred_on, evidence.detail
	from (
		select 'executed_lease', 'current_lease', l.id::text, l.executed_on, l.name
		from leases l where isfinite(l.executed_on)
		union all
		select 'commencement_letter', 'current_lease', l.id::text, l.commencement_on, l.name
		from leases l where isfinite(l.commencement_on)
		union all
		select 'commencement_letter', 'critical_date', d.id::text, d.due_on, 'Commencement date confirmed'
		from critical_date d where d.deal_id = wanted_deal and d.kind = 'lease_commencement'
			and d.status in ('open', 'done', 'passed') and d.confirmed_at is not null
		union all
		select 'expiration_recorded', 'current_lease', l.id::text,
			(select (min(v.created_at) at time zone 'America/Chicago')::date from lease_version v where v.lease_id = l.lease_id),
			l.name
		from leases l where isfinite(l.expiration_on)
		union all
		select 'invoice_recorded', 'deal_invoice',
			case when i.payment_id is not null then i.payment_id::text else i.source_ref end, i.invoiced_on,
			case i.source_kind when 'imported' then 'Imported invoice date' else 'Installment invoice' end
		from deal_invoice i where i.deal_id = wanted_deal and isfinite(i.invoiced_on)
		union all
		select 'commission_received', 'commission_payment', p.id::text, p.received_on,
			case when p.installment_count = 1 then 'Commission payment received'
				else p.installment_count || ' commission payments received' end
		from paid p
		union all
		select 'plan_tour_route', 'tour_plan', t.id::text, t.planned_on, 'Tour route planned'
		from tours t where exists (select from tour_stop s where s.tour_plan_id = t.id)
		union all
		select 'tour_notes', 'tour_activity', a.id::text,
			(a.happened_at at time zone 'America/Chicago')::date, 'Tour completed'
		from tours t join activity a on a.id = t.completed_activity_id
		where exists (select from activity_about ab where ab.activity_id = a.id and ab.deal_id = wanted_deal)
		union all
		select case when exists (select from deal_party dp where dp.deal_id = wanted_deal
				and dp.party_id = i.vendor_id and dp.role = 'lender')
			then 'introduce_lenders' else 'vendor_introductions' end,
			'introduction', i.id::text, i.introduced_on, 'Introduction confirmed'
		from introduction i where i.deal_id = wanted_deal and i.confirmed
		union all
		select 'business_terms', 'offer_round', o.id::text,
			(o.offered_at at time zone 'America/Chicago')::date, 'Accepted offer round'
		from offer o where o.deal_id = wanted_deal and o.status = 'accepted'
		union all
		select proof.todo_key, 'offer_round', o.id::text,
			(o.offered_at at time zone 'America/Chicago')::date, proof.detail
		from offer o cross join lateral (values
			('loi_submission', 'Offer submitted', true),
			('loi_grid', 'Offer negotiation recorded', o.round >= 2 or o.answers_round is not null
				or o.status in ('countered', 'accepted'))
		) proof(todo_key, detail, applies)
		where o.deal_id = wanted_deal and o.status <> 'withdrawn' and proof.applies
		union all
		select case d.kind when 'loi' then 'loi_submission' when 'counter' then 'loi_grid' else 'contract_draft' end,
			'document', d.id::text, (d.created_at at time zone 'America/Chicago')::date, d.name
		from document d where d.deal_id = wanted_deal and d.kind in ('loi', 'counter', 'lease', 'amendment')
		union all
		select 'attorney_comments', 'document_comment', c.id::text,
			(c.created_at at time zone 'America/Chicago')::date, 'Document comment recorded'
		from deal_document_comment c where c.deal_id = wanted_deal
		union all
		select 'market_survey', 'portal_release', r.id::text,
			(r.released_at at time zone 'America/Chicago')::date, 'Property released to client'
		from portal_release r
		where r.deal_id = wanted_deal and r.kind = 'property' and r.withdrawn_at is null and r.subject_id is not null
		union all
		select 'market_survey', 'portal_release', r.id::text,
			(r.released_at at time zone 'America/Chicago')::date, 'Website released to client'
		from portal_release r
		join deal_client_website w on (w.slug, w.deal_id) = (r.website_slug, r.deal_id)
		join deal_client_website_revision v on (v.slug, v.revision) = (w.slug, r.website_revision)
		where r.deal_id = wanted_deal and r.kind = 'website_revision' and r.withdrawn_at is null and v.published_at is not null
		union all
		select cp.todo_key, 'call_report', cp.activity_id::text,
			(a.happened_at at time zone 'America/Chicago')::date, 'Call with consent and a named purpose'
		from call_purpose cp join activity a on a.id = cp.activity_id
		where cp.deal_id = wanted_deal
			and exists (select from activity_about ab where ab.activity_id = cp.activity_id and ab.deal_id = cp.deal_id)
	) evidence(todo_key, source_kind, source_id, occurred_on, detail)
	order by evidence.todo_key, evidence.occurred_on nulls last, evidence.source_kind, evidence.source_id;
end;

revoke all on function deal_step_evidence(uuid) from public;
grant execute on function deal_step_evidence(uuid) to engine, engine_reader;

commit;
