import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal } from "./answer.ts";
import { type DocFileCommand, docFileBinding } from "./doc-file-binding.ts";
import {
	decideLocalFiling,
	prepareLocalFilingApproval,
} from "./doc-local-filing.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import { DocNotices, recordDocTurnChange } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";

type ApprovalScope = {
	id: string;
	capability: "file_write" | "command_execution" | "external_change";
	target: string;
	limits: string;
};

const fileWriteScope =
	"Later writes may replace the contents of this exact file.";

export const docApprovalInstalled = async (tx: Transaction<DB>) =>
	(
		await sql<{ installed: boolean }>`
		select to_regclass('next.doc_approval_request') is not null as installed
	`.execute(tx)
	).rows[0]?.installed;

const liveClaim = sql<boolean>`t.state = 'working' and t.claim_id = a.claim_id
	and t.claim_until > clock_timestamp() + interval '15 seconds'
	and t.claim_state @> '{"prompt_released":true}'::jsonb
	and not (t.claim_state @> '{"cancel_requested":true}'::jsonb)`;

export async function pendingDocApprovals(
	tx: Transaction<DB>,
	conversation: string,
) {
	if (!(await docApprovalInstalled(tx)))
		return new Map<string, ApprovalScope>();
	const { rows } = await sql<
		ApprovalScope & {
			turn_id: string;
			file_binding: unknown;
			operation_id: string | null;
			file: unknown;
			local_target: unknown;
			inline_bytes: { text?: string } | null;
		}
	>`
		select a.id, a.capability, a.target, a.limits, a.turn_id, a.file_binding, o.id as operation_id, o.file, o.target as local_target, o.inline_bytes
		from doc_approval_request a join doc_turn t on t.id = a.turn_id
		left join doc_local_filing o on o.approval_id = a.id
		where t.conversation_id = ${conversation} and a.decision is null and ${liveClaim}
		and (o.id is null or o.expires_at > clock_timestamp())
	`.execute(tx);
	return new Map(
		rows.map(
			({
				turn_id,
				file_binding,
				operation_id,
				file,
				local_target,
				inline_bytes,
				...approval
			}) => {
				if (operation_id)
					return [
						turn_id,
						{
							...approval,
							operation_id,
							file,
							local_target,
							...(inline_bytes?.text !== undefined && {
								exact_text: inline_bytes.text,
							}),
							download_href: `/api/engine/doc/local-filing/${operation_id}/download`,
						},
					];
				const binding = docFileBinding.safeParse(file_binding).data;
				if (!binding) return [turn_id, approval];
				const { file: _file, ...file_write } = binding;
				return [turn_id, { ...approval, file_write }];
			},
		),
	);
}

export async function docFileApproval(
	tx: Transaction<DB>,
	owner: string,
	action: DocFileCommand,
) {
	if (!(await docApprovalInstalled(tx))) return;
	const { kind, claim_id, target, binding } = action;
	const liveTurn = sql`
		select id, owner_user_id, claim_id, claim_until, claim_state, state from doc_turn
		where owner_user_id = ${owner} and claim_id = ${claim_id}
		for update
	`;
	if (kind === "request") {
		const {
			rows: [pending],
		} = await sql<{ id: string; turn_id: string }>`
			with locked as (${liveTurn})
			insert into doc_approval_request as a (owner_user_id, turn_id, claim_id, capability, target, limits, file_binding)
			select t.owner_user_id, t.id, t.claim_id, 'file_write', ${target}, ${fileWriteScope}, ${JSON.stringify(binding)}::jsonb
			from locked t where t.state = 'working' and t.claim_until > clock_timestamp() + interval '15 seconds'
				and t.claim_state @> '{"prompt_released":true}'::jsonb
				and not (t.claim_state @> '{"cancel_requested":true}'::jsonb)
			on conflict (turn_id, claim_id) where decision is null do nothing
			returning a.id, a.turn_id
		`.execute(tx);
		if (!pending) return;
		recordDocTurnChange(tx, pending.turn_id);
		return { id: pending.id };
	}
	const {
		rows: [authorized],
	} = await sql<{ id: string }>`
		with locked as (${liveTurn})
		select a.id from locked t join doc_approval_request a on a.turn_id = t.id
			join doc_grant g on g.id = a.id and g.owner_user_id = t.owner_user_id
		where a.id = ${action.id} and a.capability = 'file_write' and a.target = ${target}
			and a.file_binding = ${JSON.stringify(binding)}::jsonb and g.revoked_at is null and ${liveClaim}
	`.execute(tx);
	return authorized;
}

