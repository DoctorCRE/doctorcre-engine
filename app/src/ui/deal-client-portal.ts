import "./client-portal/client-view.ts";
import { messagesSection } from "./client-portal/messages.ts";
import { requestsSection } from "./client-portal/requests.ts";
import { defineSection, readSharing, type SharingState, sharingSection } from "./client-portal/sharing.ts";
import { toursSection } from "./client-portal/tours.ts";
import { websiteParitySection } from "./client-portal/website-parity.ts";
import { dom } from "./dom.ts";
import { reportAppFailure } from "./failure-report.ts";

export type ClientPortalView = { deal: string; url: unknown; clientName: unknown };

const COPY_LABEL = "Copy client link";
const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/**
 * The partners' view of the client's portal and site. Each opens in its own tab.
 * Under the access bar, one pane publishes the site and who sees what; the other holds the client's requests, tours and messages.
 */
export function clientPortalHtml(view: ClientPortalView): string {
  const publish = [
    clientWebsiteHtml(view),
    websiteParitySection(view),
    sharingSection(view),
    slotHtml("dealPortalWebsiteSkill"),
  ];
  const client = [requestsSection(view), toursSection(view), messagesSection(view), slotHtml("deal-client-copy")];
  return `${portalAccessHtml(view)}<div class="deal-client-portal-pane">${publish.join("")}</div><div class="deal-client-portal-pane">${client.join("")}</div>`;
}

type PortalView = "portal" | "client";
/** Each deal's chosen view, so a refreshed tab opens the way the partner left it. */
const portalViews = new Map<string, PortalView>();

export function clientPortalNodes(document: Document, view: ClientPortalView) {
  const { el } = dom(document);
  const subject = { "data-deal": view.deal };
  const client = portalViews.get(view.deal) === "client";
  const managed = client ? { hidden: "" } : null;
  const slot = (holds: string) => el("deal-client-portal-slot", { "data-holds": holds });
  const source = typeof view.url === "string" && /^https:\/\/[^/]/i.test(view.url) ? view.url : null;
  const clientName = typeof view.clientName === "string" ? view.clientName : "";
  const title = clientName ? `Website for ${clientName}` : "Client website";
  const site = source
    ? el(
        "section",
        { class: "deal-client-portal", "aria-labelledby": "deal-client-portal-title" },
        el("div", { class: "deal-client-portal-line" }, el("h2", { id: "deal-client-portal-title" }, title)),
        websiteCard(document, view.deal, source, clientName),
      )
    : el("p", { class: "deal-client-portal-none" }, "No client website yet.");
  return [
    el("deal-client-portal-access", { ...subject, "data-url": source }),
    el(
      "div",
      { class: "deal-client-portal-pane", ...managed },
      site,
      el("deal-client-portal-website-parity", subject),
      el("deal-client-portal-sharing", subject),
      slot("dealPortalWebsiteSkill"),
    ),
    el(
      "div",
      { class: "deal-client-portal-pane", ...managed },
      el(
        "section",
        { "aria-label": "Document requests" },
        el("h2", null, "Document requests"),
        el("partner-portal-requests", subject),
      ),
      el(
        "section",
        { "aria-label": "Client tours" },
        el("h2", null, "Client tours"),
        el("partner-portal-tours", subject),
      ),
      el("deal-client-portal-messages", subject),
      slot("deal-client-copy"),
    ),
    client ? clientViewPane(document, view) : "",
  ];
}

function clientViewPane(document: Document, { deal, url }: ClientPortalView) {
  const { el } = dom(document);
  return el("deal-client-portal-client-view", {
    class: "deal-client-portal-pane deal-client-portal-client",
    role: "region",
    "aria-label": "Shared items",
    "data-deal": deal,
    "data-url": typeof url === "string" ? url : "",
  });
}

/** Manage sets what the client gets; Shared items summarizes releases and requests across all contacts. */
function viewToggle(document: Document, deal: string) {
  const { el } = dom(document);
  const current = portalViews.get(deal) ?? "portal";
  const button = (value: PortalView, label: string) =>
    el(
      "button",
      { class: "btn btn-quiet", type: "button", "data-portal-view": value, "aria-pressed": String(current === value) },
      label,
    );
  return el(
    "div",
    { class: "deal-client-portal-views", role: "group", "aria-label": "Portal management" },
    button("portal", "Manage"),
    button("client", "Shared items"),
  );
}

