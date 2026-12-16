import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import type { Candidate, PresentationCommand } from "../../shared/presentation-wire.ts";
import { type ReviewedView, renderWebsite, type Website } from "../src/ui/presentation/website.ts";
import { mountWebsitePreview, websiteFromDraft } from "../src/ui/presentation/website-preview.ts";
import { createPresentationWorkspace } from "../src/ui/presentation/workspace.ts";
import {
  ids,
  leaseCandidate,
  mixedCandidate,
  practiceBrand,
  presentationOf,
  saleCandidate,
  unpinnedCandidate,
} from "./presentation-website-fixtures.ts";

function page() {
  const { window } = new JSDOM("<!doctype html><body></body>");
  window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
    this.querySelector("button")?.focus();
  };
  window.HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.removeAttribute("open");
    this.dispatchEvent(new window.Event("close"));
  };
  const host = window.document.createElement("div");
  window.document.body.append(host);
  return { window, host };
}

const logoUrl = "/brand/logo.png";
const photoUrl = `/crops/${ids.photo}`;
function websiteOf(candidates: Candidate[], extra: Partial<Website> = {}): Website {
  return {
    title: "Example Clinic search",
    brand: practiceBrand,
    candidates: websiteFromDraft(presentationOf(candidates)),
    assets: new Map([
      [ids.logo, logoUrl],
      [ids.photo, photoUrl],
      [ids.heldPhoto, `/crops/${ids.heldPhoto}`],
    ]),
    ...extra,
  };
}

function text(element: Node | null | undefined): string {
  if (!element) return "";
  if (element.nodeType === 3) return element.textContent?.trim() ?? "";
  return [...element.childNodes].map(text).filter(Boolean).join(" ").replace(/\s+/g, " ");
}
const cards = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("li[data-candidate]")];
const markers = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('button[data-opener="marker"]')];
const navigation = (host: HTMLElement) =>
  [...host.querySelectorAll('nav[aria-label="Website sections"] button')].map(text);

test("sale-only, lease-only and mixed websites show their own actions and basis-specific values", () => {
  const sale = page();
  renderWebsite(sale.host, websiteOf([saleCandidate]));
  assert.equal(text(sale.host.querySelector("h2")), "Purchase options");
  assert.equal(sale.host.querySelector('[aria-label="Offering"]'), null);
  assert.match(text(cards(sale.host)[0]), /Sale price \$1,250,000/);
  assert.match(text(cards(sale.host)[0]), /Building area 6,400 SF/);
  assert.doesNotMatch(text(sale.host), /Lease rate/);

  const lease = page();
  renderWebsite(lease.host, websiteOf([leaseCandidate]));
  assert.equal(text(lease.host.querySelector("h2")), "Lease options");
  assert.match(text(cards(lease.host)[0]), /Lease rate \$28\.50–\$31 \/ SF \/ year · NNN/);
  assert.match(text(cards(lease.host)[0]), /Offered area 2,150 SF/);
  assert.doesNotMatch(text(lease.host), /Sale price/);

  const mixed = page();
  renderWebsite(mixed.host, websiteOf([saleCandidate, leaseCandidate, mixedCandidate]));
  assert.equal(text(mixed.host.querySelector("h2")), "Properties");
  const filters = [...mixed.host.querySelectorAll<HTMLButtonElement>('[aria-label="Offering"] button')];
  assert.deepEqual(filters.map(text), ["All", "For sale", "For lease"]);
  assert.match(text(cards(mixed.host)[2]), /Sale price \$2,400,000.*Lease rate \$3,200 \/ month · All-in/);
  filters[2]?.click();
  const visible = (elements: HTMLElement[]) => elements.filter((element) => !element.hidden);
  assert.deepEqual(
    visible(cards(mixed.host)).map((card) => card.dataset.candidate),
    [ids.leaseOnly, ids.both],
  );
  assert.deepEqual(
    visible(markers(mixed.host)).map((marker) => marker.dataset.candidate),
    [ids.leaseOnly, ids.both],
  );
  assert.equal(filters[2]?.getAttribute("aria-pressed"), "true");
  assert.equal(mixed.host.querySelectorAll(".website-stems line").length, 2);
});

