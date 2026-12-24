import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before } from "node:test";
import { URL } from "node:url";
import pg from "pg";
import {
	asAdmin,
	dropTestDatabase,
	testDatabaseName,
} from "../scripts/test-database.ts";

type Queryable = Pick<pg.Client, "query">;

export const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const CLIENT = id(1);

export const AGENT = id(2);

export const PROPERTY = id(3);

export const ELSEWHERE = id(4);

export const DEAL = id(5);

export const MISSING = id(99);

export const LENDERS = [id(6), id(7)];

export const LENDER_DEAL = id(8);

export const BROKERAGES = [id(9), id(10)] as const;

export const EMAIL = id(300);

export const CALL = id(301);

export const NOTE = id(302);

export const DOCTOR = id(12);

// Made up. No NPI issued yet starts with 9, so none can be anyone's.
export const NPIS = ["9000000015", "9000000023", "9000000031"];

export const BAY = id(600);

export const HOME = id(610);

export const STATEWIDE = id(611);

export const VENDOR = id(620);

export const IN_STATE = id(630);

export const IN_MARKET = id(631);

export const IN_REACH = id(632);

export const OUTSIDE = id(633);

export const INTRODUCTION = id(640);

export const USER = id(20);

export const TEAMMATE = id(21);

export const LEAD = id(660);

export const SEED = `
insert into document_kind values ('loi', 'LOI'), ('lease', 'Lease'), ('amendment', 'Amendment'), ('invoice', 'Invoice'), ('other', 'Other');
insert into role (slug, label, category_of) values
	('client', 'Client', null), ('lead', 'Lead', null), ('listing_agent', 'Listing agent', null), ('vendor', 'Vendor', null),
	('lender', 'Lender', 'vendor'), ('title', 'Title', 'vendor');
insert into how_found values ('referral', 'Referral'), ('vendor', 'Vendor'), ('public_records', 'Public records'),
	('not_recorded', 'Not recorded before this system');
insert into party (id, kind, name, npi, how_found) values
	('${CLIENT}', 'company', 'Example Dental Group', '${NPIS[0]}', 'referral'),
	('${DOCTOR}', 'person', 'Dr. Example', '${NPIS[1]}', null);
insert into party (id, kind, name) values
	('${AGENT}', 'person', 'Avery Example'),
	('${LENDERS[0]}', 'company', 'Example Bank'), ('${LENDERS[1]}', 'company', 'Example Credit Union'),
	('${BROKERAGES[0]}', 'company', 'Example Realty'), ('${BROKERAGES[1]}', 'company', 'Example Properties');
insert into party_role values ('${CLIENT}', 'client'), ('${AGENT}', 'listing_agent');
insert into specialty values ('general_dentistry', 'General dentistry'), ('orthodontics', 'Orthodontics');
insert into party_specialty (person_id, specialty) values ('${DOCTOR}', 'general_dentistry');
insert into do_not_contact (party_id, reason) values ('${AGENT}', 'Example asked not to be contacted');
insert into outside_id (source, value, party_id) values ('salesforce', 'a0EXAMPLE0000001', '${CLIENT}');
insert into party_company (person_id, company_id, title, started_on, ended_on) values
	('${AGENT}', '${BROKERAGES[0]}', 'Associate', '2020-01-06', '2025-12-31'),
	('${AGENT}', '${BROKERAGES[1]}', 'Senior associate', '2026-01-05', null);
insert into party_email (party_id, address, label, is_primary) values
	('${AGENT}', 'avery@example.com', 'work', true), ('${AGENT}', 'avery.example@example.net', 'personal', false);
insert into party_phone (party_id, number, extension, label, is_primary) values
	('${AGENT}', '+12175550100', '12', 'work', true), ('${AGENT}', '+12175550101', null, 'mobile', false);
insert into phase (slug, label) values ('negotiation', 'Negotiating'), ('legal', 'Legal'), ('dead', 'Dead');
insert into claim_type values
	('finality', 'Best and final'), ('authority', 'Authority limit'), ('competing_interest', 'Competing interest');
insert into property (id, address) values
	('${PROPERTY}', '100 Example Way, Springfield'), ('${ELSEWHERE}', '200 Example Way, Springfield');
insert into deal_kind values ('lease', 'Lease'), ('purchase', 'Purchase');
insert into deal_reason values ('start_up', 'Start-up'), ('relocation', 'Relocation'), ('renewal', 'Renewal');
insert into deal (id, name, kind, reason, owner_user_id) values
	('${DEAL}', 'Example Dental Springfield Deal', 'lease', 'relocation', '${USER}'),
	('${LENDER_DEAL}', 'Example Loan Deal', null, null, '${TEAMMATE}');
insert into deal_property values ('${DEAL}', '${PROPERTY}');
insert into deal_party values ('${DEAL}', '${CLIENT}', 'client'), ('${DEAL}', '${AGENT}', 'listing_agent');
insert into deal_phase_change values
	('${DEAL}', '2026-03-02T15:00:00+00:00', 'negotiation', null),
	('${DEAL}', '2026-03-20T15:00:00+00:00', 'legal', 'LOI accepted');
insert into activity (id, kind, happened_at, from_party_id, summary) values
	('${EMAIL}', 'email', '2026-03-09T14:00:00+00:00', '${AGENT}', null),
	('${CALL}', 'call', '2026-03-10T16:00:00+00:00', '${CLIENT}', 'Example asks for a shorter term'),
	('${NOTE}', 'note', '2026-03-11T16:00:00+00:00', null, 'Example prefers mornings');
insert into email (activity_id, message_id, sender, subject, body) values
	('${EMAIL}', '<counter-2@example.com>', 'avery@example.com', 'Counter to your LOI', 'Our counter is attached.');
insert into activity_about (activity_id, deal_id, party_id) values
	('${EMAIL}', '${DEAL}', null), ('${EMAIL}', null, '${AGENT}'),
	('${CALL}', '${DEAL}', null), ('${NOTE}', null, '${CLIENT}');
insert into next_step (id, what, owner_party_id, due_on, resolution, done_at, deal_id, party_id) values
	('${id(400)}', 'Start the lease draft', null, '2026-03-20', null, null, '${DEAL}', null),
	('${id(401)}', 'Send the signed LOI', '${CLIENT}', '2026-03-13', 'done', '2026-03-13T18:00:00+00:00', '${DEAL}', null),
	('${id(402)}', 'Ask about a second location', null, null, null, null, null, '${CLIENT}');
-- Quiet hours may run past midnight.
insert into user_preference (user_id, time_zone, quiet_from, quiet_until, push_to_device) values
	('${USER}', 'America/Chicago', '21:00', '07:00', true);
insert into home_mark (user_id, next_step_id, disposition, snoozed_until, waiting_on_party_id, waiting_reason) values
	('${USER}', '${id(400)}', 'snoozed', '2026-03-21T14:00:00+00:00', null, null),
	('${TEAMMATE}', '${id(400)}', null, null, '${CLIENT}', 'Example: waiting on the signed LOI');
`;

