import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import {
	parseCalendarList,
	readCalendarList,
	readNextCalendarDates,
} from "./deals/calendar.ts";
import { homeStepCopy, homeTaskCategory, stepCopy } from "./home-steps.ts";
import { homeTitle, stripHomeTitlePrefixes } from "./home-title.ts";
import { askScenario, partners } from "./relationships/ask.test-support.ts";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";

const longInstruction =
	"Confirm the accessibility requirements for the proposed suite with the landlord and ask for the revised drawing in writing.";
const longUrl = `https://example.test/plan?Next=${"a".repeat(100)}`;
const noNames = new Map();
const names = new Map([
	["C-013", { text: "Example Clinic", url: "/relationships?node=party:1" }],
]);

test("Home review titles keep the action and its identifying details", () => {
	for (const [kind, target, detail, title] of [
		["next_step", "Example Dental", "", "Follow-up — Example Dental"],
		["file_to_deal", "Pat Example", "", "File Pat Example's email"],
		["possible_new_deal", "Pat Example", "", "File Pat Example's email"],
		[
			"phase_move",
			"Example Dental",
			"Negotiating",
			"Move Example Dental to Negotiating",
		],
		["phase_move", "Example Dental", "", "Phase change — Example Dental"],
		["new_lead", "Example Dental", "", "Add lead — Example Dental"],
		["email_lead", "Pat Example", "", "Add lead — Pat Example"],
		[
			"lead_stage_move",
			"Example Dental",
			"Qualified",
			"Move Example Dental to Qualified",
		],
		["lead_stage_move", "Example Dental", "", "Lead stage — Example Dental"],
		["log_call", "Example Dental", "", "Call note — Example Dental"],
		["next_step_done", "Example Dental", "", "Step done? Example Dental"],
		["checklist", "Example Dental", "", "Checklist — Example Dental"],
		[
			"tour_feedback",
			"Example Dental",
			"Sample Suite",
			"Tour feedback — Sample Suite (Example Dental)",
		],
		["tour_feedback", "", "Sample Suite", "Tour feedback — Sample Suite"],
		["tour_feedback", "Example Dental", "", "Tour feedback — Example Dental"],
		[
			"reply_pending",
			"Pat Example",
			"Example Dental",
			"Reply to Pat Example about Example Dental",
		],
		["reply_failed", "Pat Example", "", "Reply failed — Pat Example"],
		[
			"reply_scheduled",
			"Pat Example",
			"Example Dental",
			"Scheduled: reply to Pat Example about Example Dental",
		],
		[
			"reply_approved",
			"Pat Example",
			"Example Dental",
			"Sending: reply to Pat Example about Example Dental",
		],
		[
			"reply_sent",
			"Pat Example",
			"Example Dental",
			"Sent: reply to Pat Example about Example Dental",
		],
	] as const) {
		assert.equal(homeTitle(kind, target, detail), title, kind);
	}
});

test("Home keeps review titles within 90 characters and strips legacy prefixes", () => {
	const target = "e\u0301".repeat(78);
	assert.equal(homeTitle("next_step", target), `Follow-up — ${target}`);
	assert.equal(homeTitle("next_step", `${target}e`), "Proposed follow-up");
	assert.equal(homeTitle("file_to_deal", "Pat…"), "File email");
	assert.equal(homeTitle("possible_new_deal", "Email from Pat"), "File email");
	assert.equal(
		homeTitle("phase_move", "Example Dental", target),
		"Phase change — Example Dental",
	);
	assert.equal(
		stripHomeTitlePrefixes(
			"HOLD — Review follow-up: JOE DECIDE: Send $250 by Friday",
		),
		"Send $250 by Friday",
	);
});

