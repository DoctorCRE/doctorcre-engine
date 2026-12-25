import type { z } from "zod";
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
} from "../../../../shared/relationships-core-wire.ts";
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
import type { ReviewDecisionCommand, ReviewPage } from "../../../../shared/relationships-review-wire.ts";
import type {
  SeatAnswerCommand,
  SeatBookQuery,
  SeatChoiceCommand,
  SeatOfferCommand,
  TeamBody,
  TeamBook,
} from "../../../../shared/relationships-team-wire.ts";
import {
  askReceipt,
  askResponseReceipt,
  commandReceipt,
  evidence,
  introBook,
  introDecision,
  recordDecision,
  refusal,
  reviewPage,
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

function decisionQuery(about: Subject, more: Record<string, string>, exclusions?: Exclusions) {
  const query = new URLSearchParams({
    node: `${about.kind}:${about.id}`,
    context: about.kind === "deal" ? "deal" : about.context,
    ...(about.kind === "deal" && about.service && { service: about.service }),
    ...more,
  });
  for (const id of exclusions?.people ?? []) query.append("exclude_people", id);
  for (const id of exclusions?.firms ?? []) query.append("exclude_firms", id);
  return query;
}

function bookQuery(view: IntroBookQuery["view"] | SeatBookQuery["view"], mode: string, filters: object) {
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
  ): Promise<z.infer<Schema>> {
    try {
      const response = await request(`/api/engine/relationships/${path}`, init);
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
    teamDecision(about: Subject, exclusions: Exclusions, signal: AbortSignal): Promise<Decision<TeamBody>> {
      return send(`decision?${decisionQuery(about, { view: "team" }, exclusions)}`, teamDecision, { signal });
    },
    introDecision(target: PartySubject, exclusions: Exclusions, signal: AbortSignal): Promise<Decision<IntroBody>> {
      return send(`decision?${decisionQuery(target, { view: "intro" }, exclusions)}`, introDecision, { signal });
    },
    recordDecision(about: Subject, signal: AbortSignal): Promise<Decision<RecordBody>> {
      const view = recordViews[about.kind === "deal" ? "deal" : about.context];
      return send(`decision?${decisionQuery(about, { view, form: "record" })}`, recordDecision, { signal });
    },
    evidence(id: EvidenceId, signal: AbortSignal): Promise<Evidence> {
      return send(`evidence/${encodeURIComponent(id)}`, evidence, { signal });
    },
    /** The next claim to confirm, from both partners' mail. Its cursor skips a claim without deciding it. */
    claimReview(cursor: string | null, signal: AbortSignal): Promise<ReviewPage> {
      const query = new URLSearchParams({ mode: "claims", ...(cursor && { cursor }) });
      return send(`review?${query}`, reviewPage, { signal });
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
