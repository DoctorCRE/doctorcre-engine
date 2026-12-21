import type { Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

export async function validateReferrer(
	tx: Transaction<DB>,
	referrer: string | null | undefined,
	howFound: string | null | undefined,
	partyId?: string,
) {
	if (!referrer) return;
	if (
		howFound !== "referral" ||
		referrer.toLowerCase() === partyId?.toLowerCase() ||
		!(await tx
			.selectFrom("party")
			.select("id")
			.where("id", "=", referrer)
			.forKeyShare()
			.executeTakeFirst())
	)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: ["referred_by_party_id"],
			}),
		);
}
