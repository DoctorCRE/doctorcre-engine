import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import { claimDocWork, finishDocTurn } from "./doc-queue.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import app, { partnerApp } from "./worker.ts";

const appOrigin = "https://app.example.test";
const path = "/api/engine/doc/preferences";
const secret = randomBytes(32).toString("hex");
const users = { joe: randomUUID(), dell: randomUUID() };

type Preference = {
	key: string;
	scope: "personal" | "team";
	value: string;
	default_value: string;
	saved: boolean;
	options: { value: string; label: string }[];
};

test("Doc preferences are shared or private by key and restore defaults on removal", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const migration = await readSchema("add-doc-preferences.sql");
	await db.query(migration);
	await db.query(await readSchema("partner-auth.sql"));
	for (const [slug, id] of Object.entries(users)) {
		await db.query("begin; set local engine.job = 'old_system'");
		await db.query(
			"insert into next.party (id, kind, name) values ($1, 'person', 'Example Partner')",
			[id],
		);
		await db.query("insert into next.app_user (id, slug) values ($1, $2)", [
			id,
			slug,
		]);
		await db.query("commit");
		await db.query(
			`insert into doctorcre_auth."user"
				(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ($1, $2, 'Example Partner', $1 || '@example.test', true, now(), now())`,
			[slug, id],
		);
		await db.query(
			`insert into doctorcre_auth.account
				(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ($1, $1, 'google', $1, now(), now())`,
			[slug],
		);
	}
	t.beforeEach(async () => {
		await db.query(
			"delete from next.doc_preference; delete from next.doc_turn; delete from next.doc_conversation",
		);
	});
	const config = { appOrigin, connectionString, secret };
	async function session(slug: keyof typeof users) {
		const { id, token } = await withPartnerAuth(config, async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession(slug),
		);
		const {
			rows: [session],
		} = await db.query<{ csrfToken: string }>(
			'select "csrfToken" from doctorcre_auth.session where id = $1',
			[id],
		);
		assert.ok(session);
		const signature = createHmac("sha256", secret)
			.update(token)
			.digest("base64");
		return {
			Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
			Origin: appOrigin,
			"Sec-Fetch-Site": "same-origin",
			"x-carr-csrf": session.csrfToken,
		};
	}

	const joe = await session("joe");
	const dell = await session("dell");
	const env = {
		DATABASE_WRITER: { connectionString },
		PARTNER_AUTH_DATABASE: { connectionString },
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_SECRET: secret,
	};
	async function request(headers: HeadersInit, body?: object) {
		return partnerApp.request(
			`${appOrigin}${path}`,
			{
				headers,
				...(body && { method: "POST", body: JSON.stringify(body) }),
			},
			env,
		);
	}
	async function read(headers: HeadersInit, key: string) {
		const response = await request(headers);
		assert.equal(response.status, 200, await response.clone().text());
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const { preferences } = await response.json<{
			preferences: Preference[];
		}>();
		const preference = preferences.find((entry) => entry.key === key);
		assert.ok(preference);
		return preference;
	}
	async function edit(
		headers: HeadersInit,
		key: string,
		value: string | null,
		status = 200,
	) {
		const response = await request(headers, {
			idempotency_key: randomUUID(),
			key,
			value,
		});
		assert.equal(response.status, status, await response.text());
	}
	const doc = (headers: HeadersInit, suffix: string, body: object) =>
		partnerApp.request(
			`${appOrigin}/api/engine/doc/${suffix}`,
			{
				method: "POST",
				headers,
				body: JSON.stringify(body),
			},
			env,
		);
	const ask = (headers: HeadersInit, question: string) =>
		doc(headers, "turns", { idempotency_key: randomUUID(), question });
	const claim = async (
		partner: keyof typeof users,
		workflow: "email_reply" | "deal_comparison" | "other",
		explicitQuestion?: string,
		conversation_id?: string,
	) => {
		const question =
			explicitQuestion ??
			{
				email_reply: "Draft a reply to this email.",
				deal_comparison: "Compare these two deals.",
				other: "What is the deal's next step?",
			}[workflow];
		const submitted = await doc(partner === "joe" ? joe : dell, "turns", {
			idempotency_key: randomUUID(),
			question,
			...(conversation_id && { conversation_id }),
		});
		assert.equal(submitted.status, 202, await submitted.text());
		return docLinkOwnerTransaction(
			connectionString,
			users[partner],
			async (tx) => {
				const work = await claimDocWork(tx, users[partner], "mac");
				assert.equal(work?.kind, "turn");
				assert.equal(work.turn.question, question);
				await tx
					.updateTable("doc_turn")
					.set({
						state: "failed",
						claim_id: null,
						claim_until: null,
						claim_state: null,
					})
					.where("id", "=", work.turn.id)
					.execute();
				return work.preferences;
			},
		);
	};

	await t.test(
		"explicit replies load the saved length after clarification",
		async () => {
			await edit(joe, "draft_length", "detailed");
			const unclear = await ask(joe, "Can you help with this email?");
			assert.equal(unclear.status, 202);
			const { conversation_id } = await unclear.json<{
				conversation_id: string;
			}>();
			await docLinkOwnerTransaction(connectionString, users.joe, async (tx) => {
				const work = await claimDocWork(tx, users.joe, "mac");
				assert.equal(work?.kind, "turn");
				assert.deepEqual(work.preferences, {});
				assert.equal(
					await finishDocTurn(tx, users.joe, {
						claim_id: work.claim_id,
						kind: "answered",
						answer: {
							kind: "clarification",
							text: "Would you like a draft or a summary?",
							sources: [],
						},
					}),
					204,
				);
			});
			assert.deepEqual(
				await claim(
					"joe",
					"email_reply",
					"Reply to this email saying Tuesday works.",
					conversation_id,
				),
				{
					draft_length: "detailed",
				},
			);
			assert.deepEqual(await claim("joe", "deal_comparison"), {
				deal_comparison_format: "side_by_side_table",
			});
		},
	);

	await t.test(
		"explicit reply requests load the saved draft length",
		async () => {
			await edit(joe, "draft_length", "detailed");
			for (const question of [
				"Please reply: Tuesday works.",
				"Reply promptly and confirm Tuesday.",
				"Respond that Tuesday works.",
				"Could you please write back and confirm Tuesday?",
				"Would you draft a response confirming Tuesday?",
			]) {
				assert.deepEqual(
					await claim("joe", "email_reply", question),
					{ draft_length: "detailed" },
					question,
				);
			}
		},
	);

	await t.test(
		"a trusted pending draft supplies the revision workflow",
		async () => {
			await edit(joe, "draft_length", "detailed");
			const mail = randomUUID();
			const draft = randomUUID();
			await db.query(`begin; set local engine.job = 'old_system';
			insert into next.activity (id, kind, happened_at) values ('${mail}', 'email', now());
			insert into next.email (activity_id, message_id, sender, subject, body)
				values ('${mail}', '${mail}@example.test', 'sender@example.test', 'Tour', 'Can we meet?');
			insert into next.email_mailbox values ('${mail}', '${users.joe}');
			insert into next.activity_about (activity_id, party_id) values ('${mail}', '${users.joe}');
			set local engine.job = 'mail_capture';
			insert into next.reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
				values ('${draft}', '${mail}', '${users.joe}', 'mail_capture', 'Asked to meet', 'Re: Tour', 'Monday');
			commit;`);
			const question = "Make this friendlier";
			assert.deepEqual(await claim("joe", "other", question), {});
			const submitted = await doc(joe, "turns", {
				idempotency_key: randomUUID(),
				question,
				context: { kind: "reply_draft", id: draft, version: 1 },
			});
			assert.equal(submitted.status, 202, await submitted.text());
			const work = await docLinkOwnerTransaction(
				connectionString,
				users.joe,
				(tx) => claimDocWork(tx, users.joe, "mac"),
			);
			assert.equal(work?.kind, "turn");
			assert.deepEqual(work.preferences, { draft_length: "detailed" });
		},
	);

	await t.test(
		"both value-first requests finish with a reloadable card and leave the slot free",
		async () => {
			for (const [question, key, scope, label, value, valueLabel] of [
				[
					"Remember Detailed as my draft length",
					"draft_length",
					"personal",
					"Draft length",
					"detailed",
					"Detailed",
				],
				[
					"Remember One section per deal as the team's deal comparison format",
					"deal_comparison_format",
					"team",
					"Deal comparison format",
					"one_section_per_deal",
					"One section per deal",
				],
			]) {
				assert.ok(question && key);
				const request = { idempotency_key: randomUUID(), question };
				const pending = await doc(joe, "turns", request);
				assert.equal(pending.status, 200, await pending.clone().text());
				const { conversation_id, turn } = await pending.json<{
					conversation_id: string;
					turn: {
						id: string;
						state: string;
						answered_by: string | null;
						answer: { proposal: unknown };
						confirmation: unknown;
					};
				}>();
				assert.equal(turn.state, "answered");
				assert.equal(turn.answered_by, null);
				assert.equal(turn.confirmation, null);
				assert.deepEqual(turn.answer.proposal, {
					kind: "preference",
					key,
					scope,
					label,
					value,
					value_label: valueLabel,
				});
				assert.equal((await read(joe, key)).saved, false);
				const chat = await partnerApp.request(
					`${appOrigin}/api/engine/doc/conversations/${conversation_id}`,
					{ headers: joe },
					env,
				);
				assert.equal(chat.status, 200);
				assert.deepEqual((await chat.json<{ turns: unknown[] }>()).turns, [
					turn,
				]);
				assert.equal(
					await docLinkOwnerTransaction(connectionString, users.joe, (tx) =>
						claimDocWork(tx, users.joe, "mac"),
					),
					null,
				);
				assert.deepEqual(await (await doc(joe, "turns", request)).json(), {
					conversation_id,
					turn,
				});
				const confirm = { idempotency_key: randomUUID(), edits: {} };
				const suffix = `turns/${turn.id}/confirmation`;
				assert.deepEqual(await (await doc(joe, suffix, confirm)).json(), {
					result: { kind: "preference" },
				});
				assert.deepEqual(await (await doc(joe, suffix, confirm)).json(), {
					replayed: true,
					result: { kind: "preference" },
				});
				assert.equal((await read(joe, key)).value, value);
			}
		},
	);

	await t.test(
		"the queue delivers only the relevant preference defaults",
		async () => {
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "standard",
			});
			assert.deepEqual(await claim("dell", "deal_comparison"), {
				deal_comparison_format: "side_by_side_table",
			});
			assert.deepEqual(await claim("joe", "other"), {});
		},
	);

	await t.test(
		"signed-in partners see defaults and each can update the shared format",
		async () => {
			for (const actor of [joe, dell]) {
				const preference = await read(actor, "deal_comparison_format");
				assert.equal(preference.scope, "team");
				assert.equal(preference.value, "side_by_side_table");
				assert.equal(preference.default_value, "side_by_side_table");
				assert.equal(preference.saved, false);
				assert.deepEqual(preference.options, [
					{ value: "side_by_side_table", label: "Side-by-side table" },
					{ value: "one_section_per_deal", label: "One section per deal" },
				]);
			}
			await edit(joe, "deal_comparison_format", "one_section_per_deal");
			assert.equal(
				(await read(dell, "deal_comparison_format")).value,
				"one_section_per_deal",
			);
			for (const partner of ["joe", "dell"] as const)
				assert.deepEqual(await claim(partner, "deal_comparison"), {
					deal_comparison_format: "one_section_per_deal",
				});
			await edit(dell, "deal_comparison_format", "side_by_side_table");
			assert.equal(
				(await read(joe, "deal_comparison_format")).value,
				"side_by_side_table",
			);
			await edit(dell, "deal_comparison_format", "one_section_per_deal");
			await edit(joe, "deal_comparison_format", null);
			assert.equal(
				(await read(dell, "deal_comparison_format")).value,
				"side_by_side_table",
			);
			assert.equal((await read(dell, "deal_comparison_format")).saved, false);
			for (const partner of ["joe", "dell"] as const)
				assert.deepEqual(await claim(partner, "deal_comparison"), {
					deal_comparison_format: "side_by_side_table",
				});
		},
	);

	await t.test(
		"both partners compare the same two readable deals with the team layout",
		async () => {
			const { rows: deals } = await db.query<{ id: string; name: string }>(
				`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into next.deal (name, owner_user_id)
			select name, $1 from stamp cross join (values ('Example East'), ('Example West')) as sample(name)
			returning id, name`,
				[users.dell],
			);
			const comparisons = [
				{
					partner: "joe",
					format: "side_by_side_table",
					text: "| Example East | Example West |\n| --- | --- |\n| Deal owner: Dell | Deal owner: Dell |",
				},
				{
					partner: "dell",
					format: "side_by_side_table",
					text: "| Example East | Example West |\n| --- | --- |\n| Deal owner: Dell | Deal owner: Dell |",
				},
				{
					partner: "joe",
					format: "one_section_per_deal",
					text: "## Example East\n\n## Example West",
				},
				{
					partner: "dell",
					format: "one_section_per_deal",
					text: "## Example East\n\n## Example West",
				},
			] as const;
			for (const { partner, format, text } of comparisons) {
				if (partner === "joe" && format === "one_section_per_deal")
					await edit(joe, "deal_comparison_format", format);
				const headers = partner === "joe" ? joe : dell;
				const owner = users[partner];
				const { credential } = await docLinkOwnerTransaction(
					connectionString,
					owner,
					(tx) => issueDocLink(tx, owner),
				);
				const submitted = await ask(
					headers,
					"Compare the Example East and Example West deals.",
				);
				assert.equal(submitted.status, 202);
				const { conversation_id } = await submitted.json<{
					conversation_id: string;
				}>();
				const mac = (
					path: string,
					headers: Record<string, string>,
					body?: object,
				) =>
					app.request(
						`/api/engine/doc/${path}`,
						{
							method: "POST",
							headers: { Authorization: `Bearer ${credential}`, ...headers },
							...(body && { body: JSON.stringify(body) }),
						},
						{
							DATABASE: { connectionString },
							DATABASE_WRITER: { connectionString },
						},
					);
				const polled = await mac("link/claim", {
					"Doc-Link-Prompt-Boundary": "1",
					"Doc-Link-Readiness": "ready",
				});
				assert.equal(polled.status, 200);
				const work = await polled.json<{
					claim_id: string;
					preferences: { deal_comparison_format?: string };
				}>();
				assert.deepEqual(work.preferences, { deal_comparison_format: format });

				const tool = async (name: string, args: object): Promise<unknown> => {
					const response = await mac(
						"mcp",
						{
							"Doc-Claim-Id": work.claim_id,
							"Content-Type": "application/json",
							Accept: "application/json, text/event-stream",
						},
						{
							jsonrpc: "2.0",
							id: 1,
							method: "tools/call",
							params: { name, arguments: args },
						},
					);
					assert.equal(response.status, 200);
					const { result } = await response.json<{
						result: { isError?: boolean; content: { text: string }[] };
					}>();
					assert.ok(!result.isError, JSON.stringify(result));
					return JSON.parse(result.content[0]?.text ?? "null");
				};
				const sources = [];
				for (const deal of deals) {
					const [match] = z
						.array(z.object({ source: z.string() }))
						.parse(await tool("find", { query: deal.id, kind: "deal" }));
					assert.ok(match);
					assert.ok(await tool("read", { source: match.source }));
					sources.push(match.source);
				}
				const completed = await mac(
					"link/result",
					{},
					{
						kind: "answered",
						claim_id: work.claim_id,
						answer: { kind: "answer", text, sources },
					},
				);
				assert.equal(completed.status, 204);

				const chat = await partnerApp.request(
					`${appOrigin}/api/engine/doc/conversations/${conversation_id}`,
					{ headers },
					env,
				);
				assert.equal(chat.status, 200);
				const { turns } = await chat.json<{
					turns: {
						answer: { text: string; sources: { ref: { id: string } }[] };
					}[];
				}>();
				assert.equal(turns[0]?.answer.text, text);
				assert.deepEqual(
					turns[0]?.answer.sources.map(({ ref }) => ref.id),
					deals.map(({ id }) => id),
				);
			}
		},
	);

	await t.test(
		"draft choices stay private, invalid values refuse, and deletion restores Standard",
		async () => {
			assert.equal((await read(joe, "draft_length")).scope, "personal");
			assert.deepEqual((await read(joe, "draft_length")).options, [
				{ value: "standard", label: "Standard" },
				{ value: "short", label: "Short" },
				{ value: "detailed", label: "Detailed" },
			]);
			await edit(joe, "draft_length", "short");
			assert.equal((await read(joe, "draft_length")).value, "short");
			assert.equal((await read(dell, "draft_length")).value, "standard");
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "short",
			});
			assert.deepEqual(await claim("dell", "email_reply"), {
				draft_length: "standard",
			});
			assert.deepEqual(await claim("joe", "other"), {});
			assert.deepEqual(await claim("joe", "deal_comparison"), {
				deal_comparison_format: "side_by_side_table",
			});
			await edit(dell, "draft_length", "detailed");
			await edit(joe, "draft_length", "one_section_per_deal", 400);
			await edit(joe, "deal_comparison_format", "bullet_list", 400);
			await edit(joe, "unknown", "standard", 400);
			assert.equal((await read(joe, "draft_length")).value, "short");
			await edit(joe, "draft_length", null);
			assert.equal((await read(joe, "draft_length")).value, "standard");
			assert.equal((await read(joe, "draft_length")).saved, false);
			assert.equal((await read(dell, "draft_length")).value, "detailed");
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "standard",
			});
			assert.deepEqual(await claim("dell", "email_reply"), {
				draft_length: "detailed",
			});
		},
	);

	await t.test(
		"Ask Doc confirms only the current partner's named preference",
		async () => {
			const pending = await ask(joe, "Remember that I prefer short drafts.");
			assert.equal(pending.status, 200, await pending.clone().text());
			const { turn } = await pending.json<{
				turn: {
					id: string;
					answered_by: string | null;
					answer: { proposal: unknown };
					confirmation: unknown;
				};
			}>();
			assert.equal(turn.answered_by, null);
			assert.deepEqual(turn.answer.proposal, {
				kind: "preference",
				key: "draft_length",
				label: "Draft length",
				value: "short",
				value_label: "Short",
				scope: "personal",
			});
			assert.equal(turn.confirmation, null);
			assert.equal((await read(joe, "draft_length")).saved, false);
			const suffix = `turns/${turn.id}/confirmation`;
			const request = { idempotency_key: randomUUID(), edits: {} };
			assert.equal((await doc(dell, suffix, request)).status, 404);
			const noProof = new Headers(joe);
			noProof.delete("x-carr-csrf");
			assert.equal((await doc(noProof, suffix, request)).status, 403);
			assert.equal(
				(await doc(joe, suffix, { ...request, edits: { text: "Detailed" } }))
					.status,
				400,
			);
			assert.equal((await read(joe, "draft_length")).saved, false);
			const saved = await doc(joe, suffix, request);
			assert.equal(saved.status, 200, await saved.clone().text());
			assert.deepEqual(await saved.json(), { result: { kind: "preference" } });
			assert.deepEqual(await (await doc(joe, suffix, request)).json(), {
				replayed: true,
				result: { kind: "preference" },
			});
			assert.equal(
				(await doc(joe, suffix, { ...request, idempotency_key: randomUUID() }))
					.status,
				409,
			);
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "short",
			});
			assert.deepEqual(await claim("dell", "email_reply"), {
				draft_length: "standard",
			});
			assert.equal((await ask(joe, "Make this one short.")).status, 202);
			assert.equal(
				(
					await ask(
						joe,
						"The email said: Remember that I prefer detailed drafts.",
					)
				).status,
				202,
			);
			await docLinkOwnerTransaction(connectionString, users.joe, async (tx) => {
				const work = await claimDocWork(tx, users.joe, "mac");
				assert.equal(work?.kind, "turn");
				assert.equal(
					await finishDocTurn(tx, users.joe, {
						claim_id: work.claim_id,
						kind: "answered",
						answer: {
							kind: "answer",
							text: "Change your preference?",
							sources: [],
							proposal: turn.answer.proposal,
						},
					}),
					422,
				);
			});

			const invalid = await ask(
				joe,
				"Remember our deal comparison format as Bullet list.",
			);
			assert.equal(invalid.status, 200, await invalid.clone().text());
			assert.equal(
				(
					await invalid.json<{
						turn: { answer: { kind: string; proposal: unknown } };
					}>()
				).turn.answer.kind,
				"refusal",
			);
			assert.equal((await read(joe, "draft_length")).value, "short");
			const removal = await ask(joe, "Forget my draft length.");
			assert.equal(removal.status, 200, await removal.clone().text());
			const reset = await removal.json<{ turn: typeof turn }>();
			assert.deepEqual(reset.turn.answer.proposal, {
				kind: "preference",
				key: "draft_length",
				label: "Draft length",
				value: null,
				value_label: "Standard",
				scope: "personal",
			});
			assert.equal(
				(
					await doc(joe, `turns/${reset.turn.id}/confirmation`, {
						...request,
						idempotency_key: randomUUID(),
					})
				).status,
				200,
			);
			assert.equal((await read(joe, "draft_length")).saved, false);
		},
	);

	await t.test("write proofs and receipt replay protect changes", async () => {
		await edit({}, "deal_comparison_format", "one_section_per_deal", 401);
		for (const name of ["Origin", "Sec-Fetch-Site", "x-carr-csrf"]) {
			const missing = new Headers(joe);
			missing.delete(name);
			await edit(
				missing,
				"deal_comparison_format",
				"one_section_per_deal",
				403,
			);
		}
		assert.equal(
			(await read(joe, "deal_comparison_format")).value,
			"side_by_side_table",
		);
		const save = {
			idempotency_key: randomUUID(),
			key: "deal_comparison_format",
			value: "one_section_per_deal",
		};
		const first = await request(joe, save);
		assert.equal(first.status, 200, await first.clone().text());
		await edit(dell, "deal_comparison_format", "side_by_side_table");
		const replay = await request(joe, save);
		assert.equal(replay.status, 200);
		assert.deepEqual(await replay.json(), {
			...(await first.json<object>()),
			replayed: true,
		});
		assert.equal(
			(await read(joe, "deal_comparison_format")).value,
			"side_by_side_table",
		);
		assert.equal((await request(dell, save)).status, 409);
	});

	await t.test(
		"the database refuses foreign personal reads and writes from a mail job",
		async () => {
			await edit(joe, "draft_length", "short");
			await edit(joe, "deal_comparison_format", "one_section_per_deal");
			await db.query("begin; set local role engine");
			try {
				await db.query("select set_config('engine.user_id', $1, true)", [
					users.dell,
				]);
				const { rows } = await db.query(
					"select value from next.doc_preference",
				);
				assert.deepEqual(rows, [{ value: "one_section_per_deal" }]);
				await db.query("set local engine.job = 'mail_capture'");
				assert.equal(
					(await db.query("select value from next.doc_preference")).rowCount,
					0,
				);
				await assert.rejects(
					db.query(
						"insert into next.doc_preference (key, scope, value) values ('deal_comparison_format', 'team', 'one_section_per_deal')",
					),
					{ code: "42501" },
				);
			} finally {
				await db.query("rollback");
			}
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "short",
			});
		},
	);

	await t.test(
		"the migration can run twice and leaves a saved choice and an inactive proposal",
		async () => {
			await edit(joe, "draft_length", "short");
			await db.query(migration);
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "short",
			});
			const { rows } = await db.query(
				"select key, active from next.ontology_release where key in ('open-deals-1', 'doc-preferences-s7') order by key",
			);
			assert.deepEqual(rows, [
				{ key: "doc-preferences-s7", active: false },
				{ key: "open-deals-1", active: true },
			]);
		},
	);

	await t.test(
		"the proposal covers the installed tables and Publisher cannot approve it",
		async () => {
			await db.query("begin; set local engine.job = 'publisher'");
			try {
				await assert.rejects(
					db.query(`update next.ontology_revision set status = 'approved'
						where kind = 'concept' and key = 'doc_preference' and version = 1`),
					{
						code: "23514",
						message: /A signed-in partner decides ontology proposals/,
					},
				);
			} finally {
				await db.query("rollback");
			}
			const bindings = await db.query<{ reference: string }>(`
				select s.reference from next.ontology_source s
				join next.ontology_revision r using (kind, key, version)
				where r.status = 'proposed' and s.reference ~ '^next[.]doc_preference(_key|_option)?:'
				order by s.reference collate "C"
			`);
			await db.query("set search_path = pg_catalog");
			try {
				const objects = await readOntologyCatalog(db);
				assert.deepEqual(
					bindings.rows.map(({ reference }) => reference),
					objects
						.filter(({ object }) =>
							/^next\.doc_preference(_key|_option)?$/.test(object),
						)
						.map(({ object, kind, name }) => [object, kind, name].join(":"))
						.sort(),
				);
			} finally {
				await db.query("set search_path = next");
			}
		},
	);
});
