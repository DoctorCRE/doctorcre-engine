import type { z } from "zod";
import {
  type Command,
  type CommandReceipt,
  commandReceipt,
  type Decision,
  decisionOf,
  type Evidence,
  type EvidenceId,
  type Exclusions,
  evidence,
  type RefusalCode,
  type RelationshipRefusal,
  recordViews,
  refusal,
  type Subject,
} from "../../../../shared/relationships-core.ts";
import type { DealOriginCommand } from "../../../../shared/relationships-origin.ts";
import { type RecordBody, recordBody } from "../../../../shared/relationships-record.ts";
import {
  type SeatAnswerCommand,
  type SeatBookQuery,
  type SeatChoiceCommand,
  type SeatOfferCommand,
  type TeamBody,
  type TeamBook,
  teamBody,
  teamBook,
} from "../../../../shared/relationships-team.ts";

type SessionRequest = (path: string, init: RequestInit) => Promise<Response>;
type CommandBodies = {
  "seat-answer": SeatAnswerCommand;
  "seat-offer": SeatOfferCommand;
  "seat-choice": SeatChoiceCommand;
  "deal-origin": DealOriginCommand;
};

const teamDecision = decisionOf(teamBody);
const recordDecision = decisionOf(recordBody);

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

  return {
    book(filters: Omit<SeatBookQuery, "view" | "mode">, signal: AbortSignal): Promise<TeamBook> {
      const query = new URLSearchParams({ view: "team", mode: "seats" });
      for (const [name, value] of Object.entries(filters)) if (value) query.set(name, value);
      return send(`book?${query}`, teamBook, { signal });
    },
    teamDecision(about: Subject, exclusions: Exclusions, signal: AbortSignal): Promise<Decision<TeamBody>> {
      return send(`decision?${decisionQuery(about, { view: "team" }, exclusions)}`, teamDecision, { signal });
    },
    recordDecision(about: Subject, signal: AbortSignal): Promise<Decision<RecordBody>> {
      const view = recordViews[about.kind === "deal" ? "deal" : about.context];
      return send(`decision?${decisionQuery(about, { view, form: "record" })}`, recordDecision, { signal });
    },
    evidence(id: EvidenceId, signal: AbortSignal): Promise<Evidence> {
      return send(`evidence/${encodeURIComponent(id)}`, evidence, { signal });
    },
    /** Reuse the body's `idempotency_key` when retrying the same save. */
    save<Name extends Command>(command: Name, body: CommandBodies[Name]): Promise<CommandReceipt> {
      return send(command, commandReceipt, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    },
  };
}
