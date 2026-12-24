import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { uiBundle } from "../scripts/ui-bundle.ts";

const bundle = await uiBundle((path) => readFile(new URL("../" + path, import.meta.url), "utf8"));
type TourMount = typeof import("../src/ui/deal-tours.tsx").mountDealTours;
type TourOptions = Parameters<TourMount>[1];
type TourClient = TourOptions["client"];
type FixtureClient = Omit<TourClient, "tour"> & Partial<Pick<TourClient, "tour">>;
type DealToursModule = {
  mountDealTours(
    host: Element,
    options: Omit<TourOptions, "client"> & { client: FixtureClient },
  ): ReturnType<TourMount>;
};
function isDealToursModule(value: unknown): value is DealToursModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountDealTours" in value &&
    typeof value.mountDealTours === "function"
  );
}
const ui: unknown = await import("data:text/javascript;base64," + bundle.toString("base64"));
if (!isDealToursModule(ui)) throw new Error("Missing deal tours bundle export");
const { mountDealTours } = ui;
const planner = await uiBundle(
  (path) => readFile(new URL("../" + path, import.meta.url), "utf8"),
  "src/ui/deal-tour-plans.ts",
);
type TourPlansModule = Pick<typeof import("../src/ui/deal-tour-plans.ts"), "mountDealTourPlans">;
function isTourPlansModule(value: unknown): value is TourPlansModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountDealTourPlans" in value &&
    typeof value.mountDealTourPlans === "function"
  );
}
const plannerModule: unknown = await import("data:text/javascript;base64," + planner.toString("base64"));
if (!isTourPlansModule(plannerModule)) throw new Error("Missing deal tour planner bundle export");
const { mountDealTourPlans } = plannerModule;
const deal = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const tour = "33333333-3333-4333-8333-333333333333";
const row = { id: tour, deal_id: deal, name: "Demo tour", status: "draft" };
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing deal tour fixture value");
  return value;
}

function clickControl(root: Element, selector: string, index = 0) {
  const element = root.querySelectorAll(selector)[index];
  const window = required(root.ownerDocument.defaultView);
  if (!(element instanceof window.HTMLElement)) throw new Error(`Missing tour control ${selector} at ${index}`);
  element.click();
}

function open(client: FixtureClient, navigate: TourOptions["navigate"] = () => {}) {
  const dom = new JSDOM('<div id="view"></div>');
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: dom.window });
  globalThis.document = dom.window.document;
  const root = required(document.querySelector("#view"));
  const panel = mountDealTours(root, { dealId: deal, client, navigate });
  return { root, panel, dom };
}
test("TOURS-IN-DEAL lists only the current deal and opens its shortlist and route editor", async () => {
  const { root, panel } = open({
    library: async () => [
      row,
      { ...row, id: other, deal_id: other, name: "Other deal" },
      { ...row, id: deal, deal_id: null, name: "Legacy" },
    ],
    tour: async () => ({ ...row, stops: [] }),
  });
  await settle();
  assert.match(root.textContent, /Demo tour/);
  assert.doesNotMatch(root.textContent, /Other deal|Legacy/);
  clickControl(root, "[data-open-tour]");
  await settle();
  assert.equal(
    new URL(
      required(required(root.querySelector("iframe")).getAttribute("src")),
      "https://fixture.test",
    ).searchParams.get("tour"),
    tour,
  );
  clickControl(root, "[data-back-tours]");
  await settle();
  assert.equal(root.querySelector("iframe"), null);
  clickControl(root, "[data-start-tour]");
  await settle();
  assert.equal(
    new URL(
      required(required(root.querySelector("iframe")).getAttribute("src")),
      "https://fixture.test",
    ).searchParams.get("deal"),
    deal,
  );
  assert.equal(
    new URL(
      required(required(root.querySelector("iframe")).getAttribute("src")),
      "https://fixture.test",
    ).searchParams.has("tour"),
    false,
  );
  panel.dispose();
});
test("empty, unavailable and retry are truthful without error dumps", async () => {
  let fail = false;
  const { root, panel } = open({
    library: async () => {
      if (fail) throw new Error("SQL secret");
      return [];
    },
  });
  await settle();
  assert.match(root.textContent, /No tours for this deal/);
  fail = true;
  await panel.refresh();
  await settle();
  assert.match(root.textContent, /Tours unavailable/);
  assert.doesNotMatch(root.textContent, /SQL secret/);
  fail = false;
  clickControl(root, "[data-refresh-tours]");
  await settle();
  assert.match(root.textContent, /No tours for this deal/);
  panel.dispose();
});
test("inaccessible, malformed and other-deal detail all show not available", async () => {
  for (const result of [null, { ...row, deal_id: other, stops: [] }, { ...row, stops: "bad" }]) {
    const { root, panel } = open({
      library: async () => [row],
      tour: async () => {
        if (!result) throw new Error("not_found SQL");
        return result;
      },
    });
    await settle();
    clickControl(root, "[data-open-tour]");
    await settle();
    assert.match(root.textContent, /Tour not available/);
    assert.equal(root.querySelector("[data-edit-tour]"), null);
    panel.dispose();
  }
});
test("refresh and disposal fence stale detail and library reads", async () => {
  const detail = Promise.withResolvers<unknown>();
  const { root, panel } = open({ library: async () => [row], tour: () => detail.promise });
  await settle();
  clickControl(root, "[data-open-tour]");
  await settle();
  await panel.refresh();
  detail.resolve({ ...row, stops: [{ property_name: "Stale property" }] });
  await settle();
  assert.doesNotMatch(root.textContent, /Stale property/);
  panel.dispose();
  const library = Promise.withResolvers<unknown>();
  const next = open({ library: () => library.promise });
  next.panel.dispose();
  library.resolve([row]);
  await settle();
  assert.equal(next.root.textContent, "");
});
test("session invalidation clears visible names and discards an in-flight read", async () => {
  const detail = Promise.withResolvers<unknown>();
  const { root, panel, dom } = open({ library: async () => [row], tour: () => detail.promise });
  await settle();
  clickControl(root, "[data-open-tour]");
  await settle();
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  detail.resolve({ ...row, stops: [] });
  await settle();
  assert.match(root.textContent, /session has changed/);
  assert.doesNotMatch(root.textContent, /Demo tour/);
  panel.dispose();
});

