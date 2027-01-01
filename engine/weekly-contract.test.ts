import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { sql } from "kysely";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import { loadNextSection } from "../scripts/test-database.ts";
import {
	docWorkClaimPayload,
	docWorkClaimRequest,
	docWorkList,
	docWorkListWithWeekly,
	docWorkWeeklyMediaType,
} from "../shared/doc-work.ts";
import type { WeeklyCompose } from "../shared/doc-writing.ts";
import {
	type CallTabMessage,
	maxCallFrameBytes,
	parseCallHubMessage,
	parseCallTabMessage,
} from "../shared/live.ts";
import {
	weeklyCallFinish,
	weeklyExcerptDecision,
	weeklySegment,
} from "../shared/weekly-call.ts";
import { weeklyPacket, weeklyUpdateSkip } from "../shared/weekly-update.ts";
import {
	recordDocEvents,
	weeklyCallEvent,
	weeklyUpdateEvent,
} from "./doc-events.ts";
import { docRunCeilings } from "./doc-run-ceilings.ts";
import { nextTransaction } from "./next-connection.ts";
import {
	applyProposalDedupe,
	applyReceiptUndoMigration,
	copyTest,
	readSchema,
} from "./test-copy.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const JOE = id(1);
const DELL = id(2);
const DEAL = id(3);
const OTHER_DEAL = id(4);
const CLIENT = id(5);
const LENDER = id(6);
const BANKER = id(7);
const NOTE = id(8);
const WRONG_NOTE = id(9);
const CALL = id(10);
const INPUT = id(11);
const UPDATE = id(12);
const EVENT = id(13);
const WORK = id(14);
const CHAT = id(15);
const TURN = id(16);
const DELL_CHAT = id(17);
const DELL_TURN = id(18);
const EXCERPT = id(19);
const RECEIPT = id(20);
const hex = (c: string) => c.repeat(64);
const objectKey = (c: string) => `weekly-calls/${c.repeat(32)}`;
const PINNED = "e6ebb4af2e8bcf965894232d62f5b5da6e5f12ee";
const PORTAL_WITH_RELEASE_TABLE = "80f85a9f2a5519c738b23bd9c247d6706ea0d257";

