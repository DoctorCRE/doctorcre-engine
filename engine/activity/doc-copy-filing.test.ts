import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import pg from "pg";
import { z } from "zod";
import { jobStamp, type NextSaveEnv } from "../next-door.ts";
import { proposalJobs } from "../proposals.ts";
import {
	claim,
	client,
	complete,
	connectionString,
	db,
	docEmailCard,
	docEmailJob,
	issue,
	mac,
	owner,
	sharedDeal,
} from "../test-doc.ts";

const proposals = new Hono<NextSaveEnv>()
	.use("*", jobStamp)
	.route("/", proposalJobs);

// A Doc requirement email for the deal, approved, claimed and dispatched, with its Sent copy captured before
// the mailbox job binds the release.
async function capturedDocCopy() {
	const send = client();
	const deal = await sharedDeal();
	const source = `deal:${deal.ref.id}`;
	await send(
		`/skill-sessions/deal/${deal.ref.id}/requirement_email` as const,
		200,
		{ idempotency_key: randomUUID() },
	);
	const credential = await issue(owner);
	const { claim_id, turn } = await claim(credential);
	const read = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "read", arguments: { source } },
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(read.status, 200);
	const values = {
		recipients: ["clinic@example.test"],
		subject: `Requirements ${deal.ref.id}`,
		body: "Made-up requirement details.",
	};
	const answered = await complete(credential, {
		claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Review this draft.",
			sources: [source],
			proposal: { kind: "new_email", source, ...values },
		},
	});
	assert.equal(answered.status, 204, await answered.text());
	const path = `/email-drafts/${turn.id}` as const;
	const { version } = docEmailCard.parse(await send(path, 200));
	const approved = docEmailCard.parse(
		await send(`${path}/approval`, 200, {
			idempotency_key: randomUUID(),
			version,
			...values,
		}),
	);
	const copy = approved.copies[0];
	assert.ok(copy);
	const release = `/reply-drafts/${copy.draft_id}`;
	const lease = await docEmailJob(`${release}/claim`, 200, {
		version: copy.version,
	});
	const attempt_id = randomUUID();
	await docEmailJob(`${release}/dispatch`, 200, {
		version: copy.version,
		attempt_id,
		claim_token: lease.claim_token,
		manifest_sha256: lease.manifest_sha256,
	});
	const binding_id = randomUUID();
	const message_id = `<${randomUUID()}@example.test>`;
	const captured = await docEmailJob("/activities", 201, {
		kind: "email",
		happened_at: "2026-01-01T12:00:00Z",
		about: [],
		email: {
			message_id,
			sender: "sender@example.test",
			subject: values.subject,
			body: values.body,
			recipients: [{ kind: "to", address: values.recipients[0] }],
			sent_capture: {
				sent_item_id: randomUUID(),
				binding_id,
				sent_at: "2026-01-01T12:00:00Z",
			},
		},
	});
	return {
		deal: deal.ref.id,
		email: z.uuid().parse(captured.activity_id),
		message_id,
		bind: () =>
			docEmailJob(`${release}/binding`, 200, {
				version: copy.version,
				attempt_id,
				binding_id,
			}),
	};
}

async function propose(activity_id: string, deal_id: string) {
	const response = await proposals.request(
		"/proposals",
		{
			method: "POST",
			headers: { "Engine-Job": "mail_capture", "Engine-For-User": "joe" },
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				kind: "file_to_deal",
				activity_id,
				deal_id,
				evidence: "Made-up requirement details.",
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	const body: unknown = await response.json();
	assert.equal(response.status, 201, JSON.stringify(body));
	return z.object({ proposal_id: z.uuid(), status: z.string() }).parse(body);
}

async function filing(activity_id: string) {
	const { rows } = await db.query(
		`select p.status, p.decided_by_user_id, p.superseded_reason,
			exists (select from activity_about a where a.activity_id = p.activity_id and a.deal_id = p.deal_id) as filed
		from proposal p where p.activity_id = $1 and p.kind = 'file_to_deal'`,
		[activity_id],
	);
	return rows;
}

const settled = {
	status: "superseded",
	decided_by_user_id: null,
	superseded_reason: "Filed to deal",
	filed: true,
};

test("binding Doc's captured Sent copy to its deal settles the request to file it there", async () => {
	const copy = await capturedDocCopy();
	assert.equal((await propose(copy.email, copy.deal)).status, "pending");
	await copy.bind();
	assert.deepEqual(await filing(copy.email), [settled]);
});

// Holds the email lock so both writers queue for it in the order they start.
async function race(message_id: string, writers: (() => Promise<unknown>)[]) {
	const holder = new pg.Client({
		connectionString,
		options: "-c search_path=next",
	});
	await holder.connect();
	await holder.query("begin");
	await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
		`email ${message_id}`,
	]);
	const pid = (
		await holder.query<{ pid: number }>("select pg_backend_pid() as pid")
	).rows[0]?.pid;
	const answers: Promise<unknown>[] = [];
	try {
		for (const write of writers) {
			answers.push(write());
			for (let tries = 0; ; tries++) {
				const blocked: pg.QueryResult<{ waiting: number }> = await db.query(
					`select count(distinct pid)::int as waiting from pg_locks
					where not granted and $1 = any(pg_blocking_pids(pid))`,
					[pid],
				);
				if (blocked.rows[0]?.waiting === answers.length) break;
				assert.ok(tries < 10_000, `${answers.length} writers wait`);
			}
		}
	} finally {
		await holder.query("commit");
		await holder.end();
	}
	return Promise.all(answers);
}

for (const first of ["binding", "request"]) {
	test(`a Doc copy binding queued ${first === "binding" ? "ahead of" : "behind"} a filing request settles it once`, async () => {
		const copy = await capturedDocCopy();
		const binding = () => copy.bind();
		const requesting = () => propose(copy.email, copy.deal);
		await race(
			copy.message_id,
			first === "binding" ? [binding, requesting] : [requesting, binding],
		);
		assert.deepEqual(await filing(copy.email), [settled]);
	});
}
