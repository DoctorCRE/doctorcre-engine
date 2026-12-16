import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import {
	RADAR_INGEST_VERSION,
	type RadarIngestBatch,
	type RadarIngestItem,
} from "../../shared/territory-radar.ts";
import { copyTest } from "../test-copy.ts";

const id = (number: number) =>
	`00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export const weeklyFixture = {
	at: "2026-12-15T15:00:00Z",
	week: "2026-12-14",
	avery: id(1),
	blake: id(2),
	harbor: id(11),
	bayou: id(12),
	coastal: id(13),
	emerald: id(14),
	supply: id(15),
	sound: id(16),
	pine: id(17),
	seaside: id(18),
	bank: id(19),
	call: id(21),
	proposal: id(31),
	repeat: id(32),
	held: id(33),
	radar: id(41),
	soundDeal: id(51),
	pineDeal: id(52),
	seasideDeal: id(53),
	send: id(71),
};

export async function opportunityDatabase(t: TestContext) {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	const f = weeklyFixture;
	await database.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into census_county values ('12113', 'Santa Rosa County', 'FL'), ('12091', 'Okaloosa County', 'FL');
		insert into market (id, name) values ('${id(81)}', 'Santa Rosa');
		insert into market_county (market_id, county_fips) values ('${id(81)}', '12113');
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client'), ('vendor', 'Vendor');
		insert into stage (role, slug, label) values ('lead', 'qualified', 'Qualified'), ('lead', 'new', 'New');
		insert into phase (slug, label) values ('research', 'Research'), ('closed', 'Closed'), ('dead', 'Dead');
		insert into specialty values ('dental', 'Dental'), ('optometry', 'Optometry'), ('therapy', 'Physical Therapy');
		insert into party (id, kind, name, city, county_fips, created_at) values
			('${f.avery}', 'person', 'Avery Example', null, null, '2026-01-01'),
			('${f.blake}', 'person', 'Blake Example', null, null, '2026-01-01'),
			('${f.harbor}', 'person', 'Harbor Light Pediatric Dentistry', 'Gulf Breeze', '12113', '2026-01-01'),
			('${f.bayou}', 'person', 'Bayou Family Eye Care', 'Crestview', '12091', '2026-01-01'),
			('${f.coastal}', 'person', 'Coastal Kids Dental', 'Pace', '12113', '2026-01-01'),
			('${f.emerald}', 'person', 'Emerald Coast Physical Therapy', 'Destin', '12091', '2026-01-01'),
			('${f.supply}', 'company', 'Pine Lantern Dental Supply', null, null, '2026-01-01'),
			('${f.sound}', 'company', 'Sound Harbor Orthodontics', null, null, '2026-01-01'),
			('${f.pine}', 'company', 'Pine Bluff Pediatrics', null, null, '2026-01-01'),
			('${f.seaside}', 'company', 'Seaside Smiles', null, null, '2026-01-01'),
			('${f.bank}', 'company', 'Sound Bank', null, null, '2026-01-01');
		insert into app_user (id, slug, is_account_partner) values ('${f.avery}', 'avery', true), ('${f.blake}', 'blake', true);
		insert into party_specialty (person_id, specialty) values
			('${f.harbor}', 'dental'), ('${f.bayou}', 'optometry'), ('${f.coastal}', 'dental'), ('${f.emerald}', 'therapy');
		update party set how_found = 'referral' where id in ('${f.harbor}', '${f.bayou}', '${f.coastal}', '${f.emerald}', '${f.sound}', '${f.pine}', '${f.seaside}');
		insert into party_role (party_id, role, stage, owner_user_id, created_at) values
			('${f.harbor}', 'lead', 'qualified', '${f.avery}', '2026-01-01'), ('${f.bayou}', 'lead', 'new', null, '2026-01-01'),
			('${f.coastal}', 'lead', 'qualified', '${f.avery}', '2026-01-01'), ('${f.emerald}', 'lead', 'new', '${f.avery}', '2026-01-01'),
			('${f.sound}', 'lead', 'qualified', '${f.avery}', '2026-01-01'), ('${f.pine}', 'client', null, null, '2026-01-01'),
			('${f.seaside}', 'lead', 'qualified', '${f.avery}', '2026-01-01'),
			('${f.supply}', 'vendor', null, null, '2026-01-01'), ('${f.bank}', 'vendor', null, null, '2026-01-01');
		update party_role set estimated_lease_on = '2027-09-01', lease_estimate_source = 'Partner estimate'
			where party_id = '${f.harbor}' and role = 'lead';
		insert into party_email (party_id, address, label, is_primary) values ('${f.harbor}', 'harbor@example.test', 'work', true);
		insert into do_not_contact (party_id, created_at, reason) values ('${f.bayou}', '2026-10-01', 'Opted out');
		insert into activity (id, kind, happened_at, from_party_id, reached, summary) values
			('${f.call}', 'call', '2026-11-20T15:00Z', '${f.harbor}', true, 'Talk again in March. Our lease ends next fall.'),
			('${id(22)}', 'email', '2026-12-03T15:00Z', '${f.harbor}', null, 'Private spring wording'),
			('${id(23)}', 'call', '2026-12-05T15:00Z', '${f.bayou}', true, 'Review earlier enrollment evidence'),
			('${id(24)}', 'note', '2026-12-14T16:00Z', null, null, 'Potential expansion needs a lender path.');
		insert into activity_about (activity_id, party_id) values
			('${f.call}', '${f.harbor}'), ('${id(22)}', '${f.harbor}'), ('${id(23)}', '${f.bayou}'), ('${id(24)}', '${f.coastal}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${id(22)}', 'private-weekly@example.test', 'harbor@example.test', 'Private spring wording', 'Review our space plans in spring.');
		insert into email_mailbox (activity_id, user_id) values ('${id(22)}', '${f.avery}');
		insert into party_link (party_id, other_party_id, kind, started_on)
		values ('${f.supply}', '${f.harbor}', 'knows', '2026-10-01');
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${f.avery}';
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id, due_on, due_source) values
			('${f.proposal}', 'next_step', '${f.call}', 'call', 'Talk again in March', 'mail_capture', '${f.harbor}', 'Review our space plans', '${f.avery}', '2027-03-01', 'stated'),
			('${f.repeat}', 'next_step', '${id(22)}', 'email', 'Review our space plans in spring.', 'mail_capture', '${f.harbor}', 'Review our space plans', '${f.avery}', '2027-03-15', 'defaulted'),
			('${f.held}', 'next_step', '${id(23)}', 'call', 'Review earlier enrollment evidence', 'mail_capture', '${f.bayou}', 'Review earlier enrollment evidence', '${f.blake}', '2027-01-11', 'stated');
		set local engine.job = '';
		set local engine.user_id = '${f.avery}';
		update proposal set status = 'accepted' where id = '${f.proposal}';
		set local engine.user_id = '${f.blake}';
		update proposal set status = 'accepted' where id = '${f.held}';
		set local session_replication_role = replica;
		update change set changed_at = '2026-11-20T15:00Z'
			where table_name = 'activity' and action = 'insert' and record = jsonb_build_object('id', '${f.call}'::uuid);
		update party_role set changed_at = '2026-11-20T15:05Z' where party_id = '${f.harbor}' and role = 'lead';
		update proposal set decided_at = case when id = '${f.proposal}' then '2026-11-20T15:10Z'::timestamptz else '2026-12-05T15:10Z' end
			where id in ('${f.proposal}', '${f.held}');
		set local session_replication_role = origin;
		set local engine.user_id = '${f.avery}';
		insert into candidate (id, source, source_key, source_row, name, qualification, status, promoted_party_id) values
			('${id(61)}', 'public-registry', 'harbor', '{"vertical":"dental"}', 'Harbor Light Pediatric Dentistry', 'Matched', 'promoted', '${f.harbor}'),
			('${id(62)}', 'public-registry', 'bayou', '{"vertical":"optometry"}', 'Bayou Family Eye Care', 'Matched', 'promoted', '${f.bayou}');
		insert into territory_radar_source (id, name, access, enabled, open_alternative)
			values ('fixture-radar', 'Example public source', 'gated', false, 'Example public bulletin');
		insert into territory_radar_run (id, run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values ('${id(83)}', '${id(84)}', 'test', '2026-12-09T14:00Z', '2026-12-09T14:10Z', repeat('f',64), 2);
		insert into territory_radar_item
			(id, fingerprint, story_key, source_id, first_run_id, last_run_id, external_id, corridor, market_id,
			jurisdiction, category, stage, signal_tier, confidence, relevance, title, summary, location_text,
			source_url, source_name, detected_at, updated_at)
		values
			('${f.radar}', repeat('a',64), repeat('e',64), 'fixture-radar', '${id(83)}', '${id(83)}', 'announcement',
				'santa-rosa', '${id(81)}', 'Santa Rosa', 'medical', 'announced', 1, 'official', 80,
				'Harbor Light Pediatric Dentistry adds a location', 'A second location was added.', 'Navarre',
				'https://public.example.test/announcement', 'Practice announcement', '2026-12-09T15:00Z', '2026-12-09T15:00Z'),
			('${id(42)}', repeat('b',64), repeat('c',64), 'fixture-radar', '${id(83)}', '${id(83)}', 'permit',
				'santa-rosa', '${id(81)}', 'Santa Rosa', 'medical', 'permitted', 1, 'official', 80,
				'Navarre medical office permit', 'Permit does not identify its tenant.', 'Navarre',
				'https://public.example.test/permit', 'County permit', '2026-12-10T15:00Z', '2026-12-10T15:00Z');
		insert into lead_radar_source (id, name, adapter, cadence) values ('fixture-lead', 'Public evidence', 'fixture', 'manual');
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload) values
			('${id(61)}', 'fixture-lead', 'practice_location_added', '2026-12-09', 'Added Navarre',
				'https://public.example.test/announcement', jsonb_build_object('radar_item_id', '${f.radar}')),
			('${id(62)}', 'fixture-lead', 'pecos_observation', '2026-12-03', 'Public PECOS enrollment observed',
				'https://public.example.test/registry', '{}');
		insert into lead_sequence (id, slug, name, play_category) values ('${id(85)}', 'fixture-weekly', 'Weekly example sequence', 'expansion');
		insert into lead_sequence_enrollment (id, sequence_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
		values ('${id(86)}', '${id(85)}', '${f.coastal}', '${f.avery}', 'coastal@example.test', 'stopped_reply', '2026-12-14T15:00Z', '${id(87)}');
		commit;
	`);
	return database;
}

