import type {
  DealPlaybook,
  PlaybookGate,
  PlaybookKind,
  PlaybookPhase,
  PlaybookPlacement,
  PlaybookRepresentation,
  PlaybookRole,
  PlaybookStatus,
  PlaybookStep,
} from "../../../shared/deal-playbook.ts";

export type KindFilter = PlaybookKind | "all";
export type PlaybookFilters = { kind: KindFilter; owner: PlaybookRole | ""; search: string };

export const kindLabels: Record<KindFilter, string> = {
  all: "All",
  lease: "Lease",
  purchase: "Purchase",
  renewal: "Renewal",
  fallback: "Other",
  conditional: "Land",
};

export const roleLabels: Record<PlaybookRole, string> = {
  partner: "Partner",
  client: "Client",
  counsel: "Counsel",
  vendor: "Vendor",
  lender: "Lender",
  accounting: "Accounting",
};

export const statusLabels: Record<PlaybookStatus, string> = {
  open: "Open",
  evidence: "Evidence recorded",
  partner_checked: "Partner checked",
  skipped: "Skipped",
};

const branchOrder: PlaybookKind[] = ["lease", "purchase", "renewal", "fallback", "conditional"];

export type BoardStep = {
  step: PlaybookStep;
  placement: PlaybookPlacement;
  status: PlaybookStatus | null;
};

export function boardSteps(graph: DealPlaybook, { kind, owner, search }: PlaybookFilters): BoardStep[] {
  const words = search.trim().toLowerCase().split(/\s+/);
  return graph.steps
    .flatMap((step) => {
      const live = graph.deal?.progress[step.todo_key];
      const applies = (placement: PlaybookPlacement) =>
        kind === "all" ||
        kind === placement.kind ||
        (kind === "fallback" && graph.deal?.deal_kind === "land" && placement.kind === "conditional");
      const matching = (placement: PlaybookPlacement) => {
        const haystack = [
          placement.label,
          roleLabels[placement.owner_role],
          ...placement.subtasks,
          ...placement.coaching,
          placement.notes,
          ...placement.resources.map((resource) => resource.title),
        ]
          .join(" ")
          .toLowerCase();
        return (
          applies(placement) &&
          (!owner || placement.owner_role === owner) &&
          words.every((word) => haystack.includes(word))
        );
      };
      const candidates = step.placements
        .filter(matching)
        .sort((a, b) => branchOrder.indexOf(a.kind) - branchOrder.indexOf(b.kind));
      const selected = live && matching(live.placement) ? live.placement : candidates[0];
      if (!selected) return [];
      const status = selected === live?.placement && selected.track !== "after_close" ? live.status : null;
      return [{ step, placement: selected, status }];
    })
    .sort((a, b) => a.placement.position - b.placement.position || a.placement.label.localeCompare(b.placement.label));
}

export function boardGates(graph: DealPlaybook, kind: KindFilter, phase: PlaybookPhase): PlaybookGate[] {
  const selected = kind === "all" && graph.deal ? graph.deal.kind : kind;
  return graph.gates.filter((gate) => gate.target_phase === phase && (selected === "all" || selected === gate.kind));
}

export function phaseAdvisories(graph: DealPlaybook, target: PlaybookPhase) {
  const position = (phase: PlaybookPhase) => graph.phases.findIndex(({ id }) => id === phase);
  return (graph.deal?.advisories ?? []).filter((advisory) => position(advisory.target_phase) <= position(target));
}

export function representationNotice({ agreement, skip_reason, outreach }: PlaybookRepresentation) {
  const filed =
    agreement.status === "none"
      ? "No representation agreement is filed."
      : agreement.status === "sent"
        ? `Sent, not yet signed: ${agreement.sent.name}.`
        : agreement.status === "executed"
          ? `Signed: ${agreement.signed.name}.`
          : `A replacement is out for signature: ${agreement.sent.name}. The signed version on file is ${agreement.signed.name}.`;
  const next =
    outreach === "clear"
      ? skip_reason !== null && agreement.status !== "executed"
        ? `Skipped: ${skip_reason}`
        : null
      : "Confirm who we represent and any exclusivity before contacting a landlord or broker.";
  return [filed, next].filter((line) => line !== null);
}
