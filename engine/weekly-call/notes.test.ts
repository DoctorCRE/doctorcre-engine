import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { weeklyCallAccess, weeklyCalls } from "./session.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const client = id(3);
const clinic = id(11);
const dental = id(12);
const week = "2026-12-14";

type Answer = { status: number; body: Record<string, unknown> };

async function noteFixture(t: TestContext) {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-12-16T18:00Z"),
	});
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('research', 'Research');
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Partner One'),
			('${dell}', 'person', 'Example Partner Two'), ('${client}', 'company', 'Example Client');
		update party set how_found = 'referral' where id = '${client}';
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		set local engine.job = ''; set local engine.user_id = '${joe}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into deal (id, name, owner_user_id, created_at) values
			('${clinic}', 'Example Clinic', '${joe}', '2026-11-02'), ('${dental}', 'Example Dental', '${dell}', '2026-11-02');
		insert into deal_party (deal_id, party_id, role) select id, '${client}', 'client' from deal;
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_user_id)
			select id, 'research', created_at, created_at, '${joe}' from deal;
		alter table deal_phase_change enable trigger stamp_change;
		commit;
	`);
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("stamp", { user: c.req.header("Example-Partner") ?? "" });
		await next();
	});
	app.route("/api/engine", weeklyCalls);
	const published: {
		id: string;
		topic: string;
		version: unknown;
		audience: unknown;
	}[] = [];
	const LIVE_CHANNEL = {
		getByName: () => ({
			async fetch(publish: Request) {
				const { notices } = (await publish.json()) as {
					notices: {
						id: string;
						topic: string;
						version: unknown;
						audience: unknown;
					}[];
				};
				published.push(...notices);
				return new Response(null, { status: 204 });
			},
		}),
	};
	const env = {
		DATABASE_WRITER: { connectionString: database.connectionString },
		DEAL_DOCUMENTS: { get: async () => null },
		LIVE_CHANNEL,
	};
	const api = async (
		user: string,
		path: string,
		body?: object,
	): Promise<Answer> => {
		const response = await app.request(
			`/api/engine/${path}`,
			{
				headers: {
					"Example-Partner": user,
					"Content-Type": "application/json",
				},
				...(body && { method: "POST", body: JSON.stringify(body) }),
			},
			env,
		);
		return { status: response.status, body: await response.json() };
	};
	const started = await api("joe", "weekly-calls", {
		idempotency_key: randomUUID(),
		week_of: week,
	});
	assert.equal(started.status, 201, JSON.stringify(started.body));
	const callId = String(started.body.id);
	const note = (
		user: string,
		deal: string,
		revision: number,
		text: string,
		key = randomUUID(),
	) =>
		api(user, `weekly-calls/${callId}/notes`, {
			idempotency_key: key,
			deal_id: deal,
			revision,
			text,
		});
	const deal = async (user: string, dealId: string) => {
		const { body } = await api(user, `weekly-calls?week_of=${week}`);
		assert.ok(Array.isArray(body.roster));
		return body.roster.find((row) => row.id === dealId);
	};
	return { ...database, api, note, deal, callId, published };
}

test("two saves on one revision keep one note and show the other partner a conflict to compare", async (t) => {
	const { note, deal, db } = await noteFixture(t);
	const writes = [
		{ user: "joe", text: "Tour moved to Thursday." },
		{ user: "dell", text: "Lender wants the rent roll." },
	];
	const answers = await Promise.all(
		writes.map(({ user, text }) => note(user, clinic, 1, text)),
	);
	// Either partner can win the row lock; the other compares and saves again.
	const loser = writes[answers.findIndex(({ status }) => status === 409)];
	const [saved, refused] = answers.sort((a, b) => a.status - b.status);
	assert.equal(saved?.status, 201, JSON.stringify(saved?.body));
	assert.equal(refused?.status, 409, JSON.stringify(refused?.body));
	assert.equal(refused?.body.rule, "weekly_call_deal_revision");
	assert.equal(refused?.body.revision, 2);
	assert.ok(Array.isArray(refused?.body.notes));
	assert.equal(refused.body.notes.length, 1);
	assert.equal(saved.body.revision, 2);
	assert.ok(loser);

	const retried = await note(loser.user, clinic, 2, loser.text);
	assert.equal(retried.status, 201, JSON.stringify(retried.body));
	const shared = await deal("joe", clinic);
	assert.equal(shared.evidence_revision, 3);
	assert.deepEqual(shared.notes.map((row: { by: string }) => row.by).sort(), [
		"dell",
		"joe",
	]);
	const { rows } = await db.query(
		`select a.kind, ab.deal_id from activity a join activity_about ab on ab.activity_id = a.id`,
	);
	assert.deepEqual(rows, [
		{ kind: "note", deal_id: clinic },
		{ kind: "note", deal_id: clinic },
	]);
	assert.deepEqual((await deal("dell", dental)).notes, []);
});

test("a deal parked during the call reads as unavailable and takes no new note", async (t) => {
	const { note, deal, db, connectionString, callId } = await noteFixture(t);
	assert.equal((await note("joe", dental, 1, "Lease draft sent.")).status, 201);
	await db.query(`begin; set local engine.user_id = '${dell}';
		update deal set parking_reason = 'client_paused' where id = '${dental}'; commit`);
	const refused = await note("joe", dental, 2, "Follow up next week.");
	assert.equal(refused.status, 409);
	assert.equal(refused.body.rule, "weekly_call_deal_unavailable");
	const parked = await deal("dell", dental);
	assert.equal(parked.active, false);
	assert.deepEqual(
		parked.notes.map((row: { text: string }) => row.text),
		["Lease draft sent."],
	);
	assert.deepEqual(await weeklyCallAccess(connectionString, "dell", callId), {
		partner: "dell",
		deal_ids: [clinic],
	});
});

test("a replayed note lands once, bad requests write nothing, and an ended call takes no notes", async (t) => {
	const { note, api, db, callId } = await noteFixture(t);
	const key = randomUUID();
	const first = await note("joe", clinic, 1, "Tour moved to Thursday.", key);
	const again = await note("joe", clinic, 1, "Tour moved to Thursday.", key);
	assert.equal(again.status, 201);
	assert.deepEqual(again.body, { replayed: true, ...first.body });
	assert.equal(
		(await note("joe", clinic, 1, "Changed words.", key)).status,
		409,
	);
	assert.equal((await note("joe", clinic, 2, "   ")).status, 400);
	assert.equal(
		(
			await api("joe", `weekly-calls/${randomUUID()}/notes`, {
				idempotency_key: randomUUID(),
				deal_id: clinic,
				revision: 2,
				text: "Nowhere",
			})
		).status,
		404,
	);
	const ended = await api("dell", `weekly-calls/${callId}/end`, {
		idempotency_key: randomUUID(),
		revision: 1,
	});
	assert.equal(ended.status, 200, JSON.stringify(ended.body));
	const late = await note("joe", clinic, 2, "After the call.");
	assert.equal(late.status, 409);
	assert.equal(late.body.rule, "weekly_call_ended");
	const { rows } = await db.query(
		"select count(*)::int as notes from activity",
	);
	assert.deepEqual(rows, [{ notes: 1 }]);
});

test("a shared note from before the call started stays out of the call's notes", async (t) => {
	const { note, deal, db, callId } = await noteFixture(t);
	const saved = await note("joe", clinic, 1, "Tour moved to Thursday.");
	assert.equal(saved.status, 201, JSON.stringify(saved.body));
	assert.equal((await deal("joe", clinic)).notes.length, 1);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		update activity set happened_at = call.started_at - interval '1 minute'
		from weekly_call call where call.id = '${callId}' and activity.kind = 'note';
		commit;
	`);
	assert.deepEqual((await deal("joe", clinic)).notes, []);
});

