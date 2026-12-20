import { dom } from "../dom.ts";
import type { DemographicsCoreData } from "../portal/demographics-core.tsx";
import { type OwnershipPackage, ownershipChoices } from "../portal/ownership-model.ts";
import { applyBrand, brandMark, checkBrand } from "./brand.ts";
import {
  candidateLocality,
  candidateTitle,
  citationLabel,
  headlineFacts,
  offeringLabel,
  offers,
  propertyDetail,
  type WebsiteCandidate,
  type WebsiteCitation,
} from "./property-detail.ts";
import { locatorMap } from "./website-map.ts";

export type ReviewedView =
  | { kind: "demographics"; data: DemographicsCoreData }
  | { kind: "strategy"; data: OwnershipPackage; openProperty: (id: string) => void };
type ReviewedMount = { render(view: ReviewedView): void; unmount(): void };
type WebsiteViews = {
  demographics?: DemographicsCoreData;
  strategy?: OwnershipPackage;
  mount: (section: HTMLElement) => Promise<ReviewedMount>;
};
export type Website = {
  title: string;
  brand: unknown;
  candidates: readonly WebsiteCandidate[];
  assets: ReadonlyMap<string, string>;
  views?: WebsiteViews;
};
type View = "properties" | "demographics" | "strategy" | "sources";
type Filter = "all" | "sale" | "lease";

const viewLabels: Record<View, string> = {
  properties: "Properties",
  demographics: "Demographics",
  strategy: "Strategy",
  sources: "Sources",
};
const filters: [Filter, string][] = [
  ["all", "All"],
  ["sale", "For sale"],
  ["lease", "For lease"],
];

function reviewedViews({ candidates, views }: Website) {
  const demographics = views?.demographics;
  const hasDemographics =
    demographics &&
    [
      demographics.growth.geographies,
      demographics.age.geographies,
      demographics.median_income.geographies,
      demographics.income_bands.areas,
    ].some((rows) => rows.length > 0);
  const forSale = new Set(candidates.flatMap(({ id, offering }) => (offers(offering, "sale") ? [id] : [])));
  const strategy = views?.strategy && {
    ...views.strategy,
    properties: views.strategy.properties.filter(({ id }) => forSale.has(id)),
  };
  return {
    demographics: hasDemographics ? demographics : undefined,
    strategy: strategy && ownershipChoices(strategy).length > 0 ? strategy : undefined,
  };
}

export function citations(candidates: readonly WebsiteCandidate[]) {
  const labels = candidates.flatMap(({ facts }) =>
    Object.values(facts).flatMap((fact) => {
      if (!fact || fact.state === "unknown") return [];
      const sourced = fact.state === "sourced" ? [fact] : fact.choices;
      return sourced.flatMap(({ evidence }) =>
        evidence.map(({ provider, reportDate }: WebsiteCitation) => citationLabel({ provider, reportDate })),
      );
    }),
  );
  return [...new Set(labels)];
}

