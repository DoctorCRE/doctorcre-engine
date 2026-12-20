import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import type {
	CandidateInput,
	Presentation,
	PresentationPublication,
	PresentationPublicationState,
	PresentationReview,
} from "../../shared/presentation.ts";
import type { PresentationGuidanceReader } from "../../shared/presentation-guidance.ts";
import { verifyPresentationGuidanceRefs } from "../deals/presentation/doc-edits.ts";
import { packetObjectKey } from "../deals/presentation/packet/model.ts";
import { SESSION_COOKIE } from "../partner-auth.ts";
import { SaveRefusal } from "../save.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import {
	cookieNames,
	keyedDigest,
	randomToken,
	tokenDigest,
} from "./session.ts";
import { memoryBucket, pngFixture } from "./uploads.test-support.ts";

const partnerOrigin = "https://app.example.test";
const portalOrigin = "https://client.example.test";
const sha = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");
const pathOf = (href: string | undefined) => {
	const url = new URL(href ?? "/missing", portalOrigin);
	return url.pathname + url.search;
};
const json = (body: unknown, method = "POST") => ({
	method,
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});

type WebsiteReview = Extract<PresentationReview, { kind: "website" }>;
type TourReview = Extract<PresentationReview, { kind: "tour" }>;
type ClientWebsite = {
	properties: { property_id: string; photo_href: string | null }[];
	presentation: {
		release_id: string;
		candidates: {
			id: string;
			identity: { suite?: string };
			facts: { offeredArea?: { value: { amount: number } } };
			media: { cropId: string; href: string }[];
		}[];
	} | null;
};
type ClientTours = {
	tours: {
		id: string;
		responses: { response: string; mine: boolean }[];
		presentation: { release_id: string; packet_href: string } | null;
	}[];
};

