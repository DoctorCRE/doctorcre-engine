import { Hono } from "hono";
import { Refusal, refuse } from "../answer.ts";
import { nextTransaction } from "../next-connection.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import { isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import {
	confirmFiledIntroduction,
	filedIntroductionConfirmation,
	isIntroductionRecord,
	readFiledIntroductions,
} from "./next-network-introductions.ts";

export const relationshipMailIntroductions = new Hono<NextSaveEnv>()
	.get("/relationships/mail-introductions", async (c) => {
		c.header("Cache-Control", "private, no-store");
		const record = c.req.query("record");
		if (!isIntroductionRecord(record))
			return refuse(c, new Refusal(400, "invalid_field_value"));
		const database = c.env.DATABASE_WRITER;
		if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			return c.json(
				await nextTransaction(database.connectionString, "job", async (tx) => {
					await stampNextSave(tx, c.get("stamp"));
					return readFiledIntroductions(tx, record.toLowerCase());
				}),
			);
		} catch (error) {
			return refuse(
				c,
				error instanceof SaveRefusal
					? error.refusal
					: new Refusal(503, "database_unavailable"),
			);
		}
	})
	.post("/relationships/mail-introductions/:id/confirm", async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"confirm-filed-introduction",
			(body) => {
				const parsed = filedIntroductionConfirmation.safeParse(body).data;
				return parsed
					? { ...parsed, id }
					: new Refusal(400, "invalid_field_value");
			},
			confirmFiledIntroduction,
		);
	});