test("Home step evidence keeps the source, setter or date, and available call details", () => {
	const step = {
		what: "Send $250 to Example Dental by Friday",
		item_title: null,
		context_label: null,
		status: "open",
		due_on: null,
		hold_until: null,
		call_at: null,
		call_contact: null,
	};
	const activity = { today: "2026-11-18", contacts: [] };
	const evidence = {
		call_quote: null,
		call_summary: null,
		created_at: "2026-11-17",
		set_by: null,
		source_kind: null,
		source_evidence: null,
		source_at: null,
	};
	assert.deepEqual(
		homeStepCopy(
			step,
			{
				...evidence,
				source_kind: "email",
				source_at: "2026-11-18T05:30:00Z",
				source_evidence: "Re: Fwd: LOI timing",
			},
			noNames,
			activity,
		),
		{ title: step.what, why: "LOI timing. Email yesterday." },
	);
	assert.equal(
		homeStepCopy(
			step,
			{ ...evidence, set_by: "Pat Example" },
			noNames,
			activity,
		).why,
		"Set by Pat Example.",
	);
	assert.equal(
		homeStepCopy(step, evidence, noNames, activity).why,
		"Set Nov 17, 2026.",
	);
	const move = homeStepCopy(
		{ ...step, what: longInstruction },
		evidence,
		noNames,
		activity,
		undefined,
		"Deals",
	);
	assert.equal(move.title, "Confirm the accessibility requirements");
	assert.ok(move.why.startsWith(longInstruction));
	assert.equal(
		homeStepCopy(
			{ ...step, call_at: "2026-11-17" },
			evidence,
			noNames,
			activity,
		).why,
		"Call yesterday. No call details.",
	);
	assert.equal(
		homeStepCopy(
			{
				...step,
				call_at: "2026-11-18T06:00:00Z",
				call_contact: "Other Example",
			},
			{ ...evidence, call_summary: "Budget approved." },
			noNames,
			{ ...activity, today: "2026-11-25" },
		).why,
		"Budget approved. Call with Other Example on Nov 18.",
	);
});

for (const [scenario, item_title, what, title, instruction = what] of [
	["a saved title", " Send the plan ", longInstruction, "Send the plan"],
	["blank saved title", "  ", "Check the suite.", "Check the suite.", null],
	[
		"a short instruction",
		null,
		"Call the office | Ask for Pat",
		"Call the office | Ask for Pat",
		null,
	],
	[
		"a saved title that matches its instruction",
		"Send the plan",
		"Send the plan",
		"Send the plan",
		null,
	],
	[
		"a long single sentence",
		null,
		longInstruction,
		"Confirm the accessibility requirements for the proposed suite with the landlord and ask…",
	],
	["a long URL with a query string", null, `Review ${longUrl}`, "Review…"],
	["an empty display instruction", null, "C-026", "Next step", null],
	[
		"a short URL",
		null,
		"Read https://example.test/plan?a=b",
		"Read https://example.test/plan?a=b",
		null,
	],
	["a long word", null, "e\u0301".repeat(91), `${"e\u0301".repeat(89)}…`],
	[
		"an automatic vendor check-in",
		null,
		"Relationship touch — V-ABC-001 Example Supply. 90-day vendor cadence.",
		"Check in with Example Supply (vendor)",
		null,
	],
	[
		"an automatic client check-in",
		null,
		"Relationship touch: Example Clinic. 60-day client cadence.",
		"Check in with Example Clinic (client)",
		null,
	],
	[
		"an automatic check-in without a cadence",
		null,
		"Nurture touch — Example Place",
		"Check in with Example Place",
		null,
	],
	[
		"a saved title on an automatic check-in",
		"Call Pat",
		"Relationship touch — Example Contact. 90-day contact cadence.",
		"Call Pat",
		"Check in with Example Contact (contact)",
	],
] as const) {
	test(`shows distinct heading and body text for ${scenario}`, () => {
		assert.deepEqual(stepCopy({ what, item_title }, noNames), {
			title,
			instruction,
		});
	});
}

for (const opening of [
	"Confirm by Fri. Nov 27 and",
	"Call at 9 a.m. Central and",
	"Call at 202. 555. 0142 and",
	"Use https://example.test/plan? and",
	"Send the plan. then",
]) {
	test(`shortens a long instruction starting with "${opening}" into its title`, () => {
		const what = `${opening} check the final signed drawing with the site manager before sending the revised plan to the tenant.`;
		const { title, instruction } = stepCopy(
			{ what, item_title: null },
			noNames,
		);
		assert.equal(instruction, what);
		assert.match(title, /…$/);
		assert.ok(what.startsWith(title.slice(0, -1)), title);
		assert.ok([...title].length <= 90, title);
	});
}

