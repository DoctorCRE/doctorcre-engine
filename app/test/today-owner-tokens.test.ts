import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("The app layout reserves chrome for commands and status", () => {
  const layout = readFileSync(new URL("../js/app-layout.js", import.meta.url), "utf8");
  assert.match(layout, /id="appTabsSlot"/);
  assert.match(layout, /id="appStatusLine"/);
  assert.doesNotMatch(layout, /id="appToday(?:Toggle)?"/);
});
