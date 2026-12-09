begin;
set local search_path = next, pg_catalog;

alter table marketing_inquiry
	add column heard_about text,
	add column sms_opt_in boolean not null default false,
	add column sms_opt_in_at timestamptz,
	add column sms_opt_in_route text,
	add column sms_consent_version text,
	add constraint marketing_inquiry_sms_consent_complete check (
		(not sms_opt_in and sms_opt_in_at is null and sms_opt_in_route is null and sms_consent_version is null)
		or (sms_opt_in and sms_opt_in_at is not null and sms_opt_in_route is not null and sms_consent_version is not null)
	) not valid;

commit;

alter table next.marketing_inquiry validate constraint marketing_inquiry_sms_consent_complete;
