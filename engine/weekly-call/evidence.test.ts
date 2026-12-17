import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { connect } from "../reader.ts";
import { copyTest } from "../test-copy.ts";
import {
	compareSources,
	type Evidence,
	readDealEvidence,
	readSources,
	type SourceRef,
} from "./evidence.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const JOE = id(1);
const DELL = id(2);
const CLIENT = id(3);
const DEAL = id(4);
const LANDLORD = id(5);
const PROPERTY = id(6);
const CALL = id(7);
const PRIOR = id(8);

const fresh = copyTest();
const kysely = () => connect<DB>(fresh.connectionString);
let db: ReturnType<typeof kysely>;

before(async () => {
	await fresh.setup();
	db = kysely();
	await fresh.db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('landlord', 'Landlord') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research'), ('negotiation', 'Negotiation') on conflict do nothing;
		insert into document_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name) values ('${JOE}', 'person', 'Jordan Example'),
			('${DELL}', 'person', 'Riley Example'), ('${LANDLORD}', 'company', 'Example Holdings');
		insert into party (id, kind, name, how_found) values ('${CLIENT}', 'person', 'Casey Example', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into party_role (party_id, role) values ('${CLIENT}', 'client');
		insert into client (party_id) values ('${CLIENT}');
		insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example Clinic', '${JOE}');
		insert into property (id, address) values ('${PROPERTY}', '1 Example Way');
		insert into deal_property (deal_id, property_id) values ('${DEAL}', '${PROPERTY}');
		insert into deal_party (deal_id, party_id, role) values ('${DEAL}', '${CLIENT}', 'client'),
			('${DEAL}', '${LANDLORD}', 'landlord');
		commit`);
});
after(async () => {
	await db.destroy();
	await fresh.cleanup();
});

const rollback = new Error("rollback");
async function scenario(run: (tx: Transaction<DB>) => Promise<void>) {
	await db
		.transaction()
		.execute(async (tx) => {
			await sql`set local search_path = next, pg_temp; set local TimeZone = 'UTC'; set local engine.job = 'old_system'`.execute(
				tx,
			);
			await run(tx);
			throw rollback;
		})
		.catch((error: unknown) => {
			if (error !== rollback) throw error;
		});
}
const run = (tx: Transaction<DB>, statements: string) =>
	sql.raw(statements).execute(tx);

// Filing times come from the history stamp, so a fixture sets them directly.
const filedAt = (table: string, where: string, at: string) =>
	`set local session_replication_role = replica;
	update ${table} set changed_at = '${at}' where ${where};
	set local session_replication_role = origin;`;

// The first call for the week of December 14: its window starts seven Central days before wrap.
const wrap = (call = CALL, week = "2026-12-14", end = "2026-12-14T16:00Z") =>
	`insert into weekly_call (id, week_of, opened_by_user_id, started_at)
		values ('${call}', '${week}', '${JOE}', '${end}'::timestamptz - interval '1 hour');
	update weekly_call set ended_at = '${end}', revision = 2,
		window_start = coalesce((select max(ended_at) from weekly_call where week_of < '${week}'),
			(('${end}'::timestamptz at time zone 'America/Chicago') - interval '7 days') at time zone 'America/Chicago')
		where id = '${call}';`;

const scope = async (tx: Transaction<DB>, call = CALL, viewer = JOE) => {
	const row = await tx
		.selectFrom("weekly_call")
		.select([
			sql<string>`to_jsonb(window_start)#>>'{}'`.as("window_start"),
			sql<string>`to_jsonb(ended_at)#>>'{}'`.as("cutoff"),
			sql<string>`week_of::text`.as("week_of"),
		])
		.where("id", "=", call)
		.executeTakeFirstOrThrow();
	return { call_id: call, deal_id: DEAL, viewer, ...row };
};

const note = (n: number, at: string, summary = "Example note") =>
	`insert into activity (id, kind, happened_at, summary) values ('${id(n)}', 'note', '${at}', '${summary}');
	insert into activity_about (activity_id, deal_id) values ('${id(n)}', '${DEAL}');
	${filedAt("activity", `id = '${id(n)}'`, at)}
	${filedAt("activity_about", `activity_id = '${id(n)}'`, at)}`;

