import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test as nodeTest, type TestContext } from "node:test";
import { URL } from "node:url";
import { z } from "zod";
import { readNextDealDetail } from "./deals/next-detail.ts";
import { dispatchDocBackup } from "./doc-backup.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { readDocFiling } from "./doc-mail.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { approveOnSharedMail, readSchema } from "./test-copy.ts";
import {
	claim,
	cleanup,
	client,
	connectionString,
	db,
	deal,
	duplicate,
	env,
	foreignMail,
	issue,
	lead,
	mail,
	other,
	owner,
	requestToSave,
	sameNameDeal,
	saveAnswer,
	send,
	setup,
	type ToolResult,
	tool,
} from "./test-doc-mcp.ts";
import worker from "./worker.ts";

function test(name: string, run: (t: TestContext) => Promise<void>) {
	nodeTest(name, async (t) => {
		try {
			await setup();
			await run(t);
		} finally {
			t.after(cleanup);
		}
	});
}

function toolObservations(t: TestContext) {
	const log = t.mock.method(console, "info", () => {});
	const observation = z.strictObject({
		event: z.literal("doc_tool_call"),
		correlation_id: z.uuid(),
		mode: z.enum(["local", "backup"]),
		tool: z.string().nullable(),
		outcome: z.string(),
		elapsed_ms: z.int().nonnegative(),
		output_bytes: z.int().nonnegative(),
	});
	return () =>
		log.mock.calls.flatMap(({ arguments: [line] }) => {
			if (typeof line !== "string" || !line.includes('"event":"doc_tool_call"'))
				return [];
			const { elapsed_ms: _elapsed, ...entry } = observation.parse(
				JSON.parse(line),
			);
			return [entry];
		});
}

function rpcTool(id: number, name: string, args: object) {
	return {
		jsonrpc: "2.0",
		id,
		method: "tools/call",
		params: { name, arguments: args },
	};
}

test("Doc tool observations count each mixed HTTP batch member and keep payloads private", async (t) => {
	const observe = toolObservations(t);
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const batch = await worker.request(
		"/api/engine/doc/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify([
				rpcTool(1, "find", { kind: "deal", query: deal }),
				rpcTool(2, "find", { kind: "deal", query: "Synthetic absent name" }),
				rpcTool(3, "find", { kind: "bad/private/input", query: deal }),
				rpcTool(4, "unregistered/private/tool", {}),
				{
					...rpcTool(5, "find", {}),
					params: { name: "find", arguments: "Private invalid shape" },
				},
				{ jsonrpc: "2.0", id: 6, method: "ping" },
			]),
		},
		env(),
	);
	assert.equal(batch.status, 200);
	const replies = (
		await batch.json<
			{ id: number; result?: ToolResult; error?: { message: string } }[]
		>()
	).sort((a, b) => a.id - b.id);
	assert.equal(
		JSON.parse(replies[0]?.result?.content[0]?.text ?? "null")[0].source,
		`deal:${deal}`,
	);
	assert.equal(replies[1]?.result?.content[0]?.text, "[]");
	assert.match(
		replies[2]?.result?.content[0]?.text ?? "",
		/Input validation error/,
	);
	assert.match(replies[3]?.result?.content[0]?.text ?? "", /not found/);
	assert.ok(replies[4]?.error);
	assert.deepEqual(replies[5]?.result, {});

	const logged = observe();
	assert.equal(
		new Set(logged.map(({ correlation_id }) => correlation_id)).size,
		1,
	);
	assert.notEqual(logged[0]?.correlation_id, id);
	assert.deepEqual(
		logged
			.map(({ correlation_id: _id, ...entry }) => entry)
			.sort((a, b) => a.output_bytes - b.output_bytes),
		[
			{ tool: "find", outcome: "ok" },
			{ tool: "find", outcome: "empty" },
			{ tool: "find", outcome: "malformed" },
			{ tool: null, outcome: "malformed" },
			{ tool: "find", outcome: "malformed" },
		]
			.map((entry, index) => ({
				event: "doc_tool_call",
				mode: "local",
				...entry,
				output_bytes: Buffer.byteLength(
					JSON.stringify(replies[index]?.result ?? replies[index]?.error),
				),
			}))
			.sort((a, b) => a.output_bytes - b.output_bytes),
	);

	const request = send(credential, await claim(owner));
	const ambiguous = await tool(request, "find", {
		kind: "deal",
		query: "Example Cedar Lease",
	});
	assert.equal(ambiguous.kind, "clarification");
	const checked = await tool(
		send(credential, await claim(owner)),
		"validate_answer",
		{
			kind: "answer",
			text: "Synthetic private answer",
			sources: [`deal:${deal}`],
		},
		true,
	);
	assert.match(checked, /unread_record_citation/);
	assert.deepEqual(
		observe()
			.slice(5)
			.map(({ outcome }) => outcome),
		["expected_absence", "refusal"],
	);
	assert.doesNotMatch(
		JSON.stringify(observe()),
		/Synthetic|Example|private|unread_record_citation|Input validation error/,
	);
	for (const secret of [id, deal, owner, credential])
		assert.ok(!JSON.stringify(observe()).includes(secret));
});

test("Doc tool observations distinguish expired and cancelled claims from reads and limits", async (t) => {
	const observe = toolObservations(t);
	const { credential } = await issue(owner);
	const expired = await claim(owner);
	await db.query(
		"update doc_turn set claim_until = clock_timestamp() - interval '30 days' where claim_id = $1",
		[expired],
	);
	const cancelled = await claim(owner);
	await db.query(
		"update doc_turn set claim_state = claim_state || '{\"cancel_requested\": true}' where claim_id = $1",
		[cancelled],
	);
	for (const id of [expired, cancelled])
		assert.equal(
			(
				await send(credential, id)("tools/call", {
					name: "find",
					arguments: { kind: "deal", query: deal },
				})
			).status,
			404,
		);

	const id = await claim(owner);
	const request = send(credential, id);
	await tool(request, "find", { kind: "deal", query: deal });
	await db.query(
		"alter table next.knowledge_item rename to synthetic_private_missing_knowledge",
	);
	assert.deepEqual(
		await tool(request, "read_guidance", { topic: "deal_follow_up" }),
		{
			status: "unavailable",
		},
	);
	assert.deepEqual(
		await tool(request, "read_guidance", { deal_id: randomUUID() }),
		{
			status: "unavailable",
		},
	);
	await db.query(
		"update doc_turn set claim_state = claim_state || '{\"knowledge_reads\": 4}' where claim_id = $1",
		[id],
	);
	assert.equal(
		await tool(request, "read_guidance", { topic: "deal_follow_up" }, true),
		"Doc knowledge read limit exceeded",
	);

	await db.query(
		"alter table next.deal rename to synthetic_private_missing_deal",
	);
	assert.equal(
		await tool(request, "read", { source: `deal:${deal}` }, true),
		"A Doc read failed",
	);
	await db.query(
		"alter table next.synthetic_private_missing_deal rename to deal",
	);
	assert.equal(
		await tool(request, "read", { source: `deal:${deal}` }, true),
		"A Doc read failed",
	);
	assert.deepEqual(
		(
			await db.query(
				`select claim_state->'failed' as failed, (claim_state->'sources') ? $2 as found,
				coalesce(claim_state->'record_reads', '[]'::jsonb) as record_reads
			from doc_turn where claim_id = $1`,
				[id, `deal:${deal}`],
			)
		).rows,
		[{ failed: true, found: true, record_reads: [] }],
	);
	assert.deepEqual(
		observe().map(({ outcome }) => outcome),
		[
			"denied_or_expired",
			"cancelled",
			"ok",
			"exception",
			"expected_absence",
			"limit_exhausted",
			"exception",
			"exception",
		],
	);
	assert.doesNotMatch(
		JSON.stringify(observe()),
		/synthetic_private_missing|Doc read failed|knowledge read limit exceeded/,
	);
});

test("Doc tool observations count a backup exchange once", async (t) => {
	const observe = toolObservations(t);
	const id = await claim(owner);
	await db.query(
		`update doc_turn set state = 'queued', claim_id = null, claim_until = null, claim_state = null
		where claim_id = $1`,
		[id],
	);
	const answer = { kind: "refusal", text: "Synthetic response.", sources: [] };
	const modelReply = (content: object[], stop_reason: string) =>
		Response.json({
			type: "message",
			role: "assistant",
			stop_reason,
			content,
			usage: { output_tokens: 10 },
		});
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		modelReply([{ type: "text", text: JSON.stringify(answer) }], "end_turn"),
	);
	fetch.mock.mockImplementationOnce(async () =>
		modelReply(
			[
				{
					type: "tool_use",
					id: "synthetic-private-tool-id",
					name: "find",
					input: { kind: "deal", query: deal },
				},
			],
			"tool_use",
		),
	);
	await dispatchDocBackup({
		...env(),
		DOC_BACKUP: "true",
		DOC_BACKUP_API_KEY: "synthetic-private-key",
		DOC_BACKUP_MODEL: "claude-sonnet-5-5",
	});
	assert.equal(fetch.mock.callCount(), 2);
	assert.deepEqual(
		(await db.query("select state, answered_by from doc_turn")).rows,
		[{ state: "answered", answered_by: "backup" }],
	);
	const entries = observe();
	assert.equal(entries.length, 1);
	const [observation] = entries;
	assert.ok(observation);
	const { correlation_id: _id, output_bytes, ...entry } = observation;
	assert.ok(output_bytes > 0);
	assert.deepEqual(entry, {
		event: "doc_tool_call",
		mode: "backup",
		tool: "find",
		outcome: "ok",
	});
	assert.doesNotMatch(JSON.stringify(entries), /synthetic-private/);
	assert.ok(!JSON.stringify(entries).includes(deal));
});

