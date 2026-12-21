import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";

export async function settlePortalMail(
	writer: string,
	id: string,
	attempt: Promise<unknown>,
) {
	let status: "sent" | "failed" = "sent";
	try {
		await attempt;
	} catch {
		status = "failed";
	}
	await nextTransaction(writer, "save", async (tx) => {
		await tx
			.updateTable("portal_mail_delivery")
			.set({
				status,
				sent_at: status === "sent" ? sql`statement_timestamp()` : null,
				error_code: status === "failed" ? "send_failed" : null,
			})
			.where("id", "=", id)
			.where("status", "=", "pending")
			.execute();
	});
	return { id, status };
}
