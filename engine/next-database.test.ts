import assert from "node:assert/strict";
import { test } from "node:test";
import type { Case } from "./next-database.test-support.ts";
import {
	AGENT,
	asJob,
	assertRefusal,
	asUser,
	BAY,
	BROKERAGES,
	CALL,
	CHECK_AT_COMMIT,
	CLAIM,
	CLIENT,
	CLOSED,
	COMPANY,
	cancel,
	DEAL,
	DOCTOR,
	DUPLICATE,
	DUPLICATE_TITLE_COMPANY,
	EDITED,
	ELSEWHERE,
	EMAIL,
	earlierOwner,
	earlierParty,
	expected,
	HOME,
	IN_REACH,
	IN_STATE,
	INSTAGRAM,
	id,
	insert,
	LEAD,
	LENDER_DEAL,
	LENDERS,
	LINKEDIN,
	MISSING,
	NO_RESPONSE,
	NOT_MEASURED,
	NPIS,
	newCriticalDate,
	newEmail,
	newIntroduction,
	newLeadDraft,
	newLink,
	newMark,
	newMembershipReview,
	newPost,
	newReading,
	newReview,
	newText,
	noResponse,
	notGranted,
	OLD,
	OPEN,
	offer,
	PDF_FILE,
	PHOTO_FILE,
	PROPERTY,
	phases,
	post,
	registerNextDatabaseHooks,
	rounds,
	SCHEMA,
	STATEWIDE,
	STORED_AT,
	SUBJECT,
	TEAMMATE,
	USER,
	unstamped,
	VENDOR,
	X,
} from "./next-database.test-support.ts";

const {
	db,
	connect,
	rolledBack,
	assertOwnerRefusals,
	readDeal,
	readParty,
	withParty,
} = registerNextDatabaseHooks();

// Referenced only by its role, so removing it can break exactly one link.
const ROLE_ONLY = id(15);

const NEXT_ROUND = offer(4, 3, AGENT, "listing_agent");

const newClaim = (row: Record<string, string | number>) =>
	insert("offer_claim", {
		offer_id: id(101),
		claim_type: "finality",
		...row,
	});

// Only today's mail, copied by the owner, may lack its Message-ID.
const emailWithoutId = (activity: string, subject: string, imported: boolean) =>
	`insert into activity (id, kind, happened_at) values ('${activity}', 'email', '2026-03-01');
	insert into email (activity_id, message_id, sender, subject, body${imported ? ", imported" : ""})
	values ('${activity}', null, 'avery@example.com', '${subject}', 'Example'${imported ? ", true" : ""})`;

const TERMS = [
	"rent_per_sf_yr",
	"nnn_per_sf_yr",
	"term_months",
	"ti_per_sf",
	"free_rent_months",
	"escalation_pct",
	"commencement_days_after_delivery",
];

const MERGED = `insert into party (id, kind, name) values
	('${DUPLICATE}', 'person', 'A. Example'), ('${OLD}', 'person', 'Avery E. Example');
select merge_party('${DUPLICATE}', '${AGENT}')`;

const PUBLISHED = {
	status: "published",
	platform_post_id: "example-new",
	published_at: "2026-06-09",
};

const NEW_ACCOUNT = `insert into social_account (id, platform, owner_party_id, handle)
	values ('${id(503)}', 'facebook', '${USER}', 'example-page')`;

const newMedium = (row: Record<string, string | number>) =>
	insert("post_media", {
		post_id: post(8),
		format: "photo",
		position: 1,
		document_id: PHOTO_FILE,
		content_type: "image/jpeg",
		...row,
	});

const newSignIn = (row: Record<string, string>) =>
	insert("social_sign_in", {
		social_account_id: LINKEDIN,
		platform_account_id: "example-person-1",
		signed_in_by_user_id: USER,
		signed_in_at: "2026-07-30T15:00:00+00:00",
		expires_at: "2026-09-28T15:00:00+00:00",
		scopes: "{w_member_social}",
		...row,
	});

const newAddress = (row: Record<string, string>) =>
	insert("party_email", {
		party_id: AGENT,
		address: "avery@example.com",
		label: "work",
		...row,
	});

const piece = (row: Record<string, string | number>) =>
	insert("territory_piece", { territory_id: HOME, ...row });

const newPhone = (row: Record<string, string | null>) =>
	insert("party_phone", {
		party_id: AGENT,
		number: "+12175550100",
		extension: null,
		label: "work",
		...row,
	});

const LEASE = id(700);

const LEASE_RECORD = id(720);

const newLease = (row: Record<string, string | number | null> = {}) => {
	const { deal_id = DEAL, property_id = PROPERTY, ...version } = row;
	const record =
		property_id === PROPERTY && deal_id === DEAL ? LEASE_RECORD : id(721);
	return `${insert("lease", { id: record, deal_id, property_id, party_id: CLIENT })} on conflict (id) do nothing;
		${insert("lease_version", {
			id: LEASE,
			lease_id: record,
			version: 1,
			offer_id: id(102),
			document_id: PDF_FILE,
			executed_on: "2026-04-01",
			commencement_on: "2026-07-01",
			expiration_on: "2033-06-30",
			...version,
		})}`;
};

const newOption = (row: Record<string, string | number | null> = {}) =>
	insert("lease_option", {
		lease_version_id: LEASE,
		number: 1,
		kind: "renewal",
		notice_on: "2032-12-31",
		terms: "Example five-year renewal",
		...row,
	});

const buildingFact = (column: string, value: string | number): Case => [
	`update property set ${column} = ${value} where id = '${IN_REACH}'`,
	`property_${column}_check`,
];