async function presentationFixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const ids = {
		broker: randomUUID(),
		partnerB: randomUUID(),
		practice: randomUUID(),
		member: randomUUID(),
		stranger: randomUUID(),
		deal: randomUUID(),
		otherDeal: randomUUID(),
		property: randomUUID(),
		document: randomUUID(),
		plan: randomUUID(),
		email: randomUUID(),
		strangerEmail: randomUUID(),
	};
	const pdfBytes = Buffer.from("%PDF-1.7 example listing survey");
	const pdfDigest = sha(pdfBytes);
	const r2 = memoryBucket();
	const tokens = { member: randomToken(32), stranger: randomToken(32) };
	const portalSecret = randomToken(32);
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${ids.broker}', 'person', 'Example broker'), ('${ids.partnerB}', 'person', 'Example second broker'),
			('${ids.practice}', 'company', 'Example practice'), ('${ids.member}', 'person', 'Example client'),
			('${ids.stranger}', 'person', 'Example stranger');
		insert into app_user (id, slug, is_account_partner) values
			('${ids.broker}', 'partner_a', true), ('${ids.partnerB}', 'partner_b', true);
		insert into role (slug, label) values ('client_contact', 'Client contact'), ('client', 'Client');
		insert into document_kind (slug, label) values ('other', 'Other');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${ids.practice}';
		insert into party_role (party_id, role) values ('${ids.practice}', 'client');
		insert into client (party_id, owner_user_id) values ('${ids.practice}', '${ids.broker}');
		insert into deal (id, name, owner_user_id) values
			('${ids.deal}', 'Example deal', '${ids.broker}'), ('${ids.otherDeal}', 'Another example deal', '${ids.broker}');
		insert into deal_party (deal_id, party_id, role) values
			('${ids.deal}', '${ids.practice}', 'client'), ('${ids.deal}', '${ids.member}', 'client_contact'),
			('${ids.otherDeal}', '${ids.stranger}', 'client_contact');
		insert into party_email (id, party_id, address, label) values
			('${ids.email}', '${ids.member}', 'member@example.test', 'work'),
			('${ids.strangerEmail}', '${ids.stranger}', 'stranger@example.test', 'work');
		insert into portal_contact (party_id, email_id) values
			('${ids.member}', '${ids.email}'), ('${ids.stranger}', '${ids.strangerEmail}');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by) values
			('${ids.deal}', '${ids.member}', 'client_contact', '${ids.broker}'),
			('${ids.otherDeal}', '${ids.stranger}', 'client_contact', '${ids.broker}');
		insert into portal_session (digest, kind, party_id, email_id, expires_at) values
			('${await tokenDigest(tokens.member)}', 'client', '${ids.member}', '${ids.email}', now() + interval '6 days'),
			('${await tokenDigest(tokens.stranger)}', 'client', '${ids.stranger}', '${ids.strangerEmail}', now() + interval '6 days');
		insert into property (id, name, address) values ('${ids.property}', 'Example medical park', '10 Example Way');
		insert into deal_property (deal_id, property_id) values ('${ids.deal}', '${ids.property}');
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256) values
			('${ids.document}', '${ids.deal}', 'other', 'Example survey.pdf', 'example/survey', 'deal_documents',
			 'application/pdf', ${pdfBytes.length}, '${pdfDigest}');
		commit;
	`);

	const crop = async (pixel: number) => {
		const bytes = pngFixture(1, 1, Buffer.from([0, pixel, 64, 32]));
		const digest = sha(bytes);
		const metadata = {
			documentId: ids.document,
			documentDigest: pdfDigest,
			page: 1,
			pageWidth: 600,
			pageHeight: 800,
			bounds: { x: pixel, y: 10, width: 100, height: 80 },
			contentType: "image/png",
			sha256: digest,
			bytes: bytes.length,
			pixelWidth: 1,
			pixelHeight: 1,
		};
		const {
			rows: [row],
		} = await db.query<{ id: string }>(
			`insert into deal_presentation_crop (deal_id, document_id, metadata, created_by)
				values ($1, $2, $3, $4) returning id`,
			[ids.deal, ids.document, metadata, ids.broker],
		);
		if (!row) throw new Error("Crop fixture failed");
		r2.objects.set(`presentations/${ids.deal}/crops/${digest}`, {
			data: bytes,
			mime: "image/png",
		});
		return { id: row.id, bytes, digest };
	};
	const crops = {
		first: await crop(1),
		second: await crop(2),
		held: await crop(3),
	};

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
	let PartnerApp: typeof import("../worker-entry.ts").PartnerApp;
	try {
		({ PartnerApp } = await import("../worker-entry.ts"));
	} finally {
		hooks.deregister();
	}
	const authSecret = randomBytes(32).toString("hex");
	const background: Promise<unknown>[] = [];
	const mail: EmailMessageBuilder[] = [];
	const app: unknown = Reflect.construct(PartnerApp, [
		{
			waitUntil: (work: Promise<unknown>) => background.push(work),
			passThroughOnException() {},
			props: {},
		},
		{
			DATABASE_WRITER: { connectionString },
			DEAL_DOCUMENTS: r2.bucket,
			PARTNER_AUTH_DATABASE: { connectionString },
			PARTNER_AUTH_SECRET: authSecret,
			PARTNER_APP_ORIGIN: partnerOrigin,
			CLIENT_PORTAL_ORIGIN: portalOrigin,
			PORTAL_MAIL: {
				async send(message: EmailMessage | EmailMessageBuilder) {
					assert.ok("subject" in message);
					mail.push(message);
					return { messageId: randomUUID() };
				},
			},
		},
	]);
	assert.ok(app instanceof PartnerApp);
	async function credentials(user: string) {
		const [auth, session, token, csrf] = [
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
		];
		await db.query(
			`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				values ($1, $2, 'Example broker', $3, true, now(), now())`,
			[auth, user, `${auth}@example.test`],
		);
		await db.query(
			`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
				values ($1, $1, 'google', $1, now(), now())`,
			[auth],
		);
		await db.query(
			`insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
				"createdAt", "updatedAt", "expiresAt")
			values ($1, $2, $3, $4, $5, now(), now(), now(), now() + interval '3 hours')`,
			[session, auth, token, partnerOrigin, csrf],
		);
		const signature = createHmac("sha256", authSecret)
			.update(token)
			.digest("base64");
		return {
			session,
			headers: {
				Cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`,
				Origin: partnerOrigin,
				"Sec-Fetch-Site": "same-origin",
				"x-carr-csrf": csrf,
			},
		};
	}
	const first = await credentials(ids.broker);
	const second = await credentials(ids.partnerB);
	const partner = (
		suffix: string,
		init: RequestInit = {},
		sender = first,
		deal = ids.deal,
	) =>
		app.fetch(
			new Request(
				`${partnerOrigin}/api/engine/deals/${deal}/presentation${suffix}`,
				{ ...init, headers: { ...sender.headers, ...init.headers } },
			),
		);

	const previewToken = randomToken(32);
	await db.query(
		`insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
			values ($1, 'preview', $2, $3, $4, $5, now() + interval '30 minutes')`,
		[
			await tokenDigest(previewToken),
			ids.member,
			ids.deal,
			ids.broker,
			first.session,
		],
	);
	const portalEnv = {
		CLIENT_PORTAL_ORIGIN: portalOrigin,
		CLIENT_PORTAL_DATABASE: {
			connectionString: Object.assign(new URL(connectionString), {
				username: "engine_client_portal",
			}).href,
		},
		PORTAL_SESSION_SECRET: portalSecret,
		PORTAL_TURNSTILE_SITE_KEY: "fixture",
		PORTAL_TURNSTILE_SECRET: "fixture",
		PARTNER_APP_ORIGIN: partnerOrigin,
		PORTAL_SIGN_IN_LIMIT: { limit: async () => ({ success: false }) },
		PORTAL_MAIL: {
			async send() {
				throw new Error("Unexpected mail");
			},
		},
		DEAL_DOCUMENTS: r2.bucket,
		DATABASE_WRITER: { connectionString },
	} satisfies PortalBindings;
	type Viewer = "member" | "stranger" | "preview" | "anonymous";
	const client = async (
		path: string,
		init: RequestInit = {},
		who: Viewer = "member",
	) => {
		const headers = new Headers(init.headers);
		headers.set("Origin", portalOrigin);
		headers.set("Sec-Fetch-Site", "same-origin");
		if (who === "preview")
			headers.set("Cookie", `${cookieNames.preview}=${previewToken}`);
		else if (who !== "anonymous") {
			headers.set("Cookie", `${cookieNames.client}=${tokens[who]}`);
			headers.set(
				"X-Portal-CSRF",
				await keyedDigest(portalSecret, "csrf", tokens[who]),
			);
		}
		return routePortal(
			new Request(
				`${portalOrigin}${who === "preview" ? "/preview" : ""}${path}`,
				{ ...init, headers },
			),
			portalEnv,
			() => {},
		);
	};

	const listing = (anchor: string) => ({
		kind: "listing" as const,
		documentId: ids.document,
		digest: pdfDigest,
		page: 1,
		anchor,
		provider: "Example listing service",
	});
	const candidate = (
		suite: string,
		amount: number,
		cropId: string,
	): CandidateInput => ({
		source: listing(`Suite ${suite}`),
		identity: { address: { street: "10 Example Way" }, suite },
		propertyId: ids.property,
		offering: "lease",
		facts: {
			offeredArea: {
				state: "sourced",
				value: { amount, unit: "sq_ft" },
				evidence: [listing(`Suite ${suite} · Available SF`)],
			},
		},
		media: [{ cropId, kind: "photo", approval: "held" }],
	});
	const staged = await partner(
		"",
		json({
			command: "stageCandidates",
			baseRevision: 0,
			idempotencyKey: randomUUID(),
			batch: {
				schemaVersion: 1,
				candidates: [
					candidate("100", 1200, crops.first.id),
					candidate("200", 2400, crops.second.id),
				],
			},
		}),
	);
	assert.equal(staged.status, 200);
	const { presentation } = await staged.json<{ presentation: Presentation }>();
	const [suite100, suite200] = presentation.websiteOrder;
	assert.ok(suite100 && suite200);
	const approved: Presentation = structuredClone(presentation);
	for (const item of Object.values(approved.candidates))
		for (const media of item.media) media.approval = "both";
	approved.candidates[suite200]?.media.push({
		cropId: crops.held.id,
		kind: "floor_plan",
		approval: "held",
	});
	// No partner edit exists yet for media approval, so the reviewed asset rights land as a revision row.
	await db.query(
		`insert into deal_presentation_revision (deal_id, revision, presentation, saved_by) values ($1, 2, $2, $3)`,
		[ids.deal, approved, ids.broker],
	);

	const edit = async (operations: unknown[], baseRevision: number) => {
		const response = await partner(
			"",
			json({
				command: "applyPresentationEdits",
				baseRevision,
				idempotencyKey: randomUUID(),
				operations,
			}),
		);
		assert.equal(response.status, 200, await response.clone().text());
		return response.json<{ revision: number; presentation: Presentation }>();
	};
	const review = async (body: unknown, sender = first) => {
		const response = await partner("/review", json(body), sender);
		assert.equal(response.status, 200, await response.clone().text());
		return response.json<PresentationReview>();
	};
	const publish = (body: unknown, sender = first) =>
		partner("/publish", json(body), sender);
	const count = async (query: string) =>
		Number(
			(
				await db.query<{ count: string }>(
					`select count(*) as count from ${query}`,
					[ids.deal],
				)
			).rows[0]?.count,
		);
	const packet = (label: string) => {
		const bytes = Buffer.from(`%PDF-1.7 example packet ${label}\n%%EOF\n`);
		const digest = sha(bytes);
		r2.objects.set(packetObjectKey(ids.deal, digest), {
			data: bytes,
			mime: "application/pdf",
		});
		return { bytes, digest };
	};
	return {
		...ids,
		db,
		r2,
		crops,
		suite100,
		suite200,
		approved,
		partner,
		first,
		second,
		client,
		edit,
		review,
		publish,
		count,
		packet,
		mail,
		settled: async () => {
			await Promise.all(background.splice(0));
			return mail.map(({ to, subject }) => ({ to, subject }));
		},
	};
}

