import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import { leadProfile } from "../lead-management/profile.ts";
import { mondayReviewMarks } from "../monday-review/marks.ts";
import { readReview } from "../monday-review/read.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { weeklyFixture as f, opportunityDatabase } from "./fixture.ts";
import { opportunityRoutes } from "./routes.ts";
import { opportunityWeekSchema } from "./schemas.ts";

async function opportunityApi(t: import("node:test").TestContext) {
	t.mock.timers.enable({ apis: ["Date"], now: new Date(f.at) });
	const database = await opportunityDatabase(t);
	const app = new Hono<
		NextSaveEnv & {
			Variables: {
				partner: { slug: string; app_user_id: string; display: string };
			};
		}
	>();
	app.use("*", async (c, next) => {
		const actor = c.req.header("Example-Partner");
		if (actor === "avery" || actor === "blake") {
			c.set("partner", {
				slug: c.req.path.startsWith("/api/engine/weekly-reviews")
					? "joe"
					: actor,
				app_user_id: f[actor],
				display: actor,
			});
			c.set("stamp", { user: actor });
		}
		await next();
	});
	app.route("/api/engine", opportunityRoutes);
	app.route("/api/engine", mondayReviewMarks);
	const binding = { connectionString: database.connectionString };
	const files = new Map<string, string>();
	const env = {
		DATABASE: binding,
		DATABASE_WRITER: binding,
		DEAL_DOCUMENTS: {
			put: async (key: string, bytes: Uint8Array) => {
				files.set(key, new TextDecoder().decode(bytes));
				return null;
			},
		},
	};
	const api = (path: string, actor?: string, body?: object) =>
		app.request(
			`/api/engine/${path}`,
			{
				headers: {
					...(actor ? { "Example-Partner": actor } : {}),
					"Content-Type": "application/json",
				},
				...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
			},
			env,
		);

	const request = (path: string, actor?: string, body?: object) =>
		api(`opportunities/${path}`, actor, body);
	return { database, request, api, files };
}

test("Opportunities accept imported record UUIDs", async (t) => {
	const { database, request } = await opportunityApi(t);
	const party = "00000000-0000-9000-0000-000000000901";
	const activity = "00000000-0000-9000-0000-000000000902";
	const mark = "00000000-0000-9000-0000-000000000903";
	const step = "00000000-0000-9000-0000-000000000904";
	const enrollment = "00000000-0000-9000-0000-000000000905";
	const draft = "00000000-0000-9000-0000-000000000906";
	const send = "00000000-0000-9000-0000-000000000907";
	const evidenceOn = "2026-12-14";
	const profile = `profile/${party}`;
	const href = `/leads/${party}`;
	await database.db.query(`
		set engine.user_id = '${f.avery}';
		insert into party (id, kind, name, how_found)
		values ('${party}', 'person', 'Example Practice', 'referral');
		insert into party_role (party_id, role, stage, owner_user_id)
		values ('${party}', 'lead', 'qualified', '${f.avery}');
		insert into activity (id, kind, happened_at, reached, summary)
		values ('${activity}', 'call', '${evidenceOn}T15:00Z', true, 'Discussed a space requirement.');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${party}');
		insert into weekly_review (id, party_id, week_of) values ('${mark}', '${party}', '${f.week}');
		insert into next_step (id, party_id, what, due_on)
		values ('${step}', '${party}', 'Review space plans', '${evidenceOn}');
		insert into lead_sequence_enrollment
			(id, sequence_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
		select '${enrollment}', id, '${party}', '${f.avery}', 'practice@example.test',
			'stopped_reply', '${evidenceOn}T17:00Z', gen_random_uuid()
		from lead_sequence where slug = 'fixture-weekly';
		insert into lead_contact_draft (id, party_id, owner_user_id, subject, body, scheduled_for, time_zone)
		values ('${draft}', '${party}', '${f.avery}', 'Space plans', 'Review the options.', '${f.at}', 'America/Chicago');
		insert into lead_outreach_send
			(id, enrollment_id, step_order, owner_user_id, recipient_email, subject, body,
			 scheduled_for, status, sent_at, sent_item_id, body_sha256)
		values ('${send}', '${enrollment}', 1, '${f.avery}', 'practice@example.test', 'Space plans',
			'Review the options.', '${evidenceOn}T16:00Z', 'sent', '${evidenceOn}T16:00Z',
			'example-send', repeat('a', 64));
	`);

	await t.test("reads the profile and its linked call", async () => {
		const response = await request(profile, "avery");
		assert.equal(response.status, 200, await response.clone().text());
		assert.partialDeepStrictEqual(await response.json(), {
			practice: { id: party, href },
			review_sources: [
				{
					id: activity,
					kind: "qualification",
					href: `${href}?activity=${activity}`,
				},
			],
		});
	});

	await t.test("parses the weekly response with imported IDs", async () => {
		const response = await request("week", "avery");
		assert.equal(response.status, 200, await response.clone().text());
		assert.partialDeepStrictEqual(
			opportunityWeekSchema.parse(await response.json()),
			{
				practices: [{ id: party, href, review: { id: mark } }],
				follow_ups: [{ step_id: step, party_id: party }],
				replies: [{ id: enrollment, href }],
				prepared: [{ id: draft, href }],
			},
		);
	});

	await t.test("saves a review of the imported call", async () => {
		const sources = z
			.object({
				review_sources: z.array(
					z.object({
						id: z.string(),
						activity_revision: z.string().optional(),
					}),
				),
			})
			.parse(await (await request(profile, "avery")).json()).review_sources;
		const call = sources.find(({ id }) => id === activity);
		assert.ok(call?.activity_revision);
		const response = await request(`${profile}/reviews`, "avery", {
			idempotency_key: randomUUID(),
			kind: "qualification",
			activity_id: activity,
			activity_revision: call.activity_revision,
			evidence_on: evidenceOn,
			reason: "Reviewed the space requirement.",
		});
		assert.equal(response.status, 200, await response.clone().text());
		assert.partialDeepStrictEqual(await response.json(), {
			activity_id: activity,
			kind: "qualification",
		});
	});

	await t.test("saves a review of the imported outreach send", async () => {
		const response = await request(`${profile}/reviews`, "avery", {
			idempotency_key: randomUUID(),
			kind: "trial",
			activity_id: send,
			evidence_on: evidenceOn,
			arm: "Consultation",
			timing: "unknown",
		});
		assert.equal(response.status, 200, await response.clone().text());
		assert.partialDeepStrictEqual(await response.json(), {
			activity_id: send,
			kind: "trial",
		});
	});
});

