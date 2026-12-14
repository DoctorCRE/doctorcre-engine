import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { enrollCampaign } from "./lead-management/campaigns.ts";
import { LeadManagementError } from "./lead-management/ingest.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import {
	askDoc,
	complete,
	connectionString,
	db,
	docClientRequest,
	exampleLead,
	issue,
	other,
	owner,
	poll,
} from "./test-doc.ts";

const sequence = randomUUID();
const source = { label: "Example County permits", href: "" };

const childView = z.object({
	id: z.uuid(),
	state: z.string(),
	result: z.object({ text: z.string() }).nullable(),
});
const fact = z.object({
	kind: z.string(),
	text: z.string(),
	source: z.object({ label: z.string(), href: z.string() }),
});
const childClaim = z.object({
	claim_id: z.uuid(),
	job: z.object({ id: z.uuid(), lead_id: z.uuid() }),
	outreach_research: z.object({
		identity: z.enum(["npi", "missing"]),
		contact: z.enum(["on_file", "missing"]),
		facts: z.array(fact),
		reason: fact.nullable(),
	}),
});

async function request(
	path: string,
	status: number,
	body?: object,
	user = "joe",
) {
	const response = await docClientRequest(user)(path, body);
	const raw = await response.text();
	assert.equal(response.status, status, raw);
	return JSON.parse(raw) as unknown;
}

async function claimChild(credential: string) {
	const response = await poll(credential, "ready", "lead_children");
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	return { body, claim: childClaim.parse(body) };
}

async function finish(credential: string, claim_id: string, outcome: object) {
	const response = await complete(credential, {
		claim_id,
		kind: "lead_child",
		outcome,
	});
	assert.equal(response.status, 204);
}

async function researchedLead(name: string, npi: string, email?: string) {
	const lead = (await exampleLead(name)).ref.id;
	await db.query(
		`begin; set local engine.job = 'lead_radar';
		insert into lead_radar_source (id, name, adapter, cadence)
		values ('example-permits', 'Example County permits', 'manual', 'manual') on conflict do nothing;
		update party set npi = '${npi}', city = 'Example City' where id = '${lead}';
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		with c as (
			insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id)
			values ('example', '${lead}', '{}', '${name}', 'Example', 'promoted', '${lead}') returning id
		)
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
		select id, 'example-permits', kind, day::date, summary, url from c, (values
			('permit', '2026-10-01', 'Example older permit', 'https://permits.example.test/older'),
			('permit_issued', '2026-11-01', 'Example suite permit issued', 'https://permits.example.test/suite'),
			('note', '2026-12-01', 'Example unsourced note', null)
		) s(kind, day, summary, url);
		commit;`,
	);
	if (email)
		await db.query(
			`begin; set local engine.job = 'lead_radar';
			insert into candidate_email_check (email, status, provider, checked_at)
			values ('${email}', 'verified', 'example', now());
			set local engine.job = 'old_system';
			insert into party_email (party_id, address, label, is_primary) values ('${lead}', '${email}', 'work', true);
			commit;`,
		);
	return lead;
}

async function queue(leads: string[], user = "joe") {
	const parent = await askDoc(user);
	const path = `/conversations/${parent.conversation_id}/turns/${parent.turn.id}/child-jobs`;
	const jobs = leads.map((lead_id) => ({
		idempotency_key: randomUUID(),
		lead_id,
		prompt: "Research an opening and one question",
	}));
	return { path, jobs };
}

function preview(user: "joe" | "dell", child_job_ids: string[]) {
	return nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user });
		return enrollCampaign(tx, user === "joe" ? owner : other, {
			sequence_id: sequence,
			child_job_ids,
		});
	});
}