type Fixture = Awaited<ReturnType<typeof presentationFixture>>;

async function reviewWebsite(f: Fixture, sender = f.first) {
	const review = await f.review({ kind: "website" }, sender);
	assert.equal(review.kind, "website");
	return review as WebsiteReview;
}

const approval = (review: WebsiteReview) => ({
	propertyIds: review.sharing.map(({ propertyId }) => propertyId),
	audience: review.audience.map(({ partyId }) => partyId),
});

test("website publish needs the reviewed sharing approval and then releases both suites with one compatibility row", async (t) => {
	const f = await presentationFixture(t);
	const review = await reviewWebsite(f);
	assert.equal(review.target.revision, 2);
	assert.equal(review.target.websiteBase, null);
	assert.deepEqual(
		review.projection.candidates.map(({ id }) => id),
		[f.suite100, f.suite200],
	);
	assert.deepEqual(
		review.projection.candidates.map(({ media }) =>
			media.map(({ cropId }) => cropId),
		),
		[[f.crops.first.id], [f.crops.second.id]],
	);
	assert.deepEqual(review.projection.compatibility, [
		{
			propertyId: f.property,
			candidateId: f.suite100,
			photoCropId: f.crops.first.id,
		},
	]);
	assert.deepEqual(review.sharing, [
		{
			propertyId: f.property,
			label: "Example medical park",
			alreadyShared: false,
		},
	]);
	assert.deepEqual(review.audience, [
		{ partyId: f.member, name: "Example client" },
	]);
	assert.equal(review.url, null);

	const key = randomUUID();
	const unapproved = await f.publish({
		idempotencyKey: key,
		target: review.target,
	});
	assert.equal(unapproved.status, 422);
	const wrongAudience = await f.publish({
		idempotencyKey: randomUUID(),
		target: review.target,
		sharing: { propertyIds: [f.property], audience: [] },
	});
	assert.equal(wrongAudience.status, 409);
	assert.equal(await f.count("portal_release where deal_id = $1"), 0);
	assert.equal(
		await f.count("deal_client_website where deal_id = $1"),
		0,
		"a refused publish registers nothing",
	);

	const request = {
		idempotencyKey: key,
		target: review.target,
		sharing: approval(review),
	};
	const published = await f.publish(request);
	assert.equal(published.status, 200, await published.clone().text());
	const result = await published.json<PresentationPublication>();
	assert.equal(result.kind, "website");
	assert.ok(result.kind === "website");
	assert.match(
		result.url,
		/^https:\/\/client\.example\.test\/w\/[0-9a-f-]{36}$/,
	);
	assert.equal(result.propertyReleaseIds.length, 1);
	const replay = await (
		await f.publish(request)
	).json<PresentationPublication>();
	assert.deepEqual(replay, { replayed: true, ...result });
	assert.deepEqual(await f.settled(), [
		{
			to: "member@example.test",
			subject: "Example broker updated your property website",
		},
	]);
	assert.doesNotMatch(
		JSON.stringify(f.mail),
		/Example medical park|Example Way|Example deal|Suite/,
	);

	const { rows: releases } = await f.db.query<{
		kind: string;
		subject_id: string | null;
	}>(
		"select kind, subject_id from portal_release where deal_id = $1 and withdrawn_at is null order by kind",
		[f.deal],
	);
	assert.deepEqual(releases, [
		{ kind: "property", subject_id: f.property },
		{ kind: "website_revision", subject_id: null },
	]);
	const { rows: compatibility } = await f.db.query(
		`select p.property_id, p.position, a.approval_ref from deal_client_website_property p
			join deal_client_website w on w.slug = p.slug
			left join deal_client_website_photo_approval a
				on (a.slug, a.revision, a.property_id) = (p.slug, p.revision, p.property_id)
			where w.deal_id = $1`,
		[f.deal],
	);
	assert.deepEqual(compatibility, [
		{
			property_id: f.property,
			position: 1,
			approval_ref: f.crops.first.digest,
		},
	]);
	const copied = [...f.r2.objects].filter(([path]) =>
		path.startsWith("website-assets/"),
	);
	assert.equal(copied.length, 1);
	assert.deepEqual(copied[0]?.[1].data, f.crops.first.bytes);
	const {
		rows: [frozen],
	} = await f.db.query<{
		draft_revision: number;
		projection: { candidates: { id: string }[] };
	}>(
		"select draft_revision, projection from portal_presentation_release where release_id = $1",
		[result.releaseId],
	);
	assert.equal(frozen?.draft_revision, 2);
	assert.deepEqual(
		frozen?.projection.candidates.map(({ id }) => id),
		[f.suite100, f.suite200],
	);

	const website = await f.client(`/deals/${f.deal}/website`);
	assert.equal(website.status, 200);
	const page = await website.json<ClientWebsite>();
	assert.equal(page.properties.length, 1);
	assert.ok(page.properties[0]?.photo_href);
	assert.deepEqual(
		page.presentation?.candidates.map(({ identity, facts }) => [
			identity.suite,
			facts.offeredArea?.value.amount,
		]),
		[
			["100", 1200],
			["200", 2400],
		],
	);
	const media = page.presentation?.candidates[1]?.media[0];
	assert.equal(media?.cropId, f.crops.second.id);
	const image = await f.client(pathOf(media?.href));
	assert.equal(image.status, 200);
	assert.equal(image.headers.get("Cache-Control"), "private, no-store");
	assert.equal(image.headers.get("X-Content-Type-Options"), "nosniff");
	assert.equal(image.headers.get("Content-Type"), "image/png");
	assert.deepEqual(
		Buffer.from(await image.arrayBuffer()),
		f.crops.second.bytes,
	);

	const reaction = await f.client(
		`/deals/${f.deal}/properties/${f.property}/reaction`,
		json({ reaction: "love", note: "Example shared note" }),
	);
	assert.equal(reaction.status, 200, await reaction.clone().text());
	const shortlist = await (await f.client(`/deals/${f.deal}/properties`)).json<{
		properties: {
			property_id: string;
			reactions: { reaction: string; mine: boolean }[];
		}[];
	}>();
	assert.deepEqual(
		shortlist.properties.map(({ property_id, reactions }) => [
			property_id,
			reactions.map(({ reaction, mine }) => [reaction, mine]),
		]),
		[[f.property, [["love", true]]]],
	);

	const state = await (
		await f.partner("/publication")
	).json<PresentationPublicationState>();
	assert.deepEqual(state.website, {
		releaseId: result.releaseId,
		websiteRevision: result.websiteRevision,
		draftRevision: 2,
		url: result.url,
	});
	assert.deepEqual(state.sharedProperties, [
		{ propertyId: f.property, releaseId: result.propertyReleaseIds[0] },
	]);
	const again = await reviewWebsite(f);
	assert.deepEqual(again.target.websiteBase, {
		releaseId: result.releaseId,
		revision: result.websiteRevision,
	});
	assert.equal(again.sharing[0]?.alreadyShared, true);
	assert.equal(again.url, result.url);
});

