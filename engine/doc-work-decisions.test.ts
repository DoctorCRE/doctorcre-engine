import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import { sweepDocEvents } from "./doc-events.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocWork, finishDocWork } from "./doc-work.ts";
import {
	acceptsWeeklyDocWork,
	listReadyDocWork,
	rejectDocWork,
} from "./doc-work-decisions.ts";
import { nextTransaction } from "./next-connection.ts";
import { runNextSave, stampNextSave } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

test("concurrent decisions settle one ready item once and replay only the winning key", async (t) => {
	const { db, setup, cleanup, writerUrl } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const id = randomUUID();
	const event = randomUUID();
	const stamp = { user: "partner_a" };
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', '${stamp.user}', true);
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${event}', 'example-work', 'weekly_practice_list', '${owner}', 'practice', '${owner}', 'example-version');
		insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents, title, why_now, finished_at)
			values ('${id}', '${event}', '${owner}', 'ready', 60, 0, 'Review work', 'Example reason', now());
	`);
	const list = await nextTransaction(writerUrl, "job", async (tx) => {
		await stampNextSave(tx, stamp);
		return listReadyDocWork(tx);
	});
	const item = list.items[0];
	assert.ok(item);
	const decide = (idempotency_key: string) => {
		const args = {
			id,
			idempotency_key,
			version: item.version,
			reason: "not_needed",
			note: null,
		} as const;
		return runNextSave(
			writerUrl,
			{ stamp, verb: "doc-work-reject", args, partnerReceipt: true },
			(tx) => rejectDocWork(tx, args),
		);
	};
	const keys = [randomUUID(), randomUUID()];
	const results = await Promise.allSettled(keys.map(decide));
	const winner = results.findIndex((r) => r.status === "fulfilled");
	assert.ok(winner >= 0);
	const settled = results[winner];
	const refused = results[1 - winner];
	assert.ok(settled?.status === "fulfilled");
	assert.ok(refused?.status === "rejected");
	assert.ok(refused.reason instanceof SaveRefusal);
	assert.equal(refused.reason.refusal.extra.error, "changed");
	assert.deepEqual(await decide(keys[winner] as string), {
		replayed: true,
		...settled.value,
	});
	assert.equal(
		(
			await db.query(
				"select from doc_preference_signal where signal = 'rejected_work'",
			)
		).rowCount,
		1,
	);
	assert.equal(
		(await db.query("select from save_receipt where verb = 'doc-work-reject'"))
			.rowCount,
		1,
	);
});

const partner = { user: "partner_a" };
const peer = { user: "partner_b" };
const base = "doc/work";

async function sweepFixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, writerUrl } = door;
	const owner = randomUUID();
	const other = randomUUID();
	const deal = randomUUID();
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner A'), ('${other}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner, created_at) values
			('${owner}', '${partner.user}', true, '2026-03-01'), ('${other}', '${peer.user}', true, '2026-03-02');
		insert into deal (id, name, owner_user_id, created_at) values ('${deal}', 'Example Deal', '${owner}', '2026-03-06T18:00Z');
	`);
	const claim = async () => {
		await nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job = 'doc_work'`.execute(tx);
			await sweepDocEvents(tx, new Date("2026-03-09T05:00Z"), []);
		});
		const claim = await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
			claimDocWork(tx, owner, "mac"),
		);
		assert.ok("claim_id" in claim, JSON.stringify(claim));
		return claim;
	};
	const finish = (
		c: Awaited<ReturnType<typeof claim>>,
		proposals: object[] = [],
	) =>
		docLinkOwnerTransaction(writerUrl, owner, (tx) =>
			finishDocWork(tx, owner, c.claim_id, {
				outcome: "ready",
				source_version: c.event.source_version,
				title: "Review example record",
				why_now: "Example source event",
				proposals,
				drafts: [],
			}),
		);
	const ready = async () => {
		const response = await door.request(partner, `${base}/ready`, {
			method: "GET",
		});
		assert.equal(response.status, 200);
		const { items } =
			await response.json<Awaited<ReturnType<typeof listReadyDocWork>>>();
		return items;
	};
	return { ...door, owner, other, deal, claim, finish, ready };
}

for (const kind of [
	"portal_upload",
	"lead_radar_source",
	"territory_radar_source",
] as const) {
	test(`only current ${kind} work can finish and be decided`, async (t) => {
		const f = await sweepFixture(t);
		const seed = async () => {
			const id = randomUUID();
			if (kind === "portal_upload") {
				await f.db.query(
					`
					with r as (
						insert into portal_document_request (deal_id, party_id, label, requested_by)
						values ($1, $2, 'Example request', $3) returning id
					)
					insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256, mime, state)
					select $4::uuid, id, $1, $2, gen_random_uuid(), 'portal-quarantine/' || $4::uuid, 1,
						repeat('b', 64), 'application/pdf', 'in_review' from r
				`,
					[f.deal, f.other, f.owner, id],
				);
			} else if (kind === "lead_radar_source") {
				await f.db.query(
					`
					insert into lead_radar_source (id, name, adapter, enabled, cadence, last_ok_at)
					values ($1, 'Example Lead Feed', 'fixture', true, 'daily', '2026-03-01T05:00Z')
				`,
					[id],
				);
			} else {
				await f.db.query(
					`
					insert into territory_radar_source (id, name, jurisdiction, adapter, url, corridors, signal_tier,
						default_confidence, access, enabled, last_ok_at)
					values ($1, 'Example Territory Feed', 'Example County', 'rss', 'https://example.test/feed', array['bay'],
						1, 'official', 'open', true, '2026-03-01T05:00Z')
				`,
					[id],
				);
			}
			return () =>
				kind === "portal_upload"
					? f.db.query(
							"update portal_upload set state = 'needs_reupload' where id = $1",
							[id],
						)
					: f.db.query(
							`update ${kind} set last_ok_at = '2026-03-09T05:00Z', last_status = 'ok' where id = $1`,
							[id],
						);
		};
		const changed = await seed();
		const claim = await f.claim();
		assert.equal(claim.event.record_kind, kind);
		assert.partialDeepStrictEqual(await f.finish(claim), { state: "ready" });
		const [stale] = await f.ready();
		assert.ok(stale);
		await changed();
		const decide = (
			action: "approve" | "reject",
			{ id, version }: typeof stale,
		) =>
			f.save(partner, `${base}/${id}/${action}`, {
				idempotency_key: randomUUID(),
				version,
				...(action === "reject" && { reason: "not_needed", note: null }),
			});
		for (const action of ["approve", "reject"] as const) {
			const [status, body] = await decide(action, stale);
			assert.equal(status, 409, JSON.stringify(body));
			assert.equal(body.error, "changed");
		}

		await seed();
		const control = await f.claim();
		assert.partialDeepStrictEqual(await f.finish(control), { state: "ready" });
		const unchanged = (await f.ready()).find(
			({ id }) => id === control.work_id,
		);
		assert.ok(unchanged);
		const [status, receipt] = await decide("approve", unchanged);
		assert.equal(status, 200, JSON.stringify(receipt));
		assert.equal(receipt.state, "approved");

		const changeDuringClaim = await seed();
		const live = await f.claim();
		await changeDuringClaim();
		assert.partialDeepStrictEqual(await f.finish(live), {
			error: "stale_source",
		});
	});
}

test("the deal owner can approve a next step from a call filed by the other partner", async (t) => {
	const f = await sweepFixture(t);
	const call = randomUUID();
	await f.db.query(`
		set local engine.user_id = '${f.other}';
		insert into activity (id, kind, happened_at, summary)
			values ('${call}', 'call', '2026-03-06T20:00Z', 'Review the example site');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${f.deal}');
	`);
	const claim = await f.claim();
	assert.equal(claim.event.kind, "call_finished");
	assert.equal(claim.event.record_id, call);
	const finish = await f.finish(claim, [
		{
			kind: "next_step",
			activity_id: call,
			deal_id: f.deal,
			evidence: "Review the example site",
			what: "Schedule an example visit",
		},
	]);
	assert.partialDeepStrictEqual(finish, { dropped: [] });
	const [item] = await f.ready();
	assert.ok(item);
	assert.equal(item.proposals.length, 1);
	const input = { idempotency_key: randomUUID(), version: item.version };
	const path = `${base}/${item.id}/approve`;
	const [foreign, denied] = await f.save(peer, path, input);
	assert.equal(foreign, 404);
	assert.equal(denied.error, "not_yours");
	const [status, approved] = await f.save(partner, path, input);
	assert.equal(status, 200, JSON.stringify(approved));
	assert.equal(approved.state, "approved");
	assert.deepEqual(
		(
			await f.db.query(
				"select owner_party_id, what from next_step where deal_id = $1",
				[f.deal],
			)
		).rows,
		[{ owner_party_id: f.owner, what: "Schedule an example visit" }],
	);
});

test("weekly approval adds only the partner's planned stop and drafts the email without sending", async (t) => {
	const f = await sweepFixture(t);
	const office = randomUUID();
	const email = randomUUID();
	const notes = "• Example office\n• Learn the office manager’s name.";
	await f.db.query(`
		set local engine.user_id = '${f.owner}';
		insert into candidate(id,source,source_key,name,qualification,source_row) values
			('${office}','fixture','office','Example office','Example signal','{"address":"1 Example Way","city":"Example City","state":"FL"}'),
			('${email}','fixture','email','Example startup','Example signal','{"play_category":"startup","email":"office@example.test"}');
		insert into candidate_email_check(email,status,provider,checked_at) values ('office@example.test','verified','fixture',now());
		insert into doc_event(occurrence_key,kind,owner_user_id,record_kind,record_id,source_version,detected_at)
		select 'weekly_practice_list:2026-12-14:' || c.id,'weekly_practice_list','${f.owner}','candidate',c.id,
			(select max(id)::text from change where table_name='candidate' and record=jsonb_build_object('id',c.id)), '2026-12-14T11:30Z'
		from candidate c;
		insert into doc_work(event_id,owner_user_id,state,run_ceiling_seconds,spend_ceiling_cents,title,why_now,finished_at)
		select id,owner_user_id,'ready',1200,0,case when record_id='${office}' then 'Field Notes · Example office' else 'Email Example startup' end,
			'${notes}', now() from doc_event;
	`);
	const items = await f.ready();
	assert.equal(items.length, 2);
	for (const { id, version } of items) {
		const approve = (caller: typeof partner, seen = version) =>
			f.save(caller, `${base}/${id}/approve`, {
				version: seen,
				idempotency_key: randomUUID(),
			});
		assert.equal((await approve(peer))[0], 404);
		assert.equal((await approve(partner, "stale"))[0], 409);
		const [status, body] = await approve(partner);
		assert.equal(status, 200, JSON.stringify(body));
	}
	assert.deepEqual(
		(
			await f.db.query(
				"select candidate_id, owner_user_id, status from lead_sequence_enrollment",
			)
		).rows,
		[{ candidate_id: email, owner_user_id: f.owner, status: "draft_batch" }],
	);
	assert.equal(
		(await f.db.query("select from lead_outreach_send")).rowCount,
		0,
	);
	assert.equal((await f.db.query("select from lead_walkin_log")).rowCount, 0);
	const plan = async (caller: typeof partner, day = "2026-12-16") => {
		const [status, result] = await f.save(
			caller,
			"lead-management/walk-ins/plan",
			{
				day,
				hours: [{ candidate_id: office, opens: "09:00", closes: "10:00" }],
			},
		);
		assert.equal(status, 200, JSON.stringify(result));
		return result.routes;
	};
	assert.deepEqual(await plan(peer), []);
	assert.deepEqual(await plan(partner, "2026-12-21"), []);
	assert.partialDeepStrictEqual(await plan(partner), [
		{ stops: [{ id: office, field_notes: notes }] },
	]);
});

test("acceptsWeeklyDocWork matches only explicit non-zero v2 media types", () => {
	assert.equal(acceptsWeeklyDocWork(undefined), false);
	assert.equal(acceptsWeeklyDocWork("*/*"), false);
	assert.equal(acceptsWeeklyDocWork("application/json"), false);
	assert.equal(
		acceptsWeeklyDocWork("application/vnd.doctorcre.doc-work.v2+json;q=0"),
		false,
	);
	assert.equal(
		acceptsWeeklyDocWork("application/vnd.doctorcre.doc-work.v2+json"),
		true,
	);
	assert.equal(
		acceptsWeeklyDocWork(
			"application/vnd.doctorcre.doc-work.v2+json; charset=utf-8, application/json;q=0.9",
		),
		true,
	);
});
