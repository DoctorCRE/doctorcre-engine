import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { docWorkWeeklyMediaType } from "../../shared/doc-work.ts";
import { livePublishContext } from "../live/publish.ts";
import { centralWeek, shiftDay } from "../opportunities/timing.ts";
import { copyTest } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";
import type { WeeklyMediaBucket } from "./media.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const JOE = id(1);
const DELL = id(2);
const CLIENT = id(3);
const DEAL = id(10);
const DELL_DEAL = id(11);
const OLD_NOTE = id(30);

// Text inputs only put, read and clean up whole objects.
function bucket(): WeeklyMediaBucket {
	const objects = new Map<string, Uint8Array>();
	const unused = async () => {
		throw new Error("Text inputs never stream parts");
	};
	return {
		async head(key) {
			const bytes = objects.get(key);
			return bytes ? { size: bytes.byteLength, httpMetadata: {} } : null;
		},
		async get(key) {
			const bytes = objects.get(key);
			return bytes
				? {
						size: bytes.byteLength,
						httpMetadata: {},
						body: new Response(bytes).body,
						arrayBuffer: async () => bytes.slice().buffer,
						text: async () => new TextDecoder().decode(bytes),
					}
				: null;
		},
		async put(key, value) {
			objects.set(
				key,
				new Uint8Array(await new Response(value as BodyInit).arrayBuffer()),
			);
			return {};
		},
		async delete(keys) {
			for (const key of [keys].flat()) objects.delete(key);
		},
		createMultipartUpload: unused,
		resumeMultipartUpload: () => {
			throw new Error("Text inputs never stream parts");
		},
	} as WeeklyMediaBucket;
}

