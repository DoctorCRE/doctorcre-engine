import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import {
	leadCampaignRostersSchema,
	leadCampaignRostersV2Schema,
	leadCampaignScorecardSchema,
	leadDailyOutreachSchema,
	leadHubCategoriesSchema,
	leadOutreachDueSchema,
	leadProfileSchema,
	leadProfileV2Schema,
} from "../../shared/lead-management.ts";
import { mailContactPolicy } from "../activity/mail-contact-policy.ts";
import { activityDoor } from "../activity/next-record.ts";
import { cadence } from "../cadence.ts";
import { leadEmailIntake, leadOutreachMail } from "../leads/email-intake.ts";
import { jobStamp, type NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { blockedBy } from "../test-lock.ts";
import { partnerApi } from "../worker.ts";
import { hashedUuid } from "./campaigns.ts";
import { leadManagementJobs } from "./jobs.ts";
import { leadManagement } from "./routes.ts";

const owner = "00000000-0000-4000-8000-000000000101";
const other = "00000000-0000-4000-8000-000000000102";
const lead = "00000000-0000-4000-8000-000000000103";
const sequence = "00000000-0000-4000-8000-000000000104";
const dnc = "00000000-0000-4000-8000-000000000105";
const api = "/api/engine/lead-management";

async function setup(t: { after: (run: () => Promise<void>) => void }) {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into party (id, name, kind) values
			('${owner}', 'Example Partner', 'person'), ('${other}', 'Example Colleague', 'person'),
			('${dnc}', 'Example DNC', 'person');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'example_partner', true), ('${other}', 'example_colleague', true);
		insert into role (slug, label) values ('lead', 'Lead') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'engaged', 'Engaged') on conflict do nothing;
		insert into how_found (slug, label) values ('public_records', 'Public records'), ('cold_outreach', 'Cold outreach') on conflict do nothing;
		insert into party (id, name, kind, how_found) values ('${lead}', 'Example Worked', 'person', 'public_records');
		insert into party_role (party_id, role, stage, owner_user_id) values ('${lead}', 'lead', 'engaged', '${owner}');
		insert into party_email (party_id, address, label, is_primary) values
			('${dnc}', 'dnc@example.test', 'work', true), ('${lead}', 'worked@example.test', 'work', true);
		insert into do_not_contact (party_id, reason) values ('${dnc}', 'Example opt-out');
		insert into lead_sequence (id, slug, name, play_category) values ('${sequence}', 'example', 'Example Sequence', 'associate');
		insert into lead_sequence_step (sequence_id, step_order, delay_days, subject_template, body_template, offer_label) values
			('${sequence}', 1, 0, 'Example subject', 'Hi {{first_name}}. Example note from {{partner_name}}.', 'Example offer'),
			('${sequence}', 2, 7, 'Example follow-up', 'Example second note', 'Example offer');
	`);
	const router = new Hono<NextSaveEnv>();
	router.use("/api/*", async (c, next) => {
		const slug = c.req.header("Example-Partner");
		if (slug) c.set("partner", { slug, display: slug });
		await next();
	});
	router.route("/", partnerApi);
	router.use("/jobs/*", jobStamp);
	router.use("/jobs/activities", leadOutreachMail);
	router.route("/jobs", leadManagementJobs);
	router.route("/jobs", mailContactPolicy);
	router.route("/jobs", leadEmailIntake);
	router.route("/jobs", activityDoor);
	router.route("/jobs", cadence);
	const binding = { connectionString: database.connectionString };
	const env = {
		DATABASE: binding,
		DATABASE_WRITER: binding,
	};
	async function request(
		path: string,
		headers: Record<string, string>,
		value?: unknown,
	) {
		return router.request(
			path,
			value === undefined
				? { headers }
				: {
						method: "POST",
						headers: {
							...headers,
							"Content-Type":
								typeof value === "string" ? "text/csv" : "application/json",
						},
						body: typeof value === "string" ? value : JSON.stringify(value),
					},
			env,
		);
	}
	const partner = (path: string, value?: unknown, slug = "example_partner") =>
		request(api + path, { "Example-Partner": slug }, value);
	const job = (
		path: string,
		value?: unknown,
		as = "lead_outreach",
		slug = "example_partner",
	) =>
		request(
			`/jobs${path}`,
			{ "Engine-Job": as, "Engine-For-User": slug },
			value,
		);
	const home = (slug = "example_partner") =>
		request("/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", {
			"Example-Partner": slug,
		});
	const save = (path: string, value: unknown) =>
		request(`/api/engine${path}`, { "Example-Partner": "joe" }, value);
	return { ...database, partner, job, home, save };
}

async function expectJson<T>(response: Response, status = 200) {
	assert.equal(response.status, status, await response.clone().text());
	return response.json<T>();
}

test("a worked profile without a prospect shows its current practice and Board specialty", async (t) => {
	const { db, partner } = await setup(t);
	await db.query(`
		with practices as (
			insert into party (name, kind) values ('Example Former Practice', 'company'),
				('Example Current Practice', 'company'), ('Example Earlier Practice', 'company')
			returning id, name
		)
		insert into party_company (person_id, company_id, started_on, ended_on)
		select '${lead}', id, case name when 'Example Former Practice' then date '2022-01-01'
			when 'Example Current Practice' then date '2021-01-01' end,
			case name when 'Example Former Practice' then date '2023-01-01' end from practices;
		insert into specialty (slug, label) values ('example-a', 'Example Dentistry'), ('example-b', 'Example Orthodontics');
		insert into party_specialty (person_id, specialty) values ('${lead}', 'example-b'), ('${lead}', 'example-a');
	`);
	const profile = leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${lead}`)),
	);
	assert.partialDeepStrictEqual(profile, {
		candidate_id: null,
		name: "Example Worked",
		provenance: { source: "Public records" },
		practice_name: "Example Current Practice",
		specialty: "Example Dentistry",
		vertical: "other",
	});
});

test("worked profiles include imported party and activity IDs", async (t) => {
	const { db, partner } = await setup(t);
	const partyId = "00000000-0000-9000-0000-000000000901";
	const activityId = "00000000-0000-9000-0000-000000000902";
	await db.query(`
		insert into party (id, name, kind, how_found) values ('${partyId}', 'Example Imported Lead', 'person', 'public_records');
		insert into party_role (party_id, role, stage, owner_user_id) values ('${partyId}', 'lead', 'engaged', '${owner}');
		insert into activity (id, kind, happened_at, from_party_id, summary)
			values ('${activityId}', 'note', '2026-12-11T15:00:00Z', '${owner}', 'Example imported note');
		insert into activity_about (activity_id, party_id) values ('${activityId}', '${partyId}');
	`);
	const contracts = [
		{ schema: leadProfileSchema, query: "" },
		{ schema: leadProfileV2Schema, query: "?contract=lead-profile.v2" },
	];
	for (const { schema, query } of contracts) {
		await t.test(query ? "v2" : "v1", async () => {
			const result = schema.parse(
				await expectJson(await partner(`/profile/${partyId}${query}`)),
			);
			assert.partialDeepStrictEqual(result, {
				id: partyId,
				party_id: partyId,
				candidate_id: null,
				timeline: [
					{
						id: activityId,
						kind: "activity",
						summary: "Example imported note",
					},
				],
			});
			await expectJson(await partner(`/profile/not-a-uuid${query}`), 400);
		});
	}
	await t.test("campaign preview recognizes the imported party", async () => {
		const draft = await expectJson(
			await partner("/campaigns/enroll", {
				sequence_id: sequence,
				party_ids: [partyId],
			}),
		);
		assert.partialDeepStrictEqual(draft, {
			excluded: [{ candidate_id: partyId, reason: "email_missing" }],
		});
	});
	await t.test("walk-in saves against the imported party", async () => {
		const id = "00000000-0000-9000-0000-000000000903";
		const visit = await expectJson(
			await partner("/walk-ins", {
				id,
				party_id: partyId,
				outcome: "spoke_staff",
			}),
		);
		assert.deepEqual(visit, { id, party_id: partyId });
	});
});

test("worked profile stage fields opt in and use the version accepted by the lead change route", async (t) => {
	const { db, partner, save } = await setup(t);
	await db.query("update app_user set slug = 'joe' where id = $1", [other]);
	const path = `/profile/${lead}?contract=lead-profile.v2&conversion=1`;
	const prior = leadProfileV2Schema.parse(
		await expectJson(await partner(path)),
	);
	for (const key of ["stage", "owner", "base_version"]) {
		assert.equal(Object.hasOwn(prior, key), false);
	}
	leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${lead}?stage_fields=1`)),
	);
	const readStage = async () =>
		leadProfileV2Schema.parse(
			await expectJson(await partner(`${path}&stage_fields=1`)),
		);
	const staged = await readStage();
	const expectVersion = (body: unknown) => {
		assert.ok(body && typeof body === "object" && "base_version" in body);
		assert.ok(typeof body.base_version === "number" && body.base_version > 0);
		return body.base_version;
	};
	const version = expectVersion(staged);
	assert.deepEqual(staged, {
		...prior,
		stage: "engaged",
		owner: "example_partner",
		base_version: version,
	});
	const stageChange = {
		expected_actor: "joe",
		action: "stage",
		stage: "new",
		base_version: version,
		idempotency_key: crypto.randomUUID(),
	};
	await expectJson(await save(`/leads/${lead}/changes`, stageChange));
	await expectJson(await save(`/leads/${lead}/changes`, stageChange));
	const current = await readStage();
	assert.equal(expectVersion(current) > version, true);
	assert.partialDeepStrictEqual(current, {
		stage: "new",
		owner: "example_partner",
	});
	await expectJson(
		await save(`/leads/${lead}/changes`, {
			...stageChange,
			stage: "engaged",
			idempotency_key: crypto.randomUUID(),
		}),
		409,
	);
	await expectJson(
		await save(`/leads/${lead}/changes`, {
			...stageChange,
			stage: "engaged",
			base_version: expectVersion(current),
			idempotency_key: crypto.randomUUID(),
		}),
	);
	await db.query(
		"update party_role set owner_user_id = null where party_id = $1 and role = 'lead'",
		[lead],
	);
	assert.partialDeepStrictEqual(await readStage(), {
		stage: "engaged",
		owner: null,
	});

	const note = {
		kind: "note",
		summary: "Example lease follow-up",
		about: [{ party_id: lead }],
		idempotency_key: crypto.randomUUID(),
	};
	const receipt = await expectJson<{ activity_id: string }>(
		await save("/activities", note),
		201,
	);
	assert.equal(
		(
			await expectJson<{ activity_id: string }>(
				await save("/activities", note),
				201,
			)
		).activity_id,
		receipt.activity_id,
	);
	assert.equal(
		(await readStage()).timeline.filter(({ id }) => id === receipt.activity_id)
			.length,
		1,
	);
});

test("local checks cover eligible worked recipients at their actual enrollment address", async (t) => {
	const { db, job, partner } = await setup(t);
	await db.query(`
		insert into role (slug, label) values ('client', 'Client');
		insert into stage (role, slug, label) values ('lead', 'archived', 'Archived');
		with people as (
			insert into party (name, kind, how_found)
			select name, 'person', 'public_records' from unnest(array['absent', 'checked', 'client', 'dnc-alias', 'fallback',
				'held', 'personal', 'primary', 'stopped', 'archived', 'company-held']) name returning id, name
		), roles as (
			insert into party_role (party_id, role, stage)
			select id, 'lead', 'new' from people returning party_id
		)
		insert into party_email (party_id, address, label, is_primary)
		select id, (case name when 'dnc-alias' then 'dnc' else name end) || '@example.test',
			case name when 'personal' then 'personal' else 'work' end, name <> 'fallback'
		from people where name <> 'absent';
		insert into party_email (party_id, address, label, is_primary)
		select id, 'z-secondary@example.test', 'work', false from party
		where id = '${lead}' or name in ('fallback', 'personal');
		insert into party_role (party_id, role) select id, 'client' from party where name = 'client';
		insert into client (party_id) select id from party where name = 'client';
		with company as (insert into party (name, kind) values ('Example Held Practice', 'company') returning id),
			hold as (insert into do_not_contact (party_id, reason) select id, 'Example opt-out' from company)
		insert into party_company (person_id, company_id)
		select p.id, company.id from party p, company where p.name = 'company-held';
		insert into candidate (source, source_key, source_row, name, qualification) values
			('fixture', 'duplicate', '{"email":" WORKED@example.test "}', 'Example Duplicate', 'Example'),
			('fixture', 'optout', '{"email":"dnc@example.test"}', 'Example Opt-out', 'Example'),
			('fixture', 'client-copy', '{"email":"client@example.test"}', 'Example Client Copy', 'Example'),
			('fixture', 'new', '{"email":"reservoir@example.test"}', 'Example Prospect', 'Example');
		insert into candidate_email_check (email, status, provider, checked_at) values
			('checked@example.test', 'invalid', 'local-mx', now()),
			('fallback@example.test', 'unverified', 'local-mx', '2026-12-11T09:00:00Z'),
			('held@example.test', 'mx_ok', 'local-mx', now());
		insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, batch_id, status)
		select '${sequence}', id, '${other}', name || '@example.test', gen_random_uuid(),
			case name when 'stopped' then 'stopped_dnc' else 'draft_batch' end
		from party where name in ('stopped', 'held');
		reset engine.job;
		set engine.user_id = '${owner}';
		insert into lead_stage_move (party_id, from_stage, to_stage, strength, reason, changed_at)
		select id, 'new', 'archived', 'weak', 'Example archive', now() from party where name = 'archived';
	`);
	const pending = async (query = "") =>
		expectJson(
			await job(
				`/lead-radar/email-checks/pending${query}`,
				undefined,
				"lead_radar",
			),
		);
	assert.deepEqual(await pending(), {
		emails: [
			"fallback@example.test",
			"personal@example.test",
			"primary@example.test",
			"reservoir@example.test",
			"worked@example.test",
		],
	});
	assert.deepEqual(await pending("?limit=1"), {
		emails: ["fallback@example.test"],
	});
	assert.deepEqual(await pending("?upgrade=enrolled"), {
		emails: ["held@example.test"],
	});
	await expectJson(
		await job(
			"/lead-radar/email-checks",
			{
				checks: [
					{
						email: "fallback@example.test",
						status: "mx_ok",
						provider: "local-mx",
						checked_at: "2026-12-11T10:00:00Z",
					},
				],
			},
			"lead_radar",
		),
	);
	assert.deepEqual(await pending(), {
		emails: [
			"personal@example.test",
			"primary@example.test",
			"reservoir@example.test",
			"worked@example.test",
		],
	});
	assert.deepEqual(await pending("?upgrade=enrolled"), {
		emails: ["held@example.test"],
	});
	const {
		rows: [fallback],
	} = await db.query<{ id: string }>(
		"select id from party where name = 'fallback'",
	);
	assert.ok(fallback);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner("/campaigns/enroll", {
				sequence_id: sequence,
				party_ids: [fallback.id],
				allow_mx_only: true,
			}),
		),
		{
			previews: [
				{ recipient_email: "fallback@example.test", email_status: "mx_ok" },
				{ recipient_email: "fallback@example.test", email_status: "mx_ok" },
			],
		},
	);
});

test("promotion carries recognized research and skips unknown or inapplicable facts", async (t) => {
	const { db, partner } = await setup(t);
	await db.query(`
		insert into census_county values ('99001', 'Example County', 'XX'), ('99002', 'Example County', 'YY');
		insert into specialty (slug, label) values ('example-care', 'Example Care'), ('dental', 'Example Dentistry');
	`);
	const { rows } = await db.query<{ id: string }>(`
		insert into candidate (source, source_key, source_row, name, qualification, estimated_lease_on, lease_estimate_source)
		values ('example', 'person', '{"pool":{"county_fips":"99001","specialty":"example-care",
			"segment":" Tenant ","lease_estimate_confidence":"high"}}', 'Example Person', 'Example', '2030-01-01', 'Example estimate'),
			('example', 'unknown', '{"county_fips":"99999","specialty":"unknown","segment":"  ",
				"lease_estimate_confidence":"guess"}', 'Example Unknown', 'Example', '2030-02-01', 'Example estimate'),
			('example', 'company', '{"kind":"company","county":"Example County","state":"YY","specialty":"example-care",
				"segment":"Owner","lease_estimate_confidence":"low"}', 'Example Company', 'Example', null, null),
			('example', 'invalid', '{"county_fips":"invalid","vertical":"dental"}', 'Example Invalid', 'Example', null, null)
		returning id
	`);
	for (const { id } of rows)
		await expectJson(await partner(`/candidates/${id}/promote`, {}));
	const promoted = await db.query(`
		select c.source_key, p.kind, p.county_fips, s.specialty, r.segment, r.lease_estimate_confidence,
			p.how_found, p.how_found_detail
		from candidate c join party p on p.id = c.promoted_party_id
		join party_role r on r.party_id = p.id and r.role = 'lead'
		left join party_specialty s on s.person_id = p.id
		order by c.source_key
	`);
	const manual = {
		kind: "person",
		county_fips: null,
		specialty: null,
		segment: null,
		lease_estimate_confidence: null,
		how_found: "public_records",
		how_found_detail: null,
	};
	assert.deepEqual(promoted.rows, [
		{
			...manual,
			source_key: "company",
			kind: "company",
			county_fips: "99002",
			segment: "Owner",
		},
		{ ...manual, source_key: "invalid", specialty: "dental" },
		{
			...manual,
			source_key: "person",
			county_fips: "99001",
			specialty: "example-care",
			segment: "Tenant",
			lease_estimate_confidence: "high",
		},
		{ ...manual, source_key: "unknown" },
	]);
});

test("partner hub imports CoStar, filters candidates, logs visits, and follows the promoted lead", async (t) => {
	const { partner, db } = await setup(t);
	assert.equal(
		(await leadManagement.request("/lead-management/categories", {}, {}))
			.status,
		403,
	);

	const csv =
		"Tenant ID,Tenant Name,Property Address,Lease Expiration,Phone,City,County,State\r\nexample,Example Lease Practice,Example Suite,2028-05-14,850-555-0101,Pensacola,Escambia,FL";
	const imported = await expectJson<{ items_new: number }>(
		await partner("/imports/costar", csv),
	);
	assert.equal(imported.items_new, 1);
	const repeated = await expectJson<{
		items_new: number;
		signals_added: number;
	}>(await partner("/imports/costar", csv));
	assert.equal(repeated.items_new, 0);
	assert.equal(repeated.signals_added, 0);
	const categories = leadHubCategoriesSchema.parse(
		await expectJson(await partner("/categories")),
	);
	assert.equal(
		categories.categories.find((tile) => tile.play_category === "lease_renewal")
			?.walk_in,
		1,
	);

	const page = await expectJson<{
		candidates: { id: string }[];
		next_cursor: string | null;
	}>(
		await partner(
			"/candidates?play=lease_renewal&action_channel=walk_in&county=Escambia&state=FL&q=example&limit=1",
		),
	);
	const id = page.candidates[0]?.id;
	assert.ok(id);
	assert.equal(page.next_cursor, null);
	assert.equal(
		(await partner(`/candidates/${id}/decline`, { reason: " " })).status,
		400,
	);
	await expectJson(
		await partner("/walk-ins", {
			candidate_id: id,
			outcome: "met_office_mgr",
			next_visit_on: "2028-05-01",
		}),
	);
	const first = await expectJson<{ party_id: string }>(
		await partner(`/candidates/${id}/promote`, {}),
	);
	const again = await expectJson<{ party_id: string; promoted: boolean }>(
		await partner(`/candidates/${id}/promote`, {}),
	);
	assert.equal(first.party_id, again.party_id);
	assert.equal(again.promoted, false);

	const fromCandidate = leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${id}`)),
	);
	const fromParty = leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${first.party_id}`)),
	);
	assert.deepEqual(fromCandidate, fromParty);
	assert.equal(fromParty.party_id, first.party_id);
	assert.equal(fromParty.provenance.source, "CoStar lease-event CSV");
	assert.equal(fromParty.estimated_lease_on, "2028-05-01");
	assert.equal("can_convert" in fromParty, false);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner(
				`/profile/${first.party_id}?contract=lead-profile.v2&conversion=1`,
			),
		),
		{ can_convert: false },
	);
	assert.equal(fromParty.phones[0], "+18505550101");
	assert.equal(fromParty.provenance.promotion?.changed_by_user_id, owner);
	assert.equal(fromParty.provenance.signals.length, 1);
	assert.equal(fromParty.timeline[0]?.kind, "walk_in");

	await expectJson(
		await partner(`/profile/${first.party_id}/dnc`, {
			reason: "Example request",
		}),
	);
	const blocked = leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${id}`)),
	);
	assert.equal(blocked.do_not_contact, true);
	assert.deepEqual(
		(
			await db.query(
				"select stage, owner_user_id from party_role where party_id = $1",
				[first.party_id],
			)
		).rows,
		[{ stage: "new", owner_user_id: owner }],
	);
});

