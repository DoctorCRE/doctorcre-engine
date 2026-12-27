import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import {
	isRecordInsight,
	recordInsightOpeners,
} from "../../shared/record-insight.ts";
import { recordInquiry } from "../marketing/inquiries/record.ts";
import { activityDay, shortDay } from "../plain-activity.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, readerUrl, save } = doorTest();
const noon = "2026-12-28T18:00:00Z";
const [legacyId, aliasId] = [randomUUID(), randomUUID()].sort();
const registryRef = "L-EXAMPLE";
const leadNotes =
	"[Web sweep 7/25 · finder conf LOW · verify: UNVERIFIED (present anyway, flag)] Planning a dental relocation.\n\n[Finder conf LOW] Needs two treatment rooms.\n[Verify: confirm the lease permits dental use]\n[Web sweep checklist](https://example.test/checklist)";
const note = randomUUID();
const [partner, copied, fresh, converted, oldOwner, mail, call, meeting, move] =
	Array.from({ length: 9 }, () => randomUUID());

before(async () => {
	await setup();
	await db.query(`grant select on public.actor, public.party, public.practice_origination_event,
		public.practice_origination_feed, public.v_lead_workspace, public.v_lead_prospect_engagement,
		public.v_record_flag_subject, public.v_ref_index, public.v_lead_workspace_correspondence
		to ${new URL(readerUrl).username}`);
	await db.query(`begin;
		insert into public.actor (id, slug, kind, display_name)
			values ('${partner}', 'dell', 'human', 'Example Partner'),
				('${oldOwner}', 'legacy-owner', 'human', 'Former Owner');
		insert into public.contact_state (slug, label, sort, contactable) values ('active', 'Active', 1, true);
		insert into public.lead_stage (slug, label) values ('new', 'New');
		insert into public.party (id, kind, name, created_by, updated_by)
			values ('${copied}', 'person', 'Example Copied Lead', '${partner}', '${partner}');
		insert into public.lead (id, party_id, stage, owner_id, created_by, updated_by)
			values ('${legacyId}', '${copied}', 'new', '${oldOwner}', '${partner}', '${partner}');
		set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${partner}', 'person', 'Example Partner', null),
			('${copied}', 'person', 'Example Copied Lead', 'referral'),
			('${fresh}', 'company', 'Example Fresh Lead', 'referral'),
			('${converted}', 'company', 'Example Converted Lead', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'dell', true);
		set local engine.job = '';
		set local engine.user_id = '${partner}';
		insert into role (slug, label) values ('lead', 'Lead'), ('client_contact', 'Client contact');
		insert into stage (role, slug, label) values
			('lead', 'new', 'New'), ('lead', 'qualified', 'Qualified'),
			('lead', 'opportunity', 'Opportunity');
		insert into party_role (party_id, role, stage, owner_user_id, created_at) values
			('${copied}', 'lead', 'new', '${partner}', now() - interval '2 days'),
			('${fresh}', 'lead', 'opportunity', null, now()),
			('${converted}', 'lead', 'opportunity', null, now());
		with added as (insert into deal (name, owner_user_id)
			values ('Example Deal', '${partner}') returning id)
		insert into deal_party (deal_id, party_id, role)
			select id, '${converted}', 'client_contact' from added;
		insert into outside_id (source, value, party_id) values
			('old_system', '${copied}', '${copied}'),
			('old_system_lead', '${legacyId}', '${copied}'),
			('old_system_lead', '${aliasId}', '${copied}'),
			('old_system_ref', 'C-EXAMPLE', '${copied}'),
			('old_system_ref', '${registryRef}', '${copied}');
		insert into party_email (party_id, address, label, is_primary)
			values ('${copied}', 'lead@example.test', 'work', true);
		insert into party_phone (party_id, number, extension, label, is_primary) values
			('${copied}', '+12025550100', '123', 'work', true),
			('${copied}', '+12025550101', null, 'mobile', false);
		insert into activity (id, kind, happened_at, summary, reached) values
			('${call}', 'call', now() - interval '1 day', 'New call', true),
			('${meeting}', 'meeting', now() - interval '1 hour', 'New meeting', null),
			('${note}', 'note', now(), '${leadNotes}', null);
		set local engine.job = 'mail_capture';
		insert into activity (id, kind, happened_at, reached)
			values ('${mail}', 'email', now() - interval '2 hours', true);
		set local engine.job = '';
		insert into activity_about (activity_id, party_id) values
			('${mail}', '${copied}'), ('${call}', '${copied}'), ('${meeting}', '${copied}'),
			('${note}', '${copied}');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${mail}', '<mail@example.test>', 'lead@example.test', 'New email', 'New message');
		insert into lead_stage_move (id, party_id, from_stage, to_stage, activity_id, evidence_ref, strength, reason)
			values ('${move}', '${copied}', 'new', 'qualified', '${call}', 'Example reference', 'strong', 'New evidence');
		set constraints all immediate;
		alter table change disable trigger stamp_change;
		insert into change (table_name, record, action, old_value, new_value, changed_by_user_id, changed_at)
			select 'party_role', jsonb_build_object('party_id', '${fresh}'::uuid, 'role', 'lead'),
				'update', '{"stage":"new"}', '{"stage":"opportunity"}', '${partner}',
				case when i = 101 then '2026-01-01'::timestamptz else '2026-01-02'::timestamptz end
			from generate_series(1, 101) i order by i;
		alter table change enable trigger stamp_change;
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

function record(value: unknown) {
	assert.ok(isArguments(value));
	return value;
}

async function read(query: string) {
	const response = await request(
		{ user: "dell" },
		`leads?workspace=leads${query}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const body = record(await response.json());
	assert.ok(Array.isArray(body.leads));
	return { leads: body.leads.map(record), detail: body.detail };
}

async function suggestedTargets() {
	const response = await request(
		{ user: "dell" },
		"leads?workspace=leads",
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const { suggested_targets } = record(await response.json());
	assert.ok(Array.isArray(suggested_targets));
	return suggested_targets.map(record);
}

async function callList(user = "dell") {
	const response = await request(
		{ user },
		"leads/call-list",
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const body = record(await response.json());
	assert.equal(body.schema_version, "lead-call-list.v1");
	assert.ok(Array.isArray(body.items));
	return body.items.map(record);
}

test("suggested targets come from recorded lead dates and active Territory Radar items", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: new Date(noon) });
	assert.deepEqual(await suggestedTargets(), []);
	const [nearby, leasing, clinic, withdrawn] = Array.from({ length: 4 }, () =>
		randomUUID(),
	);
	const leaseOn = new Date(Date.now() + 60 * 86_400_000)
		.toISOString()
		.slice(0, 10);
	await db.query(`begin;
		set local engine.user_id = '${partner}';
		insert into party (id, kind, name, how_found, city) values
			('${nearby}', 'person', 'Example Nearby Lead', 'referral', 'Pensacola'),
			('${leasing}', 'company', 'Example Leasing Lead', 'referral', null);
		insert into party_role (party_id, role, stage, estimated_lease_on, lease_estimate_source) values
			('${nearby}', 'lead', 'new', null, null),
			('${leasing}', 'lead', 'new', '${leaseOn}', 'Example source');
		insert into party_email (party_id, address, label, is_primary) values
			('${nearby}', 'nearby@example.test', 'work', true),
			('${leasing}', 'leasing@example.test', 'work', true);
		insert into specialty values ('example-dental','Dental');
		insert into party_specialty(person_id,specialty) values ('${nearby}','example-dental');
		with posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2026-12-27T02:00Z', '2026-12-27T02:40Z', repeat('c', 64), 2)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, published_at, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(entry.letter, 64), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.letter, 'pensacola', 'Pensacola', 'medical', entry.stage, 1,
			'official', entry.relevance, entry.title, 'Sample development', 'https://records.example.test/example',
			'Example County', '2026-12-26T00:00:00Z', '2026-12-27T02:10:00Z', now()
		from posted cross join (values
			('${clinic}'::uuid, 'd', 'filed', 60, 'Dental clinic permit filed'),
			('${withdrawn}'::uuid, 'e', 'withdrawn', 99, 'Withdrawn clinic')
		) entry (id, letter, stage, relevance, title);
		commit;`);
	const target = { practice_name: null, specialty: null, market: null };
	assert.deepEqual(
		(await suggestedTargets()).map(({ insight: _, ...target }) => target),
		[
			{
				...target,
				lead_id: leasing,
				party_id: leasing,
				name: "Example Leasing Lead",
				city: null,
				stage: "new",
				stage_label: "New",
				owner: null,
				reason_kind: "upcoming_lease_window",
				reason_summary: `Estimated lease window ${shortDay(leaseOn, activityDay(new Date().toISOString()))}`,
				radar_signal: null,
			},
			{
				...target,
				specialty: "Dental",
				lead_id: nearby,
				party_id: nearby,
				name: "Example Nearby Lead",
				city: "Pensacola",
				stage: "new",
				stage_label: "New",
				owner: null,
				reason_kind: "territory_radar_signal",
				reason_summary: "Territory Radar (medical): Dental clinic permit filed",
				radar_signal: {
					item_id: clinic,
					title: "Dental clinic permit filed",
					category: "medical",
					corridor: "pensacola",
					source_url: "https://records.example.test/example",
					published_at: "2026-12-26T00:00:00+00:00",
				},
			},
		],
	);
	const radar = (await callList()).find(({ lead_id }) => lead_id === nearby);
	assert.deepEqual(radar?.radar_signal, {
		title: "Dental clinic permit filed",
		source_url: "https://records.example.test/example",
	});
	await db.query(
		"update territory_radar_item set source_url = $1 where id = $2",
		["https://sample-user@records.example.test/example", clinic],
	);
	assert.equal(
		(await callList()).find(({ lead_id }) => lead_id === nearby)
			?.radar_signal ?? null,
		null,
	);
});

test("Home gets the first ten eligible leads in rank order for the signed-in partner", async () => {
	const other = randomUUID();
	const ids = Array.from({ length: 12 }, () => randomUUID());
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${other}', 'person', 'Example Other Partner');
		insert into app_user (id, slug, is_account_partner) values ('${other}', 'joe', true);
		set local engine.job = '';
		set local engine.user_id = '${partner}';
		insert into party (id, kind, name, how_found)
			select id, 'person', 'Example Ranked Lead ' || n, 'referral'
			from unnest('{ ${ids.join(",")} }'::uuid[]) with ordinality as targets(id, n);
		insert into party_role (party_id, role, stage, owner_user_id, estimated_lease_on, lease_estimate_source)
			select id, 'lead', 'new', case when n = 1 then '${other}'::uuid
				when n % 2 = 0 then '${partner}'::uuid end,
				current_date + n::int + 1, 'Example source'
			from unnest('{ ${ids.join(",")} }'::uuid[]) with ordinality as targets(id, n);
		insert into party_phone (party_id, number, label, is_primary)
			select id, '+1202555' || lpad(n::text, 4, '0'), 'work', true
			from unnest('{ ${ids.join(",")} }'::uuid[]) with ordinality as targets(id, n);
		insert into do_not_contact (party_id, reason) values ('${ids[1]}', 'Example hold');
		update party_role set estimated_lease_on = current_date + 1, lease_estimate_source = 'Example source'
			where party_id = '${copied}' and role = 'lead';
		commit;`);
	try {
		const ranked = await callList();
		assert.deepEqual(
			ranked.map(({ lead_id }) => lead_id),
			[legacyId, ...ids.slice(2, 11)],
		);
		assert.deepEqual(
			ranked.slice(0, 3).map(({ owner_slug }) => owner_slug),
			["dell", null, "dell"],
		);
		assert.equal(ranked[0]?.party_id, copied);
		assert.equal(ranked[0]?.href, `/leads?view=calls&lead=${legacyId}`);
		assert.equal(ranked[0]?.email, "lead@example.test");
		assert.equal(ranked[0]?.phone, "+12025550101");
		assert.deepEqual(
			(await callList("joe")).slice(0, 2).map(({ lead_id }) => lead_id),
			[ids[0], ids[2]],
		);
	} finally {
		await db.query(`begin;
			set local engine.user_id = '${partner}';
			update party_role set estimated_lease_on = null, lease_estimate_source = null
				where party_id = '${copied}' and role = 'lead';
			delete from do_not_contact where party_id = '${ids[1]}';
			delete from party_phone where party_id = any('{ ${ids.join(",")} }'::uuid[]);
			delete from party_role where party_id = any('{ ${ids.join(",")} }'::uuid[]);
			delete from party where id = any('{ ${ids.join(",")} }'::uuid[]);
			commit;`);
	}
});

test("the workspace provides ten ranked targets for each owner even with a full unclaimed queue", async () => {
	const ids = Array.from({ length: 24 }, () => randomUUID());
	await db.query(`begin;
		set local engine.user_id = '${partner}';
		insert into party (id, kind, name, how_found)
			select id, 'company', 'Example Daily Target ' || n, 'referral'
			from unnest('{ ${ids.join(",")} }'::uuid[]) with ordinality as targets(id, n);
		insert into party_role (party_id, role, stage, owner_user_id, estimated_lease_on, lease_estimate_source)
			select id, 'lead', 'new',
				case when n > 12 then '${partner}'::uuid end,
				current_date + n::int, 'Example source'
			from unnest('{ ${ids.join(",")} }'::uuid[]) with ordinality as targets(id, n);
		insert into party_email (party_id, address, label, is_primary)
			select id, 'daily-target-' || n || '@example.test', 'work', true
			from unnest('{ ${ids.join(",")} }'::uuid[]) with ordinality as targets(id, n);
		commit;`);
	try {
		const targets = await suggestedTargets();
		assert.equal(targets.filter(({ owner }) => owner === null).length, 10);
		assert.equal(targets.filter(({ owner }) => owner === "dell").length, 10);
	} finally {
		await db.query(`begin;
			set local engine.user_id = '${partner}';
			delete from party_email where party_id = any('{ ${ids.join(",")} }'::uuid[]);
			delete from party_role where party_id = any('{ ${ids.join(",")} }'::uuid[]);
			delete from party where id = any('{ ${ids.join(",")} }'::uuid[]);
			commit;`);
	}
});

test("the Call list skips a lead with no phone or email and says when an email lead was last contacted, ignoring later notes", async () => {
	const [unreachable, emailed, inbound, sent, note] = Array.from(
		{ length: 5 },
		() => randomUUID(),
	);
	await db.query(`begin;
		set local engine.user_id = '${partner}';
		insert into party (id, kind, name, how_found) values
			('${unreachable}', 'person', 'Example Unreachable Lead', 'referral'),
			('${emailed}', 'person', 'Example Emailed Lead', 'referral');
		insert into party_role (party_id, role, stage, owner_user_id, estimated_lease_on, lease_estimate_source) values
			('${unreachable}', 'lead', 'new', '${partner}', current_date + 1, 'Example source'),
			('${emailed}', 'lead', 'new', '${partner}', null, null);
		insert into party_email (party_id, address, label, is_primary)
			values ('${emailed}', 'emailed@example.test', 'work', true);
		insert into activity (id, kind, happened_at, from_party_id) values
			('${sent}', 'email', '2026-12-03T18:00:00Z', '${partner}'),
			('${note}', 'note', '2026-12-04T18:00:00Z', '${partner}'),
			('${inbound}', 'email', '2026-12-05T18:00:00Z', '${emailed}');
		insert into activity_about (activity_id, party_id) values
			('${sent}', '${emailed}'), ('${note}', '${emailed}'), ('${inbound}', '${emailed}');
		-- Stands in for mail intake, whose source rows this read never touches.
		set local session_replication_role = replica;
		insert into lead_email_attention (party_id, activity_id) values ('${emailed}', '${inbound}');
		commit;`);
	try {
		const items = await callList();
		assert.equal(
			items.some(({ lead_id }) => lead_id === unreachable),
			false,
		);
		const target = items.find(({ lead_id }) => lead_id === emailed);
		assert.equal(target?.reason_kind, "new_from_email");
		// The year shows only once that day is in an earlier one.
		const emailedOn = /^From email · emailed Dec 3(, 2026)?$/;
		assert.match(String(target?.reason_summary), emailedOn);
		const board = (await suggestedTargets()).find(
			({ lead_id }) => lead_id === emailed,
		);
		assert.match(String(board?.reason_summary), emailedOn);
	} finally {
		await db.query(`begin;
			set local engine.user_id = '${partner}';
			set local session_replication_role = replica;
			delete from lead_email_attention where party_id = '${emailed}';
			delete from activity_about where activity_id in ('${sent}', '${note}', '${inbound}');
			delete from activity where id in ('${sent}', '${note}', '${inbound}');
			delete from party_email where party_id = '${emailed}';
			delete from party_role where party_id in ('${unreachable}', '${emailed}');
			delete from party where id in ('${unreachable}', '${emailed}');
			commit;`);
	}
});

test("the board shows corrected and unclaimed owners, and opens copied and new lead IDs", async () => {
	const board = await read("");
	assert.deepEqual(
		board.leads
			.filter(({ id }) => id === legacyId || id === converted || id === fresh)
			.map(({ id, owner, stage }) => [id, owner, stage]),
		[
			[legacyId, "dell", "qualified"],
			[converted, null, "opportunity"],
			[fresh, null, "opportunity"],
		],
	);
	assert.equal(board.leads.find((row) => row.id === converted)?.is_deal, true);
	assert.equal(board.leads.find((row) => row.id === fresh)?.owner_label, null);
	for (const id of [fresh, legacyId, aliasId, copied]) {
		const { detail } = await read(`&lead_id=${id}`);
		assert.equal(record(detail).id, id);
	}
});

test("the board uses a verified partner's first name when it matches their slug", async () => {
	assert.equal(
		(await read("")).leads.find((row) => row.id === legacyId)?.owner_label,
		"Example Partner",
	);
	await db.query(`begin; set local engine.job = 'old_system';
		update party set name = 'Dell Example' where id = '${partner}'; commit;`);
	try {
		assert.equal(
			(await read("")).leads.find((row) => row.id === legacyId)?.owner_label,
			"Dell",
		);
	} finally {
		await db.query(`begin; set local engine.job = 'old_system';
			update party set name = 'Example Partner' where id = '${partner}'; commit;`);
	}
});

test("the copied drawer shows new correspondence and one entry for a stage move", async () => {
	const { detail } = await read(`&lead_id=${legacyId}`);
	const opened = record(detail);
	assert.equal(opened.email, "lead@example.test");
	assert.ok(
		Array.isArray(opened.correspondence) && Array.isArray(opened.stage_history),
	);
	assert.deepEqual(
		opened.correspondence.map((entry) => {
			const { kind, summary } = record(entry);
			return [kind, summary];
		}),
		[
			["meeting", "New meeting"],
			["email", "New email"],
			["call", "New call"],
		],
	);
	assert.deepEqual(
		opened.stage_history.map((entry) => {
			const { event_id, prior_stage, stage, reason } = record(entry);
			return [event_id, prior_stage, stage, reason];
		}),
		[[move, "new", "qualified", "New evidence"]],
	);
});

test("a Quiet follow-ups lead reference selects the copied board row and opens its drawer", async () => {
	const { leads } = await read("");
	const ref = new URL(
		`https://app.example.test/leads?lead=${registryRef}`,
	).searchParams.get("lead");
	const lead = leads.find((row) => row.registry_ref === ref || row.id === ref);
	assert.ok(lead);
	assert.equal(lead.id, legacyId);
	const { detail } = await read(`&lead_id=${lead.id}`);
	assert.equal(record(detail).id, legacyId);
});

