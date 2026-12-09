import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageScroller, TOUCH_LAYOUT } from "../../../js/touch-layout.js";
import { mountRecordPanel } from "../record-panel";
import { BoardSnapshot, type SnapshotCount } from "./board-snapshot.tsx";
import { dealsAtAGlance } from "./deal-tiles";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);

async function readDeals(signal: AbortSignal) {
  // The board's own modules supply its rules, so Home counts exactly as the board does.
  const [{ createClient }, ...rules] = await Promise.all(
    ["./client.js", "./deal-items.js", "./deal-review-model.js", "./pipeline-model.js"].map(sibling),
  );
  const client = await createClient("live", { docContext: false });
  const board: unknown = await client.getBoard({ workspace: "team", signal });
  return dealsAtAGlance(board, Object.assign({}, ...rules));
}

export type HomeDealsData = Awaited<ReturnType<typeof readDeals>>;
export type AttentionDeal = HomeDealsData["attention"][number];

export function useHomeDeals(enabled: boolean) {
  const board = useQuery({
    enabled,
    queryKey: ["home-deals"],
    queryFn: ({ signal }) => readDeals(signal),
  });
  return { data: board.data, isError: board.isError, isPending: board.isPending };
}

const noAttention: readonly AttentionDeal[] = [];

/** The Deals board's counts as a card that opens Deals; it also hosts Home's side record panel. */
export function DealBoardSnapshot({
  data,
  unavailable,
  isPending,
  partner,
  controller,
  panelRef,
  readItem,
}: {
  data: HomeDealsData | undefined;
  unavailable: boolean;
  isPending: boolean;
  partner: string | null;
  controller: RefObject<ReturnType<typeof mountRecordPanel> | null>;
  panelRef: RefObject<HTMLDialogElement | null>;
  readItem(id: string, signal: AbortSignal): Promise<{ title: string; content: ReactNode } | null>;
}) {
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reopen = useRef<HTMLButtonElement>(null);
  const [evidence, setEvidence] = useState<{ target: HTMLElement; content: ReactNode } | null>(null);
  const rows = useRef<readonly AttentionDeal[]>(noAttention);
  const loaded = Boolean(data);
  useLayoutEffect(() => {
    rows.current = data?.attention ?? noAttention;
  }, [data]);
  useLayoutEffect(() => {
    const host = section.current;
    const dialog = panelRef.current;
    const reopenButton = reopen.current;
    const fallback = heading.current;
    if (!host || !dialog || !reopenButton || !fallback) return;
    if (!loaded && new URLSearchParams(location.search).get("beside")?.startsWith("deal:")) return;
    const modalList = () => document.querySelector<HTMLElement>(".home-move-list");
    const modalDetail = () => document.querySelector<HTMLElement>(".home-focus-host .v2-pane-body");
    const recordPanel = mountRecordPanel({
      host,
      panel: dialog,
      reopenButton,
      phone: matchMedia(TOUCH_LAYOUT),
      partner,
      hostFor: (url) => ({ key: url.pathname + url.search, besideKinds: ["deal", "home_item"] }),
      renderHost() {},
      capturePosition: () => ({
        folds: [],
        loadedExtent: rows.current.length,
        scroll: {
          attention: host.scrollTop,
          page: pageScroller().scrollTop,
          modalList: modalList()?.scrollTop ?? 0,
          modalDetail: modalDetail()?.scrollTop ?? 0,
        },
      }),
      restorePosition(position) {
        host.scrollTop = position.scroll.attention ?? 0;
        pageScroller().scrollTop = position.scroll.page ?? 0;
        const list = modalList();
        const detail = modalDetail();
        if (list) list.scrollTop = position.scroll.modalList ?? 0;
        if (detail) detail.scrollTop = position.scroll.modalDetail ?? 0;
      },
      focusTargets(returnKey) {
        const control = returnKey && document.getElementById(returnKey);
        return { control: control || null, row: null, heading: fallback };
      },
      editor: () => ({ kind: "clean" }),
      escapeOwned: () => false,
      async read({ parent, source }, { signal }) {
        if (parent.kind === "home_item" && !source) {
          const item = await readItem(parent.id, signal);
          if (!item) return { kind: "unavailable" };
          return {
            kind: "ready",
            title: item.title,
            render(body) {
              const target = document.createElement("div");
              body.append(target);
              setEvidence({ target, content: item.content });
              signal.addEventListener(
                "abort",
                () => setEvidence((current) => (current?.target === target ? null : current)),
                {
                  once: true,
                },
              );
            },
          };
        }
        const deal = !source && rows.current.find((row) => row.id === parent.id);
        if (!deal) return { kind: "unavailable" };
        return {
          kind: "ready",
          title: deal.name,
          render(body) {
            const reason = document.createElement("p");
            reason.textContent = deal.reason;
            const link = document.createElement("a");
            link.href = `/deals?deal=${encodeURIComponent(deal.id)}`;
            link.textContent = "Open deal";
            body.append(reason, link);
          },
        };
      },
    });
    controller.current = recordPanel;
    dialog.querySelector("header > button")?.addEventListener(
      "click",
      (event) => {
        const link = dialog.querySelector<HTMLAnchorElement>(".shared-record-panel-body > a");
        if (!link) return;
        event.stopImmediatePropagation();
        location.assign(link.href);
      },
      { capture: true },
    );
    return () => {
      controller.current = null;
      recordPanel.dispose();
    };
  }, [controller, loaded, panelRef, partner, readItem]);

  // The board's active, non-parked Local Deals from Research onward; Active is the other three's sum.
  const counts: SnapshotCount[] = data
    ? [
        ["Active", data.stages.active, "/deals?group=active"],
        ["Negotiating", data.stages.negotiating, "/deals?group=negotiating&column=negotiation"],
        ["Site Selection", data.stages.siteSelection, "/deals?group=site-selection&column=research"],
        ["Closing Soon", data.stages.closingSoon, "/deals?group=closing-soon&column=legal"],
      ]
    : [];

  return (
    <>
      <BoardSnapshot
        title="Deal Board"
        href="/deals"
        status={data ? null : unavailable ? "Deals unavailable." : isPending ? "Loading deals…" : null}
        note={data && unavailable ? "Counts may be out of date." : null}
        counts={counts}
        sectionRef={section}
        headingRef={heading}
      >
        <button type="button" hidden ref={reopen} onClick={() => void controller.current?.reopen()}>
          Reopen record
        </button>
      </BoardSnapshot>
      {evidence && createPortal(evidence.content, evidence.target)}
    </>
  );
}
