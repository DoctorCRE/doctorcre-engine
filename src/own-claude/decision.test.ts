import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { withPartnerAuth } from "../partner-auth.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";
import type { EvidenceRef, ProposalAction } from "./actions.ts";

const issuer = "https://app.example.test";
const resource = "https://engine.example.test/mcp";

test("signed-in Claude decisions", async (t) => {
	const door = doorTest();
	await door.setup();
	const { db } = door;
	const authRole = `decision_${randomUUID().replaceAll("-", "")}`;
	t.after(async () => {
		await db.query(`rollback; drop role if exists ${authRole}`);
		await door.cleanup();
	});
	await db.query(await readSchema("partner-auth.sql"));
	const authUrl = new URL(door.connectionString);
	authUrl.username = authRole;
	const secret = randomBytes(32).toString("hex");
	const auth = { appOrigin: issuer, connectionString: authUrl.href, secret };
	const joe = randomUUID();
	const dell = randomUUID();
	const client = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		create role ${authRole} login in role engine_partner_auth;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${client}', 'company', 'Example Client');
		insert into app_user (id, slug) values ('${joe}', 'joe'), ('${dell}', 'dell');
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		commit;`);
	const env = {
		PARTNER_APP_ORIGIN: issuer,
		PARTNER_AUTH_SECRET: secret,
		PARTNER_AUTH_DATABASE: { connectionString: authUrl.href },
		DATABASE: { connectionString: door.readerUrl },
		DATABASE_WRITER: { connectionString: door.writerUrl },
		OWN_CLAUDE_RESOURCE: resource,
		DEALS_READ_SCHEMA: "next",
	};
	async function signIn(slug: string, owner: string) {
		await db.query(
			`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ($1, $2, 'Example Partner', $1 || '@example.test', true, now(), now())`,
			[slug, owner],
		);
		await db.query(
			`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ($1, $1, 'google', $1, now(), now())`,
			[slug],
		);
		const { token } = await withPartnerAuth(auth, async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession(slug),
		);
		const signature = createHmac("sha256", secret)
			.update(token)
			.digest("base64");
		const Cookie = `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`;
		const response = await partnerApp.request(
			`${issuer}/auth/session`,
			{ headers: { Cookie } },
			env,
		);
		assert.equal(response.status, 200);
		const { csrf_token } = z
			.object({ csrf_token: z.string() })
			.parse(await response.json());
		return {
			Cookie,
			Origin: issuer,
			"Sec-Fetch-Site": "same-origin",
			"x-carr-csrf": csrf_token,
		};
	}
	const joeHeaders = await signIn("joe", joe);
	const dellHeaders = await signIn("dell", dell);

	async function seeded(statements: string) {
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
			${statements}; commit;`);
	}
	async function deal() {
		const id = randomUUID();
		await seeded(`insert into deal (id, name, owner_user_id) values ('${id}', 'Example ${id}', '${joe}');
			insert into deal_party (deal_id, party_id, role) values ('${id}', '${client}', 'client')`);
		return id;
	}
	async function grant() {
		const id = randomUUID();
		await db.query(
			`insert into doctorcre_auth.claude_grant
			(id, partner_id, client_id, client_name, callback, issuer, resource, scopes, created_at, expires_at)
			values ($1, $2, 'example', 'Example Claude', 'https://example.test/callback', $3, $4,
				array['mcp:propose'], now(), now() + interval '720 hours')`,
			[id, joe, issuer, resource],
		);
		return id;
	}
	const connection = await grant();
	function ref(kind: EvidenceRef["kind"], id: string) {
		return {
			kind,
			id,
			label: "Example evidence",
			href: `${issuer}/deals?deal=${id}`,
		};
	}
	async function propose(
		action: ProposalAction,
		options: {
			grantId?: string;
			age?: string;
			evidence?: EvidenceRef[];
			steps?: string[];
		} = {},
	) {
		const proposal_id = randomUUID();
		const save_key = randomUUID();
		await db.query(
			`insert into claude_proposal
			 (id, save_key, owner_user_id, grant_id, issuer, resource, request_id, request_hash,
				deal_id, action, evidence, step_evidence, created_at, expires_at)
			 values ($1, $2, $3, $4, $5, $6, gen_random_uuid(), repeat('0', 64), $7, $8, $9, $10,
				now() - $11::interval, now() - $11::interval + interval '30 minutes')`,
			[
				proposal_id,
				save_key,
				joe,
				options.grantId ?? connection,
				issuer,
				resource,
				action.deal_id,
				action,
				JSON.stringify([
					ref("deal", action.deal_id),
					...(options.evidence ?? []).map(({ kind, id }) => ref(kind, id)),
				]),
				JSON.stringify((options.steps ?? []).map((id) => ref("step", id))),
				options.age ?? "0 minutes",
			],
		);
		return { proposal_id, save_key } satisfies {
			proposal_id: string;
			save_key: string;
		};
	}

	async function decide(
		proposal: { proposal_id: string; save_key: string },
		decision: "confirm" | "decline" = "confirm",
		headers = joeHeaders,
		extra = {},
	) {
		const response = await partnerApp.request(
			`${issuer}/api/engine/claude/decision`,
			{
				method: "POST",
				headers: { ...headers, "Content-Type": "application/json" },
				body: JSON.stringify({ ...proposal, decision, ...extra }),
			},
			env,
		);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		return {
			status: response.status,
			body: z.record(z.string(), z.unknown()).parse(await response.json()),
		};
	}
	const note = (deal_id: string): ProposalAction => ({
		kind: "add_deal_note",
		deal_id,
		text: "Keep these exact words.",
	});
	async function state(proposal: Awaited<ReturnType<typeof propose>>) {
		return (
			await db.query(
				`select p.status, r.knowledge_user_id as confirmed_by
			from claude_proposal p left join save_receipt r on r.idempotency_key = p.save_key where p.id = $1`,
				[proposal.proposal_id],
			)
		).rows[0];
	}
	async function noteCount(dealId: string) {
		return (
			await db.query(
				`select a.id from activity a join activity_about ab on ab.activity_id = a.id
			where ab.deal_id = $1 and a.summary = 'Keep these exact words.' and a.changed_by_user_id = $2`,
				[dealId, joe],
			)
		).rowCount;
	}

	await t.test(
		"requires sign-in, origin, CSRF, ownership, the exact key and a strict body",
		async () => {
			const id = await deal();
			const p = await propose(note(id));
			assert.equal(
				(await decide(p, "confirm", { ...joeHeaders, Cookie: "" })).status,
				401,
			);
			assert.equal(
				(await decide(p, "confirm", { ...joeHeaders, Origin: resource }))
					.status,
				403,
			);
			assert.equal(
				(await decide(p, "confirm", { ...joeHeaders, "x-carr-csrf": "" }))
					.status,
				403,
			);
			assert.equal((await decide(p, "confirm", dellHeaders)).status, 404);
			assert.equal(
				(await decide({ ...p, proposal_id: randomUUID() })).status,
				404,
			);
			assert.equal(
				(await decide({ ...p, save_key: randomUUID() })).status,
				409,
			);
			assert.equal((await decide({ ...p, save_key: "invalid" })).status, 400);
			assert.equal(
				(await decide(p, "confirm", joeHeaders, { action: note(randomUUID()) }))
					.status,
				400,
			);
			assert.equal(await noteCount(id), 0);
			assert.deepEqual(await state(p), {
				status: "pending",
				confirmed_by: null,
			});
		},
	);

	async function version(
		table: "next_step" | "commission_payment",
		id: string,
	) {
		const {
			rows: [row],
		} = await db.query<{ version: number }>(
			`select max(id)::int as version from change where table_name = $1 and record = jsonb_build_object('id', $2::uuid)`,
			[table, id],
		);
		assert.ok(row);
		return row.version;
	}
	async function steps(dealId: string, ordinary: boolean, call: boolean) {
		const stepId = randomUUID();
		const followId = randomUUID();
		const callId = randomUUID();
		await seeded(`
			insert into activity (id, kind, happened_at, summary) values ('${callId}', 'call', '2025-01-01', 'Example call');
			insert into activity_about (activity_id, deal_id) values ('${callId}', '${dealId}');
			${
				ordinary
					? `insert into next_step (id, deal_id, owner_party_id, what)
				values ('${stepId}', '${dealId}', '${joe}', 'Example ordinary step');`
					: ""
			}
			${
				call
					? `insert into next_step (id, deal_id, owner_party_id, what, call_activity_id, call_evidence_quote)
				values ('${followId}', '${dealId}', '${joe}', 'Example follow-up', '${callId}', 'Call again');`
					: ""
			}
			insert into next_step (deal_id, owner_party_id, what) values ('${dealId}', '${dell}', 'Other partner step');
			insert into next_step (deal_id, owner_party_id, what, item_title, source_ref)
			values ('${dealId}', '${joe}', 'Example checklist', 'Example checklist', 'example')
		`);
		const proof = async (next_step_id: string) => ({
			next_step_id,
			base_version: await version("next_step", next_step_id),
		});
		return {
			ordinary_step: ordinary ? await proof(stepId) : null,
			post_call_actions: call ? [await proof(followId)] : [],
			ids: [...(ordinary ? [stepId] : []), ...(call ? [followId] : [])],
		};
	}

	const outcome = 'They said "send the terms".';
	for (const [ordinary, call] of [
		[true, false],
		[false, true],
		[true, true],
	] as const) {
		await t.test(
			`completes ordinary=${ordinary} call=${call} with one quoted history event each`,
			async () => {
				const id = await deal();
				const { ids, ...proofs } = await steps(id, ordinary, call);
				const p = await propose(
					{ kind: "complete_deal_actions", deal_id: id, ...proofs, outcome },
					{ steps: ids },
				);
				const response = await decide(p);
				assert.equal(response.status, 200);
				const { rows } = await db.query(
					`select (record->>'id') as next_step_id, id::int as change_id,
				new_value->>'completion_outcome' as quote, changed_by_user_id as actor
				from change where table_name = 'next_step' and new_value->>'resolution' = 'done'
				and (record->>'id')::uuid = any($1)`,
					[ids],
				);
				assert.equal(rows.length, ids.length);
				const completed = ids.map((step) => {
					const event = rows.find((row) => row.next_step_id === step);
					assert.ok(event);
					assert.equal(event.quote, outcome);
					assert.equal(event.actor, joe);
					return { next_step_id: step, change_id: event.change_id };
				});
				assert.deepEqual(response.body.result, {
					kind: "complete_deal_actions",
					id,
					href: `${issuer}/deals?deal=${id}`,
					completed,
				});
				assert.deepEqual(await decide(p), response);
				assert.deepEqual(await state(p), {
					status: "saved",
					confirmed_by: joe,
				});
				assert.equal(
					(
						await db.query(
							"select from next_step where deal_id = $1 and status = 'open'",
							[id],
						)
					).rowCount,
					2,
				);
				const first = completed[0];
				assert.ok(first);
				assert.equal(
					(
						await door.save(
							{ user: "joe" },
							`next-steps/${first.next_step_id}/reopen`,
							{ idempotency_key: randomUUID(), base_version: first.change_id },
						)
					)[0],
					200,
				);
				assert.deepEqual(
					(
						await db.query(
							"select status, completion_outcome from next_step where id = $1",
							[first.next_step_id],
						)
					).rows,
					[{ status: "open", completion_outcome: null }],
				);
				const detail = await partnerApp.request(
					`${issuer}/api/engine/deals/${id}`,
					{ headers: joeHeaders },
					env,
				);
				assert.equal(detail.status, 200);
				const { events } = z
					.object({
						events: z.array(
							z.object({
								id: z.string(),
								actor: z.string().nullable(),
								verb: z.string().nullable(),
								new_value: z.unknown(),
							}),
						),
					})
					.parse(await detail.json());
				assert.equal(
					events.filter((event) => event.verb === "complete-action").length,
					ids.length,
				);
				assert.ok(
					events.some(
						(event) =>
							event.id === String(first.change_id) &&
							event.actor === "joe" &&
							z
								.object({ completion_outcome: z.literal(outcome) })
								.safeParse(event.new_value).success,
					),
				);
			},
		);
	}

	await t.test(
		"a stale call proof rolls back the whole completion",
		async () => {
			const id = await deal();
			const { ids, ...proofs } = await steps(id, true, true);
			const p = await propose(
				{ kind: "complete_deal_actions", deal_id: id, ...proofs, outcome },
				{ steps: ids },
			);
			await seeded(
				`update next_step set what = 'A newer call step' where id = '${ids[1]}'`,
			);
			assert.equal((await decide(p)).body.status, "stale");
			assert.deepEqual(await state(p), { status: "stale", confirmed_by: null });
			assert.equal(
				(
					await db.query(
						"select from next_step where id = any($1) and status = 'open' and completion_outcome is null",
						[ids],
					)
				).rowCount,
				2,
			);
			assert.equal(
				(
					await db.query(
						`select from change where table_name = 'next_step' and new_value->>'resolution' = 'done'
			and (record->>'id')::uuid = any($1)`,
						[ids],
					)
				).rowCount,
				0,
			);
		},
	);

	await t.test(
		"replaces just the two reviewed step slots and saves the proposed date and wording",
		async () => {
			const id = await deal();
			const { ids, ordinary_step, post_call_actions } = await steps(
				id,
				true,
				true,
			);
			const proof = (step: NonNullable<typeof ordinary_step>) => ({
				next_step_id: step.next_step_id,
				change_id: step.base_version,
			});
			assert.ok(ordinary_step && post_call_actions[0]);
			const p = await propose(
				{
					kind: "set_next_step",
					deal_id: id,
					what: "Send the revised terms",
					due_on: "2027-01-02",
					seen_current_step: proof(ordinary_step),
					seen_call_follow_up: proof(post_call_actions[0]),
				},
				{ steps: ids },
			);
			const response = await decide(p);
			assert.equal(response.status, 200);
			const result = z
				.object({ kind: z.literal("next_step"), id: z.string() })
				.parse(response.body.result);
			assert.deepEqual(
				(
					await db.query(
						"select what, due_on::text, changed_by_user_id from next_step where id = $1 and status = 'open'",
						[result.id],
					)
				).rows,
				[
					{
						what: "Send the revised terms",
						due_on: "2027-01-02",
						changed_by_user_id: joe,
					},
				],
			);
			assert.equal(
				(
					await db.query(
						"select from next_step where id = any($1) and status = 'cancelled'",
						[ids],
					)
				).rowCount,
				2,
			);
			assert.equal(
				(
					await db.query(
						"select from next_step where deal_id = $1 and status = 'open'",
						[id],
					)
				).rowCount,
				3,
			);
			assert.deepEqual(await decide(p), response);
		},
	);

	await t.test(
		"opens the proposed critical date with a partner stamp",
		async () => {
			const deal_id = await deal();
			const p = await propose({
				kind: "add_critical_date",
				deal_id,
				kind_label: "Lease expiration",
				due_on: "2027-01-03",
				source: "Example source",
				note: "Example note",
			});
			const response = await decide(p);
			assert.equal(response.status, 200);
			const result = z
				.object({ kind: z.literal("critical_date"), id: z.string() })
				.parse(response.body.result);
			assert.deepEqual(
				(
					await db.query(
						`select kind, status, due_on::text, source, note, confirmed_by_user_id
			from critical_date where id = $1 and deal_id = $2`,
						[result.id, deal_id],
					)
				).rows,
				[
					{
						kind: "lease_end",
						status: "open",
						due_on: "2027-01-03",
						source: "Example source",
						note: "Example note",
						confirmed_by_user_id: joe,
					},
				],
			);
			assert.deepEqual(await decide(p), response);
		},
	);

	await t.test(
		"verifies the invoice's deal, exact unpaid version and payment date",
		async () => {
			const deal_id = await deal();
			const twin = await deal();
			const invoice = randomUUID();
			const unversioned = randomUUID();
			await seeded(`insert into deal_phase_change (deal_id, phase, happened_at)
			values ('${deal_id}', 'closed', '2020-01-01'), ('${twin}', 'closed', '2020-01-01');
			insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ('${joe}', 1, '${dell}', 0.8);
			insert into commission (deal_id, gross) values ('${deal_id}', 1000);
			insert into commission_payment (id, deal_id, amount, invoiced_on)
			values ('${invoice}', '${deal_id}', 12.34, '2020-01-02'),
				('${unversioned}', '${deal_id}', 23.45, '2020-01-02');
			delete from change where table_name = 'commission_payment' and record = jsonb_build_object('id', '${unversioned}'::uuid)`);
			const action = {
				kind: "mark_paid",
				deal_id,
				commission_id: invoice,
				base_version: await version("commission_payment", invoice),
				received_on: "2020-02-03",
			} satisfies ProposalAction;
			const foreign = await propose({ ...action, deal_id: twin });
			assert.equal((await decide(foreign)).body.status, "stale");
			const early = await propose({ ...action, received_on: "2020-01-01" });
			const refused = await decide(early);
			assert.equal(refused.body.status, "refused");
			assert.equal(refused.body.reason, "payment_date_out_of_range");
			assert.deepEqual(refused.body.record, {
				kind: "deal",
				id: deal_id,
				href: `${issuer}/deals?deal=${deal_id}`,
			});
			assert.deepEqual(await state(early), {
				status: "refused",
				confirmed_by: null,
			});
			const p = await propose(action);
			const second = await propose(action);
			const response = await decide(p);
			assert.equal(response.status, 200);
			assert.deepEqual(response.body.result, {
				kind: "payment",
				id: invoice,
				href: `${issuer}/invoices`,
			});
			assert.deepEqual(
				(
					await db.query(
						"select received_on::text, changed_by_user_id from commission_payment where id = $1",
						[invoice],
					)
				).rows,
				[{ received_on: "2020-02-03", changed_by_user_id: joe }],
			);
			assert.deepEqual(await decide(p), response);
			assert.equal((await decide(second)).body.status, "stale");
			const nullable = await propose({
				...action,
				commission_id: unversioned,
				base_version: null,
			});
			assert.equal((await decide(nullable)).body.status, "saved");
		},
	);

	async function waitForLocks(fragment: string, count: number) {
		const deadline = Date.now() + 5_000;
		while (Date.now() < deadline) {
			await db.query("select pg_stat_clear_snapshot()");
			const {
				rows: [row],
			} = await db.query<{ count: number }>(
				`select count(*)::int from pg_stat_activity where datname = current_database()
					and pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%' || $1 || '%'`,
				[fragment],
			);
			if (row?.count === count) return;
		}
		assert.fail(`Expected ${count} waiters on ${fragment}`);
	}

	for (const [first, second] of [
		["confirm", "confirm"],
		["confirm", "decline"],
		["decline", "confirm"],
	] as const) {
		await t.test(
			`serializes ${first} before ${second} under the originating grant lock`,
			async () => {
				const id = await deal();
				const p = await propose(note(id));
				await db.query("begin");
				await db.query(
					"select id from doctorcre_auth.claude_grant where id = $1 for update",
					[connection],
				);
				const firstReply = decide(p, first);
				let secondReply: ReturnType<typeof decide> | undefined;
				try {
					await waitForLocks("lock_claude_decision_grant(", 1);
					secondReply = decide(p, second);
					await waitForLocks("lock_claude_decision_grant(", 2);
				} finally {
					await db.query("rollback");
				}
				const response = await firstReply;
				assert.deepEqual(await secondReply, response);
				assert.deepEqual(await decide(p, "decline"), response);
				assert.equal(
					response.body.status,
					first === "confirm" ? "saved" : "denied",
				);
				assert.equal(await noteCount(id), first === "confirm" ? 1 : 0);
				assert.deepEqual(await state(p), {
					status: response.body.status,
					confirmed_by: first === "confirm" ? joe : null,
				});
			},
		);
	}

	for (const appFirst of [true, false]) {
		await t.test(
			`serializes with an app replacement when the ${appFirst ? "app" : "confirmation"} wins`,
			async () => {
				const id = await deal();
				const { ids, ...proofs } = await steps(id, true, true);
				const p = await propose(
					{ kind: "complete_deal_actions", deal_id: id, ...proofs },
					{ steps: ids },
				);
				const appReplace = async () => {
					const { ordinary_step } = proofs;
					assert.ok(ordinary_step);
					return partnerApp.request(
						`${issuer}/api/engine/next-steps`,
						{
							method: "POST",
							headers: { ...joeHeaders, "Content-Type": "application/json" },
							body: JSON.stringify({
								idempotency_key: randomUUID(),
								deal_id: id,
								what: "New app wording",
								replaces: "current",
								seen_current_step: {
									next_step_id: ordinary_step.next_step_id,
									change_id: ordinary_step.base_version,
								},
							}),
						},
						env,
					);
				};
				await db.query("begin");
				await db.query("select id from deal where id = $1 for no key update", [
					id,
				]);
				let appReply: ReturnType<typeof appReplace> | undefined;
				let confirmReply: ReturnType<typeof decide> | undefined;
				try {
					if (appFirst) appReply = appReplace();
					else confirmReply = decide(p);
					await waitForLocks('from "deal"', 1);
					if (appFirst) confirmReply = decide(p);
					else appReply = appReplace();
					await waitForLocks('from "deal"', 2);
				} finally {
					await db.query("rollback");
				}
				assert.equal((await appReply)?.status, appFirst ? 201 : 409);
				assert.equal(
					(await confirmReply)?.body.status,
					appFirst ? "stale" : "saved",
				);
				const { rows } = await db.query(
					"select status from next_step where id = any($1) order by status",
					[ids],
				);
				assert.deepEqual(
					rows.map(({ status }) => status),
					appFirst ? ["cancelled", "open"] : ["done", "done"],
				);
			},
		);
	}

	await t.test(
		"a confirmation holding the grant commits before a later revocation",
		async () => {
			const id = await deal();
			const grantId = await grant();
			const p = await propose(note(id), { grantId });
			await db.query("begin");
			await db.query("select id from deal where id = $1 for no key update", [
				id,
			]);
			const confirm = decide(p);
			let revoke: Promise<Response> | undefined;
			try {
				await waitForLocks('from "deal"', 1);
				revoke = Promise.resolve(
					partnerApp.request(
						`${issuer}/auth/claude-connections/${grantId}/revoke`,
						{
							method: "POST",
							headers: joeHeaders,
						},
						env,
					),
				);
				await waitForLocks("set revoked_at", 1);
			} finally {
				await db.query("rollback");
			}
			assert.equal((await confirm).body.status, "saved");
			assert.equal((await revoke)?.status, 204);
			assert.equal((await decide(p)).body.status, "revoked");
			assert.deepEqual(await state(p), { status: "saved", confirmed_by: joe });
			assert.equal(await noteCount(id), 1);
		},
	);

	await t.test(
		"handles expiry, revocation and redacts saved results after evidence or target loss",
		async () => {
			const id = await deal();
			const expired = await propose(note(id), { age: "31 minutes" });
			assert.equal((await decide(expired)).body.status, "expired");
			assert.deepEqual(await state(expired), {
				status: "expired",
				confirmed_by: null,
			});

			const grantId = await grant();
			const revoked = await propose(note(id), { grantId });
			await db.query("begin");
			await db.query(
				"update doctorcre_auth.claude_grant set revoked_at = now() where id = $1",
				[grantId],
			);
			const revokedReply = decide(revoked);
			try {
				await waitForLocks("lock_claude_decision_grant(", 1);
			} finally {
				await db.query("commit");
			}
			assert.equal((await revokedReply).body.status, "revoked");
			const timedOutGrant = await grant();
			const timedOut = await propose(note(id), { grantId: timedOutGrant });
			await db.query(
				`update doctorcre_auth.claude_grant
			set created_at = now() - interval '721 hours', expires_at = now() - interval '1 hour' where id = $1`,
				[timedOutGrant],
			);
			assert.equal((await decide(timedOut)).body.status, "revoked");
			assert.equal(await noteCount(id), 0);

			const evidence = await steps(id, true, false);
			const step = evidence.ids[0];
			assert.ok(step);
			const usedGrant = await grant();
			const p = await propose(note(id), {
				grantId: usedGrant,
				evidence: [{ kind: "step", id: step }],
			});
			const response = await decide(p);
			assert.equal(response.body.status, "saved");
			assert.deepEqual(await decide(p, "decline"), response);
			await seeded(
				`update next_step set owner_party_id = null where id = '${step}'`,
			);
			for (const decision of ["confirm", "decline"] as const) {
				assert.deepEqual((await decide(p, decision)).body, {
					status: "saved",
					proposal_id: p.proposal_id,
					confirmed_at: response.body.confirmed_at,
				});
			}
			await db.query(
				"update doctorcre_auth.claude_grant set revoked_at = now() where id = $1",
				[usedGrant],
			);
			for (const decision of ["confirm", "decline"] as const)
				assert.deepEqual((await decide(p, decision)).body, {
					status: "revoked",
					proposal_id: p.proposal_id,
				});

			const other = await deal();
			const target = await propose(note(other));
			const saved = await decide(target);
			await seeded(`delete from activity_about where deal_id = '${other}';
			delete from deal_party where deal_id = '${other}';
			delete from deal where id = '${other}'`);
			for (const decision of ["confirm", "decline"] as const)
				assert.deepEqual((await decide(target, decision)).body, {
					status: "saved",
					proposal_id: target.proposal_id,
					confirmed_at: saved.body.confirmed_at,
				});
		},
	);

	await t.test(
		"rolls back a permanent second write refusal and a transient post-receipt failure",
		async () => {
			const id = await deal();
			const { ids, ...proofs } = await steps(id, true, true);
			const action = {
				kind: "complete_deal_actions",
				deal_id: id,
				...proofs,
				outcome,
			} satisfies ProposalAction;
			const permanent = await propose(action, { steps: ids });
			const transient = await propose(action, { steps: ids });
			const untouched = async (p: typeof permanent, status: string) => {
				assert.deepEqual(await state(p), { status, confirmed_by: null });
				assert.equal(
					(
						await db.query(
							"select from next_step where id = any($1) and status = 'open'",
							[ids],
						)
					).rowCount,
					2,
				);
				assert.equal(
					(
						await db.query(
							`select from change where table_name = 'next_step' and new_value->>'resolution' = 'done'
				and (record->>'id')::uuid = any($1)`,
							[ids],
						)
					).rowCount,
					0,
				);
			};
			await db.query(`alter table next_step add constraint example_refusal
			check (id <> '${ids[1]}' or status <> 'done')`);
			try {
				assert.equal((await decide(permanent)).body.status, "refused");
				await untouched(permanent, "refused");
			} finally {
				await db.query("alter table next_step drop constraint example_refusal");
			}

			await db.query(`create function example_receipt_failure() returns trigger language plpgsql as $$
			begin raise exception 'example temporary failure' using errcode = '40001'; end $$;
			create constraint trigger example_receipt_failure after insert on save_receipt
			deferrable initially deferred for each row when (new.idempotency_key = '${transient.save_key}')
			execute function example_receipt_failure();`);
			try {
				assert.equal((await decide(transient)).status, 503);
				await untouched(transient, "pending");
			} finally {
				await db.query(
					"drop trigger example_receipt_failure on save_receipt; drop function example_receipt_failure()",
				);
			}
			const response = await decide(transient);
			assert.equal(response.body.status, "saved");
			assert.deepEqual(await decide(transient), response);
			assert.equal(
				(
					await db.query(
						"select from next_step where id = any($1) and status = 'done'",
						[ids],
					)
				).rowCount,
				2,
			);
		},
	);
});
