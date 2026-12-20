import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { URL } from "node:url";
import { type CompiledQuery, PostgresDriver, sql } from "kysely";
import { sweepDealAttentionAlerts } from "./deals/attention-alerts.ts";
import {
	documentTemplateArtifact,
	templateMime,
} from "./doc-file-templates.ts";
import {
	knowledgeDraftProposal,
	saveKnowledgeDraftConfirmation,
} from "./doc-knowledge-draft.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { finishDocJudgment, finishDocTurn } from "./doc-queue.ts";
import { openXmlPackage, openXmlPart } from "./doc-workbook.ts";
import { nextTransaction } from "./next-connection.ts";
import { readSchema } from "./test-copy.ts";
import {
	askDoc,
	backupEnv,
	chatTurn,
	claim,
	client,
	complete,
	connectionString,
	continuityClaim,
	db,
	docClientRequest,
	exampleClient,
	exampleLead,
	expire,
	issue,
	mailQuote,
	modelReply,
	other,
	owner,
	poll,
	question,
	queueMailJudgment,
	refusal,
	reply,
	replyEmail,
	sharedDeal,
	tick,
	waitForBlockedTransaction,
} from "./test-doc.ts";
import {
	bucketMemory,
	documentXml,
	paragraph,
	recordTemplate,
	run,
	word,
	wordPart,
	workbook,
} from "./test-doc-file-templates.ts";
import { quietDeal, quietEmail } from "./test-follow-up.ts";

function dealToolCalls(ref: { id: string }, query: string) {
	return [
		{
			type: "tool_use",
			id: "synthetic-find",
			name: "find",
			input: { kind: "deal", query },
		},
		{
			type: "tool_use",
			id: "synthetic-read",
			name: "read",
			input: { source: `deal:${ref.id}` },
		},
	];
}

function backupRequest(init?: RequestInit) {
	assert.equal(typeof init?.body, "string");
	if (typeof init?.body !== "string")
		throw new Error("Expected JSON model input");
	return JSON.parse(init.body);
}

const creditsExhausted = () =>
	Response.json(
		{
			error: {
				type: "invalid_request_error",
				message: "Your credit balance is too low to access the Anthropic API.",
			},
		},
		{ status: 400 },
	);

const summaryAnswer = {
	summary: "The sender wants to meet.",
	action_title: "Suggest a meeting time",
	quote: mailQuote,
};

