import { sql, type Transaction, type UpdateObject } from "kysely";
import type { DB } from "../../next-database.d.ts";

export type AdStatus =
	| "draft"
	| "approved"
	| "launching"
	| "live"
	| "paused"
	| "stopped"
	| "ended"
	| "failed"
	| "discarded";

export type ControlOutcome = "pending" | "applied" | "refused" | "superseded";

// Single typed write door for ad.status changes; ad_status_moves enforces the full graph in PostgreSQL.
export function moveAd(
	tx: Transaction<DB>,
	patch: UpdateObject<DB, "ad"> & { status: AdStatus },
) {
	return tx.updateTable("ad").set(patch);
}

// Single typed write door for settling pending ad_control rows.
export function settleControl(
	tx: Transaction<DB>,
	outcome: Exclude<ControlOutcome, "pending">,
) {
	return tx
		.updateTable("ad_control")
		.set({ outcome, settled_at: sql`now()` })
		.where("outcome", "=", "pending");
}
