import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { sql } from "kysely";
import { z } from "zod";
import { readNextDealDetail } from "./deals/next-detail.ts";
import { readNextLeadDetail } from "./leads/detail.ts";
import { nextTransaction } from "./next-connection.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import {
	askDoc,
	type Claim,
	chatPath,
	chatTurn,
	claim,
	claimOpinion,
	client,
	complete,
	connectionString,
	db,
	docClientRequest,
	docEmailCard,
	docEmailJob,
	docEmailValues,
	docPartnerCc,
	exampleClient,
	exampleLead,
	issue,
	mac,
	openTransactions,
	other,
	owner,
	poll,
	pollOpinionMac,
	question,
	refusal,
	secondOpinion,
	sharedDeal,
} from "./test-doc.ts";

test("Doc skill launches distinguish exact records and skills and keep sessions private", async () => {
	const name = "Example Hazel";
	const first = await sharedDeal(name);
	const second = await sharedDeal();
	await db.query(`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into phase (slug, label) select 'closed', 'Closed' from stamp on conflict do nothing`);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal_phase_change (deal_id, happened_at, phase)
		select $1, '2026-11-28', 'closed' from stamp`,
		[second.ref.id],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update deal set name = $2 from stamp where id = $1`,
		[second.ref.id, name],
	);
	const lead = await exampleLead(name);
	const send = client();
	const partner = client("dell");
	const path = `/skill-sessions/deal/${first.ref.id}/client_website` as const;
	const idle = {
		skill: "client_website",
		title: "Build client website for Example Hazel",
		record: { ...first, label: name },
		conversation_id: null,
		state: "not_started",
		completed_at: null,
	};
	assert.deepEqual(await send(path, 200), idle);
	const key = { idempotency_key: randomUUID() };
	const [launched, duplicate] = await Promise.all([
		send(path, 200, key),
		send(path, 200, key),
	]);
	assert.ok(launched.conversation_id);
	assert.deepEqual(launched, {
		...idle,
		conversation_id: launched.conversation_id,
		state: "working",
	});
	assert.deepEqual(duplicate, launched);
	assert.deepEqual(
		await send(path, 200, { idempotency_key: randomUUID() }),
		launched,
	);

	const otherSkill = await send(
		`/skill-sessions/deal/${first.ref.id}/compare_lois`,
		200,
		{ idempotency_key: randomUUID() },
	);
	const otherDeal = await send(
		`/skill-sessions/deal/${second.ref.id}/client_website`,
		200,
		{ idempotency_key: randomUUID() },
	);
	const otherKind = await send(
		`/skill-sessions/lead/${lead.ref.id}/lead_outreach`,
		200,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(
		new Set([
			launched.conversation_id,
			otherSkill.conversation_id,
			otherDeal.conversation_id,
			otherKind.conversation_id,
		]).size,
		4,
	);
	assert.deepEqual(otherDeal.record, { ...second, label: name });
	assert.deepEqual(otherKind.record, { ...lead, label: name });
	await send(`/skill-sessions/lead/${lead.ref.id}/client_website`, 400, key);
	await send(`/skill-sessions/deal/${lead.ref.id}/client_website`, 404, key);
	assert.deepEqual(await partner(path, 200), idle);
	await partner(`/conversations/${launched.conversation_id}`, 404);
	assert.notEqual(
		(await partner(path, 200, key)).conversation_id,
		launched.conversation_id,
	);
});

test("An explicit composer send starts the exact skill session with the partner's question", async () => {
	const send = client();
	const deal = await sharedDeal("Example Cedar");
	const path = `/skill-sessions/deal/${deal.ref.id}/requirement_email` as const;
	const ask = {
		idempotency_key: randomUUID(),
		question: "Draft a note about the example site requirements.",
		context: { ...deal.ref, skill: "requirement_email" },
	};
	assert.equal((await send(path, 200)).conversation_id, null);
	const [started, replayed] = await Promise.all([
		send("/turns", 202, ask),
		send("/turns", 202, ask),
	]);
	assert.equal(started.turn.question, ask.question);
	assert.deepEqual(started.turn.context, ask.context);
	assert.equal(replayed.turn.id, started.turn.id);
	assert.equal(
		(await send(path, 200)).conversation_id,
		started.conversation_id,
	);
	await send("/turns", 409, { ...ask, question: "A changed question." });
	await send("/turns", 404, {
		...ask,
		idempotency_key: randomUUID(),
		context: { ...ask.context, id: randomUUID() },
	});
});

test("Doc skill status follows the exact claim and reruns in the same chat", async () => {
	const send = client();
	const deal = await sharedDeal("Example Linden");
	const path = `/skill-sessions/deal/${deal.ref.id}/requirement_email` as const;
	const key = { idempotency_key: randomUUID() };
	const { conversation_id } = await send(path, 200, key);
	const chat = `/conversations/${conversation_id}` as const;
	const mac = await issue(owner);
	const first = await claim(mac);
	const context = { ...deal.ref, skill: "requirement_email" };
	const source = `deal:${deal.ref.id}`;
	assert.deepEqual(first.turn.context, context);
	assert.equal((await send(path, 200)).state, "working");
	await skillTool(mac, first.claim_id, "read", { source });
	assert.equal(
		(
			await complete(mac, {
				claim_id: first.claim_id,
				kind: "answered",
				answer: {
					kind: "clarification",
					text: "Who should receive it?",
					sources: [],
					proposal: null,
				},
			})
		).status,
		204,
	);
	assert.equal((await send(path, 200)).state, "waiting_on_you");
	await send("/turns", 400, {
		...question,
		conversation_id,
		context: { kind: "deal", id: randomUUID() },
	});
	await send("/turns", 202, { ...question, conversation_id });
	const second = await claim(mac);
	assert.deepEqual(second.turn.context, context);
	await skillTool(mac, second.claim_id, "read", { source });
	assert.equal(
		(
			await complete(mac, {
				claim_id: second.claim_id,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "The result is ready.",
					sources: [source],
					proposal: null,
				},
			})
		).status,
		204,
	);
	assert.notEqual((await send(path, 200)).state, "done");
	await db.query(
		"update doc_skill_session set completed_position = 2, completed_at = '2026-11-29T18:00:00Z' where conversation_id = $1",
		[conversation_id],
	);
	const done = await send(path, 200);
	assert.equal(done.state, "done");
	assert.equal(
		new Date(done.completed_at ?? "").toISOString(),
		"2026-11-29T18:00:00.000Z",
	);
	assert.deepEqual(await send(path, 200, key), done);

	const rerun = { idempotency_key: randomUUID(), rerun: true };
	const again = await send(path, 200, rerun);
	assert.equal(again.conversation_id, conversation_id);
	assert.equal(again.state, "working");
	assert.equal(again.completed_at, null);
	assert.deepEqual(await send(path, 200, rerun), again);
	const turns = (await send(chat, 200)).turns;
	assert.deepEqual(
		turns.map((turn) => turn.context),
		[context, context, context],
	);
});

test("Doc skill turns preserve document chips on retry and keep later turns chip-free", async () => {
	const send = client();
	const deal = await sharedDeal("Example Document Deal");
	const skill = { ...deal.ref, skill: "compare_lois" };
	const { conversation_id } = await send(
		`/skill-sessions/deal/${deal.ref.id}/compare_lois`,
		200,
		{ idempotency_key: randomUUID() },
	);
	const mac = await issue(owner);
	const fail = async (claim_id: string) =>
		assert.equal(
			(await complete(mac, { claim_id, kind: "failed" })).status,
			204,
		);
	await fail((await claim(mac)).claim_id);

	const documents = [
		{
			document_id: randomUUID(),
			extraction_id: randomUUID(),
			name: "Example LOI.pdf",
		},
		{
			document_id: randomUUID(),
			extraction_id: null,
			name: "Example Scan.png",
		},
	];
	const context = { ...skill, documents };
	const ask = {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
		context,
	};
	const { turn } = await send("/turns", 202, ask);
	assert.deepEqual(turn.context, context);
	const first = await claim(mac);
	assert.deepEqual(first.turn.context, context);
	await fail(first.claim_id);
	await send("/turns", 409, {
		...ask,
		context: { ...context, documents: documents.slice(1) },
	});
	const retry = await send("/turns", 202, ask);
	assert.equal(retry.turn.id, turn.id);
	assert.deepEqual(retry.turn.context, context);
	const retried = await claim(mac);
	assert.deepEqual(retried.turn.context, context);
	await fail(retried.claim_id);

	for (const invalidContext of [
		{ ...context, id: randomUUID() },
		{ ...context, kind: "lead", skill: "lead_outreach" },
		{ ...context, skill: "requirement_email" },
		{ ...context, documents: [] },
		{ ...context, documents: Array(41).fill(documents[0]) },
		{ ...context, documents: [{ ...documents[0], document_id: "not-a-uuid" }] },
		{
			...context,
			documents: [{ ...documents[0], extraction_id: "not-a-uuid" }],
		},
		{ ...context, documents: [{ ...documents[0], name: " " }] },
	]) {
		await send("/turns", 400, {
			...ask,
			idempotency_key: randomUUID(),
			context: invalidContext,
		});
	}
	await send("/turns", 400, {
		...question,
		idempotency_key: randomUUID(),
		context,
	});

	const followUp = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.deepEqual(followUp.turn.context, skill);
	assert.deepEqual((await claim(mac)).turn.context, skill);
});

test("Doc skill turns carry the partner's playbook choice and reject anything else", async () => {
	const send = client();
	const deal = await sharedDeal("Example Playbook Choice Deal");
	const skill = { ...deal.ref, skill: "compare_lois" };
	const { conversation_id } = await send(
		`/skill-sessions/deal/${deal.ref.id}/compare_lois`,
		200,
		{ idempotency_key: randomUUID() },
	);
	const choice = { item_id: randomUUID(), version: 2 };
	const ask = (context: unknown) => ({
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
		context,
	});
	const { turn } = await send(
		"/turns",
		202,
		ask({ ...skill, playbook_choice: choice }),
	);
	assert.deepEqual(turn.context, { ...skill, playbook_choice: choice });
	for (const playbook_choice of [
		{ ...choice, title: "Example title" },
		{ ...choice, version: 0 },
		{ ...choice, item_id: "not-a-uuid" },
	])
		await send("/turns", 400, ask({ ...skill, playbook_choice }));
});

