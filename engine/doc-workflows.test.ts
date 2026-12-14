import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Hono } from "hono";
import type { DocWorkflowList } from "../shared/doc.ts";
import { docRoutes } from "./doc.ts";
import { copyTest } from "./test-copy.ts";

const path = "/api/engine/doc/workflows";
const owner = randomUUID();
const other = randomUUID();
const nonPartner = randomUUID();
const lead = randomUUID();
const vendor = randomUUID();
const ownEmail = randomUUID();
const otherEmail = randomUUID();
const workflowNotes = `${"Example workflow notes. ".repeat(12)}Check 70% at Example\\North.`;
const fixture = copyTest();
const { db } = fixture;
const doc = docRoutes();
type DocEnv = typeof doc extends Hono<infer Env> ? Env : never;
const app = new Hono<DocEnv & { Bindings: { partnerSlug: string } }>();
app.use("*", (c, next) => {
	c.set("partner", { slug: c.env.partnerSlug, display: "Example Partner" });
	return next();
});
app.route("/api/engine/doc", doc);

function request(
	query = "",
	user = "joe",
	connectionString = fixture.connectionString,
) {
	return app.request(path + query, undefined, {
		DATABASE: { connectionString },
		partnerSlug: user,
	});
}

async function addPartners(database: typeof db) {
	await database.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example One'), ('${other}', 'person', 'Example Two'),
			('${nonPartner}', 'person', 'Example Three');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${other}', 'dell', true), ('${nonPartner}', 'former_partner', false);
		commit;`);
}

function addLaunchRecords() {
	return db.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${lead}', 'person', 'Example Lead', 'referral'), ('${vendor}', 'company', 'Example Vendor', null);
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into activity (id, kind, happened_at) values
			('${ownEmail}', 'email', '2026-03-01T16:00Z'), ('${otherEmail}', 'email', '2026-03-02T16:00Z');
		insert into email (activity_id, message_id, sender, sender_name, subject, body, conversation_id) values
			('${ownEmail}', 'own@example.test', 'host@example.test', 'Example Host', 'Example', 'Example.', '${ownEmail}'),
			('${otherEmail}', 'other@example.test', 'host@example.test', 'Example Host', 'Example', 'Example.', '${otherEmail}');
		insert into email_mailbox (activity_id, user_id) values ('${ownEmail}', '${owner}'), ('${otherEmail}', '${other}');
		insert into activity_about (activity_id, party_id) values ('${ownEmail}', '${lead}'), ('${otherEmail}', '${lead}');
		commit;`);
}

function decide(
	item: string,
	version: number,
	from: "draft" | "proposed",
	to: "proposed" | "approved" | "declined" | "retired",
) {
	return db.query(
		`select from decide_knowledge_revision($1, $2, $3, $4,
			case when $4 in ('approved', 'retired') then date '2000-01-01' end,
			case when $4 in ('approved', 'retired') then date '2000-01-01' end)`,
		[item, version, from, to],
	);
}

async function addRevision(
	item: string,
	title: string,
	topics: string[],
	status: "draft" | "proposed" | "approved" | "declined" | "retired",
) {
	const {
		rows: [revision],
	} = await db.query<{ version: number }>(
		"insert into knowledge_revision (item_id, title, notes) values ($1, $2, 'Example notes') returning version",
		[item, title],
	);
	assert.ok(revision);
	const { version } = revision;
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) select $1, $2, unnest($3::text[])",
		[item, version, topics],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator) values ($1, $2, 'Example source')",
		[item, version],
	);
	if (status !== "draft") await decide(item, version, "draft", "proposed");
	if (status !== "draft" && status !== "proposed")
		await decide(item, version, "proposed", status);
}