export const phases = [
	{
		happened_at: "2026-03-02T15:00:00+00:00",
		phase: "negotiation",
		reason: null,
	},
	{
		happened_at: "2026-03-20T15:00:00+00:00",
		phase: "legal",
		reason: "LOI accepted",
	},
];

// Our LOI, the landlord's counter, our response, and their acceptance of it.
const ROUNDS = [
	[
		"client",
		CLIENT,
		"2026-03-02",
		"countered",
		32,
		9,
		60,
		40,
		3,
		"2026-07-01",
		null,
		null,
	],
	[
		"listing_agent",
		AGENT,
		"2026-03-09",
		"countered",
		34.5,
		9.5,
		84,
		25,
		2,
		null,
		90,
		null,
	],
	[
		"client",
		CLIENT,
		"2026-03-12",
		"accepted",
		33.5,
		9.5,
		84,
		30,
		2,
		null,
		90,
		"Example exclusive use",
	],
] as const;

export const rounds = ROUNDS.map(
	(
		[
			from_role,
			from_party_id,
			day,
			status,
			rent,
			nnn,
			term,
			ti,
			free,
			start,
			days,
			other,
		],
		i,
	) => ({
		id: id(100 + i),
		property_id: PROPERTY,
		round: i + 1,
		answers_round: i || null,
		from_party_id,
		from_role,
		offered_at: `${day}T15:00:00+00:00`,
		status,
		expires_on: null,
		rent_per_sf_yr: rent,
		nnn_per_sf_yr: nnn,
		term_months: term,
		ti_per_sf: ti,
		free_rent_months: free,
		escalation_pct: 3,
		commencement_on: start,
		commencement_days_after_delivery: days,
		other_terms: other,
		// Not recorded on our LOI; tight once another tenant was looking.
		submarket_condition: i ? "tight" : null,
		documents: [
			{
				id: id(200 + i),
				name: `LOI round ${i + 1}.pdf`,
				r2_key: `example/loi-${i + 1}.pdf`,
				r2_bucket: "post_media",
				content_type: null,
				deal_id: null,
				kind: null,
				version: 1,
				supersedes_id: null,
				previous_version: null,
				sha256: null,
				bytes: null,
				note: null,
			},
		],
		// The landlord's counter claims a floor below its own rent, and another tenant.
		claims:
			i === 1
				? [
						{
							claim_type: "authority",
							floor_rent_per_sf_yr: 34,
							quote: "The owner will not go below 34",
							note: null,
						},
						{
							claim_type: "competing_interest",
							floor_rent_per_sf_yr: null,
							quote: "Another tenant is looking at the space",
							note: "Said on the call, not in the counter",
						},
					]
				: [],
	}),
);

