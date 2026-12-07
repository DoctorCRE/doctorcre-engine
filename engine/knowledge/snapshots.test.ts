import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { z } from "zod";
import { runNextSave } from "../next-save.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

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
		set engine.job = '';
		set engine.user_id = '${joe}';
	`);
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
	for (const { id } of workflows) await approve(id, 1);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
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
	await approve(sourceOnly, 1);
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