test("only a current review publishes, and a failed website transaction leaves its property releases uncommitted", async (t) => {
	const f = await presentationFixture(t);
	const [mine, theirs] = await Promise.all([
		reviewWebsite(f),
		reviewWebsite(f, f.second),
	]);
	assert.deepEqual(mine.target, theirs.target);

	await f.db.query(`create function fail_presentation_release() returns trigger language plpgsql as $$
		begin raise exception 'Example interrupted publish'; end $$;
		create trigger fail_presentation_release before insert on portal_presentation_release
		for each row execute function fail_presentation_release()`);
	const key = randomUUID();
	const request = {
		idempotencyKey: key,
		target: mine.target,
		sharing: approval(mine),
	};
	const interrupted = await f.publish(request);
	assert.equal(interrupted.status, 503);
	assert.equal(await f.count("portal_release where deal_id = $1"), 0);
	assert.equal(await f.count("deal_client_website where deal_id = $1"), 0);
	assert.equal(
		[...f.r2.objects.keys()].filter((path) =>
			path.startsWith("website-assets/"),
		).length,
		0,
		"the failed attempt removes only its own copied photo",
	);
	await f.db.query(
		"drop trigger fail_presentation_release on portal_presentation_release",
	);

	assert.equal((await f.publish(request)).status, 200);
	const stale = await f.publish(
		{
			idempotencyKey: randomUUID(),
			target: theirs.target,
			sharing: approval(theirs),
		},
		f.second,
	);
	assert.equal(
		stale.status,
		409,
		"the second partner's review predates the first release",
	);
	assert.equal(
		await f.count(
			"portal_release where deal_id = $1 and kind = 'website_revision'",
		),
		1,
	);
	assert.equal(
		await f.count("portal_release where deal_id = $1 and kind = 'property'"),
		1,
	);

	const current = await reviewWebsite(f);
	await f.edit(
		[
			{
				op: "setWebsiteNote",
				candidateId: f.suite200,
				note: "Example corner suite",
			},
		],
		2,
	);
	const edited = await f.publish({
		idempotencyKey: randomUUID(),
		target: current.target,
		sharing: approval(current),
	});
	assert.equal(edited.status, 409, "an edit after review needs a fresh review");
	const fresh = await reviewWebsite(f);
	const republished = await f.publish({
		idempotencyKey: randomUUID(),
		target: fresh.target,
		sharing: approval(fresh),
	});
	assert.equal(republished.status, 200);
	assert.equal(
		await f.count(
			"portal_release where deal_id = $1 and kind = 'property' and withdrawn_at is null",
		),
		1,
		"the existing property release is reused",
	);
});