export async function readDocGrants(tx: Transaction<DB>) {
	if (!(await docApprovalInstalled(tx))) return [];
	const { rows } = await sql<ApprovalScope>`
		select a.id, a.capability, a.target, a.limits
		from doc_grant g join doc_approval_request a using (id)
		where g.revoked_at is null order by a.capability, a.target, a.id
	`.execute(tx);
	return rows;
}

const decisionRequest = z.strictObject({
	idempotency_key: z.uuid(),
	decision: z.enum(["approve", "deny"]),
});
const revokeRequest = z.strictObject({ idempotency_key: z.uuid() });

function reject(status: 404 | 409 | 503, error: Refusal["error"]): never {
	throw new SaveRefusal(new Refusal(status, error));
}

export async function decideDocApproval(
	c: Context<
		NextSaveEnv & {
			Bindings: DocSkillBindings & { LIVE_CHANNEL?: LiveChannelBinding };
		},
		"/approvals/:id/decision"
	>,
) {
	const id = c.req.param("id");
	const writer = c.env.DATABASE_WRITER;
	const request = decisionRequest.safeParse(
		await c.req.json().catch(() => undefined),
	).data;
	const prepared =
		writer && request?.decision === "approve" && z.uuid().safeParse(id).success
			? await prepareLocalFilingApproval(
					(run) =>
						nextTransaction(writer.connectionString, "save", async (tx) => {
							await stampNextSave(tx, c.get("stamp"));
							if (!(await docApprovalInstalled(tx))) return;
							const prior = await tx
								.selectFrom("save_receipt")
								.select("idempotency_key")
								.where("idempotency_key", "=", request.idempotency_key)
								.executeTakeFirst();
							if (!prior) return run(tx);
						}),
					c.env,
					id,
				)
			: undefined;
	const live = new DocNotices(c.env.LIVE_CHANNEL);
	const response = await answerNextSave(
		c,
		"doc-approval-decision",
		(body) => {
			const request = decisionRequest.safeParse(body).data;
			if (!z.uuid().safeParse(id).success) return new Refusal(404, "not_found");
			return request
				? { ...request, id }
				: new Refusal(422, "invalid_field_value");
		},
		live.watch(async (tx, { id, decision }) => {
			if (!(await docApprovalInstalled(tx)))
				reject(503, "doc_approval_unavailable");
			const filing = await decideLocalFiling(tx, id, decision, prepared);
			if (filing) return { result: filing };
			const {
				rows: [request],
			} = await sql<{
				decision: string | null;
				capability: string;
				file_binding: unknown;
			}>`
			select a.decision, a.capability, a.file_binding from doc_approval_request a
			join doc_turn t on t.id = a.turn_id
			where a.id = ${id}
			for update of t, a
		`.execute(tx);
			if (!request) reject(404, "not_found");
			if (request.decision) reject(409, "doc_approval_decided");
			if (
				decision === "approve" &&
				request.capability === "file_write" &&
				!docFileBinding.safeParse(request.file_binding).success
			)
				reject(409, "doc_approval_unavailable");

			const {
				rows: [saved],
			} = await sql<{ turn_id: string }>`
				update doc_approval_request a set decision = ${decision}
				from doc_turn t where a.id = ${id} and t.id = a.turn_id and ${liveClaim}
				returning a.turn_id
			`.execute(tx);
			if (!saved) reject(409, "doc_approval_expired");
			if (decision === "approve")
				await sql`insert into doc_grant (id, owner_user_id) values (${id}, ${ACTING_USER})`.execute(
					tx,
				);
			recordDocTurnChange(tx, saved.turn_id);
			return { result: { id, decision } };
		}),
	);
	if (response.ok) await live.publish();
	return response;
}

export function revokeDocGrant(c: Context<NextSaveEnv, "/grants/:id/revoke">) {
	const id = c.req.param("id");
	return answerNextSave(
		c,
		"doc-grant-revoke",
		(body) => {
			const request = revokeRequest.safeParse(body).data;
			if (!z.uuid().safeParse(id).success) return new Refusal(404, "not_found");
			return request
				? { ...request, id }
				: new Refusal(422, "invalid_field_value");
		},
		async (tx, { id }) => {
			if (!(await docApprovalInstalled(tx)))
				reject(503, "doc_approval_unavailable");
			const { rows } = await sql`
			update doc_grant set revoked_at = coalesce(revoked_at, clock_timestamp())
			where id = ${id} returning id
		`.execute(tx);
			if (!rows.length) reject(404, "not_found");
			return { result: { id } };
		},
	);
}
