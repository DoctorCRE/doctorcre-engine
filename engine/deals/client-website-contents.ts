import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { checkFields, Refusal, refuse } from "../answer.ts";
import { readWebsitePhoto } from "../client-portal/websites.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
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

type ReleasedWebsite = { release: string };

async function partnerWebsite(db: Transaction<DB>, deal: string) {
	const release = await db
		.selectFrom("portal_release")
		.select("id as release")
		.where("deal_id", "=", deal)
		.where("kind", "=", "website_revision")
		.where("withdrawn_at", "is", null)
		.executeTakeFirst();
	return release ?? readPublishedWebsiteContents(db, { deal });
}

// The partner reader can see that a release exists, but only the Engine role can read its revision.
async function websiteContents(
	writer: { connectionString: string } | undefined,
	found: ReleasedWebsite | WebsiteContents | undefined,
) {
	if (!found || !("release" in found)) return found;
	if (!writer) throw new Error("Database writer unavailable");
	return nextTransaction(writer.connectionString, "job", async (db) => {
		const {
			rows: [row],
		} = await sql<WebsiteContents>`
			select jsonb_build_object('slug', v.slug, 'revision', v.revision, 'published_at', v.published_at) as website,
				coalesce((
					select jsonb_agg(jsonb_build_object(
						'property_id', p.property_id, 'name', p.name, 'address', p.address,
						'size_sf', p.size_sf, 'rate', p.rate, 'photo_url', photo.photo_url, 'position', p.position
					) order by p.position)
					from deal_client_website_property p
					left join deal_client_website_photo_approval photo using (slug, revision, property_id)
					where (p.slug, p.revision) = (v.slug, v.revision)
				), '[]'::jsonb) as properties
			from portal_release r
			join deal_client_website_revision v on (v.slug, v.revision) = (r.website_slug, r.website_revision)
			where r.id = ${found.release} and r.withdrawn_at is null and v.published_at is not null
		`.execute(db);
		return row;
	});
}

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

type WebsiteContentsEnv = DatabaseEnv & {
	Bindings: {
		DATABASE_WRITER?: { connectionString: string };
		DEAL_DOCUMENTS?: R2Bucket;
	};
};

export const dealClientWebsiteContents = new Hono<WebsiteContentsEnv>()
	.get("/deals/:deal/client-website/photos/:property", async (c) => {
		const { deal, property } = c.req.param();
		const notFound = new Refusal(404, "not_found");
		if (!isUuid(deal) || !isUuid(property)) return refuse(c, notFound);
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const database = c.env.DATABASE;
		if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const found = await nextPartnerRead(
				database.connectionString,
				c.get("partner").slug,
				async (db, userId) => {
					if (!userId) return;
					const link = await db
						.selectFrom("deal_property")
						.select("property_id")
						.where("deal_id", "=", deal)
						.where("property_id", "=", property)
						.executeTakeFirst();
					return link && partnerWebsite(db, deal);
				},
			);
			const contents = await websiteContents(c.env.DATABASE_WRITER, found);
			const path = contents?.properties.find(
				({ property_id }) => property_id === property,
			)?.photo_url;
			return path
				? readWebsitePhoto(c.env.DEAL_DOCUMENTS, path)
				: refuse(c, notFound);
		} catch (error) {
			console.warn("client website photo read failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	})
	.get("/deals/:deal/client-website", async (c) => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const database = c.env.DATABASE;
		if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const found = await nextPartnerRead(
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
					return partnerWebsite(db, deal);
				},
			);
			if (found instanceof Refusal) return refuse(c, found);
			const contents = await websiteContents(c.env.DATABASE_WRITER, found);
			return c.json(contents ?? { website: null, properties: [] });
		} catch (error) {
			console.warn("client website contents read failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	});
