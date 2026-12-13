import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import { intake } from "../post-intake.ts";
import type { DatabaseEnv } from "../reader.ts";
import { doorTest } from "../test-door.ts";
import { partnerApi } from "../worker.ts";

const id = (n: number) =>
	`21341300-0000-4000-8000-${String(n).padStart(12, "0")}`;
const path = "/api/engine/marketing/brain";
const week = "2025-01-20";
const brainBody = z.strictObject({
	week_start: z.string(),
	averages: z.json(),
	channel_rankings: z.array(
		z.strictObject({
			platform: z.string(),
			basis: z.enum(["native", "engagement"]),
			median_rate: z.number(),
			mature_posts: z.number(),
			impressions: z.number(),
			sample_sufficient: z.boolean(),
			posts: z.array(
				z.strictObject({
					post_id: z.string(),
					idea_id: z.string().nullable(),
					design_template_id: z.string().nullable(),
					social_account_id: z.string(),
					account_handle: z.string(),
					text_preview: z.string().max(90).nullable(),
					published_at: z.string(),
					impressions: z.number(),
					high_intent_actions: z.number(),
					rate: z.number(),
					rpi_vs_median: z.number().nullable(),
					wilson_lb_90: z.number(),
				}),
			),
		}),
	),
	knowledge: z.array(z.object({ item_id: z.string() }).passthrough()),
	pending: z.array(
		z.strictObject({
			item_id: z.string(),
			version: z.number(),
			title: z.string(),
			notes: z.string().nullable(),
			topic: z.string(),
			status: z.enum(["draft", "proposed"]),
			is_private: z.boolean(),
			kind: z.string(),
		}),
	),
});

async function errorCode(response: Response) {
	return z.object({ error: z.string() }).parse(await response.json()).error;
}

test("brain validates the Monday before reading the database binding", async () => {
	const app = new Hono<DatabaseEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "partner_a", display: "Example Partner A" });
		await next();
	});
	app.route("/", partnerApi);
	const unopened = {
		get DATABASE() {
			return assert.fail("invalid week opened DATABASE");
		},
	};

	for (const suffix of [
		"",
		"?week=2025-01-21",
		"?week=2025-02-30",
		"?week=0000-01-03",
	]) {
		const response = await app.request(path + suffix, {}, unopened);
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "invalid_week" });
	}
	const unavailable = await app.request(`${path}?week=${week}`, {}, {});
	assert.equal(unavailable.status, 503);
	assert.deepEqual(await unavailable.json(), { error: "database_unavailable" });
});

test("invalid Marketing Brain write inputs never open the database", async () => {
	const app = new Hono<DatabaseEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "partner_a", display: "Example Partner A" });
		await next();
	});
	app.route("/", partnerApi);
	const unopened = {
		get DATABASE_WRITER() {
			return assert.fail("invalid request opened DATABASE_WRITER");
		},
	};
	for (const [suffix, status, body] of [
		["/invalid/edit", 404, {}],
		["/invalid/1/decision", 404, {}],
		...["0", "-1", "1.5", "1e0", "2147483648"].map(
			(version) => [`/${id(1)}/${version}/decision`, 404, {}] as const,
		),
		[
			"/rules",
			400,
			{
				idempotency_key: id(100),
				topic: "marketing_learning",
				title: "Example",
				notes: "Notes",
			},
		],
		[
			"/rules",
			400,
			{
				idempotency_key: id(101),
				topic: "marketing_claims",
				title: " ",
				notes: "Notes",
			},
		],
		[
			"/rules",
			400,
			{
				idempotency_key: "invalid",
				topic: "marketing_claims",
				title: "Example",
				notes: "Notes",
			},
		],
		[
			`/${id(1)}/edit`,
			400,
			{
				idempotency_key: id(102),
				base_version: 0,
				title: "Example",
				notes: "Notes",
			},
		],
		[
			`/${id(1)}/1/decision`,
			400,
			{ idempotency_key: id(103), decision: "submit" },
		],
	] as const) {
		const response = await app.request(
			path + suffix,
			{
				method: "POST",
				body: JSON.stringify(body),
			},
			unopened,
		);
		assert.equal(response.status, status);
		assert.equal(
			await errorCode(response),
			status === 404 ? "not_found" : "invalid_field_value",
		);
	}
});

