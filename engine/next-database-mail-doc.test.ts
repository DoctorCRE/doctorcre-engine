import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import {
	asAdmin,
	dropTestDatabase,
	testDatabaseName,
} from "../scripts/test-database.ts";
import type { Refusal } from "./next-database.test-support.ts";
import {
	AGENT,
	asJob,
	asUser,
	CALL,
	CHECK_AT_COMMIT,
	CLIENT,
	DEAL,
	DOCTOR,
	EMAIL,
	expected,
	id,
	insert,
	LEAD,
	LENDER_DEAL,
	MISSING,
	NOTE,
	newCriticalDate,
	newEmail,
	newMark,
	notGranted,
	registerNextDatabaseHooks,
	SCHEMA,
	SEED,
	TEAMMATE,
	USER,
	USERS,
	unstamped,
} from "./next-database.test-support.ts";
import {
	applyProposalDedupe,
	copyTest,
	PRE_DIRECT_FILING_SETTLEMENT,
	readSchema,
} from "./test-copy.ts";

const { db, connect, rolledBack, target } = registerNextDatabaseHooks();

const PROPOSAL = id(900);

const newProposal = (row: Record<string, string | null> = {}) =>
	`${asJob("mail_capture", USER)}; ${insert("proposal", {
		id: PROPOSAL,
		kind: "next_step",
		activity_id: CALL,
		activity_kind: "call",
		evidence: "Example asked for an outline",
		proposed_by_job: "mail_capture",
		deal_id: DEAL,
		what: "Send an outline",
		...row,
	})}`;

const decide = (status = "accepted") =>
	`${asUser(TEAMMATE)}; update proposal set status = '${status}' where id = '${PROPOSAL}'`;

const SHARED_PROPOSAL_REFUSALS: [string, string, Refusal][] = [
	["blank evidence", newProposal({ evidence: " " }), "proposal_evidence_check"],
	[
		"missing source",
		newProposal({ activity_id: MISSING }),
		"proposal_activity_id_activity_kind_fkey",
	],
	[
		"file_to_deal from note",
		newProposal({
			kind: "file_to_deal",
			activity_id: NOTE,
			activity_kind: "note",
			what: null,
		}),
		"proposal_activity_kind_check",
	],
	[
		"log_call from note",
		newProposal({
			kind: "log_call",
			activity_id: NOTE,
			activity_kind: "note",
			what: "Called about the counter",
		}),
		"proposal_activity_kind_check",
	],
	[
		"email_lead from note",
		`${asJob("mail_capture", USER)};
			insert into candidate (id, source, source_key, source_row, name, qualification)
				values ('${id(902)}', 'outlook-intake', 'example-note-email-lead', '{"address":"note-lead@example.test"}'::jsonb, 'Example Lead', 'Asked for space');
			${newProposal({
				kind: "email_lead",
				candidate_id: id(902),
				activity_id: NOTE,
				activity_kind: "note",
				deal_id: null,
				what: null,
			})}`,
		"proposal_activity_kind_check",
	],
	[
		"new_lead from note",
		newProposal({
			kind: "new_lead",
			activity_id: NOTE,
			activity_kind: "note",
			deal_id: null,
			party_id: DOCTOR,
			what: null,
			to_stage: "new",
			how_found: "referral",
		}),
		"proposal_activity_kind_check",
	],
	[
		"lead_stage_move from note",
		newProposal({
			kind: "lead_stage_move",
			activity_id: NOTE,
			activity_kind: "note",
			deal_id: null,
			party_id: DOCTOR,
			what: null,
			from_stage: "new",
			to_stage: "qualified",
			strength: "strong",
		}),
		"proposal_activity_kind_check",
	],
	[
		"wrong source kind",
		newProposal({ activity_kind: "meeting" }),
		"proposal_activity_id_activity_kind_fkey",
	],
	[
		"missing job",
		newProposal({ proposed_by_job: "missing" }),
		"proposal_starts_pending",
	],
	[
		"preaccepted",
		newProposal({ status: "accepted" }),
		"proposal_starts_pending",
	],
	[
		"forged decision",
		newProposal({ decided_by_user_id: USER }),
		"proposal_starts_pending",
	],
	["two subjects", newProposal({ party_id: CLIENT }), "proposal_one_record"],
	["missing payload", newProposal({ what: null }), "proposal_payload"],
	["mixed payload", newProposal({ to_phase: "dead" }), "proposal_payload"],
	[
		"missing lead stage",
		newProposal({
			kind: "new_lead",
			deal_id: null,
			party_id: DOCTOR,
			what: null,
			how_found: "referral",
		}),
		"proposal_payload",
	],
	[
		"job decision",
		`${newProposal()}; update proposal set status = 'accepted'`,
		"proposal_user_decides",
	],
	[
		"agent decision",
		`${newProposal()}; ${asJob("agent", USER)}; update proposal set status = 'dismissed'`,
		"proposal_user_decides",
	],
	[
		"blank dismiss reason",
		`${newProposal()}; ${asUser(USER)}; update proposal set status = 'dismissed', dismiss_reason = ' '`,
		"proposal_dismiss_reason_check",
	],
	[
		"nonbreaking-space dismiss reason",
		`${newProposal()}; ${asUser(USER)}; update proposal set status = 'dismissed', dismiss_reason = chr(160)`,
		"proposal_dismiss_reason_check",
	],
	[
		"dismiss reason on acceptance",
		`${newProposal()}; ${asUser(TEAMMATE)}; update proposal set status = 'accepted', dismiss_reason = 'Not needed'`,
		"proposal_dismiss_reason",
	],
	[
		"repeat decision",
		`${newProposal()}; ${decide()}; ${decide()}`,
		"proposal_final",
	],
	[
		"rewrite",
		`${newProposal()}; update proposal set evidence = 'replacement'`,
		notGranted("proposal"),
	],
	["erase", `${newProposal()}; delete from proposal`, notGranted("proposal")],
	["truncate", "truncate proposal", notGranted("proposal")],
];

