import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountReleaseRefresh } from "../src/ui/new-version.ts";

const MODULE = "/js/ui-panel.generated.js?v=0123456789abcdef";

function setup(t: TestContext, loaded: string | null = "release-one") {
  const { window } = new JSDOM(
    "<input id=search><input id=pinned type=checkbox><input id=time type=time><select id=schedule><option>Daily<option>Weekly</select><textarea id=note></textarea><form id=compose><textarea id=body></textarea></form><div id=memo contenteditable></div><dialog></dialog>",
    {
      url: "https://app.example.test",
      pretendToBeVisual: true,
    },
  );
  t.after(() => window.close());
  class Resource {
    serverTiming: { name: string; description: string }[];
    name: string;
    responseStatus: number;
    constructor(version: string | null, path = "/release-probe", status = 200) {
      this.serverTiming = version ? [{ name: "version", description: version }] : [];
      this.name = new URL(path, window.location.href).href;
      this.responseStatus = status;
    }
  }
  let report: ((list: { getEntries: () => Resource[] }) => void) | undefined;
  class Observer {
    constructor(callback: typeof report) {
      report = callback;
    }
    observe() {}
  }
  Object.defineProperties(window, {
    PerformanceResourceTiming: { value: Resource },
    PerformanceObserver: { value: Observer },
  });
  Object.defineProperty(window.performance, "getEntriesByType", { value: () => [new Resource(loaded)] });
  const reload = t.mock.fn();
  const document = window.document;
  let visibility: DocumentVisibilityState = "visible";
  Object.defineProperty(document, "visibilityState", { get: () => visibility });
  const field = <T extends Element>(selector: string) => {
    const element = document.querySelector<T>(selector);
    assert.ok(element);
    return element;
  };
  return {
    window,
    reload,
    search: () => field<HTMLInputElement>("#search"),
    pinned: () => field<HTMLInputElement>("#pinned"),
    time: () => field<HTMLInputElement>("#time"),
    schedule: () => field<HTMLSelectElement>("#schedule"),
    compose: () => field<HTMLFormElement>("#compose"),
    body: () => field<HTMLTextAreaElement>("#body"),
    note: () => field<HTMLTextAreaElement>("#note"),
    memo: () => field<HTMLElement>("#memo"),
    dialog: () => field<HTMLDialogElement>("dialog"),
    mount: () => mountReleaseRefresh(document, reload),
    receive: (...versions: (string | null)[]) =>
      report?.({ getEntries: () => versions.map((version) => new Resource(version)) }),
    receiveModule: (version: string | null, status: number, path = MODULE) =>
      report?.({ getEntries: () => [new Resource(version, path, status)] }),
    show: (state: DocumentVisibilityState) => {
      visibility = state;
      document.dispatchEvent(new window.Event("visibilitychange"));
    },
    type: (element: HTMLElement, text: string) => {
      if (element instanceof window.HTMLInputElement || element instanceof window.HTMLTextAreaElement)
        element.value = text;
      else element.textContent = text;
      element.dispatchEvent(new window.Event("input", { bubbles: true }));
    },
  };
}