test("the Opportunity profile rejects a malformed route ID", async (t) => {
	const { request } = await opportunityApi(t);
	const response = await request("profile/not-a-uuid", "avery");
	assert.equal(response.status, 404);
	assert.partialDeepStrictEqual(await response.json(), { error: "not_found" });
});

test("refuses sign-out, non-Monday reads, held and wrong-owner drafts, and keeps comparison human-send only", async (t) => {
	const { database, request, files } = await opportunityApi(t);
	assert.equal((await request("week")).status, 403);
	assert.equal((await request("week?week_of=2026-12-15", "avery")).status, 400);
	assert.equal((await request("week?week_of=2026-12-14", "avery")).status, 200);
	const path = (id: string) => `profile/${id}/comparison`;
	const input = {
		idempotency_key: randomUUID(),
		deliverable: "Second-location comparison",
		seen_revision: null,
		subject: "Space comparison",
		body: "Would a comparison of the two locations help?",
	};
	assert.equal((await request(path(f.harbor), "blake", input)).status, 404);
	assert.equal(
		(await request(path(f.harbor), "lead_radar", input)).status,
		403,
	);
	const preview = await request(
		`${path(f.harbor)}?deliverable=Second-location+comparison`,
		"avery",
	);
	assert.equal(preview.status, 200, await preview.clone().text());
	const previewBody = z
		.object({ sha256: z.string(), preview: z.unknown() })
		.parse(await preview.json());
	assert.match(
		JSON.stringify(previewBody.preview),
		/Gulf Breeze.*Navarre.*Current annual rent.*Needed from the practice.*Additional annual rent.*Needed from the practice.*Additional build-out.*Needed from the practice/,
	);
	assert.equal(files.size, 0);
	await database.db.query(
		`set engine.user_id = '${f.avery}';
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing`,
	);
	const filed = await request(`profile/${f.harbor}/deliverable`, "avery", {
		idempotency_key: randomUUID(),
		deliverable: input.deliverable,
		sha256: previewBody.sha256,
	});
	assert.equal(filed.status, 200, await filed.clone().text());
	assert.match(
		files.get(`sha256/${previewBody.sha256}`) ?? "",
		/Current annual rent: Needed from the practice[\s\S]*Additional annual rent: Needed from the practice[\s\S]*Additional build-out: Needed from the practice/,
	);
	const saved = await request(path(f.harbor), "avery", input);
	assert.equal(saved.status, 200, await saved.clone().text());
	assert.equal(
		(
			await request(path(f.harbor), "avery", {
				...input,
				idempotency_key: randomUUID(),
			})
		).status,
		409,
	);
	const { rows } = await database.db.query(`
		select dispatchable, requires_human_send, approved,
			(select count(*)::int from lead_outreach_send) as sends,
			(select count(*)::int from lead_opportunity_review) as trial_reviews
		from lead_contact_draft
	`);
	assert.deepEqual(rows, [
		{
			dispatchable: false,
			requires_human_send: true,
			approved: false,
			sends: 0,
			trial_reviews: 0,
		},
	]);
});