const fresh = copyTest();
const { db } = fresh;
before(async () => {
	await fresh.setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Jordan Example'), ('${DELL}', 'person', 'Riley Example'),
			('${CLIENT}', 'person', 'Casey Example'), ('${LENDER}', 'company', 'Example Lending'),
			('${BANKER}', 'person', 'Morgan Example');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into party_email (party_id, address, label, is_primary) values ('${DELL}', 'riley@example.test', 'work', true);
		insert into deal (id, name, owner_user_id) values
			('${DEAL}', 'Example Clinic', '${JOE}'), ('${OTHER_DEAL}', 'Example Dental', '${DELL}');
		insert into activity (id, kind, happened_at, summary) values
			('${NOTE}', 'note', '2026-12-14T15:30Z', 'Tour moved'), ('${WRONG_NOTE}', 'note', '2026-12-14T15:31Z', 'Other');
		insert into activity_about (activity_id, deal_id) values ('${NOTE}', '${DEAL}'), ('${WRONG_NOTE}', '${OTHER_DEAL}');
		insert into doc_conversation (id, owner_user_id) values ('${CHAT}', '${JOE}'), ('${DELL_CHAT}', '${DELL}');
		${turn(TURN, CHAT, JOE, "client@example.test")};
		${turn(DELL_TURN, DELL_CHAT, DELL, "client@example.test")};
		commit`);
});
after(fresh.cleanup);

function turn(turnId: string, chat: string, owner: string, ...to: string[]) {
	const answer = {
		proposal: {
			kind: "new_email",
			target: { ref: { kind: "deal", id: DEAL } },
			recipients: to,
			subject: "This week",
			body: "Your tour is confirmed.",
		},
	};
	return `insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash,
		question, state, context, answer)
	values ('${turnId}', '${chat}', '${owner}', 1, '${turnId}', 'hash', 'Draft the weekly update', 'answered',
		'{"kind":"deal","id":"${DEAL}"}', '${JSON.stringify(answer)}')`;
}

// Run deferred checks now, then keep later statements deferred like a real transaction.
const checkNow = "set constraints all immediate; set constraints all deferred";

async function rolledBack(run: () => Promise<unknown>) {
	await db.query("begin");
	try {
		await run();
	} finally {
		await db.query("rollback");
	}
}

async function refuses(statement: string, refusal: object) {
	await db.query("savepoint refusal");
	await assert.rejects(
		db.query(`${statement}; ${checkNow}`),
		refusal,
		statement,
	);
	await db.query("rollback to savepoint refusal");
}

const asPartner = (user: string) =>
	`set local role engine; select set_config('engine.user_id', '${user}', true), set_config('engine.job', '', true)`;
const asOwner =
	"reset role; select set_config('engine.job', 'old_system', true)";

const wrapped = `insert into weekly_call (id, week_of, opened_by_user_id, started_at) values
		('${CALL}', '2026-12-14', '${JOE}', '2026-12-14T15:00Z');
	update weekly_call set ended_at = '2026-12-14T16:00Z', window_start = '2026-12-07T16:00Z', revision = 2;
	insert into weekly_call_deal (call_id, deal_id) values ('${CALL}', '${DEAL}'), ('${CALL}', '${OTHER_DEAL}');
	insert into weekly_call_deal_owner (call_id, deal_id, owner_user_id) values ('${CALL}', '${DEAL}', '${JOE}')`;

const update = (row: Record<string, string> = {}) => {
	const values = {
		id: UPDATE,
		call_id: CALL,
		deal_id: DEAL,
		owner_user_id: JOE,
		audience: "client",
		party_id: CLIENT,
		role: "client",
		contact_id: CLIENT,
		address: "client@example.test",
		evidence: "[]",
		basis_digest: hex("a"),
		...row,
	};
	return `insert into weekly_update (${Object.keys(values)}) values (${Object.values(
		values,
	)
		.map((value) => `'${value}'`)
		.join(", ")})`;
};

const queuedUpdate = `${update()};
	insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id)
	values ('${EVENT}', 'weekly_update:${UPDATE}', 'weekly_update', '${JOE}', 'deal', '${DEAL}', '${hex("a")}', '${WORK}');
	insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents)
	values ('${WORK}', '${EVENT}', '${JOE}', 1200, 25);
	update weekly_update set event_id = '${EVENT}', turn_id = '${TURN}' where id = '${UPDATE}'`;
const draft = (owner = JOE, turnId = TURN, chat = CHAT) =>
	`insert into doc_email_draft (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body)
	values ('${turnId}', '${owner}', '${chat}', 'deal', '${DEAL}', array['client@example.test'], 'This week',
		'Your tour is confirmed.')`;
const approval = `select set_config('engine.user_id', '${JOE}', true), set_config('engine.job', '', true);
	insert into save_receipt (idempotency_key, verb, request_hash, answer)
		values ('${RECEIPT}', 'doc-email-approval', 'hash', '{}');
	update doc_email_draft set approval_id = '${RECEIPT}', version = 2 where id = '${TURN}';
	insert into reply_draft_release (draft_id, approved_revision, mailbox_user_id, manifest, manifest_sha256,
		doc_email_draft_id)
	values ('${TURN}', 2, '${JOE}', '${JSON.stringify({
		draft_id: TURN,
		approved_revision: 2,
		mailbox_user_id: JOE,
		approval_id: RECEIPT,
		kind: "doc_new_email",
		doc_email_draft_id: TURN,
		target_kind: "deal",
		target_id: DEAL,
		to: "client@example.test",
		cc: "riley@example.test",
		subject: "This week",
		body: "Your tour is confirmed.",
		attachments: [],
	})}', '${hex("c")}', '${TURN}');
	select set_config('engine.job', 'old_system', true)`;
const ready = `update doc_work set state = 'ready', title = 'Weekly update', why_now = 'Prepared after the call',
	finished_at = now() where id = '${WORK}'`;

test("a prepared copy reaches ready and approval only with its own saved draft", () =>
	rolledBack(async () => {
		await db.query(`${asOwner}; ${wrapped}; ${queuedUpdate}`);
		await refuses(ready, { constraint: "weekly_update_ready" });
		await db.query(`${draft()}; ${ready}; ${checkNow}`);
		const approve = `update doc_work set state = 'approved', decided_at = now(), decided_by_user_id = '${JOE}'
			where id = '${WORK}'`;
		await refuses(approve, { constraint: "weekly_update_ready" });
		await db.query(`${approval};
			${approve}; ${checkNow}`);
	}));

test("weekly drafts keep one reader, deal and approved destination", () =>
	rolledBack(async () => {
		await db.query(`${asOwner}; ${wrapped}; ${queuedUpdate}; ${draft()}`);
		await refuses(
			`update doc_email_draft set recipients = array['client@example.test', 'other@example.test'], version = 2
			where id = '${TURN}'`,
			{ constraint: "weekly_update_draft" },
		);
		for (const set of [
			"address = 'other@example.test'",
			`contact_id = '${BANKER}'`,
			`basis_digest = '${hex("b")}'`,
			"turn_id = null",
			`event_id = null`,
		])
			await refuses(`update weekly_update set ${set} where id = '${UPDATE}'`, {
				constraint: "weekly_update_destination",
			});
		await db.query(
			`update weekly_update set retired_at = now() where id = '${UPDATE}'`,
		);
		await refuses(
			`update weekly_update set retired_at = null where id = '${UPDATE}'`,
			{ constraint: "weekly_update_destination" },
		);
	}));

test("a sent or unresolved release cannot be retired and replaced", () =>
	rolledBack(async () => {
		await db.query(
			`${asOwner}; ${wrapped}; ${queuedUpdate}; ${draft()}; ${approval}`,
		);
		await refuses(
			`update weekly_update set retired_at = now() where id = '${UPDATE}'`,
			{ constraint: "weekly_update_released" },
		);
		await db.query(`update reply_draft_release set review_required_at = now() where draft_id = '${TURN}';
			update weekly_update set retired_at = now() where id = '${UPDATE}';
			${update({ id: id(30), revision: "2" })}`);
		assert.deepEqual(
			(
				await db.query(
					"select revision, retired_at is null as current from weekly_update order by revision",
				)
			).rows,
			[
				{ revision: 1, current: false },
				{ revision: 2, current: true },
			],
		);
	}));

test("direct SQL refuses invalid weeks, spans, stale versions, audiences and owners", () =>
	rolledBack(async () => {
		await db.query(asOwner);
		const call = (week: string) =>
			`insert into weekly_call (week_of, opened_by_user_id) values ('${week}', '${JOE}')`;
		await refuses(call("2026-12-15"), {
			constraint: "weekly_call_week_of_check",
		});
		await refuses(call("infinity"), {
			constraint: "weekly_call_week_of_check",
		});
		await db.query(`insert into weekly_call (id, week_of, opened_by_user_id, started_at) values
			('${CALL}', '2026-12-14', '${JOE}', '2026-12-14T15:00Z')`);
		const wrap = (end: string, start: string, revision = 2) =>
			`update weekly_call set ended_at = '${end}', window_start = '${start}', revision = ${revision}`;
		await refuses(wrap("2026-12-21T16:00Z", "2026-12-14T16:00Z"), {
			constraint: "weekly_call_window",
		});
		await refuses(wrap("2026-12-14T16:00Z", "2026-12-14T17:00Z"), {
			constraint: "weekly_call_window",
		});
		await refuses(wrap("2026-12-14T16:00Z", "2026-12-07T17:00Z"), {
			constraint: "weekly_call_window",
		});
		await refuses(wrap("2026-12-14T16:00Z", "2026-12-07T16:00Z", 3), {
			constraint: "weekly_call_revision",
		});
		await db.query(wrap("2026-12-14T16:00Z", "2026-12-07T16:00Z"));
		await refuses(wrap("2026-12-14T17:00Z", "2026-12-07T16:00Z", 3), {
			constraint: "weekly_call_cutoff",
		});
		await refuses(
			"update weekly_call set week_of = '2026-12-07', revision = 3",
			{
				constraint: "weekly_call_identity",
			},
		);
		await db.query(
			`insert into weekly_call (week_of, opened_by_user_id, started_at, ended_at, window_start)
			values ('2026-12-21', '${DELL}', '2026-12-30T15:00Z', '2026-12-21T16:00Z', '2026-12-14T16:00Z')`,
		);
		await db.query(`insert into weekly_call_deal (call_id, deal_id) values ('${CALL}', '${DEAL}');
			insert into weekly_call_deal_owner (call_id, deal_id, owner_user_id) values ('${CALL}', '${DEAL}', '${JOE}')`);
		await refuses(
			`insert into weekly_call_deal_owner (call_id, deal_id, owner_user_id)
			values ('${CALL}', '${DEAL}', '${DELL}')`,
			{ constraint: "weekly_evidence_owner" },
		);
		await refuses(
			`update weekly_call_deal set evidence_revision = 1, sources = '[]'`,
			{
				constraint: "weekly_evidence_revision",
			},
		);
		for (const sources of [
			[{ kind: "email", id: NOTE, revision: "1", text: "Private" }],
			[{ kind: "chat", id: NOTE, revision: "1" }],
			[
				{ kind: "email", id: NOTE, revision: "1" },
				{ kind: "email", id: NOTE, revision: "2" },
			],
			{ kind: "email", id: NOTE, revision: "1" },
		])
			await refuses(
				`update weekly_call_deal set evidence_revision = 2, sources = '${JSON.stringify(sources)}'`,
				{ constraint: "weekly_call_deal_sources_check" },
			);
		await refuses(update({ audience: "vendor", role: "client" }), {
			constraint: "weekly_update_audience",
		});
		await refuses(update({ role: "lender" }), {
			constraint: "weekly_update_audience",
		});
		await refuses(update({ owner_user_id: DELL }), {
			constraint: "weekly_update_call_id_deal_id_owner_user_id_fkey",
		});
		await db.query(update());
		await refuses(
			`update weekly_update set turn_id = '${DELL_TURN}' where id = '${UPDATE}'`,
			{ constraint: "weekly_update_turn_id_owner_user_id_fkey" },
		);
		await refuses(
			`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${EVENT}', 'weekly_update:${UPDATE}', 'weekly_update', '${DELL}', 'deal', '${DEAL}', '1');
			update weekly_update set event_id = '${EVENT}' where id = '${UPDATE}'`,
			{ constraint: "weekly_update_event" },
		);
		await refuses(
			`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${EVENT}', 'weekly_update:${id(99)}', 'weekly_update', '${JOE}', 'deal', '${DEAL}', '1');
			update weekly_update set event_id = '${EVENT}' where id = '${UPDATE}'`,
			{ constraint: "weekly_update_event" },
		);
	}));

test("one current copy per reader across owners and roles", () =>
	rolledBack(async () => {
		await db.query(`${asOwner}; ${wrapped}; ${update()};
			update deal set owner_user_id = '${DELL}' where id = '${DEAL}';
			insert into weekly_call_deal_owner (call_id, deal_id, owner_user_id) values ('${CALL}', '${DEAL}', '${DELL}')`);
		await refuses(update({ id: id(30), owner_user_id: DELL, revision: "2" }), {
			constraint: "weekly_update_current",
		});
		await refuses(
			update({
				id: id(30),
				audience: "vendor",
				role: "lender",
				party_id: LENDER,
				revision: "2",
			}),
			{ constraint: "weekly_update_current" },
		);
		await refuses(update({ id: id(30), revision: "2" }), {
			constraint: "weekly_update_current",
		});
		await db.query(
			update({
				id: id(31),
				contact_id: BANKER,
				address: "banker@example.test",
				audience: "vendor",
				role: "lender",
				party_id: LENDER,
				owner_user_id: DELL,
			}),
		);
	}));

test("inputs record once, seal only verified bytes and never publish after expiry", () =>
	rolledBack(async () => {
		await db.query(`${asOwner}; ${wrapped}`);
		const input = (n: number, row: Record<string, string> = {}) => {
			const values = {
				id: id(n),
				call_id: CALL,
				attempt_id: id(n + 100),
				source_kind: "recording",
				consented_by_user_id: JOE,
				expires_at: "infinity",
				object_key: objectKey(n.toString(16).slice(-1)),
				...row,
			};
			return `insert into weekly_call_input (${Object.keys(values)}) values (${Object.values(
				values,
			)
				.map((value) => `'${value}'`)
				.join(", ")})`;
		};
		await refuses(input(40), {
			constraint: "weekly_call_input_expires_at_check",
		});
		const week = {
			expires_at: "2026-12-21T15:00Z",
			consented_at: "2026-12-14T15:00Z",
		};
		await db.query(input(41, { ...week, recorder_until: "2026-12-14T15:01Z" }));
		await refuses(input(42, { ...week, recorder_until: "2026-12-14T15:01Z" }), {
			constraint: "weekly_call_input_one_recorder",
		});
		await refuses(
			input(42, {
				...week,
				source_kind: "text",
				recorder_until: "2026-12-14T15:01Z",
			}),
			{
				constraint: "weekly_call_input_recorder",
			},
		);
		await db.query(`update weekly_call_input set recorder_until = null where id = '${id(41)}';
			${input(42, { ...week, recorder_until: "2026-12-14T15:02Z" })}`);
		const live = { consented_at: "now()", expires_at: "2999-01-01T00:00Z" };
		await db.query(`${input(43, {
			id: INPUT,
			...live,
		}).replace("'now()'", "now()")};
			insert into weekly_call_part (input_id, number, sha256, byte_count, etag) values
				('${INPUT}', 1, '${hex("1")}', 8388608, 'etag-1'), ('${INPUT}', 3, '${hex("3")}', 100, 'etag-3')`);
		await refuses(
			`insert into weekly_call_part (input_id, number, sha256, byte_count) values ('${INPUT}', 2, '${hex("2")}', 8388609)`,
			{ constraint: "weekly_call_part_byte_count_check" },
		);
		await refuses(
			`update weekly_call_part set sha256 = '${hex("9")}' where input_id = '${INPUT}' and number = 1`,
			{ constraint: "weekly_call_part_immutable" },
		);
		await db.query(`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id)
			values ('${EVENT}', 'weekly_call:${INPUT}', 'weekly_call', '${JOE}', 'weekly_call_input', '${INPUT}', '${hex("d")}', '${WORK}');
			insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents)
			values ('${WORK}', '${EVENT}', '${JOE}', 1200, 25)`);
		const seal = `update weekly_call_input set status = 'sealed', content_sha256 = '${hex("d")}',
			byte_count = 8388708, extraction_work_id = '${WORK}' where id = '${INPUT}'`;
		await refuses(seal, { constraint: "weekly_call_input_bytes" });
		await db.query(`delete from weekly_call_part where input_id = '${INPUT}' and number = 3;
			insert into weekly_call_part (input_id, number, sha256, byte_count, etag)
			values ('${INPUT}', 2, '${hex("2")}', 100, 'etag-2')`);
		await refuses(seal.replace(`'${WORK}'`, "null"), {
			constraint: "weekly_call_input_work",
		});
		await db.query(seal);
		await refuses(
			`insert into weekly_call_part (input_id, number, sha256, byte_count) values ('${INPUT}', 3, '${hex("3")}', 1)`,
			{ constraint: "weekly_call_part_immutable" },
		);
		await refuses(
			`update weekly_call_input set status = 'open' where id = '${INPUT}'`,
			{ constraint: "weekly_call_input_transition" },
		);
		await db.query(
			`${input(44, { consented_at: "2026-01-01T00:00Z", expires_at: "2026-01-08T00:00Z", source_kind: "text" })}`,
		);
		await refuses(
			`update weekly_call_input set status = 'sealed', content_sha256 = '${hex("e")}', byte_count = 10,
				extraction_work_id = '${WORK}' where id = '${id(44)}'`,
			{ constraint: "weekly_call_input_expired" },
		);
		await refuses(
			`update weekly_call_input set status = 'excluded', recorder_until = null, content_sha256 = '${hex("d")}', byte_count = 10
			where id = '${id(42)}'; update weekly_call_input set status = 'sealed' where id = '${id(42)}'`,
			{ constraint: "weekly_call_input_transition" },
		);
	}));

const sealedInput = `insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, expires_at, object_key)
		values ('${INPUT}', '${CALL}', '${id(111)}', 'text', '${JOE}', '2999-01-01T00:00Z', '${objectKey("a")}');
	insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id)
		values ('${EVENT}', 'weekly_call:${INPUT}', 'weekly_call', '${JOE}', 'weekly_call_input', '${INPUT}', '${hex("d")}', '${WORK}');
	insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents)
		values ('${WORK}', '${EVENT}', '${JOE}', 1200, 25);
	update weekly_call_input set status = 'sealed', content_sha256 = '${hex("d")}', byte_count = 200,
		extraction_work_id = '${WORK}' where id = '${INPUT}'`;
const excerpt = (row: Record<string, string> = {}) => {
	const values = {
		id: EXCERPT,
		input_id: INPUT,
		call_id: CALL,
		start_offset: "0",
		end_offset: "40",
		proposed_deal_id: DEAL,
		...row,
	};
	return `insert into weekly_call_excerpt (${Object.keys(values)}) values (${Object.values(
		values,
	)
		.map((value) => `'${value}'`)
		.join(", ")})`;
};

test("an excerpt is filed once as one note on its one deal", () =>
	rolledBack(async () => {
		await db.query(`${asOwner}; ${wrapped}; ${sealedInput}; ${excerpt()}`);
		await refuses(
			excerpt({ id: id(50), start_offset: "39", end_offset: "60" }),
			{
				constraint: "weekly_call_excerpt_overlap",
			},
		);
		await refuses(
			excerpt({ id: id(50), start_offset: "60", end_offset: "60" }),
			{
				constraint: "weekly_call_excerpt_range",
			},
		);
		await refuses(
			excerpt({
				id: id(50),
				start_offset: "60",
				end_offset: "70",
				status: "filed",
			}),
			{
				constraint: "weekly_call_excerpt_transition",
			},
		);
		const file = (note: string, revision = 2) =>
			`update weekly_call_excerpt set status = 'filed', deal_id = '${DEAL}', decided_by_user_id = '${DELL}',
				note_activity_id = '${note}', revision = ${revision} where id = '${EXCERPT}'`;
		await refuses(file(WRONG_NOTE), { constraint: "weekly_call_excerpt_note" });
		await refuses(file(NOTE, 3), {
			constraint: "weekly_call_excerpt_revision",
		});
		await refuses(
			`update weekly_call_excerpt set status = 'filed', deal_id = '${DEAL}', revision = 2 where id = '${EXCERPT}'`,
			{ constraint: "weekly_call_excerpt_decision" },
		);
		await refuses(
			`insert into activity_about (activity_id, deal_id) values ('${NOTE}', '${OTHER_DEAL}'); ${file(NOTE)}`,
			{ constraint: "weekly_call_excerpt_note" },
		);
		await db.query(`${file(NOTE)}; ${checkNow}`);
		await refuses(
			`update weekly_call_excerpt set end_offset = 50, revision = 3 where id = '${EXCERPT}'`,
			{ constraint: "weekly_call_excerpt_transition" },
		);
		await db.query(`update weekly_call_excerpt set status = 'unassigned', deal_id = null,
			decided_by_user_id = null, note_activity_id = null, revision = 3 where id = '${EXCERPT}'`);
	}));

test("a private source set exists without a recipient and other owners cannot read, write or bind it", () =>
	rolledBack(async () => {
		await db.query(`${asOwner}; ${wrapped}; ${update()};
			${asPartner(JOE)};
			update weekly_call_deal_owner set evidence_revision = 2,
				sources = '[{"kind":"email","id":"${NOTE}","revision":"7"}]' where deal_id = '${DEAL}';
			${asOwner}; delete from weekly_update`);
		const coverage = async () =>
			(
				await db.query(
					"select deal_id, evidence_revision, sources from weekly_call_deal order by deal_id",
				)
			).rows;
		const shared = await coverage();
		await db.query(asPartner(JOE));
		assert.deepEqual(
			(
				await db.query(
					"select evidence_revision, sources from weekly_call_deal_owner",
				)
			).rows,
			[
				{
					evidence_revision: 2,
					sources: [{ kind: "email", id: NOTE, revision: "7" }],
				},
			],
		);
		await db.query(asPartner(DELL));
		assert.deepEqual(await coverage(), shared);
		assert.deepEqual(
			(await db.query("select * from weekly_call_deal_owner")).rows,
			[],
		);
		assert.deepEqual(
			(
				await db.query(
					"update weekly_call_deal_owner set evidence_revision = 3 returning 1",
				)
			).rows,
			[],
		);
		await refuses(
			`insert into weekly_call_deal_owner (call_id, deal_id, owner_user_id) values ('${CALL}', '${DEAL}', '${JOE}')`,
			{ code: "42501" },
		);
		await refuses(update({ id: id(60) }), { code: "42501" });
		await refuses(update({ id: id(60), owner_user_id: DELL }), {
			constraint: "weekly_update_call_id_deal_id_owner_user_id_fkey",
		});
		await db.query(asPartner(JOE));
		await db.query(update());
		await db.query(asPartner(DELL));
		assert.deepEqual((await db.query("select * from weekly_update")).rows, []);
		assert.deepEqual(
			(
				await db.query(
					`update weekly_update set turn_id = '${DELL_TURN}' returning 1`,
				)
			).rows,
			[],
		);
		await db.query(
			"set local role engine_reader; select set_config('engine.user_id', '', true)",
		);
		for (const table of [
			"weekly_call",
			"weekly_call_deal",
			"weekly_call_deal_owner",
			"weekly_call_input",
			"weekly_call_part",
			"weekly_call_excerpt",
			"weekly_update",
		])
			await refuses(`select from ${table}`, { code: "42501" });
	}));

test("Doc work reads only its claimed sealed input", () =>
	rolledBack(async () => {
		await db.query(`${asOwner}; ${wrapped}; ${sealedInput}`);
		const asWork = `set local role engine; select set_config('engine.user_id', '', true),
			set_config('engine.job', 'doc_work', true)`;
		await db.query(asWork);
		assert.deepEqual(
			(await db.query("select id from weekly_call_input")).rows,
			[],
		);
		await refuses(excerpt(), {
			constraint: "weekly_call_excerpt_transition",
		});
		await db.query(`${asOwner}; update doc_work set state = 'working', claim_id = '${id(70)}',
			claim_until = now() + interval '1 minute', runner = 'mac' where id = '${WORK}'; ${asWork}`);
		assert.deepEqual(
			(await db.query("select id from weekly_call_input")).rows,
			[{ id: INPUT }],
		);
		assert.deepEqual(
			(await db.query("select * from weekly_call_deal_owner")).rows,
			[],
		);
		await db.query(excerpt());
		await refuses(
			`update weekly_call_excerpt set status = 'filed', deal_id = '${DEAL}', decided_by_user_id = '${JOE}',
				note_activity_id = '${NOTE}', revision = 2`,
			{ code: "42501" },
		);
	}));

test("ordinary drafts, ordinary ready work and Monday review marks are unchanged", () =>
	rolledBack(async () => {
		await db.query(`${asOwner};
			${turn(id(80), CHAT, JOE, "client@example.test", "partner@example.test").replace("1, '", "2, '")};
			insert into doc_email_draft (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body)
			values ('${id(80)}', '${JOE}', '${CHAT}', 'deal', '${DEAL}',
				array['client@example.test', 'partner@example.test'], 'This week', 'Your tour is confirmed.');
			update doc_email_draft set recipients = array['client@example.test'], version = 2 where id = '${id(80)}';
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id)
			values ('${EVENT}', 'date_ahead:example', 'date_ahead', '${JOE}', 'deal', '${DEAL}', '1', '${WORK}');
			insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents)
			values ('${WORK}', '${EVENT}', '${JOE}', 1200, 25);
			${ready}; ${checkNow};
			${asPartner(DELL)};
			insert into weekly_review (week_of, deal_id) values ('2026-12-14', '${DEAL}')`);
		assert.equal(
			(await db.query("select count(*)::int as n from weekly_review")).rows[0]
				?.n,
			1,
		);
	}));

test("weekly events queue Doc work with their own keys and ceilings", async () => {
	assert.deepEqual(docRunCeilings.weekly_call, docRunCeilings.date_ahead);
	assert.deepEqual(docRunCeilings.weekly_update, docRunCeilings.date_ahead);
	await db.query(`begin; ${asOwner}; ${wrapped}; ${update()};
		insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, expires_at, object_key)
		values ('${INPUT}', '${CALL}', '${id(111)}', 'text', '${JOE}', '2999-01-01T00:00Z', '${objectKey("a")}'); commit`);
	try {
		const events = [
			weeklyCallEvent({
				id: INPUT,
				consented_by_user_id: JOE,
				content_sha256: hex("d"),
				expires_at: "2999-01-01T00:00:00Z",
			}),
			weeklyUpdateEvent({
				id: UPDATE,
				owner_user_id: JOE,
				deal_id: DEAL,
				basis_digest: hex("a"),
			}),
		];
		const record = () =>
			nextTransaction(fresh.connectionString, "save", async (tx) => {
				await sql`select set_config('engine.job', 'doc_work', true)`.execute(
					tx,
				);
				return recordDocEvents(tx, events, new Date("2026-12-14T17:00Z"));
			});
		assert.deepEqual(
			(await record()).map(({ result }) => result),
			["queued", "queued"],
		);
		assert.deepEqual(
			(await record()).map(({ result }) => result),
			["already_recorded", "already_recorded"],
		);
		await db.query(`begin; ${asOwner};
			update weekly_call_input set status = 'sealed', content_sha256 = '${hex("d")}', byte_count = 200,
				extraction_work_id = (select job_id from doc_event where occurrence_key = 'weekly_call:${INPUT}');
			update weekly_update set event_id = (select id from doc_event where occurrence_key = 'weekly_update:${UPDATE}');
			commit`);
	} finally {
		await db.query(`rollback; begin; ${asOwner};
			delete from weekly_update; delete from weekly_call_input;
			delete from doc_work where event_id in (select id from doc_event where kind like 'weekly%');
			update doc_event set job_id = null where kind like 'weekly%';
			delete from doc_event where kind like 'weekly%';
			delete from weekly_call_deal_owner; delete from weekly_call_deal; delete from weekly_call; commit`);
	}
});

const weeklyRelations = [
	"weekly_call",
	"weekly_call_deal",
	"weekly_call_deal_owner",
	"weekly_call_input",
	"weekly_call_part",
	"weekly_call_excerpt",
	"weekly_update",
];
const weeklyFunctions = [
	"weekly_source_set(jsonb)",
	"keep_weekly_call()",
	"keep_weekly_evidence()",
	"keep_weekly_call_input()",
	"keep_weekly_call_part()",
	"keep_weekly_call_excerpt()",
	"check_weekly_excerpt_note()",
	"keep_weekly_update()",
	"check_weekly_update_work()",
	"keep_weekly_draft()",
];

function pinnedSchema() {
	const cwd = fileURLToPath(new URL("../", import.meta.url));
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
			stdio: ["ignore", "pipe", "pipe"],
		});
	try {
		return {
			next: git("show", `${PINNED}:schema/next.sql`),
			portal: git(
				"show",
				`${PORTAL_WITH_RELEASE_TABLE}:schema/client-portal.sql`,
			),
		};
	} catch (error) {
		// The Engine CI shard checks out only its own commit.
		if (git("rev-parse", "--is-shallow-repository").trim() !== "true")
			throw error;
		return undefined;
	}
}

type SchemaState = Awaited<ReturnType<typeof schemaState>>;

async function schemaState(client: typeof db) {
	const catalog = await readOntologyCatalog(client);
	const { rows: functions } = await client.query(
		`select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as definition
		from pg_proc p where p.pronamespace = 'next'::regnamespace and p.oid::regprocedure::text = any($1::text[])
		order by 1`,
		[weeklyFunctions.map((name) => `next.${name}`)],
	);
	return { catalog, functions };
}

test("the forward migration installs on the pinned schema, reruns, keeps rows and matches the fresh schema", async () => {
	const template = process.env.TEST_SNAPSHOT;
	assert.ok(template, "Run npm run check");
	const migration = await readSchema("add-weekly-call-updates.sql");
	const schema = pinnedSchema();
	const prior = schema === undefined ? copyTest() : copyTest({ template });
	try {
		await prior.setup();
		if (schema === undefined) {
			// Rewind only the weekly slice on the full installed database.
			await prior.db.query(`set search_path = next;
				drop trigger keep_weekly_draft on doc_email_draft;
				drop trigger weekly_update_ready on doc_work;
				drop table ${weeklyRelations.toReversed().join(", ")};
				drop function ${weeklyFunctions.join(", ")};
				alter table doc_event drop constraint doc_event_kind_check, add constraint doc_event_kind_check check (kind in (
					'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
					'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
					'weekly_practice_list'));
				alter table doc_preference_signal drop constraint doc_preference_signal_job_kind_check,
					add constraint doc_preference_signal_job_kind_check check (job_kind in (
					'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
					'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
					'weekly_practice_list'));
				reset search_path`);
		} else {
			await loadNextSection(prior.connectionString, schema.next, {
				includePortal: false,
			});
			await prior.db.query(schema.portal);
		}
		const before = await schemaState(prior.db);
		assert.deepEqual(
			before.catalog.filter(({ object }) =>
				weeklyRelations.some((name) => object === `next.${name}`),
			),
			[],
		);
		await prior.db.query(`begin; set local search_path = next;
			select set_config('engine.job', 'old_system', true);
			insert into party (id, kind, name) values ('${JOE}', 'person', 'Jordan Example');
			insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true);
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${EVENT}', 'date_ahead:example', 'date_ahead', '${JOE}', 'deal', '${DEAL}', '1'); commit`);
		await prior.db.query(migration);
		const once = await schemaState(prior.db);
		await prior.db.query(migration);
		const twice = await schemaState(prior.db);
		assert.deepEqual(twice, once, "second application");
		await prior.db.query(await readSchema("add-deal-note-triage.sql"));
		await prior.db.query(await readSchema("widen-note-proposal-kinds.sql"));
		await prior.db.query(await readSchema("add-sweep-holds-opt-in.sql"));
		await prior.db.query(await readSchema("add-first-time-senders.sql"));
		await prior.db.query(await readSchema("fix-queue-email-filing.sql"));
		await prior.db.query(await readSchema("add-commission-closed-shares.sql"));
		await prior.db.query(
			await readSchema("publish-unapproved-marketing-posts.sql"),
		);
		await prior.db.query(await readSchema("add-outreach-followup-prep.sql"));
		await prior.db.query(await readSchema("add-doc-acts-playbook.sql"));
		await prior.db.query(await readSchema("add-outreach-followup-doc.sql"));
		await prior.db.query(await readSchema("add-job-run-ledger.sql"));
		await prior.db.query(await readSchema("add-doc-exclusion-rules.sql"));
		await prior.db.query(await readSchema("add-doc-acts-deal-facts.sql"));
		await prior.db.query(await readSchema("add-doc-acts-deal-contacts.sql"));
		await prior.db.query(await readSchema("add-doc-work-failure-detail.sql"));
		await prior.db.query(await readSchema("enforce-doc-work-failure-code.sql"));
		await applyReceiptUndoMigration(prior.db);
		await prior.db.query(await readSchema("allow-structured-lead-reports.sql"));
		if (schema !== undefined) {
			for (const file of [
				"enforce-workflow-proposal-key.sql",
				"add-call-capture-sessions.sql",
				"add-doc-approval.sql",
				"add-doc-preferences.sql",
				"partner-auth.sql",
				"add-partner-push-devices.sql",
			])
				await prior.db.query(await readSchema(file));
			const phaseFields =
				"deal_id, happened_at, phase, reason, call_activity_id, call_move_id, changed_by_user_id, changed_by_job, changed_for_user_id, changed_at";
			// next.sql leaves out the push tables that need partner-auth.sql and keeps production's names.
			await prior.db.query(`set search_path = next;
				drop view partner_push_session;
				drop table partner_push_delivery, partner_push_device, partner_push_command;
				alter table doc_turn rename constraint doc_turn_check to doc_turn_check1;
				create or replace trigger stamp_change before insert or update of ${phaseFields}
					on deal_phase_change for each row execute function stamp_change();
				create or replace trigger record_change after insert or update of ${phaseFields} or delete
					on deal_phase_change for each row execute function record_change('deal_id', 'happened_at');
				create or replace trigger zz_lock_county_mutation after insert or update of ${phaseFields} or delete
					on deal_phase_change for each row execute function lock_county_mutation();
				reset search_path`);
			execFileSync("psql", [
				"-X",
				"-d",
				prior.connectionString,
				"-f",
				"schema/add-party-referred-by.sql",
				"-f",
				"schema/add-relationships-deal-team.sql",
				"-f",
				"schema/add-relationships-introductions.sql",
				"-f",
				"schema/add-relationships-referrals.sql",
				"-f",
				"schema/fix-merge-party-territory-reviews.sql",
			]);
		}
		await applyProposalDedupe(prior.db);
		await prior.db.query(await readSchema("graduate-client-leads.sql"));
		// This policy freezes production's knowledge_revision column order, which no migration reproduces.
		const comparable = ({ catalog, functions }: SchemaState) => ({
			catalog: catalog.filter(
				({ kind, name }) =>
					schema === undefined ||
					kind !== "row_policy" ||
					name !== "snapshot_pin_prepare",
			),
			functions,
		});
		assert.deepEqual(
			comparable(await schemaState(prior.db)),
			comparable(await schemaState(db)),
			"fresh schema",
		);
		assert.deepEqual(
			(await prior.db.query("select id, kind from next.doc_event")).rows,
			[{ id: EVENT, kind: "date_ahead" }],
		);
	} finally {
		await prior.cleanup();
	}
});

