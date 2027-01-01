import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PracticeDiagnostics } from "../shared/practice-diagnostics.ts";
import { doorTest } from "./test-door.ts";

const path = "job-runs/practice-diagnostics";

test("a revision outside native review visibility cannot appear as a proof gap", async (t) => {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const [joe, dell, mail, item] = Array.from({ length: 4 }, () => randomUUID());
	await door.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Joe Example'), ('${dell}', 'person', 'Dell Example');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body) values
			('${mail}', 'example-proof', 'mail@example.test', 'Example mail', 'Example evidence');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${dell}');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${joe}'), ('${mail}', '${dell}');
		set local engine.job = ''; set local engine.user_id = '${dell}';
		insert into knowledge_item (id, kind) values ('${item}', 'procedure');
		insert into knowledge_revision (item_id, title, notes) values ('${item}', 'Example procedure', 'Example notes');
		insert into knowledge_revision_topic (item_id, version, topic) values ('${item}', 1, 'client_intake');
		insert into knowledge_source (item_id, version, activity_id) values ('${item}', 1, '${mail}');
		select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
		select decide_knowledge_revision('${item}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
		commit;`);
	const read = (user: string, route: string) =>
		door.request({ user }, route, { method: "GET" });
	assert.equal((await read("joe", `knowledge/${item}/1`)).status, 200);
	await door.db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where activity_id = '${mail}' and user_id = '${joe}';
		commit;`);
	assert.equal((await read("joe", `knowledge/${item}/1`)).status, 404);
	const response = await read("joe", path);
	assert.equal(response.status, 200);
	const report: PracticeDiagnostics = await response.json();
	assert.equal(report.counts.proof_gaps, 0);
	assert.deepEqual(report.repairs, []);
});

