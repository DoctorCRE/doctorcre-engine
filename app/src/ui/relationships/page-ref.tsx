import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import type { SourceRow } from "../../../../shared/relationships-ref-wire.ts";
import { readSourceAddress } from "./boot-address.ts";
import { refusedAs, Updating } from "./page-parts.tsx";
import { PartyPanel, useParties } from "./page-party.tsx";
import {
  everything,
  follow,
  isReadOnly,
  nobody,
  type PageProps,
  Panel,
  Pending,
  standing,
  useArrival,
  useBook,
  useDecision,
  useOpened,
  useStatusLine,
} from "./page-view.tsx";
import { SourceFilterBar, SourceRail } from "./rail-sources.tsx";
import { RefDecision } from "./ref.tsx";

const AttributeOrigins = lazy(() => import("./attribute-origins.tsx"));

/** How many deals still have nobody's answer about where they came from. */
function OriginsLeft({ api, onOpen }: { api: PageProps["api"]; onOpen: () => void }) {
  const { data, error } = useQuery({
    queryKey: [...everything, "origins"],
    queryFn: ({ signal }) => api.originReview(null, signal),
  });
  if (refusedAs(error) === "view_unavailable") return null;
  return (
    <button
      type="button"
      id="attributeOrigins"
      className="v2-btn v2-btn--secondary rmap-confirm"
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      Set who referred each deal {data && <span className="v2-count">{data.remaining}</span>}
    </button>
  );
}

export function RefPage({ api, here, refresh }: PageProps) {
  const readOnly = isReadOnly();
  const { turn, go } = here;
  const parties = useParties("ref", here, readSourceAddress);
  const { about, back, filters, filter, hrefOf } = parties;
  const again = () => void refresh();
  const book = useBook("ref", filters, api.refBook, here);
  const { subject, shown } = useDecision("ref", about, nobody, (source, _nobody, signal) =>
    api.refDecision(source, signal),
  );
  const [reviewing, openReview] = useOpened<"origins">(turn);
  useArrival(book.ready && (!about || !shown.isPending), here);
  useStatusLine(Math.max(book.updated, shown.dataUpdatedAt), book.rail.pages?.at(-1)?.total, "source", readOnly);
  const missing = book.missing || (!shown.data && refusedAs(shown.error) === "view_unavailable");
  if (missing)
    return (
      <Panel view="ref">
        <Updating name="Referrals" again={again} busy={book.rail.busy || shown.isFetching} />
      </Panel>
    );

  const rowHref = ({ party, kind }: SourceRow) => hrefOf({ kind: "party", id: party.id, context: kind });
  const { off, notice } = standing(shown, "source", readOnly, again);
  return (
    <PartyPanel
      view="ref"
      parties={parties}
      bar={<SourceFilterBar filters={filters} onFilter={filter} />}
      rail={
        <SourceRail
          book={{ ...book.rail, again }}
          filtered={parties.filtered}
          selected={parties.selected}
          lead={<OriginsLeft api={api} onOpen={() => openReview("origins")} />}
          hrefOf={rowHref}
          onOpen={(event, row) => follow(event, go, rowHref(row))}
          onClear={() => filter({})}
        />
      }
      headlineOf={async (source, signal) => {
        // Without a view in the address, each role opens on its own view and shows that view's answer.
        const own = !parties.named && source.context !== "contact";
        return (await (own ? api.recordDecision(source, signal) : api.refDecision(source, signal))).headline;
      }}
    >
      {about &&
        (shown.data ? (
          <RefDecision
            key={subject}
            api={api}
            kind={about.context}
            decision={shown.data}
            off={off}
            notice={notice}
            back={back}
            refresh={refresh}
          />
        ) : (
          <Pending
            noun="source"
            label="Source"
            back={back}
            failure={shown.error && parties.failure(shown.error, again, shown.isFetching)}
            onRestore={null}
          />
        ))}
      <Suspense>
        {reviewing && (
          <AttributeOrigins api={api} off={readOnly ? off : null} refresh={refresh} onClose={() => openReview(null)} />
        )}
      </Suspense>
    </PartyPanel>
  );
}
