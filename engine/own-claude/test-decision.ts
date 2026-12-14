import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { fileURLToPath, URL } from "node:url";
import pg from "pg";
import { z } from "zod";
import { withPartnerAuth } from "../partner-auth.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";
import {
	type EvidenceRef,
	type ProposalAction,
	parseProposal,
} from "./actions.ts";
import { credential, digest } from "./grants.ts";
import { proposeSave } from "./proposals.ts";
import { callReadTool } from "./reads.ts";

const issuer = "https://app.example.test";
const resource = "https://engine.example.test/mcp";
const job = { job: "agent", for_user: "joe" };

export async function decisions(t: TestContext, upgraded: boolean) {
	const door = doorTest();
	await door.setup();
	const { db } = door;
	const lockObserver = new pg.Client({
		connectionString: door.connectionString,
	});
	const authRole = `decision_${randomUUID().replaceAll("-", "")}`;
	t.after(async () => {
		await lockObserver.end();
		await db.query(`rollback; drop role if exists ${authRole}`);
		await door.cleanup();
	});
	await lockObserver.connect();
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
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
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
			select $1, $2, 'example', 'Example Claude', 'https://example.test/callback', $3, $4,
				array['mcp:propose'], issued_at, issued_at + interval '720 hours'
			from (select now() - interval '1 minute' as issued_at) fixture_clock`,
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
	async function state(proposal: { proposal_id: string }) {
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
		"requires current deal guidance through partner confirmation",
		async () => {
			const id = await deal();
			const other = await deal();
			const old = await propose(note(id));
			const rule = randomUUID();
			const privateRule = randomUUID();
			const unrelated = randomUUID();
			const addRule = (item: string, gate = "deal_save", owner?: string) =>
				db.query(`begin;
				select set_config('engine.user_id', '${owner ?? joe}', true);
				insert into knowledge_item (id, kind, private_to_user_id) values
					('${item}', 'company_rule', ${owner ? `'${owner}'` : "null"});
				insert into knowledge_revision (item_id, title, notes, gate_on)
					values ('${item}', 'Check terms', 'Read the example terms.', '{${gate}}');
				insert into knowledge_scope (item_id, version, deal_id) values ('${item}', 1, '${id}');
				insert into knowledge_source (item_id, version, locator) values ('${item}', 1, 'Example terms');
				insert into knowledge_revision_topic (item_id, version, topic) values ('${item}', 1, 'deal_follow_up');
				select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
				select decide_knowledge_revision('${item}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
				commit;`);
			await addRule(rule);
			await addRule(privateRule, "deal_save", dell);
			const read = async (deal_id: string, topic?: string) =>
				(
					await callReadTool(
						"get_deal",
						{ deal_id, topic },
						{
							origin: issuer,
							connectionString: door.readerUrl,
							partner: { id: joe, slug: "joe", scopes: ["mcp:read"] },
						},
					)
				).structuredContent;
			const detail = await read(id, "deal_follow_up");
			assert.partialDeepStrictEqual(detail, {
				save_requirements: [
					{
						item_id: rule,
						version: 1,
						notes: "Read the example terms.",
						sources: [{ locator: "Example terms" }],
						evidence: { href: `${issuer}/api/engine/knowledge/${rule}/1` },
					},
				],
				guidance: { cards: [{ item_id: rule }], total_matches: 1 },
			});
			assert.ok(!JSON.stringify(detail).includes(privateRule));
			assert.deepEqual((await read(other)).save_requirements, []);
			assert.partialDeepStrictEqual(await read(id, "negotiation"), {
				guidance: { cards: [], total_matches: 0 },
			});
			assert.equal((await decide(old)).body.status, "stale");
			const access = credential();
			await db.query(
				`insert into doctorcre_auth.claude_token
				(digest, grant_id, grant_expires_at, kind, created_at, expires_at)
				select $1, id, expires_at, 'access', created_at, created_at + interval '5 minutes'
				from doctorcre_auth.claude_grant where id = $2`,
				[digest(access), connection],
			);
			const submit = async (requirements_hash?: string) => {
				const response = await proposeSave(
					{ issuer, resource },
					access,
					{
						reader: door.readerUrl,
						writer: door.writerUrl,
					},
					{
						action: note(id),
						request_id: randomUUID(),
						evidence: [{ kind: "deal", id }],
						requirements_hash,
					},
				);
				assert.ok("result" in response);
				return response.result;
			};
			assert.equal((await submit()).code, "stale");
			const hash = z.string().parse(detail.requirements_hash);
			const pending = async () => {
				const proposal_id = z.uuid().parse((await submit(hash)).proposal_id);
				const {
					rows: [row],
				} = await db.query<{ save_key: string }>(
					"select save_key from claude_proposal where id = $1",
					[proposal_id],
				);
				assert.ok(row);
				return { proposal_id, save_key: row.save_key };
			};
			const valid = await pending();
			const changed = await pending();
			const review = async (proposal_id: string) =>
				(
					await partnerApp.request(
						`${issuer}/api/engine/claude/review/${proposal_id}`,
						{ headers: joeHeaders },
						env,
					)
				).json();
			await addRule(unrelated, "email_draft");
			assert.partialDeepStrictEqual(await review(valid.proposal_id), {
				status: "pending",
				can_decide: true,
			});
			assert.equal((await decide(valid)).body.status, "saved");
			await addRule(randomUUID());
			assert.equal((await submit(hash)).code, "stale");
			assert.partialDeepStrictEqual(await review(changed.proposal_id), {
				status: "stale",
				can_decide: false,
			});
			assert.equal((await decide(changed)).body.status, "stale");
			assert.deepEqual(await state(changed), {
				status: "stale",
				confirmed_by: null,
			});
			assert.equal((await decide(valid)).body.status, "saved");
			assert.equal(await noteCount(id), 1);
		},
	);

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
	if (upgraded) {
		const checkRepaired = await repairedCopy();
		await t.test(
			"reviews and completes the original actions from a repaired copy",
			checkRepaired,
		);
	}
	await writerRaces();
	await t.test(
		"keeps the held ordinary step date with a newer call follow-up",
		heldDate,
	);
	if (upgraded) return;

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
				await assertCompletionHistory(id, completed);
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
		"refuses an unsupported date label before proposing a save",
		async () => {
			const deal_id = await deal();
			const action = {
				kind: "add_critical_date",
				deal_id,
				kind_label: "Inspection",
				due_on: "2027-01-03",
				source: "Example source",
			} as const;
			assert.deepEqual(
				parseProposal({
					action,
					request_id: randomUUID(),
					evidence: [{ kind: "deal", id: deal_id }],
				}),
				{ code: "invalid_input" },
			);
			const prior = await propose(action);
			assert.equal((await decide(prior)).body.status, "refused");
			assert.deepEqual(await state(prior), {
				status: "refused",
				confirmed_by: null,
			});
			assert.equal(
				(
					await db.query("select from critical_date where deal_id = $1", [
						deal_id,
					])
				).rowCount,
				0,
			);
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

	async function waitForLocks(fragment: string | string[], count: number) {
		const deadline = Date.now() + 5_000;
		const patterns = (typeof fragment === "string" ? [fragment] : fragment).map(
			(part) => `%${part}%`,
		);
		// Each autocommit query gets fresh activity while the test holds its locks.
		while (Date.now() < deadline) {
			const { rows } = await lockObserver.query<{ query: string }>(
				`select query from pg_stat_activity where datname = current_database()
					and pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like any($1)`,
				[patterns],
			);
			if (rows.length === count) return rows;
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

	async function appPost(path: string, args: object) {
		const response = await partnerApp.request(
			`${issuer}/api/engine/${path}`,
			{
				method: "POST",
				headers: { ...joeHeaders, "Content-Type": "application/json" },
				body: JSON.stringify(args),
			},
			env,
		);
		return [
			response.status,
			z.record(z.string(), z.unknown()).parse(await response.json()),
		] as const;
	}

	async function queueRace<T, U>(
		id: string,
		first: () => Promise<T>,
		second: () => Promise<U>,
		docFirst = false,
	) {
		const dealWriters = ["from deal where", 'from "deal"', "update proposal"];
		await db.query("begin");
		let firstReply: Promise<T> | undefined;
		let secondReply: Promise<U> | undefined;
		try {
			await db.query("select id from deal where id = $1 for no key update", [
				id,
			]);
			firstReply = first();
			const [waiter] = await waitForLocks(dealWriters, 1);
			if (docFirst) {
				assert.ok(waiter);
				assert.match(
					waiter.query,
					/select id from deal where .* for no key update/,
					"Doc takes the deal write lock at its target check",
				);
			}
			secondReply = second();
			await waitForLocks(dealWriters, 2);
		} finally {
			await db.query("rollback");
			await Promise.allSettled([firstReply, secondReply]);
		}
		return Promise.all([firstReply, secondReply]);
	}

	function writerCases() {
		const writers = [
			{ name: "create", opens: true, status: 201 },
			{ name: "replace", status: 201 },
			{ name: "complete", status: 200 },
			{ name: "edit owner", status: 200 },
			{ name: "end", status: 200 },
			{ name: "reopen", opens: true, ended: true, status: 200 },
			{ name: "undo", opens: true, ended: true, appOnly: true, status: 200 },
			{ name: "accept suggestion", opens: true, appOnly: true, status: 200 },
			{ name: "accept held step", appOnly: true, status: 200 },
			{ name: "confirm Doc step", opens: true, appOnly: true, status: 200 },
			{ name: "note with plan", jobOnly: true, status: 201 },
		] as const;
		return writers.flatMap((writer) =>
			(["app", "job"] as const)
				.filter((door) =>
					door === "app" ? !("jobOnly" in writer) : !("appOnly" in writer),
				)
				.map((doorName) => ({ writer, doorName })),
		);
	}

	async function writerRaces() {
		for (const { writer, doorName } of writerCases()) {
			for (const action of ["completion", "replacement"] as const) {
				for (const writerFirst of [true, false]) {
					await t.test(
						`${doorName} ${writer.name} vs Claude ${action}: ${writerFirst ? "writer" : "Claude"} first`,
						() => raceWriter({ writer, doorName, action, writerFirst }),
					);
				}
			}
		}
	}

	async function raceWriter({
		writer,
		doorName,
		action,
		writerFirst,
	}: ReturnType<typeof writerCases>[number] & {
		action: "completion" | "replacement";
		writerFirst: boolean;
	}) {
		const { name, status } = writer;
		const deal_id = await deal();
		const opens = "opens" in writer;
		const ended = "ended" in writer;
		const { ids, ordinary_step, post_call_actions } = await steps(
			deal_id,
			!opens || ended,
			true,
		);
		const ordinaryId = ordinary_step?.next_step_id;
		const call = post_call_actions[0];
		assert.ok(call);
		if (ended) {
			assert.equal(
				(
					await door.save(job, `next-steps/${ordinaryId}/end`, {
						idempotency_key: randomUUID(),
						resolution: "done",
					})
				)[0],
				200,
			);
		}

		if (name === "accept held step")
			await seeded(`update next_step set due_on = '2024-12-31',
			hold_until = '2099-01-01' where id = '${ordinaryId}'`);

		const change_id = ordinary_step
			? ended || name === "accept held step"
				? await version("next_step", ordinary_step.next_step_id)
				: ordinary_step.base_version
			: null;
		const seen =
			ordinaryId && change_id !== null
				? { next_step_id: ordinaryId, change_id }
				: null;
		const p = await propose(
			action === "completion"
				? {
						kind: "complete_deal_actions",
						deal_id,
						ordinary_step:
							ended || !seen
								? null
								: {
										next_step_id: seen.next_step_id,
										base_version: seen.change_id,
									},
						post_call_actions,
						outcome,
					}
				: {
						kind: "set_next_step",
						deal_id,
						what: "Example Claude replacement",
						due_on: null,
						seen_current_step: ended ? null : seen,
						seen_call_follow_up: {
							next_step_id: call.next_step_id,
							change_id: call.base_version,
						},
					},
			{ steps: ended ? [call.next_step_id] : ids },
		);
		const writerKey = randomUUID();
		const what = "Example competing step";
		const path = `next-steps/${ordinaryId}`;
		let proposalId: string | undefined;
		const save = (route: string, body: object) =>
			doorName === "app"
				? appPost(route, { idempotency_key: writerKey, ...body })
				: door.save(job, route, {
						idempotency_key: writerKey,
						...body,
					});
		let write: () => ReturnType<typeof save>;
		switch (name) {
			case "create":
				write = () => save("next-steps", { deal_id, what });
				break;
			case "replace":
				write = () =>
					save("next-steps", {
						deal_id,
						what,
						replaces: "current",
						...(doorName === "app" && { seen_current_step: seen }),
					});
				break;
			case "complete":
				write = () =>
					save("next-steps/complete", {
						deal_id,
						...(doorName === "app" && { seen_current_step: seen }),
					});
				break;
			case "edit owner":
				write = () =>
					save(`${path}/changes`, {
						seen_change_id: change_id,
						strict_version: true,
						require_open: true,
						owner_party_id: null,
					});
				break;
			case "end":
				write = () =>
					save(`${path}/end`, {
						base_version: change_id,
						resolution: "done",
					});
				break;
			case "reopen":
				write = () => save(`${path}/reopen`, { base_version: change_id });
				break;
			case "undo":
				write = () => save(`${path}/undo-automatic-resolution`, { change_id });
				break;
			case "accept suggestion":
			case "accept held step": {
				const activity_id = randomUUID();
				await seeded(`insert into activity (id, kind, happened_at, summary)
				values ('${activity_id}', 'meeting', '2025-01-01T18:00:00Z', 'Example evidence');
				insert into activity_about (activity_id, deal_id) values ('${activity_id}', '${deal_id}')`);
				const [stored, candidate] = await door.save(job, "proposals", {
					idempotency_key: randomUUID(),
					deal_id,
					activity_id,
					evidence: "Example evidence",
					...(name === "accept held step"
						? { kind: "next_step_done", next_step_id: ordinaryId }
						: { kind: "next_step", what }),
				});
				assert.equal(stored, 201, JSON.stringify(candidate));
				proposalId = z.uuid().parse(candidate.proposal_id);
				write = () =>
					save(`proposals/${proposalId}/decision`, {
						decision: "accept",
					});
				break;
			}
			case "confirm Doc step": {
				const turn = randomUUID();
				await db.query(
					`with conversation as (
					insert into doc_conversation (owner_user_id) values ($1) returning id
				) insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
					request_hash, question, state, answer)
				select $2, id, $1, 1, gen_random_uuid(), 'example', 'Sample', 'answered', $3
				from conversation`,
					[
						joe,
						turn,
						{
							kind: "answer",
							text: "Proposed save",
							sources: [],
							proposal: {
								kind: "next_step",
								what,
								due_on: null,
								target: {
									ref: { kind: "deal", id: deal_id },
									href: `${issuer}/deals?deal=${deal_id}`,
								},
							},
						},
					],
				);
				write = () => save(`doc/turns/${turn}/confirmation`, { edits: {} });
				break;
			}
			case "note with plan":
				write = () =>
					save("activities/deal-note", {
						deal_id,
						text: "Example note plus plan",
						plan: { what, due_on: "2027-01-01" },
					});
				break;
		}

		const before = await completionState(deal_id, p);
		const confirm = () => decide(p);
		const [written, decision] = writerFirst
			? await queueRace(deal_id, write, confirm, name === "confirm Doc step")
			: await queueRace(deal_id, confirm, write).then(
					([decision, written]) => [written, decision] as const,
				);
		const jobCompletesReplacement =
			doorName === "job" &&
			name === "complete" &&
			!writerFirst &&
			action === "replacement";
		const unguardedReplacement =
			name === "note with plan" ||
			name === "accept suggestion" ||
			(doorName === "job" && name === "replace");
		const writerSaved =
			writerFirst ||
			unguardedReplacement ||
			jobCompletesReplacement ||
			(opens && action === "completion");
		assert.equal(
			written[0],
			writerSaved ? status : name === "accept held step" ? 422 : 409,
			JSON.stringify(written),
		);
		assert.equal(decision.status, 200);
		assert.equal(decision.body.status, writerFirst ? "stale" : "saved");
		const after = await completionState(deal_id, p);
		assert.deepEqual(after.proposal, {
			status: writerFirst ? "stale" : "saved",
			confirmed_by: writerFirst ? null : joe,
		});
		assert.equal(after.receipts.length, writerFirst ? 0 : 1);
		const { rowCount } = await db.query(
			"select from save_receipt where idempotency_key = $1",
			[writerKey],
		);
		assert.equal(rowCount, writerSaved ? 1 : 0);
		const unrelated = (rows: typeof before.steps) =>
			rows.filter(
				(step) => step.owner_party_id === dell || step.item_title !== null,
			);
		assert.deepEqual(unrelated(after.steps), unrelated(before.steps));
		const stepWrites =
			(writerFirst && (name === "replace" || name === "note with plan")) ||
			(!writerFirst && unguardedReplacement && action === "replacement")
				? 2
				: 1;
		const claudeWrites = writerFirst
			? 0
			: (opens ? 1 : 2) + Number(action === "replacement");
		assert.equal(
			after.audit.length - before.audit.length,
			claudeWrites + (writerSaved ? stepWrites : 0),
		);
		const newAudit = after.audit.slice(before.audit.length);
		const claudeCompletions = newAudit.filter(
			({ new_value }) =>
				z
					.object({ completion_outcome: z.literal(outcome) })
					.safeParse(new_value).success,
		);
		assert.deepEqual(
			claudeCompletions.map(({ record }) => record.id),
			!writerFirst && action === "completion"
				? ended
					? [call.next_step_id]
					: ids
				: [],
		);
		assert.ok(
			claudeCompletions.every((event) => event.changed_by_user_id === joe),
		);

		const beforeCall = before.steps.find(({ id }) => id === call.next_step_id);
		assert.deepEqual(
			after.steps.find(({ id }) => id === call.next_step_id),
			writerFirst
				? beforeCall
				: {
						...beforeCall,
						status: action === "completion" ? "done" : "cancelled",
						completion_outcome: action === "completion" ? outcome : null,
					},
		);
		if (writerSaved) {
			if (jobCompletesReplacement) {
				const result = z.object({ id: z.uuid() }).parse(decision.body.result);
				assert.equal(written[1].next_step_id, result.id);
				assert.deepEqual(
					after.steps.find(({ id }) => id === result.id)?.status,
					"done",
				);
			} else if (name === "edit owner")
				assert.equal(
					after.steps.find(({ id }) => id === ordinaryId)?.owner_party_id,
					null,
				);
			else if (
				name === "end" ||
				name === "complete" ||
				name === "accept held step"
			)
				assert.equal(
					after.steps.find(({ id }) => id === ordinaryId)?.status,
					"done",
				);
			else if (ended)
				assert.equal(
					after.steps.find(({ id }) => id === ordinaryId)?.status,
					"open",
				);
			else
				assert.equal(
					after.steps.filter(
						(step) => step.what === what && step.status === "open",
					).length,
					1,
				);
		}
		if (proposalId) {
			const { rows } = await db.query(
				"select status from proposal where id = $1",
				[proposalId],
			);
			assert.deepEqual(rows, [
				{ status: writerSaved ? "accepted" : "pending" },
			]);
		}
		assert.equal(
			(
				await db.query(
					`select from activity a join activity_about aa on a.id = aa.activity_id
		where aa.deal_id = $1 and a.summary = 'Example note plus plan'`,
					[deal_id],
				)
			).rowCount,
			name === "note with plan" ? 1 : 0,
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

	async function assertCompletionHistory(
		id: string,
		completed: { change_id: number }[],
	) {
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
						verb: z.string().nullable(),
						actor: z.string().nullable(),
						new_value: z.unknown(),
					}),
				),
			})
			.parse(await detail.json());
		const completions = events.filter(({ verb }) => verb === "complete-action");
		assert.deepEqual(
			completions.map(({ id }) => id).sort(),
			completed.map(({ change_id }) => String(change_id)).sort(),
		);
		for (const event of completions) {
			assert.equal(event.actor, "joe");
			z.object({ completion_outcome: z.literal(outcome) }).parse(
				event.new_value,
			);
		}
	}

	async function completionState(
		id: string,
		p: Awaited<ReturnType<typeof propose>>,
	) {
		const {
			rows: [snapshot],
		} = await db.query<{
			steps: Array<{
				id: string;
				what: string;
				status: string;
				completion_outcome: string | null;
				owner_party_id: string | null;
				item_title: string | null;
			}>;
			audit: Array<{
				id: number;
				record: { id: string };
				new_value: unknown;
				changed_by_user_id: string | null;
			}>;
			receipts: Record<string, unknown>[];
			proposal: { status: string; confirmed_by: string | null } | null;
		}>(
			`select
				(select coalesce(jsonb_agg(to_jsonb(s) order by s.id), '[]') from (
					select id, what, status, completion_outcome, owner_party_id, item_title
					from next_step where deal_id = $1
				) s) as steps,
				(select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]') from (
					select c.id::int, c.record, c.new_value, c.changed_by_user_id
					from change c join next_step s on c.record = jsonb_build_object('id', s.id)
					where c.table_name = 'next_step' and s.deal_id = $1
				) c) as audit,
				(select coalesce(jsonb_agg(to_jsonb(r)), '[]') from save_receipt r
					where r.idempotency_key = $2) as receipts,
				(select jsonb_build_object('status', p.status, 'confirmed_by', r.knowledge_user_id)
					from claude_proposal p left join save_receipt r on r.idempotency_key = p.save_key
					where p.id = $3) as proposal`,
			[id, p.save_key, p.proposal_id],
		);
		assert.ok(snapshot);
		return snapshot;
	}

	async function repairedCopy() {
		const id = await deal();
		const ordinary = randomUUID();
		const followUp = randomUUID();
		const candidate = randomUUID();
		const call = randomUUID();
		await seeded(`
			drop index next_step_one_open_per_owner;
			create unique index next_step_one_open_per_owner on next_step (deal_id, party_id, owner_party_id)
				nulls not distinct where status = 'open' and item_title is null and owner_party_id is not null and property_id is null;
			insert into outside_id (source, value, deal_id) values ('old_system', '${id}', '${id}');
			insert into outside_id (source, value, party_id) values ('old_system', '${joe}', '${joe}');
			insert into public.actor (id, slug, kind, display_name) values ('${joe}', 'partner_one', 'human', 'Example Joe');
			insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Example active', true, 1);
			insert into public.party (id, kind, name, created_by, updated_by)
				values ('${client}', 'org', 'Example Client', '${joe}', '${joe}');
			insert into public.client (id, party_id, created_by, updated_by)
				values ('${client}', '${client}', '${joe}', '${joe}');
			insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Example lease', 1);
			insert into public.deal_phase (slug, label) values ('research', 'Example research');
			insert into public.deal (id, client_id, name, deal_type, phase, owner, created_by, updated_by)
				values ('${id}', '${client}', 'Example legacy deal', 'lease', 'research', 'partner_one', '${joe}', '${joe}');
			insert into public.next_action (id, subject_type, subject_id, owner_id, description, status, due_on,
				hold_until, created_at, updated_at, created_by)
				values ('${ordinary}', 'deal', '${id}', '${joe}', 'Example legacy ordinary', 'open',
				'2026-01-01', '2099-01-01', '2025-01-01', '2025-01-01', '${joe}');
			insert into public.capture_session (id, nonce, device_id, actor_id, mode, started_at, consent_announced_at,
				session_token_hash, expires_at, state_at)
				values ('${call}', 'example-nonce', 'example-device', '${joe}', 'meeting', '2025-02-01', '2025-02-01',
				'example-hash', '2025-02-02', '2025-02-01');
			insert into public.capture_post_call_candidate (id, session_id, idempotency_key, batch_hash, item_index,
				kind, deal_id, assignee_slug, action_description, evidence_quote, confidence)
				values ('${candidate}', '${call}', 'example', 'example', 0, 'assigned_action', '${id}',
				'partner_one', 'Example legacy follow-up', 'Example call quote', 1);
			insert into public.capture_post_call_action (id, candidate_id, deal_id, owner_id, description,
				accepted_by, accepted_at, updated_at, status)
				values ('${followUp}', '${candidate}', '${id}', '${joe}', 'Example legacy follow-up', '${joe}',
				'2025-02-01', '2025-02-01', 'open');
			insert into activity (id, kind, happened_at) values ('${call}', 'call', '2025-02-01');
			insert into activity_about (activity_id, deal_id) values ('${call}', '${id}');
			insert into next_step (deal_id, owner_party_id, what) values ('${id}', '${dell}', 'Other partner step');
			insert into next_step (deal_id, owner_party_id, what, item_title, source_ref)
				values ('${id}', '${joe}', 'Example checklist', 'Example checklist', 'example')
		`);
		await db.query(
			`begin; ${await readSchema("copy-deal-next-steps.sql")}; commit`,
		);
		const copied = () =>
			db.query<{
				id: string;
				call_activity_id: string | null;
				call_evidence_quote: string | null;
			}>(
				"select id, call_activity_id, call_evidence_quote from next_step where deal_id = $1 and owner_party_id = $2 and item_title is null order by call_activity_id nulls first",
				[id, joe],
			);
		assert.deepEqual((await copied()).rows, [
			{ id: ordinary, call_activity_id: null, call_evidence_quote: null },
		]);
		await db.query(await readSchema("add-deal-next-step-kinds.sql"));
		await db.query(await readSchema("add-deal-step-completion-outcome.sql"));
		const script = fileURLToPath(
			new URL(
				"../../schema/backfill-deal-next-step-kinds.sql",
				import.meta.url,
			),
		);
		const repair = spawnSync(
			"psql",
			["-X", "-f", script, door.connectionString],
			{ encoding: "utf8" },
		);
		if (repair.error) throw repair.error;
		assert.equal(repair.status, 0, repair.stderr);
		assert.deepEqual((await copied()).rows, [
			{ id: ordinary, call_activity_id: null, call_evidence_quote: null },
			{
				id: followUp,
				call_activity_id: call,
				call_evidence_quote: "Example call quote",
			},
		]);

		return async () => {
			const read = await callReadTool(
				"get_deal",
				{ deal_id: id },
				{
					origin: issuer,
					connectionString: door.readerUrl,
					partner: { id: joe, slug: "joe", scopes: ["mcp:read"] },
				},
			);
			const step = z.object({ id: z.uuid(), version: z.number().int() });
			const { current_step, post_call_actions } = z
				.object({
					current_step: step,
					post_call_actions: z.tuple([step]),
				})
				.parse(read.structuredContent);
			assert.deepEqual(current_step, {
				id: ordinary,
				version: await version("next_step", ordinary),
			});
			assert.deepEqual(post_call_actions, [
				{ id: followUp, version: await version("next_step", followUp) },
			]);
			const p = await propose(
				{
					kind: "complete_deal_actions",
					deal_id: id,
					outcome,
					ordinary_step: {
						next_step_id: current_step.id,
						base_version: current_step.version,
					},
					post_call_actions: post_call_actions.map(({ id, version }) => ({
						next_step_id: id,
						base_version: version,
					})),
				},
				{ steps: [ordinary, followUp] },
			);
			const review = await partnerApp.request(
				`${issuer}/api/engine/claude/review/${p.proposal_id}`,
				{ headers: joeHeaders },
				env,
			);
			assert.equal(review.status, 200);
			const { save_key, step_evidence } = z
				.object({
					save_key: z.uuid(),
					step_evidence: z.array(z.object({ id: z.uuid() })),
				})
				.parse(await review.json());
			assert.equal(save_key, p.save_key);
			assert.deepEqual(
				step_evidence.map(({ id }) => id),
				[ordinary, followUp],
			);
			for (const [expected, fields] of [
				[ordinary, {}],
				[
					followUp,
					{
						call: { activity_id: call, evidence_quote: "Example call quote" },
					},
				],
			] as const) {
				const [code, body] = await appPost("next-steps", {
					idempotency_key: randomUUID(),
					deal_id: id,
					what: "Example duplicate",
					...fields,
				});
				assert.deepEqual(
					[code, body.error, body.next_step_id],
					[409, "open_step_exists", expected],
				);
			}

			const before = await completionState(id, p);
			const saved = await decide({ proposal_id: p.proposal_id, save_key });
			assert.equal(saved.body.status, "saved");
			const completed = await Promise.all(
				[ordinary, followUp].map(async (next_step_id) => ({
					next_step_id,
					change_id: await version("next_step", next_step_id),
				})),
			);
			assert.deepEqual(saved.body.result, {
				kind: "complete_deal_actions",
				id,
				href: `${issuer}/deals?deal=${id}`,
				completed,
			});
			const committed = await completionState(id, p);
			assert.deepEqual(
				committed.steps,
				before.steps.map((step) =>
					[ordinary, followUp].some((id) => id === step.id)
						? { ...step, status: "done", completion_outcome: outcome }
						: step,
				),
			);
			assert.equal(committed.audit.length, before.audit.length + 2);
			assert.equal(committed.receipts.length, 1);
			assert.deepEqual(await decide(p), saved);
			assert.deepEqual(await completionState(id, p), committed);

			await assertCompletionHistory(id, completed);
			for (const { next_step_id, change_id } of completed) {
				assert.equal(
					(
						await appPost(`next-steps/${next_step_id}/reopen`, {
							idempotency_key: randomUUID(),
							base_version: change_id,
						})
					)[0],
					200,
				);
			}
			assert.deepEqual((await completionState(id, p)).steps, before.steps);
			await assert.rejects(
				seeded(
					`update next_step set completion_outcome = 'Example invalid quote' where id = '${ordinary}'`,
				),
				{ code: "23514", constraint: "next_step_completion_outcome" },
			);
			await db.query("rollback");
			await assertCompletionHistory(id, completed);
		};
	}

	async function heldDate() {
		const id = await deal();
		const { ids } = await steps(id, true, true);
		const [ordinary, followUp] = ids;
		assert.ok(ordinary && followUp);
		const activity = randomUUID();
		await seeded(`
			update next_step set due_on = '2024-12-31', hold_until = '2099-01-01', created_at = '2024-12-01'
				where id = '${ordinary}';
			update next_step set due_on = '2025-03-01' where id = '${followUp}';
			delete from next_step where deal_id = '${id}' and owner_party_id = '${dell}';
			insert into activity (id, kind, happened_at, summary)
				values ('${activity}', 'meeting', '2025-01-01T18:00:00Z', 'Example meeting');
			insert into activity_about (activity_id, deal_id) values ('${activity}', '${id}')
		`);
		const [stored, candidate] = await door.save(job, "proposals", {
			idempotency_key: randomUUID(),
			deal_id: id,
			activity_id: activity,
			evidence: "Example evidence",
			kind: "next_step_done",
			next_step_id: ordinary,
		});
		assert.equal(stored, 201, JSON.stringify(candidate));
		assert.equal(
			(
				await appPost(`proposals/${candidate.proposal_id}/decision`, {
					idempotency_key: randomUUID(),
					decision: "accept",
				})
			)[0],
			200,
		);
		const {
			rows: [call],
		} = await db.query<{ call_activity_id: string }>(
			"select call_activity_id from next_step where id = $1",
			[followUp],
		);
		assert.ok(call);
		assert.equal(
			(
				await appPost("next-steps", {
					idempotency_key: randomUUID(),
					deal_id: id,
					what: "Newer call action",
					due_on: "2030-01-01",
					replaces: "current",
					seen_current_step: {
						next_step_id: followUp,
						change_id: await version("next_step", followUp),
					},
					call: {
						activity_id: call.call_activity_id,
						evidence_quote: "Example call quote",
					},
				})
			)[0],
			201,
		);
		for (const view of ["next.deal_next_date", "next_partner.deal_next_date"]) {
			const { rows } = await db.query(
				`select due_on::text from ${view} where deal_id = $1`,
				[id],
			);
			assert.deepEqual(rows, [{ due_on: "2024-12-31" }]);
		}
	}

	for (const loss of ["evidence", "step", "target", "disconnect"] as const) {
		await t.test(
			`redacts every completion receipt field after ${loss} loss`,
			async () => {
				const id = await deal();
				const grantId = await grant();
				const { ids, ...proofs } = await steps(id, true, true);
				const date = randomUUID();
				await seeded(`insert into critical_date (id, deal_id, kind, due_on, source)
				values ('${date}', '${id}', 'other', '2027-01-01', 'manual')`);
				const p = await propose(
					{ kind: "complete_deal_actions", deal_id: id, ...proofs, outcome },
					{
						steps: ids,
						grantId,
						evidence: [{ kind: "critical_date", id: date }],
					},
				);
				const saved = await decide(p);
				assert.equal(saved.body.status, "saved");
				assert.deepEqual(saved.body.result, {
					kind: "complete_deal_actions",
					id,
					href: `${issuer}/deals?deal=${id}`,
					completed: await Promise.all(
						ids.map(async (next_step_id) => ({
							next_step_id,
							change_id: await version("next_step", next_step_id),
						})),
					),
				});
				for (const decision of ["confirm", "decline"] as const) {
					assert.deepEqual(await decide(p, decision), saved);
					assert.deepEqual(await decide(p, decision, dellHeaders), {
						status: 404,
						body: { error: "unavailable" },
					});
				}
				if (loss === "evidence")
					await seeded(`delete from critical_date where id = '${date}'`);
				else if (loss === "step")
					await seeded(
						`update next_step set owner_party_id = null where id = '${ids[1]}'`,
					);
				else if (loss === "target")
					await seeded(`delete from critical_date where deal_id = '${id}';
					delete from next_step where deal_id = '${id}';
					delete from activity_about where deal_id = '${id}';
					delete from deal_party where deal_id = '${id}';
					delete from deal where id = '${id}'`);
				else {
					const revoked = await partnerApp.request(
						`${issuer}/auth/claude-connections/${grantId}/revoke`,
						{ method: "POST", headers: joeHeaders },
						env,
					);
					assert.equal(revoked.status, 204);
				}
				const committed = await completionState(id, p);
				for (const decision of ["confirm", "decline"] as const) {
					assert.deepEqual(await decide(p, decision), {
						status: 200,
						body:
							loss === "disconnect"
								? { status: "revoked", proposal_id: p.proposal_id }
								: {
										status: "saved",
										proposal_id: p.proposal_id,
										confirmed_at: saved.body.confirmed_at,
									},
					});
				}
				assert.deepEqual(await completionState(id, p), committed);
			},
		);
	}

	for (const [point, code] of [
		["second step", "23514"],
		["second step", "40001"],
		["receipt", "23514"],
		["receipt", "40001"],
	] as const) {
		const permanent = code === "23514";
		await t.test(
			`rolls back a ${permanent ? "permanent" : "transient"} failure at the ${point}`,
			async () => {
				const id = await deal();
				const { ids, ...proofs } = await steps(id, true, true);
				const p = await propose(
					{ kind: "complete_deal_actions", deal_id: id, ...proofs, outcome },
					{ steps: ids },
				);
				const before = await completionState(id, p);
				assert.deepEqual(before.proposal, {
					status: "pending",
					confirmed_by: null,
				});
				assert.equal(before.receipts.length, 0);
				const table = point === "second step" ? "next_step" : "save_receipt";
				const trigger =
					point === "second step"
						? `trigger example_save_failure after update on next_step
					for each row when (new.id = '${ids[1]}' and new.status = 'done')`
						: `constraint trigger example_save_failure after insert on save_receipt
					deferrable initially deferred for each row when (new.idempotency_key = '${p.save_key}')`;
				await db.query(`create function example_save_failure() returns trigger language plpgsql as $$
				begin raise exception 'example save failure' using errcode = '${code}'; end $$;
				create ${trigger} execute function example_save_failure();`);
				try {
					const response = await decide(p);
					if (permanent) {
						assert.deepEqual(response, {
							status: 200,
							body: {
								status: "refused",
								proposal_id: p.proposal_id,
								reason: "database_refused_the_statement",
								record: {
									kind: "deal",
									id,
									href: `${issuer}/deals?deal=${id}`,
								},
							},
						});
						assert.equal((await decide(p, "confirm", dellHeaders)).status, 404);
					} else {
						assert.equal(response.status, 503);
					}
					assert.deepEqual(await completionState(id, p), {
						...before,
						proposal: {
							status: permanent ? "refused" : "pending",
							confirmed_by: null,
						},
					});
				} finally {
					await db.query(
						`drop trigger example_save_failure on ${table}; drop function example_save_failure()`,
					);
				}
				if (permanent) return;
				const response = await decide(p);
				assert.equal(response.body.status, "saved");
				const committed = await completionState(id, p);
				assert.deepEqual(committed.proposal, {
					status: "saved",
					confirmed_by: joe,
				});
				assert.equal(committed.receipts.length, 1);
				assert.deepEqual(
					committed.steps.map((step) =>
						ids.some((id) => id === step.id)
							? { ...step, status: "open", completion_outcome: null }
							: step,
					),
					before.steps,
				);
				assert.equal(
					committed.steps.filter(
						(step) =>
							step.status === "done" && step.completion_outcome === outcome,
					).length,
					2,
				);
				assert.equal(committed.audit.length, before.audit.length + 2);
				assert.deepEqual(await decide(p), response);
				assert.deepEqual(await completionState(id, p), committed);
			},
		);
	}
}
