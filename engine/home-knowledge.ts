import { sql, type Transaction } from "kysely";
import { staleKnowledgeSources } from "./knowledge/review.ts";
import type { DB } from "./next-database.d.ts";

export type KnowledgeReviewKind = "knowledge_revision" | "town_confirmation";
export const isKnowledgeReviewKind = (
	kind: string,
): kind is KnowledgeReviewKind =>
	kind === "knowledge_revision" || kind === "town_confirmation";

type ReviewKey = { kind: KnowledgeReviewKind; id: string };

export function knowledgeReviewSource(
	db: Transaction<DB>,
	{ kind, id }: ReviewKey,
) {
	return db
		.selectFrom(staleKnowledgeSources(db).as("source"))
		.select("source_version")
		.where("id", "=", id)
		.where("kind", "=", kind)
		.executeTakeFirst();
}

const freshnessLabels: Record<string, string> = {
	check_due: "Review due",
	expired: "Term expired",
	town_retired: "Town retired",
	deal_scope_changed: "Deal scope changed",
	geography_changed: "Property geography changed",
};
const centralDate = new Intl.DateTimeFormat("en-US", {
	dateStyle: "long",
	timeZone: "America/Chicago",
});

export type HomeKnowledgeRow = {
	id: string;
	kind: KnowledgeReviewKind;
	title: string;
	target:
		| { item_id: string; version: number }
		| { party_id: string; town_id: string };
	activity_at: string;
	source_version: string;
	mark_version: string;
	last_checked_on: string | null;
	due_on: string | null;
	stale_reasons: string[];
	snoozed_until: string | null;
};

export function homeKnowledgeSql(
	db: Transaction<DB>,
	userId: string,
	key?: ReviewKey,
) {
	const base = db
		.selectFrom(staleKnowledgeSources(db).as("source"))
		.leftJoin("home_mark as m", (join) =>
			join
				.onRef("m.item_id", "=", "source.id")
				.onRef("m.item_kind", "=", "source.kind")
				.on("m.user_id", "=", userId),
		)
		.selectAll("source")
		.select(
			sql<
				string | null
			>`case when m.snoozed_until > now() then m.snoozed_until end`.as(
				"snoozed_until",
			),
		)
		.where("m.disposition", "is distinct from", "dropped");
	const filtered = key
		? base.where("source.id", "=", key.id).where("source.kind", "=", key.kind)
		: base;
	return sql<HomeKnowledgeRow>`
		with stale as materialized (${filtered}),
		mark_keys as materialized (
			select distinct ${userId}::uuid as user_id,
				jsonb_build_object('user_id', ${userId}::uuid, 'item_kind', kind, 'item_id', id) as record
			from stale
		),
		mark_change_rows as materialized (
			select c.record, c.id
			from change c
			where exists (select from mark_keys where user_id = ${userId}::uuid)
				and c.table_name = 'home_mark'
		),
		mark_versions as (
			select c.record, max(c.id) as id
			from mark_change_rows c
			join mark_keys keys on keys.record = c.record
			group by c.record
		)
		select s.*, coalesce(mv.id, 0)::text as mark_version
		from stale s
		left join mark_versions mv
			on mv.record = jsonb_build_object('user_id', ${userId}::uuid, 'item_kind', s.kind, 'item_id', s.id)
	`;
}

export function formatHomeKnowledge(rows: HomeKnowledgeRow[]) {
	return rows.map(
		({
			id,
			kind,
			title,
			target,
			activity_at,
			source_version,
			mark_version,
			last_checked_on,
			due_on,
			stale_reasons,
			snoozed_until,
		}) => {
			const item_id = `${kind}:${id}`;
			const revision = "item_id" in target;
			const disposition = snoozed_until ? "snoozed" : "inbox";
			const checked =
				last_checked_on &&
				centralDate.format(new Date(`${last_checked_on}T12:00:00Z`));
			return {
				item_id,
				source_type: "notification",
				source_state: "needs_attention",
				source_id: id,
				source_version,
				base_version: `${source_version}:${mark_version}:${disposition}`,
				title: revision ? `Recheck ${title}` : `Recheck the town for ${title}`,
				why: [
					checked && `Last checked ${checked}`,
					...stale_reasons.map((reason) => freshnessLabels[reason]),
				]
					.filter(Boolean)
					.join(" · "),
				primary_action: "Open",
				activity_at: new Date(activity_at).toISOString(),
				completed_at: null,
				hold_until: null,
				snoozed_until: snoozed_until && new Date(snoozed_until).toISOString(),
				disposition,
				section: disposition,
				unseen: false,
				context_label: null,
				open_url: revision
					? `/knowledge?item=${target.item_id}&version=${target.version}`
					: `/knowledge?confirmation=${id}`,
				review_path: revision
					? `/api/engine/knowledge/${target.item_id}/${target.version}`
					: `/api/engine/home/cards/${item_id}`,
				kind_label: "Update",
				tile: "inbox",
				due_on,
				action_id: null,
				action_version: null,
				waiting_version: 0,
				waiting_on: null,
				deal_id: null,
				merged_source_ids: [],
				knowledge_review: {
					kind,
					...target,
					last_checked_on,
					due_on,
					stale_reasons,
				},
			};
		},
	);
}

export async function readHomeKnowledge(
	db: Transaction<DB>,
	userId: string,
	key?: ReviewKey,
) {
	const { rows } = await homeKnowledgeSql(db, userId, key).execute(db);
	return formatHomeKnowledge(rows);
}
