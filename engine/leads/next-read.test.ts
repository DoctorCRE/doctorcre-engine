import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, readerUrl, save } = doorTest();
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

test("suggested targets come from recorded lead dates and active Territory Radar items", async () => {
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
			('${nearby}', 'company', 'Example Nearby Lead', 'referral', 'Harbor City'),
			('${leasing}', 'company', 'Example Leasing Lead', 'referral', null);
		insert into party_role (party_id, role, stage, estimated_lease_on, lease_estimate_source) values
			('${nearby}', 'lead', 'new', null, null),
			('${leasing}', 'lead', 'new', '${leaseOn}', 'Example source');
		insert into party_email (party_id, address, label, is_primary) values
			('${nearby}', 'nearby@example.test', 'work', true),
			('${leasing}', 'leasing@example.test', 'work', true);
		with posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2027-01-04T02:00Z', '2027-01-04T02:40Z', repeat('c', 64), 2)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, published_at, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(entry.letter, 64), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.letter, 'pensacola', 'Harbor City', 'medical', entry.stage, 1,
			'official', entry.relevance, entry.title, 'Sample development', 'https://records.example.test/example',
			'Example County', '2027-01-03T00:00:00Z', '2027-01-04T02:10:00Z', now()
		from posted cross join (values
			('${clinic}'::uuid, 'd', 'filed', 60, 'Clinic on Harbor Road'),
			('${withdrawn}'::uuid, 'e', 'withdrawn', 99, 'Withdrawn clinic')
		) entry (id, letter, stage, relevance, title);
		commit;`);
	const target = { practice_name: null, specialty: null, market: null };
	assert.deepEqual(await suggestedTargets(), [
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
			reason_summary: `Estimated lease window ${leaseOn}`,
			radar_signal: null,
		},
		{
			...target,
			lead_id: nearby,
			party_id: nearby,
			name: "Example Nearby Lead",
			city: "Harbor City",
			stage: "new",
			stage_label: "New",
			owner: null,
			reason_kind: "territory_radar_signal",
			reason_summary: "Territory Radar (medical): Clinic on Harbor Road",
			radar_signal: {
				item_id: clinic,
				title: "Clinic on Harbor Road",
				category: "medical",
				corridor: "pensacola",
				source_url: "https://records.example.test/example",
				published_at: "2027-01-03T00:00:00+00:00",
			},
		},
	]);
	const radar = (await callList()).find(({ lead_id }) => lead_id === nearby);
	assert.deepEqual(radar?.radar_signal, {
		title: "Clinic on Harbor Road",
		source_url: "https://records.example.test/example",
	});
	await db.query(
		"update territory_radar_item set source_url = $1 where id = $2",
		["https://sample-user@records.example.test/example", clinic],
	);
	assert.equal(
		(await callList()).find(({ lead_id }) => lead_id === nearby)?.radar_signal,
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
		assert.equal(
			target?.reason_summary,
			"Lead from email · emailed 2026-12-03",
		);
		const board = (await suggestedTargets()).find(
			({ lead_id }) => lead_id === emailed,
		);
		assert.equal(board?.reason_summary, "Lead from email · emailed 2026-12-03");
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
