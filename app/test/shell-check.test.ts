// V5-UX-B12b — the shared shell's unread-notifications badge.
//
// `mountNotificationBadge` (js/shell.js) is the one function every page's
// top bar calls after it builds its own dealroom client. Its whole contract:
//
//   1. loaded from `notification-feed`'s own `unread_count` on entry and
//      return, never recomputed and never polled by an interval;
//   2. hidden when the count is zero, and hidden (not a fake zero, not an
//      error) when the read fails or the payload is malformed;
//   3. accessible — the visible badge carries an aria-label naming the count
//      in words, and that label is removed along with the count when hidden.
//
// A tiny stub badge element stands in for the DOM: this file has no browser,
// and the other DOM-driving suites in this repo (dealroom-call-mode.browser.ts)
// use the same kind of minimal stub rather than a full jsdom dependency.

import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mountPrefs } from "../src/ui/js/shell.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type BadgeClient = { updatesCount(): Promise<unknown>; updates?(): Promise<unknown> };
type Listener = (event?: Event) => void;

type ShellModule = {
  migratePreferences: (
    storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
    options?: { storageKey: string; legacyKeys: string[] },
  ) => unknown;
  mountNotificationBadge: (client: BadgeClient, options?: { elementId: string }) => Promise<unknown>;
};
function isShellModule(value: unknown): value is ShellModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "migratePreferences" in value &&
    typeof value.migratePreferences === "function" &&
    "mountNotificationBadge" in value &&
    typeof value.mountNotificationBadge === "function"
  );
}
const shellModule: unknown = await import(import.meta.resolve("../src/ui/js/shell.ts"));
if (!isShellModule(shellModule)) throw new Error("Missing expected exports from ../src/ui/js/shell.ts");
const { migratePreferences, mountNotificationBadge } = shellModule;

type LiveClientModule = {
  createLiveClient: (options: { docContext: boolean; fetchImpl: (path: string) => Promise<Response> }) => BadgeClient;
};
function isLiveClientModule(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClientModule: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
if (!isLiveClientModule(liveClientModule)) throw new Error("Missing expected exports from ../src/ui/js/live-client.ts");
const { createLiveClient } = liveClientModule;

class StubBadge {
  hidden = true;
  textContent = "";
  attributes = new Map<string, string>();
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  getAttribute(name: string) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
}

/** Installs a `document` with exactly one element, under the given id. */
function withBadgeDocument(id: string, run: (badge: StubBadge) => Promise<void>) {
  const badge = new StubBadge();
  const saved = globalThis.document;
  Object.assign(globalThis, { document: { getElementById: (wanted: string) => (wanted === id ? badge : null) } });
  return Promise.resolve(run(badge)).finally(() => {
    globalThis.document = saved;
  });
}

test("B12b-shell-1: a positive unread_count shows the badge with the number and a plural aria-label", () =>
  withBadgeDocument("navUnreadBadge", async (badge) => {
    const client = {
      updatesCount: async () => {
        return { unread_count: 3, notifications: [] };
      },
    };
    await mountNotificationBadge(client);
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "3");
    assert.equal(badge.getAttribute("aria-label"), "3 unread notifications");
  }));

test("the badge counts engine updates from the lightweight count endpoint once updates come from the engine", async () => {
  for (const attr of ["data-deals-saves-from-engine", "data-updates-from-engine"]) {
    const badge = new StubBadge();
    const saved = globalThis.document;
    Object.assign(globalThis, {
      document: {
        getElementById: (id: string) => (id === "navUnreadBadge" ? badge : null),
        documentElement: { hasAttribute: (name: string) => name === attr },
      },
    });
    try {
      await mountNotificationBadge({
        updates: async () => {
          throw new Error("the full updates feed is not read for the badge");
        },
        updatesCount: async () => ({ unread_count: 2 }),
      });
      assert.equal(badge.hidden, false, attr);
      assert.equal(badge.textContent, "2", attr);
      assert.equal(badge.getAttribute("aria-label"), "2 unread notifications", attr);
    } finally {
      globalThis.document = saved;
    }
  }
});

