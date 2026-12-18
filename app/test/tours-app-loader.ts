import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import { build } from "esbuild";
import { UI_ENTRIES } from "../scripts/ui-bundle.ts";

const appUrl = new URL("../src/ui/tours/app.ts", import.meta.url);

export async function buildToursAppScript(source?: string): Promise<string> {
  const result = await build({
    stdin: {
      contents: source ?? (await readFile(appUrl, "utf8")),
      resolveDir: fileURLToPath(new URL(".", appUrl)),
      sourcefile: "src/ui/tours/app.ts",
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    target: "es2022",
    logLevel: "silent",
    define: { "import.meta.url": JSON.stringify("https://app.doctorcre.com/js/ui-market-map-shell.generated.js") },
    plugins: [
      {
        name: "isolated-tour-transport",
        setup(builder) {
          builder.onResolve({ filter: /\/js\/[^/]+\.js$/ }, async (args) => {
            const entry = Object.entries(UI_ENTRIES).find(([name]) => args.path.endsWith(`/js/${name}.generated.js`));
            if (!entry) return undefined;
            return builder.resolve(fileURLToPath(new URL(`../src/ui/${entry[1]}`, import.meta.url)), {
              kind: args.kind,
              resolveDir: fileURLToPath(new URL("../", import.meta.url)),
            });
          });
          builder.onLoad({ filter: /[/\\](?:js[/\\]app-shell\.js|ui[/\\]js[/\\]private-session\.ts)$/ }, (args) => ({
            contents: args.path.endsWith("private-session.ts")
              ? `export const sessionFetch = (...args) => fetch(...args);
                 export const fetchPartnerIdentity = (init) => sessionFetch('/api/system-work/session', init);`
              : "",
            loader: "js",
          }));
        },
      },
    ],
  });
  const output = result.outputFiles[0];
  if (!output) throw new Error("Tour fixture bundle is empty");
  return output.text;
}

// Imports and module-level helpers that sliced app handlers read from the enclosing scope.
export async function toursAppImports(): Promise<string> {
  const source = await readFile(appUrl, "utf8");
  const nodes = parse(source, { sourceType: "module", plugins: ["typescript"] }).program.body.flatMap((node) =>
    (node.type === "ImportDeclaration" && node.importKind !== "type") || node.type === "VariableDeclaration"
      ? [node]
      : [],
  );
  const declarations = nodes.map((node) => source.slice(node.start ?? 0, node.end ?? 0)).join("\n");
  const names = nodes.flatMap((node) =>
    node.type === "ImportDeclaration"
      ? node.specifiers.flatMap((specifier) =>
          "importKind" in specifier && specifier.importKind === "type" ? [] : [specifier.local.name],
        )
      : node.declarations.flatMap((declarator) => (declarator.id.type === "Identifier" ? [declarator.id.name] : [])),
  );
  return buildToursAppScript(`${declarations}\nObject.assign(globalThis, { ${names.join(",")} });`);
}
