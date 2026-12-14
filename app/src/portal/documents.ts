import { z } from "zod";
import { closedNotice, dayLabel, esc, icon } from "./home.ts";

const text = z.string();
const uuid = z.guid();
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
  documents: z.array(z.object({ release_id: uuid, label: text, version_at: text, thumbnail_url: text.nullish() })),
});

const savedUpload = z.object({ upload_id: uuid });

export function documentsSection(data: unknown) {
  const result = section.safeParse(data);
  if (!result.success) return "";
  const { deal, preview, writable, csrf, requests, documents } = result.data;
  const prefix = preview ? "/preview" : "";
  const statuses = { requested: "Requested", in_review: "In review", accepted: "Accepted" };
  const labels: Record<string, string> = { "application/pdf": "PDF", "image/jpeg": "JPEG", "image/png": "PNG" };
  const pending = (writable || preview) && requests.some((request) => request.state === "requested");
  const rows = requests
    .map(({ id, label, due_on, requested_by, state, accepted_types, review_note, upload }) => {
      const status =
        upload?.state === "checking"
          ? "Uploaded — checking file"
          : upload?.state === "needs_reupload"
            ? "Needs re-upload"
            : statuses[state];
      const formats = accepted_types.map((type) => labels[type]).join(", ");
      const uploadForm =
        state === "requested"
          ? `<form data-portal-upload action="${prefix}/deals/${deal}/requests/${id}/upload" data-csrf="${esc(csrf)}" method="post">
          <label>${esc(formats)} · Up to 25 MB
            <input type="file" name="file" aria-label="Choose file for ${esc(label)} · ${esc(formats)} · Up to 25 MB" accept="${accepted_types.join(",")}" required${writable && !preview ? "" : " disabled"}>
          </label>
          <button class="portal-primary" type="submit" disabled>Upload</button>
        </form>`
          : "";
      return `<article>
      <div class="request-title"><h3>${esc(label)}</h3><span class="portal-badge" role="status">${status}</span></div>
      <p class="muted">Requested by ${esc(requested_by)}${due_on ? ` · Due <time datetime="${esc(due_on)}">${dayLabel(due_on)}</time>` : ""}</p>
      ${review_note ? `<p>${esc(review_note)}</p>` : ""}
      ${upload && upload.state !== "checking" ? `<a href="${prefix}/files/${upload.id}">Download your upload</a>` : ""}
      ${uploadForm}
    </article>`;
    })
    .join("");
  const files = documents
    .map(({ release_id, label, version_at, thumbnail_url }) => {
      const href = `${prefix}/files/${release_id}`;
      const thumb = thumbnail_url === href ? `<img src="${href}" alt="" loading="lazy">` : icon("documents");
      return `<li>
      <span class="section-symbol">${thumb}</span>
      <a href="${href}">${esc(label)}</a>
      <small>Version <time datetime="${esc(version_at)}">${esc(dayLabel(version_at))}</time></small>
      ${icon("download")}
    </li>`;
    })
    .join("");
  return `<h1>Documents</h1>${closedNotice(writable, preview)}
  <div class="portal-documents">
    <section>
      <h2>Requested from you</h2>
      ${pending ? `<p>Upload only the requested business record. No patient records.</p>` : ""}
      ${rows || '<p class="empty-state">No files requested.</p>'}
      ${pending ? `<details><summary>Scan a document on iPhone</summary><p>Open Files, tap ⋯ then Scan Documents to make a PDF.</p></details>` : ""}
    </section>
    <section>
      <h2>Shared with you</h2>
      ${files ? `<ul class="portal-panel shared-files">${files}</ul>` : '<p class="empty-state">No shared files.</p>'}
    </section>
  </div>`;
}

export function mountDocumentUploads() {
  for (const form of document.querySelectorAll<HTMLFormElement>("[data-portal-upload]")) {
    const input = form.querySelector<HTMLInputElement>('input[type="file"]');
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const status = form.closest("article")?.querySelector<HTMLElement>('[role="status"]');
    const csrf = form.dataset.csrf;
    if (!input || input.disabled || !button || !status || !csrf) continue;
    let attempt = "";
    let staged = false;
    input.addEventListener("change", () => {
      attempt = crypto.randomUUID();
      staged = false;
      button.textContent = "Upload";
      const file = input.files?.[0];
      button.disabled = !file;
      status.textContent = "Requested";
      if (file && file.size > 25 * 1024 * 1024) {
        status.textContent = "Choose a file up to 25 MB.";
        button.disabled = true;
      }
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
      if (!input.accept.split(",").includes(mime)) {
        status.textContent = "Choose a file in one of the requested formats.";
        return;
      }
      button.disabled = input.disabled = true;
      status.textContent = staged ? "Checking file…" : "Uploading…";
      const xhr = new XMLHttpRequest();
      if (!staged) {
        xhr.upload.addEventListener("progress", (progress) => {
          if (progress.lengthComputable && progress.total > 0)
            status.textContent = `Uploading… ${Math.round((100 * progress.loaded) / progress.total)}%`;
        });
        xhr.upload.addEventListener("load", () => {
          status.textContent = "Uploaded — checking file";
        });
      }
      xhr.open("POST", url);
      xhr.timeout = 180_000;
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
                : xhr.status === 409
                  ? "This file was already returned for changes. Upload an updated file."
                  : "Upload unavailable. Try again.";
        }
      });
      xhr.send(staged ? null : file);
    });
  }
}