test("engine badge reads call only /api/engine/updates/count for non-zero, zero, and error states", async () => {
  const cases = [
    {
      name: "plural",
      response: () => Response.json({ unread_count: 4 }),
      hidden: false,
      text: "4",
      label: "4 unread notifications",
    },
    {
      name: "singular",
      response: () => Response.json({ unread_count: 1 }),
      hidden: false,
      text: "1",
      label: "1 unread notification",
    },
    { name: "zero", response: () => Response.json({ unread_count: 0 }), hidden: true, text: "", label: null },
    {
      name: "server error",
      response: () => Response.json({ error: "unavailable" }, { status: 503 }),
      hidden: true,
      text: "",
      label: null,
    },
    { name: "string count", response: () => Response.json({ unread_count: "3" }), hidden: true, text: "", label: null },
    {
      name: "negative count",
      response: () => Response.json({ unread_count: -1 }),
      hidden: true,
      text: "",
      label: null,
    },
    { name: "missing count", response: () => Response.json({}), hidden: true, text: "", label: null },
  ];
  for (const scenario of cases) {
    const badge = new StubBadge();
    const paths: string[] = [];
    const saved = globalThis.document;
    Object.assign(globalThis, {
      document: {
        getElementById: (id: string) => (id === "navUnreadBadge" ? badge : null),
        documentElement: { hasAttribute: (name: string) => name === "data-updates-from-engine" },
      },
    });
    const client = createLiveClient({
      docContext: false,
      fetchImpl: async (path) => {
        paths.push(path);
        assert.notEqual(path, "/api/engine/updates", `${scenario.name}: must not fetch full feed`);
        return scenario.response();
      },
    });
    try {
      await mountNotificationBadge(client);
      assert.deepEqual(paths, ["/api/engine/updates/count"], scenario.name);
      assert.equal(badge.hidden, scenario.hidden, scenario.name);
      assert.equal(badge.textContent, scenario.text, scenario.name);
      assert.equal(badge.getAttribute("aria-label"), scenario.label, scenario.name);
    } finally {
      globalThis.document = saved;
    }
  }
});

test("live client updatesCount rejects invalid unread_count payloads", async () => {
  for (const payload of [{}, { unread_count: "3" }, { unread_count: -1 }, { unread_count: 1.5 }, null]) {
    const client = createLiveClient({
      docContext: false,
      fetchImpl: async () => Response.json(payload),
    });
    await assert.rejects(() => client.updatesCount(), /Invalid update count/, JSON.stringify(payload));
  }
});

test("engine badge visibility return polls /api/engine/updates/count and never /api/engine/updates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const badge = new StubBadge();
  const savedDocument = globalThis.document;
  const savedWindow = globalThis.window;
  const listeners = new Map<string, Listener>();
  const paths: string[] = [];
  const doc = {
    visibilityState: "visible",
    documentElement: { hasAttribute: (name: string) => name === "data-updates-from-engine" },
    getElementById: () => badge,
    addEventListener: (name: string, listener: Listener) => {
      const previous = listeners.get(`doc:${name}`);
      listeners.set(`doc:${name}`, (event) => {
        previous?.(event);
        listener(event);
      });
    },
  };
  Object.assign(globalThis, { document: doc });
  Object.assign(globalThis, {
    window: {
      setTimeout,
      clearTimeout,
      addEventListener: (name: string, listener: Listener) => listeners.set(`win:${name}`, listener),
    },
  });
  let calls = 0;
  const client = createLiveClient({
    docContext: false,
    fetchImpl: async (path) => {
      paths.push(path);
      calls += 1;
      return Response.json({ unread_count: calls === 1 ? 3 : 0 });
    },
  });
  try {
    await mountNotificationBadge(client);
    assert.equal(badge.textContent, "3");
    doc.visibilityState = "hidden";
    required(listeners.get("doc:visibilitychange"))();
    doc.visibilityState = "visible";
    required(listeners.get("doc:visibilitychange"))();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(paths, ["/api/engine/updates/count", "/api/engine/updates/count"]);
    assert.equal(badge.hidden, true);
    assert.equal(badge.getAttribute("aria-label"), null);
  } finally {
    globalThis.document = savedDocument;
    globalThis.window = savedWindow;
  }
});

test("B12b-shell-2: exactly one unread notification gets the singular aria-label", () =>
  withBadgeDocument("navUnreadBadge", async (badge) => {
    const client = { updatesCount: async () => ({ unread_count: 1, notifications: [] }) };
    await mountNotificationBadge(client);
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "1");
    assert.equal(badge.getAttribute("aria-label"), "1 unread notification");
  }));

test("B12b-shell-3: zero unread hides the badge and clears any label — a zero is never printed", () =>
  withBadgeDocument("navUnreadBadge", async (badge) => {
    const client = { updatesCount: async () => ({ unread_count: 0, notifications: [] }) };
    await mountNotificationBadge(client);
    assert.equal(badge.hidden, true);
    assert.equal(badge.textContent, "");
    assert.equal(badge.getAttribute("aria-label"), null);
  }));

