import type { HomeDocTarget } from "../../../../shared/home-doc-note.ts";
import type { HomeCardDropRequest } from "../../../../shared/home-triage.ts";
import { dropCategoryForKey } from "./drop-reasons.ts";
import type { InboxItem, ReviewItem, ReviewRequest } from "./inbox.tsx";
import { isRecord } from "./record.ts";

const string = (value: unknown) => (typeof value === "string" ? value : null);

export type FilingMember = {
  raw: Record<string, unknown>;
  id: string;
  emailId: string;
  subject: string;
  group: string | null;
};
export type ProposalReference = {
  id: string;
  emailId: string | null;
  raw: Record<string, unknown>;
  member?: FilingMember;
};

export function filingMembers(item: ReviewItem) {
  if (!("filing_members" in item) || !Array.isArray(item.filing_members)) return;
  const members = new Map<string, FilingMember>();
  for (const row of item.filing_members) {
    if (!isRecord(row) || typeof row.proposal_id !== "string" || typeof row.activity_id !== "string")
      throw Error("Could not verify this review. Close and reopen the card.");
    members.set(row.proposal_id, {
      raw: row,
      id: row.proposal_id,
      emailId: row.activity_id,
      subject: string(row.subject)?.trim() || "No subject",
      group: string(row.display_group),
    });
  }
  return members;
}

function isEmailFiling(row: Record<string, unknown>) {
  return row.activity_kind === "email" && (row.kind === "file_to_deal" || row.kind === "possible_new_deal");
}

export function proposalReferences(item: ReviewItem): ProposalReference[] {
  const review = "completion_review" in item ? item.completion_review : null;
  if (isRecord(review) && typeof review.proposal_id === "string")
    return [{ id: review.proposal_id, emailId: null, raw: review }];
  const suggestions = "suggestions" in item ? item.suggestions : null;
  const members = filingMembers(item);
  const refs = new Map<string, ProposalReference>();
  for (const row of Array.isArray(suggestions) ? suggestions : []) {
    if (!isRecord(row) || typeof row.id !== "string") continue;
    if (members && isEmailFiling(row)) continue;
    refs.set(row.id, { id: row.id, emailId: row.activity_kind === "email" ? string(row.activity_id) : null, raw: row });
  }
  for (const member of members?.values() ?? [])
    refs.set(member.id, { id: member.id, emailId: member.emailId, raw: member.raw, member });
  return [...refs.values()];
}

export function draftReference(item: ReviewItem) {
  const id = "reply_draft_id" in item ? string(item.reply_draft_id) : null;
  if (id && item.source_version)
    return {
      id,
      version: item.source_version,
      status: "reply_draft_status" in item ? string(item.reply_draft_status) : null,
      failureReason: "failure_reason" in item ? string(item.failure_reason) : null,
      delivery: "send_outcome" in item ? item.send_outcome : null,
      reviewRequired: "review_required" in item && item.review_required === true,
    };
  const fallback = "fallback_reply_draft" in item ? item.fallback_reply_draft : null;
  if (
    isRecord(fallback) &&
    typeof fallback.id === "string" &&
    typeof fallback.version === "string" &&
    ["pending", "approved", "failed", "sent"].includes(String(fallback.status))
  )
    return {
      id: fallback.id,
      version: fallback.version,
      status: string(fallback.status),
      failureReason: string(fallback.failure_reason),
      delivery: fallback.send_outcome,
      reviewRequired: fallback.review_required === true,
    };
  return null;
}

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

export function cardNoteTarget(item: InboxItem, objective?: CardObjective): HomeDocTarget | undefined {
  if (!item.engine_marks || item.section !== "inbox" || item.disposition !== "inbox" || item.waiting_reason) return;
  const { item_id, base_version } = item.docNoteAnchor ?? item;
  const anchor = { item_id, base_version };
  if (objective?.kind === "draft" && Number.isSafeInteger(objective.version) && objective.version > 0)
    return { kind: "reply_draft", ...anchor, id: objective.id, version: objective.version };
  if (objective && "revision" in objective && objective.revision)
    return {
      kind: "proposal",
      ...anchor,
      proposal_id: objective.id,
      activity_id: objective.activityId,
      routing_revision: objective.revision,
    };
  if (item.action_id && /^(next_action|capture_post_call_action):/.test(item_id)) return { kind: "step", ...anchor };
  if (item.source_type === "notification" && /^notification:[\da-f-]{36}$/i.test(item_id))
    return { kind: "update", ...anchor };
}

export type ReviewDisplay = {
  editing: "draft" | "decision" | null;
  suggestionEdit: string | null;
  proposalId: string | undefined;
  proposalLabel: string | null | undefined;
};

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
      docNoteAnchor: item.docNoteAnchor ?? { item_id: item.item_id, base_version: item.base_version },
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
