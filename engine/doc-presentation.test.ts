import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import type {
	CandidateInput,
	Presentation,
	Stop,
} from "../shared/presentation.ts";
import type { PresentationGuidanceReader } from "../shared/presentation-guidance.ts";
import {
	applyPresentationEdits,
	stageCandidates,
} from "./deals/presentation/commands.ts";
import {
	defaultPresentationGuidanceReader,
	setPresentationGuidanceReader,
} from "./deals/presentation/doc-context.ts";
import {
	planSouthToNorthTourOrder,
	planTenantAllowanceEdit,
	resolveCandidateReference,
	resolveDisplayNumberCandidate,
} from "./deals/presentation/doc-edits.ts";
import { readPresentation } from "./deals/presentation/store.ts";
import { prepareDocShareTurn } from "./doc-reads.ts";
import { nextTransaction } from "./next-connection.ts";
import {
	claim,
	client,
	complete,
	connectionString,
	db,
	docClientRequest,
	issue,
	mac,
	other,
	owner,
	sharedDeal,
} from "./test-doc.ts";

function fakeBucket() {
	const objects = new Map<
		string,
		{ bytes: Uint8Array; contentType?: string | undefined }
	>();
	const bucket = {
		async put(
			key: string,
			value: Uint8Array | ReadableStream,
			options?: { httpMetadata?: { contentType?: string } },
		) {
			const bytes =
				value instanceof Uint8Array
					? value
					: new Uint8Array(await new Response(value).arrayBuffer());
			objects.set(key, {
				bytes,
				contentType: options?.httpMetadata?.contentType,
			});
			return {};
		},
		async get(key: string) {
			const stored = objects.get(key);
			if (!stored) return null;
			return {
				body: new Response(stored.bytes).body,
				size: stored.bytes.byteLength,
				httpMetadata: { contentType: stored.contentType },
			};
		},
		async head(key: string) {
			const stored = objects.get(key);
			return stored
				? {
						size: stored.bytes.byteLength,
						httpMetadata: { contentType: stored.contentType },
					}
				: null;
		},
		async delete(keys: string | string[]) {
			for (const key of Array.isArray(keys) ? keys : [keys])
				objects.delete(key);
		},
	};
	return { objects, bindings: { DEAL_DOCUMENTS: bucket } };
}

async function mcpRequest(
	credential: string,
	claim_id: string,
	method: string,
	params: object,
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
				method,
				params,
			}),
		},
		{
			DATABASE_WRITER: { connectionString },
			DATABASE: { connectionString },
			...bindings,
		},
	);
	assert.equal(response.status, 200);
	return response.json<{
		result?: {
			isError?: boolean;
			content?: { text: string }[];
			tools?: { name: string }[];
		};
		error?: { code: number; message: string };
	}>();
}

async function skillTool(
	credential: string,
	claim_id: string,
	name: string,
	args: object,
	bindings: object = {},
) {
	const body = await mcpRequest(
		credential,
		claim_id,
		"tools/call",
		{ name, arguments: args },
		bindings,
	);
	assert.ok(body.result && !body.result.isError, JSON.stringify(body));
	return z.json().parse(JSON.parse(body.result.content?.[0]?.text ?? "null"));
}

async function skillToolFails(
	credential: string,
	claim_id: string,
	name: string,
	args: object,
	bindings: object = {},
) {
	const body = await mcpRequest(
		credential,
		claim_id,
		"tools/call",
		{ name, arguments: args },
		bindings,
	);
	assert.ok(
		Boolean(body.error) || Boolean(body.result?.isError),
		`Expected ${name} to fail, got: ${JSON.stringify(body)}`,
	);
	return body.error?.message ?? body.result?.content?.[0]?.text ?? "";
}

async function filePdf(dealId: string, name: string, bytes: Uint8Array) {
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into document_kind (slug, label) select 'other', 'Other' from stamp
		on conflict do nothing`,
	);
	const {
		rows: [doc],
	} = await db.query<{ id: string }>(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into document (deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind)
		select $1, $2, 'deal_documents', $3, 'application/pdf', $4, $5, 'other' from stamp
		returning id`,
		[dealId, name, `test/${sha256}`, sha256, bytes.byteLength],
	);
	assert.ok(doc);
	return { documentId: doc.id, digest: sha256 };
}

function partnerCandidate(
	rowKey: string,
	street: string,
	suite?: string,
	point?: [number, number],
): CandidateInput {
	return {
		source: {
			kind: "partner",
			rowKey,
			attestation: `Broker staged ${street}`,
		},
		identity: {
			address: { street, city: "Example City", region: "TX" },
			...(suite && { suite }),
		},
		offering: "lease",
		facts: {},
		...(point && {
			locator: {
				point,
				precision: "reviewed_destination" as const,
				source: {
					kind: "partner",
					rowKey: `${rowKey}-pin`,
					attestation: `Verified pin for ${street}`,
				},
			},
		}),
		media: [],
	};
}

