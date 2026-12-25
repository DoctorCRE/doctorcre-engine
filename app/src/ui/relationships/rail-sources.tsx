import type { MouseEvent, ReactNode } from "react";
import type { Named } from "../../../../shared/relationships-core-wire.ts";
import type { RefBook, SourceCounts, SourceKind, SourceRow } from "../../../../shared/relationships-ref-wire.ts";
import type { TargetFilters } from "./boot-address.ts";
import { Block, day, PARTNERS } from "./page-parts.tsx";
import { type Book, ClearFilters, FilterBar, Rail, RowLink } from "./rail.tsx";
import { KINDS } from "./rail-targets.tsx";

const GROUPS: Readonly<Record<SourceKind, string>> = { vendor: "Vendors", client: "Clients", lead: "Leads" };
const LEVELS = ["Prospective", "Building", "Established", "Core"];
export const standingOf = ({ owner, level }: Pick<SourceRow, "owner" | "level">) =>
  [owner ? `Owner ${PARTNERS[owner]}` : "No owner", LEVELS[level ?? -1]].filter((part) => part !== undefined);
const countsLine = ({ offered, chosen, referred, to_confirm }: SourceCounts) =>
  `Offered ${offered} · Chosen ${chosen} · Referred ${referred}, ${to_confirm} to confirm`;
export const sourceKey = ({ id }: Pick<Named, "id">, kind: SourceKind) => `source-${kind}-${id}`;

const SOURCE_KIND = { id: "sourceKind", label: "Kind", every: "All kinds", names: KINDS };
export const SourceFilterBar = (props: { filters: TargetFilters; onFilter: (next: TargetFilters) => void }) => (
  <FilterBar noun="source" placeholder="Person or firm" kind={SOURCE_KIND} {...props} />
);

const byKind = ({ groups, total }: RefBook) => ({
  total,
  groups: groups.map(({ kind, ...group }) => ({ state: kind, ...group })),
});

export const SourceRail = ({
  book,
  filtered,
  selected,
  lead,
  hrefOf,
  onOpen,
  onClear,
}: {
  book: Book<RefBook>;
  filtered: boolean;
  /** The open source's `sourceKey`. */
  selected: string | null;
  lead: ReactNode;
  hrefOf: (row: SourceRow) => string;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, row: SourceRow) => void;
  onClear: () => void;
}) => (
  <Rail
    noun="source"
    label="Sources"
    states={GROUPS}
    book={{ ...book, pages: book.pages?.map(byKind) }}
    lead={lead}
    keyOf={({ party, kind }) => sourceKey(party, kind)}
    empty={
      <Block state="empty" title={filtered ? "No sources match" : "No sources yet"}>
        <p>{filtered ? "Try another name, kind or owner." : "Say who sent a deal and they appear here."}</p>
        {filtered ? (
          <ClearFilters onClear={onClear} />
        ) : (
          <a className="v2-btn v2-btn--secondary" href="/deals">
            Open Deals
          </a>
        )}
      </Block>
    }
  >
    {(row) => {
      const { party, kind, counts, off_system, last_referral_on, sentence } = row;
      const key = sourceKey(party, kind);
      return (
        <RowLink
          id={key}
          href={hrefOf(row)}
          name={party.name}
          current={selected === key}
          onOpen={(event) => onOpen(event, row)}
        >
          <span>{standingOf(row).join(" · ")}</span>
          <span>{countsLine(counts)}</span>
          <span>
            {[last_referral_on && `Last referral ${day(last_referral_on)}`, off_system ? "Off the system" : sentence]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </RowLink>
      );
    }}
  </Rail>
);