for (const [label, sql, refusal] of SHARED_PROPOSAL_REFUSALS) {
	test(`shared proposals refuse ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("note proposals allow next_step_done, next_step, and stated or inferred phase_move", () =>
	rolledBack(async () => {
		const noteDeal = id(903);
		const overdue = id(904);
		await db.query(`${asJob("old_system")};
			insert into deal (id, name, kind, owner_user_id) values ('${noteDeal}', 'Example Note Proposal Deal', 'lease', '${USER}');
			insert into activity_about (activity_id, deal_id) values ('${NOTE}', '${noteDeal}');
			insert into next_step (id, deal_id, owner_party_id, what, due_on)
				values ('${overdue}', '${noteDeal}', '${USER}', 'Send the survey', '2026-03-01');
			${newProposal({ id: id(905), kind: "next_step_done", activity_id: NOTE, activity_kind: "note", deal_id: noteDeal, what: null, next_step_id: overdue })};
			${newProposal({ id: id(906), kind: "next_step", activity_id: NOTE, activity_kind: "note", deal_id: noteDeal, what: "Send revised LOI" })};
			${newProposal({ id: id(907), kind: "phase_move", activity_id: NOTE, activity_kind: "note", deal_id: noteDeal, what: null, from_phase: "legal", to_phase: "negotiation" })};
			${asJob("agent", USER)};
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, from_phase, to_phase, phase_stated, phase_on, reason)
				values ('${id(908)}', 'phase_move', '${NOTE}', 'note', 'Client backed out', 'agent', '${noteDeal}', 'legal', 'dead', true, '2026-03-21', 'Picked another suite')`);
		const { rows } = await db.query(
			`select id, kind, activity_kind, phase_stated, phase_on::text
			from proposal where id = any($1::uuid[]) order by id`,
			[[id(905), id(906), id(907), id(908)]],
		);
		assert.deepEqual(rows, [
			{
				id: id(905),
				kind: "next_step_done",
				activity_kind: "note",
				phase_stated: false,
				phase_on: null,
			},
			{
				id: id(906),
				kind: "next_step",
				activity_kind: "note",
				phase_stated: false,
				phase_on: null,
			},
			{
				id: id(907),
				kind: "phase_move",
				activity_kind: "note",
				phase_stated: false,
				phase_on: null,
			},
			{
				id: id(908),
				kind: "phase_move",
				activity_kind: "note",
				phase_stated: true,
				phase_on: "2026-03-21",
			},
		]);
		await assert.rejects(
			db.query(
				`${asJob("agent", USER)};
				insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, phase_stated)
				values ('${id(909)}', 'next_step', '${NOTE}', 'note', 'Note text', 'agent', '${DEAL}', 'Follow up', true)`,
			),
			expected("proposal_stated_phase"),
		);
	}));

const REPLY = id(950);

const newReply = (row: Record<string, string> = {}) =>
	`${asJob("mail_capture")}; ${insert("reply_draft", {
		id: REPLY,
		email_activity_id: EMAIL,
		owner_user_id: USER,
		proposed_by_job: "mail_capture",
		evidence: "Example asks when we can talk",
		subject: "Re: Counter to your LOI",
		body: "Thanks, we will review the counter.",
		...row,
	})}`;

const reply = (who: string, change: string, draft = REPLY) =>
	`${who}; update reply_draft set ${change} where id = '${draft}'`;

const OWNER = asUser(USER);

const OWNERS_MAILBOX = asJob("mail_capture", USER);

const APPROVE =
	"status = 'approved', to_address = 'avery@example.com', cc_address = 'riley@example.com'";

const SEND =
	"status = 'sent', sent_at = now(), sent_item_id = 'example-sent-1'";

// Today's sender's reasons: an abort before Send, a Send it could not confirm, and one that settles nothing.
const ABORTED = "aborted_before_dispatch";

const UNCONFIRMED = "unconfirmed_after_3";

const FAIL = (reason: string) =>
	`status = 'failed', failure_reason = '${reason}'`;

const CLEAR_FAILURE = "failure_reason = null";

const ATTACHMENT = id(953);

const attach = (who: string) =>
	`${OWNER}; ${insert("document", { id: ATTACHMENT, name: "Example plan.pdf", r2_key: "example/reply-attachment" })};
	${who}; ${insert("reply_draft_document", { reply_draft_id: REPLY, document_id: ATTACHMENT })}`;

const approved = `${newReply()}; ${reply(OWNER, APPROVE)}`;

const SECOND_REPLY = `${newEmail(id(952))}; insert into activity_about (activity_id, deal_id) values ('${id(952)}', '${DEAL}');
	${newReply({ id: id(951), email_activity_id: id(952) })}`;

const REPLY_DRAFT_REFUSALS: [string, string, Refusal][] = [
	[
		"a user drafting",
		`${OWNER}; ${insert("reply_draft", { email_activity_id: EMAIL, owner_user_id: USER, proposed_by_job: "mail_capture", evidence: "Example", subject: "Re: Example", body: "Example" })}`,
		"reply_draft_starts_pending",
	],
	[
		"a draft that starts approved",
		newReply({
			status: "approved",
			to_address: "avery@example.com",
			cc_address: "riley@example.com",
		}),
		"reply_draft_starts_pending",
	],
	["a blank body", newReply({ body: " " }), "reply_draft_body_check"],
	[
		"a second draft of one reply",
		`${newReply()}; ${newReply({ id: id(951) })}`,
		"reply_draft_email_activity_id_owner_user_id_key",
	],
	[
		"another user's edit",
		`${newReply()}; ${reply(asUser(TEAMMATE), "body = 'Example'")}`,
		"reply_draft_owner_edits",
	],
	[
		"an edit after approval",
		`${approved}; ${reply(OWNER, "body = 'Example'")}`,
		"reply_draft_owner_edits",
	],
	[
		"approving an approved draft again",
		`${approved}; ${reply(OWNER, APPROVE)}`,
		"reply_draft_sent_once",
	],
	[
		"another user's approval",
		`${newReply()}; ${reply(asUser(TEAMMATE), APPROVE)}`,
		"reply_draft_owner_decides",
	],
	[
		"an agent's approval",
		`${newReply()}; ${reply(asJob("agent", USER), APPROVE)}`,
		"reply_draft_owner_decides",
	],
	[
		"an approval without its recipients",
		`${newReply()}; ${reply(OWNER, "status = 'approved'")}`,
		"reply_draft_delivery_facts",
	],
	[
		"a dismissal without a reason",
		`${newReply()}; ${reply(OWNER, "status = 'dismissed'")}`,
		"reply_draft_delivery_facts",
	],
	[
		"a send before approval",
		`${newReply()}; ${reply(OWNERS_MAILBOX, SEND)}`,
		"reply_draft_sent_once",
	],
	[
		"a user recording a send",
		`${approved}; ${reply(OWNER, SEND)}`,
		"reply_draft_sent_once",
	],
	[
		"another user's mailbox recording a send",
		`${approved}; ${reply(asJob("mail_capture", TEAMMATE), SEND)}`,
		"reply_draft_owner_decides",
	],
	[
		"a second send",
		`${approved}; ${reply(OWNERS_MAILBOX, SEND)}; ${reply(OWNERS_MAILBOX, "sent_item_id = 'example-sent-2'")}`,
		"reply_draft_sent_once",
	],
	[
		"approving a sent draft again",
		`${approved}; ${reply(OWNERS_MAILBOX, SEND)}; ${reply(OWNER, "status = 'approved', sent_at = null, sent_item_id = null")}`,
		"reply_draft_sent_once",
	],
	...[UNCONFIRMED, "invalid_submission", "failed:abort_cleanup_failed"].map(
		(reason): [string, string, Refusal] => [
			`approving again after ${reason}`,
			`${approved}; ${reply(OWNERS_MAILBOX, FAIL(reason))}; ${reply(OWNER, `status = 'approved', ${CLEAR_FAILURE}`)}`,
			"reply_draft_sent_once",
		],
	),
	...[
		ABORTED,
		"submission_recipients_invalid",
		"invalid_submission",
		"failed:abort_cleanup_failed",
	].map((reason): [string, string, Refusal] => [
		`a send recorded after ${reason}`,
		`${approved}; ${reply(OWNERS_MAILBOX, FAIL(reason))}; ${reply(OWNERS_MAILBOX, `${SEND}, ${CLEAR_FAILURE}`)}`,
		"reply_draft_sent_once",
	]),
	[
		"a send that changes the recipient",
		`${approved}; ${reply(OWNERS_MAILBOX, `${SEND}, to_address = 'other@example.com'`)}`,
		"reply_draft_sent_once",
	],
	[
		"a failure that changes the copy",
		`${approved}; ${reply(OWNERS_MAILBOX, `${FAIL(ABORTED)}, cc_address = 'other@example.com'`)}`,
		"reply_draft_sent_once",
	],
	[
		"a job's attachment",
		`${newReply()}; ${attach(OWNERS_MAILBOX)}`,
		"reply_draft_owner_edits",
	],
	[
		"an attachment after approval",
		`${approved}; ${attach(OWNER)}`,
		"reply_draft_owner_edits",
	],
	[
		"approving a dismissed draft",
		`${newReply()}; ${reply(OWNER, "status = 'dismissed', dismiss_reason = 'Example'")}; ${reply(OWNER, `${APPROVE}, dismiss_reason = null`)}`,
		"reply_draft_sent_once",
	],
	[
		"one sent message settling two drafts",
		`${approved}; ${reply(OWNERS_MAILBOX, SEND)}; ${SECOND_REPLY}; ${reply(OWNER, APPROVE, id(951))}; ${reply(OWNERS_MAILBOX, SEND, id(951))}`,
		"reply_draft_sent_item_id_key",
	],
	[
		"erase",
		`${newReply()}; delete from reply_draft`,
		notGranted("reply_draft"),
	],
];

for (const [label, sql, refusal] of REPLY_DRAFT_REFUSALS) {
	test(`reply drafts refuse ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

const dropReply = (mark: Record<string, string | null> = {}) =>
	`${OWNER}; ${newMark({ next_step_id: null, reply_draft_id: REPLY, disposition: "dropped", snoozed_until: null, drop_reason: "Answered by phone", ...mark })}`;

const failedForGood = `${approved}; ${reply(OWNERS_MAILBOX, FAIL("invalid_submission"))}`;

const REPLY_DROP_REFUSALS: [string, string, Refusal][] = [
	[
		"a pending draft",
		`${newReply()}; ${dropReply()}`,
		"home_mark_drops_failed_reply",
	],
	[
		"an approved draft",
		`${approved}; ${dropReply()}`,
		"home_mark_drops_failed_reply",
	],
	...[ABORTED, "submission_recipients_invalid", UNCONFIRMED].map(
		(reason): [string, string, Refusal] => [
			`a draft that failed with ${reason}`,
			`${approved}; ${reply(OWNERS_MAILBOX, FAIL(reason))}; ${dropReply()}`,
			"home_mark_drops_failed_reply",
		],
	),
	[
		"a snooze turned into a drop on a pending draft",
		`${newReply()}; ${dropReply({ disposition: "snoozed", snoozed_until: "2099-01-01T00:00:00Z", drop_reason: null })};
		update home_mark set disposition = 'dropped', snoozed_until = null, drop_reason = 'Example' where reply_draft_id = '${REPLY}'`,
		"home_mark_drops_failed_reply",
	],
	[
		"another user's drop",
		`${failedForGood}; ${dropReply({ user_id: TEAMMATE })}`,
		"home_mark_reply_draft_id_user_id_fkey",
	],
];