test("Opening to Open ignores an earlier tour reply and Open to List returns without leaving the workspace", async () => {
  const replies = new Map<string, (value: unknown) => void>();
  const { root, panel } = open({
    library: async () => [row, { ...row, id: other }],
    tour: (id) => new Promise((resolve) => replies.set(id, resolve)),
  });
  await settle();
  clickControl(root, "[data-open-tour]");
  clickControl(root, "[data-open-tour]", 1);
  required(replies.get(other))({ ...row, id: other, stops: [] });
  await settle();
  required(replies.get(tour))({ ...row, stops: [] });
  await settle();
  assert.ok(required(root.querySelector("iframe")).src.includes(other));
  await panel.refresh();
  assert.ok(required(root.querySelector("iframe")).src.includes(other));
  clickControl(root, "[data-back-tours]");
  await settle();
  assert.equal(Boolean(root.querySelector("iframe")), false);
  panel.dispose();
});

test("NotAvailable to Opening retries the same tour and ignores frame messages after disposal", async () => {
  let failed = true;
  const { root, panel, dom } = open({
    library: async () => [row],
    tour: async () => {
      if (failed) throw Error("not_found");
      return { ...row, stops: [] };
    },
  });
  await settle();
  clickControl(root, "[data-open-tour]");
  await settle();
  failed = false;
  required([...root.querySelectorAll("button")].find((button) => button.textContent === "Retry tour")).click();
  await settle();
  const source = required(root.querySelector("iframe")).contentWindow;
  panel.dispose();
  dom.window.dispatchEvent(
    new dom.window.MessageEvent("message", { source, data: { type: "deal-tour-opened", id: tour } }),
  );
  assert.equal(root.textContent, "");
});

test("Creating to Retired clears the frame when the session changes", async () => {
  const { root, panel, dom } = open({ library: async () => [] });
  await settle();
  clickControl(root, "[data-start-tour]");
  await settle();
  assert.ok(root.querySelector("iframe"));
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  assert.equal(Boolean(root.querySelector("iframe")), false);
  assert.match(root.textContent, /session has changed/);
  panel.dispose();
});