test("comparison and draft save share prospect and primary-email restrictions", async (t) => {
	const { database, request } = await opportunityApi(t);
	await database.db.query(`
		set engine.user_id = '${f.avery}';
		insert into party_email (party_id, address, label, is_primary)
		values ('${f.coastal}', 'coastal@example.test', 'work', true);
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('coastal@example.test', 'invalid', 'fixture', now());
	`);
	const profile = `profile/${f.coastal}`;
	const path = `${profile}/comparison`;
	const deliverable = "Second-location comparison";
	const check = async (rule: string) => {
		const opened = await request(profile, "avery");
		assert.partialDeepStrictEqual(await opened.json(), {
			outreach_restriction: rule,
			practice: { contact: "research" },
		});
		const read = await request(
			`${path}?${new URLSearchParams({ deliverable })}`,
			"avery",
		);
		assert.equal(read.status, 422);
		assert.partialDeepStrictEqual(await read.json(), { rule });
		const saved = await request(path, "avery", {
			idempotency_key: randomUUID(),
			deliverable,
			seen_revision: null,
			subject: "Draft",
			body: "Example draft",
		});
		assert.equal(saved.status, 422);
		assert.partialDeepStrictEqual(await saved.json(), { rule });
	};
	await check("research_only");
	await database.db.query(`
		with contact as (
			insert into activity (kind, happened_at, summary) values ('call', now() - interval '1 day', 'Partner contact')
			returning id
		)
		insert into activity_about (activity_id, party_id) select id, '${f.coastal}' from contact
	`);
	await check("recently_contacted");
	assert.equal(
		(await database.db.query("select from lead_contact_draft")).rowCount,
		0,
	);
});

