import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { leadProfileSchema } from "../../shared/lead-management.ts";
import {
	type InsightSubject,
	insightSubjectKey,
	isRecordInsight,
} from "../../shared/record-insight.ts";
import type {
	RadarCategory,
	RadarStage,
} from "../../shared/territory-radar.ts";
import { recordInquiry } from "../marketing/inquiries/record.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";
import { buildLocalContextInsights } from "./radar.ts";
import { readRecordInsights } from "./read.ts";

const asOf = "2026-12-28T18:00:00Z";
const a = randomUUID();
const b = randomUUID();
const staff = randomUUID();
const lead = randomUUID();
const neighbor = randomUUID();
const post = randomUUID();
const organic = randomUUID();
const ad = randomUUID();
const audit = randomUUID();
const benchmark = randomUUID();
const contact = {
	name: "Example Practice",
	email: "lead@example.test",
	phone: "+12025550141",
};
const auditRequest = { submission_id: audit, code: "audit01", input: contact };
const siteRequest = {
	submission_id: benchmark,
	code: "sites01",
	input: { name: contact.name, email: contact.email },
};
const leadSubject = (id: string): InsightSubject => ({ kind: "lead", id });
const paths = (id: string) => [
	`leads?lead_id=${id}`,
	`leads/${id}`,
	`opportunities/profile/${id}`,
];

function record(value: unknown) {
	assert.ok(isArguments(value));
	return value;
}

