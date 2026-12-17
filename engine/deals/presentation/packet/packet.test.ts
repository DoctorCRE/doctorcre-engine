import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import type {
	CandidateInput,
	Presentation,
} from "../../../../shared/presentation.ts";
import type { CropUpload } from "../../../../shared/presentation-crop.ts";
import {
	type ReleaseProjection,
	releaseProjectionSchema,
} from "../../../../shared/presentation-release.ts";
import type { TourRouteFetchOutcome } from "../../../../shared/tours.ts";
import { portalTransaction } from "../../../client-portal/transaction.ts";
import {
	laneCFixture,
	pngFixture,
	sampleJpeg,
	samplePdf,
	samplePng,
} from "../../../client-portal/uploads.test-support.ts";
import { SESSION_COOKIE } from "../../../partner-auth.ts";
import { projectPresentationTour } from "../route/projection.ts";
import { tourPacketReceiptSchema } from "./contract.ts";
import {
	DEFAULT_PRACTICE_BRAND,
	PACKET_FONT_R2_KEY,
	PACKET_TEMPLATE_VERSION,
	type PacketImageAsset,
	packetFontFromBytes,
	packetImageFromBytes,
	packetObjectKey,
} from "./model.ts";
import { buildTourPacketProjection } from "./projection.ts";
import {
	assertSelfContainedPacketHtml,
	createBrowserRunPdfRenderer,
	PacketRenderError,
	renderTourPacket,
	validateRenderedPdf,
} from "./render.ts";
import { createPresentationPacketRoute } from "./route.ts";
import { planTourPacketPages, renderTourPacketHtml } from "./template.ts";

const origin = "https://app.example.test";
const route = (deal: string, suffix = "") =>
	`/api/engine/deals/${deal}/presentation${suffix}`;
const digest = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

function solidPng(
	width: number,
	height: number,
	rgb: [number, number, number],
) {
	const stride = 1 + width * 3;
	const pixels = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) {
		pixels[y * stride] = 0;
		for (let x = 0; x < width; x++) {
			const offset = y * stride + 1 + x * 3;
			pixels[offset] = rgb[0];
			pixels[offset + 1] = rgb[1];
			pixels[offset + 2] = rgb[2];
		}
	}
	return pngFixture(width, height, pixels);
}

