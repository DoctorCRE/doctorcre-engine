import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type {
	Candidate,
	EvidenceRef,
	Presentation,
} from "../../../../shared/presentation.ts";
import { projectWebsitePresentation } from "../../../../shared/presentation-release.ts";
import { candidateIdentityKey, type ParcelLookupRequest } from "./contract.ts";
import {
	lookupCandidateParcel,
	mergeParcelFacts,
	projectParcelOntoCandidate,
} from "./lookup.ts";

const retrievedOn = "2026-12-16";

function listingEvidence(anchor: string): EvidenceRef {
	return {
		kind: "listing",
		documentId: randomUUID(),
		digest: "a".repeat(64),
		page: 2,
		anchor,
		provider: "Example Listings",
		reportDate: "2026-11-01",
	};
}

function sampleCandidate(overrides?: Partial<Candidate>): Candidate {
	const id = overrides?.id ?? randomUUID();
	const source = listingEvidence("row-1");
	return {
		id,
		source,
		identity: {
			address: {
				street: "100 Example Parkway",
				city: "Austin",
				region: "TX",
				postalCode: "78701",
			},
			suite: "200",
		},
		offering: "lease",
		facts: {
			buildingArea: {
				state: "sourced",
				value: { amount: 6800, unit: "sq_ft" },
				evidence: [source],
			},
			leaseRate: {
				state: "sourced",
				value: {
					amount: 34,
					unit: "USD_per_sq_ft",
					period: "year",
					basis: "nnn",
				},
				evidence: [source],
			},
			yearBuilt: {
				state: "sourced",
				value: 2016,
				evidence: [source],
			},
		},
		media: [],
		...overrides,
	};
}

function makeRequest(
	candidate: Candidate,
	overrides?: Partial<ParcelLookupRequest>,
): ParcelLookupRequest {
	return {
		candidateId: candidate.id,
		baseRevision: 1,
		identity: candidate.identity,
		offering: candidate.offering,
		countyFips: "48453",
		...overrides,
	};
}

const samplePolygon = {
	rings: [
		[
			[-97.744, 30.267],
			[-97.743, 30.267],
			[-97.743, 30.268],
			[-97.744, 30.268],
			[-97.744, 30.267],
		],
	],
};

function stubFetch(
	handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
	return async (input, init) => {
		const raw =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		return handler(new URL(raw), init);
	};
}