export async function seedOpportunityOutcomes(
	database: Awaited<ReturnType<typeof opportunityDatabase>>,
) {
	const f = weeklyFixture;
	await database.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id, created_at) values
			('${f.soundDeal}', 'Sound Harbor Orthodontics', '${f.avery}', '2026-06-01'),
			('${f.pineDeal}', 'Pine Bluff Pediatrics', '${f.avery}', '2026-06-02'),
			('${f.seasideDeal}', 'Seaside Smiles', '${f.avery}', '2026-06-03');
		insert into deal_party (deal_id, party_id, role) values
			('${f.soundDeal}', '${f.sound}', 'lead'), ('${f.pineDeal}', '${f.pine}', 'client'), ('${f.seasideDeal}', '${f.seaside}', 'lead');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${f.soundDeal}', '2026-06-01T17:00Z', 'research', 'Example recording'),
			('${f.pineDeal}', '2026-06-02T17:00Z', 'research', 'Example recording'),
			('${f.seasideDeal}', '2026-06-03T17:00Z', 'research', 'Example recording'),
			('${f.soundDeal}', '2026-09-01T17:00Z', 'closed', 'Example recording'),
			('${f.pineDeal}', '2026-09-02T17:00Z', 'closed', 'Example recording'),
			('${f.seasideDeal}', '2026-09-03T17:00Z', 'dead', 'Example recording');
		insert into document_kind values ('signed_representation_agreement', 'Signed representation agreement'),
			('other', 'Other') on conflict do nothing;
		insert into document (id, created_at, name, r2_key, deal_id, kind, content_type, sha256, bytes)
		values ('${id(91)}', '2026-06-04', 'Signed agreement', 'example-signed-one', '${f.soundDeal}',
			'signed_representation_agreement', 'application/pdf', repeat('a',64), 100),
			('${id(92)}', '2026-06-05', 'Signed agreement', 'example-signed-two', '${f.pineDeal}',
			'signed_representation_agreement', 'application/pdf', repeat('b',64), 100),
			('${id(93)}', '2026-06-06', 'Sent agreement', 'example-sent', '${f.seasideDeal}',
			'other', 'application/pdf', repeat('c',64), 100);
		insert into document (id, created_at, name, r2_key, deal_id, kind, content_type, sha256, bytes, version, supersedes_id)
		values ('${id(94)}', '2026-06-08', 'Signed agreement scan', 'example-second-scan', '${f.soundDeal}',
			'signed_representation_agreement', 'application/pdf', repeat('d',64), 100, 2, '${id(91)}');
		insert into commission (deal_id, expected) values ('${f.soundDeal}', 25000), ('${f.pineDeal}', 20000);
		insert into commission_payment (id, deal_id, amount, invoiced_on, received_on) values
			('${id(95)}', '${f.soundDeal}', 18400, '2026-10-01', '2026-10-30'),
			('${id(96)}', '${f.soundDeal}', 6600, '2026-10-01', '2027-01-04'),
			('${id(97)}', '${f.pineDeal}', 20000, '2026-10-10', null);
		insert into introduction (vendor_id, made_by, introduced_party_id, introduced_on, deal_id)
		values ('${f.bank}', 'vendor', '${f.sound}', '2026-05-20', '${f.soundDeal}');
		set local engine.job = '';
		set local engine.user_id = '${f.avery}';
		update party set how_found = 'marketing_post' where id = '${f.seaside}';
		insert into social_account (id, platform, owner_party_id, handle)
		values ('${id(98)}', 'facebook', '${f.avery}', 'test-weekly');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
		values ('${id(99)}', '${id(98)}', 'facebook', 'text', '2026-05-01', 'published', '2026-05-01', '3346');
		insert into marketing_attribution (party_id, post_id, how) values ('${f.seaside}', '${id(99)}', 'lead_said');
		insert into lead_sequence_enrollment (id, sequence_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
		select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '${id(85)}',
			party_id, '${f.avery}', 'example-' || n || '@example.test',
			case when n = 104 then 'completed' else 'stopped_reply' end,
			case when n <> 104 then '2026-05-25T17:00Z'::timestamptz end, '${id(87)}'
		from (values (101, '${f.sound}'::uuid), (102, '${f.harbor}'), (103, '${f.seaside}'),
			(104, '${f.emerald}'), (105, '${f.coastal}'), (106, '${f.seaside}')) data(n, party_id);
		insert into lead_outreach_send (id, enrollment_id, step_order, owner_user_id, recipient_email,
			subject, body, scheduled_for, status, sent_at, sent_item_id, body_sha256)
		select ('00000000-0000-4000-8000-' || lpad((n - 30)::text, 12, '0'))::uuid,
			('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
			1, '${f.avery}', 'example-' || n || '@example.test', 'Example offer', 'Example delivery', '2026-05-22T17:00Z',
			'sent', '2026-05-22T17:00Z', 'delivery-' || n, repeat('c',64)
		from generate_series(101, 104) n;
		insert into lead_opportunity_review (activity_id, review_kind, party_id, reviewer_id, evidence_on, arm, timing)
		values ('${f.send}', 'trial', '${f.sound}', '${f.avery}', '2026-05-22', 'Lease timeline audit', 'confirmed'),
			('${id(72)}', 'trial', '${f.harbor}', '${f.avery}', '2026-05-22', 'Startup budget', 'possible'),
			('${id(73)}', 'trial', '${f.seaside}', '${f.avery}', '2026-05-22', 'Consultation', 'unknown'),
			('${id(74)}', 'trial', '${f.emerald}', '${f.avery}', '2026-05-22', 'Consultation', 'unknown');
		insert into activity (id, kind, happened_at, reached, summary) values
			('${id(110)}', 'call', '2026-05-01T16:00Z', true, 'Our lease ends next fall.'),
			('${id(111)}', 'call', '2026-06-05T16:00Z', true, 'Discussed a space requirement.'),
			('${id(112)}', 'call', '2026-06-06T16:00Z', true, 'Discussed a space requirement.'),
			('${id(113)}', 'call', '2026-06-07T16:00Z', true, 'Discussed a space requirement.'),
			('${id(114)}', 'call', '2026-06-08T16:00Z', true, 'Discussed a space requirement.');
		insert into activity_about (activity_id, party_id) values ('${id(110)}', '${f.sound}'),
			('${id(111)}', '${f.sound}'),
			('${id(112)}', '${f.pine}'), ('${id(113)}', '${f.seaside}'), ('${id(114)}', '${f.coastal}');
		insert into lead_opportunity_review (activity_id, review_kind, party_id, reviewer_id, evidence_on, reason)
		values ('${id(111)}', 'qualification', '${f.sound}', '${f.avery}', '2026-06-05', 'Space requirement reviewed'),
			('${id(112)}', 'qualification', '${f.pine}', '${f.avery}', '2026-06-06', 'Space requirement reviewed'),
			('${id(113)}', 'qualification', '${f.seaside}', '${f.avery}', '2026-06-07', 'Space requirement reviewed'),
			('${id(114)}', 'qualification', '${f.coastal}', '${f.avery}', '2026-06-08', 'Space requirement reviewed');
		set local session_replication_role = replica;
		update change set changed_at = '2026-05-01T16:00Z' where table_name = 'activity' and action = 'insert'
			and record = jsonb_build_object('id', '${id(110)}'::uuid);
		commit;
	`);
}

export function openingBatch(
	...items: Partial<RadarIngestItem>[]
): RadarIngestBatch {
	return {
		schema_version: RADAR_INGEST_VERSION,
		run_key: randomUUID(),
		collector_version: "example",
		started_at: "2026-12-15T01:00:00Z",
		finished_at: "2026-12-15T01:30:00Z",
		sources: [],
		items: items.map((item, n) => ({
			fingerprint: n.toString(16).padStart(64, "0"),
			story_key: n.toString(16).padStart(64, "0"),
			source_id: "civicclerk-escambiacofl",
			external_id: String(n),
			corridor: "santa-rosa",
			market_id: id(81),
			jurisdiction: "Santa Rosa County",
			category: "medical",
			stage: "announced",
			confidence: "reported",
			signal_tier: 4,
			relevance: 80,
			title: "Harbor Light Pediatric Dentistry opens a second clinic",
			summary: "",
			location_text: null,
			source_url: `https://records.example.test/opening/${n}`,
			source_name: "Example Bulletin",
			published_at: null,
			detected_at: "2026-12-15T01:10:00Z",
			...item,
		})),
	};
}
