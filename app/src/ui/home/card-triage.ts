import type { HomeCardDropRequest } from "../../../../shared/home-triage.ts";
import { dropCategoryForKey } from "./drop-reasons.ts";
import { draftReference, proposalReferences } from "./engine-review.ts";
import type { InboxItem, ReviewRequest } from "./inbox.tsx";

export function cardObjectives(item: InboxItem) {
  const draft = draftReference(item);
  const reply =
    draft?.status === "pending" && !draft.delivery
      ? [
          {
            kind: "draft" as const,
            id: draft.id,
            version: Number(draft.version),
            label: item.title,
            category: "reply_draft" as const,
          },
        ]
      : [];
  return [
    ...reply,
    ...proposalReferences(item).map(({ id, raw, member, emailId }) => {
      const category = dropCategoryForKey(typeof raw.kind === "string" ? raw.kind : null);
      return {
        kind: category === "filing" || member ? ("filing" as const) : ("suggestion" as const),
        id,
        category,
        label: member?.subject ?? (typeof raw.what === "string" && raw.what.trim() ? raw.what : null),
        emailId,
        vendorOnly:
          Array.isArray(raw.filing_choices) &&
          raw.filing_choices.length === 1 &&
          raw.filing_choices[0]?.kind === "vendor",
        activityId: typeof raw.activity_id === "string" ? raw.activity_id : null,
        revision: typeof raw.routing_revision === "string" ? raw.routing_revision : null,
      };
    }),
  ];
}

export type CardObjective = ReturnType<typeof cardObjectives>[number];

export function selectObjective(objectives: readonly CardObjective[], ...ids: (string | null | undefined)[]) {
  for (const id of ids) {
    const member = id && objectives.find((objective) => objective.id === id);
    if (member) return member;
  }
  return objectives[0];
}

export function decisionCount(objectives: readonly CardObjective[]) {
  const counts = { draft: 0, suggestion: 0, filing: 0 };
  for (const { kind } of objectives) counts[kind]++;
  return (
    [
      ["draft", "draft"],
      ["suggestion", "suggestion"],
      ["filing", "filing decision"],
    ] as const
  )
    .flatMap(([kind, label]) => {
      const count = counts[kind];
      return count ? [`${count} ${label}${count === 1 ? "" : "s"}`] : [];
    })
    .join(" + ");
}

export function cardDropTarget(item: InboxItem): Omit<HomeCardDropRequest, "idempotency_key" | "reason"> | null {
  if (
    !item.engine_marks ||
    !item.card_id ||
    item.section !== "inbox" ||
    item.disposition !== "inbox" ||
    !["needs_attention", "failed"].includes(item.source_state) ||
    item.waiting_reason ||
    item.action_id ||
    item.partnerAsk ||
    !/^(reply_draft|suggestion):/.test(item.item_id)
  )
    return null;
  const objectives = cardObjectives(item);
  const draft = objectives.find((objective) => objective.kind === "draft");
  const proposals: HomeCardDropRequest["proposals"] = [];
  for (const objective of objectives) {
    if (objective.kind === "draft") continue;
    if (!objective.revision || !item.home_proposal_drop) return null;
    proposals.push({ id: objective.id, activity_id: objective.activityId, routing_revision: objective.revision });
  }
  if ((!draft && !proposals.length) || (draft && (!Number.isSafeInteger(draft.version) || draft.version <= 0)))
    return null;
  return {
    card_id: item.card_id,
    item_id: item.item_id,
    base_version: item.base_version,
    draft: draft ? { id: draft.id, version: draft.version } : null,
    proposals,
  };
}

export function resolvedReview(item: InboxItem, request: ReviewRequest) {
  if (request.verb === "submit-email-draft" || request.verb === "dismiss-email-proposal") {
    const draftId = draftReference(item)?.id;
    if (!draftId) return null;
    return {
      draftId,
      proposals: new Set<string>(),
      sending: request.verb === "submit-email-draft",
      scheduled: request.verb === "submit-email-draft" && typeof request.args.scheduled_for === "string",
    };
  }
  if (!item.action_id && request.verb === "decide-engine-home-proposal" && typeof request.args.id === "string")
    return { draftId: null, proposals: new Set([request.args.id]), sending: false, scheduled: false };
  return null;
}

export function removeCardDecisions(
  item: InboxItem,
  draftId: string | null,
  proposalIds: ReadonlySet<string>,
): InboxItem | null {
  const draft = draftReference(item);
  const removeDraft = draft && draft.id === draftId;
  const suggestions = "suggestions" in item && Array.isArray(item.suggestions) ? item.suggestions : null;
  const filings = "filing_members" in item && Array.isArray(item.filing_members) ? item.filing_members : null;
  const remaining = proposalReferences(item).filter(({ id }) => !proposalIds.has(id));
  const retainsDraft = draft && !removeDraft;
  if (!retainsDraft && !remaining.length) return null;
  const first = remaining.find(({ member }) => member) ?? remaining[0];
  const reanchor = first && (removeDraft || proposalIds.has(item.source_id));
  return {
    ...item,
    ...(suggestions && { suggestions: suggestions.filter((row) => !proposalIds.has(row?.id)) }),
    ...(filings && { filing_members: filings.filter((row) => !proposalIds.has(row?.proposal_id)) }),
    merged_source_ids: item.merged_source_ids.filter((id) => id !== draftId && !proposalIds.has(id)),
    ...(reanchor && {
      item_id: `suggestion:${first.id}`,
      source_id: first.id,
      proposal_id: first.id,
      title: first.member?.subject ?? item.title,
    }),
    ...(removeDraft && {
      reply_draft_id: null,
      fallback_reply_draft: null,
      review_reference: null,
      kind_label: "Suggestion",
    }),
  };
}

export function retireCardDrop(
  item: InboxItem,
  scope: NonNullable<ReturnType<typeof cardDropTarget>>,
): InboxItem | null {
  if (item.card_id !== scope.card_id || item.base_version !== scope.base_version) return item;
  const before = new Map(scope.proposals.map((member) => [member.id, member]));
  const proposals = new Set(
    proposalReferences(item).flatMap(({ id, raw }) => {
      const member = before.get(id);
      return member?.routing_revision === raw.routing_revision && member?.activity_id === (raw.activity_id ?? null)
        ? [id]
        : [];
    }),
  );
  const draft = draftReference(item);
  const draftId =
    draft?.status === "pending" && draft.id === scope.draft?.id && Number(draft.version) === scope.draft.version
      ? draft.id
      : null;
  return draftId || proposals.size ? removeCardDecisions(item, draftId, proposals) : item;
}