async function seedPresentation(dealId: string) {
	const scope = { database: connectionString, user: "joe", deal: dealId };
	const staged = await stageCandidates(scope, 0, randomUUID(), {
		schemaVersion: 1,
		candidates: [
			partnerCandidate("r1", "100 North Oak Plaza", "100", [-97.74, 30.35]),
			partnerCandidate("r2", "200 Cedar Medical Park", "200", [-97.75, 30.28]),
			partnerCandidate("r3", "300 South River Office", "300", [-97.76, 30.21]),
		],
	});
	const [c1, c2, c3] = staged.presentation.websiteOrder;
	assert.ok(c1 && c2 && c3);
	const stops: Stop[] = [
		{
			id: randomUUID(),
			candidateId: c1,
			appointmentLocal: "09:00",
			visitMinutes: 30,
			destination: {
				state: "reviewed",
				point: [-97.74, 30.35],
				address: "100 North Oak Plaza, Example City, TX",
				source: {
					kind: "partner",
					rowKey: "stop-1",
					attestation: "Verified destination",
				},
			},
		},
		{
			id: randomUUID(),
			candidateId: c2,
			appointmentLocal: "10:00",
			visitMinutes: 30,
			destination: {
				state: "reviewed",
				point: [-97.75, 30.28],
				address: "200 Cedar Medical Park, Example City, TX",
				source: {
					kind: "partner",
					rowKey: "stop-2",
					attestation: "Verified destination",
				},
			},
		},
		{
			id: randomUUID(),
			candidateId: c3,
			appointmentLocal: "11:00",
			visitMinutes: 30,
			destination: {
				state: "reviewed",
				point: [-97.76, 30.21],
				address: "300 South River Office, Example City, TX",
				source: {
					kind: "partner",
					rowKey: "stop-3",
					attestation: "Verified destination",
				},
			},
		},
	];
	const withTour = await applyPresentationEdits(
		scope,
		staged.revision,
		randomUUID(),
		[
			{
				op: "setTour",
				tour: {
					target: { date: "2026-12-20", timeZone: "America/Chicago" },
					stops,
				},
			},
		],
	);
	return {
		revision: withTour.revision,
		presentation: withTour.presentation,
		candidateIds: [c1, c2, c3] as const,
		stopIds: stops.map(({ id }) => id) as [string, string, string],
	};
}

function readDraft(dealId: string) {
	return nextTransaction(connectionString, "job", (tx) =>
		readPresentation(tx, dealId),
	);
}