const RULES: Record<string, Case[]> = {
	"tours use meetings rather than a separate activity kind": [
		[
			insert("activity", { kind: "tour", happened_at: "2026-04-02T15:00:00Z" }),
			"activity_kind_check",
		],
	],
	"outside leases and renewal deals keep checked identities": [
		[
			`${newLease()}; ${insert("lease", { id: id(722), party_id: CLIENT, property_id: PROPERTY, deal_id: DEAL })}`,
			"lease_deal_id_key",
		],
		[
			`${newLease()}; update deal set reason = 'renewal', renews_lease_id = '${LEASE_RECORD}' where id = '${DEAL}'`,
			"deal_renews_another_lease",
		],
		[
			newLease({ lease_id: MISSING, offer_id: null }),
			"lease_version_lease_id_fkey",
		],
		[
			`${newLease()}; ${insert("deal", { name: "Example Incorrect Reason", owner_user_id: USER, reason: "start_up", renews_lease_id: LEASE_RECORD })}`,
			"deal_renewal_names_lease",
		],
		[
			insert("lease", {
				party_id: CLIENT,
				property_id: PROPERTY,
				client_role: "vendor",
			}),
			"lease_client_role_check",
		],
		[
			insert("lease", { party_id: MISSING, property_id: PROPERTY }),
			"lease_party_id_fkey",
		],
		[
			insert("lease", { party_id: CLIENT, property_id: MISSING }),
			"lease_property_id_fkey",
		],
		[newLease({ deal_id: null }), "lease_from_accepted_offer"],
		[
			insert("lease", {
				party_id: AGENT,
				property_id: PROPERTY,
				deal_id: DEAL,
			}),
			"lease_deal_id_party_id_client_role_fkey",
		],
		["update lease set party_id = null", notGranted("lease")],
		["delete from lease", notGranted("lease")],
		["truncate lease", notGranted("lease")],
		["update deal set reason = 'renewal'", "deal_renewal_names_lease"],
		[
			insert("deal", {
				name: "Example Renewal",
				owner_user_id: USER,
				reason: "renewal",
				renews_lease_id: MISSING,
			}),
			"deal_renews_lease_id_fkey",
		],
	],
	"critical dates start proposed and only a user confirms or resolves them": [
		[newCriticalDate({ status: "open" }), "critical_date_starts_proposed"],
		[
			newCriticalDate({ confirmed_by_user_id: USER }),
			"critical_date_starts_proposed",
		],
		[newCriticalDate({ kind: "unknown" }), "critical_date_kind_check"],
		[newCriticalDate({ source: " " }), "critical_date_source_check"],
		[
			newCriticalDate({ offer_id: id(102), document_id: PDF_FILE }),
			"critical_date_one_source",
		],
		[newCriticalDate({ option_number: "1" }), "critical_date_option_on_lease"],
		[
			`${newLease()}; ${newCriticalDate({ lease_version_id: LEASE, deal_id: LENDER_DEAL })}`,
			"critical_date_lease_on_deal",
		],
		[
			`${newLease()}; ${newCriticalDate({ lease_version_id: LEASE, option_number: "1" })}`,
			"critical_date_lease_version_id_option_number_fkey",
		],
		[
			`${newCriticalDate()}; update critical_date set status = 'open'; ${asJob("agent", USER)}; update critical_date set status = 'done', resolution_reason = 'Example completed'`,
			"critical_date_user_decides",
		],
		[newCriticalDate({ deal_id: MISSING }), "critical_date_deal_id_fkey"],
		[
			newCriticalDate({ offer_id: id(102), deal_id: LENDER_DEAL }),
			"critical_date_offer_id_deal_id_fkey",
		],
		[
			`${newCriticalDate()}; ${asJob("agent", USER)}; update critical_date set status = 'open'`,
			"critical_date_user_decides",
		],
		[
			`${newCriticalDate()}; update critical_date set status = 'done', resolution_reason = 'Example completed'`,
			"critical_date_status_moves",
		],
		[
			`${newCriticalDate()}; update critical_date set status = 'open'; update critical_date set status = 'done'`,
			"critical_date_resolution_whole",
		],
		[
			`${newCriticalDate()}; update critical_date set status = 'open'; update critical_date set status = 'done', resolution_reason = 'Example completed';
			update critical_date set status = 'open'`,
			"critical_date_status_moves",
		],
		[
			"update critical_date set confirmed_at = now()",
			notGranted("critical_date"),
		],
		[
			"update critical_date set due_on = current_date",
			notGranted("critical_date"),
		],
		["delete from critical_date", notGranted("critical_date")],
	],
	"leases preserve sourced terms and a consecutive history on their deal": [
		[newLease({ version: 0 }), "lease_version_version_check"],
		[newLease({ version: 2 }), "lease_version_lease_id_previous_version_fkey"],
		[
			newLease({ property_id: ELSEWHERE, offer_id: null }),
			"lease_deal_id_property_id_fkey",
		],
		[newLease({ document_id: MISSING }), "lease_version_document_id_fkey"],
		[
			newLease({ document_id: null }),
			{
				code: "23502",
				message:
					'null value in column "document_id" of relation "lease_version" violates not-null constraint',
			},
		],
		[newLease({ offer_id: id(100) }), "lease_from_accepted_offer"],
		[
			`insert into deal_property values ('${DEAL}', '${ELSEWHERE}');
			${newLease({ property_id: ELSEWHERE })}`,
			"lease_from_accepted_offer",
		],
		[
			`${newLease()}; ${newLease({ id: id(701) })}`,
			"lease_version_lease_id_version_key",
		],
		...[
			"rent_per_sf_yr",
			"nnn_per_sf_yr",
			"ti_per_sf",
			"free_rent_months",
			"escalation_pct",
			"rent_days_after_delivery",
		].map(
			(field): Case => [
				newLease({ [field]: -1 }),
				`lease_version_${field}_check`,
			],
		),
		[newLease({ term_months: 0 }), "lease_version_term_months_check"],
		[newLease({ expiration_on: "2026-07-01" }), "lease_dates_in_order"],
		[newLease({ executed_on: "2034-01-01" }), "lease_dates_in_order"],
		[
			newLease({ rent_starts_on: "2026-07-01", rent_days_after_delivery: 30 }),
			"lease_rent_date_or_days",
		],
		[
			newLease({ expense_structure: " " }),
			"lease_version_expense_structure_check",
		],
		...[
			"update lease_version set version = 2",
			"delete from lease_version",
			"truncate lease_version",
		].map((sql): Case => [sql, notGranted("lease_version")]),
	],
	"lease options have a kind, exact notice deadline and terms, and remain history":
		[
			[newOption(), "lease_option_lease_version_id_fkey"],
			[
				`${newLease()}; ${newOption({ notice_on: "2040-01-01" })}`,
				"lease_option_before_expiration",
			],
			[
				`${newLease()}; ${newOption({ kind: "other" })}`,
				"lease_option_kind_check",
			],
			[
				`${newLease()}; ${newOption({ number: 0 })}`,
				"lease_option_number_check",
			],
			[
				`${newLease()}; ${newOption({ terms: " " })}`,
				"lease_option_terms_check",
			],
			[`${newLease()}; ${newOption()}; ${newOption()}`, "lease_option_pkey"],
			[
				`${newLease()}; ${newOption({ notice_on: null })}`,
				{
					code: "23502",
					message:
						'null value in column "notice_on" of relation "lease_option" violates not-null constraint',
				},
			],
			...[
				"update lease_option set notice_on = current_date",
				"delete from lease_option",
				"truncate lease_option",
			].map((sql): Case => [sql, notGranted("lease_option")]),
		],
	"a link to a record that does not exist is refused": [
		[
			`insert into deal_party values ('${LENDER_DEAL}', '${MISSING}', 'client')`,
			"deal_party_party_id_fkey",
		],
		[newPost({ idea_id: MISSING }), "post_idea_id_fkey"],
		[
			`insert into party (id, kind, name) values ('${ROLE_ONLY}', 'person', 'Example');
			insert into party_role values ('${ROLE_ONLY}', 'listing_agent');
			delete from party where id = '${ROLE_ONLY}'`,
			"party_role_party_id_fkey",
		],
	],
	"the role list refuses a role it does not hold": [
		[
			`insert into party_role values ('${AGENT}', 'mayor')`,
			"party_role_role_fkey",
		],
		[
			`insert into deal_party values ('${DEAL}', '${AGENT}', 'mayor')`,
			"deal_party_role_fkey",
		],
	],
	"the same link is stored once": [
		[
			`insert into deal_party values ('${DEAL}', '${AGENT}', 'listing_agent')`,
			"deal_party_pkey",
		],
	],
	"a person or company has a known kind, and a name the engine saves is never blank":
		[
			[
				"insert into party (kind, name) values ('household', 'Example')",
				"party_kind_check",
			],
			[
				`${asUser(USER)}; insert into party (kind, name) values ('person', ' ')`,
				"party_name_saved_nonblank",
			],
			[
				`${asUser(USER)}; update party set name = '' where id = '${AGENT}'`,
				"party_name_saved_nonblank",
			],
		],
	"an NPI is ten digits ending in its check digit, and is held by one person or company":
		[
			...[
				"900000001",
				"90000000150",
				"9000000016",
				"900000001x",
				" 900000001",
				"9000000015\n",
			].map(
				(npi): Case => [
					`update party set npi = '${npi}' where id = '${AGENT}'`,
					"npi_shape",
				],
			),
			[
				`update party set npi = '${NPIS[0]}' where id = '${AGENT}'`,
				"party_npi_key",
			],
		],
	"a specialty is a person's, from the specialty list, each once": [
		[
			`insert into party_specialty (person_id, specialty) values ('${CLIENT}', 'orthodontics')`,
			"party_specialty_person_id_person_kind_fkey",
		],
		[
			`insert into party_specialty (person_id, specialty) values ('${DOCTOR}', 'podiatry')`,
			"party_specialty_specialty_fkey",
		],
		[
			`insert into party_specialty (person_id, specialty) values ('${DOCTOR}', 'general_dentistry')`,
			"party_specialty_pkey",
		],
	],
	"do not contact is set once per person or company, with a reason that never changes":
		[
			[
				`insert into do_not_contact (party_id, reason) values ('${MISSING}', 'Example')`,
				"do_not_contact_party_id_fkey",
			],
			[
				`insert into do_not_contact (party_id, reason) values ('${CLIENT}', ' \t')`,
				"do_not_contact_reason_check",
			],
			[
				`insert into do_not_contact (party_id, reason) values ('${AGENT}', 'Example')`,
				"do_not_contact_pkey",
			],
			[
				"update do_not_contact set reason = 'Example'",
				notGranted("do_not_contact"),
			],
		],
	"an outside id is import history for one person, company or deal, once per source":
		[
			...[`'${CLIENT}', '${DEAL}'`, "null, null"].map(
				(records): Case => [
					`insert into outside_id (source, value, party_id, deal_id) values ('salesforce', 'a0EXAMPLE0000002', ${records})`,
					"outside_id_one_record",
				],
			),
			[
				`insert into outside_id (source, value, deal_id) values ('salesforce', 'a0EXAMPLE0000001', '${DEAL}')`,
				"outside_id_pkey",
			],
			[
				`insert into outside_id (source, value, deal_id) values ('Sales Force', 'a0EXAMPLE0000002', '${DEAL}')`,
				"outside_id_source_check",
			],
			[
				`insert into outside_id (source, value, deal_id) values ('roster', ' 12', '${DEAL}')`,
				"outside_id_value_check",
			],
			[
				"update outside_id set value = 'a0EXAMPLE0000002'",
				notGranted("outside_id"),
			],
			["delete from outside_id", notGranted("outside_id")],
		],
	"a merge joins two live records of one kind, keeps users and refuses two NPIs":
		[
			...[
				[LENDERS[1], AGENT],
				[AGENT, AGENT],
				[OLD, DUPLICATE],
				[AGENT, DUPLICATE],
			].map(
				([from, into]): Case => [
					`${MERGED}; select merge_party('${from}', '${into}')`,
					"merge_party_two_of_a_kind",
				],
			),
			[`select merge_party('${USER}', '${AGENT}')`, "merge_party_keeps_users"],
			// A caller's own table must not stand in for the schema's.
			[
				`create temp table app_user (id uuid); select merge_party('${USER}', '${TEAMMATE}')`,
				"merge_party_keeps_users",
			],
			[
				`update party set npi = '${NPIS[2]}' where id = '${AGENT}'; select merge_party('${DOCTOR}', '${AGENT}')`,
				"merge_party_one_npi",
			],
		],
	"nothing new points at a merged-away record, and it never comes back": [
		[
			`${MERGED}; insert into party_role values ('${DUPLICATE}', 'client')`,
			"party_role_party_id_fkey",
		],
		[
			`${MERGED}; insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'Example')`,
			"party_never_merged",
		],
	],
	"a person works at a company, ending no earlier than they started, linked once":
		[
			[
				`insert into party_company (person_id, company_id) values ('${CLIENT}', '${BROKERAGES[0]}')`,
				"party_company_person_id_person_kind_fkey",
			],
			[
				`insert into party_company (person_id, company_id) values ('${AGENT}', '${AGENT}')`,
				"party_company_company_id_company_kind_fkey",
			],
			[
				`insert into party_company (person_id, company_id, started_on, ended_on)
				values ('${AGENT}', '${BROKERAGES[0]}', '2026-02-02', '2026-02-01')`,
				"party_company_check",
			],
			[
				`insert into party_company (person_id, company_id, started_on) values ('${AGENT}', '${BROKERAGES[0]}', '2020-01-06')`,
				"party_company_person_id_company_id_started_on_key",
			],
			[
				`insert into party_company (person_id, company_id)
				values ('${AGENT}', '${CLIENT}'), ('${AGENT}', '${CLIENT}')`,
				"party_company_person_id_company_id_started_on_key",
			],
		],
	"an email is kept once per person or company, in one form, with one primary":
		[
			[newAddress({}), "party_email_address_party_id_key"],
			...[
				"Avery@example.com",
				"Avery Example <avery@example.com>",
				"avery@example.com, avery@example.net",
				"avery @example.com",
				"avery@example",
				"avery\u00a0@example.com",
				"avery\u200b@example.com",
			].map(
				(address): Case => [newAddress({ address }), "email_address_shape"],
			),
			[
				newAddress({ address: "avery@example.org", label: "mobile" }),
				"party_email_label_check",
			],
			[
				newAddress({ address: "avery@example.org", is_primary: "true" }),
				"party_email_one_primary",
			],
			[
				`insert into activity (id, kind, happened_at) values ('${id(303)}', 'email', now());
				insert into email (activity_id, message_id, sender, subject, body)
				values ('${id(303)}', '<sender@example.com>', 'Avery@Example.com', 'Example', 'Example')`,
				"email_address_shape",
			],
		],
	"a phone number is kept once per person or company, in one form, with one primary":
		[
			[
				newPhone({ extension: "12" }),
				"party_phone_number_extension_party_id_key",
			],
			[
				newPhone({ number: "+12175550101", label: "mobile" }),
				"party_phone_number_extension_party_id_key",
			],
			...[
				"(217) 555-0100",
				"+1 217 555 0100",
				"2175550100",
				"+1217555010",
				"+12171550100",
				"+0442079460123",
			].map((number): Case => [newPhone({ number }), "phone_number_shape"]),
			[newPhone({ extension: "x12" }), "party_phone_extension_check"],
			[
				newPhone({ number: "+12175550102", label: "fax" }),
				"party_phone_label_check",
			],
			[
				newPhone({ number: "+12175550102", is_primary: "true" }),
				"party_phone_one_primary",
			],
		],
	"a deal's phase history is kept, comes from the phase list, and a dead deal says why":
		[
			[
				`insert into deal_phase_change values ('${DEAL}', now(), 'dead', null)`,
				"deal_phase_change_dead_has_reason",
			],
			[
				`insert into deal_phase_change values ('${DEAL}', now(), 'paused', null)`,
				"deal_phase_change_phase_fkey",
			],
			[
				"update deal_phase_change set reason = 'Example'",
				notGranted("deal_phase_change"),
			],
			["delete from deal_phase_change", notGranted("deal_phase_change")],
			["truncate deal_phase_change", notGranted("deal_phase_change")],
		],
	"a deal's kind and reason each come from their own list": [
		[`update deal set kind = 'sublease'`, "deal_kind_fkey"],
		[`update deal set kind = 'start_up'`, "deal_kind_fkey"],
		[`update deal set reason = 'lease'`, "deal_reason_fkey"],
	],
	"a deal has exactly one deal owner, a user": [
		[
			"insert into deal (name) values ('Example')",
			{
				code: "23502",
				message:
					'null value in column "owner_user_id" of relation "deal" violates not-null constraint',
			},
		],
		[`update deal set owner_user_id = '${CLIENT}'`, "deal_owner_user_id_fkey"],
	],
	"a deal's market comes from the market list, and its closed value is more than zero":
		[
			[`update deal set market_id = '${MISSING}'`, "deal_market_id_fkey"],
			["update deal set closed_value = 0", "deal_closed_value_check"],
		],
	"a parked deal says why, and only a parked deal has a note, never blank": [
		["update deal set parking_reason = 'on_hold'", "deal_parking_reason_check"],
		[
			"update deal set parking_note = 'Example note'",
			"deal_parking_note_when_parked",
		],
		[
			"update deal set parking_reason = 'other', parking_note = ' '",
			"deal_parking_note_check",
		],
	],
	"a job alone never parks, revives or flags a deal": [
		[
			`${asJob("mail_capture")}; update deal set parking_reason = 'other'`,
			"deal_parked_or_flagged_by_a_user",
		],
		[
			`${asJob("mail_capture")}; update deal set needs_attention = true`,
			"deal_parked_or_flagged_by_a_user",
		],
		[
			`${asJob("old_system")}; insert into deal (name, owner_user_id, parking_reason) values ('Example', '${USER}', 'other')`,
			"deal_parked_or_flagged_by_a_user",
		],
	],
	"lead attention is never unknown and only a user can set or clear it": [
		[
			`${asJob("old_system")}; update party_role set needs_attention = true where party_id = '${LEAD}' and role = 'lead'`,
			"lead_flagged_by_a_user",
		],
		[
			`update party_role set needs_attention = true where party_id = '${LEAD}' and role = 'lead';
				${asJob("old_system")}; update party_role set needs_attention = false where party_id = '${LEAD}' and role = 'lead'`,
			"lead_flagged_by_a_user",
		],
		[
			`update party_role set needs_attention = true where party_id = '${VENDOR}' and role = 'vendor'`,
			"party_role_attention_only_on_lead",
		],
		[
			`update party_role set needs_attention = null where party_id = '${LEAD}' and role = 'lead'`,
			{
				code: "23502",
				message:
					'null value in column "needs_attention" of relation "party_role" violates not-null constraint',
			},
		],
	],
	"a deal needs attention or not, never unknown": [
		[
			"update deal set needs_attention = null",
			{
				code: "23502",
				message:
					'null value in column "needs_attention" of relation "deal" violates not-null constraint',
			},
		],
	],
	"a round number is used once per deal and answers an earlier round": [
		[offer(3, 2, AGENT, "listing_agent"), "offer_deal_id_round_key"],
		[offer(4, 4, AGENT, "listing_agent"), "offer_answers_earlier_round"],
		[offer(9, 8, AGENT, "listing_agent"), "offer_deal_id_answers_round_fkey"],
	],
	"a round comes from someone on the deal about a property it is considering": [
		[
			offer(4, 3, CLIENT, "listing_agent"),
			"offer_deal_id_from_party_id_from_role_fkey",
		],
		[
			offer(4, 3, AGENT, "listing_agent", { property_id: ELSEWHERE }),
			"offer_deal_id_property_id_fkey",
		],
	],
	"a round's terms are never negative": TERMS.map((term) => [
		offer(4, 3, AGENT, "listing_agent", { [term]: -1 }),
		`offer_${term}_check`,
	]),
	"a round's submarket, when recorded, is soft, balanced or tight": [
		[
			offer(4, 3, AGENT, "listing_agent", { submarket_condition: "hot" }),
			"offer_submarket_condition_check",
		],
	],
	"rent starts on a date or a number of days after delivery, never both": [
		[
			offer(4, 3, AGENT, "listing_agent", {
				commencement_on: "2026-09-01",
				commencement_days_after_delivery: 90,
			}),
			"offer_commencement_date_or_days",
		],
	],
	"an activity has a supported kind, and each about link names one record once":
		[
			[
				insert("activity_about", { activity_id: CALL, property_id: MISSING }),
				"activity_about_property_id_fkey",
			],
			[
				"insert into activity (kind, happened_at) values ('fax', now())",
				"activity_kind_check",
			],
			[
				`insert into activity_about (activity_id, deal_id, party_id) values ('${CALL}', '${DEAL}', '${CLIENT}')`,
				"activity_about_one_record",
			],
			[
				`insert into activity_about (activity_id) values ('${CALL}')`,
				"activity_about_one_record",
			],
			[
				`insert into activity_about (activity_id, deal_id) values ('${CALL}', '${DEAL}')`,
				"activity_about_activity_id_deal_id_party_id_property_id_key",
			],
		],
	"an email is stored once, belongs to an email activity, and is about a record":
		[
			[newEmail(id(303), "<counter-2@example.com>"), "email_message_id_key"],
			[newEmail(id(303), " <padded@example.com>"), "email_message_id_check"],
			[
				`insert into email (activity_id, message_id, sender, subject, body)
				values ('${CALL}', '<call@example.com>', 'avery@example.com', 'Example', 'Example')`,
				"email_activity_id_activity_kind_fkey",
			],
			[
				`insert into email_document (email_activity_id, document_id) values ('${CALL}', '${id(201)}')`,
				"email_document_email_activity_id_fkey",
			],
			[`${newEmail(id(303))}; ${CHECK_AT_COMMIT}`, "email_about_a_record"],
			[
				`delete from activity_about where activity_id = '${EMAIL}'; ${CHECK_AT_COMMIT}`,
				"email_about_a_record",
			],
			["truncate activity_about", notGranted("activity_about")],
			[
				`update activity_about set activity_id = '${CALL}' where activity_id = '${EMAIL}'`,
				notGranted("activity_about"),
			],
			[`update email set activity_id = '${CALL}'`, notGranted("email")],
			[
				emailWithoutId(id(303), "Example", false),
				"email_message_id_unless_imported",
			],
			[emailWithoutId(id(303), "Example", true), notGranted("email")],
			[newEmail(id(303), ""), "email_message_id_not_blank"],
			[newEmail(id(303), "\t"), "email_message_id_not_blank"],
			...["   ", "", "\t"].map(
				(conversationId): Case => [
					newEmail(id(303), undefined, conversationId),
					"email_conversation_id_not_blank",
				],
			),
		],
	"a next step is about exactly one record": [
		[
			`insert into next_step (what, deal_id, party_id) values ('Example', '${DEAL}', '${CLIENT}')`,
			"next_step_one_record",
		],
		["insert into next_step (what) values ('Example')", "next_step_one_record"],
	],
	"a change names the user or the job that made it": [
		[
			`${asUser("")}; insert into deal (name) values ('Example')`,
			"change_names_who_made_it",
		],
		[
			`${asUser("")}; update deal set name = 'Example'`,
			"change_names_who_made_it",
		],
		[
			`${asJob("mailroom")}; update deal set name = 'Example'`,
			"deal_changed_by_job_fkey",
		],
		[
			`${asJob("mail_capture", CLIENT)}; update deal set name = 'Example'`,
			"deal_changed_for_user_id_fkey",
		],
		["insert into job values ('mailroom', 'Example')", notGranted("job")],
		[
			`${asUser(CLIENT)}; update deal set name = 'Example'`,
			"deal_changed_by_user_id_fkey",
		],
		[
			`${asUser(AGENT)}; insert into party (kind, name) values ('person', 'Example'); ${CHECK_AT_COMMIT}`,
			"party_changed_by_user_id_fkey",
		],
		[`insert into app_user (id) values ('${AGENT}')`, notGranted("app_user")],
	],
	"a round is never rewritten or removed, and one round per deal is accepted": [
		[
			"update offer set rent_per_sf_yr = 30 where round = 1",
			notGranted("offer"),
		],
		["delete from offer where round = 3", notGranted("offer")],
		["truncate offer cascade", notGranted("offer")],
		[
			`delete from offer_document where document_id = '${id(200)}'`,
			notGranted("offer_document"),
		],
		[
			`${NEXT_ROUND}; update offer set status = 'accepted' where round = 4`,
			"offer_one_accepted_per_deal",
		],
	],
	"a claim is on a round, of a listed type, once per round, and like the round is never rewritten or removed":
		[
			[newClaim({ offer_id: MISSING }), "offer_claim_offer_id_fkey"],
			[newClaim({ claim_type: "unknown" }), "offer_claim_claim_type_fkey"],
			[
				"insert into claim_type values ('deadline', 'Deadline')",
				"claim_type_slug_check",
			],
			[newClaim({ claim_type: "authority" }), "offer_claim_pkey"],
			[
				newClaim({ floor_rent_per_sf_yr: 0 }),
				"offer_claim_floor_rent_per_sf_yr_check",
			],
			[newClaim({ quote: " \n" }), "offer_claim_quote_check"],
			[newClaim({ note: "" }), "offer_claim_note_check"],
			...[
				"update offer_claim set quote = 'Example'",
				"delete from offer_claim",
				"truncate offer_claim",
			].map((sql): Case => [sql, notGranted("offer_claim")]),
		],
	"a round's status moves only out of open, or from accepted to superseded": [
		[
			"update offer set status = 'accepted' where round = 1",
			"offer_status_moves",
		],
		["update offer set status = 'open' where round = 3", "offer_status_moves"],
		[
			"update offer set status = 'superseded' where round = 3; update offer set status = 'accepted' where round = 3",
			"offer_status_moves",
		],
		[
			`${NEXT_ROUND}; update offer set status = 'superseded' where round = 4`,
			"offer_status_moves",
		],
	],
	"a round is superseded only when a later round of its deal is accepted": [
		[
			`update offer set status = 'superseded' where round = 3; ${CHECK_AT_COMMIT}`,
			"offer_superseded_by_later_acceptance",
		],
		[
			`update offer set status = 'superseded' where round = 3; ${NEXT_ROUND}; ${CHECK_AT_COMMIT}`,
			"offer_superseded_by_later_acceptance",
		],
		[
			`${offer(4, 3, AGENT, "listing_agent", { status: "superseded" })}; ${CHECK_AT_COMMIT}`,
			"offer_superseded_by_later_acceptance",
		],
	],
	"a social account is on a known platform, once per handle in any case": [
		[
			`insert into social_account (platform, owner_party_id, handle) values ('myspace', '${USER}', 'example')`,
			"social_account_platform_check",
		],
		[
			`insert into social_account (platform, owner_party_id, handle) values ('x', '${USER}', 'JordanExample')`,
			"social_account_one_per_handle",
		],
		[
			`insert into social_account (platform, owner_party_id, handle) values ('x', '${USER}', '\t')`,
			"social_account_handle_check",
		],
	],
	"a social account's platform id is never blank, used once per platform, and fixed once someone signed in as it":
		[
			[
				`insert into social_account (platform, owner_party_id, handle, platform_account_id)
				values ('linkedin', '${USER}', 'another-example', 'example-person-1')`,
				"social_account_platform_platform_account_id_key",
			],
			[
				`update social_account set platform_account_id = ' ' where id = '${X}'`,
				"social_account_platform_account_id_check",
			],
			[
				`update social_account set platform_account_id = 'example-person-2' where id = '${LINKEDIN}'`,
				"social_sign_in_social_account_id_platform_account_id_fkey",
			],
		],
	"a sign-in is as its account's own platform id, expires after it starts, and is never rewritten or removed":
		[
			[
				newSignIn({ platform_account_id: "example-person-2" }),
				"social_sign_in_social_account_id_platform_account_id_fkey",
			],
			[
				newSignIn({ expires_at: "2026-07-30T15:00:00+00:00" }),
				"social_sign_in_check",
			],
			[
				"update social_sign_in set expires_at = null",
				notGranted("social_sign_in"),
			],
			["delete from social_sign_in", notGranted("social_sign_in")],
		],
	"only the schema adds a platform's metrics or formats": [
		[
			"insert into platform_metric values ('x', 'saves')",
			notGranted("platform_metric"),
		],
		[
			"insert into platform_format values ('x', 'document')",
			notGranted("platform_format"),
		],
	],
	"a post's format is one its platform offers": [
		[newPost({ format: "reel" }), "post_platform_format_fkey"],
		[
			newPost({
				...PUBLISHED,
				social_account_id: INSTAGRAM,
				platform: "instagram",
				format: "document",
			}),
			"post_platform_format_fkey",
		],
	],
	"a post's status is known, only a published post has its platform id and time, and a failed or cancelled one says why":
		[
			[newPost({ platform: "x" }), "post_social_account_id_platform_fkey"],
			[newPost({ status: "removed" }), "post_status_check"],
			[newPost({ status: "publishing" }), "post_status_moves"],
			[
				newPost({ status: "cancelled", reason: "Example" }),
				"post_status_moves",
			],
			[newPost({ status: "failed" }), "post_failed_or_cancelled_says_why"],
			[newPost({ reason: "Example" }), "post_failed_or_cancelled_says_why"],
			[newPost({ status: "failed", reason: " " }), "post_reason_check"],
			[
				newPost({ status: "published", platform_post_id: "example-9" }),
				"post_published_has_id_and_time",
			],
			[
				newPost({ status: "published", published_at: "2026-06-09" }),
				"post_published_has_id_and_time",
			],
			[
				newPost({
					status: "failed",
					reason: "Example",
					platform_post_id: "example-9",
				}),
				"post_published_has_id_and_time",
			],
			[
				newPost({ ...PUBLISHED, platform_post_id: "example-1" }),
				"post_social_account_id_platform_post_id_key",
			],
		],
	"a post moves from scheduled to publishing or cancelled, and from publishing to published or failed":
		[
			[
				`update post set status = 'published', platform_post_id = 'example-8', published_at = now()
				where id = '${post(8)}'`,
				"post_status_moves",
			],
			[
				`update post set status = 'failed', reason = 'Example' where id = '${post(8)}'`,
				"post_status_moves",
			],
			[
				`${CLAIM}; update post set status = 'scheduled' where id = '${post(8)}'`,
				"post_status_moves",
			],
			[
				`${CLAIM}; update post set status = 'cancelled', reason = 'Example' where id = '${post(8)}'`,
				"post_status_moves",
			],
		],
	"the engine holds only posts scheduled from its account's engine_publishes_from, and none means never":
		[
			[
				`update social_account set engine_publishes_from = null where id = '${LINKEDIN}'`,
				notGranted("social_account"),
			],
			[
				`insert into social_account (platform, owner_party_id, handle, engine_publishes_from)
				values ('facebook', '${USER}', 'example-page', now())`,
				notGranted("social_account"),
			],
			[
				`${NEW_ACCOUNT}; delete from social_account where id = '${id(503)}'; ${NEW_ACCOUNT};
				${newPost({ social_account_id: id(503), platform: "facebook" })}`,
				"post_engine_publishes_from",
			],
			[
				newPost({ scheduled_at: "2026-06-08T04:59:59+00:00" }),
				"post_engine_publishes_from",
			],
			[
				newPost({ social_account_id: X, platform: "x" }),
				"post_engine_publishes_from",
			],
		],
	"a post is never removed, and published, failed or cancelled is final": [
		["delete from post where status = 'failed'", notGranted("post")],
		["truncate post cascade", notGranted("post")],
		[
			"update post set reason = 'Another example' where status = 'failed'",
			"post_final",
		],
		[
			`update post set status = 'cancelled', reason = 'Example' where id = '${post(8)}';
		update post set reason = 'Another example' where id = '${post(8)}'`,
			"post_final",
		],
		[`update post set status = 'failed' where id = '${post(1)}'`, "post_final"],
		[
			`update post set published_at = published_at - interval '1 day' where id = '${post(1)}'`,
			"post_final",
		],
		[
			`update post set platform_post_id = 'example-99' where id = '${post(1)}'`,
			"post_final",
		],
	],
	"a post's text is edited as the next version by a user, while it is scheduled and until review closes":
		[
			[newText({ version: 1 }), "post_text_pkey"],
			[newText({ version: 0 }), "post_text_version_check"],
			[newText({ version: 3 }), "post_text_post_id_previous_version_fkey"],
			[newText({ body: " \n" }), "post_text_body_check"],
			[`${asJob("agent")}; ${newText({})}`, "post_text_edit_by_a_user"],
			[newText({ post_id: CLOSED }), "post_text_before_review_closes"],
			[`${cancel(OPEN)}; ${newText({})}`, "post_text_before_review_closes"],
			["update post_text set body = 'Example'", notGranted("post_text")],
			["delete from post_text", notGranted("post_text")],
		],
	"a post's media fit its format, in order, are the files' own type, and change only by a new file":
		[
			[
				newMedium({ post_id: post(5), format: "text" }),
				"post_media_fits_format",
			],
			[newMedium({ position: 2 }), "post_media_fits_format"],
			[
				`${newPost({ id: post(12), format: "photo_set" })};
			${newMedium({ post_id: post(12), format: "photo_set", position: 21 })}`,
				"post_media_position_check",
			],
			[
				newMedium({
					post_id: post(1),
					format: "document",
					document_id: PDF_FILE,
					content_type: "application/pdf",
				}),
				"post_media_post_id_format_fkey",
			],
			[newMedium({}), "post_media_pkey"],
			[
				`${newPost({ id: post(12) })}; ${newMedium({ post_id: post(12), document_id: PDF_FILE })}`,
				"post_media_document_id_content_type_fkey",
			],
			[
				`${newPost({ id: post(12) })}; ${newMedium({ post_id: post(12), document_id: PDF_FILE, content_type: "application/pdf" })}`,
				"post_media_type_fits_format",
			],
			["update post_media set position = 2", notGranted("post_media")],
			["delete from post_media", notGranted("post_media")],
		],
	"a review is a user's edit or cancel before review closes, or no response alone at its close, each once":
		[
			[newReview({ outcome: "approved" }), "post_review_outcome_check"],
			[newReview({ outcome: "edited" }), "post_review_edit_names_its_text"],
			[
				newReview({ outcome: "edited", text_version: 1 }),
				"post_review_text_version_check",
			],
			[
				newReview({ outcome: "edited", text_version: 5 }),
				"post_review_post_id_text_version_fkey",
			],
			[newReview(NO_RESPONSE), "post_review_by_a_user"],
			[
				`${asJob("review_close", USER)}; ${newReview(NO_RESPONSE)}`,
				"post_review_by_a_user",
			],
			[
				`${cancel(OPEN)}; ${asJob("agent")}; ${newReview({ outcome: "cancelled" })}`,
				"post_review_by_a_user",
			],
			[
				`${cancel(CLOSED)}; ${newReview({ post_id: CLOSED, outcome: "cancelled" })}`,
				"post_review_in_window",
			],
			[noResponse({ post_id: OPEN }), "post_review_in_window"],
			[newReview({ outcome: "cancelled" }), "post_review_matches_the_post"],
			[`${cancel(CLOSED)}; ${noResponse()}`, "post_review_matches_the_post"],
			[`${noResponse()}; ${noResponse()}`, "post_review_once"],
			[
				`${EDITED}; update post_review set changed_by_user_id = null`,
				notGranted("post_review"),
			],
			[`${EDITED}; delete from post_review`, notGranted("post_review")],
		],
	"a post's edit, a review and a sign-in name a user": [
		[`${asUser(AGENT)}; ${newText({})}`, "post_text_changed_by_user_id_fkey"],
		[
			`${cancel(OPEN)}; ${asUser(AGENT)}; ${newReview({ outcome: "cancelled" })}`,
			"post_review_changed_by_user_id_fkey",
		],
		[
			newSignIn({ signed_in_by_user_id: AGENT }),
			"social_sign_in_signed_in_by_user_id_fkey",
		],
	],
	"a reading is a metric its post's platform reports, names its source, is never negative, and not measured is a reason, never a zero":
		[
			[newReading({ metric: "saves" }), "measurement_platform_metric_fkey"],
			[newReading({ platform: "x" }), "measurement_post_id_platform_fkey"],
			[newReading({ value: -1 }), "measurement_value_check"],
			[newReading({ value: null }), "measurement_value_or_reason"],
			[
				newReading({ value: 0, not_measured_reason: "Example" }),
				"measurement_value_or_reason",
			],
			[newReading({ source: "\n" }), "measurement_source_check"],
			[
				newReading({ ...NOT_MEASURED, not_measured_reason: " \t\n" }),
				"measurement_not_measured_reason_check",
			],
		],
	"a reading is of a published post, taken no earlier than it was published": [
		[newReading({ post_id: post(8) }), "measurement_after_publishing"],
		[
			newReading({ post_id: post(7), platform: "x" }),
			"measurement_after_publishing",
		],
		[
			newReading({ taken_at: "2026-06-01T14:59:59+00:00" }),
			"measurement_after_publishing",
		],
	],
	"a reading is stored once and never rewritten or removed": [
		[
			`insert into measurement select * from measurement limit 1`,
			"measurement_pkey",
		],
		["update measurement set value = 1", notGranted("measurement")],
		["delete from measurement", notGranted("measurement")],
		["truncate measurement", notGranted("measurement")],
	],
	"a territory piece is exactly one of a whole state, a named market or a distance from a base":
		[
			[piece({}), "territory_piece_one_kind"],
			[piece({ state_fips: "91", market_id: BAY }), "territory_piece_one_kind"],
			[
				piece({
					market_id: BAY,
					base_latitude: 10,
					base_longitude: -150,
					miles: 30,
				}),
				"territory_piece_one_kind",
			],
			[piece({ miles: 30 }), "territory_piece_distance_from_a_base"],
			[
				piece({ state_fips: "91", base_latitude: 10, base_longitude: -150 }),
				"territory_piece_distance_from_a_base",
			],
			[
				piece({ base_latitude: 10, base_longitude: -150, miles: 0 }),
				"territory_piece_miles_check",
			],
			[
				`insert into territory_piece (territory_id, market_id) values ('${HOME}', '${MISSING}')`,
				"territory_piece_market_id_fkey",
			],
		],
	"a state is two digits and a county five, as the Census codes them": [
		[piece({ state_fips: "XA" }), "state_fips_shape"],
		[
			`insert into market_county values ('${BAY}', '9001')`,
			"county_fips_shape",
		],
		[
			`update property set county_fips = '90 01' where id = '${IN_STATE}'`,
			"county_fips_shape",
		],
	],
	"a point is on the earth and has both its latitude and longitude": [
		[
			`update property set latitude = 91 where id = '${IN_REACH}'`,
			"latitude_range",
		],
		[
			`update property set longitude = 181 where id = '${IN_REACH}'`,
			"longitude_range",
		],
		[
			`update property set latitude = null where id = '${IN_REACH}'`,
			"property_point_whole",
		],
		[
			piece({ base_latitude: -91, base_longitude: -150, miles: 30 }),
			"latitude_range",
		],
	],
	"a building's known name, class and type are never blank, and its year built and stories stay in the old ranges":
		[
			buildingFact("name", "' '"),
			buildingFact("building_class", "''"),
			buildingFact("building_type", "' '"),
			buildingFact("year_built", 1799),
			buildingFact("year_built", 2101),
			buildingFact("stories", 0),
			buildingFact("stories", 61),
		],
	"a market's and a territory's name is never blank, and a market's is used once":
		[
			["insert into market (name) values (' ')", "market_name_check"],
			["insert into market (name) values ('Example Bay')", "market_name_key"],
			["insert into territory (name) values ('')", "territory_name_check"],
		],
	"a market's county, a territory's piece and who serves it are each stored once":
		[
			[
				`insert into market_county values ('${BAY}', '90001')`,
				"market_county_pkey",
			],
			[
				piece({ territory_id: STATEWIDE, state_fips: "91" }),
				"territory_piece_once",
			],
			[
				`insert into party_territory (party_id, territory_id, started_on) values ('${USER}', '${HOME}', '2024-01-01')`,
				"party_territory_party_id_territory_id_started_on_key",
			],
			[
				`insert into party_territory (party_id, territory_id) values ('${VENDOR}', '${HOME}'), ('${VENDOR}', '${HOME}')`,
				"party_territory_party_id_territory_id_started_on_key",
			],
		],
	"someone serves a territory that exists, ending no earlier than they started":
		[
			[
				`update party_territory set ended_on = '2023-12-31' where party_id = '${USER}'`,
				"party_territory_check",
			],
			[
				`insert into party_territory (party_id, territory_id) values ('${VENDOR}', '${MISSING}')`,
				"party_territory_territory_id_fkey",
			],
		],
	"a membership's review names its source and an office or the coverage declared, once per membership":
		[
			[
				newMembershipReview({ hasOffice: "false" }),
				"party_territory_review_says_something",
			],
			[
				newMembershipReview({ hasOffice: "false", coverage: "' '" }),
				"party_territory_review_coverage_check",
			],
			[
				newMembershipReview({ source: "' '" }),
				"party_territory_review_source_check",
			],
			[
				`${newMembershipReview()}; ${newMembershipReview()}`,
				"party_territory_review_pkey",
			],
			[
				`insert into party_territory_review (party_territory_id, has_office, source) values ('${MISSING}', true, 'Example')`,
				"party_territory_review_party_territory_id_fkey",
			],
			[
				`${newMembershipReview()}; delete from party_territory where party_id = '${VENDOR}' and territory_id = '${STATEWIDE}'`,
				"party_territory_review_party_territory_id_fkey",
			],
			[
				`${DUPLICATE_TITLE_COMPANY};
			insert into party_territory (party_id, territory_id, started_on) values ('${DUPLICATE}', '${STATEWIDE}', '2025-07-01');
			${newMembershipReview()}; ${newMembershipReview({ party: DUPLICATE, source: "'Example call'" })};
			select merge_party('${DUPLICATE}', '${VENDOR}')`,
				"party_territory_review_pkey",
			],
		],
	"a stage comes from its own role's list, and is stored once": [
		[
			`update party_role set stage = 'cold' where role = 'vendor'`,
			"party_role_role_stage_fkey",
		],
		[
			`update party_role set stage = 'warm' where role = 'listing_agent'`,
			"party_role_role_stage_fkey",
		],
		[
			"insert into stage values ('mayor', 'warm', 'Example')",
			"stage_role_fkey",
		],
		["insert into stage values ('vendor', 'warm', 'Example')", "stage_pkey"],
	],
	"a relationship level is a vendor's, from the four levels, which only a schema change adds or renames":
		[
			[
				"update party_role set relationship_level = 1 where role = 'title'",
				"party_role_level_on_vendor",
			],
			[
				"update party_role set relationship_level = 4 where role = 'vendor'",
				"party_role_relationship_level_fkey",
			],
			[
				"insert into relationship_level values (4, 'Example', 'Example')",
				notGranted("relationship_level"),
			],
			[
				"update relationship_level set label = 'Example'",
				notGranted("relationship_level"),
			],
		],
	"a disposition and a target are a vendor's, and a parked or avoided vendor has a reason":
		[
			[
				"update party_role set disposition = 'retired', disposition_reason = 'Example' where role = 'vendor'",
				"party_role_disposition_check",
			],
			[
				"update party_role set disposition = 'avoid', disposition_reason = 'Example' where role = 'title'",
				"party_role_disposition_on_vendor",
			],
			[
				"update party_role set disposition = 'avoid' where role = 'vendor'",
				"party_role_ruling_has_a_reason",
			],
			[
				"update party_role set disposition_reason = 'Example' where role = 'vendor'",
				"party_role_ruling_has_a_reason",
			],
			[
				"update party_role set disposition = 'parked', disposition_reason = ' \n' where role = 'vendor'",
				"party_role_disposition_reason_check",
			],
			[
				"update party_role set disposition = 'avoid', disposition_reason = 'Example', is_target = true where role = 'vendor'",
				"party_role_avoid_not_target",
			],
			[
				"update party_role set is_target = true where role = 'title'",
				"party_role_target_on_vendor",
			],
			[
				"update party_role set is_target = null where role = 'vendor'",
				{
					code: "23502",
					message:
						'null value in column "is_target" of relation "party_role" violates not-null constraint',
				},
			],
		],
	"a vendor's category is a role, held only by a vendor, and stays a category":
		[
			[
				"insert into role values ('sba_lender', 'SBA lender', 'lender')",
				"role_category_of_check",
			],
			[
				`insert into party_role values ('${AGENT}', 'title'); ${CHECK_AT_COMMIT}`,
				"party_role_category_of_a_vendor",
			],
			[
				`insert into party_role values ('${LENDERS[0]}', 'vendor'), ('${LENDERS[0]}', 'lender');
				delete from party_role where party_id = '${LENDERS[0]}' and role = 'vendor'; ${CHECK_AT_COMMIT}`,
				"party_role_category_of_a_vendor",
			],
			[
				"update role set category_of = null where slug = 'lender'",
				notGranted("role"),
			],
		],
	"an introduction is between a vendor and someone else, made by the vendor or the team, and who it joins never changes":
		[
			[
				newIntroduction({ vendor_id: AGENT }),
				"introduction_vendor_id_vendor_role_fkey",
			],
			[
				newIntroduction({ vendor_role: "title" }),
				"introduction_vendor_role_check",
			],
			[newIntroduction({ made_by: "partner" }), "introduction_made_by_check"],
			[
				newIntroduction({ introduced_by_user_id: null }),
				"introduction_team_names_its_user",
			],
			[
				newIntroduction({ made_by: "vendor" }),
				"introduction_team_names_its_user",
			],
			[
				newIntroduction({ introduced_by_user_id: CLIENT }),
				"introduction_introduced_by_user_id_fkey",
			],
			[
				newIntroduction({ introduced_party_id: VENDOR }),
				"introduction_of_someone_else",
			],
			[
				newIntroduction({ introduced_party_id: MISSING }),
				"introduction_introduced_party_id_fkey",
			],
			[newIntroduction({ deal_id: MISSING }), "introduction_deal_id_fkey"],
			[newIntroduction({ note: " \n" }), "introduction_note_check"],
			[
				`delete from party_role where party_id = '${VENDOR}' and role = 'vendor'`,
				"introduction_vendor_id_vendor_role_fkey",
			],
			[
				`update introduction set introduced_party_id = '${AGENT}'`,
				notGranted("introduction"),
			],
			[
				`select merge_party('${CLIENT}', '${VENDOR}')`,
				"introduction_of_someone_else",
			],
		],
	"a user's preferences are one row, in a known time zone, with quiet hours that start and end":
		[
			[
				`update user_preference set time_zone = 'Example/Nowhere'`,
				"time_zone_known",
			],
			[
				"update user_preference set quiet_until = null",
				"user_preference_quiet_hours",
			],
			[
				"update user_preference set quiet_from = null",
				"user_preference_quiet_hours",
			],
			[
				"update user_preference set quiet_until = quiet_from",
				"user_preference_quiet_hours",
			],
			[
				`insert into user_preference (user_id, time_zone) values ('${USER}', 'UTC')`,
				"user_preference_pkey",
			],
			[
				`insert into user_preference (user_id, time_zone) values ('${CLIENT}', 'UTC')`,
				"user_preference_user_id_fkey",
			],
			["delete from user_preference", notGranted("user_preference")],
		],
	"a Home mark is one user's, on one item, snoozed until a time, and waiting on someone for a reason":
		[
			[newMark({ disposition: "done" }), "home_mark_disposition_check"],
			[
				newMark({ disposition: "settled", snoozed_until: null }),
				"home_mark_disposition_check",
			],
			[
				newMark({ disposition: "snoozed", drop_reason: "Not needed" }),
				"home_mark_drop_reason",
			],
			[
				newMark({
					disposition: "dropped",
					snoozed_until: null,
					drop_reason: "Not needed",
				}),
				"home_mark_drop_kind",
			],
			[
				newMark({ disposition: "snoozed", snoozed_until: null }),
				"home_mark_snoozed_until",
			],
			[
				newMark({
					disposition: null,
					snoozed_until: "2026-03-21T14:00:00+00:00",
					waiting_on_party_id: CLIENT,
					waiting_reason: "Example",
				}),
				"home_mark_snoozed_until",
			],
			[
				newMark({ waiting_on_party_id: CLIENT }),
				"home_mark_waiting_has_a_reason",
			],
			[
				newMark({ waiting_reason: "Example" }),
				"home_mark_waiting_has_a_reason",
			],
			[
				newMark({ waiting_on_party_id: CLIENT, waiting_reason: " " }),
				"home_mark_waiting_reason_check",
			],
			[
				newMark({ disposition: null, snoozed_until: null }),
				"home_mark_marks_something",
			],
			[newMark({ next_step_id: id(400) }), "home_mark_pkey"],
			[newMark({ user_id: CLIENT }), "home_mark_user_id_fkey"],
			[newMark({ next_step_id: MISSING }), "home_mark_next_step_id_fkey"],
			[
				newMark({ next_step_id: null, call_follow_up_id: id(400) }),
				"home_mark_call_follow_up_id_fkey",
			],
			[newMark({ home_update_id: MISSING }), "home_mark_one_item"],
			[
				newMark({ next_step_id: null, home_update_id: MISSING }),
				"home_mark_home_update_id_user_id_fkey",
			],
			[
				`delete from next_step where id = '${id(400)}'`,
				"home_mark_next_step_id_fkey",
			],
			[
				`update home_mark set next_step_id = '${id(402)}'`,
				notGranted("home_mark"),
			],
		],
	"a knows or can-introduce link joins two different records, ends no earlier than it starts, and a pair has one current link of each kind":
		[
			[newLink({ kind: "introduced" }), "party_link_kind_check"],
			[newLink({ other_party_id: DOCTOR }), "party_link_two_parties"],
			[newLink({ party_id: MISSING }), "party_link_party_id_fkey"],
			[newLink({ other_party_id: MISSING }), "party_link_other_party_id_fkey"],
			[
				newLink({ kind: "can_introduce", ended_on: "2024-01-01" }),
				"party_link_ends_after_it_starts",
			],
			[newLink({ note: " " }), "party_link_note_check"],
			[
				newLink({ party_id: AGENT, other_party_id: DOCTOR }),
				"party_link_knows_once",
			],
			[newLink({}), "party_link_knows_once"],
			[newLink({ started_on: "2025-01-01" }), "party_link_knows_once"],
			[
				newLink({
					kind: "can_introduce",
					party_id: VENDOR,
					started_on: "2025-01-01",
					other_party_id: DOCTOR,
				}),
				"party_link_can_introduce_once",
			],
			[
				`update party_link set ended_on = '2025-01-01' where kind = 'knows';
				${newLink({ started_on: "2025-02-01" })};
				update party_link set ended_on = null where kind = 'knows' and started_on = '2024-05-01'`,
				"party_link_knows_once",
			],
			[
				`update party_link set other_party_id = '${CLIENT}'`,
				notGranted("party_link"),
			],
		],
	"a lead has a stage, and lead or vendor role owners must be users": [
		[
			"update party_role set stage = null where role = 'lead'",
			"party_role_lead_has_a_stage",
		],
		[
			`update party_role set owner_user_id = '${USER}' where role = 'client'`,
			"party_role_owner_on_lead_or_vendor",
		],
		[
			`update party_role set owner_user_id = '${CLIENT}' where role = 'lead'`,
			"party_role_owner_user_id_fkey",
		],
		[
			`update party_role set owner_user_id = '${CLIENT}' where role = 'vendor'`,
			"party_role_owner_user_id_fkey",
		],
	],
	"a lead or client says how they were found, from the list": [
		[
			`insert into party (id, kind, name) values ('${id(661)}', 'person', 'Example');
			insert into party_role (party_id, role, stage) values ('${id(661)}', 'lead', 'new'); ${CHECK_AT_COMMIT}`,
			"lead_or_client_how_found",
		],
		[
			`insert into party_role values ('${AGENT}', 'client'); ${CHECK_AT_COMMIT}`,
			"lead_or_client_how_found",
		],
		[
			`update party set how_found = null where id = '${LEAD}'`,
			"lead_or_client_how_found",
		],
		[
			`update party set how_found = 'billboard' where id = '${LEAD}'`,
			"party_how_found_fkey",
		],
	],
	"only a record copied from the old system may say how it was found was not recorded":
		[
			[
				`insert into party (id, kind, name, how_found) values ('${id(661)}', 'person', 'Example', 'not_recorded'); ${CHECK_AT_COMMIT}`,
				"how_found_not_recorded_only_imported",
			],
			[
				`update party set how_found = 'not_recorded' where id = '${CLIENT}'; ${CHECK_AT_COMMIT}`,
				"how_found_not_recorded_only_imported",
			],
		],
	"someone a deal is opened for is a client": [
		[
			`insert into deal_party values ('${LENDER_DEAL}', '${LEAD}', 'client'); ${CHECK_AT_COMMIT}`,
			"deal_party_client_is_a_client",
		],
		[
			`delete from party_role where party_id = '${CLIENT}' and role = 'client'; ${CHECK_AT_COMMIT}`,
			"deal_party_client_is_a_client",
		],
	],
	"a deal is for one client, the business": [
		[
			`insert into party_role values ('${DOCTOR}', 'client');
			insert into deal_party values ('${DEAL}', '${DOCTOR}', 'client')`,
			"deal_party_one_client",
		],
	],
	"history is never added, rewritten or removed by hand": [
		[
			"select erase_change(1, array['summary'])",
			{ code: "42501", message: "permission denied for function erase_change" },
		],

		[
			`insert into change (table_name, record, action) values ('deal', '{}', 'insert')`,
			notGranted("change"),
		],
		["update change set action = 'insert'", notGranted("change")],
		["delete from change", notGranted("change")],
		["truncate change", notGranted("change")],
		[
			`create temp table deal (id uuid primary key);
			create trigger forged after insert on pg_temp.deal for each row execute function record_change('id')`,
			{
				code: "42501",
				message: "permission denied for function record_change",
			},
		],
	],
	"a removal names the user or the job that made it": [
		[
			`select set_config('engine.user_id', '', true); delete from next_step where id = '${id(402)}'`,
			"change_names_who_made_it",
		],
	],
	"a record or link keeps when it was stored": STORED_AT.map((table) => [
		`update ${table} set created_at = now()`,
		notGranted(table),
	]),
};