test("Sources shows the latest Territory Radar collection", async (t) => {
	const { db, partner } = await setup(t);
	await db.query(`
		insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
		select gen_random_uuid(), 'example', '2026-12-01Z', at, repeat('a', 64), n
		from (values ('2026-12-20Z'::timestamptz, 3), ('2026-12-19Z', 5)) runs(at, n)
	`);
	const health = await expectJson<{ sources: { id: string }[] }>(
		await partner("/sources"),
	);
	assert.partialDeepStrictEqual(
		health.sources.find(({ id }) => id === "territory-radar"),
		{
			enabled: true,
			last_status: "ok",
			items_last_run: 3,
			last_ok_at: "2026-12-20T00:00:00Z",
		},
	);
});

test("outreach approves eligible copy, gates jobs, promotes replies and pauses on two bounces", async (t) => {
	const { db, partner, job } = await setup(t);
	const examples = [
		"reply",
		"bounce1",
		"bounce2",
		"dnc",
		"invalid",
		"mx",
		"optout",
	];
	const anchors = (
		await db.query<{ id: string; source_key: string }>(
			`
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'nppes-weekly', entry,
			jsonb_build_object('email', entry || '@example.test', 'play_category', 'associate', 'vertical', 'dental', 'segment', 'Associate'),
			'Example ' || entry, 'Example provider' from unnest($1::text[]) entry
		returning id, source_key
	`,
			[examples],
		)
	).rows;
	await db.query(
		`
		insert into candidate_email_check (email, status, provider, checked_at)
		select entry || '@example.test',
			case entry when 'invalid' then 'invalid' when 'mx' then 'mx_ok' else 'verified' end,
			'millionverifier', now() from unnest($1::text[]) entry
	`,
		[[...examples, "worked"]],
	);
	const malformed = (
		await db.query<{ id: string }>(
			`insert into candidate (source, source_key, source_row, name, qualification)
			values ('fixture-pool', 'bad-syntax', '{"email":"bad..syntax@example.test","play_category":"associate","vertical":"dental"}'::jsonb,
				'Example Bad Syntax', 'Associate') returning id`,
		)
	).rows[0];
	assert.ok(malformed);
	const malformedEnroll = await expectJson<{
		excluded: { candidate_id: string; reason: string }[];
		previews: unknown[];
	}>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: [malformed.id],
		}),
	);
	assert.deepEqual(malformedEnroll.excluded, [
		{ candidate_id: malformed.id, reason: "invalid" },
	]);
	assert.equal(malformedEnroll.previews.length, 0);

	const draft = await expectJson<{
		batch_id: string;
		excluded: { reason: string }[];
		previews: { subject: string; body: string }[];
	}>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: anchors.map(({ id }) => id),
			allow_mx_only: false,
		}),
	);
	assert.deepEqual(draft.excluded.map(({ reason }) => reason).sort(), [
		"do_not_contact",
		"invalid",
		"mx_ok",
	]);
	assert.equal(draft.previews.length, 8);
	assert.match(draft.previews[0]?.body ?? "", /Example Partner/);
	assert.equal(
		(
			await partner(
				"/campaigns/approve-batch",
				{ batch_id: draft.batch_id },
				"example_colleague",
			)
		).status,
		404,
	);
	const approved = await expectJson<{ approved: number; sends_queued: number }>(
		await partner("/campaigns/approve-batch", {
			batch_id: draft.batch_id,
			allow_mx_only: false,
		}),
	);
	assert.equal(approved.approved, 4);
	assert.equal(approved.sends_queued, 8);
	const duplicate = await expectJson<{ replayed: boolean }>(
		await partner("/campaigns/approve-batch", { batch_id: draft.batch_id }),
	);
	assert.equal(duplicate.replayed, true);
	await expectJson(await partner("/outreach/queue"));
	await expectJson(await partner("/sequences"));
	const workingBatch = await expectJson<{ previews: unknown[] }>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			party_ids: [lead],
		}),
	);
	assert.equal(workingBatch.previews.length, 2);

	await db.query(`update lead_outreach_send set scheduled_for =
		case when recipient_email = 'optout@example.test' then '2025-03-10T12:46:00Z'::timestamptz
			else '2025-03-07T18:00:00Z'::timestamptz end where step_order = 1`);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T12:45:00Z"),
	});
	await expectJson(await partner("/outreach/control", { paused: true }));
	const due = async (limit = 3) =>
		leadOutreachDueSchema.parse(
			await expectJson(
				await job(`/lead-outreach/due?owner=example_partner&limit=${limit}`),
			),
		);
	assert.equal((await due()).sends.length, 0);
	assert.equal(
		(await job("/lead-outreach/due?owner=example_colleague")).status,
		403,
	);
	await expectJson(await partner("/outreach/control", { paused: false }));
	for (const at of [
		"2025-03-08T14:00:00Z",
		"2025-03-10T12:44:59Z",
		"2025-03-10T17:00:00Z",
	]) {
		t.mock.timers.setTime(Date.parse(at));
		assert.equal((await due()).sends.length, 0, at);
	}
	t.mock.timers.setTime(Date.parse("2025-03-10T12:45:00Z"));
	assert.equal((await due()).sends.length, 3);
	assert.equal((await due(1)).sends.length, 1);

	for (const [index, send] of (
		await db.query<{ id: string; body_sha256: string }>(
			"select id, body_sha256 from lead_outreach_send where step_order = 1",
		)
	).rows.entries()) {
		const iso = "2025-03-10T12:45:30.000Z";
		const receipt = {
			status: "sent",
			body_sha256: send.body_sha256,
			sent_item_id: `example-${send.id}`,
			sent_at: index === 0 ? iso.replace(/Z$/, "+00:00") : iso,
		};
		await expectJson(
			await job(`/lead-outreach/sends/${send.id}/receipt`, receipt),
		);
		const again = await expectJson<{ replayed: boolean }>(
			await job(`/lead-outreach/sends/${send.id}/receipt`, receipt),
		);
		assert.equal(again.replayed, true);
		if (index === 0) {
			t.mock.timers.setTime(Date.parse("2025-03-10T13:07:29Z"));
			assert.equal(
				(await due()).sends.length,
				0,
				"22 minutes from the actual send",
			);
			t.mock.timers.setTime(Date.parse("2025-03-10T13:07:30Z"));
			assert.ok((await due()).sends.length > 0);
			await expectJson(await partner("/outreach/control", { daily_cap: 1 }));
			assert.equal(
				(await due()).sends.length,
				0,
				"actual delivery uses today's cap",
			);
			await expectJson(await partner("/outreach/control", { daily_cap: 5 }));
		}
	}
	t.mock.timers.reset();
	const mail = (sender: string, subject: string, body: string) => ({
		idempotency_key: crypto.randomUUID(),
		kind: "email",
		happened_at: new Date().toISOString(),
		email: {
			message_id: `${crypto.randomUUID()}@example.test`,
			sender,
			subject,
			body,
			recipients: [],
		},
	});
	const reply = mail("reply@example.test", "Re: Example subject", "No thanks.");
	const received = await expectJson<{
		party_id: string;
		outreach_status: string;
	}>(await job("/activities", reply, "mail_capture"), 201);
	assert.equal(received.outreach_status, "stopped_reply");
	assert.ok(received.party_id);
	await expectJson(await job("/activities", reply, "mail_capture"), 201);
	assert.deepEqual(
		(
			await db.query(
				`select p.how_found, p.how_found_detail, r.segment from party p
				join party_role r on r.party_id = p.id and r.role = 'lead' where p.id = $1`,
				[received.party_id],
			)
		).rows,
		[
			{
				how_found: "cold_outreach",
				how_found_detail: "Example Sequence",
				segment: "Associate",
			},
		],
	);

	const optout = mail(
		"optout@example.test",
		"Re: Example subject",
		"Please remove me.",
	);
	const optedOut = await expectJson<{ outreach_status: string }>(
		await job(
			"/leads/email-intake",
			{ ...optout, kind: "uncertain" },
			"mail_capture",
		),
	);
	assert.equal(optedOut.outreach_status, "stopped_dnc");
	const anchored = anchors.find(({ source_key }) => source_key === "reply");
	assert.ok(anchored);
	const profile = leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${anchored.id}`)),
	);
	assert.equal(profile.party_id, received.party_id);
	assert.equal(profile.provenance.source, "Example Sequence");
	const fromParty = leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${received.party_id}`)),
	);
	assert.equal(fromParty.provenance.source, "Example Sequence");
	const card = leadCampaignScorecardSchema.parse(
		await expectJson(await partner("/campaigns/scorecard")),
	);
	assert.partialDeepStrictEqual(
		card.sequences.find(({ slug }) => slug === "example"),
		{
			totals: { replied: 2, positive: 0 },
			touches: [
				{ step_order: 1, positive: 0 },
				{ step_order: 2, positive: 0 },
			],
		},
	);
	assert.equal(profile.provenance.promotion?.changed_by_job, "lead_outreach");
	assert.equal(profile.provenance.promotion?.changed_for_user_id, owner);
	assert.ok(profile.timeline.some((entry) => entry.kind === "activity"));
	assert.ok(
		profile.timeline.some(
			(entry) => entry.kind === "outreach_send" && entry.status === "cancelled",
		),
	);
	assert.deepEqual(
		(
			await db.query(
				"select stage, owner_user_id from party_role where party_id = $1",
				[received.party_id],
			)
		).rows,
		[{ stage: "engaged", owner_user_id: owner }],
	);

	for (const email of ["bounce1", "bounce2"]) {
		const ndr = mail(
			"mailer-daemon@example.test",
			"Undeliverable: Example subject",
			`Final-Recipient: rfc822; ${email}@example.test\n550 5.1.1`,
		);
		await expectJson(await job("/activities", ndr, "mail_capture"), 201);
	}
	const control = await expectJson<{
		control: { paused: boolean; pause_reason: string };
	}>(await partner("/outreach/control"));
	assert.equal(control.control.paused, true);
	assert.equal(control.control.pause_reason, "bounce_circuit_breaker");
	assert.equal((await due()).sends.length, 0);
	assert.equal(
		(
			await db.query(
				"select count(*)::int as invalid from candidate_email_check where status = 'invalid'",
			)
		).rows[0]?.invalid,
		3,
	);
});

