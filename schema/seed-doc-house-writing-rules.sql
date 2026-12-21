-- Data-only seed for the 20 owner-approved CARR house writing rules (#3918).
-- Safe to run multiple times; skips any rule already present by deterministic id or import_key.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

do $$
declare
	approver uuid;
	effective_day date := knowledge_business_day();
	rule record;
begin
	select id into strict approver from app_user where slug = 'joe' and is_account_partner;
	perform set_config('engine.user_id', approver::text, true);
	perform set_config('engine.job', '', true);
	perform set_config('engine.for_user_id', '', true);

	insert into knowledge_topic (slug, label)
	values ('doc_behavior', 'Doc behavior')
	on conflict (slug) do nothing;

	-- Unscoped doc_behavior standing guidance uses kind = 'procedure' because
	-- check_knowledge_revision requires every company_rule to carry a knowledge_scope row.
	for rule in
		select *
		from (
			values
				(
					'd0c00001-0000-4000-8000-000000000001'::uuid,
					'doc_house_writing_rule:01',
					'House writing rule 01: Greeting',
					'Start with the person''s first name and a comma ("Sam," or "Hi Alex,"). For several people, name each one or say "Hey guys,".'
				),
				(
					'd0c00001-0000-4000-8000-000000000002'::uuid,
					'doc_house_writing_rule:02',
					'House writing rule 02: Warm opening',
					'Use at most one short warm line, like "Hope all is well." Then make the point in the next sentence.'
				),
				(
					'd0c00001-0000-4000-8000-000000000003'::uuid,
					'doc_house_writing_rule:03',
					'House writing rule 03: Keep it short',
					'Keep it as short as the message allows. A confirmation is one line ("Received, thanks."), most emails stay under about 120 words, and only a client guide or an offer walkthrough runs long.'
				),
				(
					'd0c00001-0000-4000-8000-000000000004'::uuid,
					'doc_house_writing_rule:04',
					'House writing rule 04: Sign-off',
					'Never type a signature block or "Best regards" with a full name, because Outlook adds it. Just end with "Thanks,".'
				),
				(
					'd0c00001-0000-4000-8000-000000000005'::uuid,
					'doc_house_writing_rule:05',
					'House writing rule 05: Clear next step',
					'End with one clear next step: a day and time, "let me know if you want to hop on a quick call", or "feel free to call me with any questions".'
				),
				(
					'd0c00001-0000-4000-8000-000000000006'::uuid,
					'doc_house_writing_rule:06',
					'House writing rule 06: Team voice',
					'Say "we" for the team''s work and "I" for what you will do yourself. When Dell is involved, name him.'
				),
				(
					'd0c00001-0000-4000-8000-000000000007'::uuid,
					'doc_house_writing_rule:07',
					'House writing rule 07: CARR identity',
					'We are agents at CARR who specialize in representing healthcare practices (and occasionally non-healthcare clients), always as tenants and buyers, never landlords. Never call us a brokerage of our own, and never mention Doc, A.I. or software in an email.'
				),
				(
					'd0c00001-0000-4000-8000-000000000008'::uuid,
					'doc_house_writing_rule:08',
					'House writing rule 08: Client confidentiality',
					'Never mention another client, deal or past job in a client email. A vendor referral gives only the company, name, phone and email.'
				),
				(
					'd0c00001-0000-4000-8000-000000000009'::uuid,
					'doc_house_writing_rule:09',
					'House writing rule 09: Introductions',
					'Introductions follow one pattern: "A and B, I am connecting the two of you." Then one line on why each one matters, then "I''ll let you take it from here."'
				),
				(
					'd0c00001-0000-4000-8000-000000000010'::uuid,
					'doc_house_writing_rule:10',
					'House writing rule 10: Stick to verified facts',
					'Use only facts from the record or the thread, stated exactly: address, square feet, rate, and the real date. Never guess a fact, and never promise a date, price or term you haven''t agreed to.'
				),
				(
					'd0c00001-0000-4000-8000-000000000011'::uuid,
					'doc_house_writing_rule:11',
					'House writing rule 11: Give a clear recommendation',
					'Give a clear recommendation, such as "we recommend a real estate attorney, not general counsel", rather than a neutral list of options.'
				),
				(
					'd0c00001-0000-4000-8000-000000000012'::uuid,
					'doc_house_writing_rule:12',
					'House writing rule 12: Protect client finances',
					'Never share a client''s finances, budget or level of interest with a landlord or listing agent. Send the pre-approval letter, and hold the personal financial statement until terms come together.'
				),
				(
					'd0c00001-0000-4000-8000-000000000013'::uuid,
					'doc_house_writing_rule:13',
					'House writing rule 13: Landlord and broker tone',
					'Be polite and firm with landlords, listing agents and other brokers. Never criticize them or their firm.'
				),
				(
					'd0c00001-0000-4000-8000-000000000014'::uuid,
					'doc_house_writing_rule:14',
					'House writing rule 14: Friendly nudges',
					'A nudge is one friendly line in the same thread, like "Just a nudge here." or "Bringing this back to the top of your inbox." Never write "per my last email" or anything that guilts them.'
				),
				(
					'd0c00001-0000-4000-8000-000000000015'::uuid,
					'doc_house_writing_rule:15',
					'House writing rule 15: Reply in thread',
					'Send every follow-up as a reply in the same thread with the earlier message quoted. Never start a new email with "RE:" added to the subject.'
				),
				(
					'd0c00001-0000-4000-8000-000000000016'::uuid,
					'doc_house_writing_rule:16',
					'House writing rule 16: Cold outreach cadence',
					'Write each cold outreach follow-up fresh for that practice. Send the first no sooner than 14 days after the first email, then follow up roughly every 30 days for at least 4 months. Stop at once if they ask for no more emails.'
				),
				(
					'd0c00001-0000-4000-8000-000000000017'::uuid,
					'doc_house_writing_rule:17',
					'House writing rule 17: Plain prose',
					'Write plainly. No long dashes (use " - " or a period), no "delve", "leverage", "seamless" or "elevate", no "it''s not X, it''s Y" lines, and no asterisks or bold.'
				),
				(
					'd0c00001-0000-4000-8000-000000000018'::uuid,
					'doc_house_writing_rule:18',
					'House writing rule 18: Short paragraphs',
					'Write short paragraphs of one to three sentences. Use a list or small table only for terms, deadlines or a set of properties, and never use headings in an ordinary email.'
				),
				(
					'd0c00001-0000-4000-8000-000000000019'::uuid,
					'doc_house_writing_rule:19',
					'House writing rule 19: Subject lines',
					'When an email is about a property, put its street address in the subject. Start a new client or vendor thread with "CARR - " and the topic.'
				),
				(
					'd0c00001-0000-4000-8000-000000000020'::uuid,
					'doc_house_writing_rule:20',
					'House writing rule 20: Use ETL',
					'Say "ETL" for the signed representation agreement. Never write "ERA" or "representation agreement".'
				)
		) as t(id, import_key, title, notes)
	loop
		if exists (select from knowledge_item where id = rule.id)
			or exists (select from knowledge_revision where import_key = rule.import_key) then
			continue;
		end if;

		insert into knowledge_item (id, kind, private_to_user_id)
		values (rule.id, 'procedure', null);

		insert into knowledge_revision (item_id, version, title, notes, import_key)
		values (rule.id, 1, rule.title, rule.notes, rule.import_key);

		insert into knowledge_source (item_id, version, locator, observed_on)
		values (
			rule.id,
			1,
			'Owner-approved CARR house writing rules (2026-12-21)',
			effective_day
		);

		insert into knowledge_revision_topic (item_id, version, topic)
		values (rule.id, 1, 'doc_behavior');

		perform decide_knowledge_revision(rule.id, 1, 'draft', 'proposed');
		perform decide_knowledge_revision(rule.id, 1, 'proposed', 'approved', effective_day, effective_day);
	end loop;
end $$;

commit;