export const offer = (
	round: number,
	answers: number,
	from: string,
	role: string,
	terms: Record<string, string | number> = {},
) => {
	const row = { property_id: PROPERTY, rent_per_sf_yr: 30, ...terms };
	return `insert into offer (deal_id, round, answers_round, from_party_id, from_role, offered_at, ${Object.keys(row)})
	values ('${DEAL}', ${round}, ${answers}, '${from}', '${role}', now(), ${Object.values(row).map((value) => `'${value}'`)})`;
};

// Runs the checks commit would run, inside a transaction the test still rolls back.
// Later statements in the transaction are then checked as they run.
export const CHECK_AT_COMMIT = "set constraints all immediate";

export const newEmail = (
	activity: string,
	messageId = `<${activity}@example.com>`,
	conversationId: string | null = null,
) =>
	`insert into activity (id, kind, happened_at) values ('${activity}', 'email', now());
	${insert("email", {
		activity_id: activity,
		message_id: messageId,
		conversation_id: conversationId,
		sender: "avery@example.com",
		subject: "Example",
		body: "Example",
	})}`;

// Only the owner adds users.
export const USERS = `insert into party (id, kind, name) values
	('${USER}', 'person', 'Jordan Example'), ('${TEAMMATE}', 'person', 'Riley Example');
insert into app_user (id, slug, is_account_partner) values ('${USER}', 'joe', true), ('${TEAMMATE}', 'dell', true)`;

export const asUser = (user: string) =>
	`select set_config('engine.user_id', '${user}', true), set_config('engine.job', '', true)`;

export const asJob = (job: string, forUser = "") =>
	`select set_config('engine.user_id', '${forUser}', true), set_config('engine.job', '${job}', true)`;

// The agent's duplicate, and an older duplicate of that one.
export const DUPLICATE = id(13);

export const OLD = id(14);

export const LINKEDIN = id(500);

export const X = id(501);

export const INSTAGRAM = id(502);

export const RENT_IDEA = id(510);

export const CHECKLIST_IDEA = id(511);

export const STAT_CARD = id(520);

export const PHOTO = id(521);

export const post = (n: number) => id(530 + n);

export const PHOTO_FILE = id(540);

export const PDF_FILE = id(541);

// Review closes an hour before a post's time, judged by the real clock.
export const OPEN = post(13);

export const CLOSED = post(14);

export const ENGINE_FROM = "2026-06-08T05:00:00+00:00";

export const POST_ROWS = [
	[1, LINKEDIN, RENT_IDEA, STAT_CARD, "2026-06-01", "published"],
	[2, LINKEDIN, CHECKLIST_IDEA, PHOTO, "2026-06-03", "published"],
	[3, LINKEDIN, RENT_IDEA, PHOTO, "2026-06-05", "published"],
	[4, X, CHECKLIST_IDEA, STAT_CARD, "2026-06-02", "published"],
	[5, X, RENT_IDEA, null, "2026-06-20", "published"],
	[6, X, CHECKLIST_IDEA, null, "2026-06-04", "published"],
	[7, X, RENT_IDEA, STAT_CARD, "2026-06-06", "failed"],
	[8, LINKEDIN, CHECKLIST_IDEA, PHOTO, "2026-06-30", "scheduled"],
	[9, INSTAGRAM, CHECKLIST_IDEA, PHOTO, "2026-06-07", "published"],
	[10, INSTAGRAM, RENT_IDEA, STAT_CARD, "2026-06-08", "published"],
] as const;