test("backup saves the validated summary with its mail capture stamp", async (t) => {
	const rejected = await queueMailJudgment();
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	fetch.mock.mockImplementationOnce(async () =>
		reply({ ...summaryAnswer, quote: "A quote absent from the email." }),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(
		(
			await db.query(
				`select j.state, s.text from doc_judgment_job j
			left join email_summary s on s.activity_id = j.activity_id where j.id = $1`,
				[rejected.id],
			)
		).rows,
		[{ state: "failed", text: null }],
	);
	const { id, activity } = await queueMailJudgment();
	await tick();
	assert.deepEqual(
		(
			await db.query(
				`select text, provenance->>'quote' as quote, provenance->>'job' as job,
			provenance->>'job_id' as job_id from email_summary where activity_id = $1`,
				[activity],
			)
		).rows,
		[
			{
				text: summaryAnswer.summary,
				quote: mailQuote,
				job: "mail_capture",
				job_id: id,
			},
		],
	);
});

test("backup proposes a grounded filing on the claimed deal for partner review", async (t) => {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal (id, name, owner_user_id) select $1, 'Example backup deal', $2 from stamp`,
		[id, owner],
	);
	const job = await queueMailJudgment(owner, id);
	const destination = { kind: "deal", id };
	const text = "The sender asked to meet.";
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply({ facts: [{ destination, text, quote: mailQuote }] }),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(
		(
			await db.query(
				`select kind, status, deal_id, evidence, proposed_by_job
		from proposal where activity_id = $1`,
				[job.activity],
			)
		).rows,
		[
			{
				kind: "file_to_deal",
				status: "pending",
				deal_id: id,
				evidence: mailQuote,
				proposed_by_job: "mail_capture",
			},
		],
	);
	assert.deepEqual(
		(
			await db.query(
				`select
		exists (select from activity_about where activity_id = $1 and deal_id is not null) as linked,
		exists (select from save_receipt where verb = 'file-email-facts'
			and answer->>'source_activity_id' = $1::uuid::text) as filed`,
				[job.activity],
			)
		).rows,
		[{ linked: false, filed: false }],
	);
});

test("backup answers chat before a mail job even when the mail owner sorts first", async (t) => {
	const [mailOwner, chatUser] =
		owner < other ? [owner, "dell"] : [other, "joe"];
	await queueMailJudgment(mailOwner);
	const { conversation_id } = await askDoc(chatUser);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	fetch.mock.mockImplementationOnce(async () => reply());
	await tick();
	assert.equal(
		(await chatTurn(conversation_id, chatUser))?.answered_by,
		"backup",
	);
	assert.equal(fetch.mock.callCount(), 2);
});

test("backup requeues depleted mail work and leaves the next job for another tick", async (t) => {
	const first = await queueMailJudgment(owner);
	const second = await queueMailJudgment(other);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	fetch.mock.mockImplementationOnce(async () => creditsExhausted());
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	const states = async () =>
		(
			await db.query<{ state: string }>(
				"select state from doc_judgment_job where id = any($1::uuid[])",
				[[first.id, second.id]],
			)
		).rows.map(({ state }) => state);
	assert.deepEqual(await states(), ["queued", "queued"]);
	await tick();
	assert.equal(fetch.mock.callCount(), 3);
	assert.deepEqual(await states(), ["answered", "answered"]);
});

test("backup gives a ready Mac first chance and skips its active judgment claim", async (t) => {
	const job = await queueMailJudgment();
	const credential = await issue(owner);
	assert.equal((await poll(credential)).status, 204);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	await db.query(
		"update doc_judgment_job set created_at = now() - interval '2 minutes' where id = $1",
		[job.id],
	);
	const claimed = await poll(credential, "ready", "judgment");
	assert.equal(claimed.status, 200);
	const { activity_id, claim_id } = await claimed.json<{
		activity_id: string;
		claim_id: string;
	}>();
	assert.equal(activity_id, job.activity);
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(
		(
			await complete(credential, {
				claim_id,
				kind: "judgment",
				outcome: { kind: "answered", result: summaryAnswer },
			})
		).status,
		204,
	);
	const next = await queueMailJudgment();
	await db.query(
		"update doc_judgment_job set created_at = now() - interval '2 minutes' where id = $1",
		[next.id],
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
});

test("a Mac's judgment answer lands on its own claim and leaves the partner's other claimed job working", async () => {
	const answered = await queueMailJudgment();
	const other = await queueMailJudgment();
	const credential = await issue(owner);
	await db.query(
		"update doc_judgment_job set created_at = now() - interval '2 minutes' where id = $1",
		[answered.id],
	);
	const claimed = await poll(credential, "ready", "judgment");
	assert.equal(claimed.status, 200);
	const { claim_id } = await claimed.json<{ claim_id: string }>();
	await db.query(
		`update doc_judgment_job j set state = 'working', claim_id = gen_random_uuid(),
			claim_until = now() + interval '1 minute',
			claim_source_hash = sha256(convert_to(jsonb_build_array(e.subject, e.body)::text, 'UTF8'))
		from email e where e.activity_id = j.activity_id and j.id = $1`,
		[other.id],
	);
	const done = await complete(credential, {
		claim_id,
		kind: "judgment",
		outcome: { kind: "answered", result: summaryAnswer },
	});
	assert.equal(done.status, 204);
	const { rows } = await db.query(
		"select id, state from doc_judgment_job where id in ($1, $2) order by id = $1 desc",
		[answered.id, other.id],
	);
	assert.deepEqual(rows, [
		{ id: answered.id, state: "answered" },
		{ id: other.id, state: "working" },
	]);
});

test("backup skips a filing job that the Mac is committing as failed", async (t) => {
	const deal = await sharedDeal();
	const job = await queueMailJudgment(owner, deal.ref.id);
	const credential = await issue(owner);
	const claimed = await poll(credential, "ready", "judgment");
	assert.equal(claimed.status, 200);
	const { claim_id } = await claimed.json<{ claim_id: string }>();
	await db.query(
		`update doc_judgment_job set created_at = now() - interval '3 minutes',
			claim_until = '-infinity' where id = $1`,
		[job.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply({ facts: [] }),
	);

	const completeOnMac = () =>
		docLinkOwnerTransaction(connectionString, owner, async (tx) => {
			// Keep the lease valid only inside the Mac's transaction to model expiry without a timer.
			await tx
				.updateTable("doc_judgment_job")
				.set({ claim_until: "infinity" })
				.where("id", "=", job.id)
				.execute();
			assert.equal(
				await finishDocJudgment(tx, owner, claim_id, { kind: "failed" }),
				204,
			);
		});
	let macCompleted = false;
	const acquireConnection = PostgresDriver.prototype.acquireConnection;
	t.mock.method(
		PostgresDriver.prototype,
		"acquireConnection",
		async function (this: PostgresDriver) {
			const connection = await acquireConnection.call(this);
			const executeQuery = connection.executeQuery.bind(connection);
			t.mock.method(
				connection,
				"executeQuery",
				async <Row>(query: CompiledQuery) => {
					if (
						query.sql.endsWith(" for no key update") &&
						query.parameters.includes(job.id)
					) {
						// Commit after candidate selection so backup must recheck the stale claim.
						await completeOnMac();
						macCompleted = true;
					}
					return executeQuery<Row>(query);
				},
			);
			return connection;
		},
	);
	await tick();
	assert.ok(
		macCompleted,
		"Backup selected the expired claim before Mac completion",
	);
	const { rows } = await db.query<{ state: string }>(
		"select state from doc_judgment_job where id = $1",
		[job.id],
	);
	assert.deepEqual(
		{ state: rows[0]?.state, calls: fetch.mock.callCount() },
		{ state: "failed", calls: 0 },
	);
});

test("backup skips a chat turn that the Mac is committing as failed", async (t) => {
	const { conversation_id, turn } = await askDoc();
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	await db.query(
		`update doc_turn set created_at = now() - interval '3 minutes',
			claim_until = '-infinity' where id = $1`,
		[turn.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	const failed = Promise.withResolvers<number>();
	const commit = Promise.withResolvers<void>();
	const completion = docLinkOwnerTransaction(
		connectionString,
		owner,
		async (tx) => {
			await tx
				.updateTable("doc_turn")
				.set({ claim_until: "infinity" })
				.where("id", "=", turn.id)
				.execute();
			assert.equal(
				await finishDocTurn(tx, owner, { claim_id, kind: "failed" }),
				204,
			);
			const {
				rows: [backend],
			} = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(
				tx,
			);
			assert.ok(backend);
			failed.resolve(backend.pid);
			await commit.promise;
		},
	);
	void completion.catch(failed.reject);
	let dispatch: Promise<void> | undefined;
	try {
		const macPid = await failed.promise;
		dispatch = tick();
		void dispatch.catch(() => {});
		await waitForBlockedTransaction(db, macPid, "advisory");
	} finally {
		commit.resolve();
		await Promise.all([completion, dispatch]);
	}
	assert.deepEqual(
		{
			state: (await chatTurn(conversation_id))?.state,
			calls: fetch.mock.callCount(),
		},
		{ state: "failed", calls: 0 },
	);
});

for (const queue of ["chat", "mail"] as const) {
	test(`backup leaves ${queue} work for the Mac if it comes online after the row is locked`, async (t) => {
		const table = queue === "chat" ? "doc_turn" : "doc_judgment_job";
		const credential = await issue(owner);
		assert.equal((await poll(credential)).status, 204);
		const { id } =
			queue === "chat" ? (await askDoc()).turn : await queueMailJudgment();
		let claim_id: string | null = null;
		if (queue === "mail") {
			const response = await poll(credential, "ready", "judgment");
			assert.equal(response.status, 200);
			({ claim_id } = await response.json<{ claim_id: string }>());
			await db.query(
				"update doc_judgment_job set claim_until = '-infinity' where id = $1",
				[id],
			);
		}
		await db.query(
			"update doc_link set last_seen_at = now() - interval '1 minute' where owner_user_id = $1",
			[owner],
		);
		const fetch = t.mock.method(globalThis, "fetch", async () =>
			reply(queue === "chat" ? refusal : summaryAnswer),
		);

		let heartbeatStatus: number | undefined;
		const acquireConnection = PostgresDriver.prototype.acquireConnection;
		t.mock.method(
			PostgresDriver.prototype,
			"acquireConnection",
			async function (
				this: PostgresDriver,
				...args: Parameters<typeof acquireConnection>
			) {
				const connection = await acquireConnection.apply(this, args);
				const executeQuery = connection.executeQuery.bind(connection);
				t.mock.method(
					connection,
					"executeQuery",
					async <Row>(query: CompiledQuery) => {
						const result = await executeQuery<Row>(query);
						if (
							query.sql.endsWith(" for no key update") &&
							query.parameters.includes(id)
						) {
							// Commit the heartbeat before backup can recheck eligibility.
							heartbeatStatus = (await poll(credential, null)).status;
						}
						return result;
					},
				);
				return connection;
			},
		);

		await tick();
		assert.equal(heartbeatStatus, 204);
		const { rows: presence } = await db.query<{
			readiness: string;
			online: boolean;
		}>(
			`select readiness, last_seen_at >= statement_timestamp() - interval '30 seconds' as online
				from doc_link where owner_user_id = $1`,
			[owner],
		);
		assert.deepEqual(presence, [{ readiness: "ready", online: true }]);
		const { rows } = await db.query<{
			state: string;
			claim_id: string | null;
			claim_until: string | null;
		}>(
			`select state, claim_id, claim_until::text from ${table} where id = $1`,
			[id],
		);
		assert.deepEqual(
			{ rows, calls: fetch.mock.callCount() },
			{
				rows: [
					claim_id
						? { state: "working", claim_id, claim_until: "-infinity" }
						: { state: "queued", claim_id: null, claim_until: null },
				],
				calls: 0,
			},
		);
	});
}

test("backup answers an unready partner's turn using Doc's read tools", async (t) => {
	const { conversation_id } = await askDoc();
	const query = "Example Backup Lead";
	const lead = await exampleLead(query);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply({ kind: "answer", text: query, sources: [`lead:${lead.ref.id}`] }),
	);
	const find = {
		type: "tool_use",
		id: "find_lead",
		name: "find",
		input: { kind: "lead", query },
	};
	fetch.mock.mockImplementationOnce(async () => modelReply([find], "tool_use"));
	await tick();
	assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
});

test("fresh and continued Doc turns use current standing voice guidance only", async (t) => {
	const legacy = {
		title: "Use a gentle opening",
		notes: "Start with a soft lead.",
	};
	const current = {
		title: "State the outcome",
		notes: "Start with the outcome in one sentence.",
	};
	const asOwner = <T>(run: Parameters<typeof docLinkOwnerTransaction<T>>[2]) =>
		docLinkOwnerTransaction(connectionString, owner, run);
	const checkIn = (
		item_id: string,
		version: number,
		status: "approved" | "retired",
		age = 0,
	) =>
		asOwner(async (tx) => {
			await sql`select decide_knowledge_revision(${item_id}::uuid, ${version}, 'draft', 'proposed')`.execute(
				tx,
			);
			await sql`select decide_knowledge_revision(${item_id}::uuid, ${version}, 'proposed', ${status},
				knowledge_business_day(), knowledge_business_day() - ${age}::int)`.execute(
				tx,
			);
		});
	const save = async (
		revision: typeof legacy,
		scopes: { deal_id: string }[] = [],
		age = 0,
	) => {
		const draft = knowledgeDraftProposal.parse({
			kind: "knowledge_draft",
			knowledge_kind: "procedure",
			revision,
			scopes,
			topics: ["doc_behavior"],
			sources: [{ locator: "Synthetic writing guide" }],
		});
		const { item_id, version } = await asOwner((tx) =>
			saveKnowledgeDraftConfirmation(tx, draft, "save_draft", undefined),
		);
		await checkIn(item_id, version, "approved", age);
		return { item_id, version, kind: "procedure", ...revision };
	};
	const revise = async (
		item_id: string,
		revision: typeof legacy,
		status: "approved" | "retired",
	) => {
		const { version } = await asOwner(async (tx) => {
			const {
				rows: [saved],
			} = await sql<{ version: number }>`
				insert into knowledge_revision (item_id, title, notes)
				values (${item_id}::uuid, ${revision.title}, ${revision.notes}) returning version
			`.execute(tx);
			assert.ok(saved);
			await sql`insert into knowledge_source (item_id, version, locator)
				values (${item_id}::uuid, ${saved.version}, 'Synthetic writing guide')`.execute(
				tx,
			);
			await sql`insert into knowledge_revision_topic (item_id, version, topic)
				values (${item_id}::uuid, ${saved.version}, 'doc_behavior')`.execute(
				tx,
			);
			return saved;
		});
		await checkIn(item_id, version, status);
		return { item_id, version, kind: "procedure", ...revision };
	};
	const retire = (item_id: string) =>
		revise(
			item_id,
			{
				title: "Retired voice guidance",
				notes: "Withdrawn from current answers.",
			},
			"retired",
		);
	await save(
		{ title: "Stale style", notes: "Stale synthetic notes." },
		[],
		365,
	);
	await save({ title: "Scoped style", notes: "Scoped synthetic notes." }, [
		{ deal_id: (await sharedDeal("Synthetic Scope Deal")).ref.id },
	]);
	const revoked = await save({
		title: "Revoked style",
		notes: "Revoked synthetic notes.",
	});
	await retire(revoked.item_id);
	const first = await save(legacy);
	let live = first.item_id;
	t.after(async () => {
		if (live) await retire(live);
	});
	const privateSample = "Synthetic example reserved for the signed-in sender.";
	for (const partner of [owner, other]) {
		const activity = await replyEmail(null, partner);
		await docLinkOwnerTransaction(connectionString, partner, (tx) =>
			sql`insert into doc_voice_private (activity_id, audience, purpose, sample)
				values (${activity}::uuid, 'client', 'reply', ${privateSample})`.execute(
				tx,
			),
		);
	}
	const native_session_id = randomUUID();
	const credential = await issue(owner);
	const macChat = await askDoc();
	const backupChat = await askDoc("dell");
	const model = t.mock.method(globalThis, "fetch", async () => reply());
	async function queue(conversation_id: string, partner: string) {
		await client(partner)("/turns", 202, {
			conversation_id,
			question: "Give the synthetic status.",
			idempotency_key: randomUUID(),
		});
	}
	async function check(expected: object[], mode: string) {
		const work = await continuityClaim(credential);
		assert.equal(work.mode, mode);
		assert.deepEqual(work.standing_guidance ?? [], expected);
		assert.ok(!JSON.stringify(work).includes(privateSample));
		if (work.mode === "resume")
			assert.equal(work.native_session_id, native_session_id);
		assert.equal(
			(await complete(credential, { claim_id: work.claim_id, kind: "started" }))
				.status,
			204,
		);
		const settled = await complete(credential, {
			claim_id: work.claim_id,
			kind: "answered",
			provider: "claude",
			answer: refusal,
			native_session_id,
		});
		assert.equal(settled.status, 204, await settled.text());

		const index = model.mock.callCount();
		await tick();
		assert.ok(model.mock.callCount() > index);
		const input = backupRequest(model.mock.calls[index]?.arguments[1]);
		assert.ok(!JSON.stringify(input).includes(privateSample));
		assert.ok(
			JSON.stringify(input.system).includes(
				"Only the current turn's standing_guidance is active",
			),
		);
		assert.deepEqual(
			JSON.parse(input.messages[0].content).standing_guidance ?? [],
			expected,
		);
	}
	await check([first], "fresh");
	const second = await revise(first.item_id, current, "approved");
	await queue(macChat.conversation_id, "joe");
	await queue(backupChat.conversation_id, "dell");
	await check([second], "resume");
	await retire(second.item_id);
	live = "";
	await queue(macChat.conversation_id, "joe");
	await queue(backupChat.conversation_id, "dell");
	await check([], "resume");
});

for (const skill of ["client_website", "compare_lois"] as const) {
	test(`backup does not expose artifact staging for ${skill}`, async (t) => {
		const { ref } = await sharedDeal(`Example Backup Deal for ${skill}`);
		await client()(`/skill-sessions/deal/${ref.id}/${skill}`, 200, {
			idempotency_key: randomUUID(),
		});
		const { bindings } = bucketMemory();
		const fetch = t.mock.method(globalThis, "fetch", async () => reply());
		await tick({ ...backupEnv, ...bindings });
		assert.equal(fetch.mock.callCount(), 1);
		const request = backupRequest(fetch.mock.calls[0]?.arguments[1]);
		assert.deepEqual(JSON.parse(request.messages[0].content).turn.context, {
			...ref,
			skill,
		});
		assert.equal(
			request.tools.some(
				({ name }: { name: string }) => name === "stage_skill_result",
			),
			false,
		);
	});
}

for (const format of ["docx", "xlsx"] as const) {
	test(`backup stages a ${format} preview and files it only after confirmation`, async (t) => {
		const dealName = `Example ${format} template deal`;
		const { ref } = await sharedDeal(dealName);
		const key = `example_backup_${format}`;
		const { files, bindings } = bucketMemory();
		const templateObject = await recordTemplate(
			files,
			key,
			format === "docx"
				? word(
						documentXml(
							paragraph(run("[[FILL: Name = deal.name]] [[FILL: Suite]]")),
						),
					)
				: workbook(),
			format === "xlsx" ? { cells: { "deal.name": { cell: "A1" } } } : {},
			format,
		);
		const { conversation_id, turn } = await client()("/turns", 202, {
			idempotency_key: randomUUID(),
			question: `Fill the example ${format} template.`,
		});
		const draft = (values: Record<string, number>) =>
			modelReply(
				[
					{
						type: "tool_use",
						id: "draft-example-template",
						name: "draft_from_file_template",
						input: { template_key: key, deal_id: ref.id, values },
					},
				],
				"tool_use",
			);
		const source = `deal:${ref.id}`;
		const fetch = t.mock.method(
			globalThis,
			"fetch",
			async (_: unknown, init?: RequestInit) => {
				const result = backupRequest(init).messages.at(-1).content[0];
				assert.equal(result.tool_use_id, "draft-example-template");
				assert.notEqual(result.is_error, true);
				assert.partialDeepStrictEqual(JSON.parse(result.content[0].text), {
					kind: "document_template",
					deal_id: ref.id,
					format,
				});
				return reply({
					kind: "answer",
					text: "The preview is ready.",
					sources: [source],
				});
			},
		);
		fetch.mock.mockImplementationOnce(
			async (_: unknown, init?: RequestInit) => {
				const request = backupRequest(init);
				assert.ok(
					request.tools.some(
						({ name }: { name: string }) => name === "draft_from_file_template",
					),
				);
				assert.doesNotMatch(
					JSON.stringify(request.system),
					/cannot fill Word or Excel templates/,
				);
				return modelReply(dealToolCalls(ref, dealName), "tool_use");
			},
			0,
		);
		fetch.mock.mockImplementationOnce(
			async () => draft(format === "xlsx" ? { "Summary!B10": 9 } : {}),
			1,
		);
		if (format === "xlsx") {
			fetch.mock.mockImplementationOnce(
				async (_: unknown, init?: RequestInit) => {
					const result = backupRequest(init).messages.at(-1).content[0];
					assert.equal(result.is_error, true);
					assert.deepEqual(JSON.parse(result.content[0].text), {
						status: 422,
						error: "formula_cell_protected",
						sheet: "Summary",
						cell: "B10",
					});
					assert.equal(files.size, 1);
					return draft({ B4: 4 });
				},
				2,
			);
		}
		await tick({ ...backupEnv, ...bindings });
		assert.equal(fetch.mock.callCount(), format === "docx" ? 3 : 4);
		const saved = await chatTurn(conversation_id);
		assert.partialDeepStrictEqual(saved, {
			state: "answered",
			answered_by: "backup",
			confirmation: null,
		});
		assert.ok(
			saved?.answer &&
				typeof saved.answer === "object" &&
				"proposal" in saved.answer,
		);
		const artifact = documentTemplateArtifact.parse(saved.answer.proposal);
		assert.partialDeepStrictEqual(artifact, {
			deal_id: ref.id,
			deal_name: dealName,
			template_key: key,
			format,
			unfilled_slots: format === "docx" ? [{ label: "Suite" }] : [],
		});
		assert.equal(
			artifact.preview_href,
			`/api/engine/doc/turns/${turn.id}/skill-artifact/${artifact.sha256}`,
		);
		assert.deepEqual([...files.keys()].sort(), [
			templateObject,
			`doc-skills/${turn.id}/${artifact.sha256}`,
		]);
		const preview = await docClientRequest(
			undefined,
			connectionString,
			bindings,
		)(artifact.preview_href.replace("/api/engine/doc", ""));
		assert.equal(preview.status, 200);
		assert.equal(preview.headers.get("Content-Type"), templateMime[format]);
		const parts = openXmlPackage(Buffer.from(await preview.arrayBuffer()));
		const xml = (
			await openXmlPart(
				parts?.get(format === "docx" ? wordPart : "xl/worksheets/sheet.xml"),
			)
		).toString();
		assert.ok(xml.includes(dealName));
		if (format === "xlsx") {
			assert.match(xml, /<c r="B4" s="1"><v>4<\/v><\/c>/);
			assert.match(xml, /<f>SUM\(B4:B9\)<\/f>/);
		}

		const documents = async () =>
			(
				await db.query(
					"select sha256, changed_by_user_id from document where deal_id = $1",
					[ref.id],
				)
			).rows;
		assert.deepEqual(await documents(), []);
		Object.assign(globalThis, {
			FixedLengthStream: class extends TransformStream {
				constructor(_length: number) {
					super();
				}
			},
		});
		t.after(() => {
			Reflect.deleteProperty(globalThis, "FixedLengthStream");
		});
		await client(undefined, connectionString, bindings)(
			`/turns/${turn.id}/confirmation`,
			200,
			{
				idempotency_key: randomUUID(),
				edits: {
					kind: "document_template",
					deal_id: ref.id,
					sha256: artifact.sha256,
				},
			},
		);
		assert.deepEqual(await documents(), [
			{ sha256: artifact.sha256, changed_by_user_id: owner },
		]);
	});
}

test("backup answers Attention questions with the exact overdue follow-up link", async (t) => {
	const { ref } = await sharedDeal("Example Attention Deal");
	const step = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into next_step (id, deal_id, owner_party_id, what, due_on)
		select $1, $2, $3, 'Check the example plans', (now() at time zone 'America/Chicago')::date - 2
		from stamp`,
		[step, ref.id, owner],
	);
	const { conversation_id } = await client()("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "What needs my attention today?",
	});
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		async (_url: RequestInfo | URL, init?: RequestInit) => {
			const { messages } = backupRequest(init);
			const result = messages.at(-1).content[0];
			assert.notEqual(result.is_error, true);
			assert.partialDeepStrictEqual(JSON.parse(result.content[0].text), {
				items: [{ kind: "follow_up", days_late: 2, ball_user_id: owner }],
			});
			return reply({
				kind: "answer",
				text: "The plans are two days overdue.",
				sources: [`attention_item:${step}`],
			});
		},
	);
	fetch.mock.mockImplementationOnce(async () =>
		modelReply(
			[
				{
					type: "tool_use",
					id: "attention",
					name: "attention_summary",
					input: {},
				},
			],
			"tool_use",
		),
	);
	await tick();
	assert.partialDeepStrictEqual(await chatTurn(conversation_id), {
		answered_by: "backup",
		answer: {
			sources: [{ href: `/deals?deal=${ref.id}&focus=next-step&step=${step}` }],
			proposal: null,
		},
	});
});

