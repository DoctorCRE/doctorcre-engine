begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_skill_session
	drop constraint if exists doc_skill_session_record,
	add constraint doc_skill_session_record check (
		num_nonnulls(deal_id, lead_id, vendor_id) = 1 and (
			(skill in ('client_website', 'requirement_email', 'compare_lois', 'catch_me_up') and deal_id is not null)
			or (skill = 'lead_outreach' and lead_id is not null)
			or (skill = 'vendor_outreach' and vendor_id is not null)
		)
	);

commit;
