import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { PORTAL_DEAL, uiBundle } from "../scripts/ui-bundle.mjs";
import { documentsSection } from "../src/portal/documents.ts";
import { messagesSection } from "../src/portal/messages.ts";

const deal = "00000000-0000-4000-8000-0000000000d1";
const file = "00000000-0000-4000-8000-0000000000f1";
const key = "00000000-0000-4000-8000-0000000000e1";
const csrf = "fixture-csrf";
const base = `https://client.example.test/deals/${deal}`;
const script = (
  await uiBundle((path) => readFile(new URL(`../${path}`, import.meta.url), "utf8"), PORTAL_DEAL)
).toString();

function portalDom(t: TestContext, content: string, url: string) {
  const { window } = new JSDOM(content, { url, runScripts: "outside-only" });
  t.after(() => window.close());
  return window;
}

test("MS-2 announces a timed-out send and its successful retry with one idempotency key", async (t) => {
  const url = `${base}/messages`;
  const thread = { deal: { id: deal, name: "Example Deal" }, composer: { csrf, idempotency_key: key } };
  const window = portalDom(t, messagesSection(thread), url);
  const requests: URLSearchParams[] = [];
  const retry = Promise.withResolvers<Response>();
  const deadline = new window.AbortController();
  const retryDeadline = new window.AbortController();
  t.mock.method(window.AbortSignal, "timeout", () => (requests.length ? retryDeadline.signal : deadline.signal));
  const draft = "Example question\nSecond line";
  window.fetch = async (_input, init) => {
    const first = requests.length === 0;
    requests.push(new URLSearchParams(String(init?.body)));
    assert.equal(init?.signal, first ? deadline.signal : retryDeadline.signal);
    if (!first) return retry.promise;
    return new Promise<Response>((_, reject) => {
      deadline.signal.addEventListener("abort", () => reject(deadline.signal.reason), { once: true });
    });
  };
  window.eval(script);
  const { document } = window;
  const textarea = document.querySelector("textarea");
  const status = document.querySelector('[role="status"]');
  const send = document.querySelector<HTMLButtonElement>('button[type="submit"]');
  assert.ok(textarea && status && send);

  textarea.value = draft;
  send.click();
  assert.equal(status.textContent, "Sending…");
  deadline.abort(new window.DOMException("Timed out", "TimeoutError"));
  await setImmediate();
  assert.equal(status.textContent, "Couldn't send. Your message is still here. Try again.");
  assert.equal(textarea.value, draft);
  send.click();
  assert.equal(status.textContent, "Sending…");
  const saved = new Response(
    messagesSection({
      ...thread,
      messages: [{ author: "Example Contact", author_kind: "client", body: draft }],
    }),
  );
  Object.defineProperties(saved, { redirected: { value: true }, url: { value: url } });
  retry.resolve(saved);
  await setImmediate();
  assert.equal(status.textContent, "Sent");
  assert.equal(textarea.value, "");
  assert.equal(document.querySelectorAll(".portal-thread li").length, 1);
  assert.deepEqual(
    requests.map((form) => [form.get("idempotency_key"), form.get("body")]),
    [
      [key, draft],
      [key, draft],
    ],
  );
});