test("saving a weekly call note queues deal_note_added triage, wakes the authoring partner's Mac, and skips duplicates on replay", async (t) => {
	const { note, db, callId, published } = await noteFixture(t);
	published.length = 0;
	const triage = async (activityId: unknown) =>
		(
			await db.query<{
				occurrence_key: string;
				owner_user_id: string;
				record_kind: string;
				change_version: boolean;
				job_id: string | null;
				state: string | null;
			}>(
				`select e.occurrence_key, e.owner_user_id, e.record_kind,
					e.source_version = (
						select max(id)::text from change
						where table_name = 'activity' and record = jsonb_build_object('id', e.record_id)
					) as change_version,
					e.job_id, w.state
				from doc_event e left join doc_work w on w.id = e.job_id
				where e.kind = 'deal_note_added' and e.record_id = $1
				order by e.occurrence_key`,
				[activityId],
			)
		).rows;

	const key = randomUUID();
	const saved = await note(
		"dell",
		clinic,
		1,
		"Tenant requested a three-year extension option.",
		key,
	);
	assert.equal(saved.status, 201, JSON.stringify(saved.body));
	const events = await triage(saved.body.activity_id);
	assert.equal(events.length, 1);
	assert.ok(events[0]?.job_id);
	assert.deepEqual(events[0], {
		occurrence_key: `deal_note:${saved.body.activity_id}:${clinic}`,
		owner_user_id: dell,
		record_kind: "activity",
		change_version: true,
		job_id: events[0].job_id,
		state: "queued",
	});
	assert.deepEqual(
		published.filter(({ topic }) => topic === "doc_work"),
		[
			{
				id: events[0].job_id,
				topic: "doc_work",
				version: null,
				audience: { kind: "user_mac", userId: dell },
			},
		],
	);
	assert.deepEqual(
		published.filter(({ topic }) => topic === "weekly_call"),
		[
			{
				id: callId,
				topic: "weekly_call",
				version: null,
				audience: { kind: "tabs" },
			},
		],
	);

	const replay = await note(
		"dell",
		clinic,
		1,
		"Tenant requested a three-year extension option.",
		key,
	);
	assert.equal(replay.status, 201);
	assert.deepEqual(replay.body, { replayed: true, ...saved.body });
	assert.deepEqual(await triage(saved.body.activity_id), events);
	assert.equal(published.filter(({ topic }) => topic === "doc_work").length, 1);

	const conflict = await note("joe", clinic, 1, "Stale revision note.");
	assert.equal(conflict.status, 409);
	assert.equal(published.filter(({ topic }) => topic === "doc_work").length, 1);
	assert.equal(
		(await db.query("select from doc_event where kind = 'deal_note_added'"))
			.rowCount,
		1,
	);
});
