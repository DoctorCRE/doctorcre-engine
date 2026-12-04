import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";
import { isUuid } from "../uuid.ts";

type TemplateEnv = DatabaseEnv & {
	Bindings: {
		POST_MEDIA?: {
			get(key: string): Promise<Pick<R2ObjectBody, "body"> | null>;
		};
	};
};

type GalleryTemplate = {
	id: string;
	name: string;
	format: string;
	is_approved: boolean;
	introduced_on: string;
	retired_on: string | null;
	fresh: boolean;
	preview: boolean;
	uses: { total: number; last_used_at: string | null };
	cooldowns: {
		social_account_id: string;
		platform: string;
		handle: string;
		owner: { id: string; slug: string | null; name: string };
		last_used_at: string;
		free_after: string;
	}[];
	day_7: { posts: number; engagement_per_view: number } | null;
};

const isPreviewDocument = sql<boolean>`
	d.r2_bucket = 'post_media' and d.content_type = 'text/html'
`;

async function readGallery(db: Transaction<DB>) {
	const { rows } = await sql<{ as_of: string; templates: GalleryTemplate[] }>`
		with viewer as (
			select knowledge_partner() as id, knowledge_business_day() as as_of
		), brief as materialized (
			select as_of, marketing_week(id, date_trunc('week', as_of::timestamp)::date)
				#> '{day_7,templates}' as averages
			from viewer where id is not null
		), uses_by_account as (
			select design_template_id, social_account_id, count(*) as total,
				max(scheduled_at) filter (where scheduled_at <= now()) as latest_past,
				max(scheduled_at) as latest
			from post
			where design_template_id is not null and status not in ('cancelled', 'failed')
			group by design_template_id, social_account_id
		)
		select b.as_of::text as as_of, coalesce((
			select jsonb_agg(gallery order by introduced_on desc, name, id)
			from (
				select t.id, t.name, t.format, t.is_approved, t.introduced_on, t.retired_on,
					t.introduced_on >= b.as_of - 60 as fresh, d.id is not null as preview,
					usage.uses, usage.cooldowns,
					case when score.design_template_id is not null then jsonb_build_object(
						'posts', score.posts, 'engagement_per_view', score.engagement_per_view
					) end as day_7
				from design_template t
				left join document d on d.id = t.document_id
					and ${isPreviewDocument}
				left join jsonb_to_recordset(b.averages) as score(
					design_template_id uuid, posts bigint, engagement_per_view numeric
				) on score.design_template_id = t.id
				cross join lateral (
					select jsonb_build_object(
						'total', coalesce(sum(u.total), 0), 'last_used_at', max(u.latest_past)
					) as uses,
					coalesce(jsonb_agg(jsonb_build_object(
						'social_account_id', a.id, 'platform', a.platform, 'handle', a.handle,
						'owner', jsonb_build_object('id', owner.id, 'slug', owner_user.slug, 'name', owner.name),
						'last_used_at', u.latest, 'free_after', u.latest + interval '504 hours'
					) order by a.platform, a.handle, a.id)
						filter (where u.latest + interval '504 hours' > now()), '[]') as cooldowns
					from uses_by_account u
					join social_account a on a.id = u.social_account_id
					join party owner on owner.id = a.owner_party_id
					left join app_user owner_user on owner_user.id = owner.id
					where u.design_template_id = t.id
				) usage
				where t.retired_on is null or t.retired_on > b.as_of
			) gallery
		), '[]') as templates
		from brief b
	`.execute(db);
	return rows[0];
}

export const marketingTemplates = new Hono<TemplateEnv>()
	.get("/marketing/templates", async (c) => {
		const database = c.env.DATABASE;
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const gallery = await nextPartnerRead(
			database.connectionString,
			c.get("partner").slug,
			readGallery,
		);
		return gallery ? c.json(gallery) : c.json({ error: "unknown_owner" }, 400);
	})
	.get("/marketing/templates/:id/preview", async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
		const database = c.env.DATABASE;
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const document = await nextPartnerRead(
			database.connectionString,
			c.get("partner").slug,
			(db) =>
				db
					.selectFrom("design_template as t")
					.innerJoin("document as d", "d.id", "t.document_id")
					.select("d.r2_key")
					.where("t.id", "=", id)
					.where(isPreviewDocument)
					.where(sql<boolean>`knowledge_partner() is not null`)
					.executeTakeFirst(),
		);
		if (!document) return c.json({ error: "not_found" }, 404);
		const bucket = c.env.POST_MEDIA;
		if (!bucket) return c.json(DATABASE_UNAVAILABLE, 503);
		const file = await bucket.get(document.r2_key);
		if (!file) return c.json({ error: "not_found" }, 404);
		return new Response(file.body, {
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Content-Security-Policy":
					"default-src 'none'; style-src 'unsafe-inline'; img-src data:",
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "private, no-store",
			},
		});
	});