async function weeklyApp(t: TestContext) {
	// Keep the mocked clock on the current real week so PostgreSQL's 7-day input
	// retention trigger (clock_timestamp() < expires_at) never expires.
	const realNow = new Date();
	const nowMs = realNow.getTime();
	const weekOf = centralWeek(realNow.toISOString());
	const dealCreatedOn = shiftDay(weekOf, -30);
	const oldNoteAt = new Date(nowMs - 4 * 86_400_000).toISOString();
	const thirtyMinutesEarlier = new Date(nowMs - 30 * 60_000).toISOString();
	const endedAt =
		centralWeek(thirtyMinutesEarlier) === weekOf
			? thirtyMinutesEarlier
			: realNow.toISOString();
	t.mock.timers.enable({
		apis: ["Date"],
		now: nowMs,
	});
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into party (id, kind, name) values ('${JOE}', 'person', 'Example Partner One'),
			('${DELL}', 'person', 'Example Partner Two');
		insert into party (id, kind, name, how_found) values ('${CLIENT}', 'person', 'Example Client', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into party_role (party_id, role) values ('${CLIENT}', 'client');
		insert into client (party_id) values ('${CLIENT}');
		insert into party_email (party_id, address, label, is_primary)
			values ('${CLIENT}', 'client@example.test', 'work', true);
		insert into deal (id, name, owner_user_id, created_at) values
			('${DEAL}', 'Example Clinic', '${JOE}', '${dealCreatedOn}'),
			('${DELL_DEAL}', 'Example Dental', '${DELL}', '${dealCreatedOn}');
		insert into deal_party (deal_id, party_id, role) select id, '${CLIENT}', 'client' from deal;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select id, '${dealCreatedOn}', 'research' from deal;
		insert into activity (id, kind, happened_at, summary)
			values ('${OLD_NOTE}', 'note', '${oldNoteAt}', 'An older note from before the call.');
		insert into activity_about (activity_id, deal_id) values ('${OLD_NOTE}', '${DEAL}');
		-- Filed inside this week's window, so preparation pins it as evidence.
		set local session_replication_role = replica;
		update activity set changed_at = '${oldNoteAt}' where id = '${OLD_NOTE}';
		update activity_about set changed_at = '${oldNoteAt}' where activity_id = '${OLD_NOTE}';
		set local session_replication_role = origin;
		commit;
	`);
	const notices: { topic: string; id: string }[] = [];
	const env = {
		DATABASE: { connectionString: database.connectionString },
		DATABASE_WRITER: { connectionString: database.connectionString },
		DEAL_DOCUMENTS: bucket(),
		LIVE_CHANNEL: {
			getByName: () => ({
				fetch: async (request: Request) => {
					const body: { notices: { topic: string; id: string }[] } =
						await request.json();
					notices.push(...body.notices);
					return new Response(null, { status: 204 });
				},
			}),
		},
	};
	const app = new Hono();
	app.use("*", async (c, next) => {
		const slug = c.req.header("Example-Partner") ?? "";
		c.set("partner" as never, { slug, display: slug } as never);
		return livePublishContext.run(env, next);
	});
	app.route("/", partnerApi);
	const call = async (
		partner: string,
		path: string,
		body?: object,
		headers: Record<string, string> = {},
	) => {
		const response = await app.request(
			`/api/engine/${path}`,
			{
				headers: {
					"Example-Partner": partner,
					"Content-Type": "application/json",
					...headers,
				},
				...(body && {
					method: "POST",
					body: JSON.stringify({ idempotency_key: randomUUID(), ...body }),
				}),
			},
			env,
		);
		return {
			status: response.status,
			type: response.headers.get("Content-Type"),
			body: (await response.json()) as Record<string, unknown>,
		};
	};
	const read = async (partner: string) => {
		const answer = await call(partner, `weekly-calls?week_of=${weekOf}`);
		assert.equal(answer.status, 200, JSON.stringify(answer.body));
		return answer.body as {
			call: { id: string; revision: number; ended_at: string | null };
			roster: { id: string; notes: { text: string }[] }[];
			inputs: { progress: string }[];
			coverage: { deal_id: string; preparation: unknown }[];
		};
	};
	return { call, read, notices, db: database.db, weekOf, endedAt };
}

test("both partners run one call through the mounted routes, and each owner alone sees their preparation", async (t) => {
	const { call, read, notices, weekOf } = await weeklyApp(t);
	const started = await call("joe", "weekly-calls", { week_of: weekOf });
	assert.equal(started.status, 201, JSON.stringify(started.body));
	const callId = String(started.body.id);
	const joined = await call("dell", "weekly-calls", { week_of: weekOf });
	assert.equal(joined.body.id, callId);

	const noted = await call("dell", `weekly-calls/${callId}/notes`, {
		deal_id: DELL_DEAL,
		revision: 1,
		text: "Example Dental wants the plans Friday.",
	});
	assert.equal(noted.status, 201, JSON.stringify(noted.body));
	const live = await read("joe");
	assert.deepEqual(
		live.roster.map(({ id, notes }) => [id, notes.map(({ text }) => text)]),
		[
			[DEAL, []],
			[DELL_DEAL, ["Example Dental wants the plans Friday."]],
		],
		"a deal's older notes stay out of the call",
	);

	const ended = await call("joe", `weekly-calls/${callId}/end`, {
		revision: live.call.revision,
	});
	assert.equal(ended.status, 200, JSON.stringify(ended.body));
	const wrapped = await read("joe");
	const prepared = await call("joe", `weekly-calls/${callId}/prepare`, {
		revision: wrapped.call.revision,
		facts: [],
	});
	assert.equal(prepared.status, 200, JSON.stringify(prepared.body));

	const preparation = async (partner: string) =>
		Object.fromEntries(
			(await read(partner)).coverage.map(({ deal_id, preparation }) => [
				deal_id,
				preparation !== null,
			]),
		);
	assert.deepEqual(await preparation("joe"), {
		[DEAL]: true,
		[DELL_DEAL]: false,
	});
	assert.deepEqual(
		(await read("joe")).roster.map(({ id, notes }) => [id, notes.length]),
		[
			[DEAL, 0],
			[DELL_DEAL, 1],
		],
		"preparation pins the week's older notes as evidence, not as the call's notes",
	);
	assert.deepEqual(await preparation("dell"), {
		[DEAL]: false,
		[DELL_DEAL]: true,
	});

	// A transcript that arrives after the wrap still joins this call.
	const late = await call("dell", `weekly-calls/${callId}/inputs`, {
		attempt_id: randomUUID(),
		source_kind: "text",
		consent_confirmed: true,
		content_type: "text/plain",
		text: "Joe: Example Clinic signed the letter of intent.",
	});
	assert.equal(late.status, 201, JSON.stringify(late.body));
	assert.deepEqual(
		(await read("joe")).inputs.map(({ progress }) => progress),
		["waiting_for_mac"],
	);

	assert.deepEqual(
		[...new Set(notices.map(({ topic, id }) => `${topic}:${id}`))].filter(
			(key) => key.startsWith("weekly_call:"),
		),
		[`weekly_call:${callId}`],
		"every committed save told the tabs to reread this call",
	);
	assert.ok(notices.filter(({ topic }) => topic === "weekly_call").length >= 5);
});

test("a preceding App's Home reads never see weekly work, while the new representation does", async (t) => {
	const { call, weekOf, endedAt } = await weeklyApp(t);
	const started = await call("joe", "weekly-calls", {
		week_of: weekOf,
		ended_at: endedAt,
	});
	assert.equal(started.status, 201, JSON.stringify(started.body));
	const imported = await call(
		"joe",
		`weekly-calls/${String(started.body.id)}/inputs`,
		{
			attempt_id: randomUUID(),
			source_kind: "text",
			consent_confirmed: true,
			content_type: "text/plain",
			text: "Joe: Example Clinic signed the letter of intent.",
		},
	);
	assert.equal(imported.status, 201, JSON.stringify(imported.body));

	for (const path of ["doc/work/ready", "doc/work/ranked"]) {
		for (const accept of [undefined, "*/*", "application/json"]) {
			const preceding = await call(
				"joe",
				path,
				undefined,
				accept ? { Accept: accept } : {},
			);
			assert.equal(preceding.status, 200, JSON.stringify(preceding.body));
			assert.doesNotMatch(
				JSON.stringify(preceding.body),
				/weekly_call|weekly_update/,
			);
		}
		const current = await call("joe", path, undefined, {
			Accept: docWorkWeeklyMediaType,
		});
		assert.equal(current.status, 200, JSON.stringify(current.body));
		assert.equal(current.type, docWorkWeeklyMediaType);
	}
});
