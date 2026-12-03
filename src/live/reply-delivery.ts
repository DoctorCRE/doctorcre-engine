import { sql, type Transaction } from "kysely";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { type LivePublishEnv, publishLiveNotices } from "./publish.ts";
import { replyDeliveryNotice } from "./topics.ts";

const readyAt = sql<number>`ceil(extract(epoch from r.ready_at) * 1000)::float8`;

function pendingScheduledReplies(tx: Transaction<DB>) {
	return tx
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
}

export async function reconcileReplyDeadline(
	writer: string | undefined,
	env: LivePublishEnv | undefined,
	release?: { draftId: string; revision: number },
) {
	if (!writer || !env?.LIVE_CHANNEL) return;
	try {
		const earliest = await nextTransaction(writer, "job", (tx) => {
			const pending = pendingScheduledReplies(tx).where(
				sql<boolean>`coalesce(r.claim_expires_at <= clock_timestamp(), true)`,
			);
			const matching = release
				? pending
						.where("r.draft_id", "=", release.draftId)
						.where("r.approved_revision", "=", release.revision)
				: pending;
			return matching
				.select(readyAt.as("ready_at"))
				.orderBy("r.ready_at")
				.limit(1)
				.executeTakeFirst();
		});
		if (earliest) await publishLiveNotices(env, [], earliest.ready_at);
	} catch (error) {
		console.warn("live_reply_deadline_reconcile_failed", failureKind(error));
	}
}

export function dueReplyDelivery(
	connection: string,
	from: number,
	now: number,
) {
	const earliest = new Date(from).toISOString();
	const through = new Date(now).toISOString();
	return nextTransaction(connection, "job", async (tx) => {
		const pending = pendingScheduledReplies(tx);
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
			.select(readyAt.as("ready_at"))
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