const email = (
	n: number,
	{
		happened,
		filed,
		history = null,
		mailbox = [],
	}: {
		happened: string;
		filed: string;
		history?: string | null;
		mailbox?: string[];
	},
) =>
	`insert into activity (id, kind, happened_at) values ('${id(n)}', 'email', '${happened}');
	insert into email (activity_id, message_id, sender, subject, body, authored, history)
		values ('${id(n)}', '<m${n}@example.test>', 'casey@example.test', 'Example', 'Example body',
			${history === null ? "null, null" : `'Example authored words', '${history}'`});
	${mailbox.map((user) => `insert into email_mailbox (activity_id, user_id) values ('${id(n)}', '${user}');`).join("\n")}
	insert into activity_about (activity_id, deal_id) values ('${id(n)}', '${DEAL}');
	${filedAt("activity", `id = '${id(n)}'`, happened)}
	${filedAt("activity_about", `activity_id = '${id(n)}'`, filed)}`;

// A confirmed call excerpt filed as one note on the deal during this call.
const filedExcerpt = (n: number) =>
	`insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, expires_at, object_key)
		values ('${id(n)}', '${CALL}', '${id(n + 1)}', 'text', '${JOE}', '2999-01-01T00:00Z', 'weekly-calls/${"a".repeat(32)}');
	insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id)
		values ('${id(n + 2)}', 'weekly_call:${id(n)}', 'weekly_call', '${JOE}', 'weekly_call_input', '${id(n)}', '${"d".repeat(64)}', '${id(n + 3)}');
	insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents)
		values ('${id(n + 3)}', '${id(n + 2)}', '${JOE}', 1200, 25);
	update weekly_call_input set status = 'sealed', content_sha256 = '${"d".repeat(64)}', byte_count = 200,
		extraction_work_id = '${id(n + 3)}' where id = '${id(n)}';
	insert into weekly_call_deal (call_id, deal_id) values ('${CALL}', '${DEAL}') on conflict do nothing;
	insert into weekly_call_excerpt (id, input_id, call_id, start_offset, end_offset, proposed_deal_id)
		values ('${id(n + 4)}', '${id(n)}', '${CALL}', 0, 40, '${DEAL}');
	${note(n + 5, "2026-12-14T15:45Z", "Confirmed excerpt")}
	update weekly_call_excerpt set status = 'filed', deal_id = '${DEAL}', decided_by_user_id = '${JOE}',
		note_activity_id = '${id(n + 5)}', revision = 2 where id = '${id(n + 4)}';`;

const kinds = (evidence: Evidence[]) =>
	evidence.map(({ source, state, detail }) => ({
		kind: source.kind,
		id: source.id,
		state,
		detail,
	}));

