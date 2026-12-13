import { answeredTurn, created_at, id } from "./doc-chat-fixture.ts";

export function reviewPlan() {
  const planDealId = "00000000-0000-4000-8000-000000000021";
  const planDealHref = `/deals?deal=${planDealId}`;
  const planContact = {
    ref: { kind: "contact", id: "00000000-0000-4000-8000-000000000022" },
    label: "Sample Contact",
    href: "/relationships?node=party:00000000-0000-4000-8000-000000000022",
  };

  const planKey = "00000000-0000-4000-8000-000000000025";
  const planLines = [
    {
      kind: "new_deal",
      line_id: "new-site",
      client: { ref: { kind: "client", id }, label: "Example Dental", href: `/clients?client=${id}` },
      fields: {
        name: "Example Dental East",
        owner: "joe",
        phase: "research",
        kind: "build_to_suit",
        reason: "start_up",
      },
    },
    {
      kind: "client_contact",
      line_id: "contact",
      target: { line_id: "new-site" },
      contact: planContact,
    },
    {
      kind: "critical_date",
      line_id: "inspection",
      target: { line_id: "new-site" },
      fields: { kind: "due_diligence", due_on: "2026-12-04", source: "Example notes" },
    },
    {
      kind: "critical_date",
      line_id: "rent",
      target: { line_id: "new-site" },
      fields: { kind: "rent_start", due_on: "2026-12-18", source: "Example notes" },
    },
    {
      kind: "critical_date",
      line_id: "notice",
      target: { line_id: "new-site" },
      fields: { kind: "option_notice", due_on: "2027-01-14", source: "Example notes" },
    },
    {
      kind: "critical_date",
      line_id: "expiration",
      target: { line_id: "new-site" },
      fields: { kind: "lease_end", due_on: "2027-01-28", source: "Example notes" },
    },
  ] as const;

  function planReceipt(line_id: string, kind: string, id: string, undoKey?: string) {
    return {
      line_id,
      status: "applied",
      idempotency_key: planKey,
      result: { kind, id, deal_id: planDealId, href: planDealHref },
      ...(undoKey && { undo: { idempotency_key: undoKey } }),
    };
  }

  return { planDealId, planDealHref, planContact, planKey, planLines, planReceipt };
}

export function reviewShare() {
  const shareId = "00000000-0000-4000-8000-000000000402";
  const continuedChatId = "00000000-0000-4000-8000-000000000404";
  const shareDealHref = `/deals?deal=${id}`;

  const shareTurn = {
    id: answeredTurn.id,
    created_at,
    question: "What can we share about the example deal?",
    answer: {
      kind: "answer",
      text: "The example deal is open. See https://example.test/private-review for context.",
      sources: [
        { ref: { kind: "deal", id }, label: "Example Deal", href: shareDealHref },
        { ref: { kind: "email", id }, label: "Example email", href: "" },
      ],
      proposal: null,
    },
  };

  const currentShareToken = "b".repeat(64);
  const sharedPath = `/api/engine/doc/shares/${shareId}`;

  function projectedCopy(review_token: string, turns = [shareTurn], withheld_turn_count = 1) {
    return Response.json({ read_only: true, turns, withheld_turn_count, review_token });
  }

  return { shareId, continuedChatId, shareDealHref, shareTurn, currentShareToken, sharedPath, projectedCopy };
}
