import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, test } from "node:test";
import { sql } from "kysely";
import type {
	ComposeClaim,
	Reserved,
	WritingClaim,
} from "../shared/doc-writing.ts";
import { readCanonicalDocMail } from "./doc-mail.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	composeClaim,
	writeEmail,
	writingClaim,
} from "./doc-rewrite-prompt.ts";
import { writingThread } from "./doc-writing.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import { readSchema } from "./test-copy.ts";
import {
	client,
	complete,
	connectionString,
	db,
	docClientRequest,
	docPartnerCc,
	fixtureReplyReview,
	issue,
	mac,
	other,
	owner,
	sharedDeal,
	storeJobDraft,
} from "./test-doc.ts";

const route = "/email-rewrites";
const post = docClientRequest();
const sender = "mailbox-owner@example.test";
const reader = "sender@example.test";
const preview = {
	subject: "Visit",
	body: "Can we visit?\n\nThanks,\nExample One",
};
afterEach(() =>
	db.query(
		"delete from doc_draft_rewrite;delete from doc_voice_house;delete from doc_voice_private;delete from doc_voice_curator",
	),
);

async function mail(
	conversation: string | null,
	minute: number,
	text: string,
	from = reader,
	addresses = [sender, docPartnerCc],
	user: string | null = owner,
	split = true,
) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job','old_system',true)),
	a as (insert into activity(id,kind,happened_at,summary) select $1,'email',timestamptz '2026-01-02' + $2 * interval '1 minute','SECRET-SUMMARY' from stamp returning id),
	e as (insert into email(activity_id,message_id,conversation_id,sender,sender_name,subject,body,authored,history)
	select id,id::text,$3,$4,'Reader','Plan',$5 || E'\\n> SECRET-HISTORY',case when $6 then $5 end,case when $6 then '> SECRET-HISTORY' end from a returning activity_id),
	m as (insert into email_mailbox select activity_id,$7 from e where $7::uuid is not null),
	r as (insert into email_recipient select activity_id,ord-1,address,case when ord=1 then 'to' else 'cc' end from e,unnest($8::text[]) with ordinality r(address,ord))
	insert into activity_about(activity_id,party_id) select activity_id,$9 from e`,
		[id, minute, conversation, from, text, split, user, addresses, owner],
	);
	return id;
}
function claimWriting(token: string) {
	return mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: "Bearer " + token,
				"Doc-Link-Work": "draft_rewrite, email_writing, email_composition",
				"Doc-Link-Backend": "claude",
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
			},
			body: JSON.stringify({
				providers: [
					{
						provider: "claude",
						readiness: "ready",
						mail_readiness: "ready",
						resets_at: null,
						models: [],
					},
				],
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
}
async function enqueue(
	source: string,
	instruction = "Shorter",
	draft = preview,
) {
	const draft_id = await storeJobDraft(source);
	const id = randomUUID();
	const body = {
		idempotency_key: id,
		target: { kind: "reply", draft_id, version: 1 },
		instruction,
		...draft,
	};
	const response = await post(route, body);
	assert.equal(response.status, 202, await response.clone().text());
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), { id });
	const token = await issue(owner);
	const claim = () => claimWriting(token);
	return {
		id,
		body,
		claim,
		read: () => post(route + "/" + id),
		async work() {
			const response = await claim();
			assert.equal(response.status, 200, await response.clone().text());
			const { claim_id, writing } = await response.json<WritingClaim>();
			return {
				writing,
				finish: (result: object) =>
					complete(token, {
						claim_id,
						kind: "draft_rewrite",
						outcome: { kind: "answered", result },
					}),
			};
		},
	};
}

async function shape() {
	return (
		await db.query(
			`select conname,pg_get_constraintdef(oid) as def from pg_constraint where conrelid='doc_draft_rewrite'::regclass order by conname`,
		)
	).rows;
}
async function verifyMailbox() {
	const conversation = randomUUID();
	const mine = await mail(conversation, 1, "One");
	const theirs = await mail(conversation, 2, "Two", reader, undefined, other);
	await mail(conversation, 3, "None", reader, undefined, null);
	for (const [stamp, id, job, expected] of [
		[owner, mine, false, [mine]],
		[other, theirs, false, [theirs]],
		[owner, theirs, false, []],
		[other, mine, false, []],
		[owner, mine, true, []],
		[null, mine, false, []],
	] as const) {
		await nextTransaction(connectionString, "save", async (tx) => {
			if (stamp) await setNextReadViewer(tx, stamp);
			if (job) await sql`set local engine.job='old_system'`.execute(tx);
			const rows = await writingThread(tx, stamp ?? owner, id, [
				reader,
				docPartnerCc,
			]);
			assert.deepEqual(
				rows.map((r) => r.activity_id),
				expected,
			);
		});
	}
}
test("fresh writing constraints and owner reads match upgrade and replay over legacy jobs", async () => {
	const fresh = await shape();
	assert.ok(fresh.some((c) => c.conname === "doc_writing_shape"));
	await verifyMailbox();
	await db.query("drop table doc_draft_rewrite");
	await db.query(await readSchema("add-doc-draft-rewrite.sql"));
	await db.query(await readSchema("extend-doc-draft-rewrite-targets.sql"));
	const id = randomUUID();
	await db.query(
		`insert into doc_draft_rewrite(id,owner_user_id,target,input,state,result)
		values($1,$2,$3,$4,'answered',$5)`,
		[
			id,
			owner,
			{ kind: "local", editor_id: randomUUID() },
			{ ...preview, instruction: "Warmer" },
			preview,
		],
	);
	const migration = await readSchema("add-doc-writing-basis.sql");
	for (let i = 0; i < 2; i++) {
		await db.query(migration);
		assert.deepEqual(await shape(), fresh);
		assert.deepEqual(
			(await db.query("select id,result,writing from doc_draft_rewrite")).rows,
			[{ id, result: preview, writing: null }],
		);
		await verifyMailbox();
	}
	for (const update of [
		`result='{"need":"time"}'`,
		`writing='{"scope":"local"}'`,
		`writing=jsonb_build_object('scope','saved','basis',repeat('a',64))`,
		`writing=jsonb_build_object('scope','local','basis',repeat('a',64),'sample','extra')`,
	]) {
		await assert.rejects(db.query(`update doc_draft_rewrite set ${update}`), {
			code: "23514",
		});
	}
});
test("only the exact request and audience-covered authored turns reach a rewrite", async () => {
	const c = randomUUID();
	await mail(c, 1, "Earlier request");
	await mail(c, 2, "SECRET-INTERNAL", sender, [docPartnerCc]);
	await mail(c, 3, "SECRET-OTHER", sender, [
		"other@example.test",
		docPartnerCc,
	]);
	await mail(c, 4, "SECRET-MISSING-CC", reader, [sender]);
	await mail(c, 5, "SECRET-FOREIGN", reader, undefined, other);
	await mail(c, 6, "SECRET-ABSENT", reader, undefined, null);
	const unsplit = await mail(
		c,
		7,
		"SECRET-UNSPLIT",
		reader,
		undefined,
		owner,
		false,
	);
	const duplicate = await mail(c, 7, "SECRET-PRIVATE-DUPLICATE", reader, [
		sender,
	]);
	await db.query(
		`begin;set local engine.job='old_system';update email set body=(select body from email where activity_id='${unsplit}'),imported=true,message_id=null where activity_id='${duplicate}';commit`,
	);
	await mail(c, 8, "Header\n> SECRET-QUOTE");
	await mail(c, 9, "Begin forwarded message:\nSECRET-FORWARD");
	const source = await mail(c, 10, "When can you meet?");
	await mail(c, 11, "SECRET-FOREIGN-NEW", docPartnerCc, [reader], other);
	const job = await enqueue(source, "Ask about visits. " + "a".repeat(550));
	const { writing, finish } = await job.work();
	assert.deepEqual(
		writing.facts.thread.map((t) => t.text),
		["Earlier request", "When can you meet?"],
	);
	assert.equal(writing.facts.incomplete, true);
	assert.equal(writing.facts.signoff, "Thanks,\nExample One");
	assert.doesNotMatch(
		JSON.stringify(writing),
		/SECRET|@example|activity_id|editor_id/,
	);
	const row = (await db.query("select writing,input from doc_draft_rewrite"))
		.rows[0];
	assert.deepEqual(row.input, {
		...preview,
		instruction: job.body.instruction,
	});
	assert.deepEqual(Object.keys(row.writing).sort(), ["basis", "scope"]);
	assert.match(row.writing.basis, /^[0-9a-f]{64}$/);
	assert.equal((await finish(preview)).status, 204);
	assert.deepEqual(await (await job.read()).json(), {
		state: "answered",
		...preview,
	});
	await client()("/reply-drafts/" + job.body.target.draft_id + "/edit", 200, {
		idempotency_key: randomUUID(),
		version: 1,
		...preview,
		rewrite_id: job.id,
	});
	assert.equal(
		(
			await db.query(
				"select from doc_preference_signal where source_action_id like $1",
				["%/" + job.id],
			)
		).rowCount,
		1,
	);
	assert.equal((await job.read()).status, 409);
});
test("later excluded turns neither replace the external ask nor invalidate its preview", async () => {
	const c = randomUUID();
	const source = await mail(c, 1, "When can you meet?");
	await mail(c, 2, "SECRET-INTERNAL", sender, [docPartnerCc]);
	const job = await enqueue(source);
	const { writing, finish } = await job.work();
	assert.deepEqual(
		writing.facts.thread.map((turn) => turn.text),
		["When can you meet?"],
	);
	assert.doesNotMatch(JSON.stringify(writing), /SECRET/);
	await mail(c, 3, "Quoted\n> SECRET-HISTORY");
	assert.equal((await finish(preview)).status, 204);
	assert.deepEqual(await (await job.read()).json(), {
		state: "answered",
		...preview,
	});
});
test("an uncovered, unsplit or oversized exact source asks for context without a Mac claim", async () => {
	const c = randomUUID();
	await mail(c, 0, "Previous question");
	for (const source of [
		await mail(c, 1, "When can you meet?", reader, [sender]),
		await mail(null, 1, "When can you meet?", reader, undefined, owner, false),
		await mail(null, 2, "When can you meet?" + "😀".repeat(24000)),
	]) {
		const job = await enqueue(source);
		assert.equal((await job.claim()).status, 204);
		assert.deepEqual(await (await job.read()).json(), {
			state: "clarify",
			need: "context",
		});
	}
});
test("thread drops oldest whole turns at ten preceding messages and 24000 code points", async () => {
	const c = randomUUID();
	for (let i = 0; i < 12; i++) await mail(c, i, String(i));
	const job = await enqueue(
		await mail(c, 12, "When can you meet?" + "😀".repeat(23972)),
	);
	const { writing, finish } = await job.work();
	assert.deepEqual(
		writing.facts.thread.slice(0, -1).map((t) => t.text),
		["4", "5", "6", "7", "8", "9", "10", "11"],
	);
	assert.ok(writing.facts.incomplete);
	await finish({ need: "amount" });
	assert.deepEqual(await (await job.read()).json(), {
		state: "clarify",
		need: "amount",
	});
});
for (const change of [
	"cc",
	"newer",
	"withdraw",
	"profile",
	"mailbox",
	"template",
]) {
	test("a pending rewrite discards changed evidence: " + change, async () => {
		const c = randomUUID();
		const source = await mail(c, 2, "When can you meet?");
		await db.query(
			"insert into doc_voice_house(kind,audience,purpose,sample) values ('example','other','reply','House'),('profile',null,null,'Plain')",
		);
		const job = await enqueue(source, "Ask about cash deal cya.");
		const { writing, finish } = await job.work();
		assert.deepEqual(writing.style, { examples: ["House"], profile: "Plain" });
		if (change === "newer") await mail(c, 3, "New request");
		else if (change === "template")
			await db.query(`begin;set local engine.job='old_system';
		insert into email_template_variant(template_key,source_file) values ('closing_documents','Test.emltpl');
		insert into knowledge_concept_synonym(concept,alias) values ('cash_deal_cya','cash deal cya') on conflict do nothing;
		insert into knowledge_concept_link(concept,email_template_key,enforcement) values ('cash_deal_cya','closing_documents','mandatory_template');commit`);
		else if (change === "cc" || change === "mailbox")
			await db.query(
				`begin;set local engine.job='old_system';delete from ${change === "cc" ? "email_recipient" : "email_mailbox"} where activity_id='${source}';commit`,
			);
		else
			await db.query("delete from doc_voice_house where kind=$1", [
				change === "withdraw" ? "example" : "profile",
			]);
		const expected = change === "mailbox" ? 404 : 409;
		assert.equal((await finish(preview)).status, expected);
		assert.equal((await job.read()).status, expected);
		assert.equal((await post(route, job.body)).status, expected);
		assert.deepEqual(
			(await db.query("select state,result from doc_draft_rewrite")).rows,
			[{ state: "failed", result: null }],
		);
	});
}
test("curator examples exclude the conversation and other authors and deduplicate before limits", async () => {
	const c = randomUUID();
	await db.query("insert into doc_voice_curator(user_id) values ($1)", [owner]);
	for (const [i, sample] of [
		"SECRET-TARGET",
		"SECRET-OTHER",
		"Hello",
		" hello ",
		"Two",
		"Three",
		"Four",
		"Five",
		"Six",
	].entries()) {
		const activity = await mail(
			i === 0 ? c : randomUUID(),
			i,
			"Words",
			i === 1 ? reader : sender,
			[reader, docPartnerCc],
		);
		await db.query(
			"insert into doc_voice_private(owner_user_id,activity_id,audience,purpose,sample) values ($1,$2,'other','reply',$3)",
			[owner, activity, sample],
		);
	}
	const job = await enqueue(await mail(c, 12, "When can you meet?"));
	const { writing } = await job.work();
	assert.equal(writing.style.examples.length, 5);
	assert.equal(
		new Set(writing.style.examples.map((x) => x.trim().toLowerCase())).size,
		5,
	);
	assert.doesNotMatch(JSON.stringify(writing.style), /SECRET/);
});
test("withdrawal before claim prevents pickup and replay", async () => {
	await db.query(
		"insert into doc_voice_house(kind,sample) values('profile','Private voice')",
	);
	const job = await enqueue(await mail(null, 1, "When can you meet?"));
	await db.query("delete from doc_voice_house");
	assert.equal((await job.claim()).status, 204);
	assert.equal((await job.read()).status, 409);
	assert.equal((await post(route, job.body)).status, 409);
});
for (const [opening, signoff, changed] of [
	[
		"Thank you.\n\nCan we visit?\n",
		"Best,\nSample Sender",
		"Regards,\nSample Sender",
	],
	["Thank you.\nCan we visit tomorrow", "Example One", "Sample Sender"],
	[
		"Can we visit?",
		"Best,\nExample One\nExample Realty, Inc.",
		"Best,\nExample One\nOther Realty, Inc.",
	],
	[
		"Can we visit?",
		"Warm regards,\n\nA. B. Example, D.D.S.\nDirector of Sales.\nExample Co., P.C.\n555-0100",
		"Regards,\nSample Sender",
	],
] as const) {
	test(`a rewrite can change the opening but must keep ${JSON.stringify(signoff)}`, async () => {
		for (const closing of [signoff, changed]) {
			const job = await enqueue(
				await mail(null, 1, "When can you meet?"),
				"Shorter",
				{ ...preview, body: `${opening}\n${signoff}` },
			);
			const { writing, finish } = await job.work();
			assert.equal(writing.facts.signoff, signoff);
			const result = { ...preview, body: `Visit tomorrow?\n\n${closing}` };
			await finish(result);
			assert.deepEqual(
				await (await job.read()).json(),
				closing === signoff
					? { state: "answered", ...result }
					: { state: "failed" },
			);
		}
	});
}
for (const sentence of ["Can we visit?", "We can visit tomorrow."]) {
	test(`a mid-body thank-you before “${sentence}” is not a closing`, async () => {
		const job = await enqueue(
			await mail(null, 1, "When can you meet?"),
			"Warmer",
			{ ...preview, body: `I got the plan.\nThank you.\n${sentence}` },
		);
		assert.equal((await job.work()).writing.facts.signoff, null);
	});
}
test("Engine rejects changed closings, missing wording, address fields and malformed questions", async () => {
	for (const result of [
		{ ...preview, body: "side gate\nPat" },
		preview,
		{ ...preview, cc: [] },
		{ need: "amount", message: "no" },
		{ need: "unknown" },
	]) {
		const job = await enqueue(
			await mail(null, 1, "When can you meet?"),
			"Keep “side gate”.",
		);
		await (await job.work()).finish(result);
		assert.deepEqual(await (await job.read()).json(), { state: "failed" });
	}
});

test("only requested deal facts reach the writer and a changed filing invalidates the preview", async () => {
	const id = await mail(null, 1, "When can you meet?");
	const { ref } = await sharedDeal("SECRET-TILE");
	await db.query(`begin; set local engine.job='old_system';
	insert into activity_about(activity_id,deal_id) values ('${id}','${ref.id}');
	insert into phase values ('due_diligence','Due diligence') on conflict do nothing;insert into deal_phase_change(deal_id,happened_at,phase) values ('${ref.id}','2026-01-01','due_diligence');
	set local engine.job='';set local engine.user_id='${owner}';
	insert into critical_date(deal_id,kind,due_on,source,note) values ('${ref.id}','lease_end','2030-12-01','SECRET-SOURCE','SECRET-STRATEGY');
	update critical_date set status='open' where deal_id='${ref.id}';commit`);
	const job = await enqueue(id, "Mention the current stage and lease end.");
	const { writing, finish } = await job.work();
	assert.deepEqual(writing.facts.allowed, [
		"due_diligence",
		"lease end 2030-12-01",
	]);
	assert.doesNotMatch(JSON.stringify(writing), /SECRET/);
	await finish(preview);
	assert.equal((await job.read()).status, 200);
	await db.query(
		`begin;set local engine.job='old_system';delete from activity_about where activity_id='${id}' and deal_id='${ref.id}';commit`,
	);
	assert.equal((await job.read()).status, 409);
});
test("non-curators use three house then two distinct personal samples and withdrawal invalidates answered copy", async () => {
	for (const sample of ["A", "B", "C", "D"]) {
		await db.query(
			"insert into doc_voice_house(kind,audience,purpose,sample) values ('example','other',$1,$2)",
			[sample === "D" ? "first" : "reply", sample],
		);
	}
	for (const sample of [" a ", "Personal", "Another"]) {
		const activity = await mail(null, 1, "Words", sender, [
			reader,
			docPartnerCc,
		]);
		await db.query(
			"insert into doc_voice_private(owner_user_id,activity_id,audience,purpose,sample) values ($1,$2,'other','reply',$3)",
			[owner, activity, sample],
		);
	}
	const job = await enqueue(await mail(null, 1, "When can you meet?"));
	const { writing, finish } = await job.work();
	assert.deepEqual(writing.style.examples.slice(0, 3).sort(), ["A", "B", "C"]);
	assert.deepEqual(writing.style.examples.slice(3).sort(), [
		"Another",
		"Personal",
	]);
	await finish(preview);
	assert.equal((await job.read()).status, 200);
	await db.query("delete from doc_voice_private where sample='Personal'");
	assert.equal((await job.read()).status, 409);
	assert.equal((await post(route, job.body)).status, 409);
});
test("workbench groups covered mail before choosing a canonical source, ordinary chat still uses all copies", async () => {
	const conversation = randomUUID();
	await mail(conversation, 1, "PRIVATE", sender, [docPartnerCc]);
	await mail(conversation, 2, "PRIVATE-OTHER", sender, [
		"other@example.test",
		docPartnerCc,
	]);
	await mail(conversation, 3, "PRIVATE-MISSING", reader, [sender]);
	const pair = [
		await mail(conversation, 4, "Latest ask"),
		await mail(conversation, 4, "Latest ask"),
	].sort();
	const [low, high] = pair;
	assert.ok(low && high);
	await db.query(
		`begin;set local engine.job='old_system';delete from email_recipient where activity_id='${low}' and kind='cc';update email set imported=true,message_id=null where activity_id='${low}';commit`,
	);
	await fixtureReplyReview(high);
	await nextTransaction(connectionString, "save", async (tx) => {
		await setNextReadViewer(tx, owner);
		assert.equal(await readCanonicalDocMail(tx, owner, high), undefined);
	});
	const response = await post("/email-compositions", {
		target: { kind: "email", id: high, workflow: "email_reply" },
		instruction: "Ask about Thursday.",
		idempotency_key: randomUUID(),
	});
	assert.equal(response.status, 202, await response.clone().text());
	const { turn, conversation_id } = await response.json<Reserved>();
	const token = await issue(owner);
	const { claim_id, writing } = await (
		await claimWriting(token)
	).json<ComposeClaim>();
	assert.deepEqual(
		writing.facts.thread.map((row) => row.text),
		["Latest ask"],
	);
	assert.doesNotMatch(JSON.stringify(writing), /PRIVATE|SECRET/);
	await complete(token, { claim_id, kind: "started" });
	const result = await complete(token, {
		claim_id,
		provider: "claude",
		kind: "answered",
		answer: preview,
	});
	assert.equal(result.status, 204, await result.text());
	const detail = await (await post("/conversations/" + conversation_id)).json<{
		turns: { answer: { proposal: typeof preview } }[];
	}>();
	const proposal = detail.turns[0]?.answer.proposal;
	assert.equal(proposal?.body, preview.body);
	assert.equal(proposal.subject, preview.subject);
	const polish = await post("/email-rewrites", {
		...preview,
		idempotency_key: randomUUID(),
		instruction: "Shorter",
		target: { kind: "proposal", turn_id: turn.id },
	});
	assert.equal(polish.status, 202, await polish.text());
	const revised = await (await claimWriting(token)).json<WritingClaim>();
	assert.deepEqual(revised.writing.facts.thread, writing.facts.thread);
	assert.doesNotMatch(JSON.stringify(revised), /PRIVATE|SECRET/);
});

test("writer packet includes top knowledge items without clarifying on >10, stale, or tied playbooks, while clarifying on scope review and mandatory rules", async () => {
	await db.query(
		`begin; set local engine.job = 'old_system';
		insert into knowledge_topic (slug, label) values ('email_reply', 'Email reply') on conflict (slug) do nothing;
		insert into phase (slug, label) values ('negotiation', 'Negotiation'), ('closing', 'Closing') on conflict (slug) do nothing;
		commit;`,
	);
	const dealId = (await sharedDeal()).ref.id;

	const addKnowledge = async (
		kind: "playbook" | "company_rule" | "procedure",
		title: string,
		notes: string,
		opts: {
			checkedDaysAgo?: number;
			dealScope?: string;
			phaseScope?: string;
			gateOn?: string[];
		} = {},
	) => {
		const id = randomUUID();
		await db.query("begin");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
				id,
				kind,
			]);
			await db.query(
				"insert into knowledge_revision (item_id, title, notes, gate_on) values ($1, $2, $3, $4)",
				[id, title, notes, opts.gateOn ?? []],
			);
			await db.query(
				"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'email_reply')",
				[id],
			);
			await db.query(
				"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example handbook')",
				[id],
			);
			if (opts.dealScope || opts.phaseScope) {
				await db.query(
					"insert into knowledge_scope (item_id, version, deal_id, phase) values ($1, 1, $2, $3)",
					[id, opts.dealScope ?? null, opts.phaseScope ?? null],
				);
			}
			await db.query(
				"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
				[id],
			);
			await db.query(
				`select decide_knowledge_revision($1, 1, 'proposed', 'approved',
					knowledge_business_day() - $2::int, knowledge_business_day() - $2::int)`,
				[id, opts.checkedDaysAgo ?? 0],
			);
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
		return id;
	};

	const created: string[] = [];
	const track = async (...args: Parameters<typeof addKnowledge>) => {
		const id = await addKnowledge(...args);
		created.push(id);
		return id;
	};
	const retireCreated = async () => {
		for (const id of created.splice(0)) {
			await db.query("begin");
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			await db.query(
				"insert into knowledge_revision (item_id, title, notes) values ($1, 'Retired', 'Retired.')",
				[id],
			);
			await db.query(
				"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 2, 'email_reply')",
				[id],
			);
			await db.query(
				"insert into knowledge_source (item_id, version, locator) values ($1, 2, 'Example handbook')",
				[id],
			);
			await db.query(
				"insert into knowledge_scope (item_id, version, deal_id) select item_id, 2, deal_id from knowledge_scope where item_id = $1 and version = 1",
				[id],
			);
			await db.query(
				"select decide_knowledge_revision($1, 2, 'draft', 'proposed')",
				[id],
			);
			await db.query(
				"select decide_knowledge_revision($1, 2, 'proposed', 'retired', knowledge_business_day(), knowledge_business_day())",
				[id],
			);
			await db.query("commit");
		}
	};

	const house = [
		[
			"d0c00001-0000-4000-8000-000000000017",
			"Plain prose",
			"Name the next step.",
		],
		[
			"d0c00001-0000-4000-8000-000000000018",
			"Short paragraphs",
			"Keep each paragraph short.",
		],
		[
			"d0c00001-0000-4000-8000-000000000019",
			"Unrelated guidance",
			"Mention the retired brand.",
		],
	];
	await db.query(
		"with stamp as (select set_config('engine.job', 'old_system', true)) insert into knowledge_topic (slug, label) select 'doc_behavior', 'Doc behavior' from stamp on conflict do nothing",
	);
	for (const [id, title, notes] of house) {
		await db.query("begin");
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		await db.query(
			"insert into knowledge_item (id, kind) values ($1, 'procedure')",
			[id],
		);
		await db.query(
			"insert into knowledge_revision (item_id, title, notes) values ($1, $2, $3)",
			[id, title, notes],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'doc_behavior')",
			[id],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example handbook')",
			[id],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
			[id],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
			[id],
		);
		await db.query("commit");
	}
	const includesHouseProse = (
		packet: WritingClaim["writing"] | ComposeClaim["writing"],
	) => {
		const style = packet.style.profile ?? "";
		assert.match(style, /Name the next step/);
		assert.match(style, /Keep each paragraph short/);
		assert.doesNotMatch(style, /retired brand/);
	};
	try {
		await track("playbook", "Older reply playbook", "Older playbook note.");
		await track(
			"playbook",
			"Newer reply playbook",
			"Lead with concrete next steps.",
		);
		await track("procedure", "Stale reply rule", "Should be dropped.", {
			checkedDaysAgo: 400,
		});
		const longNotes = "Keep lease terms exact. " + "x".repeat(1200);
		await track("company_rule", "Deal reply rule", longNotes, {
			dealScope: dealId,
		});
		for (let i = 1; i <= 10; i++) {
			await track(
				"procedure",
				`Global reply rule ${i}`,
				`Global guidance note ${i}.`,
			);
		}

		const source = await mail(randomUUID(), 1, "When can we tour?");
		await db.query(
			"with stamp as (select set_config('engine.job','old_system',true)) insert into activity_about(activity_id,deal_id) select $1,$2 from stamp",
			[source, dealId],
		);
		const job = await enqueue(source, "Shorter");
		const { writing, finish } = await job.work();
		assert.ok(
			writingClaim.safeParse({
				kind: "draft_rewrite",
				claim_id: randomUUID(),
				claim_until: "2026-01-02T00:00:00.000Z",
				run_with: { provider: "claude", model: null, effort: null },
				writing,
			}).success,
		);
		includesHouseProse(writing);
		assert.equal(writing.guidance?.length, 5);
		assert.equal(writing.guidance?.[0]?.title, "Deal reply rule");
		assert.ok((writing.guidance?.[0]?.notes.length ?? 0) <= 1000);
		assert.equal(writing.guidance?.[1]?.title, "Newer reply playbook");
		assert.equal(
			writing.guidance?.[1]?.notes,
			"Lead with concrete next steps.",
		);
		assert.ok(
			!writing.guidance?.some(
				(g) =>
					g.title === "Stale reply rule" || g.title === "Older reply playbook",
			),
		);
		assert.equal((await finish(preview)).status, 204);

		const composeSource = await mail(randomUUID(), 2, "Can we meet Thursday?");
		await db.query(
			"with stamp as (select set_config('engine.job','old_system',true)) insert into activity_about(activity_id,deal_id) select $1,$2 from stamp",
			[composeSource, dealId],
		);
		await fixtureReplyReview(composeSource);
		const composeResp = await post("/email-compositions", {
			target: { kind: "email", id: composeSource, workflow: "email_reply" },
			instruction: "Ask about Thursday.",
			idempotency_key: randomUUID(),
		});
		assert.equal(composeResp.status, 202, await composeResp.clone().text());
		const token = await issue(owner);
		const claimed = await claimWriting(token);
		assert.equal(claimed.status, 200, await claimed.clone().text());
		const claim = await claimed.json<ComposeClaim>();
		assert.ok(composeClaim.safeParse(claim).success);
		includesHouseProse(claim.writing);
		assert.equal(claim.writing.guidance?.length, 5);
		assert.equal(claim.writing.guidance?.[0]?.title, "Deal reply rule");
		assert.equal(claim.writing.guidance?.[1]?.title, "Newer reply playbook");
		await complete(token, { claim_id: claim.claim_id, kind: "started" });
		assert.equal(
			(
				await complete(token, {
					claim_id: claim.claim_id,
					provider: "claude",
					kind: "answered",
					answer: {
						subject: "Thursday",
						body: "Thursday works?\n\nExample One",
					},
				})
			).status,
			204,
		);

		const inputs: string[] = [];
		const outcome = await writeEmail(claim.writing, async (task) => {
			inputs.push(task.input);
			if (inputs.length === 1) return { ask: [1], keep: [] };
			return { subject: "Thursday", body: "Thursday works?\n\nExample One" };
		});
		assert.equal(outcome.kind, "answered");
		assert.match(inputs[1] ?? "", /Deal reply rule/);
		assert.match(inputs[1] ?? "", /Lead with concrete next steps\./);
		assert.match(
			inputs[1] ?? "",
			/Name the next step.*Keep each paragraph short/,
		);
		assert.doesNotMatch(inputs[1] ?? "", /retired brand/);

		await db.query(
			"with stamp as (select set_config('engine.job','old_system',true)) insert into deal_phase_change(deal_id,phase,happened_at) select $1,'negotiation',now() - interval '2 minutes' from stamp",
			[dealId],
		);
		await track("company_rule", "Phase mismatch rule", "Review scope.", {
			dealScope: dealId,
			phaseScope: "negotiation",
		});
		await db.query(
			"with stamp as (select set_config('engine.job','old_system',true)) insert into deal_phase_change(deal_id,phase,happened_at) select $1,'closing',now() - interval '1 minute' from stamp",
			[dealId],
		);
		const reviewJob = await enqueue(source, "Warmer");
		assert.equal((await reviewJob.claim()).status, 204);
		assert.deepEqual(await (await reviewJob.read()).json(), {
			state: "clarify",
			need: "context",
		});

		await retireCreated();
		await track("company_rule", "Mandatory reply gate", "Must verify.", {
			dealScope: dealId,
			gateOn: ["email_draft"],
		});
		const gatedSource = await mail(randomUUID(), 3, "Ready to proceed?");
		await db.query(
			"with stamp as (select set_config('engine.job','old_system',true)) insert into activity_about(activity_id,deal_id) select $1,$2 from stamp",
			[gatedSource, dealId],
		);
		await fixtureReplyReview(gatedSource);
		const gatedResp = await post("/email-compositions", {
			target: { kind: "email", id: gatedSource, workflow: "email_reply" },
			instruction: "Ask about Friday.",
			idempotency_key: randomUUID(),
		});
		assert.equal(gatedResp.status, 202, await gatedResp.clone().text());
		const gated = await gatedResp.json<Reserved>();
		assert.equal(gated.turn.state, "answered");
		assert.partialDeepStrictEqual(gated.turn.answer, {
			kind: "clarification",
		});
		assert.equal((await claimWriting(await issue(owner))).status, 204);

		await retireCreated();
		const otherDeal = (await sharedDeal()).ref.id;
		const multiDealSource = await mail(randomUUID(), 4, "Checking in?");
		await db.query(
			`with stamp as (select set_config('engine.job','old_system',true))
			insert into activity_about(activity_id,deal_id)
			select $1::uuid,$2::uuid from stamp union all select $1::uuid,$3::uuid from stamp`,
			[multiDealSource, dealId, otherDeal],
		);
		await fixtureReplyReview(multiDealSource);
		const ambiguousResp = await post("/email-compositions", {
			target: { kind: "email", id: multiDealSource, workflow: "email_reply" },
			instruction: "Ask about Friday.",
			idempotency_key: randomUUID(),
		});
		assert.equal(ambiguousResp.status, 202, await ambiguousResp.clone().text());
		const ambiguous = await ambiguousResp.json<Reserved>();
		assert.equal(ambiguous.turn.state, "answered");
		assert.partialDeepStrictEqual(ambiguous.turn.answer, {
			kind: "clarification",
		});
		assert.equal((await claimWriting(await issue(owner))).status, 204);
	} finally {
		await retireCreated();
	}
});
