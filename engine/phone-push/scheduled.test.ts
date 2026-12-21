import assert from "node:assert/strict";
import { createECDH, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, before, type TestContext, test } from "node:test";
import { assignAttentionRelease } from "../attention-sweeps.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { nextTransaction } from "../next-connection.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { workingDocTurn } from "../test-doc-skill-update.ts";
import { doorTest } from "../test-door.ts";
import { runPhonePushAlarm } from "./alarm.ts";
import { writePushDevice } from "./devices.ts";
import { drainPhonePush } from "./outbox.ts";

const origin = "https://app.example.test";
const owner = randomUUID();
const author = randomUUID();
const deal = randomUUID();
const session = { id: "example-session", appUserId: owner, origin };
const template = copyTest();
const hook = registerHooks({
	resolve(specifier, context, nextResolve) {
		return specifier === "cloudflare:workers"
			? {
					url: "data:text/javascript,export class WorkerEntrypoint { constructor(_ctx, env) { this.env = env } }",
					shortCircuit: true,
				}
			: nextResolve(specifier, context);
	},
});
const { default: worker, LiveDoor } = await import("../worker-entry.ts");
hook.deregister();

before(async () => {
	await template.setup();
	await template.db.query(await readSchema("partner-auth.sql"));
	await template.db.query(await readSchema("add-partner-push-devices.sql"));
	await template.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Recipient'), ('${author}', 'person', 'Example Author');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${author}', 'dell', true);
		insert into user_preference (user_id, time_zone, push_to_device, sweep_holds_enabled)
		values ('${owner}', 'America/Chicago', true, true);
		insert into phase (slug, label) values ('research', 'Research');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Lease', '${owner}');
		commit;
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ('joe', '${owner}', 'Example Recipient', 'recipient@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('joe', 'joe', 'google', 'joe', now(), now());
		insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken",
			"googleAuthenticatedAt", "createdAt", "expiresAt", "updatedAt")
		values ('${session.id}', 'joe', 'fixture', '${origin}', 'fixture',
			'2026-01-01', '2026-01-01', '2026-01-30', '2026-01-01');`);
	await template.db.end();
});
after(template.cleanup);

async function fixture(t: TestContext, register = true) {
	const fx = doorTest({ template: template.database });
	await fx.setup();
	t.after(async () => {
		await fx.db.query("rollback");
		await fx.cleanup();
	});
	const vapid = createECDH("prime256v1");
	const publicKey = vapid.generateKeys().toString("base64url");
	const privateKey = Buffer.alloc(32);
	vapid.getPrivateKey().copy(privateKey, 32 - vapid.getPrivateKey().length);
	const wakes = new Map<number, number>();
	const env = {
		DATABASE: { connectionString: fx.readerUrl },
		DATABASE_WRITER: { connectionString: fx.writerUrl },
		PARTNER_APP_ORIGIN: origin,
		PHONE_PUSH_VAPID_PUBLIC_KEY: publicKey,
		PHONE_PUSH_VAPID_PRIVATE_KEY: privateKey.toString("base64url"),
		PHONE_PUSH_VAPID_SUBJECT: "mailto:alerts@example.test",
		LIVE_CHANNEL: {
			getByName: () => ({
				fetch: async (request: Request) => {
					const { phonePushDueAt } = await request.json<{
						phonePushDueAt?: number;
					}>();
					if (phonePushDueAt !== undefined) {
						const { rowCount } = await fx.db.query(
							"select from partner_push_delivery where state = 'pending'",
						);
						wakes.set(phonePushDueAt, rowCount ?? 0);
					}
					return new Response(null, { status: 204 });
				},
			}),
		},
	};

	if (register)
		await nextTransaction(fx.writerUrl, "save", (tx) =>
			writePushDevice(
				tx,
				session,
				{
					kind: "register",
					input: {
						installation_id: randomUUID(),
						idempotency_key: randomUUID(),
						base_generation: 0,
						endpoint: "https://web.push.apple.com/example-fixture",
						p256dh: createECDH("prime256v1")
							.generateKeys()
							.toString("base64url"),
						auth: "A".repeat(22),
						vapid_key_version: "v1",
					},
				},
				new Date("2026-01-08T12:00:00Z"),
			),
		);

	return {
		...fx,
		env,
		wakes,
		tick: async (at: string) =>
			worker.scheduled(
				{
					cron: "* * * * *",
					scheduledTime: Date.parse(at),
					noRetry() {},
				},
				env,
			),
		deliveries: async () =>
			(
				await fx.db.query(
					"select user_id, state from partner_push_delivery order by next_due_at",
				)
			).rows,
		drain: async (at: string) => {
			const sends: Request[] = [];
			await runPhonePushAlarm(env, {
				now: new Date(at),
				armEarlier: async () => {},
				groupQuiet: true,
				http: async (input) => {
					assert.ok(input instanceof Request);
					sends.push(input);
					return new Response(null, { status: 201 });
				},
			});
			return sends;
		},
	};
}

const pending = { user_id: owner, state: "pending" };
const accepted = { user_id: owner, state: "accepted" };

test("the scheduled Worker queues an opted-in morning summary once", async (t) => {
	const fx = await fixture(t);
	await fx.db.query(
		"insert into morning_digest_preference (user_id, enabled) values ($1, true)",
		[owner],
	);
	await fx.tick("2026-01-08T13:30:00Z");
	assert.equal(fx.wakes.get(Date.parse("2026-01-08T13:30:00Z")), 1);
	await fx.tick("2026-01-08T13:45:00Z");
	assert.deepEqual(await fx.deliveries(), [pending]);
	const targets: (string | null)[] = [];
	await drainPhonePush({
		writer: fx.writerUrl,
		origin,
		keyVersion: "v1",
		now: new Date("2026-01-08T13:45:00Z"),
		send: async (job) => {
			targets.push(job.target_ref);
			return { kind: "accepted" };
		},
	});
	assert.deepEqual(targets, [null]);
	assert.deepEqual(await fx.deliveries(), [accepted]);
});

async function addAsk(fx: Awaited<ReturnType<typeof fixture>>) {
	const [status, ask] = await fx.save({ user: "dell" }, "activities", {
		idempotency_key: randomUUID(),
		kind: "note",
		summary: "Review the example plans",
		target: { kind: "deal", id: deal },
		addressed_partner_id: owner,
	});
	assert.equal(status, 201, JSON.stringify(ask));
	const id = ask.partner_ask_id;
	await fx.db.query(
		"update partner_ask set created_at = '2026-01-08T13:00:00Z' where id = $1",
		[id],
	);
	return id;
}

test("the scheduled Worker queues an urgent partner ask once", async (t) => {
	const fx = await fixture(t);
	await addAsk(fx);
	await fx.tick("2026-01-08T13:15:00Z");
	await fx.tick("2026-01-08T13:30:00Z");
	assert.deepEqual(await fx.deliveries(), [pending]);
	assert.equal((await fx.drain("2026-01-08T13:30:00Z")).length, 1);
	assert.deepEqual(await fx.deliveries(), [accepted]);
});

async function addBatchItem(
	fx: Awaited<ReturnType<typeof fixture>>,
	created: string,
) {
	const id = randomUUID();
	const itemDeal = randomUUID();
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${itemDeal}', 'Example Sweep Deal ${itemDeal}', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${itemDeal}', '${created}', 'research');
		set local engine.job = 'workflow_suggestions';
		insert into proposal (id, created_at, deal_id, kind, evidence, what, todo_key, proposed_by_job)
		values ('${id}', '${created}', '${itemDeal}', 'workflow_step', 'Example evidence', 'Review it', 'representation', 'workflow_suggestions');
		commit;`);
	await docLinkOwnerTransaction(fx.writerUrl, owner, (tx) =>
		assignAttentionRelease(
			tx,
			owner,
			{ kind: "proposal", id, tier: 2 },
			new Date(created),
		),
	);
	return id;
}