test("unknown facts, source conflicts and missing assets render valid fallbacks", () => {
  const { host } = page();
  renderWebsite(host, websiteOf([saleCandidate, leaseCandidate], { assets: new Map() }));
  assert.equal(host.querySelector("img"), null);
  assert.equal(text(host.querySelector(".website-brand")), "Example Practice Advisors");
  assert.equal(text(cards(host)[0]?.querySelector("figure")), "No approved photo");

  host.querySelector<HTMLButtonElement>(`[data-candidate="${ids.saleOnly}"][data-opener="card"]`)?.click();
  const detail = host.ownerDocument.querySelector("dialog");
  assert.match(text(detail), /Year built Not reported/);
  assert.match(
    text(detail),
    /Market value Sources differ \$1,100,000 · 2026 tax year Example County Appraisal · Jan 1, 2026 \$1,180,000 · 2026 tax year Example Listings · Nov 2, 2026 · Page 3/,
  );
  assert.match(text(detail), /Sale price \$1,250,000 Example Listings · Nov 2, 2026 · Page 2/);

  const unchecked = page();
  renderWebsite(
    unchecked.host,
    websiteOf([{ ...unpinnedCandidate, facts: {} }], { brand: { ...practiceBrand, primaryColor: "red" } }),
  );
  assert.equal(unchecked.host.querySelector(".website-brand"), null);
  assert.equal(unchecked.host.querySelector<HTMLElement>(".presentation-website")?.getAttribute("style"), null);
  assert.match(text(cards(unchecked.host)[0]), /Lease rate Not reported/);
  assert.match(text(unchecked.host.querySelector("footer")), /Hosted on DoctorCRE/);
});

test("Demographics and Strategy appear only with applicable reviewed data", async () => {
  const plain = page();
  renderWebsite(plain.host, websiteOf([saleCandidate, leaseCandidate]));
  assert.deepEqual(navigation(plain.host), ["Properties", "Sources"]);

  const demographics = {
    growth: { area_label: "", tiles: [], geographies: [], reach_note: "", source: [] },
    age: { geographies: [] },
    median_income: { geographies: [], households_note: "" },
    income_bands: { thresholds: [], areas: [], notes: [] },
    methodology: [],
  };
  const ownership = {
    program: { min_share: 0.3, min_sf: 1000 },
    defaults: {
      financed_pct: 80,
      rate: 6.5,
      years: 25,
      rent_psf: 30,
      collection_pct: 95,
      buildout_psf: 90,
      lease_up_months: 12,
      appreciation_pct: 3,
      ti_options: [40],
    },
    default_property: ids.saleOnly,
    copy: { intro: "Illustration", benefits: [], notes: [], methods: [] },
  };
  const strategyProperty = (id: string) => ({
    id,
    number: 1,
    address: "100 Example Way",
    role: "candidate" as const,
    summary: "Reviewed",
    ownership: {
      total_sf: 6400,
      asking_price: 1_250_000,
      tenure: "Fee simple",
      offering: "Whole building",
      contiguous_sf: 6400,
    },
  });
  let rendered = (_view: ReviewedView) => {};
  const mount = async () => ({ render: (view: ReviewedView) => rendered(view), unmount() {} });
  const nextRender = () =>
    new Promise<ReviewedView>((resolve) => {
      rendered = resolve;
    });
  const empty = page();
  renderWebsite(
    empty.host,
    websiteOf([leaseCandidate], {
      views: { demographics, strategy: { properties: [strategyProperty(ids.leaseOnly)], ownership }, mount },
    }),
  );
  assert.deepEqual(navigation(empty.host), ["Properties", "Sources"]);
  const leasehold = page();
  const unownable = {
    ...strategyProperty(ids.saleOnly),
    ownership: { ...strategyProperty(ids.saleOnly).ownership, tenure: "Leasehold" },
  };
  renderWebsite(
    leasehold.host,
    websiteOf([saleCandidate], { views: { strategy: { properties: [unownable], ownership }, mount } }),
  );
  assert.deepEqual(navigation(leasehold.host), ["Properties", "Sources"]);

  const reviewed = page();
  const geography = {
    name: "Sample County",
    series: [{ label: "2020", value: 1000, kind: "census" as const }],
    source_url: "https://example.test/census",
  };
  renderWebsite(
    reviewed.host,
    websiteOf([saleCandidate, leaseCandidate], {
      views: {
        demographics: { ...demographics, growth: { ...demographics.growth, geographies: [geography] } },
        strategy: { properties: [strategyProperty(ids.saleOnly)], ownership },
        mount,
      },
    }),
  );
  assert.deepEqual(navigation(reviewed.host), ["Properties", "Demographics", "Strategy", "Sources"]);
  const open = (label: string) =>
    [...reviewed.host.querySelectorAll<HTMLButtonElement>("nav button")]
      .find((button) => text(button) === label)
      ?.click();
  const strategyRender = nextRender();
  open("Strategy");
  const strategy = await strategyRender;
  assert.equal(strategy?.kind, "strategy");
  assert.deepEqual(strategy?.kind === "strategy" && strategy.data.properties.map(({ id }) => id), [ids.saleOnly]);
  if (strategy?.kind === "strategy") strategy.openProperty(ids.saleOnly);
  assert.equal(text(reviewed.window.document.querySelector("dialog h2")), "100 Example Way");
  const demographicsRender = nextRender();
  open("Demographics");
  assert.equal((await demographicsRender).kind, "demographics");
});

