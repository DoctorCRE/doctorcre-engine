import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

const {
  componentDocument,
}: {
  componentDocument(
    page: Page,
    origin: string,
    options: { html?: string; owner?: string; dispose?(page: Page): Promise<void> },
  ): Promise<void>;
} = await import(new URL("./browser-harness.mjs", import.meta.url).href);
const {
  loadFixtureAssets,
}: {
  loadFixtureAssets(options: {
    root: string;
    manifest: Map<string, string>;
  }): ReturnType<typeof import("../scripts/fixture-app-assets.mjs").appAssetSnapshot>;
} = await import(new URL("../scripts/fixture-assets.mjs", import.meta.url).href);

type Mount = { ready: Promise<unknown>; dispose(): void };
type Tour = { id: string; name: string; status: string; stops: unknown[] };
type DocContext = { snapshot(): { selected: { kind: string; id: string } | null } };

declare const window: Window & {
  planner: Mount;
  tourDay: Mount;
  dialogOwner?: { dispose?(): void };
  resolveTour: () => void;
  noteAudioUrl: string;
};

async function open(t: TestContext, width: number) {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await componentDocument(page, server.origin, {
    owner: "dialog lifecycle",
    dispose: (page) =>
      page.evaluate(() => {
        window.planner?.dispose();
        window.tourDay?.dispose();
        window.dialogOwner?.dispose?.();
      }),
    html: `<script type="module" src="/js/doc-context.js"></script><button id="first">First record</button><button id="second">Second record</button>
    <dialog id="jobDialog"><h2 id="jobTitle"></h2><div id="jobBody"></div><button id="jobClose">Close</button></dialog>`,
  });
  return page;
}

test("shared close cleanup runs only for true native closes and can be disposed", async (t) => {
  const page = await open(t, 1440);
  const result = await page.evaluate(async () => {
    const { onDialogClosed }: { onDialogClosed(dialog: HTMLDialogElement, cleanup: () => void): () => void } =
      await import(String("/js/dialog-lifecycle.js"));
    const dialog = document.querySelector<HTMLDialogElement>("#jobDialog");
    const trigger = document.getElementById("second");
    if (!dialog || !trigger) throw Error("Missing dialog or trigger");
    let selected: string | null = "first",
      cleanups = 0;
    const dispose = onDialogClosed(dialog, () => {
      selected = null;
      ++cleanups;
      trigger.focus();
    });
    const closed = () =>
      new Promise((resolve) => dialog.addEventListener("close", (event) => resolve(event.isTrusted), { once: true }));
    dialog.showModal();
    const stale = closed();
    dialog.close();
    dialog.showModal();
    selected = "second";
    await stale;
    const reopened = { selected, cleanups, open: dialog.open };
    const actual = closed();
    dialog.close();
    const trusted = await actual;
    const trueClose = { selected, cleanups, open: dialog.open, focus: document.activeElement?.id, trusted };
    dispose();
    dialog.showModal();
    const disposed = closed();
    dialog.close();
    await disposed;
    return { reopened, trueClose, afterDispose: cleanups };
  });
  assert.deepEqual(result.reopened, { selected: "second", cleanups: 0, open: true });
  assert.deepEqual(result.trueClose, { selected: null, cleanups: 1, open: false, focus: "second", trusted: true });
  assert.equal(result.afterDispose, 1);
});