test("the scheduled Worker queues one delivery per nonempty daily batch without a summary opt-in", async (t) => {
	const fx = await fixture(t);
	for (const [before, due] of [
		["13:45", "14:00"],
		["18:15", "18:30"],
		["22:15", "22:30"],
	]) {
		await addBatchItem(fx, `2026-01-08T${before}:00Z`);
		await addBatchItem(fx, `2026-01-08T${before}:00Z`);
		await fx.tick(`2026-01-08T${before}:00Z`);
		assert.ok(
			(await fx.deliveries()).every(({ state }) => state === "accepted"),
		);
		await fx.tick(`2026-01-08T${due}:00Z`);
		assert.equal(
			(await fx.deliveries()).filter(({ state }) => state === "pending").length,
			1,
		);
		assert.equal((await fx.drain(`2026-01-08T${due}:00Z`)).length, 1);
	}
	assert.deepEqual(await fx.deliveries(), [accepted, accepted, accepted]);
});

async function addWarning(fx: Awaited<ReturnType<typeof fixture>>) {
	const [status, date] = await fx.save(
		{ user: "joe" },
		`deals/${deal}/critical-dates`,
		{
			idempotency_key: randomUUID(),
			kind: "loi_expiry",
			due_on: "2026-01-11",
			source: "Example confirmed term",
		},
	);
	assert.equal(status, 201, JSON.stringify(date));
}

test("the scheduled Worker queues a due contract-date warning once", async (t) => {
	const fx = await fixture(t);
	await addWarning(fx);
	await fx.tick("2026-01-08T14:00:00Z");
	await fx.tick("2026-01-08T14:15:00Z");
	assert.deepEqual(await fx.deliveries(), [pending]);
	assert.equal((await fx.drain("2026-01-08T14:15:00Z")).length, 1);
	assert.deepEqual(await fx.deliveries(), [accepted]);
});

test("a queued read ask is skipped at the phone alarm", async (t) => {
	const fx = await fixture(t);
	const ask = await addAsk(fx);
	await fx.tick("2026-01-08T13:15:00Z");
	assert.deepEqual(await fx.deliveries(), [pending]);
	await fx.db.query(
		"update partner_ask set first_read_at = '2026-01-08T13:16:00Z' where id = $1",
		[ask],
	);
	assert.equal((await fx.drain("2026-01-08T13:30:00Z")).length, 0);
	assert.deepEqual(await fx.deliveries(), [
		{ user_id: owner, state: "skipped" },
	]);
});

