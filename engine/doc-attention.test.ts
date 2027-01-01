import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { readDocAttention } from "./doc-attention.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { readRankedHome } from "./doc-rank.ts";
import { nextPartnerRead } from "./next-connection.ts";
import {
	claim,
	client,
	cleanup,
	connectionString,
	db,
	deal,
	dealWithoutRoles,
	foreignMail,
	issue,
	mail,
	other,
	owner,
	review,
	sameNameDeal,
	send,
	setup,
	tool,
	unstampedMail,
	validateAnswer,
} from "./test-doc-mcp.ts";

test("Doc reads released Attention, exact links, and overdue work for its claim owner", async (t) => {
	await setup();
	t.after(cleanup);
	const snoozed = randomUUID();
	const held = randomUUID();
	const foreignStep = randomUUID();
	const futureReview = randomUUID();
	const unstampedReview = randomUUID();
	const {
		rows: [lateStep],
	} = await db.query<{ id: string }>(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update next_step set due_on = (now() at time zone 'America/Chicago')::date - 3
		from stamp where deal_id = $1 and owner_party_id = $2 returning id`,
		[deal, owner],
	);
	assert.ok(lateStep);
	const late = lateStep.id;
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		update proposal set created_at = now() - interval '1 day' where id = '${review}';
		insert into next_step (id, deal_id, what, owner_party_id, due_on, hold_until, item_title, source_ref)
		select id, deal_id, title, partner, (now() at time zone 'America/Chicago')::date - 3,
			case when held then current_date + 5 end, title, 'synthetic_fixture'
		from (values
			('${snoozed}'::uuid, '${deal}'::uuid, 'Synthetic snoozed task', '${owner}'::uuid, false),
			('${held}', '${deal}', 'Synthetic held task', '${owner}', true),
			('${foreignStep}', '${sameNameDeal}', 'Synthetic partner task', '${other}', false)
		) as steps(id, deal_id, title, partner, held);
		set local engine.user_id = '${owner}';
		insert into activity_about (activity_id, party_id) values ('${mail}', '${client}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id, created_at)
		values ('${futureReview}', 'next_step', '${mail}', 'email', 'Synthetic evidence', 'old_system', '${client}', 'Synthetic unreleased review', '${owner}', now()),
			('${unstampedReview}', 'next_step', '${unstampedMail}', 'email', 'Synthetic unstamped evidence', 'old_system', '${client}', 'Synthetic unstamped review', '${owner}', now());
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${owner}', '${snoozed}', 'snoozed', now() + interval '1 day');
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		values ('${owner}', 'proposal', '${review}', 1, null),
			('${owner}', 'proposal', '${futureReview}', 2, now() + interval '1 day');
		commit;
	`);
	const first = await issue(owner);
	const second = await issue(other);
	const firstClaim = await claim(owner);
	const secondClaim = await claim(other);
	const ownRequest = send(first.credential, firstClaim);
	const otherRequest = send(second.credential, secondClaim);
	const businessState = () =>
		db.query(`
		select (select max(id) from change) as last_change,
			(select jsonb_agg(to_jsonb(m) order by user_id, item_kind, item_id) from home_mark m) as marks,
			(select jsonb_agg(to_jsonb(a) order by recipient_id, source_kind, source_id) from attention_release_assignment a) as releases
	`);
	const before = (await businessState()).rows;

	const own = await tool(ownRequest, "attention_summary", {});
	const ids = own.items.map(({ ref }: { ref: { id: string } }) => ref.id);
	assert.equal(ids[0], review);
	assert.partialDeepStrictEqual(own.items[0], {
		kind: "email",
		activity_id: mail,
		tier: 1,
		ball_user_id: owner,
		ball_display_name: "Example One",
		href: `/inbox/card/suggestion%3A${review}`,
	});
	assert.partialDeepStrictEqual(own.items[ids.indexOf(late)], {
		kind: "follow_up",
		ball_user_id: owner,
		days_late: 3,
		href: `/deals?deal=${deal}&focus=next-step&step=${late}`,
	});
	assert.partialDeepStrictEqual(own.items[ids.indexOf(deal)], {
		kind: "deal",
		attention: { reason: "Late step" },
		href: `/deals?deal=${deal}`,
	});
	for (const id of [
		snoozed,
		held,
		foreignStep,
		futureReview,
		unstampedReview,
		unstampedMail,
		foreignMail,
		sameNameDeal,
	])
		assert.ok(!JSON.stringify(own).includes(id));
	const foreign = await tool(otherRequest, "attention_summary", {});
	assert.partialDeepStrictEqual(
		foreign.items.find(
			({ activity_id }: { activity_id?: string }) =>
				activity_id === foreignMail,
		),
		{ kind: "email", tier: 2, ball_user_id: other },
	);
	for (const id of [mail, review, late, unstampedMail, unstampedReview])
		assert.ok(!JSON.stringify(foreign).includes(id));
	assert.equal(
		(await send(first.credential, secondClaim)("tools/list")).status,
		404,
	);
	await tool(ownRequest, "attention_summary", { partner_id: other }, true);

	const validated = await validateAnswer(ownRequest, {
		kind: "answer",
		text: "Review the message and the overdue follow-up.",
		sources: [own.items[0].source, own.items[ids.indexOf(late)].source],
	});
	assert.deepEqual(
		validated.sources.map(({ href }: { href: string }) => href),
		[
			`/inbox/card/suggestion%3A${review}`,
			`/deals?deal=${deal}&focus=next-step&step=${late}`,
		],
	);
	assert.equal(validated.proposal, null);
	await tool(
		ownRequest,
		"propose_save",
		{
			kind: "note",
			source: own.items[ids.indexOf(deal)].source,
			text: "Synthetic note",
		},
		true,
	);
	assert.deepEqual((await businessState()).rows, before);
});