// Hours after publishing and the numbers read then; null was not measured.
const READINGS: [number, number, Record<string, number | null>][] = [
	[1, 48, { views: 500, reactions: 10, comments: 2, shares: 1 }],
	[1, 168, { views: 1000, reactions: 30, comments: 10, shares: 10 }],
	[1, 336, { views: 2000, reactions: 100, comments: 20, shares: 10 }],
	[2, 168, { views: 1000, reactions: 40, comments: 20, shares: 10, clicks: 3 }],
	[3, 48, { views: 1000, reactions: 20, comments: 5, shares: 2 }],
	[3, 168, { views: 2000, reactions: null, comments: 10, shares: 5 }],
	[4, 160, { views: 500 }],
	[4, 166, { reactions: 10, comments: 5, shares: 5 }],
	[5, 72, { views: 800, reactions: 40, comments: 0, shares: 0 }],
	[6, 168, { views: 0, reactions: 0, comments: 0, shares: 0 }],
	[9, 168, { views: 1000, reactions: 50, comments: 10, shares: 5, saves: 25 }],
	[10, 168, { views: 1000, reactions: 10, comments: 0, shares: 0 }],
];

const MARKETING_SEED = `
insert into social_account (id, platform, owner_party_id, handle, platform_account_id) values
	('${LINKEDIN}', 'linkedin', '${USER}', 'jordan-example', 'example-person-1'),
	('${X}', 'x', '${USER}', 'jordanexample', null), ('${INSTAGRAM}', 'instagram', '${USER}', 'jordan.example', null);
-- Only the owner sets when the engine starts publishing for an account.
set role none;
update social_account set engine_publishes_from = '${ENGINE_FROM}' where id = '${LINKEDIN}';
set role engine;
insert into social_sign_in values ('${LINKEDIN}', 'example-person-1', '${USER}',
	'2026-06-01T15:00:00+00:00', '2026-07-31T15:00:00+00:00', '{openid,profile,w_member_social}');
insert into idea (id, angle, hook, pillar, is_exploration) values
	('${RENT_IDEA}', 'Example rents rose this year', 'number', 'local_market', true),
	('${CHECKLIST_IDEA}', 'Five example lease questions', 'checklist', 'education', true);
insert into design_template (id, name, format, is_approved) values
	('${STAT_CARD}', 'Example stat card', 'photo', true), ('${PHOTO}', 'Example photo backdrop', 'photo', true);
insert into post (id, social_account_id, platform, format, idea_id, design_template_id, scheduled_at, status, reason,
	platform_post_id, published_at)
values ${POST_ROWS.map(
	([n, account, idea, template, day, status]) =>
		`('${post(n)}', '${account}', (select platform from social_account where id = '${account}'),
		'${template ? "photo" : "text"}', '${idea}', ${template && `'${template}'`}, '${day}T15:00:00+00:00', '${status}',
		${status === "failed" ? "'Example: the platform refused it'" : "null"}, ${
			status === "published"
				? `'example-${n}', '${day}T15:00:00+00:00'`
				: "null, null"
		})`,
)};
insert into document (id, name, r2_key, content_type) values
	('${PHOTO_FILE}', 'Example photo.jpg', '${PHOTO_FILE}', 'image/jpeg'),
	('${PDF_FILE}', 'Example carousel.pdf', '${PDF_FILE}', 'application/pdf');
insert into post_media (post_id, format, position, document_id, content_type)
values ('${post(8)}', 'photo', 1, '${PHOTO_FILE}', 'image/jpeg');
insert into post (id, social_account_id, platform, format, scheduled_at) values
	('${OPEN}', '${LINKEDIN}', 'linkedin', 'photo', now() + interval '2 hours'),
	('${CLOSED}', '${LINKEDIN}', 'linkedin', 'photo', now() + interval '30 minutes');
insert into post_text (post_id, version, body) values
	('${OPEN}', 1, 'Five example lease questions'),
	('${CLOSED}', 1, 'Five example agreement questions'),
	('${post(8)}', 1, 'Five example purchase questions');
insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
select post_id, version, kind, 'fixture', 1,
	case when kind = 'ai_writing_detector' then 'not_scored_short' else 'passed' end,
	case when kind = 'ai_writing_detector' then 5 end
from post_text
cross join unnest(array['writing_lint', 'compliance_firewall', 'ai_writing_detector', 'visual_layout', 'visual_critic']) kind;
insert into measurement (post_id, platform, metric, taken_at, source, value, not_measured_reason)
select p.id, p.platform, r.metric, p.published_at + make_interval(hours => r.hours), 'example_source', r.value,
	case when r.value is null then 'Example: no number came back' end
from post p join (values ${READINGS.flatMap(([n, hours, values]) =>
	Object.entries(values).map(
		([metric, value]) =>
			`('${post(n)}'::uuid, ${hours}, '${metric}', ${value}::bigint)`,
	),
)}) r (post_id, hours, metric, value) on r.post_id = p.id;
`;