const RELOAD = `create schema again; set local search_path = again; ${SCHEMA}`;

const TOO_MUCH = { message: "role engine holds rights beyond its grants" };

// Rules on paths only the schema's owner can take.
const OWNER_RULES: Record<string, Case[]> = {
	"an imported email without its Message-ID is stored once by its sender, sent time and subject":
		[
			[
				`${emailWithoutId(id(303), "Example", true)}; ${emailWithoutId(id(304), "example", true)}`,
				"email_without_message_id_once",
			],
		],
	"only a parked deal has a time it was parked, and a user who parked it only with that time":
		[
			[
				`update deal set parked_at = now() where id = '${DEAL}'`,
				"deal_parked_stamps_when_parked",
			],
			[
				`update deal set parked_by_user_id = '${USER}' where id = '${DEAL}'`,
				"deal_parked_stamps_when_parked",
			],
		],
	"only a parked deal can name automation, which excludes a user as parker": [
		[
			`update deal set parked_automatically = true where id = '${DEAL}'`,
			"deal_automatic_parking_has_no_user",
		],
		[
			`update deal set parking_reason = 'other' where id = '${DEAL}';
			update deal set parked_automatically = true where id = '${DEAL}'`,
			"deal_automatic_parking_has_no_user",
		],
	],
	"loaded outreach drafts still cannot send themselves": [
		[
			newLeadDraft({ requires_human_send: "false" }),
			"lead_contact_draft_requires_human_send_check",
		],
		[
			newLeadDraft({ dispatchable: "true" }),
			"lead_contact_draft_dispatchable_check",
		],
	],
	"a renewal is separate from the deal that negotiated its source lease": [
		[
			`${newLease()}; update deal set reason = 'renewal', renews_lease_id = '${LEASE_RECORD}' where id = '${DEAL}'`,
			"deal_renews_another_lease",
		],
	],
	"an earlier person on a deal left after joining, held the role once at a time and is back only after leaving":
		[
			[
				earlierParty({ ended_at: "2025-01-01" }),
				"imported_deal_party_ends_after_it_starts",
			],
			[
				`${earlierParty()}; ${earlierParty({ id: id(9601), started_at: "2025-05-01", ended_at: "2025-09-01" })}`,
				"imported_deal_party_once_at_a_time",
			],
			[
				`${earlierParty({ started_at: null })}; ${earlierParty({ id: id(9601), started_at: null, ended_at: "2025-09-01" })}`,
				"imported_deal_party_once_at_a_time",
			],
			[
				earlierParty({ ended_at: "2999-01-01" }),
				"deal_party_rejoins_after_leaving",
			],
			[
				`${earlierParty({ party_id: DOCTOR })};
			insert into deal_party (deal_id, party_id, role, created_at) values ('${DEAL}', '${DOCTOR}', 'listing_agent', '2025-03-01')`,
				"deal_party_rejoins_after_leaving",
			],
			[
				`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			${earlierParty()}; ${earlierParty({ id: id(9601), party_id: DUPLICATE })};
			select merge_party('${DUPLICATE}', '${AGENT}')`,
				"imported_deal_party_once_at_a_time",
			],
		],
	"an earlier deal owner held the deal after starting, one owner at a time": [
		[
			earlierOwner({ ended_at: "2025-01-01" }),
			"imported_deal_owner_ends_after_it_starts",
		],
		[
			`${earlierOwner({ started_at: null })}; ${earlierOwner({ id: id(9611), user_id: USER })}`,
			"imported_deal_owner_one_at_a_time",
		],
	],
	"historical critical date loads still require a whole confirmation": [
		[
			`alter table critical_date disable trigger critical_date_transition; ${newCriticalDate({ confirmed_by_user_id: USER })}`,
			"critical_date_confirmation_whole",
		],
		[
			`alter table critical_date disable trigger critical_date_transition; ${newCriticalDate({ status: "open" })}`,
			"critical_date_confirmed_when_real",
		],
	],
	"a user is a person": [
		[
			`insert into app_user (id, slug) values ('${CLIENT}', 'user-${CLIENT}')`,
			"app_user_id_kind_fkey",
		],
	],
	"every user signs in under their own slug": [
		[
			`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into app_user (id) values ('${DUPLICATE}')`,
			{
				code: "23502",
				message:
					'null value in column "slug" of relation "app_user" violates not-null constraint',
			},
		],
		[
			`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into app_user (id, slug) values ('${DUPLICATE}', ' ')`,
			"app_user_slug_check",
		],
		[
			`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into app_user (id, slug) values ('${DUPLICATE}', 'joe')`,
			"app_user_slug_key",
		],
	],
	"a merged-away record points at a live one, so merges never chain": [
		[
			`${MERGED}; insert into merged_party (id, survivor_id) values ('${OLD}', '${DUPLICATE}')`,
			"merged_party_survivor_id_fkey",
		],
	],
	"a row loaded with the stamp turned off still names a user or a job, never both":
		[
			[
				`alter table deal disable trigger stamp_change;
			insert into deal (name, owner_user_id, changed_at) values ('Example', '${USER}', now())`,
				"deal_changed_by_a_user_or_a_job",
			],
			[
				`alter table post disable trigger stamp_change;
			update post set changed_by_job = 'old_system' where id = '${post(8)}'`,
				"post_changed_by_a_user_or_a_job",
			],
			[
				`alter table deal disable trigger stamp_change;
			update deal set changed_for_user_id = '${TEAMMATE}' where id = '${DEAL}'`,
				"deal_changed_by_a_user_or_a_job",
			],
		],
	"a platform reports metrics from the known lists, each once": [
		[
			"insert into platform_metric values ('myspace', 'views')",
			"platform_metric_platform_check",
		],
		[
			"insert into platform_metric values ('x', 'likes')",
			"platform_metric_metric_check",
		],
		[
			"insert into platform_metric values ('x', 'views')",
			"platform_metric_pkey",
		],
	],
	"no response is a post's only review, even when its time moves": [
		[
			`${EDITED}; update post set scheduled_at = now() + interval '30 minutes' where id = '${OPEN}';
			set local role engine; ${noResponse({ post_id: OPEN })}`,
			"post_review_in_window",
		],
		[
			`${noResponse()}; ${asUser(USER)}; update post set scheduled_at = now() + interval '2 hours' where id = '${CLOSED}';
			set local role engine; ${cancel(CLOSED)}; ${newReview({ post_id: CLOSED, outcome: "cancelled" })}`,
			"post_review_in_window",
		],
	],
	"an account cannot move its cut-over past an Engine post waiting to be claimed":
		[
			[
				`update social_account set engine_publishes_from = '2026-07-01' where id = '${LINKEDIN}'`,
				"social_account_one_publisher",
			],
		],
	"a platform offers formats from the known lists, each once": [
		[
			"insert into platform_format values ('myspace', 'text')",
			"platform_format_platform_check",
		],
		[
			"insert into platform_format values ('x', 'reel')",
			"platform_format_format_check",
		],
		[
			"insert into platform_format values ('x', 'text')",
			"platform_format_pkey",
		],
	],
	"a change is an insert, an update or a delete": [
		[
			`insert into change (table_name, record, action) values ('deal', '{}', 'merge')`,
			"change_action_check",
		],
	],
	"loading the schema refuses an engine role with rights beyond its grants": [
		[`grant pg_write_all_data to engine; ${RELOAD}`, TOO_MUCH],
		[`alter role engine bypassrls; ${RELOAD}`, TOO_MUCH],
		[
			`grant pg_read_all_data to engine_reader; ${RELOAD}`,
			{ message: "role engine_reader holds rights beyond its grants" },
		],
	],
};

