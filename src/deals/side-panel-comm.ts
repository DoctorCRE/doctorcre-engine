import { type Expression, sql } from "kysely";
import { sourceInMailbox } from "../home-email-thread.ts";

export function dealEmailSummary(
	activityId: Expression<string | null>,
	viewerId: string | undefined,
) {
	return viewerId === undefined
		? sql<string | null>`null`
		: sql<string | null>`(
			select text from email_current_summary
			where activity_id = ${activityId}
				and ${sourceInMailbox(activityId, viewerId, { requireMailbox: true })}
		)`;
}