for (const width of [390, 1440]) {
  test(`Tour Planner preserves a reopened tour and its pending read through native close at ${width}px`, async (t) => {
    const page = await open(t, width);
    await page.evaluate(async () => {
      const {
        mountPlanner,
      }: {
        mountPlanner(options: {
          document: Document;
          window: Window;
          api: {
            scope: string;
            library(): Promise<Tour[]>;
            clients(): Promise<unknown[]>;
            tour(id: string): Promise<Tour>;
          };
        }): Mount;
      } = await import(String("/tours/planner.js"));
      const html = await (await fetch("/tours/index.html")).text();
      document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
      const rows = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"].map(
        (id, index) => ({ id, name: `Synthetic tour ${index + 1}`, status: "draft", stops: [] }),
      );
      const [first, second] = rows;
      if (!first || !second) throw Error("Missing planner fixture rows");
      const api = {
        scope: "synthetic",
        library: async () => rows,
        clients: async () => [],
        tour: async (id: string) =>
          id === first.id
            ? first
            : new Promise<Tour>((resolve) => {
                window.resolveTour = () => resolve(second);
              }),
      };
      window.planner = mountPlanner({ document, window, api });
      await window.planner.ready;
      const button = document.querySelector<HTMLButtonElement>(".tour-button");
      if (!button) throw Error("Missing first tour button");
      button.click();
    });
    assert.equal(await page.locator("#detail-title").textContent(), "Synthetic tour 1");
    const stale = await page.evaluate(async () => {
      const dialog = document.querySelector<HTMLDialogElement>("#tour-dialog");
      if (!dialog) throw Error("Missing tour dialog");
      const closed = new Promise((resolve) =>
        dialog.addEventListener("close", (event) => resolve({ trusted: event.isTrusted, open: dialog.open }), {
          once: true,
        }),
      );
      const close = document.querySelector<HTMLButtonElement>("#detail-close");
      const second = document.querySelectorAll<HTMLButtonElement>(".tour-button")[1];
      if (!close || !second) throw Error("Missing tour close or reopen control");
      close.click();
      second.click();
      return closed;
    });
    assert.deepEqual(stale, { trusted: true, open: true });
    assert.deepEqual(
      await page.evaluate(async () => {
        const { pageDocContext }: { pageDocContext: DocContext } = await import(String("/js/doc-context.js"));
        return pageDocContext.snapshot().selected;
      }),
      { kind: "tour", id: "22222222-2222-4222-8222-222222222222" },
    );
    await page.evaluate(() => window.resolveTour());
    assert.equal(await page.locator("#detail-title").textContent(), "Synthetic tour 2");
    assert.equal(await page.locator("#detail-message").textContent(), "");
    const closed = await page.evaluate(async () => {
      const { pageDocContext }: { pageDocContext: DocContext } = await import(String("/js/doc-context.js"));
      const dialog = document.querySelector<HTMLDialogElement>("#tour-dialog");
      if (!dialog) throw Error("Missing tour dialog");
      const event = new Promise((resolve) =>
        dialog.addEventListener("close", (event) => resolve(event.isTrusted), { once: true }),
      );
      const close = document.querySelector<HTMLButtonElement>("#detail-close");
      if (!close) throw Error("Missing tour close control");
      close.click();
      const trusted = await event;
      const result = {
        trusted,
        open: dialog.open,
        selected: pageDocContext.snapshot().selected,
        focus: document.activeElement?.getAttribute("data-tour-id"),
      };
      window.planner.dispose();
      return result;
    });
    assert.deepEqual(closed, {
      trusted: true,
      open: false,
      selected: null,
      focus: "22222222-2222-4222-8222-222222222222",
    });
  });

  test(`Tour Day preserves reopened note audio until a true native close at ${width}px`, async (t) => {
    const page = await open(t, width);
    const assets = await loadFixtureAssets({
      root: fileURLToPath(new URL("../", import.meta.url)),
      manifest: new Map([["/test/fixtures/tour-day.synthetic.mjs", "test/fixtures/tour-day.synthetic.mjs"]]),
    });
    const asset = assets.get("/test/fixtures/tour-day.synthetic.mjs");
    if (!asset) throw Error("Missing tour day fixture asset");
    await page.route("**/test/fixtures/tour-day.synthetic.mjs", (route) =>
      route.fulfill({ body: asset.body, contentType: asset.contentType }),
    );
    await page.evaluate(async () => {
      type TourDetail = { id: string; stops: [{ property_id: string }, ...unknown[]] };
      const {
        mountTourDay,
      }: {
        mountTourDay(options: {
          document: Document;
          window: Window;
          api: { session(): Promise<{ scope: string; user_ref: string }>; tour(): Promise<TourDetail> };
          store: { list(): Promise<object[]>; putTour(): Promise<void> };
          prepareOffline(): Promise<void>;
          mapFactory(): { dispatch(): void; update(): void; navigationLinks(): unknown[]; destroy(): void };
        }): Mount;
      } = await import(String("/tours/day.js"));
      const { detail }: { detail: TourDetail } = await import(String("/test/fixtures/tour-day.synthetic.mjs"));
      const html = await (await fetch("/tours/day.html")).text();
      document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
      history.replaceState(null, "", `?tour=${detail.id}`);
      const note = {
        id: "synthetic-note",
        scope: "synthetic",
        tour_id: detail.id,
        property_id: detail.stops[0].property_id,
        status: "local",
        captured_at: "2026-10-01T10:00:00Z",
        audio: new Blob(["synthetic audio"], { type: "audio/webm" }),
      };
      const api = { session: async () => ({ scope: "synthetic", user_ref: "synthetic" }), tour: async () => detail };
      const store = { list: async () => [note], putTour: async () => {} };
      window.tourDay = mountTourDay({
        document,
        window,
        api,
        store,
        prepareOffline: async () => {},
        mapFactory: () => ({ dispatch() {}, update() {}, navigationLinks: () => [], destroy() {} }),
      });
      await window.tourDay.ready;
      const card = document.querySelector<HTMLButtonElement>(".note-card");
      if (!card) throw Error("Missing note card");
      card.click();
    });
    const reopened = await page.evaluate(async () => {
      const dialog = document.querySelector<HTMLDialogElement>("#day-dialog");
      if (!dialog) throw Error("Missing day dialog");
      const closed = new Promise((resolve) =>
        dialog.addEventListener("close", (event) => resolve({ trusted: event.isTrusted, open: dialog.open }), {
          once: true,
        }),
      );
      const close = document.querySelector<HTMLButtonElement>("#day-dialog-close");
      const note = document.querySelector<HTMLButtonElement>(".note-card");
      if (!close || !note) throw Error("Missing note close or reopen control");
      close.click();
      note.click();
      const player = dialog.querySelector("audio");
      if (!player) throw Error("Missing note audio");
      window.noteAudioUrl = player.src;
      const stale = await closed;
      const audio = await fetch(window.noteAudioUrl).then(
        (response) => response.text(),
        () => null,
      );
      return { stale, open: dialog.open, audio, focusInside: dialog.contains(document.activeElement) };
    });
    assert.deepEqual(reopened, {
      stale: { trusted: true, open: true },
      open: true,
      audio: "synthetic audio",
      focusInside: true,
    });
    const closed = await page.evaluate(async () => {
      const dialog = document.querySelector<HTMLDialogElement>("#day-dialog");
      if (!dialog) throw Error("Missing day dialog");
      const event = new Promise((resolve) =>
        dialog.addEventListener("close", (event) => resolve(event.isTrusted), { once: true }),
      );
      dialog.close();
      const trusted = await event;
      const readable = await fetch(window.noteAudioUrl).then(
        () => true,
        () => false,
      );
      const result = {
        trusted,
        open: dialog.open,
        readable,
        noteFocused: document.activeElement?.matches(".note-card"),
      };
      window.tourDay.dispose();
      return result;
    });
    assert.deepEqual(closed, { trusted: true, open: false, readable: false, noteFocused: true });
  });
}
