import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { copyTest } from "../test-copy.ts";
import { deliveryAction, runTerritoryRadar } from "./delivery.ts";

test("delivery acts on the persisted claim and caps retries", () => {
	assert.equal(deliveryAction({ existing: null }), "claim");
	assert.equal(
		deliveryAction({ existing: { status: "sent", attempts: 1 } }),
		"skip_sent",
	);
	assert.equal(
		deliveryAction({ existing: { status: "failed", attempts: 1 } }),
		"retry",
	);
	assert.equal(
		deliveryAction({ existing: { status: "failed", attempts: 3 } }),
		"give_up",
	);
	assert.equal(
		deliveryAction({ existing: { status: "sending", attempts: 1 } }),
		"skip_in_flight",
	);
});

test("the radar branch leaves database bindings untouched outside its Monday window", async () => {
	const env = {
		get DATABASE_WRITER(): never {
			return assert.fail("off-window tick read the writer binding");
		},
	};
	for (const at of [
		"2027-01-03T12:30:00Z",
		"2027-01-04T12:15:00Z",
		"2027-01-04T18:00:00Z",
	]) {
		await runTerritoryRadar(env, new Date(at));
	}
});

const monday = new Date("2027-01-04T12:30:00Z");
const a = "00000000-0000-4000-8000-000000000101";
const b = "00000000-0000-4000-8000-000000000102";

async function mailFixture(
	t: TestContext,
	send: Pick<SendEmail, "send">["send"],
) {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	await fresh.db.query(`
		set engine.job = 'territory_radar';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'example_a', true), ('${b}', 'example_b', true);
		insert into party_email (party_id, address, label, is_primary) values
			('${a}', 'a-alternate@example.test', 'work', false),
			('${a}', 'a@example.test', 'work', true),
			('${b}', 'b@example.test', 'work', false)`);
	return {
		db: fresh.db,
		env: {
			DATABASE_WRITER: { connectionString: fresh.connectionString },
			PARTNER_APP_ORIGIN: "https://app.example.test",
			PORTAL_MAIL: { send },
		},
	};
}

test("staging radar mail leaves from the staging sender", async (t) => {
	const senders: string[] = [];
	const { env } = await mailFixture(t, async (message) => {
		assert.ok("from" in message && typeof message.from === "object");
		senders.push(message.from.email);
		return { messageId: "example" };
	});
	await runTerritoryRadar({ ...env, ENGINE_ENVIRONMENT: "staging" }, monday);
	assert.deepEqual(senders, [
		"portal-staging@doctorcre.com",
		"portal-staging@doctorcre.com",
	]);
});

test("overlapping ticks share one snapshot and send once to each partner's first party email", async (t) => {
	const recipients: unknown[] = [];
	const { env, db } = await mailFixture(t, async (message) => {
		assert.ok("to" in message);
		recipients.push(message.to);
		assert.deepEqual(message.from, {
			name: "DoctorCRE Territory Radar",
			email: "portal@doctorcre.com",
		});
		return { messageId: "example" };
	});
	await Promise.all([
		runTerritoryRadar(env, monday),
		runTerritoryRadar(env, monday),
	]);
	await runTerritoryRadar(env, new Date("2027-01-04T12:45:00Z"));
	assert.deepEqual(recipients.toSorted(), ["a@example.test", "b@example.test"]);
	assert.equal(
		(await db.query("select id from territory_radar_snapshot")).rowCount,
		1,
	);
	assert.deepEqual(
		(
			await db.query(
				"select status, attempts from territory_radar_delivery order by user_id",
			)
		).rows,
		[
			{ status: "sent", attempts: 1 },
			{ status: "sent", attempts: 1 },
		],
	);
});

test("failed sends stop after three attempts and partners without a party email are skipped", async (t) => {
	t.mock.method(console, "warn", () => {});
	const recipients: unknown[] = [];
	const { env, db } = await mailFixture(t, async (message) => {
		assert.ok("to" in message);
		recipients.push(message.to);
		throw new Error("Example send failure");
	});
	await db.query("delete from party_email where party_id = $1", [b]);
	for (const minute of [30, 45, 60, 75]) {
		assert.deepEqual(
			await runTerritoryRadar(env, new Date(Date.UTC(2027, 0, 4, 12, minute))),
			{ skipped: 1 },
		);
	}
	assert.deepEqual(recipients, Array(3).fill("a@example.test"));
	assert.deepEqual(
		(
			await db.query(
				"select status, attempts from territory_radar_delivery order by user_id",
			)
		).rows,
		[{ status: "failed", attempts: 3 }],
	);
});

test("a delivery left sending is never attempted again", async (t) => {
	const { env, db } = await mailFixture(t, async () =>
		assert.fail("claimed delivery sent again"),
	);
	await db.query("delete from party_email where party_id = $1", [b]);
	await db.query(
		`
		with snapshot as (
			insert into territory_radar_snapshot (week_of, composed_at, payload, item_count)
			values ('2027-01-04', $1, $2, 0) returning id
		)
		insert into territory_radar_delivery (snapshot_id, user_id, status, attempts, claimed_at)
		select id, $3, 'sending', 1, $1 from snapshot`,
		[
			monday,
			{
				schema_version: "territory-radar-snapshot.v1",
				week_of: "2027-01-04",
				window: { from: "2026-12-28T12:30:00Z", to: "2027-01-04T12:30:00Z" },
				collector: { last_run_finished_at: null, missing: true },
				top: [],
				corridors: [],
				rumor_watch: [],
				counts: { items: 0, stories: 0, stage_changes: 0 },
			},
			a,
		],
	);
	await runTerritoryRadar(env, new Date("2027-01-04T12:45:00Z"));
	assert.deepEqual(
		(await db.query("select status, attempts from territory_radar_delivery"))
			.rows,
		[{ status: "sending", attempts: 1 }],
	);
});