test("Catch me up saves a private sourced tour, binds each ask, and offers Rewrite on new deal activity", async (t) => {
	const deal = await sharedDeal("Example Call Prep Clinic");
	const differentDeal = await sharedDeal();
	const clientId = await exampleClient("Example Maple Group");
	const property = randomUUID();
	const offer = randomUUID();
	const lateStep = randomUUID();
	const recentCall = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', '22 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal.ref.id}', '${property}');
		insert into deal_party (deal_id, party_id, role) values ('${deal.ref.id}', '${clientId}', 'client');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, rent_per_sf_yr)
			values ('${offer}', '${deal.ref.id}', '${property}', 1, '${clientId}', 'client', '2026-01-01', 24);
		insert into next_step (id, deal_id, what, owner_party_id, due_on)
			values ('${lateStep}', '${deal.ref.id}', 'Review the offer', '${owner}', '2026-01-02');
		insert into activity (id, kind, happened_at, summary)
			values ('${recentCall}', 'call', '2026-01-03T18:00Z', 'Discussed the offer by phone.');
		insert into activity_about (activity_id, deal_id) values ('${recentCall}', '${deal.ref.id}');
		with messages as (
			insert into activity (kind, happened_at, summary)
			select 'email', '2026-01-04T18:00Z'::timestamptz + n * interval '1 day', 'Offer update'
			from generate_series(0, 3) as n returning id
		), emails as (
			insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'broker@example.test', 'Offer update', 'An update.'
			from messages returning activity_id
		)
		insert into activity_about (activity_id, deal_id)
			select activity_id, '${deal.ref.id}' from emails;
		commit;`);
	const path = `/skill-sessions/deal/${deal.ref.id}/catch_me_up` as const;
	const otherPath =
		`/skill-sessions/deal/${differentDeal.ref.id}/catch_me_up` as const;
	const source = `deal:${deal.ref.id}`;
	const joe = client();
	const dell = client("dell");
	const firstLink = await issue(owner);
	const dellLink = await issue(other);
	const kinds = ["status", "last_offer", "late_work", "look_closely"];
	await db.query(`insert into doc_preference (key, scope, owner_user_id, value, changed_by_user_id) values
		('draft_length', 'personal', '${owner}', 'short', '${owner}'),
		('draft_length', 'personal', '${other}', 'detailed', '${other}'),
		('deal_comparison_format', 'team', null, 'one_section_per_deal', '${owner}')`);
	t.after(() => db.query("delete from doc_preference"));
	const addNote = (id: string, summary: string) =>
		db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true)), note as (
			insert into activity (kind, happened_at, summary)
			select 'note', '2026-01-01', $2 from stamp returning id
		)
		insert into activity_about (activity_id, deal_id, created_at)
		select id, $1, clock_timestamp() from note`,
			[id, summary],
		);
	const useTool = async (
		credential: string,
		claimId: string,
		name: string,
		args: object,
	) => {
		const response = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": claimId,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name, arguments: args },
				}),
			},
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		assert.equal(response.status, 200);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	const save = async (
		send: typeof joe,
		credential: string,
		wording: string,
		rerun = false,
	) => {
		const launching = await send(path, 200, {
			idempotency_key: randomUUID(),
			rerun,
		});
		const work = await claim(credential);
		assert.deepEqual(work.turn.context, { ...deal.ref, skill: "catch_me_up" });
		assert.partialDeepStrictEqual(work, {
			preference_details: [
				{
					key: "deal_comparison_format",
					scope: "team",
					value: "one_section_per_deal",
				},
				{
					key: "draft_length",
					scope: "personal",
					value: credential === firstLink ? "short" : "detailed",
				},
			],
		});
		if (rerun) assert.equal(launching.tour?.rewrite_suggested, true);
		const read = (source: string) =>
			useTool(credential, work.claim_id, "read", { source });
		assert.equal(await read(`deal:${differentDeal.ref.id}`), null);
		const facts = await read(source);
		assert.partialDeepStrictEqual(facts, {
			ref: deal.ref,
			last_offer: { id: offer, round: 1 },
			late_work: [{ id: lateStep, description: "Review the offer" }],
		});
		assert.deepEqual(
			facts.activity.map(({ summary }: { summary: string }) => summary),
			[
				"Offer update",
				"Offer update",
				"Offer update",
				"Offer update",
				"Discussed the offer by phone.",
			],
		);
		const stops = kinds.map((kind) => ({
			kind,
			text: `${wording} ${kind}`,
			sources: [source],
		}));
		const answer = { kind: "answer", text: wording, sources: [source], stops };
		const finish = (answer: object) =>
			complete(credential, {
				kind: "answered",
				claim_id: work.claim_id,
				answer,
			});
		assert.equal(
			(await finish({ ...answer, stops: stops.slice(1) })).status,
			422,
		);
		assert.equal(
			(
				await finish({
					...answer,
					stops: stops.map((stop) => ({ ...stop, sources: ["unread"] })),
				})
			).status,
			422,
		);
		const validated = await useTool(
			credential,
			work.claim_id,
			"validate_answer",
			answer,
		);
		assert.equal((await finish(validated)).status, 204);
		const saved = await send(path, 200);
		assert.equal(saved.conversation_id, launching.conversation_id);
		assert.equal(saved.state, "done");
		const tour = saved.tour;
		assert.ok(tour);
		assert.equal(tour.turn_id, work.turn.id);
		assert.equal(saved.completed_at, tour.saved_at);
		assert.equal(tour.rewrite_suggested, false);
		assert.deepEqual(
			tour.stops,
			stops.map(({ kind, text }) => ({
				kind,
				text,
				sources: [{ ...deal, label: "Example Call Prep Clinic" }],
				ask_about_this: {
					...deal.ref,
					tour_turn_id: work.turn.id,
					tour_stop: kind,
				},
			})),
		);
		return tour;
	};

	const first = await save(client(), firstLink, "First partner's tour");
	assert.equal((await dell(path, 200)).tour, null);
	await db.query(`alter table doc_skill_session disable row level security;
		alter table doc_turn disable row level security`);
	try {
		assert.equal((await dell(path, 200)).tour, null);
	} finally {
		await db.query(`alter table doc_skill_session enable row level security;
			alter table doc_turn enable row level security`);
	}
	await dell("/turns", 404, {
		...question,
		idempotency_key: randomUUID(),
		context: first.stops[0]?.ask_about_this,
	});
	const second = await save(dell, dellLink, "Second partner's tour");
	assert.deepEqual((await joe(path, 200)).tour, first);
	assert.deepEqual((await dell(path, 200)).tour, second);
	for (const send of [joe, dell])
		assert.equal((await send(otherPath, 200)).tour, null);
	for (const stop of first.stops) {
		assert.ok(stop);
		const ask = await client()("/turns?knowledge_draft=1", 202, {
			...question,
			idempotency_key: randomUUID(),
			context: stop.ask_about_this,
		});
		const work = await claim(firstLink);
		const { ask_about_this, kind, ...evidence } = stop;
		assert.deepEqual(work.turn.context, {
			...ask_about_this,
			tour_evidence: { kind, ...evidence },
			knowledge_draft: true,
		});
		assert.partialDeepStrictEqual(ask, { turn: { id: work.turn.id } });
		assert.partialDeepStrictEqual(
			await useTool(firstLink, work.claim_id, "read", { source }),
			{ ref: deal.ref, last_offer: { id: offer, round: 1 } },
		);
		assert.equal(
			(await complete(firstLink, { kind: "failed", claim_id: work.claim_id }))
				.status,
			204,
		);
	}
	await joe("/turns", 404, {
		...question,
		idempotency_key: randomUUID(),
		context: { ...first.stops[0]?.ask_about_this, id: differentDeal.ref.id },
	});
	await addNote(differentDeal.ref.id, "Activity on a different deal");
	assert.equal((await joe(path, 200)).tour?.rewrite_suggested, false);
	await addNote(deal.ref.id, "Newly filed activity on this deal");
	assert.equal((await joe(path, 200)).tour?.rewrite_suggested, true);
	assert.equal((await dell(path, 200)).tour?.rewrite_suggested, true);
	const refresh = await save(client(), firstLink, "Rewritten tour", true);
	assert.notEqual(refresh.turn_id, first.turn_id);
	assert.deepEqual((await joe(path, 200)).tour, refresh);
	assert.deepEqual((await dell(path, 200)).tour, {
		...second,
		rewrite_suggested: true,
	});

	await t.test(
		"boundary 4 rechecks tour evidence and context-free follow-up history",
		async (test) => {
			const stop = refresh.stops[0];
			assert.ok(stop);
			const queue = (conversation_id?: string) =>
				joe("/turns", 202, {
					...question,
					idempotency_key: randomUUID(),
					context: stop.ask_about_this,
					...(conversation_id && { conversation_id }),
				});
			const { conversation_id } = await queue();
			const earlier = await claim(firstLink);
			await useTool(firstLink, earlier.claim_id, "read", { source });
			const answerText = `Earlier tour answer: ${stop.text}`;
			const result = await complete(firstLink, {
				kind: "answered",
				claim_id: earlier.claim_id,
				answer: { kind: "answer", text: answerText, sources: [source] },
			});
			assert.equal(result.status, 204, await result.text());
			assert.partialDeepStrictEqual(
				(await joe(chatPath(conversation_id), 200)).turns[0],
				{
					answer: {
						text: answerText,
						sources: [{ label: "Example Call Prep Clinic" }],
					},
				},
			);
			const queuePlainFollowUp = () =>
				joe("/turns", 202, {
					question: "What should I do next?",
					idempotency_key: randomUUID(),
					conversation_id,
				});
			const claimPlainFollowUp = async (id: string) => {
				const work = await claimAtBoundary4(firstLink);
				assert.equal(work.turn.id, id);
				assert.equal(work.turn.context, null);
				assert.equal(Object.hasOwn(work, "mode"), false);
				assert.equal(
					(
						await complete(firstLink, {
							kind: "failed",
							claim_id: work.claim_id,
						})
					).status,
					204,
				);
				return work.history;
			};
			const retained = await queuePlainFollowUp();
			await db.query(
				"alter table doc_provider_thread rename to saved_provider_thread",
			);
			try {
				assert.partialDeepStrictEqual(
					await claimPlainFollowUp(retained.turn.id),
					[
						{
							question: question.question,
							answer: {
								text: answerText,
								sources: [{ label: "Example Call Prep Clinic" }],
							},
						},
					],
				);
			} finally {
				await db.query(
					"alter table saved_provider_thread rename to doc_provider_thread",
				);
			}
			const queued = [
				await queue(),
				await queue(),
				await queue(conversation_id),
			];
			const revoked = await queuePlainFollowUp();
			await db.query(`alter table deal enable row level security;
			create policy synthetic_tour_visibility on deal for select to engine, engine_reader
			using (id <> '${deal.ref.id}'::uuid)`);
			test.after(() =>
				db.query(
					"drop policy synthetic_tour_visibility on deal; alter table deal disable row level security",
				),
			);
			const catalog = JSON.stringify({
				providers: [
					{
						provider: "claude",
						readiness: "ready",
						mail_readiness: "ready",
						resets_at: null,
						models: [],
					},
				],
			});
			for (const [index, { body, installed }] of [
				{ body: catalog, installed: true },
				{ body: undefined, installed: true },
				{ body: undefined, installed: false },
			].entries()) {
				if (!installed) {
					await db.query(
						"alter table doc_provider_thread rename to saved_provider_thread",
					);
					test.after(() =>
						db.query(
							"alter table saved_provider_thread rename to doc_provider_thread",
						),
					);
				}
				const work = await claimAtBoundary4(firstLink, body);
				assert.equal(work.turn.id, queued[index]?.turn.id);
				assert.deepEqual(work.turn.context, {
					kind: "deal",
					unavailable: true,
				});
				assert.deepEqual(work.history, []);
				assert.equal(Object.hasOwn(work, "mode"), false);
				for (const value of [
					stop.text,
					deal.ref.id,
					"Example Call Prep Clinic",
				])
					assert.equal(JSON.stringify(work).includes(value), false);
				assert.equal(
					(
						await complete(firstLink, {
							kind: "failed",
							claim_id: work.claim_id,
							...(body && { provider: "claude" }),
						})
					).status,
					204,
				);
			}
			assert.deepEqual(await claimPlainFollowUp(revoked.turn.id), []);
		},
	);
});

async function claimAtBoundary4(credential: string, body?: string) {
	const response = await mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Prompt-Boundary": "4",
				"Doc-Link-Backend": "claude",
				"Doc-Link-Readiness": "ready",
			},
			...(body === undefined ? {} : { body }),
		},
		{ DATABASE_WRITER: { connectionString } },
	);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json<Claim>();
}

async function plainBoundary4History(
	conversation_id: string,
	credential: string,
) {
	const { turn } = await client("dell")("/turns", 202, {
		conversation_id,
		question: "What should I do next?",
		idempotency_key: randomUUID(),
	});
	const work = await claimAtBoundary4(credential);
	assert.equal(work.turn.id, turn.id);
	assert.equal(work.turn.context, null);
	assert.equal(Object.hasOwn(work, "mode"), false);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: work.claim_id }))
			.status,
		204,
	);
	return work.history;
}