test("Travis account join returns sourced owner, parcel ID, distinct assessed/market/taxable values, improvement/land use, separate Austin zoning, and excludes mailing fields from client projection", async () => {
	const candidate = sampleCandidate();
	const calls: string[] = [];

	const fetchImpl = stubFetch((url, init) => {
		calls.push(url.href);
		if (url.hostname === "feature.geographic.texas.gov") {
			const outFields = (url.searchParams.get("outFields") ?? "").split(",");
			assert.equal(
				outFields.some((f) => f.startsWith("mail_")),
				false,
			);
			assert.equal(outFields.includes("lgl_area_unit"), true);
			assert.equal(outFields.includes("gis_area_unit"), true);
			assert.equal(outFields.includes("stat_land_use"), true);
			assert.equal(outFields.includes("loc_land_use"), true);
			assert.equal(outFields.includes("lgl_area_u"), false);
			assert.equal(outFields.includes("stat_land_"), false);
			assert.equal(outFields.includes("loc_land_u"), false);
			assert.equal(outFields.includes("date_acq"), false);
			return Response.json({
				features: [
					{
						attributes: {
							prop_id: "R-900101",
							geo_id: "0204010001",
							fips: "48453",
							county: "Travis",
							owner_name: "Example Medical Holdings LLC",
							mail_addr: "PO Box 99999 Private Mailing",
							mail_city: "Private City",
							care_of: "Attn Private Agent",
							situs_addr: "100 EXAMPLE PKWY",
							tax_year: 2026,
							date_acq: "2022-04-15",
							mkt_value: 2_100_000,
							legal_area: 1.25,
							lgl_area_unit: "ACRES",
							year_built: 2014,
							stat_land_use: "F1",
						},
						geometry: samplePolygon,
					},
				],
			});
		}
		if (url.pathname.includes("/travis-appraisal/")) {
			return Response.json({
				schemaVersion: 1,
				countyFips: "48453",
				accountId: "R-900101",
				geoId: "0204010001",
				taxYear: 2026,
				rollStatus: "certified",
				asOf: "2026-07-25",
				dataset: "tcad-2026-certified",
				situsAddress: "100 EXAMPLE PKWY",
				ownerOfRecord: "Example Medical Holdings LLC",
				mailingAddress: "PO Box 99999 Should Be Stripped",
				careOf: "Private Care Of",
				assessedValueUsd: 1_850_000,
				marketValueUsd: 2_100_000,
				taxableValueUsd: 1_790_000,
				improvementSqFt: 6400,
				landArea: { amount: 1.25, unit: "acre" },
				yearBuilt: 2014,
				landUseCode: "F1",
				landUseDescription: "Commercial Real",
			});
		}
		if (url.pathname.includes("/travis-tax/")) {
			return Response.json({
				schemaVersion: 1,
				countyFips: "48453",
				accountId: "R-900101",
				taxYear: 2025,
				billedAmountUsd: 41250.5,
				paidAmountUsd: 41250.5,
				delinquent: false,
				delinquentAmountUsd: 0,
				asOf: "2026-02-01",
				dataset: "travis-tax-2025-roll",
			});
		}
		if (url.pathname.includes("/austin-zoning")) {
			assert.equal(init?.method, "POST");
			return Response.json({
				features: [
					{
						attributes: {
							ZONING_ZTYPE: "GR-MU",
							ZONING_BASE: "GR",
						},
					},
					{
						attributes: {
							ZONING_ZTYPE: "NP",
							ZONING_BASE: "NP",
						},
					},
				],
			});
		}
		return new Response("Not found", { status: 404 });
	});

	const result = await lookupCandidateParcel(
		makeRequest(candidate, { parcelId: "R-900101" }),
		{
			fetchImpl,
			retrievedOn,
			travisAppraisalBaseUrl: "https://extracts.example.test/travis-appraisal",
			travisTaxBaseUrl: "https://extracts.example.test/travis-tax",
			austinZoningUrl: "https://zoning.example.test/austin-zoning",
		},
	);

	assert.equal(result.status, "matched");
	assert.equal(result.parcel.parcelId, "R-900101");
	assert.equal(result.parcel.rollStatus, "certified");
	assert.deepEqual(
		result.parcel.facts.parcelId?.state === "sourced" &&
			result.parcel.facts.parcelId.value,
		"R-900101",
	);
	assert.deepEqual(
		result.parcel.facts.ownerOfRecord?.state === "sourced" &&
			result.parcel.facts.ownerOfRecord.value,
		"Example Medical Holdings LLC",
	);
	assert.deepEqual(
		result.parcel.facts.assessedValue?.state === "sourced" &&
			result.parcel.facts.assessedValue.value,
		{ amount: 1_850_000, unit: "USD", taxYear: 2026 },
	);
	assert.deepEqual(
		result.parcel.facts.marketValue?.state === "sourced" &&
			result.parcel.facts.marketValue.value,
		{ amount: 2_100_000, unit: "USD", taxYear: 2026 },
	);
	assert.deepEqual(
		result.parcel.facts.taxableValue?.state === "sourced" &&
			result.parcel.facts.taxableValue.value,
		{ amount: 1_790_000, unit: "USD", taxYear: 2026 },
	);
	assert.deepEqual(
		result.parcel.facts.buildingArea?.state === "sourced" &&
			result.parcel.facts.buildingArea.value,
		{ amount: 6400, unit: "sq_ft" },
	);
	assert.deepEqual(
		result.parcel.facts.landArea?.state === "sourced" &&
			result.parcel.facts.landArea.value,
		{ amount: 1.25, unit: "acre" },
	);
	assert.equal(result.parcel.facts.landUse?.state, "sourced");
	assert.equal(result.parcel.facts.zoning?.state, "sourced");
	if (result.parcel.facts.zoning?.state === "sourced") {
		assert.deepEqual(result.parcel.facts.zoning.value, ["GR-MU", "NP"]);
		const ref = result.parcel.facts.zoning.evidence[0];
		assert.equal(ref.kind, "research");
		if (ref.kind === "research") {
			assert.equal(ref.provider, "City of Austin Zoning GIS");
		}
	}
	assert.equal(result.parcel.taxSummary?.taxYear, 2025);
	assert.equal(result.parcel.taxSummary?.billedAmountUsd, 41250.5);
	assert.equal(result.parcel.taxSummary?.delinquent, false);

	// Mailing fields stripped at adapter boundary
	const rawResultJson = JSON.stringify(result);
	assert.equal(rawResultJson.includes("PO Box 99999"), false);
	assert.equal(rawResultJson.includes("Private Agent"), false);
	assert.equal(rawResultJson.includes("Private Care Of"), false);

	// Project onto candidate: conflicting MLS (6800 sq ft / 2016) and TCAD (6400 sq ft / 2014) stay visible together
	const presentation: Presentation = {
		candidates: { [candidate.id]: candidate },
		websiteOrder: [candidate.id],
		brand: { kind: "practice" },
	};
	const projected = projectParcelOntoCandidate(presentation, 1, result, {
		includeOwnerOfRecord: true,
	});
	assert.equal(projected.ok, true);
	if (projected.ok) {
		assert.equal(projected.operation.facts.buildingArea?.state, "conflict");
		assert.equal(projected.operation.facts.yearBuilt?.state, "conflict");
		assert.equal(projected.operation.facts.leaseRate?.state, "sourced");

		const updated: Presentation = {
			...presentation,
			candidates: {
				[candidate.id]: {
					...candidate,
					facts: projected.operation.facts,
				},
			},
		};
		const clientProjection = projectWebsitePresentation(updated);
		const clientJson = JSON.stringify(clientProjection);
		assert.equal(clientJson.includes("PO Box 99999"), false);
		assert.equal(clientJson.includes("Private Mailing"), false);
		assert.equal(
			clientProjection.candidates[0]?.facts.ownerOfRecord?.state,
			"sourced",
		);
		if (
			clientProjection.candidates[0]?.facts.ownerOfRecord?.state === "sourced"
		) {
			assert.equal(
				clientProjection.candidates[0].facts.ownerOfRecord.evidence[0]
					?.reportDate,
				"2026-07-25",
			);
		}
	}

	// Owner of record excluded unless partner approves it
	const withoutOwner = projectParcelOntoCandidate(presentation, 1, result, {
		includeOwnerOfRecord: false,
	});
	assert.equal(withoutOwner.ok, true);
	if (withoutOwner.ok) {
		assert.equal(withoutOwner.operation.facts.ownerOfRecord, undefined);
	}
	assert.ok(calls.length >= 4);
});

