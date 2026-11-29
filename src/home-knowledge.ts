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

export async function readHomeKnowledge(
	db: Transaction<DB>,
	userId: string,
	key?: ReviewKey,
) {
	const query = db
		.selectFrom(staleKnowledgeSources(db).as("source"))
		.leftJoin("home_mark as m", (join) =>
			join
				.onRef("m.item_id", "=", "source.id")
				.onRef("m.item_kind", "=", "source.kind")
				.on("m.user_id", "=", userId),
		)
		.selectAll("source")
		.select([
			sql<
				string | null
			>`case when m.snoozed_until > now() then m.snoozed_until end`.as(
				"snoozed_until",
			),
			sql<string>`coalesce((
				select max(id) from change where table_name = 'home_mark'
					and record = jsonb_build_object('user_id', ${userId}::uuid, 'item_kind', source.kind, 'item_id', source.id)
			), 0)::text`.as("mark_version"),
		])
		.where("m.disposition", "is distinct from", "dropped");
	const rows = await (key
		? query.where("source.id", "=", key.id).where("source.kind", "=", key.kind)
		: query
	).execute();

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
