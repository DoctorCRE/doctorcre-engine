import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import { z } from "zod";
import {
	type CandidateInput,
	presentationDraftSchema,
	presentationSaveSchema,
} from "../../../shared/presentation.ts";
import {
	type CropRead,
	type CropUpload,
	cropReadSchema,
	presentationCropByteLimit,
} from "../../../shared/presentation-crop.ts";
import {
	type ReleaseProjection,
	releaseProjectionSchema,
} from "../../../shared/presentation-release.ts";
import { portalTransaction } from "../../client-portal/transaction.ts";
import {
	laneCFixture,
	sampleJpeg,
	samplePng,
} from "../../client-portal/uploads.test-support.ts";
import { SESSION_COOKIE } from "../../partner-auth.ts";
import { readSchema } from "../../test-copy.ts";
import { applyEdits } from "./contract.ts";

const origin = "https://app.example.test";
const route = (deal: string, suffix = "") =>
	`/api/engine/deals/${deal}/presentation${suffix}`;
const digest = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

async function fixture(t: TestContext) {
	const f = await laneCFixture(t);
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier !== "cloudflare:workers")
				return nextResolve(specifier, context);
			return {
				url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }",
				shortCircuit: true,
			};
		},
	});
	let PartnerApp: typeof import("../../worker-entry.ts").PartnerApp;
	try {
		({ PartnerApp } = await import("../../worker-entry.ts"));
	} finally {
		hooks.deregister();
	}
	const partnerB = randomUUID();
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partnerB}', 'person', 'Example second broker');
		insert into app_user (id, slug, is_account_partner) values ('${partnerB}', 'partner_b', true);
		commit`);
	const secret = randomBytes(32).toString("hex");
	const env = {
		DATABASE_WRITER: { connectionString: f.connectionString },
		DEAL_DOCUMENTS: f.r2.bucket,
		PARTNER_AUTH_DATABASE: { connectionString: f.connectionString },
		PARTNER_AUTH_SECRET: secret,
		PARTNER_APP_ORIGIN: origin,
	};
	const app: unknown = Reflect.construct(PartnerApp, [undefined, env]);
	assert.ok(app instanceof PartnerApp);

	async function credentials(user: string) {
		const auth = randomUUID();
		const session = randomUUID();
		const token = randomUUID();
		const csrf = randomUUID();
		await f.db.query(
			`insert into doctorcre_auth."user"
				(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				values ($1, $2, 'Example broker', $3, true, now(), now())`,
			[auth, user, `${auth}@example.test`],
		);
		await f.db.query(
			`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
				values ($1, $1, 'google', $1, now(), now())`,
			[auth],
		);
		await f.db.query(
			`insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
				"createdAt", "updatedAt", "expiresAt")
			values ($1, $2, $3, $4, $5, now(), now(), now(), now() + interval '3 hours')`,
			[session, auth, token, origin, csrf],
		);
		const signature = createHmac("sha256", secret)
			.update(token)
			.digest("base64");
		return {
			session,
			headers: {
				Cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`,
				Origin: origin,
				"Sec-Fetch-Site": "same-origin",
				"x-carr-csrf": csrf,
			},
		};
	}
	const first = await credentials(f.owner);
	const second = await credentials(partnerB);
	const dispatch = (path: string, init: RequestInit = {}, sender = first) =>
		app.fetch(
			new Request(origin + path, {
				...init,
				headers: { ...sender.headers, ...init.headers },
			}),
		);
	const post = (body: object, sender = first, deal = f.deal) =>
		dispatch(
			route(deal),
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
			sender,
		);
	const pdf = randomUUID();
	const foreignPdf = randomUUID();
	const foreignProperty = randomUUID();
	const pdfHash = "b".repeat(64);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256) values
			('${pdf}', '${f.deal}', 'other', 'Example survey.pdf', 'example/survey', 'deal_documents', 'application/pdf', 80, '${pdfHash}'),
			('${foreignPdf}', '${f.siblingDeal}', 'other', 'Example second survey.pdf', 'example/other-survey', 'deal_documents', 'application/pdf', 80, '${pdfHash}');
		insert into property (id, address) values ('${foreignProperty}', 'Example second property');
		insert into deal_property (deal_id, property_id) values ('${f.siblingDeal}', '${foreignProperty}');
		commit`);
	return {
		...f,
		app,
		first,
		second,
		dispatch,
		post,
		pdf,
		pdfHash,
		foreignPdf,
		foreignProperty,
	};
}

function stage(baseRevision: number, candidates: CandidateInput[]) {
	return {
		command: "stageCandidates",
		baseRevision,
		idempotencyKey: randomUUID(),
		batch: { schemaVersion: 1, candidates },
	};
}

test("the partner draft stages, deduplicates source rows, keeps suite IDs, and rejects broken references", async (t) => {
	const f = await fixture(t);
	const candidate = (suite: string) =>
		({
			source: {
				kind: "listing",
				documentId: f.pdf,
				digest: f.pdfHash,
				page: 1,
				anchor: `row ${suite}`,
				provider: "Example survey",
			},
			identity: { address: { street: "Example Arcade" }, suite },
			propertyId: f.property,
			offering: "lease",
			facts: {},
			media: [],
		}) satisfies CandidateInput;
	const left = candidate("A");
	const right = candidate("B");
	const candidateBatch = stage(0, [
		{
			...left,
			propertyId: left.propertyId.toUpperCase(),
			source: {
				...left.source,
				documentId: left.source.documentId.toUpperCase(),
			},
		},
	]);
	const response = await f.post(candidateBatch);
	assert.equal(response.status, 200);
	const saved = presentationSaveSchema.parse(await response.json());
	const [leftId] = saved.presentation.websiteOrder;
	assert.ok(leftId);
	const next = presentationSaveSchema.parse(
		await (await f.post(stage(1, [left, right]))).json(),
	);
	assert.equal(next.presentation.websiteOrder.length, 2);
	const [sameId, rightId] = next.presentation.websiteOrder;
	assert.equal(sameId, leftId);
	assert.ok(rightId);
	const loaded = presentationDraftSchema.parse(
		await (await f.dispatch(route(f.deal))).json(),
	);
	assert.equal(loaded.presentation.candidates[rightId]?.identity.suite, "B");
	assert.ok(loaded.properties.some(({ id }) => id === f.property));
	for (const invalid of [
		{ ...left, propertyId: f.foreignProperty },
		{ ...left, source: { ...left.source, documentId: f.foreignPdf } },
		{ ...left, source: { ...left.source, digest: "f".repeat(64) } },
		{
			...left,
			media: [
				{ cropId: randomUUID(), kind: "photo", approval: "held" },
			] satisfies CandidateInput["media"],
		},
	]) {
		assert.equal((await f.post(stage(2, [invalid]))).status, 422);
	}
	const edit = {
		command: "applyPresentationEdits",
		baseRevision: 2,
		idempotencyKey: randomUUID(),
	};
	assert.equal(
		(
			await f.post({
				...edit,
				operations: [{ op: "setWebsiteOrder", candidateIds: [leftId, leftId] }],
			})
		).status,
		422,
	);
	assert.equal(
		(
			await f.post({
				...edit,
				operations: [
					{ op: "setWebsiteOrder", candidateIds: [leftId, randomUUID()] },
				],
			})
		).status,
		422,
	);
	const edited = presentationSaveSchema.parse(
		await (
			await f.post({
				...edit,
				operations: [
					{ op: "setWebsiteOrder", candidateIds: [rightId, leftId] },
					{
						op: "setWebsiteNote",
						candidateId: leftId,
						note: "Confirm space availability",
					},
				],
			})
		).json(),
	);
	assert.equal(edited.revision, 3);
	assert.deepEqual(edited.presentation.websiteOrder, [rightId, leftId]);
	assert.equal(
		edited.presentation.candidates[leftId]?.websiteNote,
		"Confirm space availability",
	);
	assert.equal(
		(await f.app.fetch(new Request(origin + route(f.deal)))).status,
		401,
	);
	assert.equal((await f.dispatch(route(randomUUID()))).status, 404);
	assert.equal(
		(await f.db.query("select from deal_presentation_revision")).rowCount,
		3,
	);
	assert.equal(
		(await f.db.query("select from portal_presentation_release")).rowCount,
		0,
	);
});

test("only one save from the same base revision wins, and the winner can replay", async (t) => {
	const f = await fixture(t);
	const candidate: CandidateInput = {
		source: { kind: "partner", rowKey: "one", attestation: "Partner entry" },
		identity: { address: { street: "Example Arcade" } },
		offering: "sale",
		facts: {},
		media: [],
	};
	const first = stage(0, [candidate]);
	const second = stage(0, [
		{ ...candidate, identity: { address: { street: "Example Annex" } } },
	]);
	const attempts = [
		{ body: first, sender: f.first },
		{ body: second, sender: f.second },
	];
	const results = await Promise.all(
		attempts.map(async ({ body, sender }) => ({
			body,
			sender,
			response: await f.post(body, sender),
		})),
	);
	assert.deepEqual(
		results.map(({ response }) => response.status).sort(),
		[200, 409],
	);
	const winner = results.find(({ response }) => response.ok);
	const loser = results.find(({ response }) => !response.ok);
	assert.ok(winner && loser);
	assert.equal(
		z.object({ latestRevision: z.number() }).parse(await loser.response.json())
			.latestRevision,
		1,
	);
	const saved = presentationSaveSchema.parse(await winner.response.json());
	const retry = await f.post(winner.body, winner.sender);
	assert.equal(retry.status, 200);
	assert.deepEqual(presentationSaveSchema.parse(await retry.json()), {
		...saved,
		replayed: true,
	});
	assert.equal(
		(await f.post({ ...winner.body, baseRevision: 1 }, winner.sender)).status,
		409,
	);
	assert.equal((await f.post(winner.body, loser.sender)).status, 409);
	assert.equal(
		(await f.db.query("select from deal_presentation_revision")).rowCount,
		1,
	);
});

test("PartnerApp validates private PNG and JPEG crops and scopes their reads to the filing deal", async (t) => {
	const f = await fixture(t);
	for (const [image, contentType, size] of [
		[samplePng, "image/png", 1],
		[sampleJpeg, "image/jpeg", 2],
	] as const) {
		const metadata: CropUpload = {
			documentId: f.pdf,
			documentDigest: f.pdfHash,
			page: 1,
			pageWidth: 612,
			pageHeight: 792,
			bounds: { x: 20, y: 20, width: 20, height: 20 },
			contentType,
			sha256: digest(image),
			bytes: image.length,
			pixelWidth: size,
			pixelHeight: size,
		};
		const upload = (crop: CropUpload, bytes = image, deal = f.deal) => {
			const body = new FormData();
			body.set("metadata", JSON.stringify(crop));
			body.set(
				"image",
				new Blob([Uint8Array.from(bytes)], { type: contentType }),
				"crop",
			);
			return f.dispatch(route(deal, "/crops"), { method: "POST", body });
		};
		const response = await upload({
			...metadata,
			documentId: metadata.documentId.toUpperCase(),
		});
		assert.equal(response.status, 201);
		const crop: CropRead = cropReadSchema.parse(await response.json());
		const download = route(f.deal, `/crops/${crop.cropId}`);
		const read = await f.dispatch(download);
		assert.equal(read.status, 200);
		assert.equal(read.headers.get("Cache-Control"), "private, no-store");
		assert.equal(read.headers.get("Content-Type"), contentType);
		assert.deepEqual(Buffer.from(await read.arrayBuffer()), image);
		assert.deepEqual(
			f.r2.objects.get(`presentations/${f.deal}/crops/${crop.sha256}`)?.data,
			image,
		);
		const {
			rows: [stored],
		} = await f.db.query(
			"select document_id, deal_id, metadata from deal_presentation_crop where id = $1",
			[crop.cropId],
		);
		assert.deepEqual(stored, { document_id: f.pdf, deal_id: f.deal, metadata });
		assert.equal(
			cropReadSchema.parse(await (await upload(metadata)).json()).cropId,
			crop.cropId,
		);
		assert.equal(
			(await f.app.fetch(new Request(origin + download))).status,
			401,
		);
		assert.equal(
			(await f.dispatch(route(f.siblingDeal, `/crops/${crop.cropId}`))).status,
			404,
		);
		assert.equal((await upload(metadata, image, f.siblingDeal)).status, 422);
		assert.equal(
			(await upload({ ...metadata, documentId: f.foreignPdf })).status,
			422,
		);
		assert.equal(
			(await upload({ ...metadata, documentDigest: "f".repeat(64) })).status,
			422,
		);
		assert.equal(
			(await upload({ ...metadata, sha256: "f".repeat(64) })).status,
			422,
		);
		assert.equal(
			(await upload({ ...metadata, pixelWidth: size + 1 })).status,
			422,
		);
		assert.equal((await upload({ ...metadata, page: 0 })).status, 422);
		assert.equal(
			(await upload({ ...metadata, bounds: { ...metadata.bounds, x: 611 } }))
				.status,
			422,
		);
		assert.equal(
			(await upload({ ...metadata, bytes: metadata.bytes + 1 })).status,
			422,
		);
		const malformed = Buffer.from("Example non-image");
		assert.equal(
			(
				await upload(
					{ ...metadata, sha256: digest(malformed), bytes: malformed.length },
					malformed,
				)
			).status,
			422,
		);
		const cross = stage(0, [
			{
				source: {
					kind: "listing",
					documentId: f.foreignPdf,
					digest: f.pdfHash,
					page: 1,
					anchor: "row",
					provider: "Example survey",
				},
				identity: { address: { street: "Example Arcade" } },
				offering: "lease",
				facts: {},
				media: [{ cropId: crop.cropId, approval: "held", kind: "photo" }],
			},
		]);
		assert.equal((await f.post(cross, f.first, f.siblingDeal)).status, 422);
	}
	const oversized = new Request(origin + route(f.deal, "/crops"), {
		method: "POST",
		headers: {
			...f.first.headers,
			"Content-Length": String(presentationCropByteLimit + 4097),
		},
		body: "x",
	});
	assert.equal((await f.app.fetch(oversized)).status, 413);
	assert.equal(
		(await f.db.query("select from deal_presentation_crop")).rowCount,
		2,
	);
});

test("the migrated release view reads under both portal roles while draft and asset tables stay private", async (t) => {
	const f = await fixture(t);
	const migration = await readSchema("add-client-portal-presentation.sql");
	const [concurrentIndex, schema] = migration.split("\nbegin;\n");
	assert.ok(concurrentIndex && schema);
	for (let run = 0; run < 2; run++) {
		await f.db.query(concurrentIndex);
		await f.db.query(`begin;\n${schema}`);
	}
	await f.db.query(
		`with chat as (
		insert into doc_conversation (owner_user_id) values ($1) returning id
	)
	insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id)
	select id, $1, 'presentation', $2 from chat`,
		[f.owner, f.deal],
	);
	const release = randomUUID();
	const itinerary = randomUUID();
	const clientUrl = new URL(f.connectionString);
	clientUrl.username = "engine_client_portal";
	const previewDigest = "d".repeat(64);
	const clientDigest = await f.db.query<{ digest: string }>(
		"select digest from portal_session where party_id = $1",
		[f.member],
	);
	const client = clientDigest.rows[0]?.digest;
	assert.ok(client);
	const plan = randomUUID();
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into deal_presentation_revision (deal_id, revision, presentation, saved_by)
			values ('${f.deal}', 1, '{"privateNote":"Private fixture"}', '${f.owner}');
		insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
			values ('${previewDigest}', 'preview', '${f.member}', '${f.deal}', '${f.owner}', '${f.first.session}', now() + interval '20 minutes');
		insert into tour_plan (id, deal_id, planned_on, planned_start_time) values ('${plan}', '${f.deal}', '2030-01-01', '09:00');
		insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values ('${plan}', '${f.property}', 1, '09:30');
		insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary) values ('${itinerary}', '${plan}', 1, '{"stops":[]}');
		insert into portal_release (id, deal_id, kind, subject_id, released_by)
			values ('${release}', '${f.deal}', 'tour_revision', '${itinerary}', '${f.owner}');
		commit`);
	const frozen: ReleaseProjection = releaseProjectionSchema.parse({
		schemaVersion: 1,
		templateVersion: 1,
		brand: {
			name: "Example practice",
			primaryColor: "#112233",
			accentColor: "#cc8833",
		},
		assets: [],
		kind: "tour",
		itineraryId: itinerary,
		pdf: "e".repeat(64),
		candidates: [],
	});
	assert.equal(frozen.kind, "tour");
	await assert.rejects(
		f.db.query(
			"insert into portal_presentation_release values ($1, $2, 'tour_revision', 1, $3, $4, 'example/packet')",
			[release, f.siblingDeal, frozen, frozen.pdf],
		),
		{ code: "23503" },
	);
	await f.db.query(
		"insert into portal_presentation_release values ($1, $2, 'tour_revision', 1, $3, $4, 'example/packet')",
		[release, f.deal, frozen, frozen.pdf],
	);
	for (const [kind, ref] of [
		["client", client],
		["preview", previewDigest],
	] as const) {
		const rows = await portalTransaction(clientUrl.href, kind, ref, (tx) =>
			tx.selectFrom("portal_presentation_releases").selectAll().execute(),
		);
		assert.deepEqual(rows, [
			{
				release_id: release,
				deal_id: f.deal,
				kind: "tour_revision",
				projection: frozen,
			},
		]);
		for (const relation of [
			"deal_presentation_revision",
			"deal_presentation_crop",
			"portal_presentation_release",
		]) {
			await assert.rejects(
				portalTransaction(clientUrl.href, kind, ref, (tx) =>
					sql`select * from ${sql.table(relation)}`.execute(tx),
				),
				{ code: "42501" },
			);
		}
	}
	await assert.rejects(
		f.db.query(
			"set role engine; update portal_presentation_release set projection = '{}'",
		),
		{ code: "42501" },
	);
	await f.db.query("reset role");
	await f.db.query(
		"update portal_release set withdrawn_at = now() where id = $1",
		[release],
	);
	assert.deepEqual(
		await portalTransaction(clientUrl.href, "client", client, (tx) =>
			tx.selectFrom("portal_presentation_releases").selectAll().execute(),
		),
		[],
	);
});