test("tax years and values appear only where evidence supports them", async () => {
	const candidate = sampleCandidate();
	const fetchImpl = stubFetch((url) => {
		if (url.hostname === "feature.geographic.texas.gov") {
			return Response.json({
				features: [
					{
						attributes: {
							prop_id: "R-900201",
							fips: "48453",
							owner_name: "Example Owner LLC",
							situs_addr: "100 EXAMPLE PKWY",
							tax_year: null,
							mkt_value: 1_500_000,
						},
					},
				],
			});
		}
		return new Response("Not found", { status: 404 });
	});

	const result = await lookupCandidateParcel(makeRequest(candidate), {
		fetchImpl,
		retrievedOn,
		travisAppraisalBaseUrl: "https://extracts.example.test/travis-appraisal",
		travisTaxBaseUrl: "https://extracts.example.test/travis-tax",
		austinZoningUrl: "https://zoning.example.test/austin-zoning",
	});

	assert.equal(result.status, "matched");
	assert.equal(result.parcel.facts.marketValue?.state, "unknown");
	assert.equal(result.parcel.facts.assessedValue?.state, "unknown");
	assert.equal(result.parcel.facts.taxableValue?.state, "unknown");
	assert.equal(result.parcel.taxSummary, undefined);
});

test("multiple StratMap matches return ambiguous without leaking into candidate or client projection", async () => {
	const candidate = sampleCandidate();
	const fetchImpl = stubFetch(() =>
		Response.json({
			features: [
				{
					attributes: {
						prop_id: "R-900301",
						geo_id: "0204030001",
						fips: "48453",
						owner_name: "Example Condo A LLC",
						mail_addr: "PO Box 301",
						situs_addr: "100 EXAMPLE PKWY",
						tax_year: 2026,
						mkt_value: 900_000,
					},
				},
				{
					attributes: {
						prop_id: "R-900302",
						geo_id: "0204030002",
						fips: "48453",
						owner_name: "Example Condo B LLC",
						mail_addr: "PO Box 302",
						situs_addr: "100 EXAMPLE PKWY",
						tax_year: 2026,
						mkt_value: 950_000,
					},
				},
			],
		}),
	);

	const result = await lookupCandidateParcel(makeRequest(candidate), {
		fetchImpl,
		retrievedOn,
	});
	assert.equal(result.status, "ambiguous");
	assert.equal(result.matches.length, 2);
	assert.equal(JSON.stringify(result.matches).includes("PO Box"), false);

	const presentation: Presentation = {
		candidates: { [candidate.id]: candidate },
		websiteOrder: [candidate.id],
		brand: { kind: "practice" },
	};
	const projected = projectParcelOntoCandidate(presentation, 1, result, {
		includeOwnerOfRecord: true,
	});
	assert.equal(projected.ok, false);
	if (!projected.ok) assert.equal(projected.code, "parcel_not_matched");

	const clientProjection = projectWebsitePresentation(presentation);
	assert.equal(JSON.stringify(clientProjection).includes("R-900301"), false);
	assert.equal(JSON.stringify(clientProjection).includes("R-900302"), false);
});

