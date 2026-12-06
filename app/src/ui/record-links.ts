import { dom } from "./dom.ts";

const RECORD_URL = /^\/relationships\?/;
const NAME_EDGE = String.raw`[\p{L}\p{N}]`;

const escapeText = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

function isRecordLink(link: unknown): link is { text: string; url: string } {
  if (typeof link !== "object" || link === null || !("text" in link) || !("url" in link)) return false;
  return (
    typeof link.text === "string" &&
    link.text.trim() !== "" &&
    typeof link.url === "string" &&
    RECORD_URL.test(link.url)
  );
}

function recordNameParts(text: unknown, links: unknown) {
  const note = String(text ?? "");
  const urls = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const { text: name, url } of (Array.isArray(links) ? links : []).filter(isRecordLink)) {
    if (urls.has(name) && urls.get(name) !== url) ambiguous.add(name);
    urls.set(name, url);
  }
  // A name shared by two records cannot tell which one the note means.
  for (const name of ambiguous) urls.delete(name);
  if (!urls.size) return [{ text: note, href: undefined }];
  const names = [...urls.keys()]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return note
    .split(new RegExp(`(?<!${NAME_EDGE})(${names.join("|")})(?!${NAME_EDGE})`, "u"))
    .map((part, index) => ({ text: part, href: index % 2 ? urls.get(part) : undefined }));
}

/** Escaped note text in which each name from a read's `record_links` opens its record. */
export function linkRecordNames(text: unknown, links: unknown): string {
  return recordNameParts(text, links)
    .map(({ text, href }) => (href ? `<a href="${escapeText(href)}">${escapeText(text)}</a>` : escapeText(text)))
    .join("");
}

export function linkedRecordNodes(document: Document, text: unknown, links: unknown) {
  const { el } = dom(document);
  return recordNameParts(text, links).map(({ text, href }) => (href ? el("a", { href }, text) : text));
}