test("a person with no links returns every empty list; a missing id returns null", async () => {
	await withParty(async () => {
		assert.deepEqual(await readParty(), {
			party: {
				id: SUBJECT,
				kind: "person",
				name: "Example Reader",
				city: null,
				npi: null,
				how_found: "referral",
				how_found_detail: null,
			},
			do_not_contact: null,
			outreach_draft: null,
			brands: [],
			national_account_owners: [],
			leases: [],
			emails: [],
			phones: [],
			companies: [],
			roles: [],
			specialties: [],
			territories: [],
			vendor_verticals: [],
			vendor_loan_programs: [],
			deals: [],
			links: [],
			introductions: [],
			activity: [],
			next_steps: [],
			proposals: [],
			history: unstamped(
				(
					await db.query(
						"select to_jsonb(c) - 'deal_party_deal_id' as entry from change c where table_name = 'party' and record = jsonb_build_object('id', $1::uuid)",
						[SUBJECT],
					)
				).rows.map((row) => row.entry),
			),
			imported_history: [],
		});
		assert.equal(await readParty(MISSING), null);
	});
});

test("party history keeps complete native and imported rows in time and id order, excluding children", () =>
	withParty(async () => {
		await db.query(`set constraints all immediate;
			set local role none;
			delete from change where table_name = 'party' and record = '{"id":"${SUBJECT}"}';
			alter table change disable trigger stamp_change;
			alter table imported_change disable trigger stamp_imported_change`);
		const native = [];
		const imported = [];
		for (const [n, day] of [
			[9402, 2],
			[9401, 1],
			[9400, 2],
		] as const) {
			native.push(
				(
					await db.query(
						`insert into change
				(id, table_name, record, action, old_value, new_value, changed_by_job, changed_at)
				overriding system value values ($1, 'party', $2, 'update', '{"name":"Example Before"}',
				'{"name":"Example After"}', 'old_system', $3) returning to_jsonb(change) - 'deal_party_deal_id' as entry`,
						[n, { id: SUBJECT }, `2026-01-0${day}T00:00:00Z`],
					)
				).rows[0].entry,
			);
			const event = {
				id: id(n),
				verb: "rename",
				cause: "human",
				actor_id: "example-actor",
				old_value: null,
				new_value: "Example After",
				mutation_order: n,
				occurred_at: `2020-01-0${day}T00:00:00Z`,
				extra: { kept: true },
			};
			imported.push(
				(
					await db.query(
						`insert into imported_change
				(id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_job, changed_at)
				values ($1, 'party', $2, false, false, 'name', $3, 'old_system', $4)
				returning to_jsonb(imported_change) as entry`,
						[id(n), { id: SUBJECT }, event, event.occurred_at],
					)
				).rows[0].entry,
			);
		}
		await db.query(`insert into imported_change
			(id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_job, changed_at)
			select '${id(9403)}', 'party_role', record, true, true, 'stage',
				source_event || '{"id":"${id(9403)}"}', 'old_system', changed_at from imported_change where id = '${id(9400)}';
			alter table change enable trigger stamp_change;
			alter table imported_change enable trigger stamp_imported_change;
			set local role engine;
			insert into party_email (party_id, address, label) values ('${SUBJECT}', 'history@example.com', 'work')`);
		const result = (
			await db.query("select everything_about_party($1) as value", [SUBJECT])
		).rows[0].value;
		assert.deepEqual(result.history, [native[1], native[2], native[0]]);
		assert.deepEqual(result.imported_history, [
			imported[1],
			imported[2],
			imported[0],
		]);
	}));

test("party history follows every merged duplicate, including an earlier merge, from either id", () =>
	withParty(async () => {
		await db.query(`insert into party (id, kind, name) values
			('${id(9410)}', 'person', 'Example Duplicate'), ('${id(9411)}', 'person', 'Example Earlier');
			set local role none;
			insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event)
			values ('${id(9412)}', 'party', '{"id":"${id(9411)}"}', true, false, 'name',
				'{"id":"${id(9412)}", "verb":"rename", "cause":"human", "actor_id":"example-actor", "new_value":"Example Earlier"}');
			set local role engine;
			select merge_party('${id(9411)}', '${id(9410)}');
			select merge_party('${id(9410)}', '${SUBJECT}')`);
		const expected = (
			await db.query(`select to_jsonb(c) - 'deal_party_deal_id' as entry from change c where table_name = 'party'
			and record in ('{"id":"${SUBJECT}"}', '{"id":"${id(9410)}"}', '{"id":"${id(9411)}"}')
			order by id`)
		).rows.map((row) => row.entry);
		assert.equal(expected.length, 5);
		const imported = (
			await db.query(
				"select to_jsonb(c) as entry from imported_change c where id = $1",
				[id(9412)],
			)
		).rows[0].entry;
		for (const wanted of [SUBJECT, id(9410), id(9411)]) {
			const result = (
				await db.query("select everything_about_party($1) as value", [wanted])
			).rows[0].value;
			assert.deepEqual(result.history, expected);
			assert.deepEqual(result.imported_history, [imported]);
		}
	}));

test("a party without recorded history returns both empty history lists", () =>
	withParty(async () => {
		await db.query(`set local role none;
			delete from change where table_name = 'party' and record = '{"id":"${SUBJECT}"}';
			set local role engine`);
		const result = await readParty();
		assert.deepEqual(result.history, []);
		assert.deepEqual(result.imported_history, []);
	}));

test("party history uses the audit index under row security", () =>
	rolledBack(async () => {
		await db.query("set local enable_seqscan = off");
		const explain = async () =>
			(
				await db.query(
					`explain select * from change
					where table_name = 'party' and record = $1::jsonb`,
					[JSON.stringify({ id: SUBJECT })],
				)
			).rows
				.map((row) => row["QUERY PLAN"])
				.join("\n");
		const plan = await explain();
		assert.match(plan, /change_record/);
		assert.match(plan, /Index Cond:.*table_name/);
		await db.query("set local role none");
		assert.match(await explain(), /Index Cond:.*table_name.*record/);
	}));

test("party emails put primary first and exclude another person's addresses", async () => {
	await withParty(async () => {
		await db.query(`insert into party_email (id, party_id, address, label, is_primary) values
			('${id(9012)}', '${SUBJECT}', 'z@example.com', 'work', true),
			('${id(9011)}', '${SUBJECT}', 'b@example.com', 'personal', false),
			('${id(9010)}', '${SUBJECT}', 'a@example.com', 'work', false)`);
		assert.deepEqual((await readParty()).emails, [
			{
				id: id(9012),
				address: "z@example.com",
				label: "work",
				is_primary: true,
			},
			{
				id: id(9010),
				address: "a@example.com",
				label: "work",
				is_primary: false,
			},
			{
				id: id(9011),
				address: "b@example.com",
				label: "personal",
				is_primary: false,
			},
		]);
	});
});

test("party phones sort by primary, number and extension with absent extensions last", async () => {
	await withParty(async () => {
		await db.query(`insert into party_phone (id, party_id, number, extension, label, is_primary) values
			('${id(9022)}', '${SUBJECT}', '+12175550199', null, 'mobile', true),
			('${id(9021)}', '${SUBJECT}', '+12175550198', null, 'work', false),
			('${id(9020)}', '${SUBJECT}', '+12175550198', '12', 'work', false)`);
		assert.deepEqual((await readParty()).phones, [
			{
				id: id(9022),
				number: "+12175550199",
				extension: null,
				label: "mobile",
				is_primary: true,
			},
			{
				id: id(9020),
				number: "+12175550198",
				extension: "12",
				label: "work",
				is_primary: false,
			},
			{
				id: id(9021),
				number: "+12175550198",
				extension: null,
				label: "work",
				is_primary: false,
			},
		]);
	});
});

test("company memberships read from either end with dated history and id ties", async () => {
	await withParty(async () => {
		await db.query(`insert into party_company (id, person_id, company_id, title, started_on, ended_on) values
			('${id(9032)}', '${SUBJECT}', '${COMPANY}', 'Current', null, null),
			('${id(9031)}', '${SUBJECT}', '${COMPANY}', 'Former', '2020-01-01', '2021-01-01'),
			('${id(9030)}', '${SUBJECT}', '${BROKERAGES[0]}', 'Other', '2020-01-01', null)`);
		const memberships = (await readParty()).companies;
		assert.deepEqual(
			memberships.map((c: { id: string }) => c.id),
			[id(9030), id(9031), id(9032)],
		);
		assert.equal(memberships[1].title, "Former");
		assert.equal(memberships[1].ended_on, "2021-01-01");
		assert.equal(memberships[1].party.name, "Example Company");
		assert.equal(memberships[1].person_kind, undefined);
		assert.equal(memberships[1].company_kind, undefined);
		const incoming = (await readParty(COMPANY)).companies;
		assert.deepEqual(
			incoming.map((c: { id: string }) => c.id),
			[id(9031), id(9032)],
		);
		assert.equal(incoming[0].party.name, "Example Reader");
	});
});