test("non-Travis Texas county uses StratMap partial coverage and unsupported county/missing FIPS never selects county by city name", async () => {
	const candidate = sampleCandidate({
		identity: {
			address: { street: "500 Example Loop", city: "Austin", region: "TX" },
		},
	});

	// Missing FIPS with city="Austin" MUST return unsupported without calling any adapter
	let fetchCalled = false;
	const noFips = await lookupCandidateParcel(
		makeRequest(candidate, { countyFips: undefined }),
		{
			fetchImpl: stubFetch(() => {
				fetchCalled = true;
				return new Response("unexpected", { status: 500 });
			}),
			retrievedOn,
		},
	);
	assert.equal(noFips.status, "unsupported");
	assert.equal(fetchCalled, false);

	// Non-Texas FIPS returns unsupported
	const outOfState = await lookupCandidateParcel(
		makeRequest(candidate, { countyFips: "06037" }),
		{
			fetchImpl: stubFetch(() => {
				fetchCalled = true;
				return new Response("unexpected", { status: 500 });
			}),
			retrievedOn,
		},
	);
	assert.equal(outOfState.status, "unsupported");
	assert.equal(fetchCalled, false);

	// Williamson County (48491): StratMap partial coverage; direct appraisal and zoning unsupported/unavailable
	const williamson = await lookupCandidateParcel(
		makeRequest(candidate, { countyFips: "48491" }),
		{
			fetchImpl: stubFetch((url) => {
				assert.equal(url.hostname, "feature.geographic.texas.gov");
				return Response.json({
					features: [
						{
							attributes: {
								prop_id: "W-400101",
								fips: "48491",
								owner_name: "Example Williamson Realty LLC",
								situs_addr: "500 EXAMPLE LOOP",
								tax_year: 2026,
								date_acq: "2022-04-15",
								mkt_value: 1_250_000,
								legal_area: 0.9,
								lgl_area_unit: "ACRES",
								year_built: 2019,
								stat_land_use: "F1",
								loc_land_use: "COM",
							},
						},
					],
				});
			}),
			retrievedOn,
		},
	);
	assert.equal(williamson.status, "matched");
	assert.equal(williamson.parcel.facts.marketValue?.state, "sourced");
	if (williamson.parcel.facts.marketValue?.state === "sourced") {
		const ref = williamson.parcel.facts.marketValue.evidence[0];
		assert.equal(ref.kind, "research");
		if (ref.kind === "research") {
			assert.equal(ref.asOf, undefined);
		}
	}
	assert.equal(
		williamson.sources.find((s) => s.source === "stratmap")?.asOf,
		undefined,
	);
	assert.equal(
		williamson.sources.find((s) => s.source === "stratmap")?.taxYear,
		2026,
	);
	assert.deepEqual(
		williamson.parcel.facts.landArea?.state === "sourced" &&
			williamson.parcel.facts.landArea.value,
		{ amount: 0.9, unit: "acre" },
	);
	assert.deepEqual(
		williamson.parcel.facts.landUse?.state === "sourced" &&
			williamson.parcel.facts.landUse.value,
		"F1 / COM",
	);
	assert.deepEqual(williamson.parcel.facts.assessedValue, {
		state: "unknown",
		reason: "unavailable",
	});
	assert.deepEqual(williamson.parcel.facts.taxableValue, {
		state: "unknown",
		reason: "unavailable",
	});
	assert.deepEqual(williamson.parcel.facts.zoning, {
		state: "unknown",
		reason: "unavailable",
	});
});