test("presentation Doc skill isolates capabilities, executes all four drawing requests, and applies through applyPresentationEdits", async () => {
	const deal = (await sharedDeal("Example Presentation Deal")).ref.id;
	const pdf = await filePdf(
		deal,
		"Example Survey.pdf",
		Buffer.from("%PDF-1.4\nExample survey page 4 TI allowance $40/SF\n%%EOF"),
	);
	const seeded = await seedPresentation(deal);
	const [c1, c2, c3] = seeded.candidateIds;
	const [s1, s2, s3] = seeded.stopIds;
	const { bindings } = fakeBucket();
	const credential = await issue(owner);
	const send = client("joe", connectionString, bindings);
	const dell = client("dell", connectionString, bindings);
	const sessionPath = `/skill-sessions/deal/${deal}/presentation` as const;

	const idle = await send(sessionPath, 200);
	assert.equal(idle.skill, "presentation");
	assert.equal(idle.conversation_id, null);
	assert.equal(idle.state, "not_started");

	const askAndClaim = async (
		prompt: string,
		conversationId?: string,
	): Promise<{
		conversationId: string;
		turnId: string;
		claimId: string;
		readResult: Record<string, unknown>;
	}> => {
		const posted = await send("/turns", 202, {
			idempotency_key: randomUUID(),
			question: prompt,
			...(conversationId
				? { conversation_id: conversationId }
				: { context: { kind: "deal", id: deal, skill: "presentation" } }),
		});
		const claimed = await claim(credential);
		const toolsRes = await mcpRequest(
			credential,
			claimed.claim_id,
			"tools/list",
			{},
			bindings,
		);
		const toolNames = (toolsRes.result?.tools ?? []).map(({ name }) => name);
		const allowed = new Set([
			"read",
			"read_document_text",
			"stage_skill_result",
			"validate_answer",
			"list_deal_documents",
			"read_deal_document",
		]);
		for (const required of [
			"read",
			"read_document_text",
			"stage_skill_result",
			"validate_answer",
		]) {
			assert.ok(
				toolNames.includes(required),
				`Missing required tool ${required}`,
			);
		}
		for (const name of toolNames) {
			assert.ok(
				allowed.has(name),
				`Unexpected tool exposed on presentation skill: ${name}`,
			);
		}
		const readResult = (await skillTool(
			credential,
			claimed.claim_id,
			"read",
			{ source: `deal:${deal}` },
			bindings,
		)) as Record<string, unknown>;
		return {
			conversationId: posted.conversation_id,
			turnId: claimed.turn.id,
			claimId: claimed.claim_id,
			readResult,
		};
	};

	const finishAndApply = async (
		turn: { turnId: string; claimId: string },
		stageInput: object,
		answerText: string,
	) => {
		const artifact = (await skillTool(
			credential,
			turn.claimId,
			"stage_skill_result",
			stageInput,
			bindings,
		)) as {
			kind: string;
			deal_id: string;
			sha256: string;
			preview_href: string;
			base_revision: number;
			changes: unknown[];
		};
		assert.equal(artifact.kind, "presentation_edit");
		const done = await complete(credential, {
			claim_id: turn.claimId,
			kind: "answered",
			answer: {
				kind: "answer",
				text: answerText,
				sources: [`deal:${deal}`],
				proposal: artifact,
			},
		});
		assert.equal(done.status, 204, await done.text());
		const confirmKey = randomUUID();
		const receiptSchema = z.object({
			kind: z.literal("presentation_edit"),
			deal_id: z.string(),
			sha256: z.string(),
			base_revision: z.number(),
			revision: z.number(),
		});
		const applied = await send(`/turns/${turn.turnId}/confirmation`, 200, {
			idempotency_key: confirmKey,
			edits: {
				kind: "presentation_edit",
				deal_id: deal,
				sha256: artifact.sha256,
				base_revision: artifact.base_revision,
			},
		});
		const appliedResult = receiptSchema.parse(applied.result);
		const replayed = await send(`/turns/${turn.turnId}/confirmation`, 200, {
			idempotency_key: confirmKey,
			edits: {
				kind: "presentation_edit",
				deal_id: deal,
				sha256: artifact.sha256,
				base_revision: artifact.base_revision,
			},
		});
		assert.equal(replayed.replayed, true);
		assert.deepEqual(replayed.result, appliedResult);
		return { artifact, applied: { result: appliedResult } };
	};

	// Request 4 first (while all 3 stops exist): "Reorder stops south to north"
	const r4 = await askAndClaim("Reorder stops south to north");
	const southPlan = planSouthToNorthTourOrder(seeded.presentation);
	assert.equal(southPlan.status, "ready");
	assert.deepEqual(southPlan.stopIds, [s3, s2, s1]);
	assert.ok(
		southPlan.infeasibleWarnings.length > 0,
		"Reversing 11:00 -> 10:00 -> 09:00 appointments must flag infeasible timing",
	);
	const res4 = await finishAndApply(
		r4,
		{
			kind: "presentation_edit",
			base_revision: seeded.revision,
			summary: "Reorder tour stops south to north",
			operations: [{ op: "setTourOrder", stopIds: southPlan.stopIds }],
		},
		"Proposed reordering the three tour stops south to north.",
	);
	assert.equal(res4.applied.result.revision, seeded.revision + 1);
	assert.deepEqual(
		(await readDraft(deal)).presentation.tour?.stops.map(({ id }) => id),
		[s3, s2, s1],
	);
	assert.deepEqual((await readDraft(deal)).presentation.websiteOrder, [
		c1,
		c2,
		c3,
	]);
	const change4 = res4.artifact.changes[0] as {
		op: string;
		stopIds: string[];
		infeasibleWarnings: string[];
	};
	assert.equal(change4.op, "setTourOrder");
	assert.deepEqual(change4.stopIds, [s3, s2, s1]);
	assert.ok(change4.infeasibleWarnings.length > 0);

	// Request 2: "Lead with the medical park" (keeps tour order independent)
	const revAfter4 = (await readDraft(deal)).revision;
	const matchMed = resolveCandidateReference(
		(await readDraft(deal)).presentation,
		"medical park",
	);
	assert.equal(matchMed.status, "matched");
	assert.equal(matchMed.candidate.id, c2);
	const r2 = await askAndClaim("Lead with the medical park", r4.conversationId);
	const res2 = await finishAndApply(
		r2,
		{
			kind: "presentation_edit",
			base_revision: revAfter4,
			summary: "Move 200 Cedar Medical Park to the front of website order",
			operations: [{ op: "setWebsiteOrder", candidateIds: [c2, c1, c3] }],
		},
		"Proposed moving 200 Cedar Medical Park first on the website.",
	);
	assert.equal(res2.applied.result.revision, revAfter4 + 1);
	const after2 = await readDraft(deal);
	assert.deepEqual(after2.presentation.websiteOrder, [c2, c1, c3]);
	assert.deepEqual(
		after2.presentation.tour?.stops.map(({ id }) => id),
		[s3, s2, s1],
	);

	// Request 3a & 3b: "Add a note on TI allowance" (cited fact + unknown-term note)
	const revAfter2 = after2.revision;
	const tiCited = planTenantAllowanceEdit(after2.presentation, c2, {
		amount: 40,
		unit: "USD_per_sq_ft",
		evidence: {
			kind: "listing",
			documentId: pdf.documentId,
			digest: pdf.digest,
			page: 4,
			anchor: "TI Allowance row",
			provider: "Example Survey",
		},
	});
	const tiUnknown = planTenantAllowanceEdit(after2.presentation, c1);
	const r3 = await askAndClaim("Add a note on TI allowance", r4.conversationId);
	const res3 = await finishAndApply(
		r3,
		{
			kind: "presentation_edit",
			base_revision: revAfter2,
			summary:
				"Add cited TI allowance on Cedar Medical Park and unconfirmed TI note on North Oak",
			operations: [tiCited, tiUnknown],
		},
		"Proposed adding the cited $40/SF TI allowance and marking North Oak's TI as unconfirmed.",
	);
	assert.equal(res3.applied.result.revision, revAfter2 + 1);
	const factChange = res3.artifact.changes[0] as {
		op: string;
		fields: string[];
		details?: { field: string; value: string; sources: string[] }[];
	};
	assert.equal(factChange.op, "setSourcedFact");
	assert.deepEqual(factChange.details, [
		{
			field: "tenantAllowance",
			value: "$40/SF",
			sources: ["Example Survey · p. 4 · TI Allowance row"],
		},
	]);
	const after3 = await readDraft(deal);
	assert.equal(
		after3.presentation.candidates[c2]?.facts.tenantAllowance?.state,
		"sourced",
	);
	assert.match(
		after3.presentation.candidates[c1]?.websiteNote ?? "",
		/unconfirmed|unknown/i,
	);

	// Request 1: "Drop property 3" (resolves displayed #3 -> c3, drops candidate and its staged stop s3 together)
	const revAfter3 = after3.revision;
	const target3 = resolveDisplayNumberCandidate(after3.presentation, 3);
	assert.ok(target3);
	assert.equal(target3.candidateId, c3);
	assert.deepEqual(target3.removedStopIds, [s3]);
	const r1 = await askAndClaim("Drop property 3", r4.conversationId);
	const res1 = await finishAndApply(
		r1,
		{
			kind: "presentation_edit",
			base_revision: revAfter3,
			summary: "Drop property #3 (300 South River Office) and its staged stop",
			operations: [{ op: "dropCandidate", candidateId: c3 }],
		},
		"Proposed dropping property #3 and removing its staged tour stop.",
	);
	const change1 = res1.artifact.changes[0] as {
		op: string;
		candidateId: string;
		displayNumber: number;
		removedStopIds: string[];
	};
	assert.equal(change1.op, "dropCandidate");
	assert.equal(change1.candidateId, c3);
	assert.equal(change1.displayNumber, 3);
	assert.deepEqual(change1.removedStopIds, [s3]);
	const after1 = await readDraft(deal);
	assert.equal(after1.revision, revAfter3 + 1);
	assert.equal(after1.presentation.candidates[c3], undefined);
	assert.deepEqual(after1.presentation.websiteOrder, [c2, c1]);
	assert.deepEqual(
		after1.presentation.tour?.stops.map(({ id }) => id),
		[s2, s1],
	);

	// Scoped session returns to the exact builder on reload and stays private to its partner
	const reloaded = await send(sessionPath, 200);
	assert.equal(reloaded.conversation_id, r4.conversationId);
	assert.equal(reloaded.state, "done");
	const detail = await send(`/conversations/${r4.conversationId}`, 200);
	assert.equal(detail.turns.length, 4);
	const confirmation = z
		.object({ kind: z.string(), revision: z.number() })
		.parse(detail.turns[3]?.confirmation);
	assert.equal(confirmation.kind, "presentation_edit");
	assert.equal(confirmation.revision, after1.revision);

	assert.equal((await dell(sessionPath, 200)).conversation_id, null);
	await dell(`/conversations/${r4.conversationId}`, 404);
	const artifactPath = res1.artifact.preview_href.replace(
		"/api/engine/doc",
		"",
	);
	const joeArtifact = await docClientRequest(
		"joe",
		connectionString,
		bindings,
	)(artifactPath);
	assert.equal(joeArtifact.status, 200);
	const dellArtifact = await docClientRequest(
		"dell",
		connectionString,
		bindings,
	)(artifactPath);
	assert.equal(dellArtifact.status, 404);

	// Presentation edit turns are withheld from read-only chat shares
	const shared = prepareDocShareTurn({
		has_question_files: false,
		id: r1.turnId,
		created_at: new Date().toISOString(),
		question: "Drop property 3",
		answer: detail.turns[3]?.answer,
		context: { kind: "deal", id: deal, skill: "presentation" },
		share_sources: [{ kind: "deal", id: deal }],
		continuity_sources_complete: true,
	});
	assert.equal(shared.view, null);
});

