import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { mountDealTourPlans } from "../src/ui/deal-tour-plans.ts";

const deal = "11111111-1111-4111-8111-111111111111";
const first = "22222222-2222-4222-8222-222222222222";
const second = "33333333-3333-4333-8333-333333333333";
const other = "44444444-4444-4444-8444-444444444444";
const plans = `/api/engine/deals/${deal}/tours`;
const website = `/api/engine/deals/${deal}/client-website`;
const manifest = [
  {
    property_id: first,
    name: "Zebra Center",
    address: "2 Example Way",
    size_sf: 1200,
    rate: "$24/SF",
    photo_url: `/website-assets/example-site/1/${first}/photo.webp`,
    position: 1,
  },
  {
    property_id: second,
    name: "Alphabet Center",
    address: "1 Example Way",
    size_sf: null,
    rate: null,
    photo_url: null,
    position: 2,
  },
];
const published = {
  website: { slug: "example-site", revision: 1, published_at: "2026-12-01T16:00:00+00:00" },
  properties: manifest,
};

for (const hasSite of [true, false]) {
  test(`the planner saves stops with ${hasSite ? "published website cards and search" : "search alone"}`, {
    timeout: 3000,
  }, async (t) => {
    const dom = new JSDOM("<main></main>", { url: "https://app.example.test/deals" });
    const root = dom.window.document.querySelector("main");
    assert.ok(root);
    Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
    t.after(() => {
      Reflect.deleteProperty(globalThis, "document");
    });
    t.mock.property(globalThis, "FormData", dom.window.FormData);
    Object.defineProperty(dom.window.HTMLElement.prototype, "scrollIntoView", { value() {} });
    function when<T extends HTMLElement>(selector: string) {
      const existing = root?.querySelector<T>(selector);
      if (existing) return Promise.resolve(existing);
      return new Promise<T>((resolve) => {
        const observer = new dom.window.MutationObserver(() => {
          const node = root?.querySelector<T>(selector);
          if (!node) return;
          observer.disconnect();
          resolve(node);
        });
        t.after(() => observer.disconnect());
        assert.ok(root);
        observer.observe(root, { childList: true, subtree: true });
      });
    }
    let receiveSave: (value: unknown) => void = () => {};
    const saved = new Promise<unknown>((resolve) => {
      receiveSave = resolve;
    });
    let websiteRequests = 0;
    const panel = mountDealTourPlans(root, {
      dealId: deal,
      properties: [{ id: other, name: "Deal-only property", address: "9 Example Way" }],
      tourSaved() {},

      async request(path, init) {
        if (path === plans && init?.method === "POST") {
          assert.ok(typeof init.body === "string");
          receiveSave(JSON.parse(init.body));
          return Response.json({ id: deal, revision: 1 });
        }
        if (path === plans) return Response.json({ tours: [], past_tours: [] });
        if (path === website) {
          websiteRequests++;
          return Response.json(hasSite ? published : { website: null, properties: [] });
        }
        if (path === "/api/engine/properties/search?query=Sample")
          return Response.json({ properties: [{ id: other, name: "Sample Center", address: "3 Example Way" }] });
        throw Error(`Unexpected path ${path}`);
      },
    });
    t.after(() => {
      panel.dispose();
      dom.window.close();
    });
    (await when("button")).click();
    const form = await when<HTMLFormElement>("form");
    assert.equal(websiteRequests, 1, "the planner reads this deal’s published website");
    if (hasSite) {
      const choices = await when('[aria-label="On the client\'s website"]');
      const cards = Array.from(choices.querySelectorAll("button"));
      assert.deepEqual(
        cards.map((card) => card.dataset.tourProperty),
        manifest.map(({ property_id }) => property_id),
      );
      assert.match(choices.textContent ?? "", /Zebra Center.*1,200 sq ft.*\$24\/SF/s);
      assert.deepEqual(
        Array.from(choices.querySelectorAll("img"), (image) => image.getAttribute("src")),
        [`${website}/photos/${first}`],
      );
      assert.equal(root.querySelector('a[href*="tab=client-portal"]'), null);
      assert.doesNotMatch(root.textContent ?? "", /Deal-only property/);
      const [card, next] = cards;
      assert.ok(card && next);
      card.click();
      const dragStart = new dom.window.Event("dragstart", { bubbles: true, cancelable: true });
      Object.defineProperty(dragStart, "dataTransfer", { value: { setData() {} } });
      assert.equal(next.draggable, true);
      next.dispatchEvent(dragStart);
      const drop = new dom.window.Event("drop", { bubbles: true, cancelable: true });
      (await when("[data-tour-destination]")).dispatchEvent(drop);
      assert.equal(drop.defaultPrevented, true);
      assert.match(card.textContent ?? "", /Stop 1/);
      root.querySelector<HTMLButtonElement>(".tour-stops [data-down]")?.click();
      assert.match(card.textContent ?? "", /Stop 2/);
    } else {
      await when('a[href*="tab=client-portal"]');
      assert.equal(root.querySelector('[aria-label="On the client\'s website"]'), null);
    }

    const query = await when<HTMLInputElement>("[data-query]");
    query.value = "Sample";
    (await when("[data-search]")).click();
    (await when("[data-results] button")).click();
    (await when<HTMLInputElement>('[name="date"]')).value = "2026-12-15";
    form.requestSubmit();
    const submitted = await saved;
    await when(".deal-tours > div > button");
    assert.partialDeepStrictEqual(submitted, {
      planned_on: "2026-12-15",
      stops: (hasSite ? [second, first, other] : [other]).map((property_id) => ({ property_id })),
    });
  });
}

test("planned Tour reads honor Retry-After and disposal cancels a pending retry", { timeout: 3_000 }, async (t) => {
  const dom = new JSDOM("<main></main>", { url: "https://app.example.test/deals" });
  t.after(() => dom.window.close());
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });
  t.mock.method(Math, "random", () => 0.5);
  const root = dom.window.document.querySelector("main");
  assert.ok(root);
  const wait = Promise.withResolvers<number>();
  let retry: (() => void) | undefined;
  t.mock.method(dom.window, "setTimeout", (callback: () => void, delay: number) => {
    retry = callback;
    wait.resolve(delay);
    return 123;
  });
  t.mock.method(dom.window, "clearTimeout", (id: number) => {
    assert.equal(id, 123);
    retry = undefined;
  });
  let reads = 0;
  const panel = mountDealTourPlans(root, {
    dealId: deal,
    tourSaved() {},
    async request(path) {
      assert.equal(path, plans);
      reads++;
      return new Response(null, { status: 429, headers: { "retry-after": "2" } });
    },
  });
  assert.equal(await wait.promise, 2_000);
  assert.equal(typeof retry, "function");
  panel.dispose();
  assert.equal(retry, undefined);
  assert.equal(reads, 1);
});
