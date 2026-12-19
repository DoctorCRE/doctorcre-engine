import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { ensureBrowserAssets } from "./browser-assets.ts";

type ChatPage = {
  boot(): Promise<void>;
  takeList(options?: { cursor: string }): Promise<void>;
  view: { list: { rows: { title: string }[] } };
};
function isChatPage(value: unknown): value is ChatPage {
  return (
    typeof value === "object" &&
    value !== null &&
    "boot" in value &&
    typeof value.boot === "function" &&
    "takeList" in value &&
    typeof value.takeList === "function" &&
    "view" in value &&
    typeof value.view === "object" &&
    value.view !== null &&
    "list" in value.view &&
    typeof value.view.list === "object" &&
    value.view.list !== null &&
    "rows" in value.view.list &&
    Array.isArray(value.view.list.rows)
  );
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type FixtureClientModule = {
  createFixtureClient: (options: {
    seedUrl: string;
  }) => Promise<{ listDocConversations(options: { limit: number }): Promise<unknown> }>;
};
function isFixtureClientModule(value: unknown): value is FixtureClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createFixtureClient" in value &&
    typeof value.createFixtureClient === "function"
  );
}
const fixtureClientModule: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
if (!isFixtureClientModule(fixtureClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/fixture-client.ts");
const { createFixtureClient } = fixtureClientModule;

const root = new URL("../", import.meta.url);
const source = await readFile(new URL("src/ui/js/conversations.ts", root), "utf8");
await ensureBrowserAssets();
const bundle = await build({
  stdin: {
    contents: source.replace("\nvoid boot();", "\nexport { boot, takeList };"),
    resolveDir: new URL("src/ui/js/", root).pathname,
    loader: "ts",
  },
  plugins: [
    {
      name: "transport",
      setup(b) {
        b.onLoad({ filter: /private-session\.ts$/ }, () => ({
          contents: "export const sessionFetch = (...args) => fetch(...args);",
        }));
      },
    },
  ],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "page",
  define: { "import.meta.url": JSON.stringify(new URL("src/ui/js/conversations.ts", root).href) },
});
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
for (const status of [401, 403])
  test(`F01: denied Doc Chat pagination (${status}) clears all private titles and fences a late read`, async (t) => {
    const dom = new JSDOM(await readFile(new URL("conversations.html", root), "utf8"), {
      url: "http://localhost/doc-chats?mode=live",
      runScripts: "outside-only",
    });
    t.after(() => dom.window.close());
    const win = dom.window;
    Object.assign(win, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    win.Response = Response;
    win.AbortController = AbortController;
    win.TextEncoder = TextEncoder;
    const fixture = await createFixtureClient({
      seedUrl: `data:application/json;base64,${Buffer.from(await readFile(new URL("data/board-seed.json", root))).toString("base64")}`,
    });
    let deny = false,
      release: (() => void) | undefined,
      held = false;
    win.fetch = async (path, init: RequestInit = {}) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session-A" });
      if (path === "/mcp") {
        if (typeof init.body !== "string") throw new Error("Expected MCP request body");
        const request: unknown = JSON.parse(init.body);
        if (
          typeof request !== "object" ||
          request === null ||
          !("params" in request) ||
          typeof request.params !== "object" ||
          request.params === null ||
          !("name" in request.params)
        ) {
          throw new Error("Expected MCP request params");
        }
        const { name } = request.params;
        if (name === "list-doc-conversations") {
          if (deny) return new Response("{}", { status });
          if (held)
            return new Promise((resolve) => {
              release = () =>
                resolve(
                  Response.json({
                    result: {
                      content: [
                        {
                          type: "text",
                          text: JSON.stringify({
                            conversations: [{ id: "private-late", title: "Late private title" }],
                            more: false,
                          }),
                        },
                      ],
                    },
                  }),
                );
            });
          const data = await fixture.listDocConversations({ limit: 2 });
          return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
        }
        return Response.json({ result: { content: [{ type: "text", text: "{}" }] } });
      }
      return Response.json({});
    };
    win.eval(required(bundle.outputFiles[0]).text);
    const page: unknown = win.page;
    if (!isChatPage(page)) throw new Error("Expected Doc Chats page");
    await page.boot();
    assert.ok(page.view.list.rows.length > 0);
    const title = required(page.view.list.rows[0]).title;
    assert.ok(required(win.document.body.textContent).includes(title));
    held = true;
    const late = page.takeList();
    await pause();
    deny = true;
    await page.takeList({ cursor: "opaque-cursor" });
    assert.deepEqual([...page.view.list.rows], []);
    assert.equal(required(win.document.body.textContent).includes(title), false);
    required(release)();
    await late;
    assert.equal(required(win.document.body.textContent).includes("Late private title"), false);
  });
