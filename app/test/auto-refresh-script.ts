import { readFile } from "node:fs/promises";
import { transform } from "esbuild";

const files = ["read-budget.ts", "current-read.ts", "read-on-resume.ts", "visibility-poll.ts", "auto-refresh.ts"];

const parts = await Promise.all(
  files.map(async (name) => {
    const source = await readFile(new URL(`../src/ui/js/${name}`, import.meta.url), "utf8");
    const { code } = await transform(source, { loader: "ts", target: "es2022" });
    return code
      .replace(/^export \{[^\n]*\n/gm, "")
      .replace(/^import [^\n]*\n/gm, "")
      .replace(/^export /gm, "");
  }),
);

export const autoRefreshScript = `const sessionFetch = (...args) => fetch(...args);\n${parts.join("\n")}`;