test("researched outreach children run independently, hold their prospect and preview only reviewed leads", async () => {
	await db.query(`begin; set local engine.job = 'lead_radar';
		insert into lead_sequence (id, slug, name, play_category) values ('${sequence}', 'example-researched', 'Example Sequence', 'associate');
		insert into lead_sequence_step (sequence_id, step_order, delay_days, subject_template, body_template, offer_label)
		values ('${sequence}', 1, 0, 'Example subject', 'Hi {{first_name}}. Example note.', 'Example offer');
		commit;`);
	const unidentified = (await exampleLead("Example Unnamed Practice")).ref.id;
	const researched = await researchedLead(
		"Example Suite Dental",
		"1234567893",
		"suite@example.test",
	);
	const noEmail = await researchedLead("Example Quiet Dental", "1234567885");
	const { path, jobs } = await queue([unidentified, researched, noEmail]);
	const queued = z
		.object({ child_jobs: z.array(childView) })
		.parse(await request(path, 202, { jobs })).child_jobs;
	const credential = await issue(owner);
	assert.equal((await poll(credential, "ready", "lead_children")).status, 200);

	const waiting = await claimChild(credential);
	assert.equal(waiting.claim.job.lead_id, unidentified);
	assert.equal(waiting.claim.outreach_research.identity, "missing");
	assert.equal(waiting.claim.outreach_research.reason, null);
	await finish(credential, waiting.claim.claim_id, {
		kind: "needs_answer",
		text: "Which practice is Example Unnamed Practice?",
	});

	const next = await claimChild(credential);
	assert.equal(next.claim.job.lead_id, researched);
	assert.deepEqual(next.claim.outreach_research.reason, {
		kind: "signal",
		text: "Example suite permit issued (2026-11-01)",
		source: { ...source, href: "https://permits.example.test/suite" },
	});
	assert.deepEqual(
		next.claim.outreach_research.facts.map(({ kind }) => kind),
		["practice", "registry", "signal", "signal"],
	);
	assert.equal(next.claim.outreach_research.identity, "npi");
	assert.equal(next.claim.outreach_research.contact, "on_file");
	assert.doesNotMatch(
		JSON.stringify(next.claim.outreach_research),
		/suite@example\.test|unsourced/,
	);
	await finish(credential, next.claim.claim_id, {
		kind: "ready",
		text: "Opening, question and source",
	});
	const quiet = await claimChild(credential);
	assert.equal(quiet.claim.outreach_research.contact, "missing");
	await finish(credential, quiet.claim.claim_id, {
		kind: "ready",
		text: "Opening, question and source",
	});

	const [first, second, third] = queued.map(({ id }) => id);
	assert.ok(first && second && third);
	const cancelled = childView.parse(
		await request(`/child-jobs/${first}/cancel`, 200, {}),
	);
	assert.equal(cancelled.state, "cancelled");
	assert.partialDeepStrictEqual(
		childView.parse(await request(`/child-jobs/${second}`, 200)),
		{ state: "ready", result: { text: "Opening, question and source" } },
	);

	for (const [user, ids] of [
		["joe", [first, second]],
		["dell", [second]],
	] as const)
		await assert.rejects(
			preview(user, [...ids]),
			(error) =>
				error instanceof LeadManagementError && error.code === "not_reviewed",
		);
	const reviewed = await preview("joe", [second, third]);
	assert.deepEqual(
		reviewed.previews.map(({ recipient_email }) => recipient_email),
		["suite@example.test"],
	);
	assert.ok("missing_contact" in reviewed);
	assert.deepEqual(reviewed.missing_contact, [{ candidate_id: noEmail }]);
	assert.deepEqual(reviewed.excluded, []);

	const dell = await queue([researched], "dell");
	assert.partialDeepStrictEqual(
		await request(dell.path, 409, { jobs: dell.jobs }, "dell"),
		{ reason: "held_by_partner", lead_ids: [researched] },
	);
	await db.query(`begin; set local session_replication_role = replica;
		update lead_sequence_enrollment set changed_at = now() - interval '25 hours' where party_id = '${researched}';
		commit;`);
	const queuedByDell = await request(
		dell.path,
		202,
		{ jobs: dell.jobs },
		"dell",
	);
	await db.query(`begin; set local session_replication_role = replica;
		update lead_sequence_enrollment set changed_at = now() where party_id = '${researched}';
		commit;`);
	assert.deepEqual(
		await request(dell.path, 202, { jobs: dell.jobs }, "dell"),
		queuedByDell,
	);
	const free = await queue([noEmail], "dell");
	await request(free.path, 202, { jobs: free.jobs }, "dell");
});