test("an unmigrated legacy website keeps its parity review ahead of the builder", async (t) => {
	const f = await presentationFixture(t);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash)
			values ('example-legacy', '${f.deal}', '${f.practice}', public.crypt('example-hash', public.gen_salt('bf', 12)));
		insert into portal_website_redirect (deal_id, legacy_slug) values ('${f.deal}', 'example-legacy');
		commit`);
	const review = await reviewWebsite(f);
	const refused = await f.publish({
		idempotencyKey: randomUUID(),
		target: review.target,
		sharing: approval(review),
	});
	assert.equal(refused.status, 409);
	const {
		rows: [redirect],
	} = await f.db.query(
		"select migrated_at from portal_website_redirect where deal_id = $1",
		[f.deal],
	);
	assert.deepEqual(redirect, { migrated_at: null });
	assert.equal(await f.count("portal_release where deal_id = $1"), 0);
});

async function stageTour(f: Fixture, planRevision: number, time: string) {
	const { presentation, revision } = await f.edit(
		[
			{
				op: "setTour",
				tour: {
					target: { planId: f.plan, baseRevision: planRevision },
					stops: [
						{
							id: "6a3f1d2e-1111-4a5b-8c9d-000000000001",
							candidateId: f.suite100,
							appointmentLocal: time,
							destination: { state: "pending" },
						},
					],
				},
			},
		],
		Number(
			(
				await f.db.query<{ revision: number }>(
					"select max(revision) as revision from deal_presentation_revision where deal_id = $1",
					[f.deal],
				)
			).rows[0]?.revision,
		),
	);
	assert.ok(presentation.tour);
	return revision;
}

async function publishTour(f: Fixture, pdf: string) {
	const review = (await f.review({
		kind: "tour",
		pdf,
		timeZone: "America/Chicago",
	})) as TourReview;
	assert.equal(review.kind, "tour");
	const response = await f.publish({
		idempotencyKey: randomUUID(),
		target: review.target,
		timeZone: "America/Chicago",
	});
	return { review, response };
}

test("tour publish binds its exact packet; a content refresh keeps RSVP and retires the old PDF; an itinerary change keeps the stale-response path", async (t) => {
	const f = await presentationFixture(t);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into tour_plan (id, deal_id, planned_on, planned_start_time) values ('${f.plan}', '${f.deal}', '2030-01-01', '09:00');
		insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values ('${f.plan}', '${f.property}', 1, '09:30');
		commit`);
	const planRevision = async () =>
		Number(
			(
				await f.db.query<{ revision: number }>(
					"select revision from tour_plan where id = $1",
					[f.plan],
				)
			).rows[0]?.revision,
		);
	const base = await planRevision();
	await stageTour(f, base, "09:30");
	const one = f.packet("one");
	const missing = await f.partner(
		"/review",
		json({ kind: "tour", pdf: "c".repeat(64), timeZone: "America/Chicago" }),
	);
	assert.equal(missing.status, 422, "an unrendered packet cannot be reviewed");

	const stale = (await f.review({
		kind: "tour",
		pdf: one.digest,
		timeZone: "America/Chicago",
	})) as TourReview;
	assert.deepEqual(stale.target.planBase, {
		planId: f.plan,
		baseRevision: base,
	});
	await f.db.query(`begin; set local engine.job = 'old_system';
		update tour_plan set notes = 'Example plan edit' where id = '${f.plan}'; commit`);
	const raced = await f.publish({
		idempotencyKey: randomUUID(),
		target: stale.target,
		timeZone: "America/Chicago",
	});
	assert.equal(
		raced.status,
		409,
		"an intervening tour-plan edit invalidates the review",
	);
	assert.equal(await f.count("portal_release where deal_id = $1"), 0);

	assert.equal(await planRevision(), base + 1);
	await stageTour(f, base + 1, "09:30");
	const first = await publishTour(f, one.digest);
	assert.equal(first.response.status, 200, await first.response.clone().text());
	const published = await first.response.json<PresentationPublication>();
	assert.ok(published.kind === "tour");
	assert.equal(published.pdf, one.digest);
	const tourNotice = {
		to: "member@example.test",
		subject: "Example broker shared a tour plan",
	};
	assert.deepEqual(await f.settled(), [tourNotice]);

	const tours = await (
		await f.client(`/deals/${f.deal}/tours`)
	).json<ClientTours>();
	const tour = tours.tours[0];
	assert.equal(tour?.id, published.itineraryId);
	assert.ok(tour?.presentation);
	const href = new URL(tour.presentation.packet_href, portalOrigin);
	assert.equal(href.searchParams.get("pdf"), one.digest);
	const download = await f.client(href.pathname + href.search);
	assert.equal(download.status, 200);
	assert.equal(download.headers.get("Content-Type"), "application/pdf");
	assert.equal(download.headers.get("Cache-Control"), "private, no-store");
	assert.match(
		download.headers.get("Content-Disposition") ?? "",
		/^attachment; filename="[A-Za-z0-9._-]+\.pdf"$/,
	);
	assert.deepEqual(Buffer.from(await download.arrayBuffer()), one.bytes);

	assert.equal(
		(await f.client(href.pathname + href.search, {}, "preview")).status,
		200,
	);
	assert.notEqual(
		(await f.client(href.pathname + href.search, {}, "anonymous")).status,
		200,
	);
	assert.equal(
		(await f.client(href.pathname + href.search, {}, "stranger")).status,
		404,
	);
	assert.equal(
		(await f.client(`${href.pathname}?pdf=${"d".repeat(64)}`)).status,
		404,
		"a guessed packet digest is not bound to the itinerary",
	);
	const rsvp = await f.client(
		`/deals/${f.deal}/tours/${published.itineraryId}/response`,
		json({ tour_revision_id: published.itineraryId, response: "confirmed" }),
	);
	assert.equal(rsvp.status, 200, await rsvp.clone().text());

	const two = f.packet("two");
	const refresh = await publishTour(f, two.digest);
	assert.equal(refresh.response.status, 200);
	const refreshed = await refresh.response.json<PresentationPublication>();
	assert.ok(refreshed.kind === "tour");
	assert.equal(
		refreshed.itineraryId,
		published.itineraryId,
		"a content refresh keeps the itinerary",
	);
	assert.notEqual(refreshed.releaseId, published.releaseId);
	assert.deepEqual(
		await f.settled(),
		[tourNotice],
		"a packet refresh of the same itinerary mails nobody again",
	);
	assert.equal(
		(await f.client(href.pathname + href.search)).status,
		404,
		"the old PDF URL is retired",
	);
	const after = await (
		await f.client(`/deals/${f.deal}/tours`)
	).json<ClientTours>();
	assert.deepEqual(
		after.tours[0]?.responses.map(({ response, mine }) => [response, mine]),
		[["confirmed", true]],
	);
	const current = new URL(
		after.tours[0]?.presentation?.packet_href ?? "/missing",
		portalOrigin,
	);
	assert.equal(current.searchParams.get("pdf"), two.digest);
	assert.equal((await f.client(current.pathname + current.search)).status, 200);

	await stageTour(f, base + 1, "10:15");
	const moved = await publishTour(f, two.digest);
	assert.equal(moved.response.status, 200, await moved.response.clone().text());
	const changed = await moved.response.json<PresentationPublication>();
	assert.ok(changed.kind === "tour");
	assert.notEqual(changed.itineraryId, published.itineraryId);
	assert.deepEqual(await f.settled(), [tourNotice, tourNotice]);
	const {
		rows: [stop],
	} = await f.db.query(
		"select planned_start_time from tour_stop where tour_plan_id = $1",
		[f.plan],
	);
	assert.deepEqual(stop, { planned_start_time: "10:15" });
	const late = await f.client(
		`/deals/${f.deal}/tours/${f.plan}/response`,
		json({
			tour_revision_id: published.itineraryId,
			response: "needs_reschedule",
		}),
	);
	assert.equal(late.status, 409);
	assert.equal((await late.json<{ error: string }>()).error, "stale_revision");
	assert.equal((await f.client(current.pathname + current.search)).status, 404);
	const state = await (
		await f.partner("/publication")
	).json<PresentationPublicationState>();
	assert.deepEqual(
		state.tours.map(({ itineraryId, pdf }) => [itineraryId, pdf]),
		[[changed.itineraryId, two.digest]],
	);
});