test("partner portal requests and tours recover when a network deadline expires", async (t) => {
  const window = portalDom(t, "", base);
  for (const [key, value] of Object.entries({
    customElements: window.customElements,
    HTMLElement: window.HTMLElement,
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const timeout = new DOMException("Timed out", "TimeoutError");
  const deadlines = new Map<AbortSignal, AbortController>();
  const calls: string[] = [];
  t.mock.method(AbortSignal, "timeout", () => {
    const controller = new AbortController();
    deadlines.set(controller.signal, controller);
    return controller.signal;
  });
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    const deadline = init.signal && deadlines.get(init.signal);
    assert.ok(deadline);
    calls.push(path);
    if (path === "/auth/session") return Response.json({ csrf_token: csrf });
    deadline.abort(timeout);
    deadline.signal.throwIfAborted();
    assert.fail("Expected the deadline to abort the request");
  });

  const { savePortalPartner } = await import("../src/ui/client-portal/requests.ts");
  await import("../src/ui/client-portal/tours.ts");
  const requests = window.document.createElement("partner-portal-requests");
  const tours = window.document.createElement("partner-portal-tours");
  requests.dataset.deal = tours.dataset.deal = deal;
  window.document.body.append(requests, tours);
  await setImmediate();
  assert.equal(requests.textContent, "Document requests unavailable.");
  assert.equal(tours.textContent, "Client tours unavailable.");

  const path = `/api/engine/deals/${deal}/client-portal`;
  await assert.rejects(savePortalPartner(`${path}/requests/create`, {}), (error) => error === timeout);
  assert.deepEqual(calls, [`${path}/requests/list`, `${path}/tours/list`, "/auth/session", `${path}/requests/create`]);
});

test("DC-4 announces transmitted bytes and review and checks a staged upload without resending it", (t) => {
  const window = portalDom(
    t,
    documentsSection({
      deal,
      preview: false,
      writable: true,
      csrf,
      documents: [{ release_id: file, label: "Client Copy", version_at: "2030-01-02T18:00:00Z" }],
      requests: [
        {
          id: "00000000-0000-4000-8000-0000000000a1",
          label: "Example floor plan",
          due_on: null,
          requested_by: "Example Broker",
          state: "requested",
          accepted_types: ["application/pdf"],
          review_note: null,
          upload: null,
        },
      ],
    }),
    `${base}/documents`,
  );
  const uploads: UploadRequest[] = [];
  class UploadRequest extends window.EventTarget {
    upload = new window.EventTarget();
    responseURL = "";
    response: unknown;
    status = 0;
    body: File | null = null;
    open(_method: string, url: URL) {
      this.responseURL = String(url);
    }
    setRequestHeader() {}
    send(body: File | null) {
      this.body = body;
      uploads.push(this);
    }
    finish(status: number, response: unknown) {
      this.status = status;
      this.response = response;
      this.dispatchEvent(new window.Event("loadend"));
    }
  }
  Object.defineProperty(window, "XMLHttpRequest", { value: UploadRequest });
  window.eval(script);
  const { document } = window;
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  const form = document.querySelector("form");
  const button = form?.querySelector("button");
  const status = document.querySelector('[role="status"]');
  assert.ok(input && form && button && status);
  assert.equal(document.querySelector(`a[href="/files/${file}"]`)?.textContent, "Client Copy");
  assert.equal(document.querySelector("time")?.textContent, "Wednesday, Jan 2");

  const pdf = new window.File(["%PDF-1.4\n%%EOF"], "example.pdf", { type: "application/pdf" });
  Object.defineProperty(input, "files", { value: [pdf] });
  input.dispatchEvent(new window.Event("change"));
  assert.equal(button.disabled, false);
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  uploads.shift()?.finish(409, { error: "file_already_returned" });
  assert.equal(status.textContent, "This file was already returned for changes. Upload an updated file.");
  assert.equal(button.textContent, "Upload");
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  assert.equal(status.textContent, "Uploading…");
  const [upload] = uploads;
  assert.ok(upload);
  assert.equal(upload.body, pdf);
  upload.upload.dispatchEvent(new window.ProgressEvent("progress", { lengthComputable: true, loaded: 25, total: 100 }));
  assert.equal(status.textContent, "Uploading… 25%");
  upload.upload.dispatchEvent(new window.Event("load"));
  assert.equal(status.textContent, "Uploaded — checking file");
  upload.finish(202, { state: "checking" });
  assert.equal(button.textContent, "Check again");
  assert.equal(button.disabled, false);
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  assert.equal(status.textContent, "Checking file…");
  const check = uploads[1];
  assert.ok(check);
  assert.equal(check.responseURL, upload.responseURL);
  assert.equal(check.body, null);
  check.finish(201, { state: "in_review", upload_id: file });
  assert.equal(status.textContent, "In review");
  assert.equal(document.querySelector("article a")?.textContent, "Download your upload");
});

test("requests name the accepted types and due day, and preview files and uploads never use client routes", (t) => {
  const data = {
    deal,
    preview: true,
    writable: false,
    csrf: null,
    requests: [
      {
        id: key,
        label: "Example request",
        due_on: "2030-01-02",
        requested_by: "Example Broker",
        state: "requested",
        accepted_types: ["application/pdf"],
        review_note: "Send the signed page",
        upload: { id: file, state: "needs_reupload" },
      },
    ],
    documents: [
      { release_id: file, label: "Example plan", version_at: "2030-01-02", thumbnail_url: `/preview/files/${file}` },
      { release_id: key, label: "Other plan", version_at: "2030-01-02", thumbnail_url: `/files/${key}` },
    ],
  };
  const { document } = portalDom(t, documentsSection(data), base);
  assert.equal(document.querySelector("time")?.textContent, "Wednesday, Jan 2");
  assert.match(document.querySelector("article")?.textContent ?? "", /Needs re-upload/);
  assert.match(document.querySelector("label")?.textContent ?? "", /PDF/);
  assert.equal(document.querySelector("form")?.getAttribute("action"), `/preview/deals/${deal}/requests/${key}/upload`);
  assert.equal(document.querySelector("input")?.disabled, true);
  const closed = portalDom(t, documentsSection({ ...data, preview: false }), base).document;
  assert.equal(closed.querySelector("input")?.disabled, true);
  assert.match(closed.body.textContent ?? "", /deal is closed/);
  assert.deepEqual(
    [...document.images].map((image) => image.getAttribute("src")),
    [`/preview/files/${file}`],
  );
});