test("Doc tool observations classify save proposal refusals and malformed inputs", async (t) => {
	const observe = toolObservations(t);
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const text = "Example note";
	const propose = (args: object) =>
		tool(
			request,
			"propose_save",
			{ kind: "note", source: `deal:${deal}`, ...args },
			true,
		);
	const refusal = "Choose an authorized source first";
	const malformed = "Invalid save proposal";

	assert.equal(await propose({ text }), refusal);
	await tool(request, "find", { kind: "deal", query: deal });
	assert.equal(
		await propose({ text, document_ids: [randomUUID()] }),
		malformed,
	);
	assert.equal(await propose({ subject: "Example subject" }), malformed);
	assert.equal(await propose({}), malformed);
	const message = await tool(request, "read_mail", { activity_id: mail });
	assert.equal(await propose({ source: message.source, text }), malformed);
	await tool(request, "find", { kind: "lead", query: "Example Juniper" });
	assert.equal(await propose({ text }), refusal);

	assert.deepEqual(
		observe()
			.filter(({ tool }) => tool === "propose_save")
			.map(({ outcome }) => outcome),
		["refusal", "malformed", "malformed", "malformed", "malformed", "refusal"],
	);
});

test("Doc tool observations distinguish a missing attachment from a storage timeout", async (t) => {
	const observe = toolObservations(t);
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const attachment = randomUUID();
	await db.query(
		`with turn as (
			update doc_turn set has_question_files = true,
				claim_state = claim_state || '{"prompt_released": true}'
			where claim_id = $1 returning id, owner_user_id
		)
		insert into doc_turn_attachment
			(id, turn_id, owner_user_id, position, name, content_type, bytes, sha256, r2_key, expires_at, claim_id, link_hash)
		select $2, turn.id, turn.owner_user_id, 1, 'Private synthetic file.pdf', 'application/pdf',
			1, repeat('a', 64), 'synthetic/private/path', now() + interval '1 hour', $1, link.credential_hash
		from turn join doc_link link using (owner_user_id)`,
		[id, attachment],
	);
	const get = t.mock.fn(async () => {
		throw new DOMException(
			"Synthetic storage timeout at private path",
			"TimeoutError",
		);
	});
	const request = send(credential, id, {}, { DEAL_DOCUMENTS: { get } });
	assert.equal(
		await tool(
			request,
			"read_attachment",
			{ attachment_id: randomUUID() },
			true,
		),
		"Attachment unavailable.",
	);
	assert.equal(
		await tool(request, "read_attachment", { attachment_id: attachment }, true),
		"Synthetic storage timeout at private path",
	);
	assert.equal(get.mock.callCount(), 1);
	assert.deepEqual(
		observe().map(({ tool, outcome }) => [tool, outcome]),
		[
			["read_attachment", "expected_absence"],
			["read_attachment", "transport_or_timeout"],
		],
	);
	assert.doesNotMatch(JSON.stringify(observe()), /Synthetic|private/);
	assert.ok(!JSON.stringify(observe()).includes(attachment));
});