test("an explicit filing stores the exact shareable deliverable and versions a revised preview", async (t) => {
	const { database, request, files } = await opportunityApi(t);
	const property = "00000000-0000-4000-8000-000000000221";
	const document = "00000000-0000-4000-8000-000000000222";
	const lease = "00000000-0000-4000-8000-000000000223";
	const version = "00000000-0000-4000-8000-000000000224";
	const suite = "00000000-0000-4000-8000-000000000225";
	await database.db.query(`
		set engine.job = 'old_system';
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into property (id, address) values ('${property}', '1 Example Avenue');
		insert into document (id, name, r2_key) values ('${document}', 'Executed lease', 'fixture-lease');
		insert into lease (id, party_id, property_id) values ('${lease}', '${f.harbor}', '${property}');
		insert into lease_version (id, lease_id, created_at, version, document_id, executed_on,
			expiration_on, rent_per_sf_yr, nnn_per_sf_yr, escalation_pct)
		values ('${version}', '${lease}', '2026-02-03', 1, '${document}', '2026-02-01', '2027-08-31', 20, 5, 3);
		insert into suite (id, property_id, area_sf, area_basis) values ('${suite}', '${property}', 2000, 'rentable');
		insert into lease_suite (lease_version_id, lease_id, property_id, suite_id)
		values ('${version}', '${lease}', '${property}', '${suite}');
		insert into lease_option (lease_version_id, number, created_at, kind, notice_on, terms)
		values ('${version}', 1, '2026-02-03', 'renewal', '2027-03-01', 'One five-year extension by written notice');
	`);
	const base = `profile/${f.harbor}`;
	const read = async (deliverable: string) => {
		const response = await request(
			`${base}/comparison?${new URLSearchParams({ deliverable })}`,
			"avery",
		);
		assert.equal(response.status, 200, await response.clone().text());
		return z
			.object({
				sha256: z.string(),
				preview: z.object({
					calculation: z.object({ value: z.number() }).nullable(),
					rows: z.array(z.unknown()),
				}),
			})
			.parse(await response.json());
	};
	const calculated = await read("Lease math review");
	assert.equal(calculated.preview.calculation?.value, 25.6);
	const deliverable = "Second-location comparison";
	const first = await read(deliverable);
	assert.match(
		JSON.stringify(first.preview),
		/Current annual rent.*40000.*Additional annual rent.*Needed from the practice/,
	);
	assert.equal(files.size, 0);
	const file = (sha256: string, name = deliverable) =>
		request(`${base}/deliverable`, "avery", {
			idempotency_key: randomUUID(),
			deliverable: name,
			sha256,
		});
	const saved = await file(first.sha256);
	assert.equal(saved.status, 200, await saved.clone().text());
	const receipt = z.object({ href: z.string() }).parse(await saved.json());
	assert.match(receipt.href, /^\/api\/engine\/documents\//);
	assert.match(
		files.get(`sha256/${first.sha256}`) ?? "",
		/Gulf Breeze.*\n.*Navarre[\s\S]*Additional annual rent: Needed from the practice[\s\S]*Additional build-out: Needed from the practice/,
	);
	assert.doesNotMatch(
		files.get(`sha256/${first.sha256}`) ?? "",
		/Private spring wording/,
	);
	assert.deepEqual(await (await file(first.sha256)).json(), receipt);
	await database.db.query(
		"update party set city = 'Sample Beach' where id = $1",
		[f.harbor],
	);
	assert.equal((await file(first.sha256)).status, 409);
	const refreshed = await read(deliverable);
	assert.equal((await file(refreshed.sha256)).status, 200);
	const { rows } = await database.db.query(
		"select document_id, version, supersedes_id from lead_document order by version",
	);
	assert.equal(rows.length, 2);
	assert.equal(rows[1].version, 2);
	assert.equal(rows[1].supersedes_id, rows[0].document_id);
	const audit = await read("Lease timeline audit");
	const model = await read("Own-versus-lease model");
	for (const [name, report, expected] of [
		[
			"Lease timeline audit",
			audit,
			[
				{ label: "Options", value: "Renewal" },
				{
					label: "Notice terms",
					value:
						"Renewal by 2027-03-01: One five-year extension by written notice",
				},
			],
		],
		["Own-versus-lease model", model, [{ label: "Annual rent", value: 40000 }]],
	] as const) {
		for (const fact of expected) {
			assert.partialDeepStrictEqual(
				report.preview.rows.find(
					(row) =>
						z.object({ label: z.string() }).parse(row).label === fact.label,
				),
				fact,
			);
		}
		const filed = await file(report.sha256, name);
		assert.equal(filed.status, 200, await filed.clone().text());
		for (const { label, value } of expected)
			assert.ok(
				files.get(`sha256/${report.sha256}`)?.includes(`${label}: ${value}`),
			);
	}
});

for (const [scenario, id, setup, contact, rule] of [
	[
		"a held secondary address",
		f.harbor,
		`insert into party_email (party_id, address, label) values
			('${f.harbor}', 'shared-hold@example.test', 'work'),
			('${f.bayou}', 'shared-hold@example.test', 'work')`,
		"do_not_contact",
		"do_not_contact",
	],
	[
		"an unverified primary with no successful contact",
		f.coastal,
		`insert into party_email (party_id, address, label, is_primary)
			values ('${f.coastal}', 'coastal@example.test', 'work', true)`,
		"research",
		"research_only",
	],
] as const) {
	test(`Opportunity and comparison respect ${scenario}`, async (t) => {
		const { database, request } = await opportunityApi(t);
		await database.db.query(`set engine.user_id = '${f.avery}'; ${setup}`);
		const base = `profile/${id}`;
		const comparison = `${base}/comparison`;
		const result = await request(base, "avery");
		assert.equal(result.status, 200);
		const profile = await result.json();
		const deliverable = "Lease timeline audit";
		for (const response of [
			await request(
				`${comparison}?${new URLSearchParams({ deliverable })}`,
				"avery",
			),
			await request(comparison, "avery", {
				idempotency_key: randomUUID(),
				deliverable,
				seen_revision: null,
				subject: "Lease review",
				body: "Example draft",
			}),
		]) {
			assert.equal(response.status, 422);
			assert.partialDeepStrictEqual(await response.json(), { rule });
		}
		assert.partialDeepStrictEqual(profile, {
			practice: { contact },
			outreach_restriction: rule,
		});
		assert.equal(
			(await database.db.query("select from lead_contact_draft")).rowCount,
			0,
		);
	});
}

test("a clean primary MX check allows comparison without a reached conversation", async (t) => {
	const { database, request } = await opportunityApi(t);
	await database.db.query(`
		set engine.user_id = '${f.avery}';
		insert into party_email (party_id, address, label, is_primary)
		values ('${f.coastal}', 'coastal@example.test', 'work', true);
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('coastal@example.test', 'mx_ok', 'fixture', '${f.at}');
	`);
	const base = `profile/${f.coastal}`;
	const profile = await request(base, "avery");
	assert.equal(profile.status, 200);
	assert.partialDeepStrictEqual(await profile.json(), {
		practice: { contact: "reachable" },
		outreach_restriction: null,
	});
	const options = new URLSearchParams({ deliverable: "Lease timeline audit" });
	assert.equal(
		(await request(`${base}/comparison?${options}`, "avery")).status,
		200,
	);
});

test("private outgoing mail leaves the shared contact badge intact and blocks drafts without stating why", async (t) => {
	const { database, request } = await opportunityApi(t);
	const base = `profile/${f.harbor}`;
	const comparison = `${base}/comparison`;
	const deliverable = "Lease timeline audit";
	const preview = () =>
		request(`${comparison}?${new URLSearchParams({ deliverable })}`, "avery");
	const badge = async () => {
		const response = await request(base, "avery");
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), {
			practice: { contact: "reachable" },
			outreach_restriction: null,
		});
	};
	await badge();
	assert.equal((await preview()).status, 200);
	const mail = "00000000-0000-4000-8000-000000000227";
	await database.db.query(`
		set engine.user_id = '${f.blake}';
		insert into activity (id, kind, happened_at, from_party_id, summary)
		values ('${mail}', 'email', now() - interval '1 day', '${f.blake}', 'Private example');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${f.harbor}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${mail}', 'private-outgoing@example.test', 'blake@example.test', 'Private example', 'Example body');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${f.blake}');
	`);
	for (const response of [
		await preview(),
		await request(comparison, "avery", {
			idempotency_key: randomUUID(),
			deliverable,
			seen_revision: null,
			subject: "Lease review",
			body: "Example draft",
		}),
	]) {
		assert.equal(response.status, 422);
		assert.partialDeepStrictEqual(await response.json(), {
			rule: "contact_restricted",
		});
	}
	await badge();
	assert.equal(
		(await database.db.query("select from lead_contact_draft")).rowCount,
		0,
	);
});