for (const [label, sql, refusal] of REPLY_DROP_REFUSALS) {
	test(`Home marks refuse dropping ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("the owner drops a reply that failed for good from Home, and the draft stays failed", () =>
	rolledBack(async () => {
		await db.query(`${failedForGood}; ${dropReply()}`);
		const { rows } = await db.query(
			`select m.drop_reason, r.status, r.failure_reason from home_mark m
				join reply_draft r on r.id = m.reply_draft_id`,
		);
		assert.deepEqual(rows, [
			{
				drop_reason: "Answered by phone",
				status: "failed",
				failure_reason: "invalid_submission",
			},
		]);
	}));

test("a reply draft goes out once: the owner edits and approves it, and the owner's mailbox records each try", () =>
	rolledBack(async () => {
		await db.query(
			`${newReply()}; ${newReply({ id: id(954), body: "Example second store" })} on conflict (email_activity_id, owner_user_id) do nothing;
			${reply(OWNER, "body = 'Thanks, Tuesday works.'")}; ${attach(OWNER)}; ${reply(OWNER, APPROVE)};
			${reply(OWNERS_MAILBOX, FAIL(ABORTED))}; ${reply(OWNER, `${APPROVE}, ${CLEAR_FAILURE}, body = 'Thanks, Wednesday works.'`)};
			${reply(OWNERS_MAILBOX, SEND)}; ${SECOND_REPLY}; ${reply(OWNER, APPROVE, id(951))}; ${reply(OWNERS_MAILBOX, FAIL(UNCONFIRMED), id(951))};
			${reply(OWNERS_MAILBOX, `status = 'sent', sent_at = now(), sent_item_id = 'example-sent-2', ${CLEAR_FAILURE}`, id(951))}`,
		);
		const { rows } = await db.query({
			text: `select id, body, revision, status, decided_at is not null, to_address, sent_item_id from reply_draft order by id`,
			rowMode: "array",
		});
		assert.deepEqual(rows, [
			[
				REPLY,
				"Thanks, Wednesday works.",
				4,
				"sent",
				true,
				"avery@example.com",
				"example-sent-1",
			],
			[
				id(951),
				"Thanks, we will review the counter.",
				2,
				"sent",
				true,
				"avery@example.com",
				"example-sent-2",
			],
		]);
		const { rows: attached } = await db.query(
			"select reply_draft_id, document_id from reply_draft_document",
		);
		assert.deepEqual(attached, [
			{ reply_draft_id: REPLY, document_id: ATTACHMENT },
		]);
		const { rows: history } = await db.query({
			text: `select new_value ->> 'status', changed_by_user_id, changed_by_job, changed_for_user_id
				from change where table_name = 'reply_draft' and record ->> 'id' = '${REPLY}' order by id`,
			rowMode: "array",
		});
		assert.deepEqual(history, [
			["pending", null, "mail_capture", null],
			[null, USER, null, null],
			["approved", USER, null, null],
			["failed", null, "mail_capture", USER],
			["approved", USER, null, null],
			["sent", null, "mail_capture", USER],
		]);
	}));

test("acceptance creates one next step and keeps both actors, dismissal creates nothing", () =>
	rolledBack(async () => {
		await db.query(newProposal());
		const { rows: pendingSteps } = await db.query(
			`select count(*) from next_step where id = '${PROPOSAL}'`,
		);
		assert.equal(pendingSteps[0].count, "0");
		await db.query(decide());
		const { rows: acceptedSteps } = await db.query(
			`select what, changed_by_user_id from next_step where id = '${PROPOSAL}'`,
		);
		assert.deepEqual(acceptedSteps, [
			{ what: "Send an outline", changed_by_user_id: TEAMMATE },
		]);
		const { rows: decisions } = await db.query(
			`select status, proposed_by_job, decided_by_user_id, decided_at is not null as dated from proposal`,
		);
		assert.deepEqual(decisions, [
			{
				status: "accepted",
				proposed_by_job: "mail_capture",
				decided_by_user_id: TEAMMATE,
				dated: true,
			},
		]);
		const { rows: history } = await db.query(
			`select action, changed_by_job, changed_by_user_id from change where table_name = 'proposal' order by id`,
		);
		assert.deepEqual(history, [
			{
				action: "insert",
				changed_by_job: "mail_capture",
				changed_by_user_id: null,
			},
			{
				action: "update",
				changed_by_job: null,
				changed_by_user_id: TEAMMATE,
			},
		]);
		await db.query(newProposal({ id: id(901), what: "Send another outline" }));
		await db.query(
			`${asUser(USER)}; update proposal set status = 'dismissed' where id = '${id(901)}'`,
		);
		assert.equal(
			(await db.query(`select count(*) from next_step where id = '${id(901)}'`))
				.rows[0].count,
			"0",
		);
	}));

test("phase and new lead suggestions create their real rows only on acceptance", () =>
	rolledBack(async () => {
		await db.query(
			newProposal({
				kind: "phase_move",
				what: null,
				from_phase: "legal",
				to_phase: "dead",
				reason: "Example withdrew",
			}),
		);
		await db.query(decide());
		await db.query(
			`insert into party (id, kind, name) values ('${id(904)}', 'person', 'Example Suggested Lead');
			insert into activity_about (activity_id, party_id) values ('${CALL}', '${id(904)}')`,
		);
		const { rows: phases } = await db.query(
			`select phase from deal_phase_change where deal_id = '${DEAL}' order by happened_at desc limit 1`,
		);
		assert.equal(phases[0].phase, "dead");
		await db.query(
			newProposal({
				id: id(902),
				kind: "new_lead",
				what: null,
				deal_id: null,
				party_id: id(904),
				to_stage: "new",
				how_found: "referral",
			}),
		);
		const { rows: pendingLeads } = await db.query(
			`select count(*) from party_role where party_id = '${id(904)}' and role = 'lead'`,
		);
		assert.equal(pendingLeads[0].count, "0");
		await db.query(
			`${asUser(USER)}; update proposal set status = 'accepted' where id = '${id(902)}'; ${CHECK_AT_COMMIT}`,
		);
		const { rows: acceptedLeads } = await db.query(
			`select stage from party_role where party_id = '${id(904)}' and role = 'lead'`,
		);
		assert.equal(acceptedLeads[0].stage, "new");
	}));

for (const stale of [false, true]) {
	test(
		stale
			? "a stale lead suggestion cannot overwrite a correction"
			: "a user accepts weak lead evidence through the shared queue",
		() =>
			rolledBack(async () => {
				await db.query(
					newProposal({
						kind: "lead_stage_move",
						strength: "weak",
						what: null,
						deal_id: null,
						party_id: LEAD,
						from_stage: "nurture",
						to_stage: "opportunity",
					}),
				);
				const { rows: beforeMove } = await db.query(
					`select stage from party_role where party_id = '${LEAD}'`,
				);
				assert.equal(beforeMove[0].stage, "nurture");
				if (stale) {
					await db.query(
						`${asUser(USER)}; update party_role set stage = 'engaged' where party_id = '${LEAD}'`,
					);
					await assert.rejects(
						db.query(decide()),
						expected("lead_stage_move_current_stage"),
					);
				} else {
					await db.query(decide());
					const { rows: afterMove } = await db.query(
						`select stage from party_role where party_id = '${LEAD}'`,
					);
					assert.equal(afterMove[0].stage, "opportunity");
					assert.equal(
						(await db.query(`select id from lead_stage_move`)).rows[0].id,
						PROPOSAL,
					);
				}
			}),
	);
}

test("a stale phase suggestion cannot overwrite another phase", () =>
	rolledBack(async () => {
		await db.query(
			newProposal({
				kind: "phase_move",
				what: null,
				from_phase: "negotiation",
				to_phase: "dead",
				reason: "Example withdrew",
			}),
		);
		await assert.rejects(
			db.query(decide()),
			expected("proposal_current_phase"),
		);
	}));

const stageProposal = (row: Record<string, string | null> = {}) =>
	newProposal({
		kind: "lead_stage_move",
		what: null,
		deal_id: null,
		party_id: LEAD,
		from_stage: "nurture",
		to_stage: "opportunity",
		strength: "weak",
		...row,
	});

const PROPOSAL_REFUSALS: [string, string, Refusal][] = [
	[
		"duplicate source and payload",
		`${newProposal()}; ${newProposal({ id: id(901) })}`,
		"proposal_source_payload_once",
	],
	[
		"duplicate stage suggestion",
		`${stageProposal()}; ${stageProposal({ id: id(901) })}`,
		"proposal_source_payload_once",
	],
	[
		"unrelated party source",
		`${stageProposal({ activity_id: EMAIL, activity_kind: "email" })}; ${CHECK_AT_COMMIT}`,
		"proposal_activity_id_party_id_fkey",
	],
	[
		"unlinked pending source",
		`${stageProposal()}; delete from activity_about where activity_id = '${CALL}' and party_id = '${LEAD}'; ${CHECK_AT_COMMIT}`,
		"proposal_activity_id_party_id_fkey",
	],
	[
		"discarded next-step reason",
		newProposal({ reason: "Example reason" }),
		"proposal_payload",
	],
	[
		"discarded new-lead reason",
		newProposal({
			kind: "new_lead",
			deal_id: null,
			party_id: LEAD,
			what: null,
			to_stage: "new",
			how_found: "referral",
			reason: "Example reason",
		}),
		"proposal_payload",
	],
	[
		"missing stage strength",
		stageProposal({ strength: null }),
		"proposal_payload",
	],
	[
		"unknown stage strength",
		stageProposal({ strength: "unknown" }),
		"proposal_strength_check",
	],
];

for (const [label, sql, refusal] of PROPOSAL_REFUSALS) {
	test(`shared proposals refuse ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("an accepted archive preserves strong evidence", () =>
	rolledBack(async () => {
		await db.query(
			stageProposal({
				to_stage: "archived",
				strength: "strong",
				reason: "Example retired",
			}),
		);
		await db.query(`${decide()}; ${CHECK_AT_COMMIT}`);
		const { rows: pendingSteps0 } = await db.query(
			`select strength from lead_stage_move where id = '${PROPOSAL}'`,
		);
		assert.equal(pendingSteps0[0].strength, "strong");
	}));

test("competing phase acceptances hold the deal until the first decision completes", async () => {
	const first = await connect(),
		second = await connect();
	try {
		await first.query(
			`begin; ${newProposal({ kind: "phase_move", what: null, from_phase: "legal", to_phase: "dead", reason: "Example withdrew" })}; ${decide()}`,
		);
		await second.query("begin; set local lock_timeout = '100ms'");
		await assert.rejects(
			second.query(
				`${newProposal({ id: id(901), kind: "phase_move", what: null, from_phase: "legal", to_phase: "negotiation" })}; ${asUser(USER)}; update proposal set status = 'accepted' where id = '${id(901)}'`,
			),
			{ code: "55P03" },
		);
	} finally {
		for (const connection of [first, second]) {
			await connection.query("rollback");
			await connection.end();
		}
	}
});

test("a merge collapses matching suggestions, clears their removed mark and keeps proposal history", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name) values ('${id(905)}', 'person', 'Example Suggested Duplicate');
		insert into activity_about (activity_id, party_id) values ('${CALL}', '${id(905)}');
		${stageProposal()}; ${stageProposal({ id: id(901), party_id: id(905) })};
		${asUser(USER)};
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until) values ('${USER}', '${id(901)}', 'snoozed', '2026-03-21T14:00:00+00:00');
		select merge_party('${id(905)}', '${LEAD}'); ${CHECK_AT_COMMIT}`);
		assert.equal(
			(
				await db.query("select from home_mark where proposal_id = $1", [
					id(901),
				])
			).rowCount,
			0,
		);
		assert.equal(
			(await db.query("select count(*) from proposal")).rows[0].count,
			"1",
		);
		const { rows: pendingSteps1 } = await db.query(
			"select count(*) from change where table_name = 'proposal' and action = 'delete'",
		);
		assert.equal(pendingSteps1[0].count, "1");
	}));

const DEAL_FILE = id(8000);

const dealFile = (row: Record<string, string | number | null> = {}) =>
	insert("document", {
		id: DEAL_FILE,
		name: "Example lease.pdf",
		r2_key: "example/deal-file-v1",
		content_type: "application/pdf",
		deal_id: DEAL,
		kind: "lease",
		sha256: "a".repeat(64),
		bytes: 1024,
		...row,
	});

const extraction = (row: Record<string, string | number | null> = {}) =>
	insert("document_extraction", {
		document_id: DEAL_FILE,
		deal_id: DEAL,
		extracted_at: "2026-04-01T12:00:00Z",
		method: "text_layer",
		extractor_version: "example.v1",
		text_format_version: "page-text.v1",
		status: "produced",
		pages: '{"Example first page","Example second page"}',
		receipt: '{"canonical":false}',
		...row,
	});

test("a user classifies an other deal file once and history records who and when", () =>
	rolledBack(async () => {
		await db.query(
			`${asJob("old_system")}; ${dealFile({ kind: "other" })}; ${extraction()}`,
		);
		const before = (
			await db.query(`select * from document where id = '${DEAL_FILE}'`)
		).rows[0];
		await db.query(
			`${asUser(TEAMMATE)}; update document set kind = 'lease' where id = '${DEAL_FILE}'`,
		);
		const after = (
			await db.query(`select * from document where id = '${DEAL_FILE}'`)
		).rows[0];
		assert.deepEqual(unstamped(after), { ...unstamped(before), kind: "lease" });
		assert.equal(after.created_at.getTime(), before.created_at.getTime());
		assert.equal(after.changed_by_user_id, TEAMMATE);
		assert.equal(after.changed_by_job, null);
		assert.equal(after.changed_for_user_id, null);
		const { rows } =
			await db.query(`select old_value, new_value, changed_by_user_id,
			changed_by_job, changed_at = now() as at_save
			from change where table_name = 'document' and record = jsonb_build_object('id', '${DEAL_FILE}'::text) and action = 'update'`);
		assert.deepEqual(rows, [
			{
				old_value: { kind: "other" },
				new_value: { kind: "lease" },
				changed_by_user_id: TEAMMATE,
				changed_by_job: null,
				at_save: true,
			},
		]);
		assert.equal(
			(await db.query("select count(*) from document_extraction")).rows[0]
				.count,
			"1",
		);
		await assert.rejects(
			db.query(`update document set kind = 'loi' where id = '${DEAL_FILE}'`),
			{ constraint: "document_filed_once" },
		);
	}));

for (const forUser of ["", USER]) {
	test(`a job cannot classify a deal file${forUser ? " even for a user" : ""}`, () =>
		rolledBack(async () => {
			await db.query(
				`${dealFile({ kind: "other" })}; ${asJob("agent", forUser)}`,
			);
			await assert.rejects(
				db.query(
					`update document set kind = 'lease' where id = '${DEAL_FILE}'`,
				),
				{ constraint: "document_filed_once" },
			);
		}));
}

test("an unchanged other kind writes no history and still permits classification", () =>
	rolledBack(async () => {
		await db.query(
			`${dealFile({ kind: "other" })}; update document set kind = 'other' where id = '${DEAL_FILE}'`,
		);
		assert.equal(
			(
				await db.query(
					"select count(*) from change where table_name = 'document' and action = 'update'",
				)
			).rows[0].count,
			"0",
		);
		await db.query(
			`update document set kind = 'lease' where id = '${DEAL_FILE}'; update document set name = 'Example renamed.pdf' where id = '${DEAL_FILE}'`,
		);
		assert.equal(
			(await db.query(`select name from document where id = '${DEAL_FILE}'`))
				.rows[0].name,
			"Example renamed.pdf",
		);
	}));

for (const kind of ["loi", "other"]) {
	test(`a real deal file kind never changes to ${kind}`, () =>
		rolledBack(async () => {
			await db.query(dealFile());
			await assert.rejects(
				db.query(
					`update document set kind = '${kind}' where id = '${DEAL_FILE}'`,
				),
				{ constraint: "document_filed_once" },
			);
		}));
}

for (const [field, value, code] of [
	["name", "'Changed example.pdf'", "23514"],
	["deal_id", `'${LENDER_DEAL}'`, "23514"],
	["content_type", "'text/plain'", "23514"],
	["sha256", `'${"b".repeat(64)}'`, "23514"],
	["bytes", "2048", "23514"],
	["id", `'${id(8002)}'`, "42501"],
	["created_at", "now() - interval '1 day'", "42501"],
	["r2_key", "'example/changed'", "42501"],
	["r2_bucket", "'deal_documents'", "42501"],
	["version", "2", "42501"],
	["supersedes_id", `'${id(8001)}'`, "42501"],
]) {
	test(`classification keeps the deal file's ${field} fixed`, () =>
		rolledBack(async () => {
			await db.query(dealFile({ kind: "other" }));
			await assert.rejects(
				db.query(
					`update document set kind = 'lease', ${field} = ${value} where id = '${DEAL_FILE}'`,
				),
				{
					code,
					...(code === "23514" ? { constraint: "document_filed_once" } : {}),
				},
			);
		}));
}

