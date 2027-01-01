import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import { disabledWebsiteHash } from "./client-portal/websites.ts";
import { dataInvariantsJobs } from "./data-invariants.ts";
import { type JobAccessEnv, jobStamp } from "./next-door.ts";
import { doorTest } from "./test-door.ts";
import { quietDeal, quietEmail } from "./test-follow-up.ts";

const path = "/jobs/data-invariants";
const caller = { job: "job_health" };
const clean = {
	unfiled_thread_emails: 0,
	dropped_thread_replies: 0,
	duplicate_pending_next_steps: 0,
	stale_doc_links_with_aged_queue: 0,
	aged_judgment_queues_over_2h: 0,
	aged_work_queues_over_24h: 0,
	unpresented_published_websites: 0,
	misclassified_contract_pdfs: 0,
};

async function fixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, request } = door;
	const owner = randomUUID(),
		other = randomUUID();
	const seed = (body: string) =>
		db.query(`select set_config('engine.job','old_system',true); ${body}`);
	await seed(`insert into party(id,kind,name) values ('${owner}','person','Example One'),('${other}','person','Example Two');
		insert into app_user(id,slug,is_account_partner) values ('${owner}','one',true),('${other}','two',true)`);
	const deal = await quietDeal(db, owner);
	const filed = await quietEmail(db, deal, owner, "thread", {
		subject: "FW: Site plans",
		to: ["new@example.test"],
	});
	const check = async (counts: Partial<typeof clean> = {}, bindings = {}) => {
		const response = await request(caller, path, {}, bindings);
		assert.equal(response.status, 200);
		const report = await response.json();
		const { observed_at } = z
			.object({ observed_at: z.iso.datetime() })
			.parse(report);
		assert.deepEqual(report, {
			schema_version: "data-invariants.v1",
			observed_at,
			invariants: { ...clean, ...counts },
		});
	};
	return { request, seed, check, owner, other, deal, filed };
}

test("only an authenticated job health GET can read the counts", async (t) => {
	const { request } = await fixture(t);
	assert.equal(
		(
			await request(caller, path, {
				headers: { "Cf-Access-Jwt-Assertion": "" },
			})
		).status,
		401,
	);
	for (const job of ["", "mail_capture"]) {
		const response = await request({ job }, path, {});
		assert.equal(response.status, 403);
		assert.partialDeepStrictEqual(await response.json(), {
			error: "unknown_job",
		});
	}
	assert.equal((await request(caller, path, { method: "POST" })).status, 404);
});

test("the job refuses a missing database connection", async () => {
	const app = new Hono<JobAccessEnv>()
		.use(jobStamp)
		.route("/jobs", dataInvariantsJobs);
	const response = await app.request(
		path,
		{ headers: { "Engine-Job": "job_health" } },
		{},
	);
	assert.equal(response.status, 503);
	assert.partialDeepStrictEqual(await response.json(), {
		error: "database_unavailable",
	});
});

test("only unfiled human mail past intake on a live deal thread counts", async (t) => {
	const { seed, check, owner, deal } = await fixture(t);
	const missing = randomUUID();
	await seed(`with messages(id, age, sender, subject, thread) as (values
		('${missing}'::uuid,interval '2 hours','peer@example.test','Plans','thread'),
		(gen_random_uuid(),interval '10 minutes','peer@example.test','Plans','thread'),
		(gen_random_uuid(),interval '15 days','peer@example.test','Plans','thread'),
		(gen_random_uuid(),interval '2 days','peer@example.test','Automatic reply','thread'),
		(gen_random_uuid(),interval '2 days','newsletter@example.test','Plans','thread'),
		(gen_random_uuid(),interval '2 days','peer@example.test','Plans','elsewhere')
	), added as (insert into activity(id,kind,happened_at) select id,'email',now()-age from messages returning id),
	mail as (insert into email(activity_id,message_id,sender,subject,body,conversation_id)
		select id,id::text,sender,subject,'Example',thread from messages join added using(id) returning activity_id)
	insert into activity_about(activity_id,party_id) select activity_id,'${owner}' from mail`);
	await check({ unfiled_thread_emails: 1 });
	await seed(`set local engine.user_id='${owner}';
		update deal set parking_reason='client_paused' where id='${deal}'`);
	await check();
	await seed(`set local engine.user_id='${owner}';
		update deal set parking_reason=null where id='${deal}'`);
	await seed(`insert into proposal(kind,activity_id,activity_kind,evidence,proposed_by_job,deal_id)
		values ('file_to_deal','${missing}','email','Example evidence','old_system','${deal}')`);
	await check();
});

