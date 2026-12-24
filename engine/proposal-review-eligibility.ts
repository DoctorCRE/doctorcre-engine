import { type Expression, sql } from "kysely";
import { pendingFilingReviewEligible } from "./activity/filing-evidence.ts";
import { proposalSuperseded } from "./superseded-prompts.ts";

export const emailLeadSender = (sourceRow: Expression<unknown>) =>
	sql<string | null>`lower(btrim(${sourceRow}->>'address'))`;

export function pendingProposalReviewEligible(alias: string) {
	return sql<boolean>`case when ${sql.ref(`${alias}.kind`)} = 'email_lead' then not exists (
		select from candidate c
		join party_email pe on pe.address = ${emailLeadSender(sql.ref("c.source_row"))}
		where c.id = ${sql.ref(`${alias}.candidate_id`)}
		having count(distinct pe.party_id) = 1
	) else ${pendingFilingReviewEligible(alias)} and not ${proposalSuperseded(alias)} end`;
}

export function askedProposalCurrent(proposalId: Expression<string | null>) {
	return sql<boolean>`not exists (
		select from proposal asked
		where asked.id = ${proposalId} and asked.status = 'pending' and not ${pendingProposalReviewEligible("asked")}
	)`;
}