test("cards and markers open the same candidate and return focus to the control that opened it", () => {
  const { window, host } = page();
  renderWebsite(host, websiteOf([saleCandidate, leaseCandidate, unpinnedCandidate]));
  assert.deepEqual(
    markers(host).map((marker) => [marker.dataset.candidate, text(marker)]),
    [
      [ids.saleOnly, "1"],
      [ids.leaseOnly, "2"],
    ],
  );
  assert.match(text(host.querySelector("figure.website-map")), /400 Demo Road · Location not verified/);
  const dialog = window.document.querySelector("dialog");
  for (const opener of ["card", "marker"]) {
    const button = host.querySelector<HTMLButtonElement>(
      `[data-candidate="${ids.leaseOnly}"][data-opener="${opener}"]`,
    );
    assert.equal(button?.tagName, "BUTTON");
    button?.focus();
    button?.click();
    assert.equal(dialog?.open, true);
    assert.equal(text(dialog?.querySelector("h2")), "200 Sample Parkway, Suite 210");
    assert.match(text(dialog), /Ground-floor suite beside the main entrance\./);
    [...(dialog?.querySelectorAll("button") ?? [])].find((close) => text(close) === "Close")?.click();
    assert.equal(dialog?.open, false);
    assert.equal(window.document.activeElement, button);
  }
});

test("user text renders as escaped text", () => {
  const hostile = '<img src=x onerror="alert(1)"><style>body{display:none}</style>';
  const { host } = page();
  renderWebsite(
    host,
    websiteOf(
      [
        {
          ...unpinnedCandidate,
          identity: { address: { street: hostile } },
          websiteNote: hostile,
          facts: {
            use: {
              state: "sourced",
              value: hostile,
              evidence: [{ kind: "partner", rowKey: "a", attestation: hostile }],
            },
          },
        },
      ],
      { title: hostile, brand: { ...practiceBrand, name: hostile, disclosure: hostile } },
    ),
  );
  host.querySelector<HTMLButtonElement>('[data-opener="card"]')?.click();
  const document = host.ownerDocument;
  assert.equal(document.querySelector("style, script, img[onerror], [onerror]"), null);
  assert.ok(text(document.body).includes(hostile));
});

