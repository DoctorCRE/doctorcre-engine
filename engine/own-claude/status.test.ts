import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { withPartnerAuth } from "../partner-auth.ts";
import { sortedHash } from "../save.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";
import type { EvidenceRef, ProposalAction } from "./actions.ts";
import { credential, digest } from "./grants.ts";

const issuer = "https://app.example.test";
const resource = "https://engine.example.test/mcp";
const challenge =
	'Bearer resource_metadata="https://engine.example.test/.well-known/oauth-protected-resource/mcp"';
const toolReply = z.object({
	result: z.object({
		structuredContent: z.unknown(),
		content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
	}),
});
const pending = z.object({
	status: z.literal("pending"),
	proposal_id: z.uuid(),
	review_url: z.string(),
	expires_at: z.iso.datetime(),
});

test("Claude reads its proposal and receipt through MCP", async (t) => {
	const door = doorTest();
	await door.setup();
	const { db } = door;
	const authRole = `status_${randomUUID().replaceAll("-", "")}`;
	t.after(async () => {
		await db.query(`rollback; drop role if exists ${authRole}`);
		await door.cleanup();
	});
	await db.query(await readSchema("partner-auth.sql"));
	const joe = randomUUID();
	const dell = randomUUID();
	const client = randomUUID();
	async function seed(statements: string) {
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
			${statements}; commit;`);
	}
	await seed(`
		create role ${authRole} login in role engine_partner_auth;
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Joe', null), ('${dell}', 'person', 'Example Dell', null);
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Client', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt") values
			('joe', '${joe}', 'Example Joe', 'joe@example.test', true, now(), now()),
			('dell', '${dell}', 'Example Dell', 'dell@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt") values
			('joe', 'joe', 'google', 'joe', now(), now()), ('dell', 'dell', 'google', 'dell', now(), now());
	`);
	const authUrl = new URL(door.connectionString);
	authUrl.username = authRole;
	const secret = randomBytes(32).toString("hex");
	const env = {
		PARTNER_APP_ORIGIN: issuer,
		PARTNER_AUTH_SECRET: secret,
		PARTNER_AUTH_DATABASE: { connectionString: authUrl.href },
		DATABASE: { connectionString: door.readerUrl },
		DATABASE_WRITER: { connectionString: door.writerUrl },
		OWN_CLAUDE_RESOURCE: resource,
		DEALS_READ_SCHEMA: "next",
	};
	const { token: session } = await withPartnerAuth(
		{ appOrigin: issuer, connectionString: authUrl.href, secret },
		async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession("joe"),
	);
	const signature = createHmac("sha256", secret)
		.update(session)
		.digest("base64");
	const Cookie = `__Host-doctorcre_session=${encodeURIComponent(`${session}.${signature}`)}`;
	const authResponse = await partnerApp.request(
		`${issuer}/auth/session`,
		{ headers: { Cookie } },
		env,
	);
	assert.equal(authResponse.status, 200);
	const { csrf_token } = z
		.object({ csrf_token: z.string() })
		.parse(await authResponse.json());
	async function grant(owner = joe, scope = "mcp:propose") {
		const id = randomUUID();
		const token = credential();
		await db.query(
			`insert into doctorcre_auth.claude_grant
			(id, partner_id, client_id, client_name, callback, issuer, resource, scopes, created_at, expires_at)
			values ($1, $2, 'example', 'Example Claude', 'https://example.test/callback', $3, $4,
				array[$5::text], now(), now() + interval '720 hours')`,
			[id, owner, issuer, resource, scope],
		);
		await db.query(
			`insert into doctorcre_auth.claude_token
			(digest, grant_id, grant_expires_at, kind, created_at, expires_at)
			select $1, id, expires_at, 'access', created_at, created_at + interval '5 minutes'
			from doctorcre_auth.claude_grant where id = $2`,
			[digest(token), id],
		);
		return { id, token };
	}
	const connection = await grant();
	const rpc = (method: string, params: object, token = connection.token) =>
		door.request(
			{ job: "fixture" },
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: "application/json, text/event-stream",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			},
			env,
		);
	const call = (name: string, args: unknown, token?: string) =>
		rpc("tools/call", { name, arguments: args }, token);
	const propose = (action: ProposalAction, evidence: EvidenceRef[] = []) => ({
		request_id: randomUUID(),
		action,
		evidence: [
			{ kind: "deal", id: action.deal_id } satisfies EvidenceRef,
			...evidence,
		],
	});
	type Proposal = ReturnType<typeof propose>;

	async function reply(response: Response) {
		const raw = await response.text();
		assert.equal(response.status, 200, raw);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const { result } = toolReply.parse(JSON.parse(raw));
		const [text] = result.content;
		const fallback: unknown = JSON.parse(text.text);
		assert.deepEqual(fallback, result.structuredContent);
		return { body: result.structuredContent, raw };
	}
	async function open(args: Proposal, token?: string) {
		const { body } = await reply(await call("propose_save", args, token));
		return pending.parse(body);
	}
	async function decide(proposal_id: string, decision = "confirm") {
		const {
			rows: [row],
		} = await db.query<{ save_key: string }>(
			"select save_key from claude_proposal where id = $1",
			[proposal_id],
		);
		assert.ok(row);
		const response = await partnerApp.request(
			`${issuer}/api/engine/claude/decision`,
			{
				method: "POST",
				headers: {
					Cookie,
					Origin: issuer,
					"Sec-Fetch-Site": "same-origin",
					"x-carr-csrf": csrf_token,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ proposal_id, decision, save_key: row.save_key }),
			},
			env,
		);
		assert.equal(response.status, 200);
		return z.record(z.string(), z.unknown()).parse(await response.json());
	}
	async function deal() {
		const id = randomUUID();
		await seed(`insert into deal (id, name, owner_user_id) values ('${id}', 'Example ${id}', '${joe}');
			insert into deal_party (deal_id, party_id, role) values ('${id}', '${client}', 'client')`);
		return id;
	}
	const note = (deal_id: string) =>
		({
			kind: "add_deal_note",
			deal_id,
			text: "Example note",
		}) satisfies ProposalAction;
	async function version(table: string, id: string) {
		const {
			rows: [row],
		} = await db.query<{ version: number }>(
			"select max(id)::int as version from change where table_name = $1 and record = jsonb_build_object('id', $2::uuid)",
			[table, id],
		);
		assert.ok(row?.version);
		return row.version;
	}
	async function invoice(deal_id: string, received_on: string) {
		const id = randomUUID();
		await seed(`insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal_id}', 'closed', '2026-01-01');
			insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
				values ('${joe}', 1, '${dell}', 0.8) on conflict do nothing;
			insert into commission (deal_id, gross) values ('${deal_id}', 1000);
			insert into commission_payment (id, deal_id, amount, invoiced_on)
				values ('${id}', '${deal_id}', 100, '2026-01-02')`);
		return {
			kind: "mark_paid",
			deal_id,
			commission_id: id,
			received_on,
			base_version: await version("commission_payment", id),
		} satisfies ProposalAction;
	}
	async function completion(deal_id: string) {
		const ordinary = randomUUID();
		const followUp = randomUUID();
		const callId = randomUUID();
		await seed(`insert into activity (id, kind, happened_at, summary) values ('${callId}', 'call', '2026-01-01', 'Example call');
			insert into activity_about (activity_id, deal_id) values ('${callId}', '${deal_id}');
			insert into next_step (id, deal_id, owner_party_id, what) values ('${ordinary}', '${deal_id}', '${joe}', 'Example ordinary step');
			insert into next_step (id, deal_id, owner_party_id, what, call_activity_id, call_evidence_quote)
				values ('${followUp}', '${deal_id}', '${joe}', 'Example follow-up', '${callId}', 'Call again')`);
		return {
			kind: "complete_deal_actions",
			deal_id,
			ordinary_step: {
				next_step_id: ordinary,
				base_version: await version("next_step", ordinary),
			},
			post_call_actions: [
				{
					next_step_id: followUp,
					base_version: await version("next_step", followUp),
				},
			],
			outcome: "Example completion quote.",
		} satisfies ProposalAction;
	}
	const counts = async () =>
		(
			await db.query(`select
		(select count(*) from claude_proposal) proposals,
		(select count(*) from save_receipt) saves,
		(select count(*) from change) changes,
		(select count(*) from activity) activity,
		(select count(*) from next_step) steps,
		(select count(*) from next_step where status = 'done') completed,
		(select count(*) from critical_date) dates,
		(select count(*) from commission_payment where received_on is not null) paid,
		(select count(*) from doc_turn) turns`)
		).rows;

	const calls = (proposal_id: string, args: Proposal, token?: string) => [
		() => call("propose_save", args, token),
		() => call("save_status", { proposal_id }, token),
	];
	async function replay(
		proposal_id: string,
		args: Proposal,
		expected: object,
		hidden: string[] = [],
	) {
		const before = await counts();
		for (const invoke of calls(proposal_id, args)) {
			const first = await reply(await invoke());
			assert.deepEqual(first.body, expected);
			for (const value of hidden)
				assert.ok(!first.raw.includes(value), `Leaked ${value}`);
			assert.deepEqual(await reply(await invoke()), first);
			assert.deepEqual(await counts(), before);
		}
	}

	await t.test(
		"advertises status to proposal grants and validates the exact input",
		async () => {
			const listed = await rpc("tools/list", {});
			assert.equal(listed.status, 200);
			const { result } = z
				.object({
					result: z.object({
						tools: z.array(
							z.object({ name: z.string(), inputSchema: z.unknown() }),
						),
					}),
				})
				.parse(await listed.json());
			assert.deepEqual(
				result.tools.map(({ name }) => name),
				["propose_save", "save_status"],
			);
			const schema = z
				.object({
					type: z.literal("object"),
					required: z.array(z.string()),
					additionalProperties: z.literal(false),
				})
				.parse(
					result.tools.find(({ name }) => name === "save_status")?.inputSchema,
				);
			assert.deepEqual(schema.required, ["proposal_id"]);
			const before = await counts();
			for (const args of [
				undefined,
				null,
				[],
				{},
				{ proposal_id: "example" },
				{ proposal_id: randomUUID(), extra: true },
			])
				assert.deepEqual((await reply(await call("save_status", args))).body, {
					status: "error",
					code: "invalid_input",
				});
			assert.deepEqual(await counts(), before);
		},
	);

	await t.test(
		"returns the original pending link and keeps its request bound",
		async () => {
			const args = propose(note(await deal()));
			const p = await open(args);
			const {
				rows: [row],
			} = await db.query<{ expires_at: Date }>(
				"select expires_at from claude_proposal where id = $1",
				[p.proposal_id],
			);
			assert.equal(p.review_url, `${issuer}/claude/review/${p.proposal_id}`);
			assert.equal(p.expires_at, row?.expires_at.toISOString());
			await replay(p.proposal_id, args, p);
			const before = await counts();
			const changed = {
				...args,
				action: { ...note(args.action.deal_id), text: "Different note" },
			};
			assert.deepEqual(
				(await reply(await call("propose_save", changed))).body,
				{ status: "error", code: "key_reuse" },
			);
			assert.deepEqual(await counts(), before);
		},
	);

	const actions = {
		activity: note,
		next_step: (deal_id: string) =>
			({
				kind: "set_next_step",
				deal_id,
				what: "Example next step",
				due_on: null,
				seen_current_step: null,
				seen_call_follow_up: null,
			}) satisfies ProposalAction,
		critical_date: (deal_id: string) =>
			({
				kind: "add_critical_date",
				deal_id,
				kind_label: "Lease expiration",
				due_on: "2027-01-03",
				source: "Example source",
			}) satisfies ProposalAction,
		payment: (deal_id: string) => invoice(deal_id, "2026-01-03"),
		complete_deal_actions: completion,
	};
	for (const [kind, actionForDeal] of Object.entries(actions)) {
		await t.test(`replays the committed ${kind} receipt`, async () => {
			const deal_id = await deal();
			const action = await actionForDeal(deal_id);
			const args = propose(action);
			const { proposal_id } = await open(args);
			const confirmed = await decide(proposal_id);
			const {
				rows: [row],
			} = await db.query<{ answer: unknown; created_at: Date }>(
				`select r.answer, r.created_at from save_receipt r join claude_proposal p
				on r.idempotency_key = p.save_key where p.id = $1 and r.knowledge_user_id = $2`,
				[proposal_id, joe],
			);
			assert.ok(row);
			const { result } = z
				.object({
					result: z.looseObject({ kind: z.literal(kind), id: z.uuid() }),
				})
				.parse(row.answer);
			const expected = {
				status: "saved",
				proposal_id,
				confirmed_at: row.created_at.toISOString(),
				result: {
					...result,
					href:
						kind === "payment"
							? `${issuer}/invoices`
							: `${issuer}/deals?deal=${deal_id}`,
				},
			};
			assert.deepEqual(confirmed, expected);
			await replay(proposal_id, args, expected);
			if (action.kind !== "complete_deal_actions") return;

			assert.equal(result.id, deal_id);
			const steps = [action.ordinary_step, ...action.post_call_actions];
			const completed = await Promise.all(
				steps.map(async ({ next_step_id }) => ({
					next_step_id,
					change_id: await version("next_step", next_step_id),
				})),
			);
			assert.deepEqual(result.completed, completed);
			const detail = await partnerApp.request(
				`${issuer}/api/engine/deals/${deal_id}`,
				{ headers: { Cookie } },
				env,
			);
			assert.equal(detail.status, 200);
			const { events } = z
				.object({
					events: z.array(
						z.object({
							id: z.string(),
							verb: z.string().nullable(),
							actor: z.string().nullable(),
							new_value: z.unknown(),
						}),
					),
				})
				.parse(await detail.json());
			const history = events.filter(({ verb }) => verb === "complete-action");
			assert.deepEqual(
				history.map(({ id }) => id).sort(),
				completed.map(({ change_id }) => String(change_id)).sort(),
			);
			for (const event of history) {
				assert.equal(event.actor, "joe");
				const step = completed.find(
					({ change_id }) => String(change_id) === event.id,
				);
				assert.ok(step);
				z.object({
					next_step_id: z.literal(step.next_step_id),
					completion_outcome: z.literal(action.outcome),
				}).parse(event.new_value);
			}
		});
	}

	for (const status of ["denied", "expired", "stale", "refused"] as const) {
		await t.test(
			`returns only status and proposal ID for ${status}`,
			async () => {
				const id = await deal();
				const action =
					status === "stale"
						? await completion(id)
						: status === "refused"
							? await invoice(id, "2026-01-01")
							: note(id);
				const args = propose(action);
				let proposal_id: string;
				if (status === "expired") {
					proposal_id = randomUUID();
					await db.query(
						`insert into claude_proposal
					(id, owner_user_id, grant_id, issuer, resource, request_id, request_hash,
					deal_id, action, evidence, created_at, expires_at)
					values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() - interval '31 minutes', now() - interval '1 minute')`,
						[
							proposal_id,
							joe,
							connection.id,
							issuer,
							resource,
							args.request_id,
							sortedHash({ action, evidence: args.evidence }),
							id,
							action,
							JSON.stringify([{ ...args.evidence[0], label: "Example deal" }]),
						],
					);
				} else {
					({ proposal_id } = await open(args));
					if (action.kind === "complete_deal_actions")
						await seed(
							`update next_step set what = 'Example changed step' where id = '${action.ordinary_step.next_step_id}'`,
						);
					const beforeDecision = await counts();
					assert.equal(
						(
							await decide(
								proposal_id,
								status === "denied" ? "decline" : "confirm",
							)
						).status,
						status,
					);
					assert.deepEqual(await counts(), beforeDecision);
				}
				await replay(proposal_id, args, { status, proposal_id }, [
					id,
					"https://",
					...(action.kind === "complete_deal_actions"
						? [
								action.ordinary_step.next_step_id,
								...action.post_call_actions.map(
									({ next_step_id }) => next_step_id,
								),
							]
						: []),
					...(action.kind === "mark_paid" ? [action.commission_id] : []),
				]);
			},
		);
	}

	for (const loss of ["target", "evidence"] as const) {
		await t.test(
			`redacts the receipt after losing ${loss} access`,
			async (subtest) => {
				const id = await deal();
				const action = await completion(id);
				const evidenceId = randomUUID();
				await seed(`insert into critical_date (id, deal_id, kind, due_on, source)
				values ('${evidenceId}', '${id}', 'other', '2026-01-03', 'manual')`);
				const args = propose(action, [
					{ kind: "critical_date", id: evidenceId },
				]);
				const { proposal_id } = await open(args);
				const pendingArgs = propose(note(id), [
					{ kind: "critical_date", id: evidenceId },
				]);
				const waiting = await open(pendingArgs);
				const saved = await decide(proposal_id);
				const receipt = z
					.object({
						confirmed_at: z.iso.datetime(),
						result: z.object({
							completed: z
								.array(
									z.object({ next_step_id: z.uuid(), change_id: z.number() }),
								)
								.length(2),
						}),
					})
					.parse(saved);

				if (loss === "target") {
					await db.query(`alter table deal enable row level security;
					create policy status_target_access on deal for select to engine_reader using (id <> '${id}'::uuid)`);
					subtest.after(async () => {
						await db.query(`drop policy status_target_access on deal;
							alter table deal disable row level security`);
					});
				} else {
					await seed(`delete from critical_date where id = '${evidenceId}'`);
				}
				const hidden = [
					id,
					evidenceId,
					"https://",
					"change_id",
					...receipt.result.completed.map(({ next_step_id }) => next_step_id),
				];
				await replay(
					proposal_id,
					args,
					{ status: "saved", proposal_id, confirmed_at: receipt.confirmed_at },
					hidden,
				);
				await replay(
					waiting.proposal_id,
					pendingArgs,
					{ status: "unavailable", proposal_id: waiting.proposal_id },
					hidden,
				);
			},
		);
	}

	await t.test(
		"scopes and revocation challenge both tools without a response body",
		async () => {
			const own = await grant();
			const args = propose(note(await deal()));
			const { proposal_id } = await open(args, own.token);
			await decide(proposal_id);
			const readOnly = await grant(joe, "mcp:read");
			await db.query(
				"update doctorcre_auth.claude_grant set revoked_at = now() where id = $1",
				[own.id],
			);
			const before = await counts();
			for (const [token, status, header] of [
				[own.token, 401, challenge],
				[
					readOnly.token,
					403,
					`${challenge}, error="insufficient_scope", scope="mcp:propose"`,
				],
			] as const) {
				for (const invoke of calls(proposal_id, args, token)) {
					const response = await invoke();
					assert.equal(response.status, status);
					assert.equal(response.headers.get("WWW-Authenticate"), header);
					assert.equal(await response.text(), "");
					assert.deepEqual(await counts(), before);
				}
			}
		},
	);

	for (const [change, patch, status] of [
		["revocation", "revoked_at = now()", 401],
		["scope removal", "scopes = array['mcp:read']", 403],
	] as const) {
		await t.test(
			`challenges status and retry when ${change} wins the grant lock`,
			async () => {
				const own = await grant();
				const args = propose(note(await deal()));
				const { proposal_id } = await open(args, own.token);
				assert.equal((await decide(proposal_id)).status, "saved");
				const before = await counts();
				await db.query("begin");
				await db.query(
					`update doctorcre_auth.claude_grant set ${patch} where id = $1`,
					[own.id],
				);
				const requests = Promise.all(
					calls(proposal_id, args, own.token).map((invoke) => invoke()),
				);
				try {
					const deadline = Date.now() + 5_000;
					while (true) {
						await db.query("select pg_stat_clear_snapshot()");
						const {
							rows: [row],
						} = await db.query<{ waiting: number }>(
							`select count(*)::int as waiting from pg_stat_activity
						where datname = current_database() and pid <> pg_backend_pid()
						and wait_event_type = 'Lock' and query like '%lock_claude_proposal_grant(%'`,
						);
						if (row?.waiting === 2) break;
						assert.ok(
							Date.now() < deadline,
							"Both tools must wait on the grant lock",
						);
					}
				} finally {
					await db.query("commit");
				}
				for (const response of await requests) {
					assert.equal(response.status, status);
					assert.equal(
						response.headers.get("WWW-Authenticate"),
						status === 401
							? challenge
							: `${challenge}, error="insufficient_scope", scope="mcp:propose"`,
					);

					assert.equal(await response.text(), "");
				}
				assert.deepEqual(await counts(), before);
			},
		);
	}

	for (const owner of [joe, dell]) {
		await t.test(
			owner === joe
				? "hides a proposal from another connection"
				: "hides a proposal from the other partner",
			async () => {
				const action = await completion(await deal());
				const args = propose(action);
				const { proposal_id } = await open(args);
				const saved = await decide(proposal_id);
				assert.equal(saved.status, "saved");
				const foreign = await grant(owner);
				const before = await counts();
				const unknown = await reply(
					await call(
						"save_status",
						{ proposal_id: randomUUID() },
						foreign.token,
					),
				);
				assert.deepEqual(unknown.body, {
					status: "error",
					code: "unavailable",
				});
				assert.deepEqual(
					await reply(
						await call("save_status", { proposal_id }, foreign.token),
					),
					unknown,
				);

				const fresh = await reply(
					await call(
						"propose_save",
						{ ...args, request_id: randomUUID() },
						foreign.token,
					),
				);
				assert.deepEqual(fresh.body, {
					status: "error",
					code: owner === joe ? "stale" : "not_found",
				});
				const retry = await reply(
					await call("propose_save", args, foreign.token),
				);
				assert.deepEqual(retry, fresh);
				for (const raw of [unknown.raw, retry.raw]) {
					for (const value of [
						proposal_id,
						action.deal_id,
						action.ordinary_step.next_step_id,
						...action.post_call_actions.map(({ next_step_id }) => next_step_id),
						"change_id",
						"https://",
					])
						assert.ok(!raw.includes(value), `Leaked ${value}`);
					assert.ok(!raw.includes(String(saved.confirmed_at)));
				}
				assert.deepEqual(await counts(), before);
			},
		);
	}
});