test("ambiguous candidate reference and missing tour pin request clarification instead of guessing", () => {
	const idA = randomUUID();
	const idB = randomUUID();
	const stopA = randomUUID();
	const stopB = randomUUID();
	const presentation: Presentation = {
		candidates: {
			[idA]: { ...partnerCandidate("a", "100 North Medical Park"), id: idA },
			[idB]: { ...partnerCandidate("b", "200 South Medical Park"), id: idB },
		},
		websiteOrder: [idA, idB],
		tour: {
			target: { date: "2026-12-20", timeZone: "America/Chicago" },
			stops: [
				{
					id: stopA,
					candidateId: idA,
					destination: {
						state: "reviewed",
						point: [-97.74, 30.3],
						address: "100 North Medical Park",
						source: { kind: "partner", rowKey: "p1", attestation: "Verified" },
					},
				},
				{
					id: stopB,
					candidateId: idB,
					destination: { state: "pending" },
				},
			],
		},
		brand: { kind: "practice" },
	};
	const ref = resolveCandidateReference(presentation, "medical park");
	assert.equal(ref.status, "ambiguous");
	assert.equal(ref.matches.length, 2);

	const tourOrder = planSouthToNorthTourOrder(presentation);
	assert.equal(tourOrder.status, "missing_pins");
	assert.deepEqual(tourOrder.missingStopIds, [stopB]);
});

