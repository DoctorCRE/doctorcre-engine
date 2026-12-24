import { mountClientView } from "./client-portal/client-view.ts";
import { followDocumentViewChoices, websiteCard } from "./client-portal/document-view.ts";
import { messagesSection } from "./client-portal/messages.ts";
import { requestsSection } from "./client-portal/requests.ts";
import { defineSection, readSharing, type SharingState, sharingSection } from "./client-portal/sharing.ts";
import { toursSection } from "./client-portal/tours.ts";
import { websiteParitySection } from "./client-portal/website-parity.ts";
import { dom } from "./dom.ts";
import { reportAppFailure } from "./failure-report.ts";
import { icon } from "./primitives/index.ts";

export {
  type DocumentView,
  documentThumb,
  documentView,
  documentViewToggle,
  fileKind,
} from "./client-portal/document-view.ts";
export { mountClientCopy } from "./deal-client-portal-update.ts";

export type ClientPortalView = { deal: string; url: unknown; clientName: unknown };

const COPY_LABEL = "Copy client link";
const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

function shortlistHref(deal: string, search = "") {
  const scope = new URLSearchParams({ deal, skill: "client_website" });
  if (new URLSearchParams(search).get("mode") === "live") scope.set("mode", "live");
  const prompt = new URLSearchParams({
    question:
      "Prepare a client-safe website shortlist and comparison for this deal. Use the shortlist property selection in the website revision tool.",
  });
  return `/doc-chats?${scope}#${prompt}`;
}

/**
 * The partners' view of the client's portal and site. Each opens in its own tab.
 * Under the access bar, one pane publishes the site and who sees what; the other holds the client's requests, tours and messages.
 */
