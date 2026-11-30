import { type Selectable, sql, type Transaction } from "kysely";
import { criticalDateLabel } from "../deals/checklist.ts";
import { criticalDatesOf } from "../deals/plan-read.ts";
import { dealInvoicePayments } from "../invoices.ts";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import {
	type EvidenceRef,
	type ProposalAction,
	parseProposal,
} from "./actions.ts";
import { type Audience, digest } from "./grants.ts";
import { claudeDeal, claudeDealSteps, dealLink } from "./reads.ts";

type Input = Exclude<ReturnType<typeof parseProposal>, { code: string }>;
type StepProof = { next_step_id: string; version: number };
type Evidence = EvidenceRef & { label: string; href: string };
type ProposalRow = Pick<
	Selectable<DB["claude_proposal"]>,
	"id" | "status" | "expires_at" | "request_hash"
>;
type EvidenceReview =
	| { code: "not_found" | "stale" }
	| { resolved: Evidence[]; stepEvidence: Evidence[] };
const error = (code: string) => ({ status: "error", code });
const label = (text: string, fallback: string) =>
	Array.from(text.trim()).slice(0, 240).join("") || fallback;

function stepProofs(action: ProposalAction) {
	switch (action.kind) {
		case "set_next_step": {
			const proof = (step: typeof action.seen_current_step): StepProof | null =>
				step && { next_step_id: step.next_step_id, version: step.change_id };
			return [
				proof(action.seen_current_step),
				proof(action.seen_call_follow_up),
			];
		}
		case "complete_deal_actions": {
			const proof = (step: typeof action.ordinary_step): StepProof | null =>
				step && { next_step_id: step.next_step_id, version: step.base_version };
			return [
				proof(action.ordinary_step),
				proof(action.post_call_actions[0] ?? null),
			];
		}
	}
	return null;
}

async function reviewEvidence(
	db: Transaction<DB>,
	userId: string,
	origin: string,
	{ action, evidence }: Input,
): Promise<EvidenceReview> {
	const dealId = action.deal_id;
	if (!evidence.some(({ kind, id }) => kind === "deal" && id === dealId))
		return { code: "not_found" };
	const deal = await claudeDeal(db, dealId);
	if (!deal) return { code: "not_found" };
	const href = dealLink(origin, deal.id);
	const available = new Map<string, Evidence>();
	const add = (
		kind: EvidenceRef["kind"],
		id: string,
		label: string,
		link = href,
	) => available.set(`${kind}:${id}`, { kind, id, label, href: link });
	add("deal", deal.id, label(deal.name, "Deal"));

	const refs = (kind: EvidenceRef["kind"]) =>
		evidence.filter((ref) => ref.kind === kind).map(({ id }) => id);
	const proofs = stepProofs(action);
	const stepIds = [
		...refs("step"),
		...(proofs ?? []).flatMap((proof) => (proof ? [proof.next_step_id] : [])),
	];
	if (proofs || stepIds.length) {
		const steps = await claudeDealSteps(db, dealId, userId)
			.where((eb) => {
				const open = eb("s.status", "=", "open");
				return stepIds.length ? eb.or([open, eb("s.id", "in", stepIds)]) : open;
			})
			.execute();
		const open = steps.filter(({ status }) => status === "open");
		if (proofs) {
			if (
				proofs.some(
					(proof) =>
						proof && !steps.some(({ id }) => id === proof.next_step_id),
				)
			)
				return { code: "not_found" };
			const current = [
				open.find(({ kind }) => kind === "ordinary"),
				open.find(({ kind }) => kind === "call_follow_up"),
			];
			if (
				proofs.some((proof, index) => {
					const step = current[index];
					return proof
						? step?.id !== proof.next_step_id ||
								Number(step.change_id ?? 0) !== proof.version
						: step !== undefined;
				})
			)
				return { code: "stale" };
		}
		for (const step of open)
			add("step", step.id, label(step.description, "Next step"));
	}

	const dateIds = refs("critical_date");
	if (dateIds.length) {
		const dates = await criticalDatesOf(db, sql.val(dealId))
			.where("cd.id", "in", dateIds)
			.execute();
		for (const date of dates)
			add(
				"critical_date",
				date.id,
				`${label(criticalDateLabel(date.kind), "Critical date")} · ${date.due_on}`,
			);
	}

	const paymentIds = refs("payment");
	if (action.kind === "mark_paid") paymentIds.push(action.commission_id);
	if (paymentIds.length) {
		const payments = await dealInvoicePayments(db, dealId)
			.where("p.id", "in", paymentIds)
			.execute();
		if (action.kind === "mark_paid") {
			const chosen = payments.find(
				({ commission_id }) => commission_id === action.commission_id,
			);
			if (!chosen) return { code: "not_found" };
			if (
				chosen.status !== "invoiced" ||
				chosen.base_version !== action.base_version
			)
				return { code: "stale" };
		}
		for (const payment of payments)
			if (payment.commission_id && payment.status === "invoiced")
				add(
					"payment",
					payment.commission_id,
					`Invoice · ${payment.commission_invoiced_on}`,
					`${origin}/invoices`,
				);
	}

	const resolved = [];
	for (const { kind, id } of evidence) {
		const ref = available.get(`${kind}:${id}`);
		if (!ref) return { code: "not_found" };
		resolved.push(ref);
	}
	const stepEvidence = (proofs ?? [])
		.map((proof) => proof && available.get(`step:${proof.next_step_id}`))
		.filter((item) => item != null);
	return { resolved, stepEvidence };
}

