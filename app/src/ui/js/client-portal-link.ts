import { escapeText as esc } from "./change-receipts.ts";
import type { DomChild } from "./navigation.ts";
import { sessionFetch } from "./private-session.ts";

type ElementFactory = (
  tag: string,
  attributes?: Record<string, string | number | boolean | null | undefined> | null,
  ...children: DomChild[]
) => HTMLElement;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function renderClientPortalLink(url: unknown, grantDeal?: string | null): string {
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) return "";
  const label = 'Client portal<span class="sr-only"> (opens in a new tab)</span>';
  return grantDeal
    ? `<button class="client-portal-link" type="button" data-open-client-website="${esc(grantDeal)}" data-open-client-website-url="${esc(url)}">${label}</button>`
    : `<a class="client-portal-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

export function clientPortalLink(el: ElementFactory, url: unknown, grantDeal?: string | null): HTMLElement | null {
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) return null;
  const label: DomChild[] = ["Client portal", el("span", { class: "sr-only" }, " (opens in a new tab)")];
  return grantDeal
    ? el(
        "button",
        {
          class: "client-portal-link",
          type: "button",
          "data-open-client-website": grantDeal,
          "data-open-client-website-url": url,
        },
        label,
      )
    : el("a", { class: "client-portal-link", href: url, target: "_blank", rel: "noopener noreferrer" }, label);
}

const postToDeal = (deal: string, path: string, body: unknown): Promise<Response> =>
  sessionFetch(`/api/engine/deals/${encodeURIComponent(deal)}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

/** Reserves the tab during the click, then closes it again if `open` returns a message or throws. */
async function openInNewTab(
  loading: string,
  failure: string,
  open: (tab: Window) => Promise<string | null>,
): Promise<string | null> {
  const tab = window.open("", "_blank");
  if (!tab) return "Allow pop-ups for DoctorCRE and try again.";
  tab.opener = null;
  tab.document.body.textContent = loading;
  const message = await open(tab).catch(() => failure);
  if (message) tab.close();
  return message;
}

function submitForm(tab: Window, action: string, values: Record<string, string>): void {
  const form = tab.document.createElement("form");
  form.method = "post";
  form.action = action;
  for (const [name, value] of Object.entries(values)) {
    const field = tab.document.createElement("input");
    field.type = "hidden";
    field.name = name;
    field.value = value;
    form.append(field);
  }
  tab.document.body.append(form);
  form.submit();
}

/** PV-1 and PV-2. The tab posts the one-use grant as a top-level form, so no URL ever carries it. */
async function submitPortalPreview(
  tab: Window,
  deal: string,
  target: { party: string } | { section: "website" },
  failure: string,
): Promise<string | null> {
  const response = await postToDeal(deal, "client-portal/preview", target);
  const body: unknown = await response.json();
  if (!isRecord(body)) return failure;
  const { grant, exchange, error } = body;
  if (error === "no_portal_contact") return "Add a contact to the portal before opening the client website.";
  if (
    !response.ok ||
    typeof grant !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(grant) ||
    typeof exchange !== "string" ||
    !/^https:\/\/[^/?#]+\/preview\/exchange$/.test(exchange)
  )
    return failure;
  submitForm(tab, exchange, "section" in target ? { grant, section: target.section } : { grant });
  return null;
}

function isPortalWebsiteUrl(url: string | undefined): boolean {
  const website = URL.parse(url ?? "");
  return (
    website?.protocol === "https:" && /^\/w\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/?$/i.test(website.pathname)
  );
}

async function shareWebsiteUrl(response: Response): Promise<string | null> {
  const body: unknown = await response.json();
  const url = isRecord(body) ? body.url : undefined;
  const shareOrigin = response.headers.get("x-doctorcre-client-website-origin");
  return typeof url === "string" &&
    shareOrigin?.startsWith("https://") &&
    url.startsWith(`${shareOrigin}/`) &&
    /^\/[a-z0-9][a-z0-9-]{0,62}\/\?grant=[\da-f-]{36}$/.test(url.slice(shareOrigin.length))
    ? url
    : null;
}

export function openEngineClientWebsite(deal: string, url?: string): Promise<string | null> {
  const failure = "Could not open the client website. Refresh the deal and try again.";
  return openInNewTab("Opening client website…", failure, async (tab) => {
    if (!isPortalWebsiteUrl(url)) {
      const response = await postToDeal(deal, "client-website/open", {});
      if (response.status !== 404) {
        const shareUrl = response.ok ? await shareWebsiteUrl(response) : null;
        if (!shareUrl) return failure;
        tab.location.replace(shareUrl);
        return null;
      }
    }
    return submitPortalPreview(tab, deal, { section: "website" }, failure);
  });
}

export function openPortalPreview(
  deal: string,
  contact: string | null | undefined | (() => Promise<string | null | undefined> | string | null | undefined),
): Promise<string | null> {
  const failure = "Could not open the preview. Refresh the deal and try again.";
  return openInNewTab("Opening client preview…", failure, async (tab) => {
    const party = typeof contact === "function" ? await contact() : contact;
    if (!party || tab.closed) {
      tab.close();
      return null;
    }
    return submitPortalPreview(tab, deal, { party }, failure);
  });
}
