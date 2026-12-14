begin;
set local search_path = next, pg_catalog;

alter table post_quality_check
	drop constraint if exists post_quality_check_findings_array,
	add constraint post_quality_check_findings_array check (jsonb_typeof(findings) = 'array') not valid;

commit;

alter table next.post_quality_check validate constraint post_quality_check_findings_array;
