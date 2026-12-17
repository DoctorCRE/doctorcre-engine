import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { presentationCommandSchema } from "../../../shared/presentation.ts";
import { Refusal, refuse } from "../../answer.ts";
import { applyPresentationEdits, stageCandidates } from "./commands.ts";
import { presentationCrops } from "./crop.ts";
import { type PresentationEnv, presentationRoute } from "./draft-route.ts";
import { createPresentationPacketRoute } from "./packet/route.ts";
import { createPresentationParcelRoute } from "./parcel/route.ts";
import { presentationPublishing } from "./partner-routes.ts";
import {
	linkedPresentationProperties,
	readPresentation,
	readPresentationDeal,
} from "./store.ts";

export const dealPresentation = new Hono<PresentationEnv>()
	.get("/deals/:deal/presentation", (c) =>
		presentationRoute(
			c,
			c.req.param("deal"),
			async ({ database, user, deal }) => {
				const draft = await readPresentationDeal(
					database,
					user,
					deal,
					async (tx) => ({
						...(await readPresentation(tx, deal)),
						properties: await linkedPresentationProperties(tx, deal),
					}),
				);
				return c.json(draft);
			},
		),
	)
	.post(
		"/deals/:deal/presentation",
		bodyLimit({ maxSize: 2 * 1024 * 1024 }),
		(c) =>
			presentationRoute(c, c.req.param("deal"), async (scope) => {
				const body: unknown = await c.req.json().catch(() => undefined);
				const command = presentationCommandSchema.safeParse(body);
				if (!command.success)
					return refuse(
						c,
						new Refusal(422, "invalid_field_value", {
							fields: ["presentation"],
						}),
					);
				const { baseRevision, idempotencyKey } = command.data;
				const result =
					command.data.command === "stageCandidates"
						? await stageCandidates(
								scope,
								baseRevision,
								idempotencyKey,
								command.data.batch,
							)
						: await applyPresentationEdits(
								scope,
								baseRevision,
								idempotencyKey,
								command.data.operations,
							);
				return c.json(result);
			}),
	)
	.route("/deals/:deal/presentation", presentationCrops)
	.route("/deals/:deal/presentation", createPresentationParcelRoute())
	.route("/deals/:deal/presentation", createPresentationPacketRoute())
	.route("/deals/:deal/presentation", presentationPublishing);
