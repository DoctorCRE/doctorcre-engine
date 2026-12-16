import { type Context, Hono } from "hono";
import { z } from "zod";
import {
	docWorkApproveRequest,
	docWorkRejectRequest,
	docWorkRetryRequest,
} from "../shared/doc-work.ts";
import { Refusal, refuse } from "./answer.ts";
import {
	docWorkApproveVerb,
	docWorkPauseOffers,
} from "./doc-preference-learning.ts";
import { readRankedHome } from "./doc-rank.ts";
import {
	approveDocWork,
	listReadyDocWork,
	markLetterSent,
	pendingLetters,
	rejectDocWork,
} from "./doc-work-decisions.ts";
import { homeNotes, objective } from "./home-doc-notes.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import { markSentVerb } from "./opportunities/doc-weekly.ts";
import { SaveRefusal } from "./save.ts";

async function readWork<T>(
	c: Context<NextSaveEnv>,
	read: Parameters<typeof nextTransaction<T>>[2],
) {
	c.header("Cache-Control", "private, no-store");
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		return c.json(
			await nextTransaction(connection, "job", async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return read(tx);
			}),
		);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	}
}

const workId = z.uuid().toLowerCase();

export const docWorkDecisionRoutes = new Hono<NextSaveEnv>()
	.get("/work/ranked", (c) =>
		readWork(c, (ownerDb) => {
			const reader = c.env.DATABASE?.connectionString;
			const partner = c.get("stamp").user;
			if (!reader)
				throw new SaveRefusal(new Refusal(503, "database_unavailable"));
			if (!partner)
				throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
			return nextPartnerRead(reader, partner, async (db, id) => {
				if (!id)
					throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
				const at = new Date().toISOString();
				const { notes } = await homeNotes(ownerDb, at);
				const home = await readRankedHome(
					db,
					id,
					partner,
					at,
					new Set(notes.cleared.map(objective)),
					ownerDb,
				);
				for (const letter of await pendingLetters(ownerDb)) {
					home.items.push({
						kind: "doc_work",
						record: {
							ref: { kind: "attention_item", id: letter.id },
							label: letter.title,
							href: "/",
						},
						rank_reason: "Approved. Mark sent after mailing.",
						ball_user_id: id,
						ball_display_name: null,
						tier: null,
						due_on: null,
						days_late: null,
					});
				}
				return home;
			});
		}),
	)
	.get("/work/ready", (c) => readWork(c, listReadyDocWork))
	.get("/work/pause-offers", (c) => readWork(c, docWorkPauseOffers))
	.post("/work/:id/approve", (c) =>
		answerNextSave(
			c,
			docWorkApproveVerb,
			(body) => {
				const id = workId.safeParse(c.req.param("id"));
				if (!id.success) return new Refusal(404, "not_found");
				const request = docWorkApproveRequest.safeParse(body);
				return request.success
					? { ...request.data, id: id.data }
					: new Refusal(400, "invalid_field_value");
			},
			approveDocWork,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	)
	.post("/work/:id/mark-sent", (c) =>
		answerNextSave(
			c,
			markSentVerb,
			(body) => {
				const id = workId.safeParse(c.req.param("id"));
				if (!id.success) return new Refusal(404, "not_found");
				const request = docWorkRetryRequest.safeParse(body);
				return request.success
					? { ...request.data, id: id.data }
					: new Refusal(400, "invalid_field_value");
			},
			markLetterSent,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	)
	.post("/work/:id/reject", (c) =>
		answerNextSave(
			c,
			"doc-work-reject",
			(body) => {
				const id = workId.safeParse(c.req.param("id"));
				if (!id.success) return new Refusal(404, "not_found");
				const request = docWorkRejectRequest.safeParse(body);
				return request.success
					? { ...request.data, id: id.data }
					: new Refusal(400, "invalid_field_value");
			},
			rejectDocWork,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	);