describe("brain on the partner door", () => {
	const { db, connectionString, setup, cleanup, request } = doorTest();
	const read = (user: string) =>
		request({ user }, `${path}?week=${week}`, { method: "GET" });
	const write = (suffix: string, body: object, user = "partner_a") =>
		request({ user }, path + suffix, {
			method: "POST",
			body: JSON.stringify(body),
		});
	const edit = (
		item: string,
		key: number,
		base_version: number,
		title: string,
		user?: string,
	) =>
		write(
			`/${item}/edit`,
			{
				idempotency_key: id(key),
				base_version,
				title,
				notes: `Notes for ${title}`,
			},
			user,
		);
	const decide = (
		item: string,
		key: number,
		version: number,
		decision: string,
		user?: string,
	) =>
		write(
			`/${item}/${version}/decision`,
			{ idempotency_key: id(key), decision },
			user,
		);

	async function createDraft({
		item,
		topics,
		title,
		owner = null,
		status = "draft",
		source = true,
	}: {
		item: number;
		topics: string[];
		title: string;
		owner?: number | null;
		status?: "draft" | "proposed" | "approved";
		source?: boolean;
	}) {
		await db.query("begin");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [
				id(owner ?? 1),
			]);
			await db.query(
				"insert into knowledge_item (id, kind, private_to_user_id) values ($1, 'playbook', $2)",
				[id(item), owner === null ? null : id(owner)],
			);
			if (status === "draft") {
				await db.query(
					"insert into knowledge_revision (item_id, title, notes) values ($1, $2, $3)",
					[id(item), title, `Notes for ${title}`],
				);
				await db.query(
					"insert into knowledge_revision_topic (item_id, version, topic) select $1, 1, unnest($2::text[])",
					[id(item), topics],
				);
				if (source)
					await db.query(
						"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example source')",
						[id(item)],
					);
			} else {
				await addRevision({
					item,
					title,
					topics,
					approve: status === "approved",
				});
			}
			await db.query("commit");
			return id(item);
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	}

	async function addRevision({
		item,
		version = 1,
		title,
		topics,
		effective = -2,
		expires = null,
		approve = true,
	}: {
		item: number;
		version?: number;
		title: string;
		topics: string[];
		effective?: number;
		expires?: number | null;
		approve?: boolean;
	}) {
		await db.query(
			`insert into knowledge_revision (item_id, title, notes, expires_on,
				measure, unit, amount, vendor_party_id, loan_program)
			values ($1, $2, $3, knowledge_business_day() + $4::integer,
				case when $4 is not null then 'loan_term' end,
				case when $4 is not null then 'months' end,
				case when $4 is not null then 60 end,
				case when $4 is not null then $5::uuid end,
				case when $4 is not null then 'Example Program' end)`,
			[id(item), title, `Notes for ${title}`, expires, id(6)],
		);
		await db.query(
			`insert into knowledge_revision_topic (item_id, version, topic)
			select $1, $2, unnest($3::text[])`,
			[id(item), version, topics],
		);
		await db.query(
			`insert into knowledge_source (item_id, version, locator)
			values ($1, $2, 'https://example.invalid/guide')`,
			[id(item), version],
		);
		await db.query(
			"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
			[id(item), version],
		);
		if (approve) {
			await db.query(
				`select decide_knowledge_revision($1, $2, 'proposed', 'approved',
					knowledge_business_day() + $3::integer, knowledge_business_day())`,
				[id(item), version, effective],
			);
		}
	}

	before(async () => {
		await setup();
		await db.query(`
			begin;
			set local engine.job = 'intake';
			insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase') on conflict do nothing;
			insert into party (id, kind, name) values
				('${id(1)}', 'person', 'Example Partner A'),
				('${id(2)}', 'person', 'Example Partner B'),
				('${id(3)}', 'person', 'Example Staff'),
				('${id(6)}', 'company', 'Example Lender');
			insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
			insert into party_role (party_id, role) values ('${id(6)}', 'vendor');
			insert into vendor_loan_program (party_id, loan_program) values ('${id(6)}', 'Example Program');
			insert into app_user (id, slug, is_account_partner) values
				('${id(1)}', 'partner_a', true), ('${id(2)}', 'partner_b', true), ('${id(3)}', 'example_staff', default);
			insert into social_account (id, platform, handle, owner_party_id) values
				('${id(4)}', 'linkedin', 'example-partner-a', '${id(1)}'),
				('${id(5)}', 'facebook', 'example-partner-b', '${id(2)}');
			insert into idea (id, angle, hook, pillar, is_exploration) values
				('${id(13)}', 'Example Access', 'Example hook 3', 'Example pillar', true),
				('${id(12)}', 'Example Space', 'Example hook 2', 'Example pillar', true),
				('${id(11)}', 'Example Timing', 'Example hook 1', 'Example pillar', true);
			insert into design_template (id, name, format, introduced_on) values
				('${id(23)}', 'Example Access Card', 'text', '2025-01-01'),
				('${id(22)}', 'Example Space Card', 'photo', '2025-01-01'),
				('${id(21)}', 'Example Timing Card', 'document', '2025-01-01');
			insert into post (id, social_account_id, platform, format, scheduled_at, published_at,
				platform_post_id, status, idea_id, design_template_id)
			values
				('${id(33)}', '${id(4)}', 'linkedin', 'text', '2025-01-16', '2025-01-16', 'example-3',
					'published', '${id(13)}', '${id(23)}'),
				('${id(32)}', '${id(5)}', 'facebook', 'photo', '2025-01-15', '2025-01-15', 'example-2',
					'published', '${id(12)}', '${id(22)}'),
				('${id(31)}', '${id(4)}', 'linkedin', 'document', '2025-01-14', '2025-01-14', 'example-1',
					'published', '${id(11)}', '${id(21)}');
			insert into measurement (post_id, platform, metric, taken_at, source, value)
			select p.id, p.platform, m.metric, p.published_at + interval '168 hours', 'example',
				case m.metric
					when 'views' then 100
					when 'reactions' then case p.id when '${id(31)}' then 10 else 20 end
					else 0
				end
			from post p join platform_metric m on m.platform = p.platform
			where p.id in ('${id(31)}', '${id(32)}', '${id(33)}');
			commit;
		`);

		await db.query(`
			begin;
			set local engine.user_id = '${id(1)}';
			insert into knowledge_item (id, kind, private_to_user_id) values
				('${id(48)}', 'playbook', null), ('${id(47)}', 'playbook', null),
				('${id(46)}', 'lender_term', null), ('${id(45)}', 'playbook', '${id(1)}'),
				('${id(44)}', 'playbook', null), ('${id(43)}', 'playbook', null),
				('${id(42)}', 'playbook', null), ('${id(41)}', 'playbook', null);
		`);
		await addRevision({
			item: 41,
			title: "Old claims",
			topics: ["marketing_claims"],
		});
		await addRevision({
			item: 41,
			version: 2,
			title: "Example Z Claims",
			effective: 0,
			topics: [
				"marketing_voice",
				"marketing_visuals",
				"marketing_playbook",
				"marketing_claims",
			],
		});
		await addRevision({
			item: 41,
			version: 3,
			title: "Future claims",
			topics: ["marketing_claims"],
			effective: 1,
		});
		await addRevision({
			item: 42,
			title: "Example Z Claims",
			topics: ["marketing_claims"],
		});
		await addRevision({
			item: 43,
			title: "Example Y Playbook",
			topics: ["marketing_visuals", "marketing_playbook"],
		});
		await addRevision({
			item: 44,
			title: "Example X Visuals",
			topics: ["marketing_voice", "marketing_visuals"],
		});
		await addRevision({
			item: 45,
			title: "Example Voice A",
			topics: ["marketing_voice"],
		});
		await addRevision({
			item: 46,
			title: "Expired visual",
			topics: ["marketing_visuals"],
			expires: 0,
		});
		await addRevision({
			item: 47,
			title: "Proposed playbook",
			topics: ["marketing_playbook"],
			approve: false,
		});
		await addRevision({
			item: 48,
			title: "Other topic",
			topics: ["marketing_learning"],
		});
		await db.query("commit");

		await db.query(`
			begin;
			set local engine.user_id = '${id(2)}';
			insert into knowledge_item (id, kind, private_to_user_id) values ('${id(49)}', 'playbook', '${id(2)}');
		`);
		await addRevision({
			item: 49,
			title: "Example Voice B",
			topics: ["marketing_voice"],
		});
		await db.query("commit");
	});
	after(async () => {
		await db.query("rollback");
		await cleanup();
	});

	test("brain names ideas and templates and orders tied averages by ID", async () => {
		const response = await read("partner_a");
		assert.equal(response.status, 200);
		const body = brainBody.parse(await response.json());
		assert.equal(body.week_start, week);
		const score = (platform: string, engagement_per_view: number) => ({
			posts: 1,
			engagement_per_view,
			platform_post_counts: { [platform]: 1 },
		});
		assert.deepEqual(body.averages, {
			ideas: [
				{
					idea_id: id(12),
					angle: "Example Space",
					hook: "Example hook 2",
					pillar: "Example pillar",
					...score("facebook", 0.2),
				},
				{
					idea_id: id(13),
					angle: "Example Access",
					hook: "Example hook 3",
					pillar: "Example pillar",
					...score("linkedin", 0.2),
				},
				{
					idea_id: id(11),
					angle: "Example Timing",
					hook: "Example hook 1",
					pillar: "Example pillar",
					...score("linkedin", 0.1),
				},
			],
			templates: [
				{
					design_template_id: id(22),
					name: "Example Space Card",
					format: "photo",
					...score("facebook", 0.2),
				},
				{
					design_template_id: id(23),
					name: "Example Access Card",
					format: "text",
					...score("linkedin", 0.2),
				},
				{
					design_template_id: id(21),
					name: "Example Timing Card",
					format: "document",
					...score("linkedin", 0.1),
				},
			],
		});
	});

	test("brain ranks mature posts of the last 30 days inside each channel", async () => {
		const before = brainBody.parse(await (await read("partner_a")).json());
		assert.deepEqual(before.channel_rankings, []);
		await db.query(`
			begin;
			set local engine.job = 'intake';
			insert into post (id, social_account_id, platform, format, scheduled_at, published_at,
				platform_post_id, status)
			select id, account, platform, 'text', now() - age, now() - age, 'example-rank-' || n, 'published'
			from (values
				(1, '${id(301)}'::uuid, '${id(4)}'::uuid, 'linkedin', interval '10 days'),
				(2, '${id(302)}', '${id(4)}', 'linkedin', interval '12 days'),
				(3, '${id(303)}', '${id(4)}', 'linkedin', interval '3 days'),
				(4, '${id(304)}', '${id(4)}', 'linkedin', interval '40 days'),
				(5, '${id(305)}', '${id(5)}', 'facebook', interval '9 days'),
				(6, '${id(306)}', '${id(5)}', 'facebook', interval '11 days')
			) seeded(n, id, account, platform, age);
			insert into measurement (post_id, platform, metric, taken_at, source, value)
			select p.id, p.platform, m.metric, p.published_at + interval '168 hours', 'example',
				case m.metric
					when 'views' then case p.platform when 'linkedin' then 1000 else 400 end
					when 'reactions' then case p.id when '${id(301)}' then 40 else 20 end
					when 'shares' then case p.id when '${id(305)}' then 4 when '${id(306)}' then 12 else 0 end
					else 0
				end
			from post p join platform_metric m on m.platform = p.platform
			where p.id in ('${id(301)}', '${id(302)}', '${id(303)}', '${id(304)}', '${id(305)}', '${id(306)}');
			insert into post_text (post_id, version, body) values
				('${id(301)}', 1, E'  Example lease tip:\n\nRenew early, compare all three landlord offers and keep a twelve month runway before signing anything new.  '),
				('${id(302)}', 1, 'Saw a Reel about lease renewals?'),
				('${id(305)}', 1, 'Example clinic move checklist');
			commit;
		`);
		const body = brainBody.parse(await (await read("partner_a")).json());
		assert.deepEqual(
			body.channel_rankings.flatMap(({ posts }) =>
				posts.map(
					({ post_id, social_account_id, account_handle, text_preview }) => [
						post_id,
						social_account_id,
						account_handle,
						text_preview,
					],
				),
			),
			[
				[
					id(301),
					id(4),
					"example-partner-a",
					"Example lease tip: Renew early, compare all three landlord offers and keep a twelve month",
				],
				[
					id(302),
					id(4),
					"example-partner-a",
					"Saw a Reel about lease renewals?",
				],
				[id(306), id(5), "example-partner-b", null],
				[id(305), id(5), "example-partner-b", "Example clinic move checklist"],
			],
		);
		assert.deepEqual(
			body.channel_rankings.map(
				({
					platform,
					basis,
					median_rate,
					mature_posts,
					impressions,
					sample_sufficient,
					posts,
				}) => ({
					platform,
					basis,
					median_rate,
					mature_posts,
					impressions,
					sample_sufficient,
					posts: posts.map(({ post_id, high_intent_actions, rate }) => [
						post_id,
						high_intent_actions,
						rate,
					]),
				}),
			),
			[
				{
					platform: "linkedin",
					basis: "engagement",
					median_rate: 0.03,
					mature_posts: 2,
					impressions: 2000,
					sample_sufficient: false,
					posts: [
						[id(301), 40, 0.04],
						[id(302), 20, 0.02],
					],
				},
				{
					platform: "facebook",
					basis: "native",
					median_rate: 0.02,
					mature_posts: 2,
					impressions: 800,
					sample_sufficient: false,
					posts: [
						[id(306), 12, 0.03],
						[id(305), 4, 0.01],
					],
				},
			],
		);
		const [linkedin] = body.channel_rankings;
		assert.deepEqual(
			linkedin?.posts.map(({ rpi_vs_median }) => rpi_vs_median?.toFixed(4)),
			["1.3333", "0.6667"],
		);
		assert.ok(
			linkedin?.posts.every(
				({ wilson_lb_90, rate }) => wilson_lb_90 > 0 && wilson_lb_90 < rate,
			),
		);
		assert.deepEqual(body.averages, before.averages);
	});

	test("the drafting account sees the effective revision without future, expired, proposed or other-owner rules", async () => {
		await db.query("begin; set local engine.job = 'intake'");
		try {
			const { rows } = await db.query(
				"select item_id, version from jsonb_to_recordset(marketing_guidance($1)) as r(item_id uuid, version integer) order by item_id",
				[id(4)],
			);
			assert.deepEqual(
				rows,
				[41, 42, 43, 44, 45, 48].map((n) => ({
					item_id: id(n),
					version: n === 41 ? 2 : 1,
				})),
			);
		} finally {
			await db.query("rollback");
		}
	});

	test("brain selects eligible revisions and PostgreSQL RLS limits each partner to their own voice", async () => {
		const { rows } = await db.query(`
			select knowledge_business_day()::text as today, (knowledge_business_day() - 2)::text as earlier
		`);
		const knowledge = (
			item: number,
			version: number,
			title: string,
			topic: string,
			is_private = false,
			kind = "playbook",
		) => ({
			item_id: id(item),
			version,
			title,
			notes: `Notes for ${title}`,
			topic,
			is_private,
			kind,
			effective_on: item === 41 ? rows[0].today : rows[0].earlier,
		});
		const shared = [
			knowledge(41, 2, "Example Z Claims", "marketing_claims"),
			knowledge(42, 1, "Example Z Claims", "marketing_claims"),
			knowledge(43, 1, "Example Y Playbook", "marketing_playbook"),
			knowledge(44, 1, "Example X Visuals", "marketing_visuals"),
		];
		const a = await read("partner_a");
		assert.equal(a.status, 200);
		const existing = (item: { item_id: string }) =>
			[41, 42, 43, 44, 45, 46, 47, 48, 49].some((n) => item.item_id === id(n));
		assert.deepEqual(
			brainBody.parse(await a.json()).knowledge.filter(existing),
			[...shared, knowledge(45, 1, "Example Voice A", "marketing_voice", true)],
		);
		const b = await read("partner_b");
		assert.equal(b.status, 200);
		assert.deepEqual(
			brainBody.parse(await b.json()).knowledge.filter(existing),
			[...shared, knowledge(49, 1, "Example Voice B", "marketing_voice", true)],
		);
	});

	test("brain refuses a signed-in non-partner", async () => {
		const response = await read("example_staff");
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "unknown_owner" });
		const writeAttempt = await write(
			"/rules",
			{
				idempotency_key: id(104),
				topic: "marketing_claims",
				title: "Example Rule",
				notes: "Example text",
			},
			"example_staff",
		);
		assert.equal(writeAttempt.status, 403);
		assert.equal(await errorCode(writeAttempt), "AUTHORIZATION_REFUSED");
	});

	test("pending uses the latest version, topic priority and stable ties under RLS", async () => {
		const sameTitle = "Example shared claim";
		const one = await createDraft({
			item: 60,
			topics: ["marketing_learning", "marketing_claims"],
			title: sameTitle,
		});
		const two = await createDraft({
			item: 61,
			topics: ["marketing_claims"],
			title: sameTitle,
		});
		const voice = await createDraft({
			item: 62,
			topics: ["marketing_voice", "marketing_learning"],
			title: "Example Voice B",
			owner: 2,
		});
		const proposal = await createDraft({
			item: 63,
			topics: ["marketing_visuals", "marketing_playbook"],
			title: "Example playbook",
			status: "proposed",
		});
		const prior = await createDraft({
			item: 64,
			topics: ["marketing_claims"],
			title: "Example stale draft",
		});
		const outside = await createDraft({
			item: 65,
			topics: ["deal_workflow"],
			title: "Example nonmarketing",
			source: false,
		});
		const lesson = await createDraft({
			item: 66,
			topics: ["marketing_learning"],
			title: "Example lesson",
		});
		await db.query(`begin; set local engine.user_id = '${id(1)}';
			insert into knowledge_revision (item_id, title, notes) values ('${prior}', 'Example latest', 'Notes');
			commit`);
		const pending = async (user: string) => {
			const response = await read(user);
			return brainBody
				.parse(await response.json())
				.pending.filter((row) =>
					[one, two, voice, proposal, prior, outside, lesson].includes(
						row.item_id,
					),
				);
		};
		const shape = (
			item_id: string,
			title: string,
			topic: string,
			status = "draft",
			is_private = false,
		) => ({
			item_id,
			version: 1,
			title,
			notes: `Notes for ${title}`,
			topic,
			status,
			is_private,
			kind: "playbook",
		});
		const claims = [one, two].map((item) =>
			shape(item, sameTitle, "marketing_claims"),
		);
		const learning = shape(lesson, "Example lesson", "marketing_learning");
		const playbook = shape(
			proposal,
			"Example playbook",
			"marketing_playbook",
			"proposed",
		);
		assert.deepEqual(await pending("partner_a"), [
			...claims,
			learning,
			playbook,
		]);
		assert.deepEqual(await pending("partner_b"), [
			...claims,
			shape(voice, "Example Voice B", "marketing_voice", "draft", true),
			learning,
			playbook,
		]);
	});

	test("partners add approved claims, playbooks, visual rules and private voice guides idempotently", async () => {
		for (const [n, topic, kind, shared] of [
			[110, "marketing_claims", "company_rule", true],
			[111, "marketing_playbook", "playbook", true],
			[112, "marketing_visuals", "rubric", true],
			[113, "marketing_voice", "playbook", false],
		] as const) {
			const input = {
				idempotency_key: id(n),
				topic,
				title: `Example rule ${n}`,
				notes: "Example new rule",
			};
			const response = await write("/rules", input);
			assert.equal(response.status, 201);
			const { item_id, ...fields } = z
				.object({ item_id: z.uuid() })
				.passthrough()
				.parse(await response.json());
			const {
				rows: [saved],
			} = await db.query(
				`select i.kind, i.private_to_user_id, r.status, r.gate_on, r.last_checked_on::text,
					s.locator, s.observed_on::text, knowledge_business_day()::text as today, t.topic
				from knowledge_item i join knowledge_revision r on r.item_id = i.id
				join knowledge_source s using (item_id, version)
				join knowledge_revision_topic t using (item_id, version)
				where i.id = $1`,
				[item_id],
			);
			assert.deepEqual(fields, {
				version: 1,
				title: input.title,
				notes: input.notes,
				topic,
				effective_on: saved.today,
				is_private: !shared,
			});
			assert.deepEqual(saved, {
				kind,
				private_to_user_id: shared ? null : id(1),
				status: "approved",
				gate_on: topic === "marketing_claims" ? ["marketing_post"] : [],
				last_checked_on: saved.today,
				observed_on: saved.today,
				today: saved.today,
				locator: "marketing-brain",
				topic,
			});
			const replay = await write("/rules", input);
			assert.equal(replay.status, 201);
			assert.deepEqual(await replay.json(), {
				...fields,
				item_id,
				replayed: true,
			});
			const hiddenReplay = await write("/rules", input, "partner_b");
			assert.equal(hiddenReplay.status, 409);
			assert.deepEqual(
				brainBody
					.parse(await (await read("partner_b")).json())
					.knowledge.some((row) => row.item_id === item_id),
				shared,
			);
		}
	});

	test("a Brain claim rule reaches the drafting guidance and stales a pinned draft when added, edited or retired", async () => {
		const post = id(400);
		const asJob = async (statement: string, values: string[]) => {
			await db.query("begin; set local engine.job = 'old_system'");
			try {
				await db.query(statement, values);
				await db.query("commit");
			} catch (error) {
				await db.query("rollback");
				throw error;
			}
		};
		const guidance = async () => {
			const response = await intake.request(
				`/marketing-guidance?post_id=${post}`,
				{},
				{ DATABASE_WRITER: { connectionString } },
			);
			return { status: response.status, body: await response.json() };
		};
		const pin = async () => {
			const response = await intake.request(
				`/marketing-guidance?owner=partner_a&account=${id(4)}&platform=linkedin&format=text`,
				{},
				{ DATABASE_WRITER: { connectionString } },
			);
			const { hash, entries } = z
				.object({
					hash: z.hash("sha256"),
					entries: z.array(z.object({ item_id: z.string() })),
				})
				.parse(await response.json());
			await asJob("update post set guidance_hash = $2 where id = $1", [
				post,
				hash,
			]);
			return entries.map(({ item_id }) => item_id);
		};
		await asJob(
			`insert into post (id, social_account_id, platform, format, status, external_publisher, approval_reasons, scheduled_at)
			values ($1, $2, 'linkedin', 'text', 'drafted', 'blotato', array['quality_warning'], now() + interval '2 hours')`,
			[post, id(4)],
		);
		await pin();
		assert.equal((await guidance()).status, 200);

		const created = await write("/rules", {
			idempotency_key: id(401),
			topic: "marketing_claims",
			title: "Example claim rule",
			notes: "Example claim text",
		});
		assert.equal(created.status, 201);
		const { item_id } = z
			.object({ item_id: z.uuid() })
			.parse(await created.json());
		assert.deepEqual(await guidance(), {
			status: 409,
			body: { error: "guidance_changed" },
		});
		assert.ok((await pin()).includes(item_id));
		assert.equal((await guidance()).status, 200);

		assert.equal(
			(await edit(item_id, 402, 1, "Example edited claim rule")).status,
			200,
		);
		assert.equal((await guidance()).status, 409);
		assert.ok((await pin()).includes(item_id));

		assert.equal((await decide(item_id, 403, 2, "retire")).status, 200);
		assert.equal((await guidance()).status, 409);
		assert.equal((await pin()).includes(item_id), false);
	});

	test("guidance leaves out company rules scoped to some deal kinds or to any other selector", async () => {
		const scoped = async (n: number, selectors: string) => {
			const item = id(n);
			await db.query(`begin; set local engine.user_id = '${id(1)}';
				insert into knowledge_item (id, kind) values ('${item}', 'company_rule');
				insert into knowledge_revision (item_id, title, notes, gate_on) values
					('${item}', 'Example scoped claim', 'Example notes', array['marketing_post']);
				insert into knowledge_revision_topic (item_id, version, topic) values ('${item}', 1, 'marketing_claims');
				${selectors}
				insert into knowledge_source (item_id, version, locator) values ('${item}', 1, 'Example source');
				select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
				select decide_knowledge_revision('${item}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
				commit`);
			return item;
		};
		const some = await scoped(
			404,
			`insert into knowledge_scope (item_id, version, deal_kind) values ('${id(404)}', 1, 'lease');`,
		);
		const every = await scoped(
			405,
			`insert into knowledge_scope (item_id, version, deal_kind) select '${id(405)}', 1, slug from deal_kind;`,
		);
		const narrowed = await scoped(
			406,
			`insert into knowledge_scope (item_id, version, deal_kind, concept) select '${id(406)}', 1, slug, 'renewal_posture' from deal_kind;`,
		);
		await db.query("begin; set local engine.job = 'intake'");
		try {
			const { rows } = await db.query(
				"select item_id from jsonb_to_recordset(marketing_guidance($1)) as r(item_id uuid)",
				[id(4)],
			);
			const found = rows.map(({ item_id }) => item_id);
			assert.equal(found.includes(every), true);
			assert.equal(found.includes(some), false);
			assert.equal(found.includes(narrowed), false);
		} finally {
			await db.query("rollback");
		}
	});

	test("draft and proposed edits append versions, retain topics and sources, and replay", async () => {
		for (const [n, status, source] of [
			[120, "draft", false],
			[123, "proposed", true],
		] as const) {
			const item = await createDraft({
				item: n,
				topics: ["marketing_playbook", "marketing_voice"],
				title: "Example prior",
				status,
				source,
			});
			const title = "Example replacement";
			const response = await edit(item, n + 1, 1, title);
			assert.equal(response.status, 200);
			const saved = {
				item_id: item,
				version: 2,
				status,
				title,
				notes: `Notes for ${title}`,
				effective_on: null,
			};
			assert.deepEqual(await response.json(), saved);
			assert.deepEqual(await (await edit(item, n + 1, 1, title)).json(), {
				...saved,
				replayed: true,
			});
			const stale = await edit(item, n + 2, 1, "Example stale text");
			assert.equal(stale.status, 409);
			assert.equal(await errorCode(stale), "version_conflict");
			const { rows } = await db.query(
				`select version, status, title,
					array(select topic from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version) order by topic) as topics,
					array(select locator from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version) order by locator, id) as sources
				from knowledge_revision r where item_id = $1 order by version`,
				[item],
			);
			const topics = ["marketing_playbook", "marketing_voice"];
			const original = source ? ["https://example.invalid/guide"] : [];
			assert.deepEqual(rows, [
				{
					version: 1,
					status: status === "proposed" ? "declined" : "draft",
					title: "Example prior",
					topics,
					sources: original,
				},
				{
					version: 2,
					status,
					title,
					topics,
					sources: source ? original : ["marketing-brain"],
				},
			]);
		}
	});

	test("an approved edit preserves metadata, scope and sources, and retire hides the rule without deleting history", async () => {
		await db.query(`begin; set local engine.user_id = '${id(1)}';
			insert into knowledge_item (id, kind) values ('${id(130)}', 'company_rule');
			insert into knowledge_revision (item_id, title, notes, gate_on) values
				('${id(130)}', 'Example claim', 'Example notes', array['marketing_post']);
			insert into knowledge_revision_topic (item_id, version, topic) values
				('${id(130)}', 1, 'marketing_claims'), ('${id(130)}', 1, 'marketing_visuals');
			insert into knowledge_scope (item_id, version, deal_kind, concept) values
				('${id(130)}', 1, 'lease', 'renewal_posture'), ('${id(130)}', 1, 'purchase', null);
			insert into knowledge_source (item_id, version, locator, observed_on) values
				('${id(130)}', 1, 'Example first source', knowledge_business_day() - 2),
				('${id(130)}', 1, 'Example second source', null);
			select decide_knowledge_revision('${id(130)}', 1, 'draft', 'proposed');
			select decide_knowledge_revision('${id(130)}', 1, 'proposed', 'approved', knowledge_business_day() - 1, knowledge_business_day());
			commit`);
		const item = id(130);
		const edited = await edit(item, 131, 1, "Example updated claim");
		assert.equal(edited.status, 200);
		const {
			rows: [{ today }],
		} = await db.query("select knowledge_business_day()::text as today");
		assert.deepEqual(await edited.json(), {
			item_id: item,
			version: 2,
			status: "approved",
			title: "Example updated claim",
			notes: "Notes for Example updated claim",
			effective_on: today,
		});
		const stale = await decide(item, 132, 1, "retire");
		assert.equal(stale.status, 409);
		const retired = await decide(item, 133, 2, "retire");
		assert.equal(retired.status, 200);
		const expected = { item_id: item, version: 3, status: "retired" };
		assert.deepEqual(await retired.json(), expected);
		assert.deepEqual(await (await decide(item, 133, 2, "retire")).json(), {
			...expected,
			replayed: true,
		});
		const { rows } = await db.query(
			`select version, status, title, gate_on, effective_on::text, last_checked_on::text,
				array(select topic from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version) order by topic) as topics,
				array(select jsonb_build_array(deal_kind, concept) from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version) order by deal_kind, id) as scopes,
				array(select jsonb_build_array(locator, observed_on) from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version) order by locator, id) as sources
			from knowledge_revision r where item_id = $1 order by version`,
			[item],
		);
		assert.deepEqual(rows.slice(1), [
			{
				...rows[0],
				version: 2,
				status: "approved",
				title: "Example updated claim",
				effective_on: today,
				last_checked_on: today,
			},
			{
				...rows[0],
				version: 3,
				status: "retired",
				title: "Example updated claim",
				effective_on: today,
				last_checked_on: today,
			},
		]);
		const brain = brainBody.parse(await (await read("partner_a")).json());
		assert.equal(
			brain.knowledge.some((row) => row.item_id === item),
			false,
		);
		assert.equal(
			brain.pending.some((row) => row.item_id === item),
			false,
		);
	});

	test("private and nonmarketing revisions are unavailable to edit and decision routes", async () => {
		const voice = await createDraft({
			item: 140,
			topics: ["marketing_voice"],
			title: "Example Voice B",
			owner: 2,
		});
		const other = await createDraft({
			item: 141,
			topics: [],
			title: "Example unrelated draft",
		});
		for (const [index, item] of [voice, other, id(142)].entries()) {
			const edited = await edit(item, 143 + index, 1, "Example changed");
			const decided = await decide(item, 146 + index, 1, "approve");
			for (const response of [edited, decided]) {
				assert.equal(response.status, 404);
				assert.equal(await errorCode(response), "not_found");
			}
		}
		assert.equal(
			(await edit(voice, 149, 1, "Example Voice B updated", "partner_b"))
				.status,
			200,
		);
	});

	test("approve and decline settle draft and proposed revisions in one request", async () => {
		for (const [n, status, decision, result] of [
			[151, "draft", "approve", "approved"],
			[153, "draft", "decline", "declined"],
			[155, "proposed", "approve", "approved"],
			[157, "proposed", "decline", "declined"],
		] as const) {
			const item = await createDraft({
				item: n,
				topics: ["marketing_visuals"],
				title: `Example decision ${n}`,
				status,
			});
			const response = await decide(item, n + 1, 1, decision);
			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), {
				item_id: item,
				version: 1,
				status: result,
			});
			const brain = brainBody.parse(await (await read("partner_a")).json());
			assert.equal(
				brain.knowledge.some((row) => row.item_id === item),
				result === "approved",
			);
			assert.equal(
				brain.pending.some((row) => row.item_id === item),
				false,
			);
		}
		const ineligible = await decide(id(151), 159, 1, "decline");
		assert.equal(ineligible.status, 409);
		assert.equal(await errorCode(ineligible), "version_conflict");
	});

	test("concurrent edits to the same shared base can only append once", async () => {
		const item = await createDraft({
			item: 160,
			topics: ["marketing_playbook"],
			title: "Example shared draft",
		});
		const responses = await Promise.all([
			edit(item, 161, 1, "Example Partner A edit"),
			edit(item, 162, 1, "Example Partner B edit", "partner_b"),
		]);
		assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
		const { rows } = await db.query(
			"select version from knowledge_revision where item_id = $1 order by version",
			[item],
		);
		assert.deepEqual(rows, [{ version: 1 }, { version: 2 }]);
	});

	test("generated voice lessons can be approved under the existing revision rules", async () => {
		const item_id = id(170);
		await db.query(`begin; set local engine.user_id = '${id(1)}';
			insert into knowledge_item (id, kind, private_to_user_id) values ('${item_id}', 'lesson', '${id(1)}');
			insert into knowledge_revision (item_id, title, notes, import_key) values
				('${item_id}', 'Example generated voice lesson', 'Example lesson text', 'marketing:generated:edit:${id(1)}:1');
			insert into knowledge_revision_topic (item_id, version, topic) values ('${item_id}', 1, 'marketing_voice');
			insert into knowledge_source (item_id, version, locator) values ('${item_id}', 1, 'Example post review');
			select decide_knowledge_revision('${item_id}', 1, 'draft', 'proposed');
			commit`);
		const edited = await edit(item_id, 171, 1, "Example rewritten lesson");
		assert.equal(edited.status, 422);
		assert.equal(await errorCode(edited), "revision_read_only");
		const approved = await decide(item_id, 172, 1, "approve");
		assert.equal(approved.status, 200);
		assert.deepEqual(await approved.json(), {
			item_id,
			version: 1,
			status: "approved",
		});
		const retired = await decide(item_id, 173, 1, "retire");
		assert.equal(retired.status, 422);
		assert.equal(await errorCode(retired), "revision_read_only");
	});

	test("an approved edit retains lender measure, range, vendor and expiry", async () => {
		const item = id(180);
		await db.query(`begin; set local engine.user_id = '${id(1)}';
			insert into knowledge_item (id, kind) values ('${item}', 'lender_term');
			insert into knowledge_revision (item_id, title, notes, measure, unit, amount, upper_amount,
				vendor_party_id, loan_program, expires_on)
			values ('${item}', 'Example loan term', 'Example lender program', 'loan_term', 'months', 60, 84,
				'${id(6)}', 'Example Program', knowledge_business_day() + 10);
			insert into knowledge_revision_topic (item_id, version, topic) values ('${item}', 1, 'marketing_visuals');
			insert into knowledge_source (item_id, version, locator) values ('${item}', 1, 'Example lender guide');
			select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
			select decide_knowledge_revision('${item}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
			commit`);
		assert.equal(
			(await edit(item, 181, 1, "Example updated term")).status,
			200,
		);
		const { rows } = await db.query(
			`select measure, unit, amount, upper_amount, vendor_party_id, loan_program, expires_on
			from knowledge_revision where item_id = $1 order by version`,
			[item],
		);
		assert.equal(rows.length, 2);
		assert.deepEqual(rows[1], rows[0]);
	});

	test("editing a shared proposal with a hidden source preserves the proposal and its source", async () => {
		const item = id(190);
		const activity = id(191);
		await db.query(`begin;
			set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values ('${activity}', 'email', statement_timestamp());
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity}', 'message@example.test', 'sender@example.test', 'Example source', 'Example text');
			insert into activity_about (activity_id, party_id) values ('${activity}', '${id(6)}');
			insert into email_mailbox (activity_id, user_id) values ('${activity}', '${id(1)}');
			set local engine.job = '';
			set local engine.user_id = '${id(1)}';
			insert into knowledge_item (id, kind) values ('${item}', 'playbook');
			insert into knowledge_revision (item_id, title, notes) values ('${item}', 'Example sourced rule', 'Example notes');
			insert into knowledge_revision_topic (item_id, version, topic) values ('${item}', 1, 'marketing_playbook');
			insert into knowledge_source (item_id, version, activity_id) values ('${item}', 1, '${activity}');
			select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
			commit`);
		const response = await edit(
			item,
			192,
			1,
			"Example replacement",
			"partner_b",
		);
		assert.equal(response.status, 409);
		assert.equal(await errorCode(response), "hidden_rows");
		const { rows } = await db.query(
			`select r.version, r.status, s.activity_id from knowledge_revision r
			join knowledge_source s using (item_id, version)
			where r.item_id = $1 order by r.version, s.id`,
			[item],
		);
		assert.deepEqual(rows, [
			{ version: 1, status: "proposed", activity_id: activity },
		]);
		assert.equal((await edit(item, 193, 1, "Example replacement")).status, 200);
	});
});
