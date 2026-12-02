import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { URL } from "node:url";
import {
	type AttentionInterruptPush,
	dispatchAttentionInterrupts,
} from "./attention-interrupts.ts";
import { changeChildJob, finishChildJob } from "./doc-child-jobs.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { dispatchDocSkillPush } from "./doc-skill-push.ts";
import { runMorningDigest } from "./morning-digest.ts";
import { useFixturePartners } from "./test-copy.ts";
import { workingDocTurn } from "./test-doc-skill-update.ts";
import { doorTest } from "./test-door.ts";

test("Doc skill push leaves eligible events unreserved without a sink", async () => {
	const fixture = doorTest();
	await fixture.setup();
	await useFixturePartners(fixture.db);
	try {
		const owner = randomUUID();
		await fixture.db.query(`begin; set local engine.job = 'old_system';
			insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
			insert into app_user (id, slug) values ('${owner}', 'partner_a');
			insert into user_preference (user_id, time_zone, push_to_device) values ('${owner}', 'UTC', true);
			commit;`);
		const turn = await workingDocTurn(
			fixture.db,
			fixture.writerUrl,
			owner,
			"deal",
		);
		assert.equal(await turn.finish("result"), 204);
		await fixture.db.query(`begin; set local engine.user_id = '${owner}';
			update home_update set created_at = '2026-12-02T13:00:00Z' where event_key = '${turn.turn_id}';
			commit;`);
		const tick = new Date("2026-12-02T13:01:00Z");
		const bindings = {
			DATABASE_WRITER: { connectionString: fixture.writerUrl },
		};
		await dispatchDocSkillPush(bindings, tick);
		const { rows } = await fixture.db.query(
			"select event_key, reserved_at from doc_skill_push_event where user_id = $1",
			[owner],
		);
		assert.deepEqual(rows, [{ event_key: turn.turn_id, reserved_at: null }]);
		const delivered: unknown[] = [];
		await dispatchDocSkillPush(
			{
				...bindings,
				DOC_SKILL_PUSH: {
					deliver: async (event) => {
						delivered.push(event);
					},
				},
			},
			tick,
		);
		assert.deepEqual(delivered, [
			{
				user_id: owner,
				event_key: turn.turn_id,
				kind: "doc_skill_result",
				title: "Doc's result is ready",
				open_url: `/doc-chats?chat=${turn.conversation_id}&turn=${turn.turn_id}`,
				doc_skill: {
					target: turn.target,
					conversation_id: turn.conversation_id,
					turn_id: turn.turn_id,
				},
			},
		]);
	} finally {
		await fixture.db.query("rollback");
		await fixture.cleanup();
	}
});

