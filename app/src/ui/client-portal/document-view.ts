import { dom } from "../dom.ts";

const siteAddress = (url: string) => url.replace(/^https:\/\//i, "").replace(/\/$/, "");

/**
 * The client's website as a card: a drawn browser window with the site's address and name, then the address and an
 * Open link. It opens the site in a new tab through the same one-use grant as before.
 */
export function websiteCard(document: Document, deal: string, url: string, clientName: string, meta?: string) {
  const { el } = dom(document);
  const address = siteAddress(url);
  return el(
    "button",
    {
      class: "deal-client-portal-preview deal-client-portal-site",
      type: "button",
      "data-open-client-website": deal,
      "data-open-client-website-url": url,
      "aria-label": `Open website ${address} (opens in a new tab)`,
    },
    el(
      "span",
      { class: "deal-client-portal-site-shot", "aria-hidden": "true" },
      el(
        "span",
        { class: "deal-client-portal-site-bar" },
        el("i", null),
        el("i", null),
        el("i", null),
        el("span", null),
      ),
      el(
        "span",
        { class: "deal-client-portal-site-page" },
        el("span", { class: "deal-client-portal-site-heading" }),
        el("span", { class: "deal-client-portal-site-line" }),
        el("span", { class: "deal-client-portal-site-line deal-client-portal-site-short" }),
        el("span", { class: "deal-client-portal-site-tiles" }, el("i", null), el("i", null), el("i", null)),
      ),
    ),
    el(
      "span",
      { class: "deal-client-portal-site-text" },
      el("span", { class: "deal-client-portal-site-title" }, clientName ? `${clientName} website` : "Client website"),
      el("span", { class: "deal-client-portal-site-host" }, address),
      meta ? el("span", { class: "deal-client-portal-site-host" }, meta) : null,
      el(
        "span",
        { class: "deal-client-portal-site-open" },
        "Open website",
        el("span", { "aria-hidden": "true" }, " ↗"),
        el("span", { class: "sr-only" }, " (opens in a new tab)"),
      ),
    ),
  );
}

export type DocumentView = "grid" | "list";
type FileKind = "pdf" | "sheet" | "doc" | "slides" | "image" | "file";
const FILE_KINDS: [RegExp, FileKind][] = [
  [/^pdf$/, "pdf"],
  [/^(?:xlsx?|xlsm|csv|numbers)$/, "sheet"],
  [/^(?:docx?|rtf|txt|pages|odt)$/, "doc"],
  [/^(?:pptx?|key)$/, "slides"],
  [/^(?:png|jpe?g|gif|webp|heic|tiff?)$/, "image"],
];

/** A file's kind and the short type its card shows, from its name's extension. */
export function fileKind(name: string): { kind: FileKind; label: string } {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(name.trim())?.[1]?.toLowerCase() ?? "";
  const kind = FILE_KINDS.find(([pattern]) => pattern.test(extension))?.[1] ?? "file";
  return { kind, label: extension ? extension.toUpperCase() : "FILE" };
}

/** Only the app's own thumbnails load; anything else falls back to the drawn card. */
const safeThumbnail = (url: unknown) =>
  typeof url === "string" && /^\/api\/engine\/[^\s"'<>]+$/.test(url) && !url.startsWith("//") ? url : null;

/** A document's picture: the Engine's thumbnail when it has one, otherwise a drawn page marked with the file's type. */
export function documentThumb(document: Document, name: string, thumbnailUrl: unknown) {
  const { el } = dom(document);
  const { kind, label } = fileKind(name);
  const thumbnail = safeThumbnail(thumbnailUrl);
  return el(
    "span",
    { class: "deal-doc-thumb", "data-kind": kind, "aria-hidden": "true" },
    thumbnail
      ? el("img", { src: thumbnail, alt: "", loading: "lazy", decoding: "async" })
      : el(
          "span",
          { class: "deal-doc-page" },
          el("span", { class: "deal-doc-type" }, label),
          el("span", { class: "deal-doc-lines" }, el("i", null), el("i", null), el("i", null), el("i", null)),
        ),
  );
}

/** Each list's chosen view for the visit, so a refreshed list stays the way the partner left it. */
const documentViews = new Map<string, DocumentView>();
export const documentView = (scope: string): DocumentView => documentViews.get(scope) ?? "grid";

/** Grid and List buttons for one list of documents; Grid is the default. */
export function documentViewToggle(document: Document, scope: string) {
  const { el } = dom(document);
  const current = documentView(scope);
  const button = (value: DocumentView, label: string) =>
    el(
      "button",
      {
        class: "btn btn-quiet",
        type: "button",
        "data-document-view-choice": value,
        "aria-pressed": String(current === value),
      },
      label,
    );
  return el(
    "fieldset",
    { class: "deal-doc-views", "data-document-scope": scope },
    el("legend", { class: "sr-only" }, "Show documents as"),
    button("grid", "Grid"),
    button("list", "List"),
  );
}

/** One listener serves every toggle, so lists rebuilt by a refresh keep working without rebinding. */
export function followDocumentViewChoices(page: Document) {
  page.addEventListener("click", (event) => {
    const choice =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("button[data-document-view-choice]")
        : null;
    const scope = choice?.closest<HTMLElement>("[data-document-scope]")?.dataset.documentScope;
    if (!choice || !scope) return;
    const view: DocumentView = choice.dataset.documentViewChoice === "list" ? "list" : "grid";
    documentViews.set(scope, view);
    for (const toggle of page.querySelectorAll<HTMLElement>(`.deal-doc-views[data-document-scope="${scope}"]`))
      for (const button of toggle.querySelectorAll("button"))
        button.setAttribute("aria-pressed", String(button.dataset.documentViewChoice === view));
    for (const list of page.querySelectorAll<HTMLElement>(`[data-document-list="${scope}"]`))
      list.dataset.documentView = view;
  });
}