test("Home review and Undo keep a qualified lead in the other partner's Monday review", async (t) => {
	const { database, request, api } = await opportunityApi(t);
	const home = async () => {
		const { practices } = opportunityWeekSchema.parse(
			await (await request("week", "avery")).json(),
		);
		const review = practices.find(({ id }) => id === f.harbor)?.review;
		assert.ok(review);
		return review;
	};
	const monday = (week = f.week) =>
		nextPartnerRead(
			database.connectionString,
			"blake",
			async (tx) => (await readReview(tx, week)).items,
		);
	const harbor = (items: Awaited<ReturnType<typeof monday>>) =>
		items.find((item) => "party_id" in item && item.party_id === f.harbor);
	assert.equal(harbor(await monday()), undefined);
	const marked = await api("weekly-reviews", "avery", {
		idempotency_key: randomUUID(),
		party_id: f.harbor,
		week_of: f.week,
		seen_change_id: (await home()).version,
	});
	assert.equal(marked.status, 201, await marked.clone().text());
	const mark = await home();
	assert.equal(mark.reviewer, "avery");
	assert.ok(mark.id);
	assert.partialDeepStrictEqual(harbor(await monday()), {
		reviewed: { review_id: mark.id, by: "avery" },
	});
	assert.equal(harbor(await monday("2026-12-07")), undefined);
	const removed = await api(`weekly-reviews/${mark.id}/remove`, "avery", {
		idempotency_key: randomUUID(),
		seen_change_id: mark.version,
	});
	assert.equal(removed.status, 200, await removed.clone().text());
	const cleared = await home();
	assert.equal(cleared.reviewer, null);
	assert.deepEqual(
		(await monday()).map((item) => "party_id" in item && item.party_id),
		[f.harbor],
	);
	assert.partialDeepStrictEqual(harbor(await monday()), {
		reviewed: null,
		seen_change_id: cleared.version,
	});

	// A qualified lead linked to an earlier closed deal still shares its Monday mark and Undo across Home and Deals.
	const priorDeal = "00000000-0000-4000-8000-000000000243";
	await database.db.query(`
		set engine.user_id = '${f.avery}';
		insert into deal (id, name, owner_user_id, created_at)
		values ('${priorDeal}', 'Prior Closed Deal', '${f.avery}', '2026-06-01');
		insert into deal_party (deal_id, party_id, role, created_at)
		values ('${priorDeal}', '${f.harbor}', 'lead', '2026-06-01T14:00Z');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		values ('${priorDeal}', '2026-06-01T17:00Z', 'research', 'Example recording'),
			('${priorDeal}', '2026-09-01T17:00Z', 'closed', 'Example recording');
	`);
	const linkedMark = await api("weekly-reviews", "avery", {
		idempotency_key: randomUUID(),
		party_id: f.harbor,
		week_of: f.week,
		seen_change_id: cleared.version,
	});
	assert.equal(linkedMark.status, 201, await linkedMark.clone().text());
	const linkedHome = await home();
	assert.equal(linkedHome.reviewer, "avery");
	assert.ok(linkedHome.id);
	assert.partialDeepStrictEqual(harbor(await monday()), {
		reviewed: { review_id: linkedHome.id, by: "avery" },
	});
	const linkedUndo = await api(
		`weekly-reviews/${linkedHome.id}/remove`,
		"avery",
		{
			idempotency_key: randomUUID(),
			seen_change_id: linkedHome.version,
		},
	);
	assert.equal(linkedUndo.status, 200, await linkedUndo.clone().text());
	const linkedCleared = await home();
	assert.equal(linkedCleared.reviewer, null);
	assert.partialDeepStrictEqual(harbor(await monday()), {
		reviewed: null,
		seen_change_id: linkedCleared.version,
	});
});

