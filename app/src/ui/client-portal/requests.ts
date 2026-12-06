import { z } from "zod/mini";
import type { ClientPortalView } from "../deal-client-portal.ts";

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
        const esc = portalEscape;
        try {
          const response = await fetch(`${base}/list`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) throw new Error("Requests unavailable");
          const data = requests.parse(await response.json());
          if (!this.isConnected) return;
          this.innerHTML = `
        <p role="status"></p>
        ${
          data.contacts.length
            ? `<form data-create>
          <label>Contact <select name="party" required>${data.contacts.map(({ party_id, name }) => `<option value="${party_id}">${esc(name)}</option>`).join("")}</select></label>
          <label>Document to request <input name="label" required></label>
          <label>Due date <input type="date" name="due"></label>
          <fieldset><legend>Accepted file types</legend>
            <label><input type="checkbox" name="mime" value="application/pdf" checked> PDF</label>
            <label><input type="checkbox" name="mime" value="image/jpeg" checked> JPEG</label>
            <label><input type="checkbox" name="mime" value="image/png" checked> PNG</label>
          </fieldset>
          <button class="btn btn-primary" type="submit">Request file</button>
        </form>`
            : "<p>Add a contact to the portal to request a file.</p>"
        }
        ${data.requests
          .map(
            ({ label, contact, due_on, state, review_note, uploads }) => `<article>
          <h3>${esc(label)}</h3><p>${esc(contact)}${due_on ? ` · Due ${esc(due_on)}` : ""} · ${esc(requestStatus(state))}</p>
          ${review_note ? `<p>${esc(review_note)}</p>` : ""}
          ${uploads
            .map(
              (upload) => `<div>
            <a href="${base}/${upload.id}/file">Download upload from ${esc(upload.created_at.slice(0, 10))}</a>
            <span>${esc(requestStatus(upload.state))}</span>
            ${upload.review_note ? `<p>${esc(upload.review_note)}</p>` : ""}
            ${
              upload.state === "in_review"
                ? `<form data-review="${upload.id}">
              <label>Re-upload note <input name="note"></label>
              <button class="btn btn-primary" type="submit" value="accepted">Accept</button>
              <button class="btn" type="submit" value="needs_reupload">Needs re-upload</button>
            </form>`
                : ""
            }
          </div>`,
            )
            .join("")}
        </article>`,
          )
          .join("")}`;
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

function requestStatus(state: string) {
  return (
    new Map([
      ["requested", "Requested"],
      ["in_review", "In review"],
      ["accepted", "Accepted"],
      ["needs_reupload", "Needs re-upload"],
    ]).get(state) ?? state
  );
}