test("party roles retain lead stage and owner and the client profile", async () => {
	await withParty(async () => {
		await db.query(`insert into party_role (party_id, role, stage, owner_user_id) values
			('${SUBJECT}', 'lead', 'qualified', '${USER}'), ('${SUBJECT}', 'client', null, null);
			insert into client (party_id, status) values ('${SUBJECT}', 'engaged')`);
		const roles = (await readParty()).roles;
		assert.deepEqual(
			roles.map((r: { role: string }) => r.role),
			["client", "lead"],
		);
		assert.equal(roles[0].client.status, "engaged");
		assert.equal(roles[0].client.role, undefined);
		assert.equal(roles[0].client.current_status, "engaged");
		await db.query(`insert into deal_party (deal_id, party_id, role)
			values ('${LENDER_DEAL}', '${SUBJECT}', 'client')`);
		const client = (await readParty()).roles[0].client;
		assert.equal(client.status, "engaged");
		assert.equal(client.current_status, "active_deal");
		assert.equal(roles[1].stage, "qualified");
		assert.equal(roles[1].owner_user_id, USER);
		assert.equal(roles[1].client, null);
	});
});

test("party deals retain multiple roles and sort equal names by id then role", async () => {
	await withParty(async () => {
		await db.query(`insert into deal (id, name, owner_user_id) values
			('${id(9041)}', 'Example work', '${USER}'), ('${id(9040)}', 'Example work', '${USER}');
			insert into deal_party (deal_id, party_id, role) values
			('${id(9041)}', '${SUBJECT}', 'listing_agent'),
			('${id(9040)}', '${SUBJECT}', 'listing_agent'), ('${id(9040)}', '${SUBJECT}', 'vendor')`);
		assert.deepEqual(
			(await readParty()).deals.map((d: { id: string; role: string }) => [
				d.id,
				d.role,
			]),
			[
				[id(9040), "listing_agent"],
				[id(9040), "vendor"],
				[id(9041), "listing_agent"],
			],
		);
	});
});

test("party relationships include incoming and outgoing links, with direction and history", async () => {
	await withParty(async () => {
		await db.query(`insert into party_link (id, kind, party_id, other_party_id, started_on, ended_on) values
			('${id(9052)}', 'knows', '${SUBJECT}', '${COMPANY}', null, null),
			('${id(9051)}', 'can_introduce', '${SUBJECT}', '${AGENT}', '2020-01-01', '2021-01-01'),
			('${id(9050)}', 'can_introduce', '${COMPANY}', '${SUBJECT}', '2020-01-01', null)`);
		const links = (await readParty()).links;
		assert.deepEqual(
			links.map((l: { id: string }) => l.id),
			[id(9050), id(9051), id(9052)],
		);
		assert.equal(links[0].party_id, COMPANY);
		assert.equal(links[0].other_party_id, SUBJECT);
		assert.equal(links[1].ended_on, "2021-01-01");
		assert.equal(links[0].party.name, "Example Company");
		assert.equal(links[2].party.name, "Example Company");
		const incoming = (await readParty(COMPANY)).links;
		assert.deepEqual(
			incoming.map((l: { id: string }) => l.id),
			[id(9050), id(9052)],
		);
		assert.equal(incoming[0].party.name, "Example Reader");
		assert.equal(incoming[1].party.name, "Example Reader");
	});
});

test("party activity is explicit, chronological and once per item with ordered email attachments", async () => {
	await withParty(async () => {
		await db.query(`insert into activity (id, kind, happened_at, from_party_id) values
			('${id(9062)}', 'call', '2020-01-02', '${SUBJECT}'),
			('${id(9061)}', 'email', '2020-01-01', null), ('${id(9060)}', 'note', '2020-01-01', null);
			insert into email (activity_id, message_id, sender, subject, body) values
			('${id(9061)}', '<party-read@example.com>', 'reader@example.com', 'Example subject', 'Example body');
			insert into activity_about (activity_id, party_id) values
			('${id(9061)}', '${SUBJECT}'), ('${id(9060)}', '${SUBJECT}');
			insert into activity_about (activity_id, deal_id) values ('${id(9061)}', '${DEAL}');
			insert into document (id, name, r2_key) values
			('${id(9064)}', 'Example file', 'party-read/second'),
			('${id(9063)}', 'Example file', 'party-read/first');
			insert into email_document (email_activity_id, document_id) values
			('${id(9061)}', '${id(9064)}'), ('${id(9061)}', '${id(9063)}')`);
		const activity = (await readParty()).activity;
		assert.deepEqual(
			activity.map((a: { id: string }) => a.id),
			[id(9060), id(9061)],
		);
		assert.equal(activity[0].email, null);
		assert.equal(activity[1].email.body, "Example body");
		assert.deepEqual(
			activity[1],
			(await readDeal()).activity.find(
				(a: { id: string }) => a.id === id(9061),
			),
		);
		assert.deepEqual(
			activity[1].email.documents.map((d: { id: string }) => d.id),
			[id(9063), id(9064)],
		);
		await db.query(`delete from activity_about where party_id = '${SUBJECT}' and activity_id = '${id(9061)}';
			insert into activity (id, kind, happened_at) values ('${id(9065)}', 'email', '2020-01-03');
			insert into email (activity_id, message_id, sender, subject, body) values
			('${id(9065)}', '<empty-party-read@example.com>', 'reader@example.com', 'No files', 'Example body');
			insert into activity_about (activity_id, party_id) values ('${id(9065)}', '${SUBJECT}')`);
		assert.deepEqual((await readParty()).activity[1].email.documents, []);
	});
});

test("party next steps retain completed steps, sort due dates with id ties and leave undated last", async () => {
	await withParty(async () => {
		await db.query(`insert into next_step (id, what, party_id, due_on, resolution, done_at) values
			('${id(9072)}', 'Undated', '${SUBJECT}', null, 'done', null),
			('${id(9071)}', 'Open', '${SUBJECT}', '2020-01-01', null, null),
			('${id(9070)}', 'Done', '${SUBJECT}', '2020-01-01', 'done', '2020-01-01')`);
		const steps = (await readParty()).next_steps;
		assert.deepEqual(
			steps.map((s: { id: string }) => s.id),
			[id(9070), id(9071), id(9072)],
		);
		assert.equal(steps[0].done_at, "2020-01-01T00:00:00+00:00");
		assert.equal(steps[2].due_on, null);
		assert.equal(steps[0].party_id, undefined);
	});
});

test("ended next steps retain evidence and stay off Home even with marks", async () => {
	await rolledBack(async () => {
		await db.query(`set local role none;
			update next_step set resolution = 'cancelled',
			resolved_at = '2026-03-21T10:00:00Z', resolution_reason = 'No longer needed',
			resolution_event_id = '${id(9400)}' where id = '${id(400)}';
			update next_step set resolution = 'expired', resolution_event_id = '${id(9401)}'
			where id = '${id(402)}';
			set local role engine`);
		const cancelled = (await readDeal()).next_steps.find(
			(s: { id: string }) => s.id === id(400),
		);
		assert.equal(cancelled.status, "cancelled");
		assert.equal(cancelled.done_at, null);
		assert.equal(cancelled.resolved_at, "2026-03-21T10:00:00+00:00");
		assert.equal(cancelled.resolution_reason, "No longer needed");
		assert.equal(cancelled.resolution_event_id, id(9400));
		const expired = (
			await db.query("select * from next_step where id = $1", [id(402)])
		).rows[0];
		assert.equal(expired.status, "expired");
		assert.equal(expired.resolved_at, null);
		assert.equal(expired.done_at, null);
		assert.equal(expired.resolution_event_id, id(9401));
		const party = (
			await db.query("select everything_about_party($1) as party", [CLIENT])
		).rows[0].party;
		assert.equal(
			party.next_steps.find((step: { id: string }) => step.id === id(402))
				.status,
			"expired",
		);
		assert.equal((await db.query("select * from home_next_step")).rowCount, 0);
		assert.equal(
			(
				await db.query("select * from home_mark where next_step_id = $1", [
					id(400),
				])
			).rowCount,
			2,
		);
		await db.query(
			`update next_step set resolution = 'done' where id = '${id(402)}'`,
		);
		assert.equal(
			(await db.query("select done_at from next_step where id = $1", [id(402)]))
				.rows[0].done_at,
			null,
		);
		await db.query(
			`set local role none;
			update next_step set resolution = null, resolution_event_id = null where id = '${id(402)}';
			set local role engine`,
		);
		assert.deepEqual((await db.query("select id from home_next_step")).rows, [
			{ id: id(402) },
		]);
	});
});

test("a held step stays off Home until its hold day in Central time and stays on its deal", async () => {
	await rolledBack(async () => {
		const definition: string = (
			await db.query("select pg_get_viewdef('home_next_step') as sql")
		).rows[0].sql;
		// Each instant is late on a Central day while UTC is already on the next one.
		for (const [instant, centralDay] of [
			["2001-01-16 05:30Z", "2001-01-15"],
			["2001-07-16 04:30Z", "2001-07-15"],
		] as const) {
			await db.query(`set local role none;
				update next_step set hold_until = date '${centralDay}' + 1 where id = '${id(400)}';
				update next_step set hold_until = '${centralDay}' where id = '${id(402)}';
				set local role engine`);
			const home = definition.replaceAll("now()", `'${instant}'::timestamptz`);
			assert.deepEqual(
				(await db.query<{ id: string }>(home)).rows.map((r) => r.id),
				[id(402)],
				instant,
			);
		}
		const held = (await readDeal()).next_steps.find(
			(s: { id: string }) => s.id === id(400),
		);
		assert.equal(held.hold_until, "2001-07-16");
	});
});

test("deal checklist titles require two to four words, a source and array bullets", async () => {
	for (const title of [
		"Example item",
		"Example three words",
		"Example four word item",
		"  Example   spaced item  ",
	]) {
		await rolledBack(async () => {
			await db.query("set local role none");
			await db.query(
				`update next_step set item_title=$1, source_ref='example:call', item_bullets='[]'
				where id='${id(400)}'`,
				[title],
			);
		});
	}
	const invalid: Case[] = [
		["item_title='Example'", "next_step_item_shape"],
		["item_title='Example title has five words'", "next_step_item_shape"],
		["item_title=' '", "next_step_item_shape"],
		["source_ref=null", "next_step_item_shape"],
		["source_ref='  '", "next_step_item_shape"],
		["item_bullets='{}'", "next_step_item_shape"],
		["item_bullets='null'", "next_step_item_shape"],
		["item_bullets=null", "23502"],
		[`deal_id=null, party_id='${CLIENT}'`, "next_step_item_shape"],
	];
	for (const [fields, refusal] of invalid) {
		await rolledBack(async () => {
			await db.query(`set local role none;
				update next_step set item_title='Example item', source_ref='example:call'
				where id='${id(400)}'`);
			await assert.rejects(
				db.query(`update next_step set ${fields} where id='${id(400)}'`),
				refusal === "23502" ? { code: refusal } : expected(refusal),
			);
		});
	}
});

test("a step's call source cannot be a meeting about its deal", async () => {
	const meeting = id(9402);
	await assertOwnerRefusals([
		[
			`insert into activity (id, kind, happened_at) values ('${meeting}', 'meeting', '2025-01-01');
			insert into activity_about (activity_id, deal_id) values ('${meeting}', '${DEAL}');
			update next_step set call_activity_id = '${meeting}', call_evidence_quote = 'Send the plan'
			where id = '${id(401)}'`,
			"next_step_call_activity_id_call_kind_fkey",
		],
	]);
});

test("a step's call source cannot be a call about another deal", async () => {
	await assertOwnerRefusals([
		[
			`insert into next_step (what, deal_id, call_activity_id, call_evidence_quote)
			values ('Send the plan', '${LENDER_DEAL}', '${CALL}', 'Send the plan')`,
			"next_step_call_activity_id_deal_id_fkey",
		],
	]);
});

test("a checklist reminder cannot repeat for the same recipient, deal, item and due date", async () => {
	await assertOwnerRefusals([
		[
			`insert into home_update (user_id, deal_id, what, checklist_item_ref, due_on) values
			('${USER}', '${DEAL}', 'Review the plan', 'example-plan', '2025-01-01'),
			('${USER}', '${DEAL}', 'Review the plan', 'example-plan', '2025-01-02'),
			('${USER}', '${DEAL}', 'Review the revised plan', 'example-plan', '2025-01-01')`,
			"home_update_user_id_deal_id_checklist_item_ref_due_on_key",
		],
	]);
});

test("a checklist reminder requires a due date and tour feedback forbids checklist refs", async () => {
	await assertOwnerRefusals([
		[
			`insert into home_update (user_id, deal_id, what, checklist_item_ref)
			values ('${USER}', '${DEAL}', 'Review the plan', 'example-plan')`,
			"home_update_checklist_due_date",
		],
		[
			`insert into home_update (user_id, deal_id, kind, what)
			values ('${USER}', '${DEAL}', 'other', 'Unknown update')`,
			"home_update_kind_check",
		],
		[
			`insert into home_update (user_id, deal_id, kind, what, checklist_item_ref, due_on)
			values ('${USER}', '${DEAL}', 'tour_feedback', 'Client commented', 'example-plan', '2025-01-01')`,
			"home_update_checklist_due_date",
		],
		[
			`insert into home_update (user_id, deal_id, what, property_id)
			values ('${USER}', '${DEAL}', 'Ordinary update', '${PROPERTY}')`,
			"home_update_property_kind",
		],
	]);
});

test("a dropped Home mark requires a nonblank reason, forbids waiting and is permanent", async () => {
	const update = id(980);
	const setup = `${asUser(USER)}; insert into home_update (id, user_id, deal_id, what) values ('${update}', '${USER}', '${DEAL}', 'Example update')`;
	const drop = (cols: string, vals: string) =>
		`${setup}; insert into home_mark (user_id, home_update_id, disposition${cols}) values ('${USER}', '${update}', 'dropped'${vals})`;
	for (const [sql, constraint] of [
		[drop("", ""), "home_mark_drop_reason"],
		[drop(", drop_reason", ", ' '"), "home_mark_drop_reason_check"],
		[drop(", drop_reason", ", chr(160)"), "home_mark_drop_reason_check"],
		[
			drop(
				", drop_reason, waiting_on_party_id, waiting_reason",
				`, 'Not needed', '${CLIENT}', 'Example'`,
			),
			"home_mark_drop_reason",
		],
		[
			`${drop(", drop_reason", ", 'Not needed'")}; update home_mark set disposition = 'snoozed', snoozed_until = '2099-01-01T00:00Z', drop_reason = null where home_update_id = '${update}'`,
			"home_mark_dropped_final",
		],
		[
			`${drop(", drop_reason", ", 'Not needed'")}; delete from home_mark where home_update_id = '${update}'`,
			"home_mark_dropped_final",
		],
	] as const) {
		await rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(constraint));
		});
	}
});

test("next-step end states reject contradictory times, reasons and evidence", async () => {
	const invalid: Case[] = [
		["resolution = 'other'", "next_step_resolution_check"],
		["resolution = 'cancelled'", "next_step_cancellation_reason"],
		[
			"resolution = 'cancelled', resolution_reason = ' '",
			"next_step_resolution_reason_check",
		],
		[
			"resolution = 'expired', resolution_reason = 'Not needed'",
			"next_step_cancellation_reason",
		],
		["resolution_reason = 'Not needed'", "next_step_cancellation_reason"],
		["completion_outcome = 'Sent terms'", "next_step_completion_outcome"],
		[
			"resolution = 'done', completion_outcome = ' '",
			"next_step_completion_outcome",
		],
		[
			"resolution = 'done', resolution_reason = 'Not needed'",
			"next_step_cancellation_reason",
		],
		["done_at = now()", "next_step_done_time"],
		["resolution = 'expired', done_at = now()", "next_step_done_time"],
		[
			"resolution = 'cancelled', resolution_reason = 'Not needed', done_at = now()",
			"next_step_done_time",
		],
		["resolved_at = now()", "next_step_resolution_time"],
		["resolution = 'done', resolved_at = now()", "next_step_resolution_time"],
		[`resolution_event_id = '${id(9400)}'`, "next_step_resolution_event"],
	];
	for (const [fields, refusal] of invalid) {
		await rolledBack(async () => {
			await assert.rejects(
				db.query(`set local role none;
					update next_step set ${fields} where id = '${id(400)}'`),
				expected(refusal),
			);
		});
	}
});

test("only the owner's import supplies a next step's closing event", async () => {
	for (const statement of [
		`insert into next_step (what, deal_id, resolution, resolution_event_id)
		 values ('Example expired step', '${DEAL}', 'expired', '${id(9401)}')`,
		`update next_step set resolution = 'expired', resolution_event_id = '${id(9401)}'
		 where id = '${id(400)}'`,
	]) {
		await rolledBack(async () => {
			await assert.rejects(db.query(statement), { code: "42501" });
		});
	}
	await rolledBack(async () => {
		await db.query(`set local role none;
			insert into next_step (what, deal_id, resolution, resolution_event_id) values
			('First expired step', '${DEAL}', 'expired', '${id(9401)}'),
			('Second expired step', '${DEAL}', 'expired', '${id(9401)}');
			set local role engine`);
		assert.equal(
			(
				await db.query(
					"select id from next_step where resolution_event_id = $1",
					[id(9401)],
				)
			).rowCount,
			2,
		);
	});
	await rolledBack(async () => {
		await db.query("set local role none");
		await assert.rejects(
			db.query(`update next_step set resolution = 'expired', resolution_event_id = 'not-an-event-id'
				where id = '${id(400)}'`),
			{ code: "22P02" },
		);
	});
});

test("the Home view refuses an engine insert with a closing event", async () => {
	await rolledBack(async () => {
		await db.query(asJob("agent"));
		await assert.rejects(
			db.query(`insert into home_next_step (what, party_id, resolution, resolution_event_id)
				values ('Example expired step', '${CLIENT}', 'expired', '${id(9401)}')`),
			{ code: "42501" },
		);
	});
});

test("the engine can insert and read an open step through the Home view", async () => {
	await rolledBack(async () => {
		await db.query(asJob("agent"));
		const saved = await db.query(`insert into home_next_step (what, party_id)
			values ('Example open step', '${CLIENT}') returning id`);
		assert.deepEqual(
			(
				await db.query(
					"select what, party_id, status, resolution_event_id from home_next_step where id = $1",
					[saved.rows[0].id],
				)
			).rows,
			[
				{
					what: "Example open step",
					party_id: CLIENT,
					status: "open",
					resolution_event_id: null,
				},
			],
		);
	});
});

test("party proposals include only pending suggestions in creation order with id ties", async () => {
	await withParty(async () => {
		await db.query(`insert into activity_about (activity_id, party_id) values ('${CALL}', '${SUBJECT}');
			select set_config('engine.job', 'agent', true);
			insert into proposal (id, created_at, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what) values
			('${id(9082)}', '2020-01-02', 'next_step', '${CALL}', 'call', 'Example evidence', 'agent', '${SUBJECT}', 'Later'),
			('${id(9081)}', '2020-01-01', 'next_step', '${CALL}', 'call', 'Example evidence', 'agent', '${SUBJECT}', 'Second'),
			('${id(9080)}', '2020-01-01', 'next_step', '${CALL}', 'call', 'Example evidence', 'agent', '${SUBJECT}', 'First');
			select set_config('engine.job', '', true);
			update proposal set status = 'dismissed' where id = '${id(9082)}'`);
		const proposals = (await readParty()).proposals;
		assert.deepEqual(
			proposals.map((s: { id: string }) => s.id),
			[id(9080), id(9081)],
		);
		assert.equal(proposals[0].evidence, "Example evidence");
		assert.equal(proposals[0].what, "First");
	});
});