test("FL DOH upload skips out-of-territory rows and batches a full import", async (t) => {
	const { partner, db } = await setup(t);
	const header =
		"Profession\tLicense Number\tStatus\tOriginal Issue Date\tZIP\tLicensee Name";
	const issued = new Date().toISOString().slice(0, 10);
	assert.deepEqual(
		await expectJson(
			await partner(
				"/imports/fl-doh",
				`${header}\nDentist\tTEST-0\tActive\t${issued}\t32801\tExample Skipped`,
			),
		),
		{ runs: [], read: 1, kept: 0, skipped: 1 },
	);
	assert.deepEqual(
		await expectJson(
			await partner("/imports/fl-doh", `${header}\n"broken`),
			400,
		),
		{ error: "invalid_csv" },
	);
	assert.equal(
		(await partner("/imports/fl-doh", "x".repeat(8 * 1024 * 1024 + 1))).status,
		413,
	);
	const kept = Array.from(
		{ length: 2001 },
		(_, i) =>
			`Dentist\tTEST-${i}\tActive\t${issued}\t32501\tExample License ${i}`,
	);
	const receipt = await expectJson<{
		runs: { items_new: number }[];
		read: number;
		kept: number;
		skipped: number;
	}>(await partner("/imports/fl-doh", [header, ...kept].join("\n")));
	assert.deepEqual(
		receipt.runs.map(({ items_new }) => items_new),
		[2000, 1],
	);
	assert.partialDeepStrictEqual(receipt, {
		read: 2001,
		kept: 2001,
		skipped: 0,
	});
	assert.equal(
		(
			await db.query(
				"select from candidate where source = 'fl-doh-licensure' and vertical = 'dental'",
			)
		).rowCount,
		2001,
	);
});

test("campaign audiences preview email prospects ahead of research prospects", async (t) => {
	const { partner, db } = await setup(t);
	await db.query(`
		insert into candidate (id, source, source_key, source_row, name, qualification)
		select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
			'nppes-weekly', n,
			jsonb_strip_nulls(jsonb_build_object('play', 'associate', 'vertical', 'dental',
				'county', 'Example', 'email', case when n > 500 then 'prospect-' || n || '@example.test' end)),
			'Example Prospect', 'Example'
		from generate_series(1, 550) as n;
		insert into candidate_email_check (email, status, provider, checked_at)
		select 'prospect-' || n || '@example.test', 'mx_ok', 'local-mx', now()
		from generate_series(501, 550) as n;
	`);
	await expectJson(
		await partner("/outreach/control", { daily_cap: 10, allow_mx_only: true }),
	);
	const batch = await expectJson<{
		previews: {
			recipient_email: string;
			step_order: number;
			email_status: string;
		}[];
		excluded: unknown[];
	}>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			play: "associate",
			verticals: ["dental"],
			counties: ["Example County"],
		}),
	);
	assert.equal(batch.previews.length, 100);
	assert.deepEqual(
		batch.previews
			.filter(({ step_order }) => step_order === 1)
			.map(({ recipient_email, email_status }) => [
				recipient_email,
				email_status,
			]),
		Array.from({ length: 50 }, (_, i) => [
			`prospect-${501 + i}@example.test`,
			"mx_ok",
		]),
	);
	assert.deepEqual(batch.excluded, []);
});

test("campaign approval queues the reviewed touches and rejects edits from another session", async (t) => {
	const { partner, db } = await setup(t);
	const candidates = await db.query<{ id: string }>(`
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('00000000-0000-4000-8000-000000000201', 'nppes-weekly', 'one',
			'{"email":"zeta@example.test"}', 'Example One', 'Example'),
			('00000000-0000-4000-8000-000000000202', 'nppes-weekly', 'two',
			'{"email":"alpha@example.test"}', 'Example Two', 'Example')
		returning id
	`);
	await db.query(`
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('zeta@example.test', 'verified', 'example', now()),
			('alpha@example.test', 'verified', 'example', now())
	`);
	type Preview = {
		batch_id: string;
		preview_fingerprint: string;
		previews: {
			recipient_email: string;
			step_order: number;
			subject: string;
			body: string;
		}[];
	};
	const ids = candidates.rows.map(({ id }) => id);
	const preview = async (candidate_ids = ids) =>
		expectJson<Preview>(
			await partner("/campaigns/enroll", {
				sequence_id: sequence,
				candidate_ids,
				allow_mx_only: false,
			}),
		);
	const approve = ({ batch_id, preview_fingerprint }: Preview) =>
		partner("/campaigns/approve-batch", {
			batch_id,
			preview_fingerprint,
			allow_mx_only: false,
		});
	const expectChanged = async (draft: Preview) => {
		assert.deepEqual(await expectJson(await approve(draft), 409), {
			error: "batch_preview_changed",
		});
		const queued = await db.query("select id from lead_outreach_send");
		assert.equal(queued.rowCount, 0);
	};
	const { rows: steps } = await db.query<{
		id: string;
		delay_days: number;
		subject_template: string;
		body_template: string;
		offer_label: string;
	}>(
		"select id, delay_days, subject_template, body_template, offer_label from lead_sequence_step where sequence_id = $1 order by step_order",
		[sequence],
	);
	const [first, second] = steps;
	assert.ok(first && second);
	let edited = second;
	for (const changes of [
		{ subject_template: "A revised subject" },
		{ body_template: "A revised note from {{partner_name}}." },
		{ delay_days: 12 },
	]) {
		const stale = await preview();
		edited = { ...edited, ...changes };
		await expectJson(
			await partner(
				"/sequences",
				{
					sequence_id: sequence,
					steps: [first, edited],
				},
				"example_colleague",
			),
		);
		await expectChanged(stale);
	}
	const stale = await preview();
	await db.query(
		"update candidate set name = 'Renamed Example' where source_key = 'one'",
	);
	await expectChanged(stale);

	const superseded = await preview();
	await preview(ids.slice(0, 1));
	await expectChanged(superseded);

	const fresh = await preview();
	assert.match(fresh.preview_fingerprint, /^[0-9a-f]{64}$/);
	assert.equal(fresh.previews[0]?.recipient_email, "zeta@example.test");
	assert.partialDeepStrictEqual(await expectJson(await approve(fresh)), {
		approved: 2,
		sends_queued: 4,
	});
	const queued = await db.query(
		"select recipient_email, step_order, subject, body from lead_outreach_send order by recipient_email desc, step_order",
	);
	assert.deepEqual(
		queued.rows,
		fresh.previews.map(({ recipient_email, step_order, subject, body }) => ({
			recipient_email,
			step_order,
			subject,
			body,
		})),
	);
	assert.partialDeepStrictEqual(await expectJson(await approve(fresh)), {
		replayed: true,
	});
});

test("campaign previews use the practice's sourced facts and omit sentences with missing facts", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-15T18:00:00Z"),
	});
	const { db, partner } = await setup(t);
	await db.query(`
		update lead_sequence_step set body_template = 'Can we talk? I saw {{practice_signal}}. The estimated lease date falls {{lease_timing}}.\n\nA local item is {{corridor_signal}}.\n\nThanks for your time.'
		where sequence_id = '${sequence}' and step_order = 1;
		update lead_sequence_step set body_template = 'Dr. Example flagged {{practice_signal}}. Thanks again.'
		where sequence_id = '${sequence}' and step_order = 2;
	`);
	const { rows } = await db.query<{ id: string }>(`
		insert into candidate (source, source_key, source_row, name, qualification, estimated_lease_on, lease_estimate_source)
		values ('example', 'with-facts', '{"email":"with-facts@example.test","city":"Pensacola","county":"Escambia","state":"FL"}',
			'Example Practice', 'Example', '2027-06-01', 'Example lease record'),
			('example', 'without-facts', '{"email":"without-facts@example.test","city":"Dothan","county":"Houston","state":"AL","corridor_signal":"Imported filler"}',
			'Example New Practice', 'Example', null, null)
		returning id
	`);
	await db.query(`
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('with-facts@example.test', 'verified', 'millionverifier', now()),
			('without-facts@example.test', 'verified', 'millionverifier', now());
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
		select id, 'nppes-weekly', 'practice_location_added', '2026-12-01', 'a new practice location near Another Example Client', 'https://example.test/filing'
		from candidate where source_key = 'with-facts';
		set engine.job = 'territory_radar';
		with run as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', now(), now(), repeat('b', 64), 1) returning id
		)
		insert into territory_radar_item (fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance,
			title, summary, source_url, source_name, detected_at, updated_at)
		select repeat('a', 64), repeat('b', 64), 'civicclerk-escambiacofl', id, id,
			'example', 'pensacola', 'Example', 'medical', 'filed', 1, 'official', 75,
			'Clinic expansion filed for Other Example Client', '', 'https://example.test/notice', 'Example', '2026-12-14T18:00Z', now()
		from run
	`);
	const draft = await expectJson<{
		batch_id: string;
		previews: { recipient_email: string; step_order: number; body: string }[];
	}>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: rows.map(({ id }) => id),
		}),
	);
	const body = (email: string, step = 1) =>
		draft.previews.find(
			({ recipient_email, step_order }) =>
				recipient_email === email && step_order === step,
		)?.body;
	assert.equal(
		body("with-facts@example.test"),
		"Can we talk? I saw a new practice location (dated December 1, 2026). The estimated lease date falls within the next 12 months.\n\nA local item is a medical project (filed, recorded December 14, 2026).\n\nThanks for your time.",
	);
	assert.equal(
		body("without-facts@example.test"),
		"Can we talk?\n\nThanks for your time.",
	);
	assert.equal(body("without-facts@example.test", 2), "Thanks again.");
	await db.query(
		"update lead_sequence_enrollment set batch_id = $1 where batch_id = $2",
		[hashedUuid(["daily outreach", owner, "2026-12-15"]), draft.batch_id],
	);
	const daily = leadDailyOutreachSchema.parse(
		await expectJson(await partner("/outreach/daily-batch")),
	);
	assert.deepEqual(
		daily.drafts
			.flatMap(({ touches }) => touches.map(({ body }) => body))
			.sort(),
		draft.previews.map(({ body }) => body).sort(),
	);
});

test("a campaign approves only the reviewed sender and current address even without a client fingerprint", async (t) => {
	const { db, partner } = await setup(t);
	await db.query(`insert into candidate_email_check (email, status, provider, checked_at)
		values ('worked@example.test', 'verified', 'millionverifier', now())`);
	const preview = () =>
		partner("/campaigns/enroll", {
			sequence_id: sequence,
			party_ids: [lead],
			allow_mx_only: false,
		}).then((response) => expectJson<{ batch_id: string }>(response));
	const approve = (batch_id: string) =>
		partner("/campaigns/approve-batch", { batch_id, allow_mx_only: false });
	for (const statement of [
		"update lead_sequence_step set body_template = 'Changed words' where step_order = 1",
		`update party set name = 'Changed Sender' where id = '${owner}'`,
		`update party_email set address = 'different@example.test' where party_id = '${lead}'`,
	]) {
		const batch = await preview();
		await db.query(statement);
		assert.deepEqual(await expectJson(await approve(batch.batch_id), 409), {
			error: "batch_preview_changed",
		});
		assert.equal(
			(await db.query("select from lead_outreach_send")).rowCount,
			0,
		);
	}
});

test("due outreach uses the current MX setting and rechecks email eligibility", async (t) => {
	const { db, partner, job } = await setup(t);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T14:15:00Z"),
	});
	await db.query(`insert into candidate_email_check (email, status, provider, checked_at)
		values ('worked@example.test', 'mx_ok', 'local-mx', now())`);
	assert.partialDeepStrictEqual(
		await expectJson(await partner("/outreach/control")),
		{ control: { allow_mx_only: true } },
	);
	const selection = { sequence_id: sequence, party_ids: [lead] };
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner("/campaigns/enroll", {
				...selection,
				allow_mx_only: false,
			}),
		),
		{ previews: [], excluded: [{ candidate_id: lead, reason: "mx_ok" }] },
	);
	const batch = await expectJson<{ batch_id: string }>(
		await partner("/campaigns/enroll", selection),
	);
	assert.deepEqual(
		await expectJson(
			await partner("/campaigns/approve-batch", {
				batch_id: batch.batch_id,
				allow_mx_only: false,
			}),
			409,
		),
		{ error: "batch_preview_changed" },
	);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner("/campaigns/approve-batch", {
				batch_id: batch.batch_id,
			}),
		),
		{ approved: 1, sends_queued: 2 },
	);
	t.mock.timers.setTime(Date.parse("2025-03-10T15:15:00Z"));
	const due = async () =>
		leadOutreachDueSchema
			.parse(
				await expectJson(await job("/lead-outreach/due?owner=example_partner")),
			)
			.sends.map(({ recipient_email }) => recipient_email);
	const checkedAs = (status: string, provider = "local-mx") =>
		db.query(
			"update candidate_email_check set status = $1, provider = $2 where email = 'worked@example.test'",
			[status, provider],
		);
	assert.deepEqual(await due(), ["worked@example.test"]);
	for (const status of ["invalid", "role_address", "unverified", "verified"]) {
		await checkedAs(status);
		assert.deepEqual(await due(), [], `${status} from local-mx`);
	}
	await checkedAs("mx_ok", "millionverifier");
	assert.deepEqual(await due(), []);
	await checkedAs("mx_ok");
	await expectJson(
		await partner("/outreach/control", { allow_mx_only: false }),
	);
	assert.deepEqual(await due(), []);
	await checkedAs("verified", "millionverifier");
	assert.deepEqual(await due(), ["worked@example.test"]);

	await checkedAs("mx_ok");
	await expectJson(await partner("/outreach/control", { allow_mx_only: true }));
	assert.deepEqual(await due(), ["worked@example.test"]);
	await db.query(
		"insert into do_not_contact (party_id, reason) values ($1, 'Example opt-out')",
		[lead],
	);
	assert.deepEqual(await due(), []);
});

async function approvedCampaign(
	t: Parameters<typeof setup>[0],
	candidates: Record<string, unknown>[] = [],
) {
	const context = await setup(t);
	const { rows } = await context.db.query<{ id: string }>(
		`insert into candidate (source, source_key, source_row, name, qualification)
		select 'nppes-weekly', ordinality, source_row, 'Example Candidate', 'Example'
		from jsonb_array_elements($1::jsonb) with ordinality as rows(source_row, ordinality) returning id`,
		[JSON.stringify(candidates)],
	);
	await context.db.query(`insert into candidate_email_check (email, status, provider, checked_at)
		select email, 'verified', 'millionverifier', now()
		from unnest(array['worked@example.test', 'nested@example.test', 'padded@example.test']) email`);
	const batch = await expectJson<{ batch_id: string }>(
		await context.partner("/campaigns/enroll", {
			sequence_id: sequence,
			...(rows.length
				? { candidate_ids: rows.map(({ id }) => id) }
				: { party_ids: [lead] }),
			allow_mx_only: false,
		}),
	);
	await expectJson(
		await context.partner("/campaigns/approve-batch", {
			batch_id: batch.batch_id,
			allow_mx_only: false,
		}),
	);
	await context.db.query(`update lead_outreach_send
		set scheduled_for = timestamptz '2025-03-03T15:00:00Z' + (step_order - 1) * interval '7 days'`);
	const due = async () =>
		leadOutreachDueSchema.parse(
			await expectJson(
				await context.job("/lead-outreach/due?owner=example_partner"),
			),
		).sends;
	return { ...context, due };
}

test("a touch never goes to an address the recipient no longer uses", async (t) => {
	const { db, due } = await approvedCampaign(t);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-04T15:00:00Z"),
	});
	assert.equal((await due()).length, 1);
	await db.query(
		`update party_email set address = 'moved@example.test' where party_id = '${lead}'`,
	);
	assert.deepEqual(await due(), []);
});

test("promotion cannot release an enrolled source address removed from the current party", async (t) => {
	const { db, due, partner } = await approvedCampaign(t, [
		{ email: "nested@example.test" },
	]);
	const {
		rows: [candidate],
	} = await db.query<{ id: string }>("select id from candidate");
	assert.ok(candidate);
	const { party_id } = await expectJson<{ party_id: string }>(
		await partner(`/candidates/${candidate.id}/promote`, {}),
	);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-03T15:01:00Z"),
	});
	assert.equal((await due()).length, 1);
	await db.query("delete from party_email where party_id = $1", [party_id]);
	assert.deepEqual(await due(), []);
});

