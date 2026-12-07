import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	type MorningDigestPushSender,
	morningDigestDedupeKey,
	runMorningDigest,
} from "./morning-digest.ts";
import { useFixturePartners } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const due = "2026-08-10T12:30:00Z";

async function digestFixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	await useFixturePartners(door.db);
	const owner = randomUUID();
	await door.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner A');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		select set_config('engine.user_id', '${owner}', true);
		insert into user_preference (user_id, time_zone, push_to_device) values ('${owner}', 'America/Chicago', true);
		commit;`);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-08-09T15:00:00Z"),
	});
	const [status, body] = await door.save(
		{ user: "partner_a" },
		"preferences/morning-summary",
		{ idempotency_key: randomUUID(), enabled: true, delivery_time: "07:30" },
	);
	assert.equal(status, 200, JSON.stringify(body));

	const runAt = (iso: string, sender: MorningDigestPushSender) =>
		runMorningDigest(
			{
				DATABASE: { connectionString: door.readerUrl },
				DATABASE_WRITER: { connectionString: door.writerUrl },
				MORNING_DIGEST_PUSH: sender,
			},
			new Date(iso),
		);
	const delivery = async () => {
		const { rows } = await door.db.query<{
			push_state: string;
			push_attempt_count: number;
		}>(
			"select push_state, push_attempt_count from morning_digest_delivery where user_id = $1",
			[owner],
		);
		assert.equal(rows.length, 1);
		return rows[0];
	};
	const seedDedupeConflict = () =>
		door.db.query(
			`insert into morning_digest_delivery
				(user_id, summary_on, scheduled_for, dedupe_key, push_state)
			values ($1, '2026-08-09', '2026-08-09T12:30:00Z', $2, 'skipped')`,
			[owner, morningDigestDedupeKey(owner, "2026-08-10")],
		);
	return { runAt, delivery, seedDedupeConflict };
}

// Resolves once `size` callers arrive, so every caller reads before any writes.
function barrier(size: number) {
	let arrived = 0;
	let open!: () => void;
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return () => {
		arrived += 1;
		if (arrived === size) open();
		return opened;
	};
}

test("dispatchers skip a delivery when its deduplication key already exists", async (t) => {
	const fx = await digestFixture(t);
	await fx.seedDedupeConflict();
	let sends = 0;
	const sender: MorningDigestPushSender = {
		deliver: async () => {
			sends += 1;
			return { status: "delivered" };
		},
	};
	const summaries = await Promise.all([
		fx.runAt(due, sender),
		fx.runAt(due, sender),
	]);
	assert.deepEqual(
		summaries.map(({ sweep }) => sweep),
		[
			{ created: 0, existing: 1 },
			{ created: 0, existing: 1 },
		],
	);
	assert.equal(sends, 0);
	assert.deepEqual(await fx.delivery(), {
		push_state: "skipped",
		push_attempt_count: 0,
	});
});

test("two dispatchers racing on one due morning summary send it once", async (t) => {
	const fx = await digestFixture(t);
	let sends = 0;
	let otherFinished!: () => void;
	const finished = new Promise<void>((resolve) => {
		otherFinished = resolve;
	});
	const sender: MorningDigestPushSender = {
		deliver: async () => {
			sends += 1;
			if (sends === 1) await finished;
			return { status: "delivered" };
		},
	};
	const ticks = [fx.runAt(due, sender), fx.runAt(due, sender)];
	for (const tick of ticks) tick.then(otherFinished, otherFinished);
	const summaries = await Promise.all(ticks);
	assert.equal(sends, 1);
	assert.deepEqual(summaries.map(({ push }) => push.delivered).sort(), [0, 1]);
	assert.deepEqual(await fx.delivery(), {
		push_state: "delivered",
		push_attempt_count: 1,
	});
});

test("two reconcilers racing on an uncertain morning summary retry it once", async (t) => {
	const fx = await digestFixture(t);
	const first = await fx.runAt(due, {
		deliver: async () => ({ status: "uncertain", reason: "timeout" }),
	});
	assert.equal(first.push.held_uncertain, 1);

	let sends = 0;
	let asks = 0;
	const bothAsked = barrier(2);
	const sender: MorningDigestPushSender = {
		deliver: async () => {
			sends += 1;
			return { status: "delivered" };
		},
		reconcile: async () => {
			asks += 1;
			await bothAsked();
			return { status: "not_sent" };
		},
	};
	const later = "2026-08-10T12:31:00Z";
	const summaries = await Promise.all([
		fx.runAt(later, sender),
		fx.runAt(later, sender),
	]);
	assert.equal(asks, 2);
	assert.equal(sends, 1);
	assert.deepEqual(summaries.map(({ push }) => push.delivered).sort(), [0, 1]);
	assert.deepEqual(await fx.delivery(), {
		push_state: "delivered",
		push_attempt_count: 2,
	});
});
