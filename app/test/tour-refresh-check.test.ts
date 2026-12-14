import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { JSDOM } from "jsdom";
import { buildToursAppScript } from "./tours-app-loader.ts";

type TourDetail = { id: string; name: string; stops: unknown[] };

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type JsdomHarnessModule = {
  openDom: (html: string, options: ConstructorParameters<typeof JSDOM>[1]) => JSDOM;
};
function isJsdomHarnessModule(value: unknown): value is JsdomHarnessModule {
  return typeof value === "object" && value !== null && "openDom" in value && typeof value.openDom === "function";
}
const jsdomHarnessModule: unknown = await import(import.meta.resolve("./jsdom-harness.mjs"));
if (!isJsdomHarnessModule(jsdomHarnessModule)) throw new Error("Missing expected exports from ./jsdom-harness.mjs");
const { openDom } = jsdomHarnessModule;

const tourHtml = readFileSync(new URL("../tours/route-editor.html", import.meta.url), "utf8");
const tourScript = await buildToursAppScript();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const tourIds = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
async function openTour(detailRead: (data: TourDetail) => TourDetail) {
  const dom = openDom(tourHtml, { url: "https://app.doctorcre.com/tours", runScripts: "outside-only" });
  dom.window.TextEncoder = TextEncoder;
  const reads: string[] = [];
  Object.assign(dom.window, {
    fetch: async (path: string) => {
      const url = new URL(path, dom.window.location.href);
      reads.push(url.pathname);
      let data: TourDetail | { tours: { id: string; name: string }[] };
      if (url.pathname === "/api/tours/library")
        data = { tours: tourIds.map((id, i) => ({ id, name: `Demo Tour ${i ? "B" : "A"}` })) };
      else if (url.pathname === "/api/tours/detail") {
        const i = tourIds.indexOf(required(url.searchParams.get("tour_id")));
        data = { id: required(tourIds[i]), name: `Demo Tour ${i ? "B" : "A"}`, stops: [] };
        data = detailRead(data);
      } else if (url.pathname === "/api/tours/selection-cart") {
        return { ok: false, json: async () => ({ error: "not_found" }) };
      } else throw new Error(`Unexpected Tour request: ${path}`);
      return { ok: true, json: async () => ({ data }) };
    },
  });
  dom.window.eval(tourScript);
  await settle();
  return { dom, doc: dom.window.document, reads };
}

test("automatic refresh updates selected Tour details and preserves unsaved notes", async (t) => {
  let revision = 1;
  const app = await openTour((data) => ({ ...data, name: `Demo Tour revision ${revision}` }));
  t.after(() => app.dom.window.close());
  required(app.doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  revision = 2;
  app.dom.window.dispatchEvent(new app.dom.window.Event("online"));
  await settle();
  await settle();
  assert.equal(required(app.doc.querySelector("#tour-name")).textContent, "Demo Tour revision 2");
  const notes = required(app.doc.querySelector<HTMLTextAreaElement>("#cheat-content"));
  notes.value = "Synthetic unsaved note";
  notes.dispatchEvent(new app.dom.window.Event("input", { bubbles: true }));
  const before = app.reads.filter((path) => path === "/api/tours/detail").length;
  revision = 3;
  app.dom.window.dispatchEvent(new app.dom.window.Event("online"));
  await settle();
  await settle();
  assert.equal(app.reads.filter((path) => path === "/api/tours/detail").length, before);
  assert.equal(notes.value, "Synthetic unsaved note");
});
