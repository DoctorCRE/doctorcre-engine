import type { Transaction } from "kysely";
import type { PartySubject } from "../../shared/relationships-core.ts";
import type { RefBody } from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";

/** The part of a Referrals decision that a call needs, with the versions its two saves send back. */
type CallBrief = Pick<
	RefBody,
	"brief" | "outcomes" | "outcome_version" | "off_system_version"
>;

/** The source is known to hold the role it names. */
export async function readCallBrief(
	_db: Transaction<DB>,
	_source: PartySubject,
): Promise<CallBrief | Refusal> {
	return new Refusal(404, "view_unavailable");
}