async function fixture(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date"], now: new Date(asOf) });
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, readerUrl, writerUrl, request } = door;
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example Partner A'), ('${b}', 'person', 'Example Partner B'), ('${staff}', 'person', 'Example Staff');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'partner_a', true), ('${b}', 'partner_b', true), ('${staff}', 'staff', false);
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'opportunity', 'Opportunity');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${lead}', 'person', 'Example Practice', 'referral'), ('${neighbor}', 'person', 'Example Neighbor', 'referral');
		insert into party_role (party_id, role, stage, owner_user_id) values
			('${lead}', 'lead', 'opportunity', '${a}'), ('${neighbor}', 'lead', 'opportunity', '${a}');
		insert into party_email (party_id, address, label, is_primary) values
			('${lead}', 'lead@example.test', 'work', true), ('${neighbor}', 'neighbor@example.test', 'work', true);
		insert into party_phone (party_id, number, label, is_primary) values
			('${lead}', '+12025550141', 'work', true), ('${neighbor}', '+12025550142', 'work', true);
		insert into candidate_email_check(email, status, provider, checked_at) values
			('lead@example.test', 'verified', 'fixture', '2026-12-20');
		set engine.job = '';
		set engine.user_id = '${a}';
		insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id)
			select 'fixture', id::text, '{"street_address":"1 Example Plaza", "vertical":"dental"}', name, 'Matched', 'promoted', id
			from party where id in ('${lead}', '${neighbor}');
		insert into social_account (id, platform, owner_party_id, handle) values ('${a}', 'facebook', '${a}', 'example');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id) values
			('${post}', '${a}', 'facebook', 'text', '2026-12-15', 'published', '2026-12-15T15:00Z', '101'),
			('${organic}', '${a}', 'facebook', 'text', '2026-12-16', 'published', '2026-12-16T15:00Z', '102');
		insert into ad (id, created_by_user_id, post_id, name) values ('${ad}', '${a}', '${post}', 'Example audit');
		insert into tracked_link (code, post_id, destination, offer, ad_id) values
			('audit01', '${post}', 'https://go.example.test/inquire/audit01', 'lease_timeline_audit', '${ad}'),
			('sites01', '${organic}', 'https://go.example.test/inquire/sites01', 'site_benchmark', null);
		insert into measurement (post_id, platform, metric, taken_at, source, value) values
			('${post}', 'facebook', 'reactions', '2026-12-22T15:00Z', 'fixture', 12),
			('${post}', 'facebook', 'reactions', '2026-12-22T16:00Z', 'fixture', 40);
		insert into link_click (code, clicked_at, is_bot) values ('audit01', '2026-12-22T16:00Z', false);
		insert into inquiry_page_view (link_code, viewed_at) values ('audit01', '2026-12-22T16:01Z');
		alter table marketing_inquiry_response alter column recorded_at set default '2026-12-26T15:00Z';
		alter table marketing_inquiry alter column received_at set default '2026-12-23T15:00Z';`);

	async function submit(
		submission: Parameters<typeof recordInquiry>[1],
		replay = false,
	) {
		assert.equal(await recordInquiry(writerUrl, submission, null), "recorded");
		if (replay)
			assert.equal(
				await recordInquiry(writerUrl, submission, null),
				"replayed",
			);
	}
	async function requests() {
		await submit(auditRequest, true);
		await db.query(
			"alter table marketing_inquiry alter column received_at set default '2026-12-24T15:00Z'",
		);
		await submit(siteRequest);
		await db.query(
			`insert into marketing_inquiry_seen (inquiry_id,seen_by_user_id,seen_at) values ('${benchmark}','${a}','2026-12-24T16:00Z')`,
		);
	}
	async function get(path: string, user = "partner_a") {
		const response = await request({ user }, path, { method: "GET" });
		assert.equal(
			response.status,
			200,
			`${path}: ${await response.clone().text()}`,
		);
		return record(await response.json());
	}
	async function hosts(id: string, user = "partner_a") {
		const result = [];
		for (const path of paths(id)) {
			const body = await get(path, user);
			const profile = path.startsWith("opportunities/");
			const host = profile ? body : record(body.detail);
			assert.equal(profile ? record(host.practice).id : host.id, id);
			if (profile) assert.ok(!("insight" in record(host.practice)));
			result.push(host);
		}
		return result;
	}
	async function read(id: string = lead, user = "partner_a") {
		return nextPartnerRead(readerUrl, user, async (tx, viewer) => {
			assert.ok(viewer);
			const subject = leadSubject(id);
			const result = await readRecordInsights(tx, viewer, [subject], asOf);
			const insight = result.get(insightSubjectKey(subject));
			if (insight !== undefined) assert.ok(isRecordInsight(insight));
			return insight;
		});
	}
	async function effects() {
		return (
			await db.query(`select
					(select count(*) from marketing_attribution) pins,
					(select count(*) from next_step) tasks,
					(select count(*) from lead_contact_draft) drafts,
					(select count(*) from doc_judgment_job) jobs,
					(select count(*) from partner_push_event) notices,
					(select jsonb_agg(s order by inquiry_id) from marketing_inquiry_seen s) seen`)
		).rows;
	}
	async function respond(action: "claim" | "email" | "opt_out") {
		const response = await request(
			{ user: "partner_a" },
			`marketing/inquiries/${audit}/response`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					revision: action === "claim" ? 0 : 1,
					action,
				}),
			},
		);
		assert.equal(response.status, 200, await response.text());
	}
	return {
		db,
		submit,
		requests,
		get,
		hosts,
		read,
		request,
		effects,
		respond,
		readerUrl,
	};
}

test("S01 anonymous clicks, page views and whole-post measurements identify neither practice", async (t) => {
	const { db, read, effects } = await fixture(t);
	assert.deepEqual(
		(
			await db.query(
				`select value::int from post_day_7('${asOf}') where id='${post}' and metric='reactions'`,
			)
		).rows,
		[{ value: 12 }],
	);
	const before = await effects();
	assert.partialDeepStrictEqual(before, [
		{ pins: "0", tasks: "0", drafts: "0" },
	]);
	assert.equal(await read(), undefined);
	assert.equal(await read(neighbor), undefined);
	assert.deepEqual(await effects(), before);
});

function assertAudit(value: unknown) {
	assert.ok(isRecordInsight(value) && value.kind === "inquiry");
	assert.equal(value.source_id, audit);
	assert.equal(value.unseen, true);
	assert.equal(
		value.opener_prompt,
		"Which renewal date would you like to check first?",
	);
	assert.equal(Date.parse(value.event_date), Date.parse("2026-12-23T15:00Z"));
	assert.deepEqual(value.evidence.offer, {
		slug: "lease_timeline_audit",
		label: "Lease timeline audit",
	});
	const source = value.evidence.post;
	assert.ok(source);
	assert.equal(source.post_id, post);
	assert.equal(source.platform, "facebook");
	assert.equal(source.distribution, "paid");
	assert.equal(source.published_on.slice(0, 10), "2026-12-15");
	assert.equal(source.whole_post_metrics?.reactions, 12);
	assert.equal(source.whole_post_metrics.window_days, 7);
	assert.equal(
		source.whole_post_metrics.measured_on.slice(0, 10),
		"2026-12-22",
	);
}

test("S02/S10 unseen paid request wins across reads while history and seen state stay intact", async (t) => {
	const { requests, db, get, hosts, effects } = await fixture(t);
	await requests();
	assert.deepEqual(
		(
			await db.query(
				"select id, party_id from marketing_inquiry order by received_at",
			)
		).rows,
		[
			{ id: audit, party_id: lead },
			{ id: benchmark, party_id: lead },
		],
	);
	const before = await effects();
	for (const user of ["partner_a", "partner_b", "partner_a"]) {
		for (const host of await hosts(lead, user)) {
			if (user === "partner_a") assertAudit(host.insight);
			else assert.equal(host.insight, undefined);
			if ("id" in host) {
				assert.equal(record(host.inquiry).id, benchmark);
				assert.ok(Array.isArray(host.inquiries));
				assert.deepEqual(
					host.inquiries.map((item: unknown) => record(item).id),
					[benchmark, audit],
				);
			}
		}
	}
	for (const host of await hosts(neighbor))
		assert.equal(host.insight, undefined);
	const strict = await get(`lead-management/profile/${lead}`);
	assert.equal(leadProfileSchema.parse(strict).party_id, lead);
	assert.ok(!("insight" in strict));
	assert.deepEqual(await effects(), before);
});

function assertBenchmark(value: unknown) {
	assert.ok(isRecordInsight(value) && value.kind === "inquiry");
	assert.equal(value.source_id, benchmark);
	assert.equal(value.unseen, false);
	assert.equal(value.evidence.offer.slug, "site_benchmark");
	assert.equal(value.evidence.post?.post_id, organic);
	assert.equal(value.evidence.post?.distribution, "organic");
	assert.equal(value.opener_prompt, undefined);
}

test("S03 crossed identifiers stay unassigned and a new shared phone disqualifies the audit", async (t) => {
	const { db, requests, submit, read } = await fixture(t);
	await requests();
	const crossed = randomUUID();
	await submit({
		...auditRequest,
		submission_id: crossed,
		input: { ...contact, phone: "+12025550142" },
	});
	assert.deepEqual(
		(
			await db.query(
				"select outcome,party_id from marketing_inquiry where id=$1",
				[crossed],
			)
		).rows,
		[{ outcome: "needs_review", party_id: null }],
	);
	assertAudit(await read());
	await db.query(
		`insert into party_phone (party_id,number,label) values ('${neighbor}','${contact.phone}','work')`,
	);
	assertBenchmark(await read());
	assert.equal(await read(neighbor), undefined);
});

test("S03 one remaining match suffices until the last identifier changes", async (t) => {
	const { db, requests, read } = await fixture(t);
	await requests();
	await db.query(
		`update party_phone set number='+12025550149' where party_id='${lead}'`,
	);
	assertAudit(await read());
	await db.query(
		`update party_email set address='changed@example.test' where party_id='${lead}'`,
	);
	assert.equal(await read(), undefined);
});

test("S03 a claim preserves the pending request until the first attempt", async (t) => {
	const { requests, respond, read } = await fixture(t);
	await requests();
	await respond("claim");
	assert.equal((await read())?.source_id, audit);
	await respond("email");
	assertBenchmark(await read());
});

for (const hold of ["firm", "address", "opt_out"]) {
	test(`S03/S10 refreshing after a contact stop (${hold}) removes personal evidence and opener`, async (t) => {
		const { db, requests, respond, hosts } = await fixture(t);
		await requests();
		for (const host of await hosts(lead)) assertAudit(host.insight);
		if (hold === "firm") {
			const firm = randomUUID();
			await db.query(`insert into party (id,kind,name) values ('${firm}','company','Example Firm');
				insert into party_company (person_id, company_id) values ('${lead}', '${firm}');
				insert into do_not_contact (party_id, reason) values ('${firm}', 'Example hold')`);
		} else if (hold === "address") {
			await db.query(`insert into candidate(source,source_key,source_row,name,qualification,status,reason)
					values ('fixture', 'stop', '{"email":"lead@example.test"}', 'Example', 'Example', 'suppressed', 'do_not_contact')`);
		} else {
			await respond("claim");
			await respond("opt_out");
		}
		for (const host of await hosts(lead)) assert.equal(host.insight, undefined);
	});
}

test("S04 replaying a new request creates one lead, pin and request citation", async (t) => {
	const { db, submit, read } = await fixture(t);
	await submit(
		{
			...auditRequest,
			input: { name: "Example New Contact", email: "new@example.test" },
		},
		true,
	);
	const { rows } = await db.query<{
		id: string;
	}>(`select p.id from party p join party_role r on r.party_id=p.id
		where p.name = 'Example New Contact' and r.role = 'lead'`);
	assert.equal(rows.length, 1);
	const id = rows[0]?.id;
	assert.ok(id);
	assert.deepEqual(
		(await db.query("select party_id,post_id,how from marketing_attribution"))
			.rows,
		[{ party_id: id, post_id: post, how: "tracked_link" }],
	);
	assert.deepEqual(
		(await db.query("select id,party_id,outcome from marketing_inquiry")).rows,
		[{ id: audit, party_id: id, outcome: "new_lead" }],
	);
	assert.partialDeepStrictEqual(await read(id), {
		kind: "inquiry",
		source_id: audit,
		evidence: { post: { post_id: post } },
	});
});

test("S04 only a self-report stands alone and a handled request still suppresses its pin", async (t) => {
	const { db, submit, respond, read } = await fixture(t);
	await db.query(`update party set how_found='marketing_post' where id in ('${lead}','${neighbor}');
		insert into marketing_attribution (party_id, post_id, how) values
			('${lead}', '${post}', 'lead_said'), ('${neighbor}', '${post}', 'partner_judgment')`);
	assert.partialDeepStrictEqual(await read(), {
		kind: "post_origin",
		headline: "Self-reported source",
		source_id: post,
		evidence: { post_id: post, attribution: "lead_said" },
	});
	assert.equal(await read(neighbor), undefined);
	await submit(auditRequest);
	assertAudit(await read());
	await respond("claim");
	await respond("email");
	assert.equal(await read(), undefined);
});

test("S04 only a saved promotion carries a registry correction, dated at its source", async (t) => {
	const { db, read } = await fixture(t);
	const correction = randomUUID();
	await db.query(`insert into lead_radar_source (id,name,adapter,cadence) values ('fixture','Example registry','fixture','manual');
		insert into candidate (source, source_key, source_row, name, qualification)
			values ('fixture', 'twin', '{"street_address":"1 Example Plaza", "email":"lead@example.test"}', 'Example Practice', 'Research');
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
			select id, 'fixture', 'pecos_observation', '2026-12-27', 'Example entry', 'https://registry.example.test/twin'
			from candidate where source_key = 'twin'`);
	assert.equal(await read(), undefined);
	await db.query(`insert into candidate_signal (id,candidate_id,source_id,signal_kind,signal_date,summary,source_url,payload)
			select s.id, c.id, 'fixture', 'pecos_observation', s.day, 'Example entry', 'https://registry.example.test/entry', s.payload
			from candidate c cross join (values
			(gen_random_uuid(), date '2026-12-03', '{}'::jsonb),
			('${correction}', date '2026-12-21', '{"corrected":true}'::jsonb),
			(gen_random_uuid(), date '2026-12-26', '{"corrected":true}'::jsonb)
		) s(id, day, payload) where c.promoted_party_id = '${lead}'`);
	assert.partialDeepStrictEqual(await read(), {
		kind: "public_research",
		source_id: correction,
		event_date: "2026-12-21",
		evidence: {
			registry_source_id: "fixture",
			source_url: "https://registry.example.test/entry",
		},
	});
	assert.equal(await read(neighbor), undefined);
});

test("S04 only the owner sees reply metadata without mailbox text or inferred intent", async (t) => {
	const { db, read } = await fixture(t);
	const enrollment = randomUUID();
	await db.query(`insert into lead_sequence(slug,name,play_category) values ('fixture','Example follow-up','expansion');
		insert into lead_sequence_enrollment(id, sequence_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
			select '${enrollment}', id, '${lead}', '${a}', 'lead@example.test', 'stopped_reply', '2026-12-24T15:00Z', gen_random_uuid()
			from lead_sequence where slug = 'fixture';
		insert into lead_outreach_send(enrollment_id, step_order, owner_user_id, recipient_email, subject, body, scheduled_for, status, sent_at, sent_item_id, body_sha256)
			values ('${enrollment}', 1, '${a}', 'lead@example.test', 'Private subject', 'Private body', '2026-12-20T15:00Z', 'sent', '2026-12-20T15:00Z', 'example', repeat('a', 64))`);
	const reply = await read();
	assert.ok(reply?.kind === "warm_reply");
	assert.equal(reply.source_id, enrollment);
	assert.equal(reply.headline, "Reply recorded");
	assert.equal(Date.parse(reply.event_date), Date.parse("2026-12-24T15:00Z"));
	assert.deepEqual(reply.evidence, {
		sequence_name: "Example follow-up",
		last_sent_step: 1,
	});
	assert.doesNotMatch(
		JSON.stringify(reply),
		/private|interest|positive|opportunity/i,
	);
	assert.equal(await read(lead, "partner_b"), undefined);
});

test("S10 unauthenticated reads and nonpartners receive no proof", async (t) => {
	const { requests, request } = await fixture(t);
	await requests();
	for (const path of paths(lead)) {
		const signedOut = await request({ user: "partner_a" }, path, {
			method: "GET",
			headers: { Cookie: "" },
		});
		assert.equal(signedOut.status, 401);
		assert.doesNotMatch(await signedOut.text(), /"insight"/);
		const staffResponse = await request({ user: "staff" }, path, {
			method: "GET",
		});
		assert.ok([200, 401, 403, 404].includes(staffResponse.status));
		assert.doesNotMatch(await staffResponse.text(), /"insight"/);
	}
});

test("S10 failure of the seven-day source query leaves the host records readable", async (t) => {
	const { db, requests, hosts } = await fixture(t);
	await requests();
	const enrollment = randomUUID();
	await db.query(`insert into lead_sequence(slug,name,play_category) values ('fixture','Example follow-up','expansion');
		insert into lead_sequence_enrollment(id, sequence_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
			select '${enrollment}', id, '${lead}', '${a}', 'lead@example.test', 'stopped_reply', '2026-12-24T15:00Z', gen_random_uuid()
			from lead_sequence where slug = 'fixture'`);
	for (const host of await hosts(lead)) assertAudit(host.insight);
	await db.query(
		"revoke execute on function post_day_7(timestamptz) from public, engine_reader",
	);
	for (const host of await hosts(lead)) assert.ok(!("insight" in host));
});

test("revoking candidate_email_check select keeps Leads detail reads intact without insight", async (t) => {
	const { db, requests, get, hosts } = await fixture(t);
	await requests();
	for (const host of await hosts(lead)) assertAudit(host.insight);
	await db.query("revoke select on candidate_email_check from engine_reader");
	for (const path of [`leads?lead_id=${lead}`, `leads/${lead}`]) {
		const body = await get(path);
		const detail = record(body.detail);
		assert.equal(detail.id, lead);
		assert.ok(!("insight" in detail));
	}
});

test("authenticated comparison GETs return existing lead detail without insight", async (t) => {
	const { db, requests, request } = await fixture(t);
	await db.query(`update app_user set slug = 'joe' where id = '${a}'`);
	await requests();
	for (const path of [`leads?lead_id=${lead}`, `leads/${lead}`]) {
		const partnerResponse = await request({ user: "joe" }, path, {
			method: "GET",
		});
		assert.equal(partnerResponse.status, 200);
		assertAudit(record(record(await partnerResponse.json()).detail).insight);

		const compareResponse = await request(
			{ job: "compare" },
			`/compare/joe/engine/${path}`,
			{ method: "GET" },
			{ ACCESS_AUD: "made-up-jobs-audience" },
		);
		assert.equal(
			compareResponse.status,
			200,
			`${path}: ${await compareResponse.clone().text()}`,
		);
		const detail = record(record(await compareResponse.json()).detail);
		assert.equal(detail.id, lead);
		assert.ok(!("insight" in detail));
	}
});

test("recent partner contact suppresses opener across Leads and Opportunity while uncontacted S02 keeps it", async (t) => {
	const { db, requests, hosts } = await fixture(t);
	await requests();
	for (const host of await hosts(lead)) assertAudit(host.insight);
	const callId = randomUUID();
	await db.query(`insert into activity (id, kind, happened_at, summary, reached, from_party_id, changed_by_user_id)
		values ('${callId}', 'call', now() - interval '1 day', 'Example recent call', true, '${a}', '${a}');
		insert into activity_about (activity_id, party_id) values ('${callId}', '${lead}')`);
	for (const host of await hosts(lead)) {
		assert.ok(isRecordInsight(host.insight) && host.insight.kind === "inquiry");
		assert.equal(host.insight.source_id, audit);
		assert.equal(host.insight.opener_prompt, undefined);
	}
});

test("whole-post metrics preserve distinct measurement dates for reactions and comments", async (t) => {
	const { db, requests, hosts } = await fixture(t);
	await db.query(
		`insert into measurement (post_id, platform, metric, taken_at, source, value)
		values ('${post}', 'facebook', 'comments', '2026-12-20T15:00Z', 'fixture', 3)`,
	);
	await requests();
	for (const host of await hosts(lead)) {
		assertAudit(host.insight);
		assert.ok(isRecordInsight(host.insight) && host.insight.kind === "inquiry");
		assert.deepEqual(host.insight.evidence.post?.whole_post_metrics, {
			measured_on: "2026-12-22",
			window_days: 7,
			reactions: 12,
			reactions_measured_on: "2026-12-22",
			comments: 3,
			comments_measured_on: "2026-12-20",
		});
	}
});

test("one and 400 eligible leads with evidence use the same statement count", async (t) => {
	const { db, readerUrl, requests } = await fixture(t);
	await requests();
	const { rows } = await db.query<{ party_id: string }>(`with people as (
		insert into party(kind, name, how_found) select 'person', 'Example practice '||n, 'marketing_post' from generate_series(1, 399) n returning id
		), leads as (
		insert into party_role(party_id, role, stage, owner_user_id) select id, 'lead', 'new', '${a}' from people returning party_id
		)
		insert into marketing_attribution(party_id, post_id, how) select party_id, '${post}', 'lead_said' from leads returning party_id`);
	assert.equal(rows.length, 399);
	await nextPartnerRead(readerUrl, "partner_a", async (tx) => {
		async function count(ids: string[]) {
			let queries = 0;
			const counted = tx.withPlugin({
				transformQuery({ node }) {
					queries++;
					return node;
				},
				async transformResult({ result }) {
					return result;
				},
			});
			const insights = await readRecordInsights(
				counted,
				a,
				ids.map(leadSubject),
				asOf,
			);
			assert.equal(insights.size, ids.length);
			assertAudit(insights.get(insightSubjectKey(leadSubject(lead))));
			assert.ok(queries > 0);
			return queries;
		}
		const one = await count([lead]);
		assert.equal(await count([...rows.map((row) => row.party_id), lead]), one);
	});
});

function dentistryContext(
	category: RadarCategory,
	{
		summary = "Permitted use: Dental.",
		title = "Example weekly development digest",
		market = true,
		due = false,
		stage = "under_construction",
	}: {
		summary?: string;
		title?: string;
		market?: boolean;
		due?: boolean;
		stage?: RadarStage;
	} = {},
) {
	const [candidate] = buildLocalContextInsights(
		{
			needs: [
				{
					id: lead,
					name: contact.name,
					kind: "lead",
					market_id: market ? neighbor : null,
					market_name: market ? "Example Inlet" : null,
					places: ["Pensacola"],
					use: "Dentistry",
					due: due ? "2027-12-31" : null,
					segment: null,
				},
			],
			signals: [
				{
					id: post,
					story_key: "a".repeat(64),
					corridor: "pensacola",
					market_id: market ? neighbor : null,
					category,
					stage,
					confidence: "reported",
					title,
					summary: due ? `${summary} Delivery 2027-06-01.` : summary,
					source_name: "Example News",
					source_url: "https://news.example.test/digest",
					published_at: "2026-12-20T15:00:00Z",
					detected_at: "2026-12-20T16:00:00Z",
				},
			],
		},
		asOf,
		"2026-11-29",
		"2026-12-28",
	);
	return (
		candidate && [candidate.insight.headline, candidate.insight.link_reason]
	);
}

test("a digest of unrelated headlines shows Radar's category and stage apart, never as one project", () => {
	const summary = "Hospital appoints director. Footbridge under construction.";
	const headline =
		"Local context · Medical nearby · Reported stage: under construction";
	for (const [place, reason] of [
		[{ market: true }, "Same market, medical"],
		[{ market: false }, "Same area, medical"],
		[{ market: true, due: true }, "Same market, medical, timing fits"],
	] as const)
		assert.deepEqual(dentistryContext("medical", { summary, ...place }), [
			headline,
			reason,
		]);
	assert.deepEqual(
		dentistryContext("medical", {
			title: "Bridge under construction",
			summary,
		}),
		[headline, "Same market, medical"],
	);
});

test("local context names the story's own category and never one it lacks", () => {
	for (const [category, label, use] of [
		["retail", "Retail", "retail use"],
		["office", "Office", "office use"],
		["industrial", "Industrial", "industrial use"],
		["mixed_use", "Mixed use", "mixed use"],
		["infrastructure", "Roads and utilities", "compatible use"],
		["other", "Other", "compatible use"],
	] as const)
		assert.deepEqual(dentistryContext(category), [
			`Local context · ${label} nearby · Reported stage: under construction`,
			`Same market, ${use}`,
		]);
});

test("a recorded land sale is not local context", () => {
	assert.equal(dentistryContext("medical", { stage: "land_sold" }), undefined);
});
