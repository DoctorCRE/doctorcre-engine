import { type Child, dom } from "./dom.ts";
import { pane, sheet } from "./primitives/index.ts";
import { mountFiledIntroductions } from "./relationship-pane-introductions.ts";

type Dated = { iso: string; text: string };
type RelationshipConnectionView = {
  id: string;
  name: string;
  meta: string;
  date?: Dated;
  evidence: readonly { id: string; excerpt: string; detail?: string }[];
};
type RelationshipRecordView = {
  kind: string;
  name: string;
  open?: { href: string; label: string };
  facts: readonly { label: string; value: string }[];
  linked?:
    | { kind: "step"; lead: string; text: string; origin?: string }
    | { kind: "note"; author?: string; date?: Dated; text: string };
  hold: boolean;
  summary?: { short: string; full?: string };
  offers: readonly { id: string; route: string }[];
  filedIntroductions?: boolean;
  connections: readonly RelationshipConnectionView[];
};
type PaneHandlers = {
  host: HTMLElement;
  onSelect(id: string): void;
  onClose(): void;
  onReviewIntroduction(id: string): void;
  onConfirmFiledIntroduction(id: string, version: string): Promise<boolean>;
  onReadAgain(): void;
};

const PAGE_SIZE = 20;

function nearest(keys: readonly string[], anchor: { key: string; index: number }) {
  const match = keys.indexOf(anchor.key);
  return match < 0 ? Math.min(anchor.index, keys.length - 1) : match;
}

/**
 * The selected record beside the map, or in a bottom sheet on a phone: its facts and its connections as a list,
 * so every record on the map is reachable from the keyboard.
 */
