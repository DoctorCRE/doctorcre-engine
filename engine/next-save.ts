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
	project?: NextChange,
): Promise<JsonObject> {
	return nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, save.stamp);
		return saveNextChange(tx, save, change, project);
	});
}

export async function saveNextChange(
	tx: Transaction<DB>,
	save: NextSave,
	change: NextChange,
	project?: NextChange,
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
		const replay = { replayed: true, ...prior.answer };
		return project ? project(tx, replay) : replay;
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
	return project ? project(tx, answer) : answer;
}

export async function stampNextSave(tx: Transaction<DB>, stamp: Stamp) {
	const slug = "user" in stamp ? stamp.user : stamp.for_user;
	const job = "job" in stamp ? stamp.job : undefined;
	const {
		rows: [resolved],
	} = await sql<{ user_id: string | null; job_slug: string | null }>`
		with u as (
			select id from app_user where ${slug !== undefined ? sql`slug = ${slug}` : sql`false`}
		), j as (
			select slug from job where ${job !== undefined ? sql`slug = ${job}` : sql`false`}
		)
		select (select id from u) as user_id,
			(select slug from j) as job_slug,
			case when (select id from u) is not null
				then set_config('engine.user_id', (select id::text from u), true) end,
			case when (select slug from j) is not null
				then set_config('engine.job', (select slug from j), true) end
	`.execute(tx);
	if (slug !== undefined && !resolved?.user_id)
		throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
	if (job !== undefined && !resolved?.job_slug)
		throw new SaveRefusal(new Refusal(403, "unknown_job"));
	return resolved?.user_id ?? null;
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