test("26 overnight Doc events stay grouped past quiet end and one resolved child question drops out", async (t) => {
	const fx = doorTest();
	await fx.setup();
	await useFixturePartners(fx.db);
	t.after(fx.cleanup);
	const owner = randomUUID();
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		insert into user_preference (user_id, time_zone, quiet_from, quiet_until, push_to_device)
		values ('${owner}', 'America/Los_Angeles', '22:00', '04:00', true);
		commit;`);
	const events: string[] = [];
	for (let i = 0; i < 25; i++) {
		const turn = await workingDocTurn(fx.db, fx.writerUrl, owner, "deal");
		assert.equal(await turn.finish("result"), 204);
		events.push(turn.turn_id);
	}
	const child = randomUUID();
	const claim = randomUUID();
	const parent = await workingDocTurn(fx.db, fx.writerUrl, owner, "lead");
	assert.ok(parent.target);
	await fx.db.query(
		`insert into doc_child_job (id, owner_user_id, conversation_id, parent_turn_id, lead_id,
			queue_position, idempotency_key, prompt, state, queue_slot, claim_id, claim_until, working_slot)
		values ($1, $2, $3, $4, $5, 1, $1, 'Review the example', 'working', 1, $6,
			clock_timestamp() + interval '1 hour', 1)`,
		[
			child,
			owner,
			parent.conversation_id,
			parent.turn_id,
			parent.target.id,
			claim,
		],
	);
	assert.equal(
		await docLinkOwnerTransaction(fx.writerUrl, owner, (tx) =>
			finishChildJob(tx, owner, claim, {
				kind: "needs_answer",
				text: "What date?",
			}),
		),
		204,
	);
	events.push(claim);
	await fx.db.query(`begin; set local engine.user_id = '${owner}';`);
	await fx.db.query(
		`
		update home_update u set created_at = '2026-12-02T06:00:00Z'::timestamptz + e.position * interval '1 minute'
		from unnest($1::uuid[]) with ordinality e(event_key, position) where u.event_key = e.event_key
	`,
		[events],
	);
	await fx.db.query("commit");
	const attempted: unknown[] = [];
	const ordinary: unknown[] = [];
	const writer = { DATABASE_WRITER: { connectionString: fx.writerUrl } };
	const doc = {
		...writer,
		DOC_SKILL_PUSH: {
			deliver: async (payload: unknown) => {
				ordinary.push(payload);
			},
		},
	};
	const at = (instant: string) => new Date(instant);
	await dispatchDocSkillPush(
		{
			...doc,
			ATTENTION_SWEEP_PUSH: {
				deliver: async () => assert.fail("Window is held"),
			},
		},
		at("2026-12-02T09:30:00Z"),
	);
	const { rows: held } = await fx.db.query(
		`
		select count(*)::int as total from doc_skill_push_event where user_id = $1
			and reserved_at is null and sweep_window_at = '2026-12-02T14:00:00Z'
	`,
		[owner],
	);
	assert.deepEqual(held, [{ total: 26 }]);
	const [available, urgent] = await fx.save(
		{ user: "partner_a" },
		"updates?attention_tier=1",
		{},
		"GET",
	);
	assert.equal(available, 200, JSON.stringify(urgent));
	assert.equal(urgent.unread_count, 1);
	await docLinkOwnerTransaction(fx.writerUrl, owner, (tx) =>
		changeChildJob(tx, child, {
			kind: "answer",
			question_id: claim,
			answer: "Next week",
		}),
	);
	const [afterAnswer, settled] = await fx.save(
		{ user: "partner_a" },
		"updates?attention_tier=1",
		{},
		"GET",
	);
	assert.equal(afterAnswer, 200, JSON.stringify(settled));
	assert.equal(settled.unread_count, 0);
	const failed = randomUUID();
	await fx.db.query(
		`insert into doc_child_job (id, owner_user_id, conversation_id, parent_turn_id, lead_id,
			queue_position, idempotency_key, prompt, state, claim_id)
		values ($1, $2, $3, $4, $5, 2, $1, 'Review another example', 'failed', $6)`,
		[
			failed,
			owner,
			parent.conversation_id,
			parent.turn_id,
			parent.target.id,
			randomUUID(),
		],
	);
	const [failedStatus, needsRetry] = await fx.save(
		{ user: "partner_a" },
		"updates?attention_tier=1",
		{},
		"GET",
	);
	assert.equal(failedStatus, 200, JSON.stringify(needsRetry));
	assert.equal(needsRetry.unread_count, 1);
	const interrupts: AttentionInterruptPush[] = [];
	const interruptEnv = {
		...writer,
		ATTENTION_SWEEP_PUSH: {
			deliverInterrupt: async (payload: AttentionInterruptPush) => {
				assert.equal(
					(
						await fx.db.query(
							"select from attention_interrupt_delivery where user_id = $1 and source_id = $2",
							[owner, failed],
						)
					).rowCount,
					1,
				);
				interrupts.push(payload);
			},
		},
	};
	const {
		rows: [clock],
	} = await fx.db.query<{ tick: Date }>(
		`select ((now() at time zone 'America/Los_Angeles')::date + 1 + time '12:00')
			at time zone 'America/Los_Angeles' as tick`,
	);
	assert.ok(clock);
	const afterFailure = clock.tick;
	await Promise.all([
		dispatchAttentionInterrupts(
			fx.writerUrl,
			interruptEnv.ATTENTION_SWEEP_PUSH.deliverInterrupt,
			afterFailure,
		),
		dispatchAttentionInterrupts(
			fx.writerUrl,
			interruptEnv.ATTENTION_SWEEP_PUSH.deliverInterrupt,
			afterFailure,
		),
	]);
	assert.deepEqual(interrupts, [
		{
			user_id: owner,
			kind: "doc_child_job",
			event_key: failed,
			open_url: "/",
			title: "Doc follow-up needs a retry",
		},
	]);
	await docLinkOwnerTransaction(fx.writerUrl, owner, (tx) =>
		changeChildJob(tx, failed, {
			kind: "retry",
			idempotency_key: randomUUID(),
		}),
	);
	const [, retried] = await fx.save(
		{ user: "partner_a" },
		"updates?attention_tier=1",
		{},
		"GET",
	);
	assert.equal(retried.unread_count, 0);

	const [, prefs] = await fx.save(
		{ user: "partner_a" },
		"preferences",
		{},
		"GET",
	);
	const [edited] = await fx.save({ user: "partner_a" }, "preferences", {
		idempotency_key: randomUUID(),
		base_version: prefs.base_version,
		sweep_times: ["09:00"],
		time_zone: "America/Los_Angeles",
		quiet_from: "22:00",
		quiet_until: "04:00",
		push_to_device: true,
	});
	assert.equal(edited, 200);
	await fx.db.query(`begin; set local engine.job = 'old_system';
		with notice as (
			insert into home_update (user_id, deal_id, what, created_at, held_until)
			select user_id, deal_id, 'Review the routine example', '2026-12-02T13:00:00Z', '2026-12-02T14:00:00Z'
			from home_update where event_key = '${events[0]}' returning user_id, id
		)
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
		select user_id, 'home_update', id, 2 from notice;
		commit;`);

	const sweep = {
		...writer,
		ATTENTION_SWEEP_PUSH: {
			deliver: async (payload: unknown) => {
				const { rows } = await fx.db.query(
					`
					select count(*)::int as total from doc_skill_push_event
					where user_id = $1 and reserved_at is not null
				`,
					[owner],
				);
				assert.deepEqual(rows, [{ total: 26 }]);
				attempted.push(payload);
				throw new Error("Uncertain synthetic delivery");
			},
		},
	};
	const between = at("2026-12-02T13:00:00Z");
	await dispatchDocSkillPush({ ...doc, ...sweep }, between);
	await runMorningDigest(sweep, between);
	assert.deepEqual(ordinary, []);
	assert.deepEqual(attempted, []);
	const workerModule = registerHooks({
		resolve(specifier, context, nextResolve) {
			return specifier === "cloudflare:workers"
				? {
						url: "data:text/javascript,export class WorkerEntrypoint {}",
						shortCircuit: true,
					}
				: nextResolve(specifier, context);
		},
	});
	t.after(() => workerModule.deregister());
	const { default: worker } = await import("./worker-entry.ts");
	const tick = (instant: Date) =>
		worker.scheduled(
			{
				cron: "* * * * *",
				scheduledTime: instant.getTime(),
				noRetry() {},
			},
			{ ...doc, ...sweep },
		);
	const due = at("2026-12-02T14:00:00Z");
	await Promise.all([tick(due), tick(due)]);
	await tick(at("2026-12-02T14:01:00Z"));
	assert.deepEqual(ordinary, []);
	assert.equal(attempted.length, 1);
	assert.partialDeepStrictEqual(attempted[0], {
		user_id: owner,
		item_count: 26,
		open_url: "/",
		title: "Morning Sweep",
		window_at: due.toISOString(),
	});
});

test("a late sweep includes all 26 eligible Doc rows and does not deliver for opt-out or an empty group", async (t) => {
	const fx = doorTest();
	await fx.setup();
	await useFixturePartners(fx.db);
	t.after(fx.cleanup);
	const enabled = randomUUID();
	const optedOut = randomUUID();
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${enabled}', 'person', 'Example Partner'),
			('${optedOut}', 'person', 'Other Partner');
		insert into app_user (id, slug) values ('${enabled}', 'partner_a'), ('${optedOut}', 'partner_b');
		insert into user_preference (user_id, time_zone, quiet_from, quiet_until, push_to_device) values
			('${enabled}', 'America/Los_Angeles', '22:00', '07:00', true),
			('${optedOut}', 'America/Chicago', '22:00', '07:00', false);
		commit;`);
	for (let i = 0; i < 26; i++) {
		const turn = await workingDocTurn(fx.db, fx.writerUrl, enabled, "deal");
		assert.equal(await turn.finish("result"), 204);
	}
	const otherTurn = await workingDocTurn(fx.db, fx.writerUrl, optedOut, "deal");
	assert.equal(await otherTurn.finish("result"), 204);
	await fx.db.query(`begin; set local engine.job = 'old_system';
		update home_update set created_at = '2026-12-02T07:00:00Z' where event_key is not null;
		commit;`);
	const sent: unknown[] = [];
	const tick = (at: string) =>
		runMorningDigest(
			{
				DATABASE_WRITER: { connectionString: fx.writerUrl },
				ATTENTION_SWEEP_PUSH: {
					deliver: async (payload) => {
						sent.push(payload);
					},
				},
			},
			new Date(at),
		);
	await tick("2026-12-02T14:00:00Z");
	assert.deepEqual(sent, []);
	await tick("2026-12-02T15:00:00Z");
	assert.equal(sent.length, 1);
	assert.partialDeepStrictEqual(sent[0], {
		user_id: enabled,
		item_count: 26,
		window_at: "2026-12-02T14:00:00.000Z",
	});
	const empty = await workingDocTurn(fx.db, fx.writerUrl, enabled, "deal");
	assert.equal(await empty.finish("result"), 204);
	await fx.db.query(`begin; set local engine.user_id = '${enabled}';
		update home_update set created_at = '2026-12-03T07:00:00Z', read_at = '2026-12-03T07:10:00Z'
		where event_key = '${empty.turn_id}';
		commit;`);
	await tick("2026-12-03T15:00:00Z");
	assert.equal(sent.length, 1);
});