test("party contact restrictions retain expired reasons and distinguish active restrictions", async () => {
	await withParty(async () => {
		await db.query(`insert into do_not_contact (party_id, reason, until_date) values
			('${SUBJECT}', 'Example restriction', current_date - 1),
			('${COMPANY}', 'Other restriction', null)`);
		let restriction = (await readParty()).do_not_contact;
		assert.ok(restriction);
		assert.equal(restriction.reason, "Example restriction");
		assert.equal(restriction.active, false);
		assert.equal(restriction.party_id, undefined);
		await db.query(
			`update do_not_contact set until_date = current_date where party_id = '${SUBJECT}'`,
		);
		assert.equal((await readParty()).do_not_contact.active, true);
		await db.query(
			`update do_not_contact set until_date = null where party_id = '${SUBJECT}'`,
		);
		restriction = (await readParty()).do_not_contact;
		assert.equal(restriction.active, true);
		assert.equal(restriction.until_date, null);
		await db.query(`insert into party (id, kind, name) values ('${id(9150)}', 'person', 'Example Survivor');
			select merge_party('${SUBJECT}', '${id(9150)}')`);
		assert.deepEqual((await readParty()).do_not_contact, restriction);
	});
});

test("party brand memberships show both ends, dated history and start-date id ordering", async () => {
	await withParty(async () => {
		await db.query(`insert into party_role (party_id, role) values ('${COMPANY}', 'client');
			insert into client (party_id) values ('${COMPANY}'), ('${CLIENT}');
			insert into client_brand (id, location_id, brand_id, started_on, ended_on) values
			('${id(9101)}', '${COMPANY}', '${BROKERAGES[0]}', '2021-01-01', null),
			('${id(9102)}', '${COMPANY}', '${BROKERAGES[1]}', '2020-01-01', '2021-01-01');
			insert into client_brand (id, location_id, brand_id, started_on) values
			('${id(9100)}', '${CLIENT}', '${BROKERAGES[0]}', '2021-01-01')`);
		const brands = (await readParty(COMPANY)).brands;
		assert.deepEqual(
			brands.map((b: { id: string }) => b.id),
			[id(9102), id(9101)],
		);
		assert.equal(brands[0].ended_on, "2021-01-01");
		assert.equal(brands[1].party.id, BROKERAGES[0]);
		assert.equal(brands[1].brand_kind, undefined);
		const locations = (await readParty(BROKERAGES[0])).brands;
		assert.deepEqual(
			locations.map((b: { id: string }) => b.id),
			[id(9100), id(9101)],
		);
		assert.equal(locations[1].party.id, COMPANY);
		assert.deepEqual((await readParty()).brands, []);
	});
});

test("national account ownership reads both ends and preserves former owners in total order", async () => {
	await withParty(async () => {
		await db.query(`insert into role (slug, label) values ('national_account', 'National account');
			insert into party_role (party_id, role) values
			('${COMPANY}', 'national_account'), ('${BROKERAGES[0]}', 'national_account');
			insert into national_account (party_id) values ('${COMPANY}'), ('${BROKERAGES[0]}');
			insert into national_account_owner (id, account_id, owner_id, started_on, ended_on) values
			('${id(9111)}', '${COMPANY}', '${USER}', '2021-01-01', null),
			('${id(9112)}', '${COMPANY}', '${TEAMMATE}', '2020-01-01', '2021-01-01'),
			('${id(9110)}', '${BROKERAGES[0]}', '${USER}', '2021-01-01', null)`);
		const owners = (await readParty(COMPANY)).national_account_owners;
		assert.deepEqual(
			owners.map((o: { id: string }) => o.id),
			[id(9112), id(9111)],
		);
		assert.equal(owners[0].ended_on, "2021-01-01");
		assert.equal(owners[1].party.id, USER);
		assert.equal(owners[1].owner_is_partner, undefined);
		const accounts = (await readParty(USER)).national_account_owners;
		assert.deepEqual(
			accounts.map((o: { id: string }) => o.id),
			[id(9110), id(9111)],
		);
		assert.equal(accounts[1].party.id, COMPANY);
		assert.deepEqual((await readParty(CLIENT)).national_account_owners, []);
	});
});

test("party leases include signed versions, documents, suites and options with history and total ordering", async () => {
	await withParty(async () => {
		await db.query(`insert into lease (id, party_id, property_id) values
			('${id(9121)}', '${SUBJECT}', '${PROPERTY}'), ('${id(9120)}', '${SUBJECT}', '${PROPERTY}'),
			('${id(9122)}', '${COMPANY}', '${PROPERTY}');
			update property set name = 'Example Plaza', building_class = 'Example class',
			building_type = 'Example type', year_built = 2005, stories = 4 where id = '${PROPERTY}';
			insert into lease_version (id, lease_id, version, document_id, expiration_on, other_terms) values
			('${id(9131)}', '${id(9121)}', 1, '${PDF_FILE}', '2030-01-01', 'Original terms'),
			('${id(9130)}', '${id(9121)}', 2, '${PDF_FILE}', '2031-01-01', 'Amended terms');
			insert into suite (id, property_id, label) values
			('${id(9142)}', '${PROPERTY}', null), ('${id(9141)}', '${PROPERTY}', null),
			('${id(9143)}', '${PROPERTY}', 'Example suite');
			insert into lease_suite (lease_version_id, lease_id, property_id, suite_id)
			select '${id(9131)}', '${id(9121)}', '${PROPERTY}', id from suite
			where id in ('${id(9141)}', '${id(9142)}', '${id(9143)}');
			insert into lease_option (lease_version_id, number, kind, notice_on, terms) values
			('${id(9131)}', 2, 'expansion', '2029-01-01', 'Example expansion'),
			('${id(9131)}', 1, 'renewal', '2029-01-01', 'Example renewal')`);
		const leases = (await readParty()).leases;
		assert.deepEqual(
			leases.map((l: { id: string }) => l.id),
			[id(9120), id(9121)],
		);
		assert.partialDeepStrictEqual(leases[1].property, {
			id: PROPERTY,
			name: "Example Plaza",
			building_class: "Example class",
			building_type: "Example type",
			year_built: 2005,
			stories: 4,
		});
		assert.equal(leases[1].client_role, undefined);
		assert.deepEqual(leases[0].versions, []);
		const versions = leases[1].versions;
		assert.deepEqual(
			versions.map((v: { id: string }) => v.id),
			[id(9131), id(9130)],
		);
		assert.equal(versions[0].other_terms, "Original terms");
		assert.equal(versions[1].other_terms, "Amended terms");
		assert.equal(versions[0].document.id, PDF_FILE);
		assert.deepEqual(
			versions[0].suites.map((s: { id: string }) => s.id),
			[id(9143), id(9141), id(9142)],
		);
		assert.deepEqual(
			versions[0].options.map((o: { number: number }) => o.number),
			[1, 2],
		);
		assert.equal(versions[0].options[0].terms, "Example renewal");
		assert.deepEqual(versions[1].suites, []);
		assert.deepEqual(versions[1].options, []);
		assert.deepEqual(
			(await readParty(COMPANY)).leases.map((l: { id: string }) => l.id),
			[id(9122)],
		);
		await db.query(`update property set address = '200 Example Way' where id = '${PROPERTY}';
			insert into property (id, address) values ('${id(9160)}', '100 Example Way');
			insert into lease (id, party_id, property_id) values ('${id(9123)}', '${SUBJECT}', '${id(9160)}')`);
		const allLeases = (await readParty()).leases;
		assert.deepEqual(
			allLeases.map((l: { id: string }) => l.id),
			[id(9123), id(9120), id(9121)],
		);
		await db.query(`select merge_party('${SUBJECT}', '${AGENT}')`);
		assert.deepEqual((await readParty()).leases, allLeases);
	});
});

test("party specialties sort by slug and exclude another person's", async () => {
	await withParty(async () => {
		await db.query(`insert into party_specialty (person_id, specialty) values
			('${SUBJECT}', 'orthodontics'), ('${SUBJECT}', 'general_dentistry')`);
		const specialties = (await readParty()).specialties;
		assert.deepEqual(specialties, [
			{ specialty: "general_dentistry" },
			{ specialty: "orthodontics" },
		]);
		assert.deepEqual((await readParty(DOCTOR)).specialties, [
			{ specialty: "general_dentistry" },
		]);
	});
});

test("party territories keep dated history and each territory's ordered pieces", async () => {
	await withParty(async () => {
		await db.query(`insert into territory (id, name) values ('${id(9180)}', 'Example reach');
			insert into market (id, name) values ('${id(9185)}', 'Example Alpha');
			insert into territory_piece (id, territory_id, state_fips, market_id, base_latitude, base_longitude, miles) values
			('${id(9181)}', '${id(9180)}', null, null, 10, -150, 5),
			('${id(9182)}', '${id(9180)}', null, '${BAY}', null, null, null),
			('${id(9183)}', '${id(9180)}', '91', null, null, null, null),
			('${id(9184)}', '${id(9180)}', null, null, 10, -150, 2),
			('${id(9186)}', '${id(9180)}', null, '${id(9185)}', null, null, null);
			insert into party_territory (id, party_id, territory_id, started_on, ended_on) values
			('${id(9170)}', '${SUBJECT}', '${id(9180)}', null, null),
			('${id(9171)}', '${SUBJECT}', '${HOME}', '2024-01-01', null),
			('${id(9172)}', '${SUBJECT}', '${STATEWIDE}', '2023-01-01', '2023-12-31')`);
		const territories = (await readParty()).territories;
		assert.deepEqual(
			territories.map((t: { id: string }) => t.id),
			[id(9172), id(9171), id(9170)],
		);
		assert.equal(territories[0].ended_on, "2023-12-31");
		assert.equal(territories[0].territory.name, "Example State");
		assert.equal(territories[0].party_id, undefined);
		const pieces = territories[2].territory.pieces;
		assert.deepEqual(
			pieces.map((piece: { id: string }) => piece.id),
			[id(9183), id(9186), id(9182), id(9184), id(9181)],
		);
		assert.equal(pieces[1].market.name, "Example Alpha");
		assert.equal(pieces[3].market, null);
		assert.equal(pieces[3].territory_id, undefined);
	});
});

test("vendor verticals and loan programs sort by name and exclude another vendor's", async () => {
	await withParty(async () => {
		await db.query(`insert into party_role (party_id, role) values ('${COMPANY}', 'vendor');
			insert into vendor_vertical (party_id, vertical) values
			('${COMPANY}', 'Lending'), ('${COMPANY}', 'Appraisal'), ('${VENDOR}', 'Title');
			insert into vendor_loan_program (party_id, loan_program) values
			('${COMPANY}', 'Example term loan'), ('${COMPANY}', 'Example equipment loan'), ('${VENDOR}', 'Example other loan')`);
		const vendor = await readParty(COMPANY);
		assert.deepEqual(vendor.vendor_verticals, [
			{ vertical: "Appraisal", practice_type: null },
			{ vertical: "Lending", practice_type: null },
		]);
		assert.deepEqual(vendor.vendor_loan_programs, [
			{ loan_program: "Example equipment loan" },
			{ loan_program: "Example term loan" },
		]);
	});
});

test("party introductions read from either end with the other party, undated last", async () => {
	await withParty(async () => {
		await db.query(`insert into party_role (party_id, role) values ('${COMPANY}', 'vendor');
			insert into introduction (id, vendor_id, made_by, introduced_by_user_id, introduced_party_id, introduced_on) values
			('${id(9191)}', '${COMPANY}', 'vendor', null, '${SUBJECT}', '2025-01-01'),
			('${id(9190)}', '${VENDOR}', 'team', '${USER}', '${SUBJECT}', null),
			('${id(9192)}', '${COMPANY}', 'vendor', null, '${CLIENT}', '2024-01-01')`);
		const introductions = (await readParty()).introductions;
		assert.deepEqual(
			introductions.map((i: { id: string }) => i.id),
			[id(9191), id(9190)],
		);
		assert.equal(introductions[0].party.id, COMPANY);
		assert.equal(introductions[1].party.id, VENDOR);
		assert.equal(introductions[1].introduced_by_user_id, USER);
		assert.equal(introductions[1].vendor_role, undefined);
		const made = (await readParty(COMPANY)).introductions;
		assert.deepEqual(
			made.map((i: { id: string; party: { id: string } }) => [
				i.id,
				i.party.id,
			]),
			[
				[id(9192), CLIENT],
				[id(9191), SUBJECT],
			],
		);
		await db.query(`select merge_party('${SUBJECT}', '${AGENT}')`);
		assert.deepEqual(
			(await readParty()).introductions,
			introductions.map((i: object) => ({ ...i, introduced_party_id: AGENT })),
		);
	});
});

test("a lead's outreach draft comes back without its fixed send flags", async () => {
	await withParty(async () => {
		await db.query(`insert into party_role (party_id, role, stage) values ('${SUBJECT}', 'lead', 'qualified');
			insert into lead_contact_draft (party_id, owner_user_id, subject, body, scheduled_for, time_zone) values
			('${SUBJECT}', '${USER}', 'Example subject', 'Example body', '2030-01-01T15:00:00Z', 'America/Chicago')`);
		const { id: draftId, ...draft } = (await readParty()).outreach_draft;
		assert.ok(draftId);
		assert.deepEqual(draft, {
			owner_user_id: USER,
			subject: "Example subject",
			body: "Example body",
			scheduled_for: "2030-01-01T15:00:00+00:00",
			time_zone: "America/Chicago",
			revision: 1,
			approved: false,
		});
		assert.equal((await readParty(COMPANY)).outreach_draft, null);
	});
});

test("a merged-away party reads its survivor including moved links after another merge", async () => {
	await withParty(async () => {
		await db.query(`insert into party (id, kind, name) values ('${id(9090)}', 'person', 'Example Duplicate');
			insert into party_email (party_id, address, label) values ('${id(9090)}', 'duplicate@example.com', 'work');
			select merge_party('${id(9090)}', '${SUBJECT}');
			select merge_party('${SUBJECT}', '${AGENT}')`);
		assert.deepEqual(await readParty(id(9090)), await readParty(AGENT));
		assert.deepEqual(await readParty(), await readParty(AGENT));
		assert.equal((await readParty()).party.id, AGENT);
		assert.ok(
			(await readParty()).emails.some(
				(e: { address: string }) => e.address === "duplicate@example.com",
			),
		);
	});
});

test("everything about the LOI deal comes back in one read, each list in order", async () => {
	const { history, ...deal } = await readDeal();
	assert.deepEqual(
		history.map((c: { table_name: string; action: string; record: object }) => [
			c.table_name,
			c.action,
			c.record,
		]),
		[
			["deal", "insert", { id: DEAL }],
			[
				"deal_party",
				"insert",
				{ deal_id: DEAL, party_id: CLIENT, role: "client" },
			],
			[
				"deal_party",
				"insert",
				{ deal_id: DEAL, party_id: AGENT, role: "listing_agent" },
			],
			["deal", "update", { id: DEAL }],
		],
	);
	assert.deepEqual(deal, {
		deal: {
			id: DEAL,
			name: "Example Dental Springfield Deal",
			kind: "lease",
			reason: "relocation",
			owner_user_id: USER,
			renews_lease_id: null,
			market_id: BAY,
			market_city: null,
			closed_value: null,
			parking_reason: null,
			parking_note: null,
			needs_attention: false,
			parked_at: null,
			parked_by_user_id: null,
			parked_automatically: false,
		},
		phases,
		properties: [
			{
				id: PROPERTY,
				address: "100 Example Way, Springfield",
				county_fips: null,
				latitude: null,
				longitude: null,
				name: null,
				building_class: null,
				building_type: null,
				year_built: null,
				stories: null,
			},
		],
		parties: [
			{
				id: CLIENT,
				kind: "company",
				name: "Example Dental Group",
				city: null,
				county_fips: null,
				npi: NPIS[0],
				how_found: "referral",
				how_found_detail: null,
				referred_by_party_id: null,
				role: "client",
			},
			{
				id: AGENT,
				kind: "person",
				name: "Avery Example",
				city: null,
				county_fips: null,
				npi: null,
				how_found: null,
				how_found_detail: null,
				referred_by_party_id: null,
				role: "listing_agent",
			},
		],
		offers: rounds,
		activity: [
			{
				id: EMAIL,
				kind: "email",
				reached: null,
				happened_at: "2026-03-09T14:00:00+00:00",
				from_party_id: AGENT,
				summary: null,
				email: {
					message_id: "<counter-2@example.com>",
					sender: "avery@example.com",
					sender_name: null,
					subject: "Counter to your LOI",
					body: "Our counter is attached.",
					documents: [rounds[1]?.documents[0]],
				},
			},
			{
				id: CALL,
				kind: "call",
				happened_at: "2026-03-10T16:00:00+00:00",
				from_party_id: CLIENT,
				summary: "Example asks for a shorter term",
				reached: null,
				email: null,
			},
		],
		next_steps: [
			{
				id: id(401),
				what: "Send the signed LOI",
				owner_party_id: CLIENT,
				due_on: "2026-03-13",
				hold_until: null,
				item_title: null,
				item_bullets: [],
				step_items: [],
				source_ref: null,
				done_at: "2026-03-13T18:00:00+00:00",
				completion_outcome: null,
				repeat_anchor_on: null,
				repeat_cadence: null,
				repeat_predecessor_id: null,
				purpose: null,
				resolution: "done",
				resolved_at: null,
				resolution_reason: null,
				resolution_event_id: null,
				status: "done",
			},
			{
				id: id(400),
				what: "Start the lease draft",
				owner_party_id: USER,
				due_on: "2026-03-20",
				hold_until: null,
				item_title: null,
				item_bullets: [],
				step_items: [],
				source_ref: null,
				done_at: null,
				repeat_anchor_on: null,
				completion_outcome: null,
				repeat_cadence: null,
				repeat_predecessor_id: null,
				purpose: null,
				resolution: null,
				resolved_at: null,
				resolution_reason: null,
				resolution_event_id: null,
				status: "open",
			},
		],
		critical_dates: [],
		critical_date_proposals: [],
		earlier_parties: [],
		earlier_owners: [],
		imported_deal_history: [],
		imported_history: [],
	});
});