async function quietLead() {
	const id = randomUUID();
	await db.query(`begin;
		select set_config('engine.user_id', '${partner}', true);
		insert into party (id, kind, name, how_found) values ('${id}', 'person', 'Example Quiet Lead', 'referral');
		insert into party_role (party_id, role, stage, created_at)
			values ('${id}', 'lead', 'new', now() - interval '60 days');
		commit;`);
	return id;
}

async function quietProposal(id: string) {
	const response = await request({ user: "dell" }, "quiet-follow-ups", {
		method: "GET",
	});
	assert.equal(response.status, 200);
	const { proposals } = record(await response.json());
	assert.ok(Array.isArray(proposals));
	return proposals.map(record).find((row) => row.subject_id === id);
}

test("a contact recorded today moves an unclaimed lead off Quiet", async () => {
	const id = await quietLead();
	const before = await quietProposal(id);
	assert.deepEqual(
		[before?.basis, before?.last_contact_on, before?.owner_id, before?.owner],
		["created_at", null, null, null],
	);
	await db.query(`begin;
		select set_config('engine.user_id', '${partner}', true);
		with contact as (
			insert into activity (kind, happened_at, reached) values ('call', now(), true) returning id
		) insert into activity_about (activity_id, party_id) select id, '${id}' from contact;
		commit;`);
	assert.equal(await quietProposal(id), undefined);
});