test("a candidate's touch goes to the address its preview read from the source row", async (t) => {
	const { due } = await approvedCampaign(t, [
		{ row: { email_address: "\tNested@Example.test\r\n" } },
		{ email: " \tpadded@example.test\n" },
	]);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-04T15:00:00Z"),
	});
	assert.deepEqual(
		(await due()).map(({ recipient_email }) => recipient_email).sort(),
		["nested@example.test", "padded@example.test"],
	);
});

test("a late first touch keeps the reviewed wait before the next touch", async (t) => {
	const { db, due, job } = await approvedCampaign(t);
	const {
		rows: [first],
	} = await db.query<{ id: string; body_sha256: string }>(
		"select id, body_sha256 from lead_outreach_send where step_order = 1",
	);
	await db.query("update candidate_email_check set status = 'mx_ok'");
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T15:30:00Z"),
	});
	assert.deepEqual(await due(), []);
	await db.query("update candidate_email_check set status = 'verified'");
	t.mock.timers.setTime(Date.parse("2025-03-11T14:00:00Z"));
	assert.deepEqual(
		(await due()).map(({ step_order }) => step_order),
		[1],
	);
	await expectJson(
		await job(`/lead-outreach/sends/${first?.id}/receipt`, {
			status: "sent",
			body_sha256: first?.body_sha256,
			sent_item_id: "example-first",
			sent_at: "2025-03-11T14:00:00Z",
		}),
	);
	for (const at of ["2025-03-11T14:23:00Z", "2025-03-18T13:59:00Z"]) {
		t.mock.timers.setTime(Date.parse(at));
		assert.deepEqual(await due(), [], at);
	}
	t.mock.timers.setTime(Date.parse("2025-03-18T14:00:00Z"));
	assert.deepEqual(
		await due(),
		[],
		"step 2 stays held after the reviewed wait until threaded sending exists",
	);
	assert.deepEqual(
		(
			await db.query(
				"select status from lead_outreach_send where step_order = 2",
			)
		).rows,
		[{ status: "queued" }],
	);
});

test("a sent receipt keeps the touch's Message-ID so a follow-up can reply to it", async (t) => {
	const { db, job } = await approvedCampaign(t);
	const {
		rows: [first],
	} = await db.query<{ id: string; body_sha256: string }>(
		"select id, body_sha256 from lead_outreach_send where step_order = 1",
	);
	assert.ok(first);
	const receipt = (fields: Record<string, string> = {}) =>
		job(`/lead-outreach/sends/${first.id}/receipt`, {
			status: "sent",
			body_sha256: first.body_sha256,
			sent_item_id: "example-first",
			sent_at: "2025-03-11T14:00:00Z",
			...fields,
		});
	const stored = async () =>
		(
			await db.query<{ sent_message_id: string | null }>(
				"select sent_message_id from lead_outreach_send where id = $1",
				[first.id],
			)
		).rows[0]?.sent_message_id;
	for (const blank of [" <> ", "<first\r\n@example.test>"])
		await expectJson(await receipt({ sent_message_id: blank }), 400);
	await expectJson(await receipt());
	assert.equal(await stored(), null, "an older sender omits the Message-ID");
	const backfill = await expectJson<{ replayed: boolean }>(
		await receipt({ sent_message_id: " <first@example.test> " }),
	);
	assert.equal(backfill.replayed, true);
	assert.equal(await stored(), "first@example.test");
	assert.equal(
		(await expectJson<{ replayed: boolean }>(await receipt())).replayed,
		true,
	);
	assert.equal(
		(
			await expectJson<{ replayed: boolean }>(
				await receipt({ sent_message_id: "first@example.test" }),
			)
		).replayed,
		true,
	);
	assert.deepEqual(
		await expectJson(
			await receipt({ sent_message_id: "other@example.test" }),
			409,
		),
		{ error: "send_message_id_changed" },
	);
	assert.equal(await stored(), "first@example.test");

	const {
		rows: [second],
	} = await db.query<{ id: string; body_sha256: string }>(
		"select id, body_sha256 from lead_outreach_send where step_order = 2",
	);
	assert.ok(second);
	await expectJson(
		await job(`/lead-outreach/sends/${second.id}/receipt`, {
			status: "sent",
			body_sha256: second.body_sha256,
			sent_item_id: "example-second",
			sent_at: "2025-03-25T14:00:00Z",
			sent_message_id: "<second@example.test>",
		}),
	);
	assert.deepEqual(
		(
			await db.query(
				"select step_order, sent_message_id from lead_outreach_send order by step_order",
			)
		).rows,
		[
			{ step_order: 1, sent_message_id: "first@example.test" },
			{ step_order: 2, sent_message_id: "second@example.test" },
		],
	);
});

test("partner holds, profile contracts and paid verifier upgrade share the enrollment", async (t) => {
	const { partner, job, db } = await setup(t);
	const {
		rows: [candidate],
	} = await db.query<{ id: string }>(`
		insert into candidate (source, source_key, source_row, name, qualification)
		values ('nppes-weekly', 'hold', '{"email":"held@example.test"}', 'Example Associate', 'Example') returning id
	`);
	assert.ok(candidate);
	await db.query(`
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('held@example.test', 'mx_ok', 'local-mx', '2026-12-11T10:00:00Z'),
			('bounce@example.test', 'invalid', 'outlook', now())
	`);
	const sources = () =>
		partner("/sources").then((response) => expectJson(response));
	assert.partialDeepStrictEqual(await sources(), {
		verifier: { provider: "local-mx", paid: false },
	});
	await expectJson(await partner("/outreach/control", { allow_mx_only: true }));
	const enroll = (slug?: string) =>
		partner(
			"/campaigns/enroll",
			{ sequence_id: sequence, candidate_ids: [candidate.id] },
			slug,
		);
	const draft = await expectJson<{ batch_id: string; previews: unknown[] }>(
		await enroll(),
	);
	assert.partialDeepStrictEqual(draft.previews[0], {
		email_status: "mx_ok",
		checked_by: "local-mx",
	});
	assert.partialDeepStrictEqual(
		await expectJson(await enroll("example_colleague")),
		{
			excluded: [
				{
					candidate_id: candidate.id,
					reason: "held_by_partner",
					first_name: "Example",
				},
			],
			previews: [],
		},
	);
	assert.partialDeepStrictEqual(
		await expectJson(await partner("/candidates")),
		{
			candidates: [
				{
					id: candidate.id,
					enrolled_by: { first_name: "Example", status: "draft" },
				},
			],
		},
	);
	leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${candidate.id}`)),
	);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner(`/profile/${candidate.id}?contract=lead-profile.v2`),
		),
		{
			schema_version: "lead-profile.v2",
			enrolled_by: { first_name: "Example", status: "draft" },
		},
	);
	const fresh = await expectJson<{ batch_id: string }>(await enroll());
	assert.deepEqual(
		await expectJson(
			await partner("/campaigns/approve-batch", { batch_id: draft.batch_id }),
			409,
		),
		{ error: "batch_superseded" },
	);
	const upgrade = () =>
		job(
			"/lead-radar/email-checks/pending?upgrade=enrolled",
			undefined,
			"lead_radar",
		).then((response) => expectJson(response));
	assert.deepEqual(await upgrade(), { emails: ["held@example.test"] });
	await expectJson(
		await partner("/campaigns/approve-batch", { batch_id: fresh.batch_id }),
	);
	assert.deepEqual(await upgrade(), { emails: ["held@example.test"] });
	await expectJson(
		await job(
			"/lead-radar/email-checks",
			{
				checks: [
					{
						email: "held@example.test",
						provider: "millionverifier",
						status: "invalid",
						checked_at: "2026-12-11T11:00:00Z",
					},
				],
			},
			"lead_radar",
		),
	);
	assert.deepEqual(await upgrade(), { emails: [] });
	assert.partialDeepStrictEqual(await sources(), {
		verifier: { provider: "millionverifier", paid: true },
	});
	assert.deepEqual(
		(
			await db.query(
				`
		select e.status, e.stop_reason, array_agg(s.status order by s.step_order) as sends
		from lead_sequence_enrollment e join lead_outreach_send s on e.id = s.enrollment_id where e.batch_id = $1
		group by e.id
	`,
				[fresh.batch_id],
			)
		).rows,
		[
			{
				status: "stopped_manual",
				stop_reason: "email_invalid",
				sends: ["cancelled", "cancelled"],
			},
		],
	);
	await db.query(
		"update candidate_email_check set status = 'verified' where email = 'held@example.test'",
	);
	const stale = await expectJson<{ batch_id: string }>(await enroll());
	await db.query(`
		begin;
		alter table lead_sequence_enrollment disable trigger stamp_change;
		update lead_sequence_enrollment set changed_at = now() - interval '25 hours' where batch_id = '${stale.batch_id}';
		alter table lead_sequence_enrollment enable trigger stamp_change;
		commit;
	`);
	const colleague = await expectJson<{ previews: unknown[] }>(
		await enroll("example_colleague"),
	);
	assert.equal(colleague.previews.length, 2);
	assert.deepEqual(
		await expectJson(
			await partner("/campaigns/approve-batch", { batch_id: stale.batch_id }),
			409,
		),
		{ error: "batch_superseded" },
	);
});

test("a reply after claim links the existing lead and stays on the sender's Home until follow-up", async (t) => {
	const { db, partner, job, home } = await setup(t);
	const cases = [
		{ name: "claimed", slug: "example_partner", stage: "new", next: "engaged" },
		{
			name: "other-owner",
			slug: "example_colleague",
			stage: "new",
			next: "new",
		},
		{
			name: "worked",
			slug: "example_partner",
			stage: "opportunity",
			next: "opportunity",
		},
		{ name: "held", slug: "example_partner", stage: "new", next: "new" },
		{ name: "converted", slug: "example_partner", stage: "new", next: "new" },
	];
	const parties = new Map<string, string>();
	const prospectNames = cases
		.filter(({ name }) => name !== "worked")
		.map(({ name }) => name);
	const { rows: candidates } = await db.query<{
		id: string;
		source_key: string;
	}>(
		`
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'nppes-weekly', n, jsonb_build_object('email', n || '@example.test'), 'Example ' || n, 'Example'
		from unnest($1::text[]) n returning id, source_key
	`,
		[prospectNames],
	);
	await db.query(
		`
		insert into candidate_email_check (email, status, provider, checked_at)
		select n || '@example.test', 'verified', 'millionverifier', now() from unnest($1::text[]) n
	`,
		[cases.map(({ name }) => name)],
	);
	for (const selection of [
		{ candidate_ids: candidates.map(({ id }) => id) },
		{ party_ids: [lead] },
	]) {
		const { batch_id } = await expectJson<{ batch_id: string }>(
			await partner("/campaigns/enroll", {
				sequence_id: sequence,
				...selection,
			}),
		);
		await expectJson(await partner("/campaigns/approve-batch", { batch_id }));
	}
	await db.query(`
		update lead_outreach_send set scheduled_for = now() - interval '1 minute' where step_order = 1;
		insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity') on conflict do nothing;
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		set engine.job = '';
		set engine.user_id = '${owner}';
	`);
	const dashboard = async (slug?: string) =>
		(
			await expectJson<{
				warm_replies: { party_id: string; open_url: string }[];
			}>(await home(slug))
		).warm_replies;
	for (const { name, slug, stage, next } of cases) {
		const candidate = candidates.find(({ source_key }) => source_key === name);
		const { party_id } = candidate
			? await expectJson<{ party_id: string }>(
					await partner(`/candidates/${candidate.id}/promote`, {}, slug),
				)
			: { party_id: lead };
		parties.set(name, party_id);
		await db.query(
			"update party_role set stage = $2 where party_id = $1 and role = 'lead'",
			[party_id, stage],
		);
		if (name === "held")
			await db.query(
				"insert into do_not_contact (party_id, reason) values ($1, 'Example hold')",
				[party_id],
			);
		if (name === "converted") {
			await db.query(
				"insert into party_role (party_id, role) values ($1, 'client')",
				[party_id],
			);
			await db.query("insert into client (party_id) values ($1)", [party_id]);
		}
		const reply = {
			idempotency_key: crypto.randomUUID(),
			kind: "email",
			happened_at: new Date(Date.now() - 5_000).toISOString(),
			email: {
				message_id: `${name}-reply@example.test`,
				sender: `${name}@example.test`,
				subject: "Re: Example subject",
				body: "Yes, please send the example.",
				recipients: [],
			},
		};
		const capture = () =>
			job("/activities", reply, "mail_capture").then((response) =>
				expectJson<{
					activity_id: string;
					party_id: string;
					outreach_status: string;
				}>(response, 201),
			);
		const received = await capture();
		assert.partialDeepStrictEqual(received, {
			party_id,
			outreach_status: "stopped_reply",
		});
		assert.deepEqual(await capture(), { ...received, replayed: true });
		assert.deepEqual(
			(
				await db.query(
					`
			select e.party_id, e.status, r.stage, r.owner_user_id
			from lead_sequence_enrollment e cross join party_role r
			where e.recipient_email = $1 and r.party_id = $2 and r.role = 'lead'
		`,
					[reply.email.sender, party_id],
				)
			).rows,
			[
				{
					party_id,
					status: "stopped_reply",
					stage: next,
					owner_user_id: slug === "example_partner" ? owner : other,
				},
			],
		);
		const { rows: moves } = await db.query(
			`
			select activity_id, from_stage, to_stage, strength, changed_by_user_id, changed_by_job, changed_for_user_id
			from lead_stage_move where party_id = $1
		`,
			[party_id],
		);
		assert.deepEqual(
			moves,
			stage === next
				? []
				: [
						{
							activity_id: received.activity_id,
							from_stage: stage,
							to_stage: next,
							strength: "strong",
							changed_by_user_id: null,
							changed_by_job: "lead_outreach",
							changed_for_user_id: owner,
						},
					],
		);
		if (name === "claimed") {
			assert.partialDeepStrictEqual(await dashboard(), [
				{ party_id, open_url: `/leads/${party_id}` },
			]);
			await db.query(
				`
				with followup as (insert into activity (kind, happened_at, from_party_id, summary) values ('note', now(), $1, 'Followed up') returning id)
				insert into activity_about (activity_id, party_id) select id, $2 from followup
			`,
				[owner, party_id],
			);
			assert.deepEqual(await dashboard(), []);
		}
	}
	assert.deepEqual(
		(await dashboard()).map(({ party_id }) => party_id).sort(),
		[...parties.entries()]
			.filter(([name]) => name !== "claimed")
			.map(([, id]) => id)
			.sort(),
	);
	assert.deepEqual(await dashboard("example_colleague"), []);
	const card = leadCampaignScorecardSchema.parse(
		await expectJson(await partner("/campaigns/scorecard")),
	);
	assert.partialDeepStrictEqual(
		card.sequences.find(({ slug }) => slug === "example")?.totals,
		{
			replied: cases.length,
			positive: 0,
		},
	);
	assert.deepEqual(
		(
			await db.query(
				"select how_found, how_found_detail from party where id = $1",
				[parties.get("claimed")],
			)
		).rows,
		[{ how_found: "public_records", how_found_detail: null }],
	);
});

async function queuedOutreach(
	t: Parameters<typeof setup>[0],
	candidates: string[],
) {
	const { db, partner, job, home } = await setup(t);
	const { rows } = await db.query<{ id: string }>(
		`
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'nppes-weekly', n, jsonb_build_object('email', n || '@example.test'), 'Example ' || n, 'Example'
		from unnest($1::text[]) n returning id
	`,
		[candidates],
	);
	await db.query(
		`
		insert into candidate_email_check (email, status, provider, checked_at)
		select n || '@example.test', 'verified', 'millionverifier', now() - interval '1 day' from unnest($1::text[]) n
	`,
		[candidates],
	);
	const batch = await expectJson<{ batch_id: string }>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: rows.map(({ id }) => id),
		}),
	);
	await expectJson(
		await partner("/campaigns/approve-batch", { batch_id: batch.batch_id }),
	);
	await db.query(
		"update lead_outreach_send set scheduled_for = now() - interval '1 minute' where step_order = 1",
	);
	const sentAt = new Date(Date.now() - 30_000).toISOString();
	const inbound = (sender: string, subject: string, body: string) =>
		job(
			"/activities",
			{
				idempotency_key: crypto.randomUUID(),
				kind: "email",
				happened_at: new Date().toISOString(),
				email: {
					message_id: `${crypto.randomUUID()}@example.test`,
					sender,
					subject,
					body,
					recipients: [],
				},
			},
			"mail_capture",
		);
	const send = async (email: string) => {
		const {
			rows: [row],
		} = await db.query<{ id: string; body_sha256: string }>(
			"select id, body_sha256 from lead_outreach_send where recipient_email = $1 and step_order = 1",
			[email],
		);
		assert.ok(row);
		const receipt = {
			status: "sent",
			body_sha256: row.body_sha256,
			sent_at: sentAt,
			sent_item_id: `example-${row.id}`,
		};
		return job(`/lead-outreach/sends/${row.id}/receipt`, receipt).then(
			(response) => expectJson(response),
		);
	};
	return { db, partner, home, inbound, send, sentAt };
}

test("vacation mail pauses follow-ups until a genuine response or opt-out", async (t) => {
	const { db, home, inbound, send } = await queuedOutreach(t, [
		"away",
		"office",
		"auto",
	]);
	const warm = async () =>
		(await expectJson<{ warm_replies: { party_id: string }[] }>(await home()))
			.warm_replies;
	for (const [name, subject] of Object.entries({
		away: "Away on vacation",
		office: "Out of office",
		auto: "Automatic reply: Example",
	})) {
		const email = `${name}@example.test`;
		await send(email);
		assert.partialDeepStrictEqual(
			await expectJson(await inbound(email, subject, "Back on Monday."), 201),
			{ outreach_status: "paused", party_id: null },
		);
	}
	assert.deepEqual(await warm(), []);
	assert.deepEqual(
		(
			await db.query(`
		select e.status, c.promoted_party_id, s.status as follow_up
		from lead_sequence_enrollment e join candidate c on c.id = e.candidate_id
		join lead_outreach_send s on s.enrollment_id = e.id and s.step_order = 2
	`)
		).rows,
		Array(3).fill({
			status: "paused",
			promoted_party_id: null,
			follow_up: "cancelled",
		}),
	);

	const reply = await expectJson<{ party_id: string; outreach_status: string }>(
		await inbound(
			"away@example.test",
			"Re: Example",
			"Thanks, let's talk Tuesday\n> To unsubscribe or stop receiving these emails...\n> Please remove me",
		),
		201,
	);
	assert.equal(reply.outreach_status, "stopped_reply");
	assert.ok(reply.party_id);
	assert.deepEqual(
		(await warm()).map((row) => row.party_id),
		[reply.party_id],
	);
	assert.partialDeepStrictEqual(
		await expectJson(
			await inbound(
				"office@example.test",
				"Re: Example",
				"Please remove me from your list",
			),
			201,
		),
		{ outreach_status: "stopped_dnc", party_id: null },
	);
	assert.deepEqual(
		(
			await db.query(
				"select recipient_email from lead_sequence_enrollment where status = 'stopped_dnc'",
			)
		).rows,
		[{ recipient_email: "office@example.test" }],
	);
});

test("a polite refusal holds the address and never engages the prospect", async (t) => {
	const { db, partner, inbound, send } = await queuedOutreach(t, [
		"polite",
		"keen",
	]);
	await send("polite@example.test");
	await send("keen@example.test");
	assert.partialDeepStrictEqual(
		await expectJson(
			await inbound(
				"polite@example.test",
				"Re: Example",
				"No further emails please",
			),
			201,
		),
		{ outreach_status: "stopped_dnc", party_id: null },
	);
	const keen = await expectJson<{ party_id: string; outreach_status: string }>(
		await inbound(
			"keen@example.test",
			"Re: Example",
			"Yes, let's talk next week",
		),
		201,
	);
	assert.equal(keen.outreach_status, "stopped_reply");
	assert.deepEqual(
		(
			await db.query(`
				select c.source_key, r.stage from candidate c
				left join party_role r on r.party_id = c.promoted_party_id and r.role = 'lead'
				order by c.source_key
			`)
		).rows,
		[
			{ source_key: "keen", stage: "engaged" },
			{ source_key: "polite", stage: null },
		],
	);
	const { rows } = await db.query<{ id: string }>(
		"select id from candidate where source_key = 'polite'",
	);
	const retry = await expectJson<{ excluded: { reason: string }[] }>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: rows.map(({ id }) => id),
		}),
	);
	assert.deepEqual(
		retry.excluded.map(({ reason }) => reason),
		["do_not_contact"],
	);
});

test("a newer automatic reply cannot hide an opt-out when a receipt arrives late", async (t) => {
	const { db, send, sentAt } = await queuedOutreach(t, ["optout"]);
	await db.query(`
		begin;
		set local engine.job = 'mail_capture';
		with captured as (
			insert into activity (kind, happened_at) values
				('email', '${sentAt}'::timestamptz - interval '10 seconds'),
				('email', '${sentAt}')
			returning id, happened_at
		), mail as (
			insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'optout@example.test', 'Re: Example',
				case when happened_at < '${sentAt}' then 'Please remove me' else 'I am on vacation' end
			from captured returning activity_id
		)
		insert into email_mailbox (activity_id, user_id) select activity_id, '${owner}' from mail;
		commit;
	`);
	await send("optout@example.test");
	assert.deepEqual(
		(await db.query("select status, party_id from lead_sequence_enrollment"))
			.rows,
		[{ status: "stopped_dnc", party_id: null }],
	);
});

test("a forwarded failure cannot invalidate another enrolled address", async (t) => {
	const { db, inbound } = await queuedOutreach(t, [
		"forwarder",
		"colleague",
		"failed",
	]);
	await expectJson(
		await inbound(
			"forwarder@example.test",
			"Undeliverable: Example",
			"Ask colleague@example.test\nOn Mon, Example wrote:\nFinal-Recipient: rfc822; colleague@example.test",
		),
		201,
	);
	await expectJson(
		await inbound(
			"postmaster@example.test",
			"Delivery status notification",
			"Final-Recipient: rfc822; failed@example.test\nAction: failed\n> Final-Recipient: rfc822; colleague@example.test",
		),
		201,
	);
	assert.deepEqual(
		(
			await db.query(
				"select email from candidate_email_check where status = 'invalid'",
			)
		).rows,
		[{ email: "failed@example.test" }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select recipient_email from lead_outreach_send where status = 'bounced'",
			)
		).rows,
		[{ recipient_email: "failed@example.test" }],
	);
});

test("two Outlook text bounces pause outreach and ignore the quoted broker", async (t) => {
	const { partner, inbound, send } = await queuedOutreach(t, [
		"lead",
		"second",
		"broker",
	]);
	await send("broker@example.test");
	for (const name of ["lead", "second"]) {
		await send(`${name}@example.test`);
		assert.partialDeepStrictEqual(
			await expectJson(
				await inbound(
					"postmaster@outlook.test",
					"Undeliverable: Example",
					`Your message to ${name}@example.test couldn't be delivered.\n> From: broker@example.test`,
				),
				201,
			),
			{ outreach_status: "stopped_bounce" },
		);
		assert.partialDeepStrictEqual(
			await expectJson(await partner("/outreach/control")),
			{
				control:
					name === "lead"
						? { paused: false }
						: { paused: true, pause_reason: "bounce_circuit_breaker" },
			},
		);
	}
});