test("legacy Boundary 4 rechecks a continued share before carrying copied history", async (t) => {
	const deal = await sharedDeal("Example Copied Deal");
	const citation = { ...deal, label: "Example Copied Deal" };
	const turns = [
		{
			question: "What is on the agenda?",
			text: "Review the examples.",
			sources: [],
		},
		{
			question: "What did the copied deal say?",
			text: "Example copied deal terms.",
			sources: [citation],
		},
		{
			question: "Anything else from the copy?",
			text: "Follow up on those terms.",
			sources: [],
		},
	].map(({ question, text, sources }) => ({
		question,
		answer: { kind: "answer", text, sources, proposal: null },
	}));
	const chat = randomUUID();
	await db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[chat, owner],
	);
	await db.query(
		`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, answer, share_sources)
		select $1, $2, position, gen_random_uuid(), 'example', turn ->> 'question',
			'answered', turn -> 'answer', case when position = 2 then $4::jsonb else '[]'::jsonb end
		from jsonb_array_elements($3::jsonb) with ordinality as history(turn, position)`,
		[chat, owner, JSON.stringify(turns), JSON.stringify([deal.ref])],
	);
	const send = client();
	const recipient = client("dell");
	const sharePath = `/conversations/${chat}/shares` as const;
	const { review_token } = await send(`${sharePath}/preview`, 200, {
		recipient_user_id: other,
	});
	const { share_id } = await send(sharePath, 201, {
		recipient_user_id: other,
		review_token,
	});
	const share = await recipient(`/shares/${share_id}`, 200);
	const { conversation_id } = await recipient(
		`/shares/${share_id}/continue`,
		201,
		{
			review_token: share.review_token,
		},
	);
	const copied = await recipient(chatPath(conversation_id), 200);
	assert.equal(copied.turns[1]?.context, null);
	const credential = await issue(other);
	await db.query(
		"alter table doc_provider_thread rename to saved_provider_thread",
	);
	t.after(() =>
		db.query("alter table saved_provider_thread rename to doc_provider_thread"),
	);
	assert.deepEqual(
		await plainBoundary4History(conversation_id, credential),
		turns,
	);
	await db.query(`alter table deal enable row level security;
		create policy synthetic_copied_deal_visibility on deal for select to engine
		using (id <> '${deal.ref.id}'::uuid)`);
	t.after(() =>
		db.query(
			"drop policy synthetic_copied_deal_visibility on deal; alter table deal disable row level security",
		),
	);
	assert.deepEqual(
		await plainBoundary4History(conversation_id, credential),
		turns.slice(0, 1),
	);
});

test("legacy Boundary 4 checks captured evidence and citations independently", async (t) => {
	const lead = await exampleLead("Example Historical Lead");
	const citation = { ...lead, label: "Example Historical Lead" };
	await db.query(`alter table doc_provider_thread rename to saved_provider_thread;
		alter table party enable row level security;
		create policy synthetic_history_party_visibility on party for select to engine
		using (id <> '${lead.ref.id}'::uuid)`);
	t.after(() =>
		db.query(`alter table saved_provider_thread rename to doc_provider_thread;
		drop policy synthetic_history_party_visibility on party;
		alter table party disable row level security`),
	);
	for (const { name, shareSources, sources } of [
		{
			name: "inaccessible lead evidence",
			shareSources: [lead.ref],
			sources: [],
		},
		{
			name: "inaccessible lead citation",
			shareSources: [],
			sources: [citation],
		},
		{
			name: "missing captured evidence",
			shareSources: null,
			sources: [],
		},
		{
			name: "unknown evidence kind",
			shareSources: [{ ...lead.ref, kind: "unknown_kind" }],
			sources: [],
		},
		{
			name: "malformed citation",
			shareSources: [],
			sources: [{ ...citation, ref: { ...lead.ref, id: "invalid" } }],
		},
	]) {
		await t.test(name, async () => {
			const credential = await issue(other);
			const {
				rows: [chat],
			} = await db.query<{ id: string }>(
				"insert into doc_conversation (owner_user_id) values ($1) returning id",
				[other],
			);
			assert.ok(chat);
			const safeAnswer = {
				kind: "answer",
				text: "Example answer.",
				sources: [],
				proposal: null,
			};
			await db.query(
				`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
					request_hash, question, state, answer, share_sources)
				values ($1, $2, 1, gen_random_uuid(), 'example', 'First question', 'answered', $5, '[]'::jsonb),
					($1, $2, 2, gen_random_uuid(), 'example', 'What did the lead say?', 'answered', $3, $4::jsonb),
					($1, $2, 3, gen_random_uuid(), 'example', 'Third question', 'answered', $5, '[]'::jsonb)`,
				[
					chat.id,
					other,
					{
						kind: "answer",
						text: "Example lead terms.",
						sources,
						proposal: null,
					},
					shareSources && JSON.stringify(shareSources),
					safeAnswer,
				],
			);
			assert.deepEqual(await plainBoundary4History(chat.id, credential), [
				{ question: "First question", answer: safeAnswer },
			]);
		});
	}
});

async function exampleOutreachVendor(address = "second@example.test") {
	const [vendor, held, free, outsider] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values
			('${vendor}', 'company', 'Example Firm'), ('${held}', 'person', 'Example First'),
			('${free}', 'person', 'Example Second'), ('${outsider}', 'person', 'Example Outsider');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into party_company (person_id, company_id) values
			('${held}', '${vendor}'), ('${free}', '${vendor}');
		insert into party_email (party_id, address, label) values
			('${held}', 'first@example.test', 'work'), ('${free}', '${address}', 'work'),
			('${outsider}', 'outsider@example.test', 'work');
		commit;`);
	return { vendor, held, free, outsider };
}

test("vendor outreach rechecks the selected contact and firm after launch", async () => {
	const { vendor, held, free, outsider } = await exampleOutreachVendor();
	const send = client();
	const path = `/skill-sessions/vendor/${vendor}/vendor_outreach` as const;
	const key = { idempotency_key: randomUUID() };
	const post = await send(path, 200, key);
	assert.deepEqual(post.record, {
		ref: { kind: "vendor", id: vendor },
		label: "Example Firm",
		href: `/vendors?record=${vendor}`,
	});
	assert.equal(post.title, "Email to Example Firm");
	assert.ok(post.conversation_id);
	const reopened = await send(chatPath(post.conversation_id), 200);
	assert.equal(reopened.conversation.title, post.title);
	assert.equal(
		(await send(path, 200, { idempotency_key: randomUUID() })).conversation_id,
		post.conversation_id,
	);
	const recheck = `${path}/recipient`;
	const first = { contact_id: held, email: "first@example.test" };
	const second = { contact_id: free, email: "second@example.test" };
	const ready = { readiness: "ready", hold_reason: null };
	assert.deepEqual(await send(recheck, 200, first), ready);
	assert.equal(
		(
			await send(recheck, 400, {
				contact_id: outsider,
				email: "outsider@example.test",
			})
		).error,
		"invalid_field_value",
	);
	assert.equal(
		(await send(recheck, 400, { ...first, email: second.email })).error,
		"invalid_field_value",
	);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into do_not_contact (party_id, reason) select $1, 'Example new contact hold' from stamp`,
		[held],
	);
	assert.partialDeepStrictEqual(await send(recheck, 409, first), {
		readiness: "blocked",
		hold_reason: "Example new contact hold",
	});
	assert.deepEqual(await send(recheck, 200, second), ready);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into do_not_contact (party_id, reason) select $1, 'Example new firm hold' from stamp`,
		[vendor],
	);
	const blocked = {
		readiness: "blocked",
		hold_reason: "Example new firm hold",
	};
	assert.partialDeepStrictEqual(await send(recheck, 409, second), blocked);
	assert.partialDeepStrictEqual(await send(path, 409, key), blocked);
	const otherPartner = client("dell");
	assert.partialDeepStrictEqual(
		await otherPartner(path, 409, { idempotency_key: randomUUID() }),
		blocked,
	);
	assert.equal((await otherPartner(path, 200)).conversation_id, null);
});

test("a hidden employer still blocks person-vendor outreach without exposing its hold reason", async (t) => {
	const vendor = randomUUID();
	const employer = randomUUID();
	const email = "person-vendor@example.test";
	const hold = "Synthetic employer hold reason.";
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values
			('${vendor}', 'person', 'Synthetic Person Vendor'),
			('${employer}', 'company', 'Synthetic Employer');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into party_company (person_id, company_id) values ('${vendor}', '${employer}');
		insert into party_email (party_id, address, label) values ('${vendor}', '${email}', 'work');
		commit;`);
	const send = client();
	const path = `/skill-sessions/vendor/${vendor}/vendor_outreach` as const;
	await send(path, 200, { idempotency_key: randomUUID() });
	const credential = await issue(owner);
	const work = await claim(credential);
	const read = () =>
		skillTool(credential, work.claim_id, "read", {
			source: `vendor:${vendor}`,
		});
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into do_not_contact (party_id, reason) select $1, $2 from stamp`,
		[employer, hold],
	);
	assert.partialDeepStrictEqual(await read(), {
		readiness: "blocked",
		hold_reason: hold,
		eligible_contacts: [],
	});

	await db.query(`alter table party enable row level security;
		create policy synthetic_employer_visibility on party for select to engine, engine_reader
		using (id <> '${employer}'::uuid)`);
	t.after(() =>
		db.query(
			"drop policy synthetic_employer_visibility on party; alter table party disable row level security",
		),
	);
	const current = await read();
	assert.partialDeepStrictEqual(current, {
		readiness: "blocked",
		hold_reason: null,
		eligible_contacts: [],
	});
	assert.equal(JSON.stringify(current).includes(hold), false);
	assert.equal(JSON.stringify(current).includes(employer), false);
	assert.partialDeepStrictEqual(
		await send(`${path}/recipient`, 409, { contact_id: vendor, email }),
		{ readiness: "blocked", hold_reason: null },
	);
});

test("vendor outreach refuses to launch when every address is held or missing", async () => {
	const { vendor, held, free } = await exampleOutreachVendor();
	const send = client();
	const path = `/skill-sessions/vendor/${vendor}/vendor_outreach` as const;
	await db.query(
		`begin; set local engine.job = 'old_system';
		delete from party_email where party_id = '${free}';
		insert into do_not_contact (party_id, reason) values ('${held}', 'Example only contact hold');
		commit;`,
	);
	const key = { idempotency_key: randomUUID() };
	assert.partialDeepStrictEqual(await send(path, 409, key), {
		readiness: "blocked",
		hold_reason: "Example only contact hold",
	});
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from party_email using stamp where party_id = $1`,
		[held],
	);
	assert.partialDeepStrictEqual(await send(path, 409, key), {
		readiness: "no_email",
		hold_reason: null,
	});
	assert.equal((await send(path, 200)).conversation_id, null);
});

