import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { DealParty, DealPartyRequest } from "../../shared/deals.ts";
import { Refusal } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { fit, isText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { brokerRequests } from "./broker-requests.ts";

function parseParticipant(
	deal_id: string,
	body: JsonObject,
): Refusal | (DealPartyRequest & { deal_id: string }) {
	if (!isUuid(deal_id)) return new Refusal(404, "not_found");
	const args = fit(
		body,
		{ idempotency_key: isUuid, party_id: isUuid, role: isText },
		["idempotency_key", "party_id", "role"],
	);
	return args instanceof Refusal ? args : { ...args, deal_id };
}

export function addDealParty(
	tx: Transaction<DB>,
	party: DealParty,
): Promise<DealParty> {
	return tx
		.insertInto("deal_party")
		.values({ ...party, changed_at: sql<string>`now()` })
		.returning(["deal_id", "party_id", "role"])
		.executeTakeFirstOrThrow();
}

export async function removeDealParty(
	tx: Transaction<DB>,
	party: DealParty,
	changeId?: string,
): Promise<DealParty> {
	const { deal_id, party_id, role } = party;
	let removal = tx
		.deleteFrom("deal_party")
		.where("deal_id", "=", deal_id)
		.where("party_id", "=", party_id)
		.where("role", "=", role);
	if (changeId !== undefined)
		removal = removal.where((eb) =>
			eb(
				eb
					.selectFrom("change")
					.select("id")
					.where("table_name", "=", "deal_party")
					.where("record", "=", party)
					.orderBy("id", "desc")
					.limit(1),
				"=",
				changeId,
			),
		);
	const removed = await removal
		.returning(["deal_id", "party_id", "role"])
		.executeTakeFirst();
	if (removed) return removed;
	throw new SaveRefusal(
		changeId === undefined
			? new Refusal(404, "not_found")
			: new Refusal(409, "version_conflict"),
	);
}

export const dealParticipants = new Hono<NextSaveEnv>()
	.route("/", brokerRequests)
	.post("/deals/:deal/parties", (c) =>
		answerNextSave(
			c,
			"add_deal_party",
			(body) => parseParticipant(c.req.param("deal"), body),
			(tx, { deal_id, party_id, role }) =>
				addDealParty(tx, { deal_id, party_id, role }),
			201,
		),
	)
	.post("/deals/:deal/parties/remove", (c) =>
		answerNextSave(
			c,
			"remove_deal_party",
			(body) => parseParticipant(c.req.param("deal"), body),
			(tx, { deal_id, party_id, role }) =>
				removeDealParty(tx, { deal_id, party_id, role }),
		),
	);