test("queued replies and bounces stop outreach before receipt and ordinary captured mail is checked after receipt", async (t) => {
	const { db, partner, home, inbound, send, sentAt } = await queuedOutreach(t, [
		"queued-reply",
		"queued-bounce",
		"second-bounce",
		"lookback",
	]);
	const reply = await expectJson<{ party_id: string; outreach_status: string }>(
		await inbound(
			"queued-reply@example.test",
			"Re: Example subject",
			"Yes, send the example.",
		),
		201,
	);
	assert.equal(reply.outreach_status, "stopped_reply");
	assert.ok(reply.party_id);
	assert.partialDeepStrictEqual(await send("queued-reply@example.test"), {
		status: "sent",
		replayed: false,
	});
	for (const name of ["queued-bounce", "second-bounce"]) {
		await expectJson(
			await inbound(
				"mailer-daemon@example.test",
				"Undeliverable: Example subject",
				`Final-Recipient: rfc822; ${name}@example.test\n550 5.1.1`,
			),
			201,
		);
		assert.partialDeepStrictEqual(await send(`${name}@example.test`), {
			status: "bounced",
			replayed: false,
		});
		assert.partialDeepStrictEqual(await send(`${name}@example.test`), {
			status: "bounced",
			replayed: true,
		});
	}
	assert.partialDeepStrictEqual(
		await expectJson(await partner("/outreach/control")),
		{ control: { paused: true, pause_reason: "bounce_circuit_breaker" } },
	);
	const {
		rows: [lookback],
	} = await db.query<{ id: string }>(
		"select id from candidate where source_key = 'lookback'",
	);
	assert.ok(lookback);
	const { party_id: lookbackParty } = await expectJson<{ party_id: string }>(
		await partner(`/candidates/${lookback.id}/promote`, {}),
	);
	const lookbackAt = new Date(Date.parse(sentAt) - 10_000).toISOString();
	await db.query(`
		begin;
		set local engine.job = 'mail_capture';
		with captured as (
			insert into activity (kind, happened_at) values ('email', '${lookbackAt}') returning id
		), mail as (
			insert into email (activity_id, message_id, sender, subject, body)
			select id, 'lookback-message@example.test', 'lookback@example.test', 'Re: Example', E'Yes, send it.\\nOn Mon, Dec 7, 2026, Example wrote:\\nUnsubscribe' from captured returning activity_id
		)
		insert into email_mailbox (activity_id, user_id) select activity_id, '${owner}' from mail;
		commit;
	`);
	assert.partialDeepStrictEqual(await send("lookback@example.test"), {
		status: "sent",
		replayed: false,
	});
	assert.deepEqual(
		(
			await db.query(`
		select e.party_id, r.stage, m.changed_by_job, m.changed_for_user_id
		from lead_sequence_enrollment e
		join party_role r on r.party_id = e.party_id and r.role = 'lead'
		join lead_stage_move m on m.party_id = r.party_id
		join email on email.activity_id = m.activity_id
		where email.message_id = 'lookback-message@example.test'
	`)
		).rows,
		[
			{
				party_id: lookbackParty,
				stage: "engaged",
				changed_by_job: "lead_outreach",
				changed_for_user_id: owner,
			},
		],
	);
	const { warm_replies } = await expectJson<{
		warm_replies: { party_id: string }[];
	}>(await home());
	assert.ok(warm_replies.some(({ party_id }) => party_id === lookbackParty));
	assert.deepEqual(
		(
			await db.query(`
		select e.recipient_email, e.status, array_agg(s.status order by s.step_order) as sends
		from lead_sequence_enrollment e join lead_outreach_send s on e.id = s.enrollment_id
		group by e.id order by e.recipient_email
	`)
		).rows,
		[
			{
				recipient_email: "lookback@example.test",
				status: "stopped_reply",
				sends: ["sent", "cancelled"],
			},
			{
				recipient_email: "queued-bounce@example.test",
				status: "stopped_bounce",
				sends: ["bounced", "cancelled"],
			},
			{
				recipient_email: "queued-reply@example.test",
				status: "stopped_reply",
				sends: ["sent", "cancelled"],
			},
			{
				recipient_email: "second-bounce@example.test",
				status: "stopped_bounce",
				sends: ["bounced", "cancelled"],
			},
		],
	);
});

test("an opt-out holds a prospect's refreshed address for both partners and refuses its claim", async (t) => {
	const { db, partner, job } = await setup(t);
	const candidate = "00000000-0000-4000-8000-000000000106";
	await db.query(`
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('${candidate}', 'nppes-weekly', 'stop', '{"email":"original@example.test"}', 'Example Prospect', 'Example');
		insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email, status, batch_id)
		values ('${sequence}', '${candidate}', '${owner}', 'original@example.test', 'stopped_dnc', gen_random_uuid());
	`);
	const emails = ["alternate@example.test", "original@example.test"];
	const policy = async (slug: string) =>
		expectJson(
			await job("/mail-contact-policy", { emails }, "mail_capture", slug),
		);
	assert.deepEqual(await policy("example_partner"), {
		recipients: [
			{ email: emails[0], blocked: false },
			{ email: emails[1], blocked: true },
		],
	});
	assert.equal((await job("/mail-contact-policy", { emails })).status, 403);
	await db.query(
		`update candidate set source_row = '{"email":"refreshed@example.test"}' where id = '${candidate}'`,
	);
	emails.push("refreshed@example.test");
	assert.deepEqual(await policy("example_colleague"), {
		recipients: emails.map((email) => ({
			email,
			blocked: email !== "alternate@example.test",
		})),
	});
	assert.deepEqual(
		await expectJson(
			await partner(`/candidates/${candidate}/promote`, {}),
			409,
		),
		{ error: "do_not_contact" },
	);
});

test("an opt-out after claim holds the lead's other addresses for both partners", async (t) => {
	const { db, partner, job } = await setup(t);
	const candidate = "00000000-0000-4000-8000-000000000407";
	await db.query(`
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('${candidate}', 'nppes-weekly', 'stop', '{"email":"original@example.test"}', 'Example Prospect', 'Example');
	`);
	const { party_id } = await expectJson<{ party_id: string }>(
		await partner(`/candidates/${candidate}/promote`, {}),
	);
	const emails = ["alternate@example.test", "original@example.test"];
	const policy = async (slug: string) =>
		expectJson(
			await job("/mail-contact-policy", { emails }, "mail_capture", slug),
		);
	await db.query(`
		insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email, status, batch_id)
		values ('${sequence}', '${candidate}', '${owner}', 'original@example.test', 'stopped_dnc', gen_random_uuid());
		update party_email set is_primary = false where party_id = '${party_id}';
		insert into party_email (party_id, address, label, is_primary)
		values ('${party_id}', 'alternate@example.test', 'work', true);
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('alternate@example.test', 'verified', 'millionverifier', now());
	`);
	for (const slug of ["example_partner", "example_colleague"]) {
		assert.deepEqual(await policy(slug), {
			recipients: emails.map((email) => ({ email, blocked: true })),
		});
		const profile = leadProfileSchema.parse(
			await expectJson(await partner(`/profile/${party_id}`, undefined, slug)),
		);
		assert.equal(profile.do_not_contact, true);
		const batch = await expectJson<{
			excluded: { reason: string }[];
			previews: unknown[];
		}>(
			await partner(
				"/campaigns/enroll",
				{
					sequence_id: sequence,
					party_ids: [party_id],
				},
				slug,
			),
		);
		assert.deepEqual(
			batch.excluded.map((row) => row.reason),
			["do_not_contact"],
		);
		assert.equal(batch.previews.length, 0);
	}
});

test("the due read rechecks a late suppression on another address", async (t) => {
	const { db, job } = await setup(t);
	await db.query(`
		insert into party_email (party_id, address, label) values ('${lead}', 'alias@example.test','personal');
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('worked@example.test', 'verified', 'millionverifier', now());
		with enrolled as (
			insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, status, batch_id, approved_by_user_id,approved_at)
			values ('${sequence}', '${lead}', '${owner}', 'worked@example.test','active', gen_random_uuid(), '${owner}', now()) returning id
		)
		insert into lead_outreach_send (enrollment_id, step_order,owner_user_id,recipient_email,subject,body,scheduled_for,body_sha256)
		select id,1,'${owner}', 'worked@example.test','Example','Example', '2025-03-10T13:00:00Z', repeat('a',64) from enrolled;
	`);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T13:01:00Z"),
	});
	const due = async () =>
		leadOutreachDueSchema.parse(
			await expectJson(await job("/lead-outreach/due?owner=example_partner")),
		);
	assert.equal((await due()).sends.length, 1);
	await db.query(`
		update party_email set address = 'updated@example.test' where address = 'worked@example.test';
		insert into candidate (source, source_key, source_row, name, qualification,status,reason)
		values ('nppes-weekly', 'held', '{"row":{"email_address":" Alias@Example.Test "}}', 'Example Hold', 'Example','suppressed','do_not_contact');
	`);
	assert.equal((await due()).sends.length, 0);
});

