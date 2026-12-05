import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";
import type { WriterEnv } from "../save.ts";

const ownerQuery = z.tuple([z.string().regex(/\S/)]);

function isMonday(week: string | undefined): week is string {
	return (
		isCalendarDate(week) &&
		!week.startsWith("0000-") &&
		new Date(`${week}T00:00:00Z`).getUTCDay() === 1
	);
}

async function readWeek(db: Transaction<DB>, owner: string, week: string) {
	const { rows } = await sql<{ brief: JsonObject | null }>`
		select marketing_week(id, ${week}::date) as brief
		from app_user where id = ${owner}::uuid and is_account_partner
	`.execute(db);
	return rows[0]?.brief;
}

export const studioMarketingWeek = new Hono<WriterEnv>().get(
	"/marketing-week",
	async (c) => {
		const week = c.req.query("week");
		if (!isMonday(week)) return c.json({ error: "invalid_week" }, 400);
		const ownerQueryResult = ownerQuery.safeParse(c.req.queries("owner"));
		if (!ownerQueryResult.success)
			return c.json({ error: "unknown_owner" }, 400);
		const [slug] = ownerQueryResult.data;
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return c.json(DATABASE_UNAVAILABLE, 503);
		const brief = await nextTransaction(
			writer.connectionString,
			"job",
			async (db) => {
				await sql`set local engine.job = 'intake'`.execute(db);
				const owner = await db
					.selectFrom("app_user")
					.select("id")
					.where("slug", "=", slug)
					.executeTakeFirst();
				return owner && readWeek(db, owner.id, week);
			},
		);
		return brief ? c.json(brief) : c.json({ error: "unknown_owner" }, 400);
	},
);

export const partnerMarketingWeek = new Hono<DatabaseEnv>().get(
	"/marketing/week",
	async (c) => {
		const week = c.req.query("week");
		if (!isMonday(week)) return c.json({ error: "invalid_week" }, 400);
		const database = c.env.DATABASE;
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const brief = await nextPartnerRead(
			database.connectionString,
			c.get("partner").slug,
			async (db, owner) => (owner ? readWeek(db, owner, week) : undefined),
		);
		return brief ? c.json(brief) : c.json({ error: "unknown_owner" }, 400);
	},
);