test("backup can explain why filling templates is unavailable without file storage", async (t) => {
	const { conversation_id } = await client()("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Fill the example Word template.",
	});
	const answer = "I can't fill the template while file storage is unavailable.";
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		async (_: unknown, init?: RequestInit) => {
			const request = backupRequest(init);
			assert.ok(
				!request.tools.some(
					({ name }: { name: string }) => name === "draft_from_file_template",
				),
			);
			assert.match(
				JSON.stringify(request.system),
				/cannot fill Word or Excel templates/,
			);
			return reply({ kind: "answer", text: answer, sources: [] });
		},
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.partialDeepStrictEqual(await chatTurn(conversation_id), {
		state: "answered",
		answered_by: "backup",
		answer: { text: answer, proposal: null },
	});
});

test("backup uses the fresh projection and settles without changing either Mac cursor", async (t) => {
	const { conversation_id, turn: prior } = await askDoc();
	const name = "Synthetic Backup Continuity Deal";
	const { ref } = await sharedDeal(name);
	const projection = {
		version: 1,
		active_entities: [{ ...ref, last_position: 1 }],
		hypotheses: [],
		verified_refs: [],
		pending_decisions: [],
	};
	await db.query(
		`update doc_turn set state = 'answered', answered_by = 'codex', answer = $2,
			share_sources = '[]', continuity_sources_complete = true, working_state = $3 where id = $1`,
		[
			prior.id,
			refusal,
			{
				...projection,
				active_entities: [
					...projection.active_entities,
					{ kind: "deal", id: randomUUID(), last_position: 1 },
				],
			},
		],
	);
	const history = [
		{ question: prior.question, answer: refusal },
		{
			question: "Synthetic history question two",
			answer: { ...refusal, text: "Synthetic history answer two" },
		},
		{
			question: "Synthetic history question three",
			answer: { ...refusal, text: "Synthetic history answer three" },
		},
		{
			question: "Synthetic history question four",
			answer: { ...refusal, text: "Synthetic history answer four" },
		},
	];
	for (const [index, pair] of history.entries()) {
		if (index === 0) continue;
		await db.query(
			`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, answer, answered_by, share_sources, continuity_sources_complete)
			values ($1, $2, $3, gen_random_uuid(), 'example', $4, 'answered', $5, 'codex', '[]', true)`,
			[conversation_id, owner, index + 1, pair.question, pair.answer],
		);
	}
	const nativeIds = [randomUUID(), randomUUID()];
	await db.query(
		`insert into doc_provider_thread
			(conversation_id, owner_user_id, provider, native_session_id, last_synced_turn_id,
				link_credential_hash, prompt_boundary, observed_sources, expires_at)
		 values ($1, $2, 'claude', $3, $5, repeat('a', 64), '5', '[]', now() + interval '1 hour'),
		        ($1, $2, 'codex', $4, $5, repeat('a', 64), '5', '[]', now() + interval '1 hour')`,
		[conversation_id, owner, ...nativeIds, prior.id],
	);
	const nativeRows = () =>
		db.query(
			"select to_jsonb(p) as pointer from doc_provider_thread p where conversation_id = $1 order by provider",
			[conversation_id],
		);
	const before = await nativeRows();
	assert.equal(before.rowCount, 2);

	const ask = "Who owns the synthetic deal?";
	const { turn } = await client()("/turns", 202, {
		conversation_id,
		idempotency_key: randomUUID(),
		question: ask,
		context: ref,
	});
	await db.query(
		"update doc_turn set created_at = '2026-01-09T05:30Z' where id = $1",
		[turn.id],
	);
	const answer = { kind: "answer", text: name, sources: [`deal:${ref.id}`] };
	const calls = [
		...dealToolCalls(ref, name),
		{
			type: "tool_use",
			id: "synthetic-validate",
			name: "validate_answer",
			input: answer,
		},
	];
	const fetch = t.mock.method(globalThis, "fetch", async () => {
		const call = calls[fetch.mock.callCount()];
		return call ? modelReply([call], "tool_use") : reply(answer);
	});
	await tick();
	assert.equal(fetch.mock.callCount(), 4);
	const requests = fetch.mock.calls.map(({ arguments: [, init] }) =>
		backupRequest(init),
	);
	const [first, ...later] = requests;
	assert.equal(first.messages[0].role, "user");
	const { calendar, ...input } = JSON.parse(first.messages[0].content);
	assert.equal(calendar?.asked_on, "2026-01-08");
	assert.match(calendar?.today, /^\d{4}-\d{2}-\d{2}$/);
	assert.deepEqual(input, {
		turn: { id: turn.id, position: 5, question: ask, context: ref },
		history,
		working_state: projection,
		stale_refs: [`deal:${ref.id}`],
		preferences: [
			{
				key: "deal_comparison_format",
				label: "Deal comparison format",
				scope: "team",
				value: "side_by_side_table",
				value_label: "Side-by-side table",
			},
			{
				key: "draft_length",
				label: "Draft length",
				scope: "personal",
				value: "standard",
				value_label: "Standard",
			},
		],
	});
	assert.deepEqual(
		first.tools.map(({ name }: { name: string }) => name),
		[
			"search_knowledge",
			"read_knowledge_items",
			"draft_from_template",
			"find",
			"find_vendors",
			"read_metric",
			"read",
			"attention_summary",
			"mail_priorities",
			"search_mail",
			"read_document_text",
			"find_documents",
			"read_mail",
			"read_playbook",
			"read_guidance",
			"search_territory_radar",
			"search_lead_reservoir",
			"list_deals",
			"list_critical_dates",
			"list_calendar_meetings",
			"list_leases_ending",
			"list_lease_decisions",
			"list_weekly_opportunities",
			"read_opportunity",
			"list_unpaid_invoices",
			"propose_save",
			"validate_answer",
		],
	);
	for (const [index, payload] of later.entries()) {
		const previous = requests[index];
		const call = calls[index];
		assert.ok(call);
		assert.deepEqual(payload.messages.slice(0, -2), previous.messages);
		assert.deepEqual(payload.messages.at(-2), {
			role: "assistant",
			content: [call],
		});
		assert.partialDeepStrictEqual(payload.messages.at(-1), {
			role: "user",
			content: [{ type: "tool_result", tool_use_id: call.id }],
		});
		assert.notEqual(payload.messages.at(-1).content[0].is_error, true);
		assert.deepEqual(payload.messages[0], first.messages[0]);
		assert.deepEqual(payload.tools, first.tools);
		assert.deepEqual(payload.system, first.system);
	}
	const chat = await client()(`/conversations/${conversation_id}`, 200);
	assert.partialDeepStrictEqual(chat.turns[4], {
		id: turn.id,
		state: "answered",
		answered_by: "backup",
		answer: { text: name },
	});
	const {
		rows: [saved],
	} = await db.query(
		"select answered_by, working_state from doc_turn where id = $1",
		[turn.id],
	);
	assert.partialDeepStrictEqual(saved, {
		answered_by: "backup",
		working_state: {
			version: 1,
			active_entities: [{ ...ref, last_position: 5 }],
			hypotheses: [],
			pending_decisions: [],
		},
	});
	assert.deepEqual((await nativeRows()).rows, before.rows);
});