test("marking an existing-party match do not contact persists across partner requests", async (t) => {
	const { db, partner, job } = await setup(t);
	const candidate = "00000000-0000-4000-8000-000000000107";
	await db.query(`
		insert into party_email (party_id, address, label) values ('${lead}', 'other@example.test', 'personal');
		insert into candidate (id, source, source_key, source_row, name, qualification, status, reason)
		values ('${candidate}', 'nppes-weekly', 'match', '{"email":"worked@example.test"}', 'Example Match', 'Example', 'suppressed', 'existing_party');
	`);
	const profile = async (id: string) =>
		leadProfileSchema.parse(
			await expectJson(
				await partner(`/profile/${id}`, undefined, "example_colleague"),
			),
		);
	assert.equal((await profile(candidate)).do_not_contact, false);
	await expectJson(
		await partner(`/profile/${candidate}/dnc`, { reason: "Example opt-out" }),
	);
	assert.equal((await profile(candidate)).do_not_contact, true);
	assert.equal((await profile(lead)).do_not_contact, true);
	const emails = ["other@example.test", "worked@example.test"];
	assert.deepEqual(
		await expectJson(
			await job(
				"/mail-contact-policy",
				{ emails },
				"mail_capture",
				"example_colleague",
			),
		),
		{
			recipients: emails.map((email) => ({ email, blocked: true })),
		},
	);
});

test("every prospecting step rechecks identity, holds, clients and recent contact", async (t) => {
	const { db, partner, job } = await setup(t);
	const late = (n: number) => `00000000-0000-4000-8000-00000000030${n}`;
	await db.query(`
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		with people (name, kind, phone, email) as (values
			('Example Held Client', 'company', '+18505550100', null),
			('Example Client', 'company', null, 'client@example.test'),
			('Example Line One', 'person', '+18505550111', null),
			('Example Line Two', 'person', '+18505550111', null),
			('Example Held Company', 'company', null, null),
			('Example Staff', 'person', null, 'staff@example.test')
		), added as (
			insert into party (name, kind, how_found) select name, kind, 'public_records' from people returning id, name
		), phones as (
			insert into party_phone (party_id, number, label)
			select a.id, p.phone, 'work' from added a join people p using (name) where p.phone is not null
		), emails as (
			insert into party_email (party_id, address, label)
			select a.id, p.email, 'work' from added a join people p using (name) where p.email is not null
		)
		select 1;
		insert into party_role (party_id, role) select id, 'client' from party where name in ('Example Held Client', 'Example Client');
		insert into client (party_id) select id from party where name in ('Example Held Client', 'Example Client');
		insert into do_not_contact (party_id, reason)
		select id, 'Example opt-out' from party where name in ('Example Held Client', 'Example Held Company');
		insert into party_company (person_id, company_id)
		select s.id, c.id from party s, party c where s.name = 'Example Staff' and c.name = 'Example Held Company';
		insert into candidate (id, source, source_key, source_row, name, qualification) values
			('${late(1)}', 'nppes-weekly', 'late-dnc', '{"email":"dnc@example.test","play_category":"associate"}', 'Example Late Hold', 'Example'),
			('${late(2)}', 'nppes-weekly', 'late-shared', '{"contact_phone":"850.555.0111","play_category":"associate"}', 'Example Late Line', 'Example'),
			('${late(3)}', 'nppes-weekly', 'late-client', '{"email":"client@example.test","play_category":"associate"}', 'Example Late Client', 'Example'),
			('${late(4)}', 'nppes-weekly', 'to-enrich', '{"phone":"850-555-0199","play_category":"associate"}', 'Example Enriched', 'Example'),
			('${late(6)}', 'nppes-weekly', 'late-phone', '{"phone":"8505550100","play_category":"associate"}', 'Example Late Phone', 'Example');
		insert into candidate_email_check (email, status, provider, checked_at)
		select n || '@example.test', 'verified', 'millionverifier', now()
		from unnest(array['fresh', 'client', 'dnc', 'worked', 'converted']) n;
	`);
	const item = (source_key: string, source_row: Record<string, string>) => ({
		source_key,
		source_row: { ...source_row, play_category: "associate" },
		name: `Example ${source_key}`,
		qualification: "Example provider",
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [],
	});
	await expectJson(
		await job(
			"/lead-radar/ingest",
			{
				schema_version: "lead-radar-ingest.v1",
				run_key: "00000000-0000-4000-8000-000000003056",
				source_id: "nppes-weekly",
				started_at: "2026-12-11T10:00:00Z",
				finished_at: "2026-12-11T10:10:00Z",
				items: [
					item("phone-held", { tenant_phone: "(850) 555-0100" }),
					item("phone-shared", { phone: "850-555-0111" }),
					item("email-and-line", {
						email: "client@example.test",
						phone: "850-555-0111",
					}),
					item("staff", { email: "staff@example.test" }),
					item("fresh", { email: "fresh@example.test" }),
				],
			},
			"lead_radar",
		),
	);
	await expectJson(
		await job(
			"/lead-radar/enrich",
			{
				schema_version: "lead-radar-enrich.v1",
				items: [
					{
						candidate_id: late(4),
						email: "client@example.test",
						website_url: "https://practice.example.test",
						found_on_url: null,
						check: {
							email: "client@example.test",
							status: "verified",
							provider: "millionverifier",
							checked_at: "2026-12-11T10:15:00Z",
						},
					},
				],
			},
			"lead_radar",
		),
	);
	assert.deepEqual(
		(
			await db.query(
				"select source_key, status, reason from candidate where source = 'nppes-weekly' order by source_key",
			)
		).rows,
		[
			{
				source_key: "email-and-line",
				status: "suppressed",
				reason: "existing_party",
			},
			{ source_key: "fresh", status: "unreviewed", reason: null },
			{ source_key: "late-client", status: "unreviewed", reason: null },
			{ source_key: "late-dnc", status: "unreviewed", reason: null },
			{ source_key: "late-phone", status: "unreviewed", reason: null },
			{ source_key: "late-shared", status: "unreviewed", reason: null },
			{
				source_key: "phone-held",
				status: "suppressed",
				reason: "do_not_contact",
			},
			{
				source_key: "phone-shared",
				status: "suppressed",
				reason: "shared_phone",
			},
			{ source_key: "staff", status: "suppressed", reason: "do_not_contact" },
			{
				source_key: "to-enrich",
				status: "suppressed",
				reason: "existing_party",
			},
		],
	);

	const tiles = leadHubCategoriesSchema.parse(
		await expectJson(await partner("/categories")),
	);
	assert.partialDeepStrictEqual(
		tiles.categories.find(({ play_category }) => play_category === "associate"),
		{ total: 1, email_ready: 1 },
	);
	const listed = await expectJson<{ candidates: { name: string }[] }>(
		await partner("/candidates/search", { play: "associate" }),
	);
	assert.deepEqual(
		listed.candidates.map(({ name }) => name),
		["Example fresh"],
	);
	const profile = async (id: string) =>
		leadProfileSchema.parse(await expectJson(await partner(`/profile/${id}`)));
	assert.equal((await profile(late(1))).do_not_contact, true);
	assert.equal((await profile(late(6))).do_not_contact, true);
	assert.equal((await profile(late(2))).do_not_contact, false);
	const { rows: held } = await db.query<{ id: string }>(
		"select id from candidate where source_key = 'phone-held'",
	);
	assert.equal((await profile(held[0]?.id ?? "")).do_not_contact, true);

	for (const [id, error] of [
		[late(2), "shared_phone"],
		[late(3), "existing_party"],
	])
		assert.deepEqual(
			await expectJson(await partner(`/candidates/${id}/promote`, {}), 409),
			{ error },
		);
	assert.equal(
		(await db.query("select from candidate where status = 'promoted'"))
			.rowCount,
		0,
	);

	const enroll = (selection: object) =>
		partner("/campaigns/enroll", { sequence_id: sequence, ...selection }).then(
			(response) =>
				expectJson<{
					batch_id: string;
					excluded: { candidate_id: string; reason: string }[];
					previews: { recipient_email: string }[];
				}>(response),
		);
	const fresh = (
		await db.query<{ id: string }>(
			"select id from candidate where source_key = 'fresh'",
		)
	).rows[0]?.id;
	const prospects = await enroll({
		candidate_ids: [late(1), late(3), fresh],
	});
	assert.deepEqual(
		prospects.excluded.map(({ candidate_id, reason }) => [
			candidate_id,
			reason,
		]),
		[
			[late(1), "do_not_contact"],
			[late(3), "existing_party"],
		],
	);
	await db.query(`
		insert into party (id, name, kind, how_found) values ('${late(5)}', 'Example Converted', 'person', 'public_records');
		insert into party_role (party_id, role, stage, owner_user_id) values ('${late(5)}', 'lead', 'new', '${owner}');
		insert into party_email (party_id, address, label, is_primary) values ('${late(5)}', 'converted@example.test', 'work', true);
		with call as (insert into activity (kind, happened_at, from_party_id, summary)
			values ('call', now() - interval '2 days', '${owner}', 'Example call') returning id)
		insert into activity_about (activity_id, party_id) select id, '${lead}' from call;
	`);
	const worked = await enroll({ party_ids: [lead, late(5)] });
	assert.deepEqual(
		worked.excluded.map(({ candidate_id, reason }) => [candidate_id, reason]),
		[[lead, "recently_contacted"]],
	);

	await db.query(`
		insert into party_email (party_id, address, label)
		select id, 'fresh@example.test', 'personal' from party where name = 'Example Client';
		insert into party_role (party_id, role) values ('${late(5)}', 'client');
		insert into client (party_id) values ('${late(5)}');
	`);
	for (const { batch_id } of [prospects, worked]) {
		const released = await expectJson<{
			approved: number;
			excluded: { reason: string }[];
		}>(await partner("/campaigns/approve-batch", { batch_id }));
		assert.equal(released.approved, 0);
		assert.deepEqual(
			released.excluded.map(({ reason }) => reason),
			[batch_id === prospects.batch_id ? "existing_party" : "existing_client"],
		);
	}
	assert.equal((await db.query("select from lead_outreach_send")).rowCount, 0);
});

test("an active represented deal stops the sequence while a service or parked deal does not", async (t) => {
	const { db, due, partner } = await approvedCampaign(t);
	await db.query(`
		insert into stage (role, slug, label) values ('lead', 'archived', 'Archived');
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into deal (name, owner_user_id) values ('Example Representation', '${owner}');
		insert into deal_party (deal_id, party_id, role)
		select id, '${lead}', 'vendor' from deal where name = 'Example Representation';
		update lead_outreach_send set scheduled_for = '2025-03-10T13:00:00Z' where step_order = 1;
	`);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T13:01:00Z"),
	});
	assert.equal((await due()).length, 1);
	await db.query(`
		begin; set local engine.user_id = '${owner}'; set local engine.job = '';
		update deal set parking_reason = 'other' where name = 'Example Representation';
		insert into party_role (party_id, role) values ('${lead}', 'client');
		insert into deal_party (deal_id, party_id, role)
		select id, '${lead}', 'client' from deal where name = 'Example Representation';
		commit;
	`);
	assert.equal((await due()).length, 1);
	await db.query(`
		begin; set local engine.user_id = '${owner}'; set local engine.job = '';
		update deal set parking_reason = null where name = 'Example Representation';
		commit;
	`);
	assert.deepEqual(await due(), []);
	const enroll = () =>
		partner("/campaigns/enroll", { sequence_id: sequence, party_ids: [lead] });
	await db.query(
		"update lead_sequence_enrollment set status = 'stopped_manual', stop_reason = 'Example', stopped_at = now()",
	);
	assert.partialDeepStrictEqual(await expectJson(await enroll()), {
		excluded: [{ candidate_id: lead, reason: "existing_client" }],
	});
	await db.query(`
		begin; set local engine.user_id = '${owner}'; set local engine.job = '';
		update deal set parking_reason = 'other' where name = 'Example Representation';
		commit;
	`);
	assert.partialDeepStrictEqual(await expectJson(await enroll()), {
		excluded: [{ candidate_id: lead, reason: "archived_lead" }],
	});
});

test("a closed-won deal contact is excluded from prospecting", async (t) => {
	const { db, due, job, partner } = await approvedCampaign(t);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-04T15:00:00Z"),
	});
	assert.equal((await due()).length, 1);
	await db.query(`
		begin; set local engine.job = 'old_system'; set local engine.user_id = '${owner}';
		insert into job (slug, label) values ('cadence', 'Example cadence') on conflict do nothing;
		insert into role (slug, label) values ('client_contact', 'Client contact') on conflict do nothing;
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal (name, owner_user_id) values ('Example Closed Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role)
		select id, '${lead}', 'client_contact' from deal where name = 'Example Closed Deal';
		insert into deal_phase_change (deal_id, phase, happened_at)
		select id, 'closed', '2025-03-04T14:00:00Z' from deal where name = 'Example Closed Deal';
		commit;
	`);
	const sends = await due();
	const { items } = await expectJson<{ items: { id: string }[] }>(
		await job("/cadence?collection=leads", undefined, "cadence"),
	);
	await db.query(
		"update lead_sequence_enrollment set status = 'stopped_manual', stop_reason = 'Example', stopped_at = now()",
	);
	const { excluded } = await expectJson<{
		excluded: { candidate_id: string; reason: string }[];
	}>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			party_ids: [lead],
		}),
	);
	assert.deepEqual(
		{ due: sends.length, cadence: items.map(({ id }) => id), excluded },
		{
			due: 0,
			cadence: [],
			excluded: [{ candidate_id: lead, reason: "existing_client" }],
		},
	);
});

test("the due read rechecks an approved prospect's identity and recent partner contact", async (t) => {
	const { db, job } = await setup(t);
	const candidate = "00000000-0000-4000-8000-000000000401";
	const claimed = "00000000-0000-4000-8000-000000000402";
	await db.query(`
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('${candidate}', 'nppes-weekly', 'approved', '{"email":"approved@example.test"}', 'Example Approved', 'Example');
		insert into party (id, name, kind, how_found) values ('${claimed}', 'Example Claimed', 'person', 'public_records');
		insert into party_role (party_id, role, stage, owner_user_id) values ('${claimed}', 'lead', 'new', '${owner}');
		insert into party_email (party_id, address, label, is_primary) values ('${claimed}', 'claimed@example.test', 'work', true);
		insert into candidate_email_check (email, status, provider, checked_at)
		select n || '@example.test', 'verified', 'millionverifier', now() from unnest(array['approved', 'worked', 'claimed']) n;
		with enrolled as (
			insert into lead_sequence_enrollment (sequence_id, candidate_id, party_id, owner_user_id, recipient_email, status, batch_id, approved_by_user_id, approved_at)
			values ('${sequence}', '${candidate}', null, '${owner}', 'approved@example.test', 'active', gen_random_uuid(), '${owner}', now()),
				('${sequence}', null, '${lead}', '${owner}', 'worked@example.test', 'active', gen_random_uuid(), '${owner}', now()),
				('${sequence}', null, '${claimed}', '${owner}', 'claimed@example.test', 'active', gen_random_uuid(), '${owner}', now())
			returning id, recipient_email
		)
		insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body, scheduled_for, body_sha256)
		select id, 1, '${owner}', recipient_email, 'Example', 'Example', '2025-03-10T13:00:00Z', repeat('a', 64) from enrolled;
	`);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T13:01:00Z"),
	});
	const due = async () =>
		leadOutreachDueSchema
			.parse(
				await expectJson(await job("/lead-outreach/due?owner=example_partner")),
			)
			.sends.map(({ recipient_email }) => recipient_email)
			.sort();
	assert.deepEqual(await due(), [
		"approved@example.test",
		"claimed@example.test",
		"worked@example.test",
	]);
	await db.query(`
		with client as (insert into party (name, kind, how_found) values ('Example Client', 'company', 'public_records') returning id),
			role as (insert into party_role (party_id, role) select id, 'client' from client),
			email as (insert into party_email (party_id, address, label) select id, 'approved@example.test', 'work' from client)
		insert into client (party_id) select id from client;
		with call as (insert into activity (kind, happened_at, from_party_id, summary)
			values ('call', now() - interval '2 days', '${owner}', 'Example call') returning id)
		insert into activity_about (activity_id, party_id) select id, '${lead}' from call;
	`);
	assert.deepEqual(await due(), ["claimed@example.test"]);
});