const legacyClaim = {
	work_id: id(1),
	claim_id: id(2),
	claim_until: "2026-12-14T17:00:00Z",
	run_ceiling_seconds: 1200,
	spend_ceiling_cents: 25,
	title: null,
	why_now: null,
	event: {
		event_id: id(3),
		kind: "date_ahead",
		record_kind: "critical_date",
		record_id: id(4),
		source_version: "1",
		detected_at: "2026-12-14T16:00:00Z",
		expires_at: null,
	},
	context: {},
	brief: null,
	preferences: [],
	signals: [],
	guidance: [],
	tool_policy: {
		book: "read_only",
		proposals: "confirm_first",
		send: false,
		save: false,
	},
};
const source = {
	call_id: CALL,
	input_id: INPUT,
	source_kind: "recording",
	byte_count: 8388708,
	sha256: hex("d"),
	expires_at: "2026-12-21T15:00:00Z",
};

test("claims advertise weekly support and carry only the claimed source", () => {
	assert.deepEqual(docWorkClaimRequest.parse({}), {
		runner: "mac",
		paused: false,
		supports: [],
	});
	assert.deepEqual(
		docWorkClaimRequest.parse({ runner: "mac", supports: ["weekly_call"] })
			.supports,
		["weekly_call"],
	);
	assert.equal(
		docWorkClaimRequest.safeParse({ supports: ["weekly_update"] }).success,
		false,
	);
	assert.equal(docWorkClaimPayload.safeParse(legacyClaim).success, true);
	const weekly = {
		...legacyClaim,
		event: {
			...legacyClaim.event,
			kind: "weekly_call",
			record_kind: "weekly_call_input",
			record_id: INPUT,
		},
	};
	assert.equal(
		docWorkClaimPayload.safeParse({ ...weekly, weekly_source: source }).success,
		true,
	);
	for (const claim of [
		{ ...weekly, weekly_source: { ...source, input_id: "input" } },
		{ ...weekly, weekly_source: { ...source, source_kind: "text" } },
		{ ...weekly, weekly_source: { ...source, path: "/example/input" } },
	])
		assert.equal(docWorkClaimPayload.safeParse(claim).success, false);
});