test("backup does not spend a correction on a conflicting pending draft", async (t) => {
	const { conversation_id, turn } = await askDoc();
	const missingDraft = {
		kind: "draft",
		key: randomUUID(),
		resolved_choices: [],
		slot_keys: [],
	};
	const fetch = t.mock.method(globalThis, "fetch", async () => {
		await db.query(
			`update doc_turn set claim_state = jsonb_set(claim_state,
				'{continuity,evidence,pending_decisions}', $2::jsonb) where id = $1`,
			[turn.id, JSON.stringify([missingDraft])],
		);
		return reply();
	});
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.partialDeepStrictEqual(await chatTurn(conversation_id), {
		state: "failed",
		answer: null,
	});
});

function publicationRows(release_key: string) {
	if (!release_key) return [];
	const concept = {
		release_key,
		label: "Example",
		definition: "Example concept",
		version: 1,
		kind: "concept",
	};
	return [
		{ ...concept, key: "deal" },
		{ ...concept, key: "activity" },
		{
			...concept,
			kind: "relationship",
			key: "deal_recent_activity",
			definition: `Activity for ${release_key}`,
			read_key: "read",
			direction: "forward",
			source_key: "deal",
			target_key: "activity",
			minimum: 0,
			maximum: null,
			selector:
				release_key === "fixture-first"
					? { limit: 5, exclude_kind: "email" }
					: { exclude_kind: "email", limit: 5 },
		},
	];
}

