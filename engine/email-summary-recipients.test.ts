import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { judgmentTask } from "./doc-judgment-prompt.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocWork, finishDocJudgment } from "./doc-queue.ts";
import { copyTest } from "./test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [JOE, DELL, SAM] = [id(1), id(2), id(3)];
const [joe, dell, sam, pat] = [
	"joe@example.test",
	"dell@example.test",
	"sam@example.test",
	"pat@example.test",
];
const body = "Please send the signed lease by Friday.";

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Joe Example'), ('${DELL}', 'person', 'Dell Example'), ('${SAM}', 'person', 'Sam Example');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into party_email (party_id, address, label) values
			('${JOE}', '${joe}', 'work'), ('${DELL}', '${dell}', 'work'), ('${SAM}', '${sam}', 'work');
		commit;`);
});
after(cleanup);

for (const kind of ["email_summary", "email_filing"] as const) {
	test(`${kind} asks for terse facts and verbatim quotes`, () => {
		const claim = {
			claim_id: id(5),
			claim_until: "2026-11-02T15:05:00Z",
			activity_id: id(6),
			subject: "Signed lease",
			body,
		};
		const { prompt } = judgmentTask(
			kind === "email_filing"
				? { ...claim, kind, destinations: [{ kind: "deal", id: id(4) }] }
				: { ...claim, kind },
		);
		assert.match(
			prompt,
			kind === "email_filing"
				? /Use the fewest possible words in each filed fact's text/
				: /Use the fewest possible words in summary and action_title/,
		);
		assert.match(prompt, /Drop implied filler grammar/);
		assert.match(prompt, /Keep every concrete fact/);
		assert.match(prompt, /amounts, dates, properties, blockers/);
		assert.match(prompt, /Copy each quote exactly from its subject or body/);
	});
}

async function asJob(job: string, user: string, statements: string[]) {
	await db.query("begin");
	try {
		await db.query(
			"select set_config('engine.job', $1, true), set_config('engine.user_id', $2, true)",
			[job, user],
		);
		for (const statement of statements) await db.query(statement);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

async function summarize(
	n: number,
	sender: string,
	recipients: { to: readonly string[]; cc?: readonly string[] },
) {
	const activity = id(n);
	const rows = [
		...recipients.to.map((address) => ["to", address]),
		...(recipients.cc ?? []).map((address) => ["cc", address]),
	].map(
		([kind, address], position) =>
			`('${activity}', ${position}, '${address}', '${kind}')`,
	);
	await asJob("old_system", "", [
		`insert into activity (id, kind, happened_at) values ('${activity}', 'email', '2026-11-02T15:00:00Z')`,
		`insert into activity_about (activity_id, party_id) values ('${activity}', '${SAM}')`,
		`insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity}', 'summary-${n}', '${sender}', 'Lease', '${body}')`,
		`insert into email_recipient (activity_id, position, address, kind) values ${rows.join(", ")}`,
		`insert into email_mailbox (activity_id, user_id) values ('${activity}', '${JOE}')`,
	]);
	await asJob("mail_capture", JOE, [
		`select queue_email_summary('${activity}')`,
	]);
	const work = await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		claimDocWork(tx, JOE, "mac_with_judgment"),
	);
	assert.ok(work?.kind === "email_summary" && work.activity_id === activity);
	const status = await docLinkOwnerTransaction(connectionString, JOE, (tx) =>
		finishDocJudgment(tx, JOE, work.claim_id, {
			kind: "answered",
			result: {
				summary: "Sam asked for the signed lease.",
				action_title: "Send the signed lease",
				quote: body,
			},
		}),
	);
	assert.equal(status, 204);
	const {
		rows: [saved],
	} = await db.query(
		"select provenance->>'action_title' as action_title from email_summary where activity_id = $1",
		[activity],
	);
	return {
		recipients: JSON.parse(judgmentTask(work).input).recipients,
		action_title: saved?.action_title ?? null,
	};
}

for (const [scenario, n, sender, recipients] of [
	["addressed directly", 10, sam, { to: [joe], cc: [dell] }],
	["both addressed and copied", 14, sam, { to: [joe], cc: [joe] }],
	["who sent the email", 15, joe, { to: [sam], cc: [dell] }],
] as const) {
	test(`a partner ${scenario} keeps the email's action`, async () => {
		assert.deepEqual(await summarize(n, sender, recipients), {
			recipients: {
				partner_cc_only: false,
				to_count: 1,
				sender_is_other_partner: false,
			},
			action_title: "Send the signed lease",
		});
	});
}

for (const [scenario, n, sender, recipients, to_count, otherPartner] of [
	["a group email", 11, sam, { to: [pat, dell], cc: [joe] }, 2, false],
	["a partner-led broadcast", 12, dell, { to: [sam], cc: [joe] }, 1, true],
	[
		"an email to one outside person",
		13,
		sam,
		{ to: [pat], cc: [joe] },
		1,
		false,
	],
] as const) {
	test(`a partner only copied on ${scenario} gets no action`, async () => {
		assert.deepEqual(await summarize(n, sender, recipients), {
			recipients: {
				partner_cc_only: true,
				to_count,
				sender_is_other_partner: otherPartner,
			},
			action_title: null,
		});
	});
}
