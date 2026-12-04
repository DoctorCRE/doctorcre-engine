import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import type { DatabaseEnv } from "../reader.ts";
import { useFixturePartners } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApi } from "../worker.ts";

const id = (n: number) =>
	`21341300-0000-4000-8000-${String(n).padStart(12, "0")}`;
const path = "/api/engine/marketing/brain";
const week = "2025-01-20";
const brainBody = z.strictObject({
	week_start: z.string(),
	averages: z.json(),
	knowledge: z.json(),
});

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

describe("brain on the partner door", () => {
	const { db, setup, cleanup, request } = doorTest();
	const read = (user: string) =>
		request({ user }, `${path}?week=${week}`, { method: "GET" });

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
		await useFixturePartners(db);
		await db.query(`
			begin;
			set local engine.job = 'intake';
			insert into party (id, kind, name) values
				('${id(1)}', 'person', 'Example Partner A'),
				('${id(2)}', 'person', 'Example Partner B'),
				('${id(3)}', 'person', 'Example Staff'),
				('${id(6)}', 'company', 'Example Lender');
			insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
			insert into party_role (party_id, role) values ('${id(6)}', 'vendor');
			insert into vendor_loan_program (party_id, loan_program) values ('${id(6)}', 'Example Program');
			insert into app_user (id, slug) values
				('${id(1)}', 'partner_a'), ('${id(2)}', 'partner_b'), ('${id(3)}', 'example_staff');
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
		) => ({
			item_id: id(item),
			version,
			title,
			notes: `Notes for ${title}`,
			topic,
			is_private,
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
		assert.deepEqual(brainBody.parse(await a.json()).knowledge, [
			...shared,
			knowledge(45, 1, "Example Voice A", "marketing_voice", true),
		]);
		const b = await read("partner_b");
		assert.equal(b.status, 200);
		assert.deepEqual(brainBody.parse(await b.json()).knowledge, [
			...shared,
			knowledge(49, 1, "Example Voice B", "marketing_voice", true),
		]);
	});

	test("brain refuses a signed-in non-partner", async () => {
		const response = await read("example_staff");
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "unknown_owner" });
	});
});
