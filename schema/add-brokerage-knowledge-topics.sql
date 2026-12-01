-- Doc's knowledge topics: the four workflow topics and the brokerage topics the offline knowledge copy uses. Safe to rerun.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = 'old_system';
set local engine.user_id = '';

insert into knowledge_topic as saved (slug, label) values
	('deal_workflow', 'Deal workflow'), ('deal_follow_up', 'Deal follow-up'),
	('email_reply', 'Email reply'), ('email_filing', 'Email filing'),
	('prospecting', 'Prospecting'), ('client_intake', 'Client intake'), ('site_selection', 'Site selection'),
	('negotiation', 'Negotiation'), ('lease_terms', 'Lease terms'), ('purchase_and_ground_up', 'Purchase and ground-up'),
	('financing', 'Financing'), ('legal_and_due_diligence', 'Legal and due diligence'),
	('vendor_relationships', 'Vendor relationships'), ('vertical_guide', 'Vertical guide'),
	('client_education', 'Client education'), ('compliance_and_policy', 'Compliance and policy'),
	('case_study', 'Case study')
on conflict (slug) do update set label = excluded.label
where saved.label <> excluded.label;

commit;