test("rejects stale revision, wrong-deal, wrong-turn, malformed, non-allowlisted ops, pasted HTML/instructions, unsupported numeric claims, and stale guidance", async () => {
	const dealA = (await sharedDeal("Example Deal Alpha")).ref.id;
	const dealB = (await sharedDeal("Example Deal Beta")).ref.id;
	const pdfB = await filePdf(
		dealB,
		"Other Deal Survey.pdf",
		Buffer.from("%PDF-1.4\nOther deal\n%%EOF"),
	);
	const seeded = await seedPresentation(dealA);
	const [c1, c2] = seeded.candidateIds;
	const { bindings } = fakeBucket();
	const credential = await issue(owner);
	const send = client("joe", connectionString, bindings);

	const guidanceItemId = randomUUID();
	let guidanceVersion = 1;
	const stubReader: PresentationGuidanceReader = async ({ dealId }) =>
		dealId === dealA
			? [
					{
						kind: "presentation_copy",
						itemId: guidanceItemId,
						version: guidanceVersion,
						text: "Keep TI allowance notes concise and explicit when unconfirmed.",
					},
				]
			: [];
	setPresentationGuidanceReader(stubReader);
	try {
		const posted = await send("/turns", 202, {
			idempotency_key: randomUUID(),
			question: "Update presentation",
			context: { kind: "deal", id: dealA, skill: "presentation" },
		});
		const claimed = await claim(credential);
		const readRes = (await skillTool(
			credential,
			claimed.claim_id,
			"read",
			{ source: `deal:${dealA}` },
			bindings,
		)) as { presentation: { guidance: { itemId: string; version: number }[] } };
		assert.deepEqual(
			readRes.presentation.guidance.map(({ itemId, version }) => ({
				itemId,
				version,
			})),
			[{ itemId: guidanceItemId, version: 1 }],
		);

		// 1. Stale base_revision rejected at stage
		await skillToolFails(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "presentation_edit",
				base_revision: seeded.revision - 1,
				summary: "Stale revision edit",
				operations: [{ op: "dropCandidate", candidateId: c1 }],
			},
			bindings,
		);

		// 2. Non-allowlisted ops (website_preview HTML, website_revision publish, setTour, setCandidateIdentity) rejected
		await skillToolFails(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "website_preview",
				content_base64: Buffer.from("<h1>Injected</h1>").toString("base64"),
			},
			bindings,
		);
		await skillToolFails(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "presentation_edit",
				base_revision: seeded.revision,
				summary: "Try non-allowlisted op",
				operations: [
					{
						op: "setCandidateIdentity",
						candidateId: c1,
						identity: { address: { street: "Mutated Street" } },
						offering: "sale",
					},
				],
			},
			bindings,
		);

		// 3. Pasted HTML / comment end / instruction injection in websiteNote rejected
		for (const badNote of [
			"<script>alert(1)</script>Great space",
			"Great space <!-- hidden --!>",
		]) {
			await skillToolFails(
				credential,
				claimed.claim_id,
				"stage_skill_result",
				{
					kind: "presentation_edit",
					base_revision: seeded.revision,
					summary: "Inject HTML",
					operations: [
						{
							op: "setWebsiteNote",
							candidateId: c1,
							note: badNote,
						},
					],
				},
				bindings,
			);
		}

		// 4. Unsupported numeric claims in websiteNote rejected (areas, rates, years, counts, money)
		for (const unsourcedNumericNote of [
			"Landlord offers $55/SF TI allowance.",
			"Suite offers 2,400 SF",
			"12,000 square feet available",
			"Asking 28.50 per square foot NNN",
			"Built in 2019",
			"Built in 1998 with 40 parking spaces",
			"18 parking spaces",
			"14 parking spaces with 3 suites on 2.5 acres",
		]) {
			await skillToolFails(
				credential,
				claimed.claim_id,
				"stage_skill_result",
				{
					kind: "presentation_edit",
					base_revision: seeded.revision,
					summary: "Unsourced numeric claim in note",
					operations: [
						{
							op: "setWebsiteNote",
							candidateId: c1,
							note: unsourcedNumericNote,
						},
					],
				},
				bindings,
			);
		}

		// 5. Cross-deal PDF, fabricated partner, and fabricated research evidence in setSourcedFact rejected
		await skillToolFails(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "presentation_edit",
				base_revision: seeded.revision,
				summary: "Wrong-deal PDF evidence",
				operations: [
					{
						op: "setSourcedFact",
						candidateId: c1,
						facts: {
							tenantAllowance: {
								state: "sourced",
								value: { amount: 45, unit: "USD_per_sq_ft" },
								evidence: [
									{
										kind: "listing",
										documentId: pdfB.documentId,
										digest: pdfB.digest,
										page: 1,
										anchor: "Row 1",
										provider: "Other Deal",
									},
								],
							},
						},
					},
				],
			},
			bindings,
		);
		await skillToolFails(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "presentation_edit",
				base_revision: seeded.revision,
				summary: "Fabricated partner evidence",
				operations: [
					{
						op: "setSourcedFact",
						candidateId: c1,
						facts: {
							leaseRate: {
								state: "sourced",
								value: {
									amount: 99,
									unit: "USD_per_sq_ft",
									period: "year",
									basis: "nnn",
								},
								evidence: [
									{
										kind: "partner",
										rowKey: "doc-fabricated",
										attestation: "Doc says so",
									},
								],
							},
						},
					},
				],
			},
			bindings,
		);
		await skillToolFails(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "presentation_edit",
				base_revision: seeded.revision,
				summary: "Fabricated research evidence",
				operations: [
					{
						op: "setSourcedFact",
						candidateId: c1,
						facts: {
							tenantAllowance: {
								state: "sourced",
								value: { amount: 80, unit: "USD_per_sq_ft" },
								evidence: [
									{
										kind: "research",
										provider: "Made Up Data",
										recordKey: "fake-80",
										field: "tenantAllowance",
										retrievedOn: "2026-12-17",
										dataset: "Fabricated",
									},
								],
							},
						},
					},
				],
			},
			bindings,
		);

		// 6. Invented guidance ref rejected
		await skillToolFails(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "presentation_edit",
				base_revision: seeded.revision,
				summary: "Unapproved guidance ref",
				operations: [
					{
						op: "setWebsiteNote",
						candidateId: c1,
						note: "TI allowance is unconfirmed in supplied listing materials.",
					},
				],
				guidance_refs: [{ itemId: randomUUID(), version: 1 }],
			},
			bindings,
		);

		// 7. Stage a valid edit citing current guidance v1
		const artifact = (await skillTool(
			credential,
			claimed.claim_id,
			"stage_skill_result",
			{
				kind: "presentation_edit",
				base_revision: seeded.revision,
				summary: "Mark TI allowance unconfirmed",
				operations: [
					{
						op: "setWebsiteNote",
						candidateId: c1,
						note: "TI allowance is unconfirmed in supplied listing materials.",
					},
				],
				guidance_refs: [{ itemId: guidanceItemId, version: 1 }],
			},
			bindings,
		)) as { sha256: string; base_revision: number };
		const done = await complete(credential, {
			claim_id: claimed.claim_id,
			kind: "answered",
			answer: {
				kind: "answer",
				text: "Proposed marking TI allowance unconfirmed.",
				sources: [`deal:${dealA}`],
				proposal: artifact,
			},
		});
		assert.equal(done.status, 204);

		// 8. Wrong-deal confirmation rejected
		await send(`/turns/${claimed.turn.id}/confirmation`, 409, {
			idempotency_key: randomUUID(),
			edits: {
				kind: "presentation_edit",
				deal_id: dealB,
				sha256: artifact.sha256,
				base_revision: artifact.base_revision,
			},
		});

		// 9. Wrong-turn confirmation rejected
		const otherTurn = await send("/turns", 202, {
			idempotency_key: randomUUID(),
			question: "Another question",
			conversation_id: posted.conversation_id,
		});
		const otherClaim = await claim(credential);
		await skillTool(
			credential,
			otherClaim.claim_id,
			"read",
			{ source: `deal:${dealA}` },
			bindings,
		);
		await complete(credential, {
			claim_id: otherClaim.claim_id,
			kind: "answered",
			answer: {
				kind: "clarification",
				text: "Which property did you mean?",
				sources: [],
				proposal: null,
			},
		});
		await send(`/turns/${otherTurn.turn.id}/confirmation`, 409, {
			idempotency_key: randomUUID(),
			edits: {
				kind: "presentation_edit",
				deal_id: dealA,
				sha256: artifact.sha256,
				base_revision: artifact.base_revision,
			},
		});

		// 10. Stale guidance at Apply rejected with 409 guidance_changed
		guidanceVersion = 2;
		const staleGuidance = await send(
			`/turns/${claimed.turn.id}/confirmation`,
			409,
			{
				idempotency_key: randomUUID(),
				edits: {
					kind: "presentation_edit",
					deal_id: dealA,
					sha256: artifact.sha256,
					base_revision: artifact.base_revision,
				},
			},
		);
		assert.equal(staleGuidance.error, "guidance_changed");
		guidanceVersion = 1;

		// 11. Stale draft revision at Apply (manual UI edited first) rejected with 409 version_conflict
		await applyPresentationEdits(
			{ database: connectionString, user: "joe", deal: dealA },
			seeded.revision,
			randomUUID(),
			[{ op: "setWebsiteNote", candidateId: c2, note: "Manual broker note" }],
		);
		const staleDraft = await send(
			`/turns/${claimed.turn.id}/confirmation`,
			409,
			{
				idempotency_key: randomUUID(),
				edits: {
					kind: "presentation_edit",
					deal_id: dealA,
					sha256: artifact.sha256,
					base_revision: artifact.base_revision,
				},
			},
		);
		assert.equal(staleDraft.error, "version_conflict");
		assert.equal(
			(await readDraft(dealA)).presentation.candidates[c1]?.websiteNote,
			undefined,
		);
	} finally {
		setPresentationGuidanceReader(defaultPresentationGuidanceReader);
	}
});

