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

test("MS-2 announces a failed send and its successful retry with one idempotency key", async (t) => {
  const url = `${base}/messages`;
  const thread = { deal: { id: deal, name: "Example Deal" }, composer: { csrf, idempotency_key: key } };
  const window = portalDom(t, messagesSection(thread), url);
  const requests: URLSearchParams[] = [];
  const first = Promise.withResolvers<Response>();
  const retry = Promise.withResolvers<Response>();
  const responses = [first, retry];
  const draft = "Example question\nSecond line";
  window.fetch = async (_input, init) => {
    const response = responses[requests.length];
    assert.ok(response);
    requests.push(new URLSearchParams(String(init?.body)));
    return response.promise;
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
  first.resolve(Response.json({ error: "portal_unavailable" }, { status: 503 }));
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
  assert.equal(status.textContent, "Uploading…");
  const [upload] = uploads;
  assert.ok(upload);
  assert.equal(upload.body, pdf);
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