function sampleMultiPagePdf(pageCount: number): Buffer {
	const pagesRef = "2 0 R";
	const kids: string[] = [];
	const objects: string[] = [
		"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
		"",
	];
	for (let index = 0; index < pageCount; index++) {
		const id = 3 + index;
		kids.push(`${id} 0 R`);
		objects.push(
			`${id} 0 obj\n<< /Type /Page /Parent ${pagesRef} /MediaBox [0 0 612 792] >>\nendobj\n`,
		);
	}
	objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>\nendobj\n`;
	let body = "%PDF-1.4\n";
	const offsets: number[] = [];
	for (const obj of objects) {
		offsets.push(body.length);
		body += obj;
	}
	const xrefStart = body.length;
	let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) {
		xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
	}
	return Buffer.from(
		`${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`,
	);
}

function sampleRichPresentation() {
	const docId = randomUUID();
	const docDigest = "a".repeat(64);
	const cand1 = randomUUID();
	const cand2 = randomUUID();
	const cand3 = randomUUID();
	const stop1 = randomUUID();
	const stop2 = randomUUID();
	const stop3 = randomUUID();
	const photoCrop = randomUUID();
	const floorPlanCrop = randomUUID();
	const heldCrop = randomUUID();
	const websiteOnlyCrop = randomUUID();

	const presentation: Presentation = {
		brand: { kind: "practice" },
		websiteOrder: [cand1, cand2, cand3],
		candidates: {
			[cand1]: {
				id: cand1,
				source: {
					kind: "listing",
					documentId: docId,
					digest: docDigest,
					page: 2,
					anchor: "row-1",
					provider: "Example Listings",
					reportDate: "2030-04-15",
				},
				identity: {
					address: {
						street: "100 Example Medical Pavilion at Northgate Commons Parkway",
						city: "Austin",
						region: "TX",
						postalCode: "78758",
					},
					suite: "210",
					listingKey: "INTERNAL-SECRET-KEY-1",
				},
				offering: "lease",
				websiteNote:
					"Internal website-only remark that must not appear in packet",
				facts: {
					leaseRate: {
						state: "sourced",
						value: {
							amount: [28.5, 31],
							unit: "USD_per_sq_ft",
							period: "year",
							basis: "nnn",
						},
						evidence: [
							{
								kind: "listing",
								documentId: docId,
								digest: docDigest,
								page: 2,
								anchor: "rate-1",
								provider: "Example Listings",
								reportDate: "2030-04-15",
							},
						],
					},
					offeredArea: {
						state: "sourced",
						value: { amount: 2450, unit: "sq_ft" },
						evidence: [
							{
								kind: "listing",
								documentId: docId,
								digest: docDigest,
								page: 2,
								anchor: "area-1",
								provider: "Example Listings",
							},
						],
					},
					buildingArea: {
						state: "sourced",
						value: { amount: 18500, unit: "sq_ft" },
						evidence: [
							{
								kind: "research",
								provider: "Example County Appraisal",
								recordKey: "PRIVATE-ACCT-99",
								field: "building_sf",
								asOf: "2030-01-01",
								retrievedOn: "2030-04-20",
								dataset: "appraisal-2030",
								sourceUrl:
									"https://private.example.invalid/acct/99?token=secret",
							},
						],
					},
					operatingExpenses: {
						state: "sourced",
						value: {
							amount: 11.25,
							unit: "USD_per_sq_ft",
							period: "year",
							basis: "cam",
						},
						evidence: [
							{
								kind: "partner",
								rowKey: "opex-row",
								attestation: "Private broker attestation text",
							},
						],
					},
					tenantAllowance: {
						state: "sourced",
						value: { amount: 45, unit: "USD_per_sq_ft" },
						evidence: [
							{
								kind: "listing",
								documentId: docId,
								digest: docDigest,
								page: 3,
								anchor: "ti-1",
								provider: "Example Listings",
							},
						],
					},
					yearBuilt: {
						state: "sourced",
						value: 2019,
						evidence: [
							{
								kind: "research",
								provider: "Example County Appraisal",
								recordKey: "PRIVATE-ACCT-99",
								field: "year_built",
								asOf: "2030-01-01",
								retrievedOn: "2030-04-20",
								dataset: "appraisal-2030",
							},
						],
					},
					parking: {
						state: "sourced",
						value: "4.5 / 1,000 SF surface and covered",
						evidence: [
							{
								kind: "listing",
								documentId: docId,
								digest: docDigest,
								page: 2,
								anchor: "park-1",
								provider: "Example Listings",
							},
						],
					},
					parcelId: {
						state: "sourced",
						value: "0245890101",
						evidence: [
							{
								kind: "research",
								provider: "Texas StratMap",
								recordKey: "0245890101",
								field: "prop_id",
								retrievedOn: "2030-04-20",
								dataset: "stratmap-2030",
							},
						],
					},
					marketValue: {
						state: "conflict",
						choices: [
							{
								state: "sourced",
								value: { amount: 4_200_000, unit: "USD", taxYear: 2030 },
								evidence: [
									{
										kind: "research",
										provider: "Example County Appraisal",
										recordKey: "PRIVATE-ACCT-99",
										field: "market_value",
										asOf: "2030-01-01",
										retrievedOn: "2030-04-20",
										dataset: "appraisal-2030",
									},
								],
							},
							{
								state: "sourced",
								value: { amount: 4_450_000, unit: "USD", taxYear: 2030 },
								evidence: [
									{
										kind: "listing",
										documentId: docId,
										digest: docDigest,
										page: 4,
										anchor: "val-1",
										provider: "Example Listings",
									},
								],
							},
						],
					},
					assessedValue: { state: "unknown", reason: "unavailable" },
					zoning: {
						state: "sourced",
						value: ["GR-MU", "NP"],
						evidence: [
							{
								kind: "research",
								provider: "City of Austin Zoning",
								recordKey: "z-100",
								field: "zoning_ztype",
								retrievedOn: "2030-04-20",
								dataset: "austin-zoning",
							},
						],
					},
				},
				media: [
					{ cropId: photoCrop, kind: "photo", approval: "tour" },
					{ cropId: floorPlanCrop, kind: "floor_plan", approval: "both" },
					{ cropId: heldCrop, kind: "photo", approval: "held" },
					{ cropId: websiteOnlyCrop, kind: "photo", approval: "website" },
				],
			},
			[cand2]: {
				id: cand2,
				source: { kind: "partner", rowKey: "c2", attestation: "Broker entry" },
				identity: {
					address: {
						street: "200 Sample Care Plaza",
						city: "Austin",
						region: "TX",
						postalCode: "78757",
					},
				},
				offering: "sale",
				facts: {
					salePrice: {
						state: "sourced",
						value: { amount: 1_850_000, unit: "USD" },
						evidence: [
							{ kind: "partner", rowKey: "sp-2", attestation: "Listing call" },
						],
					},
					buildingArea: {
						state: "sourced",
						value: { amount: 5200, unit: "sq_ft" },
						evidence: [
							{ kind: "partner", rowKey: "ba-2", attestation: "Survey" },
						],
					},
					zoning: { state: "unknown", reason: "not_reported" },
				},
				media: [{ cropId: heldCrop, kind: "photo", approval: "held" }],
			},
			[cand3]: {
				id: cand3,
				source: { kind: "partner", rowKey: "c3", attestation: "Broker entry" },
				identity: {
					address: {
						street: "300 Demo Wellness Way",
						city: "Round Rock",
						region: "TX",
						postalCode: "78664",
					},
					suite: "B",
				},
				offering: "sale_and_lease",
				facts: {
					salePrice: { state: "unknown", reason: "unconfirmed" },
					leaseRate: {
						state: "sourced",
						value: {
							amount: 3200,
							unit: "USD",
							period: "month",
							basis: "all_in",
						},
						evidence: [
							{ kind: "partner", rowKey: "lr-3", attestation: "Broker sheet" },
						],
					},
				},
				media: [],
			},
		},
		tour: {
			target: { date: "2030-05-01", timeZone: "America/Chicago" },
			stops: [
				{
					id: stop1,
					candidateId: cand1,
					appointmentLocal: "09:00",
					visitMinutes: 30,
					destination: {
						state: "reviewed",
						point: [-97.7431, 30.2672],
						address:
							"100 Example Medical Pavilion at Northgate Commons Parkway, Austin, TX 78758",
						source: { kind: "partner", rowKey: "d1", attestation: "Checked" },
					},
				},
				{
					id: stop2,
					candidateId: cand2,
					appointmentLocal: "10:00",
					visitMinutes: 30,
					destination: {
						state: "reviewed",
						point: [-97.7429, 30.2895],
						address: "200 Sample Care Plaza, Austin, TX 78757",
						source: { kind: "partner", rowKey: "d2", attestation: "Checked" },
					},
				},
				{
					id: stop3,
					candidateId: cand3,
					appointmentLocal: "11:00",
					visitMinutes: 30,
					destination: { state: "pending" },
				},
			],
		},
	};

	const assets = new Map<string, PacketImageAsset>([
		[
			photoCrop,
			packetImageFromBytes({
				id: photoCrop,
				kind: "photo",
				contentType: "image/png",
				bytes: solidPng(4, 3, [0x40, 0x70, 0xa0]),
			}),
		],
		[
			floorPlanCrop,
			packetImageFromBytes({
				id: floorPlanCrop,
				kind: "floor_plan",
				contentType: "image/jpeg",
				bytes: sampleJpeg,
			}),
		],
		[
			heldCrop,
			packetImageFromBytes({
				id: heldCrop,
				kind: "photo",
				contentType: "image/png",
				bytes: samplePng,
			}),
		],
		[
			websiteOnlyCrop,
			packetImageFromBytes({
				id: websiteOnlyCrop,
				kind: "photo",
				contentType: "image/png",
				bytes: samplePng,
			}),
		],
	]);

	return {
		presentation,
		assets,
		ids: {
			photoCrop,
			floorPlanCrop,
			heldCrop,
			websiteOnlyCrop,
			stop1,
			stop2,
			stop3,
		},
	};
}

test("buildTourPacketProjection freezes status, strips private evidence, gates tour media, and plans deterministic pages", () => {
	const { presentation, assets, ids } = sampleRichPresentation();
	const routeOutcome: TourRouteFetchOutcome = {
		status: "provider_unavailable",
		reason: "Routing service temporarily unavailable",
		retrieved_at: "2030-05-01T14:00:00.000Z",
	};
	const itinerary = projectPresentationTour({
		presentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
			plannedStartTime: "09:00",
		},
		routeOutcome,
	});
	const projection = buildTourPacketProjection({
		presentation,
		draftRevision: 4,
		itinerary,
		brand: {
			...DEFAULT_PRACTICE_BRAND,
			name: "Example Practice Advisors",
			disclosure: "Synthetic brokerage disclosure for client tour packet.",
		},
		title: "Example Dental Group Tour",
		generatedDate: "2030-05-01",
		assets,
		fonts: [
			packetFontFromBytes({
				family: "Inter",
				weight: "100 900",
				style: "normal",
				format: "woff2",
				bytes: Buffer.from("wOF2syntheticfontbytes"),
			}),
		],
	});

	assert.equal(projection.templateVersion, PACKET_TEMPLATE_VERSION);
	assert.equal(projection.stops.length, 3);
	assert.equal(projection.stops[0]?.position, 1);
	assert.equal(projection.stops[0]?.hasApprovedPhoto, true);
	assert.equal(projection.stops[0]?.photos.length, 1);
	assert.equal(projection.stops[0]?.photos[0]?.cropId, ids.photoCrop);
	assert.equal(projection.stops[0]?.floorPlans.length, 1);
	assert.equal(projection.stops[0]?.floorPlans[0]?.cropId, ids.floorPlanCrop);
	// Held and website-only crops must never enter the tour packet.
	assert.equal(
		projection.assets.some((asset) => asset.id === ids.heldCrop),
		false,
	);
	assert.equal(
		projection.assets.some((asset) => asset.id === ids.websiteOnlyCrop),
		false,
	);
	// Stop 2 has only a held crop -> explicit missing photo state.
	assert.equal(projection.stops[1]?.hasApprovedPhoto, false);
	assert.equal(projection.stops[2]?.hasApprovedPhoto, false);

	const pages = planTourPacketPages(projection);
	assert.equal(pages[0]?.kind, "cover");
	assert.equal(pages[1]?.kind, "glance");
	// Floor plan page must follow Stop 1 (before Stop 2's sheet).
	const stop1Index = pages.findIndex(
		(page) => page.kind === "stop" && page.stopIndex === 0,
	);
	const floorPlanIndex = pages.findIndex(
		(page) => page.kind === "stop_floor_plan" && page.stopIndex === 0,
	);
	const stop2Index = pages.findIndex(
		(page) => page.kind === "stop" && page.stopIndex === 1,
	);
	assert.ok(stop1Index >= 2);
	assert.ok(floorPlanIndex > stop1Index && floorPlanIndex < stop2Index);

	const { html, pageCount } = renderTourPacketHtml(projection);
	assert.equal(pageCount, pages.length);
	assert.doesNotThrow(() => assertSelfContainedPacketHtml(html));
	// Private strings must never leak into rendered packet HTML.
	for (const privateText of [
		"INTERNAL-SECRET-KEY-1",
		"Internal website-only remark",
		"PRIVATE-ACCT-99",
		"token=secret",
		"Private broker attestation text",
	]) {
		assert.equal(html.includes(privateText), false, `leaked ${privateText}`);
	}
	assert.match(html, /Tour Day at a Glance/);
	assert.match(html, /Photo unavailable/);
	assert.match(html, /Tour Notes/);
	assert.match(html, /Page 1 of /);
	assert.match(html, new RegExp(`Page ${pageCount} of ${pageCount}`));
});

test("planTourPacketPages splits many sources onto continuation pages and preserves attribution and disclosure", () => {
	const { presentation, assets } = sampleRichPresentation();
	const itinerary = projectPresentationTour({
		presentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
			plannedStartTime: "09:00",
		},
	});
	const base = buildTourPacketProjection({
		presentation,
		draftRevision: 4,
		itinerary,
		brand: {
			...DEFAULT_PRACTICE_BRAND,
			name: "Example Practice Advisors",
			disclosure: "Synthetic brokerage disclosure for client tour packet.",
		},
		title: "Many Sources Pagination Check",
		generatedDate: "2030-05-01",
		assets,
		fonts: [
			packetFontFromBytes({
				family: "Inter",
				weight: "100 900",
				style: "normal",
				format: "woff2",
				bytes: Buffer.from("wOF2syntheticfontbytes"),
			}),
		],
	});

	const manySources = Array.from(
		{ length: 45 },
		(_, index) =>
			`Example Survey Report ${String(index + 1).padStart(2, "0")} · Apr 15, 2030 · Page ${index + 1}`,
	);
	const projection = { ...base, sources: manySources };
	const pages = planTourPacketPages(projection);
	const sourcePages = pages.filter((page) => page.kind === "sources");
	assert.ok(sourcePages.length >= 2);
	assert.equal(sourcePages[0]?.continued, false);
	assert.equal(sourcePages[0]?.hasMoreSources, true);
	assert.equal(sourcePages[0]?.includeAttribution, false);
	const lastSourcesPage = sourcePages[sourcePages.length - 1];
	assert.ok(lastSourcesPage);
	assert.equal(lastSourcesPage.continued, true);
	assert.equal(lastSourcesPage.hasMoreSources, false);
	assert.equal(lastSourcesPage.includeAttribution, true);
	assert.deepEqual(
		sourcePages.flatMap((page) => page.sources),
		manySources,
	);
	const { html } = renderTourPacketHtml(projection);
	assert.match(html, /Sources &amp; Disclosures \(continued\)/);
	assert.match(html, /Routing &amp; Map Attribution/);
	assert.match(html, /Brokerage Disclosure/);
	assert.match(html, /Additional citations continue on the next page/);

	// When citations fill page 1 with no room for attribution, attribution moves to a continuation page.
	const boundarySources = manySources.slice(0, 34);
	const boundaryPages = planTourPacketPages({
		...base,
		sources: boundarySources,
	}).filter((page) => page.kind === "sources");
	assert.equal(boundaryPages.length, 2);
	assert.equal(boundaryPages[0]?.includeAttribution, false);
	assert.equal(boundaryPages[0]?.hasMoreSources, false);
	assert.equal(boundaryPages[1]?.sources.length, 0);
	assert.equal(boundaryPages[1]?.includeAttribution, true);
});

test("assertSelfContainedPacketHtml rejects scripts and external resource loads", () => {
	assert.throws(() =>
		assertSelfContainedPacketHtml(
			"<html><body><script>alert(1)</script></body></html>",
		),
	);
	assert.throws(() =>
		assertSelfContainedPacketHtml(
			'<html><body><img src="https://evil.example/a.png"></body></html>',
		),
	);
	assert.throws(() =>
		assertSelfContainedPacketHtml(
			"<html><head><style>@font-face{src:url(https://fonts.example/a.woff2)}</style></head><body></body></html>",
		),
	);
	assert.throws(() =>
		assertSelfContainedPacketHtml(
			'<html><body><iframe src="https://evil.example"></iframe></body></html>',
		),
	);
});

test("createBrowserRunPdfRenderer uses HTML-only quickAction with network blocking and validates PDF output", async () => {
	const seen: { action: string; options: Record<string, unknown> }[] = [];
	const expectedPdf = sampleMultiPagePdf(3);
	const renderer = createBrowserRunPdfRenderer({
		async quickAction(action, options) {
			seen.push({ action, options });
			return new Response(Uint8Array.from(expectedPdf), {
				status: 200,
				headers: { "Content-Type": "application/pdf" },
			});
		},
	});
	const bytes = await renderer({
		html: "<!doctype html><html><body>ok</body></html>",
		expectedPageCount: 3,
	});
	assert.deepEqual(Buffer.from(bytes), expectedPdf);
	assert.equal(seen.length, 1);
	assert.equal(seen[0]?.action, "pdf");
	assert.equal("url" in (seen[0]?.options ?? {}), false);
	assert.equal(seen[0]?.options.setJavaScriptEnabled, false);
	assert.equal(seen[0]?.options.cacheTTL, 0);
	assert.ok(Array.isArray(seen[0]?.options.rejectRequestPattern));

	// Rejects non-200 or corrupt PDF bytes cleanly.
	const failing = createBrowserRunPdfRenderer({
		async quickAction() {
			return new Response("upstream error", { status: 502 });
		},
	});
	await assert.rejects(
		failing({
			html: "<!doctype html><html><body>ok</body></html>",
			expectedPageCount: 1,
		}),
		PacketRenderError,
	);
	assert.throws(
		() => validateRenderedPdf(Buffer.from("not a pdf"), 1),
		PacketRenderError,
	);
	assert.throws(
		() => validateRenderedPdf(sampleMultiPagePdf(2), 3),
		PacketRenderError,
	);
});

async function partnerFixture(t: TestContext) {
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
	let PartnerApp: typeof import("../../../worker-entry.ts").PartnerApp;
	try {
		({ PartnerApp } = await import("../../../worker-entry.ts"));
	} finally {
		hooks.deregister();
	}
	const secret = randomBytes(32).toString("hex");
	let browserMode: "ok" | "fail_503" | "corrupt_pdf" = "ok";
	let browserCalls = 0;
	let lastRenderedHtml = "";
	const browser = {
		async quickAction(action: string, options: Record<string, unknown>) {
			browserCalls += 1;
			assert.equal(action, "pdf");
			assert.equal("url" in options, false);
			lastRenderedHtml = String(options.html ?? "");
			if (browserMode === "fail_503") {
				return new Response(JSON.stringify({ success: false }), {
					status: 503,
				});
			}
			if (browserMode === "corrupt_pdf") {
				return new Response(Buffer.from("%PDF-1.4\ntruncated"), {
					status: 200,
					headers: { "Content-Type": "application/pdf" },
				});
			}
			const pageMatches = lastRenderedHtml.match(/class="packet-page\b/g) ?? [];
			const pdf = sampleMultiPagePdf(Math.max(1, pageMatches.length));
			return new Response(Uint8Array.from(pdf), {
				status: 200,
				headers: { "Content-Type": "application/pdf" },
			});
		},
	};
	const env = {
		DATABASE_WRITER: { connectionString: f.connectionString },
		DEAL_DOCUMENTS: f.r2.bucket,
		PARTNER_AUTH_DATABASE: { connectionString: f.connectionString },
		PARTNER_AUTH_SECRET: secret,
		PARTNER_APP_ORIGIN: origin,
		BROWSER: browser,
	};
	const app: unknown = Reflect.construct(PartnerApp, [undefined, env]);
	assert.ok(app instanceof PartnerApp);

	const auth = randomUUID();
	const session = randomUUID();
	const token = randomUUID();
	const csrf = randomUUID();
	await f.db.query(
		`insert into doctorcre_auth."user"
			(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ($1, $2, 'Example broker', $3, true, now(), now())`,
		[auth, f.owner, `${auth}@example.test`],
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
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	const headers = {
		Cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`,
		Origin: origin,
		"Sec-Fetch-Site": "same-origin",
		"x-carr-csrf": csrf,
	};
	const dispatch = (path: string, init: RequestInit = {}) =>
		app.fetch(
			new Request(origin + path, {
				...init,
				headers: { ...headers, ...init.headers },
			}),
		);

	const pdfDoc = randomUUID();
	const pdfHash = "c".repeat(64);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256) values
			('${pdfDoc}', '${f.deal}', 'other', 'Example survey.pdf', 'example/survey', 'deal_documents', 'application/pdf', 80, '${pdfHash}');
		commit`);

	// Upload one approved PNG crop to the deal through the real crop route.
	const cropBytes = solidPng(2, 2, [0x30, 0x60, 0x90]);
	const cropMeta: CropUpload = {
		documentId: pdfDoc,
		documentDigest: pdfHash,
		page: 1,
		pageWidth: 612,
		pageHeight: 792,
		bounds: { x: 10, y: 10, width: 100, height: 100 },
		contentType: "image/png",
		sha256: digest(cropBytes),
		bytes: cropBytes.length,
		pixelWidth: 2,
		pixelHeight: 2,
	};
	const form = new FormData();
	form.set("metadata", JSON.stringify(cropMeta));
	form.set(
		"image",
		new Blob([Uint8Array.from(cropBytes)], { type: "image/png" }),
		"crop.png",
	);
	const cropRes = await dispatch(route(f.deal, "/crops"), {
		method: "POST",
		body: form,
	});
	assert.equal(cropRes.status, 201);
	const { cropId } = (await cropRes.json()) as { cropId: string };

	// Stage two candidates and a tour on the deal.
	const cand1: CandidateInput = {
		source: {
			kind: "listing",
			documentId: pdfDoc,
			digest: pdfHash,
			page: 1,
			anchor: "row-1",
			provider: "Example Listings",
		},
		identity: {
			address: { street: "100 Example Plaza", city: "Austin", region: "TX" },
			suite: "100",
		},
		propertyId: f.property,
		offering: "lease",
		facts: {},
		media: [{ cropId, kind: "photo", approval: "held" }],
	};
	const cand2: CandidateInput = {
		source: { kind: "partner", rowKey: "row-2", attestation: "Broker entry" },
		identity: {
			address: { street: "200 Sample Park", city: "Austin", region: "TX" },
		},
		offering: "sale",
		facts: {},
		media: [],
	};
	const stageRes = await dispatch(route(f.deal), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			command: "stageCandidates",
			baseRevision: 0,
			idempotencyKey: randomUUID(),
			batch: { schemaVersion: 1, candidates: [cand1, cand2] },
		}),
	});
	assert.equal(stageRes.status, 200);
	const staged = (await stageRes.json()) as {
		revision: number;
		presentation: Presentation;
	};
	const [id1, id2] = staged.presentation.websiteOrder;
	assert.ok(id1 && id2);
	const tourRes = await dispatch(route(f.deal), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			command: "applyPresentationEdits",
			baseRevision: 1,
			idempotencyKey: randomUUID(),
			operations: [
				{
					op: "setTour",
					tour: {
						target: { date: "2030-05-01", timeZone: "America/Chicago" },
						stops: [
							{
								id: randomUUID(),
								candidateId: id1,
								appointmentLocal: "09:00",
								visitMinutes: 30,
								destination: {
									state: "reviewed",
									point: [-97.7431, 30.2672],
									address: "100 Example Plaza, Austin, TX",
									source: {
										kind: "partner",
										rowKey: "s1",
										attestation: "Checked",
									},
								},
							},
							{
								id: randomUUID(),
								candidateId: id2,
								appointmentLocal: "10:00",
								visitMinutes: 30,
								destination: {
									state: "reviewed",
									point: [-97.7429, 30.2895],
									address: "200 Sample Park, Austin, TX",
									source: {
										kind: "partner",
										rowKey: "s2",
										attestation: "Checked",
									},
								},
							},
						],
					},
				},
			],
		}),
	});
	assert.equal(tourRes.status, 200);
	const savedTour = (await tourRes.json()) as {
		revision: number;
		presentation: Presentation;
	};
	assert.equal(savedTour.revision, 2);
	const cand1Saved = savedTour.presentation.candidates[id1];
	assert.ok(cand1Saved);
	const approvedPresentation: Presentation = {
		...savedTour.presentation,
		candidates: {
			...savedTour.presentation.candidates,
			[id1]: {
				...cand1Saved,
				media: [{ cropId, kind: "photo", approval: "tour" }],
			},
		},
	};
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		`insert into deal_presentation_revision (deal_id, revision, presentation, saved_by)
			values ($1, 3, $2::jsonb, $3)`,
		[f.deal, JSON.stringify(approvedPresentation), f.owner],
	);
	await f.db.query("commit");

	return {
		...f,
		app,
		dispatch,
		setBrowserMode(next: "ok" | "fail_503" | "corrupt_pdf") {
			browserMode = next;
		},
		getBrowserCalls: () => browserCalls,
		getLastRenderedHtml: () => lastRenderedHtml,
	};
}

test("PartnerApp tour-packet route enforces auth, deal scoping, exact SHA-256 preview/download, and refusal safety", async (t) => {
	const f = await partnerFixture(t);

	// 401 unauthenticated
	assert.equal(
		(
			await f.app.fetch(
				new Request(origin + route(f.deal, "/tour-packet"), {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ baseRevision: 3 }),
				}),
			)
		).status,
		401,
	);

	// 404 wrong deal
	assert.equal(
		(
			await f.dispatch(route(randomUUID(), "/tour-packet"), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ baseRevision: 3 }),
			})
		).status,
		404,
	);

	// 409 stale baseRevision
	assert.equal(
		(
			await f.dispatch(route(f.deal, "/tour-packet"), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ baseRevision: 2 }),
			})
		).status,
		409,
	);

	// Missing frozen Inter font in R2 must refuse cleanly before invoking the renderer.
	const r2KeysBeforeMissingFont = new Set(f.r2.objects.keys());
	const missingFontRes = await f.dispatch(route(f.deal, "/tour-packet"), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			baseRevision: 3,
			generatedDate: "2030-05-01",
			title: "Missing Font Refusal",
		}),
	});
	assert.equal(missingFontRes.status, 503);
	const missingFontBody = (await missingFontRes.json()) as {
		error: string;
		reason?: string;
	};
	assert.equal(missingFontBody.reason, "packet_font_unavailable");
	assert.equal(f.getBrowserCalls(), 0);
	assert.deepEqual([...f.r2.objects.keys()], [...r2KeysBeforeMissingFont]);

	// Seed frozen Inter font in R2, then render, preview, and download exact same SHA-256 bytes.
	await f.r2.bucket.put(
		PACKET_FONT_R2_KEY,
		Buffer.from("wOF2syntheticfontbytes"),
	);
	const gen = await f.dispatch(route(f.deal, "/tour-packet"), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			baseRevision: 3,
			generatedDate: "2030-05-01",
			title: "Example Partner Tour",
		}),
	});
	assert.equal(gen.status, 200);
	const receipt = tourPacketReceiptSchema.parse(await gen.json());
	assert.equal(receipt.draftRevision, 3);
	assert.equal(receipt.stopCount, 2);
	assert.deepEqual(receipt.missingPhotoStopPositions, [2]);
	assert.ok(f.getLastRenderedHtml().includes("data:image/png;base64,"));
	assert.ok(f.getLastRenderedHtml().includes("@font-face"));
	assert.ok(f.getLastRenderedHtml().includes("data:font/woff2;base64,"));

	const previewRes = await f.dispatch(receipt.previewPath);
	assert.equal(previewRes.status, 200);
	assert.equal(previewRes.headers.get("Content-Type"), "application/pdf");
	assert.equal(previewRes.headers.get("Cache-Control"), "private, no-store");
	assert.equal(previewRes.headers.get("X-Content-Type-Options"), "nosniff");
	assert.equal(previewRes.headers.get("X-Packet-Sha256"), receipt.pdfSha256);
	assert.match(previewRes.headers.get("Content-Disposition") ?? "", /^inline;/);
	const previewBytes = Buffer.from(await previewRes.arrayBuffer());
	assert.equal(digest(previewBytes), receipt.pdfSha256);
	assert.equal(previewBytes.length, receipt.byteLength);

	const downloadRes = await f.dispatch(receipt.downloadPath);
	assert.equal(downloadRes.status, 200);
	assert.match(
		downloadRes.headers.get("Content-Disposition") ?? "",
		/^attachment;/,
	);
	const downloadBytes = Buffer.from(await downloadRes.arrayBuffer());
	assert.equal(digest(downloadBytes), receipt.pdfSha256);
	assert.deepEqual(downloadBytes, previewBytes);

	// Unauthenticated and wrong-deal reads of the generated PDF must be refused.
	assert.equal(
		(await f.app.fetch(new Request(origin + receipt.downloadPath))).status,
		401,
	);
	assert.equal(
		(
			await f.dispatch(
				route(f.siblingDeal, `/tour-packet/${receipt.pdfSha256}`),
			)
		).status,
		404,
	);

	// Seed a prior published tour release to verify renderer failure leaves draft & publication intact.
	const plan = randomUUID();
	const itinerary = randomUUID();
	const release = randomUUID();
	const priorPdf = samplePdf();
	const priorDigest = digest(priorPdf);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into tour_plan (id, deal_id, planned_on, planned_start_time) values ('${plan}', '${f.deal}', '2030-05-01', '09:00');
		insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values ('${plan}', '${f.property}', 1, '09:00');
		insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary) values ('${itinerary}', '${plan}', 1, '{"stops":[]}');
		insert into portal_release (id, deal_id, kind, subject_id, released_by) values ('${release}', '${f.deal}', 'tour_revision', '${itinerary}', '${f.owner}');
		commit`);
	const frozenPrior: ReleaseProjection = releaseProjectionSchema.parse({
		schemaVersion: 1,
		templateVersion: 1,
		brand: {
			name: "Example Practice",
			primaryColor: "#14294A",
			accentColor: "#D96B27",
		},
		assets: [],
		kind: "tour",
		itineraryId: itinerary,
		pdf: priorDigest,
		candidates: [],
	});
	await f.db.query(
		"insert into portal_presentation_release values ($1, $2, 'tour_revision', 3, $3, $4, $5)",
		[
			release,
			f.deal,
			frozenPrior,
			priorDigest,
			packetObjectKey(f.deal, priorDigest),
		],
	);

	const r2KeysBeforeFailure = new Set(f.r2.objects.keys());
	// Renderer failure (503) and truncated/corrupt PDF must refuse without writing partial artifacts.
	for (const mode of ["fail_503", "corrupt_pdf"] as const) {
		f.setBrowserMode(mode);
		const failed = await f.dispatch(route(f.deal, "/tour-packet"), {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ baseRevision: 3, title: `Failure ${mode}` }),
		});
		assert.equal(failed.status, 503);
		assert.deepEqual([...f.r2.objects.keys()], [...r2KeysBeforeFailure]);
	}

	// Missing font refusal with an existing publication must also write nothing and preserve draft + publication.
	f.setBrowserMode("ok");
	f.r2.objects.delete(PACKET_FONT_R2_KEY);
	const r2KeysWithoutFont = new Set(f.r2.objects.keys());
	const callsBeforeMissingFont = f.getBrowserCalls();
	const missingFontAfterPub = await f.dispatch(route(f.deal, "/tour-packet"), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ baseRevision: 3, title: "Missing Font After Pub" }),
	});
	assert.equal(missingFontAfterPub.status, 503);
	const missingFontAfterPubBody = (await missingFontAfterPub.json()) as {
		reason?: string;
	};
	assert.equal(missingFontAfterPubBody.reason, "packet_font_unavailable");
	assert.equal(f.getBrowserCalls(), callsBeforeMissingFont);
	assert.deepEqual([...f.r2.objects.keys()], [...r2KeysWithoutFont]);

	// Draft and prior publication remain intact and readable.
	const draftAfter = await f.dispatch(route(f.deal));
	assert.equal(draftAfter.status, 200);
	const draftJson = (await draftAfter.json()) as { revision: number };
	assert.equal(draftJson.revision, 3);

	const clientUrl = new URL(f.connectionString);
	clientUrl.username = "engine_client_portal";
	const clientDigest = await f.db.query<{ digest: string }>(
		"select digest from portal_session where party_id = $1",
		[f.member],
	);
	const clientRef = clientDigest.rows[0]?.digest;
	assert.ok(clientRef);
	const priorVisible = await portalTransaction(
		clientUrl.href,
		"client",
		clientRef,
		(tx) => tx.selectFrom("portal_presentation_releases").selectAll().execute(),
	);
	assert.equal(priorVisible.length, 1);
	assert.equal(priorVisible[0]?.release_id, release);
});

