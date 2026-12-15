import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageScroller, TOUCH_LAYOUT } from "../../../js/touch-layout.js";
import { mountRecordPanel } from "../record-panel";

export function HomeEvidencePanel({
  hostRef,
  reopenRef,
  partner,
  controller,
  readItem,
}: {
  hostRef: RefObject<HTMLElement | null>;
  reopenRef: RefObject<HTMLButtonElement | null>;
  partner: string | null;
  controller: RefObject<ReturnType<typeof mountRecordPanel> | null>;
  readItem(id: string, signal: AbortSignal): Promise<{ title: string; content: ReactNode } | null>;
}) {
  const panelRef = useRef<HTMLDialogElement>(null);
  const [evidence, setEvidence] = useState<{ target: HTMLElement; content: ReactNode } | null>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    const dialog = panelRef.current;
    const reopenButton = reopenRef.current;
    if (!host || !dialog || !reopenButton) return;
    const modalList = () => host.querySelector<HTMLElement>(".home-queue");
    const modalDetail = () => host.querySelector<HTMLElement>(".home-focus");
    const recordPanel = mountRecordPanel({
      host,
      panel: dialog,
      reopenButton,
      phone: matchMedia(TOUCH_LAYOUT),
      partner,
      hostFor: (url) => ({ key: url.pathname + url.search, besideKinds: ["home_item"] }),
      renderHost() {},
      capturePosition: () => ({
        folds: [],
        loadedExtent: 0,
        scroll: {
          page: pageScroller().scrollTop,
          modalList: modalList()?.scrollTop ?? 0,
          modalDetail: modalDetail()?.scrollTop ?? 0,
        },
      }),
      restorePosition(position) {
        pageScroller().scrollTop = position.scroll.page ?? 0;
        const list = modalList();
        const detail = modalDetail();
        if (list) list.scrollTop = position.scroll.modalList ?? 0;
        if (detail) detail.scrollTop = position.scroll.modalDetail ?? 0;
      },
      focusTargets(returnKey) {
        const control = returnKey && document.getElementById(returnKey);
        return {
          control: control || null,
          row: null,
          heading: host.querySelector<HTMLElement>(".home-band h2") ?? reopenButton,
        };
      },
      editor: () => ({ kind: "clean" }),
      escapeOwned: () => false,
      async read({ parent, source }, { signal }) {
        if (parent.kind !== "home_item" || source) return { kind: "unavailable" };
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
              { once: true },
            );
          },
        };
      },
    });
    controller.current = recordPanel;
    return () => {
      controller.current = null;
      recordPanel.dispose();
    };
  }, [controller, hostRef, partner, readItem, reopenRef]);

  return (
    <>
      <dialog ref={panelRef} className="shared-record-panel home-deal-record" />
      {evidence && createPortal(evidence.content, evidence.target)}
    </>
  );
}
