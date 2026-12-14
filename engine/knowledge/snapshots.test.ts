import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { Hono } from "hono";
import pg from "pg";
import { z } from "zod";
import type { NextSaveEnv } from "../next-door.ts";
import { runNextSave, type Stamp } from "../next-save.ts";
import { SESSION_COOKIE, withPartnerAuth } from "../partner-auth.ts";
import type { DatabaseEnv } from "../reader.ts";
import { approveOnSharedMail, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";
import { playbookSnapshots } from "./snapshots.ts";

const door = doorTest();
const { db } = door;
const joe = randomUUID();
const dell = randomUUID();
const deal = randomUUID();
const otherDeal = randomUUID();
const client = randomUUID();
const market = randomUUID();
const versioned = z.object({ item_id: z.uuid(), version: z.number() });
const preview = z.object({ snapshot_id: z.uuid(), content: z.string() });
const snapshots = `deals/${deal}/playbook-snapshots`;

before(async () => {
	await door.setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example one', null), ('${dell}', 'person', 'Example two', null),
			('${client}', 'company', 'Example client', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into phase (slug, label) select p, p from unnest(array[
			'pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed']) p;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'), ('other', 'Other');
		select seed_knowledge_workflows();
		insert into market (id, name) values ('${market}', 'Example metro');
		insert into deal (id, kind, name, owner_user_id) values
			('${deal}', 'lease', 'Example deal', '${joe}'),
			('${otherDeal}', 'lease', 'Example other deal', '${dell}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into role (slug, label) values ('client_contact', 'Client contact');
		set engine.job = '';
		set engine.user_id = '${joe}';
	`);
	const { rows: workflows } = await db.query<{ id: string }>(
		"select id from workflow",
	);
	for (const { id } of workflows) await approve(id, 1);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
});
after(door.cleanup);

const key = () => ({ idempotency_key: randomUUID() });
const get = (path: string, user = "joe") =>
	door.request(
		{ user },
		path,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);

async function clientCopy(dealId: string, user: string) {
	const response = await get(`deals/${dealId}`, user);
	assert.equal(response.status, 200);
	return z
		.object({
			client_copy: z.object({
				latest_released: z
					.object({
						snapshot_id: z.uuid(),
						released_at: z.iso.datetime(),
						released_by: z.string(),
					})
					.nullable(),
			}),
		})
		.parse(await response.json()).client_copy;
}
async function post(
	path: string,
	request: object,
	status: number,
	user = "joe",
) {
	const [actual, body] = await door.save({ user }, path, request);
	assert.equal(actual, status, JSON.stringify(body));
	return body;
}

async function approve(item: string, version: number, age = 0) {
	await db.query(
		"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
		[item, version],
	);
	await db.query(
		`
		select decide_knowledge_revision($1, $2, 'proposed', 'approved',
			knowledge_business_day() - $3::int, knowledge_business_day() - $3::int)
	`,
		[item, version, age],
	);
}

async function rule(
	item: string,
	version: number,
	amount: number,
	age = 0,
	hidden = false,
) {
	if (version === 1)
		await db.query(
			"insert into knowledge_item (id, kind, private_to_user_id) values ($1, 'rule_of_thumb', $2)",
			[item, hidden ? joe : null],
		);
	await db.query(
		`
		insert into knowledge_revision (item_id, title, notes, measure, unit, amount)
		values ($1, 'Example rule', 'Internal revision notes', 'space_per_operatory', 'square_feet_per_operatory', $2)
	`,
		[item, amount],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator) values ($1, $2, 'Internal locator')",
		[item, version],
	);
	await db.query(
		"insert into knowledge_scope (item_id, version, todo_key) values ($1, $2, 'representation')",
		[item, version],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, 'deal_workflow')",
		[item, version],
	);
	await approve(item, version, age);
}

test("the worker mounts the S9 market read for partner sessions", async () => {
	const response = await get(`markets/${market}/knowledge`);
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		market: { id: market, name: "Example metro" },
		observations: [],
	});
});

test("a client copy omits private, stale and internal material and keeps the exact release and its pins", async () => {
	const { rows: workflows } = await db.query<{
		id: string;
		deal_kind: string;
		selector: string;
	}>("select id, deal_kind, selector from workflow");
	const workflow = workflows.find(
		({ deal_kind, selector }) =>
			deal_kind === "lease" && selector === "standard",
	);
	assert.ok(workflow);
	preview.parse(await post(snapshots, key(), 201));
	const { rows: placements } = await db.query(
		"select todo_key, phase, position, label, common, notes from playbook_step where workflow_id = $1 and version = 1",
		[workflow.id],
	);
	const draft = versioned.parse(
		await post(
			`knowledge/${workflow.id}/revisions`,
			{
				...key(),
				version: 1,
				revision: {
					title: "Example workflow",
					notes: "Internal workflow notes",
				},
				sources: [{ locator: "Internal workflow locator" }],
				topics: ["deal_workflow"],
				steps: [
					...placements,
					{
						todo_key: "example_client_check",
						phase: "research",
						position: 99,
						label: "Check example client readiness",
						common: false,
						notes: "Internal explanation",
					},
				],
				scopes: [{ todo_key: "example_client_check", client_party_id: client }],
			},
			201,
			"dell",
		),
	);
	const checklist = z.object({
		checklist: z.object({
			phases: z.array(
				z.object({
					items: z.array(
						z.object({
							id: z.string(),
							completion_mode: z.string().optional(),
						}),
					),
				}),
			),
		}),
	});
	const items = async (path: string) =>
		checklist
			.parse(await (await get(path)).json())
			.checklist.phases.flatMap(({ items }) => items);
	assert.equal(
		(await items(`deals/${deal}`)).find(
			({ id }) => id === "example_client_check",
		),
		undefined,
	);
	await approve(workflow.id, draft.version);
	assert.deepEqual(
		(await items(`deals/${deal}`)).find(
			({ id }) => id === "example_client_check",
		),
		{ id: "example_client_check", completion_mode: "partner_checked" },
	);
	assert.equal(
		(await items(`deals/${otherDeal}`)).find(
			({ id }) => id === "example_client_check",
		),
		undefined,
	);

	const current = randomUUID();
	await rule(current, 1, 100);
	await rule(randomUUID(), 1, 700, 365);
	await rule(randomUUID(), 1, 800, 0, true);
	await db.query(
		"select write_deal_todo_skip($1, 'requirements', 'Internal skip reason')",
		[deal],
	);
	await db.query(
		`
		insert into playbook_override (deal_id, todo_key, item_id, version, amount, reason)
		values ($1, 'representation', $2, 1, 900, 'Internal override reason')
	`,
		[deal, current],
	);
	const first = preview.parse(await post(snapshots, key(), 201));
	assert.deepEqual(await clientCopy(deal, "dell"), { latest_released: null });
	assert.match(first.content, /Check example client readiness/);
	assert.match(first.content, /Space per operatory: 100 sq ft per operatory/);
	assert.doesNotMatch(first.content, /Internal|700|800|900/);
	assert.equal((await get(`${snapshots}/${first.snapshot_id}`)).status, 404);
	assert.equal(
		(
			await door.save(
				{ job: "workflow_suggestions", for_user: "joe" },
				`${snapshots}/${first.snapshot_id}/release`,
				key(),
			)
		)[0],
		404,
	);
	assert.deepEqual(
		await post(
			`deals/${otherDeal}/playbook-snapshots/${first.snapshot_id}/release`,
			key(),
			404,
		).then(({ error }) => error),
		"not_found",
	);

	const activity = randomUUID();
	await db.query(`
		with activity as (
			insert into activity (id, kind, happened_at) values ('${activity}', 'email', now()) returning id
		), message as (
			insert into email (activity_id, message_id, sender, subject, body)
			select id, 'source@example.test', 'sender@example.test', 'Example source', 'Example body' from activity
			returning activity_id
		), about as (
			insert into activity_about (activity_id, deal_id) select activity_id, '${deal}' from message
		)
		insert into email_mailbox (activity_id, user_id) select activity_id, '${joe}' from message
	`);
	const sourceOnly = randomUUID();
	await db.query(
		"insert into knowledge_item (id, kind) values ($1, 'rule_of_thumb')",
		[sourceOnly],
	);
	await db.query(
		`
		insert into knowledge_revision (item_id, title, measure, unit, amount)
		values ($1, 'Sourced number', 'space_per_operatory', 'square_feet_per_operatory', 111)
	`,
		[sourceOnly],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_workflow')",
		[sourceOnly],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, activity_id) values ($1, 1, $2)",
		[sourceOnly, activity],
	);
	await approveOnSharedMail(db, activity, () => approve(sourceOnly, 1));
	const beforeSourceChange = preview.parse(await post(snapshots, key(), 201));
	assert.match(beforeSourceChange.content, /111 sq ft/);
	await db.query("delete from email_mailbox where activity_id = $1", [
		activity,
	]);
	assert.equal(
		(
			await post(
				`${snapshots}/${beforeSourceChange.snapshot_id}/release`,
				key(),
				409,
			)
		).error,
		"preview_changed",
	);

	await rule(current, 2, 200);
	assert.equal(
		(await post(`${snapshots}/${first.snapshot_id}/release`, key(), 409)).error,
		"preview_changed",
	);
	const released = preview.parse(await post(snapshots, key(), 201));
	await post(
		`${snapshots}/${released.snapshot_id}/release`,
		key(),
		200,
		"dell",
	);
	const beforeLaterEdit = await get(`${snapshots}/${released.snapshot_id}`);
	assert.equal(beforeLaterEdit.status, 200);
	assert.equal(
		beforeLaterEdit.headers.get("content-type"),
		"text/plain; charset=utf-8",
	);
	const bytes = await beforeLaterEdit.arrayBuffer();
	assert.equal(new TextDecoder().decode(bytes), released.content);
	await rule(current, 3, 300);
	const held = preview.parse(await post(snapshots, key(), 201));
	const { latest_released } = await clientCopy(deal, "joe");
	assert.ok(latest_released);
	assert.equal(latest_released.snapshot_id, released.snapshot_id);
	assert.equal(latest_released.released_by, "dell");
	assert.deepEqual(await clientCopy(otherDeal, "dell"), {
		latest_released: null,
	});
	await post(`${snapshots}/${held.snapshot_id}/release`, key(), 200);
	assert.partialDeepStrictEqual(await clientCopy(deal, "dell"), {
		latest_released: { snapshot_id: held.snapshot_id, released_by: "joe" },
	});
	const afterLaterEdit = await get(`${snapshots}/${released.snapshot_id}`);
	assert.deepEqual(await afterLaterEdit.arrayBuffer(), bytes);
	assert.deepEqual(
		(
			await db.query(
				"select item_id, version from playbook_snapshot_revision where snapshot_id = $1 order by item_id",
				[released.snapshot_id],
			)
		).rows,
		[
			{ item_id: workflow.id, version: 2 },
			{ item_id: current, version: 2 },
		].sort((a, b) => a.item_id.localeCompare(b.item_id)),
	);
	assert.deepEqual(
		(
			await runNextSave(
				door.writerUrl,
				{
					stamp: { job: "workflow_suggestions", for_user: "joe" },
					verb: "snapshot-fixture",
					args: key(),
				},
				async (tx) => ({
					visible: (
						await tx.selectFrom("playbook_snapshot").select("id").execute()
					).length,
				}),
			)
		).visible,
		0,
	);
});

const update = z.object({
	snapshot_id: z.uuid(),
	content: z.string(),
	since: z.iso.datetime().nullable(),
	changes: z.array(
		z.object({
			section: z.string(),
			added: z.array(z.string()),
			removed: z.array(z.string()),
		}),
	),
	plan_changed: z.boolean(),
});
const refusal = async (path: string, status: number) =>
	(await post(path, key(), status)).error;
const channelsOf = (updates: string, snapshot: string) => ({
	email: `${updates}/${snapshot}/email-draft`,
	portal: `${updates}/${snapshot}/portal-release`,
});
const liveCopiesOf = async (dealId: string) =>
	(
		await db.query<{ subject_id: string }>(
			"select subject_id from portal_release where deal_id = $1 and kind = 'client_copy' and withdrawn_at is null",
			[dealId],
		)
	).rows.map(({ subject_id }) => subject_id);

/** A deal with one enrolled contact and one shared open step. */
async function sharedProgressDeal() {
	const [dealId, contact, step] = [randomUUID(), randomUUID(), randomUUID()];
	await db.query(`
		insert into deal (id, kind, name, owner_user_id) values ('${dealId}', 'lease', 'Example update deal ${dealId}', '${joe}');
		insert into party (id, kind, name) values ('${contact}', 'person', 'Example update contact');
		insert into deal_party (deal_id, party_id, role) values ('${dealId}', '${contact}', 'client_contact');
		insert into party_email (party_id, address, label) values ('${contact}', 'update-${contact}@example.test', 'work');
		insert into portal_contact (party_id, email_id) select party_id, id from party_email where party_id = '${contact}';
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values ('${dealId}', '${contact}', 'client_contact', '${joe}');
		insert into next_step (id, deal_id, what) values ('${step}', '${dealId}', 'Example pick tour dates');
		insert into portal_release (deal_id, kind, subject_id, released_by)
			values ('${dealId}', 'next_step', '${step}', '${joe}');
	`);
	const updates = `deals/${dealId}/playbook-snapshots`;
	return {
		deal: dealId,
		contact,
		step,
		updates,
		channels: (snapshot: string) => channelsOf(updates, snapshot),
		approved: async () => {
			const prepared = update.parse(await post(updates, key(), 201));
			await post(`${updates}/${prepared.snapshot_id}/release`, key(), 200);
			return prepared;
		},
	};
}

test("a change only to who can open the portal needs a fresh approval of the same text", async () => {
	const f = await sharedProgressDeal();
	const first = await f.approved();
	const other = randomUUID();
	await db.query(`
		insert into party (id, kind, name) values ('${other}', 'person', 'Example second contact');
		insert into deal_party (deal_id, party_id, role) values ('${f.deal}', '${other}', 'client_contact');
		insert into party_email (party_id, address, label) values ('${other}', 'second-${other}@example.test', 'work');
		insert into portal_contact (party_id, email_id) select party_id, id from party_email where party_id = '${other}';
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values ('${f.deal}', '${other}', 'client_contact', '${joe}');
	`);
	for (const channel of Object.values(f.channels(first.snapshot_id)))
		assert.equal(await refusal(channel, 409), "preview_changed");
	const fresh = update.parse(await post(f.updates, key(), 201));
	assert.equal(fresh.content, first.content);
	assert.deepEqual([fresh.changes, fresh.plan_changed], [[], false]);
	await post(`${f.updates}/${fresh.snapshot_id}/release`, key(), 200);
	await post(f.channels(fresh.snapshot_id).portal, key(), 200);
	assert.deepEqual(await liveCopiesOf(f.deal), [fresh.snapshot_id]);
});

test("a new sign-in mailbox for an enrolled contact voids the approval on both channels", async () => {
	const f = await sharedProgressDeal();
	const { snapshot_id } = await f.approved();
	await db.query(
		"update party_email set address = 'moved-' || address where party_id = $1",
		[f.contact],
	);
	for (const channel of Object.values(f.channels(snapshot_id)))
		assert.equal(await refusal(channel, 409), "preview_changed");
});

test("the email draft never carries a deal name the partners did not review", async () => {
	const f = await sharedProgressDeal();
	const { snapshot_id, content } = await f.approved();
	await db.query(
		"update deal set name = 'INTERNAL lender label' where id = $1",
		[f.deal],
	);
	assert.deepEqual(await post(f.channels(snapshot_id).email, key(), 200), {
		snapshot_id,
		subject: "Progress update",
		body: content,
	});
});

test("an older approved update cannot replace a newer one in the portal", async () => {
	const f = await sharedProgressDeal();
	const older = await f.approved();
	await db.query(
		"update next_step set what = 'Example pick two tour dates' where id = $1",
		[f.step],
	);
	const newer = await f.approved();
	await post(f.channels(newer.snapshot_id).portal, key(), 200);
	assert.equal(
		await refusal(f.channels(older.snapshot_id).portal, 409),
		"preview_changed",
	);
	assert.deepEqual(await liveCopiesOf(f.deal), [newer.snapshot_id]);
});

test("overlapping portal releases across a source change leave one live copy", async () => {
	const f = await sharedProgressDeal();
	const prior = await f.approved();
	await post(f.channels(prior.snapshot_id).portal, key(), 200);
	await db.query(
		"update next_step set what = 'Example confirm tour dates' where id = $1",
		[f.step],
	);
	const first = await f.approved();
	const waiting = async (request: Promise<unknown>, count: number) => {
		let settled = false;
		const finish = () => {
			settled = true;
		};
		void request.then(finish, finish);
		while (!settled) {
			const { rows } = await db.query<{ waiting: number }>(
				"select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
			);
			if ((rows[0]?.waiting ?? 0) >= count) return true;
		}
		return false;
	};
	const locker = new pg.Client({
		connectionString: door.connectionString,
		options: "-c search_path=next",
	});
	await locker.connect();
	const pending: ReturnType<typeof door.save>[] = [];
	try {
		await locker.query("begin");
		await locker.query(
			"select from portal_release where deal_id = $1 and kind = 'client_copy' and withdrawn_at is null for update",
			[f.deal],
		);
		const releaseFirst = door.save(
			{ user: "joe" },
			f.channels(first.snapshot_id).portal,
			key(),
		);
		pending.push(releaseFirst);
		assert.ok(
			await waiting(releaseFirst, 1),
			"the first release waits on the live copy",
		);
		await db.query(
			"update next_step set what = 'Example book tour dates' where id = $1",
			[f.step],
		);
		const second = await f.approved();
		const releaseSecond = door.save(
			{ user: "dell" },
			f.channels(second.snapshot_id).portal,
			key(),
		);
		pending.push(releaseSecond);
		assert.ok(await waiting(releaseSecond, 2), "the second release waits too");
		await locker.query("rollback");
		assert.deepEqual(
			(await Promise.all(pending)).map(([status]) => status),
			[200, 200],
		);
		assert.deepEqual(await liveCopiesOf(f.deal), [second.snapshot_id]);
	} finally {
		await locker.query("rollback");
		await Promise.allSettled(pending);
		await locker.end();
	}
});

test("a client progress update shows only shared progress, refuses duplicates and confirms each channel against current sources", async () => {
	const progressDeal = randomUUID();
	const updates = `deals/${progressDeal}/playbook-snapshots`;
	const [
		contact,
		openStep,
		doneStep,
		privateStep,
		confirmed,
		proposed,
		unshared,
	] = Array.from({ length: 7 }, () => randomUUID());
	await db.query(`
		insert into deal (id, kind, name, owner_user_id) values ('${progressDeal}', 'lease', 'Example progress deal', '${joe}');
		insert into party (id, kind, name) values ('${contact}', 'person', 'Example contact');
		insert into deal_party (deal_id, party_id, role) values
			('${progressDeal}', '${client}', 'client'), ('${progressDeal}', '${contact}', 'client_contact');
		insert into party_email (party_id, address, label) values ('${contact}', 'contact@example.test', 'work');
		insert into portal_contact (party_id, email_id)
			select party_id, id from party_email where party_id = '${contact}';
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values ('${progressDeal}', '${contact}', 'client_contact', '${joe}');
		insert into next_step (id, deal_id, what, due_on) values
			('${openStep}', '${progressDeal}', 'Example sign the tour plan', '2026-12-20');
		insert into next_step (id, deal_id, what, resolution, done_at) values
			('${doneStep}', '${progressDeal}', 'Example toured three suites', 'done', now()),
			('${privateStep}', '${progressDeal}', 'INTERNAL partner note on the lender call', 'done', now());
		insert into critical_date (id, deal_id, kind, due_on, source, note) values
			('${confirmed}', '${progressDeal}', 'lease_commencement', '2027-02-01', 'INTERNAL lender source', 'INTERNAL lender note'),
			('${unshared}', '${progressDeal}', 'lease_end', '2032-01-31', 'Example lease', null),
			('${proposed}', '${progressDeal}', 'rent_start', '2027-03-01', 'INTERNAL proposal source', 'INTERNAL partner note');
		update critical_date set status = 'open', confirmed_by_user_id = '${joe}', confirmed_at = now()
			where id in ('${confirmed}', '${unshared}');
		insert into portal_release (deal_id, kind, subject_id, released_by)
			select '${progressDeal}', kind, subject, '${joe}' from (values
				('next_step', '${openStep}'::uuid), ('next_step', '${doneStep}'),
				('critical_date', '${confirmed}'), ('critical_date', '${proposed}')) shared(kind, subject);
	`);
	const channels = (snapshot: string) => channelsOf(updates, snapshot);
	const liveCopies = () => liveCopiesOf(progressDeal);

	const first = update.parse(await post(updates, key(), 201));
	assert.match(
		first.content,
		/^Completed\n- Example toured three suites\n\nYour next steps\n- Example sign the tour plan, due Dec 20, 2026\n\nOpen questions\n- Rent starts on Mar 1, 2027: to be confirmed\n\nConfirmed dates\n- Lease starts: Feb 1, 2027\n\n/,
	);
	assert.doesNotMatch(first.content, /INTERNAL|Lease ends/);
	assert.equal(first.since, null);
	assert.equal(first.plan_changed, true);
	assert.deepEqual(
		first.changes.map(({ section, removed }) => [section, removed]),
		[
			["achievements", []],
			["next_actions", []],
			["open_questions", []],
			["confirmed_dates", []],
		],
	);
	assert.equal(
		(await post(channels(first.snapshot_id).email, key(), 404)).error,
		"not_found",
	);
	assert.equal(
		(await post(channels(first.snapshot_id).portal, key(), 404)).error,
		"not_found",
	);
	await post(`${updates}/${first.snapshot_id}/release`, key(), 200);
	assert.equal(await refusal(updates, 409), "no_material_change");

	const email = z
		.object({ snapshot_id: z.uuid(), subject: z.string(), body: z.string() })
		.parse(await post(channels(first.snapshot_id).email, key(), 200));
	assert.deepEqual(email, {
		snapshot_id: first.snapshot_id,
		subject: "Progress update",
		body: first.content,
	});
	assert.deepEqual(await liveCopies(), []);
	const shared = z
		.object({ snapshot_id: z.uuid(), release_id: z.uuid() })
		.parse(await post(channels(first.snapshot_id).portal, key(), 200));
	assert.equal(shared.snapshot_id, first.snapshot_id);
	assert.deepEqual(await liveCopies(), [first.snapshot_id]);
	assert.equal(
		(
			await door.save(
				{ job: "workflow_suggestions", for_user: "joe" },
				channels(first.snapshot_id).portal,
				key(),
			)
		)[0],
		404,
	);

	await db.query(
		"update next_step set resolution = 'done', done_at = now() where id = $1",
		[openStep],
	);
	assert.equal(
		await refusal(channels(first.snapshot_id).email, 409),
		"preview_changed",
	);
	assert.equal(
		await refusal(channels(first.snapshot_id).portal, 409),
		"preview_changed",
	);
	const second = update.parse(await post(updates, key(), 201));
	assert.ok(second.since);
	assert.equal(second.plan_changed, false);
	assert.deepEqual(second.changes, [
		{
			section: "achievements",
			added: ["Example sign the tour plan"],
			removed: [],
		},
		{
			section: "next_actions",
			added: [],
			removed: ["Example sign the tour plan, due Dec 20, 2026"],
		},
	]);
	const twin = update.parse(await post(updates, key(), 201));
	await db.query(
		"update portal_enrollment set revoked_at = now() where deal_id = $1",
		[progressDeal],
	);
	assert.equal(
		await refusal(`${updates}/${second.snapshot_id}/release`, 409),
		"preview_changed",
	);
	await db.query(
		"update portal_enrollment set revoked_at = null where deal_id = $1",
		[progressDeal],
	);
	await post(`${updates}/${second.snapshot_id}/release`, key(), 200);
	assert.equal(
		await refusal(`${updates}/${twin.snapshot_id}/release`, 409),
		"no_material_change",
	);
	await post(channels(second.snapshot_id).portal, key(), 200);
	assert.deepEqual(await liveCopies(), [second.snapshot_id]);
});

describe("released client copies", () => {
	const id = (n: number) =>
		`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
	const historyDeal = id(1);
	const anotherDeal = id(2);
	const emptyDeal = id(3);
	const previewOnlyDeal = id(4);
	const hiddenDeal = id(5);
	const origin = "https://app.example.test";
	const auth = {
		appOrigin: origin,
		connectionString: door.connectionString,
		secret: randomBytes(32).toString("hex"),
	};
	const cookies = new Map<string, string>();
	const reader = { DATABASE: { connectionString: door.readerUrl } };
	const path = (dealId = historyDeal) =>
		`/api/engine/deals/${dealId}/playbook-snapshots`;
	const ordered = [
		{
			snapshot_id: id(102),
			released_at: "2026-12-01T13:00:00.123Z",
			released_by: "dell",
		},
		{
			snapshot_id: id(101),
			released_at: "2026-12-01T13:00:00.123Z",
			released_by: "joe",
		},
		{
			snapshot_id: id(109),
			released_at: "2026-11-30T23:00:00.000Z",
			released_by: "dell",
		},
	];
	const approved = {
		snapshot_id: id(199),
		released_at: "2026-12-02T14:00:00.000Z",
		released_by: "dell",
	};
	const hidden = {
		snapshot_id: id(105),
		released_at: "2026-12-02T16:00:00.000Z",
		released_by: "dell",
	};

	before(async () => {
		await db.query(await readSchema("partner-auth.sql"));
		await db.query(`
			insert into doctorcre_auth."user"
				(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				select slug, id, 'Example Partner', slug || '@example.test', true, now(), now()
				from app_user where slug in ('joe', 'dell');
			insert into doctorcre_auth.account
				(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
				select id, id, 'google', id, now(), now() from doctorcre_auth."user";

			begin;
			set local engine.job = 'old_system';
			set local engine.user_id = '';
			insert into deal (id, kind, name, owner_user_id) values
				('${historyDeal}', 'lease', 'Example release history', '${joe}'),
				('${anotherDeal}', 'lease', 'Example unrelated history', '${joe}'),
				('${emptyDeal}', 'lease', 'Example empty history', '${joe}'),
				('${previewOnlyDeal}', 'lease', 'Example first preview', '${joe}'),
				('${hiddenDeal}', 'lease', 'Example restricted history', '${dell}');

			insert into playbook_snapshot
				(id, deal_id, prepared_by_user_id, prepared_at, content, input_hash,
					released_at, released_by_user_id)
				select snapshot_id::uuid, deal_id::uuid, '${joe}', prepared_at::timestamptz,
					'Example frozen copy' || chr(10), repeat('a', 64),
					released_at::timestamptz, released_by::uuid
				from (values
					('${id(109)}', '${historyDeal}', '2026-11-29T14:00:00Z', '2026-11-30 18:00:00-05', '${dell}'),
					('${id(101)}', '${historyDeal}', '2026-11-29T14:00:00Z', '2026-12-01 08:00:00.123-05', '${joe}'),
					('${id(102)}', '${historyDeal}', '2026-11-29T14:00:00Z', '2026-12-01 08:00:00.123-05', '${dell}'),
					('${id(103)}', '${historyDeal}', '2026-12-02T13:00:00Z', null, null),
					('${id(104)}', '${anotherDeal}', '2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', '${dell}'),
					('${hidden.snapshot_id}', '${hiddenDeal}', '2026-12-02T13:00:00Z', '${hidden.released_at}', '${dell}'),
					('${approved.snapshot_id}', '${previewOnlyDeal}', '2026-12-02T13:00:00Z', null, null)
				) copies(snapshot_id, deal_id, prepared_at, released_at, released_by);

			alter table deal enable row level security;
			create policy snapshot_history_default on deal using (true);
			create policy snapshot_history_visibility on deal as restrictive for select to engine_reader
				using (id <> '${hiddenDeal}' or knowledge_partner() = '${dell}');
			commit;
		`);
		await withPartnerAuth(auth, async ({ auth: partnerAuth }) => {
			const { internalAdapter } = await partnerAuth.$context;
			for (const slug of ["joe", "dell"]) {
				const { token } = await internalAdapter.createSession(slug);
				const signature = createHmac("sha256", auth.secret)
					.update(token)
					.digest("base64");
				cookies.set(
					slug,
					`${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`,
				);
			}
		});
	});

	function signedGet(route: string, { slug = "joe", database = true } = {}) {
		const cookie = cookies.get(slug);
		assert.ok(cookie);
		return partnerApp.request(
			`${origin}${route}`,
			{ headers: { Cookie: cookie } },
			{
				...(database && reader),
				PARTNER_AUTH_DATABASE: { connectionString: auth.connectionString },
				PARTNER_APP_ORIGIN: auth.appOrigin,
				PARTNER_AUTH_SECRET: auth.secret,
			},
		);
	}

	async function expectHistory(response: Response, snapshots: unknown[]) {
		const body = await response.json();
		assert.equal(response.status, 200, JSON.stringify(body));
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		assert.deepEqual(body, { snapshots });
	}

	test("lists only this deal's released copies, newest first with descending IDs on ties", async () => {
		await expectHistory(await signedGet(path()), ordered);

		// Compile after the HTTP assertion so the base can report the missing route.
		await using scratch = await mkdtempDisposable(
			join(tmpdir(), "snapshot-types-"),
		);
		const fixture = join(scratch.path, "snapshot-list.ts");
		const shared = fileURLToPath(
			new URL("../../shared/knowledge.ts", import.meta.url),
		);
		await writeFile(
			fixture,
			`
			import type { PlaybookSnapshotRelease, PlaybookSnapshotListItem, PlaybookSnapshotList } from ${JSON.stringify(shared)};
			const snapshots: PlaybookSnapshotListItem[] = ${JSON.stringify(ordered)};
			export const response: PlaybookSnapshotList = { snapshots };
			export const shape: { snapshots: (PlaybookSnapshotRelease & {
				released_at: string; released_by: string;
			})[] } = response;
		`,
		);
		execFileSync(process.execPath, [
			fileURLToPath(
				new URL("../../node_modules/typescript/bin/tsc", import.meta.url),
			),
			"--ignoreConfig",
			"--noEmit",
			"--strict",
			"--target",
			"esnext",
			"--module",
			"preserve",
			"--moduleResolution",
			"bundler",
			"--allowImportingTsExtensions",
			fixture,
		]);
	});

	test("lists no copies before release and lists the same snapshot after release", async () => {
		await expectHistory(await signedGet(path(emptyDeal)), []);
		await expectHistory(await signedGet(path(previewOnlyDeal)), []);
		await db.query(
			"update playbook_snapshot set released_at = $2, released_by_user_id = $3 where id = $1",
			[approved.snapshot_id, approved.released_at, dell],
		);
		await expectHistory(await signedGet(path(previewOnlyDeal)), [approved]);
	});

	test("the history route requires a direct partner stamp", async () => {
		const cases: [string, Stamp | undefined][] = [
			["no stamp", undefined],
			["job stamp", { job: "workflow_suggestions" }],
			["job acting for joe", { job: "workflow_suggestions", for_user: "joe" }],
		];
		for (const [label, stamp] of cases) {
			const router = new Hono<DatabaseEnv & NextSaveEnv>();
			router.use(async (c, next) => {
				if (stamp) c.set("stamp", stamp);
				await next();
			});
			router.route("/api/engine", playbookSnapshots);
			const response = await router.request(path(), {}, reader);
			const body = await response.text();
			assert.equal(response.status, 403, `${label}: ${body}`);
			assert.partialDeepStrictEqual(
				JSON.parse(body),
				{
					error: "AUTHORIZATION_REFUSED",
				},
				label,
			);
		}
	});

	test("history returns the same not-found refusal for malformed, absent and hidden deals", async () => {
		const notFound = z.strictObject({
			error: z.literal("not_found"),
			hint: z.literal("The requested record was not found."),
			correlation_id: z.uuid(),
		});
		for (const dealId of ["not-a-uuid", id(999), hiddenDeal]) {
			const response = await signedGet(path(dealId));
			assert.equal(response.status, 404, dealId);
			const body = await response.text();
			assert.ok(
				notFound.safeParse(JSON.parse(body)).success,
				`${dealId}: ${body}`,
			);
			for (const value of [
				hiddenDeal,
				hidden.snapshot_id,
				hidden.released_at,
				hidden.released_by,
			]) {
				assert.ok(!body.includes(value), body);
			}
		}
		await expectHistory(await signedGet(path(hiddenDeal), { slug: "dell" }), [
			hidden,
		]);
	});

	test("history rejects undeclared query fields and gives authority refusals precedence", async () => {
		const authority = {
			error: "caller_authority_field_forbidden",
			fields: ["actor"],
		};
		const refusal = z.object({
			error: z.string(),
			fields: z.array(z.string()),
		});
		const cases = [
			[
				"?limit=5",
				400,
				{ error: "unregistered_operation_fields", fields: ["limit"] },
			],
			["?actor=dell", 403, authority],
			["?limit=5&actor=dell", 403, authority],
		] as const;
		for (const [query, status, expected] of cases) {
			const response = await signedGet(`${path()}${query}`);
			const body = await response.json();
			assert.equal(
				response.status,
				status,
				`${query}: ${JSON.stringify(body)}`,
			);
			assert.deepEqual(refusal.parse(body), expected, query);
		}
		// The base deal route also refuses these fields.
		await expectHistory(await signedGet(path()), ordered);
	});

	test("history reports an unavailable read database after the partner session resolves", async () => {
		const bindings = { database: false };
		const session = await signedGet("/api/engine/whoami", bindings);
		assert.equal(session.status, 200);
		assert.partialDeepStrictEqual(await session.json(), { slug: "joe" });

		const response = await signedGet(path(), bindings);
		const body = await response.json();
		assert.equal(response.status, 503, JSON.stringify(body));
		assert.partialDeepStrictEqual(body, { error: "database_unavailable" });
	});
});
