import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { useFixturePartners } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import {
	type ContractDateWarningPushSender,
	runContractDateWarnings,
} from "./date-warnings.ts";

const due = "2026-08-13T13:00:00Z";

async function warningFixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	await useFixturePartners(door.db);
	const owner = randomUUID();
	const deal = randomUUID();
	await door.db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner A');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Clinic Lease', 'lease', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-01-01T12:00:00Z', 'negotiation');
		select set_config('engine.user_id', '${owner}', true);
		insert into user_preference (user_id, time_zone, push_to_device) values ('${owner}', 'America/Chicago', true);
		commit;`);
	const [status, body] = await door.save(
		{ user: "partner_a" },
		`deals/${deal}/critical-dates`,
		{
			idempotency_key: randomUUID(),
			kind: "other",
			due_on: "2026-08-20",
			source: "Example executed lease",
		},
	);
	assert.equal(status, 201, JSON.stringify(body));

	const runAt = (iso: string, sender: ContractDateWarningPushSender) =>
		runContractDateWarnings(
			{
				DATABASE_WRITER: { connectionString: door.writerUrl },
				CONTRACT_DATE_WARNING_PUSH: sender,
			},
			new Date(iso),
		);
	const warning = async () => {
		const { rows } = await door.db.query<{
			push_state: string;
			push_attempt_count: number;
		}>(
			"select push_state, push_attempt_count from contract_date_warning where critical_date_id = $1",
			[body.critical_date_id],
		);
		assert.equal(rows.length, 1);
		return rows[0];
	};
	return { runAt, warning };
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

test("two dispatchers racing on one due warning send it once", async (t) => {
	const fx = await warningFixture(t);
	let sends = 0;
	let otherFinished!: () => void;
	const finished = new Promise<void>((resolve) => {
		otherFinished = resolve;
	});
	const sender: ContractDateWarningPushSender = {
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
	assert.deepEqual(await fx.warning(), {
		push_state: "delivered",
		push_attempt_count: 1,
	});
});

test("two reconcilers racing on an uncertain send retry it once", async (t) => {
	const fx = await warningFixture(t);
	const first = await fx.runAt(due, {
		deliver: async () => ({ status: "uncertain", reason: "timeout" }),
	});
	assert.equal(first.push.held_uncertain, 1);

	let sends = 0;
	let asks = 0;
	const bothAsked = barrier(2);
	const sender: ContractDateWarningPushSender = {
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
	const later = "2026-08-13T13:01:00Z";
	const summaries = await Promise.all([
		fx.runAt(later, sender),
		fx.runAt(later, sender),
	]);
	assert.equal(asks, 2);
	assert.equal(sends, 1);
	assert.deepEqual(summaries.map(({ push }) => push.delivered).sort(), [0, 1]);
	assert.deepEqual(await fx.warning(), {
		push_state: "delivered",
		push_attempt_count: 2,
	});
});
