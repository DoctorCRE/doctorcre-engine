import { z } from "zod";
import type { PortalViewer } from "../../../shared/portal-viewer.ts";

type Fields = Record<string, unknown>;

export const fields = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
export const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);
export const text = (value: unknown) => (typeof value === "string" ? value : "");

export const esc = (value: unknown) =>
  text(value).replace(
    /[&<>"']/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character,
  );

const day = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
const stamp = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
  timeZone: "America/Chicago",
});

/** "Tuesday, Dec 1" for a calendar day (YYYY-MM-DD) or a moment. */
export function dayLabel(value: unknown) {
  const raw = text(value);
  const calendar = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const date = new Date(calendar ? `${raw}T00:00:00Z` : raw);
  if (!raw || Number.isNaN(date.getTime())) return "";
  return (calendar ? day : stamp).format(date);
}

export function closedNotice(writable: boolean, preview: boolean) {
  return writable || preview
    ? ""
    : '<p class="closed-notice">This deal is closed. You can still view shared items.</p>';
}

const dateLabels: Record<string, string> = {
  loi_expiry: "LOI expires",
  option_notice: "Option notice due",
  lease_commencement: "Lease starts",
  rent_start: "Rent starts",
  lease_end: "Lease ends",
  due_diligence: "Due diligence ends",
  phase_effective_date: "Effective date",
  other: "Key date",
};

export const viewerSchema: z.ZodType<PortalViewer> = z.object({
  name: z.string(),
  preview: z.boolean(),
  app_origin: z.string().nullable(),
  deals: z.array(
    z.object({
      id: z.guid(),
      name: z.string(),
      has_website: z.boolean().optional(),
      partner_first_name: z.string().nullish(),
    }),
  ),
});

export const messageLabel = (partner?: string | null) => (partner ? `Message ${partner}` : "Send a message");

export function viewerOf(data: unknown) {
  const page = fields(data);
  // A standalone message composer has no page identity or preview scope.
  if (page.composer && !("viewer" in page)) return { name: undefined, preview: undefined, deals: [] };
  return viewerSchema.parse(page.viewer);
}

/** Portal paths stay under /preview while a partner previews, so every link keeps the read-only session. */
export const portalPath = (viewer: { preview: boolean | undefined }, path: string) =>
  `${viewer.preview ? "/preview" : ""}${path}`;

const symbols = {
  home: "M3 10 12 3l9 7v10H15v-7H9v7H3Z",
  documents: "M3 19V5h7l2 3h9v11H3ZM3 11h18",
  properties: "M3 21V4h12v17M15 10h6v11H2M7 8h1m3 0h.5M7 12h1m3 0h.5M7 16h1m3 0h.5",
  tours: "M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  website: "M3 4h18v16H3ZM3 9h18M6 6.5h.1m2.9 0h.1",
  messages: "M7 18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 4ZM7 9h10M7 13h6",
  date: "M3 5h18v16H3ZM3 10h18M8 3v4m8-4v4",
  person: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 6 0 0 1 16 0v2",
  next: "M9 6l6 6-6 6",
  step: "M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9ZM8 12l3 3 5-6",
  download: "M4 16v5h16v-5M12 3v12m-5-5 5 5 5-5",
  preview: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
};

export const icon = (name: keyof typeof symbols) =>
  `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${symbols[name]}"/></svg>`;

export const sectionLabels = {
  home: "Overview",
  documents: "Documents",
  properties: "Shortlist",
  tours: "Tours",
  website: "Website",
  messages: "Messages",
};
type Section = keyof typeof sectionLabels;
const sections: Section[] = ["home", "documents", "properties", "tours", "website", "messages"];
const compactLabels: Partial<Record<Section, string>> = {
  home: "Home",
  documents: "Files",
  website: "Site",
  messages: "Chat",
};

function sectionPath(viewer: PortalViewer, deal: string, section: Section) {
  return esc(portalPath(viewer, `/deals/${deal}${section === "home" ? "" : `/${section}`}`));
}

/** A client's own site has no portal header to come back through, so it opens beside the portal. */
const sectionTarget = (section: Section) => (section === "website" ? ' target="_blank" rel="noopener"' : "");

/** PV-4. Shown at the top of every portal screen while a partner views as a client. */
function previewBanner(viewer: PortalViewer, deal: string) {
  if (!viewer.preview) return "";
  const back = /^https:\/\/[^/]+$/.test(viewer.app_origin ?? "")
    ? `<a href="${esc(`${viewer.app_origin}/deals?${new URLSearchParams(deal ? { deal, tab: "client-portal" } : {})}`)}">Back to the App</a>`
    : "";
  return `<aside class="portal-preview-banner" aria-label="Partner preview">
  <div class="portal-width">${icon("preview")}<strong>Partner Preview · Viewing as ${esc(viewer.name)}</strong>
  <span>Read only</span>${back}</div>
</aside>`;
}

function switcher(viewer: PortalViewer, current: string) {
  if (viewer.deals.length < 2) return "";
  const links = viewer.deals
    .map(
      ({ id, name }) =>
        `<li><a href="${sectionPath(viewer, id, "home")}"${id === current ? ' aria-current="page"' : ""}>${esc(name)}</a></li>`,
    )
    .join("");
  return `<nav class="portal-deal-switcher" aria-label="Your deals"><ul>${links}</ul></nav>`;
}

