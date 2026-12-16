import { readFile } from "node:fs/promises";
export const autoRefreshScript =
  "const sessionFetch = (...args) => fetch(...args);\n" +
  (
    await Promise.all(
      ["read-budget.mjs", "current-read.mjs", "read-on-resume.mjs", "visibility-poll.mjs", "auto-refresh.mjs"].map(
        (name) => readFile(new URL(`../js/${name}`, import.meta.url), "utf8"),
      ),
    )
  )
    .map((s) =>
      s
        .replace(/^export \{[^\n]*\n/gm, "")
        .replace(/^import [^\n]*\n/gm, "")
        .replace(/^export /gm, ""),
    )
    .join("\n");