test("client reads of presentation media and packets are bound to the current authorized release", async (t) => {
	const f = await presentationFixture(t);
	const legacy = await f.client(`/deals/${f.deal}/website`);
	assert.equal(legacy.status, 404, "nothing is published yet");
	const review = await reviewWebsite(f);
	const published = await (
		await f.publish({
			idempotencyKey: randomUUID(),
			target: review.target,
			sharing: approval(review),
		})
	).json<PresentationPublication>();
	assert.ok(published.kind === "website");
	const mediaPath = (
		crop: string,
		release = published.releaseId,
		deal = f.deal,
	) => `/deals/${deal}/media/${crop}?release=${release}`;

	assert.equal((await f.client(mediaPath(f.crops.first.id))).status, 200);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${f.otherDeal}', '${f.member}', 'client_contact');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values ('${f.otherDeal}', '${f.member}', 'client_contact', '${f.broker}');
		commit`);
	assert.equal(
		(
			await f.client(
				mediaPath(f.crops.first.id, published.releaseId, f.otherDeal),
			)
		).status,
		404,
		"a release is read only under its own deal",
	);
	const preview = await f.client(mediaPath(f.crops.first.id), {}, "preview");
	assert.equal(
		preview.status,
		200,
		"View as reads what the selected contact can read",
	);
	assert.equal(
		(await f.client(`/deals/${f.deal}/website`, {}, "preview")).status,
		200,
	);
	const anonymous = await f.client(
		mediaPath(f.crops.first.id),
		{},
		"anonymous",
	);
	assert.notEqual(anonymous.status, 200);
	assert.equal(
		(await f.client(mediaPath(f.crops.first.id), {}, "stranger")).status,
		404,
	);
	assert.equal(
		(
			await f.client(
				mediaPath(f.crops.first.id, published.releaseId, f.otherDeal),
				{},
				"stranger",
			)
		).status,
		404,
		"wrong deal",
	);
	assert.equal(
		(await f.client(mediaPath(f.crops.held.id))).status,
		404,
		"a guessed draft asset is not part of the release",
	);
	assert.equal(
		(await f.client(mediaPath(f.crops.first.id, randomUUID()))).status,
		404,
	);

	await f.edit(
		[{ op: "setWebsiteOrder", candidateIds: [f.suite200, f.suite100] }],
		2,
	);
	const next = await reviewWebsite(f);
	const superseding = await (
		await f.publish({
			idempotencyKey: randomUUID(),
			target: next.target,
			sharing: approval(next),
		})
	).json<PresentationPublication>();
	assert.ok(superseding.kind === "website");
	assert.equal(
		(await f.client(mediaPath(f.crops.first.id))).status,
		404,
		"superseded",
	);
	assert.equal(
		(await f.client(mediaPath(f.crops.first.id, superseding.releaseId))).status,
		200,
	);
	const reordered = await (
		await f.client(`/deals/${f.deal}/website`)
	).json<ClientWebsite>();
	assert.deepEqual(
		reordered.presentation?.candidates.map(({ id }) => id),
		[f.suite200, f.suite100],
	);
	assert.equal(reordered.properties.length, 1);

	await f.db.query(
		"update portal_release set withdrawn_at = now() where id = $1",
		[superseding.releaseId],
	);
	assert.equal(
		(await f.client(mediaPath(f.crops.first.id, superseding.releaseId))).status,
		404,
		"withdrawn",
	);
	await f.db.query(
		"update portal_release set withdrawn_at = null where id = $1",
		[superseding.releaseId],
	);
	await f.db.query(
		"update portal_enrollment set revoked_at = now() where party_id = $1",
		[f.member],
	);
	const revoked = await f.client(
		mediaPath(f.crops.first.id, superseding.releaseId),
	);
	assert.equal(revoked.status, 303, "a revoked contact is sent to sign in");
	assert.equal(revoked.headers.get("Location"), "/sign-in");
});

test("a legacy website release with no presentation projection keeps rendering its cards", async (t) => {
	const f = await presentationFixture(t);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
			values ('example-portal', '${f.deal}', '${f.practice}', '$2b$12$${".".repeat(52)}B', now());
		insert into deal_client_website_revision (slug, revision) values ('example-portal', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, address)
			values ('example-portal', 1, '${f.property}', 1, '10 Example Way');
		update deal_client_website_revision set published_at = now() where slug = 'example-portal';
		insert into portal_release (deal_id, kind, website_slug, website_revision, released_by)
			values ('${f.deal}', 'website_revision', 'example-portal', 1, '${f.broker}');
		commit`);
	const page = await (
		await f.client(`/deals/${f.deal}/website`)
	).json<ClientWebsite>();
	assert.equal(page.presentation, null);
	assert.deepEqual(
		page.properties.map(({ property_id }) => property_id),
		[f.property],
	);
	const review = await reviewWebsite(f);
	assert.equal(review.target.websiteBase?.revision, 1);
});

