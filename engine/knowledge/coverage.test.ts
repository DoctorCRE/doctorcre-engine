import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { KnowledgeCoverage } from "../../shared/knowledge-coverage.ts";
import { doorTest } from "../test-door.ts";

const { db, request, setup, cleanup } = doorTest();
const owner = randomUUID();
const member = randomUUID();
const lender = randomUUID();
const lesson = randomUUID();
const unsourced = randomUUID();
const path = "/api/engine/knowledge/coverage";
const read = (user: string, query = "") =>
	request({ user }, path + query, { method: "GET" });

before(async () => {
	await setup();
	await db
		.query(`
			begin;
			set local engine.job = 'old_system';
			insert into party(id, kind, name) values ('${owner}', 'person', 'Example partner'), ('${member}', 'person', 'Example member');
			insert into app_user(id, slug, is_account_partner) values ('${owner}', 'joe', true), ('${member}', 'ordinary_member', false);
			insert into party(id, kind, name) values ('${lender}', 'company', 'Example vendor');
			insert into role(slug, label, category_of) values ('vendor', 'Vendor', null), ('lender', 'Lender', 'vendor');
			insert into party_role(party_id, role) values ('${lender}', 'vendor'), ('${lender}', 'lender');
			insert into vendor_loan_program(party_id, loan_program) values ('${lender}', 'Example program');
			insert into phase(slug, label) select k, k from unnest(array['pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed']) k;
			insert into deal_kind values ('lease', 'Lease');
			select seed_knowledge_workflows();
			set local engine.job = '';
			set local engine.user_id = '${owner}';
			update playbook_step set resources = '[{"title":"Example instructions", "template_key":"example_missing"}]'
				where todo_key = 'requirements' and workflow_id in (select id from workflow where selector = 'standard');
			update knowledge_revision set playbook_gates = '[{"key":"example", "label":"Example gate", "target_phase":"research", "all_of":[{"label":"Example proof", "todo_keys":["requirements"]}], "any_of":[]}]'
				where item_id in (select id from workflow where selector = 'standard');
			select decide_knowledge_revision(id, 1, 'draft', 'proposed') from workflow where selector = 'standard';
			select decide_knowledge_revision(id, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day()) from workflow where selector = 'standard';
			insert into knowledge_item(kind, private_to_user_id) values ('playbook', '${owner}'), ('lender_term', null), ('rubric', null);
			insert into knowledge_item(id, kind) values ('${lesson}', 'lesson');
			insert into knowledge_revision(item_id, title, notes)
			select id, 'Example protected title', 'Example notes' from knowledge_item where kind not in ('workflow', 'lender_term');
			insert into knowledge_revision(item_id, title, measure, unit, amount, vendor_party_id, loan_program, expires_on)
			select id, 'Example expired term', 'loan_amount', 'usd', 50000, '${lender}', 'Example program', knowledge_business_day()
				from knowledge_item where kind = 'lender_term';
			insert into knowledge_revision_topic(item_id, version, topic)
			select id, 1, 'client_intake' from knowledge_item where kind<>'workflow';
			insert into knowledge_source(item_id, version, locator)
			select id, 1, 'Example private locator' from knowledge_item where kind<>'workflow';
			insert into knowledge_item(id, kind) values ('${unsourced}', 'lesson');
			insert into knowledge_revision(item_id, title, notes) values ('${unsourced}', 'Unbacked lesson', 'No visible source');
			insert into knowledge_revision_topic(item_id, version, topic) values ('${unsourced}', 1, 'client_intake');
			select decide_knowledge_revision(id, 1, 'draft', 'reference') from knowledge_item where kind = 'lesson';
			select decide_knowledge_revision(id, 1, 'draft', 'proposed') from knowledge_item where kind in ('playbook', 'lender_term');
			select decide_knowledge_revision(id, 1, 'proposed', 'approved', knowledge_business_day()-2, knowledge_business_day()-2)
				from knowledge_item where kind in ('playbook', 'lender_term');
			insert into knowledge_revision(item_id, title, notes) values ('${lesson}', 'Revised lesson', 'Example notes');
			insert into knowledge_revision_topic(item_id, version, topic) values ('${lesson}', 2, 'client_intake');
			insert into knowledge_source(item_id, version, locator) values ('${lesson}', 2, 'Example locator');
			select decide_knowledge_revision('${lesson}', 2, 'draft', 'reference');
			insert into knowledge_revision(item_id, title, notes) values ('${lesson}', 'Pending lesson', 'Example notes');
			insert into knowledge_revision_topic(item_id, version, topic) values ('${lesson}', 3, 'client_intake');
			commit;`)
		.catch(async (error) => {
			await db.query("rollback");
			throw error;
		});
});
after(cleanup);

test("coverage counts shared evidence and only live workflow steps", async () => {
	const response = await read("joe");
	assert.equal(response.status, 200);
	assert.match(response.headers.get("cache-control") ?? "", /no-store/);
	const result: KnowledgeCoverage = await response.json();
	const { branches, topics, incomplete_email } = result;
	assert.deepEqual(
		topics.find((row) => row.topic === "client_intake"),
		{
			topic: "client_intake",
			label: "Client intake",
			live: 0,
			reference: 1,
			expired: 1,
			unreviewed: 1,
		},
	);
	assert.equal(topics.find((row) => row.topic === "deal_workflow")?.live, 1);
	assert.equal(branches.filter((b) => !b.version).length, 3);
	const branch = branches.find((b) => b.version === 1);
	assert.equal(branch?.gates, 1);
	assert.ok(branch?.steps);
	assert.ok(
		branch.no_instructions.includes("Completed intake and requirements"),
	);
	assert.deepEqual(branch.missing_templates, [
		"Completed intake and requirements",
	]);
	assert.ok(incomplete_email.includes("Financials (PFS)"));
	assert.doesNotMatch(
		JSON.stringify(result),
		/Example private locator|Example protected title|Example notes/,
	);
});

