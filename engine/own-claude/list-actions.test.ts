import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { credential, digest } from "./grants.ts";

const issuer = "https://app.example.test";
const resource = "https://engine.example.test/mcp";
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const leaseDeal = id(3);
const otherDeal = id(4);
const lead = id(5);
const message = id(6);
const playbook = id(7);
const mailPlaybook = id(8);
const vendor = id(9);
const dellMessage = id(10);
const mcpResult = z.object({
	result: z.object({ structuredContent: z.record(z.string(), z.unknown()) }),
});

test("Own Claude lists record actions it can take and hands off the rest", async (t) => {
	const { db, setup, cleanup, request, connectionString } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into phase (slug, label)
		select p, p from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) p on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		select seed_knowledge_workflows();
		insert into knowledge_topic (slug, label) values
			('catch_me_up', 'Example catch-up'), ('client_website', 'Example website'),
			('email_reply', 'Example reply'), ('lead_outreach', 'Example lead outreach')
		on conflict do nothing;
		insert into deal (id, name, owner_user_id, kind) values
			('${leaseDeal}', 'Example routed lease', '${joe}', 'lease'),
			('${otherDeal}', 'Example routed other', '${joe}', null);
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${lead}', 'person', 'Example Lead', 'referral'), ('${vendor}', 'company', 'Example Vendor', null);
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into activity (id, kind, happened_at) values
			('${message}', 'email', '2026-03-01T16:00Z'), ('${dellMessage}', 'email', '2026-03-02T16:00Z');
		insert into email (activity_id, message_id, sender, sender_name, subject, body, conversation_id) values
			('${message}', 'joe@example.test', 'host@example.test', 'Example Host', 'Example', 'Example.', '${message}'),
			('${dellMessage}', 'dell@example.test', 'host@example.test', 'Example Host', 'Example', 'Example.', '${dellMessage}');
		insert into email_mailbox (activity_id, user_id) values ('${message}', '${joe}'), ('${dellMessage}', '${dell}');
		insert into activity_about (activity_id, party_id) values ('${message}', '${lead}'), ('${dellMessage}', '${lead}');
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt") values
			('example-joe', '${joe}', 'Example Joe', 'joe@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt") values
			('example-joe', 'example-joe', 'google', 'example-joe', now(), now());
		commit;`);
	await db.query("select set_config('engine.user_id', $1, false)", [joe]);
	const decide = (item: string, from: string, to: string) =>
		db.query(
			`select from decide_knowledge_revision($1, 1, $2, $3,
				case when $3 = 'approved' then date '2000-01-01' end,
				case when $3 = 'approved' then date '2000-01-01' end)`,
			[item, from, to],
		);
	const approve = async (item: string) => {
		await decide(item, "draft", "proposed");
		await decide(item, "proposed", "approved");
	};
	const {
		rows: [workflow],
	} = await db.query<{ id: string }>(
		"select id from workflow where deal_kind = 'lease' and selector = 'standard'",
	);
	assert.ok(workflow);
	await approve(workflow.id);
	for (const [item, title, topics] of [
		[playbook, "Example deal files", ["client_website", "catch_me_up"]],
		[mailPlaybook, "Example mailbox", ["email_reply", "lead_outreach"]],
	] as const) {
		await db.query(
			"insert into knowledge_item (id, kind) values ($1, 'playbook')",
			[item],
		);
		await db.query(
			"insert into knowledge_revision (item_id, title, notes) values ($1, $2, 'Example notes')",
			[item, title],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) select $1, 1, unnest($2::text[])",
			[item, topics],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example source')",
			[item],
		);
		await approve(item);
	}

	const token = async (scopes: string[]) => {
		const access = credential();
		const grant = crypto.randomUUID();
		await db.query(
			`insert into doctorcre_auth.claude_grant
			(id, partner_id, client_id, client_name, callback, issuer, resource, scopes, created_at, expires_at)
			values ($1, $2, 'example', 'Example client', 'https://example.test/callback',
				$3, $4, $5, now(), now() + interval '30 days')`,
			[grant, joe, issuer, resource, scopes],
		);
		await db.query(
			`insert into doctorcre_auth.claude_token
			(digest, grant_id, grant_expires_at, kind, created_at, expires_at)
			select $1, id, expires_at, 'access', now(), now() + interval '5 minutes' from doctorcre_auth.claude_grant where id = $2`,
			[digest(access), grant],
		);
		return access;
	};
	const reader = await token(["mcp:read"]);
	const proposer = await token(["mcp:read", "mcp:propose"]);
	const rpc = async (method: string, params: object, access: string) => {
		const response = await request(
			{ job: "fixture" },
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${access}`,
					Accept: "application/json, text/event-stream",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			},
			{
				PARTNER_AUTH_DATABASE: { connectionString },
				PARTNER_APP_ORIGIN: issuer,
				OWN_CLAUDE_RESOURCE: resource,
			},
		);
		assert.equal(response.status, 200);
		return response.json();
	};
	const invoke = async (name: string, args: object, access = reader) =>
		mcpResult.parse(await rpc("tools/call", { name, arguments: args }, access))
			.result.structuredContent;
	const files =
		"Claude can't open DoctorCRE files or create drafts through this connection. Ask Doc can build the client website on the signed-in DoctorCRE screen.";

	await t.test(
		"a read-only connection is handed off for saves and files",
		async () => {
			assert.deepEqual(
				await invoke("list_actions", { kind: "deal", id: leaseDeal }),
				{
					status: "ok",
					record: { kind: "deal", id: leaseDeal },
					actions: [
						{
							item_id: playbook,
							version: 1,
							title: "Example deal files",
							launch: { kind: "deal", skill: "catch_me_up" },
							tools: ["get_deal", "recent_activity"],
						},
					],
					handoffs: [
						{
							item_id: playbook,
							version: 1,
							title: "Example deal files",
							launch: { kind: "deal", skill: "client_website" },
							reason: files,
							href: `${issuer}/doc-chats?deal=${leaseDeal}&skill=client_website`,
						},
						{
							item_id: workflow.id,
							version: 1,
							title: "Standard lease workflow",
							launch: { kind: "deal", workflow: "deal_follow_up" },
							reason:
								"This Claude connection can read but not propose saves. Ask Doc can prepare the follow-up on the signed-in deal.",
							href: `${issuer}/doc-chats?deal=${leaseDeal}&workflow=deal_follow_up`,
						},
					],
				},
			);
		},
	);

	await t.test(
		"a proposing connection proposes only the deal's own workflow",
		async () => {
			const lease = await invoke(
				"list_actions",
				{ kind: "deal", id: leaseDeal },
				proposer,
			);
			assert.partialDeepStrictEqual(lease, {
				actions: [
					{ launch: { kind: "deal", skill: "catch_me_up" } },
					{
						item_id: workflow.id,
						launch: { kind: "deal", workflow: "deal_follow_up" },
						tools: ["get_deal", "propose_save"],
					},
				],
			});
			const other = await invoke(
				"list_actions",
				{ kind: "deal", id: otherDeal },
				proposer,
			);
			assert.ok(Array.isArray(other.actions) && Array.isArray(other.handoffs));
			assert.ok(
				![...other.actions, ...other.handoffs].some(
					({ launch }) => "workflow" in launch,
				),
			);
		},
	);

	await t.test(
		"a playbook never invents a mailbox write and leads route to Ask Doc",
		async () => {
			assert.deepEqual(
				await invoke("list_actions", { kind: "email", id: message }, proposer),
				{
					status: "ok",
					record: { kind: "email", id: message },
					actions: [],
					handoffs: [],
				},
			);
			assert.deepEqual(
				(await invoke("list_actions", { kind: "lead", id: lead })).handoffs,
				[
					{
						item_id: mailPlaybook,
						version: 1,
						title: "Example mailbox",
						launch: { kind: "lead", skill: "lead_outreach" },
						reason:
							"Claude can't open DoctorCRE files or create drafts through this connection. Ask Doc can draft the outreach on the signed-in DoctorCRE screen.",
						href: `${issuer}/doc-chats?lead=${lead}`,
					},
				],
			);
		},
	);

	await t.test(
		"a missing or unreadable record gets no actions or handoffs",
		async () => {
			for (const record of [
				{ kind: "deal", id: id(99) },
				{ kind: "lead", id: id(99) },
				{ kind: "lead", id: vendor },
				{ kind: "vendor", id: joe },
				{ kind: "email", id: id(99) },
				{ kind: "email", id: dellMessage },
			])
				assert.deepEqual(
					await invoke("list_actions", record, proposer),
					{ status: "not_found" },
					JSON.stringify(record),
				);
			assert.deepEqual(
				await invoke("list_actions", { kind: "vendor", id: vendor }, proposer),
				{
					status: "ok",
					record: { kind: "vendor", id: vendor },
					actions: [],
					handoffs: [],
				},
			);
		},
	);

	await t.test("fact lookups carry no action routing or coaching", async () => {
		const deal = await invoke("get_deal", { deal_id: leaseDeal }, proposer);
		assert.equal(deal.status, "ok");
		const found = await invoke("find", { query: "Example routed" }, proposer);
		for (const result of [deal, found])
			for (const key of ["actions", "handoffs", "guidance", "launches"])
				assert.ok(!(key in result), key);
	});

	await t.test("rejects unsupported records without echoing them", async () => {
		for (const args of [
			{ kind: "client", id: leaseDeal },
			{ kind: "deal", id: "do not echo" },
			{ kind: "deal" },
			{ kind: "deal", id: leaseDeal, extra: true },
		])
			assert.deepEqual(await invoke("list_actions", args), {
				status: "error",
				code: "invalid_input",
			});
	});
});
