import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
	type DocPendingDecision,
	type DocVerifiedRef,
	type DocWorkingState,
	fitDocWorkingState,
	visibleDocSources,
} from "./doc-continuity.ts";
import { docContinuityPrefix, recentDocTurns } from "./doc-history.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import {
	claimOpinion,
	client,
	complete,
	connectionString,
	db,
	issue,
	nonPartner,
	opinionTool,
	owner,
} from "./test-doc.ts";

function id(n: number) {
	return `2a000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function deal(n: number, last_position: number) {
	return { kind: "deal" as const, id: id(n), last_position };
}

function pin(n: number, position: number, change: number): DocVerifiedRef {
	return {
		...deal(n, position),
		revision: {
			change_sha256: createHash("sha256").update(String(change)).digest("hex"),
		},
	};
}

const pending = {
	kind: "template",
	key: "synthetic_review",
	resolved_choices: [{ key: "dispatch", value: "hold" }],
	slot_keys: ["closing-date"],
} satisfies DocPendingDecision;

function state(verified_refs: DocVerifiedRef[] = []): DocWorkingState {
	return {
		version: 1,
		active_entities: [deal(1, 30)],
		hypotheses: [],
		verified_refs,
		pending_decisions: [],
	};
}

const resolver = {
	revision: async () => null,
	decision: async () => true,
};

test("fitting preserves the active selection and mandatory choices before newest verified pins", async () => {
	const candidates = Array.from({ length: 15 }, (_, i) => {
		const n = i + 10;
		return pin(n, 40 - Math.floor(n / 2), 1000 + n);
	});
	const input = state([
		pin(1, 30, 1001),
		...candidates,
		pin(10, 21, 1010),
		pin(11, 35, 1011),
	]);
	input.active_entities.push({ kind: "party", id: id(32), last_position: 28 });
	input.hypotheses.push({ kind: "party", id: id(31), last_position: 29 });
	input.pending_decisions.push(pending);

	const expected = {
		...state(candidates.slice(0, 9)),
		pending_decisions: [pending],
	};
	assert.deepEqual(await fitDocWorkingState(input, deal(1, 30), resolver), {
		state: expected,
	});
	input.verified_refs.reverse();
	assert.deepEqual(await fitDocWorkingState(input, deal(1, 30), resolver), {
		state: expected,
	});
});

test("the PostgreSQL byte boundary fits exactly and one more byte drops the oldest optional pin", async () => {
	const input = state(
		Array.from({ length: 9 }, (_, i) =>
			pin(i + 10, 40 - Math.floor((i + 10) / 2), i),
		),
	);
	input.pending_decisions.push({
		...pending,
		slot_keys: [`closing-date${"b".repeat(51)}`],
		resolved_choices: [{ key: "dispatch", value: `hold${"a".repeat(21)}` }],
	});
	assert.deepEqual(await fitDocWorkingState(input, deal(1, 30), resolver), {
		state: input,
	});
	const longer = structuredClone(input);
	const choice = longer.pending_decisions[0]?.resolved_choices[0];
	assert.ok(choice);
	choice.value += "a";
	const expected = {
		...longer,
		verified_refs: longer.verified_refs.slice(0, -1),
	};
	assert.deepEqual(await fitDocWorkingState(longer, deal(1, 30), resolver), {
		state: expected,
	});
});

test("oversized mandatory state and invalid choices refuse without fitting", async () => {
	const input = state();
	input.pending_decisions = Array.from({ length: 3 }, (_, index) => ({
		kind: "template",
		key: `fixture_${index}`,
		resolved_choices: Array.from({ length: 8 }, (_, i) => ({
			key: `option-${i}`,
			value: `v${i}${"a".repeat(61)}`,
		})),
		slot_keys: Array.from(
			{ length: 8 },
			(_, i) => `slot-${i}${"b".repeat(57)}`,
		),
	}));
	assert.deepEqual(await fitDocWorkingState(input, undefined, resolver), {
		error: "working_state_too_large",
	});
	const contrasting = {
		...pending,
		resolved_choices: [
			...pending.resolved_choices,
			{ key: "dispatch", value: "send" },
		],
	};
	assert.deepEqual(
		await fitDocWorkingState(
			{ ...state(), pending_decisions: [contrasting] },
			undefined,
			resolver,
		),
		{
			error: "working_state_conflict",
		},
	);
	assert.deepEqual(
		await fitDocWorkingState(
			{ ...state(), pending_decisions: [pending] },
			undefined,
			{
				...resolver,
				decision: async () => false,
			},
		),
		{ error: "working_state_conflict" },
	);
});

test("conflicting markers use a matching authoritative revision or refuse settlement", async () => {
	const first = pin(1, 30, 101);
	const next = pin(1, 30, 102);
	const input = state([first, next]);
	assert.deepEqual(await fitDocWorkingState(input, undefined, resolver), {
		error: "working_state_conflict",
	});
	assert.deepEqual(
		await fitDocWorkingState(input, undefined, {
			...resolver,
			revision: async () => next,
		}),
		{
			state: state([next]),
		},
	);
});

test("a follow-up retains a Radar-cited turn only while the item exists and the caller is a partner", async () => {
	const ref = { kind: "territory_radar_item", id: id(201) };
	await db.query(
		`with run as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', now(), now(), repeat('a', 64), 1)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance,
			title, summary, source_url, source_name, detected_at, updated_at)
		select $1, repeat('a', 64), repeat('b', 64), 'civicclerk-escambiacofl', run.id, run.id,
			'example-clinic', 'pensacola', 'Example County', 'medical', 'filed', 1, 'official', 80,
			'Lantern Clinic', 'Example filing', 'https://records.example.test/clinic', 'Example Notices', now(), now()
		from run`,
		[ref.id],
	);
	const send = client();
	const credential = await issue(owner);
	const question = "What is new about Lantern Clinic?";
	const { conversation_id, turn: prior } = await send("/turns", 202, {
		idempotency_key: id(202),
		question,
	});
	const work = await claimOpinion(credential);
	assert.equal(work.turn.id, prior.id);
	const result = await opinionTool(
		credential,
		work.claim_id,
		"search_territory_radar",
		{ query: "Lantern Clinic" },
	);
	assert.ok(!result.isError, JSON.stringify(result));
	const text = "Lantern Clinic has a new filing.";
	const settled = await complete(credential, {
		kind: "answered",
		claim_id: work.claim_id,
		provider: work.run_with.provider,
		answer: { kind: "answer", text, sources: [`${ref.kind}:${ref.id}`] },
	});
	assert.equal(settled.status, 204, await settled.text());
	const { turn: followUp } = await send("/turns", 202, {
		conversation_id,
		idempotency_key: id(203),
		question: "When was that detected?",
	});
	const prefix = () =>
		nextTransaction(connectionString, "job", async (tx) => {
			await setNextReadViewer(tx, owner);
			return docContinuityPrefix(tx, owner, {
				conversation_id,
				id: followUp.id,
			});
		});
	assert.partialDeepStrictEqual(await prefix(), {
		complete: true,
		turns: [{ id: prior.id, question, answer: { text, sources: [{ ref }] } }],
	});
	const nonPartnerSources = await docLinkOwnerTransaction(
		connectionString,
		nonPartner,
		(tx) => visibleDocSources(tx, nonPartner, [ref]),
	);
	assert.equal(nonPartnerSources.size, 0);
	await db.query("delete from territory_radar_item where id = $1", [ref.id]);
	const missing = await prefix();
	assert.equal(missing.complete, false);
	assert.deepEqual(missing.turns, []);
});

test("Meeting citations survive follow-ups while the occurrence is visible in Calendar", async () => {
	const question = "What is on the calendar Friday?";
	const from = "2030-02-01";
	const text = "The example meeting is at 9 a.m.";
	const send = client();
	const credential = await issue(owner);
	const { conversation_id, turn: prior } = await send("/turns", 202, {
		idempotency_key: id(204),
		question,
	});
	const work = await claimOpinion(credential);
	assert.equal(work.turn.id, prior.id);
	const agenda = {
		schema: "carr-calendar-agenda.v1",
		observed_at: "2030-02-01T12:00:00Z",
		items: [
			{
				key: "2222222222222222",
				title: "Example meeting",
				start: "2030-02-01T15:00:00Z",
				end: "2030-02-01T16:00:00Z",
			},
		],
	};
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into calendar_agenda (user_id, observed_at, snapshot)
		select $1::uuid, $2::timestamptz, $3::json from stamp`,
		[owner, agenda.observed_at, agenda],
	);
	const result = await opinionTool(
		credential,
		work.claim_id,
		"list_calendar_meetings",
		{
			from,
			to: from,
		},
	);
	assert.ok(!result.isError, JSON.stringify(result));
	const {
		items: [meeting],
	} = JSON.parse(result.content[0]?.text ?? "null");
	assert.equal(meeting?.ref.kind, "meeting");
	const { ref, href } = meeting;
	const settled = await complete(credential, {
		kind: "answered",
		claim_id: work.claim_id,
		provider: work.run_with.provider,
		answer: { kind: "answer", text, sources: [meeting.source] },
	});
	assert.equal(settled.status, 204, await settled.text());
	const { turn: followUp } = await send("/turns", 202, {
		conversation_id,
		idempotency_key: id(205),
		question: "When was that meeting again?",
	});
	const readHistory = () =>
		nextTransaction(connectionString, "job", async (tx) => {
			await setNextReadViewer(tx, owner);
			return {
				continuity: await docContinuityPrefix(tx, owner, {
					conversation_id,
					id: followUp.id,
				}),
				history: await recentDocTurns(
					tx,
					owner,
					conversation_id,
					followUp.position,
				),
			};
		});
	assert.partialDeepStrictEqual(await readHistory(), {
		continuity: {
			complete: true,
			turns: [
				{ id: prior.id, question, answer: { text, sources: [{ ref, href }] } },
			],
		},
		history: [{ question, answer: { text, sources: [{ ref, href }] } }],
	});
	const nonPartnerSources = await docLinkOwnerTransaction(
		connectionString,
		nonPartner,
		(tx) => visibleDocSources(tx, nonPartner, [ref]),
	);
	assert.equal(nonPartnerSources.size, 0);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from calendar_agenda using stamp where user_id = $1`,
		[owner],
	);
	assert.partialDeepStrictEqual(await readHistory(), {
		continuity: { complete: false, turns: [] },
		history: [],
	});
});
