import { z } from "zod";
import { dayLabel } from "./home.ts";

export const escapePortalHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character,
  );

const text = z.string();
const uuid = z.uuid();
const types = ["application/pdf", "image/jpeg", "image/png"];
const section = z.object({
  deal: uuid,
  preview: z.boolean(),
  writable: z.boolean(),
  csrf: text.nullable(),
  requests: z.array(
    z.object({
      id: uuid,
      label: text,
      due_on: text.nullable(),
      requested_by: text,
      state: z.enum(["requested", "in_review", "accepted"]),
      accepted_types: z.array(z.enum(types)),
      review_note: text.nullable(),
      upload: z.object({ id: uuid, state: z.enum(["checking", "in_review", "accepted", "needs_reupload"]) }).nullable(),
    }),
  ),
  documents: z.array(z.object({ release_id: uuid, label: text, version_at: text })),
});

const savedUpload = z.object({ upload_id: uuid });

export function documentsSection(data: unknown) {
  const result = section.safeParse(data);
  if (!result.success) return "";
  const { deal, preview, writable, csrf, requests, documents } = result.data;
  const prefix = preview ? "/preview" : "";
  const esc = escapePortalHtml;
  const statuses = { requested: "Requested", in_review: "In review", accepted: "Accepted" };
  return `<section><h1>Documents</h1>
    <h2>Requested from you</h2>
    ${preview ? "<p>Preview is read only</p>" : ""}
    ${
      requests.length
        ? `<p>PDF, JPEG or PNG, up to 25 MB</p>
    <p>On iPhone, open Files, tap ⋯ then Scan Documents to make a PDF.</p>
    <p>Upload only the requested business record. No patient records.</p>`
        : "<p>No files requested.</p>"
    }
    ${requests
      .map(
        ({ id, label, due_on, requested_by, state, accepted_types, review_note, upload }) => `
      <article>
        <h3>${esc(label)}</h3>
        <p>Requested by ${esc(requested_by)}${due_on ? ` · Due <time datetime="${esc(due_on)}">${esc(due_on)}</time>` : ""}</p>
        <p role="status">${upload?.state === "checking" ? "Uploaded — checking file" : statuses[state]}</p>
        ${review_note ? `<p>${esc(review_note)}</p>` : ""}
        ${upload && upload.state !== "checking" ? `<p><a href="${prefix}/files/${upload.id}">Download your upload</a></p>` : ""}
        ${
          state === "requested" && (writable || preview)
            ? `<form data-portal-upload action="/deals/${deal}/requests/${id}/upload" data-csrf="${esc(csrf ?? "")}" method="post">
          <label>Choose file <input type="file" name="file" accept="${accepted_types.join(",")}" required${writable ? "" : " disabled"}></label>
          <button class="portal-primary" type="submit" disabled>Upload</button>
        </form>`
            : ""
        }
      </article>`,
      )
      .join("")}
    <h2>Shared with you</h2>
    ${
      documents.length
        ? `<ul>${documents
            .map(
              ({ release_id, label, version_at }) =>
                `<li><a href="${prefix}/files/${release_id}">${esc(label)}</a> · Version <time datetime="${esc(version_at)}">${esc(dayLabel(version_at))}</time></li>`,
            )
            .join("")}</ul>`
        : "<p>No shared files.</p>"
    }
  </section>`;
}
export function mountDocumentUploads() {
  for (const form of document.querySelectorAll<HTMLFormElement>("[data-portal-upload]")) {
    const input = form.querySelector<HTMLInputElement>('input[type="file"]');
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const status = form.closest("article")?.querySelector<HTMLElement>('[role="status"]');
    const csrf = form.dataset.csrf;
    if (!input || !button || !status || !csrf) continue;
    button.disabled = false;
    let attempt = "";
    let staged = false;
    input.addEventListener("change", () => {
      attempt = crypto.randomUUID();
      staged = false;
      button.textContent = "Upload";
      status.textContent = "Requested";
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const file = input.files?.[0];
      if (!file || button.disabled) return;
      attempt ||= crypto.randomUUID();
      const url = new URL(form.action);
      url.searchParams.set("attempt", attempt);
      const extension = file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
      const knownTypes = new Map([
        ["pdf", "application/pdf"],
        ["jpg", "image/jpeg"],
        ["jpeg", "image/jpeg"],
        ["png", "image/png"],
      ]);
      if (!knownTypes.has(extension) || !file.name.includes(".")) {
        status.textContent = "Please upload a PDF, JPEG or PNG";
        return;
      }
      url.searchParams.set("extension", extension);
      const mime = file.type || knownTypes.get(extension) || "application/octet-stream";
      button.disabled = input.disabled = true;
      status.textContent = staged ? "Checking file…" : "Uploading…";
      const xhr = new XMLHttpRequest();
      if (!staged)
        xhr.upload.addEventListener("load", () => {
          status.textContent = "Uploaded — checking file";
        });
      xhr.open("POST", url);
      xhr.responseType = "json";
      xhr.setRequestHeader("Content-Type", mime);
      xhr.setRequestHeader("X-Portal-CSRF", csrf);
      xhr.setRequestHeader("Accept", "application/json");
      xhr.addEventListener("loadend", () => {
        button.disabled = input.disabled = false;
        if (xhr.status === 0) {
          status.textContent = "Upload unavailable. Try again.";
        } else if (xhr.status === 202) {
          staged = true;
          status.textContent = "Uploaded — checking file";
          button.textContent = "Check again";
        } else if (xhr.status >= 200 && xhr.status < 300 && xhr.responseURL === url.href) {
          status.textContent = "In review";
          const saved = savedUpload.safeParse(xhr.response);
          if (xhr.status === 201 && saved.success) {
            const link = document.createElement("a");
            link.href = `/files/${saved.data.upload_id}`;
            link.textContent = "Download your upload";
            form.replaceWith(link);
          } else {
            window.location.reload();
          }
        } else {
          staged = false;
          button.textContent = "Upload";
          status.textContent =
            xhr.status === 413
              ? "Choose a file up to 25 MB."
              : xhr.status === 415
                ? "Please upload a PDF, JPEG or PNG"
                : "Upload unavailable. Try again.";
        }
      });
      xhr.send(staged ? null : file);
    });
  }
}