test("other partner cannot access presentation skill session or confirm another partner's turn", async () => {
	assert.notEqual(owner, other);
	const deal = (await sharedDeal("Example Private Presentation")).ref.id;
	const seeded = await seedPresentation(deal);
	const [c1] = seeded.candidateIds;
	const { bindings } = fakeBucket();
	const credential = await issue(owner);
	const joe = client("joe", connectionString, bindings);
	const dell = client("dell", connectionString, bindings);

	await joe("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Drop property 1",
		context: { kind: "deal", id: deal, skill: "presentation" },
	});
	const claimed = await claim(credential);
	await skillTool(
		credential,
		claimed.claim_id,
		"read",
		{ source: `deal:${deal}` },
		bindings,
	);
	const artifact = (await skillTool(
		credential,
		claimed.claim_id,
		"stage_skill_result",
		{
			kind: "presentation_edit",
			base_revision: seeded.revision,
			summary: "Drop property #1",
			operations: [{ op: "dropCandidate", candidateId: c1 }],
		},
		bindings,
	)) as { sha256: string; base_revision: number };
	await complete(credential, {
		claim_id: claimed.claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Ready to drop property #1.",
			sources: [`deal:${deal}`],
			proposal: artifact,
		},
	});
	await dell(`/turns/${claimed.turn.id}/confirmation`, 404, {
		idempotency_key: randomUUID(),
		edits: {
			kind: "presentation_edit",
			deal_id: deal,
			sha256: artifact.sha256,
			base_revision: artifact.base_revision,
		},
	});
});

