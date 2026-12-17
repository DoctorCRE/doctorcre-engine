import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { Refusal, refuse } from "../../../answer.ts";
import { applyPresentationEdits } from "../commands.ts";
import { type PresentationEnv, presentationRoute } from "../draft-route.ts";
import { readPresentation, readPresentationDeal } from "../store.ts";
import {
	candidateIdentityKey,
	parcelApplyRequestSchema,
	parcelLookupRequestSchema,
} from "./contract.ts";
import {
	lookupCandidateParcel,
	type ParcelLookupOptions,
	projectParcelOntoCandidate,
} from "./lookup.ts";

export function createPresentationParcelRoute(
	options: ParcelLookupOptions = {},
) {
	return new Hono<PresentationEnv>()
		.post("/parcel/lookup", bodyLimit({ maxSize: 128 * 1024 }), (c) =>
			presentationRoute(
				c,
				c.req.param("deal"),
				async ({ database, user, deal }) => {
					const body: unknown = await c.req.json().catch(() => undefined);
					const parsed = parcelLookupRequestSchema.safeParse(body);
					if (!parsed.success) {
						return refuse(
							c,
							new Refusal(422, "invalid_field_value", {
								fields: ["parcelLookup"],
							}),
						);
					}
					const request = parsed.data;
					const draft = await readPresentationDeal(database, user, deal, (tx) =>
						readPresentation(tx, deal),
					);
					if (draft.revision !== request.baseRevision) {
						return refuse(
							c,
							new Refusal(409, "version_conflict", {
								latestRevision: draft.revision,
							}),
						);
					}
					const candidate = draft.presentation.candidates[request.candidateId];
					if (!candidate) {
						return refuse(c, new Refusal(404, "not_found"));
					}
					const expectedKey = candidateIdentityKey(
						candidate.id,
						candidate.identity,
						candidate.offering,
					);
					const incomingKey = candidateIdentityKey(
						request.candidateId,
						request.identity,
						request.offering,
					);
					if (expectedKey !== incomingKey) {
						return refuse(
							c,
							new Refusal(409, "version_conflict", {
								latestRevision: draft.revision,
							}),
						);
					}
					const result = await lookupCandidateParcel(request, options);
					return c.json(result);
				},
			),
		)
		.post("/parcel/apply", bodyLimit({ maxSize: 256 * 1024 }), (c) =>
			presentationRoute(c, c.req.param("deal"), async (scope) => {
				const body: unknown = await c.req.json().catch(() => undefined);
				const parsed = parcelApplyRequestSchema.safeParse(body);
				if (!parsed.success) {
					return refuse(
						c,
						new Refusal(422, "invalid_field_value", {
							fields: ["parcelApply"],
						}),
					);
				}
				const request = parsed.data;
				if (
					request.lookup.candidateId !== request.candidateId ||
					request.lookup.baseRevision !== request.baseRevision ||
					request.lookup.identityKey !== request.identityKey
				) {
					return refuse(
						c,
						new Refusal(422, "invalid_field_value", {
							fields: ["parcelApply"],
						}),
					);
				}
				const draft = await readPresentationDeal(
					scope.database,
					scope.user,
					scope.deal,
					(tx) => readPresentation(tx, scope.deal),
				);
				const projected = projectParcelOntoCandidate(
					draft.presentation,
					draft.revision,
					request.lookup,
					{ includeOwnerOfRecord: request.includeOwnerOfRecord },
				);
				if (!projected.ok) {
					if (projected.code === "candidate_not_found") {
						return refuse(c, new Refusal(404, "not_found"));
					}
					if (projected.code === "parcel_not_matched") {
						return refuse(
							c,
							new Refusal(422, "invalid_field_value", {
								fields: ["lookup"],
							}),
						);
					}
					return refuse(
						c,
						new Refusal(409, "version_conflict", {
							latestRevision: projected.latestRevision ?? draft.revision,
						}),
					);
				}
				const saved = await applyPresentationEdits(
					scope,
					request.baseRevision,
					request.idempotencyKey,
					[projected.operation],
				);
				return c.json(saved);
			}),
		);
}
