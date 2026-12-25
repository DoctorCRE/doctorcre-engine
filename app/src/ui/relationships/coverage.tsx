import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Exclusions, Named } from "../../../../shared/relationships-core-wire.ts";
import type { CoverageFirmRow, CoverageImpact } from "../../../../shared/relationships-coverage-wire.ts";
import { icon } from "../primitives/index.ts";
import type { CoverageProps } from "./client.ts";
import { Block, counted, day, HEADLINE, marketOf, Retry, SERVICES } from "./page-parts.tsx";
import { ClearFilters } from "./rail.tsx";

type AffectedSeat = CoverageImpact["deals"][number];
type Toggle = (kind: keyof Exclusions, one: Named) => void;

const STATUSES: Readonly<Record<AffectedSeat["status"], string>> = { lost: "Lost", already_empty: "Already empty" };

function LeftOut({
  excluded,
  names,
  onRestore,
  onRestoreAll,
}: {
  excluded: Exclusions;
  names: ReadonlyMap<string, string>;
  onRestore: Toggle;
  onRestoreAll: () => void;
}) {
  const chip = (kind: keyof Exclusions, id: string) => {
    const name = names.get(id) ?? (kind === "firms" ? "A firm" : "A person");
    return (
      <span key={id} className="v2-chip">
        {name}
        <button
          type="button"
          aria-label={`Restore ${name}`}
          onClick={() => onRestore(kind, { id, name })}
          ref={(node) => {
            if (node && !node.firstChild) node.append(icon("close"));
          }}
        />
      </span>
    );
  };
  return (
    <fieldset className="rmap-left-out">
      <legend>Left out of this comparison</legend>
      {excluded.firms.map((id) => chip("firms", id))}
      {excluded.people.map((id) => chip("people", id))}
      <button type="button" className="v2-btn v2-btn--quiet" onClick={onRestoreAll}>
        Restore all
      </button>
    </fieldset>
  );
}

function FirmRow({ row, out, onToggle }: { row: CoverageFirmRow; out: boolean; onToggle: () => void }) {
  const { firm, seats_dependent, seats_lost_if_excluded } = row;
  const action = out ? "Restore" : "Exclude";
  return (
    <li className="rmap-candidate">
      <h4>
        {firm.name}
        {out && <small>Left out</small>}
      </h4>
      <button
        type="button"
        className="v2-btn v2-btn--secondary"
        aria-label={`${action} ${firm.name}`}
        onClick={onToggle}
      >
        {action}
      </button>
      <p>
        {counted(seats_dependent, "seat")} with a name here · {seats_lost_if_excluded} lost without this firm
      </p>
    </li>
  );
}