test("partners stage and review presentation guidance from the deal", async (t) => {
	const f = await presentationFixture(t);
	type Guidance = {
		suggestions: unknown[];
		reviews: { itemId: string; status: string; scope: string }[];
		current: unknown[];
	};
	const read = async (sender = f.first) =>
		(await f.partner("/guidance", {}, sender)).json<Guidance>();
	assert.deepEqual(await read(), { suggestions: [], reviews: [], current: [] });
	const request = {
		idempotencyKey: randomUUID(),
		scope: "personal",
		body: { kind: "presentation_copy", text: "Lead with parking access" },
	};
	const staged = await f.partner("/guidance", json(request));
	assert.equal(staged.status, 200, await staged.clone().text());
	const first = await staged.json<{ itemId: string; staged: boolean }>();
	assert.equal(first.staged, true);
	assert.deepEqual(await (await f.partner("/guidance", json(request))).json(), {
		replayed: true,
		...first,
	});
	assert.deepEqual(
		(await read()).reviews.map(({ itemId, status, scope }) => [
			itemId,
			status,
			scope,
		]),
		[[first.itemId, "proposed", "personal"]],
	);
	assert.deepEqual((await read(f.second)).reviews, []);
	const leaked = await f.partner(
		"/guidance",
		json({
			...request,
			idempotencyKey: randomUUID(),
			body: { kind: "presentation_copy", text: "Mention 10 Example Way first" },
		}),
	);
	assert.equal(
		leaked.status,
		422,
		"a client fact never becomes practice guidance",
	);
});

test("a reviewed Doc change bound to a stale guidance revision is refused", async () => {
	const itemId = randomUUID();
	let version = 1;
	const reader: PresentationGuidanceReader = async () => [
		{ kind: "presentation_copy", itemId, version, text: "Lead with parking" },
	];
	const scope = {
		dealId: randomUUID(),
		partnerId: randomUUID(),
		effectiveOn: "2030-01-01",
	};
	assert.equal(
		await verifyPresentationGuidanceRefs(
			scope,
			[{ itemId, version: 1 }],
			reader,
		),
		true,
	);
	version = 2;
	await assert.rejects(
		verifyPresentationGuidanceRefs(scope, [{ itemId, version: 1 }], reader),
		(error) =>
			error instanceof SaveRefusal &&
			error.refusal.status === 409 &&
			error.refusal.error === "guidance_changed",
	);
});