test("every source family enters the week by its filing time at a pinned revision", () =>
	scenario(async (tx) => {
		await run(
			tx,
			`${wrap()}
			${note(20, "2026-12-10T15:00Z")}
			${note(21, "2026-12-01T15:00Z", "Before the window")}
			${email(22, { happened: "2026-12-09T15:00Z", filed: "2026-12-09T15:05Z" })}
			insert into activity (id, kind, happened_at) values ('${id(23)}', 'meeting', '2026-12-11T15:00Z');
			insert into tour_plan (id, deal_id, planned_on, completed_activity_id)
				values ('${id(24)}', '${DEAL}', '2026-12-11', '${id(23)}');
			insert into tour_plan (id, deal_id, planned_on) values ('${id(25)}', '${DEAL}', '2026-12-18');
			insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status, rent_per_sf_yr)
				values ('${id(26)}', '${DEAL}', '${PROPERTY}', 1, '${LANDLORD}', 'landlord', '2026-12-09T15:00Z', 'countered', 31.5),
					('${id(27)}', '${DEAL}', '${PROPERTY}', 2, '${LANDLORD}', 'landlord', '2026-12-10T15:00Z', 'open', 30.25);
			insert into deal_phase_change (deal_id, happened_at, phase) values
				('${DEAL}', '2026-11-01T15:00Z', 'research'), ('${DEAL}', '2026-12-10T15:00Z', 'negotiation');
			insert into document (id, name, r2_key, r2_bucket, content_type, deal_id, kind, sha256, bytes)
				values ('${id(28)}', 'Example lease.pdf', 'sha256/${"a".repeat(64)}', 'deal_documents', 'application/pdf',
					'${DEAL}', 'lease', '${"a".repeat(64)}', 10);
			insert into next_step (id, what, deal_id, owner_party_id, due_on)
				values ('${id(29)}', 'Choose a suite', '${DEAL}', '${CLIENT}', '2026-12-21');
			${filedAt("tour_plan", "true", "2026-12-11T16:00Z")}
			${filedAt("offer", "true", "2026-12-10T15:00Z")}
			${filedAt("deal_phase_change", "phase = 'research'", "2026-11-01T15:00Z")}
			${filedAt("deal_phase_change", "phase = 'negotiation'", "2026-12-10T15:00Z")}
			${filedAt("document", "true", "2026-12-12T15:00Z")}
			${filedAt("next_step", "true", "2026-12-12T16:00Z")}
			${filedExcerpt(100)}`,
		);
		const { shared, private: own } = await readDealEvidence(
			tx,
			await scope(tx),
		);
		assert.equal(own.evidence.length, 0);
		assert.ok(shared.complete);
		const byId = new Map(kinds(shared.evidence).map((item) => [item.id, item]));
		assert.equal(byId.has(id(21)), false, "an old note stays out of the week");
		assert.deepEqual(byId.get(id(20))?.detail, {
			kind: "activity",
			deals: 1,
			note: true,
		});
		assert.deepEqual(byId.get(id(22))?.detail, {
			kind: "email",
			deals: 1,
			quoted_history: false,
		});
		assert.deepEqual(byId.get(id(24))?.detail, {
			kind: "tour_plan",
			status: "completed",
			on: "2026-12-11",
		});
		assert.deepEqual(byId.get(id(25))?.detail, {
			kind: "tour_plan",
			status: "scheduled",
			on: "2026-12-18",
		});
		assert.deepEqual(
			[byId.get(id(26))?.detail, byId.get(id(27))?.detail],
			[
				{ kind: "offer", status: "countered", latest: false },
				{ kind: "offer", status: "open", latest: true },
			],
		);
		const phases = shared.evidence.filter(
			({ source }) => source.kind === "deal_phase_change",
		);
		assert.deepEqual(
			phases.map(({ detail }) => detail),
			[{ kind: "deal_phase_change", phase: "negotiation", latest: true }],
		);
		assert.deepEqual(byId.get(id(28))?.detail, {
			kind: "document",
			document_kind: "lease",
			version: 1,
			superseded: false,
		});
		assert.deepEqual(byId.get(id(29))?.detail, {
			kind: "next_step",
			status: "open",
			owner_party_id: CLIENT,
			due_on: "2026-12-21",
		});
		assert.deepEqual(byId.get(id(104))?.detail, {
			kind: "weekly_call_excerpt",
		});
		assert.equal(
			byId.has(id(105)),
			false,
			"the excerpt's note is the excerpt, not a second source",
		);
		assert.ok(shared.evidence.every(({ state }) => state === "added"));
		assert.deepEqual(
			shared.pinned.map(({ kind }) => kind).sort(),
			[
				"deal_phase_change",
				"deal_phase_change",
				"document",
				"email",
				"next_step",
				"offer",
				"offer",
				"tour_plan",
				"tour_plan",
				"weekly_call_excerpt",
			],
			"the baseline pins every settled source but notes, including the earlier phase",
		);
		assert.ok(
			shared.pinned.every(({ revision }) => /^\S{1,128}$/.test(revision)),
		);
	}));

test("paging reads every source once in filing order", () =>
	scenario(async (tx) => {
		await run(
			tx,
			`${wrap()} ${[30, 31, 32, 33, 34]
				.map((n, index) =>
					note(n, `2026-12-1${index}T15:00:00.00000${index + 1}Z`),
				)
				.join("\n")}`,
		);
		const full = await readSources(tx, await scope(tx), 200);
		const paged = await readSources(tx, await scope(tx), 2);
		assert.equal(paged.length, 5);
		assert.deepEqual(paged, full);
		assert.deepEqual(
			paged.map(({ source }) => source.id),
			[30, 31, 32, 33, 34].map(id),
		);
	}));