// Made-up places: states 90 and 91 are unassigned FIPS codes, and the base is open ocean.
const TERRITORY_SEED = `
insert into party (id, kind, name) values ('${VENDOR}', 'company', 'Example Title Company');
insert into market (id, name) values ('${BAY}', 'Example Bay');
insert into market_county values ('${BAY}', '90001'), ('${BAY}', '90003');
insert into territory (id, name) values ('${HOME}', 'Example home turf'), ('${STATEWIDE}', 'Example State');
insert into territory_piece (territory_id, state_fips, market_id, base_latitude, base_longitude, miles) values
	('${HOME}', null, '${BAY}', null, null, null), ('${HOME}', null, null, 10, -150, 60),
	('${STATEWIDE}', '91', null, null, null, null);
update deal set market_id = '${BAY}' where id = '${DEAL}';
insert into party_territory (party_id, territory_id, started_on, ended_on) values
	('${USER}', '${HOME}', '2024-01-01', null),
	('${VENDOR}', '${HOME}', '2024-01-01', '2025-06-30'), ('${VENDOR}', '${STATEWIDE}', '2025-07-01', null);
-- A degree of latitude is about 69 miles: the second is also 14 miles from the base, the third 35 and the fourth 69.
insert into property (id, address, county_fips, latitude, longitude) values
	('${IN_STATE}', '1 Example Road', '91005', null, null), ('${IN_MARKET}', '2 Example Road', '90003', 10.2, -150),
	('${IN_REACH}', '3 Example Road', null, 10.5, -150), ('${OUTSIDE}', '4 Example Road', '90007', 11, -150);
`;

const VENDOR_SEED = `
insert into stage values ('vendor', 'warm', 'Example warm'), ('client', 'warm', 'Example warm client');
insert into party_role (party_id, role, stage, relationship_level) values
	('${VENDOR}', 'vendor', 'warm', 1), ('${VENDOR}', 'title', null, null);
insert into introduction (id, vendor_id, made_by, introduced_party_id, introduced_on, deal_id) values
	('${INTRODUCTION}', '${VENDOR}', 'vendor', '${CLIENT}', '2026-02-02', '${DEAL}');
insert into party_link (kind, party_id, other_party_id, started_on, note) values
	('knows', '${AGENT}', '${DOCTOR}', '2024-05-01', 'Example: trained together'),
	('can_introduce', '${VENDOR}', '${DOCTOR}', null, null);
`;

const LEAD_SEED = `
insert into lead_lane (slug, label) values ('renewal_radar', 'Renewal radar'), ('new_entity', 'New entity');
insert into stage values
	('lead', 'qualified', 'Qualified'), ('lead', 'outreach_active', 'Outreach active'), ('lead', 'archived', 'Archived'),
	('lead', 'new', 'New'), ('lead', 'engaged', 'Engaged'), ('lead', 'nurture', 'Nurture'), ('lead', 'opportunity', 'Opportunity');
insert into party (id, kind, name, how_found) values ('${LEAD}', 'person', 'Dr. Example Lead', 'public_records');
insert into party_role (party_id, role, stage, owner_user_id) values ('${LEAD}', 'lead', 'nurture', '${TEAMMATE}');
insert into activity_about (activity_id, party_id) values ('${CALL}', '${LEAD}'), ('${NOTE}', '${LEAD}');
`;

// Made up, so two sessions can race on one commission and one ladder.
const COMMISSION_SEED = `
insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values
	('${TEAMMATE}', 1, '${USER}', 0.8), ('${TEAMMATE}', 3, '${USER}', 0.6);
insert into commission (deal_id, gross) values ('${LENDER_DEAL}', 1000);
`;

export const newIntroduction = (row: Record<string, string | null>) =>
	insert("introduction", {
		vendor_id: VENDOR,
		made_by: "team",
		introduced_by_user_id: USER,
		introduced_party_id: CLIENT,
		...row,
	});