test("B12b-shell-4: a rejected read hides the badge instead of drawing an error or a stale number", () =>
  withBadgeDocument("navUnreadBadge", async (badge) => {
    const client = {
      updatesCount: async () => {
        throw new Error("refused");
      },
    };
    await mountNotificationBadge(client);
    assert.equal(badge.hidden, true);
    assert.equal(badge.textContent, "");
    assert.equal(badge.getAttribute("aria-label"), null);
  }));

test("B12b-shell-5: a malformed payload (no integer unread_count) hides the badge rather than printing NaN or undefined", () =>
  withBadgeDocument("navUnreadBadge", async (badge) => {
    const client = { updatesCount: async () => ({ unread_count: "3", notifications: [] }) };
    await mountNotificationBadge(client);
    assert.equal(badge.hidden, true);
    assert.equal(badge.textContent, "");
  }));

test("B12b-shell-6: a page with no badge element in its markup is a silent no-op, and a client that is never called is never polled", () =>
  withBadgeDocument("otherId", async () => {
    let calls = 0;
    const client = {
      updatesCount: async () => {
        calls += 1;
        return { unread_count: 5, notifications: [] };
      },
    };
    await mountNotificationBadge(client, { elementId: "navUnreadBadge" });
    assert.equal(calls, 0, "no element, no request — this is the pages that carry no shared shell at all");
  }));

test("B12b-shell-7: one call, one read — nothing here polls", () =>
  withBadgeDocument("navUnreadBadge", async () => {
    let calls = 0;
    const client = {
      updatesCount: async () => {
        calls += 1;
        return { unread_count: 2, notifications: [] };
      },
    };
    await mountNotificationBadge(client);
    assert.equal(calls, 1);
  }));

test("returning to an open page refreshes its unread badge once, and a failed read clears the old number", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const badge = new StubBadge();
  const savedDocument = globalThis.document;
  const savedWindow = globalThis.window;
  const listeners = new Map<string, Listener>();
  const document = {
    visibilityState: "visible",
    getElementById: () => badge,
    addEventListener: (name: string, listener: Listener) => {
      const previous = listeners.get(`doc:${name}`);
      listeners.set(`doc:${name}`, (event) => {
        previous?.(event);
        listener(event);
      });
    },
  };
  Object.assign(globalThis, { document });
  Object.assign(globalThis, {
    window: {
      setTimeout,
      clearTimeout,
      addEventListener: (name: string, listener: Listener) => listeners.set(`win:${name}`, listener),
    },
  });
  let calls = 0;
  const client = {
    updatesCount: async () => {
      calls += 1;
      if (calls === 2) throw new Error("synthetic refusal");
      return { unread_count: calls === 1 ? 3 : 1 };
    },
  };
  try {
    await mountNotificationBadge(client);
    assert.equal(badge.textContent, "3");
    document.visibilityState = "hidden";
    required(listeners.get("doc:visibilitychange"))();
    document.visibilityState = "visible";
    required(listeners.get("doc:visibilitychange"))();
    required(listeners.get("doc:visibilitychange"))();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2, "one return causes one read");
    assert.equal(badge.hidden, true, "the refused read cannot leave a stale count visible");
    document.visibilityState = "hidden";
    required(listeners.get("doc:visibilitychange"))();
    document.visibilityState = "visible";
    required(listeners.get("doc:visibilitychange"))();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2, "reconnect respects the failed read backoff");
    t.mock.timers.tick(120_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 3);
    assert.equal(badge.textContent, "1");
  } finally {
    globalThis.document = savedDocument;
    globalThis.window = savedWindow;
  }
});