for (const storage of [false, true]) {
	test(`backup caches identical system bytes across releases and corrections (storage ${storage})`, async (t) => {
		const env = storage
			? { ...backupEnv, ...bucketMemory().bindings }
			: backupEnv;
		let release = "";
		const acquire = PostgresDriver.prototype.acquireConnection;
		t.mock.method(
			PostgresDriver.prototype,
			"acquireConnection",
			async function (this: PostgresDriver) {
				const connection = await acquire.call(this);
				const execute = connection.executeQuery.bind(connection);
				t.mock.method(
					connection,
					"executeQuery",
					async <Row>(query: CompiledQuery) => {
						if (
							!query.sql.includes(
								"from ontology_release p join ontology_release_revision",
							)
						)
							return execute<Row>(query);
						return { rows: publicationRows(release) };
					},
				);
				return connection;
			},
		);
		const fetch = t.mock.method(globalThis, "fetch", async () => reply());
		let baseline: string | undefined;
		let conversation_id: string | undefined;
		for (const [index, key] of [
			"",
			"fixture-first",
			"fixture-next",
		].entries()) {
			release = key;
			const queued = await client()("/turns", 202, {
				conversation_id,
				idempotency_key: randomUUID(),
				question: `Review ${index} deals`,
			});
			conversation_id = queued.conversation_id;
			await db.query("update doc_turn set created_at = $2 where id = $1", [
				queued.turn.id,
				`2026-01-1${index}T12:00Z`,
			]);
			fetch.mock.mockImplementationOnce(async () => reply({ invalid: index }));
			await tick(env);
			assert.equal((await chatTurn(queued.conversation_id))?.state, "answered");
			assert.equal(fetch.mock.callCount(), 2 * (index + 1));
			for (const [round, call] of fetch.mock.calls.slice(-2).entries()) {
				const { system, messages } = backupRequest(call.arguments[1]);
				baseline ??= JSON.stringify(system);
				assert.equal(JSON.stringify(system), baseline);
				assert.equal(system.length, 1);
				assert.deepEqual(system[0].cache_control, { type: "ephemeral" });
				assert.match(
					system[0].text,
					/An unavailable path cannot establish that a role is empty/,
				);
				const content = messages[0].content;
				const input = JSON.parse(content);
				assert.equal(input.turn.id, queued.turn.id);
				assert.equal(input.history.length, index);
				assert.equal(input.calendar.asked_on, `2026-01-1${index}`);
				assert.equal("correction" in input, round === 1);
				if (!release) {
					assert.ok(!("ontology_publication" in input));
					continue;
				}
				assert.equal(input.ontology_publication.release_key, release);
				assert.equal(content.split(`Activity for ${release}`).length, 2);
				assert.equal(
					input.ontology_publication.paths[0].relationship.definition,
					`Activity for ${release}`,
				);
				assert.equal(
					JSON.stringify(input.ontology_publication.paths[0].selector),
					'{"exclude_kind":"email","limit":5}',
				);
				assert.deepEqual(Object.keys(input.ontology_publication), [
					"paths",
					"release_key",
				]);
			}
		}
	});
}