function projection(row: ProposalRow, origin: string) {
	const proposal_id = row.id;
	if (row.status !== "pending") return { status: row.status, proposal_id };
	const deadline = new Date(row.expires_at);
	if (deadline <= new Date()) return { status: "expired", proposal_id };
	return {
		status: "pending",
		proposal_id,
		review_url: `${origin}/claude/review/${row.id}`,
		expires_at: deadline.toISOString(),
	};
}

export function proposeSave(
	target: Audience,
	token: string,
	{
		reader,
		writer,
	}: { reader: string | undefined; writer: string | undefined },
	args: unknown,
) {
	if (!writer) return Promise.resolve({ result: error("unavailable") });
	return nextTransaction(writer, "save", async (tx) => {
		const {
			rows: [grant],
		} = await sql<{
			owner_user_id: string;
			grant_id: string;
			slug: string;
			has_scope: boolean;
		}>`select * from lock_claude_proposal_grant(${digest(token)}, ${target.issuer}, ${target.resource})`.execute(
			tx,
		);
		if (!grant) return { challenge: 401 as const };
		if (!grant.has_scope) return { challenge: 403 as const };
		const input = parseProposal(args);
		if ("code" in input) return { result: error(input.code) };
		const { request_id, action, evidence } = input;
		const hash = sortedHash({ action, evidence });

		await setNextReadViewer(tx, grant.owner_user_id);
		await sql`select set_config('engine.claude_grant_id', ${grant.grant_id}, true)`.execute(
			tx,
		);
		const {
			rows: [prior],
		} = await sql<ProposalRow>`
			select id, status, expires_at, request_hash from claude_proposal
			where grant_id = ${grant.grant_id} and request_id = ${request_id}`.execute(
			tx,
		);
		if (prior)
			return {
				result:
					prior.request_hash === hash
						? projection(prior, target.issuer)
						: error("key_reuse"),
			};
		if (!reader) return { result: error("unavailable") };
		const proof = await nextPartnerRead<EvidenceReview>(
			reader,
			grant.slug,
			async (db, userId) =>
				userId === grant.owner_user_id
					? reviewEvidence(db, userId, target.issuer, input)
					: { code: "not_found" },
		);
		if ("code" in proof) return { result: error(proof.code) };

		const {
			rows: [saved],
		} = await sql<ProposalRow>`
			insert into claude_proposal
			 (owner_user_id, grant_id, issuer, resource, request_id, request_hash,
			  deal_id, action, evidence, step_evidence)
			 values (${grant.owner_user_id}, ${grant.grant_id}, ${target.issuer}, ${target.resource},
				${request_id}, ${hash}, ${action.deal_id}, ${JSON.stringify(action)}::jsonb,
				${JSON.stringify(proof.resolved)}::jsonb, ${JSON.stringify(proof.stepEvidence)}::jsonb)
			 returning id, status, expires_at, request_hash`.execute(tx);
		if (!saved) throw new Error("Proposal was not stored");
		return { result: projection(saved, target.issuer) };
	});
}
