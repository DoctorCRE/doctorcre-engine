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
    ? `<button class="client-portal-link" type="button" data-open-client-website="${esc(grantDeal)}">${label}</button>`
    : `<a class="client-portal-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

export function clientPortalLink(el: ElementFactory, url: unknown, grantDeal?: string | null): HTMLElement | null {
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) return null;
  const label: DomChild[] = ["Client portal", el("span", { class: "sr-only" }, " (opens in a new tab)")];
  return grantDeal
    ? el("button", { class: "client-portal-link", type: "button", "data-open-client-website": grantDeal }, label)
    : el("a", { class: "client-portal-link", href: url, target: "_blank", rel: "noopener noreferrer" }, label);
}

const websitePath = (deal: string): string => `/api/engine/deals/${encodeURIComponent(deal)}/client-website`;
const requestWebsite = (path: string, body: unknown): Promise<Response> =>
  sessionFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

function closeWithError(tab: Window, message: string): string {
  tab.close();
  return message;
}

export async function openEngineClientWebsite(deal: string): Promise<string | null> {
  const tab = window.open("", "_blank");
  if (!tab) return "Allow pop-ups for DoctorCRE and try again.";
  tab.opener = null;
  tab.document.body.textContent = "Opening client website…";
  const failure = "Could not open the client website. Refresh the deal and try again.";
  try {
    const response = await requestWebsite(`${websitePath(deal)}/open`, {});
    const body: unknown = await response.json();
    const url = isRecord(body) ? body.url : undefined;
    const shareOrigin = response.headers.get("x-doctorcre-client-website-origin");
    if (
      response.ok &&
      typeof url === "string" &&
      shareOrigin?.startsWith("https://") &&
      url.startsWith(`${shareOrigin}/`) &&
      /^\/[a-z0-9][a-z0-9-]{0,62}\/\?grant=[\da-f-]{36}$/.test(url.slice(shareOrigin.length))
    ) {
      tab.location.replace(url);
      return null;
    }
  } catch {
    return closeWithError(tab, failure);
  }
  return closeWithError(tab, failure);
}

/** PV-1 and PV-2. A new tab posts the one-use grant as a top-level form, so no URL ever carries it. */
export async function openPortalPreview(
  deal: string,
  contact: string | null | undefined | (() => Promise<string | null | undefined> | string | null | undefined),
): Promise<string | null> {
  const tab = window.open("", "_blank");
  if (!tab) return "Allow pop-ups for DoctorCRE and try again.";
  tab.opener = null;
  tab.document.body.textContent = "Opening broker preview…";
  const failure = "Could not open the preview. Refresh the deal and try again.";
  try {
    // Reserve the tab during the click, before the deal header reads enrollment.
    const party = typeof contact === "function" ? await contact() : contact;
    if (!party || tab.closed) {
      tab.close();
      return null;
    }
    const response = await sessionFetch(`/api/engine/deals/${encodeURIComponent(deal)}/client-portal/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ party }),
      signal: AbortSignal.timeout(10_000),
    });
    const body: unknown = await response.json();
    const grant = isRecord(body) ? body.grant : undefined;
    const exchange = isRecord(body) ? body.exchange : undefined;
    if (
      response.ok &&
      typeof grant === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(grant) &&
      typeof exchange === "string" &&
      /^https:\/\/[^/?#]+\/preview\/exchange$/.test(exchange)
    ) {
      const form = tab.document.createElement("form");
      form.method = "post";
      form.action = exchange;
      const field = tab.document.createElement("input");
      field.type = "hidden";
      field.name = "grant";
      field.value = grant;
      form.append(field);
      tab.document.body.append(form);
      form.submit();
      return null;
    }
  } catch {
    return closeWithError(tab, failure);
  }
  return closeWithError(tab, failure);
}