for (const recovers of [true, false]) {
	test(`backup ${recovers ? "repairs" : "stops after"} malformed chat JSON with one correction`, async (t) => {
		const { conversation_id } = await askDoc();
		const malformed = () =>
			modelReply([{ type: "text", text: "Unstructured answer" }]);
		const fetch = t.mock.method(globalThis, "fetch", async () =>
			recovers ? reply() : malformed(),
		);
		fetch.mock.mockImplementationOnce(async () => malformed());
		await tick();
		assert.equal(fetch.mock.callCount(), 2);
		const request = backupRequest(fetch.mock.calls[1]?.arguments[1]);
		assert.partialDeepStrictEqual(JSON.parse(request.messages[0].content), {
			turn: { question: question.question },
			correction: { error: "invalid_answer_shape", answer: null },
		});
		assert.partialDeepStrictEqual(
			await chatTurn(conversation_id),
			recovers
				? { state: "answered", answered_by: "backup", answer: refusal }
				: { state: "failed", answer: null },
		);
	});
}

for (const outcome of [
	"corrects with fresh reads",
	"stops after another Gate 0 refusal",
	"stops after a visual refusal",
]) {
	test(`backup ${outcome} within one correction on the same claim`, async (t) => {
		const name = `Synthetic Backup Gate Deal that ${outcome}`;
		const { ref } = await sharedDeal(name);
		const { conversation_id, turn } = await client()("/turns", 202, {
			question: "Who owns the synthetic deal?",
			idempotency_key: randomUUID(),
			context: ref,
		});
		const initial = { kind: "answer", text: name, sources: [] };
		const calls = dealToolCalls(ref, name);
		const leases: { id: string; until: string }[] = [];
		const fetch = t.mock.method(
			globalThis,
			"fetch",
			async (_input: RequestInfo | URL, init?: RequestInit) => {
				const payload = backupRequest(init);
				const input = JSON.parse(payload.messages[0].content);
				assert.deepEqual(input.stale_refs, [`deal:${ref.id}`]);
				const {
					rows: [live],
				} = await db.query(
					`select claim_id, claim_until::text, claim_state, working_state, answer
					from doc_turn where id = $1`,
					[turn.id],
				);
				assert.ok(live.claim_id);
				assert.equal(live.answer, null);
				assert.equal(live.working_state, null);
				leases.push({ id: live.claim_id, until: live.claim_until });
				const round = leases.length - 1;
				if (round <= 1) {
					assert.partialDeepStrictEqual(live.claim_state, {
						reads: 0,
						knowledge_reads: 0,
					});
					assert.deepEqual(live.claim_state.sources, {});
				}
				if (round === 0) {
					assert.equal(input.correction, undefined);
					return Response.json({
						type: "message",
						role: "assistant",
						stop_reason: "end_turn",
						content: [{ type: "text", text: JSON.stringify(initial) }],
						usage: { output_tokens: 10, cache_read_input_tokens: 4096 },
					});
				}
				assert.partialDeepStrictEqual(input.correction, {
					error: "follow_up_requires_read",
					answer: initial,
				});
				if (outcome === "stops after another Gate 0 refusal")
					return reply(initial);
				const call = calls[round - 1];
				if (call) return modelReply([call], "tool_use");
				return reply({
					...initial,
					sources: [`deal:${ref.id}`],
					...(outcome === "stops after a visual refusal" && {
						visuals: [{ kind: "table", title: "", columns: [], rows: [] }],
					}),
				});
			},
		);
		await tick();
		const corrected = outcome === "corrects with fresh reads";
		assert.equal(
			fetch.mock.callCount(),
			outcome === "stops after another Gate 0 refusal" ? 2 : 4,
		);
		assert.deepEqual(
			leases,
			Array.from({ length: fetch.mock.callCount() }, () => leases[0]),
		);
		if (outcome !== "stops after another Gate 0 refusal") {
			const lastRequest = backupRequest(fetch.mock.calls.at(-1)?.arguments[1]);
			const lastMessage = lastRequest.messages.at(-1);
			assert.partialDeepStrictEqual(lastMessage, {
				role: "user",
				content: [{ type: "tool_result", tool_use_id: "synthetic-read" }],
			});
			assert.notEqual(lastMessage.content[0].is_error, true);
		}
		assert.partialDeepStrictEqual(
			await chatTurn(conversation_id),
			corrected
				? { state: "answered", answered_by: "backup", answer: { text: name } }
				: { state: "failed", answered_by: null, answer: null },
		);
		if (!corrected) {
			const { rows } = await db.query(
				"select working_state, claim_id, claim_until, claim_state from doc_turn where id = $1",
				[turn.id],
			);
			assert.deepEqual(rows, [
				{
					working_state: null,
					claim_id: null,
					claim_until: null,
					claim_state: null,
				},
			]);
		}
	});
}

test("a backend-only Codex poll clears stale presence so backup can take fresh work", async (t) => {
	const credential = await issue(owner);
	assert.equal((await poll(credential)).status, 204);
	const { conversation_id } = await askDoc();
	assert.equal(
		(await chatTurn(conversation_id))?.waiting_reason_code,
		"doc_ready",
	);

	assert.equal((await poll(credential, null, undefined, "codex")).status, 204);
	const waiting = await chatTurn(conversation_id);
	assert.equal(waiting?.waiting_reason_code, "doc_mac_off");
	assert.equal(waiting?.backend, "codex");

	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
});