for (const kind of ["null", "'missing'", "''"]) {
	test(`classification refuses kind ${kind}`, () =>
		rolledBack(async () => {
			await db.query(dealFile({ kind: "other" }));
			await assert.rejects(
				db.query(
					`update document set kind = ${kind} where id = '${DEAL_FILE}'`,
				),
				{
					constraint:
						kind === "null" ? "document_filed_once" : "document_kind_fkey",
				},
			);
		}));
}

for (const version of [1, 2]) {
	test(`an other chain refuses classification of version ${version} alone`, () =>
		rolledBack(async () => {
			await db.query(`${dealFile({ kind: "other" })};
				${dealFile({ id: id(8001), r2_key: "example/v2", kind: "other", version: 2, supersedes_id: DEAL_FILE })}`);
			await assert.rejects(
				db.query(
					`update document set kind = 'lease' where deal_id = '${DEAL}' and version = ${version}`,
				),
				{ constraint: "document_previous_version" },
			);
		}));
}

test("a user classifies every version of an other chain in one update", () =>
	rolledBack(async () => {
		await db.query(`${dealFile({ kind: "other" })};
			${dealFile({ id: id(8001), r2_key: "example/v2", kind: "other", version: 2, supersedes_id: DEAL_FILE })}`);
		await db.query(
			`${asUser(TEAMMATE)}; update document set kind = 'lease' where deal_id = '${DEAL}'`,
		);
		assert.deepEqual(
			(
				await db.query(
					`select version, kind from document where deal_id = '${DEAL}' order by version`,
				)
			).rows,
			[
				{ version: 1, kind: "lease" },
				{ version: 2, kind: "lease" },
			],
		);
		const { rows } =
			await db.query(`select record, old_value, new_value, changed_by_user_id, changed_at = now() as at_save
			from change where table_name = 'document' and action = 'update' order by record ->> 'id'`);
		assert.deepEqual(
			rows,
			[DEAL_FILE, id(8001)].map((id) => ({
				record: { id },
				old_value: { kind: "other" },
				new_value: { kind: "lease" },
				changed_by_user_id: TEAMMATE,
				at_save: true,
			})),
		);
	}));

const FILE_REFUSALS = [
	["unfiled kind", dealFile({ deal_id: null }), "document_deal_file_whole"],
	[
		"unfiled successor",
		dealFile({ deal_id: null, kind: null, version: 2, supersedes_id: id(200) }),
		"document_deal_file_whole",
	],
	[
		"receipt-only pages",
		`${dealFile()}; ${extraction({ status: "receipt_only", pages: '{" "}' })}`,
		"document_extraction_status_matches_text",
	],
	[
		"multidimensional pages",
		`${dealFile()}; ${extraction({ pages: '{{"Example"}}' })}`,
		"document_extraction_pages",
	],
	["missing deal", dealFile({ deal_id: MISSING }), "document_deal_id_fkey"],
	["missing kind", dealFile({ kind: null }), "document_deal_file_whole"],
	["blank kind", dealFile({ kind: " " }), "document_kind_fkey"],
	["missing hash", dealFile({ sha256: null }), "document_deal_file_whole"],
	["invalid hash", dealFile({ sha256: "invalid" }), "document_sha256_check"],
	["missing size", dealFile({ bytes: null }), "document_deal_file_whole"],
	["empty file", dealFile({ bytes: 0 }), "document_bytes_check"],
	[
		"missing type",
		dealFile({ content_type: null }),
		"document_deal_file_whole",
	],
	["blank type", dealFile({ content_type: " " }), "document_deal_file_whole"],
	["blank key", dealFile({ r2_key: " " }), "document_r2_key_check"],
	["blank note", dealFile({ note: " " }), "document_note_check"],
	["zero version", dealFile({ version: 0 }), "document_version_check"],
	[
		"missing predecessor",
		dealFile({ version: 2 }),
		"document_version_has_predecessor",
	],
	[
		"orphan predecessor",
		dealFile({ version: 2, supersedes_id: MISSING }),
		"document_previous_version",
	],
	[
		"skipped version",
		`${dealFile()}; ${dealFile({ id: id(8001), r2_key: "example/v3", version: 3, supersedes_id: DEAL_FILE })}`,
		"document_previous_version",
	],
	[
		"other deal predecessor",
		`${dealFile()}; ${dealFile({ id: id(8001), r2_key: "example/v2", version: 2, supersedes_id: DEAL_FILE, deal_id: LENDER_DEAL })}`,
		"document_previous_version",
	],
	[
		"other kind predecessor",
		`${dealFile()}; ${dealFile({ id: id(8001), r2_key: "example/v2", version: 2, supersedes_id: DEAL_FILE, kind: "loi" })}`,
		"document_previous_version",
	],
	[
		"reused key",
		`${dealFile()}; ${dealFile({ id: id(8001) })}`,
		"document_r2_bucket_r2_key_key",
	],
	[
		"unattached extraction",
		extraction(),
		"document_extraction_document_id_deal_id_fkey",
	],
	[
		"other deal extraction",
		`${dealFile()}; ${extraction({ deal_id: LENDER_DEAL })}`,
		"document_extraction_document_id_deal_id_fkey",
	],
	[
		"blank method",
		`${dealFile()}; ${extraction({ method: " " })}`,
		"document_extraction_method_check",
	],
	[
		"blank extractor",
		`${dealFile()}; ${extraction({ extractor_version: " " })}`,
		"document_extraction_extractor_version_check",
	],
	[
		"blank model",
		`${dealFile()}; ${extraction({ model: " " })}`,
		"document_extraction_model_check",
	],
	[
		"blank text format",
		`${dealFile()}; ${extraction({ text_format_version: " " })}`,
		"document_extraction_text_format_version_check",
	],
	[
		"unknown status",
		`${dealFile()}; ${extraction({ status: "waiting" })}`,
		"document_extraction_status_check",
	],
	[
		"produced without text",
		`${dealFile()}; ${extraction({ pages: "{}" })}`,
		"document_extraction_status_matches_text",
	],
	[
		"no text with text",
		`${dealFile()}; ${extraction({ status: "no_text" })}`,
		"document_extraction_status_matches_text",
	],
	[
		"unavailable with pages",
		`${dealFile()}; ${extraction({ status: "unavailable", pages: '{" "}' })}`,
		"document_extraction_status_matches_text",
	],
	[
		"null page",
		`${dealFile()}; ${extraction({ pages: "{NULL}" })}`,
		"document_extraction_pages",
	],
	[
		"invalid receipt",
		`${dealFile()}; ${extraction({ receipt: "[]" })}`,
		"document_extraction_receipt_check",
	],
] satisfies [string, string, string][];

for (const [label, sql, refusal] of FILE_REFUSALS) {
	test(`deal files refuse ${label}`, () =>
		rolledBack(() => assert.rejects(db.query(sql), { constraint: refusal })));
}

const CLIENT_FILE = id(8100);

const SECOND_CLIENT_FILE = id(8101);

const FILE_DUPLICATE = id(8102);

const clientFile = (row: Record<string, string | number | null> = {}) =>
	insert("document", {
		id: CLIENT_FILE,
		name: "Example tour book.pdf",
		r2_bucket: "deal_documents",
		r2_key: "example/client-file",
		content_type: "application/pdf",
		sha256: "b".repeat(64),
		bytes: 2048,
		...row,
	});

