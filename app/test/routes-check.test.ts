import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import {
  navigationItems,
  routeContract,
  routeEntries,
  sectionForRoute,
  switcherUtilityPages,
} from "../src/ui/js/routes.ts";

test("retired tour day is absent from section lookup", () => {
  assert.equal(sectionForRoute["/tours/day.html"], undefined);
});

type RoutesModuleModule = {
  routeKey(path: string): string;
};
function isRoutesModuleModule(value: unknown): value is RoutesModuleModule {
  return typeof value === "object" && value !== null && "routeKey" in value && typeof value.routeKey === "function";
}
const routesModule: unknown = await import(import.meta.resolve("../src/ui/js/routes.ts"));
if (!isRoutesModuleModule(routesModule)) throw new Error("Missing expected exports from ../src/ui/js/routes.ts");
const { routeKey } = routesModule;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}
if (
  !("redirects" in routeContract) ||
  typeof routeContract.redirects !== "object" ||
  routeContract.redirects === null
) {
  throw new Error("Expected route redirects");
}
const redirects: Record<string, unknown> = { ...routeContract.redirects };

test("the opt-in inbox and its card URLs resolve to the inbox page, and card IDs stay encoded", async () => {
  const { build } = await import("esbuild");
  const bundle = await build({
    entryPoints: ["src/ui/home/routes.tsx"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  const homeRoutes: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(required(bundle.outputFiles[0]).contents).toString("base64")}`
  );
  if (
    typeof homeRoutes !== "object" ||
    homeRoutes === null ||
    !("recordRoutes" in homeRoutes) ||
    typeof homeRoutes.recordRoutes !== "object" ||
    homeRoutes.recordRoutes === null ||
    !("card" in homeRoutes.recordRoutes) ||
    typeof homeRoutes.recordRoutes.card !== "function"
  ) {
    throw new Error("Expected Home card routes");
  }
  const card: unknown = homeRoutes.recordRoutes.card("task:a/b?x=y");
  if (typeof card !== "string") throw new Error("Expected a card URL");
  assert.equal(card, "/inbox/card/task%3Aa%2Fb%3Fx%3Dy");
  assert.equal(routeContract.routes[routeKey(card)], "inbox.html");
  assert.equal(routeContract.routes[routeKey("/inbox")], "inbox.html");
  assert.equal(routeKey("/inbox/card/a/b"), "/inbox/card/a/b");
  assert.equal(routeContract.routes["/"], "workspace.html", "Home stays the classic dashboard");
});

test("routes are unique and navigation reaches existing pages", async () => {
  const paths = [...routeEntries.map(([path]) => path), ...Object.keys(redirects)];
  assert.equal(new Set(paths).size, paths.length);
  for (const [, asset] of routeEntries) {
    await access(new URL("../" + asset, import.meta.url));
  }
  for (const item of navigationItems) assert.ok(routeContract.routes[item.href] || redirects[item.href], item.href);
});

test("Review workflows is absent from the quick switcher while its redirect route stays intact", () => {
  assert.equal(
    switcherUtilityPages.some((item) => item.href === "/review-workflows" || item.label === "Review workflows"),
    false,
  );
  assert.equal(routeContract.routes["/review-workflows"], "review-workflows-moved.html");
  assert.equal(sectionForRoute["/review-workflows"], "/");
});