test("the outreach claim reads only its exact vendor and current eligible addresses", async () => {
	const { vendor, held, free } = await exampleOutreachVendor();
	const { vendor: unrelated } = await exampleOutreachVendor();
	const send = client();
	const { conversation_id } = await send(
		`/skill-sessions/vendor/${vendor}/vendor_outreach`,
		200,
		{ idempotency_key: randomUUID() },
	);
	assert.ok(conversation_id);
	const credential = await issue(owner);
	const { claim_id, turn } = await claim(credential);
	assert.deepEqual(turn.context, {
		kind: "vendor",
		id: vendor,
		skill: "vendor_outreach",
	});
	const read = async (id: string) => {
		const response = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": claim_id,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "read", arguments: { source: `vendor:${id}` } },
				}),
			},
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		assert.equal(response.status, 200);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	assert.equal(await read(unrelated), null);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		hold as (
			insert into do_not_contact (party_id, reason) select $1, 'Example hold' from stamp
		), note as (
			insert into activity (kind, happened_at, summary)
			select 'note', now(), 'Example relationship note' from stamp returning id
		)
		insert into activity_about (activity_id, party_id) select id, $2 from note`,
		[held, vendor],
	);
	assert.partialDeepStrictEqual(await read(vendor), {
		ref: { kind: "vendor", id: vendor },
		eligible_contacts: [
			{
				contact_id: free,
				name: "Example Second",
				email: "second@example.test",
			},
		],
		activity: [{ summary: "Example relationship note" }],
	});
	assert.equal(
		(await send(chatPath(conversation_id), 200)).turns[0]?.id,
		turn.id,
	);
});

test("Doc vendor and deal tour migrations preserve saved sessions and match fresh storage on rerun", async () => {
	const prior = copyTest();
	await prior.setup();
	try {
		await prior.db.query(
			"drop function vendor_outreach_session(uuid); drop table doc_skill_session",
		);
		await prior.db.query(await readSchema("add-doc-skill-sessions.sql"));
		const [partner, deal, chat] = [randomUUID(), randomUUID(), randomUUID()];
		await prior.db.query(`begin; set local engine.job = 'old_system';
			insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
			insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${partner}');
			insert into doc_conversation (id, owner_user_id) values ('${chat}', '${partner}');
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
				values ('${chat}', '${partner}', 1, gen_random_uuid(), 'example', 'Example request', 'answered', '{"kind":"answer"}');
			insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id, completed_position, completed_at)
				values ('${chat}', '${partner}', 'compare_lois', '${deal}', 1, '2026-11-29T18:00:00Z');
			commit;`);
		const migration = await readSchema("add-doc-vendor-outreach.sql");
		await prior.db.query(migration);
		await prior.db.query(migration);
		const catalog = (database: typeof db) =>
			database.query<{ name: string; definition: string }>(`
			select a.attname as name,
				concat_ws(':', format_type(a.atttypid, a.atttypmod), a.attnotnull,
					pg_get_expr(d.adbin, d.adrelid), a.attacl) as definition
			from pg_attribute a left join pg_attrdef d on (d.adrelid, d.adnum) = (a.attrelid, a.attnum)
			where a.attrelid = 'next.doc_skill_session'::regclass and a.attnum > 0 and not a.attisdropped
			union all
			select conname, pg_get_constraintdef(oid) from pg_constraint
			where conrelid = 'next.doc_skill_session'::regclass
			union all
			select policyname, concat_ws(':', roles, qual, with_check) from pg_policies
			where schemaname = 'next' and tablename = 'doc_skill_session'
			union all
			select relname, concat_ws(':', relacl, relrowsecurity) from pg_class
			where oid = 'next.doc_skill_session'::regclass
			union all
			select proname, concat_ws(':', pg_get_functiondef(oid), proacl) from pg_proc
			where oid = 'next.vendor_outreach_session(uuid)'::regprocedure
			order by name, definition
		`);
		const fresh = (await catalog(db)).rows.map((entry) =>
			entry.name === "doc_skill_session_record"
				? {
						...entry,
						definition: entry.definition.replace(", 'presentation'::text", ""),
					}
				: entry,
		);
		assert.deepEqual(
			(await catalog(prior.db)).rows,
			fresh.map((entry) =>
				entry.name === "doc_skill_session_record"
					? {
							...entry,
							definition: entry.definition.replace(", 'catch_me_up'::text", ""),
						}
					: entry,
			),
		);
		const { rows } = await prior.db.query(`
			select conversation_id, deal_id, vendor_id, completed_position, completed_at::text
			from doc_skill_session
		`);
		assert.deepEqual(rows, [
			{
				conversation_id: chat,
				deal_id: deal,
				vendor_id: null,
				completed_position: 1,
				completed_at: "2026-11-29 18:00:00+00",
			},
		]);
		const tourMigration = await readSchema("add-doc-deal-tours.sql");
		await prior.db.query(tourMigration);
		assert.deepEqual((await catalog(prior.db)).rows, fresh);
		await prior.db.query(`with chat as (
			insert into doc_conversation (owner_user_id) values ('${partner}') returning id
		)
		insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id)
			select id, '${partner}', 'catch_me_up', '${deal}' from chat`);
		const sessions = () =>
			prior.db.query(
				"select * from doc_skill_session order by conversation_id",
			);
		const populated = (await sessions()).rows;
		await prior.db.query(tourMigration);
		assert.deepEqual((await catalog(prior.db)).rows, fresh);
		assert.deepEqual((await sessions()).rows, populated);
		for (const database of [db, prior.db]) {
			const {
				rows: [access],
			} = await database.query(`
				select has_function_privilege('engine_reader', 'next.vendor_outreach_session(uuid)', 'execute') as read_status,
					has_table_privilege('engine_reader', 'next.doc_skill_session', 'select') as read_sessions,
					has_table_privilege('engine_reader', 'next.doc_turn', 'select') as read_turns,
					has_table_privilege('engine_reader', 'next.doc_conversation', 'select') as read_chats
			`);
			assert.deepEqual(access, {
				read_status: true,
				read_sessions: false,
				read_turns: false,
				read_chats: false,
			});
		}
	} finally {
		await prior.cleanup();
	}
});

async function newDocEmail(
	send: ReturnType<typeof client>,
	target: { kind: string; id: string; skill: string },
) {
	const { conversation_id } = await send(
		`/skill-sessions/${target.kind}/${target.id}/${target.skill}` as const,
		200,
		{ idempotency_key: randomUUID() },
	);
	assert.ok(conversation_id);
	const credential = await issue(owner);
	const { claim_id, turn } = await claim(credential);
	const call = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "read",
					arguments: { source: `${target.kind}:${target.id}` },
				},
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(call.status, 200);
	const result = await complete(credential, {
		claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Review this draft.",
			sources: [`${target.kind}:${target.id}`],
			proposal: {
				kind: "new_email",
				source: `${target.kind}:${target.id}`,
				recipients: ["initial@example.test"],
				subject: "Initial subject",
				body: "Initial body",
			},
		},
	});
	assert.equal(result.status, 204, await result.text());
	const path = `/email-drafts/${turn.id}` as const;
	const read = async () => docEmailCard.parse(await send(path, 200));
	return { conversation_id, credential, path, read, id: turn.id };
}

for (const captureFirst of [true, false]) {
	test(`Doc email retains edits and reconciles exact copies ${captureFirst ? "capture first" : "binding first"}`, async () => {
		const send = client();
		const deal = await sharedDeal(`Example Draft Destination ${captureFirst}`);
		const { path, read, conversation_id, credential, id } = await newDocEmail(
			send,
			{
				...deal.ref,
				skill: "requirement_email",
			},
		);
		const first = await read();
		assert.equal(first.version, 1);
		assert.deepEqual(first.copies, []);
		if (captureFirst) {
			await db.query("begin; set local role engine");
			try {
				await db.query("select set_config('engine.user_id', $1, true)", [
					owner,
				]);
				await db.query(
					"update doc_email_draft set version = version + 1, approval_id = $2 where id = $1",
					[id, randomUUID()],
				);
				await assert.rejects(
					db.query("set constraints doc_email_approval_copies immediate"),
					{
						constraint: "doc_email_approval_copies",
					},
				);
			} finally {
				await db.query("rollback");
			}
		}
		const edited = docEmailCard.parse(
			await send(`${path}/edit`, 200, {
				idempotency_key: randomUUID(),
				version: first.version,
				...docEmailValues,
			}),
		);
		const playbook_choice = { item_id: randomUUID(), version: 1 };
		await send("/turns", 202, {
			idempotency_key: randomUUID(),
			conversation_id,
			question: "Change only the subject.",
			context: {
				...deal.ref,
				skill: "requirement_email",
				playbook_choice,
				email_revision: {
					draft_id: id,
					version: edited.version,
					fields: ["subject"],
				},
			},
		});
		const revision = await claim(credential);
		assert.partialDeepStrictEqual(revision.turn.context, {
			playbook_choice,
			email_revision: { ...docEmailValues },
		});
		const revisedSubject = "Revised subject";
		const answer = (proposal: object) =>
			complete(credential, {
				claim_id: revision.claim_id,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "I revised the subject.",
					sources: [],
					proposal,
				},
			});
		assert.equal(
			(
				await answer({
					kind: "new_email_revision",
					subject: revisedSubject,
					body: "Overwrite",
				})
			).status,
			422,
		);
		assert.equal(
			(await answer({ kind: "new_email_revision", subject: revisedSubject }))
				.status,
			204,
		);
		let revised = await read();
		assert.partialDeepStrictEqual(revised, {
			...docEmailValues,
			subject: revisedSubject,
		});
		assert.equal(revised.version, edited.version + 1);
		if (captureFirst) {
			await send("/turns", 202, {
				idempotency_key: randomUUID(),
				conversation_id,
				question: "Revise the subject again.",
				context: {
					...deal.ref,
					skill: "requirement_email",
					email_revision: {
						draft_id: id,
						version: revised.version,
						fields: ["subject"],
					},
				},
			});
			const oldRevision = await claim(credential);
			revised = docEmailCard.parse(
				await send(`${path}/edit`, 200, {
					idempotency_key: randomUUID(),
					version: revised.version,
					body: docEmailValues.body,
				}),
			);
			const result = await complete(credential, {
				claim_id: oldRevision.claim_id,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "Old revision",
					sources: [],
					proposal: { kind: "new_email_revision", subject: "Stale subject" },
				},
			});
			assert.equal(result.status, 204);
			assert.deepEqual(await read(), revised);
		}

		assert.deepEqual(
			(await docEmailJob("/doc-email-releases", 200)).releases,
			[],
		);

		const approval = {
			cc: docPartnerCc,
			idempotency_key: randomUUID(),
			version: revised.version,
			...docEmailValues,
			subject: revisedSubject,
		};
		await client("dell")(path, 404);
		await client("dell")(`${path}/approval`, 404, approval);
		await send(`${path}/approval`, 409, {
			...approval,
			version: edited.version,
		});
		const approved = docEmailCard.parse(
			await send(`${path}/approval`, 200, approval),
		);
		assert.partialDeepStrictEqual(
			await send(`${path}/approval`, 200, approval),
			approved,
		);
		assert.deepEqual(
			approved.copies.map(({ recipient, outcome }) => [recipient, outcome]),
			docEmailValues.recipients.map((recipient) => [recipient, "pending"]),
		);
		assert.deepEqual(
			(await docEmailJob("/reply-draft-releases", 200)).releases,
			[],
		);
		assert.equal(
			z
				.array(z.unknown())
				.parse((await docEmailJob("/doc-email-releases", 200)).releases).length,
			3,
		);

		const [confirmed, pending, failed] = approved.copies;
		assert.ok(confirmed && pending && failed);
		const prepare = async (copy: typeof confirmed) => {
			const base = `/reply-drafts/${copy.draft_id}`;
			const { version } = copy;
			const lease = await docEmailJob(`${base}/claim`, 200, { version });
			assert.partialDeepStrictEqual(lease.manifest, {
				kind: "doc_new_email",
				to: copy.recipient,
				subject: revisedSubject,
				body: docEmailValues.body,
				mailbox_user_id: owner,
				approval_id: approval.idempotency_key,
			});
			const attempt_id = randomUUID();
			const args = {
				version,
				attempt_id,
				claim_token: lease.claim_token,
				manifest_sha256: lease.manifest_sha256,
			};
			return { base, version, attempt_id, args };
		};
		const one = await prepare(confirmed);
		assert.equal(
			(await docEmailJob(`${one.base}/dispatch`, 200, one.args)).granted,
			true,
		);
		assert.equal(
			(await docEmailJob(`${one.base}/dispatch`, 200, one.args)).granted,
			false,
		);
		const binding_id = randomUUID();
		const bind = () =>
			docEmailJob(`${one.base}/binding`, 200, {
				version: one.version,
				attempt_id: one.attempt_id,
				binding_id,
			});
		const capture = (binding: string | null, mailbox = "joe") =>
			docEmailJob(
				"/activities",
				201,
				{
					kind: "email",
					happened_at: "2026-01-01T12:00:00Z",
					about: binding && mailbox === "joe" ? [] : [{ deal_id: deal.ref.id }],
					email: {
						message_id: `<${randomUUID()}@example.test>`,
						sender: "sender@example.test",
						subject: revisedSubject,
						body: docEmailValues.body,
						recipients: [
							{ address: confirmed.recipient, kind: "to" },
							{ kind: "cc", address: docPartnerCc },
						],
						sent_capture: {
							sent_item_id: randomUUID(),
							binding_id: binding,
							sent_at: "2026-01-01T12:00:00Z",
						},
					},
				},
				mailbox,
			);
		await capture(null);
		await capture(binding_id, "dell");
		assert.equal((await read()).copies[0]?.outcome, "pending");
		if (!captureFirst) await bind();
		const captureResult = await capture(binding_id);
		const activity = z.uuid().parse(captureResult.activity_id);
		if (captureFirst) {
			assert.equal((await read()).copies[0]?.outcome, "pending");
			await bind();
		}
		assert.deepEqual(
			(
				await db.query(
					"select deal_id from activity_about where activity_id = $1",
					[activity],
				)
			).rows,
			[{ deal_id: deal.ref.id }],
		);
		const readFiledOnDeal = (mailbox: string) =>
			nextTransaction(connectionString, "read", async (tx) => {
				await sql`select set_config('engine.user_id', ${mailbox}, true)`.execute(
					tx,
				);
				const page = await readNextDealDetail(tx, deal.ref.id, mailbox);
				assert.ok("correspondence" in page);
				return page.correspondence.find(
					({ activity_id }) => activity_id === activity,
				);
			});
		assert.partialDeepStrictEqual(await readFiledOnDeal(owner), {
			send_outcome: {
				outcome: "confirmed_sent",
				draft_id: confirmed.draft_id,
				email_activity_id: activity,
			},
		});
		const shared = await readFiledOnDeal(other);
		assert.ok(shared);
		assert.equal(Object.hasOwn(shared, "send_outcome"), false);
		await client("dell")(`/conversations/${conversation_id}`, 404);

		const two = await prepare(pending);
		await docEmailJob(`${two.base}/dispatch`, 200, two.args);
		await docEmailJob(`${two.base}/failure`, 200, {
			version: two.version,
			attempt_id: two.attempt_id,
			kind: "delivery_report",
		});
		const three = await prepare(failed);
		if (!captureFirst)
			await docEmailJob(`${three.base}/dispatch`, 200, three.args);
		const failure = {
			...three.args,
			kind: "not_submitted",
			reason: "Example transport abort",
			failed_at: "2026-01-01T12:00:00Z",
		};
		const { manifest_sha256: _digest, ...proof } = failure;
		await docEmailJob(`${three.base}/failure`, 200, proof);
		const visible = await send(`/conversations/${conversation_id}`, 200);
		const finished = docEmailCard.parse(visible.turns[0]?.email_draft);
		assert.deepEqual(
			finished.copies.map((copy) => [
				copy.outcome,
				copy.retry_eligible,
				copy.email_activity_id,
			]),
			[
				["confirmed_sent", false, activity],
				["pending", false, null],
				["failed", true, null],
			],
		);
		const retry = {
			idempotency_key: randomUUID(),
			version: three.version,
			previous_attempt_id: three.attempt_id,
			attempt_id: randomUUID(),
		};
		await send(`${three.base}/retry`, 200, retry);
		await send(`${three.base}/retry`, 200, {
			...retry,
			idempotency_key: randomUUID(),
		});
		await docEmailJob(`${three.base}/failure`, 409, proof);
		assert.deepEqual(
			(await read()).copies.map(({ outcome, attempt_id }) => [
				outcome,
				attempt_id,
			]),
			[
				["confirmed_sent", one.attempt_id],
				["pending", two.attempt_id],
				["pending", retry.attempt_id],
			],
		);
		assert.deepEqual(
			(
				await db.query(
					"select kind from home_update where doc_conversation_id = $1",
					[conversation_id],
				)
			).rows,
			[],
		);
		await capture(binding_id);
		assert.partialDeepStrictEqual((await read()).copies[0], {
			outcome: "pending",
			retry_eligible: false,
			email_activity_id: null,
		});
		assert.equal(await readFiledOnDeal(other), undefined);
	});
}

test("a follow-up in a preserved outreach chat uses the surviving vendor", async () => {
	const send = client();
	const { vendor: duplicate } = await exampleOutreachVendor();
	const { vendor: survivor } = await exampleOutreachVendor();
	const historical = {
		kind: "vendor",
		id: duplicate,
		skill: "vendor_outreach",
	};
	const { conversation_id, path } = await newDocEmail(send, historical);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		select merge_party($1, $2) from stamp`,
		[duplicate, survivor],
	);

	const { turn } = await send("/turns", 202, {
		conversation_id,
		idempotency_key: randomUUID(),
		question: "What other contact details are on file?",
	});
	assert.deepEqual(turn.context, { ...historical, id: survivor });
	const chat = await send(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(chat.turns[0]?.context, historical);
	assert.partialDeepStrictEqual(await send(path, 200), {
		target_kind: "vendor",
		target_id: duplicate,
	});
});