test("a deal read lists its open and proposed critical dates separately, by due date then id", () =>
	rolledBack(async () => {
		const dated = (n: number, due_on: string, deal_id = DEAL) =>
			newCriticalDate({ id: id(n), due_on, deal_id });
		const resolve = (n: number, status: string) =>
			`update critical_date set status = '${status}', resolution_reason = 'Example reason' where id = '${id(n)}'`;
		await db.query(`${dated(712, "2026-06-01")}; ${dated(711, "2026-06-01")}; ${dated(713, "2026-05-01")};
			${dated(715, "2026-04-01")}; ${dated(716, "2026-04-01")};
			${dated(717, "2026-04-01")}; ${dated(718, "2026-04-01")};
			${dated(719, "2026-04-01", LENDER_DEAL)};
			update critical_date set status = 'open' where id <> '${id(717)}';
			${resolve(715, "done")}; ${resolve(716, "passed")}; ${resolve(717, "dropped")}; ${resolve(718, "dropped")};
			${dated(722, "2026-06-01")}; ${dated(721, "2026-06-01")}; ${dated(723, "2026-05-01")};
			${dated(729, "2026-04-01", LENDER_DEAL)}`);
		const dealOn = async (deal: string) =>
			unstamped(
				(await db.query("select everything_about_deal($1) as deal", [deal]))
					.rows[0].deal,
			);
		const { critical_dates: dates, critical_date_proposals: proposals } =
			await dealOn(DEAL);
		const other = await dealOn(LENDER_DEAL);
		assert.deepEqual(
			dates.map((date: { id: string }) => date.id),
			[id(713), id(711), id(712)],
		);
		const { confirmed_at, ...first } = dates[0];
		assert.ok(confirmed_at);
		assert.deepEqual(first, {
			id: id(713),
			kind: "due_diligence",
			due_on: "2026-05-01",
			source: "Example signed agreement",
			offer_id: null,
			lease_version_id: null,
			option_number: null,
			document_id: null,
			note: null,
			status: "open",
			confirmed_by_user_id: USER,
			resolved_by_user_id: null,
			resolved_at: null,
			resolution_reason: null,
		});
		assert.deepEqual(
			other.critical_dates.map((date: { id: string }) => date.id),
			[id(719)],
		);
		assert.deepEqual(
			proposals.map((date: { id: string }) => date.id),
			[id(723), id(721), id(722)],
		);
		assert.deepEqual(proposals[0], {
			id: id(723),
			kind: "due_diligence",
			due_on: "2026-05-01",
			source: "Example signed agreement",
			offer_id: null,
			lease_version_id: null,
			option_number: null,
			document_id: null,
			note: null,
			status: "proposed",
			confirmed_by_user_id: null,
			confirmed_at: null,
			resolved_by_user_id: null,
			resolved_at: null,
			resolution_reason: null,
		});
		assert.deepEqual(
			other.critical_date_proposals.map((date: { id: string }) => date.id),
			[id(729)],
		);
		await db.query(
			`update critical_date set status = 'open' where id = '${id(729)}'`,
		);
		assert.deepEqual((await dealOn(LENDER_DEAL)).critical_date_proposals, []);
	}));

test("a deal read lists who was on it and who owned it before, in the order they left", () =>
	rolledBack(async () => {
		await db.query(`set local role none;
			${earlierParty()};
			${earlierParty({ id: id(9601), party_id: CLIENT, role: "client", started_at: null, ended_at: "2024-03-01" })};
			${earlierParty({ id: id(9602), deal_id: LENDER_DEAL })};
			${earlierOwner()};
			${earlierOwner({ id: id(9611), user_id: USER, started_at: null, ended_at: "2025-01-01" })};
			${earlierOwner({ id: id(9612), deal_id: LENDER_DEAL })};
			set local role engine`);
		const deal = await readDeal();
		const party = (wanted: string) => {
			const { role: _, ...found } = deal.parties.find(
				(p: { id: string }) => p.id === wanted,
			);
			return found;
		};
		assert.deepEqual(deal.earlier_parties, [
			{
				id: id(9601),
				party_id: CLIENT,
				role: "client",
				started_at: null,
				ended_at: "2024-03-01T00:00:00+00:00",
				party: party(CLIENT),
			},
			{
				id: id(9600),
				party_id: AGENT,
				role: "listing_agent",
				started_at: "2025-01-01T00:00:00+00:00",
				ended_at: "2025-06-01T00:00:00+00:00",
				party: party(AGENT),
			},
		]);
		assert.deepEqual(deal.earlier_owners, [
			{
				id: id(9611),
				user_id: USER,
				started_at: null,
				ended_at: "2025-01-01T00:00:00+00:00",
			},
			{
				id: id(9610),
				user_id: TEAMMATE,
				started_at: "2025-01-01T00:00:00+00:00",
				ended_at: "2025-06-01T00:00:00+00:00",
			},
		]);
	}));

test("a deal's history keeps complete native and imported rows in time and id order, excluding other deals and children", () =>
	rolledBack(async () => {
		await db.query(`set constraints all immediate;
			set local role none;
			delete from change where (table_name, record) = ('deal', '{"id":"${DEAL}"}')
				or table_name = 'deal_party' and record ->> 'deal_id' = '${DEAL}';
			alter table change disable trigger stamp_change;
			alter table imported_change disable trigger stamp_imported_change`);
		const recorded = async (
			n: number,
			day: number,
			table: string,
			record: object,
		) =>
			(
				await db.query(
					`insert into change (id, table_name, record, action, old_value, changed_by_job, changed_at)
					overriding system value values ($1, $2, $3, 'delete', '{"example":true}', 'old_system', $4)
					returning to_jsonb(change) - 'deal_party_deal_id' as entry`,
					[n, table, record, `2026-01-0${day}T00:00:00Z`],
				)
			).rows[0].entry;
		const imported = async (n: number, day: number, deal = DEAL) =>
			(
				await db.query(
					`insert into imported_change
					(id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_job, changed_at)
					values ($1, 'deal', $2, false, false, 'owner', $3, 'old_system', $4)
					returning to_jsonb(imported_change) as entry`,
					[
						id(n),
						{ id: deal },
						{
							id: id(n),
							verb: "set-lead",
							cause: "human",
							actor_id: "example-actor",
						},
						`2020-01-0${day}T00:00:00Z`,
					],
				)
			).rows[0].entry;
		const agent = { party_id: AGENT, role: "listing_agent" };
		const history = [
			await recorded(9702, 2, "deal", { id: DEAL }),
			await recorded(9701, 1, "deal_party", { deal_id: DEAL, ...agent }),
			await recorded(9700, 2, "deal", { id: DEAL }),
		];
		const importedHistory = [
			await imported(9712, 2),
			await imported(9711, 1),
			await imported(9710, 2),
		];
		await recorded(9703, 1, "deal_party", { deal_id: LENDER_DEAL, ...agent });
		await recorded(9704, 1, "deal_property", {
			deal_id: DEAL,
			property_id: PROPERTY,
		});
		await recorded(9705, 1, "deal", { id: LENDER_DEAL });
		await imported(9713, 1, LENDER_DEAL);
		await db.query(`alter table change enable trigger stamp_change;
			alter table imported_change enable trigger stamp_imported_change;
			set local role engine`);
		const result = (
			await db.query("select everything_about_deal($1) as value", [DEAL])
		).rows[0].value;
		assert.deepEqual(result.history, [history[1], history[2], history[0]]);
		assert.deepEqual(result.imported_history, [
			importedHistory[1],
			importedHistory[2],
			importedHistory[0],
		]);
	}));

test("a native owner handoff and a native removal show in the deal's history", () =>
	rolledBack(async () => {
		await db.query(`update deal set owner_user_id = '${TEAMMATE}' where id = '${DEAL}';
			insert into deal_party values ('${DEAL}', '${LENDERS[0]}', 'lender');
			delete from deal_party where (deal_id, party_id) = ('${DEAL}', '${LENDERS[0]}')`);
		const {
			rows: [stamp],
		} = await db.query<{ saved_in: string }>(
			"select pg_current_xact_id()::text as saved_in",
		);
		assert.ok(stamp);
		const lender = { deal_id: DEAL, party_id: LENDERS[0], role: "lender" };
		assert.deepEqual(
			(await readDeal()).history
				.slice(-3)
				.map(
					({ id: _, merge_of: __, ...change }: Record<string, unknown>) =>
						change,
				),
			[
				{
					table_name: "deal",
					coalesced_into: null,
					saved_in: stamp.saved_in,
					record: { id: DEAL },
					action: "update",
					old_value: { owner_user_id: USER },
					new_value: { owner_user_id: TEAMMATE },
				},
				{
					table_name: "deal_party",
					coalesced_into: null,
					saved_in: stamp.saved_in,
					record: lender,
					action: "insert",
					old_value: null,
					new_value: { ...lender, client_role: null },
				},
				{
					table_name: "deal_party",
					coalesced_into: null,
					saved_in: stamp.saved_in,
					record: lender,
					action: "delete",
					old_value: { ...lender, client_role: null },
					new_value: null,
				},
			],
		);
	}));

test("a deal's people history lookup uses its own index", () =>
	rolledBack(async () => {
		// Give the planner enough changes on other deals to make the deal ID selective.
		await db.query(`set local role none;
			insert into change (id, table_name, record, action) overriding system value
			select -n, 'deal_party', jsonb_build_object('deal_id', md5(n::text)::uuid), 'delete'
			from generate_series(1, 5000) n;
			analyze change;
			set local role engine`);
		assert.equal(
			(await db.query("select row_security_active('next.change') as active"))
				.rows[0].active,
			true,
		);
		const { rows } = await db.query<{ "QUERY PLAN": string }>(
			`explain (costs off) select * from change
			where table_name = 'deal_party' and deal_party_deal_id = $1`,
			[DEAL],
		);
		assert.match(
			rows.map((row) => row["QUERY PLAN"]).join("\n"),
			/\bchange_deal_party\b.*\n\s+Index Cond:.*deal_id/,
		);
	}));

test("schema refusal cases roll back both rejected and unexpectedly accepted writes", async () => {
	const client = await connect("none");
	try {
		await client.query("create temp table refusal_probe (value integer)");
		await assertRefusal(client, [
			"insert into refusal_probe values (1); select 1 / 0",
			{ code: "22012", message: "division by zero" },
		]);
		await assert.rejects(
			assertRefusal(client, [
				"insert into refusal_probe values (2)",
				"refusal_probe_check",
			]),
			{ code: "ERR_ASSERTION", message: /Missing expected rejection/ },
		);
		assert.deepEqual(
			(await client.query("select * from refusal_probe")).rows,
			[],
		);
	} finally {
		await client.end();
	}
});

for (const [rule, cases] of Object.entries(RULES))
	test(rule, async () => {
		for (const testCase of cases) await assertRefusal(db, testCase);
	});

for (const [rule, cases] of Object.entries(OWNER_RULES))
	test(rule, () => assertOwnerRefusals(cases));

test("an email's sender is matched to its people through their email rows", async () => {
	const { rows } = await db.query(
		"select party_id from email join party_email on address = sender where activity_id = $1",
		[EMAIL],
	);
	assert.deepEqual(rows, [{ party_id: AGENT }]);
});

test("emails and phone numbers the rules allow are kept", () =>
	rolledBack(() =>
		db.query(`update party_email set is_primary = false where party_id = '${AGENT}';
			update party_email set is_primary = true where address = 'avery.example@example.net';
			${newAddress({ party_id: CLIENT, address: "o''brien+loi@example.com", is_primary: "true" })};
			${newAddress({ party_id: CLIENT, address: "first.last_2@example.co.uk" })};
			-- A front desk shares its address and line.
			${newAddress({ party_id: CLIENT })};
			${newPhone({ party_id: CLIENT, extension: "12", is_primary: "true" })};
			${newPhone({ number: "+442079460123", label: "mobile" })}`),
	));

test("a deal that dies after acceptance keeps its accepted round, and a revival accepts a new one", () =>
	rolledBack(async () => {
		await db.query(
			`insert into deal_phase_change values
				($1, '2026-05-01T15:00:00+00:00', 'negotiation', 'Talks restarted'),
				($1, '2026-04-01T15:00:00+00:00', 'dead', 'Example financing fell through')`,
			[DEAL],
		);
		assert.equal((await readDeal()).offers[2].status, "accepted");
		await db.query("update offer set status = 'superseded' where round = 3");
		await db.query(NEXT_ROUND);
		await db.query("update offer set status = 'accepted' where round = 4");
		await db.query(CHECK_AT_COMMIT);
		const deal = await readDeal();
		assert.deepEqual(
			deal.offers.map(({ status }: { status: string }) => status),
			["countered", "countered", "superseded", "accepted"],
		);
		assert.deepEqual(
			deal.phases.map(({ phase }: { phase: string }) => phase),
			["negotiation", "legal", "dead", "negotiation"],
		);
	}));

test("a lease amendment preserves earlier terms and options while the ending list uses the latest version", async () => {
	await rolledBack(async () => {
		await db.query(`${newLease({ rent_per_sf_yr: 35, term_months: 84 })}; ${newOption()};
			${newOption({ number: 2, kind: "expansion" })}; ${newOption({ number: 3, kind: "early_termination" })}`);
		await db.query(
			newLease({
				id: id(701),
				version: 2,
				offer_id: null,
				expiration_on: "2034-06-30",
			}),
		);
		const { rows } = await db.query(
			`select version, expiration_on::text from current_lease where deal_id = '${DEAL}'`,
		);
		assert.deepEqual(rows, [{ version: 2, expiration_on: "2034-06-30" }]);
		assert.equal(
			(
				await db.query(
					`select count(*) from lease_version where lease_id = '${LEASE_RECORD}'`,
				)
			).rows[0].count,
			"2",
		);
		assert.equal(
			(
				await db.query(
					`select count(*) from lease_option where lease_version_id = '${LEASE}'`,
				)
			).rows[0].count,
			"3",
		);
		assert.equal(
			(
				await db.query(
					`select changed_by_user_id from lease_version where id = '${LEASE}'`,
				)
			).rows[0].changed_by_user_id,
			USER,
		);
		assert.equal(
			(
				await db.query(
					"select count(*) from change where table_name in ('lease_version', 'lease_option')",
				)
			).rows[0].count,
			"5",
		);
	});
});

test("signed terms survive a later accepted round on the deal", async () => {
	await rolledBack(async () => {
		await db.query(newLease({ rent_per_sf_yr: 35 }));
		await db.query(`update offer set status = 'superseded' where id = '${id(102)}';
			insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status)
			values ('${DEAL}', '${PROPERTY}', 4, '${CLIENT}', 'client', now(), 'accepted');
			${CHECK_AT_COMMIT}`);
		assert.deepEqual(
			(
				await db.query(
					`select offer_id, rent_per_sf_yr from current_lease where id = '${LEASE}'`,
				)
			).rows,
			[{ offer_id: id(102), rent_per_sf_yr: "35.00" }],
		);
	});
});

test("sourced options can be extracted later for a historical lease version", async () => {
	await rolledBack(async () => {
		await db.query(
			`${newLease()}; ${newLease({ id: id(701), version: 2, offer_id: null })}; ${newOption()}`,
		);
		assert.equal(
			(await db.query(`select lease_version_id from lease_option`)).rows[0]
				.lease_version_id,
			LEASE,
		);
	});
});

test("lease and LOI dates are repeatable proposals, then a user's confirmation survives resolution", async () => {
	await rolledBack(async () => {
		await db.query(`${newLease({ rent_starts_on: "2026-07-01" })}; ${newOption()};
			insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, expires_on)
			values ('${DEAL}', '${PROPERTY}', 4, '${CLIENT}', 'client', now(), '2026-06-10');
			set local role engine; select propose_critical_dates('${DEAL}'); select propose_critical_dates('${DEAL}'); reset role`);
		assert.deepEqual(
			(
				await db.query(
					"select kind, status, due_on::text from critical_date order by kind",
				)
			).rows,
			[
				{
					kind: "lease_commencement",
					status: "proposed",
					due_on: "2026-07-01",
				},
				{ kind: "lease_end", status: "proposed", due_on: "2033-06-30" },
				{ kind: "loi_expiry", status: "proposed", due_on: "2026-06-10" },
				{ kind: "option_notice", status: "proposed", due_on: "2032-12-31" },
				{ kind: "rent_start", status: "proposed", due_on: "2026-07-01" },
			],
		);
		await db.query("update critical_date set status = 'open'");
		await db.query(
			`${asUser(TEAMMATE)}; update critical_date set status = 'done', resolution_reason = 'Example completed'`,
		);
		const { rows } = await db.query(
			"select distinct confirmed_by_user_id, resolved_by_user_id, confirmed_at = transaction_timestamp() as confirmed_now from critical_date",
		);
		assert.deepEqual(rows, [
			{
				confirmed_by_user_id: USER,
				resolved_by_user_id: TEAMMATE,
				confirmed_now: true,
			},
		]);
		const successor = id(701);
		await db.query(
			`${newLease({
				id: successor,
				version: 2,
				offer_id: null,
				commencement_on: "2026-08-01",
			})}; set local role engine; select propose_critical_dates('${DEAL}'); reset role`,
		);
		assert.deepEqual(
			(
				await db.query(`select lease_version_id, due_on::text, status, confirmed_by_user_id, resolution_reason
				from critical_date where kind = 'lease_commencement' order by due_on`)
			).rows,
			[
				{
					lease_version_id: LEASE,
					due_on: "2026-07-01",
					status: "done",
					confirmed_by_user_id: USER,
					resolution_reason: "Example completed",
				},
				{
					lease_version_id: successor,
					due_on: "2026-08-01",
					status: "proposed",
					confirmed_by_user_id: null,
					resolution_reason: null,
				},
			],
		);
	});
});

for (const [start, end] of [
	["proposed", "dropped"],
	["open", "dropped"],
	["open", "passed"],
]) {
	test(`a user moves a critical date from ${start} to ${end}`, async () => {
		await rolledBack(async () => {
			await db.query(newCriticalDate());
			if (start === "open")
				await db.query("update critical_date set status = 'open'");
			await db.query(
				`update critical_date set status = '${end}', resolution_reason = 'Example decision'`,
			);
			assert.deepEqual(
				(
					await db.query(
						"select status, confirmed_by_user_id, resolved_by_user_id from critical_date",
					)
				).rows,
				[
					{
						status: end,
						confirmed_by_user_id: start === "open" ? USER : null,
						resolved_by_user_id: USER,
					},
				],
			);
		});
	});
}

test("distinct manually sourced deadlines may share their kind and day", async () => {
	await rolledBack(async () => {
		await db.query(
			`${newCriticalDate()}; ${newCriticalDate({ id: id(711), source: "Another example agreement" })}`,
		);
		assert.equal(
			(await db.query("select count(*) from critical_date")).rows[0].count,
			"2",
		);
	});
});

test("an outside lease has no brokerage deal and a renewal is its own deal", async () => {
	await rolledBack(async () => {
		await db.query(
			newLease({
				deal_id: null,
				offer_id: null,
				executed_on: null,
				rent_starts_on: "2020-01-01",
				commencement_on: "2020-01-01",
			}),
		);
		await db.query(`insert into deal (id, name, owner_user_id, reason, renews_lease_id)
			values ('${id(730)}', 'Example Renewal', '${USER}', 'renewal', '${id(721)}'); select propose_critical_dates('${id(730)}')`);
		assert.deepEqual(
			(
				await db.query(
					"select party_id, property_id, deal_id, expiration_on::text from current_lease",
				)
			).rows,
			[
				{
					party_id: CLIENT,
					property_id: PROPERTY,
					deal_id: null,
					expiration_on: "2033-06-30",
				},
			],
		);
		assert.deepEqual(
			(
				await db.query(
					"select deal_id, lease_version_id, kind from critical_date",
				)
			).rows,
			[{ deal_id: id(730), lease_version_id: LEASE, kind: "lease_end" }],
		);
		await db.query(`update deal set reason = 'relocation', renews_lease_id = null where id = '${id(730)}';
			update deal set reason = 'renewal', renews_lease_id = '${id(721)}' where id = '${id(730)}';
			insert into deal_property (deal_id, property_id) values ('${id(730)}', '${PROPERTY}');
			update party set how_found = 'referral' where id = '${AGENT}';
			insert into party_role (party_id, role) values ('${AGENT}', 'client');
			insert into deal_party (deal_id, party_id, role) values ('${id(730)}', '${AGENT}', 'client');
			insert into lease (id, party_id, property_id, deal_id) values ('${id(731)}', '${AGENT}', '${PROPERTY}', '${id(730)}');
			insert into lease_version (id, lease_id, version, document_id, expiration_on)
			values ('${id(732)}', '${id(731)}', 1, '${PDF_FILE}', '2040-06-30'); ${CHECK_AT_COMMIT}`);
		assert.deepEqual(
			(await db.query("select lease_id, party_id from lease_ending")).rows,
			[{ lease_id: id(731), party_id: AGENT }],
		);
	});
});