test("unavailable secondary source leaves other facts and existing MLS values intact, and no_match and full unavailable outcomes work", async () => {
	const candidate = sampleCandidate();

	// Travis appraisal 503 + Austin zoning timeout -> StratMap facts & MLS facts survive intact
	const partial = await lookupCandidateParcel(makeRequest(candidate), {
		fetchImpl: stubFetch((url) => {
			if (url.hostname === "feature.geographic.texas.gov") {
				return Response.json({
					features: [
						{
							attributes: {
								prop_id: "R-900401",
								fips: "48453",
								owner_name: "Example Partial LLC",
								situs_addr: "100 EXAMPLE PKWY",
								tax_year: 2026,
								mkt_value: 2_000_000,
							},
							geometry: samplePolygon,
						},
					],
				});
			}
			return new Response("upstream down", { status: 503 });
		}),
		retrievedOn,
		travisAppraisalBaseUrl: "https://extracts.example.test/travis-appraisal",
		travisTaxBaseUrl: "https://extracts.example.test/travis-tax",
		austinZoningUrl: "https://zoning.example.test/austin-zoning",
	});

	assert.equal(partial.status, "matched");
	assert.equal(
		partial.sources.find((s) => s.source === "travis_cad")?.status,
		"unavailable",
	);
	assert.equal(
		partial.sources.find((s) => s.source === "austin_zoning")?.status,
		"unavailable",
	);

	const merged = mergeParcelFacts(candidate.facts, partial.parcel.facts, {
		includeOwnerOfRecord: true,
	});
	// Existing MLS buildingArea (6800 sq ft) and leaseRate stay intact despite TCAD outage!
	assert.deepEqual(merged.buildingArea, candidate.facts.buildingArea);
	assert.deepEqual(merged.leaseRate, candidate.facts.leaseRate);
	assert.equal(merged.marketValue?.state, "sourced");
	assert.deepEqual(merged.assessedValue, {
		state: "unknown",
		reason: "unavailable",
	});
	assert.deepEqual(merged.zoning, {
		state: "unknown",
		reason: "unavailable",
	});

	// no_match outcome
	const empty = await lookupCandidateParcel(makeRequest(candidate), {
		fetchImpl: stubFetch(() => Response.json({ features: [] })),
		retrievedOn,
	});
	assert.equal(empty.status, "no_match");

	// full unavailable outcome
	const down = await lookupCandidateParcel(makeRequest(candidate), {
		fetchImpl: stubFetch(() => new Response("down", { status: 503 })),
		retrievedOn,
	});
	assert.equal(down.status, "unavailable");
});

test("stale-lookup rejection prevents a changed candidate or revision from receiving an earlier result", async () => {
	const candidate = sampleCandidate();
	const lookup = await lookupCandidateParcel(makeRequest(candidate), {
		fetchImpl: stubFetch(() =>
			Response.json({
				features: [
					{
						attributes: {
							prop_id: "R-900501",
							fips: "48453",
							owner_name: "Example Stale Check LLC",
							situs_addr: "100 EXAMPLE PKWY",
							tax_year: 2026,
							mkt_value: 1_900_000,
						},
					},
				],
			}),
		),
		retrievedOn,
	});
	assert.equal(lookup.status, "matched");

	// Candidate address changed after lookup started
	const edited: Candidate = {
		...candidate,
		identity: {
			...candidate.identity,
			address: { ...candidate.identity.address, street: "200 Different Ave" },
		},
	};
	assert.notEqual(
		candidateIdentityKey(candidate.id, candidate.identity, candidate.offering),
		candidateIdentityKey(edited.id, edited.identity, edited.offering),
	);

	const staleIdentity = projectParcelOntoCandidate(
		{
			candidates: { [edited.id]: edited },
			websiteOrder: [edited.id],
			brand: { kind: "practice" },
		},
		1,
		lookup,
		{ includeOwnerOfRecord: true },
	);
	assert.equal(staleIdentity.ok, false);
	if (!staleIdentity.ok) {
		assert.equal(staleIdentity.code, "stale_candidate_identity");
	}

	// Base revision advanced
	const staleRevision = projectParcelOntoCandidate(
		{
			candidates: { [candidate.id]: candidate },
			websiteOrder: [candidate.id],
			brand: { kind: "practice" },
		},
		2,
		lookup,
		{ includeOwnerOfRecord: true },
	);
	assert.equal(staleRevision.ok, false);
	if (!staleRevision.ok) {
		assert.equal(staleRevision.code, "version_conflict");
	}
});