test("setSourcedFact allows existing candidate research facts while blocking reuse on invented values, and qualitative website notes pass", async () => {
	const deal = (await sharedDeal("Example Research Guard Deal")).ref.id;
	const existingResearch = {
		kind: "research" as const,
		provider: "County Appraisal",
		recordKey: "parcel-501",
		field: "assessedValue",
		asOf: "2026-01-01",
		retrievedOn: "2026-12-01",
		dataset: "Tax Roll",
	};
	const scope = { database: connectionString, user: "joe", deal };
	const staged = await stageCandidates(scope, 0, randomUUID(), {
		schemaVersion: 1,
		candidates: [
			{
				...partnerCandidate("res-1", "500 Oak Clinic", "100"),
				facts: {
					assessedValue: {
						state: "conflict",
						choices: [
							{
								state: "sourced",
								value: { amount: 1250000, unit: "USD", taxYear: 2026 },
								evidence: [existingResearch],
							},
							{
								state: "sourced",
								value: { amount: 1300000, unit: "USD", taxYear: 2026 },
								evidence: [
									{
										kind: "partner",
										rowKey: "partner-assessed",
										attestation: "Broker estimate",
									},
								],
							},
						],
					},
				},
			},
		],
	});
	const candidateId = staged.presentation.websiteOrder[0];
	assert.ok(candidateId);
	const { bindings } = fakeBucket();
	const credential = await issue(owner);
	const send = client("joe", connectionString, bindings);
	await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Resolve assessed value using county research and add commentary",
		context: { kind: "deal", id: deal, skill: "presentation" },
	});
	const claimed = await claim(credential);
	await skillTool(
		credential,
		claimed.claim_id,
		"read",
		{ source: `deal:${deal}` },
		bindings,
	);

	// Reusing existing research reference to fabricate another field is rejected
	await skillToolFails(
		credential,
		claimed.claim_id,
		"stage_skill_result",
		{
			kind: "presentation_edit",
			base_revision: staged.revision,
			summary: "Reuse research ref on invented TI allowance",
			operations: [
				{
					op: "setSourcedFact",
					candidateId,
					facts: {
						tenantAllowance: {
							state: "sourced",
							value: { amount: 80, unit: "USD_per_sq_ft" },
							evidence: [existingResearch],
						},
					},
				},
			],
		},
		bindings,
	);

	// Reusing existing research reference with an altered value on the same field is rejected
	await skillToolFails(
		credential,
		claimed.claim_id,
		"stage_skill_result",
		{
			kind: "presentation_edit",
			base_revision: staged.revision,
			summary: "Alter research-backed assessed value",
			operations: [
				{
					op: "setSourcedFact",
					candidateId,
					facts: {
						assessedValue: {
							state: "sourced",
							value: { amount: 9999999, unit: "USD", taxYear: 2026 },
							evidence: [existingResearch],
						},
					},
				},
			],
		},
		bindings,
	);

	// Selecting the exact existing research-backed choice plus qualitative note succeeds
	const stagedEdit = (await skillTool(
		credential,
		claimed.claim_id,
		"stage_skill_result",
		{
			kind: "presentation_edit",
			base_revision: staged.revision,
			summary: "Keep county assessed value and highlight parking",
			operations: [
				{
					op: "setSourcedFact",
					candidateId,
					facts: {
						assessedValue: {
							state: "sourced",
							value: { amount: 1250000, unit: "USD", taxYear: 2026 },
							evidence: [existingResearch],
						},
					},
				},
				{
					op: "setWebsiteNote",
					candidateId,
					note: "Highlight covered patient parking and strong corner visibility",
				},
			],
		},
		bindings,
	)) as {
		changes: {
			op: string;
			details?: { field: string; value: string; sources: string[] }[];
		}[];
	};
	assert.deepEqual(stagedEdit.changes[0]?.details, [
		{
			field: "assessedValue",
			value: "$1,250,000 (2026)",
			sources: [
				"County Appraisal (Tax Roll) · parcel-501 · assessedValue (as of 2026-01-01)",
			],
		},
	]);
});

