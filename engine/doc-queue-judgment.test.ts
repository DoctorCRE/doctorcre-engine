import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import { sql } from "kysely";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import { claimDocWork } from "./doc-queue.ts";
import {
	completeJudgment,
	failJudgment,
	fileWithoutJudgment,
	finishDocJudgment,
	type JudgmentInput,
	retryFailedJudgments,
	saveDocJudgment,
	splitBody,
	validateJudgment,
} from "./doc-queue-judgment.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { copyTest } from "./test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [JOE, DELL, SAM, DEAL_A, DEAL_B, VENDOR_A, VENDOR_B] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
	id(6),
	id(7),
];
const [joeAddr, dellAddr, samAddr] = [
	"joe@example.test",
	"dell@example.test",
	"sam@example.test",
];

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Joe Example'),
			('${DELL}', 'person', 'Dell Example'),
			('${SAM}', 'person', 'Sam Example'),
			('${VENDOR_A}', 'company', 'Example Vendor One'),
			('${VENDOR_B}', 'company', 'Example Vendor Two');
		insert into app_user (id, slug, is_account_partner) values
			('${JOE}', 'joe', true),
			('${DELL}', 'dell', true);
		insert into role (slug, label) values ('vendor', 'Vendor'), ('client', 'Client');
		insert into party_role (party_id, role) values
			('${VENDOR_A}', 'vendor'),
			('${VENDOR_B}', 'vendor');
		insert into party_company (person_id, company_id) values ('${SAM}', '${VENDOR_A}');
		insert into party_email (party_id, address, label) values
			('${JOE}', '${joeAddr}', 'work'),
			('${DELL}', '${dellAddr}', 'work'),
			('${SAM}', '${samAddr}', 'work');
		insert into deal (id, name, owner_user_id) values
			('${DEAL_A}', 'Example Plaza', '${JOE}'),
			('${DEAL_B}', 'Example Commons', '${JOE}');
		commit;`);
});
afterEach(() =>
	db.query(
		"begin; select set_config('engine.job', 'old_system', true); delete from doc_judgment_job; delete from job_run; commit;",
	),
);
after(cleanup);

async function asJob(
	job: string,
	user: string,
	statements: [string, unknown[]][],
) {
	await db.query("begin");
	try {
		await db.query(
			"select set_config('engine.job', $1, true), set_config('engine.user_id', $2, true)",
			[job, user],
		);
		for (const [statement, values] of statements)
			await db.query(statement, values);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

async function seedEmail(
	n: number,
	{
		subject = "Example subject",
		body = "Please review the lease terms by Friday.",
		sender = samAddr,
		recipients = [{ address: joeAddr, kind: "to" as const }],
		messageId = `msg-${n}`,
	} = {},
) {
	const activity = id(n);
	await asJob("old_system", "", [
		[
			"insert into activity (id, kind, happened_at) values ($1, 'email', '2026-11-02T15:00:00Z')",
			[activity],
		],
		[
			"insert into activity_about (activity_id, party_id) values ($1, $2)",
			[activity, SAM],
		],
		[
			"insert into email (activity_id, message_id, sender, subject, body) values ($1, $2, $3, $4, $5)",
			[activity, messageId, sender, subject, body],
		],
		[
			"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
			[activity, JOE],
		],
		...recipients.map((recipient, position): [string, unknown[]] => [
			"insert into email_recipient (activity_id, position, address, kind) values ($1, $2, $3, $4)",
			[activity, position, recipient.address, recipient.kind],
		]),
	]);
	return activity;
}

async function queueFilingJob(
	activity: string,
	destinations: { deal_id?: string; vendor_id?: string }[],
) {
	const jobId = randomUUID();
	await asJob("mail_capture", JOE, [
		[
			`insert into doc_judgment_job (id, owner_user_id, kind, activity_id, idempotency_key)
			values ($1, $2, 'email_filing', $3, $4)`,
			[jobId, JOE, activity, randomUUID()],
		],
		...destinations.map((dest, position): [string, unknown[]] => [
			`insert into doc_judgment_destination (job_id, position, deal_id, vendor_id)
				values ($1, $2, $3, $4)`,
			[jobId, position + 1, dest.deal_id ?? null, dest.vendor_id ?? null],
		]),
	]);
	return jobId;
}

const directRecipients = {
	partner_cc_only: false,
	to_count: 1,
	sender_is_other_partner: false,
};

function summaryWork(overrides: Partial<JudgmentInput> = {}): JudgmentInput {
	return {
		kind: "email_summary",
		activity_id: id(900),
		subject: "Lease review",
		body: "Please send the redlines by Tuesday.",
		destinations: [],
		recipients: directRecipients,
		...overrides,
	};
}

test("splitBody separates authored paragraphs from surrounding quoted text and normalizes history whitespace", () => {
	const body =
		"  Banner notice  \n\nHi Joe, tour is Tuesday.\n\n   \nThanks, Sam\nExample Co | 555-0100\n\n> Earlier thread";
	assert.deepEqual(
		splitBody(body, ["Hi Joe, tour is Tuesday.", "Thanks, Sam"]),
		{
			authored: "Hi Joe, tour is Tuesday.\n\nThanks, Sam",
			history: "Banner notice\n\nExample Co | 555-0100\n\n> Earlier thread",
		},
	);
	assert.deepEqual(splitBody("  Quoted only  ", []), {
		authored: "",
		history: "Quoted only",
	});
	assert.deepEqual(splitBody("", []), { authored: "", history: "" });
	assert.deepEqual(splitBody("Repeat.\n---\nRepeat.", ["Repeat.", "Repeat."]), {
		authored: "Repeat.\n\nRepeat.",
		history: "---",
	});
	assert.equal(splitBody("Repeat.", ["Repeat.", "Repeat."]), undefined);
	assert.equal(splitBody("First line. Second line.", ["Missing."]), undefined);
	assert.equal(
		splitBody("First line. Second line.", ["Second line.", "First line."]),
		undefined,
	);
});

test("validateJudgment validates email_summary, email_split, and email_filing outcomes", async () => {
	await docLinkOwnerTransaction(connectionString, JOE, async (tx) => {
		const validSummary = {
			summary: "Sam asked for lease redlines by Tuesday.",
			action_title: "Send lease redlines",
			quote: "Please send the redlines by Tuesday.",
		};
		assert.deepEqual(
			await validateJudgment(tx, validSummary, summaryWork()),
			validSummary,
		);
		assert.deepEqual(
			await validateJudgment(
				tx,
				{ ...validSummary, quote: "Lease review" },
				summaryWork(),
			),
			{ ...validSummary, quote: "Lease review" },
		);
		assert.deepEqual(
			await validateJudgment(
				tx,
				validSummary,
				summaryWork({
					recipients: {
						partner_cc_only: true,
						to_count: 1,
						sender_is_other_partner: false,
					},
				}),
			),
			{ ...validSummary, action_title: null },
		);
		assert.equal(
			await validateJudgment(
				tx,
				{ ...validSummary, quote: "Not in email" },
				summaryWork(),
			),
			undefined,
		);
		assert.equal(
			await validateJudgment(
				tx,
				{ ...validSummary, summary: "a".repeat(301) },
				summaryWork(),
			),
			undefined,
		);
		assert.equal(
			await validateJudgment(
				tx,
				{ ...validSummary, action_title: "a".repeat(91) },
				summaryWork(),
			),
			undefined,
		);
		assert.equal(
			await validateJudgment(
				tx,
				{ ...validSummary, summary: "bad\0text" },
				summaryWork(),
			),
			undefined,
		);

		const splitWork: JudgmentInput = {
			kind: "email_split",
			activity_id: id(901),
			subject: "Tour",
			body: "Confirmed for Thursday.\n\n> Can we tour?",
			destinations: [],
			recipients: directRecipients,
		};
		assert.deepEqual(
			await validateJudgment(
				tx,
				{ authored: ["Confirmed for Thursday."] },
				splitWork,
			),
			{ authored: "Confirmed for Thursday.", history: "> Can we tour?" },
		);
		assert.equal(
			await validateJudgment(tx, { authored: ["Not in body"] }, splitWork),
			undefined,
		);
		assert.equal(
			await validateJudgment(tx, { authored: ["   "] }, splitWork),
			undefined,
		);

		const filingWork: JudgmentInput = {
			kind: "email_filing",
			activity_id: id(902),
			subject: "Plaza inspection",
			body: "Vendor confirmed Tuesday inspection for Example Plaza.",
			destinations: [
				{ kind: "deal", id: DEAL_A },
				{ kind: "deal", id: DEAL_B },
				{ kind: "vendor", id: VENDOR_A },
			],
			recipients: directRecipients,
		};
		const validFiling = {
			facts: [
				{
					destination: { kind: "deal", id: DEAL_A },
					text: "Tuesday inspection confirmed",
					quote: "Vendor confirmed Tuesday inspection",
				},
				{
					destination: { kind: "vendor", id: VENDOR_A },
					text: "Inspection scheduled",
					quote: "Plaza inspection",
				},
			],
		};
		assert.deepEqual(
			await validateJudgment(tx, validFiling, filingWork),
			validFiling,
		);
		assert.deepEqual(await validateJudgment(tx, { facts: [] }, filingWork), {
			facts: [],
		});
		assert.equal(
			await validateJudgment(
				tx,
				{
					facts: [
						{
							destination: { kind: "deal", id: DEAL_A },
							text: "Deal A note",
							quote: "Example Plaza",
						},
						{
							destination: { kind: "deal", id: DEAL_B },
							text: "Deal B note",
							quote: "Example Plaza",
						},
					],
				},
				filingWork,
			),
			undefined,
		);
		assert.equal(
			await validateJudgment(
				tx,
				{
					facts: [
						{
							destination: { kind: "vendor", id: VENDOR_B },
							text: "Unlisted vendor",
							quote: "Example Plaza",
						},
					],
				},
				filingWork,
			),
			undefined,
		);
		assert.equal(
			await validateJudgment(
				tx,
				{
					facts: [
						{
							destination: { kind: "deal", id: DEAL_A },
							text: "Bad quote",
							quote: "Not present",
						},
					],
				},
				filingWork,
			),
			undefined,
		);
	});
});

test("completeJudgment transitions state and clears claim columns, and finishDocJudgment rejects invalid payloads", async () => {
	const activity = await seedEmail(100);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [activity]],
	]);
	const work = await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(work?.kind === "email_summary");

	const badStatus = await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		finishDocJudgment(tx, JOE, work.claim_id, { kind: "bogus" }),
	);
	assert.equal(badStatus, 400);

	const extraKeyStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			finishDocJudgment(tx, JOE, work.claim_id, {
				kind: "failed",
				extra: true,
			}),
	);
	assert.equal(extraKeyStatus, 400);

	const updated = await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		completeJudgment(tx, "answered", { summary: "Saved directly" })
			.where("claim_id", "=", work.claim_id)
			.returning([
				"state",
				"claim_id",
				"claim_until",
				"claim_source_hash",
				"result",
			])
			.executeTakeFirst(),
	);
	assert.deepEqual(updated, {
		state: "answered",
		claim_id: null,
		claim_until: null,
		claim_source_hash: null,
		result: { summary: "Saved directly" },
	});
});

test("failJudgment clears claim columns and runs fileWithoutJudgment for email_filing while resetting engine.job", async () => {
	const summaryActivity = await seedEmail(110);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [summaryActivity]],
	]);
	const summaryWorkClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(summaryWorkClaim?.kind === "email_summary");

	const failedSummary = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			failJudgment(tx, sql<boolean>`claim_id = ${summaryWorkClaim.claim_id}`),
	);
	assert.equal(failedSummary?.kind, "email_summary");
	assert.equal(failedSummary?.activity_id, summaryActivity);
	const {
		rows: [summaryRow],
	} = await db.query(
		"select state, claim_id, claim_until, claim_source_hash from doc_judgment_job where activity_id = $1",
		[summaryActivity],
	);
	assert.deepEqual(summaryRow, {
		state: "failed",
		claim_id: null,
		claim_until: null,
		claim_source_hash: null,
	});

	const filingActivity = await seedEmail(111, {
		body: "Please coordinate the vendor quote for Example Plaza.",
	});
	await queueFilingJob(filingActivity, [
		{ deal_id: DEAL_A },
		{ vendor_id: VENDOR_A },
	]);
	const filingClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(filingClaim?.kind === "email_filing");

	const jobAfterFail = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		async (tx) => {
			const failed = await failJudgment(
				tx,
				sql<boolean>`claim_id = ${filingClaim.claim_id}`,
			);
			assert.equal(failed?.kind, "email_filing");
			const {
				rows: [setting],
			} = await sql<{
				job: string;
			}>`select current_setting('engine.job', true) as job`.execute(tx);
			return setting?.job;
		},
	);
	assert.equal(jobAfterFail, "");
	const { rows: proposals } = await db.query(
		"select kind, status, filing_scope from proposal where activity_id = $1",
		[filingActivity],
	);
	assert.equal(proposals.length, 1);
	assert.equal(proposals[0]?.kind, "possible_new_deal");
	assert.equal(proposals[0]?.status, "pending");
	assert.equal(proposals[0]?.filing_scope, "both");
});

test("fileWithoutJudgment creates filing proposal for eligible deal/vendor and skips settled mail", async () => {
	const activity = await seedEmail(120, {
		body: "Checking on vendor schedule for Example Commons.",
	});
	const jobId = await queueFilingJob(activity, [{ vendor_id: VENDOR_A }]);
	await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		fileWithoutJudgment(tx, {
			id: jobId,
			activity_id: activity,
			message_id: "msg-120",
		}),
	);
	const { rows: created } = await db.query(
		"select kind, status, filing_scope from proposal where activity_id = $1",
		[activity],
	);
	assert.deepEqual(created, [
		{ kind: "possible_new_deal", status: "pending", filing_scope: "vendor" },
	]);

	const dealActivity = await seedEmail(121);
	const dealJobId = await queueFilingJob(dealActivity, [{ deal_id: DEAL_A }]);
	await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		fileWithoutJudgment(tx, {
			id: dealJobId,
			activity_id: dealActivity,
			message_id: "msg-121",
		}),
	);
	const { rows: dealProposals } = await db.query(
		"select kind, status, filing_scope from proposal where activity_id = $1",
		[dealActivity],
	);
	assert.deepEqual(dealProposals, [
		{ kind: "possible_new_deal", status: "pending", filing_scope: "deal" },
	]);

	const settledActivity = await seedEmail(122);
	await asJob("mail_capture", JOE, [
		[
			`insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('possible_new_deal', $1, 'email', '{}'::jsonb, 'mail_capture')`,
			[settledActivity],
		],
	]);
	await asJob("", JOE, [
		[
			`update proposal set status = 'dismissed', dismiss_reason = 'Not a deal'
			where activity_id = $1`,
			[settledActivity],
		],
	]);
	const settledJobId = await queueFilingJob(settledActivity, [
		{ vendor_id: VENDOR_A },
	]);
	await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		fileWithoutJudgment(tx, {
			id: settledJobId,
			activity_id: settledActivity,
			message_id: "msg-122",
		}),
	);
	const { rows: settledProposals } = await db.query(
		"select id, status from proposal where activity_id = $1",
		[settledActivity],
	);
	assert.equal(settledProposals.length, 1);
	assert.equal(settledProposals[0]?.status, "dismissed");
});

test("saveDocJudgment saves valid summary and split results, rejects invalid results, and refuses mismatched or expired claims", async () => {
	const summaryActivity = await seedEmail(130, {
		body: "Tenant approved the extension letter.",
	});
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [summaryActivity]],
	]);
	const summaryClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(summaryClaim?.kind === "email_summary");

	const wrongClaimStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			saveDocJudgment(tx, JOE, randomUUID(), {
				kind: "answered",
				result: {
					summary: "Tenant approved extension.",
					action_title: null,
					quote: "Tenant approved the extension letter.",
				},
			}),
	);
	assert.equal(wrongClaimStatus, 404);

	const invalidResultStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			saveDocJudgment(tx, JOE, summaryClaim.claim_id, {
				kind: "answered",
				result: {
					summary: "Tenant approved extension.",
					action_title: null,
					quote: "Fabricated quote",
				},
			}),
	);
	assert.equal(invalidResultStatus, 422);

	const savedSummaryStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			finishDocJudgment(tx, JOE, summaryClaim.claim_id, {
				kind: "answered",
				result: {
					summary: "Tenant approved extension.",
					action_title: "Prepare signature packet",
					quote: "Tenant approved the extension letter.",
				},
			}),
	);
	assert.equal(savedSummaryStatus, 204);
	const {
		rows: [savedSummary],
	} = await db.query(
		"select text, provenance->>'action_title' as action_title from email_summary where activity_id = $1",
		[summaryActivity],
	);
	assert.deepEqual(savedSummary, {
		text: "Tenant approved extension.",
		action_title: "Prepare signature packet",
	});

	const splitBodyText = "See you at 2pm.\n\n> Are we still on for today?";
	const splitActivity = await seedEmail(131, { body: splitBodyText });
	await asJob("mail_capture", JOE, [
		["select queue_email_split($1)", [splitActivity]],
	]);
	const splitClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_split"),
	);
	assert.ok(splitClaim?.kind === "email_split");
	const splitStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			saveDocJudgment(tx, JOE, splitClaim.claim_id, {
				kind: "answered",
				result: { authored: ["See you at 2pm."] },
			}),
	);
	assert.equal(splitStatus, 204);
	const {
		rows: [splitEmail],
	} = await db.query(
		"select authored, history from email where activity_id = $1",
		[splitActivity],
	);
	assert.deepEqual(splitEmail, {
		authored: "See you at 2pm.",
		history: "> Are we still on for today?",
	});

	const expiredActivity = await seedEmail(132);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [expiredActivity]],
	]);
	const expiredClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(expiredClaim?.kind === "email_summary");
	await asJob("old_system", "", [
		[
			"update doc_judgment_job set claim_until = clock_timestamp() - interval '5 seconds' where claim_id = $1",
			[expiredClaim.claim_id],
		],
	]);
	const expiredStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			saveDocJudgment(tx, JOE, expiredClaim.claim_id, {
				kind: "answered",
				result: {
					summary: "Late answer",
					action_title: null,
					quote: "Please review the lease terms by Friday.",
				},
			}),
	);
	assert.equal(expiredStatus, 404);
	const expiredFailStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => saveDocJudgment(tx, JOE, expiredClaim.claim_id, { kind: "failed" }),
	);
	assert.equal(expiredFailStatus, 404);
	await asJob("old_system", "", [
		["delete from doc_judgment_job where activity_id = $1", [expiredActivity]],
	]);

	await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		issueDocLink(tx, JOE),
	);
	const blockedActivity = await seedEmail(133);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [blockedActivity]],
	]);
	const blockedClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(blockedClaim?.kind === "email_summary");
	const blockedStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			saveDocJudgment(tx, JOE, blockedClaim.claim_id, { kind: "signed_out" }),
	);
	assert.equal(blockedStatus, 204);
	const {
		rows: [requeuedRow],
	} = await db.query(
		"select state, claim_id, claim_until from doc_judgment_job where activity_id = $1",
		[blockedActivity],
	);
	assert.deepEqual(requeuedRow, {
		state: "queued",
		claim_id: null,
		claim_until: null,
	});
	const {
		rows: [linkRow],
	} = await db.query(
		"select readiness_by_kind->>'mail' as mail_readiness from doc_link where owner_user_id = $1",
		[JOE],
	);
	assert.equal(linkRow?.mail_readiness, "signed_out");

	const failClaim = await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(failClaim?.kind === "email_summary");
	const failedStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => saveDocJudgment(tx, JOE, failClaim.claim_id, { kind: "failed" }),
	);
	assert.equal(failedStatus, 204);

	const mutatedActivity = await seedEmail(134, {
		body: "Original body before edit.",
	});
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [mutatedActivity]],
	]);
	const mutatedClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(
		mutatedClaim?.kind === "email_summary" &&
			mutatedClaim.activity_id === mutatedActivity,
	);
	await asJob("old_system", "", [
		[
			"update email set body = $1 where activity_id = $2",
			["Changed body after claim.", mutatedActivity],
		],
	]);
	const staleAnswerStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			saveDocJudgment(tx, JOE, mutatedClaim.claim_id, {
				kind: "answered",
				result: {
					summary: "Original summary",
					action_title: null,
					quote: "Original body before edit.",
				},
			}),
	);
	assert.equal(staleAnswerStatus, 404);
	const requeueAfterEditStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => saveDocJudgment(tx, JOE, mutatedClaim.claim_id, { kind: "queued" }),
	);
	assert.equal(requeueAfterEditStatus, 204);
});

test("saveDocJudgment returns 422 on invalid email_filing result and falls back to empty filing judgment", async () => {
	const badFilingActivity = await seedEmail(135, {
		body: "Please review vendor details for Example Plaza.",
	});
	await queueFilingJob(badFilingActivity, [{ deal_id: DEAL_A }]);
	const badFilingClaim = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) => claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(
		badFilingClaim?.kind === "email_filing" &&
			badFilingClaim.activity_id === badFilingActivity,
	);
	const badFilingStatus = await docLinkOwnerTransaction(
		connectionString,
		JOE,
		(tx) =>
			saveDocJudgment(tx, JOE, badFilingClaim.claim_id, {
				kind: "answered",
				result: {
					facts: [
						{
							destination: { kind: "deal", id: DEAL_A },
							text: "Bad quote",
							quote: "Quote not in email",
						},
					],
				},
			}),
	);
	assert.equal(badFilingStatus, 422);
	const { rows: fallbackProposals } = await db.query(
		"select kind, status, filing_scope from proposal where activity_id = $1",
		[badFilingActivity],
	);
	assert.deepEqual(fallbackProposals, [
		{ kind: "possible_new_deal", status: "pending", filing_scope: "deal" },
	]);
});

const claimMail = () =>
	docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		claimDocWork(tx, JOE, "mac_with_judgment"),
	);
async function failNextMail() {
	const work = await claimMail();
	assert.ok(work && work.kind !== "turn");
	assert.equal(
		await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
			saveDocJudgment(tx, JOE, work.claim_id, { kind: "failed" }),
		),
		204,
	);
}
const jobState = async (activity: string) =>
	(
		await db.query(
			"select state from doc_judgment_job where activity_id = $1",
			[activity],
		)
	).rows.map(({ state }) => state);
const ageFailures = (minutes: number) =>
	db.query(
		`update job_run set started_at = started_at - make_interval(mins => $1),
			finished_at = finished_at - make_interval(mins => $1)`,
		[minutes],
	);
const retry = () => retryFailedJudgments(connectionString);

test("a failed judgment returns to the queue after 15 minutes, then after an hour, and stops at three attempts", async () => {
	const activity = await seedEmail(200);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [activity]],
	]);

	await failNextMail();
	await ageFailures(14);
	await retry();
	assert.deepEqual(await jobState(activity), ["failed"]);
	await ageFailures(1);
	await retry();
	assert.deepEqual(await jobState(activity), ["queued"]);

	await failNextMail();
	await ageFailures(59);
	await retry();
	assert.deepEqual(await jobState(activity), ["failed"]);
	await ageFailures(1);
	await retry();
	assert.deepEqual(await jobState(activity), ["queued"]);

	await failNextMail();
	await ageFailures(30 * 24 * 60);
	await retry();
	assert.deepEqual(await jobState(activity), ["failed"]);
});

test("a retried judgment can still be answered", async () => {
	const activity = await seedEmail(201);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [activity]],
	]);
	await failNextMail();
	await ageFailures(15);
	await retry();
	const work = await claimMail();
	assert.ok(work?.kind === "email_summary");
	assert.equal(
		await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
			saveDocJudgment(tx, JOE, work.claim_id, {
				kind: "answered",
				result: {
					summary: "Lease terms need review",
					action_title: null,
					quote: "Please review the lease terms by Friday.",
				},
			}),
		),
		204,
	);
	await ageFailures(24 * 60);
	await retry();
	assert.deepEqual(await jobState(activity), ["answered"]);
});

test("a judgment that could never run and a filing already handed to the partner are not retried", async () => {
	const nobodyNamed = await seedEmail(202);
	await asJob("mail_capture", JOE, [
		["select queue_introduction($1)", [nobodyNamed]],
	]);
	assert.equal(
		await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
			claimDocWork(tx, JOE, "mac_with_introduction"),
		),
		null,
	);
	const handedOver = await seedEmail(203);
	await queueFilingJob(handedOver, [{ deal_id: DEAL_A }]);
	await failNextMail();
	await ageFailures(24 * 60);
	await retry();
	assert.deepEqual(await jobState(nobodyNamed), ["failed"]);
	assert.deepEqual(await jobState(handedOver), ["failed"]);
});

test("a retried introduction whose only person was renamed stays failed", async () => {
	const activity = await seedEmail(207, {
		body: "I'm introducing Sam Example to Example Vendor One.",
	});
	await asJob("mail_capture", JOE, [
		["select queue_introduction($1)", [activity]],
	]);
	const claimIntroduction = () =>
		docLinkOwnerTransaction(connectionString, JOE, (tx) =>
			claimDocWork(tx, JOE, "mac_with_introduction"),
		);
	const work = await claimIntroduction();
	assert.ok(work?.kind === "introduction");
	await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		saveDocJudgment(tx, JOE, work.claim_id, { kind: "failed" }),
	);
	const rename = (name: string) =>
		asJob("old_system", "", [
			["update party set name = $2 where id = $1", [SAM, name]],
		]);
	await rename("Renamed Example");
	try {
		await ageFailures(15);
		await retry();
		assert.deepEqual(await jobState(activity), ["queued"]);
		assert.equal(await claimIntroduction(), null);
		for (const minutes of [0, 60, 24 * 60]) {
			await ageFailures(minutes);
			await retry();
			assert.deepEqual(await jobState(activity), ["failed"]);
		}
	} finally {
		await rename("Sam Example");
	}
});

test("a requeued judgment wakes the partner's Mac", async () => {
	const activity = await seedEmail(204);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [activity]],
	]);
	await failNextMail();
	await ageFailures(15);
	const requests: unknown[] = [];
	const channel: LiveChannelBinding = {
		getByName: () => ({
			fetch: async (request) => {
				requests.push(await request.json());
				return Response.json({});
			},
		}),
	};
	await retryFailedJudgments(connectionString, channel);
	const {
		rows: [job],
	} = await db.query("select id from doc_judgment_job where activity_id = $1", [
		activity,
	]);
	assert.match(
		JSON.stringify(requests),
		new RegExp(`"user_mac","userId":"${JOE}"`),
	);
	assert.match(JSON.stringify(requests), new RegExp(job.id));
});

test("a poll that fails an expired judgment still claims the next one", async () => {
	const [expired, next] = [await seedEmail(205), await seedEmail(206)];
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [expired]],
	]);
	assert.ok(await claimMail());
	await db.query(
		"update doc_judgment_job set claim_id = uuidv7(interval '-181 seconds') where activity_id = $1",
		[expired],
	);
	await db.query(
		"update doc_judgment_job set claim_until = uuid_extract_timestamp(claim_id) + interval '180 seconds' where activity_id = $1",
		[expired],
	);
	await asJob("mail_capture", JOE, [
		["select queue_email_summary($1)", [next]],
	]);
	const work = await claimMail();
	assert.ok(work?.kind === "email_summary");
	assert.equal(work.activity_id, next);
	assert.deepEqual(await jobState(expired), ["failed"]);
});