test("frozen public facts retain original dates on failed or repeated refresh, and Travis account join survives StratMap outage", async () => {
	const priorEvidence: EvidenceRef = {
		kind: "research",
		provider: "Travis Central Appraisal District",
		recordKey: "48453:R-900777",
		field: "market_val",
		asOf: "2025-07-20",
		retrievedOn: "2026-01-10",
		dataset: "tcad-2025-certified@parcel-v1",
	};
	const candidate = sampleCandidate({
		facts: {
			marketValue: {
				state: "sourced",
				value: { amount: 2_100_000, unit: "USD", taxYear: 2025 },
				evidence: [priorEvidence],
			},
			buildingArea: {
				state: "sourced",
				value: { amount: 5000, unit: "sq_ft" },
				evidence: [listingEvidence("mls-row")],
			},
		},
	});

	// StratMap 503, TCAD preliminary roll matches account, Austin zoning outside city limits (no_match)
	const result = await lookupCandidateParcel(
		makeRequest(candidate, { parcelId: "R-900777" }),
		{
			fetchImpl: stubFetch((url) => {
				if (url.hostname === "feature.geographic.texas.gov") {
					return new Response("stratmap outage", { status: 503 });
				}
				if (url.pathname.includes("/travis-appraisal/")) {
					return Response.json({
						schemaVersion: 1,
						countyFips: "48453",
						accountId: "R-900777",
						taxYear: 2025,
						rollStatus: "preliminary",
						asOf: "2026-05-01",
						dataset: "tcad-2025-preliminary",
						ownerOfRecord: "Example Preliminary LLC",
						assessedValueUsd: 1_900_000,
						marketValueUsd: 2_100_000,
						taxableValueUsd: 1_850_000,
						landUseCode: "F1",
					});
				}
				return new Response("Not found", { status: 404 });
			}),
			retrievedOn: "2026-12-16",
			travisAppraisalBaseUrl: "https://extracts.example.test/travis-appraisal",
			travisTaxBaseUrl: "https://extracts.example.test/travis-tax",
			austinZoningUrl: "https://zoning.example.test/austin-zoning",
		},
	);

	assert.equal(result.status, "matched");
	assert.equal(result.parcel.rollStatus, "preliminary");
	assert.equal(
		result.sources.find((s) => s.source === "stratmap")?.status,
		"unavailable",
	);
	assert.equal(
		result.sources.find((s) => s.source === "travis_cad")?.rollStatus,
		"preliminary",
	);
	// Without StratMap geometry, Austin zoning is unavailable — never inferred from landUse!
	assert.deepEqual(result.parcel.facts.zoning, {
		state: "unknown",
		reason: "unavailable",
	});

	const merged = mergeParcelFacts(candidate.facts, result.parcel.facts, {
		includeOwnerOfRecord: true,
	});
	// Existing frozen marketValue retains its original first evidence date!
	assert.equal(merged.marketValue?.state, "sourced");
	if (merged.marketValue?.state === "sourced") {
		assert.equal(merged.marketValue.evidence[0].kind, "research");
		if (merged.marketValue.evidence[0].kind === "research") {
			assert.equal(merged.marketValue.evidence[0].asOf, "2025-07-20");
			assert.equal(merged.marketValue.evidence[0].retrievedOn, "2026-01-10");
		}
	}
	// Existing MLS buildingArea survives intact because TCAD omitted improvementSqFt!
	assert.deepEqual(merged.buildingArea, candidate.facts.buildingArea);
});

