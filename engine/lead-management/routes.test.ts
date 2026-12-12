import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import {
	leadHubCategoriesSchema,
	leadOutreachDueSchema,
	leadProfileSchema,
} from "../../shared/lead-management.ts";
import { activityDoor } from "../activity/next-record.ts";
import { leadEmailIntake, leadOutreachMail } from "../leads/email-intake.ts";
import { jobStamp, type NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";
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
		insert into how_found (slug, label) values ('public_records', 'Public records') on conflict do nothing;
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
	router.route("/jobs", leadEmailIntake);
	router.route("/jobs", activityDoor);
	const binding = { connectionString: database.connectionString };
	const env = {
		DATABASE: binding,
		DATABASE_WRITER: binding,
		HOME_INBOX_READ_SCHEMA: "next",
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
	return { ...database, partner, job, home };
}

async function expectJson<T>(response: Response, status = 200) {
	assert.equal(response.status, status, await response.clone().text());
	return response.json<T>();
}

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
	assert.equal(fromParty.estimated_lease_on, "2028-05-01");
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
	await expectJson(await partner("/sources"));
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
			jsonb_build_object('email', entry || '@example.test', 'play_category', 'associate', 'vertical', 'dental'),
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
			'example', now() from unnest($1::text[]) entry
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

	await db.query(
		"update lead_outreach_send set scheduled_for = now() - interval '1 minute' where step_order = 1",
	);
	await expectJson(await partner("/outreach/control", { paused: true }));
	const due = async () =>
		leadOutreachDueSchema.parse(
			await expectJson(await job("/lead-outreach/due?owner=example_partner")),
		);
	assert.equal((await due()).sends.length, 0);
	assert.equal(
		(await job("/lead-outreach/due?owner=example_colleague")).status,
		403,
	);
	await expectJson(await partner("/outreach/control", { paused: false }));
	assert.equal((await due()).sends.length, 3);

	for (const [index, send] of (
		await db.query<{ id: string; body_sha256: string }>(
			"select id, body_sha256 from lead_outreach_send where step_order = 1",
		)
	).rows.entries()) {
		const iso = new Date(Date.now() - 2000).toISOString();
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
	}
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
	const reply = mail(
		"reply@example.test",
		"Re: Example subject",
		"Yes, please send the example.",
	);
	const received = await expectJson<{
		party_id: string;
		outreach_status: string;
	}>(await job("/activities", reply, "mail_capture"), 201);
	assert.equal(received.outreach_status, "stopped_reply");
	assert.ok(received.party_id);
	await expectJson(await job("/activities", reply, "mail_capture"), 201);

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
	assert.deepEqual(await dashboard("example_colleague"), []);
});

test("queued replies and bounces stop outreach before receipt and ordinary captured mail is checked after receipt", async (t) => {
	const { db, partner, job, home } = await setup(t);
	const candidates = [
		"queued-reply",
		"queued-bounce",
		"second-bounce",
		"lookback",
	];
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
			select id, 'lookback-message@example.test', 'lookback@example.test', 'Re: Example', 'Yes, send it.' from captured returning activity_id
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
