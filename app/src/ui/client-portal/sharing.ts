import type { ClientPortalView } from "../deal-client-portal.ts";

export const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

type Fields = Record<string, unknown>;
export const fields = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
export const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);
export const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Partner calls for the deal's Client portal tab, through the App session. */
export async function portalRequest(deal: string, path: string, body?: Record<string, unknown>): Promise<unknown> {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./private-session.js", import.meta.url).href
  );
  const response = await sessionFetch(`/api/engine/deals/${encodeURIComponent(deal)}/client-portal/${path}`, {
    method: body ? "POST" : "GET",
    ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  const answer: unknown = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(Error("Client portal request refused"), { status: response.status, answer });
  return answer;
}

/** Mounts a tab section when its element connects. Defined lazily so server-side imports never touch the DOM. */
export function defineSection(name: string, mount: (host: HTMLElement, deal: string) => void) {
  if (typeof customElements === "undefined" || customElements.get(name)) return;
  customElements.define(
    name,
    class extends HTMLElement {
      connectedCallback() {
        const deal = this.dataset.deal;
        if (deal && !this.childElementCount) mount(this, deal);
      }
    },
  );
}

export type SharingState = {
  portalUrl: string;
  contacts: {
    party: string;
    name: string;
    enrolled: boolean;
    email: string;
    emails: { id: string; address: string }[];
  }[];
  releases: { id: string; kind: string; subject: string }[];
  shareable: { kind: string; subject: string; label: string; due: string }[];
};

export async function readSharing(deal: string): Promise<SharingState> {
  const state = fields(await portalRequest(deal, "sharing/state"));
  return {
    portalUrl: text(state.portal_url),
    contacts: list(state.contacts).map((contact) => ({
      party: text(contact.party_id),
      name: text(contact.name),
      enrolled: contact.enrolled === true,
      email: text(contact.email_id),
      emails: list(contact.emails).map((email) => ({ id: text(email.id), address: text(email.address) })),
    })),
    releases: list(state.releases).map((release) => ({
      id: text(release.id),
      kind: text(release.kind),
      subject: text(release.subject_id),
    })),
    shareable: list(state.shareable).map((item) => ({
      kind: text(item.kind),
      subject: text(item.subject_id),
      label: text(item.label),
      due: text(item.due_on),
    })),
  };
}

const kindLabels: Record<string, string> = {
  deal_summary: "Progress",
  next_step: "Next step",
  critical_date: "Date",
  document_version: "Document",
  client_copy: "Client copy",
  property: "Property",
};

const propertyFields = {
  base_rent_psf_year: ["Base rent per sq ft per year", "number", 'min="0" step="any"'],
  estimated_opex_psf_year: ["Estimated operating expenses per sq ft per year", "number", 'min="0" step="any"'],
  rentable_sq_ft: ["Rentable sq ft", "number", 'min="1"'],
  cost_as_of_on: ["Cost as of", "date", ""],
  build_out_contribution: ["Build-out contribution", "text", ""],
  parking_summary: ["Parking", "text", ""],
  space_notes: ["Space notes", "text", ""],
  suite_label: ["Suite", "text", ""],
};

function contactRow(contact: SharingState["contacts"][number]) {
  const name = esc(contact.name);
  if (contact.enrolled) {
    const address = contact.emails.find(({ id }) => id === contact.email)?.address ?? "";
    return `<li><span>${name} · In the portal${address ? ` as ${esc(address)}` : ""}</span>
      <button class="btn" type="button" data-unenroll="${esc(contact.party)}">Remove ${name} from the portal</button></li>`;
  }
  if (!contact.emails.length) return `<li><span>${name} · Add an email to the contact first</span></li>`;
  const options = contact.emails
    .map(({ id, address }) => `<option value="${esc(id)}">${esc(address)}</option>`)
    .join("");
  return `<li><form data-enroll="${esc(contact.party)}">
      <span>${name}</span>
      <label>Email <select name="email">${options}</select></label>
      <label><input type="checkbox" name="invite"> Email an invite</label>
      <button class="btn" type="submit">Add ${name} to the portal</button>
    </form></li>`;
}

function itemRow(item: SharingState["shareable"][number], release: SharingState["releases"][number] | undefined) {
  const label = `${esc(kindLabels[item.kind] ?? "Item")}: ${esc(item.label)}${item.due ? ` · ${esc(item.due)}` : ""}`;
  return release
    ? `<li data-shared="${esc(release.id)}"><span>${label} · Shared</span>
        <button class="btn" type="button" data-stop="${esc(release.id)}">Stop sharing</button></li>`
    : item.kind === "property"
      ? `<li><span>${label} · Private</span><form data-share-property="${esc(item.subject)}">
          <details><summary>Property details</summary>
          ${Object.entries(propertyFields)
            .map(
              ([name, [label, type, limits]]) =>
                `<p><label>${label} <input name="${name}" type="${type}" ${limits}></label></p>`,
            )
            .join("")}
          </details><button class="btn" type="submit">Share with client</button></form></li>`
      : `<li><span>${label} · Private</span>
        <button class="btn" type="button" data-share-kind="${esc(item.kind)}" data-share-subject="${esc(item.subject)}">Share with client</button></li>`;
}

export function sharingHtml(state: SharingState) {
  const contacts = state.contacts.map(contactRow).join("");
  const items = state.shareable
    .map((item) =>
      itemRow(
        item,
        state.releases.find((release) => release.kind === item.kind && release.subject === item.subject),
      ),
    )
    .join("");
  return `<section class="deal-client-portal" aria-labelledby="deal-portal-people">
    <h2 id="deal-portal-people">People in the portal</h2>
    ${contacts ? `<ul class="deal-client-portal-list">${contacts}</ul>` : '<p class="deal-client-portal-none">Add a client or client contact to the deal first.</p>'}
  </section>
  <section class="deal-client-portal" aria-labelledby="deal-portal-shared">
    <h2 id="deal-portal-shared">What the client sees</h2>
    <p class="deal-client-portal-none">Everything starts private. Progress, dates and next steps follow your edits once shared. Documents and client copies stay at the shared version.</p>
    ${items ? `<ul class="deal-client-portal-list">${items}</ul>` : ""}
  </section>
  <p role="status" class="deal-client-portal-status"></p>`;
}

const failures: Record<number, string> = {
  409: "That email already belongs to another portal contact. Pick a different email.",
  404: "That changed. Refresh the deal and try again.",
};

function mountSharing(host: HTMLElement, deal: string) {
  const render = async (message = "") => {
    try {
      host.innerHTML = sharingHtml(await readSharing(deal));
    } catch {
      host.innerHTML =
        '<p class="deal-client-portal-none">Couldn’t load portal sharing. Refresh the deal to try again.</p>';
    }
    const status = host.querySelector('[role="status"]');
    if (status) status.textContent = message;
  };
  const act = async (control: HTMLButtonElement, call: () => Promise<unknown>, done: string) => {
    control.disabled = true;
    try {
      await call();
      await render(done);
      // Sharing changes who the partner can preview, so the access bar re-reads.
      host.dispatchEvent(new Event("deal-client-portal-changed", { bubbles: true }));
    } catch (error) {
      const status = host.querySelector('[role="status"]');
      control.disabled = false;
      if (status) status.textContent = failures[Number(fields(error).status)] ?? "Couldn’t save that. Try again.";
    }
  };
  host.addEventListener("submit", (event) => {
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    const party = form?.dataset.enroll;
    const property = form?.dataset.shareProperty;
    const button = form?.querySelector("button");
    if (!form || !button || (!party && !property)) return;
    event.preventDefault();
    const data = new FormData(form);
    if (property) {
      const facts = Object.fromEntries(
        Object.entries(propertyFields).flatMap(([name, [, type]]) => {
          const value = text(data.get(name)).trim();
          return value ? [[name, type === "number" ? Number(value) : value]] : [];
        }),
      );
      void act(
        button,
        () => portalRequest(deal, "sharing/releases", { kind: "property", subject: property, ...facts }),
        "Shared with the client.",
      );
      return;
    }
    void act(
      button,
      () =>
        portalRequest(deal, "sharing/enroll", { party, email: data.get("email"), invite: data.get("invite") === "on" }),
      "Added to the portal.",
    );
  });
  host.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (!button) return;
    const { unenroll, stop, confirmStop, keep, shareKind, shareSubject } = button.dataset;
    if (unenroll)
      void act(button, () => portalRequest(deal, "sharing/unenroll", { party: unenroll }), "Removed from the portal.");
    if (shareKind && shareSubject)
      void act(
        button,
        () => portalRequest(deal, "sharing/releases", { kind: shareKind, subject: shareSubject }),
        "Shared with the client.",
      );
    if (stop) {
      const row = button.closest("li");
      if (!row) return;
      row.insertAdjacentHTML(
        "beforeend",
        `<span class="deal-client-portal-warning">Already downloaded copies stay with the client.</span>
        <button class="btn btn-primary" type="button" data-confirm-stop="${esc(stop)}">Stop sharing now</button>
        <button class="btn" type="button" data-keep>Keep sharing</button>`,
      );
      button.hidden = true;
      row.querySelector<HTMLButtonElement>("[data-confirm-stop]")?.focus();
    }
    if (confirmStop)
      void act(
        button,
        () => portalRequest(deal, `sharing/releases/${encodeURIComponent(confirmStop)}/withdraw`, {}),
        "Stopped sharing.",
      );
    if (keep !== undefined) void render();
  });
  void render();
}

defineSection("deal-client-portal-sharing", mountSharing);

export const sharingSection = ({ deal }: ClientPortalView): string =>
  `<deal-client-portal-sharing data-deal="${esc(deal)}"></deal-client-portal-sharing>`;