async function knowledgeRevision({
	item = randomUUID(),
	version = 1,
	kind = "playbook",
	title,
	topic = "email_reply",
	scope,
	activity,
	approved = true,
	age = 0,
}: {
	item?: string;
	version?: number;
	kind?: "playbook" | "doctrine" | "rule_of_thumb";
	title: string;
	topic?: string;
	scope?: {
		deal?: string;
		kind?: string;
		practice?: string;
		market?: string;
		workflow?: string;
		todo?: string;
	};
	activity?: string;
	approved?: boolean;
	age?: number;
}) {
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		if (version === 1)
			await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
				item,
				kind,
			]);
		await db.query(
			`
			insert into knowledge_revision (item_id, title, notes, measure, unit, amount)
			values ($1, $2, $3, case when $4 then 'space_per_operatory' end,
				case when $4 then 'square_feet_per_operatory' end, case when $4 then 123 end)
		`,
			[item, title, requestToSave, kind === "rule_of_thumb"],
		);
		await db.query(
			`
			insert into knowledge_source (item_id, version, locator, activity_id, observed_on)
			values ($1, $2, case when $3::uuid is null then 'Example manual' end, $3, knowledge_business_day() - $4::int)
		`,
			[item, version, activity ?? null, age],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, $3)",
			[item, version, topic],
		);
		if (scope)
			await db.query(
				`
				insert into knowledge_scope (item_id, version, deal_id, deal_kind, practice_type, market_id, todo_key, workflow_id)
				values ($1, $2, $3, $4, $5, $6, $7, $8)
			`,
				[
					item,
					version,
					scope.deal ?? null,
					scope.kind ?? null,
					scope.practice ?? null,
					scope.market ?? null,
					scope.todo ?? null,
					scope.workflow ?? null,
				],
			);
		if (approved) {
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
		await db.query("commit");
		return item;
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

test("Doc charts a precise guidance amount and round-trips sources on the same revision", async () => {
	const item = randomUUID();
	const market = randomUUID();
	const marketDeal = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into market (id, name) values ('${market}', 'Example chart market');
		insert into market_county (market_id, county_fips) values ('${market}', '01001');
		insert into deal (id, name, market_id, owner_user_id)
			values ('${marketDeal}', 'Example chart deal', '${market}', '${owner}');
		set local engine.job = '';
		select set_config('engine.user_id', '${owner}', true);
		insert into knowledge_topic values ('doc_visual_test', 'Example chart topic');
		insert into knowledge_item (id, kind) values ('${item}', 'market_observation');
		insert into knowledge_revision (item_id, title, measure, unit, amount)
			values ('${item}', 'Example recorded income', 'median_household_income', 'usd', 43210.50);
		insert into knowledge_scope (item_id, version, market_id) values ('${item}', 1, '${market}');
		insert into knowledge_source (item_id, version, locator, observed_on)
			values ('${item}', 1, 'Example research', knowledge_business_day()),
				('${item}', 1, 'Example survey', knowledge_business_day()),
				('${item}', 1, 'Example report', null),
				('${item}', 1, 'Example bulletin', null);
		insert into knowledge_revision_topic values ('${item}', 1, 'doc_visual_test');
		select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
		select decide_knowledge_revision('${item}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
		commit;
	`);
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const request = send(credential, id);
	await tool(request, "find", { kind: "deal", query: marketDeal });
	const {
		guidance: [fact],
	} = await tool(request, "read_guidance", {
		topic: "doc_visual_test",
		deal_id: marketDeal,
	});
	assert.equal(fact.amount, "43210.50");
	const { source, label, href } = fact.evidence;
	const chart = {
		kind: "chart",
		title: "Median household income",
		chart: "bar",
		unit: "usd",
		points: [{ label: "Example market", value: 43210.5, sources: [source] }],
	};
	const answer = {
		kind: "answer",
		text: "The example median was recorded.",
		sources: [source],
	};
	const evidence = z
		.array(
			z.object({
				evidence: z.object({
					source: z.string(),
					label: z.string(),
					href: z.string(),
				}),
			}),
		)
		.parse(fact.sources);
	assert.equal(evidence.length, 4);
	const keys = evidence.map(({ evidence }) => evidence.source);
	const links = evidence.map(({ evidence: { label, href } }) => ({
		label,
		href,
	}));
	const table = {
		kind: "table",
		title: "Evidence",
		columns: ["Source", "Revision"],
		rows: keys.map((source) => [
			{ text: "Example source", source },
			{ text: "1" },
		]),
	};
	const count = {
		...chart,
		title: "Sources on this revision",
		unit: null,
		points: [{ label: "Example market", value: 4, sources: keys }],
	};
	const checked = await tool(request, "validate_answer", {
		...answer,
		visuals: [chart, table, count],
	});
	assert.equal(new Set(links.map((link) => JSON.stringify(link))).size, 4);
	assert.deepEqual(checked.visuals, [
		{ ...chart, points: [{ ...chart.points[0], sources: [{ label, href }] }] },
		{
			...table,
			rows: links.map((source) => [
				{ text: "Example source", source },
				{ text: "1" },
			]),
		},
		{ ...count, points: [{ ...count.points[0], sources: links }] },
	]);
	assert.deepEqual(await tool(request, "validate_answer", checked), checked);
	assert.deepEqual(
		JSON.parse(
			await tool(
				request,
				"validate_answer",
				{ ...answer, visuals: [{ ...chart, unit: "sqft" }] },
				true,
			),
		),
		{ status: 422, fields: ["visuals.0.points.0.value"] },
	);
	await saveAnswer(credential, id, checked);
});

test("deal follow-up uses both read pools and keeps verified facts if optional Knowledge fails", async () => {
	const topic = "deal_follow_up";
	const playbook = await knowledgeRevision({
		title: "Example lease follow-up",
		topic,
	});
	const guidance = await knowledgeRevision({
		title: "Example lease guidance",
		topic,
		kind: "doctrine",
	});
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const source = `deal:${deal}`;
	assert.equal(
		(await tool(request, "find", { query: deal, kind: "deal" }))[0].source,
		source,
	);
	assert.equal((await tool(request, "read", { source })).phase, "pending");
	const filters = { topic, deal_id: deal };
	assert.equal(
		(await tool(request, "read_playbook", filters)).playbooks[0].playbook
			.item_id,
		playbook,
	);
	assert.equal(
		(await tool(request, "read_guidance", filters)).guidance[0].item_id,
		guidance,
	);
	await tool(request, "read_guidance", filters);
	await tool(request, "read_guidance", filters);
	assert.match(
		await tool(request, "read_guidance", filters, true),
		/Doc knowledge read limit exceeded/,
	);
	const partial = {
		kind: "answer",
		text: "The lease is pending.",
		sources: [source],
	};
	assert.equal(
		(await tool(request, "validate_answer", partial)).proposal,
		null,
	);

	const unavailable = send(credential, await claim(owner));
	await tool(unavailable, "find", { query: deal, kind: "deal" });
	await tool(unavailable, "read", { source });
	await db.query(
		"alter table next.knowledge_item rename to unavailable_knowledge_item",
	);
	try {
		assert.deepEqual(await tool(unavailable, "read_guidance", filters), {
			status: "unavailable",
		});
		assert.equal(
			(await tool(unavailable, "validate_answer", partial)).sources[0].ref.id,
			deal,
		);
	} finally {
		await db.query(
			"alter table next.unavailable_knowledge_item rename to knowledge_item",
		);
	}
});

test("a picked deal scopes reply and knowledge reads for unfiled mail", async (t) => {
	const topic = "email_reply";
	const playbook = await knowledgeRevision({
		title: "Example reply playbook",
		topic,
		scope: { deal },
	});
	const guidance = await knowledgeRevision({
		title: "Example reply guidance",
		topic,
		kind: "doctrine",
		scope: { deal },
	});
	const { credential } = await issue(owner);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity_about (activity_id, party_id) values ('${mail}', '${client}');
		delete from activity_about where activity_id = '${mail}' and deal_id = '${deal}';
		commit;`);
	t.after(() =>
		db.query(`begin; set local engine.job = 'old_system';
			insert into activity_about (activity_id, deal_id) values ('${mail}', '${deal}');
			delete from activity_about where activity_id = '${mail}' and party_id = '${client}';
			commit;`),
	);
	const picked = await claim(owner);
	await db.query(
		"update doc_turn set context = jsonb_build_object('kind', 'deal', 'id', $2::uuid) where claim_id = $1",
		[picked, deal],
	);
	const request = send(credential, picked);
	const [priority] = await tool(request, "mail_priorities", {});
	assert.equal(priority.ref.id, mail);
	const message = await tool(request, "read_mail", {
		activity_id: priority.ref.id,
	});
	assert.equal(message.deal_id, null);
	const filters = { topic, deal_id: deal };
	assert.equal(
		(await tool(request, "read_playbook", filters)).playbooks[0].playbook
			.item_id,
		playbook,
	);
	assert.equal(
		(await tool(request, "read_guidance", filters)).guidance[0].item_id,
		guidance,
	);
	for (let read = 2; read < 16; read++)
		await tool(request, "read_mail", { activity_id: mail });
	await tool(request, "read_mail", { activity_id: mail }, true);
	assert.equal(
		(
			await tool(request, "propose_save", {
				kind: "reply_draft",
				source: message.source,
				subject: "Re: Tour",
				body: "See you at three.",
				basis: {
					reason: "The email proposes a time.",
					evidence: [{ kind: "email", id: mail }],
				},
			})
		).target.ref.id,
		mail,
	);
});

test("an exact-email topic surfaces only accessible approved playbooks and asks about a top tie", async () => {
	const { credential } = await issue(owner);
	const first = await knowledgeRevision({ title: "Example alpha" });
	const second = await knowledgeRevision({ title: "Example beta" });
	const hidden = await approveOnSharedMail(db, foreignMail, () =>
		knowledgeRevision({ title: "Hidden source", activity: foreignMail }),
	);
	await knowledgeRevision({ title: "Unapproved choice", approved: false });
	await knowledgeRevision({ title: "Other topic", topic: "deal_follow_up" });
	const request = send(credential, await claim(owner));
	const filters = { topic: "email_reply" };
	assert.deepEqual((await tool(request, "read_playbook", filters)).playbooks, [
		{
			topic: "email_reply",
			choices: [
				{ item_id: first, version: 1, title: "Example alpha" },
				{ item_id: second, version: 1, title: "Example beta" },
			],
		},
	]);
	assert.deepEqual(
		await tool(request, "read_playbook", { ...filters, playbook_id: hidden }),
		{ status: "unavailable" },
	);
	const { playbooks } = await tool(request, "read_playbook", {
		...filters,
		playbook_id: second,
	});
	assert.partialDeepStrictEqual(playbooks[0]?.playbook, {
		item_id: second,
		version: 1,
		evidence_label: "approved_knowledge",
		notes: requestToSave,
		sources: [{ locator: "Example manual" }],
		evidence: { source: `knowledge:${second}:1` },
	});
	await tool(
		request,
		"propose_save",
		{ kind: "note", source: `knowledge:${second}:1`, text: "Example note" },
		true,
	);
	assert.equal(
		(
			await db.query(
				"select count(*)::int as count from activity where summary = 'Example note'",
			)
		).rows[0]?.count,
		0,
	);
});

test("an authorized deal uses exact scope precedence and the app's typed workflow guidance", async () => {
	const scopedDeal = randomUUID();
	const otherDeal = randomUUID();
	const market = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label)
			select p, p from unnest(array['research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing']) p;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'), ('other', 'Other');
		select seed_knowledge_workflows();
		insert into market (id, name) values ('${market}', 'Example Doc market');
		insert into market_county (market_id, county_fips) values ('${market}', '01001');
		insert into deal (id, kind, market_id, name, owner_user_id)
			values ('${scopedDeal}', 'lease', '${market}', 'Example scoped deal', '${owner}'),
				('${otherDeal}', 'lease', '${market}', 'Example comparison deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${scopedDeal}', '${client}', 'client');
		insert into client_vertical (party_id, vertical) values ('${client}', 'Dental');
		commit;
	`);
	await db.query(`
		begin;
		select set_config('engine.user_id', '${owner}', true);
		select decide_knowledge_revision(id, 1, 'draft', 'proposed') from workflow;
		select decide_knowledge_revision(id, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())
			from workflow;
		commit;
	`);
	const {
		rows: [leaseWorkflow],
	} = await db.query<{ id: string }>(
		"select id from workflow where (deal_kind, selector) = ('lease', 'standard')",
	);
	assert.ok(leaseWorkflow);
	const preferred = await knowledgeRevision({
		title: "Example dental playbook",
		topic: "deal_workflow",
		scope: { practice: "dental" },
	});
	await knowledgeRevision({
		title: "Example market playbook",
		topic: "deal_workflow",
		scope: { market },
	});
	const exact = await knowledgeRevision({
		title: "Example exact deal playbook",
		topic: "deal_workflow",
		scope: {
			deal: scopedDeal,
			workflow: leaseWorkflow.id,
			todo: "representation",
		},
	});
	const guidance = await knowledgeRevision({
		title: "Example typed rule",
		kind: "rule_of_thumb",
		topic: "deal_workflow",
		scope: { todo: "representation" },
		age: 365,
	});
	await db.query(`
		begin;
		select set_config('engine.user_id', '${owner}', true);
		insert into playbook_override (todo_key, client_party_id, deal_id, item_id, version, amount, reason)
		values ('representation', '${client}', null, '${guidance}', 1, 135, 'Example client reason'),
			('representation', null, '${scopedDeal}', '${guidance}', 1, 145, 'Example deal reason');
		commit;
	`);
	const { credential } = await issue(owner);
	const stagedClaim = await claim(owner);
	await db.query(
		"update doc_turn set context = jsonb_build_object('kind', 'deal', 'id', $2::uuid) where claim_id = $1",
		[stagedClaim, scopedDeal],
	);
	const filters = { deal_id: scopedDeal, topic: "deal_workflow" };
	assert.partialDeepStrictEqual(
		await tool(send(credential, stagedClaim), "read_playbook", filters),
		{
			playbooks: [{ playbook: { item_id: exact } }],
			workflow_state: "approval_pending",
			workflow: null,
			scope_needs_review: false,
		},
	);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	const id = await claim(owner);
	const request = send(credential, id);
	assert.deepEqual(await tool(request, "read_playbook", filters), {
		status: "unavailable",
	});
	await db.query(
		"update doc_turn set context = jsonb_build_object('kind', 'deal', 'id', $2::uuid) where claim_id = $1",
		[id, scopedDeal],
	);
	const playbook = await tool(request, "read_playbook", filters);
	assert.partialDeepStrictEqual(playbook, {
		playbooks: [{ playbook: { item_id: exact } }],
		workflow: {
			evidence_label: "approved_workflow",
			steps: [{ todo_key: "representation" }],
		},
	});
	assert.deepEqual(
		await tool(request, "read_guidance", {
			...filters,
			practice_type: "healthcare",
		}),
		{ status: "unavailable" },
	);
	const reported = await tool(request, "read_guidance", filters);
	assert.partialDeepStrictEqual(reported, {
		guidance: [
			{
				item_id: guidance,
				amount: "123",
				unit: "square_feet_per_operatory",
				evidence_label: "stale_approved_knowledge",
				freshness: { stale: true },
				sources: [{ locator: "Example manual" }],
				overrides: [
					{
						todo_key: "representation",
						amount: "145",
						upper_amount: null,
						reason: "Example deal reason",
						target: "deal",
						evidence_label: "partner_override",
					},
				],
			},
		],
	});
	const validated = await tool(request, "validate_answer", {
		kind: "answer",
		text: `The source checked on ${reported.guidance[0].snapshot_date} says 123. The partner override is 145 for the recorded deal reason. Verify the current source before relying on it.`,
		sources: [reported.guidance[0].sources[0].evidence.source],
	});
	const turn = await saveAnswer(credential, id, validated);
	const pins = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		tx
			.selectFrom("doc_knowledge_revision")
			.select(["item_id", "version"])
			.where("turn_id", "=", turn)
			.execute(),
	);
	assert.deepEqual(
		new Map(pins.map(({ item_id, version }) => [item_id, version])),
		new Map([
			[exact, 1],
			[playbook.workflow.item_id, 1],
			[guidance, 1],
		]),
	);
	const detail = await nextPartnerRead(connectionString, "joe", (tx, userId) =>
		readNextDealDetail(tx, scopedDeal, userId),
	);
	assert.ok(!("error" in detail));
	assert.partialDeepStrictEqual(
		detail.checklist.phases.find(({ id }) => id === "research")?.items[0],
		{
			id: "representation",
			guidance: [
				{ item_id: guidance, amount: "123", override: { amount: "145" } },
			],
		},
	);
	const comparison = await claim(owner);
	await db.query(
		"update doc_turn set context = jsonb_build_object('kind', 'deal', 'id', $2::uuid) where claim_id = $1",
		[comparison, otherDeal],
	);
	const comparisonRead = await tool(
		send(credential, comparison),
		"read_guidance",
		{
			...filters,
			deal_id: otherDeal,
		},
	);
	assert.partialDeepStrictEqual(comparisonRead, {
		guidance: [{ item_id: guidance, amount: "123" }],
	});
	assert.deepEqual(comparisonRead.guidance[0]?.overrides, []);
	const traitsOnly = await tool(
		send(credential, await claim(owner)),
		"read_playbook",
		{ topic: "deal_workflow", practice_type: "dental" },
	);
	assert.equal(traitsOnly.playbooks[0]?.playbook.item_id, preferred);
	const practiceFirst = await knowledgeRevision({
		title: "Example practice follow-up",
		topic: "deal_follow_up",
		scope: { practice: "dental" },
	});
	await knowledgeRevision({
		title: "Example market follow-up",
		topic: "deal_follow_up",
		scope: { market },
	});
	const followUp = send(credential, await claim(owner));
	await tool(followUp, "find", { query: scopedDeal, kind: "deal" });
	assert.partialDeepStrictEqual(
		await tool(followUp, "read_playbook", {
			deal_id: scopedDeal,
			topic: "deal_follow_up",
		}),
		{ playbooks: [{ playbook: { item_id: practiceFirst } }] },
	);
});

test("guidance pages are claim and filter bound and answered turns keep their supplied revisions", async () => {
	const topic = "email_filing";
	const items = [];
	for (let index = 0; index < 12; index++) {
		items.push(
			await knowledgeRevision({
				title: `Example guidance ${String(index).padStart(2, "0")}`,
				kind: "doctrine",
				topic,
			}),
		);
	}
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const request = send(credential, id);
	const first = await tool(request, "read_guidance", { topic });
	assert.equal(first.guidance.length, 10);
	assert.deepEqual(
		first.guidance.map(({ item_id }: { item_id: string }) => item_id),
		items.slice(0, 10),
	);
	assert.ok(first.next_cursor);
	const cursor = first.next_cursor;
	assert.deepEqual(
		await tool(send(credential, await claim(owner)), "read_guidance", {
			topic,
			cursor,
		}),
		{ status: "restart" },
	);
	assert.deepEqual(
		await tool(request, "read_guidance", { topic: "email_reply", cursor }),
		{ status: "restart" },
	);
	const second = await tool(request, "read_guidance", { topic, cursor });
	assert.equal(second.next_cursor, null);
	assert.deepEqual(
		second.guidance.map(({ item_id }: { item_id: string }) => item_id),
		items.slice(10),
	);
	const validated = await tool(request, "validate_answer", {
		kind: "answer",
		text: "Example guidance answer",
		sources: [first.guidance[0].sources[0].evidence.source],
	});
	const turn = await saveAnswer(credential, id, validated);
	const firstItem = items[0];
	assert.ok(firstItem);
	const pending = send(credential, await claim(owner));
	const pendingFirst = await tool(pending, "read_guidance", { topic });
	await knowledgeRevision({
		item: firstItem,
		version: 2,
		title: "Example guidance 00",
		kind: "doctrine",
		topic,
	});
	assert.deepEqual(
		await tool(pending, "read_guidance", {
			topic,
			cursor: pendingFirst.next_cursor,
		}),
		{ status: "restart" },
	);
	const later = await tool(
		send(credential, await claim(owner)),
		"read_guidance",
		{ topic },
	);
	assert.equal(later.guidance[0].version, 2);
	const pins = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		tx
			.selectFrom("doc_knowledge_revision")
			.select(["item_id", "version"])
			.where("turn_id", "=", turn)
			.execute(),
	);
	assert.deepEqual(
		new Map(pins.map(({ item_id, version }) => [item_id, version])),
		new Map(items.map((item) => [item, 1])),
	);
	const privatePins = await docLinkOwnerTransaction(
		connectionString,
		other,
		(tx) =>
			tx
				.selectFrom("doc_knowledge_revision")
				.select("item_id")
				.where("turn_id", "=", turn)
				.execute(),
	);
	assert.deepEqual(privatePins, []);
});

test("Doc reads copied brokerage playbooks and guidance by topic once a partner approves them", async () => {
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase');
		insert into practice_type (slug, label, healthcare) values ('example_dental', 'Example dental', true);
		commit;`);
	const destination = (
		child_key: string,
		kind: string,
		topics: string[],
		extra: object = {},
	) => ({
		child_key,
		kind,
		topics,
		visibility: "shared",
		title: `Example ${child_key}`,
		notes: `Example ${child_key} notes`,
		...extra,
	});
	const destinations = [
		destination("playbook", "playbook", ["negotiation"]),
		destination("procedure", "procedure", ["site_selection", "client_intake"]),
		destination("rubric", "rubric", ["vertical_guide", "client_education"]),
		destination(
			"rule",
			"company_rule",
			["compliance_and_policy", "legal_and_due_diligence"],
			{ scopes: [{ deal_kind: "lease" }] },
		),
		destination("doctrine", "doctrine", [
			"prospecting",
			"financing",
			"purchase_and_ground_up",
			"vendor_relationships",
		]),
		destination("operatory", "rule_of_thumb", ["lease_terms"], {
			measure: "space_per_operatory",
			unit: "square_feet_per_operatory",
			amount: 150,
			scopes: [{ practice_type: "example_dental" }],
		}),
		destination("lesson", "lesson", ["case_study"], { historical: true }),
	];
	await db.query(
		"create temporary table knowledge_inventory_input (document jsonb not null)",
	);
	await db.query("insert into knowledge_inventory_input values ($1)", [
		JSON.stringify(
			destinations.map((copy) => ({
				source_key: `example:brokerage:${copy.child_key}`,
				source_locator: `Example brokerage source ${copy.child_key}`,
				source_record: { example: copy.child_key },
				disposition: "copied",
				destinations: [copy],
			})),
		),
	]);
	const copied = await db.query(await readSchema("copy-knowledge.sql"));
	assert.ok(Array.isArray(copied));
	assert.deepEqual(copied.at(-3)?.rows, [
		{ disposition: "copied", source_count: destinations.length },
	]);
	const items = new Map<string, string>(
		(copied.at(-2)?.rows ?? []).map(
			({ child_key, item_id }: { child_key: string; item_id: string }) => [
				child_key,
				item_id,
			],
		),
	);
	const item = (key: string) => {
		const found = items.get(key);
		assert.ok(found, key);
		return found;
	};
	assert.deepEqual(
		(
			await db.query(
				"select status, count(*)::integer as revisions from knowledge_revision where import_key is not null group by status order by status",
			)
		).rows,
		[
			{ status: "draft", revisions: 6 },
			{ status: "reference", revisions: 1 },
		],
	);

	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [owner]);
	for (const key of [...items.keys()].filter((key) => key !== "lesson")) {
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
			[item(key)],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
			[item(key)],
		);
	}
	await db.query("commit");

	const { credential } = await issue(owner);
	const read = async (name: string, filters: object) =>
		tool(send(credential, await claim(owner)), name, filters);
	type Guidance = {
		item_id: string;
		kind: string;
		notes: string;
		topics: string[];
		amount: string | null;
	};
	const guidance = async (filters: object) =>
		((await read("read_guidance", filters)).guidance as Guidance[]).map(
			({ item_id, kind, notes, topics, amount }) => ({
				item_id,
				kind,
				notes,
				topics,
				amount,
			}),
		);

	const { playbooks } = await read("read_playbook", { topic: "negotiation" });
	assert.deepEqual(
		playbooks.map(
			({
				topic,
				playbook,
			}: {
				topic: string;
				playbook: { item_id: string; notes: string };
			}) => ({ topic, item_id: playbook.item_id, notes: playbook.notes }),
		),
		[
			{
				topic: "negotiation",
				item_id: item("playbook"),
				notes: "Example playbook notes",
			},
		],
	);
	assert.deepEqual(await guidance({ practice_type: "example_dental" }), [
		{
			item_id: item("rubric"),
			kind: "rubric",
			notes: "Example rubric notes",
			topics: ["client_education", "vertical_guide"],
			amount: null,
		},
		{
			item_id: item("procedure"),
			kind: "procedure",
			notes: "Example procedure notes",
			topics: ["client_intake", "site_selection"],
			amount: null,
		},
		{
			item_id: item("doctrine"),
			kind: "doctrine",
			notes: "Example doctrine notes",
			topics: [
				"financing",
				"prospecting",
				"purchase_and_ground_up",
				"vendor_relationships",
			],
			amount: null,
		},
		{
			item_id: item("operatory"),
			kind: "rule_of_thumb",
			notes: "Example operatory notes",
			topics: ["lease_terms"],
			amount: "150",
		},
	]);
	assert.deepEqual(
		await guidance({ topic: "compliance_and_policy", deal_kind: "lease" }),
		[
			{
				item_id: item("rule"),
				kind: "company_rule",
				notes: "Example rule notes",
				topics: ["compliance_and_policy"],
				amount: null,
			},
		],
	);
	assert.deepEqual(
		await guidance({ topic: "compliance_and_policy", deal_kind: "purchase" }),
		[],
	);
	assert.deepEqual(await guidance({ topic: "case_study" }), []);
});