test("a step saved today appears on the lead and moves it off Quiet", async () => {
	const id = await quietLead();
	assert.equal((await quietProposal(id))?.subject_id, id);
	const [status] = await save({ user: "dell" }, "next-steps", {
		idempotency_key: randomUUID(),
		party_id: id,
		what: "Call about the lease",
		due_on: "2099-01-20",
		hold_until: "2099-01-19",
	});
	assert.equal(status, 201);
	const { leads } = await read("");
	assert.equal(
		leads.find((lead) => lead.id === id)?.next_action_date,
		"2099-01-20",
	);
	assert.equal(await quietProposal(id), undefined);
});

test("editing an imported follow-up moves the lead off Quiet", async () => {
	const partyId = await quietLead();
	const leadId = randomUUID();
	const {
		rows: [step],
	} = await db.query<{ id: string }>(
		`with actor as (select set_config('engine.job', 'old_system', true)),
		copied as (
			insert into outside_id (source, value, party_id)
			select 'old_system_lead', $1::text, $2::uuid from actor returning value, party_id
		)
		insert into next_step (id, party_id, what, due_on, owner_party_id)
		select md5('old_system:lead:' || value || ':follow_up')::uuid,
			party_id, 'Imported lead follow-up', '2020-01-05', $3::uuid from copied
		returning id`,
		[leadId, partyId, partner],
	);
	assert.ok(step);
	const untouched = await quietProposal(leadId);
	assert.deepEqual(
		[untouched?.next_action_date, untouched?.due_on],
		["2020-01-05", "2020-01-05"],
	);
	const {
		rows: [change],
	} = await db.query<{ id: string }>(
		`select id from change where table_name = 'next_step' and action = 'insert'
		and record = jsonb_build_object('id', $1::uuid)`,
		[step.id],
	);
	assert.ok(change);
	const [status, body] = await save(
		{ user: "dell" },
		`next-steps/${step.id}/changes`,
		{
			idempotency_key: randomUUID(),
			seen_change_id: Number(change.id),
			what: "Call about the new location",
			hold_until: "2099-01-19",
		},
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.equal(await quietProposal(leadId), undefined);
});

test("the drawer and reachability keep the primary phone extension and mobile route", async () => {
	const { detail } = await read(`&lead_id=${legacyId}`);
	const opened = record(detail);
	const inputs = record(record(opened.reachability).source_inputs);
	assert.deepEqual(
		[opened.phone, inputs.phone, inputs.cell],
		["+12025550100 x123", "+12025550100 x123", "+12025550101"],
	);
});

test("the drawer returns readable plans and research without generic handling advice", async () => {
	const { detail } = await read(`&lead_id=${legacyId}`);
	const opened = record(detail);
	assert.equal(opened.notes, leadNotes);
	assert.equal(
		opened.plans,
		"Planning a dental relocation.\n\nNeeds two treatment rooms.\n[Verify: confirm the lease permits dental use]\n[Web sweep checklist](https://example.test/checklist)",
	);
	assert.equal(opened.handling_advice, null);
	assert.equal(
		record(opened.research).next_step,
		"Save findings from practice website, registry and filings.",
	);
});

test("a recent reached call establishes contact with its recorded source", async () => {
	const { leads } = await read("");
	const reachability = record(
		leads.find((row) => row.id === legacyId)?.reachability,
	);
	const contact = record(reachability.successful_contact);
	assert.deepEqual(
		[contact.activity_id, contact.source, contact.kind],
		[call, "dell", "call"],
	);
	assert.deepEqual(reachability.missing_reasons, [
		"verified_usable_route_not_established",
	]);
});

test("stage history pages by event time and breaks ties by descending audit ID", async () => {
	const query = `&lead_id=${fresh}`;
	const { detail } = await read(query);
	const opened = record(detail);
	assert.ok(Array.isArray(opened.stage_history));
	const first = opened.stage_history.map(record);
	assert.equal(first.length, 100);
	assert.ok(
		first.every((entry) => entry.occurred_at === "2026-01-02T00:00:00+00:00"),
	);
	const ids = first.map(({ mutation_order }) => BigInt(String(mutation_order)));
	assert.deepEqual(
		ids,
		ids.toSorted((a, b) => (a > b ? -1 : Number(a < b))),
	);
	const { next_cursor: cursor, has_more: hasMore } = record(
		opened.stage_history_page,
	);
	assert.equal(hasMore, true);
	assert.equal(cursor, first.at(-1)?.mutation_order);
	assert.match(String(cursor), /^\d+$/);

	const tail = record(
		(await read(`${query}&stage_history_cursor=${cursor}`)).detail,
	);
	assert.ok(Array.isArray(tail.stage_history));
	assert.deepEqual(
		tail.stage_history.map((entry) => record(entry).occurred_at),
		["2026-01-01T00:00:00+00:00"],
	);
	assert.equal(record(tail.stage_history_page).has_more, false);
});

async function seedLeadInquiries() {
	const [older, latest, account, post, organicPost, idea, ad] = Array.from(
		{ length: 7 },
		() => randomUUID(),
	);
	const offer = "lease_timeline_audit";
	const receivedAt = "2027-01-12T15:04:00+00:00";
	await db.query(`
		begin;
		set local engine.user_id = '${partner}';
		insert into social_account (id, platform, owner_party_id, handle)
		values ('${account}', 'facebook', '${partner}', 'example-facebook');
		insert into idea (id, angle, hook, pillar, is_exploration)
		values ('${idea}', 'Harbor City lease planning', 'Example hook', 'Example pillar', true);
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id, idea_id)
		values ('${post}', '${account}', 'facebook', 'text', '2027-01-01', 'published', '2027-01-01', 'example-post', null),
			('${organicPost}', '${account}', 'facebook', 'text', '2027-01-02', 'published', '2027-01-02', 'example-organic', '${idea}');
		insert into ad (id, post_id, name, created_by_user_id)
		values ('${ad}', '${post}', 'Harbor City dental suites', '${partner}');
		insert into tracked_link (code, post_id, destination, offer, ad_id) values
			('aud0001', '${organicPost}', 'https://go.example.test/inquire/aud0001', '${offer}', null),
			('aud0002', '${post}', 'https://go.example.test/inquire/aud0002', '${offer}', '${ad}');
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, practice_name, city,
			practice_type, heard_about, brief_opt_in, sms_opt_in, sms_opt_in_at, sms_opt_in_route, sms_consent_version, outcome, party_id) values
			('${older}', '2027-01-11T15:04:00Z', 'aud0001', '${organicPost}', '${offer}', 'Example Prospect', 'lead@example.test', 'Oak Dental', 'Harbor City',
				null, null, default, default, null, null, null, 'known_contact', '${copied}'),
			('${latest}', '${receivedAt}', 'aud0002', '${post}', '${offer}', 'Example Prospect', 'lead@example.test', 'Oak Dental', 'Harbor City',
				'dental', 'A colleague shared the link.', true, true, '${receivedAt}', '/inquire/aud0002', 'v1', 'known_contact', '${copied}');
		insert into marketing_inquiry_seen (inquiry_id, seen_by_user_id) values ('${latest}', '${partner}');
		commit;
	`);
	return { older, latest, post, organicPost, ad, offer, receivedAt };
}

test("the board and detail show the latest inquiry and track older unseen inquiries", async () => {
	const { older, latest, post, organicPost, ad, offer, receivedAt } =
		await seedLeadInquiries();
	const offerLabel = "Lease timeline audit";
	const board = await read("");
	const row = board.leads.find(({ id }) => id === legacyId);
	const untouched = board.leads.find(({ id }) => id === fresh);
	const summary = {
		id: latest,
		received_at: receivedAt,
		offer_label: offerLabel,
		paid: true,
		seen: true,
	};
	assert.deepEqual(row?.inquiry, summary);
	assert.equal(row?.new_inquiry, true);
	assert.equal(untouched?.inquiry, null);
	assert.equal(untouched?.new_inquiry, false);

	const detail = record((await read(`&lead_id=${legacyId}`)).detail);
	assert.deepEqual(detail.inquiry, summary);
	assert.equal(detail.new_inquiry, true);
	const fields = {
		offer: { slug: offer, label: offerLabel },
		outcome: "known_contact",
		party: { party_id: copied, name: "Example Copied Lead" },
		name: "Example Prospect",
		email: "lead@example.test",
		practice_name: "Oak Dental",
		city: "Harbor City",
		phone: null,
		timing: null,
		note: null,
	};
	assert.deepEqual(detail.inquiries, [
		{
			...fields,
			id: latest,
			seen: true,
			received_at: receivedAt,
			practice_type: "dental",
			heard_about: "A colleague shared the link.",
			brief_opt_in: true,
			sms_opt_in: true,
			source: {
				post_id: post,
				post_name: null,
				platform: "facebook",
				ad_id: ad,
				ad_name: "Harbor City dental suites",
			},
		},
		{
			...fields,
			id: older,
			seen: false,
			received_at: "2027-01-11T15:04:00+00:00",
			practice_type: null,
			heard_about: null,
			brief_opt_in: false,
			sms_opt_in: false,
			source: {
				post_id: organicPost,
				post_name: "Harbor City lease planning",
				platform: "facebook",
				ad_id: null,
				ad_name: null,
			},
		},
	]);
	await db.query(
		"insert into marketing_inquiry_seen (inquiry_id, seen_by_user_id) values ($1, $2)",
		[older, partner],
	);
	const seen = record((await read(`&lead_id=${legacyId}`)).detail);
	assert.equal(seen.new_inquiry, false);
	assert.deepEqual(seen.inquiry, summary);
	assert.ok(Array.isArray(seen.inquiries));
	assert.deepEqual(
		seen.inquiries.map((inquiry: unknown) => record(inquiry).seen),
		[true, true],
	);
	assert.deepEqual(
		record((await read(`&lead_id=${fresh}`)).detail).inquiries,
		[],
	);
});

test("the lead board and detail reflect an address stop on the next request", async () => {
	const before = await read("");
	assert.equal(
		before.leads.find((row) => row.id === legacyId)?.do_not_contact,
		false,
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into candidate(source,source_key,source_row,name,qualification,status,reason)
		values ('example','hold','{"email":"lead@example.test"}','Example','Example','suppressed','do_not_contact');
		commit;`);
	try {
		const board = await read("");
		assert.equal(
			board.leads.find((row) => row.id === legacyId)?.do_not_contact,
			true,
		);
		assert.equal(
			record((await read(`&lead_id=${legacyId}`)).detail).contact_state,
			"do_not_contact",
		);
	} finally {
		await db.query(`begin; set local engine.user_id = '${partner}';
			update candidate set status = 'unreviewed', reason = null where source = 'example' and source_key = 'hold';
			commit;`);
	}
});

test("lead board and detail return both primary mobile and secondary work numbers without dropping the work line", async () => {
	const multiPhoneLead = randomUUID();
	await db.query(`begin;
		set local engine.user_id = '${partner}';
		insert into party (id, kind, name, how_found)
			values ('${multiPhoneLead}', 'person', 'Example Two-Phone Lead', 'referral');
		insert into party_role (party_id, role, stage, owner_user_id)
			values ('${multiPhoneLead}', 'lead', 'new', '${partner}');
		insert into party_phone (party_id, number, extension, label, is_primary, created_at) values
			('${multiPhoneLead}', '+12025550172', '88', 'work', false, '2026-01-01T10:00:00Z'),
			('${multiPhoneLead}', '+12025550171', null, 'mobile', true, '2026-01-02T10:00:00Z');
		commit;`);
	try {
		const expectedPhones = [
			{ number: "+12025550171", label: "mobile", is_primary: true },
			{ number: "+12025550172 x88", label: "work", is_primary: false },
		];
		const board = await read("");
		const boardRow = board.leads.find((row) => row.id === multiPhoneLead);
		assert.ok(boardRow);
		assert.deepEqual(boardRow.phones, expectedPhones);

		const { detail } = await read(`&lead_id=${multiPhoneLead}`);
		const opened = record(detail);
		const inputs = record(record(opened.reachability).source_inputs);
		assert.equal(opened.phone, "+12025550171");
		assert.equal(inputs.phone, "+12025550171");
		assert.equal(inputs.cell, "+12025550171");
		assert.deepEqual(opened.phones, expectedPhones);
	} finally {
		await db.query(`begin;
			set local engine.user_id = '${partner}';
			delete from party_phone where party_id = '${multiPhoneLead}';
			delete from party_role where party_id = '${multiPhoneLead}';
			delete from party where id = '${multiPhoneLead}';
			commit;`);
	}
});

const filingUrl = "https://permits.example.test/dental";

function rows(value: unknown) {
	assert.ok(Array.isArray(value));
	return value.map(record);
}

async function dentalStory(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date"], now: new Date(noon) });
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db } = door;
	const a = randomUUID();
	const b = randomUUID();
	const lead = randomUUID();
	const neighbor = randomUUID();
	const market = randomUUID();
	const first = randomUUID();
	const filing = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into party(id,kind,name) values ('${a}','person','Example A'), ('${b}','person','Example B');
		insert into app_user(id,slug,is_account_partner) values ('${a}','joe',true), ('${b}','dell',true);
		insert into how_found values ('referral','Referral');
		insert into role values ('lead','Lead');
		insert into stage values ('lead','opportunity','Opportunity');
		insert into market(id,name) values ('${market}','Example Inlet');
		insert into party(id,kind,name,city,how_found) values
			('${lead}','person','Silver Finch Dental','Example Inlet','referral'),
			('${neighbor}','person','Example Neighbor','Example Inlet','referral');
		insert into party_role(party_id,role,stage,owner_user_id) values
			('${lead}','lead','opportunity','${a}'), ('${neighbor}','lead','opportunity','${a}');
		insert into party_email(party_id,address,label,is_primary) values
			('${lead}','lead@example.test','work',true), ('${neighbor}','neighbor@example.test','work',true);
		insert into party_phone(party_id,number,label,is_primary) values
			('${lead}','+12025550141','work',true), ('${neighbor}','+12025550142','work',true);
		insert into candidate_email_check(email,status,provider,checked_at) values
			('lead@example.test','verified','fixture','2026-12-20');
		insert into specialty values ('example-dental','Dental'), ('example-optometry','Optometry');
		insert into party_specialty(person_id,specialty) values
			('${lead}','example-dental'), ('${neighbor}','example-optometry');
		set engine.job = '';
		set engine.user_id = '${a}';
		insert into candidate(source,source_key,source_row,name,qualification,status,promoted_party_id)
			select 'fixture',id::text,'{"street_address":"1 Example Plaza","city":"Example Inlet"}',name,'Matched','promoted',id
			from party where id in ('${lead}','${neighbor}');
		with run as (
			insert into territory_radar_run(run_key,collector_version,started_at,finished_at,request_hash,items_received)
			values (gen_random_uuid(),'example','2026-12-27T16:00Z','2026-12-27T17:00Z',repeat('a',64),2) returning id
		)
		insert into territory_radar_item(id,fingerprint,story_key,source_id,first_run_id,last_run_id,
			external_id,corridor,market_id,jurisdiction,category,stage,signal_tier,confidence,relevance,
			title,summary,source_url,source_name,published_at,detected_at,updated_at)
		select s.id,repeat(s.key,64),repeat('a',64),'civicclerk-escambiacofl',run.id,run.id,
			s.key,'pensacola','${market}','Example Inlet',s.category,'filed',2,'official',70,
			s.title,s.summary,s.url,'Example permits',s.at,s.at,s.at
		from run cross join (values
			('${first}'::uuid,'b','other','Example commercial site plan filed','Parcel application',
				'https://permits.example.test/parcel','2026-12-19T15:00Z'::timestamptz),
			('${filing}','c','medical','Silver Finch Dental files a site plan for a clinic',
				'Permitted use: Dental. Delivery 2027-06-01.','${filingUrl}','2026-12-27T15:00Z')
		) s(id,key,category,title,summary,url,at)`);
	async function get(path: string, user = "joe") {
		const [status, body] = await door.save({ user }, path, {}, "GET");
		assert.equal(status, 200, path);
		return body;
	}
	async function detail(user = "joe") {
		const host = record((await get(`leads?lead_id=${lead}`, user)).detail);
		assert.equal(host.party_id, lead);
		return host.insight;
	}
	return { ...door, a, lead, neighbor, first, filing, get, detail };
}

function assertFiling(
	value: unknown,
	id: string,
	kind: "public_research" | "local_context" = "local_context",
	day = "2026-12-27",
) {
	assert.ok(isRecordInsight(value));
	assert.equal(value.kind, kind);
	assert.equal(value.source_id, id);
	assert.equal(value.priority, kind === "local_context" ? 5 : 3);
	assert.equal(value.date_basis, "published");
	assert.equal(value.event_date.slice(0, 10), day);
	assert.partialDeepStrictEqual(value.evidence, {
		radar_item_id: id,
		radar_stage: "filed",
		source_url: filingUrl,
	});
	if (kind === "public_research")
		assert.equal(value.headline, "Possible practice match");
	else {
		assert.equal(
			value.headline,
			"Local context · Medical · Radar stage: Filed",
		);
		assert.equal(value.link_reason, "Market and medical use match");
	}
}

test("S05 only the dental filing supports the story and a current practice copy outranks it", async (t) => {
	const { db, get, lead, neighbor, filing, detail } = await dentalStory(t);
	const stories = rows((await get("territory-radar")).items);
	assert.equal(stories.length, 1);
	const match = record(stories[0]?.live_matches);
	assert.deepEqual(match.conflicts, []);
	assert.deepEqual(
		rows(match.targets).map((row) => row.id),
		[lead],
	);
	assert.equal(
		record((await get(`leads/${neighbor}`)).detail).insight,
		undefined,
	);
	const local = await detail();
	assert.equal(record(local).opener_prompt, recordInsightOpeners.local_context);
	await db.query(`insert into candidate_signal(candidate_id,source_id,signal_kind,signal_date,summary,source_url,payload)
		select c.id,'territory-radar','practice_location_added','2026-12-27',i.title,i.source_url,
			jsonb_build_object('radar_item_id',i.id,'fingerprint',i.fingerprint,'corridor',i.corridor,'stage',i.stage)
		from candidate c cross join territory_radar_item i where c.promoted_party_id='${lead}' and i.id='${filing}'`);
	const practice = await detail();
	await db.query(
		`update territory_radar_item set fingerprint=repeat('f',64) where id='${filing}'`,
	);
	const stale = await detail();
	await t.test("local", () => assertFiling(local, filing));
	await t.test("practice", () =>
		assertFiling(practice, filing, "public_research"),
	);
	await t.test("stale fingerprint leaves only local context", () =>
		assertFiling(stale, filing),
	);
});

for (const [reason, change, target] of [
	["rumor", "confidence='rumor'"],
	[
		"wrong use",
		"category='retail', title='Example shop site plan filed', summary='Permitted use: Retail.'",
	],
	["unsafe URL", "source_url='http://permits.example.test/unsafe'"],
	["tracking /go/ URL", "source_url='https://permits.example.test/go/abc1234'"],
	[
		"nested tracking /go/ URL",
		"source_url='https://permits.example.test/r/go/abc1234'",
	],
	[
		"tracking /go/ link in source_name",
		"source_name='Example permits https://go.example.test/go/abc1234'",
	],
	["withdrawn", "stage='withdrawn'"],
	["city without a matching market or corridor", "market_id=null"],
	["Nov 28 Central", "published_at='2026-11-29T05:59:59Z'"],
	["Dec 29 Central", "published_at='2026-12-29T06:00Z'"],
	["future instant today", "published_at='2026-12-28T18:00:01Z'"],
	[
		"late delivery",
		"summary='Permitted use: Dental. Delivery 2030-06-01.'",
		"timed",
	],
	[
		"older conflicting filing",
		"summary='Permitted use: Retail.', published_at='2026-11-10', detected_at='2026-11-10', updated_at='2026-11-10'",
		"first",
	],
	[
		"withdrawal on the other filing",
		"summary='Application withdrawn'",
		"first",
	],
] as const) {
	test(`S05 no local evidence or Radar reason for ${reason}`, async (t) => {
		const { db, lead, first, filing, get, detail } = await dentalStory(t);
		if (target === "timed")
			await db.query(
				`update party_role set estimated_lease_on='2029-01-01', lease_estimate_source='Example lease' where party_id='${lead}'`,
			);
		await db.query(`update territory_radar_item set ${change} where id=$1`, [
			target === "first" ? first : filing,
		]);
		assert.equal(await detail(), undefined);
		const board = await get("leads");
		assert.equal(onlyLead(board.leads, lead).insight_source_id, undefined);
		for (const list of [
			board.suggested_targets,
			(await get("leads/call-list")).items,
		]) {
			for (const call of rows(list).filter((row) => row.party_id === lead)) {
				assert.notEqual(call.reason_kind, "territory_radar_signal");
				assert.equal(call.insight, undefined);
			}
		}
	});
}

test("S05 Nov 29 Central qualifies and a story dismissal is private to A", async (t) => {
	const { db, a, lead, first, filing, get, detail } = await dentalStory(t);
	await db.query(
		`update territory_radar_item set published_at='2026-11-29T06:00Z' where id='${filing}'`,
	);
	const before = await detail();
	await db.query(`insert into territory_radar_partner_state(item_id,user_id,state,updated_at) values
		('${filing}','${a}','watching','2026-12-27T18:00Z'), ('${first}','${a}','dismissed','2026-12-28T17:00Z')`);
	assert.equal(await detail(), undefined);
	assert.ok(
		!rows((await get("leads/call-list")).items).some(
			(row) => row.party_id === lead,
		),
	);
	assertFiling(await detail("dell"), filing, "local_context", "2026-11-29");
	assertFiling(before, filing, "local_context", "2026-11-29");
});

type Story = Awaited<ReturnType<typeof dentalStory>>;

async function addRequests(
	{ db, writerUrl, a }: Story,
	seenBy: string | null = a,
) {
	const inquiry = randomUUID();
	const seen = randomUUID();
	const post = randomUUID();
	const organic = randomUUID();
	const ad = randomUUID();
	await db.query(`
		insert into social_account(id,platform,owner_party_id,handle) values ('${a}','facebook','${a}','example');
		insert into post(id,social_account_id,platform,format,scheduled_at,status,published_at,platform_post_id) values
			('${post}','${a}','facebook','text','2026-12-15','published','2026-12-15T15:00Z','101'),
			('${organic}','${a}','facebook','text','2026-12-16','published','2026-12-16T15:00Z','102');
		insert into ad(id,created_by_user_id,post_id,name) values ('${ad}','${a}','${post}','Example audit');
		insert into tracked_link(code,post_id,destination,offer,ad_id) values
			('audit01','${post}','https://go.example.test/inquire/audit01','lease_timeline_audit','${ad}'),
			('sites01','${organic}','https://go.example.test/inquire/sites01','site_benchmark',null);
		alter table marketing_inquiry alter column received_at set default '2026-12-23T15:00Z'`);
	const input = { name: "Silver Finch Dental", email: "lead@example.test" };
	assert.equal(
		await recordInquiry(
			writerUrl,
			{
				submission_id: inquiry,
				code: "audit01",
				input: { ...input, phone: "+12025550141" },
			},
			null,
		),
		"recorded",
	);
	await db.query(
		"alter table marketing_inquiry alter column received_at set default '2026-12-24T15:00Z'",
	);
	assert.equal(
		await recordInquiry(
			writerUrl,
			{ submission_id: seen, code: "sites01", input },
			null,
		),
		"recorded",
	);
	if (seenBy !== null)
		await db.query(`insert into marketing_inquiry_seen(inquiry_id,seen_by_user_id,seen_at)
		values ('${seen}','${seenBy}','2026-12-24T16:00Z')`);
	return { inquiry, seen };
}

function onlyLead(list: unknown, lead: string) {
	const matches = rows(list).filter((row) => row.party_id === lead);
	assert.equal(matches.length, 1);
	return record(matches[0]);
}

for (const reason of [
	"territory_radar_signal",
	"overdue_next_step",
	"new_inquiry",
] as const) {
	test(`S06 Board, List, detail, Calls and Home agree behind 101 newer filings: ${reason}`, async (t) => {
		const story = await dentalStory(t);
		const { db, a, lead, neighbor, filing, get } = story;
		await db.query(`insert into territory_radar_item(fingerprint,story_key,source_id,first_run_id,last_run_id,
			external_id,corridor,jurisdiction,category,stage,signal_tier,confidence,relevance,
			title,summary,source_url,source_name,published_at,detected_at,updated_at)
			select repeat(md5(n::text),2),repeat(md5(n::text),2),source_id,first_run_id,last_run_id,
				n::text,'mobile','Example Bay','medical','filed',1,'official',99,
				'Other clinic permit '||n,'Medical site plan filed','https://permits.example.test/other/'||n,source_name,
				'2026-12-28T15:00Z','2026-12-28T15:00Z','2026-12-28T15:00Z'
			from territory_radar_item cross join generate_series(1,101) n where id='${filing}'`);
		if (reason === "overdue_next_step")
			await db.query(`insert into next_step(party_id,what,due_on,owner_party_id)
			values ('${lead}','Example follow-up','2026-12-28','${a}')`);
		const requests =
			reason === "new_inquiry" ? await addRequests(story) : undefined;
		const winner = requests?.inquiry ?? filing;
		const board = await get("leads?workspace=leads");
		const list = await get("leads");
		const detail = record((await get(`leads?lead_id=${lead}`)).detail);
		const direct = await get("leads/call-list");
		const boot = record(
			(await get("home/boot"))["/api/engine/leads/call-list"],
		);
		const calls = [board.suggested_targets, direct.items, boot.items].map(
			(items) => {
				assert.ok(!rows(items).some((row) => row.party_id === neighbor));
				return onlyLead(items, lead);
			},
		);
		if (requests) {
			assert.equal(record(detail.inquiry).id, requests.seen);
			assert.equal(record(detail.inquiry).seen, true);
			for (const call of calls)
				assert.equal(
					call.reason_summary,
					"Unseen inquiry: Lease timeline audit",
				);
		}
		for (const call of calls) {
			assert.equal(call.reason_kind, reason);
			if (reason === "territory_radar_signal")
				assert.equal(record(call.radar_signal).source_url, filingUrl);
		}
		if (reason === "territory_radar_signal")
			assert.equal(record(calls[0]?.radar_signal).item_id, filing);
		assert.deepEqual(boot, direct);
		for (const workspace of [board, list]) {
			assert.equal(onlyLead(workspace.leads, lead).insight_source_id, winner);
			assert.equal(
				onlyLead(workspace.leads, neighbor).insight_source_id,
				undefined,
			);
		}
		const standalone = record((await get(`leads/${lead}`)).detail);
		for (const host of [detail, standalone, ...calls]) {
			assert.ok(isRecordInsight(host.insight));
			assert.equal(host.insight.source_id, winner);
			if (requests)
				assert.partialDeepStrictEqual(host.insight, {
					kind: "inquiry",
					unseen: true,
					evidence: { offer: { slug: "lease_timeline_audit" } },
				});
			else assertFiling(host.insight, filing);
		}
	});
}

test("S06 a conflicting unseen request cannot lend its unseen label to the seen offer", async (t) => {
	const story = await dentalStory(t);
	const { seen } = await addRequests(story);
	const { db, neighbor, lead, get, detail } = story;
	await db.query(`insert into party_phone(party_id,number,label,is_primary) values ('${neighbor}','+12025550141','mobile',false);
		insert into next_step(party_id,what,due_on,owner_party_id) values ('${lead}','Example step','2026-12-27','${story.a}')`);
	assert.partialDeepStrictEqual(await detail(), {
		kind: "inquiry",
		source_id: seen,
		unseen: false,
	});
	for (const items of [
		(await get("leads")).suggested_targets,
		(await get("leads/call-list")).items,
	]) {
		const call = onlyLead(items, lead);
		assert.equal(call.reason_kind, "overdue_next_step");
		assert.doesNotMatch(String(call.reason_summary), /unseen/i);
		assert.partialDeepStrictEqual(call.insight, {
			source_id: seen,
			unseen: false,
		});
	}
});

test("S02/S06 a newer inquiry marked seen by partner B keeps older unread inquiry I winning for owner A", async (t) => {
	const story = await dentalStory(t);
	const { inquiry, seen } = await addRequests(story, null);
	const { lead, get, detail, save } = story;
	const [seenStatus] = await save(
		{ user: "dell" },
		`marketing/inquiries/${seen}/seen`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(seenStatus, 200);
	assert.partialDeepStrictEqual(await detail("joe"), {
		kind: "inquiry",
		source_id: inquiry,
		unseen: true,
		evidence: { offer: { slug: "lease_timeline_audit" } },
	});
	// Ownership restriction stays viewer-specific: partner B still gets no personal copy of A's inquiry.
	assert.partialDeepStrictEqual(await detail("dell"), {
		kind: "local_context",
		source_id: story.filing,
	});
	assert.equal(record(await detail("dell")).opener_prompt, undefined);
	const detailBody = record((await get(`leads?lead_id=${lead}`, "joe")).detail);
	assert.equal(record(detailBody.inquiry).id, seen);
	assert.equal(record(detailBody.inquiry).seen, true);
	for (const items of [
		(await get("leads", "joe")).suggested_targets,
		(await get("leads/call-list", "joe")).items,
		record((await get("home/boot", "joe"))["/api/engine/leads/call-list"])
			.items,
	]) {
		const call = onlyLead(items, lead);
		assert.equal(call.reason_kind, "new_inquiry");
		assert.equal(call.reason_summary, "Unseen inquiry: Lease timeline audit");
		assert.partialDeepStrictEqual(call.insight, {
			kind: "inquiry",
			source_id: inquiry,
			unseen: true,
			evidence: { offer: { slug: "lease_timeline_audit" } },
		});
	}
});

test("S03/S10 a refused phone as another due lead's sole route is excluded before ranking while non-refused due work survives insight failure", async (t) => {
	const story = await dentalStory(t);
	const { inquiry } = await addRequests(story);
	const { db, a, lead, neighbor, get, save } = story;
	const cleanLead = randomUUID();
	for (const [action, revision] of [
		["claim", 0],
		["opt_out", 1],
	] as const) {
		const [status] = await save(
			{ user: "joe" },
			`marketing/inquiries/${inquiry}/response`,
			{ idempotency_key: randomUUID(), revision, action },
		);
		assert.equal(status, 200);
	}
	await db.query(`
		delete from party_email where party_id = '${neighbor}';
		update party_phone set number = '+12025550141' where party_id = '${neighbor}';
		insert into next_step(party_id, what, due_on, owner_party_id)
			values ('${neighbor}', 'Due step on refused phone', '2026-12-28', '${a}');
		insert into party(id, kind, name, city, how_found)
			values ('${cleanLead}', 'person', 'Example Clean Due Lead', 'Example Inlet', 'referral');
		insert into party_role(party_id, role, stage, owner_user_id)
			values ('${cleanLead}', 'lead', 'opportunity', '${a}');
		insert into party_phone(party_id, number, label, is_primary)
			values ('${cleanLead}', '+12025550149', 'work', true);
		insert into next_step(party_id, what, due_on, owner_party_id)
			values ('${cleanLead}', 'Due step on clean lead', '2026-12-28', '${a}')`);
	async function checkLists(expectNoInsight = false) {
		for (const items of [
			(await get("leads")).suggested_targets,
			(await get("leads/call-list")).items,
			record((await get("home/boot"))["/api/engine/leads/call-list"]).items,
		]) {
			const list = rows(items);
			assert.ok(
				!list.some((row) => row.party_id === lead || row.party_id === neighbor),
				"opted-out lead and lead sharing refused phone must not be ranked",
			);
			const clean = onlyLead(list, cleanLead);
			assert.equal(clean.reason_kind, "overdue_next_step");
			if (expectNoInsight) assert.equal(clean.insight, undefined);
		}
	}
	await checkLists(false);
	await db.query(
		"revoke execute on function post_day_7(timestamptz) from public, engine_reader",
	);
	await checkLists(true);
});