test("vendor outreach gives one result on Sent and keeps dated Done through a second opinion and standing job", async () => {
	const send = client();
	const address = "outreach@example.test";
	const { vendor } = await exampleOutreachVendor(address);
	const { conversation_id, read, path, id, credential } = await newDocEmail(
		send,
		{
			kind: "vendor",
			id: vendor,
			skill: "vendor_outreach",
		},
	);
	const session = () =>
		send(`/skill-sessions/vendor/${vendor}/vendor_outreach`, 200);
	const vendorStatus = () =>
		nextTransaction(connectionString, "read", async (tx) => {
			await sql`set local role engine_reader`.execute(tx);
			await sql`select set_config('engine.user_id', ${owner}, true)`.execute(
				tx,
			);
			const { rows } =
				await sql`select * from next.vendor_outreach_session(${vendor})`.execute(
					tx,
				);
			return rows;
		});
	const events = () =>
		db
			.query(
				"select kind from home_update join doc_skill_push_event using (user_id, event_key) where doc_conversation_id = $1",
				[conversation_id],
			)
			.then(({ rows }) => rows);
	assert.deepEqual(await events(), []);
	const draft = await read();
	const approved = docEmailCard.parse(
		await send(`${path}/approval`, 200, {
			cc: docPartnerCc,
			idempotency_key: randomUUID(),
			version: draft.version,
			subject: draft.subject,
			body: draft.body,
			recipients: [address],
		}),
	);
	const copy = approved.copies[0];
	assert.ok(copy);
	const base = `/reply-drafts/${copy.draft_id}`;
	const { version } = copy;
	const lease = await docEmailJob(`${base}/claim`, 200, { version });
	const attempt_id = randomUUID();
	const binding_id = randomUUID();
	await docEmailJob(`${base}/dispatch`, 200, {
		version,
		attempt_id,
		claim_token: lease.claim_token,
		manifest_sha256: lease.manifest_sha256,
	});
	await docEmailJob(`${base}/binding`, 200, {
		version,
		attempt_id,
		binding_id,
	});
	assert.partialDeepStrictEqual(await session(), {
		state: "needs_input",
		completed_at: null,
	});
	assert.deepEqual(await events(), []);
	const capture = () =>
		docEmailJob("/activities", 201, {
			kind: "email",
			happened_at: "2026-01-01T12:00:00Z",
			about: [],
			email: {
				message_id: `<${randomUUID()}@example.test>`,
				sender: "sender@example.test",
				subject: draft.subject,
				body: draft.body,
				recipients: [
					{ address, kind: "to" },
					{ kind: "cc", address: docPartnerCc },
				],
				sent_capture: {
					sent_item_id: randomUUID(),
					binding_id,
					sent_at: "2026-01-01T12:00:00Z",
				},
			},
		});
	await capture();
	assert.deepEqual(await events(), [{ kind: "doc_skill_result" }]);
	const done = await session();
	assert.equal(done.state, "done");
	assert.ok(
		done.completed_at && Number.isFinite(Date.parse(done.completed_at)),
	);
	assert.deepEqual(await vendorStatus(), [
		{ state: "done", completed_at: done.completed_at, conversation_id },
	]);
	assert.equal((await pollOpinionMac(credential)).status, 204);
	const opinion = await send(`/turns/${id}/second-opinion`, 202, {
		idempotency_key: randomUUID(),
		model: secondOpinion,
	});
	const second = await claimOpinion(credential);
	assert.equal(second.turn.id, opinion.turn.id);
	assert.equal(
		(
			await complete(credential, {
				claim_id: second.claim_id,
				provider: second.run_with.provider,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "Example second opinion.",
					sources: [],
				},
			})
		).status,
		204,
	);
	assert.deepEqual(await vendorStatus(), [
		{ state: "done", completed_at: done.completed_at, conversation_id },
	]);
	const jobs = docClientRequest();
	const savedJob = await jobs("/standing-jobs", {
		instruction: "Review the fictional agenda",
		schedule: { kind: "once", start_on: "2090-03-02", start_time: "08:30" },
		destination: { kind: "existing_chat", conversation_id },
		paused: true,
	});
	assert.equal(savedJob.status, 201);
	const { job } = await savedJob.json<{ job: { id: string } }>();
	const run = await jobs(`/standing-jobs/${job.id}/run-now`, {
		idempotency_key: randomUUID(),
	});
	assert.equal(run.status, 202);
	const standing = await claim(credential);
	assert.equal(standing.conversation_id, conversation_id);
	assert.deepEqual(standing.turn.context, { standing_job: true });
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: standing.claim_id,
				answer: { kind: "answer", text: "The agenda is current.", sources: [] },
			})
		).status,
		204,
	);
	assert.deepEqual(await events(), [{ kind: "doc_skill_result" }]);
	assert.partialDeepStrictEqual(await session(), {
		state: "done",
		completed_at: done.completed_at,
	});
	assert.deepEqual(await vendorStatus(), [
		{ state: "done", completed_at: done.completed_at, conversation_id },
	]);
	await assert.rejects(
		db.query(
			`with stamp as (select set_config('engine.user_id', $1::uuid::text, true))
			insert into home_update (user_id, vendor_id, doc_conversation_id, doc_turn_id, event_key, kind, what)
			select $1, $2, $3, $4, $4, 'doc_skill_result', 'Example result' from stamp`,
			[owner, vendor, conversation_id, standing.turn.id],
		),
		{ code: "23514", constraint: "home_update_doc_event" },
	);
	await capture();
	assert.deepEqual(await events(), [{ kind: "doc_skill_result" }]);
	assert.partialDeepStrictEqual(await session(), {
		state: "needs_input",
		completed_at: null,
	});
	assert.deepEqual(await vendorStatus(), [
		{ state: "needs_input", completed_at: null, conversation_id },
	]);
});