export const newMark = (row: Record<string, string | null>) =>
	insert("home_mark", {
		user_id: USER,
		next_step_id: id(402),
		disposition: "snoozed",
		snoozed_until: "2026-03-21T14:00:00+00:00",
		...row,
	});

export const newLink = (row: Record<string, string | null>) =>
	insert("party_link", {
		kind: "knows",
		party_id: DOCTOR,
		other_party_id: AGENT,
		started_on: "2024-05-01",
		...row,
	});

export const insert = (
	table: string,
	row: Record<string, string | number | null>,
) =>
	`insert into ${table} (${Object.keys(row)}) values (${Object.values(row).map(
		(value) => (value === null ? "null" : `'${value}'`),
	)})`;

export const newPost = (row: Record<string, string>) =>
	insert("post", {
		social_account_id: LINKEDIN,
		platform: "linkedin",
		format: "photo",
		scheduled_at: "2026-06-09",
		...row,
	});

export const newReading = (row: Record<string, string | number | null>) =>
	insert("measurement", {
		post_id: post(1),
		platform: "linkedin",
		metric: "views",
		taken_at: "2026-06-20T15:00:00+00:00",
		source: "example_source",
		value: 1,
		not_measured_reason: null,
		...row,
	});

export const CLAIM = `update post set status = 'publishing' where id = '${post(8)}'`;

export const newText = (row: Record<string, string | number | null>) =>
	insert("post_text", {
		post_id: OPEN,
		version: 2,
		body: "Six example lease questions",
		...row,
	});

export const newReview = (row: Record<string, string | number | null>) =>
	insert("post_review", { post_id: OPEN, ...row });

export const EDITED = `${newText({})}; ${newReview({ outcome: "edited", text_version: 2 })}`;

export const NO_RESPONSE = { post_id: CLOSED, outcome: "no_response" };

export const noResponse = (row: Record<string, string> = {}) =>
	`${asJob("review_close")}; ${newReview({ ...NO_RESPONSE, ...row })}`;

export const cancel = (post: string) =>
	`update post set status = 'cancelled', reason = 'Example: the rent number changed' where id = '${post}'`;

export const NOT_MEASURED = {
	value: null,
	not_measured_reason: "Example: no number came back",
};

export const DAY_7 = "2026-06-25T00:00:00+00:00";

// Reviews a record's membership of a territory; each value is SQL.
export const newMembershipReview = ({
	party = VENDOR,
	territory = STATEWIDE,
	hasOffice = "true",
	coverage = "null",
	source = "'Example website'",
} = {}) =>
	`insert into party_territory_review (party_territory_id, has_office, coverage, source)
	select id, ${hasOffice}, ${coverage}, ${source} from party_territory where party_id = '${party}' and territory_id = '${territory}'`;

export const DUPLICATE_TITLE_COMPANY = `insert into party (id, kind, name) values ('${DUPLICATE}', 'company', 'Example Title Co.')`;

// The engine's role lacks the privilege, so PostgreSQL refuses before any row is touched.
export const notGranted = (table: string) => ({
	code: "42501",
	message: `permission denied for table ${table}`,
});

export const STORED_AT = [
	"reply_draft_document",
	"invoice_email",
	"payment_receipt_email",
	"client_vertical",
	"vendor_vertical",
	"vendor_loan_program",
	"lease_suite",
	"suite",
	"space_need",
	"building_ownership",
	"brokerage_split_tier",
	"commission",
	"commission_payment",
	"commission_share",
	"lead_contact_draft",
	"client",
	"national_account",
	"client_brand",
	"national_account_owner",
	"party",
	"party_email",
	"party_phone",
	"do_not_contact",
	"party_specialty",
	"property",
	"market",
	"market_county",
	"market_city",
	"territory",
	"territory_piece",
	"party_territory",
	"deal",
	"party_role",
	"party_company",
	"deal_property",
	"deal_party",
	"activity_about",
	"offer_document",
	"offer_claim",
	"next_step",
	"user_preference",
	"home_mark",
	"document",
	"document_extraction",
	"party_document",
	"social_account",
	"idea",
	"design_template",
	"post_media",
	"introduction",
	"party_link",
	"party_territory_review",
];

// A constraint's name, or the error PostgreSQL raises.
export type Refusal = string | { code?: string; message: string };

export const expected = (refusal: Refusal) =>
	typeof refusal === "string" ? { constraint: refusal } : refusal;