for (const state of ["loading", "list", "error", "opening", "unavailable", "creating", "open", "leaving"])
  for (const reason of ["session", "scope"]) {
    test(`${state} retires on ${reason} and refuses stale controls, reads and navigation`, async () => {
      const pending: { library?: (value: unknown) => void; detail?: (value: unknown) => void; changed?: () => void } =
        {};
      let reads = 0,
        navigations = 0;
      const client = {
        scope: "actor-a",
        onScopeChange(listener: () => void) {
          pending.changed = listener;
          return () => {};
        },
        library: () => {
          ++reads;
          if (state === "loading")
            return new Promise((done) => {
              pending.library = done;
            });
          if (state === "error") return Promise.reject(Error("outage"));
          return Promise.resolve([row]);
        },
        tour: () => {
          ++reads;
          if (state === "opening")
            return new Promise((done) => {
              pending.detail = done;
            });
          if (state === "unavailable") return Promise.reject(Error("outage"));
          return Promise.resolve({ ...row, stops: [] });
        },
      };
      const { root, panel, dom } = open(client, () => {
        ++navigations;
      });
      dom.reconfigure({ url: "https://fixture.test/deals" });
      await settle();
      if (["opening", "unavailable", "open", "leaving"].includes(state)) {
        clickControl(root, "[data-open-tour]");
        await settle();
      }
      if (state === "creating") clickControl(root, "[data-start-tour]");
      let leave: ReturnType<typeof panel.confirmLeave> | undefined;
      const frame = root.querySelector("iframe");
      if (state === "leaving") {
        dom.window.HTMLDialogElement.prototype.showModal = () => {};
        dom.window.HTMLDialogElement.prototype.close = () => {};
        required(required(frame).contentWindow).addEventListener("beforeunload", (event) => event.preventDefault());
        clickControl(root, "[data-back-tours]");
        leave = panel.confirmLeave();
        assert.ok(dom.window.document.querySelector("dialog"));
      }
      const controls = [...root.querySelectorAll("button")];
      const count = reads,
        navigatePanel = navigations;
      if (reason === "session") dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
      else {
        client.scope = "actor-b";
        required(pending.changed)();
      }
      if (leave) assert.equal(await leave, false);
      assert.equal(dom.window.document.querySelector("dialog"), null);
      for (const button of controls) button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await panel.refresh();
      pending.library?.([row]);
      pending.detail?.({ ...row, stops: [] });
      if (frame)
        dom.window.dispatchEvent(
          new dom.window.MessageEvent("message", {
            origin: "https://fixture.test",
            source: frame.contentWindow,
            data: { type: "deal-tour-opened", id: tour, generation: 1 },
          }),
        );
      await settle();
      assert.equal(reads, count);
      assert.equal(navigations, navigatePanel);
      assert.equal(root.querySelector("iframe"), null);
      assert.equal(root.querySelector("button"), null);
      assert.match(root.textContent, /session has changed/);
      assert.equal(await panel.confirmLeave(), true);
      assert.equal(panel.hasUnsavedChanges(), false);
      panel.dispose();
      await panel.refresh();
      assert.equal(reads, count);
    });
  }
test("unchanged scope and initial verification preserve controls; a verified actor change retires", async () => {
  const pending: { changed?: () => void } = {};
  const client: FixtureClient & { scope?: string } = {
    library: async () => [],
    onScopeChange(listener: () => void) {
      pending.changed = listener;
      return () => {};
    },
  };
  const { root, panel } = open(client);
  await settle();
  required(pending.changed)();
  assert.ok(root.querySelector("[data-start-tour]"));
  client.scope = "verified-first-actor";
  required(pending.changed)();
  assert.ok(root.querySelector("[data-start-tour]"));
  client.scope = "verified-new-actor";
  required(pending.changed)();
  assert.match(root.textContent, /session has changed/);
  panel.dispose();
});

test("current frame invalidation retires the workspace and ignores subsequent frame messages", async () => {
  const { root, panel, dom } = open({ library: async () => [] });
  dom.reconfigure({ url: "https://fixture.test/deals" });
  await settle();
  clickControl(root, "[data-start-tour]");
  const frame = required(root.querySelector("iframe"));
  const generation = Number(new URL(frame.src).searchParams.get("generation"));
  const source = frame.contentWindow;
  dom.window.dispatchEvent(
    new dom.window.MessageEvent("message", {
      origin: "https://fixture.test",
      source,
      data: { type: "deal-tour-invalidated", generation },
    }),
  );
  assert.match(root.textContent, /session has changed/);
  dom.window.dispatchEvent(
    new dom.window.MessageEvent("message", {
      origin: "https://fixture.test",
      source,
      data: { type: "deal-tour-opened", id: tour, generation },
    }),
  );
  assert.equal(root.querySelector("iframe"), null);
  panel.dispose();
});