test("a reply to a partner's stored thread counts before the thread has a deal", async (t) => {
	const { seed, check, owner } = await fixture(t);
	const sent = randomUUID();
	await seed(`insert into party_email(party_id,address,label) values ('${owner}','one@example.test','work');
		insert into activity(id,kind,happened_at) values ('${sent}','email',now()-interval '20 days');
		insert into activity_about(activity_id,party_id) values ('${sent}','${owner}');
		insert into email(activity_id,message_id,sender,subject,body,conversation_id)
			values ('${sent}','sent','one@example.test','FW: Tour','Example','partner-thread');
		insert into email_mailbox(activity_id,user_id) values ('${sent}','${owner}');
		insert into email_recipient(activity_id,position,address,kind) values ('${sent}',0,'guest@example.test','to');
		insert into first_time_sender_email(mailbox_user_id,message_id,sender,subject,preview,received_at) values
			('${owner}','reply','guest@example.test',' Re: Fwd: TOUR ','Example',now()),
			('${owner}','old','guest@example.test','Tour','Example',now()-interval '15 days')`);
	await check({ dropped_thread_replies: 1 });
	await seed(
		`update email set conversation_id=null where activity_id='${sent}'`,
	);
	await check();
	await seed(`update email set conversation_id='partner-thread', subject='FW:' where activity_id='${sent}';
		update first_time_sender_email set subject='Re:' where message_id='reply'`);
	await check();
});

test("a deal subject or participant alone does not make cold mail a dropped reply", async (t) => {
	const { seed, check, owner, deal } = await fixture(t);
	await seed(`insert into first_time_sender_email(mailbox_user_id,message_id,sender,subject,preview,received_at) values
		('${owner}','cold','stranger@example.test','Re: Site plans','Example',now()),
		('${owner}','participant','${deal}@example.test','Other','Example',now())`);
	await check();
});

test("new replies from earlier recipients count once across mailboxes", async (t) => {
	const { seed, check, owner, other, filed } = await fixture(t);
	await seed(`insert into first_time_sender_email(mailbox_user_id,message_id,sender,subject,preview,received_at,state) values
		('${owner}','subject','new@example.test',' Re: fwd: SITE PLANS ','Example',now(),'new'),
		('${other}','subject','new@example.test','Re: Fwd: Site plans','Example',now(),'new'),
		('${other}','before','new@example.test','Site plans','Example',now()-interval '13 days','new'),
		('${other}','${filed}@example.test','new@example.test','Site plans','Example',now(),'new'),
		('${owner}','ignored','new@example.test','Site plans','Example',now(),'not_ours'),
		('${owner}','unrelated','new@example.test','Other','Example',now(),'new')`);
	await check({ dropped_thread_replies: 1 });
	await seed(
		`update first_time_sender_email set state='kept' where mailbox_user_id='${other}'`,
	);
	await check({ dropped_thread_replies: 1 });
	await seed(
		`update first_time_sender_email set state='kept' where state='new'`,
	);
	await check();
});

test("three pending steps on the same activity for one owner make one duplicate group", async (t) => {
	const { seed, check, owner, other, deal } = await fixture(t);
	const meeting = randomUUID();
	await seed(`insert into activity(id,kind,happened_at) values ('${meeting}','meeting',now());
		insert into activity_about(activity_id,deal_id) values ('${meeting}','${deal}')`);
	const add = (user: string, what: string) =>
		seed(`insert into proposal(kind,activity_id,activity_kind,deal_id,owner_party_id,what,evidence,proposed_by_job)
		values ('next_step','${meeting}','meeting','${deal}','${user}','${what}','Example','old_system')`);
	await add(owner, "Send plans");
	await add(other, "Review plans");
	await check();
	await add(owner, "Send plans again");
	await add(owner, "Share plans");
	await check({ duplicate_pending_next_steps: 1 });
});