test("extraction results, excerpt decisions, packets and skips are typed", () => {
	assert.equal(
		weeklyCallFinish.safeParse({
			outcome: "extracted",
			source_version: hex("d"),
			segment_count: 2,
		}).success,
		true,
	);
	for (const finish of [
		{ outcome: "ready", source_version: "1", title: "Example", why_now: "Now" },
		{ outcome: "failed", source_version: "1", failure: "Codec missing" },
	])
		assert.equal(weeklyCallFinish.safeParse(finish).success, false);
	const segment = {
		start_offset: 100,
		text: "Example Clinic tour moved. Example Dental waits on the lender.",
		time: { start_ms: 0, end_ms: 9000 },
		spans: [
			{ start: 100, end: 126, deal_id: DEAL },
			{ start: 127, end: 162, deal_id: null },
		],
	};
	assert.equal(weeklySegment.safeParse(segment).success, true);
	for (const spans of [
		[{ start: 99, end: 126, deal_id: DEAL }],
		[{ start: 100, end: 200, deal_id: DEAL }],
		[
			{ start: 100, end: 126, deal_id: DEAL },
			{ start: 120, end: 130, deal_id: DEAL },
		],
	])
		assert.equal(weeklySegment.safeParse({ ...segment, spans }).success, false);
	assert.equal(
		weeklySegment.safeParse({ ...segment, time: { start_ms: 9, end_ms: 9 } })
			.success,
		false,
	);
	const decided = { idempotency_key: id(90), revision: 2 };
	for (const decision of [
		{ ...decided, decision: "confirm", deal_id: DEAL },
		{ ...decided, decision: "correct", deal_id: DEAL },
		{ ...decided, decision: "split", at: 20 },
		{ ...decided, decision: "exclude" },
	])
		assert.equal(weeklyExcerptDecision.safeParse(decision).success, true);
	for (const decision of [
		{ ...decided, decision: "confirm" },
		{ ...decided, decision: "exclude", deal_id: DEAL },
		{ idempotency_key: id(90), decision: "exclude" },
		{ ...decided, decision: "file", deal_id: DEAL },
	])
		assert.equal(weeklyExcerptDecision.safeParse(decision).success, false);
	const pinned = { kind: "tour_plan", id: id(91), revision: "4" } as const;
	const tour = {
		kind: "tour",
		source: pinned,
		status: "scheduled",
		on: "2026-12-18",
	};
	const ask = (role: string, party = LENDER) => ({
		kind: "request",
		source: { ...pinned, kind: "next_step" },
		role,
		party_id: party,
		due_on: "2026-12-22",
	});
	const reader = { party_id: LENDER, contact_id: BANKER, basis: hex("a") };
	const vendor = {
		state: "verified",
		audience: "vendor",
		role: "lender",
		...reader,
	};
	const client = {
		state: "verified",
		audience: "client",
		role: "client",
		...reader,
		party_id: CLIENT,
		contact_id: CLIENT,
	};
	const allowed = [
		{ ...client, facts: [tour, ask("client", CLIENT)] },
		{
			...vendor,
			facts: [
				ask("lender"),
				{
					kind: "schedule",
					source: pinned,
					date_kind: "closing",
					on: "2027-01-15",
				},
			],
		},
		{ state: "blocked", reason: "no_eligible_fact" },
	];
	for (const packet of allowed)
		assert.equal(
			weeklyPacket.safeParse(packet).success,
			true,
			JSON.stringify(packet),
		);
	for (const packet of [
		{ ...vendor, facts: [tour] },
		{ ...vendor, facts: [ask("contractor")] },
		{ ...vendor, facts: [ask("lender", id(92))] },
		{ ...vendor, role: "client", facts: [ask("lender")] },
		{ ...client, facts: [ask("lender", CLIENT)] },
		{ ...client, facts: [] },
		{ ...client, facts: [{ ...tour, note: "Private" }] },
		{ ...client, facts: [{ ...tour, source: { ...pinned, text: "Private" } }] },
		{ state: "blocked", reason: "unsafe" },
	])
		assert.equal(
			weeklyPacket.safeParse(packet).success,
			false,
			JSON.stringify(packet),
		);
	assert.equal(
		weeklyUpdateSkip.safeParse({ idempotency_key: id(93), version: 2 }).success,
		true,
	);
	assert.equal(
		weeklyUpdateSkip.safeParse({ idempotency_key: id(93), version: 0 }).success,
		false,
	);
	const compose: WeeklyCompose = {
		idempotency_key: id(94),
		target: { kind: "weekly_update", id: UPDATE, revision: 1 },
		instruction: "Shorter",
	};
	assert.equal("recipient" in compose.target, false);
});

