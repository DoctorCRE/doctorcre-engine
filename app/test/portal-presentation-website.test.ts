import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { PORTAL_DEAL, uiBundle } from "../scripts/ui-bundle.ts";
import { portalPresentationCandidateSchema, websiteSection } from "../src/portal/website.ts";
import {
  candidateIds,
  crops,
  deal,
  dealName,
  portalMedia,
  portalPresentation,
  portalWebsitePage,
} from "./portal-presentation-website-fixtures.ts";

const script = (
  await uiBundle((path) => readFile(new URL(`../${path}`, import.meta.url), "utf8"), PORTAL_DEAL)
).toString();

function hydrated(t: TestContext, preview: boolean) {
  const { window } = new JSDOM(`<main>${websiteSection(portalWebsitePage(preview))}</main>`, {
    url: `https://portal.example.test${preview ? "/preview" : ""}/deals/${deal}/website`,
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  window.HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.removeAttribute("open");
    this.dispatchEvent(new window.Event("close"));
  };
  window.eval(script);
  return window.document;
}

const words = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const urls = (root: ParentNode) =>
  [...root.querySelectorAll("[src], [href]")].map((node) => node.getAttribute("src") ?? node.getAttribute("href"));

test("the portal keeps a released locator and never requires or keeps its internal source", () => {
  const [, lease, unpinned] = portalPresentation("").candidates;
  assert.deepEqual(portalPresentationCandidateSchema.parse(lease).locator, {
    point: [-97.7, 30.3],
    precision: "reviewed_destination",
  });
  assert.equal(portalPresentationCandidateSchema.parse(unpinned).locator, undefined);
  const { source: _source, ...released } = lease?.locator ?? {};
  assert.deepEqual(portalPresentationCandidateSchema.parse({ ...lease, locator: released }).locator, released);
});

test("the server page carries only verified portal media and keeps client feedback without scripts", () => {
  for (const preview of [false, true]) {
    const prefix = preview ? "/preview" : "";
    const html = websiteSection(portalWebsitePage(preview));
    const { document } = new JSDOM(html).window;
    assert.equal(document.querySelectorAll("script, img[onerror]").length, 0);
    assert.doesNotMatch(html, /\/api\/engine|release=00000000-0000-4000-8000-000000000301/);
    assert.deepEqual(
      [...document.images].map((image) => image.getAttribute("src")),
      [portalMedia(prefix, crops.sale), portalMedia(prefix, crops.lease)],
    );
    assert.deepEqual([...document.querySelectorAll(".website-card h3")].map(words), [
      "100 Example Parkway",
      "200 Example Avenue, Suite 210",
      "300 Example Court",
    ]);
    assert.match(words(document.body), /\$1,250,000/);
    assert.match(words(document.querySelector('section[aria-label="Sources"]')), /Example Listing Service/);
    assert.equal(document.querySelector(`a[href="${prefix}/deals/${deal}/properties"]`)?.textContent, "Share feedback");
    assert.equal(
      document.querySelector(`a[href="${prefix}/deals/${deal}/messages"]`)?.textContent,
      preview ? "Message Dell" : "Message Joe",
    );
  }
});

test("the portal bundle renders the partner-approved website with map, filters, detail and verified media", (t) => {
  for (const preview of [false, true]) {
    const prefix = preview ? "/preview" : "";
    const document = hydrated(t, preview);
    const site = document.querySelector<HTMLElement>(".presentation-website");
    assert.ok(site, "shared website renderer mounted");
    assert.equal(document.querySelectorAll(".presentation-website").length, 1);
    assert.equal(words(site.querySelector(".website-masthead h1")), dealName);
    assert.equal(words(site.querySelector(".website-brand")), "Example Advisory");
    assert.equal(site.style.getPropertyValue("--website-brand"), "#14213d");
    assert.deepEqual([...site.querySelectorAll('nav[aria-label="Website sections"] button')].map(words), [
      "Properties",
      "Sources",
    ]);

    const markers = [...site.querySelectorAll<HTMLElement>('.website-map button[data-opener="marker"]')];
    assert.deepEqual(
      markers.map((marker) => marker.getAttribute("aria-label")),
      ["Property 1 · 100 Example Parkway", "Property 2 · 200 Example Avenue, Suite 210"],
    );
    assert.deepEqual([...site.querySelectorAll(".website-map figcaption li")].map(words), [
      "Approximate locators",
      "300 Example Court · Location not verified",
    ]);

    const filters = [...site.querySelectorAll<HTMLButtonElement>('[aria-label="Offering"] button')];
    assert.deepEqual(filters.map(words), ["All", "For sale", "For lease"]);
    filters[2]?.click();
    const visible = () =>
      [...site.querySelectorAll<HTMLElement>("li[data-candidate]")]
        .filter((card) => !card.hidden)
        .map((card) => card.dataset.candidate);
    assert.deepEqual(visible(), [candidateIds.lease, candidateIds.unpinned]);
    filters[0]?.click();
    assert.equal(visible().length, 3);

    markers[0]?.click();
    const dialog = site.querySelector("dialog.website-detail");
    assert.equal(dialog?.hasAttribute("open"), true);
    assert.equal(words(dialog?.querySelector("#website-detail-title")), "100 Example Parkway");
    assert.match(words(dialog), /Corner lot <img src=x onerror=alert\(1\)> near the clinic\./);
    assert.deepEqual(
      [...(dialog?.querySelectorAll("img") ?? [])].map((image) => image.getAttribute("src")),
      [portalMedia(prefix, crops.sale)],
    );
    dialog?.querySelector("button")?.click();
    assert.equal(dialog?.hasAttribute("open"), false);

    site.querySelector<HTMLElement>(`button[data-candidate="${candidateIds.lease}"][data-opener="card"]`)?.click();
    assert.deepEqual(
      [...(dialog?.querySelectorAll("img") ?? [])].map((image) => image.getAttribute("src")),
      [portalMedia(prefix, crops.lease)],
    );

    assert.match(words(site.querySelector('section[aria-label="Sources"]')), /Example Listing Service · Dec 1, 2026/);
    assert.match(words(site.querySelector(".website-footer")), /Example brokerage disclosure\./);
    assert.equal(document.querySelector(`a[href="${prefix}/deals/${deal}/properties"]`)?.textContent, "Share feedback");
    assert.equal(
      document.querySelector(`a[href="${prefix}/deals/${deal}/messages"]`)?.textContent,
      preview ? "Message Dell" : "Message Joe",
    );
    assert.ok(urls(document).every((url) => !url?.includes("/api/engine")));
  }
});