const partyFile = (row: Record<string, string> = {}) =>
	insert("party_document", {
		party_id: CLIENT,
		document_id: CLIENT_FILE,
		...row,
	});

const partyFiles = async () =>
	(
		await db.query(
			"select party_id, document_id from party_document order by document_id, party_id",
		)
	).rows.map((r) => [r.party_id, r.document_id]);

const PARTY_FILE_REFUSALS = [
	[
		"a missing party",
		`${clientFile()}; ${partyFile({ party_id: MISSING })}`,
		"party_document_party_id_fkey",
	],
	["a missing file", partyFile(), "party_document_stored"],
	[
		"a file without its type",
		`${clientFile({ content_type: null })}; ${partyFile()}`,
		"party_document_stored",
	],
	[
		"a file with a blank type",
		`${clientFile({ content_type: " " })}; ${partyFile()}`,
		"party_document_stored",
	],
	[
		"a file without its hash",
		`${clientFile({ sha256: null })}; ${partyFile()}`,
		"party_document_stored",
	],
	[
		"a file without its size",
		`${clientFile({ bytes: null })}; ${partyFile()}`,
		"party_document_stored",
	],
	[
		"the same link twice",
		`${clientFile()}; ${partyFile()}; ${partyFile()}`,
		"party_document_pkey",
	],
] satisfies [string, string, string][];

for (const [label, sql, refusal] of PARTY_FILE_REFUSALS) {
	test(`party files refuse ${label}`, () =>
		rolledBack(() => assert.rejects(db.query(sql), { constraint: refusal })));
}

test("one stored file belongs to a client, another party and the client's deal at once", () =>
	rolledBack(async () => {
		await db.query(`${clientFile()}; ${partyFile()}; ${partyFile({ party_id: AGENT })};
			update document set deal_id = '${DEAL}', kind = 'other' where id = '${CLIENT_FILE}'`);
		assert.deepEqual(
			(
				await db.query("select id, deal_id from document where sha256 = $1", [
					"b".repeat(64),
				])
			).rows,
			[{ id: CLIENT_FILE, deal_id: DEAL }],
		);
		assert.deepEqual(await partyFiles(), [
			[CLIENT, CLIENT_FILE],
			[AGENT, CLIENT_FILE],
		]);
	}));

test("removing a mistaken party link keeps its file, and history keeps who linked and removed it", () =>
	rolledBack(async () => {
		await db.query(`${clientFile()}; ${partyFile()};
			${asUser(TEAMMATE)}; delete from party_document where party_id = '${CLIENT}'`);
		assert.deepEqual(await partyFiles(), []);
		assert.equal(
			(
				await db.query("select count(*) from document where id = $1", [
					CLIENT_FILE,
				])
			).rows[0].count,
			"1",
		);
		assert.deepEqual(
			(
				await db.query(
					"select action, changed_by_user_id from change where table_name = 'party_document' order by id",
				)
			).rows,
			[
				{ action: "insert", changed_by_user_id: USER },
				{ action: "delete", changed_by_user_id: TEAMMATE },
			],
		);
	}));