test("coverage refuses other members and extra filters", async () => {
	assert.ok([403, 422].includes((await read("ordinary_member")).status));
	assert.equal((await read("joe", "?other=true")).status, 400);
});

for (const [decision, topic, effectiveIn, live, expired] of [
	["approved", "financing", 0, 1, 0],
	["retired", "vendor_relationships", 0, 0, 0],
	["approved", "lease_terms", 1, 0, 1],
] as const) {
	test(`coverage for an expired term with a replacement ${decision} effective ${effectiveIn ? "tomorrow" : "today"}`, async () => {
		const term = randomUUID();
		await db
			.query(`
				begin;
				set local engine.user_id = '${owner}';
				insert into knowledge_item(id, kind) values ('${term}', 'lender_term');
				insert into knowledge_revision(item_id, title, measure, unit, amount, vendor_party_id, loan_program, expires_on)
				values ('${term}', 'Expired term', 'loan_amount', 'usd', 50000, '${lender}', 'Example program', knowledge_business_day());
				insert into knowledge_revision_topic(item_id, version, topic) values ('${term}', 1, '${topic}');
				insert into knowledge_source(item_id, version, locator) values ('${term}', 1, 'Example locator');
				select decide_knowledge_revision('${term}', 1, 'draft', 'proposed');
				select decide_knowledge_revision('${term}', 1, 'proposed', 'approved', knowledge_business_day()-2, knowledge_business_day()-2);
				insert into knowledge_revision(item_id, title, notes, measure, unit, amount, vendor_party_id, loan_program, expires_on)
				values ('${term}', 'Updated term', 'Example change', 'loan_amount', 'usd', 60000, '${lender}', 'Example program', knowledge_business_day()+30);
				insert into knowledge_revision_topic(item_id, version, topic) values ('${term}', 2, '${topic}');
				insert into knowledge_source(item_id, version, locator) values ('${term}', 2, 'Example locator');
				select decide_knowledge_revision('${term}', 2, 'draft', 'proposed');
				select decide_knowledge_revision('${term}', 2, 'proposed', '${decision}', knowledge_business_day()+${effectiveIn}, knowledge_business_day());
				commit;`)
			.catch(async (error) => {
				await db.query("rollback");
				throw error;
			});
		const result: KnowledgeCoverage = await (await read("joe")).json();
		const row = result.topics.find((row) => row.topic === topic);
		assert.equal(row?.live, live);
		assert.equal(row.expired, expired);
		assert.equal(row.reference, 0);
		assert.equal(row.unreviewed, 0);
	});
}

test("coverage stops counting a playbook once its latest version is retired", async () => {
	const playbook = randomUUID();
	const topic = (rows: KnowledgeCoverage["topics"]) =>
		rows.find((row) => row.topic === "vertical_guide");
	await db
		.query(`
			begin;
			set local engine.user_id = '${owner}';
			insert into knowledge_item(id, kind) values ('${playbook}', 'playbook');
			insert into knowledge_revision(item_id, title, notes) values ('${playbook}', 'Example retiring playbook', 'Example notes');
			insert into knowledge_revision_topic(item_id, version, topic) values ('${playbook}', 1, 'vertical_guide');
			insert into knowledge_source(item_id, version, locator) values ('${playbook}', 1, 'Example locator');
			select decide_knowledge_revision('${playbook}', 1, 'draft', 'proposed');
			select decide_knowledge_revision('${playbook}', 1, 'proposed', 'approved', knowledge_business_day()-3, knowledge_business_day()-3);
			insert into knowledge_revision(item_id, title, notes) values ('${playbook}', 'Example retiring playbook', 'Example retirement reason');
			insert into knowledge_revision_topic(item_id, version, topic) values ('${playbook}', 2, 'vertical_guide');
			insert into knowledge_source(item_id, version, locator) values ('${playbook}', 2, 'Example locator');
			select decide_knowledge_revision('${playbook}', 2, 'draft', 'proposed');
			commit;`)
		.catch(async (error) => {
			await db.query("rollback");
			throw error;
		});
	const before: KnowledgeCoverage = await (await read("joe")).json();
	assert.deepEqual(topic(before.topics), {
		topic: "vertical_guide",
		label: "Vertical guide",
		live: 1,
		reference: 0,
		expired: 0,
		unreviewed: 0,
	});

	await db
		.query(`
			begin;
			set local engine.user_id = '${owner}';
			select decide_knowledge_revision('${playbook}', 2, 'proposed', 'retired', knowledge_business_day()-2, knowledge_business_day()-2);
			commit;`)
		.catch(async (error) => {
			await db.query("rollback");
			throw error;
		});
	const after: KnowledgeCoverage = await (await read("joe")).json();
	assert.deepEqual(topic(after.topics), {
		topic: "vertical_guide",
		label: "Vertical guide",
		live: 0,
		reference: 0,
		expired: 0,
		unreviewed: 0,
	});
});