const workItem = {
	event_id: id(3),
	kind: "date_ahead",
	record_kind: "deal",
	record_id: DEAL,
	source_version: "1",
	detected_at: "2026-12-14T16:00:00Z",
	expires_at: null,
	id: id(5),
	state: "ready",
	created_at: "2026-12-14T16:00:00Z",
	attempts: 1,
	title: "Example review",
	why_now: "The date is approaching",
	failure: null,
	finished_at: "2026-12-14T16:01:00Z",
	proposal_ids: [],
	draft_ids: [],
};
const list = (items: object[]) => ({
	items,
	strip: {
		working_count: 0,
		waiting_count: 0,
		waiting_since: null,
		failed_count: 0,
		failed_items: [],
	},
});

test("weekly packets accept imported reader, party and source IDs and skips keep client keys strict", () => {
	// PostgreSQL accepts imported IDs without RFC 4122 version and variant nibbles.
	const imported = "00000000-0000-0000-0000-00000000000a";
	const source = (id: string) => ({ kind: "activity", id, revision: "r1" });
	const packet = (party_id: string, contact_id: string, fact: object) => ({
		state: "verified",
		audience: "client",
		role: "client",
		party_id,
		contact_id,
		basis: hex("a"),
		facts: [fact],
	});
	const schedule = (id: string) => ({
		kind: "schedule",
		source: source(id),
		date_kind: "site_access",
		on: "2026-12-19",
	});
	const cases: [string, (id: string) => unknown][] = [
		["source id", (id) => packet(CLIENT, BANKER, schedule(id))],
		["reader party_id", (id) => packet(id, BANKER, schedule(NOTE))],
		["reader contact_id", (id) => packet(CLIENT, id, schedule(NOTE))],
		[
			"request party_id",
			(id) =>
				packet(id, BANKER, {
					kind: "request",
					source: source(NOTE),
					role: "client",
					party_id: id,
					due_on: null,
				}),
		],
	];
	for (const [field, withId] of cases) {
		assert.ok(weeklyPacket.safeParse(withId(imported)).success, field);
		assert.equal(
			weeklyPacket.safeParse(withId("not-a-uuid")).success,
			false,
			field,
		);
	}
	assert.ok(
		weeklyUpdateSkip.safeParse({ idempotency_key: id(99), version: 1 }).success,
	);
	assert.equal(
		weeklyUpdateSkip.safeParse({ idempotency_key: imported, version: 1 })
			.success,
		false,
	);
});