test("a merge keeps the survivor's link to a file both hold and moves the duplicate's other files", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name) values ('${FILE_DUPLICATE}', 'person', 'Example Duplicate');
			${clientFile()}; ${clientFile({ id: SECOND_CLIENT_FILE, r2_key: "example/client-file-2" })};
			${partyFile({ party_id: AGENT })}; ${partyFile({ party_id: FILE_DUPLICATE })};
			${partyFile({ party_id: FILE_DUPLICATE, document_id: SECOND_CLIENT_FILE })};
			select merge_party('${FILE_DUPLICATE}', '${AGENT}')`);
		assert.deepEqual(await partyFiles(), [
			[AGENT, CLIENT_FILE],
			[AGENT, SECOND_CLIENT_FILE],
		]);
		assert.deepEqual(
			(
				await db.query(
					`select action, record from change
					where table_name = 'party_document' and merge_of = $1 order by id`,
					[FILE_DUPLICATE],
				)
			).rows,
			[
				{
					action: "delete",
					record: { party_id: FILE_DUPLICATE, document_id: CLIENT_FILE },
				},
				{
					action: "update",
					record: { party_id: FILE_DUPLICATE, document_id: SECOND_CLIENT_FILE },
				},
			],
		);
	}));

test("deal file versions retain their bytes, ordered text and extraction evidence", () =>
	rolledBack(async () => {
		await db.query(`${dealFile()}; ${extraction()};
			${dealFile({ id: id(8001), r2_key: "example/deal-file-v2", version: 2, supersedes_id: DEAL_FILE })};
			${extraction({ document_id: id(8001), status: "no_text", pages: "{}" })};
			${extraction({ method: "ocr", model: "example-model", status: "unavailable", pages: "{}" })}`);
		const { rows } = await db.query(
			`select d.version, d.r2_key, d.sha256, d.bytes, e.pages, e.status,
			e.extracted_at::text, e.method, e.extractor_version, e.receipt, e.changed_by_user_id
			from document d join document_extraction e on e.document_id = d.id
			where d.deal_id = $1 order by d.version, e.method desc`,
			[DEAL],
		);
		assert.equal(rows.length, 3);
		assert.deepEqual(
			rows.map((r) => [r.version, r.status, r.pages]),
			[
				[1, "produced", ["Example first page", "Example second page"]],
				[1, "unavailable", []],
				[2, "no_text", []],
			],
		);
		assert.equal(rows[0].r2_key, "example/deal-file-v1");
		assert.equal(rows[0].sha256, "a".repeat(64));
		assert.equal(rows[0].bytes, "1024");
		assert.equal(rows[0].extracted_at, "2026-04-01 12:00:00+00");
		assert.equal(rows[0].method, "text_layer");
		assert.equal(rows[0].extractor_version, "example.v1");
		assert.deepEqual(rows[0].receipt, { canonical: false });
		assert.equal(rows[0].changed_by_user_id, USER);
		assert.equal(
			(
				await db.query(
					"select count(*) from change where table_name = 'document_extraction'",
				)
			).rows[0].count,
			"3",
		);
	}));

test("the same extraction is stored once even without a model", () =>
	rolledBack(async () => {
		await db.query(`${dealFile()}; ${extraction()}`);
		await assert.rejects(db.query(extraction()), { code: "23505" });
	}));

test("a fact extraction keeps its successful receipt without pretending it produced page text", () =>
	rolledBack(async () => {
		await db.query(
			`${dealFile()}; ${extraction({ status: "receipt_only", pages: "{}", text_format_version: "fact-receipt.v1" })}`,
		);
		assert.deepEqual(
			(await db.query("select status, pages, receipt from document_extraction"))
				.rows,
			[{ status: "receipt_only", pages: [], receipt: { canonical: false } }],
		);
	}));

test("receipt-only extraction requires a receipt", () =>
	rolledBack(async () => {
		await db.query(dealFile());
		await assert.rejects(
			db.query(
				extraction({ status: "receipt_only", pages: "{}", receipt: null }),
			),
			{ constraint: "document_extraction_status_matches_text" },
		);
	}));

for (const sql of [
	"delete from document",
	"update document set r2_key = 'example/overwrite'",
	"update document set version = 2",
	"update document_extraction set pages = '{}'",
	"delete from document_extraction",
	"truncate document_extraction",
]) {
	test(`file history refuses ${sql}`, () =>
		rolledBack(() => assert.rejects(db.query(sql), { code: "42501" })));
}

for (const pages of [
	"array_fill('Example'::text, array[1001])",
	"array[repeat('x', 500001)]",
]) {
	test(`extraction refuses oversized pages from ${pages}`, () =>
		rolledBack(async () => {
			await db.query(`${dealFile()}; ${extraction()}`);
			await assert.rejects(
				db.query(
					extraction({ extractor_version: "example.v2" }).replace(
						`'{"Example first page","Example second page"}'`,
						pages,
					),
				),
				{ constraint: "document_extraction_pages" },
			);
		}));
}

test("a file version has one successor and independent files can share its kind", () =>
	rolledBack(async () => {
		await db.query(`${dealFile()};
			${dealFile({ id: id(8001), r2_key: "example/v2", version: 2, supersedes_id: DEAL_FILE })};
			${dealFile({ id: id(8002), r2_key: "example/independent" })}`);
		await assert.rejects(
			db.query(
				dealFile({
					id: id(8003),
					r2_key: "example/fork",
					version: 2,
					supersedes_id: DEAL_FILE,
				}),
			),
			{ constraint: "document_supersedes_id_key" },
		);
	}));

test("a job's extracted text keeps its own stamp and the user it worked for", () =>
	rolledBack(async () => {
		await db.query(`${asJob("agent", USER)}; ${dealFile()}; ${extraction()}`);
		const { rows } = await db.query(
			"select changed_by_job, changed_by_user_id, changed_for_user_id from document_extraction",
		);
		assert.deepEqual(rows, [
			{
				changed_by_job: "agent",
				changed_by_user_id: null,
				changed_for_user_id: USER,
			},
		]);
	}));

test("legacy whitespace-only pages keep their no-text status in every locale", () =>
	assert.doesNotReject(
		rolledBack(async () => {
			await db.query(
				`${dealFile()}; ${extraction({ status: "no_text", pages: '{"\u00a0\u0085\u001c\u001d\u001e\u001f"}' })}`,
			);
		}),
	));

test("an email attachment is filed once without copying its R2 object", () =>
	rolledBack(async () => {
		await db.query(
			`update document set deal_id = '${DEAL}', kind = 'loi', content_type = 'application/pdf', sha256 = '${"a".repeat(64)}', bytes = 1024 where id = '${id(201)}'`,
		);
		const { rows } = await db.query(
			`select deal_id, kind, r2_key, email_activity_id from document join email_document on document_id = id where id = '${id(201)}'`,
		);
		assert.deepEqual(rows, [
			{
				deal_id: DEAL,
				kind: "loi",
				r2_key: "example/loi-2.pdf",
				email_activity_id: EMAIL,
			},
		]);
		await assert.rejects(
			db.query(
				`update document set deal_id = '${LENDER_DEAL}' where id = '${id(201)}'`,
			),
			{ constraint: "document_filed_once" },
		);
	}));

test("two buckets may use the same key but stored file metadata cannot change", () =>
	rolledBack(async () => {
		await db.query(
			`${dealFile()}; ${dealFile({ id: id(8001), r2_bucket: "deal_documents" })}`,
		);
		await assert.rejects(
			db.query(
				`update document set sha256 = '${"b".repeat(64)}' where id = '${DEAL_FILE}'`,
			),
			{ constraint: "document_filed_once" },
		);
	}));

for (const column of ["deal_id", "kind", "sha256", "bytes", "content_type"]) {
	test(`filed ${column} never clears or changes`, () =>
		rolledBack(async () => {
			await db.query(dealFile());
			await assert.rejects(
				db.query(
					`update document set ${column} = null where id = '${DEAL_FILE}'`,
				),
				{ constraint: "document_filed_once" },
			);
		}));
}

test("filing preserves known attachment metadata", () =>
	rolledBack(async () => {
		await db.query(dealFile({ deal_id: null, kind: null }));
		await assert.rejects(
			db.query(
				`update document set deal_id = '${DEAL}', kind = 'lease', bytes = 2048 where id = '${DEAL_FILE}'`,
			),
			{ constraint: "document_filed_once" },
		);
	}));

test("the mail change migration matches the fresh schema and keeps held changes on replay", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const changes = async () => {
		await legacy.db.query("set search_path = pg_catalog");
		const catalog = (await readOntologyCatalog(legacy.db)).filter(
			({ object }) => object.startsWith("next.deal_mail_change"),
		);
		const { rows: indexes } = await legacy.db.query(
			"select indexdef from pg_indexes where schemaname = 'next' and tablename = 'deal_mail_change' order by indexname",
		);
		return { catalog, indexes };
	};
	const fresh = await changes();
	await legacy.db.query("drop table next.deal_mail_change");
	const migration = await readSchema("add-deal-mail-change.sql");
	await legacy.db.query(migration);
	assert.deepEqual(await changes(), fresh);
	await legacy.db.query(
		`set search_path = next, pg_catalog; set engine.user_id = '${USER}'; ${USERS}`,
	);
	await legacy.db.query(`set role engine; ${SEED}; reset role;
		insert into deal_mail_change (deal_id, activity_id, kind, evidence, report, report_hash, decision)
		values ('${DEAL}', '${EMAIL}', 'offer', 'Rent is now $28.', '{}', '${"a".repeat(64)}', 'pending')`);
	await legacy.db.query(migration);
	assert.deepEqual(await changes(), fresh);
	assert.deepEqual(
		(
			await legacy.db.query(
				"select decision from next.deal_mail_change where activity_id = $1",
				[EMAIL],
			)
		).rows,
		[{ decision: "pending" }],
	);
});

test("the direct deal filing migration installs the settlement, keeps saved requests and replays", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const settlement = async () =>
		(
			await legacy.db.query(`select
				(select pg_get_constraintdef(oid) from pg_constraint
					where conrelid = 'next.proposal'::regclass and conname = 'proposal_superseded_reason') as reason,
				array(select pg_get_functiondef(oid) from pg_proc where pronamespace = 'next'::regnamespace
					and proname in ('supersede_filing', 'settle_answered_request', 'settle_filed_requests', 'lock_filed_email')
					order by proname) as functions,
				array(select pg_get_triggerdef(oid) from pg_trigger
					where tgname in ('settle_answered_request', 'settle_filed_requests', 'lock_filed_email') order by tgname) as triggers`)
		).rows;
	const fresh = await settlement();
	await legacy.db.query(PRE_DIRECT_FILING_SETTLEMENT);
	assert.notDeepEqual(await settlement(), fresh);
	const saved = id(3081);
	await legacy.db.query(`begin; set local search_path = next, pg_catalog; ${asJob("old_system")}; ${USERS}; ${SEED};
		${asJob("mail_capture")};
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, evidence, proposed_by_job)
		values ('${saved}', 'file_to_deal', '${EMAIL}', 'email', '${DEAL}', 'Saved before the migration.', 'mail_capture');
		commit;`);
	const migration =
		(await readSchema("settle-direct-deal-filing.sql")) +
		"\n" +
		(await readSchema("add-doc-deal-decisions.sql"));
	for (const run of [1, 2]) {
		await legacy.db.query(migration);
		await applyProposalDedupe(legacy.db);
		assert.deepEqual(await settlement(), fresh, `migration run ${run}`);
	}
	assert.deepEqual(
		(
			await legacy.db.query(
				"select status, decided_at from next.proposal where id = $1",
				[saved],
			)
		).rows,
		[{ status: "pending", decided_at: null }],
	);
});

const DOC_EVENT = id(35100);

const DOC_WORK = id(35101);

const DOC_BRIEF = id(35102);

const DOC_ITEM =
	"title = 'Example review', why_now = 'The date is approaching', finished_at = now()";

const docEvent = (row: Record<string, string | number | null> = {}) =>
	insert("doc_event", {
		id: DOC_EVENT,
		occurrence_key: "date_ahead:example",
		kind: "date_ahead",
		owner_user_id: USER,
		record_kind: "deal",
		record_id: DEAL,
		source_version: "1",
		...row,
	});

const docWork = (row: Record<string, string | number | null> = {}) =>
	insert("doc_work", {
		id: DOC_WORK,
		event_id: DOC_EVENT,
		owner_user_id: USER,
		run_ceiling_seconds: 120,
		spend_ceiling_cents: 0,
		...row,
	});

const docBrief = (row: Record<string, string | number | null> = {}) =>
	insert("doc_brief", {
		id: DOC_BRIEF,
		owner_user_id: USER,
		on_date: "2026-12-16",
		body: "{}",
		...row,
	});

const docSignal = (
	signal: string,
	jobKind: string | null,
	source = `${signal}/${DOC_WORK}`,
) =>
	insert("doc_preference_signal", {
		signal,
		job_kind: jobKind,
		source_action_id: source,
	});

async function docLoopRefusals(
	cases: [
		sql: string,
		error: { code?: string; constraint?: string } | string,
	][],
) {
	for (const [sql, error] of cases) {
		await db.query("savepoint doc_loop_case");
		await assert.rejects(
			db.query(sql),
			typeof error === "string" ? { constraint: error } : error,
			sql,
		);
		await db.query(
			"rollback to savepoint doc_loop_case; release savepoint doc_loop_case",
		);
	}
}

test("Doc loop upgrades the existing schema and preserves rows on replay", async (t) => {
	const fresh = await connect("none");
	t.after(() => fresh.end());
	const legacyName = testDatabaseName();
	await asAdmin(`create database "${legacyName}" template template0`);
	const legacyUrl = new URL(target);
	legacyUrl.pathname = `/${legacyName}`;
	const migrated = new pg.Client({ connectionString: legacyUrl.href });
	t.after(async () => {
		await migrated.end();
		await dropTestDatabase(legacyName);
	});
	await migrated.connect();
	const marker = SCHEMA.indexOf(
		"-- Doc background work and private daily briefs.",
	);
	assert.ok(marker > 0);
	await migrated.query(
		`create schema next; set search_path = next; ${SCHEMA.slice(0, marker)}`,
	);
	await migrated.query(`${asJob("old_system")}; ${USERS}; ${asUser(USER)};
		insert into doc_preference_signal (signal, source_action_id) values ('drop_mark', 'drop_mark/1')`);

	const tables = [
		"doc_event",
		"doc_work",
		"doc_brief",
		"doc_preference_signal",
		"proposal",
		"reply_draft",
	];
	const metadata = async (client: pg.Client) => {
		await client.query("set search_path = pg_catalog");
		const catalog = (await readOntologyCatalog(client)).filter(
			({ object }) =>
				object === "next.doc_brief_work()" ||
				tables.some((table) => object === `next.${table}`),
		);
		const { rows: columns } = await client.query(
			`select table_name, column_name, ordinal_position, column_default
			from information_schema.columns where table_schema = 'next' and table_name = any($1)
			order by table_name, ordinal_position`,
			[tables],
		);
		const { rows: indexes } = await client.query(
			`select indexdef from pg_indexes where schemaname = 'next' and tablename = any($1) order by indexname`,
			[tables],
		);
		const { rows: job } = await client.query(
			"select label from next.job where slug = 'doc_work'",
		);
		return { catalog, columns, indexes, job };
	};
	const canonical = await metadata(fresh);
	assert.deepEqual(
		canonical.catalog.filter(
			({ kind, name, object }) =>
				kind.endsWith("_privilege") &&
				/^(next\.doc_event|next\.doc_work|next\.doc_brief|next\.doc_preference_signal|next\.doc_brief_work\(\))$/.test(
					object,
				) &&
				/(:|^)(engine_reader|public)$/.test(name),
		),
		[],
	);
	const migrate = async () => {
		for (const file of [
			"add-doc-loop.sql",
			"add-weekly-call-updates.sql",
			"add-deal-note-triage.sql",
			"widen-note-proposal-kinds.sql",
			"add-doc-acts-playbook.sql",
			"add-outreach-followup-doc.sql",
			"add-doc-acts-deal-facts.sql",
			"add-doc-work-failure-detail.sql",
			"enforce-doc-work-failure-code.sql",
			"fix-proposal-dedupe.sql",
			"add-doc-acts-deal-contacts.sql",
		])
			await promisify(execFile)("psql", [
				"-X",
				"-f",
				fileURLToPath(new URL(`../schema/${file}`, import.meta.url)),
				legacyUrl.href,
			]);
	};
	await migrate();
	assert.deepEqual(await metadata(migrated), canonical, "first application");
	await migrated.query(`begin; set local search_path = next; set local role engine; ${asJob("doc_work")};
		${docEvent()}; ${docWork()}; update doc_event set job_id = '${DOC_WORK}'; ${docBrief()}; commit;`);
	await migrate();
	assert.deepEqual(await metadata(migrated), canonical, "second application");
	assert.deepEqual(
		(
			await migrated.query(`select e.job_id, w.state, b.body, s.job_kind
			from next.doc_event e join next.doc_work w on w.id = e.job_id
			join next.doc_brief b on b.owner_user_id = w.owner_user_id
			join next.doc_preference_signal s on s.user_id = b.owner_user_id`)
		).rows,
		[{ job_id: DOC_WORK, state: "queued", body: {}, job_kind: null }],
	);
	await migrated.query(`update pg_index set indisvalid = false
		where indexrelid = 'next.proposal_doc_work'::regclass`);
	await migrate();
	assert.equal(
		(
			await migrated.query(`select indisvalid from pg_index
			where indexrelid = 'next.proposal_doc_work'::regclass`)
		).rows[0]?.indisvalid,
		true,
	);
});

test("Doc loop rejects bad event identity, timestamps and job references", () =>
	rolledBack(async () => {
		await db.query(
			`${asJob("doc_work")}; ${docEvent()}; set constraints all immediate`,
		);
		await docLoopRefusals([
			[docEvent({ id: MISSING }), "doc_event_occurrence_key_key"],
			[
				docEvent({ id: MISSING, occurrence_key: " " }),
				"doc_event_occurrence_key_check",
			],
			[docEvent({ id: MISSING, kind: "unknown" }), "doc_event_kind_check"],
			[
				docEvent({ id: MISSING, record_kind: " " }),
				"doc_event_record_kind_check",
			],
			[
				docEvent({ id: MISSING, source_version: " " }),
				"doc_event_source_version_check",
			],
			[
				docEvent({ id: MISSING, detected_at: "infinity" }),
				"doc_event_detected_at_check",
			],
			[
				docEvent({ id: MISSING, expires_at: "-infinity" }),
				"doc_event_expires_at_check",
			],
			[
				`update doc_event set job_id = '${MISSING}' where id = '${DOC_EVENT}'`,
				"doc_event_job_id_fkey",
			],
			[
				docEvent({
					id: MISSING,
					occurrence_key: "missing-owner",
					owner_user_id: MISSING,
				}),
				"doc_event_owner_user_id_fkey",
			],
		]);
	}));

test("Doc work checks claims, results, decisions and run bounds", () =>
	rolledBack(async () => {
		await db.query(`set local role none; ${docEvent()}; ${docWork()}`);
		await docLoopRefusals([
			[docWork({ id: MISSING }), "doc_work_event_id_key"],
			[docWork({ id: MISSING, event_id: MISSING }), "doc_work_event_id_fkey"],
		]);
		const update = (set: string) =>
			`update doc_work set ${set} where id = '${DOC_WORK}'`;
		await docLoopRefusals([
			...(
				[
					["lane = 'mail'", "lane"],
					["state = 'done'", "state"],
					["attempts = -1", "attempts"],
					["run_ceiling_seconds = 0", "run_ceiling_seconds"],
					["spend_ceiling_cents = -1", "spend_ceiling_cents"],
					["spent_cents = -1", "spent_cents"],
					["runner = 'browser'", "runner"],
					["title = ' '", "title"],
					["why_now = ' '", "why_now"],
					["reject_note = ' '", "reject_note"],
					...["expires_at", "renewed_at", "finished_at", "decided_at"].map(
						(column) => [`${column} = 'infinity'`, column],
					),
				] as const
			).map(([set, column]): [string, string] => [
				update(set),
				`doc_work_${column}_check`,
			]),
			[
				update(
					`state = 'working', claim_id = '${MISSING}', claim_until = 'infinity', runner = 'mac'`,
				),
				"doc_work_claim_until_check",
			],
			[update("failure = 'Example prose'"), "doc_work_failure_code"],
			[
				update("failure_detail = 'Example detail'"),
				"doc_work_failure_detail_state",
			],
			...[
				`claim_id = '${MISSING}', claim_until = now()`,
				`claim_id = '${MISSING}', runner = 'mac'`,
				"claim_until = now(), runner = 'mac'",
			].map((claim): [string, string] => [
				update(`state = 'working', ${claim}`),
				"doc_work_claim",
			]),
			[update(`claim_id = '${MISSING}'`), "doc_work_claim"],
			[update("claim_until = now()"), "doc_work_claim"],
			[update("state = 'ready'"), "doc_work_result"],
			[update(`state = 'approved', ${DOC_ITEM}`), "doc_work_decision"],
			[
				update(
					`state = 'approved', ${DOC_ITEM}, decided_at = now(), decided_by_user_id = '${USER}', reject_reason = 'other'`,
				),
				"doc_work_decision",
			],
			[
				update(
					`state = 'rejected', ${DOC_ITEM}, decided_at = now(), decided_by_user_id = '${USER}'`,
				),
				"doc_work_decision",
			],
			[
				update(
					`state = 'rejected', ${DOC_ITEM}, decided_at = now(), decided_by_user_id = '${USER}', reject_reason = 'bad_fit'`,
				),
				"doc_work_reject_reason_check",
			],
			[update("reject_note = 'Example reason'"), "doc_work_reject_note_reason"],
			[update("state = 'failed'"), "doc_work_failed_reason"],
		]);
		await db.query(`${update(`state = 'working', claim_id = '${MISSING}', claim_until = now(), runner = 'mac'`)};
			${update("state = 'failed', claim_id = null, claim_until = null, failure = 'ceiling'")};
			${update("state = 'nothing_to_do'")}; ${update("state = 'expired'")}`);
	}));

test("Doc briefs store one bounded JSON object per partner day", () =>
	rolledBack(async () => {
		await db.query(
			`${asJob("doc_work")}; ${docBrief()}; ${docBrief({ id: MISSING, owner_user_id: TEAMMATE })}`,
		);
		await docLoopRefusals([
			[docBrief({ id: id(35103) }), "doc_brief_owner_user_id_on_date_key"],
			[
				docBrief({ id: id(35103), body: "[]", on_date: "2026-12-17" }),
				"doc_brief_body_check",
			],
			[
				docBrief({
					id: id(35103),
					body: JSON.stringify({ text: "é".repeat(3100) }),
					on_date: "2026-12-17",
				}),
				"doc_brief_body_check",
			],
			[docBrief({ id: id(35103), sources: "{}" }), "doc_brief_sources_check"],
			[
				docBrief({ id: id(35103), built_at: "infinity" }),
				"doc_brief_built_at_check",
			],
		]);
	}));

test("Doc work can link a proposal and a draft through the existing job writes and audit", () =>
	rolledBack(async () => {
		const proposal = (workId: string) =>
			insert("proposal", {
				id: id(35104),
				kind: "next_step",
				activity_id: CALL,
				activity_kind: "call",
				deal_id: DEAL,
				evidence: "Example call",
				what: "Review next steps",
				proposed_by_job: "doc_work",
				doc_work_id: workId,
			});
		const reply = (workId: string) =>
			insert("reply_draft", {
				id: id(35105),
				email_activity_id: EMAIL,
				owner_user_id: USER,
				proposed_by_job: "doc_work",
				evidence: "Example email",
				subject: "Example follow-up",
				body: "Example text",
				doc_work_id: workId,
			});
		await db.query(
			`${asJob("doc_work", USER)}; ${docEvent()}; ${docWork()}; set constraints all immediate`,
		);
		await docLoopRefusals([
			[proposal(MISSING), "proposal_doc_work_id_fkey"],
			[reply(MISSING), "reply_draft_doc_work_id_fkey"],
		]);
		await db.query(`${proposal(DOC_WORK)}; ${reply(DOC_WORK)}`);
		for (const [table, row] of [
			["proposal", id(35104)],
			["reply_draft", id(35105)],
		]) {
			assert.deepEqual(
				(
					await db.query(
						`select doc_work_id, changed_by_job, changed_for_user_id from ${table} where id = $1`,
						[row],
					)
				).rows,
				[
					{
						doc_work_id: DOC_WORK,
						changed_by_job: "doc_work",
						changed_for_user_id: USER,
					},
				],
			);
			assert.equal(
				(
					await db.query(
						"select from change where table_name = $1 and record = jsonb_build_object('id', $2::uuid) and new_value->>'doc_work_id' = $3",
						[table, row, DOC_WORK],
					)
				).rowCount,
				1,
			);
		}
	}));

test("Doc learning signals accept work references and preserve the existing source rules", () =>
	rolledBack(async () => {
		await db.query(
			`${docSignal("rejected_work", "date_ahead")}; ${docSignal("edited_before_approve", "weekly_practice_list")}`,
		);
		const legacySources = {
			shorter_drafts_for: `reply/${DOC_WORK}/1`,
			shorter_drafts_against: `doc_email/${DOC_WORK}/2`,
			rewrite_kept: `daily/${DOC_WORK}/2/${DOC_EVENT}`,
			drop_reply: `drop_reply/${DOC_WORK}/1`,
			drop_reply_too_short: `drop_reply/${DOC_WORK}/1`,
			drop_step: `drop_step/${DOC_WORK}/1`,
			drop_proposal: `drop_proposal/${DOC_WORK}`,
			daily_skip: `daily_skip/${DOC_WORK}`,
			drop_mark: "drop_mark/1",
			undo_mail_link: "undo_mail_link/1",
			undo_deal_fact: `undo_deal_fact/${DOC_WORK}`,
			undo_deal_contact: `undo_deal_contact/${DOC_WORK}`,
		};
		for (const [signal, source] of Object.entries(legacySources)) {
			await db.query(docSignal(signal, null, source));
		}
		await docLoopRefusals([
			[docSignal("rejected_work", null), "doc_preference_signal_source"],
			[
				docSignal("undo_deal_fact", null, "undo_deal_fact/1"),
				"doc_preference_signal_source",
			],
			[
				docSignal("undo_deal_contact", null, "undo_deal_contact/1"),
				"doc_preference_signal_source",
			],
			[
				docSignal("edited_before_approve", "unsupported"),
				"doc_preference_signal_job_kind_check",
			],
			[
				docSignal(
					"edited_before_approve",
					"date_ahead",
					`rejected_work/${DOC_WORK}`,
				),
				"doc_preference_signal_source",
			],
			[
				docSignal("rejected_work", "date_ahead", "rejected_work/not-a-uuid"),
				"doc_preference_signal_source",
			],
			[
				docSignal("drop_mark", "date_ahead", "drop_mark/2"),
				"doc_preference_signal_source",
			],
		]);
	}));

test("Doc loop gives the direct partner only their own work, briefs, events and signals", () =>
	rolledBack(async () => {
		const otherEvent = id(35106);
		const otherWork = id(35107);
		const otherBrief = id(35108);
		const decide = `state = 'approved', decided_at = now(), decided_by_user_id = '${USER}'`;
		await db.query(`${asJob("doc_work")};
			${docEvent()}; ${docEvent({ id: otherEvent, owner_user_id: TEAMMATE, occurrence_key: "other" })};
			${docWork()}; ${docWork({ id: otherWork, owner_user_id: TEAMMATE, event_id: otherEvent })};
			update doc_event set job_id = case when id = '${DOC_EVENT}' then '${DOC_WORK}'::uuid else '${otherWork}'::uuid end;
			${docBrief()}; ${docBrief({ id: otherBrief, owner_user_id: TEAMMATE })};
			update doc_brief set sources = '["example"]';
			update doc_work set state = 'ready', ${DOC_ITEM}`);
		for (const table of ["doc_event", "doc_work", "doc_brief"]) {
			assert.equal((await db.query(`select from ${table}`)).rowCount, 2);
		}
		await docLoopRefusals([
			[
				`update doc_work set ${decide} where id = '${DOC_WORK}'`,
				{ code: "42501" },
			],
		]);
		await db.query(`${asUser(TEAMMATE)}; ${docSignal("rejected_work", "date_ahead", `rejected_work/${otherWork}`)};
			${asUser(USER)}; ${docSignal("edited_before_approve", "date_ahead")}`);
		for (const [table, ownId, otherId] of [
			["doc_event", DOC_EVENT, otherEvent],
			["doc_work", DOC_WORK, otherWork],
			["doc_brief", DOC_BRIEF, otherBrief],
		]) {
			assert.deepEqual((await db.query(`select id from ${table}`)).rows, [
				{ id: ownId },
			]);
			assert.equal(
				(await db.query(`select from ${table} where id = $1`, [otherId]))
					.rowCount,
				0,
			);
		}
		assert.deepEqual(
			(await db.query("select signal from doc_preference_signal")).rows,
			[{ signal: "edited_before_approve" }],
		);
		for (const sql of [
			"update doc_event set job_id = null",
			"update doc_brief set body = '{}'",
			`update doc_work set ${decide} where id = '${otherWork}'`,
		]) {
			assert.equal((await db.query(sql)).rowCount, 0);
		}
		await docLoopRefusals([
			[
				"update doc_preference_signal set job_kind = 'deal_quiet'",
				{ code: "42501" },
			],
			[
				docEvent({ id: MISSING, occurrence_key: "partner-insert" }),
				{ code: "42501" },
			],
			[docWork({ id: MISSING }), { code: "42501" }],
			[docBrief({ id: MISSING, on_date: "2026-12-17" }), { code: "42501" }],
			["update doc_work set state = 'queued'", { code: "42501" }],
			[
				`update doc_work set state = 'approved', decided_at = now(), decided_by_user_id = '${TEAMMATE}'`,
				{ code: "42501" },
			],
		]);
		assert.equal(
			(await db.query(`update doc_work set ${decide} where id = '${DOC_WORK}'`))
				.rowCount,
			1,
		);
		await db.query(asUser(TEAMMATE));
		assert.equal(
			(
				await db.query(`update doc_work set state = 'rejected', decided_at = now(),
			decided_by_user_id = '${TEAMMATE}', reject_reason = 'other', reject_note = 'Example reason'`)
			).rowCount,
			1,
		);

		await db.query(asJob("mail_capture", USER));
		for (const table of [
			"doc_event",
			"doc_work",
			"doc_brief",
			"doc_preference_signal",
		]) {
			assert.equal((await db.query(`select from ${table}`)).rowCount, 0);
		}
		await db.query(`${asUser(USER)}; set local role engine_reader`);
		await docLoopRefusals(
			["doc_event", "doc_work", "doc_brief", "doc_preference_signal"].map(
				(table) => [`select from next.${table}`, { code: "42501" }],
			),
		);
	}));

test("a date can cite only a document filed on its own deal", () =>
	rolledBack(async () => {
		await db.query(dealFile());
		await assert.rejects(
			db.query(
				newCriticalDate({ document_id: DEAL_FILE, deal_id: LENDER_DEAL }),
			),
			{ constraint: "critical_date_document_on_deal" },
		);
	}));

test("a mailed letter can be recorded as an activity on a fresh database", () =>
	rolledBack(async () => {
		const letter = id(303);
		await db.query(
			"insert into activity (id, kind, happened_at, summary) values ($1, 'mail', '2026-04-02T15:00:00Z', 'Example letter sent')",
			[letter],
		);
		assert.deepEqual(
			(
				await db.query("select kind, summary from activity where id = $1", [
					letter,
				])
			).rows,
			[{ kind: "mail", summary: "Example letter sent" }],
		);
	}));

test("the mailed letter migration matches the fresh catalog and preserves existing activities on replay", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const catalog = async () =>
		JSON.stringify(await readOntologyCatalog(copy.db));
	const fresh = await catalog();
	await copy.db.query(`alter table next.activity drop constraint activity_kind_check,
		add constraint activity_kind_check check (kind in ('email', 'call', 'meeting', 'note'));
		set engine.job = 'old_system';
		insert into activity (kind, happened_at, summary) values
			('email', '2026-04-02T15:00:00Z', 'Example email sent'),
			('call', '2026-04-02T16:00:00Z', 'Example call made'),
			('meeting', '2026-04-02T17:00:00Z', 'Example meeting held'),
			('note', '2026-04-02T18:00:00Z', 'Example note saved');`);
	const existing = async () =>
		(
			await copy.db.query(
				"select * from activity where kind <> 'mail' order by id",
			)
		).rows;
	const before = await existing();
	assert.equal(before.length, 4);
	const migration = await readSchema("add-activity-mail-kind.sql");
	await copy.db.query(migration);
	assert.ok(
		(await catalog()) === fresh,
		"first application matches the fresh catalog",
	);
	assert.deepEqual(await existing(), before);
	const {
		rows: [letter],
	} = await copy.db.query(
		`insert into activity (kind, happened_at, summary)
		values ('mail', '2026-04-03T15:00:00Z', 'Example letter sent') returning *`,
	);
	await copy.db.query(migration);
	assert.ok(
		(await catalog()) === fresh,
		"second application matches the fresh catalog",
	);
	assert.deepEqual(await existing(), before);
	assert.deepEqual(
		(await copy.db.query("select * from activity where kind = 'mail'")).rows,
		[letter],
	);
	await assert.rejects(
		copy.db.query(
			`insert into activity (kind, happened_at) values ('fax', '2026-04-03T15:00:00Z')`,
		),
		{ code: "23514", constraint: "activity_kind_check" },
	);
});

test("Doc memory note migration matches fresh storage and preserves notes on replay", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const catalog = async () =>
		(await readOntologyCatalog(copy.db)).filter(
			({ object }) => object === "next.doc_memory_note",
		);
	const fresh = await catalog();
	assert.ok(fresh.length);
	await copy.db.query("drop table next.doc_memory_note");
	const migration = await readSchema("add-doc-memory-notes.sql");
	await copy.db.query(migration);
	assert.deepEqual(await catalog(), fresh);
	await copy.db.query(`${asJob("old_system")}; ${USERS}`);
	const inserted = await copy.db.query(
		"insert into next.doc_memory_note (owner_user_id, note) values ($1, 'Lead with the recommendation') returning *",
		[USER],
	);
	await copy.db.query(migration);
	assert.deepEqual(await catalog(), fresh);
	assert.deepEqual(
		(await copy.db.query("select * from next.doc_memory_note")).rows,
		inserted.rows,
	);
});

test("Doc memory note grants and policies keep reads and deletes private in both directions", () =>
	rolledBack(async () => {
		for (const actor of [USER, TEAMMATE]) {
			await db.query(asUser(actor));
			await db.query(
				"insert into doc_memory_note (note) values ('Lead with the recommendation')",
			);
		}
		for (const [actor, other] of [
			[USER, TEAMMATE],
			[TEAMMATE, USER],
		] as const) {
			await db.query(asUser(actor));
			assert.deepEqual(
				(await db.query("select owner_user_id from doc_memory_note")).rows,
				[{ owner_user_id: actor }],
			);
			assert.equal(
				(
					await db.query(
						"delete from doc_memory_note where owner_user_id = $1",
						[other],
					)
				).rowCount,
				0,
			);
			await docLoopRefusals([
				[
					`insert into doc_memory_note (note, owner_user_id) values ('Example', '${other}')`,
					{ code: "42501" },
				],
				["update doc_memory_note set note = 'Example'", { code: "42501" }],
				[
					"insert into doc_memory_note (note) values (''), ('   ')",
					"doc_memory_note_text",
				],
				[
					"insert into doc_memory_note (note) values (repeat('x', 501))",
					"doc_memory_note_text",
				],
			]);
		}
		await db.query(asJob("mail_capture", USER));
		assert.equal((await db.query("select from doc_memory_note")).rowCount, 0);
		assert.equal((await db.query("delete from doc_memory_note")).rowCount, 0);
		await docLoopRefusals([
			[
				"insert into doc_memory_note (note) values ('Example')",
				{ code: "42501" },
			],
		]);
		await db.query(asUser(""));
		assert.equal((await db.query("select from doc_memory_note")).rowCount, 0);
		await docLoopRefusals([
			[
				"insert into doc_memory_note (note) values ('Example')",
				{ code: "42501" },
			],
		]);
		await db.query(`${asUser(USER)}; set local role engine_reader`);
		await docLoopRefusals([
			["select * from doc_memory_note", { code: "42501" }],
			[
				"insert into doc_memory_note (note) values ('Example')",
				{ code: "42501" },
			],
			["delete from doc_memory_note", { code: "42501" }],
		]);
		assert.equal(
			(
				await db.query(`select from pg_class c
			cross join lateral aclexplode(c.relacl) a
			where c.oid = 'next.doc_memory_note'::regclass and a.grantee = 0`)
			).rowCount,
			0,
		);
	}));

test("document date migration preserves existing decisions and matches fresh constraints on replay", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const catalog = async () =>
		(await readOntologyCatalog(legacy.db)).filter(
			({ object }) => object === "next.critical_date",
		);
	const fresh = await catalog();
	await legacy.db.query(`alter table critical_date drop constraint critical_date_document_on_deal;
		drop index critical_date_document_once;
		set engine.job = 'old_system';
		${USERS};
		insert into deal (id,name,owner_user_id) values ('${DEAL}','Example deal','${USER}');
		insert into document_kind values ('lease','Lease');
		${dealFile()};
		${newCriticalDate({ document_id: DEAL_FILE })};
		${asUser(USER)};
		update critical_date set status='open';`);
	const history = async () =>
		(await legacy.db.query("select * from critical_date")).rows;
	const before = await history();
	for (const run of [1, 2]) {
		await promisify(execFile)("psql", [
			"-X",
			"-f",
			fileURLToPath(
				new URL("../schema/add-document-critical-dates.sql", import.meta.url),
			),
			legacy.connectionString,
		]);
		assert.deepEqual(await history(), before);
		assert.deepEqual(await catalog(), fresh, `migration run ${run}`);
	}
});
