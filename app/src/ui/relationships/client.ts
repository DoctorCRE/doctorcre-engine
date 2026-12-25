import type { MouseEvent, ReactNode } from "react";
import type { z } from "zod";
import type { StepRead } from "../../../../shared/deals.ts";
import {
  type CommandReceipt,
  type Decision,
  type Evidence,
  type EvidenceId,
  type Exclusions,
  type Named,
  type PartySubject,
  type RefusalCode,
  type RelationshipRefusal,
  recordViews,
  type Subject,
  type View,
} from "../../../../shared/relationships-core-wire.ts";
import type {
  CoverageBook,
  CoverageBookQuery,
  OriginReviewPage,
} from "../../../../shared/relationships-coverage-wire.ts";
import type {
  ActiveAsk,
  ActivePermission,
  AskCommand,
  AskReceipt,
  AskResponseCommand,
  AskResponseReceipt,
  Connector,
  IntroBody,
  IntroBook,
  IntroBookQuery,
  NamePermissionEndCommand,
} from "../../../../shared/relationships-intro-wire.ts";
import type { DealOriginCommand } from "../../../../shared/relationships-origin-wire.ts";
import type { RecordBody } from "../../../../shared/relationships-record-wire.ts";
import type {
  OffSystemCommand,
  OutcomeCommand,
  RefBody,
  RefBook,
  RefBookQuery,
} from "../../../../shared/relationships-ref-wire.ts";
import type { ReviewDecisionCommand, ReviewPage } from "../../../../shared/relationships-review-wire.ts";
import type {
  SeatAnswerCommand,
  SeatBookQuery,
  SeatChoiceCommand,
  SeatOfferCommand,
  SeatRow,
  TeamBody,
  TeamBook,
} from "../../../../shared/relationships-team-wire.ts";
import {
  askReceipt,
  askResponseReceipt,
  commandReceipt,
  coverageBook,
  evidence,
  introBook,
  introDecision,
  originReviewPage,
  recordDecision,
  refBook,
  refDecision,
  refusal,
  reviewPage,
  stepRead,
  teamBook,
  teamDecision,
} from "./wire.ts";

type SessionRequest = (path: string, init: RequestInit) => Promise<Response>;
type CommandBodies = {
  "seat-answer": SeatAnswerCommand;
  "seat-offer": SeatOfferCommand;
  "seat-choice": SeatChoiceCommand;
  "deal-origin": DealOriginCommand;
};

type CoverageFilters = Omit<CoverageBookQuery, "view" | "mode" | "exclude_people" | "exclude_firms">;

const unavailable = "Relationships is unavailable right now. Try again.";
const refusalMessages: Readonly<Record<RefusalCode, string>> = {
  invalid_field_value: "Check your choices and try again.",
  context_mismatch: "This person or company does not hold that role.",
  not_found: "This record is no longer available.",
  view_unavailable: "This view is not available yet.",
  read_only_session: "Changes are not saved in read-only view.",
  names_already_offered: "Names were already offered for this service. Record what the client said instead.",
  returning_needs_earlier_deal: "This client has no earlier deal. Choose another origin.",
  invalid_introduction_citation: "That introduction is not a confirmed match for this deal, client and source.",
  version_conflict: "This changed since you opened it. Check the latest and try again.",
  provider_ineligible: "That provider cannot be offered on this deal now.",
  ask_already_open: "This person already has an open ask. Record that answer first.",
  open_step_exists: "There is already an open next step with this person. Finish it before asking.",
  permission_ended: "This permission was used, withdrawn or has run out. Ask again before using the name.",
};

/** `refusal` is null when the Engine failed or answered with something this App cannot read. */
export class RelationshipsError extends Error {
  readonly refusal: RelationshipRefusal | null;
  constructor(refused: RelationshipRefusal | null, options?: ErrorOptions) {
    super(refused ? refusalMessages[refused.error] : unavailable, options);
    this.name = "RelationshipsError";
    this.refusal = refused;
  }
}

async function sessionRequest(path: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  return sessionFetch(path, init);
}

function leaveOut(query: URLSearchParams, { people, firms }: Exclusions) {
  for (const id of people) query.append("exclude_people", id);
  for (const id of firms) query.append("exclude_firms", id);
  return query;
}

function decisionQuery(
  about: Subject,
  more: Record<string, string>,
  exclusions: Exclusions = { people: [], firms: [] },
) {
  const query = new URLSearchParams({
    node: `${about.kind}:${about.id}`,
    context: about.kind === "deal" ? "deal" : about.context,
    ...(about.kind === "deal" && about.service && { service: about.service }),
    ...more,
  });
  return leaveOut(query, exclusions);
}

function bookQuery(view: View, mode: string, filters: object) {
  const query = new URLSearchParams({ view, mode });
  for (const [name, value] of Object.entries(filters)) if (value) query.set(name, String(value));
  return query;
}