test("the preview mounts the builder's draft and draws only website-approved assets from the reviewed manifest", async () => {
  const { host } = page();
  const deal = crypto.randomUUID();
  let presentation = presentationOf([saleCandidate, leaseCandidate, unpinnedCandidate]);
  const workspace = createPresentationWorkspace(deal, async (_url, options) => {
    if (options?.method === "POST") {
      const command: PresentationCommand = JSON.parse(String(options.body));
      assert.equal(command.command, "applyPresentationEdits");
      const { [ids.leaseOnly]: _dropped, ...candidates } = presentation.candidates;
      presentation = {
        ...presentation,
        candidates,
        websiteOrder: presentation.websiteOrder.filter((id) => id !== ids.leaseOnly),
      };
      return Response.json({ revision: 2, presentation });
    }
    return Response.json({ revision: 1, presentation, properties: [] });
  });
  const dispose = mountWebsitePreview(host, workspace, {
    title: "Example Clinic search",
    brand: practiceBrand,
    assets: new Map([[ids.logo, logoUrl]]),
  });
  await workspace.load();
  const crop = (id: string) => `/api/engine/deals/${deal}/presentation/crops/${id}`;
  assert.deepEqual(
    [...host.querySelectorAll("img")].map((image) => image.getAttribute("src")),
    [logoUrl, crop(ids.photo)],
  );

  host.querySelector<HTMLButtonElement>(`[data-candidate="${ids.leaseOnly}"][data-opener="marker"]`)?.click();
  const dialog = host.ownerDocument.querySelector("dialog");
  assert.deepEqual(
    [...(dialog?.querySelectorAll("img") ?? [])].map((image) => image.getAttribute("src")),
    [crop(ids.plan)],
  );
  await workspace.edit([{ op: "dropCandidate", candidateId: ids.leaseOnly }]);
  assert.equal(host.querySelector(`[data-candidate="${ids.leaseOnly}"]`), null);
  assert.equal(dialog?.open, false);
  assert.equal(dialog?.isConnected ? text(dialog) : "", "");
  assert.deepEqual(
    cards(host).map((card) => card.dataset.candidate),
    [ids.saleOnly, ids.unpinned],
  );
  assert.deepEqual(
    markers(host).map((marker) => text(marker)),
    ["1"],
  );
  dispose();
  assert.equal(host.childElementCount, 0);
  workspace.close();
});

test("a release projection and the staged draft render through the same website", () => {
  const draft = page();
  renderWebsite(draft.host, websiteOf([saleCandidate, leaseCandidate]));
  const release = page();
  const released = websiteFromDraft(presentationOf([saleCandidate, leaseCandidate])).map((candidate) =>
    JSON.parse(JSON.stringify(candidate)),
  );
  renderWebsite(release.host, { ...websiteOf([]), candidates: released });
  assert.equal(release.host.innerHTML, draft.host.innerHTML);
});

test("website spacing uses only the shared 4px spacing steps", async () => {
  const css = (await readFile(new URL("../css/presentation-website.css", import.meta.url), "utf8")).replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const spacing = /^(?:margin|padding|gap|row-gap|column-gap|inset)(?:-[a-z-]+)?$/;
  const declarations = [...css.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gm)];
  assert.ok(declarations.some(([, property]) => spacing.test(property ?? "")));
  for (const [, property = "", value = ""] of declarations) {
    if (!spacing.test(property)) continue;
    for (const token of value.trim().split(/\s+/))
      assert.match(token, /^(?:0|auto|var\(--space-[1-7]\))$/, `${property}: ${value.trim()}`);
  }
});

test("website brand name keeps readable text color and leaves brand color to the accent border", async () => {
  const css = await readFile(new URL("../css/presentation-website.css", import.meta.url), "utf8");
  const brandRule = /\.website-brand\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(brandRule, /(?:^|;)\s*color:\s*var\(--fg-1\)/);
  assert.doesNotMatch(brandRule, /(?:^|;)\s*color:\s*var\(--website-brand\)/);
});
