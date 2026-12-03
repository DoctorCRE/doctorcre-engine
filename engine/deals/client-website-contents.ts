import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { checkFields, Refusal, refuse } from "../answer.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../request-shape.ts";

type PublishedProperty = {
	property_id: string;
	name: string | null;
	address: string;
	size_sf: number | null;
	rate: string | null;
	photo_url: string | null;
	position: number;
};

type WebsiteContents = {
	website: {
		slug: string;
		revision: number | null;
		published_at: string | null;
	};
	properties: PublishedProperty[];
};

export async function readPublishedWebsiteContents(
	db: Transaction<DB>,
	scope: { deal: string } | { slug: string },
): Promise<WebsiteContents | undefined> {
	const filter =
		"deal" in scope ? sql`deal_id = ${scope.deal}` : sql`slug = ${scope.slug}`;
	const {
		rows: [row],
	} = await sql<
		WebsiteContents["website"] & Pick<WebsiteContents, "properties">
	>`
		select slug, revision, to_jsonb(published_at)#>>'{}' as published_at, properties
		from next.deal_client_website_published_contents
		where ${filter}
	`.execute(db);
	if (!row) return;
	const { properties, ...website } = row;
	return { website, properties };
}

export const dealClientWebsiteContents = new Hono<DatabaseEnv>().get(
	"/deals/:deal/client-website",
	async (c) => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const database = c.env.DATABASE;
		if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const result = await nextPartnerRead(
				database.connectionString,
				c.get("partner").slug,
				async (db, userId) => {
					if (!userId) return new Refusal(422, "unauthenticated");
					const record = await db
						.selectFrom("deal")
						.select("id")
						.where("id", "=", deal)
						.executeTakeFirst();
					if (!record) return new Refusal(404, "not_found");
					return (
						(await readPublishedWebsiteContents(db, { deal })) ?? {
							website: null,
							properties: [],
						}
					);
				},
			);
			return result instanceof Refusal ? refuse(c, result) : c.json(result);
		} catch (error) {
			console.warn("client website contents read failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	},
);
