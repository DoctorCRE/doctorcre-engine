import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isUiAsset } from "./ui-bundle.mjs";

type Reference = { reference: string; dynamic: boolean };

function codeReferences(path: string, source: string): Reference[] {
  const literal = (pattern: RegExp) =>
    [...source.matchAll(pattern)].map((match) => ({ reference: match[1] ?? "", dynamic: false }));
  if (path.endsWith(".html")) return literal(/<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+)["']/g);
  if (/\.m?js$/.test(path)) {
    return [
      ...source.matchAll(
        /\b(?:from\s*|import\s*\(\s*|import\s*)["']([^"']+)["']|new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url/g,
      ),
    ].map((match) => ({ reference: match[1] || match[2] || "", dynamic: /^import\s*\(/.test(match[0]) }));
  }
  if (path.endsWith(".css")) return literal(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g);
  return [];
}

// The tour page is the root. Follow only literal local code dependencies;
// fetches, session reads, provider tiles and captured audio never enter this set.
export async function offlineTourShell(
  readSource: (path: string) => Promise<Buffer | string | null | undefined>,
): Promise<{ cache: string; files: string[] }> {
  const sources = new Map<string, string>();
  async function visit(path: string) {
    if (sources.has(path)) return;
    const bytes = await readSource(path.slice(1));
    assert.ok(bytes != null, `missing offline shell dependency: ${path}`);
    const source = String(bytes);
    sources.set(path, source);
    for (const { reference, dynamic } of codeReferences(path, source)) {
      if (!reference.startsWith(".") && !reference.startsWith("/")) continue;
      const url = new URL(reference, `https://offline.invalid${path}`);
      if (url.origin !== "https://offline.invalid") continue;
      // Tour day supplies no basemap style. Its ordered itinerary works
      // without the optional engine, worker and provider styling.
      if (url.pathname.startsWith("/tours/vendor/maplibre-gl-")) continue;
      // Optional UI islands stay online-only. Static imports and their shared
      // chunks must be cached so the shell can mount without a connection.
      if (dynamic && isUiAsset(url.pathname.slice(1))) continue;
      if (!/\.(?:html|css|m?js)$/.test(url.pathname)) continue;
      assert.ok(
        ["/data/fixtures/deal-documents.mjs", "/data/fixtures/practice-origination.mjs"].includes(url.pathname) ||
          /^\/(?:js|css|tours)\/.+\.(?:html|css|m?js)$/.test(url.pathname),
        `unsupported offline code dependency: ${reference}`,
      );
      await visit(url.pathname);
    }
  }
  await visit("/tours/day.html");
  const shell = [...sources].sort(([left], [right]) => (left < right ? -1 : 1));
  const hash = createHash("sha256");
  for (const [path, source] of shell) hash.update(path).update("\0").update(source).update("\0");
  return { cache: `doctorcre-tour-day-shell-${hash.digest("hex")}`, files: shell.map(([path]) => path) };
}