test("a quiet-hours Doc event committed after its sweep reservation is consumed without another push", async (t) => {
	const fx = doorTest();
	await fx.setup();
	t.after(fx.cleanup);
	await useFixturePartners(fx.db);
	const owner = randomUUID();
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		insert into user_preference (user_id, time_zone, quiet_from, quiet_until, push_to_device)
		values ('${owner}', 'America/Chicago', '22:00', '07:00', true);
		commit;`);
	const finishOvernight = async () => {
		const turn = await workingDocTurn(fx.db, fx.writerUrl, owner, "deal");
		assert.equal(await turn.finish("result"), 204);
		await fx.db.query(`begin; set local engine.user_id = '${owner}';
			update home_update set created_at = '2026-12-02T07:00:00Z' where event_key = '${turn.turn_id}';
			commit;`);
		return turn.turn_id;
	};
	const sweeps: unknown[] = [];
	const ordinary: unknown[] = [];
	const env = {
		DATABASE_WRITER: { connectionString: fx.writerUrl },
		ATTENTION_SWEEP_PUSH: {
			deliver: async (event: unknown) => {
				sweeps.push(event);
			},
		},
		DOC_SKILL_PUSH: {
			deliver: async (event: unknown) => {
				ordinary.push(event);
			},
		},
	};
	const tick = async (at: string) => {
		const now = new Date(at);
		await dispatchDocSkillPush(env, now);
		await runMorningDigest(env, now);
	};
	const window = "2026-12-02T14:00:00Z";
	await finishOvernight();
	await tick(window);
	assert.equal(sweeps.length, 1);
	assert.partialDeepStrictEqual(sweeps[0], { item_count: 1 });

	const late = await finishOvernight();
	const nextTick = "2026-12-02T14:01:00Z";
	await tick(nextTick);
	await tick("2026-12-02T14:02:00Z");
	assert.equal(sweeps.length, 1);
	assert.deepEqual(ordinary, []);
	const { rows } = await fx.db.query(
		`select sweep_window_at = $2::timestamptz as same_window,
			reserved_at = $3::timestamptz as consumed from doc_skill_push_event where event_key = $1`,
		[late, window, nextTick],
	);
	assert.deepEqual(rows, [{ same_window: true, consumed: true }]);
});

test("the checked-in Doc-only scheduled binding delivers quiet-hours events after quiet hours", async (t) => {
	const config = await readFile(
		new URL("../wrangler.jsonc", import.meta.url),
		"utf8",
	);
	assert.match(config, /"binding"\s*:\s*"DOC_SKILL_PUSH"/);
	assert.doesNotMatch(config, /"binding"\s*:\s*"ATTENTION_SWEEP_PUSH"/);
	const fx = doorTest();
	await fx.setup();
	await useFixturePartners(fx.db);
	t.after(fx.cleanup);
	const owner = randomUUID();
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		insert into user_preference (user_id, time_zone, push_to_device, quiet_from, quiet_until)
		values ('${owner}', 'UTC', true, '22:00', '06:00');
		commit;`);
	const event = await workingDocTurn(fx.db, fx.writerUrl, owner, "deal");
	assert.equal(await event.finish("result"), 204);
	await fx.db.query(`begin; set local engine.user_id = '${owner}';
		update home_update set created_at = '2026-12-02T03:00:00Z' where event_key = '${event.turn_id}'; commit;`);
	const hook = registerHooks({
		resolve(specifier, context, nextResolve) {
			return specifier === "cloudflare:workers"
				? {
						url: "data:text/javascript,export class WorkerEntrypoint {}",
						shortCircuit: true,
					}
				: nextResolve(specifier, context);
		},
	});
	t.after(() => hook.deregister());
	const { default: worker } = await import("./worker-entry.ts");
	const events: string[] = [];
	const tick = (at: string) =>
		worker.scheduled(
			{
				cron: "* * * * *",
				scheduledTime: Date.parse(at),
				noRetry() {},
			},
			{
				DATABASE_WRITER: { connectionString: fx.writerUrl },
				DOC_SKILL_PUSH: {
					deliver: async ({ event_key }) => {
						events.push(event_key);
					},
				},
			},
		);
	await tick("2026-12-02T05:59:00Z");
	assert.deepEqual(events, []);
	assert.deepEqual(
		(
			await fx.db.query(
				`select reserved_at, sweep_window_at from doc_skill_push_event
		where event_key = $1`,
				[event.turn_id],
			)
		).rows,
		[{ reserved_at: null, sweep_window_at: null }],
	);
	await tick("2026-12-02T06:00:00Z");
	await tick("2026-12-02T06:01:00Z");
	assert.deepEqual(events, [event.turn_id]);
});
