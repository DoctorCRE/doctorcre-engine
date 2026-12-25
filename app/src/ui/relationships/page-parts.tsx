import { type ReactNode, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type {
  EvidenceId,
  Fact,
  Named,
  PartyRole,
  PartySubject,
  Service,
} from "../../../../shared/relationships-core-wire.ts";
import type { Candidate, SeatRow } from "../../../../shared/relationships-team-wire.ts";
import { RelationshipsError } from "./client.ts";

export const HEADLINE = "rmapHeadline";
export const PARTNERS = { joe: "Joe", dell: "Dell" } as const;
export const SERVICES: Readonly<Record<Service, string>> = {
  lender: "Lender",
  attorney: "Attorney",
  contractor: "Contractor",
  title: "Title company",
  inspector: "Inspector",
};

export const ROLES: Readonly<Record<PartyRole, string>> = { lead: "Lead", client: "Client", vendor: "Vendor" };
export const KINDS: Readonly<Record<PartySubject["context"], string>> = { ...ROLES, contact: "Contact" };

const calendarDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "medium" });
export const day = (value: string) => calendarDay.format(new Date(value));
export const marketOf = ({ market, imported_place }: Pick<SeatRow, "market" | "imported_place">) =>
  market?.name ?? (imported_place ? `${imported_place} · outside our markets` : "market unknown");
export const dueOf = ({ due_on }: SeatRow) => (due_on ? `Due ${day(due_on)}` : "No due date");
export const counted = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export function firmOf({ firms }: { firms: Named[] }) {
  const names = firms.map(({ name }) => name).join(" or ");
  return firms.length > 1 ? `Firm uncertain: ${names}` : names || "Firm unknown";
}
export const everyone = (candidates: { shown: Candidate[]; rest: Candidate[] } | null | undefined) =>
  candidates ? [...candidates.shown, ...candidates.rest] : [];
export const refusedAs = (error: unknown) =>
  error instanceof RelationshipsError ? (error.refusal?.error ?? null) : null;

const wide = () => matchMedia("(min-width: 1200px)");
/** Whether the evidence pane has a column of its own. Below this it opens over the page. */
export const useWide = () =>
  useSyncExternalStore(
    (changed) => {
      const query = wide();
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => wide().matches,
  );

export function Block({
  state,
  title,
  children,
}: {
  state: "loading" | "empty" | "refused" | "stale" | "unknown";
  title: string;
  children?: ReactNode;
}) {
  return (
    <section className="state-block rmap-block" data-state={state} role={state === "refused" ? "alert" : "status"}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export const Retry = ({ onAgain, busy = false }: { onAgain: () => void; busy?: boolean }) => (
  <button type="button" className="v2-btn v2-btn--secondary" onClick={onAgain} disabled={busy}>
    Retry
  </button>
);

/** An Engine released before a view answers none of its reads. */
export const Updating = ({ name, again, busy }: { name: string; again: () => void; busy: boolean }) => (
  <Block state="unknown" title="Relationships is updating">
    <p>{name} will be here shortly.</p>
    <Retry onAgain={again} busy={busy} />
  </Block>
);

export function Facts({
  facts,
  place,
  chosen,
  onFact,
}: {
  facts: Fact[];
  /** Where this list sits, so the same fact shown twice keeps its own focus. */
  place: string;
  chosen: EvidenceId | null;
  onFact: (id: EvidenceId) => void;
}) {
  return (
    <ul className="rmap-facts">
      {facts.map((fact) => (
        <li key={fact.id}>
          <button
            type="button"
            id={`fact-${place}-${fact.id}`}
            className="v2-row rmap-fact"
            aria-current={chosen === fact.id ? "true" : undefined}
            onClick={() => onFact(fact.id)}
          >
            <span>{fact.text}</span>
            <small>
              {[
                fact.on ? day(fact.on) : "Date unknown",
                fact.partner && PARTNERS[fact.partner],
                fact.trust === "suggested" && "Suggested, not counted",
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A dialog, or a bottom sheet on a phone. Closing returns focus to whatever opened it. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const node = dialog.current;
    node?.showModal();
    return () => {
      node?.close();
      const back = opener?.isConnected && !opener.matches(":disabled") ? opener : document.getElementById(HEADLINE);
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="rmap-sheet"
      aria-labelledby={heading}
      closedby="any"
      onClose={() => dialog.current && onClose()}
    >
      <header>
        <h2 id={heading}>{title}</h2>
        <button type="button" className="v2-btn v2-btn--quiet" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </header>
      {children}
    </dialog>
  );
}