test("a worked or claimed lead's address that a client shares gets no prospect outreach", async (t) => {
	const { db, partner, job } = await setup(t);
	const claims = [
		"00000000-0000-4000-8000-000000000407",
		"00000000-0000-4000-8000-000000000408",
	];
	await db.query(`
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into candidate (id, source, source_key, source_row, name, qualification) values
			('${claims[0]}', 'nppes-weekly', 'shared-claim', '{"email":"shared-claim@example.test"}', 'Example Shared Claim', 'Example'),
			('${claims[1]}', 'nppes-weekly', 'own-claim', '{"email":"own-claim@example.test"}', 'Example Own Claim', 'Example');
		insert into candidate_email_check (email, status, provider, checked_at)
		select n || '@example.test', 'verified', 'millionverifier', now() from unnest(array['shared-claim', 'own-claim', 'worked']) n;
		with enrolled as (
			insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, status, batch_id, approved_by_user_id, approved_at)
			values ('${sequence}', '${lead}', '${owner}', 'worked@example.test', 'active', gen_random_uuid(), '${owner}', now()) returning id
		)
		insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body, scheduled_for, body_sha256)
		select id, 1, '${owner}', 'worked@example.test', 'Example', 'Example', '2025-03-10T13:00:00Z', repeat('a', 64) from enrolled;
	`);
	for (const id of claims)
		await expectJson(await partner(`/candidates/${id}/promote`, {}));
	const batch = await expectJson<{ batch_id: string; excluded: unknown[] }>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: claims,
		}),
	);
	assert.deepEqual(batch.excluded, []);
	await db.query(`
		with client as (insert into party (name, kind, how_found) values ('Example Client', 'company', 'public_records') returning id),
			role as (insert into party_role (party_id, role) select id, 'client' from client),
			email as (insert into party_email (party_id, address, label)
				select id, address, 'work' from client, unnest(array['worked@example.test', 'shared-claim@example.test']) address)
		insert into client (party_id) select id from client;
	`);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner("/campaigns/approve-batch", { batch_id: batch.batch_id }),
		),
		{ approved: 1, excluded: [{ reason: "existing_client" }] },
	);
	assert.deepEqual(
		(
			await expectJson<{ excluded: { reason: string }[] }>(
				await partner("/campaigns/enroll", {
					sequence_id: sequence,
					candidate_ids: [claims[0]],
				}),
			)
		).excluded.map(({ reason }) => reason),
		["existing_client"],
	);
	await db.query(
		"update lead_outreach_send set scheduled_for = '2025-03-10T13:00:00Z' where step_order = 1",
	);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T13:01:00Z"),
	});
	assert.deepEqual(
		leadOutreachDueSchema
			.parse(
				await expectJson(await job("/lead-outreach/due?owner=example_partner")),
			)
			.sends.map(({ recipient_email }) => recipient_email),
		["own-claim@example.test"],
	);
});

test("a reply from a prospect whose email now names another party is kept and stops outreach", async (t) => {
	const { db, inbound, send } = await queuedOutreach(t, ["late"]);
	await send("late@example.test");
	await db.query(`
		with owner as (insert into party (name, kind) values ('Example Late Owner', 'person') returning id)
		insert into party_email (party_id, address, label) select id, 'late@example.test', 'work' from owner;
	`);
	const reply = await expectJson<{ outreach_status: string }>(
		await inbound(
			"late@example.test",
			"Re: Example subject",
			"Yes, send the example.",
		),
		201,
	);
	assert.equal(reply.outreach_status, "stopped_reply");
	assert.deepEqual(
		(
			await db.query(`
		select e.status, e.party_id, c.status as candidate,
			(select count(*)::int from email where sender = 'late@example.test') as replies,
			(select count(*)::int from party_email where address = 'late@example.test') as owners
		from lead_sequence_enrollment e join candidate c on c.id = e.candidate_id
	`)
		).rows,
		[
			{
				status: "stopped_reply",
				party_id: null,
				candidate: "unreviewed",
				replies: 1,
				owners: 1,
			},
		],
	);
});

test("a prospect's recipient is the one address every step checks", async (t) => {
	const { db, partner, job } = await setup(t);
	const {
		rows: [mixed],
	} = await db.query<{ id: string }>(`
		insert into candidate (source, source_key, source_row, name, qualification)
		values ('nppes-weekly', 'mixed', '{"email_address":"fresh@example.test","pool":{"email":"worked@example.test"}}', 'Example Mixed', 'Example')
		returning id;
	`);
	await db.query(`insert into candidate_email_check (email, status, provider, checked_at)
		select n || '@example.test', 'verified', 'millionverifier', now() from unnest(array['fresh', 'worked']) n`);
	const batch = await expectJson<{
		batch_id: string;
		excluded: unknown[];
		previews: { recipient_email: string }[];
	}>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: [mixed?.id],
		}),
	);
	assert.deepEqual(batch.excluded, []);
	assert.deepEqual(
		[...new Set(batch.previews.map(({ recipient_email }) => recipient_email))],
		["fresh@example.test"],
	);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner("/campaigns/approve-batch", { batch_id: batch.batch_id }),
		),
		{ approved: 1 },
	);
	await db.query(
		"update lead_outreach_send set scheduled_for = '2025-03-10T13:00:00Z' where step_order = 1",
	);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T13:01:00Z"),
	});
	assert.deepEqual(
		leadOutreachDueSchema
			.parse(
				await expectJson(await job("/lead-outreach/due?owner=example_partner")),
			)
			.sends.map(({ recipient_email }) => recipient_email),
		["fresh@example.test"],
	);
});

test("claim refuses a prospect whose address another prospect opted out of", async (t) => {
	const { db, partner } = await setup(t);
	const candidate = "00000000-0000-4000-8000-000000000403";
	await db.query(`
		insert into candidate (id, source, source_key, source_row, name, qualification, status, reason) values
			(gen_random_uuid(), 'nppes-weekly', 'stopped', '{"email":"shared-stop@example.test"}', 'Example Stopped', 'Example', 'suppressed', 'do_not_contact'),
			('${candidate}', 'nppes-weekly', 'same-inbox', '{"email":"Shared-Stop@example.test"}', 'Example Same Inbox', 'Example', 'unreviewed', null);
	`);
	assert.equal(
		leadProfileSchema.parse(
			await expectJson(await partner(`/profile/${candidate}`)),
		).do_not_contact,
		true,
	);
	assert.deepEqual(
		await expectJson(
			await partner(`/candidates/${candidate}/promote`, {}),
			409,
		),
		{ error: "do_not_contact" },
	);
	assert.deepEqual(
		(
			await db.query(
				"select status, promoted_party_id from candidate where id = $1",
				[candidate],
			)
		).rows,
		[{ status: "unreviewed", promoted_party_id: null }],
	);
});

test("a warm reply stays visible without a draft after its address is held", async (t) => {
	const { db, home, job } = await setup(t);
	await db.query(`
		insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, status, batch_id,
			approved_by_user_id, approved_at, stopped_at, stop_reason)
		values ('${sequence}', '${lead}', '${owner}', 'worked@example.test', 'stopped_reply', gen_random_uuid(),
			'${owner}', now() - interval '2 days', now() - interval '1 hour', 'stopped_reply');
	`);
	const warm = async () =>
		(
			await expectJson<{
				warm_replies: {
					party_id: string;
					contact: { name: string; email: string | null } | null;
				}[];
			}>(await home())
		).warm_replies.map(({ party_id, contact }) => [
			party_id,
			contact?.name,
			contact?.email,
		]);
	assert.deepEqual(await warm(), [
		[lead, "Example Worked", "worked@example.test"],
	]);
	await db.query(
		`insert into party_email (party_id, address, label) values ('${dnc}', 'worked@example.test', 'personal')`,
	);
	assert.deepEqual(
		await expectJson(
			await job(
				"/mail-contact-policy",
				{ emails: ["worked@example.test"] },
				"mail_capture",
			),
		),
		{ recipients: [{ email: "worked@example.test", blocked: true }] },
	);
	assert.deepEqual(await warm(), [[lead, undefined, undefined]]);
});

test("a shared office phone sends a fresh email to review without refusing it", async (t) => {
	const { db, job } = await setup(t);
	await db.query(`
		with people as (
			insert into party (name, kind) values ('Example Line Held', 'person'), ('Example Line Open', 'person') returning id, name
		), phones as (
			insert into party_phone (party_id, number, label) select id, '+18505550122', 'work' from people
		)
		insert into do_not_contact (party_id, reason) select id, 'Example opt-out' from people where name = 'Example Line Held';
	`);
	const item = (source_key: string, source_row: Record<string, string>) => ({
		source_key,
		source_row: { ...source_row, play_category: "associate" },
		name: `Example ${source_key}`,
		qualification: "Example provider",
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [],
	});
	await expectJson(
		await job(
			"/lead-radar/ingest",
			{
				schema_version: "lead-radar-ingest.v1",
				run_key: "00000000-0000-4000-8000-000000004056",
				source_id: "nppes-weekly",
				started_at: "2026-12-11T10:00:00Z",
				finished_at: "2026-12-11T10:10:00Z",
				items: [
					item("line-fresh", {
						email: "line-fresh@example.test",
						phone: "850-555-0122",
					}),
					item("line-dnc", {
						email: "dnc@example.test",
						phone: "850-555-0122",
					}),
				],
			},
			"lead_radar",
		),
	);
	assert.deepEqual(
		(
			await db.query(
				"select source_key, status, reason from candidate where source = 'nppes-weekly' order by source_key",
			)
		).rows,
		[
			{
				source_key: "line-dnc",
				status: "suppressed",
				reason: "do_not_contact",
			},
			{
				source_key: "line-fresh",
				status: "suppressed",
				reason: "shared_phone",
			},
		],
	);
	assert.deepEqual(
		await expectJson(
			await job(
				"/mail-contact-policy",
				{ emails: ["line-fresh@example.test"] },
				"mail_capture",
			),
		),
		{ recipients: [{ email: "line-fresh@example.test", blocked: false }] },
	);
});

test("a phone on a recorded opt-out stays held even when it was never saved to the party", async (t) => {
	const { db, partner } = await setup(t);
	const candidate = "00000000-0000-4000-8000-000000000412";
	await db.query(`
		with account as (
			insert into social_account (platform, owner_party_id, handle)
			values ('facebook', '${owner}', 'example-account') returning id
		), idea as (
			insert into idea (angle, hook, pillar, is_exploration)
			values ('Example angle', 'Example hook', 'Example pillar', true) returning id
		), published as (
			insert into post (social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id, idea_id)
			select account.id, 'facebook', 'text', now(), 'published', now(), 'example-412', idea.id
			from account, idea returning id
		), tracked as (
			insert into tracked_link (code, post_id, destination, offer)
			select 'exm0412', id, 'https://example.test/inquire/exm0412', 'lease_timeline_audit' from published
			returning code, post_id, offer
		), inquiry as (
			insert into marketing_inquiry (id, link_code, post_id, offer, name, phone, outcome, party_id)
			select gen_random_uuid(), code, post_id, offer, 'Example Worked', '+18505550154', 'known_contact', '${lead}'
			from tracked returning id
		)
		insert into marketing_inquiry_response (inquiry_id, revision, responder_id, action)
		select id, revision, '${owner}', action from inquiry, (values (1, 'claim'), (2, 'opt_out')) r(revision, action);
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('${candidate}', 'nppes-weekly', 'example-refused-phone',
			'{"phone":"850-555-0154","email":"fresh-412@example.test"}', 'Example Prospect', 'Example');
	`);
	const profile = leadProfileSchema.parse(
		await expectJson(await partner(`/profile/${candidate}`)),
	);
	assert.equal(profile.do_not_contact, true);
	assert.deepEqual(
		await expectJson(
			await partner(`/candidates/${candidate}/promote`, {}),
			409,
		),
		{
			error: "do_not_contact",
		},
	);
});

test("a prospect whose phone two people later share shows why it needs review", async (t) => {
	const { db, partner } = await setup(t);
	const candidate = "00000000-0000-4000-8000-000000000404";
	await db.query(`
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('${candidate}', 'nppes-weekly', 'late-line', '{"phone":"850.555.0133","play_category":"associate"}', 'Example Late Line', 'Example');
	`);
	const profile = async () =>
		leadProfileSchema.parse(
			await expectJson(await partner(`/profile/${candidate}`)),
		);
	assert.deepEqual((await profile()).provenance.signals, []);
	await db.query(`
		with people as (insert into party (name, kind) values ('Example Line One', 'person'), ('Example Line Two', 'person') returning id)
		insert into party_phone (party_id, number, label) select id, '+18505550133', 'work' from people;
	`);
	const reviewed = await profile();
	assert.equal(reviewed.do_not_contact, false);
	assert.partialDeepStrictEqual(reviewed.provenance.signals, [
		{ signal_kind: "needs_review", payload: { reason: "shared_phone" } },
	]);
	assert.deepEqual(
		await expectJson(
			await partner(`/candidates/${candidate}/promote`, {}),
			409,
		),
		{ error: "shared_phone" },
	);
});

test("an exact NPI hold outranks a switchboard many people share", async (t) => {
	const { db, job } = await setup(t);
	await db.query(`
		with held as (
			insert into party (name, kind, npi) values ('Example NPI Held', 'person', '1234567893') returning id
		)
		insert into do_not_contact (party_id, reason) select id, 'Example opt-out' from held;
		with people as (
			insert into party (name, kind) select 'Example Switchboard ' || n, 'person' from generate_series(1, 101) n returning id
		)
		insert into party_phone (party_id, number, label) select id, '+18505550144', 'work' from people;
	`);
	await expectJson(
		await job(
			"/lead-radar/ingest",
			{
				schema_version: "lead-radar-ingest.v1",
				run_key: "00000000-0000-4000-8000-000000004057",
				source_id: "nppes-weekly",
				started_at: "2026-12-11T10:00:00Z",
				finished_at: "2026-12-11T10:10:00Z",
				items: [
					{
						source_key: "switchboard-npi",
						source_row: {
							email: "switchboard@example.test",
							phone: "850-555-0144",
							npi: "1234567893",
							play_category: "associate",
						},
						name: "Example Switchboard NPI",
						qualification: "Example provider",
						estimated_lease_on: null,
						lease_estimate_source: null,
						signals: [],
					},
				],
			},
			"lead_radar",
		),
	);
	assert.deepEqual(
		(
			await db.query(
				"select status, reason from candidate where source_key = 'switchboard-npi'",
			)
		).rows,
		[{ status: "suppressed", reason: "do_not_contact" }],
	);
});

