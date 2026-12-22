-- Add practice, lease and corridor fact sentences to the seeded Touch 1 drafts (#3974).
-- Only a Touch 1 still worded exactly as seeded (matched by the seeded body's md5) changes; a partner's wording stays.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;
select set_config('engine.job', 'lead_outreach', true), set_config('engine.user_id', '', true);

update lead_sequence_step t
set body_template = replace(t.body_template, E'Good to connect with you.\n\n',
	E'Good to connect with you.\n\n' || touch.facts || E'\n\n')
from lead_sequence s, (values
	('dental-opto-associates', 'aea2bd5b2e32186923af45368d5725ea',
		$facts$I saw {{practice_signal}} in public records and wanted to reach out. We are following {{corridor_signal}} nearby, which may shape where an independent office makes sense.$facts$),
	('medical-aprn-associates', 'cb780f11462f7418a1c2b90817887a08',
		$facts$I saw {{practice_signal}} in public records and wanted to reach out. We are following {{corridor_signal}} nearby, which may shape where a first office makes sense.$facts$),
	('practice-owner-expansion', '8592e5e4cb84d12210148c87de79b48c',
		$facts$I saw {{practice_signal}} in public records and wanted to reach out. Planning ahead pays off, since your current lease may wrap up {{lease_timing}}. We are following {{corridor_signal}} nearby, which may shape where a second location makes sense.$facts$),
	('practice-transitions', '778000ee9d40aca03e39cc885075bb7f',
		$facts$Lease terms shape the value of any transition, and your current lease may wrap up {{lease_timing}}. We are following {{corridor_signal}} nearby, which may matter to a future buyer or landlord.$facts$),
	('startup-practices', '1aadf166cabc37a747f19b67135dae8d',
		$facts$I saw {{practice_signal}} in public records and wanted to reach out. We are following {{corridor_signal}} nearby, which may matter as you weigh locations.$facts$)
) as touch(slug, seeded_md5, facts)
where s.id = t.sequence_id and s.slug = touch.slug and t.step_order = 1 and md5(t.body_template) = touch.seeded_md5;

commit;