async function addItem({
	title,
	topics = ["negotiation"],
	status = "approved",
	privateTo = null,
	kind = "playbook",
}: {
	title: string;
	topics?: string[];
	status?: "draft" | "proposed" | "approved" | "declined";
	privateTo?: string | null;
	kind?: "playbook" | "doctrine";
}) {
	const id = randomUUID();
	await db.query("select set_config('engine.user_id', $1, false)", [
		privateTo ?? owner,
	]);
	await db.query(
		"insert into knowledge_item (id, kind, private_to_user_id) values ($1, $2, $3)",
		[id, kind, privateTo],
	);
	await addRevision(id, title, topics, status);
	return id;
}

async function workflows(query = "", user = "joe") {
	const response = await request(query, user);
	assert.equal(response.status, 200, await response.clone().text());
	const body: DocWorkflowList = await response.json();
	return body.workflows;
}

describe("Doc workflows", () => {
	let workflow: string;
	let sharedPlaybook: string;
	let ownPlaybook: string;
	let otherPlaybook: string;
	let sameTitle: string;

	before(async () => {
		await fixture.setup();
		await addPartners(db);
		await addLaunchRecords();
		await db.query(`begin; set local engine.job = 'old_system';
			insert into phase (slug, label)
			select p, p from unnest(array['pending', 'research', 'site_selection', 'negotiation',
				'legal', 'due_diligence', 'closing', 'closed']) p;
			insert into deal_kind (slug, label) values ('lease', 'Lease');
			select seed_knowledge_workflows();
			insert into knowledge_topic (slug, label) values
				('catch_me_up', 'Example catch-up'), ('client_website', 'Example website'),
				('compare_lois', 'Example comparison'), ('lead_outreach', 'Example lead outreach'),
				('requirement_email', 'Example requirements'), ('vendor_outreach', 'Example vendor outreach');
			commit;`);
		const {
			rows: [lease],
		} = await db.query<{ id: string }>(
			"select id from workflow where deal_kind = 'lease' and selector = 'standard'",
		);
		assert.ok(lease);
		workflow = lease.id;
		await db.query("select set_config('engine.user_id', $1, false)", [owner]);
		await db.query(
			"update knowledge_revision set title = 'alpha workflow', notes = $2 where item_id = $1",
			[workflow, workflowNotes],
		);
		await decide(workflow, 1, "draft", "proposed");
		await decide(workflow, 1, "proposed", "approved");

		sharedPlaybook = await addItem({
			title: "Paper_Trail",
			topics: ["email_reply", "compare_lois"],
		});
		await addRevision(
			sharedPlaybook,
			"Unapproved replacement",
			["vendor_outreach"],
			"proposed",
		);
		ownPlaybook = await addItem({
			title: "PaperXTrail",
			privateTo: owner,
			topics: [
				"requirement_email",
				"lead_outreach",
				"client_website",
				"catch_me_up",
			],
		});
		otherPlaybook = await addItem({
			title: "Example private",
			privateTo: other,
			topics: ["vendor_outreach"],
		});
		const superseded = await addItem({ title: "Example superseded" });
		sameTitle = await addItem({ title: "PaperXTrail", status: "draft" });
		await db.query(
			"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)",
			[sameTitle, superseded],
		);
		await decide(sameTitle, 1, "draft", "proposed");
		await decide(sameTitle, 1, "proposed", "approved");
		for (const status of ["draft", "proposed", "declined"] as const)
			await addItem({ title: `Example ${status}`, status });
		const retired = await addItem({ title: "Example formerly approved" });
		await addRevision(retired, "Example retired", ["negotiation"], "retired");
		await addItem({ title: "Example doctrine", kind: "doctrine" });
	});
	after(fixture.cleanup);

	test("lists live approved workflow and playbook revisions in title and item order", async () => {
		const rows = await workflows();
		assert.deepEqual(
			rows.map(({ item_id }) => item_id),
			[workflow, sharedPlaybook, ...[ownPlaybook, sameTitle].sort()],
		);
		assert.deepEqual(rows[0], {
			item_id: workflow,
			version: 1,
			kind: "workflow",
			title: "alpha workflow",
			summary: workflowNotes.slice(0, 240),
			topics: ["deal_follow_up", "deal_workflow"],
			deal_kind: "lease",
			selector: "standard",
			private: false,
			launches: [{ kind: "deal", workflow: "deal_follow_up" }],
			handoffs: [],
		});
		assert.deepEqual(
			rows.find((row) => row.item_id === sameTitle)?.launches,
			[],
		);
		assert.deepEqual(rows[1], {
			item_id: sharedPlaybook,
			version: 1,
			kind: "playbook",
			title: "Paper_Trail",
			summary: "Example notes",
			topics: ["compare_lois", "email_reply"],
			deal_kind: null,
			selector: null,
			private: false,
			launches: [{ kind: "deal", skill: "compare_lois" }],
			handoffs: [],
		});
	});

	test("a playbook without a live workflow can be read but never offers a workflow write", async () => {
		for (const query of ["", `?record_kind=email&record_id=${ownEmail}`]) {
			const playbook = (await workflows(query)).find(
				(row) => row.item_id === sharedPlaybook,
			);
			assert.equal(playbook?.summary, "Example notes", query);
			assert.deepEqual(
				[
					...playbook.launches,
					...playbook.handoffs.map(({ launch }) => launch),
				].filter((launch) => "workflow" in launch),
				[],
				query,
			);
		}
	});

	test("each partner sees only their own private playbooks and launch contexts", async () => {
		const joe = await workflows("?kind=playbook");
		const own = joe.find((row) => row.item_id === ownPlaybook);
		assert.equal(own?.private, true);
		assert.deepEqual(own.launches, [
			{ kind: "deal", skill: "catch_me_up" },
			{ kind: "deal", skill: "client_website" },
			{ kind: "lead", skill: "lead_outreach" },
			{ kind: "deal", skill: "requirement_email" },
		]);
		assert.ok(!joe.some((row) => row.item_id === otherPlaybook));
		const dell = await workflows("?kind=playbook", "dell");
		assert.deepEqual(
			dell.map(({ item_id }) => item_id),
			[otherPlaybook, sharedPlaybook, sameTitle],
		);
		assert.equal(dell[0]?.private, true);
		assert.deepEqual(dell[0].launches, []);
		assert.deepEqual(dell[0].handoffs, [
			{
				launch: { kind: "vendor", skill: "vendor_outreach" },
				reason: "Choose a vendor in Vendors to start outreach.",
				href: "/vendors",
			},
		]);
		const vendorMenu = await workflows(
			`?kind=playbook&record_kind=vendor&record_id=${vendor}`,
			"dell",
		);
		assert.deepEqual(vendorMenu[0]?.launches, [
			{ kind: "vendor", skill: "vendor_outreach" },
		]);
		assert.deepEqual(vendorMenu[0].handoffs, []);
	});

	test("offers only the active record's launches and the deal's own workflow", async () => {
		const leaseDeal = randomUUID();
		const otherDeal = randomUUID();
		await db.query(`begin; set local engine.job = 'old_system';
			insert into deal (id, name, owner_user_id, kind) values
				('${leaseDeal}', 'Example routed lease', '${owner}', 'lease'),
				('${otherDeal}', 'Example routed other', '${owner}', null);
			commit;`);
		const launches = async (record: string) =>
			Object.fromEntries(
				(await workflows(`?${record}`)).map(
					({ item_id, launches, handoffs }) => [
						item_id,
						{ launches, handoffs },
					],
				),
			);
		const lease = await launches(`record_kind=deal&record_id=${leaseDeal}`);
		assert.deepEqual(lease[workflow], {
			launches: [{ kind: "deal", workflow: "deal_follow_up" }],
			handoffs: [],
		});
		assert.deepEqual(lease[ownPlaybook], {
			launches: [
				{ kind: "deal", skill: "catch_me_up" },
				{ kind: "deal", skill: "client_website" },
				{ kind: "deal", skill: "requirement_email" },
			],
			handoffs: [],
		});
		const other = await launches(`record_kind=deal&record_id=${otherDeal}`);
		assert.deepEqual(other[workflow], { launches: [], handoffs: [] });
		const leadMenu = await launches(`record_kind=lead&record_id=${lead}`);
		assert.deepEqual(leadMenu[workflow], { launches: [], handoffs: [] });
		assert.deepEqual(leadMenu[ownPlaybook], {
			launches: [{ kind: "lead", skill: "lead_outreach" }],
			handoffs: [],
		});
		assert.deepEqual(leadMenu[sharedPlaybook], { launches: [], handoffs: [] });
		const skillChat = await launches(
			`record_kind=deal&record_id=${leaseDeal}&skill=compare_lois`,
		);
		assert.deepEqual(skillChat[workflow], {
			launches: [],
			handoffs: [
				{
					launch: { kind: "deal", workflow: "deal_follow_up" },
					reason: "Start this in a new chat for the same deal.",
					href: `/doc-chats?deal=${leaseDeal}&workflow=deal_follow_up`,
				},
			],
		});
		assert.deepEqual(skillChat[ownPlaybook], lease[ownPlaybook]);
		const clauseChat = await launches(
			`record_kind=deal&record_id=${leaseDeal}&skill=clause_comments`,
		);
		assert.deepEqual(clauseChat[workflow], skillChat[workflow]);
		assert.deepEqual(clauseChat[ownPlaybook], lease[ownPlaybook]);
	});

	test("keeps guidance readable but offers nothing for a missing or unreadable record", async () => {
		const listed = (await workflows()).map(({ item_id }) => item_id);
		for (const [kind, id] of [
			["deal", randomUUID()],
			["lead", randomUUID()],
			["lead", vendor],
			["vendor", owner],
			["vendor", lead],
			["email", randomUUID()],
			["email", otherEmail],
		]) {
			const query = `?record_kind=${kind}&record_id=${id}`;
			const rows = await workflows(query);
			assert.deepEqual(
				rows.map(({ item_id }) => item_id),
				listed,
				query,
			);
			assert.deepEqual(
				rows.flatMap(({ launches, handoffs }) => [...launches, ...handoffs]),
				[],
				query,
			);
		}
	});

	test("filters literal title, notes and topic matches case-insensitively", async () => {
		for (const [query, expected] of [
			["q=PAPER_TRAIL", sharedPlaybook],
			["q=%25", workflow],
			["q=EXAMPLE%5cNORTH", workflow],
			["q=COMPARE_LOIS", sharedPlaybook],
			["q=EMAIL%20REPLY", sharedPlaybook],
		]) {
			const rows = await workflows(`?${query}`);
			assert.deepEqual(
				rows.map(({ item_id }) => item_id),
				[expected],
				query,
			);
		}
		assert.deepEqual(await workflows("?q=unapproved"), []);
		assert.deepEqual(await workflows("?q=Paper_Trail&kind=workflow"), []);
	});

	test("reviews live template requirements without creating mail or exposing filled content", async () => {
		const purchase = randomUUID();
		const lease = randomUUID();
		const research = randomUUID();
		const variant = randomUUID();
		await db.query(`begin; set local engine.job = 'old_system';
			insert into deal_kind(slug, label) values ('purchase', 'Purchase');
			insert into knowledge_concept_link (concept, email_template_key, enforcement) values
				('cash_deal_cya', 'due_diligence_timeline', 'mandatory_template'),
				('cash_deal_cya', 'rfp_loi', 'mandatory_template');
			insert into deal (id, name, owner_user_id, kind) values
				('${purchase}', 'Example pending review', '${owner}', 'purchase'),
				('${lease}', 'Example lease', '${owner}', 'lease'),
				('${research}', 'Example event', '${owner}', 'lease');
			insert into deal_phase_change (deal_id, phase, happened_at) values
				('${purchase}', 'due_diligence', '2025-02-01'), ('${lease}', 'closing', '2025-02-02'),
				('${research}', 'research', '2025-02-03');
			insert into email_template_variant (id, template_key, source_file)
				values ('${variant}', 'due_diligence_timeline', 'example.emltpl');
			insert into email_template_variant (template_key, financing, source_file) values
				('closing_documents', 'cash', 'examplecash.emltpl'),
				('closing_documents', 'financed', 'examplefinanced.emltpl');
			insert into email_template_part (variant_id, field, position, kind, text, label, fills_from) values
				('${variant}', 'subject', 0, 'text', 'Hidden example subject', null, null),
				('${variant}', 'body', 0, 'fill', null, 'Example deal', 'deal.name'),
				('${variant}', 'body', 1, 'fill', null, 'Title company', 'party.title_company.name');
			commit;`);
		const review = async (id: string) => {
			const response = await request(`/prerequisites?deal_id=${id}`);
			assert.equal(response.status, 200, await response.clone().text());
			assert.equal(response.headers.get("cache-control"), "no-store");
			return response.json();
		};
		const expected = {
			deal_id: purchase,
			required: [
				{
					kind: "email",
					key: "due_diligence_timeline",
					name: "Due diligence timeline",
					concept: "Cash purchase protection",
				},
			],
			email: {
				key: "due_diligence_timeline",
				name: "Due diligence timeline",
				recipients: ["client"],
				copies: ["deal_partner"],
				event: null,
				variant: [],
			},
			questions: ["Confirm Title company."],
		};
		assert.deepEqual(await review(purchase), expected);
		assert.deepEqual(await review(purchase), expected);
		assert.deepEqual((await db.query("select id from reply_draft")).rows, []);
		assert.partialDeepStrictEqual(await review(lease), {
			required: [],
			email: { name: "Closing documents", recipients: ["closing_agent"] },
			questions: ["Choose financing (cash or financed)."],
		});
		assert.partialDeepStrictEqual(await review(research), {
			email: { event: "representation_agreement_sent" },
			questions: ["Review the wording in QuickParts."],
		});
	});

	test("rejects invalid, missing, repeated or unauthorized prerequisite targets", async () => {
		const id = randomUUID();
		for (const query of [
			"",
			"?deal_id=missing",
			`?deal_id=${id}&deal_id=${id}`,
			`?deal_id=${id}&owner=dell`,
		]) {
			assert.equal((await request(`/prerequisites${query}`)).status, 400);
		}
		for (const user of ["former_partner", "unregistered"]) {
			assert.equal(
				(await request(`/prerequisites?deal_id=${id}`, user)).status,
				422,
			);
		}
		assert.equal((await request(`/prerequisites?deal_id=${id}`)).status, 404);
	});

	test("refuses non-partners and invalid filters", async () => {
		for (const user of ["former_partner", "unregistered"]) {
			const response = await request("", user);
			assert.equal(response.status, 422, await response.clone().text());
			const body: unknown = await response.json();
			assert.partialDeepStrictEqual(body, { error: "unauthenticated" });
		}
		for (const query of [
			"q=%00",
			"q=a&q=b",
			"kind=lesson",
			"owner=dell",
			`q=${"a".repeat(201)}`,
			"record_kind=deal",
			`record_id=${owner}`,
			`record_kind=client&record_id=${owner}`,
			"record_kind=deal&record_id=missing",
			`record_kind=deal&record_kind=lead&record_id=${owner}`,
			"skill=compare_lois",
			`record_kind=deal&record_id=${owner}&skill=unknown`,
		]) {
			const response = await request(`?${query}`);
			assert.equal(response.status, 400, await response.clone().text());
		}
	});
});

test("an empty knowledge store returns an empty workflow list", async (t) => {
	const empty = copyTest();
	await empty.setup();
	t.after(empty.cleanup);
	await addPartners(empty.db);
	const response = await request("", "joe", empty.connectionString);
	assert.equal(response.status, 200, await response.clone().text());
	assert.deepEqual(await response.json(), { workflows: [] });
});