test("stale links and aged queues count partners, including expired claims", async (t) => {
	const { seed, check, owner, other, filed } = await fixture(t);
	await seed(`insert into doc_link(owner_user_id,credential_hash,last_seen_at) values
		('${owner}',repeat('a',64),now()-interval '1 minute'),('${other}',repeat('b',64),now());
		insert into doc_judgment_job(owner_user_id,activity_id,idempotency_key,kind,created_at)
			values ('${owner}','${filed}',gen_random_uuid(),'email_summary',now()-interval '119 minutes');
		insert into doc_event(occurrence_key,kind,owner_user_id,record_kind,record_id,source_version)
			select id::text,'weekly_practice_list',id,'practice',id,'1' from app_user;
		insert into doc_work(event_id,owner_user_id,run_ceiling_seconds,spend_ceiling_cents,created_at)
			select id,owner_user_id,60,0,now()-interval '23 hours' from doc_event`);
	await check();
	await seed(`update doc_judgment_job set created_at=now()-interval '3 hours',
			state='working',claim_id=gen_random_uuid(),claim_until=now()-interval '1 minute',claim_source_hash='abc'`);
	await check({
		aged_judgment_queues_over_2h: 1,
		stale_doc_links_with_aged_queue: 1,
	});
	await seed(
		`update doc_work set created_at=now()-interval '25 hours' where owner_user_id='${other}'`,
	);
	await check({
		aged_judgment_queues_over_2h: 1,
		aged_work_queues_over_24h: 1,
		stale_doc_links_with_aged_queue: 1,
	});
	await seed(`update doc_judgment_job set claim_until=now()+interval '1 hour';
		update doc_work set created_at=now()-interval '25 hours'`);
	await check({
		aged_work_queues_over_24h: 2,
		stale_doc_links_with_aged_queue: 1,
	});
});

test("a published release needs a presentation or a live website bundle", async (t) => {
	const { seed, check, owner, deal } = await fixture(t);
	const release = randomUUID();
	await seed(`insert into deal_client_website(slug,deal_id,client_party_id,password_hash)
		values ('example','${deal}','${owner}','${disabledWebsiteHash}');
		insert into deal_client_website_revision(slug,revision) values ('example',1);
		update deal_client_website_revision set published_at=now();
		insert into portal_release(id,deal_id,kind,website_slug,website_revision,released_by)
		values ('${release}','${deal}','website_revision','example',1,'${owner}')`);
	const bundles = new Set<string>();
	const bindings = {
		DEAL_DOCUMENTS: {
			head: async (key: string) => (bundles.has(key) ? {} : null),
		},
	};
	await check({ unpresented_published_websites: 1 }, bindings);
	bundles.add(`website-bundles/${deal}/index.html`);
	await check({}, bindings);
	bundles.clear();
	await seed(`insert into deal_presentation_revision(deal_id,revision,presentation,saved_by)
		values ('${deal}',1,'{}','${owner}');
		set local role engine;
		insert into portal_presentation_release(release_id,deal_id,kind,draft_revision,projection)
		values ('${release}','${deal}','website_revision',1,'{"kind":"website"}')`);
	await check({}, bindings);
});

test("only recent contract PDFs captured from mail and filed as other count", async (t) => {
	const { seed, check, deal, owner } = await fixture(t);
	await seed(`insert into document_kind values ('other','Other'),('lease','Lease');
		insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes)
			values ('Lease.pdf','example','${deal}','other','application/pdf',repeat('a',64),1)`);
	await check();
	await seed(`set local engine.job='mail_capture'; set local engine.user_id='${owner}';
		insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes,created_at)
		select name,name,'${deal}',case when name='Filed Lease.pdf' then 'lease' else 'other' end,
			'application/pdf',repeat('b',64),1,case when name='Old LOI.pdf' then now()-interval '15 days' else now() end
		from unnest(array['LOI.pdf','Letter_of_Intent.PDF','PSA.pdf','Purchase and Sale Agreement.pdf',
			'Sublease.pdf','Lease-amendment.pdf','Signed Rep Agreement.pdf','Release.pdf','Filed Lease.pdf','Old LOI.pdf','Lease.docx']) name`);
	await check({ misclassified_contract_pdfs: 7 });
});