export function renderWebsite(host: HTMLElement, initial: Website) {
  const document = host.ownerDocument;
  const { el } = dom(document);
  const root = el("div", { class: "presentation-website" });
  const masthead = el("header", { class: "website-masthead" });
  const section = (view: View) => el("section", { "aria-label": viewLabels[view] });
  const sections: Record<View, HTMLElement> = {
    properties: section("properties"),
    demographics: section("demographics"),
    strategy: section("strategy"),
    sources: section("sources"),
  };
  const footer = el("footer", { class: "website-footer" });
  const dialog = el("dialog", { class: "website-detail", "aria-labelledby": "website-detail-title" });
  const roots = new Map<View, Promise<ReviewedMount>>();
  let website = initial;
  let view: View = "properties";
  let filter: Filter = "all";
  let opened: { id: string; opener: string } | undefined;
  let map: ReturnType<typeof locatorMap> | undefined;
  let disposed = false;

  function openers() {
    return [...root.querySelectorAll<HTMLElement>("[data-opener]")];
  }

  function fillDetail(candidate: WebsiteCandidate) {
    const close = el("button", { type: "button" }, "Close");
    close.addEventListener("click", () => dialog.close());
    dialog.replaceChildren(
      el("div", { class: "website-detail-bar" }, close),
      el("div", { class: "website-detail-body" }, propertyDetail(document, candidate, website.assets)),
    );
  }

  function openDetail(id: string, opener: string) {
    const candidate = website.candidates.find((candidate) => candidate.id === id);
    if (!candidate) return;
    opened = { id, opener };
    fillDetail(candidate);
    if (!dialog.open) dialog.showModal();
  }

  function bindOpeners() {
    for (const element of openers()) {
      const { candidate, opener } = element.dataset;
      if (candidate && opener) element.addEventListener("click", () => openDetail(candidate, opener));
    }
  }

  function applyFilter() {
    for (const element of openers()) {
      const candidate = website.candidates.find(({ id }) => id === element.dataset.candidate);
      const hidden = filter !== "all" && !!candidate && !offers(candidate.offering, filter);
      (element.closest<HTMLElement>("li[data-candidate]") ?? element).hidden = hidden;
    }
    for (const button of root.querySelectorAll<HTMLElement>("[data-filter]"))
      button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    map?.layout();
  }

  function card(candidate: WebsiteCandidate, number: number) {
    const photo = candidate.media.find(({ kind }) => kind === "photo");
    const src = photo && website.assets.get(photo.cropId);
    const title = candidateTitle(candidate);
    return el(
      "li",
      { class: "website-card", id: `website-candidate-${candidate.id}`, "data-candidate": candidate.id },
      el(
        "figure",
        { class: "website-photo" },
        src ? el("img", { src, alt: title, loading: "lazy" }) : el("span", null, "No approved photo"),
      ),
      el(
        "div",
        { class: "website-card-body" },
        el(
          "p",
          { class: "website-card-meta" },
          el("span", { class: "website-number" }, number),
          offeringLabel[candidate.offering],
        ),
        el(
          "h3",
          null,
          el(
            "button",
            { type: "button", "data-candidate": candidate.id, "data-opener": "card", "aria-haspopup": "dialog" },
            title,
          ),
        ),
        el("p", { class: "website-locality" }, candidateLocality(candidate)),
        headlineFacts(document, candidate),
      ),
    );
  }

  function properties() {
    const { candidates } = website;
    const sale = candidates.some(({ offering }) => offers(offering, "sale"));
    const lease = candidates.some(({ offering }) => offers(offering, "lease"));
    const mixed = sale && lease;
    if (!mixed) filter = "all";
    const heading = mixed || !candidates.length ? "Properties" : sale ? "Purchase options" : "Lease options";
    const choices = mixed
      ? el(
          "div",
          { role: "group", "aria-label": "Offering", class: "website-filters" },
          filters.map(([value, label]) => {
            const button = el("button", { type: "button", "data-filter": value }, label);
            button.addEventListener("click", () => {
              filter = value;
              applyFilter();
            });
            return button;
          }),
        )
      : null;
    map?.dispose();
    const numbered = candidates.map((candidate, index) => ({ candidate, number: index + 1 }));
    const pinned = numbered.flatMap(({ candidate, number }) =>
      candidate.locator
        ? [{ id: candidate.id, number, title: candidateTitle(candidate), point: candidate.locator.point }]
        : [],
    );
    map = candidates.length
      ? locatorMap(
          document,
          pinned,
          candidates.filter(({ locator }) => !locator).map((candidate) => ({ title: candidateTitle(candidate) })),
          candidates.some(({ locator }) => locator?.precision === "approximate"),
        )
      : undefined;
    sections.properties.replaceChildren(
      el("div", { class: "website-section-head" }, el("h2", null, heading), choices),
      ...(candidates.length
        ? [
            map?.figure ?? "",
            el(
              "ol",
              { class: "website-cards" },
              numbered.map(({ candidate, number }) => card(candidate, number)),
            ),
          ]
        : [el("p", null, "No properties staged.")]),
    );
  }

  function reviewedView(target: "demographics" | "strategy"): ReviewedView | undefined {
    const { demographics, strategy } = reviewedViews(website);
    if (target === "demographics") return demographics && { kind: target, data: demographics };
    return strategy && { kind: target, data: strategy, openProperty: (id) => openDetail(id, "card") };
  }

  function renderReviewed(target: "demographics" | "strategy", mount = false) {
    let mounted = roots.get(target);
    const views = website.views;
    if (!views || (!mounted && !mount)) return;
    if (!mounted) {
      mounted = views.mount(sections[target]);
      roots.set(target, mounted);
    }
    void mounted.then((root) => {
      const next = reviewedView(target);
      if (next && !disposed) root.render(next);
    });
  }

  function showView(next: View) {
    view = next;
    for (const [name, section] of Object.entries(sections)) section.hidden = name !== view;
    for (const button of masthead.querySelectorAll<HTMLElement>("[data-view]")) {
      if (button.dataset.view === view) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    if (view === "demographics" || view === "strategy") renderReviewed(view, true);
    if (view === "properties") map?.layout();
  }

  function render() {
    const brand = checkBrand(website.brand);
    applyBrand(root, brand);
    const optional = reviewedViews(website);
    const available: View[] = [
      "properties",
      ...(optional.demographics ? (["demographics"] as const) : []),
      ...(optional.strategy ? (["strategy"] as const) : []),
      "sources",
    ];
    masthead.replaceChildren(
      brandMark(document, brand, website.assets) ?? "",
      el("h1", null, website.title),
      el(
        "nav",
        { "aria-label": "Website sections" },
        available.map((name) => {
          const button = el("button", { type: "button", "data-view": name }, viewLabels[name]);
          button.addEventListener("click", () => showView(name));
          return button;
        }),
      ),
    );
    properties();
    const sources = citations(website.candidates);
    sections.sources.replaceChildren(
      el("h2", null, "Sources"),
      sources.length
        ? el(
            "ul",
            { class: "website-sources" },
            sources.map((label) => el("li", null, label)),
          )
        : el("p", null, "No sources cited."),
    );
    footer.replaceChildren(
      brand?.disclosure ? el("p", null, brand.disclosure) : "",
      el("p", null, "Hosted on DoctorCRE"),
    );
    bindOpeners();
    applyFilter();
    renderReviewed("demographics");
    renderReviewed("strategy");
    showView(available.includes(view) ? view : "properties");
    const candidate = opened && website.candidates.find(({ id }) => id === opened?.id);
    if (candidate) fillDetail(candidate);
    else if (opened) {
      opened = undefined;
      dialog.replaceChildren();
      dialog.close();
    }
  }

  dialog.addEventListener("close", () => {
    const closed = opened;
    opened = undefined;
    const target =
      closed && openers().find(({ dataset }) => dataset.candidate === closed.id && dataset.opener === closed.opener);
    dialog.replaceChildren();
    target?.focus();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  root.append(masthead, el("main", null, Object.values(sections)), footer, dialog);
  host.append(root);
  render();

  return {
    update(next: Website) {
      website = next;
      render();
    },
    dispose() {
      disposed = true;
      map?.dispose();
      for (const mounted of roots.values()) void mounted.then((root) => root.unmount());
      if (dialog.open) dialog.close();
      root.remove();
    },
  };
}