test("the Doc email fence refuses a changed destination or a new contact hold", async () => {
	const send = client();
	for (const reason of ["destination_unavailable", "recipient_blocked"]) {
		const address = `${randomUUID()}@example.test`;
		const { vendor, free } = await exampleOutreachVendor(address);
		const { read, path } = await newDocEmail(send, {
			kind: "vendor",
			id: vendor,
			skill: "vendor_outreach",
		});
		const draft = await read();
		const approved = docEmailCard.parse(
			await send(`${path}/approval`, 200, {
				cc: docPartnerCc,
				idempotency_key: randomUUID(),
				version: draft.version,
				subject: draft.subject,
				body: draft.body,
				recipients: [address],
			}),
		);
		const copy = approved.copies[0];
		assert.ok(copy);
		const base = `/reply-drafts/${copy.draft_id}`;
		const { version } = copy;
		const lease = await docEmailJob(`${base}/claim`, 200, { version });
		if (reason === "recipient_blocked")
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				insert into do_not_contact (party_id, reason) select $1, 'Example new hold' from stamp`,
				[free],
			);
		else
			await db.query("delete from doc_skill_session where vendor_id = $1", [
				vendor,
			]);
		const refusal = await docEmailJob(`${base}/dispatch`, 409, {
			version,
			claim_token: lease.claim_token,
			manifest_sha256: lease.manifest_sha256,
			attempt_id: randomUUID(),
		});
		assert.equal(refusal.reason, reason);
		assert.partialDeepStrictEqual((await read()).copies[0], {
			outcome: "failed",
			retry_eligible: true,
			failure_reason:
				reason === "recipient_blocked" ? "Example new hold" : reason,
			refusal_reason: reason,
		});
		assert.partialDeepStrictEqual(
			await send(`/skill-sessions/vendor/${vendor}/vendor_outreach`, 200),
			{
				state: reason === "recipient_blocked" ? "needs_input" : "idle",
				completed_at: null,
			},
		);
	}
});

for (const step of ["approval", "dispatch"]) {
	test(`a hidden employer blocks company-vendor email ${step} without exposing its hold reason`, async (t) => {
		const send = client();
		const address = `${randomUUID()}@example.test`;
		const { vendor, free } = await exampleOutreachVendor(address);
		const employer = randomUUID();
		const hold = "Synthetic affiliated employer hold.";
		await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${employer}', 'company', 'Example Employer');
		insert into party_company (person_id, company_id) values ('${free}', '${employer}');
		commit;`);
		await db.query(`alter table party enable row level security;
		create policy synthetic_employer_visibility on party for select to engine, engine_reader
		using (id <> '${employer}'::uuid)`);
		t.after(() =>
			db.query(
				"drop policy synthetic_employer_visibility on party; alter table party disable row level security",
			),
		);
		const addHold = () =>
			db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into do_not_contact (party_id, reason) select $1, $2 from stamp`,
				[employer, hold],
			);
		const { read, path } = await newDocEmail(send, {
			kind: "vendor",
			id: vendor,
			skill: "vendor_outreach",
		});
		const draft = await read();
		const approve = (status: number) =>
			send(`${path}/approval`, status, {
				cc: docPartnerCc,
				idempotency_key: randomUUID(),
				version: draft.version,
				subject: draft.subject,
				body: draft.body,
				recipients: [address],
			});
		const blocked = {
			error: "draft_changed",
			reason: "recipient_blocked",
			hold_reason: null,
		};
		if (step === "approval") {
			await addHold();
			assert.partialDeepStrictEqual(await approve(409), blocked);
			assert.deepEqual(await read(), { ...draft, copies: [] });
			return;
		}
		const [copy] = docEmailCard.parse(await approve(200)).copies;
		assert.ok(copy);
		const base = `/reply-drafts/${copy.draft_id}`;
		const { version } = copy;
		const lease = await docEmailJob(`${base}/claim`, 200, { version });
		await addHold();
		assert.partialDeepStrictEqual(
			await docEmailJob(`${base}/dispatch`, 409, {
				version,
				claim_token: lease.claim_token,
				manifest_sha256: lease.manifest_sha256,
				attempt_id: randomUUID(),
			}),
			blocked,
		);
		assert.partialDeepStrictEqual((await read()).copies[0], {
			outcome: "failed",
			failure_reason: "recipient_blocked",
			refusal_reason: "recipient_blocked",
		});
	});
}

async function skillTool(
	credential: string,
	claim_id: string,
	name: string,
	args: object,
	bindings: object = {},
) {
	const response = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		},
		{
			DATABASE_WRITER: { connectionString },
			DATABASE: { connectionString },
			...bindings,
		},
	);
	assert.equal(response.status, 200);
	const { result } = await response.json<{
		result: { isError?: boolean; content: { text: string }[] };
	}>();
	assert.ok(!result.isError, JSON.stringify(result));
	return z.json().parse(JSON.parse(result.content[0]?.text ?? "null"));
}

test("Doc website reviews exact structured content and keeps the last good portal release", async () => {
	const deal = (await sharedDeal("Example Portal Deal")).ref.id;
	const clientId = await exampleClient("Example Portal Client");
	const property = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		grant select, insert on deal_client_website_revision, deal_client_website_property,
			deal_client_website_photo_approval to engine;
		grant update (published_at) on deal_client_website_revision to engine;
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${clientId}', 'client');
		insert into property (id, address) values ('${property}', '1 Example Avenue');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		commit;`);
	const credential = await issue(owner);
	const objects = new Map<string, Uint8Array>();
	let failPhoto = false;
	let racePhoto = false;
	const storageTransactions: number[] = [];
	const watch = async (key: string) => {
		if (key.startsWith("website-assets/") || key.startsWith("doc-skills/"))
			storageTransactions.push((await openTransactions()) ?? -1);
	};
	const bindings = {
		CLIENT_PORTAL_ORIGIN: "https://client.example.test",
		DEAL_DOCUMENTS: {
			async put(key: string, bytes: Uint8Array) {
				if (key.startsWith("website-assets/")) await watch(key);
				if (failPhoto && key.startsWith("website-assets/"))
					throw new Error("Example photo write failure");
				if (racePhoto && key.startsWith("website-assets/")) {
					racePhoto = false;
					await db.query(
						`insert into deal_client_website_revision (slug, revision)
						select slug, max(revision) + 1 from deal_client_website_revision
						where slug = $1 group by slug`,
						[slug],
					);
				}
				objects.set(key, Uint8Array.from(bytes));
				return {};
			},
			async get(key: string) {
				await watch(key);
				await rendezvous?.(key);
				const bytes = objects.get(key);
				return bytes ? { body: new Response(Buffer.from(bytes)).body } : null;
			},
			async delete(keys: string[]) {
				await watch(keys[0] ?? "");
				for (const key of keys) objects.delete(key);
			},
		},
	};
	let rendezvous: ((key: string) => Promise<void>) | undefined;
	// Holds each publish after its revision read until all of them have read it.
	const overlap = async (
		publishes: { turn: { id: string }; proposal: { sha256: string } }[],
		approve: (sha256: string) => object,
	) => {
		const keys = publishes.map(
			({ turn, proposal }) => `doc-skills/${turn.id}/${proposal.sha256}`,
		);
		const all = Promise.withResolvers<void>();
		let arrived = 0;
		rendezvous = async (key) => {
			if (!keys.includes(key)) return;
			if (++arrived === keys.length) all.resolve();
			await all.promise;
		};
		try {
			return await Promise.all(
				publishes.map(async ({ turn, proposal }) => {
					const response = await docClientRequest(
						"joe",
						connectionString,
						bindings,
					)(`/turns/${turn.id}/confirmation`, approve(proposal.sha256));
					return response.status;
				}),
			);
		} finally {
			rendezvous = undefined;
		}
	};
	const photoKeys = () =>
		[...objects.keys()].filter((object) =>
			object.startsWith("website-assets/"),
		);
	const slug = "example-portal";
	const session = `/skill-sessions/deal/${deal}/client_website` as const;
	const send = client("joe", connectionString, bindings);
	const stage = async (data: object) => {
		const { conversation_id } = await send(session, 200, {
			idempotency_key: randomUUID(),
			rerun: true,
		});
		const { claim_id, turn } = await claim(credential);
		const source = `deal:${deal}`;
		await skillTool(credential, claim_id, "read", { source }, bindings);
		const artifact = await skillTool(
			credential,
			claim_id,
			"stage_skill_result",
			data,
			bindings,
		);
		const proposal = z
			.object({
				kind: z.string(),
				sha256: z.string(),
				preview_href: z.string(),
			})
			.parse(artifact);
		const response = await complete(credential, {
			claim_id,
			kind: "answered",
			answer: {
				kind: "answer",
				text: "The preview is ready.",
				sources: [source],
				proposal: artifact,
			},
		});
		assert.equal(response.status, 204, await response.text());
		const path = proposal.preview_href.replace("/api/engine/doc", "");
		return {
			turn,
			proposal,
			conversation_id,
			preview: () => docClientRequest("joe", connectionString, bindings)(path),
			otherPreview: () =>
				docClientRequest("dell", connectionString, bindings)(path),
			confirm: (approval: object, status: number) =>
				send(`/turns/${turn.id}/confirmation`, status, approval),
		};
	};
	const approvalFor = (sha256: string) => ({
		idempotency_key: randomUUID(),
		edits: { kind: "website_publish", deal_id: deal, slug, sha256 },
	});
	const released = () =>
		db
			.query(
				`select p.revision, p.name from portal_release r
		 join deal_client_website_property p on (p.slug, p.revision) = (r.website_slug, r.website_revision)
		 where r.deal_id = $1 and r.kind = 'website_revision' and r.withdrawn_at is null`,
				[deal],
			)
			.then(({ rows }) => rows);
	const old = await stage({
		kind: "website_preview",
		slug,
		content_base64: Buffer.from("<h1>Private example</h1>").toString("base64"),
	});
	assert.equal(old.proposal.kind, "website_preview");
	assert.equal(await (await old.preview()).text(), "<h1>Private example</h1>");
	await old.confirm(approvalFor(old.proposal.sha256), 409);
	assert.deepEqual(await released(), []);

	const properties = [
		{
			property_id: property,
			name: "First <script>example</script>",
			address: "1 Example Avenue",
			rate: "12.00",
			size_sf: 1500,
			photo: {
				type: "image/png",
				content_base64:
					"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cWZkAAAAASUVORK5CYII=",
			},
		},
	];
	const first = await stage({ kind: "website_revision", slug, properties });
	assert.equal(first.proposal.kind, "website_publish");
	const staged = objects.get(
		`doc-skills/${first.turn.id}/${first.proposal.sha256}`,
	);
	assert.ok(staged);
	assert.equal(
		first.proposal.sha256,
		createHash("sha256").update(staged).digest("hex"),
	);
	const preview = await first.preview();
	assert.equal(preview.status, 200);
	assert.match(
		await preview.text(),
		/First &lt;script&gt;example&lt;\/script&gt;/,
	);
	assert.match(
		preview.headers.get("Content-Security-Policy") ?? "",
		/^sandbox;/,
	);
	assert.equal((await first.otherPreview()).status, 404);
	const approval = approvalFor(first.proposal.sha256);
	await first.confirm(
		{ ...approval, edits: { ...approval.edits, password: "unused" } },
		400,
	);
	await first.confirm(
		{ ...approval, edits: { ...approval.edits, sha256: "e".repeat(64) } },
		409,
	);
	await first.confirm(
		{ ...approval, edits: { ...approval.edits, slug: "other-example" } },
		409,
	);
	assert.deepEqual(await released(), []);

	storageTransactions.length = 0;
	const saved = await first.confirm(approval, 200);
	assert.deepEqual(
		storageTransactions,
		[0, 0],
		"the publish reads the revision and writes its photo outside a transaction",
	);
	const receipt = z
		.object({ kind: z.string(), deal_id: z.uuid(), client_portal_url: z.url() })
		.parse(saved.result);
	assert.equal(receipt.kind, "website_publish");
	assert.equal(receipt.deal_id, deal);
	assert.match(
		receipt.client_portal_url,
		/^https:\/\/client\.example\.test\/w\/[\da-f-]{36}$/,
	);
	assert.deepEqual(await first.confirm(approval, 200), {
		...saved,
		replayed: true,
	});
	assert.deepEqual(await released(), [
		{ revision: 1, name: properties[0]?.name },
	]);
	const {
		rows: [registration],
	} = await db.query(
		"select disabled_at is not null as disabled, password_hash <> public.crypt('test', password_hash) as unmatchable from deal_client_website where slug = $1",
		[slug],
	);
	assert.deepEqual(registration, { disabled: true, unmatchable: true });
	const [firstPhoto] = photoKeys();
	assert.match(firstPhoto ?? "", new RegExp(`^website-assets/${slug}/1/`));
	assert.equal(photoKeys().length, 1);

	const second = await stage({
		kind: "website_revision",
		slug,
		properties: properties.map((row) => ({ ...row, name: "New example" })),
	});
	const replace = approvalFor(second.proposal.sha256);
	failPhoto = true;
	await second.confirm(replace, 503);
	assert.deepEqual(await released(), [
		{ revision: 1, name: properties[0]?.name },
	]);
	failPhoto = false;
	racePhoto = true;
	await second.confirm(replace, 409);
	assert.deepEqual(
		photoKeys(),
		[firstPhoto],
		"a photo staged for a revision another save took is removed",
	);
	await db.query(
		"delete from deal_client_website_revision where slug = $1 and revision = 2",
		[slug],
	);
	await db.query(`
		create function reject_example_photo() returns trigger language plpgsql as
		$$ begin raise exception 'Example commit failure'; end $$;
		create constraint trigger reject_example_photo after insert on deal_client_website_photo_approval
			deferrable initially deferred for each row execute function reject_example_photo();
	`);
	await second.confirm(replace, 503);
	await db.query(`
		drop trigger reject_example_photo on deal_client_website_photo_approval;
		drop function reject_example_photo();
	`);
	assert.deepEqual(
		photoKeys(),
		[firstPhoto],
		"a failed save removes the photo it staged",
	);
	assert.deepEqual(await released(), [
		{ revision: 1, name: properties[0]?.name },
	]);
	const replaced = await second.confirm(replace, 200);
	assert.deepEqual(replaced.result, saved.result);
	assert.deepEqual(await released(), [{ revision: 2, name: "New example" }]);

	const samePhoto = [];
	for (const name of ["Racing example A", "Racing example B"])
		samePhoto.push(
			await stage({
				kind: "website_revision",
				slug,
				properties: [{ ...properties[0], name }],
			}),
		);
	assert.deepEqual(
		(await overlap(samePhoto, approvalFor)).sort(),
		[200, 409],
		"two publishes of one revision commit once",
	);
	const {
		rows: [winner],
	} = await db.query<{ photo_url: string }>(
		`select photo.photo_url from portal_release r
		join deal_client_website_photo_approval photo
			on (photo.slug, photo.revision) = (r.website_slug, r.website_revision)
		where r.deal_id = $1 and r.kind = 'website_revision' and r.withdrawn_at is null`,
		[deal],
	);
	assert.ok(winner);
	assert.ok(
		objects.has(winner.photo_url.slice(1)),
		"the losing publish keeps the winning release's photo",
	);
	assert.deepEqual(
		photoKeys().filter((key) => key.startsWith(`website-assets/${slug}/3/`)),
		[winner.photo_url.slice(1)],
	);

	const photoFree = [];
	for (const name of ["Plain example A", "Plain example B"])
		photoFree.push(
			await stage({
				kind: "website_revision",
				slug,
				properties: [{ ...properties[0], name, photo: undefined }],
			}),
		);
	assert.deepEqual(
		(await overlap(photoFree, approvalFor)).sort(),
		[200, 409],
		"a stale photo-free publish does not replace the newer release",
	);
	assert.deepEqual(
		(await released()).map(({ revision }) => revision),
		[4],
	);
});