export function portalNavigation(viewer: PortalViewer, deal = "", active = "home") {
  const current = viewer.deals.find(({ id }) => id === deal);
  const banner = previewBanner(viewer, deal);
  const deals = switcher(viewer, deal);
  if (!current) return banner;
  const links = sections
    .filter((key) => key !== "website" || current.has_website || active === key)
    .map((key) => {
      const compact = compactLabels[key];
      const label = sectionLabels[key];
      return `<a href="${sectionPath(viewer, deal, key)}"${sectionTarget(key)}${key === active ? ' aria-current="page"' : ""}>
        ${icon(key)}${compact ? `<span class="wide">${label}</span><span class="compact">${compact}</span>` : label}
      </a>`;
    })
    .join("");
  return `${banner}<nav class="portal-sections" aria-label="Deal sections"><div class="portal-width">${links}</div></nav>${deals}`;
}

function nextStepCard(viewer: PortalViewer, deal: string, value: unknown, partner: string | null | undefined) {
  const step = fields(value);
  const due = dayLabel(step.due_on);
  const owner = text(step.owner);
  return `<section class="portal-step" aria-labelledby="portal-next-step">
    <h2 id="portal-next-step">${icon("step")}Your next step</h2>
    <p class="step-title">${esc(step.what) || `Waiting on ${esc(partner) || "an update"}`}</p>
    ${
      due || owner
        ? `<div class="step-meta">
      ${due ? `<span>${icon("date")}Due ${esc(due)}</span>` : ""}
      ${owner ? `<span>${icon("person")}With ${esc(owner)}</span>` : ""}
    </div>`
        : ""
    }
    ${text(step.what) ? `<a class="portal-primary" href="${sectionPath(viewer, deal, "messages")}">${esc(messageLabel(partner))}${icon("messages")}</a>` : ""}
  </section>`;
}

function dealLinks(viewer: PortalViewer, id: string, page: Fields) {
  const stats = fields(page.overview);
  const count = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);
  const requested = count(stats.requested);
  const files = count(stats.documents);
  const properties = count(stats.properties);
  const tours = count(stats.tours);
  const next = dayLabel(stats.next_tour);
  const unread = count(page.unread);
  function link(key: Section, detail: string, badge = "") {
    return `<li><a href="${sectionPath(viewer, id, key)}"${sectionTarget(key)}>
      <span class="section-symbol">${icon(key)}</span>
      <span class="section-name">${sectionLabels[key]}${detail ? `<small>${esc(detail)}</small>` : ""}</span>
      ${badge ? `<span class="portal-badge">${badge}</span>` : ""}${icon("next")}
    </a></li>`;
  }
  return `<section class="portal-panel" aria-labelledby="portal-in-deal">
    <h2 id="portal-in-deal">In this deal</h2>
    <ul class="deal-links">
      ${link("documents", files ? `${files} shared ${files === 1 ? "file" : "files"}` : "", requested ? `${requested} requested` : "")}
      ${link("properties", properties ? `${properties} ${properties === 1 ? "property" : "properties"}` : "")}
      ${link("tours", next ? `Next tour · ${next}` : tours ? `${tours} ${tours === 1 ? "tour" : "tours"}` : "")}
      ${viewer.deals.some((deal) => deal.id === id && deal.has_website) ? link("website", "Property details") : ""}
      ${link("messages", "", unread ? `${unread} new` : "")}
    </ul>
  </section>`;
}

function dealStatus(page: Fields, partner: string | null | undefined) {
  const phase = text(page.phase_label);
  const updated = dayLabel(page.updated_at);
  const dates = list(page.dates)
    .map((date) => {
      const label = dateLabels[text(date.label)] ?? "Key date";
      const day = dayLabel(date.due_on);
      return `<li><span>${esc(label)}</span><time datetime="${esc(date.due_on)}">${esc(day)}</time></li>`;
    })
    .join("");
  return `<div class="deal-status">
    <section aria-labelledby="portal-status-heading">
      <h2 id="portal-status-heading">Where things stand</h2>
      ${phase ? `<p class="portal-phase">${esc(phase)}</p>` : `<p>${partner ? `${esc(partner)} will share progress here.` : "Progress will be shared here."}</p>`}
      ${updated ? `<p class="muted">Updated ${esc(updated)}</p>` : ""}
    </section>
    ${dates ? `<section aria-labelledby="portal-dates"><h2 id="portal-dates">${icon("date")}Upcoming dates</h2><ul>${dates}</ul></section>` : ""}
  </div>`;
}

/** SH-6. The partner's next step leads. Every count comes from the viewer's own portal. */
export function homeSection(data: unknown, viewer = viewerSchema.parse(fields(data).viewer)): string {
  const page = fields(data);
  const deal = fields(page.deal);
  const id = text(deal.id);
  if (!id) return `<h1>Your deals</h1>${switcher(viewer, "") || "<p>Waiting on an update</p>"}`;
  const partner = viewer.deals.find((current) => current.id === id)?.partner_first_name;
  return `<h1>${esc(deal.name)}</h1>
    <div class="portal-dashboard">
      ${nextStepCard(viewer, id, page.next_step, partner)}
      ${dealStatus(page, partner)}
      ${dealLinks(viewer, id, page)}
    </div>`;
}
