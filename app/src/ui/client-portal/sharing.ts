import { dateLabels } from "../../../../shared/client-progress.ts";
import type { ClientPortalView } from "../deal-client-portal.ts";
import { refusalOf, shareInPortal, updateMessages } from "../deal-client-portal-update.ts";
import { readAppResponseJson } from "../failure-report.ts";
import { sharedFileHref } from "./links.ts";
import { portalElement as el } from "./requests.ts";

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
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  const response = await sessionFetch(`/api/engine/deals/${encodeURIComponent(deal)}/client-portal/${path}`, {
    method: body ? "POST" : "GET",
    ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  const answer =
    response.status === 204 ? null : await readAppResponseJson(response, "Could not read the client portal response.");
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
    invitedAt: string;
    lastEmailAt: string;
    lastEmailKind: string;
    lastEmailStatus: string;
    lastSignInAt: string;
    failedNotices: string[];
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
      invitedAt: text(contact.invited_at),
      lastEmailAt: text(contact.last_email_at),
      lastEmailKind: text(contact.last_email_kind),
      lastEmailStatus: text(contact.last_email_status),
      lastSignInAt: text(contact.last_sign_in_at),
      failedNotices: list(fields(contact.failed_notices).notices)
        .map((notice) => text(notice.id))
        .filter(Boolean),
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

/** The Engine names a shareable date by its kind, such as `other`. */
export const shareableLabel = ({ kind, label }: SharingState["shareable"][number]) =>
  kind === "critical_date" ? (dateLabels[label] ?? label) : label;

const propertyFields: Record<string, [label: string, type: string, limits: Record<string, string>]> = {
  base_rent_psf_year: ["Base rent per sq ft per year", "number", { min: "0", step: "any" }],
  estimated_opex_psf_year: ["Estimated operating expenses per sq ft per year", "number", { min: "0", step: "any" }],
  rentable_sq_ft: ["Rentable sq ft", "number", { min: "1" }],
  cost_as_of_on: ["Cost as of", "date", {}],
  build_out_contribution: ["Build-out contribution", "text", {}],
  parking_summary: ["Parking", "text", {}],
  space_notes: ["Space notes", "text", {}],
  suite_label: ["Suite", "text", {}],
};

const shareButton = (label: string, data: Record<string, string>) =>
  el("button", { class: "btn", type: "button", ...data }, label);
const submit = (label: string) => el("button", { class: "btn", type: "submit" }, label);

const mailDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const dated = (label: string, value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? `${label} ${mailDate.format(time)}` : "";
};

function lastEmailStatus({ lastEmailStatus, lastEmailKind, lastEmailAt }: SharingState["contacts"][number]) {
  if (lastEmailStatus === "failed") return "Last email failed";
  if (lastEmailStatus === "pending") return "Email pending";
  if (lastEmailStatus !== "sent" || lastEmailKind === "invite") return "";
  return dated(lastEmailKind === "sign_in" ? "Sign-in link sent" : "Email sent", lastEmailAt);
}

function contactStatus(contact: SharingState["contacts"][number]) {
  const count = contact.failedNotices.length;
  const failed = count === 1 ? "1 failed email" : `${count} failed emails`;
  return [
    dated("Invited", contact.invitedAt),
    lastEmailStatus(contact),
    count > 1 || (count === 1 && contact.lastEmailStatus !== "failed") ? failed : "",
    dated("Last signed in", contact.lastSignInAt) || "Not signed in yet",
  ]
    .filter(Boolean)
    .join(" · ");
}

function contactRow(contact: SharingState["contacts"][number]) {
  const { name } = contact;
  if (contact.enrolled) {
    const address = contact.emails.find(({ id }) => id === contact.email)?.address ?? "";
    return el(
      "li",
      { class: "deal-client-portal-contact" },
      el(
        "span",
        {},
        el("strong", { class: "deal-client-portal-person" }, name),
        el("span", { class: "deal-client-portal-sep" }, " · "),
        el("span", { class: "deal-client-portal-enrollment" }, `In the portal${address ? ` as ${address}` : ""}`),
        el("span", { class: "deal-client-portal-contact-status" }, contactStatus(contact)),
      ),
      el(
        "span",
        { class: "deal-client-portal-contact-actions" },
        shareButton("Resend invite", {
          "data-resend-invite": contact.party,
          "aria-label": `Resend invite for ${name}`,
        }),
        ...(contact.failedNotices[0]
          ? [
              shareButton("Retry failed email", {
                "data-mail-delivery": contact.failedNotices[0],
                "data-party": contact.party,
                "aria-label": `Retry failed email for ${name}`,
              }),
            ]
          : []),
        shareButton("Remove from portal", {
          "data-unenroll": contact.party,
          "aria-label": `Remove from portal — ${name}`,
        }),
      ),
    );
  }
  if (!contact.emails.length) return el("li", {}, el("span", {}, `${name} · Add an email to the contact first`));
  const options = contact.emails.map(({ id, address }) => el("option", { value: id }, address));
  const form = el(
    "form",
    { "data-enroll": contact.party },
    "\n      ",
    el("span", {}, name),
    "\n      ",
    el("label", {}, "Email ", el("select", { name: "email" }, ...options)),
    "\n      ",
    el("label", {}, el("input", { type: "checkbox", name: "invite" }), " Email an invite"),
    "\n      ",
    submit(`Add ${name} to the portal`),
    "\n    ",
  );
  return el("li", {}, form);
}

function propertyForm(subject: string) {
  const inputs = Object.entries(propertyFields).map(([name, [label, type, limits]]) =>
    el("p", {}, el("label", {}, `${label} `, el("input", { name, type, ...limits }))),
  );
  return el(
    "form",
    { "data-share-property": subject },
    "\n          ",
    el("details", {}, el("summary", {}, "Property details"), "\n          ", ...inputs, "\n          "),
    submit("Share with client"),
  );
}

function itemRow(
  deal: string,
  item: SharingState["shareable"][number],
  release: SharingState["releases"][number] | undefined,
) {
  const baseLabel = `${kindLabels[item.kind] ?? "Item"}: ${shareableLabel(item)}`;
  const labelNodes = item.due
    ? [
        el("span", { class: "deal-client-portal-item-name" }, baseLabel),
        " ",
        el("span", { class: "deal-client-portal-date-suffix" }, `· ${item.due}`),
      ]
    : [el("span", { class: "deal-client-portal-item-name" }, baseLabel)];
  const href = sharedFileHref(deal, item.kind, item.subject);
  if (release)
    return el(
      "li",
      { "data-shared": release.id },
      el(
        "span",
        { class: "deal-client-portal-item" },
        el(
          "span",
          { class: "deal-client-portal-item-label" },
          ...(href ? [el("a", { href }, ...labelNodes)] : labelNodes),
        ),
        el("span", { class: "deal-client-portal-vis-sep" }, " · "),
        el("span", { class: "deal-client-portal-vis", "data-vis": "shared" }, "Shared"),
      ),
      "\n        ",
      shareButton("Stop sharing", { "data-stop": release.id, "aria-label": `Stop sharing ${baseLabel}` }),
    );
  const action =
    item.kind === "property"
      ? [propertyForm(item.subject)]
      : [
          "\n        ",
          shareButton("Share with client", {
            "data-share-kind": item.kind,
            "data-share-subject": item.subject,
            "aria-label": `Share with client: ${baseLabel}`,
          }),
        ];
  return el(
    "li",
    {},
    el(
      "span",
      { class: "deal-client-portal-item" },
      el("span", { class: "deal-client-portal-item-label" }, ...labelNodes),
      el("span", { class: "deal-client-portal-vis-sep" }, " · "),
      el("span", { class: "deal-client-portal-vis", "data-vis": "private" }, "Private"),
    ),
    ...action,
  );
}

export function sharingContent(deal: string, state: SharingState) {
  const enrolledContacts = state.contacts.filter((contact) => contact.enrolled).map(contactRow);
  const unenrolledContacts = state.contacts.filter((contact) => !contact.enrolled).map(contactRow);
  const items = state.shareable.map((item) =>
    itemRow(
      deal,
      item,
      state.releases.find((release) => release.kind === item.kind && release.subject === item.subject),
    ),
  );
  const list = (items: HTMLElement[]) => el("ul", { class: "deal-client-portal-list" }, ...items);
  const note = (message: string) => el("p", { class: "deal-client-portal-none" }, message);
  const peopleBody =
    enrolledContacts.length && unenrolledContacts.length
      ? [
          list(enrolledContacts),
          "\n    ",
          el("h3", { class: "deal-client-portal-subhead" }, "Not in the portal yet"),
          "\n    ",
          list(unenrolledContacts),
        ]
      : enrolledContacts.length
        ? [list(enrolledContacts)]
        : unenrolledContacts.length
          ? [
              el("h3", { class: "deal-client-portal-subhead" }, "Not in the portal yet"),
              "\n    ",
              list(unenrolledContacts),
            ]
          : [note("Add a client or client contact to the deal first.")];
  const people = el(
    "section",
    { class: "deal-client-portal", "aria-labelledby": "deal-portal-people" },
    "\n    ",
    el("h2", { id: "deal-portal-people" }, "People in the portal"),
    "\n    ",
    ...peopleBody,
    "\n  ",
  );
  const shared = el(
    "section",
    { class: "deal-client-portal", "aria-labelledby": "deal-portal-shared" },
    "\n    ",
    el("h2", { id: "deal-portal-shared" }, "Choose what to share"),
    "\n    ",
    note(
      "Everything starts private. Progress, dates and next steps follow your edits once shared. Documents and client copies stay at the shared version.",
    ),
    "\n    ",
    items.length ? list(items) : "",
    "\n  ",
  );
  const content = document.createDocumentFragment();
  content.append(people, "\n  ", shared, "\n  ", el("p", { role: "status", class: "deal-client-portal-status" }));
  content.normalize();
  return content;
}

const failures: Record<number, string> = {
  409: "That email already belongs to another portal contact. Pick a different email.",
  404: "That changed. Refresh the deal and try again.",
};

function mountSharing(host: HTMLElement, deal: string) {
  const render = async (message = "") => {
    try {
      host.replaceChildren(sharingContent(deal, await readSharing(deal)));
    } catch {
      host.replaceChildren(
        el("p", { class: "deal-client-portal-none" }, "Couldn’t load portal sharing. Refresh the deal to try again."),
      );
    }
    const status = host.querySelector('[role="status"]');
    if (status) status.textContent = message;
  };
  const act = async (
    control: HTMLButtonElement,
    call: () => Promise<unknown>,
    done: string | ((result: unknown) => string),
    pending?: string,
  ) => {
    control.disabled = true;
    const status = host.querySelector('[role="status"]');
    if (status && pending) status.textContent = pending;
    try {
      const result = await call();
      await render(typeof done === "string" ? done : done(result));
      // Sharing changes who the partner can preview, so the access bar re-reads.
      if (!pending) host.dispatchEvent(new Event("deal-client-portal-changed", { bubbles: true }));
    } catch (error) {
      control.disabled = false;
      if (!status) return;
      const fallback = pending ? "Email could not be sent. Try again." : "Couldn’t save that. Try again.";
      status.textContent =
        refusalOf(error) === "preview_changed"
          ? updateMessages.stale
          : (failures[Number(fields(error).status)] ?? fallback);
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
    const { resendInvite, mailDelivery, party } = button.dataset;
    if (resendInvite || mailDelivery) {
      void act(
        button,
        () =>
          resendInvite
            ? portalRequest(deal, "sharing/resend-invite", { party: resendInvite })
            : portalRequest(deal, "sharing/retry-notice", { party, delivery: mailDelivery }),
        (result) =>
          fields(result).status === "sent"
            ? resendInvite
              ? "Invite sent."
              : "Email sent."
            : "Email could not be sent. Try again.",
        resendInvite ? "Sending invite…" : "Retrying email…",
      );
      return;
    }
    const { unenroll, stop, confirmStop, keep, shareKind, shareSubject, confirmCopy } = button.dataset;
    if (unenroll)
      void act(button, () => portalRequest(deal, "sharing/unenroll", { party: unenroll }), "Removed from the portal.");
    if (shareKind === "client_copy" && shareSubject) {
      const row = button.closest("li");
      if (!row) return;
      row.append(
        el("span", { class: "deal-client-portal-warning" }, updateMessages.confirmShare),
        "\n        ",
        shareButton("Share now", { class: "btn btn-primary", "data-confirm-copy": shareSubject }),
        "\n        ",
        shareButton("Keep private", { "data-keep": "" }),
      );
      button.hidden = true;
      row.querySelector<HTMLButtonElement>("[data-confirm-copy]")?.focus();
    } else if (shareKind && shareSubject)
      void act(
        button,
        () => portalRequest(deal, "sharing/releases", { kind: shareKind, subject: shareSubject }),
        "Shared with the client.",
      );
    if (confirmCopy) void act(button, () => shareInPortal(deal, confirmCopy), "Shared with the client.");
    if (stop) {
      const row = button.closest("li");
      if (!row) return;
      row.append(
        el("span", { class: "deal-client-portal-warning" }, "Already downloaded copies stay with the client."),
        "\n        ",
        shareButton("Stop sharing now", { class: "btn btn-primary", "data-confirm-stop": stop }),
        "\n        ",
        shareButton("Keep sharing", { "data-keep": "" }),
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