test("a tenant merge preserves lease versions", async () => {
	await rolledBack(async () => {
		await db.query(newLease());
		await db.query(
			`select merge_party('${CLIENT}', '${LENDERS[0]}'); ${CHECK_AT_COMMIT}`,
		);
		assert.deepEqual(
			(await db.query("select party_id, id from current_lease")).rows,
			[{ party_id: LENDERS[0], id: LEASE }],
		);
	});
});

test("a completed tour appears once on its deal even when it visits several properties", async () => {
	await rolledBack(async () => {
		const tour = id(740);
		await db.query(`insert into activity (id, kind, happened_at, from_party_id, summary)
			values ('${tour}', 'meeting', '2026-04-02T15:00:00Z', '${CLIENT}', 'Example two-property tour');
			insert into activity_about (activity_id, deal_id, property_id) values
			('${tour}', '${DEAL}', null), ('${tour}', null, '${PROPERTY}'), ('${tour}', null, '${ELSEWHERE}')`);
		assert.deepEqual(
			(await readDeal()).activity.filter((a: { id: string }) => a.id === tour),
			[
				{
					id: tour,
					kind: "meeting",
					happened_at: "2026-04-02T15:00:00+00:00",
					from_party_id: CLIENT,
					summary: "Example two-property tour",
					reached: null,
					email: null,
				},
			],
		);
	});
});

const SUITE = id(800);

const SPACE_NEED = id(801);

const leaseSuite = (suite: string, property = PROPERTY) =>
	insert("lease_suite", {
		lease_version_id: LEASE,
		lease_id: LEASE_RECORD,
		property_id: property,
		suite_id: suite,
	});

const SPACE_SEED = `
insert into suite (id, property_id, label, floor, area_sf, area_basis)
values ('${SUITE}', '${PROPERTY}', '101', 1, 2400, 'rentable');
insert into space_need (id, deal_id, name, min_sf, max_sf, space_type, must_haves)
values ('${SPACE_NEED}', '${DEAL}', 'Example search', 2000, 3000, 'medical', 'Ground floor');
insert into building_ownership (property_id, party_id, kind, started_on, ended_on, source)
values ('${PROPERTY}', '${BROKERAGES[0]}', 'owner', '2020-01-01', '2025-12-31', 'Example deed'),
('${PROPERTY}', '${BROKERAGES[1]}', 'owner', '2026-01-01', null, 'Example deed');`;

for (const [name, sql, refusal] of [
	[
		"reversed size range",
		`update space_need set min_sf = 4000`,
		"space_need_size_in_order",
	],
	[
		"negative minimum",
		`update space_need set min_sf = -1`,
		"space_need_min_sf_check",
	],
	[
		"zero maximum",
		`update space_need set max_sf = 0`,
		"space_need_max_sf_check",
	],
	[
		"unknown market",
		`update space_need set market_id = '${MISSING}'`,
		"space_need_market_id_fkey",
	],
	[
		"unknown deal",
		`insert into space_need (deal_id, name) values ('${MISSING}', 'Example')`,
		"space_need_deal_id_fkey",
	],
	[
		"blank must-have",
		`update space_need set must_haves = ' '`,
		"space_need_must_haves_check",
	],
	[
		"blank type",
		`update space_need set space_type = ' '`,
		"space_need_space_type_check",
	],
	["blank name", `update space_need set name = ' '`, "space_need_name_check"],
	[
		"duplicate suite",
		`insert into suite (property_id, label) values ('${PROPERTY}', '101')`,
		"suite_property_id_label_key",
	],
	["blank suite", `update suite set label = ' '`, "suite_label_check"],
	["zero suite area", `update suite set area_sf = 0`, "suite_area_sf_check"],
	[
		"unknown area basis",
		`update suite set area_basis = 'guess'`,
		"suite_area_basis_check",
	],
	[
		"unknown property",
		`insert into suite (property_id) values ('${MISSING}')`,
		"suite_property_id_fkey",
	],
	[
		"reversed ownership dates",
		`update building_ownership set ended_on = '2010-01-01'`,
		"building_ownership_check",
	],
	[
		"unknown owner",
		`insert into building_ownership (property_id, party_id, kind, source) values ('${PROPERTY}', '${MISSING}', 'owner', 'Example')`,
		"building_ownership_party_id_fkey",
	],
	[
		"unknown ownership kind",
		`insert into building_ownership (property_id, party_id, kind, source) values ('${PROPERTY}', '${CLIENT}', 'other', 'Example')`,
		"building_ownership_kind_check",
	],
	[
		"blank ownership source",
		`update building_ownership set source = ' '`,
		"building_ownership_source_check",
	],
	[
		"duplicate ownership",
		`insert into building_ownership (property_id, party_id, kind, started_on, source) values ('${PROPERTY}', '${BROKERAGES[0]}', 'owner', '2020-01-01', 'Example')`,
		"building_ownership_property_id_party_id_kind_started_on_key",
	],
	[
		"lease suite in another building",
		`insert into suite (id, property_id) values ('${id(802)}', '${ELSEWHERE}'); ${newLease()}; ${leaseSuite(id(802))}`,
		"lease_suite_suite_id_property_id_fkey",
	],
	[
		"missing lease suite",
		`${newLease()}; ${leaseSuite(MISSING)}`,
		"lease_suite_suite_id_property_id_fkey",
	],
] satisfies [string, string, string][]) {
	test(`space records refuse ${name}`, () =>
		rolledBack(async () => {
			await db.query(SPACE_SEED);
			await assert.rejects(db.query(sql), { constraint: refusal });
		}));
}

test("space needs keep typed criteria and suites join leases only within their property", () =>
	rolledBack(async () => {
		await db.query(`${SPACE_SEED};
		update space_need set market_id = '${BAY}' where id = '${SPACE_NEED}';
		${newLease()}; ${leaseSuite(SUITE)}`);
		const { rows } =
			await db.query(`select n.min_sf, n.max_sf, n.space_type, n.must_haves, m.name,
		s.label, s.area_sf, ls.suite_id, n.changed_by_user_id
		from space_need n join market m on m.id = n.market_id
		join lease l on l.deal_id = n.deal_id join lease_version v on v.lease_id = l.id join lease_suite ls on ls.lease_version_id = v.id join suite s on s.id = ls.suite_id`);
		assert.deepEqual(rows, [
			{
				min_sf: "2000.0",
				max_sf: "3000.0",
				space_type: "medical",
				must_haves: "Ground floor",
				name: "Example Bay",
				label: "101",
				area_sf: "2400.0",
				suite_id: SUITE,
				changed_by_user_id: USER,
			},
		]);
		await assert.rejects(db.query(`delete from suite where id = '${SUITE}'`), {
			constraint: "lease_suite_suite_id_property_id_fkey",
		});
	}));

test("ownership keeps former and joint owners, and a merge preserves the survivor's duplicate link", () =>
	rolledBack(async () => {
		await db.query(`${SPACE_SEED};
		insert into building_ownership (property_id, party_id, kind, started_on, source)
		values ('${PROPERTY}', '${LENDERS[0]}', 'owner', '2026-01-01', 'Example joint owner');
		select merge_party('${BROKERAGES[0]}', '${BROKERAGES[1]}')`);
		const { rows } =
			await db.query(`select party_id, started_on::text, ended_on::text
		from building_ownership order by started_on, party_id`);
		assert.equal(rows.length, 3);
		assert.deepEqual(rows[0], {
			party_id: BROKERAGES[1],
			started_on: "2020-01-01",
			ended_on: "2025-12-31",
		});
		await db.query(`insert into building_ownership (property_id, party_id, kind, started_on, source)
		values ('${PROPERTY}', '${LENDERS[0]}', 'owner', '2020-01-01', 'Example duplicate');
		select merge_party('${LENDERS[0]}', '${BROKERAGES[1]}')`);
		assert.deepEqual(
			(
				await db.query(
					"select source from building_ownership order by started_on",
				)
			).rows,
			[{ source: "Example deed" }, { source: "Example deed" }],
		);
	}));

test("unknown space facts stay unknown, alternatives and same labels in other buildings are allowed", () =>
	rolledBack(async () => {
		await db.query(`${SPACE_SEED};
		insert into suite (property_id, label) values ('${ELSEWHERE}', '101'), ('${PROPERTY}', null), ('${PROPERTY}', null);
		insert into space_need (deal_id, name, max_sf) values ('${DEAL}', 'Example alternative', 1500);
		insert into space_need (deal_id, name, min_sf) values ('${DEAL}', 'Example larger alternative', 3000);
		insert into building_ownership (property_id, party_id, kind, source)
		values ('${ELSEWHERE}', '${CLIENT}', 'owner', 'Example undated source');`);
		assert.equal((await db.query("select * from suite")).rowCount, 4);
		assert.equal((await db.query("select * from space_need")).rowCount, 3);
		await assert.rejects(
			db.query(`insert into building_ownership (property_id, party_id, kind, source)
		values ('${ELSEWHERE}', '${CLIENT}', 'owner', 'Example repeated source')`),
			{
				constraint:
					"building_ownership_property_id_party_id_kind_started_on_key",
			},
		);
	}));

test("space edits carry job attribution and retain their prior values in history", () =>
	rolledBack(async () => {
		await db.query(`${SPACE_SEED}; ${asJob("agent", TEAMMATE)};
		update suite set area_sf = 2500 where id = '${SUITE}';
		update space_need set must_haves = 'Example parking' where id = '${SPACE_NEED}';
		update building_ownership set source = 'Example corrected source';`);
		const { rows } =
			await db.query(`select table_name, changed_by_job, changed_for_user_id,
		old_value is not null as keeps_before from change where action = 'update'
		and table_name in ('suite', 'space_need', 'building_ownership') order by table_name`);
		assert.deepEqual(
			rows.map((r) => [
				r.table_name,
				r.changed_by_job,
				r.changed_for_user_id,
				r.keeps_before,
			]),
			["building_ownership", "building_ownership", "space_need", "suite"].map(
				(table) => [table, "agent", TEAMMATE, true],
			),
		);
	}));

for (const [sql, constraint] of [
	["update space_need set min_sf = 'NaN'", "space_need_min_sf_check"],
	["update space_need set max_sf = 'NaN'", "space_need_max_sf_check"],
	["update suite set area_sf = 'NaN'", "suite_area_sf_check"],
	[
		"update space_need set max_rate_sf_yr = -1",
		"space_need_max_rate_sf_yr_check",
	],
	[
		"update space_need set max_rate_sf_yr = 'NaN'",
		"space_need_max_rate_sf_yr_check",
	],
	[
		"update space_need set source_ref = 'Example partial source'",
		"space_need_vendor_source_whole",
	],
	[
		`insert into suite (id, property_id) values ('${id(802)}', '${ELSEWHERE}'); ${newLease()}; ${leaseSuite(id(802), ELSEWHERE)}`,
		"lease_suite_lease_id_property_id_fkey",
	],
	[
		`${newLease()}; ${leaseSuite(SUITE)}; ${leaseSuite(SUITE)}`,
		"lease_suite_pkey",
	],
] satisfies [string, string][]) {
	test(`space records enforce ${constraint}: ${sql}`, () =>
		rolledBack(async () => {
			await db.query(SPACE_SEED);
			await assert.rejects(db.query(sql), { constraint });
		}));
}

test("one signed lease covers several suites and keeps its links as history", () =>
	rolledBack(async () => {
		await db.query(`${SPACE_SEED}; ${newLease()}; ${leaseSuite(SUITE)};
		insert into suite (id, property_id, label) values ('${id(802)}', '${PROPERTY}', '102');
		${leaseSuite(id(802))};`);
		assert.deepEqual(
			(await db.query("select suite_id from lease_suite order by suite_id"))
				.rows,
			[{ suite_id: SUITE }, { suite_id: id(802) }],
		);
		await assert.rejects(
			db.query("delete from lease_suite"),
			notGranted("lease_suite"),
		);
	}));

test("a vendor requirement keeps structured provenance and the rent ceiling remains typed", () =>
	rolledBack(async () => {
		await db.query(`${SPACE_SEED}; insert into party_role (party_id, role) values ('${LENDERS[0]}', 'vendor');
		update space_need set max_rate_sf_yr = 40,
		vendor_id = '${LENDERS[0]}', source_ref = 'example-source', source_revision = 'v1',
		applicability = 'Example location' where id = '${SPACE_NEED}'`);
		assert.deepEqual(
			(
				await db.query(
					`select max_rate_sf_yr, vendor_id, source_ref, source_revision, applicability from space_need`,
				)
			).rows,
			[
				{
					max_rate_sf_yr: "40.00",
					vendor_id: LENDERS[0],
					source_ref: "example-source",
					source_revision: "v1",
					applicability: "Example location",
				},
			],
		);
	}));

test("suite premises belong to each signed version and cannot name another lease identity", () =>
	rolledBack(async () => {
		await db.query(`${SPACE_SEED}; ${newLease()}; ${leaseSuite(SUITE)};
			${newLease({ id: id(803), version: 2, offer_id: null })};
			insert into lease_suite (lease_version_id, lease_id, property_id, suite_id)
			values ('${id(803)}', '${LEASE_RECORD}', '${PROPERTY}', '${SUITE}');
			insert into lease (id, party_id, property_id) values ('${id(804)}', '${CLIENT}', '${PROPERTY}');
			insert into suite (id, property_id, label) values ('${id(805)}', '${PROPERTY}', '103')`);
		assert.deepEqual(
			(
				await db.query(
					"select lease_version_id, suite_id from lease_suite order by lease_version_id",
				)
			).rows,
			[
				{ lease_version_id: LEASE, suite_id: SUITE },
				{ lease_version_id: id(803), suite_id: SUITE },
			],
		);
		await assert.rejects(
			db.query(`insert into lease_suite (lease_version_id, lease_id, property_id, suite_id)
			values ('${LEASE}', '${id(804)}', '${PROPERTY}', '${id(805)}')`),
			{ constraint: "lease_suite_lease_version_id_lease_id_fkey" },
		);
	}));

const NEED_VENDOR = `update space_need set vendor_id = '${VENDOR}', source_ref = 'example-source',
	source_revision = 'v1', applicability = 'Example location' where id = '${SPACE_NEED}'`;

for (const [name, sql, constraint] of [
	[
		"padded suite label",
		"update suite set label = ' 101'",
		"suite_label_check",
	],
	[
		"blank suite condition",
		"update suite set condition = ' '",
		"suite_condition_check",
	],
	[
		"blank vendor source",
		`${NEED_VENDOR}; update space_need set source_ref = ' '`,
		"space_need_source_ref_check",
	],
	[
		"blank vendor revision",
		`${NEED_VENDOR}; update space_need set source_revision = ' '`,
		"space_need_source_revision_check",
	],
	[
		"blank vendor applicability",
		`${NEED_VENDOR}; update space_need set applicability = ' '`,
		"space_need_applicability_check",
	],
	[
		"missing ownership property",
		`insert into building_ownership (property_id, party_id, kind, source) values ('${MISSING}', '${CLIENT}', 'owner', 'Example deed')`,
		"building_ownership_property_id_fkey",
	],
	[
		"missing vendor party",
		`${NEED_VENDOR}; update space_need set vendor_id = '${MISSING}'`,
		"space_need_vendor_id_vendor_role_fkey",
	],
	[
		"party without vendor role",
		`${NEED_VENDOR}; update space_need set vendor_id = '${AGENT}'`,
		"space_need_vendor_id_vendor_role_fkey",
	],
	[
		"another role used as vendor",
		`insert into space_need (deal_id, name, vendor_id, vendor_role, source_ref, source_revision, applicability)
		values ('${DEAL}', 'Example need', '${AGENT}', 'listing_agent', 'example-source', 'v1', 'Example location')`,
		"space_need_vendor_role_check",
	],
	[
		"removing referenced vendor role",
		`insert into party_role (party_id, role) values ('${LENDERS[0]}', 'vendor'); ${NEED_VENDOR};
		update space_need set vendor_id = '${LENDERS[0]}'; delete from party_role where party_id = '${LENDERS[0]}' and role = 'vendor'`,
		"space_need_vendor_id_vendor_role_fkey",
	],
] satisfies [string, string, string][]) {
	test(`space records refuse ${name}`, () =>
		rolledBack(async () => {
			await db.query(SPACE_SEED);
			await assert.rejects(db.query(sql), { constraint });
		}));
}

for (const survivorIsVendor of [false, true]) {
	test(`a space need follows a merged vendor when its survivor ${survivorIsVendor ? "already holds" : "gains"} the vendor role`, () =>
		rolledBack(async () => {
			await db.query(`${SPACE_SEED}; insert into party_role (party_id, role) values ('${LENDERS[0]}', 'vendor');
			${NEED_VENDOR}; update space_need set vendor_id = '${LENDERS[0]}'`);
			if (survivorIsVendor)
				await db.query(
					`insert into party_role (party_id, role) values ('${LENDERS[1]}', 'vendor')`,
				);
			await db.query(
				`select merge_party('${LENDERS[0]}', '${LENDERS[1]}'); ${CHECK_AT_COMMIT}`,
			);
			assert.deepEqual(
				(
					await db.query(
						"select vendor_id, source_ref, source_revision, applicability from space_need",
					)
				).rows,
				[
					{
						vendor_id: LENDERS[1],
						source_ref: "example-source",
						source_revision: "v1",
						applicability: "Example location",
					},
				],
			);
		}));
}

test("two users adding different lenders to one deal at once both keep them", async () => {
	const writers = [await connect(), await connect()];
	try {
		for (const writer of writers) await writer.query("begin");
		await writers[1]?.query("set local lock_timeout = '1s'");
		for (const [i, writer] of writers.entries())
			await writer.query("insert into deal_party values ($1, $2, 'lender')", [
				LENDER_DEAL,
				LENDERS[i],
			]);
		for (const writer of writers) await writer.query("commit");
		const { rows } = await db.query(
			"select party_id from deal_party where deal_id = $1 order by party_id",
			[LENDER_DEAL],
		);
		assert.deepEqual(
			rows.map((row) => row.party_id),
			LENDERS,
		);
	} finally {
		await Promise.all(writers.map((writer) => writer.end()));
	}
});
