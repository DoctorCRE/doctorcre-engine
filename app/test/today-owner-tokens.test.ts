import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../css/app-shell.css", import.meta.url), "utf8");

test("Today owner spacing and control sizes use the shared tokens", () => {
  assert.match(css, /#appTodayOwners\s*\{[^}]*\bgap:\s*var\(--space-1\)/);
  assert.match(
    css,
    /#appTodayOwners button,\s*#appTodayRetry\s*\{[^}]*\bmin-width:\s*var\(--touch\);\s*min-height:\s*var\(--touch\)/,
  );
});
