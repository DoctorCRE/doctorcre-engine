import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";
import * as routes from "../../src/ui/js/routes.ts";

test("the partner menu and switcher omit retired destinations", async () => {
  const navigation: unknown = await import(new URL("../../src/ui/js/navigation.ts", import.meta.url).href);
  assert.ok(
    typeof navigation === "object" &&
      navigation !== null &&
      "appShellMarkup" in navigation &&
      typeof navigation.appShellMarkup === "function",
  );
  // The legacy shell renderer takes the pathname and returns HTML.
  const appShellMarkup = navigation.appShellMarkup as (pathname: string) => string;
  assert.ok("switcherUtilityPages" in routes);
  const { switcherUtilityPages } = routes;
  assert.ok(Array.isArray(switcherUtilityPages));
  const pages: unknown[] = switcherUtilityPages;
  const labels = pages.map((page) => {
    assert.ok(typeof page === "object" && page !== null && "label" in page && typeof page.label === "string");
    return page.label;
  });
  expect(appShellMarkup("/")).not.toMatch(/>Events<|>Doc Activity<|\/work-requests|\/control-room/);
  expect(labels).not.toContain("Doc Activity");
});