export function mountRelationshipPane({
  host,
  onSelect,
  onClose,
  onReviewIntroduction,
  onConfirmFiledIntroduction,
  onReadAgain,
}: PaneHandlers) {
  const document = host.ownerDocument;
  const { el } = dom(document);
  const content = el("div", { class: "rel-detail" });
  const filedIntroductions = mountFiledIntroductions(document, onConfirmFiledIntroduction);
  let record: RelationshipRecordView | null = null;
  let shown: HTMLElement | null = null;
  let eyebrowEl: HTMLElement | null = null;
  let titleEl: HTMLElement | null = null;
  let key = "";
  let visible = PAGE_SIZE;
  let readFailed = false;
  let touch = false;

  function close() {
    if (!shown) return;
    const closing = shown;
    shown = null;
    eyebrowEl = null;
    titleEl = null;
    filedIntroductions.show("");
    if (closing instanceof HTMLDialogElement && closing.open) closing.close();
    host.replaceChildren();
    host.hidden = true;
    onClose();
  }

  function mount() {
    const view = (touch ? sheet : pane)({
      record: { eyebrow: "", title: "", facts: [], renderDetails: (body) => body.append(content) },
      docTab: false,
      onClose: () => {
        if (shown === view) close();
      },
    });
    view.id = "networkDetail";
    view.classList.add("relationship-detail");
    eyebrowEl = view.querySelector<HTMLElement>(".v2-pane-eyebrow");
    titleEl = view.querySelector<HTMLElement>(".v2-pane-title");
    const closeButton = view.querySelector(".v2-pane-band")?.lastElementChild;
    if (titleEl) {
      titleEl.id = "relationshipTitle";
      titleEl.tabIndex = -1;
    }
    if (closeButton instanceof HTMLElement) {
      closeButton.id = "networkDetailClose";
      closeButton.dataset.cardKey = "close";
      closeButton.setAttribute("aria-label", "Close relationship");
      closeButton.before(
        el("a", { class: "v2-btn v2-btn--quiet", id: "networkDetailOpen", "data-card-key": "record", hidden: true }),
      );
    }
    shown = view;
    host.hidden = false;
    host.replaceChildren(view);
    if (view instanceof HTMLDialogElement) view.showModal();
    return view;
  }

  function connection(item: RelationshipConnectionView) {
    const detailed = item.evidence.filter(({ detail }) => Boolean(detail));
    const separateEvidence = detailed.length > 1 || (detailed.length === 1 && item.evidence.length > 1);
    return el(
      "li",
      { class: "rel-connection" },
      el(
        "button",
        {
          type: "button",
          class: "v2-row rel-connection-btn",
          "data-open-node": item.id,
          "data-card-key": `connection:${item.id}`,
        },
        el("span", { class: "v2-row-title" }, item.name),
        el("span", { class: "v2-row-meta" }, item.meta),
        item.date ? el("time", { datetime: item.date.iso }, item.date.text) : "",
        separateEvidence
          ? ""
          : item.evidence.map(({ excerpt }) =>
              excerpt ? el("span", { class: "rel-connection-excerpt" }, excerpt) : "",
            ),
      ),
      separateEvidence
        ? item.evidence.map(({ id, excerpt, detail }) => [
            excerpt ? el("p", null, excerpt) : "",
            detail
              ? el(
                  "details",
                  { "data-entry": id },
                  el("summary", { "data-card-key": `detail:${id}` }, "Details"),
                  el("p", null, detail),
                )
              : "",
          ])
        : detailed.map(({ id, detail }) =>
            el(
              "details",
              { "data-entry": id },
              el("summary", { "data-card-key": `detail:${id}` }, "Details"),
              el("p", null, detail),
            ),
          ),
    );
  }

  function linkedEntry(linked: RelationshipRecordView["linked"]): Child {
    if (!linked) return "";
    if (linked.kind === "step") {
      return el(
        "p",
        { class: "rel-linked", tabindex: "-1", "data-linked-entry": "", "data-card-key": "next-step" },
        el("strong", null, `${linked.lead}:`),
        ` ${linked.text}`,
        linked.origin ? el("small", null, ` · ${linked.origin}`) : "",
      );
    }
    return el(
      "article",
      { class: "rel-linked", tabindex: "-1", "data-linked-entry": "", "data-card-key": "note" },
      el("span", null, linked.author ? `Note · ${linked.author}` : "Note"),
      linked.date ? el("time", { datetime: linked.date.iso }, linked.date.text) : "",
      el("p", null, linked.text),
    );
  }

  function section(id: string, heading: string, count: string, ...children: Child[]) {
    return el(
      "section",
      { class: "rel-detail-section", "aria-labelledby": id },
      el("h3", { id }, heading, count ? [" ", el("span", { class: "v2-count" }, count)] : ""),
      ...children,
    );
  }

  function paintBand(view: HTMLElement, shownRecord: RelationshipRecordView) {
    view.setAttribute("aria-label", shownRecord.name);
    const open = view.querySelector<HTMLAnchorElement>("#networkDetailOpen");
    if (eyebrowEl) eyebrowEl.textContent = shownRecord.kind;
    if (titleEl) titleEl.textContent = shownRecord.name;
    if (open) {
      open.hidden = !shownRecord.open;
      open.href = shownRecord.open?.href ?? "";
      open.textContent = shownRecord.open?.label ?? "";
    }
  }

  function lead(current: RelationshipRecordView) {
    const { summary } = current;
    return el(
      "div",
      { class: "rel-detail-lead" },
      current.facts.length
        ? el(
            "dl",
            { class: "v2-pane-facts" },
            current.facts.map(({ label, value }) => [el("dt", null, label), el("dd", null, value)]),
          )
        : "",
      linkedEntry(current.linked),
      current.hold ? el("span", { class: "v2-tag", "data-status": "hold" }, "Contact hold") : "",
      summary ? el("p", { class: "rel-summary" }, summary.short) : "",
      summary?.full
        ? el(
            "details",
            { "data-entry": "summary" },
            el("summary", { "data-card-key": "summary" }, "Details"),
            el("p", null, summary.full),
          )
        : "",
    );
  }

  function routeSegments(route: string): Child[] {
    const parts = route.split(" → ");
    return parts.flatMap((part, index) => [
      index ? " " : "",
      el("span", { class: "rel-route-hop" }, index < parts.length - 1 ? `${part} →` : part),
    ]);
  }

  function offerSection(offers: RelationshipRecordView["offers"]) {
    return offers.length
      ? section(
          "relationshipOffers",
          "Introductions on offer",
          String(offers.length),
          el(
            "ul",
            { class: "rel-connections rel-offers" },
            offers.map((offer) =>
              el(
                "li",
                null,
                el(
                  "button",
                  {
                    type: "button",
                    class: "v2-row rel-offer-row",
                    "data-review-introduction": offer.id,
                    "data-card-key": `introduction:${offer.id}`,
                  },
                  el("span", { class: "v2-row-title" }, "Review introduction"),
                  el("span", { class: "v2-row-meta" }, ...routeSegments(offer.route)),
                ),
              ),
            ),
          ),
        )
      : "";
  }

  function connectionSection(connections: readonly RelationshipConnectionView[]) {
    return section(
      "relationshipConnections",
      "Connections",
      readFailed && !connections.length ? "" : String(connections.length),
      readFailed
        ? el(
            "p",
            { class: "rel-detail-notice", role: "status" },
            "Connections temporarily unavailable. ",
            el(
              "button",
              {
                type: "button",
                class: "v2-btn v2-btn--secondary",
                "data-read-again": "",
                "data-card-key": "read-again",
              },
              "Retry",
            ),
          )
        : "",
      !readFailed && !connections.length ? el("p", { class: "rel-empty" }, "No connections recorded") : "",
      connections.length ? el("ul", { class: "rel-connections" }, connections.slice(0, visible).map(connection)) : "",
      connections.length > visible
        ? el(
            "button",
            {
              type: "button",
              class: "v2-btn v2-btn--secondary",
              "data-more-connections": "",
              "data-card-key": "more-connections",
            },
            "Show more",
          )
        : "",
    );
  }

  function paint() {
    if (!record) {
      close();
      return;
    }
    const view = shown ?? mount();
    const active = document.activeElement;
    const items = () => [...view.querySelectorAll<HTMLElement>("[data-card-key]")];
    const anchor =
      active instanceof HTMLElement && content.contains(active)
        ? { key: active.dataset.cardKey ?? "", index: items().indexOf(active) }
        : null;
    const expanded = new Set(
      [...content.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.dataset.entry),
    );
    paintBand(view, record);
    filedIntroductions.show(record.filedIntroductions ? key : "");
    content.replaceChildren(
      lead(record),
      filedIntroductions.element,
      offerSection(record.offers),
      connectionSection(record.connections),
    );
    for (const details of content.querySelectorAll<HTMLDetailsElement>("details"))
      details.open = expanded.has(details.dataset.entry);
    if (anchor && !active?.isConnected) {
      const remaining = items();
      const target =
        remaining[
          nearest(
            remaining.map((item) => item.dataset.cardKey ?? ""),
            anchor,
          )
        ];
      (target ?? view.querySelector<HTMLElement>(".v2-pane-title"))?.focus({ preventScroll: true });
    }
  }

  content.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button") : null;
    if (!target) return;
    const { openNode, reviewIntroduction } = target.dataset;
    if (openNode) {
      onSelect(openNode);
      shown?.querySelector<HTMLElement>(".v2-pane-title")?.focus();
    } else if (reviewIntroduction) onReviewIntroduction(reviewIntroduction);
    else if (target.hasAttribute("data-read-again")) onReadAgain();
    else if (target.hasAttribute("data-more-connections")) {
      const first = visible;
      visible += PAGE_SIZE;
      paint();
      content.querySelectorAll<HTMLElement>("[data-open-node]")[first]?.focus();
    }
  });

  return {
    get open() {
      return Boolean(shown);
    },
    /** Shows one record; `id` names it, so the same record keeps its expanded connections across refreshes. */
    show(next: RelationshipRecordView, id: string, options: { touch: boolean }) {
      if (shown && options.touch !== touch) close();
      touch = options.touch;
      if (key !== id) visible = PAGE_SIZE;
      key = id;
      record = next;
      paint();
    },
    update(next: RelationshipRecordView | null) {
      readFailed = false;
      record = next;
      if (shown) {
        paint();
        filedIntroductions.refresh();
      }
    },
    showReadError() {
      if (readFailed) return;
      readFailed = true;
      if (shown) paint();
    },
    focusEntry() {
      (
        shown?.querySelector<HTMLElement>("[data-linked-entry]") ?? shown?.querySelector<HTMLElement>(".v2-pane-title")
      )?.focus();
    },
    close,
  };
}
