import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { doorTest } from "./test-door.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALEX = id(1);
const BLAIR = id(2);
const DEAL = id(10);
const OTHER_DEAL = id(11);
const MEETING = "a1b2c3d4e5f60708";
const OTHER_MEETING = "fedcba9876543210";
const SOURCE = "meeting:a1b2c3d4e5f60708";
const OTHER_SOURCE = "meeting:fedcba9876543210";
const WHAT = "Send the example site plan";
const POST = "/jobs/next-steps";
const ALEX_AGENT = { job: "agent", for_user: "alex" };

type Step = {
	id: string;
	deal_id: string;
	owner_party_id: string;
	what: string;
	hold_until: string | null;
	source_ref: string | null;
	item_title: string | null;
	item_bullets: unknown[];
	call_activity_id: string | null;
	status: string;
	resolution_reason: string | null;
};

function dealFixture() {
	const { db, setup, cleanup, save, writerUrl } = doorTest();

	async function seed() {
		await setup();
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
			insert into party (id, kind, name) values
				('${ALEX}', 'person', 'Alex Example'), ('${BLAIR}', 'person', 'Blair Example');
			insert into app_user (id, slug) values ('${ALEX}', 'alex'), ('${BLAIR}', 'blair');
			insert into deal (id, name, owner_user_id) values
				('${DEAL}', 'Example Deal', '${ALEX}'),
				('${OTHER_DEAL}', 'Second Example Deal', '${ALEX}');
			commit;`);
	}

	const post = (args: object, sponsor = "alex") =>
		save({ job: "agent", for_user: sponsor }, POST, {
			idempotency_key: randomUUID(),
			deal_id: DEAL,
			what: WHAT,
			...args,
		});
	const steps = async () =>
		(
			await db.query<Step>(`select id, deal_id, owner_party_id, what, hold_until::text,
				source_ref, item_title, item_bullets, call_activity_id, status, resolution_reason
				from next_step order by deal_id, owner_party_id, id`)
		).rows;
	const changes = async () =>
		(
			await db.query<{
				change_id: number;
				next_step_id: string;
				action: string;
				resolution: string | null;
			}>(`select id::int as change_id, record->>'id' as next_step_id, action,
				new_value->>'resolution' as resolution
				from change where table_name = 'next_step' order by id`)
		).rows;

	return { db, seed, cleanup, save, writerUrl, post, steps, changes };
}

async function withDeals(
	run: (fixture: ReturnType<typeof dealFixture>) => Promise<void>,
) {
	const fixture = dealFixture();
	await fixture.seed();
	try {
		await run(fixture);
	} finally {
		await fixture.cleanup();
	}
}

type Reply = Awaited<ReturnType<ReturnType<typeof doorTest>["save"]>>;

function created([status, body]: Reply) {
	assert.equal(status, 201, JSON.stringify(body));
	const { next_step_id, change_id } = body;
	assert.ok(typeof next_step_id === "string");
	assert.ok(typeof change_id === "number" && change_id > 0);
	return { next_step_id, change_id };
}

function openConflict(reply: Reply, next_step_id: string) {
	assert.partialDeepStrictEqual(reply, [
		409,
		{ error: "open_step_exists", next_step_id },
	]);
}

function states(steps: Step[]) {
	return Object.fromEntries(steps.map(({ id, status }) => [id, status]));
}

test("only the job door accepts a bare lowercase meeting key, and a checklist item keeps its own source", () =>
	withDeals(async ({ db, save, post, steps, changes }) => {
		const item = {
			title: "Example plan sent",
			bullets: ["First example point"],
			source_ref: "example:call",
		};
		for (const meeting_ref of [
			"A1B2C3D4E5F60708",
			"a1b2c3d4e5f6070",
			"a1b2c3d4e5f607080",
			"g1b2c3d4e5f60708",
			"a1b2c3d4e5f60708 ",
			"a1b2c3d4e5f60708\n",
			"meeting:a1b2c3d4e5f60708",
			"00000000-0000-4000-8000-000000000020",
			null,
			1234567890123456,
		]) {
			assert.partialDeepStrictEqual(
				await post({ meeting_ref }),
				[400, { error: "invalid_field_value", fields: ["meeting_ref"] }],
				JSON.stringify(meeting_ref),
			);
			assert.deepEqual(await steps(), []);
		}

		assert.equal((await post({ meeting_ref: MEETING, item }))[0], 400);
		assert.deepEqual(await steps(), []);

		const signedIn = await save({ user: "alex" }, "/api/engine/next-steps", {
			idempotency_key: randomUUID(),
			deal_id: DEAL,
			what: WHAT,
			meeting_ref: MEETING,
		});
		assert.equal(signedIn[0], 400);
		assert.deepEqual(await steps(), []);
		assert.deepEqual(
			(
				await db.query(`select exists (select from calendar_agenda) as has_agenda,
					exists (select from activity where kind = 'meeting') as has_meeting`)
			).rows,
			[{ has_agenda: false, has_meeting: false }],
		);

		const step = created(await post({ meeting_ref: MEETING }));
		assert.partialDeepStrictEqual(await steps(), [
			{ id: step.next_step_id, deal_id: DEAL, what: WHAT, source_ref: SOURCE },
		]);
		assert.deepEqual(await changes(), [
			{ ...step, action: "insert", resolution: null },
		]);

		const savedItem = created(await post({ item }));
		const rows = await steps();
		assert.equal(rows.length, 2);
		assert.partialDeepStrictEqual(
			rows.find((row) => row.id === savedItem.next_step_id),
			{
				item_title: "Example plan sent",
				item_bullets: ["First example point"],
				source_ref: "example:call",
			},
		);
	}));

test("four overlapping meeting follow-ups return the only insert and cancel nothing", () =>
	withDeals(async ({ db, post, steps, changes, writerUrl }) => {
		assert.deepEqual(await steps(), []);
		const writer = new URL(writerUrl).username;
		const keys = [id(101), id(102), id(103), id(104)];
		await db.query("begin");
		await db.query("select id from deal where id = $1 for update", [DEAL]);

		const finished: { key: string; reply?: Reply; error?: unknown }[] = [];
		const pending = keys.map((key) =>
			post({
				idempotency_key: key,
				meeting_ref: MEETING,
				replaces: "current",
			}).then(
				(reply) => {
					finished.push({ key, reply });
					return reply;
				},
				(error: unknown) => {
					finished.push({ key, error });
					throw error;
				},
			),
		);
		const settled = Promise.allSettled(pending);
		try {
			const deadline = AbortSignal.timeout(15_000);
			let waiting = 0;
			while (waiting < keys.length) {
				deadline.throwIfAborted();
				assert.deepEqual(finished, [], "A writer answered before release");
				await db.query("select pg_stat_clear_snapshot()");
				const { rows } = await db.query<{ waiting: number }>(
					`select count(*)::int as waiting from pg_stat_activity
					where datname = current_database() and usename = $1
					and xact_start is not null and wait_event_type = 'Lock'`,
					[writer],
				);
				waiting = rows[0]?.waiting ?? 0;
			}
			assert.equal(waiting, 4);
			assert.deepEqual(finished, [], "A writer answered before release");
		} finally {
			await db.query("rollback");
			await settled;
		}

		const receipts = (await Promise.all(pending)).map(created);
		const [winner] = receipts;
		assert.ok(winner);
		assert.deepEqual(
			receipts,
			keys.map(() => winner),
		);
		const rows = await steps();
		assert.equal(rows.length, 1);
		assert.partialDeepStrictEqual(rows, [
			{
				id: winner.next_step_id,
				deal_id: DEAL,
				owner_party_id: ALEX,
				what: WHAT,
				status: "open",
				source_ref: SOURCE,
				item_title: null,
				item_bullets: [],
				call_activity_id: null,
				resolution_reason: null,
			},
		]);
		assert.deepEqual(await changes(), [
			{ ...winner, action: "insert", resolution: null },
		]);
	}));

test("meeting identity uses the resolved assignee and deal and leaves the held step intact", () =>
	withDeals(async ({ post, steps }) => {
		const first = created(
			await post({ meeting_ref: MEETING, hold_until: "2035-01-01" }),
		);
		for (const owner of [{ owner: "alex" }, { owner_party_id: ALEX }]) {
			assert.deepEqual(
				created(
					await post(
						{ ...owner, meeting_ref: MEETING, what: "Send the revised plan" },
						"blair",
					),
				),
				first,
			);
		}
		const otherDeal = created(
			await post({ deal_id: OTHER_DEAL, meeting_ref: MEETING }),
		);
		const otherAssignee = created(
			await post({ meeting_ref: MEETING }, "blair"),
		);
		assert.equal(
			new Set([
				first.next_step_id,
				otherDeal.next_step_id,
				otherAssignee.next_step_id,
			]).size,
			3,
		);
		const rows = await steps();
		assert.equal(rows.length, 3);
		assert.partialDeepStrictEqual(rows, [
			{
				id: first.next_step_id,
				deal_id: DEAL,
				owner_party_id: ALEX,
				what: WHAT,
				hold_until: "2035-01-01",
				source_ref: SOURCE,
				status: "open",
			},
			{
				id: otherAssignee.next_step_id,
				deal_id: DEAL,
				owner_party_id: BLAIR,
				what: WHAT,
				source_ref: SOURCE,
				status: "open",
			},
			{
				id: otherDeal.next_step_id,
				deal_id: OTHER_DEAL,
				owner_party_id: ALEX,
				what: WHAT,
				source_ref: SOURCE,
				status: "open",
			},
		]);
	}));

test("fresh keys match only the open occurrence, while saved keys replay ended steps", () =>
	withDeals(async ({ save, post, steps }) => {
		const initial = { idempotency_key: randomUUID(), meeting_ref: MEETING };
		const duplicate = { ...initial, idempotency_key: randomUUID() };
		const first = created(await post(initial));
		assert.deepEqual(created(await post(duplicate)), first);

		openConflict(
			await post({ meeting_ref: OTHER_MEETING }),
			first.next_step_id,
		);
		const second = created(
			await post({ meeting_ref: OTHER_MEETING, replaces: "current" }),
		);
		assert.notEqual(second.next_step_id, first.next_step_id);
		const afterSecond = await steps();
		assert.deepEqual(states(afterSecond), {
			[first.next_step_id]: "cancelled",
			[second.next_step_id]: "open",
		});
		assert.equal(
			afterSecond.find((row) => row.id === second.next_step_id)?.source_ref,
			OTHER_SOURCE,
		);

		openConflict(await post({ meeting_ref: MEETING }), second.next_step_id);
		const current = created(
			await post({ meeting_ref: MEETING, replaces: "current" }),
		);
		assert.notEqual(current.next_step_id, first.next_step_id);
		assert.notEqual(current.next_step_id, second.next_step_id);
		const afterCurrent = await steps();
		assert.deepEqual(states(afterCurrent), {
			[first.next_step_id]: "cancelled",
			[second.next_step_id]: "cancelled",
			[current.next_step_id]: "open",
		});
		assert.equal(
			afterCurrent.find((row) => row.id === current.next_step_id)?.source_ref,
			SOURCE,
		);

		for (const request of [initial, duplicate]) {
			assert.partialDeepStrictEqual(await post(request), [
				201,
				{ ...first, replayed: true },
			]);
		}
		assert.partialDeepStrictEqual(
			await post({ ...initial, meeting_ref: OTHER_MEETING }),
			[409, { error: "key_reuse" }],
		);
		assert.deepEqual(await steps(), afterCurrent);

		assert.partialDeepStrictEqual(
			await save(ALEX_AGENT, "/jobs/next-steps/complete", {
				idempotency_key: randomUUID(),
				deal_id: DEAL,
			}),
			[200, { next_step_id: current.next_step_id, status: "done" }],
		);
		const fresh = created(await post({ meeting_ref: MEETING }));
		assert.ok(!afterCurrent.some((row) => row.id === fresh.next_step_id));
		const final = await steps();
		assert.deepEqual(states(final), {
			[first.next_step_id]: "cancelled",
			[second.next_step_id]: "cancelled",
			[current.next_step_id]: "done",
			[fresh.next_step_id]: "open",
		});
		for (const step of [current, fresh]) {
			assert.equal(
				final.find((row) => row.id === step.next_step_id)?.source_ref,
				SOURCE,
			);
		}
	}));

test("omitted references keep ordinary replacement and replay behavior, including after a meeting", async () => {
	await withDeals(async ({ post, steps }) => {
		const held = created(
			await post({ what: "Check the measurements", hold_until: "2035-01-01" }),
		);
		const other = created(await post({ what: "Ask about parking" }, "blair"));
		assert.partialDeepStrictEqual(await steps(), [
			{
				id: held.next_step_id,
				owner_party_id: ALEX,
				what: "Check the measurements",
				hold_until: "2035-01-01",
				source_ref: null,
				status: "open",
			},
			{
				id: other.next_step_id,
				owner_party_id: BLAIR,
				what: "Ask about parking",
				source_ref: null,
				status: "open",
			},
		]);
		openConflict(
			await post({ what: "Send the floor plan" }),
			held.next_step_id,
		);
		const replacement = {
			idempotency_key: randomUUID(),
			what: "Send the floor plan",
			replaces: "current",
		};
		const floorPlan = created(await post(replacement));
		assert.deepEqual(states(await steps()), {
			[held.next_step_id]: "cancelled",
			[other.next_step_id]: "open",
			[floorPlan.next_step_id]: "open",
		});

		const tour = created(
			await post({ what: "Confirm the tour", replaces: "current" }),
		);
		assert.partialDeepStrictEqual(await post(replacement), [
			201,
			{ ...floorPlan, replayed: true },
		]);
		const final = await steps();
		assert.deepEqual(
			final
				.filter((step) => step.status === "open")
				.map(({ id, what }) => ({ id, what })),
			[
				{ id: tour.next_step_id, what: "Confirm the tour" },
				{ id: other.next_step_id, what: "Ask about parking" },
			],
		);
		assert.equal(
			final.find((row) => row.id === floorPlan.next_step_id)?.status,
			"cancelled",
		);
	});

	await withDeals(async ({ post, steps, changes }) => {
		const meeting = created(await post({ meeting_ref: MEETING }));
		const request = { idempotency_key: randomUUID(), replaces: "current" };
		const ordinary = created(await post(request));
		assert.notEqual(ordinary.next_step_id, meeting.next_step_id);
		assert.notEqual(ordinary.change_id, meeting.change_id);
		assert.partialDeepStrictEqual(await post(request), [
			201,
			{ ...ordinary, replayed: true },
		]);

		const rows = await steps();
		assert.equal(rows.length, 2);
		assert.partialDeepStrictEqual(
			rows.find((row) => row.id === meeting.next_step_id),
			{
				owner_party_id: ALEX,
				what: WHAT,
				status: "cancelled",
				source_ref: SOURCE,
				resolution_reason: "Replaced by a new next step",
			},
		);
		assert.partialDeepStrictEqual(
			rows.find((row) => row.id === ordinary.next_step_id),
			{ owner_party_id: ALEX, what: WHAT, status: "open", source_ref: null },
		);
		const history = await changes();
		assert.deepEqual(
			history.filter((entry) => entry.action === "insert"),
			[
				{ ...meeting, action: "insert", resolution: null },
				{ ...ordinary, action: "insert", resolution: null },
			],
		);
		assert.deepEqual(
			history
				.filter((entry) => entry.resolution === "cancelled")
				.map((entry) => entry.next_step_id),
			[meeting.next_step_id],
		);
	});
});
