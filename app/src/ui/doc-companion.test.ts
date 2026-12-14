import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { type DocPanel, docReturnPath, mountDocCompanion, setDocFocus } from "./doc-companion.ts";

test("Ask Doc returns only to a same-origin screen path", () => {
  const origin = "https://example.test";
  assert.equal(docReturnPath("/deals?deal=example&view=list", origin), "/deals?deal=example&view=list");
  assert.equal(docReturnPath("/", origin), "/");
  for (const path of [
    "//evil.com",
    "https://evil.com",
    "/\\evil.com",
    "/a/..//evil.com",
    "/\t/evil.com",
    "/doc-chats",
    "/doc-chats/",
    "/doc-chats.html",
    "/deals/../doc-chats?chat=example",
  ]) {
    assert.equal(docReturnPath(path, origin), null, path);
  }
});

test("Escape closes docked Ask Doc while its question is still disabled", async (t) => {
  const { window } = new JSDOM("<main><button>Calendar</button></main>", { url: "https://example.test/calendar" });
  const { document } = window;
  const globals = {
    window,
    location: window.location,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    AbortController: window.AbortController,
    matchMedia: () => Object.assign(new window.EventTarget(), { matches: false }),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.after(() => {
    window.dispatchEvent(new window.Event("doctorcre-session-invalidated"));
    window.close();
  });
  window.HTMLDialogElement.prototype.show = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  let panel: DocPanel | undefined;
  const rendered = new Promise<void>((resolve) => {
    mountDocCompanion(
      document,
      () => ({ key: "page:calendar", label: "Calendar", href: "/doc-chats", suggestions: [] }),
      () => () => {},
      async () => ({
        mountCompanionChat(host) {
          let generation: number | undefined;
          return {
            update(key, next) {
              panel = next;
              if (key === generation) return;
              generation = key;
              const question = document.createElement("textarea");
              question.id = "docQuestion";
              question.disabled = true;
              host.replaceChildren(question);
              resolve();
            },
            dispose() {},
          };
        },
      }),
    );
  });
  const calendar = document.querySelector("button");
  assert.ok(calendar);
  const askDoc = () =>
    calendar.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, altKey: true, code: "KeyJ" }));
  const pressEscape = () => {
    document.activeElement?.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
  };
  calendar.focus();
  askDoc();
  const stylesheet = document.querySelector('link[href="/css/doc-chats.css"]');
  assert.ok(stylesheet);
  stylesheet.dispatchEvent(new window.Event("load"));
  await rendered;
  const companion = document.querySelector<HTMLDialogElement>("#docCompanion");
  assert.ok(companion?.open);
  assert.equal(document.activeElement?.id, "docCompanion");
  pressEscape();
  assert.equal(companion.open, false);
  assert.equal(document.activeElement, calendar);

  askDoc();
  const question = companion.querySelector("textarea");
  assert.ok(question && panel);
  question.disabled = false;
  question.focus();
  panel.state({ clean: true, working: false, answered: "", files: false });
  setDocFocus({ key: "deal:example", label: "Example deal", href: "/doc-chats?deal=example", suggestions: [] });
  await Promise.resolve();
  assert.ok(companion.querySelector("textarea")?.disabled);
  assert.equal(document.activeElement?.id, "docCompanion");
  pressEscape();
  assert.equal(companion.open, false);

  askDoc();
  calendar.focus();
  panel.state({ clean: true, working: false, answered: "", files: false });
  setDocFocus({ key: "deal:other", label: "Another deal", href: "/doc-chats?deal=other", suggestions: [] });
  await Promise.resolve();
  assert.equal(panel.launch.originKey, "deal:other");
  assert.equal(document.activeElement, calendar);
  let calendarEscapes = 0;
  calendar.addEventListener("keydown", (event) => {
    if (event.key === "Escape") calendarEscapes++;
  });
  pressEscape();
  assert.equal(calendarEscapes, 1);
  assert.equal(companion.open, true);
});