test("a queued batch with its only item dismissed is skipped at the phone alarm", async (t) => {
	const fx = await fixture(t);
	const id = await addBatchItem(fx, "2026-01-08T13:45:00Z");
	await fx.tick("2026-01-08T14:00:00Z");
	assert.deepEqual(await fx.deliveries(), [pending]);
	await fx.db.query(
		`begin; set local engine.user_id = '${owner}';
		update proposal set status = 'dismissed', decided_at = '2026-01-08T14:01:00Z',
			decided_by_user_id = '${owner}', dismiss_reason = 'Already reviewed' where id = '${id}';
		commit;`,
	);
	assert.equal((await fx.drain("2026-01-08T14:15:00Z")).length, 0);
	assert.deepEqual(await fx.deliveries(), [
		{ user_id: owner, state: "skipped" },
	]);
});

test("a queued contract-date warning is skipped once its Home update is read", async (t) => {
	const fx = await fixture(t);
	await addWarning(fx);
	await fx.tick("2026-01-08T14:00:00Z");
	assert.deepEqual(await fx.deliveries(), [pending]);
	await fx.db.query(`begin; set local engine.user_id = '${owner}';
		update home_update set read_at = now()
		where checklist_item_ref like 'contract-date-warning:%'; commit;`);
	assert.equal((await fx.drain("2026-01-08T14:15:00Z")).length, 0);
	assert.deepEqual(await fx.deliveries(), [
		{ user_id: owner, state: "skipped" },
	]);
});

test("a coincident summary and sweep wait for quiet hours and queue as one delivery", async (t) => {
	const fx = await fixture(t);
	await addBatchItem(fx, "2026-01-08T13:45:00Z");
	await fx.db.query(
		`insert into morning_digest_preference (user_id, enabled, delivery_time)
		values ($1, true, '08:00')`,
		[owner],
	);
	await fx.db.query(
		`begin; set local engine.user_id = '${owner}';
		update user_preference set quiet_from = '22:00', quiet_until = '08:15'
		where user_id = '${owner}'; commit;`,
	);
	await fx.tick("2026-01-08T14:00:00Z");
	assert.deepEqual(await fx.deliveries(), []);
	await Promise.all([
		fx.tick("2026-01-08T14:15:00Z"),
		fx.tick("2026-01-08T14:15:00Z"),
	]);
	assert.deepEqual(await fx.deliveries(), [pending]);
	assert.equal((await fx.drain("2026-01-08T14:15:00Z")).length, 1);
});

test("due alerts produce no deliveries with notifications off or without an active device", async (t) => {
	for (const registered of [true, false]) {
		await t.test(
			registered ? "notifications off" : "no device",
			async (subtest) => {
				const fx = await fixture(subtest, registered);
				if (registered)
					await fx.db.query(
						`begin; set local engine.user_id = '${owner}';
						update user_preference set push_to_device = false where user_id = '${owner}'; commit;`,
					);
				await fx.db.query(
					"insert into morning_digest_preference (user_id, enabled) values ($1, true)",
					[owner],
				);
				await addAsk(fx);
				await addWarning(fx);
				await addBatchItem(fx, "2026-01-08T13:45:00Z");
				await fx.tick("2026-01-08T13:30:00Z");
				await fx.tick("2026-01-08T14:00:00Z");
				assert.deepEqual(await fx.deliveries(), []);
				assert.deepEqual(await fx.drain("2026-01-08T14:00:00Z"), []);
			},
		);
	}
});

test("the LiveDoor holds overnight Doc results for the scheduled morning sweep", async (t) => {
	const fx = await fixture(t);
	await fx.db.query(`begin; set local engine.user_id = '${owner}';
		update user_preference set quiet_from = '22:00', quiet_until = '07:00'
		where user_id = '${owner}'; commit;`);
	const doc = await workingDocTurn(fx.db, fx.writerUrl, owner, "deal");
	assert.equal(await doc.finish("result"), 204);
	await fx.db.query(`begin; set local engine.user_id = '${owner}';
		update home_update set created_at = '2026-01-08T07:00:00Z'
		where event_key = '${doc.turn_id}'; commit;`);
	const door = Reflect.construct(LiveDoor, [undefined, fx.env]);
	assert.ok(door instanceof LiveDoor);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-01-08T13:15:00Z"),
	});
	const sends = t.mock.method(
		globalThis,
		"fetch",
		async () => new Response(null, { status: 201 }),
	);
	await door.phonePush();
	assert.equal(sends.mock.callCount(), 0);
	assert.deepEqual(await fx.deliveries(), []);
	await fx.tick("2026-01-08T14:00:00Z");
	assert.deepEqual(await fx.deliveries(), [pending]);
	t.mock.timers.setTime(Date.parse("2026-01-08T14:00:00Z"));
	await door.phonePush();
	assert.equal(sends.mock.callCount(), 1);
	assert.deepEqual(await fx.deliveries(), [accepted]);
});
