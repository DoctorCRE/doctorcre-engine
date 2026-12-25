import type { MouseEvent, ReactNode } from "react";
import type { Named, PartySubject } from "../../../../shared/relationships-core-wire.ts";
import type { FirmSummary, IntroBook, IntroBookRow, IntroState } from "../../../../shared/relationships-intro-wire.ts";
import type { TargetFilters } from "./boot-address.ts";
import { Block, counted, PARTNERS } from "./page-parts.tsx";
import { type Book, ClearFilters, FilterBar, Rail } from "./rail.tsx";

const STATES: Readonly<Record<IntroState, string>> = {
  way_in: "Way in",
  someone_to_ask: "Someone to ask",
  none: "No way in yet",
};
export const KINDS: Readonly<Record<PartySubject["context"], string>> = {
  lead: "Lead",
  client: "Client",
  vendor: "Vendor",
};
export const firmLine = ({ people, known_firms, uncertain }: FirmSummary) =>
  [
    `${counted(people, "person", "people")} across ${counted(known_firms, "known firm")}`,
    uncertain > 0 && `${uncertain} with firm uncertain`,
  ]
    .filter(Boolean)
    .join(" · ");
export const targetKey = ({ id }: Pick<Named, "id">, kind: PartySubject["context"]) => `target-${kind}-${id}`;

const TARGET_KIND = { id: "targetKind", label: "Kind", every: "All kinds", names: KINDS };
export const TargetFilterBar = (props: { filters: TargetFilters; onFilter: (next: TargetFilters) => void }) => (
  <FilterBar noun="target" placeholder="Person or firm" kind={TARGET_KIND} {...props} />
);

export const TargetRail = ({
  book,
  filtered,
  selected,
  lead,
  hrefOf,
  onOpen,
  onClear,
}: {
  book: Book<IntroBook>;
  filtered: boolean;
  /** The open target's `targetKey`. */
  selected: string | null;
  lead: ReactNode;
  hrefOf: (row: IntroBookRow) => string;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, row: IntroBookRow) => void;
  onClear: () => void;
}) => (
  <Rail
    noun="target"
    label="Targets"
    states={STATES}
    book={book}
    lead={lead}
    keyOf={({ target, kind }) => targetKey(target, kind)}
    empty={
      <Block state="empty" title={filtered ? "No targets match" : "No targets yet"}>
        <p>{filtered ? "Try another name, kind or owner." : "Add a lead to see who can introduce you."}</p>
        {filtered ? (
          <ClearFilters onClear={onClear} />
        ) : (
          <a className="v2-btn v2-btn--secondary" href="/leads">
            Open Leads
          </a>
        )}
      </Block>
    }
  >
    {(row) => {
      const { target, kind, owner, sentence, firms } = row;
      const key = targetKey(target, kind);
      return (
        <a
          id={key}
          className={`v2-row rmap-seat${selected === key ? " is-selected" : ""}`}
          href={hrefOf(row)}
          aria-current={selected === key ? "true" : undefined}
          onClick={(event) => onOpen(event, row)}
        >
          <strong>{target.name}</strong>
          <span>{[KINDS[kind], owner && PARTNERS[owner]].filter(Boolean).join(" · ")}</span>
          <span>{sentence}</span>
          {firms.people > 0 && <span>{firmLine(firms)}</span>}
        </a>
      );
    }}
  </Rail>
);
