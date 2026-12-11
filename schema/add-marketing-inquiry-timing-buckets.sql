begin;
set local search_path = next, pg_catalog;

alter table marketing_inquiry
	drop constraint if exists marketing_inquiry_timing_check,
	add constraint marketing_inquiry_timing_check
		check (timing in ('within_12_months', 'twelve_to_24_months', 'twenty_four_to_48_months',
			'over_48_months', 'not_sure', 'one_to_three_years', 'over_three_years')) not valid;

commit;

alter table next.marketing_inquiry validate constraint marketing_inquiry_timing_check;