function AffectedSeats({
  deals,
  hrefOf,
  onSeat,
}: { deals: AffectedSeat[] } & Pick<CoverageProps, "hrefOf" | "onSeat">) {
  return (
    <section aria-labelledby="rmapAffected">
      <h3 id="rmapAffected">Seats with nobody eligible</h3>
      <ul>
        {deals.map(({ deal, service, client, market, imported_place, due_on, status }) => (
          <li key={`${deal.id}-${service}`}>
            <a
              id={`coverage-${deal.id}-${service}`}
              className="v2-row rmap-seat"
              href={hrefOf({ deal, service })}
              onClick={(event) => onSeat(event, { deal, service })}
            >
              <strong>{deal.name}</strong>
              <span>
                {STATUSES[status]} · {SERVICES[service]} · {marketOf({ market, imported_place })}
              </span>
              <span>
                {client?.name ?? "client unknown"} · {due_on ? `Due ${day(due_on)}` : "No due date"}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What each firm holds up, and the seats that lose their last name without it. */
export default function Coverage({ api, filters, excluded, onExclude, hrefOf, onSeat, all, onClear }: CoverageProps) {
  const { data, error, isFetching, isPlaceholderData, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: ["relationships", "coverage", filters, excluded],
    queryFn: ({ pageParam, signal }) => api.coverageBook({ ...filters, cursor: pageParam }, excluded, signal),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor,
    placeholderData: keepPreviousData,
  });
  const firms = data?.pages.flatMap((page) => page.firms) ?? [];
  const latest = data?.pages.at(-1);
  const [left, setLeft] = useState<Named[]>([]);
  const names = new Map([...left, ...firms.map(({ firm }) => firm)].map(({ id, name }) => [id, name]));
  const narrowed = excluded.people.length + excluded.firms.length > 0;
  const filtered = Object.values(filters).some(Boolean);

  // The control just used can leave with its firm, so focus moves to the heading.
  const acted = useRef(false);
  useEffect(() => {
    if (!acted.current || isPlaceholderData) return;
    acted.current = false;
    if (document.activeElement === document.body) document.getElementById(HEADLINE)?.focus({ preventScroll: true });
  });
  const change = (next: Exclusions) => {
    acted.current = true;
    onExclude(next);
  };
  const clear = () => {
    acted.current = true;
    onClear();
  };
  const toggle: Toggle = (kind, one) => {
    const ids = excluded[kind];
    const out = ids.includes(one.id);
    if (!out) setLeft([...left, one]);
    change({ ...excluded, [kind]: out ? ids.filter((id) => id !== one.id) : [...ids, one.id] });
  };

  return (
    <section className="rmap-decision" id="rmapDecision" aria-labelledby={HEADLINE} aria-busy={isFetching}>
      <h2 id={HEADLINE} tabIndex={-1}>
        Coverage
      </h2>
      <p>Leave out a firm to see which seats lose their last eligible name. Nothing is saved.</p>
      {narrowed && (
        <LeftOut
          excluded={excluded}
          names={names}
          onRestore={toggle}
          onRestoreAll={() => change({ people: [], firms: [] })}
        />
      )}
      {error && (
        <Block state={data ? "stale" : "refused"} title={data ? "This may be out of date" : "Coverage didn’t load"}>
          <p>{error.message}</p>
          <Retry onAgain={() => void refetch()} busy={isFetching} />
        </Block>
      )}
      {!latest && !error && <p role="status">Loading coverage…</p>}
      {latest && (
        <>
          <p role="status" className="rmap-limit">
            {isPlaceholderData ? (
              "Updating this comparison…"
            ) : (
              <>
                <strong>{counted(latest.impact.lost, "seat")} lost</strong> · {latest.impact.already_empty} already
                empty
              </>
            )}
          </p>
          {firms.length > 0 ? (
            <section aria-labelledby="rmapFirms">
              <h3 id="rmapFirms">
                Firms <span className="v2-count">{latest.total}</span>
              </h3>
              <ul>
                {firms.map((row) => (
                  <FirmRow
                    key={row.firm.id}
                    row={row}
                    out={excluded.firms.includes(row.firm.id)}
                    onToggle={() => toggle("firms", row.firm)}
                  />
                ))}
              </ul>
              {hasNextPage && (
                <button
                  type="button"
                  className="v2-btn v2-btn--secondary"
                  onClick={() => void fetchNextPage()}
                  disabled={isFetching}
                >
                  Show more of {counted(latest.total, "firm")}
                </button>
              )}
            </section>
          ) : (
            <Block state="empty" title="No firms to compare">
              <p>
                {narrowed
                  ? "Restore someone left out to compare again."
                  : filtered
                    ? "Try another name, service or owner."
                    : "A firm appears here once an open seat has an eligible name there."}
              </p>
              {!narrowed && (filtered ? <ClearFilters onClear={clear} /> : all)}
            </Block>
          )}
          {latest.impact.deals.length > 0 && (
            <AffectedSeats deals={latest.impact.deals} hrefOf={hrefOf} onSeat={onSeat} />
          )}
        </>
      )}
    </section>
  );
}