test("both record skills file the edited D-D3 email only on the exact named record", async () => {
	const send = client();
	const deal = await sharedDeal("Example Exact Email");
	const dealNeighbor = { ref: { kind: "deal", id: randomUUID() } };
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase values ('closed', 'Closed') on conflict do nothing;
		insert into deal (id, name, owner_user_id) values ('${dealNeighbor.ref.id}', 'Example Exact Email', '${other}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealNeighbor.ref.id}', '2026-01-01', 'closed');
		commit;`);
	const lead = await exampleLead("Example Exact Outreach", "person");
	const leadNeighbor = await exampleLead("Example Exact Outreach", "person");
	for (const [target, neighbor, skill, field] of [
		[deal.ref, dealNeighbor.ref, "requirement_email", "deal_id"],
		[lead.ref, leadNeighbor.ref, "lead_outreach", "party_id"],
	] as const) {
		const { path, read } = await newDocEmail(send, { ...target, skill });
		const version = (await read()).version;
		const values = {
			recipients: [`${skill}@example.test`],
			subject: `Edited ${skill}`,
			body: "Edited synthetic content.",
		};
		const approval = {
			idempotency_key: randomUUID(),
			version,
			cc: docPartnerCc,
			...values,
		};
		const approved = docEmailCard.parse(
			await send(`${path}/approval`, 200, approval),
		);
		assert.partialDeepStrictEqual(approved, values);
		assert.partialDeepStrictEqual(
			await send(`${path}/approval`, 200, approval),
			{ ...approved, replayed: true },
		);
		const copy = approved.copies[0];
		assert.ok(copy);
		const base = `/reply-drafts/${copy.draft_id}`;
		const lease = await docEmailJob(`${base}/claim`, 200, {
			version: copy.version,
		});
		assert.partialDeepStrictEqual(lease.manifest, {
			to: values.recipients[0],
			subject: values.subject,
			body: values.body,
		});
		const attempt_id = randomUUID();
		const binding_id = randomUUID();
		await docEmailJob(`${base}/dispatch`, 200, {
			version: copy.version,
			attempt_id,
			claim_token: lease.claim_token,
			manifest_sha256: lease.manifest_sha256,
		});
		await docEmailJob(`${base}/binding`, 200, {
			version: copy.version,
			attempt_id,
			binding_id,
		});
		const intake = await docEmailJob("/activities", 201, {
			kind: "email",
			happened_at: "2026-01-01T12:00:00Z",
			about: [],
			email: {
				message_id: `<${randomUUID()}@example.test>`,
				sender: "sender@example.test",
				subject: values.subject,
				body: values.body,
				recipients: [
					{ kind: "to", address: values.recipients[0] },
					{ kind: "cc", address: docPartnerCc },
				],
				sent_capture: {
					sent_item_id: randomUUID(),
					binding_id,
					sent_at: "2026-01-01T12:00:00Z",
				},
			},
		});
		const id = z.uuid().parse(intake.activity_id);
		assert.deepEqual(
			(
				await db.query(
					"select deal_id, party_id from activity_about where activity_id = $1",
					[id],
				)
			).rows,
			[{ deal_id: null, party_id: null, [field]: target.id }],
		);
		const getActivity = (record: typeof target) =>
			nextTransaction(connectionString, "read", async (tx) => {
				await sql`select set_config('engine.user_id', ${owner}, true)`.execute(
					tx,
				);
				if (record.kind === "deal") {
					const page = await readNextDealDetail(tx, record.id, owner);
					assert.ok("correspondence" in page);
					return page.correspondence.find(
						({ activity_id }) => activity_id === id,
					);
				}
				const page = await readNextLeadDetail(tx, record.id, {
					correspondence: null,
					stageHistory: null,
				});
				assert.ok("detail" in page && page.detail);
				return page.detail.correspondence.find((entry) => entry.id === id);
			});
		assert.ok(await getActivity(target));
		assert.equal(await getActivity(neighbor), undefined);
		assert.partialDeepStrictEqual((await read()).copies[0], {
			outcome: "confirmed_sent",
			email_activity_id: id,
		});
		await send(
			`/skill-sessions/${target.kind}/${target.id}/${skill}`,
			200,
		).then((result) => assert.equal(result.state, "done"));
	}
});

const childJobView = z.object({
	id: z.uuid(),
	lead_id: z.uuid(),
	parent_turn_id: z.uuid(),
	conversation_id: z.uuid(),
	queue_position: z.number(),
	prompt: z.string(),
	state: z.string(),
	question: z.object({ id: z.uuid(), text: z.string() }).nullable(),
	result: z.object({ text: z.string(), href: z.string() }).nullable(),
	retry_of: z.uuid().nullable(),
});

const childJobClaim = z.object({
	kind: z.literal("lead_child"),
	claim_id: z.uuid(),
	job: z.object({ id: z.uuid(), lead_id: z.uuid(), prompt: z.string() }),
	lead: z.object({ source: z.object({ ref: z.object({ id: z.uuid() }) }) }),
	preference_details: z.array(z.object({ key: z.string(), value: z.string() })),
});

async function childRequest(
	path: string,
	status: number,
	body?: object,
	user = "joe",
) {
	const response = await docClientRequest(user)(path, body);
	const raw = await response.text();
	assert.equal(response.status, status, raw);
	return JSON.parse(raw) as unknown;
}

async function startChildJobs(count: number) {
	const parent = await askDoc();
	const leads = [];
	for (let i = 0; i < count; i++) {
		leads.push(
			(await exampleLead(i < 2 ? "Example Twin" : `Example Lead ${i}`)).ref.id,
		);
	}
	const path = `/conversations/${parent.conversation_id}/turns/${parent.turn.id}/child-jobs`;
	const jobs = leads.map((lead_id, i) => ({
		idempotency_key: randomUUID(),
		lead_id,
		prompt: `Review lead ${i + 1}`,
	}));
	return { parent, path, leads, jobs };
}

async function claimChild(credential: string) {
	const response = await poll(credential, "ready", "lead_children");
	assert.equal(response.status, 200);
	return childJobClaim.parse(await response.json());
}

const childPath = (id: string) => `/child-jobs/${id}`;

test("the stamped engine role cannot start three Doc child jobs in one update", async () => {
	const { path, jobs } = await startChildJobs(3);
	await childRequest(path, 202, { jobs });
	await db.query("begin; set local role engine");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		const start = (slots = "") =>
			db.query(
				`update doc_child_job set state = 'working',
					claim_id = gen_random_uuid(), claim_until = 'infinity'${slots}
				where owner_user_id = $1 and state = 'queued'`,
				[owner],
			);
		await db.query("savepoint attempt");
		await assert.rejects(start(), {
			code: "23514",
			constraint: "doc_child_job_working_has_slot",
		});
		await db.query("rollback to savepoint attempt");
		await assert.rejects(start(", working_slot = queue_position"), {
			code: "23514",
			constraint: "doc_child_job_working_slot_check",
		});
		await db.query("rollback to savepoint attempt");
		await assert.rejects(start(", working_slot = least(queue_position, 2)"), {
			code: "23505",
			constraint: "doc_child_job_working_slot",
		});
	} finally {
		await db.query("rollback");
	}
});

test("Doc child reads expire working claims and allow retry without another poll", async () => {
	const { parent, path, jobs } = await startChildJobs(2);
	await childRequest(path, 202, { jobs });
	const credential = await issue(owner);
	await claim(credential);
	const first = await claimChild(credential);
	const second = await claimChild(credential);
	const expireChild = (id: string) =>
		db.query(
			"update doc_child_job set claim_until = '-infinity' where id = $1",
			[id],
		);

	await expireChild(first.job.id);
	const chat = z
		.object({ child_jobs: z.array(childJobView) })
		.parse(await childRequest(`/conversations/${parent.conversation_id}`, 200));
	await expireChild(second.job.id);
	const detail = childJobView.parse(
		await childRequest(childPath(second.job.id), 200),
	);
	assert.deepEqual(
		chat.child_jobs.map(({ id, state }) => [id, state]),
		[
			[first.job.id, "failed"],
			[second.job.id, "working"],
		],
	);
	assert.equal(detail.state, "failed");
	assert.deepEqual(
		(
			await db.query(
				"select state, queue_slot, working_slot from doc_child_job where id = any($1::uuid[])",
				[[first.job.id, second.job.id]],
			)
		).rows,
		[
			{ state: "failed", queue_slot: null, working_slot: null },
			{ state: "failed", queue_slot: null, working_slot: null },
		],
	);
	for (const { job } of [first, second]) {
		assert.partialDeepStrictEqual(
			childJobView.parse(
				await childRequest(`${childPath(job.id)}/retry`, 202, {
					idempotency_key: randomUUID(),
				}),
			),
			{ state: "queued", retry_of: job.id, lead_id: job.lead_id },
		);
	}
});

test("a Doc child claim uses the canonical lead when another lead carries that legacy ID", async () => {
	const {
		path,
		leads: [canonical],
		jobs,
	} = await startChildJobs(1);
	const otherLead = await exampleLead("Example Alias Owner");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into outside_id (source, value, party_id)
		select 'old_system_lead', $1, $2 from stamp`,
		[canonical, otherLead.ref.id],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into party_email (party_id, address, label, is_primary)
		select $1, 'canonical@example.test', 'work', true from stamp`,
		[canonical],
	);
	const {
		child_jobs: [queued],
	} = z
		.object({ child_jobs: z.array(childJobView) })
		.parse(await childRequest(path, 202, { jobs }));
	assert.ok(queued);
	const credential = await issue(owner);
	await claim(credential);
	const response = await poll(credential, "ready", "lead_children");
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	const child = childJobClaim.parse(body);
	assert.equal(child.job.id, queued.id);
	assert.equal(child.job.lead_id, canonical);
	assert.equal(child.lead.source.ref.id, canonical);
	assert.partialDeepStrictEqual(body, {
		outreach_research: { contact: "on_file" },
	});
	assert.doesNotMatch(JSON.stringify(body), /canonical@example\.test/);
});

test("five Doc child jobs keep their queue, question and results bound to the exact leads", async () => {
	const { parent, path, leads, jobs } = await startChildJobs(5);
	const credential = await issue(owner);
	const queued = z.array(childJobView);
	const batch = { jobs };
	const children = await childRequest(path, 202, batch);
	const { child_jobs } = z.object({ child_jobs: queued }).parse(children);
	assert.deepEqual(
		child_jobs.map(({ state, lead_id, queue_position }) => [
			state,
			lead_id,
			queue_position,
		]),
		leads.map((lead, index) => ["queued", lead, index + 1]),
	);
	assert.deepEqual(await childRequest(path, 202, batch), children);
	const turnClaim = await poll(credential, "ready", "lead_children");
	assert.equal(turnClaim.status, 200);
	const ordinary = await turnClaim.json<Claim>();
	assert.equal(ordinary.kind, "turn");
	assert.equal(ordinary.turn.id, parent.turn.id);

	const first = await claimChild(credential);
	const second = await claimChild(credential);
	assert.equal(first.job.lead_id, leads[0]);
	assert.equal(second.job.lead_id, leads[1]);
	assert.equal(first.lead.source.ref.id, leads[0]);
	assert.equal(second.lead.source.ref.id, leads[1]);
	assert.ok(
		first.preference_details.some(
			({ key }) => key === "deal_comparison_format",
		),
	);
	assert.equal((await poll(credential, "ready", "lead_children")).status, 204);
	assert.equal(
		childJobView.parse(await childRequest(childPath(first.job.id), 200)).state,
		"working",
	);
	const question = {
		claim_id: first.claim_id,
		kind: "lead_child",
		outcome: { kind: "needs_answer", text: "What is the timing?" },
	};
	assert.equal((await complete(credential, question)).status, 204);
	const ready = (claim_id: string, i: number) => ({
		claim_id,
		kind: "lead_child",
		outcome: { kind: "ready", text: `Exact result ${i}` },
	});
	for (let i = 0; i < 2; i++)
		assert.equal(
			(await complete(credential, ready(second.claim_id, 2))).status,
			204,
		);

	assert.equal((await complete(credential, question)).status, 204);
	assert.deepEqual(
		(
			await db.query(
				`select kind, user_id, lead_id, doc_turn_id, doc_child_job_id, event_key
			from home_update where doc_conversation_id = $1 order by kind`,
				[parent.conversation_id],
			)
		).rows,
		[
			{
				kind: "doc_skill_question",
				user_id: owner,
				lead_id: leads[0],
				doc_turn_id: parent.turn.id,
				doc_child_job_id: first.job.id,
				event_key: first.claim_id,
			},
			{
				kind: "doc_skill_result",
				user_id: owner,
				lead_id: leads[1],
				doc_turn_id: parent.turn.id,
				doc_child_job_id: second.job.id,
				event_key: second.claim_id,
			},
		],
	);

	const chat = z
		.object({ child_jobs: queued })
		.parse(await childRequest(`/conversations/${parent.conversation_id}`, 200));
	assert.deepEqual(
		chat.child_jobs.map(({ state }) => state),
		["needs_answer", "ready", "queued", "queued", "queued"],
	);
	const pending = chat.child_jobs[0]?.question;
	assert.ok(pending);
	assert.equal(pending.text, "What is the timing?");
	const answer = { question_id: pending.id, answer: "Next week" };
	assert.equal(
		childJobView.parse(
			await childRequest(`${childPath(first.job.id)}/answer`, 202, answer),
		).state,
		"queued",
	);
	const resumed = await claimChild(credential);
	assert.equal(resumed.job.id, first.job.id);
	assert.notEqual(resumed.claim_id, first.claim_id);
	assert.equal(
		(await complete(credential, ready(resumed.claim_id, 1))).status,
		204,
	);
	for (let i = 3; i <= 5; i++) {
		const child = await claimChild(credential);
		assert.equal(child.job.lead_id, leads[i - 1]);
		assert.equal(
			(await complete(credential, ready(child.claim_id, i))).status,
			204,
		);
	}
	for (const [i, id] of leads.entries()) {
		const child = child_jobs[i];
		assert.ok(child);
		const href = `/api/engine/doc${childPath(child.id)}`;
		const result = { text: `Exact result ${i + 1}`, href };
		assert.deepEqual(
			childJobView.parse(await childRequest(childPath(child.id), 200)).result,
			result,
		);
		const lead = await nextTransaction(connectionString, "read", async (tx) => {
			await sql`select set_config('engine.user_id', ${owner}, true)`.execute(
				tx,
			);
			return readNextLeadDetail(tx, id, {
				correspondence: null,
				stageHistory: null,
			});
		});
		assert.deepEqual(
			z
				.object({
					detail: z.object({
						doc_results: z.array(
							z.object({
								job_id: z.uuid(),
								text: z.string(),
								href: z.string(),
							}),
						),
					}),
				})
				.parse(lead).detail.doc_results,
			[{ job_id: child.id, ...result }],
		);
	}
});

test("Doc child capacity is bounded across a partner's chats and private to its owner", async () => {
	const { parent, path, jobs } = await startChildJobs(5);
	const {
		child_jobs: [first],
	} = z
		.object({ child_jobs: z.array(childJobView) })
		.parse(await childRequest(path, 202, { jobs }));
	assert.ok(first);
	const credential = await issue(owner);
	const ordinary = await claim(credential);
	assert.equal(ordinary.turn.id, parent.turn.id);
	const child = await claimChild(credential);
	const next = await askDoc();
	await childRequest(
		`/conversations/${next.conversation_id}/turns/${next.turn.id}/child-jobs`,
		409,
		{ jobs: [{ ...jobs[0], idempotency_key: randomUUID() }] },
	);
	const stranger = await issue(other);
	assert.equal((await poll(stranger, "ready", "lead_children")).status, 204);
	assert.equal(
		(
			await complete(stranger, {
				claim_id: child.claim_id,
				kind: "lead_child",
				outcome: { kind: "ready", text: "Foreign result" },
			})
		).status,
		404,
	);
	await childRequest(path, 404, { jobs }, "dell");
	await childRequest(childPath(first.id), 404, undefined, "dell");
	await childRequest(
		`${childPath(first.id)}/answer`,
		404,
		{ question_id: randomUUID(), answer: "Foreign answer" },
		"dell",
	);
	await childRequest(
		`${childPath(first.id)}/retry`,
		404,
		{ idempotency_key: randomUUID() },
		"dell",
	);
	await childRequest(`${childPath(first.id)}/cancel`, 404, {}, "dell");
	assert.equal(
		(
			await complete(credential, {
				claim_id: ordinary.claim_id,
				kind: "failed",
			})
		).status,
		204,
	);
	assert.equal((await claim(credential)).turn.id, next.turn.id);
});

test("retry and cancellation affect one Doc child attempt while its sibling and ordinary turn work", async () => {
	const { parent, path, jobs } = await startChildJobs(4);
	await childRequest(path, 202, { jobs });
	const credential = await issue(owner);
	const ordinary = await claim(credential);
	const first = await claimChild(credential);
	const sibling = await claimChild(credential);
	assert.equal(
		(
			await complete(credential, {
				claim_id: first.claim_id,
				kind: "lead_child",
				outcome: { kind: "failed" },
			})
		).status,
		204,
	);
	const retry = { idempotency_key: randomUUID() };
	const retried = childJobView.parse(
		await childRequest(`${childPath(first.job.id)}/retry`, 202, retry),
	);
	assert.deepEqual(
		await childRequest(`${childPath(first.job.id)}/retry`, 202, retry),
		retried,
	);
	assert.notEqual(retried.id, first.job.id);
	assert.equal(retried.retry_of, first.job.id);
	assert.equal(retried.lead_id, first.job.lead_id);
	assert.equal(retried.parent_turn_id, parent.turn.id);
	assert.equal(retried.conversation_id, parent.conversation_id);
	assert.equal(
		childJobView.parse(await childRequest(childPath(sibling.job.id), 200))
			.state,
		"working",
	);
	assert.equal((await chatTurn(parent.conversation_id))?.state, "working");
	const cancelled = childJobView.parse(
		await childRequest(`${childPath(sibling.job.id)}/cancel`, 200, {}),
	);
	assert.equal(cancelled.state, "cancelled");
	assert.equal(cancelled.result, null);
	assert.equal(
		(
			await complete(credential, {
				claim_id: sibling.claim_id,
				kind: "lead_child",
				outcome: { kind: "ready", text: "Late result" },
			})
		).status,
		404,
	);
	assert.equal(
		childJobView.parse(await childRequest(childPath(sibling.job.id), 200))
			.result,
		null,
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: ordinary.claim_id,
				kind: "started",
			})
		).status,
		204,
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: ordinary.claim_id,
				kind: "answered",
				answer: refusal,
			})
		).status,
		204,
	);
	for (let i = 0; i < 3; i++) {
		const claim = await claimChild(credential);
		assert.equal(
			(
				await complete(credential, {
					claim_id: claim.claim_id,
					kind: "lead_child",
					outcome: { kind: "ready", text: "Finished" },
				})
			).status,
			204,
		);
	}
	assert.equal(
		childJobView.parse(await childRequest(childPath(retried.id), 200)).state,
		"ready",
	);
});

test("standing jobs queue once from the Worker schedule and Run now and settle in the chosen chat", async (t) => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			return specifier === "cloudflare:workers"
				? {
						url: "data:text/javascript,export class WorkerEntrypoint {}",
						shortCircuit: true,
					}
				: nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { default: entry } = await import("./worker-entry.ts");
	const existing = await client()("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const credential = await issue(owner);
	const first = await claim(credential);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: first.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);

	const path = "/standing-jobs";
	const jobs = docClientRequest();
	const otherJobs = docClientRequest("dell");
	const input = {
		instruction: "Review the fictional agenda",
		schedule: { kind: "once", start_on: "2090-03-02", start_time: "08:30" },
		destination: {
			kind: "existing_chat",
			conversation_id: existing.conversation_id,
		},
		paused: false,
	};
	const saved = await jobs(path, input);
	assert.equal(saved.status, 201, await saved.clone().text());
	const { job } = await saved.json<{ job: { id: string; version: number } }>();
	const jobPath = `${path}/${job.id}`;
	assert.deepEqual(await (await otherJobs(path)).json(), { jobs: [] });
	assert.equal(
		(await otherJobs(jobPath, { ...input, version: 1 })).status,
		404,
	);
	assert.equal(
		(await otherJobs(`${jobPath}/run-now`, { idempotency_key: randomUUID() }))
			.status,
		404,
	);
	const tick = () =>
		entry.scheduled(
			{
				scheduledTime: Date.parse("2090-03-02T14:30:00Z"),
				cron: "* * * * *",
				noRetry() {},
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	await Promise.all([tick(), tick()]);
	const scheduled = await claim(credential);
	assert.equal(scheduled.conversation_id, existing.conversation_id);
	assert.equal(scheduled.turn.question, input.instruction);
	assert.equal(
		(await jobs(`${jobPath}/run-now`, { idempotency_key: randomUUID() }))
			.status,
		409,
	);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: scheduled.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	assert.partialDeepStrictEqual(await (await jobs(path)).json<object>(), {
		jobs: [
			{
				id: job.id,
				last_run: {
					state: "completed",
					result_conversation_id: existing.conversation_id,
					skipped: 0,
				},
			},
		],
	});
	await tick();
	assert.equal((await poll(credential)).status, 204);

	const edited = {
		...input,
		paused: true,
		destination: { kind: "new_chat" },
		version: job.version,
	};
	assert.equal((await jobs(jobPath, edited)).status, 200);
	assert.equal((await jobs(jobPath, edited)).status, 409);
	const runPath = `${jobPath}/run-now`;
	const run = { idempotency_key: randomUUID() };
	const queued = await jobs(runPath, run);
	assert.equal(queued.status, 202);
	const manual = await claim(credential);
	assert.notEqual(manual.conversation_id, existing.conversation_id);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: manual.claim_id }))
			.status,
		204,
	);
	const replay = await jobs(runPath, run);
	assert.equal(replay.status, 200);
	const { occurrence } = await queued.json<{ occurrence: { id: string } }>();
	assert.partialDeepStrictEqual(await replay.json<object>(), {
		occurrence: {
			id: occurrence.id,
			state: "failed",
			result_conversation_id: null,
		},
	});
	assert.equal((await poll(credential)).status, 204);
	const remove = (user: string, version: number) =>
		docClientRequest(user)(jobPath, { version }, "DELETE");
	assert.equal((await remove("dell", job.version + 1)).status, 404);
	assert.equal((await remove("joe", job.version)).status, 409);
	assert.equal((await remove("joe", job.version + 1)).status, 204);
	assert.deepEqual(await (await jobs(path)).json(), { jobs: [] });
	await client()(`/conversations/${manual.conversation_id}`, 200);
});

test("Doc client_website read returns the active portal redirect URL on a release-plus-legacy deal when CLIENT_PORTAL_ORIGIN is configured", async () => {
	const deal = (await sharedDeal("Example Parity Portal Deal")).ref.id;
	const clientId = await exampleClient("Example Parity Portal Client");
	const releaseId = randomUUID();
	const redirectId = randomUUID();
	const slug = `example-parity-${deal.slice(0, 8)}`;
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
	const credential = await issue(owner);
	await client()(`/skill-sessions/deal/${deal}/client_website`, 200, {
		idempotency_key: randomUUID(),
		rerun: true,
	});
	const { claim_id } = await claim(credential);
	const source = `deal:${deal}`;
	const portalOrigin = "https://client.example.test";
	const withOrigin = z
		.object({ client_portal_url: z.string().nullable() })
		.parse(
			await skillTool(
				credential,
				claim_id,
				"read",
				{ source },
				{ CLIENT_PORTAL_ORIGIN: portalOrigin },
			),
		);
	assert.equal(withOrigin.client_portal_url, `${portalOrigin}/w/${redirectId}`);
	const withoutOrigin = z
		.object({ client_portal_url: z.string().nullable() })
		.parse(await skillTool(credential, claim_id, "read", { source }));
	assert.equal(withoutOrigin.client_portal_url, null);
	assert.equal(
		(await complete(credential, { claim_id, kind: "failed" })).status,
		204,
	);
});