for (const outcome of ["empty", "denied_or_expired", "cancelled"] as const) {
	test(`backup records one tool call with outcome ${outcome}`, async (t) => {
		const { conversation_id, turn } = await askDoc();
		const log = t.mock.method(console, "info", () => {});
		const observations = () =>
			log.mock.calls.flatMap(({ arguments: [line] }) =>
				typeof line === "string" && line.includes('"event":"doc_tool_call"')
					? [JSON.parse(line)]
					: [],
			);
		const fetch = t.mock.method(globalThis, "fetch", async () => {
			if (fetch.mock.callCount() > 0) return reply();
			assert.deepEqual(observations(), []);
			if (outcome === "denied_or_expired") await expire(turn.id);
			if (outcome === "cancelled")
				await client()(`/turns/${turn.id}/cancel`, 200, {});
			return modelReply(
				[
					{
						type: "tool_use",
						id: "synthetic-find",
						name: "find",
						input: { kind: "deal", query: "Synthetic absent backup deal" },
					},
				],
				"tool_use",
			);
		});

		await tick();

		const saved = await chatTurn(conversation_id);
		const entries = observations();
		assert.equal(fetch.mock.callCount(), outcome === "empty" ? 2 : 1);
		assert.deepEqual(
			entries.map(({ mode, tool, outcome }) => ({ mode, tool, outcome })),
			[{ mode: "backup", tool: "find", outcome }],
		);
		if (outcome === "empty") {
			assert.equal(saved?.answered_by, "backup");
			assert.ok(entries[0]?.output_bytes > 0);
		} else {
			assert.equal(saved?.answer, null);
			assert.equal(entries[0]?.output_bytes, 0);
		}
	});
}