test("reply preparation can distinguish two messages in a thread without foreign mail", async (t) => {
	const [first, second, privateId] = [randomUUID(), randomUUID(), randomUUID()];
	const subject = "Example tour thread";
	t.after(() =>
		db.query(`begin; set local engine.job = 'old_system';
		delete from proposal where activity_id = '${first}';
		delete from email_mailbox where activity_id in ('${first}', '${second}', '${privateId}');
		delete from activity_about where activity_id in ('${first}', '${second}', '${privateId}');
		delete from email where activity_id in ('${first}', '${second}', '${privateId}');
		delete from activity where id in ('${first}', '${second}', '${privateId}');
		commit;`),
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values
			('${first}', 'email', '2026-03-01T16:00Z'),
			('${second}', 'email', '2026-03-02T16:00Z'),
			('${privateId}', 'email', '2026-03-03T16:00Z');
		insert into email (activity_id, message_id, sender, sender_name, subject, body, conversation_id)
			values ('${first}', 'first-thread@example.test', 'host@example.test', 'Example Host', '${subject}', 'First time.', '${first}'),
			('${second}', 'second-thread@example.test', 'host@example.test', 'Example Host', '${subject}', 'Second time.', '${first}'),
			('${privateId}', 'private-thread@example.test', 'host@example.test', 'Example Host', 'Private subject', 'Private body.', '${first}');
		insert into email_mailbox (activity_id, user_id) values
			('${first}', '${owner}'), ('${second}', '${owner}'), ('${privateId}', '${other}');
		insert into activity_about (activity_id, deal_id) values
			('${first}', '${deal}'), ('${second}', '${deal}'), ('${privateId}', '${deal}');
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('next_step', '${first}', 'email', 'First time.', 'old_system', '${deal}', 'Check the time', '${owner}');
		commit;`);
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const message = await tool(request, "read_mail", { activity_id: first });
	assert.deepEqual(message.other_messages, [
		{
			activity_id: second,
			sender_name: "Example Host",
			happened_at: "2026-03-02T16:00:00.000Z",
		},
	]);
	const clarification = await tool(request, "validate_answer", {
		kind: "clarification",
		text: "Which message, March 1 or March 2?",
		sources: [message.source],
	});
	assert.equal(clarification.proposal, null);
	assert.ok(!JSON.stringify(message).includes(privateId));
});

test("Doc uses Home group eligibility and each review's exact activity", async (t) => {
	type ReviewEmail = "earlier" | "later";
	const partnerAddress = "example-partner@example.test";
	const cases: {
		name: string;
		reviews:
			| "single_filing"
			| "filings"
			| "drafts"
			| "sent_next_step"
			| "new_lead";
		leader: ReviewEmail;
		section: "inbox" | "working" | "snoozed" | "waiting" | "absent";
		priorities: ReviewEmail[];
		exact: ReviewEmail[];
	}[] = [
		{
			name: "a standalone filing ranks normally",
			reviews: "single_filing",
			leader: "earlier",
			section: "inbox",
			priorities: ["earlier"],
			exact: ["earlier"],
		},
		{
			name: "a sent email with an assigned next step opens by ID and stays out of priorities",
			reviews: "sent_next_step",
			leader: "earlier",
			section: "inbox",
			priorities: [],
			exact: ["earlier"],
		},
		{
			name: "an email with only a new lead suggestion opens by ID and stays out of priorities",
			reviews: "new_lead",
			leader: "earlier",
			section: "inbox",
			priorities: [],
			exact: ["earlier"],
		},
		{
			name: "an older group leader leaves the newer filing discoverable",
			reviews: "filings",
			leader: "earlier",
			section: "inbox",
			priorities: ["earlier", "later"],
			exact: ["later"],
		},
		{
			name: "a newer group leader leaves the older filing readable",
			reviews: "filings",
			leader: "later",
			section: "inbox",
			priorities: ["earlier", "later"],
			exact: ["earlier"],
		},
		{
			name: "an approved draft leads a waiting group with an exact pending draft",
			reviews: "drafts",
			leader: "earlier",
			section: "working",
			priorities: [],
			exact: ["later"],
		},
		{
			name: "a dropped newer draft leaves an exact pending draft without a Home group",
			reviews: "drafts",
			leader: "later",
			section: "absent",
			priorities: [],
			exact: ["earlier"],
		},
		{
			name: "a snoozed filing leader keeps its unmarked sibling out of priorities",
			reviews: "filings",
			leader: "later",
			section: "snoozed",
			priorities: [],
			exact: ["earlier", "later"],
		},
		{
			name: "a waiting reason on the leader keeps both filings out of priorities",
			reviews: "filings",
			leader: "later",
			section: "waiting",
			priorities: [],
			exact: ["earlier"],
		},
	];
	const messages = {
		earlier: {
			subject: "Example tour time",
			body: "What time works for a tour next week?",
		},
		later: {
			subject: "Example tour entrance",
			body: "The north entrance will be open.",
		},
		foreign: { subject: "Private tour note", body: "Private body." },
	};
	const reviewEmails = ["earlier", "later", "foreign"] as const;
	const { credential } = await issue(owner);
	for (const scenario of cases) {
		await t.test(scenario.name, async (t) => {
			const activities = {
				earlier: randomUUID(),
				later: randomUUID(),
				foreign: randomUUID(),
			};
			const reviews = {
				earlier: randomUUID(),
				later: randomUUID(),
				foreign: randomUUID(),
			};
			const activityIds: string[] = Object.values(activities);
			const groupIds = activityIds.map((id) => `'${id}'`).join(", ");
			const dates = {
				earlier: "2026-11-28T15:10:00.000Z",
				later: "2026-11-28T16:20:00.000Z",
				foreign: "2026-11-28T17:00:00.000Z",
			};
			const kind = scenario.reviews === "drafts" ? "reply_draft" : "suggestion";
			const sentNextStep = scenario.reviews === "sent_next_step";
			const itemId = (key: keyof typeof reviews) => `${kind}:${reviews[key]}`;
			const href = (key: keyof typeof reviews) =>
				`/inbox/card/${encodeURIComponent(itemId(key))}`;
			// The dropped mark is final and stays until the test database is removed.
			if (scenario.section !== "absent")
				t.after(() =>
					db.query(`begin; set local engine.job = 'old_system';
				delete from home_mark where proposal_id in (select id from proposal where activity_id in (${groupIds}));
				delete from proposal where activity_id in (${groupIds});
				delete from reply_draft where email_activity_id in (${groupIds});
				delete from email_recipient where activity_id in (${groupIds});
				delete from email_mailbox where activity_id in (${groupIds});
				delete from activity_about where activity_id in (${groupIds});
				delete from email where activity_id in (${groupIds});
				delete from activity where id in (${groupIds});
				${sentNextStep ? `delete from party_email where party_id = '${owner}' and address = '${partnerAddress}';` : ""}
				commit;`),
				);
			for (const key of reviewEmails) {
				const id = activities[key];
				const mailbox = key === "foreign" ? other : owner;
				const sender =
					sentNextStep && key === "earlier"
						? partnerAddress
						: "host@example.test";
				await db.query(`begin; set local engine.job = 'old_system';
					insert into activity (id, kind, happened_at) values ('${id}', 'email', '${dates[key]}');
					insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body)
						values ('${id}', '${id}@example.test', '${activities.earlier}', '${sender}', 'Example Host', '${messages[key].subject}', '${messages[key].body}');
					insert into email_mailbox (activity_id, user_id) values ('${id}', '${mailbox}');
					insert into activity_about (activity_id, party_id) values ('${id}', '${client}');
					commit;`);
			}
			if (scenario.reviews === "drafts") {
				const { leader } = scenario;
				const pending = leader === "earlier" ? "later" : "earlier";
				await db.query(`begin; set local engine.job = 'old_system';
					insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
						values ('${reviews[leader]}', '${activities[leader]}', '${owner}', 'old_system', 'Re: ${messages[leader].subject}', 'Thanks.', '${messages[leader].body}');
					select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
					update reply_draft set status = 'approved', to_address = 'host@example.test', cc_address = 'copy@example.test' where id = '${reviews[leader]}';
					${
						scenario.section === "absent"
							? `
						set local engine.job = 'old_system';
						update reply_draft set status = 'failed', failure_reason = 'attachment_missing' where id = '${reviews[leader]}';
						set local engine.job = '';
						insert into home_mark (user_id, reply_draft_id, disposition, drop_reason)
							values ('${owner}', '${reviews[leader]}', 'dropped', 'Already handled');`
							: ""
					}
					set local engine.job = 'old_system';
					insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
						values ('${reviews[pending]}', '${activities[pending]}', '${owner}', 'old_system', 'Re: ${messages[pending].subject}', 'Thanks.', '${messages[pending].body}');
					commit;`);
			} else if (sentNextStep) {
				await db.query(`begin; set local engine.job = 'old_system';
					insert into party_email (party_id, address, label) values ('${owner}', '${partnerAddress}', 'work');
					insert into proposal (id, kind, activity_id, activity_kind, deal_id, evidence, proposed_by_job, what, owner_party_id)
						values ('${reviews.earlier}', 'next_step', '${activities.earlier}', 'email', '${deal}', '${messages.earlier.body}', 'old_system', 'Confirm the tour', '${owner}');
					commit;`);
			} else if (scenario.reviews === "new_lead") {
				await db.query(`begin; set local engine.job = 'old_system';
					insert into proposal (id, kind, activity_id, activity_kind, party_id, evidence, proposed_by_job, to_stage, how_found)
						values ('${reviews.earlier}', 'new_lead', '${activities.earlier}', 'email', '${client}', '${messages.earlier.body}', 'old_system', 'new', 'referral');
					commit;`);
			} else {
				const keys =
					scenario.reviews === "single_filing"
						? (["earlier", "foreign"] as const)
						: (["earlier", "later", "foreign"] as const);
				const filings = keys.map(
					(key) =>
						`('${reviews[key]}', 'file_to_deal', '${activities[key]}', 'email', '${deal}', '${messages[key].body}', 'mail_capture', '${key === scenario.leader ? "2026-11-28T18:00Z" : dates[key]}')`,
				);
				await db.query(`begin; set local engine.job = 'mail_capture';
					insert into proposal (id, kind, activity_id, activity_kind, deal_id, evidence, proposed_by_job, created_at)
						values ${filings.join(", ")};
					commit;`);
			}
			if (scenario.section === "snoozed" || scenario.section === "waiting") {
				await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
					insert into home_mark (user_id, proposal_id, disposition, snoozed_until, waiting_on_party_id, waiting_reason)
						values ('${owner}', '${reviews.later}', ${scenario.section === "snoozed" ? "'snoozed', '2999-01-01T00:00Z', null, null" : `null, null, '${other}', 'For review'`});
					commit;`);
			}

			const homeExact = new Set<keyof typeof reviews>();
			await nextPartnerRead(connectionString, "joe", async (tx, userId) => {
				assert.equal(userId, owner);
				const cards = await readHomeReviewCards(tx, userId, null, true);
				const group = cards.filter(
					({ source_activity }) =>
						source_activity && activityIds.includes(source_activity.id),
				);
				if (scenario.section === "absent") {
					assert.deepEqual(group, []);
				} else {
					assert.equal(group.length, 1);
					assert.partialDeepStrictEqual(group[0], {
						item_id: itemId(scenario.leader),
						section:
							scenario.section === "waiting" ? "inbox" : scenario.section,
						waiting_reason:
							scenario.section === "waiting" ? "For review" : null,
					});
				}
				for (const key of reviewEmails) {
					const [linked] = await readHomeReviewCards(tx, userId, null, true, {
						kind,
						id: reviews[key],
					});
					if (linked) homeExact.add(key);
					if (key === "foreign" || !scenario.exact.includes(key)) continue;
					assert.equal(
						linked?.item_id,
						kind === "reply_draft" ? itemId(key) : itemId(scenario.leader),
					);
					if (kind === "reply_draft")
						assert.equal(linked?.source_activity?.id, activities[key]);
					assert.equal(
						linked?.section,
						kind === "reply_draft" || scenario.section === "waiting"
							? "inbox"
							: scenario.section,
					);
				}
			});

			const request = send(credential, await claim(owner));
			await t.test("priority eligibility follows Home", async () => {
				const priorities: { ref: { id: string }; href: string }[] = await tool(
					request,
					"mail_priorities",
					{},
				);
				assert.deepEqual(
					priorities
						.filter(({ ref }) => activityIds.includes(ref.id))
						.map(({ ref, href }) => ({ id: ref.id, href })),
					scenario.priorities.map((key) => ({
						id: activities[key],
						href: href(key),
					})),
				);
			});
			await t.test(
				"Doc exact availability matches Home for every fixture review ID",
				async () => {
					for (const key of reviewEmails) {
						const result = await tool(request, "read_mail", {
							activity_id: activities[key],
						});
						assert.equal(result !== null, homeExact.has(key), key);
						if (!result) continue;
						assert.partialDeepStrictEqual(result, {
							ref: { kind: "email", id: activities[key] },
							href: "",
							sender: "Example Host",
							subject: messages[key].subject,
							happened_at: dates[key],
							deal_id: null,
							body: messages[key].body,
						});
					}
				},
			);
		});
	}
});