test("Doc counts released workflow suggestions and links to their exact review", async (t) => {
	await setup();
	t.after(cleanup);
	const suggestion = randomUUID();
	const access = await issue(owner);
	const request = send(access.credential, await claim(owner));
	const baseline = await tool(request, "attention_summary", {});
	await db.query(`
		begin;
		set local engine.job = 'workflow_suggestions';
		insert into proposal (id, kind, deal_id, what, todo_key, evidence, proposed_by_job, created_at)
		values ('${suggestion}', 'workflow_step', '${deal}', 'Check the floor plan', 'representation', 'Synthetic evidence', 'workflow_suggestions', now() - interval '2 days');
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		values ('${owner}', 'proposal', '${suggestion}', 2, now() - interval '1 day');
		commit;
	`);

	const summary = await tool(request, "attention_summary", {});
	assert.partialDeepStrictEqual(
		summary.items.find(
			({ ref }: { ref: { id: string } }) => ref.id === suggestion,
		),
		{
			kind: "follow_up",
			tier: 2,
			ball_user_id: owner,
			ball_display_name: "Example One",
			href: `/inbox/card/suggestion%3A${suggestion}?exact=1`,
		},
	);
	assert.equal(summary.total, baseline.total + 1);
});

test("Doc counts a handed-off workflow suggestion once for the recipient", async (t) => {
	await setup();
	t.after(cleanup);
	const suggestion = randomUUID();
	const access = await issue(other);
	const request = send(access.credential, await claim(other));
	const baseline = await tool(request, "attention_summary", {});
	await db.query(`
		begin;
		set local engine.job = 'workflow_suggestions';
		insert into proposal (id, kind, deal_id, what, todo_key, evidence, proposed_by_job, created_at)
		values ('${suggestion}', 'workflow_step', '${deal}', 'Check the floor plan', 'representation', 'Synthetic evidence', 'workflow_suggestions', now() - interval '30 days');
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		values ('${owner}', 'proposal', '${suggestion}', 2, now() - interval '1 day');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		update proposal set ball_user_id = '${other}' where id = '${suggestion}';
		insert into partner_ask (id, proposal_id, author_id, recipient_id, target_kind, deal_id, created_at)
		values (gen_random_uuid(), '${suggestion}', '${owner}', '${other}', 'deal', '${deal}', now() - interval '22 days');
		commit;
	`);

	const summary = await tool(request, "attention_summary", {});
	const handedOff = summary.items.filter(
		({ ref }: { ref: { id: string } }) => ref.id === suggestion,
	);
	assert.equal(handedOff.length, 1);
	assert.partialDeepStrictEqual(handedOff[0], {
		kind: "follow_up",
		tier: 1,
		rank_reason: "Partner ask",
		ball_user_id: other,
		ball_display_name: "Example Two",
		href: `/inbox/card/suggestion%3A${suggestion}?exact=1`,
	});
	assert.equal(summary.total, baseline.total + 1);
});

for (const linked of [true, false]) {
	test(`Doc links to the exact Home card for a building follow-up ${linked ? "with" : "without"} a deal`, async (t) => {
		await setup();
		t.after(cleanup);
		const building = randomUUID();
		const step = randomUUID();
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into property (id, address) values ('${building}', '100 Example Way');
			${linked ? `insert into deal_property (deal_id, property_id) values ('${deal}', '${building}');` : ""}
			insert into next_step (id, property_id, owner_party_id, what)
			values ('${step}', '${building}', '${owner}', 'Check the building access');
			commit;
		`);
		const access = await issue(owner);
		const summary = await tool(
			send(access.credential, await claim(owner)),
			"attention_summary",
			{},
		);

		assert.partialDeepStrictEqual(
			summary.items.find(({ ref }: { ref: { id: string } }) => ref.id === step),
			{ kind: "follow_up", href: `/?card=next_action%3A${step}` },
		);
	});
}

test("Doc takes Home's first 20 and reports missing work access without losing other sources", async (t) => {
	await setup();
	t.after(cleanup);
	const at = "2026-01-03T17:00:00Z";
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into next_step (deal_id, what, owner_party_id) values ('${dealWithoutRoles}', 'Check terms', '${owner}');
		insert into commission (deal_id, expected) values ('${deal}', 10000);
		with events as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			select 'review-' || n, 'deal_note_added', '${owner}', 'deal', '${deal}', '1' from generate_series(1, 21) n returning id
		)
		insert into doc_work (event_id, owner_user_id, state, title, why_now, finished_at, run_ceiling_seconds, spend_ceiling_cents)
		select id, '${owner}', 'ready', 'Review work', 'Ready for review', now(), 120, 10 from events;
		commit;
	`);
	await nextPartnerRead(connectionString, "joe", async (tx) => {
		const remaining = await docLinkOwnerTransaction(
			connectionString,
			owner,
			async (ownerDb) => {
				const args = [tx, owner, "joe", at, undefined, ownerDb] as const;
				const home = await readRankedHome(...args);
				const doc = await readDocAttention(...args);
				assert.deepEqual(doc.unavailable_sources, []);
				assert.equal(home.items[0]?.kind, "doc_work");
				assert.deepEqual(doc.items, home.items.slice(0, 20));
				assert.equal(doc.total, home.items.length);
				assert.ok(doc.total > 20);
				return home.items.filter((item) => item.kind !== "doc_work");
			},
		);
		const legacy = await readDocAttention(tx, owner, "joe", at);
		assert.deepEqual(legacy.unavailable_sources, ["doc_work"]);
		assert.ok(legacy.items.some((item) => item.record.label === "Check terms"));
		assert.deepEqual(legacy.items, remaining);
	});
});