test("Doc reads live approved Knowledge presentation guidance without stubbing, blocks stale guidance on apply, and excludes setMediaApproval", async () => {
	setPresentationGuidanceReader(defaultPresentationGuidanceReader);
	const deal = (await sharedDeal("Example Live Guidance Deal")).ref.id;
	const seeded = await seedPresentation(deal);
	const [c1] = seeded.candidateIds;
	assert.ok(c1);
	const { bindings } = fakeBucket();
	const credential = await issue(owner);
	const joe = client("joe", connectionString, bindings);

	const { stagePresentationGuidance } = await import(
		"./knowledge/presentation.ts"
	);
	const { stampNextSave } = await import("./next-save.ts");
	const { sql } = await import("kysely");
	const guidance = await nextTransaction(
		connectionString,
		"save",
		async (tx) => {
			await stampNextSave(tx, { user: "joe" });
			const staged = await stagePresentationGuidance(tx, {
				scope: "personal",
				dealId: deal,
				body: {
					kind: "presentation_copy",
					text: "Lead medical office notes with parking availability and suite access.",
				},
			});
			await sql`select decide_knowledge_revision(${staged.itemId}::uuid, ${staged.version}, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())`.execute(
				tx,
			);
			return staged;
		},
	);

	await joe("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Add a website note following approved guidance",
		context: { kind: "deal", id: deal, skill: "presentation" },
	});
	const claimed = await claim(credential);
	const readRes = (await skillTool(
		credential,
		claimed.claim_id,
		"read",
		{ source: `deal:${deal}` },
		bindings,
	)) as {
		presentation: {
			guidance: { itemId: string; version: number; kind: string }[];
		};
	};
	assert.ok(
		readRes.presentation.guidance.some(
			(item) =>
				item.itemId === guidance.itemId && item.version === guidance.version,
		),
		"live approved Knowledge guidance appears in Doc snapshot without stubbing",
	);

	// Doc remains strictly forbidden from approving media crops.
	await skillToolFails(
		credential,
		claimed.claim_id,
		"stage_skill_result",
		{
			kind: "presentation_edit",
			base_revision: seeded.revision,
			summary: "Approve crop",
			operations: [
				{
					op: "setMediaApproval",
					candidateId: c1,
					cropId: randomUUID(),
					approval: "both",
				},
			],
		},
		bindings,
	);

	const artifact = (await skillTool(
		credential,
		claimed.claim_id,
		"stage_skill_result",
		{
			kind: "presentation_edit",
			base_revision: seeded.revision,
			summary: "Highlight covered patient parking",
			operations: [
				{
					op: "setWebsiteNote",
					candidateId: c1,
					note: "Covered patient parking and ground-floor suite access.",
				},
			],
			guidance_refs: [{ itemId: guidance.itemId, version: guidance.version }],
		},
		bindings,
	)) as { sha256: string; base_revision: number };
	const done1 = await complete(credential, {
		claim_id: claimed.claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Proposed a parking note using approved presentation guidance.",
			sources: [`deal:${deal}`],
			proposal: artifact,
		},
	});
	assert.equal(done1.status, 204, await done1.text());

	const confirmed = await joe(`/turns/${claimed.turn.id}/confirmation`, 200, {
		idempotency_key: randomUUID(),
		edits: {
			kind: "presentation_edit",
			deal_id: deal,
			sha256: artifact.sha256,
			base_revision: artifact.base_revision,
		},
	});
	const confirmedResult = z
		.object({ revision: z.number() })
		.parse(confirmed.result);
	assert.equal(confirmedResult.revision, seeded.revision + 1);

	// Retiring the guidance before confirming a second proposal blocks apply with 409 guidance_changed.
	await joe("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Refine note with guidance",
		context: { kind: "deal", id: deal, skill: "presentation" },
	});
	const claimed2 = await claim(credential);
	await skillTool(
		credential,
		claimed2.claim_id,
		"read",
		{ source: `deal:${deal}` },
		bindings,
	);
	const artifact2 = (await skillTool(
		credential,
		claimed2.claim_id,
		"stage_skill_result",
		{
			kind: "presentation_edit",
			base_revision: seeded.revision + 1,
			summary: "Update parking note",
			operations: [
				{
					op: "setWebsiteNote",
					candidateId: c1,
					note: "Direct covered parking adjacent to suite entrance.",
				},
			],
			guidance_refs: [{ itemId: guidance.itemId, version: guidance.version }],
		},
		bindings,
	)) as { sha256: string; base_revision: number };
	const done2 = await complete(credential, {
		claim_id: claimed2.claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Updated note using approved guidance.",
			sources: [`deal:${deal}`],
			proposal: artifact2,
		},
	});
	assert.equal(done2.status, 204, await done2.text());
	await nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user: "joe" });
		const {
			rows: [nextRev],
		} = await sql<{ version: number }>`
			insert into knowledge_revision (item_id, title, notes)
			values (${guidance.itemId}::uuid, 'Retire parking copy rule', 'Retired after partner review')
			returning version
		`.execute(tx);
		assert.ok(nextRev);
		await sql`insert into knowledge_revision_topic (item_id, version, topic)
			values (${guidance.itemId}::uuid, ${nextRev.version}, 'doc_behavior')`.execute(
			tx,
		);
		await sql`insert into knowledge_source (item_id, version, deal_id, observed_on)
			values (${guidance.itemId}::uuid, ${nextRev.version}, ${deal}::uuid, knowledge_business_day())`.execute(
			tx,
		);
		await sql`select decide_knowledge_revision(${guidance.itemId}::uuid, ${nextRev.version}, 'draft', 'proposed')`.execute(
			tx,
		);
		await sql`select decide_knowledge_revision(${guidance.itemId}::uuid, ${nextRev.version}, 'proposed', 'retired', knowledge_business_day(), knowledge_business_day())`.execute(
			tx,
		);
	});
	const stale = await joe(`/turns/${claimed2.turn.id}/confirmation`, 409, {
		idempotency_key: randomUUID(),
		edits: {
			kind: "presentation_edit",
			deal_id: deal,
			sha256: artifact2.sha256,
			base_revision: artifact2.base_revision,
		},
	});
	assert.equal(stale.error, "guidance_changed");
});
