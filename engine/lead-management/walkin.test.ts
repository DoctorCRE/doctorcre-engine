import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { LeadProfile } from "../../shared/lead-management-wire.ts";
import { approveDocWork, listReadyDocWork } from "../doc-work-decisions.ts";
import { nextTransaction } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import { buildWeeklyDocList } from "../opportunities/doc-weekly.ts";
import {
	weeklyFixture as f,
	opportunityDatabase,
} from "../opportunities/fixture.ts";
import { copyTest } from "../test-copy.ts";
import { leadManagement } from "./routes.ts";
import { officeVisitPlan } from "./walkin.ts";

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

test("approved weekly stops show Home's Field Notes and respect the partner’s MX-only setting", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	await db.query(`
		set engine.user_id = '${f.avery}';
		insert into lead_outreach_control(owner_user_id, allow_mx_only) values ('${f.avery}', false);
		insert into candidate(id, source, source_key, name, qualification, source_row, status, promoted_party_id) values
			('${key(91)}','fixture','new','Example New','Matched',
				'{"email":"new@example.test","address":"1 Example Way","city":"Destin","state":"FL"}','unreviewed',null),
			('${key(92)}','fixture','lead','Example Lead','Matched',
				'{"address":"2 Example Way"}','promoted','${f.emerald}'),
			('${key(93)}','fixture','other','Example Other','Matched',
				'{"play_category":"lease_renewal","email":"other@example.test","address":"3 Example Way","city":"Destin","state":"FL"}','unreviewed',null);
		insert into candidate_signal(candidate_id,source_id,signal_kind,signal_date,summary,source_url,payload)
		values ('${key(91)}','fixture-lead','registry_update','2026-12-12','New office','https://example.test/registry','{}');
		insert into party_email(party_id,address,label,is_primary) values ('${f.emerald}','lead@example.test','work',true);
		insert into candidate_email_check(email,status,provider,checked_at)
		select email,'mx_ok','fixture','2026-12-01' from unnest(array['new@example.test','lead@example.test','other@example.test']) email;
	`);
	const list = await buildWeeklyDocList(
		connectionString,
		"avery",
		new Date(f.at),
	);
	const oneCity = "• Example New\n• 1 Example Way, Destin, FL\n• New office";
	await db.query(
		`
		update doc_work w set state='ready', finished_at=now(),
			why_now = case when e.record_id = $1 then $2 else w.why_now end
		from doc_event e where e.id = w.event_id and w.state='queued'
	`,
		[key(91), oneCity.replace("Destin, FL", "DESTIN, Destin, FL")],
	);
	const expected = new Map<string, string>();
	await nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user: "avery" });
		const { items } = await listReadyDocWork(tx);
		for (const [id, record] of [
			[key(91), key(91)],
			[key(92), f.emerald],
		] as const) {
			const touch = list.queued.find((item) => item.id === record);
			assert.equal(touch?.channel, "walk_in", record);
			const work = items.find((item) => item.record_id === record);
			assert.ok(work);
			expected.set(id, id === key(91) ? oneCity : touch.why_now);
			assert.equal(work.why_now, expected.get(id));
			await approveDocWork(tx, {
				id: work.id,
				version: work.version,
				idempotency_key: crypto.randomUUID(),
				step_edits: [],
				draft_edits: [],
			});
		}
	});
	const plan = () =>
		nextTransaction(connectionString, "job", async (tx) => {
			await stampNextSave(tx, { user: "avery" });
			return officeVisitPlan(tx, {
				day: f.week,
				q: "",
				hours: [91, 92, 93].map((n) => hours(n, "09:00", "11:00")),
			});
		});
	const checkStops = async (notes: Map<string, string>) => {
		const { offices, routes } = await plan();
		for (const stops of [offices, routes.flatMap((route) => route.stops)]) {
			assert.deepEqual(
				new Map(stops.map((stop) => [stop.id, stop.field_notes])),
				notes,
			);
		}
	};
	await checkStops(expected);
	await db.query("update lead_outreach_control set allow_mx_only = true");
	await checkStops(new Map());
	await db.query(`
		update lead_outreach_control set allow_mx_only = false;
		update candidate_email_check set status = 'verified';
	`);
	await checkStops(new Map());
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