test("claiming a prospect set aside at ingest names why", async (t) => {
	const { db, partner, job } = await setup(t);
	await db.query(`
		with people as (insert into party (name, kind) values ('Example Line One', 'person'), ('Example Line Two', 'person') returning id)
		insert into party_phone (party_id, number, label) select id, '+18505550155', 'work' from people;
	`);
	const item = (source_key: string, source_row: Record<string, string>) => ({
		source_key,
		source_row: { ...source_row, play_category: "associate" },
		name: `Example ${source_key}`,
		qualification: "Example provider",
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [],
	});
	await expectJson(
		await job(
			"/lead-radar/ingest",
			{
				schema_version: "lead-radar-ingest.v1",
				run_key: "00000000-0000-4000-8000-000000004058",
				source_id: "nppes-weekly",
				started_at: "2026-12-11T10:00:00Z",
				finished_at: "2026-12-11T10:10:00Z",
				items: [
					item("aside-line", { phone: "850-555-0155" }),
					item("aside-party", { email: "worked@example.test" }),
					item("aside-hold", { email: "dnc@example.test" }),
				],
			},
			"lead_radar",
		),
	);
	const { rows } = await db.query<{ id: string; reason: string }>(
		"select id, reason from candidate where status = 'suppressed' order by source_key",
	);
	assert.deepEqual(
		rows.map(({ reason }) => reason),
		["do_not_contact", "shared_phone", "existing_party"],
	);
	for (const { id, reason } of rows)
		assert.deepEqual(
			await expectJson(await partner(`/candidates/${id}/promote`, {}), 409),
			{ error: reason },
		);
});

// Returns once `count` sessions in this database wait on a lock, or false if a claim finished first.
async function lockWaiters(
	db: Awaited<ReturnType<typeof setup>>["db"],
	count: number,
	claims: Promise<unknown>[],
) {
	let settled = false;
	for (const pending of claims)
		void pending.finally(() => {
			settled = true;
		});
	while (!settled) {
		// Activity rows are otherwise cached for the rest of the open transaction.
		await db.query("select pg_stat_clear_snapshot()");
		const { rows } = await db.query<{ waiting: number }>(
			`select count(*)::int as waiting from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock'`,
		);
		if ((rows[0]?.waiting ?? 0) >= count) return true;
	}
	return false;
}

test("overlapping claims of two prospects with one new email create one party", async (t) => {
	const { db, partner } = await setup(t);
	const twins = [
		"00000000-0000-4000-8000-000000000405",
		"00000000-0000-4000-8000-000000000406",
	];
	await db.query(`
		insert into candidate (id, source, source_key, source_row, name, qualification)
		select id, 'nppes-weekly', id::text, '{"email":"twin@example.test"}', 'Example Twin', 'Example'
		from unnest(array['${twins.join("','")}']::uuid[]) id;
	`);
	await db.query("begin");
	let claims: Promise<Response>[] = [];
	try {
		await db.query("lock table party in share mode");
		claims = twins.map((id) => partner(`/candidates/${id}/promote`, {}));
		assert.ok(await lockWaiters(db, 2, claims), "Both claims did not wait");
	} finally {
		await db.query("rollback");
	}
	assert.deepEqual(
		(await Promise.all(claims)).map(({ status }) => status).sort(),
		[200, 409],
	);
	assert.equal(
		(
			await db.query(
				"select from party_email where address = 'twin@example.test'",
			)
		).rowCount,
		1,
	);
});

for (const owners of [1, 2]) {
	test(`a prospect claim waits for an email edit that leaves ${owners} owner(s)`, async (t) => {
		const { db, partner } = await setup(t);
		const address = "claim-edit@example.test";
		const source = {
			email: " Claim-Edit@Example.TEST ",
			evidence: "Example intake",
		};
		const {
			rows: [candidate],
		} = await db.query<{ id: string }>(
			`insert into candidate (source, source_key, source_row, name, qualification)
			values ('nppes-weekly', 'claim-edit', $1, 'Example Prospect', 'Example evidence')
			returning id`,
			[source],
		);
		assert.ok(candidate);
		await db.query("begin");
		let claim: Promise<Response>;
		let waited: number | undefined;
		try {
			await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
				address,
			]);
			await db.query(
				`with contacts as (
					insert into party (kind, name) select 'person', 'Example Contact ' || n
					from generate_series(1, $2::int) n returning id
				)
				insert into party_email (party_id, address, label)
				select id, $1, 'work' from contacts`,
				[address, owners],
			);
			claim = partner(`/candidates/${candidate.id}/promote`, {});
			waited = await blockedBy(db, claim);
		} finally {
			await db.query("commit");
		}
		assert.deepEqual(await expectJson(await claim, 409), {
			error: "existing_party",
		});
		assert.ok(waited, "claim takes the same address lock as the edit");
		assert.deepEqual(
			(
				await db.query(
					"select status, promoted_party_id, source_row from candidate where id = $1",
					[candidate.id],
				)
			).rows,
			[{ status: "unreviewed", promoted_party_id: null, source_row: source }],
		);
		assert.equal(
			(await db.query("select from party_email where address = $1", [address]))
				.rowCount,
			owners,
		);
	});
}

test("nearby Radar filters noise, withdrawn projects and rumors before filling all three slots", async (t) => {
	const { db, partner } = await setup(t);
	await db.query(`
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('00000000-0000-4000-8000-000000000501', 'example', 'example',
			'{"city":"Pensacola","county":"Escambia","state":"FL"}', 'Example Lead', 'Example qualification');
		set engine.job = 'territory_radar';
		with run as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', now(), now(), repeat('b', 64), 7) returning id
		)
		insert into territory_radar_item (fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance,
			title, summary, source_url, source_name, detected_at, updated_at)
		select lpad(n::text, 64, '0'), lpad(n::text, 64, '0'), 'civicclerk-escambiacofl', run.id, run.id,
			n::text, 'pensacola', 'Example', 'medical', case when n = 2 then 'withdrawn' else 'filed' end,
			1, case when n = 3 then 'rumor' else 'official' end, case when n = 4 then 0 else 75 end,
			case when n = 1 then 'Hospital football standouts' else 'Clinic expansion ' || n end,
			'', 'https://example.test/notice', 'Example', now() - n * interval '1 day', now()
		from run cross join generate_series(1, 7) n`);
	const profile = leadProfileSchema.parse(
		await expectJson(
			await partner("/profile/00000000-0000-4000-8000-000000000501"),
		),
	);
	assert.deepEqual(
		profile.territory_radar.map((item) => item.title),
		["Clinic expansion 5", "Clinic expansion 6", "Clinic expansion 7"],
	);
});

test("due outreach holds follow-up steps while keeping them queued and releasing step 1", async (t) => {
	const { db, partner, job } = await setup(t);
	await db.query(`
		insert into lead_sequence_step (sequence_id, step_order, delay_days, subject_template, body_template, offer_label)
		values ('${sequence}', 3, 14, 'Example third touch', 'Example third note', 'Example offer');
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('followup@example.test', 'verified', 'millionverifier', now()),
			('step3@example.test', 'verified', 'millionverifier', now()),
			('first-touch@example.test', 'verified', 'millionverifier', now());
	`);
	const { rows: prospects } = await db.query<{ id: string }>(`
		insert into candidate (source, source_key, source_row, name, qualification)
		values ('nppes-weekly', 'followup', '{"email":"followup@example.test"}', 'Example Followup', 'Example'),
			('nppes-weekly', 'step3', '{"email":"step3@example.test"}', 'Example Third', 'Example'),
			('nppes-weekly', 'first-touch', '{"email":"first-touch@example.test"}', 'Example First', 'Example')
		returning id
	`);
	const batch = await expectJson<{ batch_id: string }>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: prospects.map(({ id }) => id),
			allow_mx_only: false,
		}),
	);
	await expectJson(
		await partner("/campaigns/approve-batch", {
			batch_id: batch.batch_id,
			allow_mx_only: false,
		}),
	);
	await db.query(`
		update lead_outreach_send set scheduled_for = case
			when recipient_email in ('followup@example.test', 'step3@example.test') and step_order = 1 then '2025-03-03T15:00:00Z'::timestamptz
			when recipient_email in ('followup@example.test', 'step3@example.test') and step_order = 2 then '2025-03-10T15:00:00Z'::timestamptz
			when recipient_email in ('followup@example.test', 'step3@example.test') and step_order = 3 then '2025-03-17T15:00:00Z'::timestamptz
			when recipient_email = 'first-touch@example.test' and step_order = 1 then '2025-03-18T15:00:00Z'::timestamptz
			else '2025-03-25T15:00:00Z'::timestamptz
		end
	`);
	for (const { email, step, sentAt } of [
		{
			email: "followup@example.test",
			step: 1,
			sentAt: "2025-03-03T15:00:00Z",
		},
		{ email: "step3@example.test", step: 1, sentAt: "2025-03-03T15:00:00Z" },
		{ email: "step3@example.test", step: 2, sentAt: "2025-03-10T15:00:00Z" },
	]) {
		const {
			rows: [row],
		} = await db.query<{ id: string; body_sha256: string }>(
			"select id, body_sha256 from lead_outreach_send where recipient_email = $1 and step_order = $2",
			[email, step],
		);
		assert.ok(row);
		await expectJson(
			await job(`/lead-outreach/sends/${row.id}/receipt`, {
				status: "sent",
				body_sha256: row.body_sha256,
				sent_item_id: `example-${email}-${step}`,
				sent_at: sentAt,
			}),
		);
	}
	await db.query(`update lead_outreach_send set personalized_at = '2025-03-09T15:00:00Z'
		where (recipient_email, step_order) in (('followup@example.test', 2), ('step3@example.test', 3))`);
	assert.equal(
		(await db.query("select from lead_outreach_control")).rowCount,
		0,
		"no control row exists initially",
	);
	const due = async (limit = 3) =>
		leadOutreachDueSchema.parse(
			await expectJson(
				await job(`/lead-outreach/due?owner=example_partner&limit=${limit}`),
			),
		).sends;

	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2025-03-10T15:00:00Z"),
	});
	assert.deepEqual(
		await due(),
		[],
		"step 2 is held on its day without control",
	);
	t.mock.timers.setTime(Date.parse("2025-03-17T15:00:00Z"));
	assert.deepEqual(
		await due(),
		[],
		"steps 2 and 3 are held on step 3 day without control",
	);
	t.mock.timers.setTime(Date.parse("2025-03-18T15:05:00Z"));
	assert.deepEqual(
		(await due(1)).map(({ recipient_email, step_order }) => ({
			recipient_email,
			step_order,
		})),
		[{ recipient_email: "first-touch@example.test", step_order: 1 }],
		"held follow-ups scheduled earlier never starve a due step-1 send",
	);

	await expectJson(
		await partner("/outreach/control", {
			paused: false,
			daily_cap: 15,
			allow_mx_only: true,
		}),
	);
	const {
		rows: [otherFirst],
	} = await db.query<{ id: string; body_sha256: string }>(
		"select id, body_sha256 from lead_outreach_send where recipient_email = 'first-touch@example.test' and step_order = 1",
	);
	assert.ok(otherFirst);
	await expectJson(
		await job(`/lead-outreach/sends/${otherFirst.id}/receipt`, {
			status: "sent",
			body_sha256: otherFirst.body_sha256,
			sent_item_id: "example-first-touch-step-1",
			sent_at: "2025-03-18T15:05:00Z",
		}),
	);
	t.mock.timers.setTime(Date.parse("2025-03-26T15:00:00Z"));
	assert.deepEqual(
		await due(),
		[],
		"step 2 and step 3 stay held even with an explicit unpaused control row",
	);

	const { rows: heldRows } = await db.query<{
		step_order: number;
		status: string;
		scheduled_for: string;
		sent_at: string | null;
		failure_reason: string | null;
	}>(
		`select step_order, status, to_char(scheduled_for at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as scheduled_for,
			sent_at, failure_reason
		from lead_outreach_send
		where recipient_email = 'followup@example.test' and step_order > 1
		order by step_order`,
	);
	assert.deepEqual(heldRows, [
		{
			step_order: 2,
			status: "queued",
			scheduled_for: "2025-03-10T15:00:00Z",
			sent_at: null,
			failure_reason: null,
		},
		{
			step_order: 3,
			status: "queued",
			scheduled_for: "2025-03-17T15:00:00Z",
			sent_at: null,
			failure_reason: null,
		},
	]);
});

test("outreach queue and rosters v2 report held follow-ups while rosters v1 stays strict", async (t) => {
	const { db, partner, job } = await setup(t);
	await db.query(`
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('queued-first@example.test', 'verified', 'millionverifier', now()),
			('held-followup@example.test', 'verified', 'millionverifier', now());
	`);
	const { rows: prospects } = await db.query<{ id: string }>(`
		insert into candidate (source, source_key, source_row, name, qualification)
		values ('nppes-weekly', 'queued-first', '{"email":"queued-first@example.test"}', 'Example First', 'Example'),
			('nppes-weekly', 'held-followup', '{"email":"held-followup@example.test"}', 'Example Followup', 'Example')
		returning id
	`);
	const batch = await expectJson<{ batch_id: string }>(
		await partner("/campaigns/enroll", {
			sequence_id: sequence,
			candidate_ids: prospects.map(({ id }) => id),
			allow_mx_only: false,
		}),
	);
	await expectJson(
		await partner("/campaigns/approve-batch", {
			batch_id: batch.batch_id,
			allow_mx_only: false,
		}),
	);
	const {
		rows: [followupFirst],
	} = await db.query<{ id: string; body_sha256: string }>(
		"select id, body_sha256 from lead_outreach_send where recipient_email = 'held-followup@example.test' and step_order = 1",
	);
	assert.ok(followupFirst);
	await expectJson(
		await job(`/lead-outreach/sends/${followupFirst.id}/receipt`, {
			status: "sent",
			body_sha256: followupFirst.body_sha256,
			sent_item_id: "example-held-followup-1",
			sent_at: new Date().toISOString(),
		}),
	);
	await db.query(`
		update lead_outreach_send
		set scheduled_for = date_trunc('day', now(), 'America/Chicago') + case
			when recipient_email = 'held-followup@example.test' and step_order = 2 then interval '-1 hour'
			when recipient_email = 'held-followup@example.test' then interval '1 hour'
			when step_order = 1 then interval '-2 hours'
			else interval '2 days' end,
			status = case when recipient_email = 'queued-first@example.test' and step_order = 1
				then 'dispatched' else status end
	`);

	const holdReason =
		"Held: follow-ups wait until they can be sent as a reply in the original conversation";
	const readQueue = async () =>
		(
			await expectJson<{
				queue: {
					recipient_email: string;
					step_order: number;
					status: string;
					hold_reason?: string | null;
				}[];
			}>(await partner("/outreach/queue"))
		).queue;
	assert.deepEqual(
		(await readQueue()).map(
			({ recipient_email, step_order, status, hold_reason }) => ({
				recipient_email,
				step_order,
				status,
				hold_reason,
			}),
		),
		[
			{
				recipient_email: "queued-first@example.test",
				step_order: 1,
				status: "dispatched",
				hold_reason: null,
			},
			{
				recipient_email: "held-followup@example.test",
				step_order: 2,
				status: "queued",
				hold_reason: holdReason,
			},
			{
				recipient_email: "held-followup@example.test",
				step_order: 1,
				status: "sent",
				hold_reason: null,
			},
		],
	);
	await db.query(
		`update lead_outreach_send set scheduled_for = scheduled_for - interval '1 day' where status = 'sent'`,
	);
	assert.deepEqual(
		(await readQueue()).map(({ status }) => status),
		["dispatched", "queued"],
	);

	const v1 = leadCampaignRostersSchema.parse(
		await expectJson(await partner("/campaigns/rosters")),
	);
	assert.equal(
		v1.sequences.find(({ sequence_id }) => sequence_id === sequence)?.people
			.length,
		2,
	);

	const v2 = leadCampaignRostersV2Schema.parse(
		await expectJson(
			await partner("/campaigns/rosters?contract=lead-campaign-rosters.v2"),
		),
	);
	assert.deepEqual(
		v2.sequences
			.find(({ sequence_id }) => sequence_id === sequence)
			?.people.map(({ name, next_send }) => ({
				name,
				step_order: next_send?.step_order ?? null,
				hold_reason: next_send?.hold_reason ?? null,
			}))
			.sort((a, b) => a.name.localeCompare(b.name)),
		[
			{ name: "Example First", step_order: 1, hold_reason: null },
			{ name: "Example Followup", step_order: 2, hold_reason: holdReason },
		],
	);
});