test("practice diagnostics count visible repairs and keep an unavailable source unknown", async (t) => {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const read = (user: string) =>
		door.request({ user }, path, { method: "GET" });
	const meeting = randomUUID();
	const [joe, dell, member, deal, mail, hiddenMail, revision, first] =
		Array.from({ length: 8 }, () => randomUUID());
	await door.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Joe Example'),
			('${dell}', 'person', 'Dell Example'), ('${member}', 'person', 'Example Member');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${member}', 'member', false);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${joe}');
		insert into calendar_agenda (user_id, observed_at, snapshot) values ('${joe}', '2020-01-02', '{}');
		set local engine.job = 'mail_capture'; set local engine.user_id = '${joe}';
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', '2020-01-02');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${mail}', 'example-joe', 'mail@example.test', 'Example mail', 'Example evidence');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${joe}');
		insert into activity (id, kind, happened_at) values ('${meeting}', 'meeting', '2020-01-02');
		insert into activity_about (activity_id, deal_id) values ('${meeting}', '${deal}');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id,
			what, evidence, proposed_by_job, created_at, due_on) values
			('${first}', 'next_step', '${meeting}', 'meeting', '${deal}', '${joe}',
				'Confirm sample drawings', 'Example evidence', 'mail_capture', '2020-02-02', '2020-02-20'),
			(gen_random_uuid(), 'next_step', '${meeting}', 'meeting', '${deal}', '${dell}',
				'Confirm sample drawings', 'Example evidence', 'mail_capture', '2020-02-03', '2020-02-21'),
			(gen_random_uuid(), 'next_step', '${meeting}', 'meeting', '${deal}', '${joe}',
				'Confirm sample drawings', 'Example evidence', 'mail_capture', '2020-02-04', '2020-02-22');
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, created_at) values
			('possible_new_deal', '${mail}', 'email', 'Example evidence', 'mail_capture', '2020-01-02');
		insert into save_receipt (idempotency_key, verb, request_hash, answer) values
			(md5('email_filing:${mail}')::uuid, 'file-email-facts', 'example', jsonb_build_object('deal_id', '${deal}'));
		commit;`);
	const response = await read("joe");
	assert.equal(response.status, 200);
	assert.match(response.headers.get("cache-control") ?? "", /no-store/);
	const visible: PracticeDiagnostics = await response.json();
	assert.equal(visible.counts.missing_links, 1);
	assert.equal(visible.counts.incomplete_deals, 1);
	assert.equal(visible.counts.conflicting_assignments, 1);
	assert.equal(visible.counts.pending_reviews, 3);
	assert.equal(visible.oldest_pending?.created_at, "2020-02-02T00:00:00.000Z");
	const assignment = visible.repairs.filter(
		({ kind }: { kind: string }) => kind === "assignment_conflict",
	);
	assert.deepEqual(
		assignment.map(({ href }) => href),
		[`/deals?deal=${deal}&proposal=${first}`],
	);
	assert.equal(visible.sources.mail.status, "current");
	assert.deepEqual(visible.sources.calendar, {
		status: "behind",
		last_success_at: "2020-01-02T00:00:00.000Z",
	});
	const before: PracticeDiagnostics = await (await read("dell")).json();
	assert.deepEqual(before.sources.mail, {
		status: "unknown",
		last_success_at: null,
	});
	assert.equal(before.sources.calendar.status, "unknown");
	assert.equal(before.counts.pending_reviews, 0);
	assert.equal(before.counts.conflicting_assignments, 0);
	assert.equal(before.oldest_pending, null);
	assert.equal((await read("member")).status, 403);
	assert.equal(
		(
			await door.request({ user: "joe" }, path, {
				method: "GET",
				headers: { Cookie: "" },
			})
		).status,
		401,
	);
	assert.equal(
		(await door.request({ user: "joe" }, path, { method: "POST" })).status,
		404,
	);

	await door.db.query(`begin; set local engine.job = 'mail_capture'; set local engine.user_id = '${dell}';
		insert into activity (id, kind, happened_at) values ('${hiddenMail}', 'email', '2020-01-01');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${hiddenMail}', 'example-dell', 'mail@example.test', 'Example private mail', 'Example private evidence');
		insert into email_mailbox (activity_id, user_id) values ('${hiddenMail}', '${dell}');
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, created_at) values
			('possible_new_deal', '${hiddenMail}', 'email', 'Example private evidence', 'mail_capture', '2020-01-01');
		set local engine.job = '';
		insert into knowledge_item (id, kind, private_to_user_id) values ('${revision}', 'lesson', '${dell}');
		insert into knowledge_revision (item_id, title) values ('${revision}', 'Example private revision');
		commit;`);
	assert.deepEqual(await (await read("joe")).json(), visible);
	const after: PracticeDiagnostics = await (await read("dell")).json();
	assert.equal(after.counts.pending_reviews, 1);
	assert.equal(after.counts.proof_gaps, 1);
	assert.ok(
		after.repairs.some(
			({ href }: { href: string }) =>
				href === `/knowledge?item=${revision}&version=1`,
		),
	);
	const [dismissal] = await door.save(
		{ user: "joe" },
		`proposals/${first}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "dismiss",
			reason: "Use the other assignment",
		},
	);
	assert.equal(dismissal, 200);
	await door.db.query(`begin; set local engine.job = 'old_system';
		insert into todo (key, completion_mode) values ('sample_proof', 'evidence');
		insert into deal_todo_progress (deal_id, todo_key, completed_at) values ('${deal}', 'sample_proof', now());
		insert into next_step (deal_id, owner_party_id, item_title, what, source_ref) values
			('${deal}', '${joe}', 'Sample drawings', 'Check sample drawings', 'sample:drawings'),
			('${deal}', '${joe}', 'Sample drawings', 'Check sample drawings', 'sample:drawings'),
			('${deal}', '${joe}', 'Sample drawings', 'Check sample drawings', 'sample:drawings'),
			('${deal}', '${joe}', 'Sample drawings', 'Check sample drawings', 'sample:other');
		commit;`);
	const audited: PracticeDiagnostics = await (await read("joe")).json();
	assert.equal(audited.counts.decided, 1);
	assert.equal(audited.counts.overridden, 1);
	assert.equal(audited.counts.duplicate_effects, 2);
	assert.equal(audited.counts.proof_gaps, 1);
	assert.ok(
		audited.repairs.some(
			({ kind, href }) =>
				kind === "missing_deal_proof" && href === `/deals?deal=${deal}`,
		),
	);
	const duplicate = audited.repairs.find(
		({ kind }) => kind === "duplicate_step",
	);
	assert.equal(
		duplicate?.href,
		`/deals?deal=${deal}&focus=next-step&step=${duplicate?.key}`,
	);
	const restricted: PracticeDiagnostics = await (await read("dell")).json();
	assert.deepEqual(restricted.counts, {
		...after.counts,
		duplicate_effects: 2,
		proof_gaps: 2,
	});
});
