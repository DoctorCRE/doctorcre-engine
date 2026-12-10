import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountNewVersionNotice } from "../src/ui/new-version.ts";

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
  }
  Object.defineProperties(window, {
    PerformanceResourceTiming: { value: Resource },
    PerformanceObserver: { value: Observer },
  });
  Object.defineProperty(window.performance, "getEntriesByType", { value: () => [new Resource("release-one")] });
  const reload = t.mock.fn();
  const document = window.document;
  return {
    window,
    reload,
    mount: () => mountNewVersionNotice(document, reload),
    receive: (...versions: string[]) =>
      report?.({ getEntries: () => versions.map((version) => new Resource(version)) }),
    notice: () => document.querySelector<HTMLElement>(".app-new-version"),
    button: (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>(".app-new-version button")].find(
        (button) => (button.getAttribute("aria-label") ?? button.textContent) === name,
      ),
  };
}

test("a newer release shows a notice and never reloads on its own", (t) => {
  const { window, reload, mount, receive, notice } = setup(t);
  const input = window.document.querySelector("input");
  assert.ok(input);
  mount();
  receive("release-one");
  assert.equal(notice(), null);

  receive("release-two");
  assert.equal(reload.mock.callCount(), 0);
  assert.equal(notice()?.parentElement, window.document.body);
  assert.equal(notice()?.getAttribute("role"), "status");
  assert.match(notice()?.textContent ?? "", /A new version is ready/);

  input.focus();
  input.blur();
  receive("release-three");
  assert.equal(reload.mock.callCount(), 0);
  assert.equal(window.document.querySelectorAll(".app-new-version").length, 1);
});

test("Reload is the partner's choice and the answered release stays quiet in this tab", (t) => {
  const { window, reload, mount, receive, notice, button } = setup(t);
  mount();
  receive("release-two");
  button("Reload")?.click();
  assert.equal(reload.mock.callCount(), 1);
  assert.equal(notice(), null);
  assert.equal(window.sessionStorage.getItem("doctorcre.app-release-answered:release-two"), "1");

  // A stale edge still serves the old navigation after the reload.
  mount();
  receive("release-two");
  assert.equal(notice(), null);
  receive("release-three");
  assert.ok(notice());
});

test("closing the notice keeps the page and hides that release only", (t) => {
  const { reload, mount, receive, notice, button } = setup(t);
  mount();
  receive("release-two");
  button("Close new version notice")?.click();
  assert.equal(notice(), null);
  receive("release-two");
  assert.equal(notice(), null);
  receive("release-three");
  assert.ok(notice());
  assert.equal(reload.mock.callCount(), 0);
});

test("Reload still works when the answer cannot be saved", (t) => {
  const { window, reload, mount, receive, button } = setup(t);
  t.mock.method(window.Storage.prototype, "setItem", () => {
    throw new window.DOMException("Storage full", "QuotaExceededError");
  });
  t.mock.method(console, "warn", () => {});
  mount();
  receive("release-two");
  button("Reload")?.click();
  assert.equal(reload.mock.callCount(), 1);
});