test("backup waits for an active Mac and an expired backup claim cannot be taken over", async (t) => {
	const { conversation_id, turn } = await askDoc();
	const credential = await issue(owner);
	const active = await claim(credential);
	assert.equal(active.turn.id, turn.id);
	assert.equal(
		(await complete(credential, { claim_id: active.claim_id, kind: "started" }))
			.status,
		204,
	);
	await db.query(
		"update doc_turn set created_at = clock_timestamp() - interval '2 minutes' where id = $1",
		[turn.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal((await chatTurn(conversation_id))?.state, "working");
	await expire(turn.id);
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal((await chatTurn(conversation_id))?.state, "failed");
	assert.equal((await poll(credential, "signed_out")).status, 204);
	await client()("/turns", 202, {
		...question,
		idempotency_key: turn.idempotency_key,
	});
	fetch.mock.mockImplementationOnce(async () => {
		assert.equal((await poll(credential)).status, 204);
		await expire(turn.id);
		assert.equal((await poll(credential)).status, 204);
		return reply();
	});
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	const saved = await chatTurn(conversation_id);
	assert.equal(saved?.state, "failed");
	assert.equal(saved.answer, null);
});

test("first-request backup credit refusal requeues the same turn and stops the tick", async (t) => {
	const [first, second] = owner < other ? ["joe", "dell"] : ["dell", "joe"];
	const refused = await askDoc(first);
	const queued = await askDoc(second);
	const credential = await issue(first === "joe" ? owner : other);
	await db.query(
		"update doc_turn set requeued_at = '2000-01-01' where id = $1",
		[refused.turn.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		creditsExhausted(),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(await chatTurn(refused.conversation_id, first), {
		...refused.turn,
		waiting_reason: "Doc answers when your Mac is on.",
		waiting_reason_code: "doc_mac_off",
	});
	assert.equal(
		(
			await db.query(
				"select from doc_turn where id = $1 and requeued_at > '2000-01-01' and claim_id is null",
				[refused.turn.id],
			)
		).rowCount,
		1,
	);
	assert.deepEqual(await chatTurn(queued.conversation_id, second), queued.turn);
	assert.equal((await claim(credential)).turn.id, refused.turn.id);
	fetch.mock.mockImplementation(async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal(
		(await chatTurn(queued.conversation_id, second))?.answered_by,
		"backup",
	);
});

test("backup never resends a prompt after credits fail on a tool continuation", async (t) => {
	const { conversation_id } = await askDoc();
	let requests = 0;
	t.mock.method(globalThis, "fetch", async () => {
		requests++;
		return requests === 1
			? modelReply(
					[
						{
							type: "tool_use",
							id: "read-1",
							name: "find",
							input: { kind: "lead", query: "Example" },
						},
					],
					"tool_use",
				)
			: creditsExhausted();
	});
	await tick();
	assert.equal(requests, 2);
	assert.equal((await chatTurn(conversation_id))?.state, "failed");
	await tick();
	assert.equal(requests, 2);
});

test("a failed backup answer leaves the other partner's turn free to finish", async (t) => {
	const [first, second] = owner < other ? ["joe", "dell"] : ["dell", "joe"];
	const failed = await askDoc(first);
	const eligible = await askDoc(second);
	let calls = 0;
	t.mock.method(globalThis, "fetch", async () =>
		++calls === 1 ? modelReply([], "max_tokens") : reply(),
	);
	await tick();
	assert.equal(
		(await chatTurn(eligible.conversation_id, second))?.answered_by,
		"backup",
	);
	assert.equal(
		(await chatTurn(failed.conversation_id, first))?.state,
		"failed",
	);
	await tick();
	assert.equal(calls, 2);
});

for (const { name, response, otherState } of [
	{
		name: "a backup completion lock timeout lets the other partner finish without replay",
		response: reply,
		otherState: "answered",
	},
	{
		name: "exhausted credits stop the tick even if saving the failure hits a lock timeout",
		response: creditsExhausted,
		otherState: "queued",
	},
]) {
	test(name, async (t) => {
		const [first, second] = owner < other ? ["joe", "dell"] : ["dell", "joe"];
		const blocked = await askDoc(first);
		const eligible = await askDoc(second);
		const fetch = t.mock.method(globalThis, "fetch", async () => reply());
		fetch.mock.mockImplementationOnce(async () => {
			await db.query("select id from doc_turn where id = $1 for update", [
				blocked.turn.id,
			]);
			return response();
		});
		const warnings = t.mock.method(console, "warn", () => {});
		const writer = new URL(connectionString);
		// A missing lock timeout trips the statement guard with a different SQLSTATE.
		writer.searchParams.set("options", "-c statement_timeout=30s");
		await db.query("begin");
		try {
			await tick({
				...backupEnv,
				DATABASE_WRITER: { connectionString: writer.href },
			});
		} finally {
			await db.query("rollback");
		}
		assert.deepEqual(
			warnings.mock.calls.map(({ arguments: args }) => args),
			[["Doc backup completion failed:", "55P03"]],
		);
		assert.equal(
			(await chatTurn(blocked.conversation_id, first))?.state,
			"working",
		);
		assert.equal(
			(await chatTurn(eligible.conversation_id, second))?.state,
			otherState,
		);

		await expire(blocked.turn.id);
		await tick();
		const recovered = await chatTurn(blocked.conversation_id, first);
		assert.equal(recovered?.id, blocked.turn.id);
		assert.equal(recovered.state, "failed");
		assert.equal(recovered.answer, null);
		assert.equal(
			(await chatTurn(eligible.conversation_id, second))?.answered_by,
			"backup",
		);
		assert.equal(fetch.mock.callCount(), 2);
	});
}

test("retrying an old failed turn gives the ready Mac two minutes again", async (t) => {
	const send = client();
	const ask = { ...question, idempotency_key: randomUUID() };
	const { turn, conversation_id } = await send("/turns", 202, ask);
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	assert.equal(
		(await complete(credential, { claim_id, kind: "failed" })).status,
		204,
	);
	await db.query(
		"update doc_turn set created_at = clock_timestamp() - interval '5 minutes' where id = $1",
		[turn.id],
	);
	assert.equal((await send("/turns", 202, ask)).turn.id, turn.id);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal((await chatTurn(conversation_id))?.state, "queued");
});

test("backup switched off leaves turns available to the Mac before the migration", async (t) => {
	const migration = await readSchema("add-doc-answered-by.sql");
	await db.query(`drop trigger stamp_doc_turn_requeue on doc_turn;
		drop function stamp_doc_turn_requeue();
		alter table doc_turn drop column answered_by, drop column requeued_at`);
	t.after(async () => {
		await db.query(migration);
		await db.query(await readSchema("add-doc-model-choice.sql"));
	});
	const { conversation_id } = await askDoc();
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick({ ...backupEnv, DOC_BACKUP: "false" });
	assert.equal(fetch.mock.callCount(), 0);
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	const result = await complete(credential, {
		kind: "answered",
		claim_id,
		answer: refusal,
	});
	assert.equal(result.status, 204);
	assert.equal((await chatTurn(conversation_id))?.answered_by, "mac");
});

test("backup leaves quiet deals and legacy follow-ups to Doc without an outside request", async (t) => {
	const deal = await quietDeal(db, owner);
	const activity = await quietEmail(db, deal, owner, null);
	await nextTransaction(connectionString, "save", async (tx) => {
		await sql`set local engine.job = 'attention_alerts'`.execute(tx);
		await sweepDealAttentionAlerts(tx);
	});
	await db.query(
		`insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind, follow_up_deal_id)
		 values ($1, $2, gen_random_uuid(), 'follow_up_draft', $3)`,
		[owner, activity, deal],
	);
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		async () => new Response(null, { status: 500 }),
	);
	const env = {
		...backupEnv,
		FOLLOW_UP_OPENAI_ENABLED: "true",
		FOLLOW_UP_OPENAI_API_KEY: "fixture-openai",
		FOLLOW_UP_OPENAI_MODEL: "fixture-model",
	};
	await tick(env);
	assert.equal(fetch.mock.callCount(), 0);
	assert.deepEqual(
		(
			await db.query(
				`select w.state, w.attempts, w.spent_cents from doc_work w join doc_event e on e.id=w.event_id
			 where e.kind='deal_quiet' and e.record_id=$1`,
				[deal],
			)
		).rows,
		[{ state: "queued", attempts: 0, spent_cents: 0 }],
	);
	assert.equal(
		(
			await db.query("select from reply_draft where email_activity_id=$1", [
				activity,
			])
		).rowCount,
		0,
	);
});

test("backup corrects an advisory refusal on the same claim once and settles a second refusal", async (t) => {
	const item = randomUUID();
	const title = "Example authorization rule";
	await db.query("begin");
	try {
		await db.query("select set_config('engine.job', 'old_system', true)");
		await db.query(`
			insert into knowledge_concept (slug, label, definition, kind)
			values ('example_authorization', 'Example authorization', 'Example concept', 'term');
			insert into knowledge_concept_synonym (concept, alias)
			values ('example_authorization', 'example authorization review');
		`);
		await db.query(
			"select set_config('engine.job', '', true), set_config('engine.user_id', $1, true)",
			[owner],
		);
		await db.query(
			"insert into knowledge_item (id, kind) values ($1, 'company_rule')",
			[item],
		);
		await db.query(
			`insert into knowledge_revision (item_id, version, title, notes, gate_on)
			values ($1, 1, $2, 'Review the authorization record.', '{advisory}')`,
			[item, title],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example handbook')",
			[item],
		);
		await db.query(
			"insert into knowledge_scope (item_id, version, concept) values ($1, 1, 'example_authorization')",
			[item],
		);
		await db.query(
			"insert into knowledge_topic (slug, label) values ('example_authorization', 'Example authorization')",
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'example_authorization')",
			[item],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
			[item],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
			[item],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}

	const initial = {
		kind: "answer",
		text: "Review the authorization record.",
		sources: [],
		proposal: null,
	};
	const key = `knowledge:${item}:1`;
	for (const recovers of [true, false]) {
		const { conversation_id, turn } = await client()("/turns", 202, {
			question: "What does the example authorization review require?",
			idempotency_key: randomUUID(),
		});
		const claims: string[] = [];
		const fetch = t.mock.method(
			globalThis,
			"fetch",
			async (...[, init]: Parameters<typeof globalThis.fetch>) => {
				const payload = backupRequest(init);
				const input = JSON.parse(payload.messages[0].content);
				const { rows } = await db.query(
					"select claim_id from doc_turn where id = $1",
					[turn.id],
				);
				claims.push(rows[0]?.claim_id);
				if (claims.length === 1) {
					assert.equal(input.correction, undefined);
					return reply(initial);
				}
				assert.deepEqual(input.correction, {
					error: "mandatory_advisory_rules_unread",
					missing_rules: [
						{
							item_id: item,
							version: 1,
							title,
							concept: "example_authorization",
						},
					],
					answer: initial,
				});
				if (!recovers) return reply(initial);
				if (claims.length === 2)
					return modelReply(
						[
							{
								type: "tool_use",
								name: "read_knowledge_items",
								id: "read-advisory",
								input: { item_ids: [item] },
							},
						],
						"tool_use",
					);
				assert.match(
					JSON.stringify(payload.messages.at(-1)),
					/Review the authorization record/,
				);
				return reply({ ...initial, sources: [key] });
			},
		);
		try {
			await tick();
			assert.equal(fetch.mock.callCount(), recovers ? 3 : 2);
			assert.ok(claims[0]);
			assert.equal(new Set(claims).size, 1);
			assert.equal(
				(await chatTurn(conversation_id))?.state,
				recovers ? "answered" : "failed",
			);
		} finally {
			fetch.mock.restore();
		}
	}
});

test("backup Doc client_website read returns the active portal redirect URL when CLIENT_PORTAL_ORIGIN is configured", async (t) => {
	const deal = (await sharedDeal("Example Backup Portal Deal")).ref.id;
	const clientId = await exampleClient("Example Backup Portal Client");
	const releaseId = randomUUID();
	const redirectId = randomUUID();
	const slug = `example-backup-${deal.slice(0, 8)}`;
	const hash = `$2b$12$${"a".repeat(53)}`;
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${clientId}', 'client');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
			values ('${slug}', '${deal}', '${clientId}', '${hash}', null);
		insert into deal_client_website_revision (slug, revision) values ('${slug}', 1);
		update deal_client_website_revision set published_at = now() where slug = '${slug}' and revision = 1;
		insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by, withdrawn_at)
			values ('${releaseId}', '${deal}', 'website_revision', '${slug}', 1, '${owner}', null);
		insert into portal_website_redirect (id, deal_id, disabled_at)
			values ('${redirectId}', '${deal}', null);
		commit;`);
	await client()(`/skill-sessions/deal/${deal}/client_website`, 200, {
		idempotency_key: randomUUID(),
		rerun: true,
	});
	const source = `deal:${deal}`;
	const portalOrigin = "https://client.example.test";
	let calls = 0;
	let readResult: { client_portal_url?: string | null } | undefined;
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		async (...[, init]: Parameters<typeof globalThis.fetch>) => {
			if (++calls === 1)
				return modelReply(
					[
						{
							type: "tool_use",
							name: "read",
							id: "read-deal",
							input: { source },
						},
					],
					"tool_use",
				);
			const payload = backupRequest(init);
			const toolMessage = payload.messages.at(-1)?.content;
			const block = Array.isArray(toolMessage)
				? toolMessage.find((entry) => entry.type === "tool_result")
				: undefined;
			readResult = JSON.parse(String(block?.content?.[0]?.text ?? "null"));
			return reply();
		},
	);
	await tick({ ...backupEnv, CLIENT_PORTAL_ORIGIN: portalOrigin });
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal(
		readResult?.client_portal_url,
		`${portalOrigin}/w/${redirectId}`,
	);
});