export const SCHEMA = await readFile(
	new URL("../schema/next.sql", import.meta.url),
	"utf8",
);

export type Case = [sql: string, refusal: Refusal];

// The old system's dates, all before the seeded people joined.
export const earlierParty = (row: Record<string, string | null> = {}) =>
	insert("imported_deal_party", {
		id: id(9600),
		deal_id: DEAL,
		party_id: AGENT,
		role: "listing_agent",
		started_at: "2025-01-01",
		ended_at: "2025-06-01",
		...row,
	});

export const earlierOwner = (row: Record<string, string | null> = {}) =>
	insert("imported_deal_owner", {
		id: id(9610),
		deal_id: DEAL,
		user_id: TEAMMATE,
		started_at: "2025-01-01",
		ended_at: "2025-06-01",
		...row,
	});

const DATE = id(710);

export const newCriticalDate = (row: Record<string, string | null> = {}) =>
	insert("critical_date", {
		id: DATE,
		deal_id: DEAL,
		kind: "due_diligence",
		due_on: "2026-06-01",
		source: "Example signed agreement",
		...row,
	});

export const DRAFT = id(740);

export const newLeadDraft = (row: Record<string, string | null> = {}) =>
	insert("lead_contact_draft", {
		id: DRAFT,
		party_id: LEAD,
		owner_user_id: USER,
		subject: "Example space plans",
		body: "Example first contact",
		scheduled_for: "2030-01-01T12:00:00Z",
		time_zone: "UTC",
		...row,
	});

export function assertRefusal(client: Queryable, [statement, refusal]: Case) {
	// PostgreSQL rolls back the implicit transaction on error. The final statement covers unexpected success.
	return assert.rejects(
		client.query(`${statement}\n; rollback`),
		expected(refusal),
	);
}

// When a row was stored or changed is the clock's, so reads are compared without it, and who changed it has its own test.
export const unstamped = (read: unknown) =>
	JSON.parse(
		JSON.stringify(read, (key, value) =>
			[
				"created_at",
				"changed_at",
				"changed_by_user_id",
				"changed_by_job",
				"changed_for_user_id",
			].includes(key)
				? undefined
				: value,
		),
	);

export const SUBJECT = id(9000);

export const COMPANY = id(9001);

async function connectDatabase(databaseUrl: URL, role = "engine") {
	const client = new pg.Client({
		connectionString: databaseUrl.href,
		options: `-c search_path=next -c TimeZone=UTC -c role=${role} -c engine.user_id=${USER}`,
	});
	await client.connect();
	return client;
}

async function seedNextDatabase(client: pg.Client) {
	await client.query(`create schema next; ${SCHEMA}`);
	await client.query(USERS);
	await client.query(
		"insert into invoice_mailbox (address) values ('invoices@example.com')",
	);
	await client.query(
		`set role engine; ${SEED} ${MARKETING_SEED} ${TERRITORY_SEED} ${VENDOR_SEED} ${LEAD_SEED} ${COMMISSION_SEED}`,
	);
	for (const { documents, claims, ...round } of rounds) {
		const columns = Object.keys(round).join(", ");
		await client.query(
			`insert into offer (${columns}, deal_id)
			 select ${columns}, deal_id from jsonb_populate_record(null::offer, $1)`,
			[{ ...round, deal_id: DEAL, status: "open" }],
		);
		for (const document of documents)
			await client.query(
				`with saved as (insert into document (id, name, r2_key)
					select id, name, r2_key
					from jsonb_populate_record(null::document, $1) returning id)
				insert into offer_document select $2, id from saved`,
				[document, round.id],
			);
		for (const claim of claims)
			await client.query(
				`insert into offer_claim (offer_id, claim_type, floor_rent_per_sf_yr, quote, note)
				select $2, claim_type, floor_rent_per_sf_yr, quote, note from jsonb_populate_record(null::offer_claim, $1)`,
				[claim, round.id],
			);
		if (round.answers_round)
			await client.query(
				"update offer set status = 'countered' where round = $1",
				[round.answers_round],
			);
	}
	await client.query(
		"insert into email_document (email_activity_id, document_id) values ($1, $2)",
		[EMAIL, id(201)],
	);
	await client.query("update offer set status = 'accepted' where round = 3");
}

