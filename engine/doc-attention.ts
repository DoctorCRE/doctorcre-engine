import { sql, type Transaction } from "kysely";
import type { AttentionTier } from "./attention-sweeps.ts";
import { readFlaggedBoardDeals } from "./deals/next-board.ts";
import { readHomeAttentionInbox } from "./home-inbox.ts";
import { authorizedProposalRoutes } from "./home-inbox-review.ts";
import { dealStepUrl } from "./home-steps.ts";
import type { DB } from "./next-database.d.ts";

export type AttentionSource = {
	ref: { kind: "attention_item"; id: string };
	label: string;
	href: string;
};

type Item = {
	record: AttentionSource;
	kind: "deal" | "follow_up" | "email";
	tier: AttentionTier | null;
	ball_user_id: string | null;
	ball_display_name: string | null;
	due_on: string | null;
	days_late: number | null;
};

const summaryLimit = 20;

function attentionSource(
	id: string,
	label: string,
	href: string,
): AttentionSource {
	return { ref: { kind: "attention_item", id }, label, href };
}

export async function readDocAttention(
	db: Transaction<DB>,
	partnerId: string,
	partner: string,
	at: string,
	cleared?: ReadonlySet<string>,
) {
	const { cards, attention } = await readHomeAttentionInbox(
		db,
		partnerId,
		at,
		cleared,
	);
	const deals = await readFlaggedBoardDeals(
		db,
		{ workspace: "all", account: null },
		partner,
	);
	const byItem = new Map(attention.map((item) => [item.item_id, item]));
	for (const item of attention)
		if (item.proposal_id) byItem.set(`suggestion:${item.proposal_id}`, item);

	const releasedProposalIds = attention
		.map((item) => item.proposal_id)
		.filter((id) => id !== null);
	const workflows = await db
		.selectFrom("proposal as p")
		.innerJoin(
			authorizedProposalRoutes.as("route"),
			"route.proposal_id",
			"p.id",
		)
		.innerJoin("deal as d", "d.id", "p.deal_id")
		.select([
			"p.id",
			"p.what",
			"p.due_on",
			"d.name as record_name",
			"route.ball_user_id",
			"route.ball_display_name",
		])
		.where("p.kind", "=", "workflow_step")
		.where(sql<boolean>`p.id = any(${releasedProposalIds}::uuid[])`)
		.execute();

	const items = cards.flatMap((card) => {
		if (card.section !== "inbox") return [];
		const completion =
			"completion_review" in card ? card.completion_review : null;
		const released = byItem.get(
			completion ? `suggestion:${completion.proposal_id}` : card.item_id,
		);
		if (
			(!released && !card.action_id) ||
			(released?.source_kind === "home_update" && !released.unseen)
		)
			return [];
		const email =
			"source_activity" in card && card.source_activity?.kind === "email"
				? card.source_activity.id
				: null;
		const review = "proposal_id" in card || "reply_draft_id" in card;
		// Proposal asks use the exact review card to enforce the mailbox check.
		if (review && "partner_ask" in card) return [];
		const cardLink = review || released?.source_kind === "partner_ask";
		const href = cardLink
			? `/inbox/card/${encodeURIComponent(card.item_id)}`
			: card.action_id && card.deal_id
				? dealStepUrl(card.deal_id, card.action_id)
				: card.open_url;
		if (!href) return [];
		const tier = card.merged_source_ids.some(
			(id) => byItem.get(`suggestion:${id}`)?.tier === 1,
		)
			? 1
			: (released?.tier ?? null);
		return [
			{
				record: attentionSource(card.source_id, card.title, href),
				kind:
					review && email
						? "email"
						: released?.source_kind === "home_update"
							? "deal"
							: "follow_up",
				tier,
				ball_user_id: "ball_user_id" in card ? card.ball_user_id : partnerId,
				ball_display_name:
					"ball_display_name" in card ? card.ball_display_name : null,
				due_on: card.due_on,
				days_late: card.days_late,
				...(card.context_label && { record_name: card.context_label }),
				...(review && email && { activity_id: email }),
			} satisfies Item,
		];
	});
	const prioritized = [
		...items,
		...workflows.map(({ id, what, ...facts }) => {
			const itemId = `suggestion:${id}`;
			return {
				record: attentionSource(
					id,
					what ?? "Review suggestion",
					`/inbox/card/${encodeURIComponent(itemId)}?exact=1`,
				),
				kind: "follow_up",
				tier: byItem.get(itemId)?.tier ?? null,
				days_late: null,
				...facts,
			} satisfies Item;
		}),
		...deals.map(
			({ id, name, attention }) =>
				({
					record: attentionSource(id, name, `/deals?deal=${id}`),
					kind: "deal",
					tier: null,
					ball_user_id: null,
					ball_display_name: null,
					due_on: null,
					days_late: null,
					attention,
				}) satisfies Item & { attention: typeof attention },
		),
	].sort(
		(a, b) =>
			Number(b.tier === 1) - Number(a.tier === 1) ||
			(b.days_late ?? 0) - (a.days_late ?? 0) ||
			(a.tier ?? 3) - (b.tier ?? 3) ||
			(a.due_on ?? "9999").localeCompare(b.due_on ?? "9999") ||
			a.record.ref.id.localeCompare(b.record.ref.id),
	);
	return {
		items: prioritized.slice(0, summaryLimit),
		total: prioritized.length,
	};
}
