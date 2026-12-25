import { useQuery } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense } from "react";
import type { Exclusions, PartySubject } from "../../../../shared/relationships-core-wire.ts";
import type { IntroBody, IntroBookRow } from "../../../../shared/relationships-intro-wire.ts";
import { readTargetAddress } from "./boot-address.ts";
import type { HandoffProps } from "./client.ts";
import { IntroDecision } from "./intro.tsx";
import { connectorsOf } from "./intro-options.tsx";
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
import { TargetFilterBar, TargetRail } from "./rail-targets.tsx";

const Handoff = lazy(() => import("./handoff.tsx"));
const Review = lazy(() => import("./review.tsx"));

type About = HandoffProps["about"];

/** The same ask or permission as the page shows it now, so a sheet saves against the latest version. */
function latest(about: About, body: IntroBody | undefined): About {
  if (!body) return about;
  if (about.kind === "ask") {
    const connector = connectorsOf(body).find((one) => one.connector.id === about.connector.connector.id);
    return connector ? { ...about, connector } : about;
  }
  if (about.kind === "answer") {
    const ask = [...body.open_asks, ...connectorsOf(body).flatMap(({ open_ask }) => open_ask ?? [])].find(
      ({ id }) => id === about.ask.id,
    );
    return ask ? { ...about, ask } : about;
  }
  const permission = body.permissions.find(({ id }) => id === about.permission.id);
  return permission ? { ...about, permission } : about;
}

/** How many introductions found in either partner's mail still wait for a yes or no. */
function ToConfirm({ api, onOpen }: { api: PageProps["api"]; onOpen: () => void }) {
  const { data, error } = useQuery({
    queryKey: [...everything, "claims"],
    queryFn: ({ signal }) => api.claimReview(null, signal),
  });
  if (refusedAs(error) === "view_unavailable") return null;
  return (
    <button
      type="button"
      id="toConfirm"
      className="v2-btn v2-btn--secondary rmap-confirm"
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      To confirm {data && <span className="v2-count">{data.remaining}</span>}
    </button>
  );
}

const useTarget = (api: PageProps["api"], about: PartySubject | null, excluded: Exclusions) =>
  useDecision("intro", about, excluded, api.introDecision);

function TargetPane({
  reading: { narrowed, full, shown },
  again,
  failure,
  ...props
}: {
  reading: ReturnType<typeof useTarget>;
  again: () => void;
  failure: (error: Error, retry: () => void, busy: boolean) => ReactNode;
} & Pick<
  Parameters<typeof IntroDecision>[0],
  "api" | "kind" | "excluded" | "off" | "notice" | "back" | "onExclude" | "onHandoff" | "onReview"
>) {
  if (!shown.data)
    return (
      <Pending
        noun="target"
        label="Target"
        back={props.back}
        failure={shown.error && failure(shown.error, again, shown.isFetching)}
        onRestore={narrowed ? () => props.onExclude(nobody) : null}
      />
    );
  return <IntroDecision {...props} decision={shown.data} full={full} busy={shown.isPlaceholderData} />;
}

export function IntroPage({ api, here, refresh }: PageProps) {
  const readOnly = isReadOnly();
  const { excluded, turn, go } = here;
  const parties = useParties("intro", here, readTargetAddress);
  const { about, filters, filter, hrefOf } = parties;
  const again = () => void refresh();
  const book = useBook("intro", filters, api.introBook, here);
  const reading = useTarget(api, about, excluded);
  const { shown } = reading;
  const [sheet, openSheet] = useOpened<"review" | About>(turn);
  useArrival(book.ready && (!about || !(shown.isPending || shown.isPlaceholderData)), here);
  useStatusLine(Math.max(book.updated, shown.dataUpdatedAt), book.rail.pages?.at(-1)?.total, "target", readOnly);
  const missing = book.missing || (!shown.data && refusedAs(shown.error) === "view_unavailable");
  if (missing)
    return (
      <Panel view="intro">
        <Updating name="Introductions" again={again} busy={book.rail.busy || shown.isFetching} />
      </Panel>
    );

  const rowHref = ({ target, kind }: IntroBookRow) => hrefOf({ kind: "party", id: target.id, context: kind });
  const { off, notice } = standing(shown, "target", readOnly, again);
  const sheetProps = { api, off, refresh, onClose: () => openSheet(null) };
  return (
    <PartyPanel
      view="intro"
      parties={parties}
      bar={<TargetFilterBar filters={filters} onFilter={filter} />}
      rail={
        <TargetRail
          book={{ ...book.rail, again }}
          filtered={parties.filtered}
          selected={parties.selected}
          lead={<ToConfirm api={api} onOpen={() => openSheet("review")} />}
          hrefOf={rowHref}
          onOpen={(event, row) => follow(event, go, rowHref(row))}
          onClear={() => filter({})}
        />
      }
      headlineOf={async (to, signal) => (await api.introDecision(to, nobody, signal)).headline}
    >
      {about && (
        <TargetPane
          key={reading.subject}
          api={api}
          kind={about.context}
          reading={reading}
          excluded={excluded}
          off={off}
          notice={notice}
          back={parties.back}
          again={again}
          failure={parties.failure}
          onExclude={here.exclude}
          onHandoff={openSheet}
          onReview={() => openSheet("review")}
        />
      )}
      <Suspense>
        {sheet === "review" && <Review {...sheetProps} off={readOnly ? off : null} />}
        {sheet && sheet !== "review" && <Handoff {...sheetProps} about={latest(sheet, shown.data?.body)} />}
      </Suspense>
    </PartyPanel>
  );
}