test("partners can approve and hold candidate crops via setMediaApproval and invalid crops are rejected", async (t) => {
	const f = await fixture(t);
	const metadata: CropUpload = {
		documentId: f.pdf,
		documentDigest: f.pdfHash,
		page: 1,
		pageWidth: 612,
		pageHeight: 792,
		bounds: { x: 20, y: 20, width: 20, height: 20 },
		contentType: "image/png",
		sha256: digest(samplePng),
		bytes: samplePng.length,
		pixelWidth: 1,
		pixelHeight: 1,
	};
	const uploadForm = new FormData();
	uploadForm.set("metadata", JSON.stringify(metadata));
	uploadForm.set(
		"image",
		new Blob([Uint8Array.from(samplePng)], { type: "image/png" }),
		"crop.png",
	);
	const uploaded = await f.dispatch(route(f.deal, "/crops"), {
		method: "POST",
		body: uploadForm,
	});
	assert.equal(uploaded.status, 201);
	const { cropId } = cropReadSchema.parse(await uploaded.json());

	const withCrop: CandidateInput = {
		source: {
			kind: "listing",
			documentId: f.pdf,
			digest: f.pdfHash,
			page: 1,
			anchor: "row crop A",
			provider: "Example survey",
		},
		identity: { address: { street: "100 Crop Plaza" }, suite: "101" },
		propertyId: f.property,
		offering: "lease",
		facts: {},
		media: [{ cropId, kind: "photo", approval: "held" }],
	};
	const withoutCrop: CandidateInput = {
		source: {
			kind: "listing",
			documentId: f.pdf,
			digest: f.pdfHash,
			page: 1,
			anchor: "row crop B",
			provider: "Example survey",
		},
		identity: { address: { street: "100 Crop Plaza" }, suite: "102" },
		propertyId: f.property,
		offering: "lease",
		facts: {},
		media: [],
	};
	const staged = presentationSaveSchema.parse(
		await (await f.post(stage(0, [withCrop, withoutCrop]))).json(),
	);
	const [candA, candB] = staged.presentation.websiteOrder;
	assert.ok(candA && candB);

	const missingCrop = await f.post({
		command: "applyPresentationEdits",
		baseRevision: 1,
		idempotencyKey: randomUUID(),
		operations: [
			{
				op: "setMediaApproval",
				candidateId: candA,
				cropId: randomUUID(),
				approval: "both",
			},
		],
	});
	assert.equal(missingCrop.status, 422);

	const wrongCandidate = await f.post({
		command: "applyPresentationEdits",
		baseRevision: 1,
		idempotencyKey: randomUUID(),
		operations: [
			{
				op: "setMediaApproval",
				candidateId: candB,
				cropId,
				approval: "both",
			},
		],
	});
	assert.equal(wrongCandidate.status, 422);

	const approved = await f.post({
		command: "applyPresentationEdits",
		baseRevision: 1,
		idempotencyKey: randomUUID(),
		operations: [
			{
				op: "setMediaApproval",
				candidateId: candA,
				cropId,
				approval: "both",
			},
		],
	});
	assert.equal(approved.status, 200);
	const afterApprove = presentationSaveSchema.parse(await approved.json());
	assert.equal(
		afterApprove.presentation.candidates[candA]?.media[0]?.approval,
		"both",
	);

	const heldAgain = await f.post({
		command: "applyPresentationEdits",
		baseRevision: 2,
		idempotencyKey: randomUUID(),
		operations: [
			{
				op: "setMediaApproval",
				candidateId: candA,
				cropId,
				approval: "held",
			},
		],
	});
	assert.equal(heldAgain.status, 200);
	const afterHold = presentationSaveSchema.parse(await heldAgain.json());
	assert.equal(
		afterHold.presentation.candidates[candA]?.media[0]?.approval,
		"held",
	);

	// Direct contract caller also applies setMediaApproval via editCandidate and rejects missing crops.
	const directCrop = randomUUID();
	const directCand = randomUUID();
	const directDraft = {
		candidates: {
			[directCand]: {
				id: directCand,
				source: {
					kind: "partner" as const,
					rowKey: "direct",
					attestation: "Partner entry",
				},
				identity: { address: { street: "200 Direct Way" } },
				offering: "lease" as const,
				facts: {},
				media: [
					{
						cropId: directCrop,
						kind: "photo" as const,
						approval: "held" as const,
					},
				],
			},
		},
		websiteOrder: [directCand],
		brand: { kind: "practice" as const },
	};
	applyEdits(directDraft, [
		{
			op: "setMediaApproval",
			candidateId: directCand,
			cropId: directCrop,
			approval: "website",
		},
	]);
	assert.equal(
		directDraft.candidates[directCand]?.media[0]?.approval,
		"website",
	);
	assert.throws(() =>
		applyEdits(directDraft, [
			{
				op: "setMediaApproval",
				candidateId: directCand,
				cropId: randomUUID(),
				approval: "both",
			},
		]),
	);
});
