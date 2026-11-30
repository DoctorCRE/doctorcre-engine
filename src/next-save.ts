import { sql, type Transaction } from "kysely";
import { Refusal } from "./answer.ts";
import type { JsonObject } from "./database.d.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { idempotencyKey, SaveRefusal, sortedHash } from "./save.ts";

// A partner by the name they sign in under, or a job and the partner it works for.
export type Stamp =
	| { user: string; job?: never }
	| { job: string; for_user?: string; user?: never };

export type NextSave = {
	stamp: Stamp;
	verb: string;
	args: JsonObject;
	knowledgeItemId?: string;
	partnerReceipt?: true;
};

export type NextChange = (
	tx: Transaction<DB>,
	args: JsonObject,
) => Promise<JsonObject>;

export const ACTING_USER = sql<string>`nullif(current_setting('engine.user_id', true), '')::uuid`;

// One new-section save: stamped with who made it, and landing once however often it is retried.
export function runNextSave(
	connectionString: string,
	save: NextSave,
	change: NextChange,
): Promise<JsonObject> {
	return nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, save.stamp);
		return saveNextChange(tx, save, change);
	});
}

export async function saveNextChange(
	tx: Transaction<DB>,
	save: NextSave,
	change: NextChange,
): Promise<JsonObject> {
	const key = idempotencyKey(save.args);
	const { idempotency_key: _key, ...args } = save.args;
	const request_hash = sortedHash({ verb: save.verb, stamp: save.stamp, args });
	await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
		tx,
	);
	const prior = await tx
		.selectFrom("save_receipt")
		.select(["request_hash", "answer"])
		.where("idempotency_key", "=", key)
		.$narrowType<{ answer: JsonObject }>()
		.executeTakeFirst();
	if (prior) {
		if (prior.request_hash !== request_hash)
			throw new SaveRefusal(new Refusal(409, "key_reuse"));
		return { replayed: true, ...prior.answer };
	}
	const answer = await change(tx, save.args);
	const receipt = tx.insertInto("save_receipt").values({
		idempotency_key: key,
		verb: save.verb,
		request_hash,
		answer,
		...((save.knowledgeItemId || save.partnerReceipt) && {
			knowledge_item_id: save.knowledgeItemId ?? null,
			knowledge_user_id: ACTING_USER,
		}),
	});
	if (save.knowledgeItemId || save.partnerReceipt) {
		const inserted = await receipt
			.onConflict((conflict) => conflict.column("idempotency_key").doNothing())
			.executeTakeFirst();
		if (!inserted.numInsertedOrUpdatedRows)
			throw new SaveRefusal(new Refusal(409, "key_reuse"));
	} else {
		await receipt.execute();
	}
	return answer;
}

export async function stampNextSave(tx: Transaction<DB>, stamp: Stamp) {
	const slug = "user" in stamp ? stamp.user : stamp.for_user;
	if (slug !== undefined) {
		const user = await tx
			.selectFrom("app_user")
			.select("id")
			.where("slug", "=", slug)
			.executeTakeFirst();
		if (!user) throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
		await sql`select set_config('engine.user_id', ${user.id}, true)`.execute(
			tx,
		);
	}
	if ("job" in stamp) {
		const job = await tx
			.selectFrom("job")
			.select("slug")
			.where("slug", "=", stamp.job)
			.executeTakeFirst();
		if (!job) throw new SaveRefusal(new Refusal(403, "unknown_job"));
		await sql`select set_config('engine.job', ${stamp.job}, true)`.execute(tx);
	}
}

export async function userId(
	tx: Transaction<DB>,
	slug: string,
	details: { hint?: string } = {},
) {
	const user = await tx
		.selectFrom("app_user")
		.select("id")
		.where("slug", "=", slug)
		.executeTakeFirst();
	if (!user) throw new SaveRefusal(new Refusal(400, "unknown_owner", details));
	return user.id;
}
