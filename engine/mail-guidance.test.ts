import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { needsDocReview } from "./mail-guidance.ts";
import { copyTest } from "./test-copy.ts";

async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	t.after(cleanup);
	await setup();
	const owner = randomUUID();
	const deal = randomUUID();
	const email = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.job', 'old_system', true)");
	await db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example Partner')",
		[owner],
	);
	await db.query(
		"insert into app_user (id, slug, is_account_partner) values ($1, 'joe', true)",
		[owner],
	);
	await db.query(
		"insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict (slug) do nothing",
	);
	await db.query(
		"insert into deal (id, name, kind, owner_user_id) values ($1, 'Example Deal', 'lease', $2)",
		[deal, owner],
	);
	await db.query(
		"insert into activity (id, kind, happened_at) values ($1, 'email', now())",
		[email],
	);
	await db.query(
		`insert into email (activity_id, message_id, sender, subject, body)
		values ($1, 'mail-guidance@example.test', 'sender@example.test', 'Follow up', 'Can we discuss cash deal cya?')`,
		[email],
	);
	await db.query(
		"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
		[email, owner],
	);
	await db.query(
		"insert into activity_about (activity_id, deal_id) values ($1, $2)",
		[email, deal],
	);
	await db.query(
		`insert into knowledge_topic (slug, label) values
		('email_reply', 'Email reply'),
		('deal_follow_up', 'Deal follow-up')
		on conflict (slug) do nothing`,
	);
	await db.query("commit");

	const addKnowledge = async (opts: {
		kind: "playbook" | "company_rule" | "procedure";
		topic: "email_reply" | "deal_follow_up";
		title: string;
		dealScope?: boolean;
		gateOn?: string[];
	}) => {
		const id = randomUUID();
		await db.query("begin");
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
			id,
			opts.kind,
		]);
		await db.query(
			"insert into knowledge_revision (item_id, title, notes, gate_on) values ($1, $2, 'Example guidance.', $3)",
			[id, opts.title, opts.gateOn ?? []],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, $2)",
			[id, opts.topic],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example handbook')",
			[id],
		);
		if (opts.dealScope) {
			await db.query(
				"insert into knowledge_scope (item_id, version, deal_id) values ($1, 1, $2)",
				[id, deal],
			);
		}
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
			[id],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
			[id],
		);
		await db.query("commit");
		return id;
	};

	return { db, connectionString, owner, deal, email, addKnowledge };
}

test("needsDocReview returns false when only ordinary knowledge items match", async (t) => {
	const { connectionString, owner, deal, email, addKnowledge } =
		await fixture(t);
	await addKnowledge({
		kind: "playbook",
		topic: "email_reply",
		title: "Standard reply playbook",
		dealScope: true,
	});
	await addKnowledge({
		kind: "procedure",
		topic: "deal_follow_up",
		title: "Standard follow-up rule",
	});

	assert.equal(
		await needsDocReview(connectionString, {
			activity_id: email,
			owner_user_id: owner,
			deal_id: deal,
			kind: "reply_draft",
			follow_up: true,
		}),
		false,
	);
	assert.equal(
		await needsDocReview(connectionString, {
			activity_id: email,
			owner_user_id: owner,
			deal_id: deal,
			kind: "next_step",
		}),
		false,
	);
});

test("needsDocReview returns true when a mandatory action rule applies", async (t) => {
	const { connectionString, owner, deal, email, addKnowledge } =
		await fixture(t);
	await addKnowledge({
		kind: "company_rule",
		topic: "deal_follow_up",
		title: "Mandatory deal save rule",
		dealScope: true,
		gateOn: ["deal_save"],
	});
	assert.equal(
		await needsDocReview(connectionString, {
			activity_id: email,
			owner_user_id: owner,
			deal_id: deal,
			kind: "next_step",
		}),
		true,
	);

	await addKnowledge({
		kind: "company_rule",
		topic: "email_reply",
		title: "Mandatory reply rule",
		dealScope: true,
		gateOn: ["email_draft"],
	});
	assert.equal(
		await needsDocReview(connectionString, {
			activity_id: email,
			owner_user_id: owner,
			deal_id: deal,
			kind: "reply_draft",
		}),
		true,
	);
});

test("needsDocReview returns true when a mandatory email template applies to a reply draft", async (t) => {
	const { db, connectionString, owner, deal, email } = await fixture(t);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('purchase', 'Purchase') on conflict do nothing;
		update deal set kind = 'purchase' where id = '${deal}';
		insert into email_template_variant (template_key, source_file)
			values ('closing_documents', 'Test.emltpl') on conflict do nothing;
		insert into knowledge_concept_link (concept, email_template_key, enforcement)
			values ('cash_deal_cya', 'closing_documents', 'mandatory_template');
		commit;`);

	assert.equal(
		await needsDocReview(connectionString, {
			activity_id: email,
			owner_user_id: owner,
			deal_id: deal,
			kind: "reply_draft",
		}),
		true,
	);
});
