import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { isCalendarDate } from "../calendar-date.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";

type Average = {
	posts: number;
	engagement_per_view: number;
	platform_post_counts: Record<string, number>;
};

type Brain = {
	week_start: string;
	averages: {
		ideas: (Average & {
			idea_id: string;
			angle: string;
			hook: string;
			pillar: string;
		})[];
		templates: (Average & {
			design_template_id: string;
			name: string;
			format: string;
		})[];
	};
	knowledge: {
		item_id: string;
		version: number;
		title: string;
		notes: string | null;
		topic: string;
		effective_on: string;
		is_private: boolean;
	}[];
};

async function readBrain(db: Transaction<DB>, week: string) {
	const { rows } = await sql<Brain>`
		with viewer as (
			select knowledge_partner() as id
		), brief as materialized (
			select marketing_week(id, ${week}::date) -> 'day_7' as day_7
			from viewer where id is not null
		), topics(topic, priority) as (
			values ('marketing_claims', 1), ('marketing_playbook', 2),
				('marketing_visuals', 3), ('marketing_voice', 4)
		), knowledge as (
			select distinct on (r.item_id) r.item_id, r.version, r.title, r.notes, t.topic, r.effective_on,
				i.private_to_user_id is not null as is_private, t.priority
			from knowledge_item i
			join knowledge_revision r on r.item_id = i.id
			join knowledge_revision_topic rt on (rt.item_id, rt.version) = (r.item_id, r.version)
			join topics t using (topic)
			where r.status = 'approved' and r.effective_on <= knowledge_business_day()
				and (r.expires_on is null or r.expires_on > knowledge_business_day())
			order by r.item_id, r.version desc, t.priority
		)
		select ${week}::text as week_start, jsonb_build_object(
			'ideas', coalesce((
				select jsonb_agg(named order by engagement_per_view desc, idea_id)
				from (
					select a.idea_id, i.angle, i.hook, i.pillar, a.posts, a.engagement_per_view, a.platform_post_counts
					from jsonb_to_recordset(b.day_7 -> 'ideas') as a(
						idea_id uuid, posts bigint, engagement_per_view numeric, platform_post_counts jsonb
					)
					join idea i on i.id = a.idea_id
				) named
			), '[]'),
			'templates', coalesce((
				select jsonb_agg(named order by engagement_per_view desc, design_template_id)
				from (
					select a.design_template_id, t.name, t.format, a.posts, a.engagement_per_view, a.platform_post_counts
					from jsonb_to_recordset(b.day_7 -> 'templates') as a(
						design_template_id uuid, posts bigint, engagement_per_view numeric, platform_post_counts jsonb
					)
					join design_template t on t.id = a.design_template_id
				) named
			), '[]')
		) as averages, coalesce((
			select jsonb_agg(to_jsonb(k) - 'priority' order by priority, title, item_id)
			from knowledge k
		), '[]') as knowledge
		from brief b
	`.execute(db);
	return rows[0];
}

export const marketingBrain = new Hono<DatabaseEnv>().get(
	"/marketing/brain",
	async (c) => {
		const week = c.req.query("week");
		if (
			!isCalendarDate(week) ||
			week.startsWith("0000-") ||
			new Date(`${week}T00:00:00Z`).getUTCDay() !== 1
		)
			return c.json({ error: "invalid_week" }, 400);
		const database = c.env.DATABASE;
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const brain = await nextPartnerRead(
			database.connectionString,
			c.get("partner").slug,
			(db) => readBrain(db, week),
		);
		return brain ? c.json(brain) : c.json({ error: "unknown_owner" }, 400);
	},
);
