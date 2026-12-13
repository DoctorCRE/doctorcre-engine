import { Hono } from "hono";
import { sql } from "kysely";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { readHomeEmailThread } from "../home-email-thread.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import { nextVendorActivity } from "./track-record.ts";

export const vendorEmailThread = new Hono<DatabaseEnv>().get(
	"/vendors/:vendor/emails/:email",
	async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const { vendor, email } = c.req.param();
		if (!isUuid(vendor) || !isUuid(email))
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-vendor-email-thread", async (db, userId) => {
			const { rows } = await sql`
				select a.id from activity a
				join email e on e.activity_id = a.id
				join party p on p.id = ${vendor}
				join party_role pr on pr.party_id = p.id and pr.role = 'vendor'
				where a.id = ${email} and ${nextVendorActivity}
			`.execute(db);
			if (!rows.length) return new Refusal(404, "not_found");
			const { thread, sourceActivity } = await readHomeEmailThread(
				db,
				userId,
				email,
			);
			return {
				thread,
				...(sourceActivity && { subject: sourceActivity.subject }),
			};
		});
	},
);