test("a newer release never shows a notice or reloads while the partner can see the page", (t) => {
  const { window, reload, mount, receive, show } = setup(t);
  mount();
  receive("release-one", "release-two", null);
  show("visible");
  assert.equal(reload.mock.callCount(), 0);
  assert.equal(window.document.querySelector(".app-new-version"), null);
  assert.doesNotMatch(window.document.body.textContent ?? "", /new version/i);

  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
  assert.equal(window.sessionStorage.getItem("doctorcre.app-release-refresh:release-two"), "1");
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a refused stale script reloads an idle visible tab once per release", (t) => {
  const { reload, mount, receiveModule, show } = setup(t);
  mount();
  receiveModule("release-two", 404);
  assert.equal(reload.mock.callCount(), 1);
  receiveModule("release-two", 404);
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("only a refused fingerprinted script from a different release reloads a visible tab", (t) => {
  const { reload, mount, receiveModule } = setup(t);
  mount();
  receiveModule("release-one", 404);
  receiveModule(null, 404);
  receiveModule("release-two", 200);
  receiveModule("release-two", 404, "/js/ui-panel.generated.js");
  receiveModule("release-two", 404, `${MODULE}&extra=1`);
  receiveModule("release-two", 404, "/css/app.css?v=0123456789abcdef");
  receiveModule("release-two", 404, `/api/resource?path=${MODULE}`);
  assert.equal(reload.mock.callCount(), 0);
});

test("a refused stale script waits for a hidden tab and cleared draft", (t) => {
  const { reload, mount, receiveModule, show, note, type } = setup(t);
  mount();
  type(note(), "Example draft");
  receiveModule("release-two", 404);
  assert.equal(reload.mock.callCount(), 0);
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  type(note(), "");
  assert.equal(reload.mock.callCount(), 0);
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a refused stale script waits for a hidden tab with no focused field or open dialog", (t) => {
  const { reload, mount, receiveModule, show, schedule, dialog } = setup(t);
  mount();
  schedule().focus();
  receiveModule("release-two", 404);
  assert.equal(reload.mock.callCount(), 0);

  schedule().blur();
  dialog().setAttribute("open", "");
  receiveModule("release-two", 404);
  assert.equal(reload.mock.callCount(), 0);
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  dialog().removeAttribute("open");
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a release that arrives while the tab is hidden reloads at once", (t) => {
  const { reload, mount, receive, show } = setup(t);
  mount();
  show("hidden");
  receive("release-one");
  assert.equal(reload.mock.callCount(), 0);
  receive("release-two");
  assert.equal(reload.mock.callCount(), 1);
});

test("an open dialog holds the release until a later hidden moment", (t) => {
  const { reload, mount, receive, show, dialog } = setup(t);
  mount();
  dialog().setAttribute("open", "");
  receive("release-two");
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  dialog().removeAttribute("open");
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("typed text holds the release until it is cleared", (t) => {
  const { reload, mount, receive, show, note, type } = setup(t);
  mount();
  receive("release-two");
  type(note(), "Call back about the lease");
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  type(note(), "");
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a draft in an editable area holds the release until the area is gone", (t) => {
  const { reload, mount, receive, show, memo, type } = setup(t);
  mount();
  receive("release-two");
  type(memo(), "Ask about parking");
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  memo().remove();
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a focused editable area holds the release", (t) => {
  const { reload, mount, receive, show, memo } = setup(t);
  mount();
  receive("release-two");
  memo().focus();
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);
});

test("every focused field holds the release until it is left alone", (t) => {
  const { reload, mount, receive, show, search, pinned, time, schedule, note, memo } = setup(t);
  mount();
  receive("release-two");
  const fields = [search(), pinned(), time(), schedule(), note(), memo()];
  for (const field of fields) {
    field.focus();
    show("hidden");
    assert.equal(reload.mock.callCount(), 0, field.id);
    show("visible");
    field.blur();
  }
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a draft in a field whose default value follows its value holds the release until it is reverted", (t) => {
  const { reload, mount, receive, show, note, type } = setup(t);
  mount();
  receive("release-two");
  note().focus();
  type(note(), "Hi Example, following up on the lease");
  note().defaultValue = note().value;
  note().blur();
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  type(note(), "");
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a draft in a field that mirrors its value holds the release until the field is gone", (t) => {
  const { reload, mount, receive, show, note, type } = setup(t);
  mount();
  receive("release-two");
  note().focus();
  type(note(), "Hi Example");
  note().defaultValue = note().value;
  note().blur();
  note().remove();
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a draft is measured against the value the partner started from, and refocusing does not reset it", (t) => {
  const { reload, mount, receive, show, search, type } = setup(t);
  search().value = "restored filter";
  mount();
  receive("release-two");
  search().focus();
  type(search(), "restored filter plus more");
  search().blur();
  search().focus();
  search().blur();
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  type(search(), "restored filter");
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a reverted draft stops counting, so a value the page fills in later does not hold a release", (t) => {
  const { reload, mount, receive, show, search, type } = setup(t);
  mount();
  receive("release-two");
  search().focus();
  type(search(), "a");
  type(search(), "");
  search().blur();
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);

  show("visible");
  receive("release-three");
  search().value = "restored filter";
  search().focus();
  search().blur();
  show("hidden");
  assert.equal(reload.mock.callCount(), 2);
});

test("a time chosen and left does not hold the release", (t) => {
  const { reload, mount, receive, show, time, type } = setup(t);
  mount();
  receive("release-two");
  time().focus();
  type(time(), "09:30");
  time().blur();
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("resetting the form releases a draft whose default value follows its value", (t) => {
  const { window, reload, mount, receive, show, body, compose, type } = setup(t);
  mount();
  receive("release-two");
  body().focus();
  type(body(), "Hi Example");
  body().defaultValue = body().value;
  body().blur();
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  compose().dispatchEvent(new window.Event("reset", { bubbles: true }));
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a focused text field holds the release, and filled-in page values do not", (t) => {
  const { reload, mount, receive, show, search } = setup(t);
  search().value = "restored filter";
  mount();
  receive("release-two");
  search().focus();
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);

  show("visible");
  search().blur();
  show("hidden");
  assert.equal(reload.mock.callCount(), 1);
});

test("a stale edge cannot reload the same release twice, and the next release still refreshes", (t) => {
  const before = setup(t);
  before.mount();
  before.receive("release-two");
  before.show("hidden");
  assert.equal(before.reload.mock.callCount(), 1);

  // The reloaded tab keeps its session storage but gets the old navigation again.
  const after = setup(t);
  for (const [key, value] of Object.entries(before.window.sessionStorage))
    after.window.sessionStorage.setItem(key, value);
  after.mount();
  after.show("hidden");
  after.receive("release-two");
  assert.equal(after.reload.mock.callCount(), 0);
  after.receive("release-three");
  assert.equal(after.reload.mock.callCount(), 1);
});

test("no reload when the attempt cannot be remembered", (t) => {
  const { window, reload, mount, receive, show } = setup(t);
  t.mock.method(window.Storage.prototype, "setItem", () => {
    throw new window.DOMException("Storage full", "QuotaExceededError");
  });
  const warn = t.mock.method(console, "warn", () => {});
  mount();
  receive("release-two");
  show("hidden");
  assert.equal(reload.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 1);
});

test("stays idle when the page's own release is unknown", (t) => {
  const { reload, mount, receive, show } = setup(t, null);
  mount();
  show("hidden");
  receive("release-two");
  assert.equal(reload.mock.callCount(), 0);
});
