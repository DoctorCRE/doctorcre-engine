import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import type { WriterEnv } from "../save.ts";
import { runWeeklyDetectorLessons } from "./lessons.ts";

const noPartnerResponse = sql`not exists (
	select from post_review r where r.post_id = p.id and r.outcome in ('edited', 'cancelled', 'no_response')
)`;
const qualityFlagged = sql`p.approval_reasons && array['quality_warning', 'ai_detector_warning']`;

export async function runReviewClose(env: WriterEnv["Bindings"], at: Date) {
	const connection = env.DATABASE_WRITER?.connectionString;
	if (!connection) return;

	await nextTransaction(connection, "save", async (tx) => {
		await stampNextSave(tx, { job: "review_close" });
		const { rows: locked } = await sql<{ id: string }>`
			select p.id
			from post p
			where p.scheduled_at <= now() + interval '1 hour' and (
				(p.status = 'drafted' and not (${qualityFlagged}))
				or (p.status = 'scheduled' and ${noPartnerResponse})
			) and p.paused_at is null
				and not exists (select from post_visual_revision r where r.post_id = p.id and r.status = 'open')
			order by p.id limit 500 for update
		`.execute(tx);
		const ids = locked.map((p) => p.id);
		if (!ids.length) return;
		// Re-check against a fresh READ COMMITTED snapshot after row locks clear concurrent pauses or redraw requests.
		const { rows } = await sql<{ id: string; status: "drafted" | "scheduled" }>`
			select p.id, p.status
			from post p
			where p.id = any(${ids}::uuid[])
				and p.scheduled_at <= now() + interval '1 hour' and (
					(p.status = 'drafted' and not (${qualityFlagged}))
					or (p.status = 'scheduled' and ${noPartnerResponse})
				) and p.paused_at is null
				and not exists (select from post_visual_revision r where r.post_id = p.id and r.status = 'open')
			order by p.id
		`.execute(tx);
		const drafted = rows.filter((p) => p.status === "drafted").map((p) => p.id);
		if (drafted.length)
			await tx
				.updateTable("post")
				.set({ status: "scheduled" })
				.where("id", "in", drafted)
				.execute();

		const closed = rows.map((p) => p.id);
		if (closed.length)
			await sql`
				insert into post_review (post_id, outcome)
				select p.id, 'no_response' from post p where p.id = any(${closed}::uuid[]) and ${noPartnerResponse}
			`.execute(tx);
	});
	await runWeeklyDetectorLessons(connection, at);
}
