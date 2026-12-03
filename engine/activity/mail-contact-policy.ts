import { Hono } from "hono";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";

const recipients = z.strictObject({
	emails: z
		.array(
			z
				.string()
				.trim()
				.toLowerCase()
				.max(254)
				.regex(/^[^@\s,;<>]+@[^@\s,;<>]+\.[a-z]{2,}$/),
		)
		.min(1)
		.max(50),
});

export const mailContactPolicy = new Hono<NextSaveEnv>().post(
	"/mail-contact-policy",
	async (c) => {
		const stamp = c.get("stamp");
		if (stamp.job !== "mail_capture" || !stamp.for_user)
			return refuse(c, new Refusal(403, "unknown_job"));
		const input = recipients.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!input.success)
			return c.json({ error: "invalid_mail_recipients" }, 400);
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
		const emails = [...new Set(input.data.emails)].sort();
		try {
			const restricted = await nextTransaction(
				writer.connectionString,
				"job",
				async (tx) => {
					await stampNextSave(tx, stamp);
					return tx
						.selectFrom("party_email")
						.innerJoin(
							"active_do_not_contact",
							"active_do_not_contact.party_id",
							"party_email.party_id",
						)
						.select("party_email.address")
						.where("party_email.address", "in", emails)
						.execute();
				},
			);
			const blocked = new Set(restricted.map(({ address }) => address));
			return c.json({
				recipients: emails.map((email) => ({
					email,
					blocked: blocked.has(email),
				})),
			});
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			console.warn("mail contact policy unavailable:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	},
);