test("filing resolves the exact pending review and previews the selected open deal", async (t) => {
	const [activity, noReview, pending, sameEmail, foreign, settled, fallback] =
		Array.from({ length: 7 }, randomUUID);
	t.after(() =>
		db.query(`begin; set local engine.job = 'old_system';
		delete from proposal where id in ('${pending}', '${sameEmail}', '${foreign}', '${settled}', '${fallback}');
		delete from email_mailbox where activity_id in ('${activity}', '${noReview}');
		delete from activity_about where activity_id in ('${activity}', '${noReview}');
		delete from email where activity_id in ('${activity}', '${noReview}');
		delete from activity where id in ('${activity}', '${noReview}');
		commit;`),
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values
			('${activity}', 'email', '2026-03-01T16:00Z'), ('${noReview}', 'email', '2026-03-02T16:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity}', 'filing-one@example.test', 'host@example.test', 'Sample filing', rpad('Please file the plan.', 2001, 'x')),
			('${noReview}', 'filing-two@example.test', 'host@example.test', 'Sample update', 'The tour is over.');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${owner}'), ('${noReview}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${owner}'), ('${noReview}', '${owner}');
		select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${owner}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope, deal_id)
			values ('${pending}', 'possible_new_deal', '${activity}', 'email', 'Please file the plan.', 'mail_capture', 'both', null),
			('${sameEmail}', 'file_to_deal', '${activity}', 'email', 'The plan goes here.', 'mail_capture', null, '${deal}');
		select set_config('engine.user_id', '${other}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope, deal_id) values
			('${foreign}', 'possible_new_deal', '${foreignMail}', 'email', 'Private.', 'mail_capture', 'deal', null);
		commit;`);
	await t.test(
		"pending filing discovery and exact lookup each read the database once",
		async () => {
			assert.ok(activity && pending);
			await nextPartnerRead(connectionString, "joe", async (tx, userId) => {
				assert.equal(userId, owner);
				for (const proposalId of [undefined, pending]) {
					let reads = 0;
					const tracked = tx.withPlugin({
						transformQuery: ({ node }) => node,
						async transformResult({ result }) {
							reads++;
							return result;
						},
					});
					const result = await readDocFiling(
						tracked,
						owner,
						activity,
						proposalId,
						undefined,
					);
					assert.equal(result?.kind, "email");
					assert.equal(result.reviews.length, proposalId ? 1 : 2);
					assert.equal(reads, 1);
				}
			});
		},
	);
	const { credential } = await issue(owner);
	const filing = { workflow: "email_filing", activity_id: activity };
	const discovery = send(credential, await claim(owner));
	const choices = await tool(discovery, "read_mail", filing);
	assert.deepEqual(
		choices.reviews
			.map(({ proposal_id }: { proposal_id: string }) => proposal_id)
			.sort(),
		[pending, sameEmail].sort(),
	);
	assert.equal(
		(
			await tool(discovery, "validate_answer", {
				kind: "answer",
				text: "Ready.",
				sources: [],
			})
		).kind,
		"clarification",
	);
	const request = send(credential, await claim(owner));
	const selection = { ...filing, proposal_id: pending };
	const exact = await tool(request, "read_mail", selection);
	assert.equal(exact.excerpt, "Please file the plan.".padEnd(2000, "x"));
	assert.equal(exact.body_truncated, true);
	assert.deepEqual(
		exact.reviews,
		choices.reviews.filter(
			({ proposal_id }: { proposal_id: string }) => proposal_id === pending,
		),
	);
	assert.equal(
		exact.reviews[0].href,
		`/inbox/card/${encodeURIComponent(`suggestion:${pending}`)}`,
	);
	assert.deepEqual(
		exact.reviews[0].filing_choices.map(({ kind }: { kind: string }) => kind),
		["deal", "vendor"],
	);
	assert.equal(exact.reviews[0].evidence, "Please file the plan.");
	const preview = await tool(request, "read_mail", {
		...selection,
		deal_id: deal,
	});
	assert.equal(preview.evidence, "Please file the plan.");
	assert.equal(preview.reason_required, true);
	assert.match(preview.hint, /client isn't linked/);
	assert.equal(
		await tool(request, "read_mail", { ...selection, deal_id: sameNameDeal }),
		null,
	);

	await t.test(
		"the legacy filing handoff previews its reason and exact quote",
		async () => {
			const legacy = send(credential, await claim(owner));
			const input = { ...filing, proposal_id: sameEmail };
			const exact = await tool(legacy, "read_mail", input);
			assert.deepEqual(exact.reviews[0].filing_choices, [
				{ kind: "deal", label: "Choose deal" },
			]);
			const preview = await tool(legacy, "read_mail", {
				...input,
				deal_id: deal,
			});
			assert.partialDeepStrictEqual(preview, {
				activity_id: activity,
				proposal_id: sameEmail,
				deal_id: deal,
				evidence: "The plan goes here.",
				reason_required: true,
				hint: "This deal's client isn't linked to this email. Explain why it belongs on this deal.",
			});
		},
	);

	const topic = "email_filing";
	const playbook = await knowledgeRevision({
		title: "Example filing playbook",
		topic,
	});
	const bound = await claim(owner);
	await db.query(
		"update doc_turn set context = jsonb_build_object('kind', 'email', 'id', $2::uuid, 'workflow', 'email_filing', 'proposal_id', $3::uuid) where claim_id = $1",
		[bound, activity, pending],
	);
	const named = send(credential, bound);
	const exactBound = await tool(named, "read_mail", { activity_id: activity });
	assert.deepEqual(
		exactBound.reviews.map(
			({ proposal_id }: { proposal_id: string }) => proposal_id,
		),
		[pending],
	);
	assert.equal(
		(await tool(named, "read_playbook", { topic })).playbooks[0].playbook
			.item_id,
		playbook,
	);
	const openDeal = await tool(named, "read_mail", {
		activity_id: activity,
		deal_id: deal,
	});
	assert.equal(openDeal.deal_name, "Example Cedar Lease");
	assert.ok(
		Array.isArray((await tool(named, "read_guidance", { topic })).guidance),
	);
	for (let read = 2; read < 16; read++)
		await tool(named, "read_mail", { activity_id: activity });
	await tool(named, "read_mail", { activity_id: activity }, true);
	await tool(
		named,
		"propose_save",
		{
			kind: "reply_draft",
			source: exactBound.source,
			subject: "Re: Filing",
			body: "Ready.",
		},
		true,
	);
	const answer = await tool(named, "validate_answer", {
		kind: "answer",
		text: "Open the filing review in Home to dismiss it.",
		sources: [openDeal.source],
	});
	assert.equal(answer.sources[0].href, openDeal.href);
	assert.equal(answer.proposal, null);
	assert.equal(
		(await db.query("select status from proposal where id = $1", [pending]))
			.rows[0].status,
		"pending",
	);
	await t.test(
		"an email-only filing rejects another activity in the same mailbox",
		async () => {
			const bound = await claim(owner);
			await db.query(
				"update doc_turn set context = jsonb_build_object('kind', 'email', 'id', $2::uuid) where claim_id = $1",
				[bound, noReview],
			);
			const request = send(credential, bound);
			assert.equal(await tool(request, "read_mail", filing), null);
			assert.equal(
				await tool(request, "read_mail", { ...selection, deal_id: deal }),
				null,
			);
			const own = await tool(request, "read_mail", {
				...filing,
				activity_id: noReview,
			});
			assert.equal(own.ref.id, noReview);
		},
	);
	const next = send(credential, await claim(owner));
	assert.equal(
		await tool(next, "read_mail", { ...filing, proposal_id: foreign }),
		null,
	);
	assert.equal(
		await tool(next, "read_mail", { ...filing, activity_id: foreignMail }),
		null,
	);
	const available = await tool(next, "read_mail", {
		...filing,
		activity_id: noReview,
	});
	assert.equal(available.status, "no_pending_review");
	assert.equal(available.subject, "Sample update");
	assert.equal(available.happened_at, "2026-03-02T16:00:00.000Z");
	assert.equal(available.href, "");
	assert.equal(available.excerpt, undefined);
	assert.equal(available.body_truncated, undefined);
	assert.equal(
		(await db.query("select from proposal where activity_id = $1", [noReview]))
			.rowCount,
		0,
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id)
		values ('${settled}', 'file_to_deal', '${noReview}', 'email', 'Old suggestion.', 'old_system', '${deal}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		update proposal set status = 'dismissed', dismiss_reason = 'Already filed elsewhere.' where id = '${settled}';
		commit;`);
	const afterDecision = send(credential, await claim(owner));
	const settledMail = await tool(afterDecision, "read_mail", {
		...filing,
		activity_id: noReview,
	});
	assert.equal(settledMail.status, "dismissed");
	assert.equal(settledMail.href, "");
	assert.deepEqual(settledMail.reviews, []);
	assert.equal(
		await tool(afterDecision, "read_mail", {
			...filing,
			activity_id: noReview,
			proposal_id: settled,
		}),
		null,
	);
	await t.test(
		"fallback filing shows the exact message excerpt in place of the placeholder",
		async () => {
			await db.query(`begin; set local engine.job = 'mail_capture'; set local engine.user_id = '${owner}';
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope)
			values ('${fallback}', 'possible_new_deal', '${noReview}', 'email', 'Needs filing review.', 'mail_capture', 'both');
			commit;`);
			const request = send(credential, await claim(owner));
			const input = { ...filing, activity_id: noReview, proposal_id: fallback };
			const discovered = await tool(request, "read_mail", input);
			assert.equal(discovered.excerpt, "The tour is over.");
			assert.equal(discovered.body_truncated, undefined);
			assert.equal(discovered.reviews[0].evidence, null);
			const preview = await tool(request, "read_mail", {
				...input,
				deal_id: deal,
			});
			assert.equal(preview.evidence, "The tour is over.");
		},
	);
});

