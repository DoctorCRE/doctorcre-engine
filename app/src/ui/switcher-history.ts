import { isStorageUnavailable, reportAppFailure } from "./failure-report.ts";

const RECENTS = "doctorcre.quick-switcher.recents.v1";
const MAX_RECENTS = 8;

export type RecentKind = "Deal" | "Contact" | "File" | "Email" | "Page";
export type RecentDestination = {
  id: string;
  label: string;
  kind: RecentKind;
  href: string;
};
type PageEntry = { label: string; href: string };
type StoredEntry = RecentDestination | string;

const VALID_KINDS = new Set<string>(["Deal", "Contact", "File", "Email", "Page"]);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isSafePath = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("/") && !value.startsWith("//");

function isRecentKind(value: unknown): value is RecentKind {
  return typeof value === "string" && VALID_KINDS.has(value);
}

function parseRecentDestination(value: unknown): RecentDestination | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const id: unknown = Reflect.get(value, "id");
  const label: unknown = Reflect.get(value, "label");
  const kind: unknown = Reflect.get(value, "kind");
  const href: unknown = Reflect.get(value, "href");
  if (!isText(id) || !isText(label) || !isRecentKind(kind) || !isSafePath(href)) return null;
  return { id, label, kind, href };
}

function entryId(entry: StoredEntry): string {
  return typeof entry === "string" ? entry : entry.id;
}

function readRawEntries(): StoredEntry[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(RECENTS) || "[]");
    if (!Array.isArray(parsed)) return [];
    const entries: StoredEntry[] = [];
    for (const item of parsed) {
      if (isText(item)) entries.push(item);
      else {
        const destination = parseRecentDestination(item);
        if (destination) entries.push(destination);
      }
      if (entries.length >= MAX_RECENTS) break;
    }
    return entries;
  } catch (error) {
    if (!isStorageUnavailable(error) && !(error instanceof SyntaxError)) {
      reportAppFailure("Could not read Quick Switcher history.", error);
    }
    return [];
  }
}

function resolveStoredRecent(entry: StoredEntry, pageByHref: ReadonlyMap<string, PageEntry>): RecentDestination | null {
  if (typeof entry === "string") {
    if (!entry.startsWith("page:")) return null;
    const page = pageByHref.get(entry.slice(5));
    return page ? { id: `page:${page.href}`, label: page.label, kind: "Page", href: page.href } : null;
  }
  if (entry.kind === "Page") {
    const page = pageByHref.get(entry.href);
    return page ? { id: `page:${page.href}`, label: page.label, kind: "Page", href: page.href } : null;
  }
  return entry;
}

export function recentDestinations(pages: readonly PageEntry[]): RecentDestination[] {
  const pageByHref = new Map(pages.map((page) => [page.href, page]));
  const result: RecentDestination[] = [];
  const seen = new Set<string>();
  for (const entry of readRawEntries()) {
    const resolved = resolveStoredRecent(entry, pageByHref);
    if (!resolved || seen.has(resolved.id)) continue;
    seen.add(resolved.id);
    result.push(resolved);
  }
  return result;
}

export function rememberDestination(destination: RecentDestination | string): void {
  const entry =
    typeof destination === "string" ? (isText(destination) ? destination : null) : parseRecentDestination(destination);
  if (!entry) return;
  const id = entryId(entry);
  try {
    const previous = readRawEntries().filter((item) => entryId(item) !== id);
    sessionStorage.setItem(RECENTS, JSON.stringify([entry, ...previous].slice(0, MAX_RECENTS)));
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not write Quick Switcher history.", error);
  }
}

export function clearRecents(): void {
  try {
    sessionStorage.removeItem(RECENTS);
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not clear Quick Switcher history.", error);
  }
}

export function relationshipDestination(address: string, label: string | null | undefined): RecentDestination | null {
  if (!isText(label)) return null;
  const url = new URL(address);
  if (url.pathname !== "/relationships") return null;
  const node = url.searchParams.get("node");
  if (!isText(node)) return null;
  const cleanLabel = label.trim();
  if (node.startsWith("deal:")) {
    const dealId = node.slice(5);
    return isText(dealId)
      ? { id: node, label: cleanLabel, kind: "Deal", href: `/deals?deal=${encodeURIComponent(dealId)}` }
      : null;
  }
  if (node.startsWith("party:")) {
    const opened = new URLSearchParams({ node });
    for (const name of ["view", "context"]) {
      const value = url.searchParams.get(name);
      if (value) opened.set(name, value);
    }
    return {
      id: node,
      label: cleanLabel,
      kind: "Contact",
      href: `/relationships?${opened}`,
    };
  }
  return null;
}

export function rememberAddress(address: string, pages: readonly PageEntry[] = []): void {
  const url = new URL(address);
  const deal = url.searchParams.get("deal");
  const node = url.searchParams.get("node");
  if (url.pathname === "/deals" && deal) {
    const existing = readRawEntries().find((item) => typeof item !== "string" && item.id === `deal:${deal}`);
    if (existing) rememberDestination(existing);
    return;
  }
  if (url.pathname === "/relationships" && node) {
    const existing = readRawEntries().find((item) => typeof item !== "string" && item.id === node);
    if (existing) rememberDestination(existing);
    return;
  }
  const page = pages.find((item) => item.href === url.pathname);
  if (page) {
    rememberDestination({ id: `page:${page.href}`, label: page.label, kind: "Page", href: page.href });
    return;
  }
  rememberDestination(`page:${url.pathname}`);
}