for (const url of [
	"https://example.test/C-026/2026-11-27?rev=2",
	"https://example.test/plan(revised)/C-026/2026-11-27?rev=2",
	"/p(a(b))/C-026",
]) {
	test(`a Markdown link keeps its full destination ${url}`, () => {
		assert.deepEqual(
			stepCopy(
				{
					what: `Read [the plan](${url}) before replying`,
					item_title: "Review the plan",
				},
				noNames,
			),
			{
				title: "Review the plan",
				instruction: `Read the plan (${url}) before replying`,
			},
		);
	});
}

for (const what of [
	'Read [the plan](/p(a(b))/C-026 "Reference title") before replying',
	"Read [the plan](/p(a(b))/C-026",
	"Read [the [sample] plan](/p(a(b))/C-026) before replying",
]) {
	test(`preserves the original instruction when the link is unclear: ${what}`, () => {
		assert.deepEqual(
			stepCopy(
				{
					what,
					item_title: "Review the plan",
				},
				noNames,
			),
			{ title: "Review the plan", instruction: what },
		);
	});
}

for (const [scenario, what, title, instruction = null] of [
	[
		"a step a partner wrote with another touch",
		"Final touch: add photos to the listing.",
		"Final touch: add photos to the listing.",
	],
	[
		"a personal touch a partner wrote",
		"Personal touch — send Pat Example a gift card",
		"Personal touch — send Pat Example a gift card",
	],
	[
		"an empty record code",
		"Nurture touch — Example Place (). 45-day client cadence.",
		"Check in with Example Place (client)",
	],
	[
		"a record code after the name",
		"Nurture touch — Example Place (C-099). 45-day client cadence.",
		"Check in with Example Place (client)",
	],
	[
		"a note after the cadence",
		"Relationship touch — Example Supply. 90-day vendor cadence. Ask about renewal.",
		"Check in with Example Supply (vendor)",
		"Ask about renewal",
	],
	[
		"a hyphenated role",
		"Relationship touch — Example Supply. 90-day key-account cadence.",
		"Check in with Example Supply (key-account)",
	],
	[
		"a name that is a known record code",
		"Relationship touch — C-013. 90-day client cadence.",
		"Check in with Example Clinic (client)",
	],
	[
		"a name that is an unknown record code",
		"Relationship touch — C-099. 90-day client cadence.",
		"Check in with an old record (client)",
	],
	[
		"a company and its person",
		"Nurture touch — Example Dental Group. Pat Example (C-013). 60-day client cadence.",
		"Check in with Example Dental Group (client)",
		"Pat Example (Example Clinic)",
	],
	[
		"a title with a period inside the name",
		"Nurture touch — Dr. Pat Example (C-013). 45-day client cadence.",
		"Check in with Dr. Pat Example (client)",
	],
	[
		"cadence wording the template did not write",
		"Relationship touch — Example Supply 90-day vendor cadence",
		"Relationship touch — Example Supply 90-day vendor cadence",
	],
] as const) {
	test(`an automatic check-in reads plainly for ${scenario}`, () => {
		assert.deepEqual(stepCopy({ what, item_title: null }, names), {
			title,
			instruction,
		});
	});
}