function showPortalView(access: HTMLElement, deal: string, next: PortalView) {
  portalViews.set(deal, next);
  const root = access.parentElement;
  if (!root) return;
  for (const button of access.querySelectorAll<HTMLButtonElement>("[data-portal-view]"))
    button.setAttribute("aria-pressed", String(button.dataset.portalView === next));
  for (const pane of root.querySelectorAll<HTMLElement>(":scope > div.deal-client-portal-pane"))
    pane.hidden = next === "client";
  const existing = root.querySelector(":scope > deal-client-portal-client-view");
  if (next === "client" && !existing) {
    root.append(clientViewPane(root.ownerDocument, { deal, url: access.dataset.url, clientName: null }));
  }
  if (next === "portal") existing?.remove();
}

const slotHtml = (holds: string) => `<deal-client-portal-slot data-holds="${holds}"></deal-client-portal-slot>`;

/**
 * The deal page mounts the website skill and client copy beside this tab's template, so each moves into its pane and
 * scrolls with it. A refreshed pane hands it back first, so the deal page still finds it.
 */
if (typeof customElements !== "undefined" && !customElements.get("deal-client-portal-slot"))
  customElements.define(
    "deal-client-portal-slot",
    class extends HTMLElement {
      #home: ParentNode | null = null;
      connectedCallback() {
        const held = document.getElementById(this.dataset.holds ?? "");
        if (!held || this.contains(held)) return;
        this.#home = held.parentNode;
        this.append(held);
      }
      disconnectedCallback() {
        const held = this.firstElementChild;
        if (held && this.#home?.isConnected) this.#home.append(held);
      }
    },
  );

function clientWebsiteHtml({ deal, url, clientName }: ClientPortalView): string {
  if (typeof url !== "string" || !/^https:\/\/[^/]/i.test(url))
    return '<p class="deal-client-portal-none">No client website yet.</p>';
  const name = typeof clientName === "string" ? clientName : "";
  const title = name ? `Website for ${esc(name)}` : "Client website";
  const card = typeof document === "undefined" ? "" : websiteCard(document, deal, url, name).outerHTML;
  return `<section class="deal-client-portal" aria-labelledby="deal-client-portal-title">
  <div class="deal-client-portal-line"><h2 id="deal-client-portal-title">${title}</h2></div>
  ${card}
</section>`;
}

const siteAddress = (url: string) => url.replace(/^https:\/\//i, "").replace(/\/$/, "");

/**
 * The client's website as a card: a drawn browser window with the site's address and name, then the address and an
 * Open link. It opens the site in a new tab through the same one-use grant as before.
 */
export function websiteCard(document: Document, deal: string, url: string, clientName: string) {
  const { el } = dom(document);
  const address = siteAddress(url);
  return el(
    "button",
    {
      class: "deal-client-portal-preview deal-client-portal-site",
      type: "button",
      "data-open-client-website": deal,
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
export const safeThumbnail = (url: unknown) =>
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
if (typeof document !== "undefined")
  document.addEventListener("click", (event) => {
    const choice =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("button[data-document-view-choice]")
        : null;
    const scope = choice?.closest<HTMLElement>("[data-document-scope]")?.dataset.documentScope;
    if (!choice || !scope) return;
    const view: DocumentView = choice.dataset.documentViewChoice === "list" ? "list" : "grid";
    documentViews.set(scope, view);
    for (const toggle of document.querySelectorAll<HTMLElement>(`.deal-doc-views[data-document-scope="${scope}"]`))
      for (const button of toggle.querySelectorAll("button"))
        button.setAttribute("aria-pressed", String(button.dataset.documentViewChoice === view));
    for (const list of document.querySelectorAll<HTMLElement>(`[data-document-list="${scope}"]`))
      list.dataset.documentView = view;
  });

/** WS-7. Copies the client's portal deep link and says Copied on the button. */
export async function copyClientLink(button: HTMLButtonElement, clipboard: Pick<Clipboard, "writeText">) {
  const url = button.dataset.copyClientLink;
  if (!url) return;
  try {
    await clipboard.writeText(url);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Couldn't copy";
  }
  // eslint-disable-next-line no-restricted-syntax -- Single 2 s Copied label reset per click, owned by this button.
  setTimeout(() => {
    button.textContent = COPY_LABEL;
  }, 2000);
}

type ClientCopyPreview = { snapshot_id: string; content: string };
type ClientCopyClient = {
  prepareClientCopy(deal: string): Promise<ClientCopyPreview>;
  approveClientCopy(deal: string, snapshot: string): Promise<{ snapshot_id: string }>;
  downloadClientCopy(deal: string, snapshot: string): Promise<Blob>;
};

function previewChanged(error: unknown): boolean {
  return (
    error instanceof Error &&
    "status" in error &&
    error.status === 409 &&
    "payload" in error &&
    typeof error.payload === "object" &&
    error.payload !== null &&
    "error" in error.payload &&
    error.payload.error === "preview_changed"
  );
}

type ClientCopyView = { deal: string; canPrepare: boolean; latestReleased: string | null };

export function mountClientCopy(
  host: HTMLElement,
  { deal, canPrepare, latestReleased }: ClientCopyView,
  client: ClientCopyClient,
) {
  host.innerHTML = `<section aria-labelledby="deal-client-copy-title">
    <h2 id="deal-client-copy-title">Client copy</h2>
    <button class="btn" type="button" data-prepare>Prepare</button>
    <p role="status"></p>
    <div class="deal-document-text" hidden>
      <h3 id="deal-client-copy-preview">Client copy preview</h3>
      <pre aria-labelledby="deal-client-copy-preview"></pre>
    </div>
    <button class="btn btn-primary" type="button" data-approve hidden>Approve</button>
    <button class="btn" type="button" data-download hidden>Download approved copy</button>
  </section>`;
  const prepare = host.querySelector<HTMLButtonElement>("[data-prepare]");
  const approve = host.querySelector<HTMLButtonElement>("[data-approve]");
  const download = host.querySelector<HTMLButtonElement>("[data-download]");
  const status = host.querySelector<HTMLElement>('[role="status"]');
  const previewBox = host.querySelector<HTMLElement>(".deal-document-text");
  const content = host.querySelector("pre");
  if (!prepare || !approve || !download || !status || !previewBox || !content) return;

  let preview: ClientCopyPreview | null = null;
  let released = latestReleased;
  prepare.hidden = !canPrepare;
  download.hidden = released === null;
  const controls = [prepare, approve, download];

  const run = async (action: () => Promise<void>, fallback: string) => {
    for (const control of controls) control.disabled = true;
    status.textContent = "";
    try {
      await action();
    } catch {
      status.textContent = fallback;
    } finally {
      for (const control of controls) control.disabled = false;
      content.textContent = preview?.content ?? "";
      previewBox.hidden = approve.hidden = preview === null;
      download.hidden = released === null;
    }
  };

  prepare.addEventListener(
    "click",
    () =>
      void run(async () => {
        preview = await client.prepareClientCopy(deal);
      }, "Couldn’t prepare the client copy. Try again."),
  );

  approve.addEventListener("click", () => {
    if (!preview) return;
    const { snapshot_id } = preview;
    void run(async () => {
      try {
        const approved = await client.approveClientCopy(deal, snapshot_id);
        released = approved.snapshot_id;
        preview = null;
        status.textContent = "Client copy approved.";
      } catch (error) {
        if (!previewChanged(error)) throw error;
        preview = null;
        if (!host.isConnected) return;
        try {
          preview = await client.prepareClientCopy(deal);
          status.textContent = "The client copy changed. Review the new preview before approving.";
        } catch {
          status.textContent = "The client copy changed. Choose Prepare to see the new preview.";
        }
      }
    }, "Couldn’t confirm approval. Try again.");
  });

  download.addEventListener("click", () => {
    if (!released) return;
    const snapshot = released;
    void run(async () => {
      const blob = await client.downloadClientCopy(deal, snapshot);
      if (!host.isConnected) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);
      try {
        link.href = url;
        link.download = "playbook.txt";
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    }, "Couldn’t download the client copy. Try again.");
  });
}

/** Resolve contacts at click time. The Engine rechecks enrollment when issuing the grant. */
export async function previewContacts(deal: string) {
  const { contacts } = await readSharing(deal);
  return contacts
    .filter(({ enrolled, party }) => enrolled && party)
    .map(({ party, name, email, emails }) => ({
      party,
      name,
      address: emails.find(({ id }) => id === email)?.address,
    }));
}

export function managePortalContacts(panel: HTMLElement, deal: string) {
  const access = panel.querySelector<HTMLElement>("deal-client-portal-access");
  if (access) showPortalView(access, deal, "portal");
}

/** WS-7 and PV-1. The portal link to send, and one read-only preview per enrolled contact. */
export function portalAccessBody(document: Document, state: Pick<SharingState, "portalUrl" | "contacts"> | null) {
  const { el } = dom(document);
  const views = (state?.contacts ?? [])
    .filter(({ enrolled, party }) => enrolled && party)
    .map(({ party, name }) =>
      el(
        "button",
        { class: "btn btn-primary", type: "button", "data-view-as": party },
        `View as ${name}`,
        el("span", { class: "sr-only" }, " (opens in a new tab)"),
      ),
    );
  const copy =
    state && /^https:\/\/[^/]/.test(state.portalUrl)
      ? el("button", { class: "btn", type: "button", "data-copy-client-link": state.portalUrl }, COPY_LABEL)
      : null;
  const notice = state
    ? "Add a contact to the portal to view it as them."
    : "Couldn’t load the client portal. Refresh the deal to try again.";
  return el(
    "section",
    { class: "deal-client-portal", "aria-labelledby": "deal-portal-access-title" },
    el(
      "div",
      { class: "deal-client-portal-line" },
      el("h2", { id: "deal-portal-access-title" }, "Client portal"),
      copy || views.length ? el("div", { class: "deal-client-portal-actions" }, copy, views) : null,
    ),
    views.length ? null : el("p", { class: "deal-client-portal-none" }, notice),
    el("p", { role: "status", class: "deal-client-portal-status" }),
  );
}

async function openPreview(deal: string, party: string): Promise<string | null> {
  const { openPortalPreview }: { openPortalPreview(deal: string, party: string): Promise<string | null> } =
    await import(new URL("./client-portal-link.js", import.meta.url).href);
  return openPortalPreview(deal, party);
}

function mountPortalAccess(host: HTMLElement, deal: string) {
  let latest = 0;
  const render = async (state?: SharingState) => {
    const read = ++latest;
    let data: SharingState | null;
    try {
      data = state ?? (await readSharing(deal));
    } catch (error) {
      reportAppFailure("Could not load portal contacts.", error);
      data = null;
    }
    if (read !== latest) return;
    const body = portalAccessBody(host.ownerDocument, data);
    body.querySelector("#deal-portal-access-title")?.after(viewToggle(host.ownerDocument, deal));
    if (host.firstElementChild?.isEqualNode(body)) return;
    const focused = host.contains(host.ownerDocument.activeElement);
    host.replaceChildren(body);
    if (focused) host.querySelector<HTMLButtonElement>('[data-portal-view][aria-pressed="true"]')?.focus();
  };
  host.addEventListener("click", (event) => {
    const toggle =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-portal-view]") : null;
    if (toggle) {
      showPortalView(host, deal, toggle.dataset.portalView === "client" ? "client" : "portal");
      return;
    }
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-view-as]") : null;
    const party = button?.dataset.viewAs;
    if (!button || !party) return;
    button.disabled = true;
    void openPreview(deal, party).then((message) => {
      button.disabled = false;
      const status = host.querySelector('[role="status"]');
      if (status) status.textContent = message ?? "";
    });
  });
  // The browser leaves a focused button that is partly shown in the sliding bar partly hidden, ring and all.
  host.addEventListener("focusin", (event) => {
    if (
      event.target instanceof Element &&
      event.target.parentElement?.matches(".deal-client-portal-line, .deal-client-portal-actions")
    )
      event.target.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  host.parentElement?.addEventListener("deal-client-portal-changed", (event) => {
    void render(event instanceof CustomEvent ? event.detail : undefined);
  });
  void render();
}

defineSection("deal-client-portal-access", mountPortalAccess);

export function portalAccessHtml({ deal }: ClientPortalView): string {
  return `<deal-client-portal-access data-deal="${esc(deal)}"></deal-client-portal-access>`;
}