test("an older initial unread response cannot overwrite the returned page's newer count", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const badge = new StubBadge();
  const savedDocument = globalThis.document;
  const savedWindow = globalThis.window;
  const listeners = new Map<string, Listener>();
  const document = {
    visibilityState: "visible",
    getElementById: () => badge,
    addEventListener: (name: string, listener: Listener) => {
      const previous = listeners.get(`doc:${name}`);
      listeners.set(`doc:${name}`, (event) => {
        previous?.(event);
        listener(event);
      });
    },
  };
  Object.assign(globalThis, { document });
  Object.assign(globalThis, {
    window: {
      setTimeout,
      clearTimeout,
      addEventListener: (name: string, listener: Listener) => listeners.set(`win:${name}`, listener),
    },
  });
  let finishFirst: ((count: { unread_count: number }) => void) | undefined;
  let calls = 0;
  const client = {
    updatesCount: () => {
      calls += 1;
      return calls === 1
        ? new Promise((resolve) => {
            finishFirst = resolve;
          })
        : Promise.resolve({ unread_count: 1 });
    },
  };
  try {
    const initial = mountNotificationBadge(client);
    document.visibilityState = "hidden";
    required(listeners.get("doc:visibilitychange"))();
    document.visibilityState = "visible";
    required(listeners.get("doc:visibilitychange"))();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(badge.textContent, "1");
    required(finishFirst)({ unread_count: 4 });
    await initial;
    assert.equal(badge.textContent, "1", "stale first read is ignored");
  } finally {
    globalThis.document = savedDocument;
    globalThis.window = savedWindow;
  }
});

test("mountPrefs migrates a legacy key exactly once, and never over a choice made since", () => {
  const map = new Map([["doctorcre.presentation.v1", JSON.stringify({ theme: "light" })]]);
  const storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
    getItem: (key) => (map.has(key) ? required(map.get(key)) : null),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
  const options = { storageKey: "doctorcre.visual-preferences", legacyKeys: ["doctorcre.presentation.v1"] };
  assert.deepEqual(migratePreferences(storage, options), { theme: "light" });
  assert.equal(map.get("doctorcre.visual-preferences"), JSON.stringify({ theme: "light" }));
  assert.equal(map.has("doctorcre.presentation.v1"), false, "the legacy key is consumed, so the read happens once");

  map.set("doctorcre.visual-preferences", JSON.stringify({ theme: "dark" }));
  map.set("doctorcre.presentation.v1", JSON.stringify({ theme: "light" }));
  assert.deepEqual(
    migratePreferences(storage, options),
    { theme: "dark" },
    "a choice made since is never overwritten by an older one",
  );
  assert.equal(map.has("doctorcre.presentation.v1"), false);
  assert.deepEqual(migratePreferences(null, options), {}, "storage is a convenience, never a requirement");
  assert.deepEqual(migratePreferences(storage), { theme: "dark" }, "the defaults are the live page's keys");
});

test("the shell and Settings remember the last palette of each mode", () => {
  const key = "doctorcre.visual-preferences";
  const savedDocument = globalThis.document;
  for (const [saved, legacy] of [
    ['{"theme":"light"}', "night"],
    ["{invalid", "light"],
  ] as const) {
    const dom = new JSDOM(
      `<button data-pref="theme" data-on="dark" data-off="light"></button>
      <input type="radio" name="theme-palette" value="matte-paper">
      <input type="radio" name="theme-palette" value="midnight-slate">`,
      { url: "https://app.test/settings" },
    );
    try {
      const { document, localStorage } = dom.window;
      Object.assign(globalThis, { document });
      localStorage.setItem(key, saved);
      localStorage.setItem("dealroom-theme", legacy);
      mountPrefs({ storage: localStorage });
      const { dataset } = document.documentElement;
      assert.deepEqual([dataset.theme, dataset.palette], ["light", "daylight"]);

      const radio = (value: string) => required(document.querySelector<HTMLInputElement>(`input[value="${value}"]`));
      const toggle = required(document.querySelector("button"));
      radio("matte-paper").click();
      assert.equal(dataset.palette, "matte-paper");
      assert.equal(localStorage.getItem("dealroom-theme"), "light");
      radio("midnight-slate").click();
      assert.deepEqual([dataset.theme, dataset.palette], ["dark", "midnight-slate"]);
      assert.equal(localStorage.getItem("dealroom-theme"), "night");
      toggle.click();
      assert.deepEqual([dataset.theme, dataset.palette], ["light", "matte-paper"]);
      assert.equal(radio("matte-paper").checked, true);
      assert.equal(localStorage.getItem("dealroom-theme"), "light");
      assert.deepEqual(JSON.parse(localStorage.getItem(key) ?? "{}"), {
        theme: "light",
        palettes: { dark: "midnight-slate", light: "matte-paper" },
        density: "comfortable",
        motion: "full",
      });
      toggle.click();
      assert.deepEqual([dataset.theme, dataset.palette], ["dark", "midnight-slate"]);
      assert.equal(radio("midnight-slate").checked, true);
      assert.equal(localStorage.getItem("dealroom-theme"), "night");
    } finally {
      Object.assign(globalThis, { document: savedDocument });
      dom.window.close();
    }
  }
});