test("the ordinary work representation never carries weekly work", () => {
	assert.equal(
		docWorkWeeklyMediaType,
		"application/vnd.doctorcre.doc-work.v2+json",
	);
	assert.equal(docWorkList.safeParse(list([workItem])).success, true);
	assert.equal(docWorkListWithWeekly.safeParse(list([workItem])).success, true);
	for (const kind of ["weekly_call", "weekly_update"]) {
		const weekly = list([{ ...workItem, kind }]);
		assert.equal(docWorkList.safeParse(weekly).success, false, kind);
		assert.equal(docWorkListWithWeekly.safeParse(weekly).success, true, kind);
		const failed = list([]);
		failed.strip.failed_items = [
			{ ...workItem, kind, state: "failed" },
		] as never[];
		assert.equal(docWorkList.safeParse(failed).success, false, kind);
	}
});

test("call presence frames stay apart from replayed frames and refuse malformed input", () => {
	const session = id(95);
	const frames: CallTabMessage[] = [
		{ type: "call_join", sessionId: session },
		{ type: "call_renew", sessionId: session },
		{ type: "call_leave", sessionId: session },
		{ type: "call_clear", sessionId: session },
		{ type: "call_focus", sessionId: session, dealId: DEAL, field: "note" },
		{ type: "call_focus", sessionId: session, dealId: null, field: null },
		{
			type: "call_pointer",
			sessionId: session,
			dealId: DEAL,
			anchor: "row",
			x: 0.25,
			y: 1,
		},
	];
	for (const frame of frames) {
		assert.deepEqual(parseCallTabMessage(JSON.stringify(frame)), frame);
		assert.equal("seq" in frame, false);
	}
	const pointer = {
		type: "call_pointer",
		sessionId: session,
		dealId: DEAL,
		anchor: "row",
		x: 0.5,
		y: 0.5,
	};
	for (const data of [
		new ArrayBuffer(8),
		"not json",
		"[]",
		JSON.stringify({ ...pointer, x: 1.5 }),
		JSON.stringify({ ...pointer, x: -0.1 }),
		JSON.stringify({ ...pointer, x: null }),
		'{"type":"call_pointer","sessionId":"' +
			session +
			'","dealId":"' +
			DEAL +
			'","anchor":"row","x":1e999,"y":0}',
		JSON.stringify({ ...pointer, anchor: "body" }),
		JSON.stringify({ ...pointer, partner: "joe" }),
		JSON.stringify({ ...pointer, label: "Private words" }),
		JSON.stringify({
			type: "call_focus",
			sessionId: session,
			dealId: DEAL,
			field: "subject",
		}),
		JSON.stringify({ type: "call_join", sessionId: "joe" }),
		JSON.stringify({ type: "call_join", sessionId: session, seq: 4 }),
		JSON.stringify({ type: "call_presence", sessionId: session, peers: [] }),
		JSON.stringify({
			type: "call_join",
			sessionId: session,
			pad: "x".repeat(maxCallFrameBytes),
		}),
		JSON.stringify({ type: "hello", epoch: "example", seq: 1 }),
		JSON.stringify({
			type: "notice",
			topic: "deal",
			id: DEAL,
			version: 2,
			seq: 3,
		}),
	])
		assert.equal(parseCallTabMessage(data), undefined, String(data));

	const hub = [
		{ type: "call_resync" },
		{
			type: "call_presence",
			sessionId: session,
			peers: [{ partner: "dell", dealId: DEAL, field: "next_step" }],
		},
		{ type: "call_presence", sessionId: session, peers: [] },
		{ ...pointer, partner: "dell" },
		{ type: "call_clear", sessionId: session, partner: "joe" },
		{ type: "call_closed", sessionId: session },
	];
	for (const frame of hub)
		assert.deepEqual(parseCallHubMessage(JSON.stringify(frame)), frame);
	for (const frame of [
		{ type: "call_resync", sessionId: session },
		{
			type: "call_presence",
			sessionId: session,
			peers: [{ partner: "avery", dealId: DEAL, field: null }],
		},
		{
			type: "call_presence",
			sessionId: session,
			peers: [{ partner: "dell", dealId: DEAL, field: null, x: 1 }],
		},
		{ type: "call_presence", sessionId: session, peers: {} },
		{ type: "call_clear", sessionId: session },
		pointer,
		{ type: "hello", epoch: "example", seq: 1 },
		{ type: "notice", topic: "weekly_call", id: CALL, version: 3, seq: 4 },
	])
		assert.equal(
			parseCallHubMessage(JSON.stringify(frame)),
			undefined,
			JSON.stringify(frame),
		);
});
