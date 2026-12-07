import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountVersionReload } from "../src/ui/new-version.ts";

function setup(t: TestContext) {
  const { window } = new JSDOM("<input>", { url: "https://app.example.test", pretendToBeVisual: true });
  t.after(() => window.close());
  class Resource {
    serverTiming: { name: string; description: string }[];
    constructor(version: string) {
      this.serverTiming = [{ name: "version", description: version }];
    }
  }
  let report: ((list: { getEntries: () => Resource[] }) => void) | undefined;
  class Observer {
    constructor(callback: typeof report) {
      report = callback;
    }
    observe() {}
    disconnect() {
      report = undefined;
    }
  }
  Object.defineProperties(window, {
    PerformanceResourceTiming: { value: Resource },
    PerformanceObserver: { value: Observer },
  });
  Object.defineProperty(window.performance, "getEntriesByType", { value: () => [new Resource("release-one")] });
  const reload = t.mock.fn();
  return {
    window,
    reload,
    mount: () => mountVersionReload(window.document, reload),
    receive: (...versions: string[]) =>
      report?.({ getEntries: () => versions.map((version) => new Resource(version)) }),
  };
}

test("claims the latest detected release before reloading and honors it on the next mount", (t) => {
  const { window, reload, mount, receive } = setup(t);
  mount();
  receive("release-one");
  assert.equal(reload.mock.callCount(), 0);
  receive("release-two", "release-three", "release-one");
  assert.equal(reload.mock.callCount(), 1);
  assert.equal(window.sessionStorage.getItem("doctorcre.app-reloaded-for:release-three"), "1");

  mount();
  receive("release-three");
  assert.equal(reload.mock.callCount(), 1);
  receive("release-four");
  assert.equal(reload.mock.callCount(), 2);
});

test("defers a version while the input remains focused", async (t) => {
  const { window, reload, mount, receive } = setup(t);
  const input = window.document.querySelector("input");
  assert.ok(input);
  input.focus();
  mount();
  receive("release-two");
  assert.equal(reload.mock.callCount(), 0);
  assert.equal(window.sessionStorage.length, 0);

  input.blur();
  await new Promise((resolve) => window.requestAnimationFrame(resolve));
  assert.equal(reload.mock.callCount(), 1);
});

test("a deferred reload checks if another document in the tab already attempted it", async (t) => {
  const { window, reload, mount, receive } = setup(t);
  const input = window.document.querySelector("input");
  assert.ok(input);
  input.focus();
  mount();
  receive("release-two");
  window.sessionStorage.setItem("doctorcre.app-reloaded-for:release-two", "1");

  input.blur();
  await new Promise((resolve) => window.requestAnimationFrame(resolve));
  assert.equal(reload.mock.callCount(), 0);
  receive("release-three");
  assert.equal(reload.mock.callCount(), 1);
});

test("leaves the page running when the reload guard cannot be saved", (t) => {
  const { window, reload, mount, receive } = setup(t);
  t.mock.method(window.Storage.prototype, "setItem", () => {
    throw new window.DOMException("Storage full", "QuotaExceededError");
  });
  mount();
  receive("release-two");
  assert.equal(reload.mock.callCount(), 0);
});