test("StratMap reads gis_area_unit and omits deed date_acq from asOf, while Austin zoning uses the real FeatureServer via POST with a strictly interior point", async () => {
	const candidate = sampleCandidate();
	// Concave L-shaped parcel whose bounding-box center (-97.7425, 30.2675) lies OUTSIDE the polygon.
	const concaveLParcel = {
		rings: [
			[
				[-97.744, 30.266],
				[-97.741, 30.266],
				[-97.741, 30.267],
				[-97.743, 30.267],
				[-97.743, 30.269],
				[-97.744, 30.269],
				[-97.744, 30.266],
			],
		],
	};

	let zoningUrl: URL | undefined;
	let zoningMethod: string | undefined;
	let zoningContentType: string | undefined;
	let zoningBody: URLSearchParams | undefined;

	const result = await lookupCandidateParcel(makeRequest(candidate), {
		fetchImpl: stubFetch((url, init) => {
			if (url.hostname === "feature.geographic.texas.gov") {
				return Response.json({
					features: [
						{
							attributes: {
								prop_id: "R-900888",
								fips: "48453",
								owner_name: "Example Concave Lot LLC",
								situs_addr: "100 EXAMPLE PKWY",
								tax_year: 2026,
								date_acq: "2020-06-01",
								mkt_value: 1_750_000,
								gis_area: 18500,
								gis_area_unit: "SQFT",
								loc_land_use: "OFFICE",
							},
							geometry: concaveLParcel,
						},
					],
				});
			}
			if (url.hostname === "services.arcgis.com") {
				zoningUrl = url;
				zoningMethod = init?.method;
				const headers = new Headers(init?.headers);
				zoningContentType = headers.get("content-type") ?? undefined;
				zoningBody = new URLSearchParams(String(init?.body ?? ""));
				return Response.json({
					features: [
						{
							attributes: {
								ZONING_ZTYPE: "CS-MU",
								ZONING_BASE: "CS",
							},
						},
					],
				});
			}
			return new Response("Not found", { status: 404 });
		}),
		retrievedOn,
	});

	assert.equal(result.status, "matched");
	assert.deepEqual(
		result.parcel.facts.landArea?.state === "sourced" &&
			result.parcel.facts.landArea.value,
		{ amount: 18500, unit: "sq_ft" },
	);
	assert.deepEqual(
		result.parcel.facts.landUse?.state === "sourced" &&
			result.parcel.facts.landUse.value,
		"OFFICE",
	);
	// Deed acquisition date is never stamped as asOf on StratMap facts or source status
	assert.equal(
		result.sources.find((s) => s.source === "stratmap")?.asOf,
		undefined,
	);
	if (result.parcel.facts.marketValue?.state === "sourced") {
		const ref = result.parcel.facts.marketValue.evidence[0];
		assert.equal(ref.kind, "research");
		if (ref.kind === "research") {
			assert.equal(ref.asOf, undefined);
		}
	}

	// Austin zoning uses the real FeatureServer URL via POST with real fields and an interior point
	assert.ok(zoningUrl);
	assert.equal(
		`${zoningUrl.origin}${zoningUrl.pathname}`,
		"https://services.arcgis.com/0L95CJ0VTaxqcmED/arcgis/rest/services/PLANNINGCADASTRE_zoning_small_map_scale/FeatureServer/0/query",
	);
	assert.equal(zoningUrl.search, "");
	assert.equal(zoningMethod, "POST");
	assert.match(zoningContentType ?? "", /application\/x-www-form-urlencoded/i);
	assert.equal(zoningBody?.get("outFields"), "ZONING_ZTYPE,ZONING_BASE");
	assert.equal(zoningBody?.get("geometryType"), "esriGeometryPoint");
	assert.equal(zoningBody?.get("spatialRel"), "esriSpatialRelIntersects");
	const point: { x: number; y: number } = JSON.parse(
		zoningBody?.get("geometry") ?? "{}",
	);
	const inBottomBar =
		point.x > -97.744 &&
		point.x < -97.741 &&
		point.y > 30.266 &&
		point.y < 30.267;
	const inLeftBar =
		point.x > -97.744 &&
		point.x < -97.743 &&
		point.y >= 30.267 &&
		point.y < 30.269;
	assert.equal(
		inBottomBar || inLeftBar,
		true,
		`expected strictly interior point in concave L-shape, got (${point.x}, ${point.y})`,
	);
	assert.equal(
		result.sources.find((s) => s.source === "austin_zoning")?.asOf,
		undefined,
	);
	if (result.parcel.facts.zoning?.state === "sourced") {
		assert.deepEqual(result.parcel.facts.zoning.value, ["CS-MU"]);
		const ref = result.parcel.facts.zoning.evidence[0];
		assert.equal(ref.kind, "research");
		if (ref.kind === "research") {
			assert.equal(ref.asOf, undefined);
		}
	}
});
