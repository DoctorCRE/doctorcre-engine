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

type Viewer = { name: string; preview: boolean; appOrigin: string; deals: { id: string; name: string }[] };

export function viewerOf(data: unknown): Viewer {
  const viewer = fields(fields(data).viewer);
  return {
    name: text(viewer.name),
    preview: viewer.preview === true,
    appOrigin: text(viewer.app_origin),
    deals: list(viewer.deals).map((deal) => ({ id: text(deal.id), name: text(deal.name) })),
  };
}

/** Portal paths stay under /preview while a partner previews, so every link keeps the read-only session. */
export const portalPath = (viewer: Viewer, path: string) => `${viewer.preview ? "/preview" : ""}${path}`;

/** PV-4. Shown at the top of every portal screen while a partner views as a client. */
function previewBanner(viewer: Viewer, deal = "") {
  if (!viewer.preview) return "";
  const back = /^https:\/\/[^/]+$/.test(viewer.appOrigin)
    ? `<a href="${esc(`${viewer.appOrigin}/deals?${new URLSearchParams(deal ? { deal, tab: "client-portal" } : {})}`)}">Back to the App</a>`
    : "";
  return `<aside class="portal-preview-banner" aria-label="Broker preview">
  <p><strong>Broker Preview — Viewing as ${esc(viewer.name)}</strong></p>
  <p>Preview is read only. Use Exit preview at the top to end it.</p>
  ${back}
</aside>`;
}

function switcher(viewer: Viewer, current = "") {
  if (viewer.deals.length < 2) return "";
  const links = viewer.deals
    .map(
      ({ id, name }) =>
        `<li><a href="${esc(portalPath(viewer, `/deals/${id}`))}"${id === current ? ' aria-current="page"' : ""}>${esc(name)}</a></li>`,
    )
    .join("");
  return `<nav class="portal-deal-switcher" aria-label="Your deals"><ul>${links}</ul></nav>`;
}

export function portalNavigation(data: unknown, deal = text(fields(fields(data).deal).id)) {
  const viewer = viewerOf(data);
  return previewBanner(viewer, deal) + switcher(viewer, deal);
}

function nextStepCard(viewer: Viewer, deal: string, value: unknown) {
  const step = fields(value);
  if (!text(step.what))
    return `<section aria-labelledby="portal-next-step"><h2 id="portal-next-step">Your next step</h2><p>Waiting on your broker</p></section>`;
  const due = dayLabel(step.due_on);
  const owner = text(step.owner);
  return `<section aria-labelledby="portal-next-step"><h2 id="portal-next-step">Your next step</h2>
  <p><strong>${esc(step.what)}</strong></p>
  ${due ? `<p>Due ${esc(due)}</p>` : ""}
  ${owner ? `<p>With ${esc(owner)}</p>` : ""}
  <a class="portal-primary" href="${esc(portalPath(viewer, `/deals/${deal}/messages`))}">Message your broker</a>
</section>`;
}

/** SH-6. One next step first, then where things stand, shared dates and the last released change. */
export function homeSection(data: unknown): string {
  const viewer = viewerOf(data);
  const page = fields(data);
  const deal = fields(page.deal);
  const id = text(deal.id);
  if (!id) {
    const empty = viewer.deals.length ? "" : "<p>Waiting on your broker</p>";
    return `<h1>Your deals</h1>${empty}`;
  }
  const phase = text(page.phase_label);
  const dates = list(page.dates)
    .map((date) => `<li>${esc(dateLabels[text(date.label)] ?? "Key date")} · ${esc(dayLabel(date.due_on))}</li>`)
    .join("");
  const updated = dayLabel(page.updated_at);
  const unread = typeof page.unread === "number" && page.unread > 0 ? page.unread : 0;
  return `<h1>${esc(deal.name)}</h1>
${nextStepCard(viewer, id, page.next_step)}
<section aria-labelledby="portal-status-heading"><h2 id="portal-status-heading">Where things stand</h2>
  <p>${phase ? esc(phase) : "Your broker will share progress here."}</p>
  ${updated ? `<p>Updated ${esc(updated)}</p>` : ""}
</section>
${dates ? `<section aria-labelledby="portal-dates"><h2 id="portal-dates">Upcoming dates</h2><ul>${dates}</ul></section>` : ""}
<p><a href="${esc(portalPath(viewer, `/deals/${id}/messages`))}">Messages${unread ? ` (${unread} new)` : ""}</a></p>`;
}