test("comparison explains a hold on an unclaimed lead without writing or exposing its details", async (t) => {
	const { database, request, files } = await opportunityApi(t);
	const deliverable = "Second-location comparison";
	const input = {
		idempotency_key: randomUUID(),
		deliverable,
		seen_revision: null,
		subject: "Example",
		body: "Example",
	};
	const counts = async () =>
		(
			await database.db.query(`
		select (select count(*) from change) as changes,
			(select count(*) from lead_contact_draft) as drafts,
			(select count(*) from lead_opportunity_review) as reviews,
			(select count(*) from lead_outreach_send) as sends
	`)
		).rows;
	const before = await counts();
	const check = async (id: string, status: number, rule?: string) => {
		const path = `profile/${id}/comparison`;
		for (const response of [
			await request(`${path}?${new URLSearchParams({ deliverable })}`, "blake"),
			await request(path, "blake", input),
		]) {
			assert.equal(response.status, status, await response.clone().text());
			const body = z
				.object({ rule: z.string().optional(), hint: z.string() })
				.parse(await response.json());
			if (rule) assert.partialDeepStrictEqual(body, { rule });
			if (rule === "do_not_contact")
				assert.match(body.hint, /do-not-contact.*research/i);
			assert.doesNotMatch(
				JSON.stringify(body),
				/Bayou Family Eye Care|Private spring wording|example\.test/i,
			);
		}
	};
	await check(f.bayou, 422, "do_not_contact");
	await check(f.harbor, 404);
	assert.deepEqual(await counts(), before);
	await database.db.query(`
		set engine.user_id = '${f.avery}';
		update party_role set owner_user_id = null where party_id = '${f.emerald}' and role = 'lead';
	`);
	const cleared = await counts();
	await check(f.emerald, 422, "contact_restricted");
	assert.deepEqual(await counts(), cleared);

	assert.equal(files.size, 0);
});

test("lead profile touch history hides private-only emails from the other partner", async (t) => {
	const database = await opportunityDatabase(t);
	const privateEmail = "00000000-0000-4000-8000-000000000022";
	const read = (partner: "avery" | "blake") =>
		nextPartnerRead(database.connectionString, partner, (tx) =>
			leadProfile(tx, f.harbor),
		);
	const [averyProfile, blakeProfile] = await Promise.all([
		read("avery"),
		read("blake"),
	]);
	assert.ok(averyProfile && blakeProfile);
	assert.ok(
		averyProfile.timeline.some(
			(entry) => entry.kind === "activity" && entry.id === privateEmail,
		),
	);
	assert.equal(
		blakeProfile.timeline.some(
			(entry) => entry.kind === "activity" && entry.id === privateEmail,
		),
		false,
	);
	assert.doesNotMatch(JSON.stringify(blakeProfile), /Private spring wording/i);
	assert.ok(
		blakeProfile.timeline.some(
			(entry) => entry.kind === "activity" && entry.id === f.call,
		),
	);
});