test("knowledge search records delivered cards while the exact read creates the citation and version pin", async () => {
	const title = "Synthetic continuity reference";
	const item = await approveOnSharedMail(db, mail, () =>
		knowledgeRevision({ title, activity: mail }),
	);
	const { credential } = await issue(owner);
	const id = await claim(owner);
	await db.query(
		`update doc_turn set claim_state = claim_state || jsonb_build_object('continuity', jsonb_build_object(
			'required_refs', '[]'::jsonb, 'stale_refs', jsonb_build_array($2::text),
			'evidence', '{"covered_reads":0,"observed":[],"verified":[]}'::jsonb)) where claim_id = $1`,
		[id, `knowledge:${item}`],
	);
	const request = send(credential, id);
	const load = async () =>
		(
			await db.query("select claim_state from doc_turn where claim_id = $1", [
				id,
			])
		).rows[0].claim_state;
	const ref = { kind: "knowledge", id: item, version: 1 };
	const key = `knowledge:${item}:1`;
	const answer = {
		kind: "answer",
		text: "Synthetic continuity facts.",
		sources: [key],
	};
	assert.partialDeepStrictEqual(
		await tool(request, "search_knowledge", { query: title }),
		{
			cards: [{ item_id: item, version: 1, title }],
		},
	);
	const searched = await load();
	assert.deepEqual(searched.sources, {});
	assert.deepEqual(searched.continuity.evidence, {
		observed: [ref],
		verified: [],
		covered_reads: 1,
	});
	assert.equal(
		JSON.parse(await tool(request, "validate_answer", answer, true)).error,
		"follow_up_requires_read",
	);

	await tool(request, "read_knowledge_items", { item_ids: [item] });
	assert.partialDeepStrictEqual(
		await tool(request, "validate_answer", answer),
		{
			kind: "answer",
			sources: [{ ref: { kind: "knowledge", id: item }, version: 1 }],
		},
	);
	assert.deepEqual((await load()).continuity.evidence.verified, [
		{ kind: "knowledge", id: item, last_position: 1, revision: { version: 1 } },
	]);
	await tool(request, "find", { query: deal, kind: "deal" });
	assert.deepEqual(
		await tool(request, "search_knowledge", {
			deal_id: deal,
			phase: "closed",
		}),
		{ status: "unavailable" },
	);
	assert.equal((await load()).continuity.evidence.incomplete, true);
});

