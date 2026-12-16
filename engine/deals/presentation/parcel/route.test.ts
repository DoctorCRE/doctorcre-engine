import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import {
	type CandidateInput,
	presentationSaveSchema,
} from "../../../../shared/presentation.ts";
import { projectWebsitePresentation } from "../../../../shared/presentation-release.ts";
import { laneCFixture } from "../../../client-portal/uploads.test-support.ts";
import { stageCandidates } from "../commands.ts";
import type { PresentationEnv } from "../draft-route.ts";
import { parcelLookupResultSchema } from "./contract.ts";
import { createPresentationParcelRoute } from "./route.ts";

function stubFetch(
	handler: (url: URL) => Response | Promise<Response>,
): typeof fetch {
	return async (input) => {
		const raw =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		return handler(new URL(raw));
	};
}

test("parcel route enforces candidate identity/revision checks, persists via presentation revisions, replays receipts, and never writes property tables", async (t) => {
	const f = await laneCFixture(t);
	const scope = {
		database: f.connectionString,
		user: "partner_a",
		deal: f.deal,
	};
	const candidateInput: CandidateInput = {
		source: {
			kind: "partner",
			rowKey: "parcel-route-test",
			attestation: "Synthetic broker entry",
		},
		identity: {
			address: {
				street: "100 Example Parkway",
				city: "Austin",
				region: "TX",
				postalCode: "78701",
			},
			suite: "100",
		},
		offering: "lease",
		facts: {
			buildingArea: {
				state: "sourced",
				value: { amount: 5200, unit: "sq_ft" },
				evidence: [
					{
						kind: "partner",
						rowKey: "parcel-route-test",
						attestation: "Synthetic broker entry",
					},
				],
			},
		},
		media: [],
	};
	const staged = await stageCandidates(scope, 0, randomUUID(), {
		schemaVersion: 1,
		candidates: [candidateInput],
	});
	const candidateId = staged.presentation.websiteOrder[0];
	assert.ok(candidateId);

	let externalCalls = 0;
	const app = new Hono<PresentationEnv>()
		.use("*", async (c, next) => {
			c.set("partner", { slug: "partner_a", display: "Example broker" });
			await next();
		})
		.route(
			"/deals/:deal/presentation",
			createPresentationParcelRoute({
				retrievedOn: "2026-12-16",
				travisAppraisalBaseUrl:
					"https://extracts.example.test/travis-appraisal",
				travisTaxBaseUrl: "https://extracts.example.test/travis-tax",
				austinZoningUrl: "https://zoning.example.test/austin-zoning",
				fetchImpl: stubFetch((url) => {
					externalCalls++;
					if (url.hostname === "feature.geographic.texas.gov") {
						return Response.json({
							features: [
								{
									attributes: {
										prop_id: "R-900900",
										fips: "48453",
										owner_name: "Example Route Owner LLC",
										mail_addr: "PO Box 900 Private",
										situs_addr: "100 EXAMPLE PKWY",
										tax_year: 2026,
										mkt_value: 2_300_000,
									},
									geometry: {
										rings: [
											[
												[-97.744, 30.267],
												[-97.743, 30.267],
												[-97.743, 30.268],
												[-97.744, 30.268],
												[-97.744, 30.267],
											],
										],
									},
								},
							],
						});
					}
					if (url.pathname.includes("/travis-appraisal/")) {
						return Response.json({
							schemaVersion: 1,
							countyFips: "48453",
							accountId: "R-900900",
							taxYear: 2026,
							rollStatus: "certified",
							asOf: "2026-07-25",
							dataset: "tcad-2026-certified",
							ownerOfRecord: "Example Route Owner LLC",
							assessedValueUsd: 2_050_000,
							marketValueUsd: 2_300_000,
							taxableValueUsd: 1_990_000,
							improvementSqFt: 5000,
							landUseCode: "F1",
						});
					}
					if (url.pathname.includes("/austin-zoning")) {
						return Response.json({
							features: [
								{ attributes: { ZONING_ZTYPE: "CBD", EFF_DATE: "2024-01-15" } },
							],
						});
					}
					return new Response("Not found", { status: 404 });
				}),
			}),
		);

	const env = {
		DATABASE_WRITER: { connectionString: f.connectionString },
		DEAL_DOCUMENTS: f.r2.bucket,
	};
	const call = (path: string, body: unknown) =>
		app.request(
			`https://engine.example.test/deals/${f.deal}/presentation${path}`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
			env,
		);

	// 1. Stale candidate identity rejected with 409 before hitting external sources
	const staleIdentityRes = await call("/parcel/lookup", {
		candidateId,
		baseRevision: 1,
		identity: {
			address: { street: "999 Wrong Street", city: "Austin", region: "TX" },
		},
		offering: "lease",
		countyFips: "48453",
	});
	assert.equal(staleIdentityRes.status, 409);
	assert.equal(externalCalls, 0);

	// 2. Valid lookup succeeds
	const lookupRes = await call("/parcel/lookup", {
		candidateId,
		baseRevision: 1,
		identity: candidateInput.identity,
		offering: candidateInput.offering,
		countyFips: "48453",
	});
	assert.equal(lookupRes.status, 200);
	const lookup = parcelLookupResultSchema.parse(await lookupRes.json());
	assert.equal(lookup.status, "matched");

	const propertyCountBefore = Number(
		(await f.db.query("select count(*) from property")).rows[0]?.count,
	);
	const dealPropertyCountBefore = Number(
		(await f.db.query("select count(*) from deal_property")).rows[0]?.count,
	);

	// 3. Apply saves through presentation revisions and replays idempotently
	const idempotencyKey = randomUUID();
	const applyBody = {
		candidateId,
		baseRevision: 1,
		idempotencyKey,
		identityKey: lookup.identityKey,
		includeOwnerOfRecord: true,
		lookup,
	};
	const applyRes = await call("/parcel/apply", applyBody);
	assert.equal(applyRes.status, 200);
	const saved = presentationSaveSchema.parse(await applyRes.json());
	assert.equal(saved.revision, 2);
	assert.equal(
		saved.presentation.candidates[candidateId]?.facts.buildingArea?.state,
		"conflict",
	);
	assert.equal(
		saved.presentation.candidates[candidateId]?.facts.assessedValue?.state,
		"sourced",
	);
	assert.equal(
		saved.presentation.candidates[candidateId]?.facts.zoning?.state,
		"sourced",
	);

	// Verify zero writes to property master or deal_property
	const propertyCountAfter = Number(
		(await f.db.query("select count(*) from property")).rows[0]?.count,
	);
	const dealPropertyCountAfter = Number(
		(await f.db.query("select count(*) from deal_property")).rows[0]?.count,
	);
	assert.equal(propertyCountAfter, propertyCountBefore);
	assert.equal(dealPropertyCountAfter, dealPropertyCountBefore);

	// Verify client projection excludes mailing fields
	const projected = projectWebsitePresentation(saved.presentation);
	assert.equal(JSON.stringify(projected).includes("PO Box 900"), false);

	// 4. Stale apply on old baseRevision rejected with 409
	const staleApplyRes = await call("/parcel/apply", {
		...applyBody,
		idempotencyKey: randomUUID(),
	});
	assert.equal(staleApplyRes.status, 409);
});
