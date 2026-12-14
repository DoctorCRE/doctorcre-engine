import { type Expression, sql, type Transaction } from "kysely";
import type { DB } from "./next-database.d.ts";

export function otherPartnerEmail(sender: Expression<string>) {
	return sql<string | null>`(
		select min(e.address::text)
		from app_user u join party_email e on e.party_id = u.id
		where u.is_account_partner and u.id <> ${sender} and e.is_primary and e.label = 'work'
		having count(*) = 1
	)`;
}

export async function readOtherPartnerEmail(
	tx: Transaction<DB>,
	sender: string,
) {
	const { cc } = await tx
		.selectNoFrom(otherPartnerEmail(sql.val(sender)).as("cc"))
		.executeTakeFirstOrThrow();
	return cc;
}