test("each record skill starts from its exact bound record with a minimal tool surface", async () => {
	const { credential } = await issue(owner);
	for (const [kind, id, neighbor, skill, wanted] of [
		[
			"deal",
			deal,
			sameNameDeal,
			"client_website",
			["read", "read_document_text", "stage_skill_result", "validate_answer"],
		],
		[
			"deal",
			deal,
			sameNameDeal,
			"requirement_email",
			["read", "read_document_text", "propose_save", "validate_answer"],
		],
		[
			"deal",
			deal,
			sameNameDeal,
			"compare_lois",
			["read", "read_document_text", "stage_skill_result", "validate_answer"],
		],
		[
			"lead",
			duplicate,
			lead,
			"lead_outreach",
			["read", "read_document_text", "propose_save", "validate_answer"],
		],
	] as const) {
		const current = await claim(owner, { kind, id, skill });
		const request = send(credential, current);
		const listed = await request("tools/list");
		const { result } = await listed.json<{
			result: { tools: { name: string }[] };
		}>();
		assert.deepEqual(
			result.tools.map(({ name }) => name).sort(),
			[
				...wanted,
				"search_knowledge",
				"read_knowledge_items",
				"draft_from_template",
			].sort(),
		);
		const source = `${kind}:${id}`;
		const clarify = {
			kind: "clarification",
			text: "Which example input should I use?",
			sources: [],
		};
		await tool(request, "validate_answer", clarify, true);
		assert.equal(
			await tool(request, "read", { source: `${kind}:${neighbor}` }),
			null,
		);
		assert.partialDeepStrictEqual(await tool(request, "read", { source }), {
			ref: { kind, id },
			source,
		});
		assert.partialDeepStrictEqual(
			await tool(request, "validate_answer", clarify),
			{ kind: "clarification" },
		);
	}
});

