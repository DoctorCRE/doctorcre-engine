import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import { replyDeliveryNotice } from "./topics.ts";

export function dueReplyDelivery(
	connection: string,
	from: number,
	now: number,
) {
	const earliest = new Date(from).toISOString();
	const through = new Date(now).toISOString();
	return nextTransaction(connection, "job", async (tx) => {
		const pending = tx
			.selectFrom("reply_draft_release as r")
			.innerJoin("reply_draft as d", (join) =>
				join
					.onRef("d.id", "=", "r.home_draft_id")
					.onRef("d.revision", "=", "r.approved_revision"),
			)
			.where("d.status", "=", "approved")
			.whereRef("r.ready_at", "=", "r.scheduled_for")
			.where("r.outcome", "=", "pending")
			.where("r.cancelled_at", "is", null)
			.where("r.dispatched_at", "is", null)
			.where("r.review_required_at", "is", null);
		const due = await pending
			.where("r.ready_at", ">=", earliest)
			.where("r.ready_at", "<=", through)
			.where(
				sql<boolean>`coalesce(r.claim_expires_at <= ${through}::timestamptz, true)`,
			)
			.select([
				"r.draft_id",
				sql<string | null>`(
					select c.id from change c
					where c.table_name = 'reply_draft'
						and c.record = jsonb_build_object('id', r.draft_id)
						and c.action = 'update'
						and c.new_value ->> 'revision' = r.approved_revision::text
					order by c.id desc limit 1
				)`.as("change_id"),
			])
			.orderBy("r.ready_at")
			.orderBy("r.draft_id")
			.execute();
		const next = await pending
			.where("r.ready_at", ">", through)
			.select(
				sql<number>`ceil(extract(epoch from r.ready_at) * 1000)::float8`.as(
					"ready_at",
				),
			)
			.orderBy("r.ready_at")
			.limit(1)
			.executeTakeFirst();
		return {
			notices: due.flatMap(({ draft_id, change_id }) =>
				change_id === null
					? []
					: [replyDeliveryNotice(draft_id, Number(change_id))],
			),
			nextReadyAt: next?.ready_at,
		};
	});
}