export function clientPortalHtml(view: ClientPortalView): string {
  const publish = [
    clientWebsiteHtml(view),
    `<deal-presentation-draft data-deal="${esc(view.deal)}"></deal-presentation-draft>`,
    websiteParitySection(view),
    sharingSection(view),
    slotHtml("dealPortalWebsiteSkill"),
    `<div class="deal-client-portal-line"><a class="v2-btn v2-btn--secondary" href="${esc(shortlistHref(view.deal))}">Prepare shortlist</a></div>`,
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
      el("deal-presentation-draft", subject),
      el("deal-client-portal-website-parity", { ...subject, "data-has-website": source ? "true" : "false" }),
      el("deal-client-portal-sharing", subject),
      slot("dealPortalWebsiteSkill"),
      el(
        "div",
        { class: "deal-client-portal-line" },
        el(
          "a",
          { class: "v2-btn v2-btn--secondary", href: shortlistHref(view.deal, document.location?.search) },
          "Prepare shortlist",
        ),
      ),
    ),
    el(
      "div",
      { class: "deal-client-portal-pane", ...managed },
      el(
        "section",
        { "aria-label": "Client tours" },
        el("h2", null, "Client tours"),
        slot("workspace-tours"),
        el("partner-portal-tours", subject),
      ),
      el(
        "section",
        { "aria-label": "Document requests" },
        el("h2", null, "Document requests"),
        el("partner-portal-requests", subject),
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

/** WS-7 and PV-1. The portal link to send, and one read-only preview per enrolled contact. */
export function portalAccessBody(document: Document, state: Pick<SharingState, "portalUrl" | "contacts"> | null) {
  const { el } = dom(document);
  const enrolled = (state?.contacts ?? []).filter(({ enrolled, party }) => enrolled && party);
  const views = enrolled.map(({ party, name }) =>
    el(
      "button",
      { class: "btn", type: "button", "data-view-as": party },
      `View as ${name}`,
      el("span", { class: "sr-only" }, " (opens in a new tab)"),
    ),
  );
  const emails = [
    ...new Set(
      enrolled.flatMap(({ email, emails }) =>
        emails.filter(({ id, address }) => id === email && address).map(({ address }) => address),
      ),
    ),
  ];
  const readiness = emails.length ? `Sign in with ${emails.join(", ")}` : "Add a client email before sharing";
  const copy =
    state && /^https:\/\/[^/]/.test(state.portalUrl)
      ? el(
          "button",
          {
            class: "btn",
            type: "button",
            "data-copy-client-link": state.portalUrl,
            "aria-describedby": "deal-portal-readiness",
          },
          COPY_LABEL,
        )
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
      copy || views.length
        ? el(
            "div",
            { class: "deal-client-portal-actions" },
            copy,
            copy
              ? el(
                  "small",
                  {
                    id: "deal-portal-readiness",
                    class: emails.length ? "deal-client-portal-audience" : "deal-client-portal-empty-warning",
                  },
                  readiness,
                )
              : null,
            views,
          )
        : null,
    ),
    copy || views.length ? null : el("p", { class: "deal-client-portal-none" }, notice),
    el("p", { role: "status", class: "deal-client-portal-status" }),
  );
}

async function openPreview(deal: string, party: string): Promise<string | null> {
  const { openPortalPreview }: { openPortalPreview(deal: string, party: string): Promise<string | null> } =
    await import(new URL("./ui-client-portal-link.generated.js", import.meta.url).href);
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

async function mountComposedBuilder(host: HTMLElement, deal: string): Promise<() => void> {
  const {
    mountDealPresentationBuilder,
  }: { mountDealPresentationBuilder(container: HTMLElement, dealId: string): () => void } = await import(
    new URL("./ui-presentation-builder.generated.js", import.meta.url).href
  );
  return mountDealPresentationBuilder(host, deal);
}

function mountPresentationHost(host: HTMLElement, deal: string) {
  const { el } = dom(host.ownerDocument);
  let dispose: (() => void) | undefined;
  let loading = false;
  const content = el("div", { class: "presentation-builder-host" });
  const details = el(
    "details",
    { class: "deal-client-portal" },
    el(
      "summary",
      { class: "deal-presentation-toggle v2-btn v2-btn--secondary" },
      icon("chevron", 16, host.ownerDocument),
      "Build presentation",
    ),
    content,
  );
  details.addEventListener("toggle", () => {
    if (!details.open || dispose || loading) return;
    loading = true;
    content.replaceChildren(
      el("p", { role: "status", class: "deal-client-portal-none" }, "Loading presentation builder…"),
    );
    void mountComposedBuilder(content, deal)
      .then((cleanup) => {
        if (!host.isConnected) {
          cleanup();
          return;
        }
        content.firstElementChild?.remove();
        dispose = cleanup;
      })
      .catch((error) => {
        reportAppFailure("Could not load presentation builder.", error);
        if (host.isConnected) {
          content.replaceChildren(
            el("p", { role: "status", class: "deal-client-portal-none" }, "Could not load presentation builder."),
          );
        }
      })
      .finally(() => {
        loading = false;
      });
  });
  host.replaceChildren(details);
  return () => {
    dispose?.();
    dispose = undefined;
  };
}

if (typeof customElements !== "undefined" && !customElements.get("deal-presentation-draft")) {
  customElements.define(
    "deal-presentation-draft",
    class extends HTMLElement {
      #cleanup: (() => void) | undefined;

      connectedCallback() {
        const deal = this.dataset.deal;
        if (!deal || this.#cleanup) return;
        this.#cleanup = mountPresentationHost(this, deal);
      }

      disconnectedCallback() {
        this.#cleanup?.();
        this.#cleanup = undefined;
        this.replaceChildren();
      }
    },
  );
}
defineSection("deal-client-portal-access", mountPortalAccess);
defineSection("deal-client-portal-client-view", mountClientView);
if (typeof document !== "undefined") followDocumentViewChoices(document);

export function portalAccessHtml({ deal }: ClientPortalView): string {
  return `<deal-client-portal-access data-deal="${esc(deal)}"></deal-client-portal-access>`;
}
