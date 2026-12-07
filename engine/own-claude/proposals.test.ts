import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { z } from "zod";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { credential, digest } from "./grants.ts";

const issuer = "https://app.example.test";
const resource = "https://engine.example.test/mcp";
const metadata =
	'Bearer resource_metadata="https://engine.example.test/.well-known/oauth-protected-resource/mcp"';
const joe = randomUUID();
const dell = randomUUID();
const deal = randomUUID();
const otherDeal = randomUUID();
const client = randomUUID();
const ordinary = randomUUID();
const followUp = randomUUID();
const foreign = randomUUID();
const call = randomUUID();
const date = randomUUID();
const payment = randomUUID();
const otherDate = randomUUID();
const otherCall = randomUUID();
const onlyFollowUp = randomUUID();
const rpcResult = z.object({
	result: z.object({
		structuredContent: z.record(z.string(), z.unknown()),
		content: z.unknown(),
	}),
});
const toolList = z.object({
	result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
});
const target = { kind: "deal", id: deal };
const note = { kind: "add_deal_note", deal_id: deal, text: "Example note" };
const proposal = (action: object = note, evidence: object[] = [target]) => ({
	request_id: randomUUID(),
	action,
	evidence,
});

test("Own Claude saves exact proposals under the originating live grant", async (t) => {
	const { db, setup, cleanup, request, connectionString } = doorTest();
	await setup();
	const authRole = `auth_${randomUUID().replaceAll("-", "")}`;
	t.after(async () => {
		await db.query(`rollback; drop role if exists ${authRole}`);
		await cleanup();
	});
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		create role ${authRole} login in role engine_partner_auth;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${client}', 'company', 'Example Client');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Office', '${joe}'), ('${otherDeal}', 'Example Office', '${dell}');
		insert into deal_party (deal_id, party_id, role) select id, '${client}', 'client' from deal;
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal}', 'closed', '2026-01-01');
		insert into activity (id, kind, happened_at, summary) values
			('${call}', 'call', '2026-01-01', 'Example call'),
			('${otherCall}', 'call', '2026-01-01', 'Other example call');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}'), ('${otherCall}', '${otherDeal}');
		alter table next_step disable trigger record_change;
		insert into next_step (id, deal_id, owner_party_id, what, call_activity_id, call_evidence_quote) values
			('${ordinary}', '${deal}', '${joe}', 'Review terms', null, null);
		alter table next_step enable trigger record_change;
		insert into next_step (id, deal_id, owner_party_id, what, call_activity_id, call_evidence_quote) values
			('${followUp}', '${deal}', '${joe}', 'Call back', '${call}', 'Please call back'),
			('${foreign}', '${deal}', '${dell}', 'Other partner step', null, null),
			('${onlyFollowUp}', '${otherDeal}', '${joe}', 'Return the call', '${otherCall}', 'Please call back');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ('${joe}', 1, '${dell}', 0.8);
		insert into commission (deal_id, gross) values ('${deal}', 1000);
		alter table commission_payment disable trigger record_change;
		insert into commission_payment (id, deal_id, amount, invoiced_on)
			values ('${payment}', '${deal}', 12.34, '2026-01-02');
		set constraints all immediate;
		alter table commission_payment enable trigger record_change;
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${date}', '${deal}', 'other', '2026-01-03', 'manual'),
			('${otherDate}', '${otherDeal}', 'other', '2026-01-03', 'manual');
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt") values
			('example-joe', '${joe}', 'Example Joe', 'joe@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt") values
			('example-joe', 'example-joe', 'google', 'example-joe', now(), now());
		commit;`);
	const authUrl = new URL(connectionString);
	authUrl.username = authRole;
	const grant = async (
		scopes = ["mcp:read", "mcp:propose"],
		age = "0 minutes",
		audience = resource,
	) => {
		const access = credential();
		const id = randomUUID();
		await db.query(
			`insert into doctorcre_auth.claude_grant
			(id, partner_id, client_id, client_name, callback, issuer, resource, scopes, created_at, expires_at)
			values ($1, $2, 'example', 'Example client', 'https://example.test/callback',
				$3, $4, $5, now() - $6::interval, now() - $6::interval + interval '720 hours')`,
			[id, joe, issuer, audience, scopes, age],
		);
		await db.query(
			`insert into doctorcre_auth.claude_token
			(digest, grant_id, grant_expires_at, kind, created_at, expires_at)
			select $1, id, expires_at, 'access', created_at, created_at + interval '5 minutes'
			from doctorcre_auth.claude_grant where id = $2`,
			[digest(access), id],
		);
		return { access, id };
	};
	const connection = await grant();
	const sendRpc = (
		message: { method: string; id?: number; params?: object },
		access = connection.access,
	) =>
		request(
			{ job: "fixture" },
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${access}`,
					Accept: "application/json, text/event-stream",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					...message,
				}),
			},
			{
				PARTNER_AUTH_DATABASE: { connectionString: authUrl.href },
				PARTNER_APP_ORIGIN: issuer,
				OWN_CLAUDE_RESOURCE: resource,
			},
		);
	const rpc = (args: unknown, access?: string) =>
		sendRpc(
			{
				id: 1,
				method: "tools/call",
				params: { name: "propose_save", arguments: args },
			},
			access,
		);
	const projection = async (response: Response) => {
		assert.equal(response.status, 200);
		const { result } = rpcResult.parse(await response.json());
		assert.deepEqual(result.content, [
			{ type: "text", text: JSON.stringify(result.structuredContent) },
		]);
		return result.structuredContent;
	};
	const invoke = async (args: unknown, access?: string) =>
		projection(await rpc(args, access));
	const error = (code: string) => ({ status: "error", code });

	const change = async (table: string, id: string) => {
		const { rows } = await db.query<{ version: number | null }>(
			"select max(id)::float8 as version from change where table_name = $1 and record = jsonb_build_object('id', $2::uuid)",
			[table, id],
		);
		return rows[0]?.version ?? null;
	};
	const ordinaryVersion = (await change("next_step", ordinary)) ?? 0;
	const followUpVersion = (await change("next_step", followUp)) ?? 0;
	const completion = {
		kind: "complete_deal_actions",
		deal_id: deal,
		ordinary_step: { next_step_id: ordinary, base_version: ordinaryVersion },
		post_call_actions: [
			{ next_step_id: followUp, base_version: followUpVersion },
		],
		outcome: "Terms reviewed",
	};
	const pay = {
		kind: "mark_paid",
		deal_id: deal,
		commission_id: payment,
		base_version: await change("commission_payment", payment),
		received_on: "2026-01-05",
	};
	const snapshot = async () =>
		(
			await db.query(`select
		(select jsonb_agg(d order by id) from deal d) deals,
		(select jsonb_agg(s order by id) from next_step s) steps,
		(select jsonb_agg(p order by id) from commission_payment p) payments,
		(select jsonb_agg(d order by id) from critical_date d) dates,
		(select count(*) from activity) activity,
		(select count(*) from change) changes,
		(select count(*) from doc_turn) turns,
		(select count(*) from save_receipt) receipts`)
		).rows;
	const before = await snapshot();
	assert.equal(ordinaryVersion, 0);
	assert.equal(pay.base_version, null);

	const proposalCount = async (grantId: string, requestId: string) =>
		(
			await db.query(
				"select id from claude_proposal where grant_id = $1 and request_id = $2",
				[grantId, requestId],
			)
		).rowCount;
	const waitForProposalLocks = async (count: number) => {
		const deadline = Date.now() + 5_000;
		while (Date.now() < deadline) {
			const {
				rows: [waiting],
			} = await db.query<{ count: number }>(
				`select count(*)::int as count from pg_stat_activity
				where datname = current_database() and pid <> pg_backend_pid()
					and wait_event_type = 'Lock' and query like '%lock_claude_proposal_grant(%'`,
			);
			if (waiting?.count === count) return;
		}
		assert.fail(`Expected ${count} proposal requests waiting on the grant`);
	};

	await t.test(
		"stores each reviewed action and resolves exact evidence without a business write",
		async () => {
			const refs = [
				target,
				{ kind: "step", id: ordinary },
				{ kind: "step", id: followUp },
				{ kind: "critical_date", id: date },
				{ kind: "payment", id: payment },
			];
			const { result } = toolList.parse(
				await (await sendRpc({ id: 1, method: "tools/list" })).json(),
			);
			assert.ok(result.tools.some(({ name }) => name === "propose_save"));
			for (const action of [
				note,
				{
					kind: "set_next_step",
					deal_id: deal,
					what: "Prepare a draft",
					due_on: null,
					seen_current_step: {
						next_step_id: ordinary,
						change_id: ordinaryVersion,
					},
					seen_call_follow_up: {
						next_step_id: followUp,
						change_id: followUpVersion,
					},
				},
				completion,
				{
					kind: "add_critical_date",
					deal_id: deal,
					kind_label: "other",
					due_on: "2026-12-01",
					source: "Partner review",
					note: "Example date",
				},
				pay,
			]) {
				const args = proposal(action, refs);
				const pending = z
					.object({
						status: z.literal("pending"),
						proposal_id: z.uuid(),
						review_url: z.string(),
						expires_at: z.iso.datetime(),
					})
					.strict()
					.parse(await invoke(args));
				assert.equal(
					pending.review_url,
					`${issuer}/claude/review/${pending.proposal_id}`,
				);
				const {
					rows: [row],
				} = await db.query("select * from claude_proposal where id = $1", [
					pending.proposal_id,
				]);
				assert.deepEqual(row.action, action);
				assert.equal(row.owner_user_id, joe);
				assert.equal(row.grant_id, connection.id);
				assert.equal(row.resource, resource);
				assert.equal(row.request_id, args.request_id);
				assert.match(row.save_key, /^[0-9a-f-]{36}$/);
				assert.equal(row.expires_at.toISOString(), pending.expires_at);
				assert.equal(row.expires_at - row.created_at, 30 * 60 * 1000);
				const href = `${issuer}/deals?deal=${deal}`;
				assert.deepEqual(row.evidence, [
					{ ...refs[0], label: "Example Office", href },
					{ ...refs[1], label: "Review terms", href },
					{ ...refs[2], label: "Call back", href },
					{ ...refs[3], label: "Other · 2026-01-03", href },
					{
						...refs[4],
						label: "Invoice · 2026-01-02",
						href: `${issuer}/invoices`,
					},
				]);
				assert.deepEqual(await invoke(args), pending);
			}
			assert.deepEqual(await snapshot(), before);
		},
	);

	await t.test(
		"refuses invalid input, inaccessible evidence and stale proofs",
		async () => {
			for (const args of [
				undefined,
				null,
				[],
				[note],
				"do not echo",
				7,
				false,
				{},
				{ ...proposal(), request_id: "do not echo" },
				{ ...proposal(), extra: "do not echo" },
				proposal({ ...note, text: " " }),
				proposal({ ...note, text: "x".repeat(4001) }),
				proposal({ ...note, text: "A\0B" }),
				proposal({ ...note, extra: "do not echo" }),
				proposal({
					...completion,
					ordinary_step: { next_step_id: ordinary, base_version: -1 },
				}),
				proposal({ ...completion, ordinary_step: null, post_call_actions: [] }),
				proposal({ ...pay, received_on: "2026-02-30" }),
				proposal(note, []),
				proposal(note, Array(6).fill(target)),
				proposal(note, [{ ...target, label: "do not echo" }]),
			])
				assert.deepEqual(await invoke(args), error("invalid_input"));
			assert.deepEqual(
				await invoke(proposal({ ...note, kind: "freeform" })),
				error("unsupported_action"),
			);
			for (const args of [
				proposal(note, [{ kind: "deal", id: otherDeal }]),
				proposal(note, [target, { kind: "step", id: foreign }]),
				proposal(note, [target, { kind: "critical_date", id: otherDate }]),
				proposal(note, [target, { kind: "payment", id: randomUUID() }]),
				proposal({
					...completion,
					ordinary_step: { next_step_id: foreign, base_version: 0 },
				}),
				proposal({ ...pay, commission_id: randomUUID() }),
			])
				assert.deepEqual(await invoke(args), error("not_found"));
			for (const action of [
				{
					...completion,
					ordinary_step: {
						...completion.ordinary_step,
						base_version: ordinaryVersion + 1,
					},
				},
				{ ...completion, post_call_actions: [] },
				{ ...pay, base_version: (pay.base_version ?? 0) + 1 },
			])
				assert.deepEqual(await invoke(proposal(action)), error("stale"));
			assert.equal(
				(await invoke(proposal({ ...note, text: `  ${"x".repeat(4000)}  ` })))
					.status,
				"pending",
			);
			assert.deepEqual(await snapshot(), before);
		},
	);

	await t.test(
		"requires the proposal scope and a live eligible grant on every call",
		async () => {
			const readOnly = await grant(["mcp:read"]);
			const expired = await grant(["mcp:propose"], "6 minutes");
			const foreignAudience = await grant(
				["mcp:propose"],
				"0 minutes",
				"https://other.example.test/mcp",
			);
			const revoked = await grant();
			await db.query(
				"update doctorcre_auth.claude_grant set revoked_at = now() where id = $1",
				[revoked.id],
			);
			const denied = await rpc(proposal(), readOnly.access);
			assert.equal(denied.status, 403);
			assert.equal(
				denied.headers.get("WWW-Authenticate"),
				`${metadata}, error="insufficient_scope", scope="mcp:propose"`,
			);
			for (const access of [
				"",
				credential(),
				expired.access,
				foreignAudience.access,
				revoked.access,
			]) {
				const response = await rpc(proposal(), access);
				assert.equal(response.status, 401);
				assert.equal(response.headers.get("WWW-Authenticate"), metadata);
			}
			const inactive = await grant();
			await db.query("begin");
			try {
				await db.query(
					`delete from doctorcre_auth.account where "userId" = 'example-joe'`,
				);
				await db.query("commit");
				assert.equal((await rpc(proposal(), inactive.access)).status, 401);
			} finally {
				await db.query(`insert into doctorcre_auth.account
					(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
					values ('example-joe', 'example-joe', 'google', 'example-joe', now(), now())`);
			}
		},
	);

	await t.test(
		"lets a proposal-only grant start an MCP session and discover its tool",
		async () => {
			const proposeOnly = await grant(["mcp:propose"]);
			const refreshOnly = await grant(["offline_access"]);
			const initialize = {
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-11-25",
					capabilities: {},
					clientInfo: { name: "fixture", version: "1" },
				},
			};
			const listTools = { id: 3, method: "tools/list" };
			const started = await sendRpc(initialize, proposeOnly.access);
			assert.equal(started.status, 200, initialize.method);
			const session = z
				.object({ result: z.object({ protocolVersion: z.string() }) })
				.parse(await started.json());
			assert.equal(session.result.protocolVersion, "2025-11-25");
			assert.equal(
				(
					await sendRpc(
						{ method: "notifications/initialized" },
						proposeOnly.access,
					)
				).status,
				202,
			);
			const ping = await sendRpc({ id: 2, method: "ping" }, proposeOnly.access);
			assert.equal(ping.status, 200);
			assert.deepEqual(await ping.json(), {
				jsonrpc: "2.0",
				id: 2,
				result: {},
			});
			const listed = await sendRpc(listTools, proposeOnly.access);
			assert.equal(listed.status, 200, listTools.method);
			const { result } = toolList.parse(await listed.json());
			assert.deepEqual(
				result.tools.map(({ name }) => name),
				["propose_save", "save_status"],
			);
			assert.equal(
				(await invoke(proposal(), proposeOnly.access)).status,
				"pending",
			);
			for (const params of [
				{ name: "find", arguments: { query: "Example" } },
				{ name: "deal_board", arguments: {} },
				{ name: "get_deal", arguments: { deal_id: deal } },
				{ name: "recent_activity", arguments: { query: "Example" } },
			]) {
				const denied = await sendRpc(
					{ id: 4, method: "tools/call", params },
					proposeOnly.access,
				);
				assert.equal(denied.status, 403, params.name);
				assert.equal(
					denied.headers.get("WWW-Authenticate"),
					`${metadata}, error="insufficient_scope", scope="mcp:read"`,
				);
			}
			for (const message of [initialize, listTools]) {
				const denied = await sendRpc(message, refreshOnly.access);
				assert.equal(denied.status, 403, message.method);
			}
		},
	);

	await t.test(
		"resolves a call-only selection even with a same-name deal",
		async () => {
			const action = {
				...completion,
				deal_id: otherDeal,
				ordinary_step: null,
				post_call_actions: [
					{
						next_step_id: onlyFollowUp,
						base_version: await change("next_step", onlyFollowUp),
					},
				],
			};
			const result = await invoke(
				proposal(action, [{ kind: "deal", id: otherDeal }]),
			);
			assert.equal(result.status, "pending");
			const {
				rows: [row],
			} = await db.query(
				"select step_evidence from claude_proposal where id = $1",
				[result.proposal_id],
			);
			assert.deepEqual(row.step_evidence, [
				{
					kind: "step",
					id: onlyFollowUp,
					label: "Return the call",
					href: `${issuer}/deals?deal=${otherDeal}`,
				},
			]);
			assert.deepEqual(await snapshot(), before);
		},
	);

	await t.test(
		"serializes identical and changed requests and isolates grants",
		async () => {
			const barrier = new pg.Client({ connectionString });
			await barrier.connect();
			try {
				const race = async (inputs: unknown[]) => {
					await barrier.query("begin");
					await barrier.query(
						"select id from doctorcre_auth.claude_grant where id = $1 for update",
						[connection.id],
					);
					const results = Promise.all(inputs.map((args) => invoke(args)));
					try {
						await waitForProposalLocks(inputs.length);
					} finally {
						await barrier.query("commit");
					}
					return results;
				};
				const args = proposal();
				const [first, same] = await race([
					args,
					{
						...args,
						action: {
							text: note.text,
							deal_id: deal.toUpperCase(),
							kind: note.kind,
						},
					},
				]);
				assert.equal(first?.status, "pending");
				assert.deepEqual(first, same);
				assert.equal(await proposalCount(connection.id, args.request_id), 1);
				const secondConnection = await grant();
				assert.notEqual(
					(await invoke(args, secondConnection.access)).proposal_id,
					first?.proposal_id,
				);

				const fresh = proposal();
				const changed = {
					...fresh,
					action: { ...note, text: "Different note" },
				};
				const results = await race([fresh, changed]);
				assert.equal(
					results.filter(({ status }) => status === "pending").length,
					1,
				);
				assert.deepEqual(
					results.find(({ status }) => status === "error"),
					error("key_reuse"),
				);
				assert.equal(await proposalCount(connection.id, fresh.request_id), 1);
			} finally {
				await barrier.end();
			}
		},
	);

	await t.test(
		"rechecks revocation after waiting on the grant lock",
		async () => {
			const revoked = await grant();
			const args = proposal();
			const revocation = new pg.Client({ connectionString });
			await revocation.connect();
			try {
				await revocation.query("begin");
				await revocation.query(
					"update doctorcre_auth.claude_grant set revoked_at = now() where id = $1",
					[revoked.id],
				);
				const request = rpc(args, revoked.access);
				try {
					await waitForProposalLocks(1);
				} finally {
					await revocation.query("commit");
				}
				const response = await request;
				assert.equal(response.status, 401);
				assert.equal(response.headers.get("WWW-Authenticate"), metadata);
				assert.equal(await proposalCount(revoked.id, args.request_id), 0);
			} finally {
				await revocation.end();
			}
		},
	);

	await t.test(
		"keeps request binding after expiry and terminal decisions",
		async () => {
			const live = await invoke(proposal());
			const args = proposal();
			const {
				rows: [expired],
			} = await db.query(
				`insert into claude_proposal (owner_user_id, grant_id, issuer, resource, request_id, request_hash,
				deal_id, action, evidence, created_at, expires_at)
			select owner_user_id, grant_id, issuer, resource, $1, request_hash,
				deal_id, action, evidence, now() - interval '31 minutes', now() - interval '1 minute'
			from claude_proposal where id = $2 returning id`,
				[args.request_id, live.proposal_id],
			);
			assert.deepEqual(await invoke(args), {
				status: "expired",
				proposal_id: expired.id,
			});
			assert.deepEqual(
				await invoke({ ...args, action: { ...note, text: "Changed" } }),
				error("key_reuse"),
			);
			assert.equal(await proposalCount(connection.id, args.request_id), 1);

			const toDeny = proposal();
			const pending = await invoke(toDeny);
			await assert.rejects(
				db.query(
					"update claude_proposal set save_key = gen_random_uuid() where id = $1",
					[pending.proposal_id],
				),
				{ code: "23514" },
			);
			await db.query(
				"update claude_proposal set status = 'denied' where id = $1",
				[pending.proposal_id],
			);
			assert.deepEqual(await invoke(toDeny), {
				status: "denied",
				proposal_id: pending.proposal_id,
			});
			await assert.rejects(
				db.query(
					"update claude_proposal set status = 'pending' where id = $1",
					[pending.proposal_id],
				),
				{ code: "23514" },
			);
			assert.deepEqual(await snapshot(), before);
		},
	);
});