test("late filing of old mail, a correction, quoted history and a replacement", () =>
	scenario(async (tx) => {
		await run(
			tx,
			`${wrap(PRIOR, "2026-12-07", "2026-12-07T16:00Z")}
			update weekly_call set prepared_revision = 2, revision = 3 where id = '${PRIOR}';
			${wrap()}
			${email(40, { happened: "2025-06-02T15:00Z", filed: "2026-12-11T15:00Z" })}
			${email(41, { happened: "2026-12-01T15:00Z", filed: "2026-12-01T15:00Z", history: "Earlier quoted words" })}
			${note(42, "2026-12-01T15:00Z")}
			insert into document (id, name, r2_key, r2_bucket, content_type, deal_id, kind, sha256, bytes)
				values ('${id(43)}', 'Lease v1.pdf', 'sha256/${"b".repeat(64)}', 'deal_documents', 'application/pdf',
					'${DEAL}', 'lease', '${"b".repeat(64)}', 10);
			insert into document (id, name, r2_key, r2_bucket, content_type, deal_id, kind, sha256, bytes, version, supersedes_id)
				values ('${id(44)}', 'Lease v2.pdf', 'sha256/${"c".repeat(64)}', 'deal_documents', 'application/pdf',
					'${DEAL}', 'lease', '${"c".repeat(64)}', 10, 2, '${id(43)}');
			${filedAt("document", `id = '${id(43)}'`, "2026-12-01T15:00Z")}
			${filedAt("document", `id = '${id(44)}'`, "2026-12-11T15:00Z")}`,
		);
		const before = await readSources(tx, await scope(tx));
		const digest = (n: number) =>
			before.find(({ source }) => source.id === id(n))?.source.revision ?? "";
		const prior: SourceRef[] = [
			{ kind: "email", id: id(41), revision: digest(41) },
			{ kind: "activity", id: id(42), revision: "stale" },
			{ kind: "document", id: id(43), revision: "b".repeat(64) },
			{ kind: "next_step", id: id(45), revision: "20261201T150000000000" },
		];
		await run(
			tx,
			`insert into weekly_call_deal (call_id, deal_id, sources) values ('${PRIOR}', '${DEAL}', '${JSON.stringify(prior)}');
			update email set history = 'Different quoted words' where activity_id = '${id(41)}';
			update activity set summary = 'Corrected note' where id = '${id(42)}';
			${filedAt("activity", `id = '${id(42)}'`, "2026-12-12T15:00Z")}`,
		);
		const { shared } = await readDealEvidence(tx, await scope(tx));
		const states = new Map(
			shared.evidence.map(({ source, state }) => [source.id, state]),
		);
		assert.equal(states.get(id(40)), "added", "old mail filed this week");
		assert.equal(
			states.has(id(41)),
			false,
			"new quoted history alone is no change",
		);
		assert.equal(states.get(id(42)), "added", "a corrected note re-enters");
		assert.equal(states.get(id(44)), "added", "the replacement is new");
		assert.equal(states.has(id(43)), false, "the replaced file is kept");
		assert.equal(states.get(id(45)), "withdrawn", "a removed step shows");
		assert.deepEqual(
			shared.evidence.find(({ source }) => source.id === id(44))?.detail,
			{
				kind: "document",
				document_kind: "lease",
				version: 2,
				superseded: false,
			},
		);
	}));

test("an open next step stays current and an overdue tour leaves a gap", () =>
	scenario(async (tx) => {
		await run(
			tx,
			`${wrap()}
			insert into next_step (id, what, deal_id, owner_party_id) values ('${id(50)}', 'Sign the LOI', '${DEAL}', '${CLIENT}');
			insert into next_step (id, what, deal_id, done_at, resolution) values ('${id(51)}', 'Old step', '${DEAL}', '2026-11-01', 'done');
			insert into tour_plan (id, deal_id, planned_on) values ('${id(52)}', '${DEAL}', '2026-12-12');
			${filedAt("next_step", "true", "2026-11-01T15:00Z")}
			${filedAt("tour_plan", "true", "2026-12-08T15:00Z")}`,
		);
		const { shared } = await readDealEvidence(tx, await scope(tx));
		assert.deepEqual(
			shared.evidence.map(({ source, state }) => [source.id, state]),
			[
				[id(50), "current"],
				[id(52), "contradicted"],
			],
		);
		assert.equal(shared.complete, false);
		assert.equal(
			shared.pinned.some(({ id: source }) => source === id(52)),
			false,
			"an unresolved source never advances the baseline",
		);
	}));

