import { createHash } from "node:crypto";
import { posix } from "node:path";

// Shipped code, styles and fonts are fetched as `path?v=<token>`, the hash of the bytes served.
// Pages name their scripts and styles with tokens, and an import map sends every module
// specifier, however it was built, to one tokened URL, so a module never loads twice. Styles
// name their imports and fonts by token, so a changed import changes its importer's token.
// The Worker caches a URL for a year only when its token matches this build's table.
export const ASSET_VERSIONS = "asset-versions.json";

type Reference = { at: number; target: string };
type Site = ReadonlyMap<string, Buffer>;

const TOKEN_LENGTH = 16;
const VERSIONED = /\.(?:m?js|css|woff2)$/;
const MODULE = /\.m?js$/;
// esbuild already names its shared chunks by content.
const CHUNK = /^js\/ui-shared-[A-Z0-9]{8}\.generated\.js$/;
// Service workers keep one URL, and the pages and files they precache keep the URLs they cached.
const FIXED = new Set([
  "public-shell/sw.js",
  "public-shell/offline.html",
  "public-shell/session-ended.html",
  "tours/day-sw.js",
  "tours/day-shell.generated.js",
]);
const PATH = String.raw`(?:\.{1,2}\/|\/)[^"'\`\s?#()<>]+?\.(?:m?js|css|woff2)`;
// Inline page scripts keep their CSP hashes, so pages are rewritten only in src and href.
const PAGE_REFERENCE = new RegExp(String.raw`\b(?:src|href)=(["'])(${PATH})\1`, "g");
const STYLE_REFERENCE = new RegExp(String.raw`(["'])(${PATH})\1|url\(\s*(${PATH})\s*\)`, "g");
const HEAD = /<head\b[^>]*>/;

const token = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, TOKEN_LENGTH);
const isVersioned = (path: string) => VERSIONED.test(path) && !CHUNK.test(path) && !FIXED.has(path);
// The portal host serves its pages under its own policy, which admits no import map.
const isAppPage = (site: Site, path: string) =>
  path.endsWith(".html") && !FIXED.has(path) && !path.startsWith("portal/") && HEAD.test(String(site.get(path)));

function references(site: Site, path: string): Reference[] {
  const isStyle = path.endsWith(".css") && !FIXED.has(path);
  const pattern = isAppPage(site, path) ? PAGE_REFERENCE : isStyle ? STYLE_REFERENCE : null;
  if (!pattern) return [];
  const found: Reference[] = [];
  for (const match of String(site.get(path)).matchAll(pattern)) {
    const reference = match[2] ?? match[3] ?? "";
    const target = reference.startsWith("/") ? reference.slice(1) : posix.join(posix.dirname(path), reference);
    const at = match.index + match[0].lastIndexOf(reference) + reference.length;
    if (site.has(target) && isVersioned(target)) found.push({ at, target });
  }
  return found;
}

function rewrite(text: string, found: Reference[], versions: ReadonlyMap<string, string>) {
  let out = "";
  let from = 0;
  for (const { at, target } of found) {
    out += `${text.slice(from, at)}?v=${versions.get(target)}`;
    from = at;
  }
  return out + text.slice(from);
}

// Tarjan's algorithm: each group of mutually importing styles comes after everything it imports.
function importOrder(nodes: string[], edges: ReadonlyMap<string, Reference[]>) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const groups: string[][] = [];
  const visit = (node: string) => {
    index.set(node, index.size);
    low.set(node, index.get(node) ?? 0);
    stack.push(node);
    for (const { target } of edges.get(node) ?? []) {
      if (!index.has(target)) visit(target);
      if (stack.includes(target)) low.set(node, Math.min(low.get(node) ?? 0, low.get(target) ?? 0));
    }
    if (low.get(node) !== index.get(node)) return;
    groups.push(stack.splice(stack.indexOf(node)).sort());
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return groups;
}

export function versionAssets(site: Site) {
  const paths = [...site.keys()].sort();
  const edges = new Map(paths.map((path) => [path, references(site, path)]));
  const versions = new Map<string, string>();
  const rewritten = (path: string) => {
    const found = (edges.get(path) ?? []).filter(({ target }) => versions.has(target));
    const bytes = site.get(path) ?? Buffer.alloc(0);
    return found.length ? Buffer.from(rewrite(String(bytes), found, versions)) : bytes;
  };
  for (const group of importOrder(paths.filter(isVersioned), edges)) {
    const [only] = group;
    if (only !== undefined && group.length === 1 && !edges.get(only)?.some(({ target }) => target === only)) {
      versions.set(only, token(rewritten(only)));
      continue;
    }
    // A cycle has no fixed point of per-file hashes, so its members share one token over all of them.
    const parts = group.flatMap((path) => [Buffer.from(`${path}\0`), rewritten(path), Buffer.from("\0")]);
    const shared = token(Buffer.concat(parts));
    for (const path of group) versions.set(path, shared);
  }
  const modules = [...versions].filter(([path]) => MODULE.test(path));
  const imports = Object.fromEntries(modules.map(([path, version]) => [`/${path}`, `/${path}?v=${version}`]));
  const importMap = `<script type="importmap">${JSON.stringify({ imports })}</script>`;
  const finished = (path: string) =>
    isAppPage(site, path)
      ? Buffer.from(String(rewritten(path)).replace(HEAD, (head) => `${head}${importMap}`))
      : rewritten(path);
  return { files: new Map(paths.map((path) => [path, finished(path)])), versions };
}