test("Home reminders reload saved progress for the exact legacy step and bullet", async () => {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	try {
		const owner = randomUUID();
		const deal = randomUUID();
		const step = randomUUID();
		const copy = randomUUID();
		const bullets = [
			"Read the plan",
			"Read the plan",
			{ date: "2025-02-03", kind: "promised", text: "Confirm the date" },
		];
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
			insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
			insert into app_user (id, slug) values ('${owner}', 'example');
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Step Deal', '${owner}');
			insert into next_step (id, what, deal_id, owner_party_id, item_title, source_ref, item_bullets)
			values ('${step}', 'Read and reply', '${deal}', '${owner}', 'Read plan', 'example:plan', '${JSON.stringify(bullets)}'),
				('${copy}', 'Read and reply', '${deal}', '${owner}', 'Read plan', 'example:plan', '${JSON.stringify(bullets)}'); commit;`);
		const caller = { user: "example" };
		const read = async () => {
			const response = await request(
				caller,
				"home/inbox",
				{ method: "GET" },
				{},
			);
			assert.equal(response.status, 200);
			const body: unknown = await response.json();
			assert.ok(isArguments(body) && Array.isArray(body.items));
			return body.items.filter(isArguments);
		};
		const initial = (await read()).find((item) => item.action_id === step);
		assert.ok(
			initial &&
				Array.isArray(initial.step_items) &&
				initial.step_items.every(isArguments),
		);
		const [, second] = initial.step_items;
		assert.ok(second);
		const path = `next-steps/${step}/items/${second.id}/progress`;
		assert.equal(
			(
				await save(caller, path, {
					idempotency_key: randomUUID(),
					base_version: initial.action_version,
					completed: true,
				})
			)[0],
			200,
		);
		const cards = await read();
		const current = cards.find((item) => item.action_id === step);
		assert.ok(
			current &&
				Array.isArray(current.step_items) &&
				current.step_items.every(isArguments),
		);
		assert.equal(current.tile, "reminders");
		assert.deepEqual(current.item_progress, { completed: 1, total: 3 });
		assert.deepEqual(
			current.step_items.map((item) => item.bullet),
			bullets,
		);
		assert.deepEqual(
			current.step_items.map((item) => item.completed_by_user_id),
			[null, owner, null],
		);
		assert.ok(Number(current.action_version) > Number(initial.action_version));
		assert.deepEqual(
			cards.find((item) => item.action_id === copy)?.item_progress,
			{ completed: 0, total: 3 },
		);
	} finally {
		await cleanup();
	}
});

const untyped = {
	deal_id: null,
	building_deal_id: null,
	property_id: null,
	party_id: null,
	has_vendor_role: false,
	prospect: false,
	source_ref: null,
	what: "Update password",
};

test("Home keeps deal actions in Deals regardless of wording and references", () => {
	const deal = randomUUID();
	for (const target of [
		{ deal_id: deal },
		{ building_deal_id: deal },
		{
			party_id: randomUUID(),
			display_deal: { id: deal, name: "Example Deal" },
		},
	]) {
		for (const what of ["Do not start vendor hunt", "Send the parking study"]) {
			const step = { ...untyped, ...target, what };
			assert.equal(homeTaskCategory(step), "Deals", what);
			const imported = { ...step, source_ref: "vendor_hunt_2" };
			assert.equal(homeTaskCategory(imported), "Deals", what);
		}
	}
});

test("Untyped work stays a Task even with a category in the wording", () => {
	for (const what of [
		"Update password",
		"Marketing: file notes",
		"Knowledge: read notes",
	]) {
		const step = { ...untyped, what };
		assert.equal(homeTaskCategory(step), "Task", what);
	}
});

test("Party roles distinguish leads and clients without guessing from prose", () => {
	const party = { ...untyped, party_id: randomUUID() };
	for (const what of [
		"Review lead paint",
		"First contact",
		"Do not schedule lunch",
	]) {
		const step = { ...party, what };
		assert.equal(homeTaskCategory(step), "Task", what);
		assert.equal(homeTaskCategory({ ...step, prospect: true }), "Leads");
		assert.equal(
			homeTaskCategory({ ...step, party_role: "client" }),
			"Clients",
		);
		assert.equal(
			homeTaskCategory({ ...step, has_vendor_role: true }),
			"Vendor Hunt",
		);
		assert.equal(
			homeTaskCategory({ ...step, has_vendor_role: true, prospect: true }),
			"Vendor Hunt",
		);
		assert.equal(
			homeTaskCategory({ ...step, has_vendor_role: true, vendor_warm: true }),
			"Vendor Nurture",
		);
	}
});

test("A building step without one open deal reads as building work", () => {
	assert.equal(
		homeTaskCategory({ ...untyped, property_id: randomUUID() }),
		"Buildings",
	);
});

test("An explicit vendor purpose chooses the vendor category only for a vendor outside a deal", () => {
	const vendor = { ...untyped, party_id: randomUUID(), has_vendor_role: true };
	for (const vendor_warm of [true, false]) {
		assert.equal(
			homeTaskCategory({ ...vendor, vendor_warm, purpose: "vendor_hunt" }),
			"Vendor Hunt",
		);
		assert.equal(
			homeTaskCategory({ ...vendor, vendor_warm, purpose: "vendor_nurture" }),
			"Vendor Nurture",
		);
	}
	assert.equal(
		homeTaskCategory({ ...vendor, vendor_warm: true, purpose: null }),
		"Vendor Nurture",
	);
	assert.equal(
		homeTaskCategory({ ...vendor, vendor_warm: false, purpose: "fulfill" }),
		"Vendor Hunt",
	);
	const deal = {
		...vendor,
		deal_id: randomUUID(),
		what: "Do not start vendor hunt",
	};
	assert.equal(homeTaskCategory({ ...deal, purpose: "vendor_hunt" }), "Deals");
	const party = { ...untyped, party_id: randomUUID(), what: "Vendor hunt" };
	assert.equal(homeTaskCategory({ ...party, purpose: "vendor_hunt" }), "Task");
});

test("an early lead step uses the established step action and keeps research-only copy", async () => {
	const { leadReminderCopy, stepItemId } = await import("./home-steps.ts");
	const step = leadReminderCopy({
		research_only: true,
		early: {
			label: "Navarre location added",
			href: "https://public.example.test/announcement",
			observed_at: "2026-12-09T16:00Z",
		},
	});
	assert.equal(step.title, "Follow up");
	assert.equal(
		step.why,
		"Surfaced early: Navarre location added Dec 9 · Do not contact · Research only",
	);
	assert.equal(
		stepItemId({ id: "example", call_follow_up: false }),
		"next_action:example",
	);
});

test("an ask opens on Relationships from every Home and Calendar list, whatever role the connector holds", async (t) => {
	const s = await askScenario(t);
	const role = (party: string, slug: string) =>
		s.db.query(
			`insert into party_role (party_id, role, stage) values ('${party}', '${slug}', ${slug === "lead" ? "'new'" : "null"})`,
		);
	const expected = new Map<string, string>();
	for (const [connectorRole, targetRoles, context] of [
		[null, ["lead"], "&context=lead"],
		["client", ["vendor", "client"], "&context=client"],
		["vendor", ["vendor"], "&context=vendor"],
		["lead", [], ""],
	] as const) {
		const { connector, target } = await s.pair();
		if (connectorRole) await role(connector, connectorRole);
		for (const slug of targetRoles) await role(target, slug);
		const { next_step_id } = await s.asked(connector, target);
		expected.set(
			next_step_id,
			`/relationships?node=party:${target}&view=intro${context}`,
		);
	}
	const plainVendor = await s.party("Example Vendor");
	await role(plainVendor, "vendor");
	const plain = randomUUID();
	await s.db.query(`insert into next_step (id, party_id, owner_party_id, what, due_on)
		values ('${plain}', '${plainVendor}', '${partners.joe}', 'Send the plan', '${await s.day()}')`);
	expected.set(
		plain,
		`/relationships?node=party:${plainVendor}&view=ref&context=vendor&step=${plain}`,
	);

	const row = z.looseObject({ open_url: z.string() });
	const get = async <T>(path: string, body: z.ZodType<T>) => {
		const response = await s.request({ user: "joe" }, path, { method: "GET" });
		assert.equal(response.status, 200, path);
		return body.parse(await response.json());
	};
	const links = (
		rows: Record<string, unknown>[],
		key: "id" | "source_id" = "id",
	) => new Map(rows.map((shown) => [String(shown[key]), shown.open_url]));
	const same = (
		surface: string,
		shown: Map<string, unknown>,
		want: Map<string, string> = expected,
	) => assert.deepEqual([...shown].sort(), [...want].sort(), surface);

	const items = z.object({ items: z.array(row) });
	same(
		"Home inbox",
		links((await get("home/inbox", items)).items, "source_id"),
	);
	const dashboard = await get(
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		z.object({ reminders: items }),
	);
	same("Home", links(dashboard.reminders.items, "source_id"));
	const today = await get(
		"home/today",
		z.object({ reminders: z.object({ upcoming: z.array(row) }) }),
	);
	same("Home today", links(today.reminders.upcoming));
	const dates = await s.read(
		(tx) => readNextCalendarDates(tx, partners.joe),
		"joe",
	);
	assert.ok("next_steps" in dates);
	same("Calendar", links(dates.next_steps));
	const input = parseCalendarList(new URLSearchParams());
	assert.ok(!("status" in input));
	const list = await s.read(
		(tx) => readCalendarList(tx, partners.joe, input),
		"joe",
	);
	assert.ok("items" in list);
	same(
		"Calendar List",
		links(list.items),
		new Map(expected).set(plain, `/vendors?record=${plainVendor}`),
	);
	for (const item of list.items)
		assert.equal(Object.hasOwn(item, "ask_target"), false);
});
