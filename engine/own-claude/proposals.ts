import { sql, type Transaction } from "kysely";
import { criticalDateLabel } from "../deals/checklist.ts";
import { criticalDatesOf } from "../deals/plan-read.ts";
import { dealInvoicePayments } from "../invoices.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { type EvidenceRef, parseProposal, stepProofs } from "./actions.ts";
import type { Audience } from "./grants.ts";
import { dealSaveGuidance } from "./knowledge.ts";
import { claudeDeal, claudeDealSteps, dealLink } from "./reads.ts";
import {
	grantProposals,
	pendingProjection,
	projectProposal,
	proposalError,
	withProposalGrant,
} from "./status.ts";

type Input = Exclude<ReturnType<typeof parseProposal>, { code: string }>;
type Evidence = EvidenceRef & {
	label: string;
	href: string;
	requirements_hash?: string;
};
type EvidenceReview =
	| { code: "not_found" | "stale" }
	| { resolved: Evidence[]; stepEvidence: Evidence[] };
const label = (text: string, fallback: string) =>
	Array.from(text.trim()).slice(0, 240).join("") || fallback;

async function reviewEvidence(
	db: Transaction<DB>,
	userId: string,
	origin: string,
	{ action, evidence, requirements_hash }: Input,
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
								Number(step.change_id ?? 0) !== proof.change_id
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

	const current = await dealSaveGuidance(db, userId, deal.id);
	if (!current || requirements_hash !== current.requirements_hash)
		return { code: "stale" };
	const resolved = [];
	for (const { kind, id } of evidence) {
		const ref = available.get(`${kind}:${id}`);
		if (!ref) return { code: "not_found" };
		resolved.push(
			kind === "deal" && requirements_hash
				? { ...ref, requirements_hash }
				: ref,
		);
	}
	const stepEvidence = (proofs ?? [])
		.map((proof) => proof && available.get(`step:${proof.next_step_id}`))
		.filter((item) => item != null);
	return { resolved, stepEvidence };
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
	return withProposalGrant(target, token, writer, async (tx, grant) => {
		const input = parseProposal(args);
		if ("code" in input) return proposalError(input.code);
		const { request_id, ...request } = input;
		const { action } = request;
		const hash = sortedHash(request);

		const prior = await grantProposals(tx, target, grant)
			.where("p.request_id", "=", request_id)
			.executeTakeFirst();
		if (prior)
			return prior.request_hash === hash
				? projectProposal(prior, target.issuer, reader, grant)
				: proposalError("key_reuse");
		if (!reader) return proposalError("unavailable");
		const proof = await nextPartnerRead<EvidenceReview>(
			reader,
			grant.slug,
			async (db, userId) =>
				userId === grant.owner_user_id
					? reviewEvidence(db, userId, target.issuer, input)
					: { code: "not_found" },
		);
		if ("code" in proof) return proposalError(proof.code);

		await sql`select set_config('engine.claude_grant_id', ${grant.grant_id}, true)`.execute(
			tx,
		);

		const {
			rows: [saved],
		} = await sql<{ id: string; expires_at: string }>`
			insert into claude_proposal
			 (owner_user_id, grant_id, issuer, resource, request_id, request_hash,
			  deal_id, action, evidence, step_evidence)
			 values (${grant.owner_user_id}, ${grant.grant_id}, ${target.issuer}, ${target.resource},
				${request_id}, ${hash}, ${action.deal_id}, ${JSON.stringify(action)}::jsonb,
				${JSON.stringify(proof.resolved)}::jsonb, ${JSON.stringify(proof.stepEvidence)}::jsonb)
			 returning id, expires_at`.execute(tx);
		if (!saved) throw new Error("Proposal was not stored");
		return pendingProjection(saved, target.issuer);
	});
}