/** Every Relationships read and command. An aborted `signal` rejects with its own reason. */
export function createRelationshipsClient(request: SessionRequest = sessionRequest) {
  async function send<Schema extends z.ZodType>(
    path: string,
    schema: Schema,
    init: RequestInit,
    routes = "relationships",
  ): Promise<z.infer<Schema>> {
    try {
      const response = await request(`/api/engine/${routes}/${path}`, init);
      const body: unknown = await response.json();
      if (response.ok) return schema.parse(body);
      throw new RelationshipsError(refusal.safeParse(body).data ?? null);
    } catch (error) {
      init.signal?.throwIfAborted();
      throw error instanceof RelationshipsError ? error : new RelationshipsError(null, { cause: error });
    }
  }

  /** Reuse the body's `idempotency_key` when retrying the same save. */
  const post = <Schema extends z.ZodType>(path: string, schema: Schema, body: object) =>
    send(path, schema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return {
    book(filters: Omit<SeatBookQuery, "view" | "mode">, signal: AbortSignal): Promise<TeamBook> {
      return send(`book?${bookQuery("team", "seats", filters)}`, teamBook, { signal });
    },
    introBook(filters: Omit<IntroBookQuery, "view" | "mode">, signal: AbortSignal): Promise<IntroBook> {
      return send(`book?${bookQuery("intro", "targets", filters)}`, introBook, { signal });
    },
    refBook(filters: Omit<RefBookQuery, "view" | "mode" | "include_contacts">, signal: AbortSignal): Promise<RefBook> {
      return send(`book?${bookQuery("ref", "sources", { ...filters, include_contacts: "1" })}`, refBook, { signal });
    },
    coverageBook(filters: CoverageFilters, exclusions: Exclusions, signal: AbortSignal): Promise<CoverageBook> {
      return send(`book?${leaveOut(bookQuery("team", "coverage", filters), exclusions)}`, coverageBook, { signal });
    },
    teamDecision(about: Subject, exclusions: Exclusions, signal: AbortSignal): Promise<Decision<TeamBody>> {
      return send(`decision?${decisionQuery(about, { view: "team" }, exclusions)}`, teamDecision, { signal });
    },
    introDecision(target: PartySubject, exclusions: Exclusions, signal: AbortSignal): Promise<Decision<IntroBody>> {
      return send(`decision?${decisionQuery(target, { view: "intro" }, exclusions)}`, introDecision, { signal });
    },
    refDecision(source: PartySubject, signal: AbortSignal): Promise<Decision<RefBody>> {
      return send(`decision?${decisionQuery(source, { view: "ref" })}`, refDecision, { signal });
    },
    recordDecision(about: Subject, signal: AbortSignal): Promise<Decision<RecordBody>> {
      const view = recordViews[about.kind === "deal" ? "deal" : about.context];
      return send(`decision?${decisionQuery(about, { view, form: "record" })}`, recordDecision, { signal });
    },
    evidence(id: EvidenceId, signal: AbortSignal): Promise<Evidence> {
      return send(`evidence/${encodeURIComponent(id)}`, evidence, { signal });
    },
    step(id: string, signal: AbortSignal): Promise<StepRead> {
      return send(id, stepRead, { signal }, "next-steps");
    },
    /** The next claim to confirm, from both partners' mail. Its cursor skips a claim without deciding it. */
    claimReview(cursor: string | null, signal: AbortSignal): Promise<ReviewPage> {
      const query = new URLSearchParams({ mode: "claims", ...(cursor && { cursor }) });
      return send(`review?${query}`, reviewPage, { signal });
    },
    /** The next deal whose origin nobody answered. Its cursor skips a deal without answering it. */
    originReview(cursor: string | null, signal: AbortSignal): Promise<OriginReviewPage> {
      const query = new URLSearchParams({ mode: "origins", ...(cursor && { cursor }) });
      return send(`review?${query}`, originReviewPage, { signal });
    },
    save<Name extends keyof CommandBodies>(command: Name, body: CommandBodies[Name]): Promise<CommandReceipt> {
      return post(command, commandReceipt, body);
    },
    ask(body: AskCommand): Promise<AskReceipt> {
      return post("ask", askReceipt, body);
    },
    askResponse(askId: string, body: AskResponseCommand): Promise<AskResponseReceipt> {
      return post(`ask/${askId}/response`, askResponseReceipt, body);
    },
    endNamePermission(permissionId: string, body: NamePermissionEndCommand): Promise<CommandReceipt> {
      return post(`name-permission/${permissionId}/end`, commandReceipt, body);
    },
    saveOutcome(body: OutcomeCommand): Promise<CommandReceipt> {
      return post("outcome", commandReceipt, body);
    },
    saveOffSystem(body: OffSystemCommand): Promise<CommandReceipt> {
      return post("off-system", commandReceipt, body);
    },
    reviewClaim(claimId: string, body: ReviewDecisionCommand): Promise<CommandReceipt> {
      return post(`review/${claimId}`, commandReceipt, body);
    },
  };
}

type SheetProps = {
  api: ReturnType<typeof createRelationshipsClient>;
  /** Why nothing can be saved now. */
  off: string | null;
  /** Settles once the page shows the latest facts. */
  refresh: () => Promise<unknown>;
  /** Closes the sheet. Focus returns to whatever opened it. */
  onClose: () => void;
};
/** One ask, from handing it to a partner through the answer and the use of a name. */
export type HandoffProps = SheetProps & {
  about:
    | { kind: "ask"; target: Named; connector: Connector }
    | { kind: "answer"; ask: ActiveAsk }
    | { kind: "permission"; permission: ActivePermission };
};
/** To confirm, one claim at a time. */
export type ReviewProps = SheetProps;

/** Attribute origins, one deal at a time. Each answer is a `deal-origin` save. */
export type AttributeOriginsProps = SheetProps;
/** Coverage, in place of one seat's decision. The page keeps the filters and who is left out. Nothing here is saved. */
export type CoverageProps = {
  api: SheetProps["api"];
  filters: Omit<CoverageFilters, "cursor">;
  excluded: Exclusions;
  onExclude: (next: Exclusions) => void;
  /** The Deal team address of one affected seat. */
  hrefOf: (seat: Pick<SeatRow, "deal" | "service">) => string;
  onSeat: (event: MouseEvent, seat: Pick<SeatRow, "deal" | "service">) => void;
  /** The link back to every seat. */
  all: ReactNode;
  onClear: () => void;
};
