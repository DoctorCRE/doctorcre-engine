import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest, readSchema } from "../test-copy.ts";

const { db, setup, cleanup } = copyTest();
before(setup);
after(cleanup);

const workflowTopics = {
	deal_workflow: "Deal workflow",
	deal_follow_up: "Deal follow-up",
	email_reply: "Email reply",
	email_filing: "Email filing",
};
const brokerageTopics = {
	prospecting: "Prospecting",
	client_intake: "Client intake",
	site_selection: "Site selection",
	negotiation: "Negotiation",
	lease_terms: "Lease terms",
	purchase_and_ground_up: "Purchase and ground-up",
	financing: "Financing",
	legal_and_due_diligence: "Legal and due diligence",
	vendor_relationships: "Vendor relationships",
	vertical_guide: "Vertical guide",
	client_education: "Client education",
	compliance_and_policy: "Compliance and policy",
	case_study: "Case study",
};
const marketingTopics = {
	marketing_claims: "Marketing claims",
	marketing_learning: "Marketing learning",
	marketing_playbook: "Marketing playbook",
	marketing_visuals: "Marketing visuals",
	marketing_voice: "Marketing voice",
};
const docTopics = { doc_behavior: "Doc behavior" };
const allTopics = Object.entries({
	...workflowTopics,
	...brokerageTopics,
	...marketingTopics,
	...docTopics,
})
	.map(([slug, label]) => ({ slug, label }))
	.sort((a, b) => (a.slug < b.slug ? -1 : 1));

const historicalTopics = allTopics.filter(
	({ slug }) =>
		!Object.hasOwn(marketingTopics, slug) && !Object.hasOwn(docTopics, slug),
);
const preDocTopics = allTopics.filter(
	({ slug }) => !Object.hasOwn(docTopics, slug),
);

const topics = async () =>
	(
		await db.query(
			'select slug, label from knowledge_topic order by slug collate "C"',
		)
	).rows;
const asOldSystem = (statement: string) =>
	db.query(`begin; set local engine.job = 'old_system'; ${statement}; commit;`);

test("topic migrations reproduce the fresh inventory and support workflow seeding", async () => {
	assert.deepEqual(await topics(), allTopics);
	const docUpgrade = await readSchema("add-doc-behavior-topic.sql");
	await asOldSystem("delete from knowledge_topic where slug = 'doc_behavior'");
	assert.deepEqual(await topics(), preDocTopics);
	await db.query(docUpgrade);
	await db.query(docUpgrade);
	assert.deepEqual(await topics(), allTopics);
	await asOldSystem(
		"update knowledge_topic set label = 'Renamed' where slug = 'doc_behavior'",
	);
	await db.query(docUpgrade);
	await db.query(docUpgrade);
	assert.deepEqual(await topics(), allTopics);
	const upgrade = await readSchema("add-brokerage-knowledge-topics.sql");

	await asOldSystem(
		`delete from knowledge_topic where slug not in (${Object.keys(
			workflowTopics,
		)
			.map((slug) => `'${slug}'`)
			.join(", ")})`,
	);
	assert.equal((await topics()).length, 4);
	await db.query(upgrade);
	await db.query(upgrade);
	assert.deepEqual(await topics(), historicalTopics);

	await asOldSystem("delete from knowledge_topic");
	assert.deepEqual(await topics(), []);
	await db.query(upgrade);
	assert.deepEqual(await topics(), historicalTopics);

	await asOldSystem(
		"update knowledge_topic set label = 'Example renamed topic' where slug = 'financing'",
	);
	await db.query(upgrade);
	assert.deepEqual(await topics(), historicalTopics);

	await asOldSystem(`
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'), ('other', 'Other');
		insert into deal_reason (slug, label) values ('renewal', 'Renewal');
		select seed_knowledge_workflows()`);
	assert.deepEqual(
		(
			await db.query(`
				select t.topic, count(*)::integer as workflows from workflow w
				join knowledge_revision_topic t on t.item_id = w.id
				group by t.topic order by t.topic`)
		).rows,
		[
			{ topic: "deal_follow_up", workflows: 4 },
			{ topic: "deal_workflow", workflows: 4 },
		],
	);
	await db.query(upgrade);
	assert.deepEqual(await topics(), historicalTopics);

	const marketingUpgrade = await readSchema("add-marketing-approval.sql");
	await db.query(marketingUpgrade);
	await db.query(marketingUpgrade);
	assert.deepEqual(await topics(), preDocTopics);
});
