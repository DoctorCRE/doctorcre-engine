import { z } from "zod/mini";
import type { ClientPortalView } from "../deal-client-portal.ts";

export function portalElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string>,
  ...children: (Node | string)[]
) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

export const portalEscape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character,
  );

export const portalPartnerPath = (deal: string) => `/api/engine/deals/${encodeURIComponent(deal)}/client-portal`;

const session = z.object({ csrf_token: z.string() });

export async function savePortalPartner(path: string, body: unknown) {
  const sessionResponse = await fetch("/auth/session", {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!sessionResponse.ok) throw new Error("Partner session unavailable");
  const { csrf_token } = session.parse(await sessionResponse.json());
  const response = await fetch(path, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Carr-Csrf": csrf_token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Portal save refused");
}

const requests = z.object({
  contacts: z.array(z.object({ party_id: z.uuid(), name: z.string() })),
  requests: z.array(
    z.object({
      id: z.uuid(),
      label: z.string(),
      contact: z.string(),
      due_on: z.nullable(z.string()),
      state: z.string(),
      review_note: z.nullable(z.string()),
      uploads: z.array(
        z.object({
          id: z.uuid(),
          state: z.string(),
          created_at: z.string(),
          review_note: z.nullable(z.string()),
        }),
      ),
    }),
  ),
});

export const requestsSection = ({ deal }: ClientPortalView) =>
  `<section aria-label="Document requests"><h2>Document requests</h2><partner-portal-requests data-deal="${portalEscape(deal)}"></partner-portal-requests></section>`;

const el = portalElement;

function requestForm(contacts: z.infer<typeof requests>["contacts"]) {
  if (!contacts.length) return el("p", {}, "Add a contact to the portal to request a file.");
  const select = el(
    "select",
    { name: "party", required: "" },
    ...contacts.map(({ party_id, name }) => el("option", { value: party_id }, name)),
  );
  const mime = [
    ["application/pdf", "PDF"],
    ["image/jpeg", "JPEG"],
    ["image/png", "PNG"],
  ] as const;
  const formats = el(
    "fieldset",
    {},
    el("legend", {}, "Accepted file types"),
    ...mime.flatMap(([value, label]) => [
      "\n            ",
      el("label", {}, el("input", { type: "checkbox", name: "mime", value, checked: "" }), ` ${label}`),
    ]),
    "\n          ",
  );
  const dueInput = el("input", { type: "date", name: "due", "data-empty": "" });
  const syncDueEmpty = () => dueInput.toggleAttribute("data-empty", !dueInput.value);
  dueInput.addEventListener("input", syncDueEmpty);
  dueInput.addEventListener("change", syncDueEmpty);
  return el(
    "form",
    { "data-create": "" },
    "\n          ",
    el("label", {}, "Contact ", select),
    "\n          ",
    el(
      "label",
      {},
      "Document to request ",
      el("input", { name: "label", required: "", placeholder: "e.g. Financial summary" }),
    ),
    "\n          ",
    el("label", {}, "Due date ", dueInput),
    "\n          ",
    formats,
    "\n          ",
    el("button", { class: "btn", type: "submit" }, "Request file"),
    "\n        ",
  );
}

function uploadDateLabel(createdAt: string) {
  const day = createdAt.slice(0, 10);
  const parsed = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(parsed.getTime())
    ? parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : day;
}

function uploadRow(
  base: string,
  upload: z.infer<typeof requests>["requests"][number]["uploads"][number],
  requestNote: string | null,
  requestState: string,
) {
  const review =
    upload.state === "in_review"
      ? el(
          "form",
          { "data-review": upload.id },
          "\n              ",
          el("label", {}, "Re-upload note ", el("input", { name: "note" })),
          "\n              ",
          el("button", { class: "btn btn-primary", type: "submit", value: "accepted" }, "Accept"),
          "\n              ",
          el("button", { class: "btn", type: "submit", value: "needs_reupload" }, "Needs re-upload"),
          "\n            ",
        )
      : "";
  const distinctNote =
    upload.review_note && upload.review_note.trim() !== (requestNote ?? "").trim() ? upload.review_note : null;
  const distinctStatus = upload.state !== requestState ? requestStatus(upload.state) : null;
  return el(
    "div",
    {},
    "\n            ",
    el("a", { href: `${base}/${upload.id}/file` }, `Download file · ${uploadDateLabel(upload.created_at)}`),
    "\n            ",
    distinctStatus ? el("span", { class: "deal-client-portal-upload-status" }, distinctStatus) : "",
    "\n            ",
    distinctNote ? el("p", {}, distinctNote) : "",
    "\n            ",
    review,
    "\n          ",
  );
}

function requestRow(base: string, request: z.infer<typeof requests>["requests"][number]) {
  const { label, contact, due_on, state, review_note, uploads } = request;
  return el(
    "article",
    {},
    "\n          ",
    el("h3", {}, label),
    el(
      "p",
      {},
      el("span", {}, `${contact}${due_on ? ` · Due ${due_on}` : ""}`),
      el("span", { class: "deal-client-portal-vis-sep" }, " · "),
      el("span", { class: "portal-request-status", "data-status": state }, requestStatus(state)),
    ),
    "\n          ",
    review_note ? el("p", {}, review_note) : "",
    "\n          ",
    ...uploads.map((upload) => uploadRow(base, upload, review_note, state)),
    "\n        ",
  );
}

if (typeof customElements !== "undefined" && !customElements.get("partner-portal-requests")) {
  customElements.define(
    "partner-portal-requests",
    class extends HTMLElement {
      connectedCallback() {
        void this.load();
      }

      async load() {
        const deal = this.dataset.deal;
        if (!deal) return;
        const base = `${portalPartnerPath(deal)}/requests`;
        try {
          const response = await fetch(`${base}/list`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) throw new Error("Requests unavailable");
          const data = requests.parse(await response.json());
          if (!this.isConnected) return;
          this.replaceChildren(
            "\n        ",
            el("p", { role: "status" }),
            "\n        ",
            requestForm(data.contacts),
            "\n        ",
            ...data.requests.map((request) => requestRow(base, request)),
          );
          this.normalize();
          for (const form of this.querySelectorAll("form")) {
            form.addEventListener("submit", (event) => {
              event.preventDefault();
              const values = new FormData(form);
              if (form.dataset.review) {
                const button = event.submitter;
                if (!(button instanceof HTMLButtonElement)) return;
                const body =
                  button.value === "accepted"
                    ? { decision: "accepted" }
                    : { decision: "needs_reupload", note: values.get("note") };
                if (body.decision === "needs_reupload" && !String(body.note ?? "").trim()) {
                  this.status("Add a note for the client.");
                  return;
                }
                void this.save(form, `${base}/${form.dataset.review}/review`, body);
              } else {
                const accepted_types = values.getAll("mime");
                if (!accepted_types.length) {
                  this.status("Choose an accepted file type.");
                  return;
                }
                void this.save(form, `${base}/create`, {
                  party_id: values.get("party"),
                  label: values.get("label"),
                  due_on: values.get("due") || null,
                  accepted_types,
                });
              }
            });
          }
        } catch {
          this.textContent = "Document requests unavailable.";
        }
      }

      status(message: string) {
        const status = this.querySelector('[role="status"]');
        if (status) status.textContent = message;
      }

      async save(form: HTMLFormElement, path: string, body: unknown) {
        const buttons = form.querySelectorAll("button");
        for (const button of buttons) button.disabled = true;
        try {
          await savePortalPartner(path, body);
          await this.load();
        } catch {
          this.status("Couldn’t save the document request. Try again.");
        } finally {
          for (const button of buttons) button.disabled = false;
        }
      }
    },
  );
}

export function requestStatus(state: string) {
  return (
    new Map([
      ["requested", "Requested"],
      ["in_review", "In review"],
      ["accepted", "Accepted"],
      ["approved", "Approved"],
      ["needs_reupload", "Needs re-upload"],
    ]).get(state) ?? state
  );
}