export function registerNextDatabaseHooks() {
	const url = process.env.TEST_DATABASE_URL;
	if (!url)
		throw new Error("Run npm run check to restore the test database first");
	// Its own database, because this schema's trigger would change the count database.test.ts reads.
	const templateName = testDatabaseName();
	const name = testDatabaseName();
	const target = new URL(url);
	target.pathname = `/${name}`;
	// Every test works as the engine; only loading the schema needs its owner (role none).
	const connect = (role = "engine") => connectDatabase(target, role);
	let current: pg.Client | undefined;
	const activeClient = () => {
		if (!current)
			throw new Error("Test database not initialized outside test execution");
		return current;
	};
	const db: Queryable = {
		query: ((...args: Parameters<pg.Client["query"]>) =>
			(activeClient().query as (...callArgs: unknown[]) => unknown)(
				...args,
			)) as pg.Client["query"],
	};

	before(async () => {
		const templateUrl = new URL(target);
		templateUrl.pathname = `/${templateName}`;
		await asAdmin(`create database "${templateName}" template template0`);
		const setup = await connectDatabase(templateUrl, "none");
		try {
			await seedNextDatabase(setup);
		} finally {
			await setup.end();
		}
		await asAdmin(
			`create database "${name}" template "${templateName}" strategy file_copy`,
		);
		current = await connect("none");
		await current.query("set role engine");
	});

	after(async () => {
		await current?.end();
		await dropTestDatabase(name);
		await dropTestDatabase(templateName);
	});

	// Clones the clean seeded template so committing tests never leak state across orderings.
	async function withIsolatedNextDatabase<T>(
		run: (isolated: {
			db: pg.Client;
			connect: (role?: string) => Promise<pg.Client>;
		}) => Promise<T>,
	) {
		const isolatedName = testDatabaseName();
		const isolatedUrl = new URL(target);
		isolatedUrl.pathname = `/${isolatedName}`;
		const opened: pg.Client[] = [];
		const open = async (role = "engine") => {
			const client = await connectDatabase(isolatedUrl, role);
			opened.push(client);
			return client;
		};
		await asAdmin(
			`create database "${isolatedName}" template "${templateName}" strategy file_copy`,
		);
		try {
			const isolatedDb = await open("none");
			await isolatedDb.query("set role engine");
			return await run({ db: isolatedDb, connect: open });
		} finally {
			await Promise.allSettled(opened.map((client) => client.end()));
			await dropTestDatabase(isolatedName);
		}
	}

	// Each case runs in a transaction it rolls back, so a broken rule leaves nothing behind.
	async function rolledBack(run: () => Promise<unknown>) {
		await db.query("begin");
		try {
			await run();
		} finally {
			await db.query("rollback");
		}
	}

	async function assertOwnerRefusals(cases: Case[]) {
		const owner = await connect("none");
		try {
			for (const testCase of cases) await assertRefusal(owner, testCase);
		} finally {
			await owner.end();
		}
	}

	const readDeal = async () =>
		unstamped(
			(await db.query("select everything_about_deal($1) as deal", [DEAL]))
				.rows[0].deal,
		);

	const readParty = async (wanted = SUBJECT) =>
		unstamped(
			(await db.query("select everything_about_party($1) as party", [wanted]))
				.rows[0].party,
		);

	const withParty = (run: () => Promise<unknown>) =>
		rolledBack(async () => {
			await db.query(`insert into party (id, kind, name, how_found) values
			('${SUBJECT}', 'person', 'Example Reader', 'referral'),
			('${COMPANY}', 'company', 'Example Company', 'referral')`);
			await run();
		});

	// This transaction's history, without the times rows were stored.
	const history = async (client: Queryable = db) =>
		(
			await client.query(
				`select table_name, record - 'created_at' as record, action, old_value - 'created_at' as old_value,
				new_value - 'created_at' as new_value, changed_by_user_id, changed_by_job, changed_for_user_id, merge_of
			from change where changed_at = now() order by id`,
			)
		).rows;

	// Per account: how many posts compared, then the best and the worst.
	const compared = async (client: Queryable = db) =>
		(
			await client.query("select posts_at_day_7($1) as read", [DAY_7])
		).rows[0].read.accounts.map(
			(account: {
				platform: string;
				posts: number;
				best: { id: string };
				worst: { id: string };
			}) => [
				account.platform,
				account.posts,
				account.best.id,
				account.worst.id,
			],
		);

	return {
		db,
		connect,
		rolledBack,
		withIsolatedNextDatabase,
		assertOwnerRefusals,
		readDeal,
		readParty,
		withParty,
		history,
		compared,
		target,
	};
}
