import { sql, type Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import { readAgreement } from "../deals/representation.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

export type DealTodo = {
	deal_id: string;
	todo_key: string;
};

type TodoResult = {
	result_summary?: string | null | undefined;
	result_detail?: string | null | undefined;
};

export async function skipTodo(
	tx: Transaction<DB>,
	{ deal_id, todo_key, reason }: DealTodo & { reason: string },
) {
	await sql`select write_deal_todo_skip(${deal_id}::uuid, ${todo_key}, ${reason})`.execute(
		tx,
	);
	return { deal_id, todo_key };
}

export async function completeTodo(
	tx: Transaction<DB>,
	{
		deal_id,
		todo_key,
		workflow_id,
		version,
		result_summary,
		result_detail,
	}: DealTodo & {
		workflow_id: string;
		version: number;
	} & TodoResult,
) {
	const { rows } = await sql<{ completion_id: string }>`
		select id as completion_id from complete_deal_todo(${deal_id}::uuid, ${workflow_id}::uuid, ${version}, ${todo_key})
	`.execute(tx);
	const completion = rows[0];
	if (!completion) throw new Error("Completion was not recorded");
	if (result_summary !== undefined || result_detail !== undefined)
		await writeTodoResult(tx, {
			deal_id,
			todo_key,
			result_summary,
			result_detail,
		});
	return { deal_id, todo_key, ...completion };
}

export async function writeTodoResult(
	tx: Transaction<DB>,
	{ deal_id, todo_key, result_summary, result_detail }: DealTodo & TodoResult,
) {
	if (result_summary === undefined || result_detail === undefined) {
		// Read the other field after taking the same lock as the SQL writer.
		await tx
			.selectFrom("deal")
			.select("id")
			.where("id", "=", deal_id)
			.forNoKeyUpdate()
			.executeTakeFirst();
		const saved = await tx
			.selectFrom("deal_todo_progress")
			.select(["result_summary", "result_detail"])
			.where("deal_id", "=", deal_id)
			.where("todo_key", "=", todo_key)
			.executeTakeFirst();
		if (result_summary === undefined)
			result_summary = saved?.result_summary ?? null;
		if (result_detail === undefined)
			result_detail = saved?.result_detail ?? null;
	}
	await sql`
		select write_deal_todo_result(${deal_id}::uuid, ${todo_key}, ${result_summary}, ${result_detail})
	`.execute(tx);
	return { deal_id, todo_key };
}

type AutomaticTodoResult = DealTodo & {
	activity_id: string;
	workflow_id: string;
	version: number;
	evidence: string;
	result_summary: string;
	result_detail: string;
	completed?: boolean;
	completed_on?: string;
};

const flat = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

async function verifyTodoSource(
	tx: Transaction<DB>,
	request: AutomaticTodoResult,
) {
	const { deal_id, todo_key, activity_id, evidence, workflow_id, version } =
		request;
	// The exact words stay private to the mailbox, never in the shared result.
	if (
		[request.result_summary, request.result_detail].some((text) =>
			flat(text).includes(flat(evidence)),
		)
	)
		throw new SaveRefusal(
			new Refusal(422, "invalid_field_value", {
				fields: ["result_summary", "result_detail"],
			}),
		);
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
	const {
		rows: [source],
	} = await sql<{ day: string }>`
		select (a.happened_at at time zone 'America/Chicago')::date::text as day
		from email e join activity a on a.id = e.activity_id join activity_about aa on aa.activity_id=e.activity_id
		where e.activity_id = ${activity_id} and aa.deal_id = ${deal_id}
			and (strpos(e.subject, ${evidence}) > 0 or strpos(e.body, ${evidence}) > 0) limit 1
	`.execute(tx);
	if (!source || (request.completed_on && source.day !== request.completed_on))
		throw new SaveRefusal(
			new Refusal(422, "invalid_field_value", {
				fields: ["activity_id", "evidence", "completed_on"],
			}),
		);
	const {
		rows: [step],
	} = await sql<{ workflow_id: string; version: number }>`
		select workflow_id, version from router_deal_workflow_todos(${deal_id}) where todo_key=${todo_key} limit 1
	`.execute(tx);
	if (!step)
		throw new SaveRefusal(
			new Refusal(422, "invalid_field_value", { fields: ["todo_key"] }),
		);
	if (
		step.workflow_id !== workflow_id.toLowerCase() ||
		step.version !== version
	)
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return source.day;
}

export async function writeAutoTodoResult(
	tx: Transaction<DB>,
	request: AutomaticTodoResult,
) {
	const {
		deal_id,
		todo_key,
		activity_id,
		evidence,
		workflow_id,
		version,
		result_summary,
		result_detail,
		completed,
	} = request;
	const day = await verifyTodoSource(tx, request);
	const {
		rows: [existing],
	} = await sql<{ completed: boolean }>`
		select completed from deal_todo_mail_proof where deal_id=${deal_id} and todo_key=${todo_key}
		and activity_id=${activity_id}
	`.execute(tx);
	if (existing)
		return {
			deal_id,
			todo_key,
			status: "already_recorded",
			completed: existing.completed,
		};
	// Mail can show that an agreement was sent; only a signed file settles representation.
	const signed =
		todo_key !== "representation" ||
		(await readAgreement(tx, deal_id)).status === "executed";
	const completedAt =
		completed && signed
			? sql`${day}::timestamp at time zone 'America/Chicago'`
			: sql`null::timestamptz`;
	const {
		rows: [saved],
	} = await sql<
		DealTodo & {
			status:
				| "saved"
				| "skipped_preserved"
				| "partner_preserved"
				| "completion_preserved";
			completed: boolean;
		}
	>`
		select deal_id, todo_key, status, completed from next.write_auto_deal_todo_result(
			${deal_id}::uuid, ${todo_key}, ${result_summary}, ${result_detail}, ${completedAt}
		)
		limit 1
	`
		.execute(tx)
		.catch((error: unknown) => {
			if (sqlState(error) === "P0002")
				throw new SaveRefusal(new Refusal(404, "not_found"));
			if (sqlState(error) === "42501")
				throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
			throw error;
		});
	if (!saved) throw new Error("Automatic to-do result returned no outcome");
	if (saved.status !== "saved")
		return { deal_id, todo_key, status: saved.status };
	await sql`insert into deal_todo_mail_proof
		(deal_id,todo_key,workflow_id,version,activity_id,evidence,completed)
		values (${deal_id},${todo_key},${workflow_id},${version},${activity_id},${evidence},${saved.completed})`.execute(
		tx,
	);
	return saved;
}

export async function reopenTodo(
	tx: Transaction<DB>,
	{ deal_id, todo_key }: DealTodo,
) {
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
	await sql`select reopen_deal_todo(${deal_id}::uuid, ${todo_key})`.execute(tx);
	return { deal_id, todo_key };
}

type OverrideTarget =
	| { deal_id: string; client_party_id?: never }
	| { client_party_id: string; deal_id?: never };

export async function writeOverride(
	tx: Transaction<DB>,
	{
		target,
		todo_key,
		item_id,
		version,
		amount,
		upper_amount,
		reason,
	}: {
		target: OverrideTarget;
		todo_key: string;
		item_id: string;
		version: number;
		amount: number;
		upper_amount?: number | null;
		reason: string;
	},
) {
	const { rows } = await sql<{ override_id: string }>`
		insert into playbook_override (deal_id, client_party_id, todo_key, item_id, version, amount, upper_amount, reason)
		values (${target.deal_id ?? null}::uuid, ${target.client_party_id ?? null}::uuid,
			${todo_key}, ${item_id}::uuid, ${version}, ${amount}, ${upper_amount ?? null}, ${reason})
		returning id as override_id
	`.execute(tx);
	const saved = rows[0];
	if (!saved) throw new Error("Override was not recorded");
	return saved;
}