test("renderTourPacket refuses projections without a pinned font", async () => {
	const { presentation, assets } = sampleRichPresentation();
	const itinerary = projectPresentationTour({
		presentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
	});
	const projection = buildTourPacketProjection({
		presentation,
		draftRevision: 1,
		itinerary,
		brand: DEFAULT_PRACTICE_BRAND,
		title: "Missing Font Direct Check",
		generatedDate: "2030-05-01",
		assets,
	});
	let rendererCalled = false;
	await assert.rejects(
		renderTourPacket(projection, async ({ expectedPageCount }) => {
			rendererCalled = true;
			return sampleMultiPagePdf(expectedPageCount);
		}),
		(error: unknown) =>
			error instanceof PacketRenderError &&
			error.reason === "packet_font_unavailable",
	);
	assert.equal(rendererCalled, false);
});

test("renderTourPacket and createPresentationPacketRoute are cleanly exported for slice 9", async () => {
	assert.equal(typeof createPresentationPacketRoute, "function");
	const { presentation, assets } = sampleRichPresentation();
	const itinerary = projectPresentationTour({
		presentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
	});
	const projection = buildTourPacketProjection({
		presentation,
		draftRevision: 1,
		itinerary,
		brand: DEFAULT_PRACTICE_BRAND,
		title: "Slice 9 Export Check",
		generatedDate: "2030-05-01",
		assets,
		fonts: [
			packetFontFromBytes({
				family: "Inter",
				weight: "100 900",
				style: "normal",
				format: "woff2",
				bytes: Buffer.from("wOF2syntheticfontbytes"),
			}),
		],
	});
	const rendered = await renderTourPacket(
		projection,
		async ({ expectedPageCount }) => sampleMultiPagePdf(expectedPageCount),
	);
	assert.equal(rendered.pageCount, planTourPacketPages(projection).length);
	assert.equal(rendered.pdfSha256, digest(rendered.pdfBytes));
});