test("a deal email skill drafts from a company template and hands the draft to the editable new email", async () => {
	await db.query(`begin;
		with v as (insert into email_template_variant (template_key, source_file)
			values ('testimonial_request', 'Example.emltpl') returning id)
		insert into email_template_part (variant_id, field, position, kind, text, label, fills_from)
		select id, field, position, kind, text, label, fills_from from v, (values
			('subject', 0, 'text', 'Example thanks for ', null, null),
			('subject', 1, 'fill', null, 'Deal name', 'deal.name'),
			('body', 0, 'text', 'Hi ', null, null),
			('body', 1, 'fill', null, 'Client first name', 'party.client_contact.first_name'),
			('body', 2, 'text', ', example closing words on ', null, null),
			('body', 3, 'fill', null, 'Closing date', 'date.other'),
			('body', 4, 'text', '.', null, null)
		) as p(field, position, kind, text, label, fills_from);
		commit;`);
	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner, { kind: "deal", id: deal, skill: "requirement_email" }),
	);
	const input = { template_key: "testimonial_request" };
	await tool(request, "draft_from_template", input, true);
	await tool(request, "read", { source: `deal:${deal}` });
	const filing = (
		key: string,
		version: number,
		supersedes: string,
	) => `begin; set local engine.job = 'old_system';
		insert into document_kind values ('representation_agreement', 'Representation agreement') on conflict do nothing;
		insert into document (deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${deal}', 'Example agreement.pdf', 'deal_documents', 'example/${key}', 'application/pdf',
			repeat('a', 64), 10, 'representation_agreement', ${version}, ${supersedes});
		commit;`;
	await db.query(filing("sent", 1, "null"));
	const drafted = await tool(request, "draft_from_template", input);
	assert.partialDeepStrictEqual(drafted, {
		status: "drafted",
		agreement: { status: "sent" },
		subject: "Example thanks for Example Cedar Lease",
		body: "Hi Example, example closing words on [[FILL: Closing date]].",
		unfilled: [{ kind: "fill", field: "body", label: "Closing date" }],
	});
	assert.deepEqual(
		await tool(request, "propose_save", {
			kind: "new_email",
			source: `deal:${deal}`,
			recipients: ["client@example.test"],
			subject: drafted.subject,
			body: drafted.body,
		}),
		{
			kind: "new_email",
			recipients: ["client@example.test"],
			subject: drafted.subject,
			body: drafted.body,
			target: {
				ref: { kind: "deal", id: deal },
				label: "Example Cedar Lease",
				href: `/deals?deal=${deal}`,
			},
		},
	);
	const { rows } = await db.query<{ id: string }>(
		"select id from document where deal_id = $1 and kind = 'representation_agreement'",
		[deal],
	);
	await db.query(filing("replacement", 2, `'${rows[0]?.id}'`));
	assert.deepEqual(
		JSON.parse(
			await tool(
				request,
				"propose_save",
				{
					kind: "new_email",
					source: `deal:${deal}`,
					recipients: ["client@example.test"],
					subject: drafted.subject,
					body: drafted.body,
				},
				true,
			),
		),
		{
			status: 422,
			error: "template_scope_replaced",
			template_key: "testimonial_request",
			template_name: "Testimonial request",
		},
	);
});

test("Compare LOIs can read the exact deal and four filed LOIs in one claim", async () => {
	const comparison = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind values ('loi', 'LOI') on conflict do nothing;
		insert into deal (id, name, owner_user_id)
			values ('${comparison}', 'Example LOI comparison', '${owner}');`);
	const { rows: documents } = await db.query<{
		document_id: string;
		extraction_id: string;
		pages: string[];
	}>(
		`with files as (
				insert into document (deal_id, name, r2_key, content_type, sha256, bytes, kind)
				select $1, 'Example LOI ' || n || '.pdf', 'sample/compare-lois-' || n,
					'application/pdf', lpad(n::text, 64, '0'), 12, 'loi'
				from generate_series(1, 4) n returning id, deal_id, name
			)
			insert into document_extraction
				(document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
			select id, deal_id, '2026-02-01', 'text_layer', 'v1', 'page-text.v1', 'produced', array[name]
			from files returning document_id, id as extraction_id, pages`,
		[comparison],
	);
	await db.query("commit");
	assert.equal(documents.length, 4);
	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner, { kind: "deal", id: comparison, skill: "compare_lois" }),
	);
	const facts = await tool(request, "read", { source: `deal:${comparison}` });
	assert.equal(facts.documents.length, 4);
	for (const { document_id, extraction_id, pages } of documents) {
		const result = await tool(request, "read_document_text", {
			document_id,
			extraction_id,
		});
		assert.partialDeepStrictEqual(result, {
			document_id,
			extraction_id,
			pages,
		});
	}
});

test("a LOI skill stages a workbook privately and can return only the exact staged result", async () => {
	const bytes = await readFile(
		new URL("./fixtures/example-loi-comparison.xlsx", import.meta.url),
	);
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const { credential } = await issue(owner);
	const id = await claim(owner, {
		kind: "deal",
		id: deal,
		skill: "compare_lois",
	});
	const staged = new Map<string, Uint8Array>();
	let writes = 0;
	const request = send(credential, id, undefined, {
		DEAL_DOCUMENTS: {
			async put(key: string, bytes: Uint8Array) {
				++writes;
				staged.set(key, Uint8Array.from(bytes));
				return {};
			},
		},
	});
	const args = {
		kind: "loi_comparison",
		content_base64: bytes.toString("base64"),
		name: "Example comparison.xlsx",
		document_kind: "other",
	};
	const name = "stage_skill_result";
	await tool(request, name, args, true);
	assert.equal(staged.size, 0);
	const source = `deal:${deal}`;
	await tool(request, "read", { source });
	await tool(request, name, { ...args, deal_id: sameNameDeal }, true);
	await tool(
		request,
		name,
		{ ...args, content_base64: Buffer.from("Example text").toString("base64") },
		true,
	);
	assert.equal(staged.size, 0);
	const proposal = await tool(request, name, args);
	assert.deepEqual(await tool(request, name, args), proposal);
	await tool(request, name, { ...args, name: "Different proposal.xlsx" }, true);
	assert.equal(writes, 1);
	assert.partialDeepStrictEqual(proposal, {
		deal_id: deal,
		sha256,
		name: args.name,
	});
	assert.equal(staged.size, 1);
	assert.deepEqual(Buffer.from(staged.values().next().value ?? []), bytes);
	const answer = {
		kind: "answer",
		text: "Review the comparison.",
		sources: [source],
	};
	await tool(
		request,
		"validate_answer",
		{ ...answer, proposal: { ...proposal, deal_id: sameNameDeal } },
		true,
	);
	await tool(
		request,
		"validate_answer",
		{ ...answer, proposal: { ...proposal, name: "Changed name.xlsx" } },
		true,
	);
	assert.partialDeepStrictEqual(
		await tool(request, "validate_answer", { ...answer, proposal }),
		{ proposal },
	);
});
