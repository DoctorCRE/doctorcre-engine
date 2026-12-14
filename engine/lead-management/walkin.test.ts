import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { LeadProfile } from "../../shared/lead-management-wire.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { leadManagement } from "./routes.ts";
import type { officeVisitPlan } from "./walkin.ts";

type Plan = Awaited<ReturnType<typeof officeVisitPlan>>;

const key = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = "2030-04-23";
const visitedAt = "2030-04-22T18:00:00Z";

async function fixture(t: TestContext) {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into party (id, name, kind) values ('${key(10)}', 'Example Partner', 'person'), ('${key(11)}', 'Example Held Contact', 'person');
		insert into app_user (id, slug, is_account_partner) values ('${key(10)}', 'example_partner', true);
		insert into party_phone (party_id, number, label) values ('${key(11)}', '+18505550119', 'work');
		insert into do_not_contact (party_id, reason, until_date) values ('${key(11)}', 'Example hold', '2090-01-01');
		insert into candidate_email_check (email, status, provider, checked_at) values
			('failed@example.test', 'invalid', 'Example check', now()),
			('ready@example.test', 'verified', 'Example check', now());
	`);
	for (const [n, fields] of [
		[1, { email: "failed@example.test" }],
		[2, {}],
		[3, {}],
		[4, { city: "Example Elsewhere", county: "Example Other" }],
		[5, { email: "ready@example.test" }],
		[6, { phone: "+18505550119" }],
		[7, { address: null }],
		[8, { email: null }],
		[9, {}],
		[10, { email: "unverified@example.test" }],
	] as const) {
		await database.db.query(
			`insert into candidate (id, source, source_key, name, qualification, source_row)
			values ($1::uuid, 'costar-lease-csv', $1::uuid::text, $2, 'Example lease', $3)`,
			[
				key(n),
				`Example Office ${n}`,
				{
					play_category: "lease_renewal",
					city: "Example City",
					county: "Example County",
					state: "FL",
					address: `${n} Example Lane`,
					...fields,
				},
			],
		);
	}
	await database.db.query(
		"update candidate set status = 'suppressed', reason = 'do_not_contact' where id = $1",
		[key(9)],
	);
	const router = new Hono<NextSaveEnv>();
	router.use("*", async (c, next) => {
		c.set("partner", { slug: "example_partner", display: "Example Partner" });
		await next();
	});
	router.route("/", leadManagement);
	const binding = { connectionString: database.connectionString };
	async function request<Result = unknown>(
		path: string,
		value?: object,
		status = 200,
	) {
		const response = await router.request(
			`/lead-management${path}`,
			value && {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(value),
			},
			{ DATABASE: binding, DATABASE_WRITER: binding },
		);
		assert.equal(response.status, status, await response.clone().text());
		return response.json<Result>();
	}
	return { request, db: database.db };
}

const hours = (n: number, opens: string, closes: string) => ({
	candidate_id: key(n),
	opens,
	closes,
});

test("office visit plans use verified hours and omit contacts on hold or with usable email", async (t) => {
	const { request } = await fixture(t);
	const plan = await request<Plan>("/walk-ins/plan", {
		day,
		hours: [
			hours(1, "09:00", "11:00"),
			hours(2, "10:00", "12:00"),
			hours(3, "13:00", "15:00"),
			hours(4, "10:00", "12:00"),
			hours(5, "10:00", "12:00"),
			hours(6, "10:00", "12:00"),
			hours(9, "10:00", "12:00"),
		],
	});
	assert.deepEqual(
		plan.routes.map((route) => route.stops.map((stop) => stop.id)),
		[[key(1), key(2)], [key(3)], [key(4)]],
	);
	assert.equal(plan.routes[0]?.opens, "10:00");
	assert.equal(plan.routes[0]?.closes, "11:00");
	assert.equal(plan.routes[0]?.corridor, "Example City, FL");
	assert.match(plan.checklist.join(" "), /lease/i);
	assert.match(plan.questions.join(" "), /who.*lease/i);
	assert.deepEqual(
		plan.offices.map((office) => office.id),
		[1, 2, 3, 4, 8, 10].map(key),
	);
	assert.deepEqual(
		plan.research.map((office) => office.id),
		[key(7)],
	);
	const grid = await request<{
		candidates: Pick<LeadProfile, "id" | "action_channel">[];
	}>("/candidates?action_channel=walk_in");
	assert.equal(
		grid.candidates.find((office) => office.id === key(1))?.action_channel,
		"walk_in",
	);
	assert.equal(
		(await request<LeadProfile>(`/profile/${key(1)}`)).action_channel,
		"walk_in",
	);
});

test("welcomed follow-up is drafted once, bad addresses go to research, and refusals suppress contact", async (t) => {
	const { request, db } = await fixture(t);
	const log = (n: number, outcome: string, welcomed: boolean) => ({
		id: key(20 + n),
		candidate_id: key(n),
		visited_at: visitedAt,
		outcome,
		welcomed,
		next_visit_on: day,
	});
	const welcome = log(1, "met_office_mgr", true);
	await request("/walk-ins", { ...welcome, id: undefined }, 400);
	const [first, replay] = await Promise.all([
		request<{ id: string }>("/walk-ins", welcome),
		request<{ id: string }>("/walk-ins", welcome),
	]);
	assert.equal(first.id, key(21));
	assert.deepEqual(first, replay);
	await request("/walk-ins", log(2, "left_materials", false));
	await request("/walk-ins", log(3, "wrong_address", true));
	await request("/walk-ins", log(4, "not_interested", true));
	assert.deepEqual(
		(
			await db.query(
				`select id, next_visit_on::text from lead_walkin_log order by id`,
			)
		).rows,
		[
			{ id: key(21), next_visit_on: day },
			...[22, 23, 24].map((n) => ({ id: key(n), next_visit_on: null })),
		],
	);
	assert.equal(
		(await request<LeadProfile>(`/profile/${key(4)}`)).do_not_contact,
		true,
	);
	assert.equal(
		(await request<LeadProfile>(`/profile/${key(3)}`)).action_channel,
		"research",
	);
	const plan = await request<Plan>("/walk-ins/plan", {
		day,
		hours: [hours(3, "09:00", "11:00"), hours(4, "09:00", "11:00")],
	});
	assert.deepEqual(plan.routes, []);
	assert.deepEqual(
		plan.offices
			.filter((office) => office.follow_up)
			.map((office) => office.id),
		[key(1)],
	);
	assert.ok(plan.research.some((office) => office.id === key(3)));
	assert.ok(
		![...plan.offices, ...plan.research].some((office) => office.id === key(4)),
	);
});
