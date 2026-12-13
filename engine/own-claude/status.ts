import { type Selectable, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { UUID } from "../uuid.ts";
import { type Audience, digest } from "./grants.ts";
import {
	receiptAnswer,
	savedProjection,
	storedReview,
	visibleRecords,
} from "./review.ts";

const input = z.strictObject({
	proposal_id: z.string().regex(UUID).toLowerCase(),
});
export const statusTool = {
	name: "save_status",
	description:
		"Check a proposed update's review link or confirmed result in DoctorCRE.",
	inputSchema: {
		...z.toJSONSchema(input, { io: "input" }),
		type: "object" as const,
	},
};

type ProposalGrant = { owner_user_id: string; grant_id: string; slug: string };
type ProposalOutcome =
	| { result: Record<string, unknown> }
	| { challenge: 401 | 403 };

export const proposalError = (code: string) => ({ status: "error", code });

export function withProposalGrant(
	target: Audience,
	token: string,
	writer: string | undefined,
	run: (
		tx: Transaction<DB>,
		grant: ProposalGrant,
	) => Promise<Record<string, unknown>>,
): Promise<ProposalOutcome> {
	if (!writer) return Promise.resolve({ result: proposalError("unavailable") });
	return nextTransaction(writer, "save", async (tx) => {
		const {
			rows: [grant],
		} = await sql<
			ProposalGrant & { has_scope: boolean }
		>`select * from lock_claude_proposal_grant(${digest(token)}, ${target.issuer}, ${target.resource})`.execute(
			tx,
		);
		if (!grant) return { challenge: 401 };
		if (!grant.has_scope) return { challenge: 403 };
		await setNextReadViewer(tx, grant.owner_user_id);
		return { result: await run(tx, grant) };
	});
}

export function grantProposals(
	tx: Transaction<DB>,
	target: Audience,
	grant: ProposalGrant,
) {
	return tx
		.selectFrom("claude_proposal as p")
		.leftJoin("save_receipt as r", (join) =>
			join
				.onRef("r.idempotency_key", "=", "p.save_key")
				.onRef("r.knowledge_user_id", "=", "p.owner_user_id")
				.on("r.knowledge_item_id", "is", null)
				.on("p.status", "=", "saved"),
		)
		.select([
			"p.id",
			"p.status",
			"p.expires_at",
			"p.request_hash",
			"p.action",
			"p.evidence",
			"p.step_evidence",
			"r.answer",
			"r.created_at as confirmed_at",
		])
		.where("p.grant_id", "=", grant.grant_id)
		.where("p.owner_user_id", "=", grant.owner_user_id)
		.where("p.issuer", "=", target.issuer)
		.where("p.resource", "=", target.resource);
}

type ProposalRow = Awaited<
	ReturnType<ReturnType<typeof grantProposals>["executeTakeFirstOrThrow"]>
>;

export function pendingProjection(
	{
		id,
		expires_at,
	}: Pick<Selectable<DB["claude_proposal"]>, "id" | "expires_at">,
	origin: string,
) {
	return {
		status: "pending",
		proposal_id: id,
		review_url: `${origin}/claude/review/${id}`,
		expires_at: new Date(expires_at).toISOString(),
	};
}

export async function projectProposal(
	row: ProposalRow,
	origin: string,
	reader: string | undefined,
	{ owner_user_id, slug }: ProposalGrant,
) {
	const proposal_id = row.id;
	if (row.status !== "pending" && row.status !== "saved")
		return { status: row.status, proposal_id };
	const deadline = new Date(row.expires_at);
	if (row.status === "pending" && deadline <= new Date())
		return { status: "expired", proposal_id };
	if (!reader) return proposalError("unavailable");

	const stored = storedReview.safeParse(row);
	const result = receiptAnswer.safeParse(row.answer).data?.result;
	const visible =
		stored.success &&
		(await nextPartnerRead(reader, slug, (db, userId) =>
			userId === owner_user_id
				? visibleRecords(db, userId, stored.data, result)
				: Promise.resolve(null),
		));
	if (row.status === "saved")
		return savedProjection(
			proposal_id,
			origin,
			row.confirmed_at,
			stored.data?.action,
			result,
			Boolean(visible),
		);
	if (deadline <= new Date()) return { status: "expired", proposal_id };
	if (!visible) return { status: "unavailable", proposal_id };
	return visible.requirements_changed
		? { status: "stale", proposal_id }
		: pendingProjection(row, origin);
}

export function saveStatus(
	target: Audience,
	token: string,
	{
		reader,
		writer,
	}: { reader: string | undefined; writer: string | undefined },
	args: unknown,
) {
	return withProposalGrant(target, token, writer, async (tx, grant) => {
		const parsed = input.safeParse(args);
		if (!parsed.success) return proposalError("invalid_input");
		const row = await grantProposals(tx, target, grant)
			.where("p.id", "=", parsed.data.proposal_id)
			.executeTakeFirst();
		return row
			? projectProposal(row, target.issuer, reader, grant)
			: proposalError("unavailable");
	});
}
