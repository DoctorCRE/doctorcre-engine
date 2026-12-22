import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";

type FetchEvent = { request: Request; respondWith(value: Response | Promise<Response>): void };

test("the retired Tour Day shell caches no assets and leaves bookmarks to the network", async () => {
  const assets = await appAssetSnapshot();
  const shell = assets.get("/tours/day-shell.generated.js");
  const worker = assets.get("/tours/day-sw.js");
  assert.ok(shell);
  assert.ok(worker);
  assert.equal(
    shell.body.toString(),
    'self.TOUR_DAY_SHELL = {"cache":"doctorcre-tour-day-shell-retired","files":[]};\n',
  );

  const handlers = new Map<string, (event: FetchEvent) => void>();
  const sandbox = {
    URL,
    self: {
      location: { origin: "https://synthetic.test" },
      addEventListener(type: string, handler: (event: FetchEvent) => void) {
        handlers.set(type, handler);
      },
    },
    importScripts(path: string) {
      assert.equal(path, "/tours/day-shell.generated.js");
      runInNewContext(shell.body.toString(), sandbox);
    },
  };
  runInNewContext(worker.body.toString(), sandbox);
  const handleFetch = handlers.get("fetch");
  assert.ok(handleFetch);
  handleFetch({
    request: new Request("https://synthetic.test/tours/day.html?tour=synthetic"),
    respondWith() {
      assert.fail("retired bookmark intercepted");
    },
  });
});
