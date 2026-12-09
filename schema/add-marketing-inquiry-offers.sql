-- Three more inquiry offers. Run after add-marketing-inquiries.sql. An offer already present is kept, so this can run again.
begin;
set local search_path = next, pg_catalog;

insert into inquiry_offer (slug, label, ask) values
	('site_benchmark', 'Site benchmark', 'Tell us where your practice is and we''ll compare your site and rent with nearby options and growing corridors.'),
	('fl_rent_tax', 'Florida rent tax check', 'Send us your recent rent and CAM invoices and we''ll check that the repealed Florida rent tax is gone from every line.'),
	('lease_checklist', 'Healthcare lease and site checklist', 'Tell us where to send it and we''ll email the pre-signing lease and site checklist for healthcare practices.')
on conflict (slug) do nothing;

commit;
