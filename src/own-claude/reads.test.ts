import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { readHomeEmailThread } from "../home-email-thread.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { credential, digest } from "./grants.ts";

const issuer = "https://app.example.test";
const resource = "https://engine.example.test/mcp";
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const client = id(3);
const deal = id(4);
const call = id(5);
const email = id(6);
const copy = id(7);
const privateMail = id(8);
const meeting = id(9);
const absentEmail = id(10);
const emptyBody = id(11);
const mcpResult = z.object({
	result: z.object({
		structuredContent: z.record(z.string(), z.unknown()),
		content: z.unknown(),
	}),
});
const body = `  ${"Example text ".repeat(30)}\n\t`;
const summary = "C".repeat(255);

test("Own Claude serves the signed-in read projections and exact filed text in both formats", async (t) => {
	const { db, setup, cleanup, request, readerUrl, connectionString } =
		doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback");
		await cleanup();
	});
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${client}', 'company', 'Example Cedar'),
			('${id(22)}', 'company', 'Example closed');
		insert into app_user (id, slug) values ('${joe}', 'joe'), ('${dell}', 'dell');
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into party_email (party_id, address, label) values ('${client}', 'cedar@example.test', 'work');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Cedar Suite', '${joe}'),
			('${id(21)}', 'Linked office', '${dell}'),
			('${id(22)}', 'Example closed', '${joe}'),
			('${id(23)}', 'Example lost', '${joe}');
		insert into deal_party (deal_id, party_id, role) select id, '${client}', 'client' from deal;
		insert into phase (slug, label) values ('research', 'Research'), ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal}', 'closed', '2026-01-01'), ('${id(22)}', 'closed', '2026-01-01'), ('${id(21)}', 'research', '2026-01-01');
		insert into imported_deal_board (deal_id, phase, outcome) values ('${id(23)}', 'research', 'lost');
		insert into activity (id, kind, happened_at, summary, calendar_review_user_id, calendar_review_key) values
			('${call}', 'call', '2026-01-01', 'Example call', null, null),
			('${meeting}', 'meeting', '2026-02-03', '  ${summary}  ', '${joe}', '0123456789abcdef'),
			('${email}', 'email', '2026-02-02', 'Example hidden subject', null, null),
			('${copy}', 'email', '2026-02-02', 'Example other delivery', null, null),
			('${privateMail}', 'email', '2026-02-05', 'Private fixture', null, null),
			('${absentEmail}', 'email', '2026-02-04', 'Missing email fixture', null, null),
			('${emptyBody}', 'email', '2026-02-01', 'Empty body fixture', null, null);
		insert into activity_about (activity_id, deal_id)
			select id, '${deal}' from activity where id not in ('${copy}', '${privateMail}');
		insert into activity_about (activity_id, deal_id) values ('${copy}', '${id(21)}');
		alter table email disable trigger email_about_a_record;
		insert into activity_about (activity_id, party_id) values ('${meeting}', '${client}');
		insert into email (activity_id, sender, subject, body, authored, history, conversation_id, imported, message_id) values
			('${email}', 'sender@example.test', 'Example subject', '${body}', null, null, 'fixture-thread', true, null),
			('${copy}', 'sender@example.test', 'Example subject', '${body.trim()}', 'Preferred app display', '', 'fixture-thread', true, 'fixture-thread@example.test'),
			('${privateMail}', 'private@example.test', 'Private fixture', 'Private fixture', null, null, 'private-thread', true, 'private-thread@example.test'),
			('${emptyBody}', 'sender@example.test', 'Empty body fixture', '', null, null, 'empty-thread', true, 'empty-thread@example.test');
		alter table email enable trigger email_about_a_record;
		insert into email_mailbox (activity_id, user_id) values
			('${email}', '${joe}'), ('${copy}', '${joe}'), ('${privateMail}', '${joe}'), ('${emptyBody}', '${joe}');
		insert into next_step (id, deal_id, owner_party_id, what, hold_until, created_at) values
			('${id(31)}', '${deal}', '${joe}', 'Ordinary step', '2030-01-01', '2026-01-01'),
			('${id(33)}', '${deal}', '${dell}', 'Other partner step', null, '2026-01-01');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ('${joe}', 1, '${dell}', 0.8);
		insert into commission (deal_id, gross) values ('${deal}', 1000);
		insert into commission_payment (id, deal_id, amount, invoiced_on)
			select md5('payment' || n)::uuid, '${deal}', 12.34,
				'2026-01-01'::date + n from generate_series(1, 21) n;
		insert into critical_date (deal_id, kind, due_on, source)
			select '${deal}', 'other', '2026-01-01'::date + n, 'manual' from generate_series(1, 21) n;
		insert into deal (id, name, owner_user_id)
			select md5('ambiguous' || n)::uuid, 'Example Ambiguous ' || n, '${joe}' from generate_series(1, 27) n;
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt") values
			('example-joe', '${joe}', 'Example Joe', 'joe@example.test', true, now(), now()),
			('example-dell', '${dell}', 'Example Dell', 'dell@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt") values
			('example-joe', 'example-joe', 'google', 'example-joe', now(), now()),
			('example-dell', 'example-dell', 'google', 'example-dell', now(), now());
		commit;`);
	const token = async (partner: string, scope = "mcp:read") => {
		const access = credential();
		const grant = crypto.randomUUID();
		await db.query(
			`insert into doctorcre_auth.claude_grant
			(id, partner_id, client_id, client_name, callback, issuer, resource, scopes, created_at, expires_at)
			values ($1, $2, 'example', 'Example client', 'https://example.test/callback',
				$3, $4, array[$5], now(), now() + interval '30 days')`,
			[grant, partner, issuer, resource, scope],
		);
		await db.query(
			`insert into doctorcre_auth.claude_token
			(digest, grant_id, grant_expires_at, kind, created_at, expires_at)
			select $1, id, expires_at, 'access', now(), now() + interval '5 minutes' from doctorcre_auth.claude_grant where id = $2`,
			[digest(access), grant],
		);
		return access;
	};
	const joeToken = await token(joe);
	const dellToken = await token(dell);
	const rpc = (method: string, params?: object, access = joeToken) =>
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
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			},
			{
				PARTNER_AUTH_DATABASE: { connectionString },
				PARTNER_APP_ORIGIN: issuer,
				OWN_CLAUDE_RESOURCE: resource,
			},
		);

	const invoke = async (name: string, args: object, access = joeToken) => {
		const response = await rpc("tools/call", { name, arguments: args }, access);
		assert.equal(response.status, 200);
		const { result } = mcpResult.parse(await response.json());
		assert.ok(result?.structuredContent, JSON.stringify(result));
		assert.deepEqual(result.content, [
			{ type: "text", text: JSON.stringify(result.structuredContent) },
		]);
		return result.structuredContent;
	};

	await t.test(
		"lists strict tools and challenges insufficient or invalid tokens",
		async () => {
			const wrongScope = await token(joe, "offline_access");
			const denied = await rpc("tools/list", undefined, wrongScope);
			const missing = await rpc("tools/list", undefined, credential());
			const metadata = `Bearer resource_metadata="https://engine.example.test/.well-known/oauth-protected-resource/mcp"`;
			assert.equal(denied.status, 403);
			assert.equal(
				denied.headers.get("WWW-Authenticate"),
				`${metadata}, error="insufficient_scope", scope="mcp:read"`,
			);
			assert.equal(missing.status, 401);
			assert.equal(missing.headers.get("WWW-Authenticate"), metadata);
			const { result } = z
				.object({
					result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
				})
				.parse(await (await rpc("tools/list")).json());
			assert.deepEqual(
				result?.tools.map(({ name }: { name: string }) => name),
				["find", "deal_board", "get_deal", "recent_activity"],
			);
			for (const [name, args] of [
				["find", { query: "Example", extra: "do not echo" }],
				["find", { query: " ".repeat(201) }],
				["deal_board", { workspace: "team", account_client_id: client }],
				["deal_board", { limit: 101 }],
				["get_deal", { deal_id: "do not echo" }],
				["recent_activity", { query: "Example", ref: deal }],
				["recent_activity", { limit: 0 }],
			] as const) {
				assert.deepEqual(await invoke(name, args), {
					status: "error",
					code: "invalid_input",
				});
			}
		},
	);

	await t.test(
		"projects invalid non-object arguments in both formats",
		async () => {
			const invalid = { status: "error", code: "invalid_input" };
			for (const args of [
				[],
				["do not echo"],
				null,
				"do not echo",
				42,
				false,
			]) {
				const response = await rpc("tools/call", {
					name: "deal_board",
					arguments: args,
				});
				assert.equal(response.status, 200);
				assert.deepEqual(await response.json(), {
					jsonrpc: "2.0",
					id: 1,
					result: {
						structuredContent: invalid,
						content: [{ type: "text", text: JSON.stringify(invalid) }],
					},
				});
			}
		},
	);

	await t.test(
		"orders direct deals before distinct linked deals and excludes mailbox-only matches",
		async () => {
			const found = await invoke("find", { query: "Example Cedar" });
			assert.equal(found.status, "ok");
			assert.ok(Array.isArray(found.matches));
			const deals = found.matches.filter(
				({ kind }: { kind: string }) => kind === "deal",
			);
			assert.equal(deals[0].id, deal);
			assert.equal(deals[0].href, `${issuer}/deals?deal=${deal}`);
			assert.equal(
				deals.filter((row: { id: string }) => row.id === deal).length,
				1,
			);
			assert.ok(deals.some((row: { id: string }) => row.id === id(21)));
			assert.deepEqual(
				await invoke("find", { query: "private@example.test" }),
				{
					status: "ok",
					matches: [],
					truncated: false,
				},
			);
		},
	);

	await t.test(
		"uses board scopes, viewer step versions and app date and payment ordering",
		async () => {
			const team = await invoke("deal_board", { workspace: "team", limit: 1 });
			assert.ok(Array.isArray(team.deals));
			assert.equal(team.deals.length, 1);
			assert.equal(team.truncated, true);
			z.object({
				count: z.number(),
				revision: z.number(),
				business_day: z.iso.date(),
			}).parse(team.open_deals);
			const all = await invoke("deal_board", {});
			assert.equal(Object.hasOwn(all, "open_deals"), false);
			assert.ok(Array.isArray(all.deals));
			assert.deepEqual(
				all.deals.map(({ id }: { id: string }) => id),
				[id(21), deal, id(22), id(23)],
			);
			assert.equal(
				Object.hasOwn(
					await invoke("deal_board", {
						workspace: "national_account",
						account_client_id: client,
					}),
					"open_deals",
				),
				false,
			);
			await db.query(
				"revoke select on next_partner.ontology_metric_definition from engine_reader",
			);
			try {
				assert.partialDeepStrictEqual(
					await invoke("deal_board", { workspace: "team" }),
					{
						status: "ok",
						open_deals: { status: "unavailable" },
					},
				);
			} finally {
				await db.query(
					"grant select on next_partner.ontology_metric_definition to engine_reader",
				);
			}
			const detail = await invoke("get_deal", { deal_id: deal });
			assert.partialDeepStrictEqual(detail.current_step, { id: id(31) });
			z.object({ version: z.number().positive() }).parse(detail.current_step);
			assert.ok(Array.isArray(detail.critical_dates));
			assert.ok(Array.isArray(detail.unpaid_payments));
			assert.equal(detail.critical_dates.length, 20);
			assert.equal(detail.unpaid_payments.length, 20);
			assert.equal(detail.unpaid_payments[0].invoiced_on, "2026-01-02");
			assert.equal(detail.unpaid_payments[0].amount, "12.34");
			assert.equal(detail.unpaid_payments[1].amount, "12.34");
			assert.equal(detail.truncated, true);
			assert.partialDeepStrictEqual(
				await invoke("get_deal", { deal_id: deal }, dellToken),
				{ current_step: { id: id(33) } },
			);
			assert.deepEqual(await invoke("get_deal", { deal_id: id(999) }), {
				status: "not_found",
			});
		},
	);

	await t.test(
		"checks the exact message mailbox, filters first, and deduplicates confirmed meetings",
		async () => {
			const thread = await nextPartnerRead(readerUrl, "joe", (tx) =>
				readHomeEmailThread(tx, joe, email),
			);
			assert.equal(thread.thread.length, 1);
			assert.equal(thread.thread[0]?.body, "Preferred app display");
			for (const access of [joeToken, dellToken]) {
				const recent = await invoke(
					"recent_activity",
					{ ref: `deal:${deal}`, limit: 3 },
					access,
				);
				assert.partialDeepStrictEqual(recent.subject, { id: deal });
				assert.deepEqual(recent.entries, [
					{
						kind: "meeting",
						occurred_at: "2026-02-03T00:00:00.000Z",
						summary: summary.slice(0, 240),
						href: `${issuer}/deals?deal=${deal}`,
					},
					{
						kind: "email",
						occurred_at: "2026-02-02T00:00:00.000Z",
						summary: "Filed email",
						href: `${issuer}/deals?deal=${deal}`,
						...(access === joeToken && { body }),
					},
					{
						kind: "email",
						occurred_at: "2026-02-01T00:00:00.000Z",
						summary: "Filed email",
						href: `${issuer}/deals?deal=${deal}`,
					},
				]);
				assert.equal(recent.truncated, true);
			}
			assert.deepEqual(
				await invoke("recent_activity", { ref: "Example Cedar Suite" }),
				{ status: "not_found" },
			);
			assert.equal(
				(await invoke("recent_activity", { query: "Example Cedar Suite" }))
					.status,
				"ok",
			);
			const forClient = await invoke("recent_activity", {
				ref: `company:${client}`,
				limit: 2,
			});
			assert.ok(Array.isArray(forClient.entries));
			assert.equal(
				forClient.entries.filter(
					(entry: { kind: string }) => entry.kind === "meeting",
				).length,
				1,
			);
		},
	);
	await t.test(
		"reports search overflow and resolves exact references",
		async () => {
			const found = await invoke("find", { query: "Example Ambiguous" });
			assert.ok(Array.isArray(found.matches));
			assert.equal(found.matches.length, 20);
			assert.equal(found.truncated, true);
			const ambiguous = await invoke("recent_activity", {
				query: "Example Ambiguous",
			});
			assert.equal(ambiguous.status, "needs_disambiguation");
			const choices = z
				.array(z.object({ ref: z.string() }))
				.length(25)
				.parse(ambiguous.choices);
			assert.equal(ambiguous.truncated, true);
			const [choice] = choices;
			assert.ok(choice);
			assert.partialDeepStrictEqual(
				await invoke("recent_activity", { ref: choice.ref }),
				{
					status: "ok",
					subject: { ref: choice.ref },
					entries: [],
					truncated: false,
				},
			);
			assert.deepEqual(
				await invoke("recent_activity", { ref: "Example Ambiguous" }),
				{ status: "not_found" },
			);
		},
	);

	await t.test(
		"resolves deal and company choices with the same UUID",
		async () => {
			const query = "Example closed";
			const ambiguous = await invoke("recent_activity", { query });
			assert.equal(ambiguous.status, "needs_disambiguation");
			const choiceList = z.array(
				z.object({ kind: z.string(), id: z.string(), ref: z.string() }),
			);
			const choices = choiceList.length(2).parse(ambiguous.choices);
			assert.deepEqual(
				choices.map(({ kind, id: subjectId }) => [kind, subjectId]),
				[
					["deal", id(22)],
					["company", id(22)],
				],
			);
			assert.equal(new Set(choices.map(({ ref }) => ref)).size, 2);
			const found = await invoke("find", { query });
			assert.deepEqual(
				choiceList
					.parse(found.matches)
					.filter(({ id: subjectId }) => subjectId === id(22)),
				choices,
			);
			for (const choice of choices) {
				assert.partialDeepStrictEqual(
					await invoke("recent_activity", { ref: choice.ref }),
					{ status: "ok", subject: choice },
				);
			}
			assert.deepEqual(
				await invoke("recent_activity", { ref: `person:${id(22)}` }),
				{ status: "not_found" },
			);
		},
	);

	await t.test(
		"keeps both held kinds and completes the ordinary step by subject",
		async () => {
			const target = id(21);
			await db.query(`begin; select set_config('engine.job', 'old_system', true);
			insert into activity_about (activity_id, deal_id) values ('${call}', '${target}'); commit;`);
			const save = (path: string, fields: object) =>
				request({ user: "joe" }, `/api/engine/${path}`, {
					method: "POST",
					body: JSON.stringify({
						idempotency_key: crypto.randomUUID(),
						...fields,
					}),
				});
			const source = {
				activity_id: call,
				evidence_quote: "Example call words",
			};
			const followUp = {
				deal_id: target,
				call: source,
				what: "Follow up from the call",
				hold_until: "2030-01-01",
				due_on: "2029-02-01",
			};
			const ordinary = {
				deal_id: target,
				what: "Ordinary step",
				hold_until: "2030-01-01",
				due_on: "2029-03-01",
			};
			const add = async (input: object) => {
				const response = await save("next-steps", input);
				const body = await response.json();
				assert.equal(response.status, 201, JSON.stringify(body));
				return z
					.object({ next_step_id: z.string(), change_id: z.number() })
					.parse(body);
			};
			const follow = await add(followUp);
			assert.partialDeepStrictEqual(
				await invoke("get_deal", { deal_id: target }),
				{
					current_step: null,
					post_call_actions: [
						{ id: follow.next_step_id, version: follow.change_id },
					],
				},
			);
			const current = await add(ordinary);
			for (const [input, expected] of [
				[ordinary, current],
				[followUp, follow],
			] as const) {
				const response = await save("next-steps", input);
				assert.equal(response.status, 409);
				assert.partialDeepStrictEqual(await response.json(), {
					error: "open_step_exists",
					next_step_id: expected.next_step_id,
				});
			}
			assert.partialDeepStrictEqual(
				await invoke("get_deal", { deal_id: target }),
				{
					current_step: {
						id: current.next_step_id,
						version: current.change_id,
						owner: "joe",
						what: ordinary.what,
						due_on: ordinary.due_on,
					},
					post_call_actions: [
						{
							id: follow.next_step_id,
							version: follow.change_id,
							owner: "joe",
							what: followUp.what,
							due_on: followUp.due_on,
						},
					],
				},
			);
			await db.query(`begin;
				select set_config('engine.job', 'old_system', true);
				insert into next_step (deal_id, what, due_on, call_activity_id, call_evidence_quote)
				select '${target}', 'Example unclaimed follow-up', '2029-01-01'::date + n, '${call}', 'Example quote'
					from generate_series(1, 3) n;
				commit;`);

			const board = await request(
				{ user: "joe" },
				"deals",
				{ method: "GET" },
				{ DEALS_READ_SCHEMA: "next" },
			);
			assert.partialDeepStrictEqual(await board.json(), {
				deals: [
					{
						id: target,
						open_actions: [
							{ id: follow.next_step_id, kind: "call_follow_up" },
							{ id: current.next_step_id, kind: "ordinary" },
						],
					},
				],
			});
			const detail = await request(
				{ user: "joe" },
				`deals/${target}`,
				{ method: "GET" },
				{ DEALS_READ_SCHEMA: "next" },
			);
			assert.partialDeepStrictEqual(await detail.json(), {
				next_actions: [
					{ id: follow.next_step_id, kind: "call_follow_up" },
					{ id: current.next_step_id, kind: "ordinary" },
				],
			});
			const complete = await save("next-steps/complete", { deal_id: target });
			assert.equal(complete.status, 200);
			assert.partialDeepStrictEqual(await complete.json(), {
				next_step_id: current.next_step_id,
				status: "done",
			});
			assert.partialDeepStrictEqual(
				await invoke("get_deal", { deal_id: target }),
				{
					current_step: null,
					post_call_actions: [
						{ id: follow.next_step_id, version: follow.change_id },
					],
				},
			);
		},
	);

	await t.test("reports a generic error when the reader fails", async () => {
		await db.query("revoke select on next.party from engine_reader");
		try {
			assert.deepEqual(await invoke("find", { query: "Example Cedar" }), {
				status: "error",
				code: "unavailable",
			});
		} finally {
			await db.query("grant select on next.party to engine_reader");
		}
	});
});