test("the Engine tour planner requires stops and shows their visiting order after a reload", {
  timeout: 5000,
}, async (t) => {
  const dom = new JSDOM('<div id="view"></div>');
  t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected network");
  });
  t.mock.property(globalThis, "document", dom.window.document);
  const root = required(document.querySelector("#view"));
  const path = `/api/engine/deals/${deal}/tours`;
  const summary = { id: tour, planned_on: "2026-12-01", planned_start_time: null };
  const detail = {
    ...summary,
    deal_id: deal,
    revision: 1,
    notes: null,
    completed_activity_id: null,
    cancelled_at: null,
  };
  const stops = [
    { property_id: deal, position: 1, planned_start_time: null, name: null, address: "2 Example Way" },
    { property_id: other, position: 2, planned_start_time: null, name: "Example Clinic", address: "1 Example Way" },
  ];
  let reply: typeof detail & ({ properties: typeof stops } | { stops: typeof stops }) = {
    ...detail,
    properties: stops,
  };
  const panel = mountDealTourPlans(root, {
    dealId: deal,
    tourSaved() {
      assert.fail("a read must not save the tour");
    },
    async request(url) {
      if (url === path) return Response.json({ tours: [summary], past_tours: [] });
      assert.equal(url, `${path}/${tour}`);
      return Response.json(reply);
    },
  });
  t.after(() => {
    panel.dispose();
    dom.window.close();
  });

  function when(selector: string): Promise<Element> {
    const found = root.querySelector(selector);
    if (found) return Promise.resolve(found);
    return new Promise((resolve) => {
      const observer = new dom.window.MutationObserver(() => {
        const node = root.querySelector(selector);
        if (!node) return;
        observer.disconnect();
        resolve(node);
      });
      t.after(() => observer.disconnect());
      observer.observe(root, { childList: true, subtree: true });
    });
  }

  const planned = await when("details");
  if (!(planned instanceof dom.window.HTMLDetailsElement)) throw new Error("Missing planned tour details");
  assert.equal(root.querySelectorAll(".tour-plan-list > details").length, 1);
  planned.open = true;
  const reload = await when("details button");
  if (!(reload instanceof dom.window.HTMLButtonElement)) throw new Error("Missing reload button");
  assert.match(planned.textContent, /Could not load the tour/);
  assert.equal(reload.textContent, "Reload tour");
  reply = { ...detail, stops };
  reload.click();
  const list = await when('[aria-label="Tour stops"]');
  assert.deepEqual(
    [...list.children].map((stop) => stop.textContent),
    ["2 Example Way", "Example Clinic, 1 Example Way"],
  );
});

test("planned tours need an outcome only after their Central scheduled date", async (t) => {
  const dom = new JSDOM('<div id="view"></div>');
  const previousDocument = globalThis.document;
  globalThis.document = dom.window.document;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2025-12-02T05:30:00Z") });
  const root = required(document.querySelector("#view"));
  const path = `/api/engine/deals/${deal}/tours`;
  const tours = [
    { id: tour, planned_on: "2025-11-30" },
    { id: other, planned_on: "2025-12-01" },
    { id: deal, planned_on: "2025-12-02" },
  ];
  const panel = mountDealTourPlans(root, {
    dealId: deal,
    tourSaved() {
      assert.fail("reading a tour must not change its outcome");
    },
    async request(url) {
      if (url === path) return Response.json({ tours, past_tours: [] });
      const summary = tours.find(({ id }) => url === `${path}/${id}`);
      assert.ok(summary);
      return Response.json({
        ...summary,
        revision: 1,
        notes: null,
        stops: [],
        completed_activity_id: null,
        cancelled_at: null,
      });
    },
  });
  t.after(() => {
    panel.dispose();
    dom.window.close();
    if (previousDocument) globalThis.document = previousDocument;
    else Reflect.deleteProperty(globalThis, "document");
  });
  await settle();

  const [past, today, future] = root.querySelectorAll("details");
  if (!past || !today || !future) throw new Error("Missing planned tour rows");
  const cue = /Past date — update or mark completed/;
  assert.match(required(past.querySelector("summary")).textContent, cue);
  assert.doesNotMatch(required(today.querySelector("summary")).textContent, cue);
  assert.doesNotMatch(required(future.querySelector("summary")).textContent, cue);
  assert.equal(required(root.querySelector('[aria-label="Past tours"] p')).textContent, "No past tours.");

  past.open = true;
  past.dispatchEvent(new dom.window.Event("toggle"));
  await settle();
  assert.match(required(past.querySelector("summary")).textContent, cue);
  assert.deepEqual(
    [...past.querySelectorAll(".deal-tour-actions button")].map((button) => button.textContent),
    ["Edit tour", "Mark done", "Cancel tour"],
  );

  t.mock.timers.setTime(Date.parse("2025-12-02T06:30:00Z"));
  today.open = true;
  today.dispatchEvent(new dom.window.Event("toggle"));
  await settle();
  assert.match(required(today.querySelector("summary")).textContent, cue);
  assert.doesNotMatch(required(future.querySelector("summary")).textContent, cue);
});