test("a quiet deal has no evidence and a private email reaches only its mailbox owner", () =>
	scenario(async (tx) => {
		await run(tx, wrap());
		const quiet = await readDealEvidence(tx, await scope(tx));
		assert.deepEqual([quiet.shared.evidence, quiet.private.evidence], [[], []]);
		await run(
			tx,
			`${email(60, { happened: "2026-12-10T15:00Z", filed: "2026-12-10T15:00Z", mailbox: [JOE] })}
			${email(61, { happened: "2026-12-10T15:00Z", filed: "2026-12-10T15:01Z", mailbox: [DELL] })}
			${email(62, { happened: "2026-12-10T15:00Z", filed: "2026-12-10T15:02Z", mailbox: [JOE, DELL] })}`,
		);
		const joe = await readDealEvidence(tx, await scope(tx));
		const dell = await readDealEvidence(tx, await scope(tx, CALL, DELL));
		const ids = (evidence: Evidence[]) =>
			evidence.map(({ source }) => source.id);
		assert.deepEqual(ids(joe.shared.evidence), [id(62)]);
		assert.deepEqual(ids(joe.private.evidence), [id(60)]);
		assert.deepEqual(ids(dell.private.evidence), [id(61)]);
		assert.deepEqual(joe.shared, dell.shared);
	}));

test("the call's own notes stay in the week and keep the entry the call saved", () =>
	scenario(async (tx) => {
		await run(
			tx,
			`${wrap(PRIOR, "2026-12-07", "2026-12-07T16:00Z")}
			update weekly_call set prepared_revision = 2, revision = 3 where id = '${PRIOR}';
			insert into weekly_call_deal (call_id, deal_id, sources) values ('${PRIOR}', '${DEAL}', '[]');
			${wrap()}
			${note(70, "2026-12-14T15:30Z", "Said on the call")}
			${note(71, "2026-12-14T15:40Z", "Deal page note")}
			insert into weekly_call_deal (call_id, deal_id, sources)
				values ('${CALL}', '${DEAL}', '[{"kind": "activity", "id": "${id(70)}", "revision": "1"}]');`,
		);
		const { shared } = await readDealEvidence(tx, await scope(tx));
		assert.deepEqual(
			shared.evidence.map(({ source, state }) => [source.id, state]),
			[
				[id(70), "added"],
				[id(71), "added"],
			],
		);
		assert.deepEqual(shared.pinned, [
			{ kind: "activity", id: id(70), revision: "1" },
		]);
	}));

test("the first window spans the daylight saving change in Central days", () =>
	scenario(async (tx) => {
		await run(
			tx,
			`${wrap(CALL, "2026-11-02", "2026-11-02T16:00Z")}
			${note(80, "2026-10-26T15:30Z", "After the Central start")}
			${note(81, "2026-10-26T14:30Z", "Before the Central start")}`,
		);
		const window = await scope(tx);
		assert.equal(window.window_start, "2026-10-26T15:00:00+00:00");
		const { shared } = await readDealEvidence(tx, window);
		assert.deepEqual(
			shared.evidence.map(({ source }) => source.id),
			[id(80)],
		);
	}));

test("comparison: filings after the cutoff are neither new nor withdrawn", () => {
	const row = (n: number, settled: boolean) => ({
		source: { kind: "email" as const, id: id(n), revision: "r2" },
		visibility: "shared" as const,
		filed_at: "2026-12-15T00:00:00+00:00",
		settled,
		recent: settled,
		detail: { kind: "email" as const, deals: 1, quoted_history: false },
	});
	const prior: SourceRef[] = [
		{ kind: "email", id: id(90), revision: "r1" },
		{ kind: "email", id: id(91), revision: "r1" },
	];
	const { evidence, pinned } = compareSources(
		[row(90, true), row(91, false)],
		prior,
	);
	assert.deepEqual(
		evidence.map(({ source, state }) => [source.id, state]),
		[[id(90), "changed"]],
	);
	assert.deepEqual(pinned, [
		{ kind: "email", id: id(90), revision: "r2" },
		{ kind: "email", id: id(91), revision: "r1" },
	]);
});

test("an earlier call that was never prepared is no baseline", () =>
	scenario(async (tx) => {
		await run(
			tx,
			`${wrap(PRIOR, "2026-12-07", "2026-12-07T16:00Z")}
			insert into weekly_call_deal (call_id, deal_id, sources) values ('${PRIOR}', '${DEAL}', '[]');
			${wrap()}
			${email(110, { happened: "2026-11-02T15:00Z", filed: "2026-11-02T15:00Z" })}`,
		);
		const { shared } = await readDealEvidence(tx, await scope(tx));
		assert.deepEqual(
			shared.evidence,
			[],
			"old mail stays out when the earlier call only joined",
		);
	}));
