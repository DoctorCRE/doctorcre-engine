import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { AttributedDraft } from "../../shared/doc.ts";
import type { Child } from "../src/ui/dom.ts";
import { dom } from "../src/ui/dom.ts";
import {
  type DealReplySteeringHandle,
  openUnansweredEmail,
  type ReplyDraft,
  type ReplySteeringUpdate,
  readOverviewJson,
  replyDraft,
  stageOverviewReply,
} from "../src/ui/js/deal-overview-reply.ts";
import { required } from "./test-values.ts";

function installDialogPolyfill(jsdom: JSDOM): void {
  const proto = jsdom.window.HTMLDialogElement.prototype;
  proto.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new jsdom.window.Event("close"));
  };
}

function flushMicrotasks(turns = 8): Promise<void> {
  return Array.from({ length: turns }).reduce<Promise<void>>(
    (chain) => chain.then(() => new Promise<void>((resolve) => setImmediate(resolve))),
    Promise.resolve(),
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Expected JSON object");
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
}

function dispatchSubmit(jsdom: JSDOM, form: HTMLFormElement, submitter: HTMLButtonElement | null): void {
  const event = new jsdom.window.Event("submit", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "submitter", { value: submitter, configurable: true });
  form.dispatchEvent(event);
}

function createOverlayDom() {
  const jsdom = new JSDOM('<!doctype html><body><div id="panelBody"></div></body>', {
    url: "https://app.example.test/deals?deal=deal-1",
  });
  installDialogPolyfill(jsdom);
  const { document } = jsdom.window;
  const { el } = dom(document);
  const panelBody = required(document.getElementById("panelBody"));
  const openedOverlays: { id: string; title: string | null | undefined }[] = [];

  function openDealOverlay(id: string, title: string | null | undefined, ...body: Child[]): HTMLDialogElement {
    openedOverlays.push({ id, title });
    const dialog = el(
      "dialog",
      { id, class: "dialog deal-dialog deal-overview-dialog" },
      el(
        "article",
        null,
        el("header", null, el("h2", null, title ?? "")),
        el("div", { class: "dialog-body" }, ...body),
      ),
    );
    panelBody.append(dialog);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.showModal();
    return dialog;
  }

  return { jsdom, document, panelBody, openedOverlays, openDealOverlay };
}

function createSteeringSpy() {
  const updates: ReplySteeringUpdate[] = [];
  let disposed = 0;
  let hostSeen: HTMLElement | null = null;
  const mount = (host: HTMLElement): DealReplySteeringHandle => {
    hostSeen = host;
    return {
      update(props) {
        updates.push(props);
      },
      dispose() {
        disposed += 1;
      },
    };
  };
  return {
    mount,
    updates,
    get disposed() {
      return disposed;
    },
    get hostSeen() {
      return hostSeen;
    },
  };
}

function sampleDraft(overrides: Partial<ReplyDraft> = {}): ReplyDraft {
  return {
    draft_id: "draft-1",
    status: "pending",
    subject: "Re: Example suite counter",
    body: "Thanks for sending the updated terms.",
    version: 3,
    to: "broker@example.test",
    cc: "team@example.test",
    managed_sender: { state: "ready" },
    attachments: [{ document_id: "doc-1", name: "Example plan.pdf" }],
    ...overrides,
  };
}

test("replyDraft accepts valid pending drafts and rejects malformed or mismatched payloads", () => {
  const valid = sampleDraft();
  assert.equal(replyDraft(valid, "draft-1"), valid);

  const emptyAttachments = sampleDraft({ attachments: [] });
  assert.equal(replyDraft(emptyAttachments, "draft-1"), emptyAttachments);

  assert.equal(replyDraft(null, "draft-1"), null, "null payload rejected");
  assert.equal(replyDraft("draft", "draft-1"), null, "non-object payload rejected");
  assert.equal(replyDraft(valid, "draft-other"), null, "mismatched draft_id rejected");
  assert.equal(replyDraft({ ...valid, status: "approved" }, "draft-1"), null, "non-pending status rejected");
  assert.equal(replyDraft({ ...valid, subject: 42 }, "draft-1"), null, "non-string subject rejected");
  assert.equal(replyDraft({ ...valid, body: null }, "draft-1"), null, "non-string body rejected");
  assert.equal(replyDraft({ ...valid, version: 1.5 }, "draft-1"), null, "non-integer version rejected");
  assert.equal(replyDraft({ ...valid, version: Number.NaN }, "draft-1"), null, "NaN version rejected");
  assert.equal(replyDraft({ ...valid, version: "3" }, "draft-1"), null, "string version rejected");
  assert.equal(
    replyDraft({ ...valid, version: Number.MAX_SAFE_INTEGER + 1 }, "draft-1"),
    null,
    "unsafe integer version rejected",
  );
  assert.equal(replyDraft({ ...valid, attachments: "doc-1" }, "draft-1"), null, "non-array attachments rejected");
  assert.equal(replyDraft({ ...valid, attachments: [null] }, "draft-1"), null, "null attachment entry rejected");
  assert.equal(
    replyDraft({ ...valid, attachments: [{ document_id: 99 }] }, "draft-1"),
    null,
    "attachment without string document_id rejected",
  );
});

test("readOverviewJson returns parsed JSON, rejects non-OK status, and forwards abort signal", async () => {
  let seenPath = "";
  let seenSignal: AbortSignal | null | undefined;
  const controller = new AbortController();

  const payload = await readOverviewJson("/api/engine/deals/deal-1/tours/t-1/debrief", controller.signal, {
    sessionFetch: async (path, init) => {
      seenPath = path;
      seenSignal = init?.signal;
      return jsonResponse({ stops: [{ property_id: "prop-1" }] });
    },
  });
  assert.equal(seenPath, "/api/engine/deals/deal-1/tours/t-1/debrief");
  assert.ok(seenSignal);
  assert.equal(seenSignal.aborted, false);
  assert.deepEqual(payload, { stops: [{ property_id: "prop-1" }] });

  await assert.rejects(
    () =>
      readOverviewJson("/api/engine/deals/deal-1/emails/act-1", new AbortController().signal, {
        sessionFetch: async () => jsonResponse({ error: "unavailable" }, 503),
      }),
    /Read unavailable/,
  );

  const abortController = new AbortController();
  let capturedAbortSignal: AbortSignal | null | undefined;
  const pending = readOverviewJson("/api/engine/slow", abortController.signal, {
    sessionFetch: (_path, init) => {
      capturedAbortSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  });
  abortController.abort();
  await assert.rejects(() => pending);
  assert.equal(capturedAbortSignal?.aborted, true);
});

test("openUnansweredEmail does nothing without a panelDeal and shows mailbox fallback when email is unreadable", async () => {
  const ctx = createOverlayDom();
  try {
    const steering = createSteeringSpy();
    await openUnansweredEmail("act-1", "draft-1", {
      document: ctx.document,
      getPanelDeal: () => null,
      getCorrespondence: () => [],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [],
      loadDealAsk: async () => {},
      mountDealReplySteering: steering.mount,
      sessionFetch: async () => {
        throw new Error("Should not fetch without panelDeal");
      },
    });
    assert.equal(ctx.openedOverlays.length, 0);

    await openUnansweredEmail("act-1", null, {
      document: ctx.document,
      getPanelDeal: () => "deal-1",
      getCorrespondence: () => [],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [],
      loadDealAsk: async () => {},
      mountDealReplySteering: steering.mount,
      sessionFetch: async () => jsonResponse({ error: "not_found" }, 404),
    });
    const dialog = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    assert.equal(
      required(dialog.querySelector('[role="status"]')).textContent,
      "The email could not be opened from your mailbox.",
    );
    assert.equal(dialog.querySelector("form.deal-overview-reply"), null);
  } finally {
    ctx.jsdom.window.close();
  }
});

test("openUnansweredEmail applies subject precedence (source > correspondence > empty) and stages editable draft", async () => {
  const ctx = createOverlayDom();
  try {
    const steering = createSteeringSpy();
    const fetchedPaths: string[] = [];
    let askLoaded = 0;

    // Case 1: source_activity.subject beats correspondence subject; body falls back to source_activity.body when emailConversation misses.
    await openUnansweredEmail("act/1", "draft/1", {
      document: ctx.document,
      getPanelDeal: () => "deal/1",
      getCorrespondence: () => [{ kind: "email", activity_id: "act/1", subject: "Correspondence subject" }],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [],
      loadDealAsk: async () => {
        askLoaded += 1;
      },
      mountDealReplySteering: steering.mount,
      sessionFetch: async (path) => {
        fetchedPaths.push(path);
        if (path.includes("/emails/")) return jsonResponse({ messages: [] });
        return jsonResponse({
          ...sampleDraft({ draft_id: "draft/1" }),
          source_activity: { id: "act/1", subject: "Source subject", body: "Fallback source body text." },
        });
      },
    });

    assert.deepEqual(fetchedPaths, ["/api/engine/deals/deal%2F1/emails/act%2F1", "/api/engine/reply-drafts/draft%2F1"]);
    assert.equal(askLoaded, 1);
    const dialog1 = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    assert.equal(required(dialog1.querySelector(".deal-unanswered-source h3")).textContent, "Source subject");
    assert.equal(
      required(dialog1.querySelector(".deal-unanswered-source .deal-source-copy")).textContent,
      "Fallback source body text.",
    );
    assert.equal(required(dialog1.querySelector('[role="status"]')).textContent, "");
    assert.ok(dialog1.querySelector("form.deal-overview-reply"));
    dialog1.close();
    assert.equal(steering.disposed, 1);

    // Case 2: correspondence subject used when source subject absent; emailConversation paragraphs joined with blank line.
    await openUnansweredEmail("act-2", null, {
      document: ctx.document,
      getPanelDeal: () => "deal-1",
      getCorrespondence: () => [
        { kind: "meeting", activity_id: "act-2" },
        { kind: "email", activity_id: "act-2", subject: "Correspondence fallback subject" },
      ],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [{ id: "act-2", paragraphs: ["First paragraph.", "Second paragraph."] }],
      loadDealAsk: async () => {
        throw new Error("Should not loadDealAsk when draftId is null");
      },
      mountDealReplySteering: steering.mount,
      sessionFetch: async () => jsonResponse({ ok: true }),
    });
    const dialog2 = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    assert.equal(
      required(dialog2.querySelector(".deal-unanswered-source h3")).textContent,
      "Correspondence fallback subject",
    );
    assert.equal(
      required(dialog2.querySelector(".deal-unanswered-source .deal-source-copy")).textContent,
      "First paragraph.\n\nSecond paragraph.",
    );
    assert.equal(
      required(dialog2.querySelector('[role="status"]')).textContent,
      "No editable reply draft is available in your mailbox.",
    );
    assert.equal(dialog2.querySelector("form.deal-overview-reply"), null);
    dialog2.close();

    // Case 3: empty subject falls back to "(No subject)".
    await openUnansweredEmail("act-3", null, {
      document: ctx.document,
      getPanelDeal: () => "deal-1",
      getCorrespondence: () => undefined,
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [{ id: "act-3", paragraphs: ["Body only."] }],
      loadDealAsk: async () => {},
      mountDealReplySteering: steering.mount,
      sessionFetch: async () => jsonResponse({ ok: true }),
    });
    const dialog3 = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    assert.equal(required(dialog3.querySelector(".deal-unanswered-source h3")).textContent, "(No subject)");
    dialog3.close();
  } finally {
    ctx.jsdom.window.close();
  }
});

test("openUnansweredEmail shows no-editable-draft copy on source mismatch or invalid draft", async () => {
  const ctx = createOverlayDom();
  try {
    const steering = createSteeringSpy();

    // Source mismatch
    await openUnansweredEmail("act-1", "draft-1", {
      document: ctx.document,
      getPanelDeal: () => "deal-1",
      getCorrespondence: () => [],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [{ id: "act-1", paragraphs: ["Original message."] }],
      loadDealAsk: async () => {
        throw new Error("Should not call loadDealAsk on source mismatch");
      },
      mountDealReplySteering: steering.mount,
      sessionFetch: async (path) => {
        if (path.includes("/emails/")) return jsonResponse({ ok: true });
        return jsonResponse({
          ...sampleDraft(),
          source_activity: { activity_id: "act-other", subject: "Wrong source" },
        });
      },
    });
    const dialogMismatch = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    assert.equal(required(dialogMismatch.querySelector(".deal-unanswered-source h3")).textContent, "(No subject)");
    assert.equal(
      required(dialogMismatch.querySelector('[role="status"]')).textContent,
      "No editable reply draft is available in your mailbox.",
    );
    assert.equal(dialogMismatch.querySelector("form.deal-overview-reply"), null);
    dialogMismatch.close();

    // Invalid (non-pending) draft with matching source
    await openUnansweredEmail("act-1", "draft-1", {
      document: ctx.document,
      getPanelDeal: () => "deal-1",
      getCorrespondence: () => [],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [{ id: "act-1", paragraphs: ["Original message."] }],
      loadDealAsk: async () => {
        throw new Error("Should not call loadDealAsk on invalid draft");
      },
      mountDealReplySteering: steering.mount,
      sessionFetch: async (path) => {
        if (path.includes("/emails/")) return jsonResponse({ ok: true });
        return jsonResponse({
          ...sampleDraft({ status: "approved" }),
          source_activity: { activity_id: "act-1", subject: "Matching source" },
        });
      },
    });
    const dialogInvalid = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    assert.equal(required(dialogInvalid.querySelector(".deal-unanswered-source h3")).textContent, "Matching source");
    assert.equal(
      required(dialogInvalid.querySelector('[role="status"]')).textContent,
      "No editable reply draft is available in your mailbox.",
    );
    assert.equal(dialogInvalid.querySelector("form.deal-overview-reply"), null);
    dialogInvalid.close();
  } finally {
    ctx.jsdom.window.close();
  }
});

test("openUnansweredEmail aborts in-flight reads on dialog close and guards stale panelDeal after loadDealAsk", async () => {
  const ctx = createOverlayDom();
  try {
    const steering = createSteeringSpy();
    const signals: AbortSignal[] = [];
    const resolvers: ((value: Response) => void)[] = [];

    const firstOpen = openUnansweredEmail("act-1", "draft-1", {
      document: ctx.document,
      getPanelDeal: () => "deal-1",
      getCorrespondence: () => [],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [{ id: "act-1", paragraphs: ["Should not render"] }],
      loadDealAsk: async () => {
        throw new Error("Should not call loadDealAsk after close");
      },
      mountDealReplySteering: steering.mount,
      sessionFetch: (_path, init) => {
        if (init?.signal) signals.push(init.signal);
        return new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        });
      },
    });

    const dialog = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    assert.equal(signals.length, 2);
    assert.equal(
      signals.every((signal) => !signal.aborted),
      true,
    );
    dialog.close();
    assert.equal(
      signals.every((signal) => signal.aborted),
      true,
    );
    for (const resolve of resolvers) resolve(jsonResponse({}));
    await firstOpen;
    assert.equal(dialog.querySelector(".deal-unanswered-source"), null);

    // Stale panelDeal guard after loadDealAsk resolves
    let activeDeal: string | null = "deal-1";
    const askGate = Promise.withResolvers<void>();
    const secondOpen = openUnansweredEmail("act-1", "draft-1", {
      document: ctx.document,
      getPanelDeal: () => activeDeal,
      getCorrespondence: () => [],
      openDealOverlay: ctx.openDealOverlay,
      emailConversation: () => [{ id: "act-1", paragraphs: ["Email text."] }],
      loadDealAsk: () => askGate.promise,
      mountDealReplySteering: steering.mount,
      sessionFetch: async (path) => {
        if (path.includes("/emails/")) return jsonResponse({ ok: true });
        return jsonResponse({
          ...sampleDraft(),
          source_activity: { activity_id: "act-1", subject: "Subject" },
        });
      },
    });

    await flushMicrotasks();
    const openDialog = required(ctx.panelBody.querySelector<HTMLDialogElement>("#dealUnansweredDialog[open]"));
    activeDeal = "deal-2";
    askGate.resolve();
    await secondOpen;
    assert.equal(openDialog.querySelector("form.deal-overview-reply"), null);
    assert.equal(steering.updates.length, 0);
    openDialog.close();
  } finally {
    ctx.jsdom.window.close();
  }
});

test("stageOverviewReply handles edit/save flow, idempotency key reuse on retry vs change, and version bump", async () => {
  const ctx = createOverlayDom();
  try {
    const steering = createSteeringSpy();
    const status = ctx.document.createElement("p");
    status.setAttribute("role", "status");
    const dialog = ctx.openDealOverlay("dealUnansweredDialog", "Email unanswered", status);
    const body = required(dialog.querySelector(".dialog-body"));

    const calls: { path: string; body: Record<string, unknown> }[] = [];
    let nextResponse: () => Promise<Response> = async () => jsonResponse({ error: "temporary" }, 500);

    stageOverviewReply(dialog, body, status, "/api/engine/reply-drafts/draft-1", sampleDraft(), {
      document: ctx.document,
      getPanelDeal: () => "deal-1",
      mountDealReplySteering: steering.mount,
      sessionFetch: async (path, init) => {
        calls.push({ path, body: parseJsonRecord(String(init?.body ?? "{}")) });
        return nextResponse();
      },
    });

    const form = required(dialog.querySelector<HTMLFormElement>("form.deal-overview-reply"));
    const editBtn = required(Array.from(form.querySelectorAll("button")).find((b) => b.textContent === "Edit"));
    const saveBtn = required(Array.from(form.querySelectorAll("button")).find((b) => b.value === "edit"));
    const sendBtn = required(Array.from(form.querySelectorAll("button")).find((b) => b.value === "submission"));
    const subjectInput = required(form.querySelector<HTMLInputElement>('input[name="subject"]'));
    const replyInput = required(form.querySelector<HTMLTextAreaElement>('textarea[name="body"]'));

    assert.equal(saveBtn.hidden, true);
    assert.equal(saveBtn.disabled, true);
    assert.equal(sendBtn.disabled, false);
    assert.equal(status.textContent, "");

    editBtn.click();
    assert.equal(editBtn.hidden, true);
    assert.equal(saveBtn.hidden, false);
    assert.equal(saveBtn.disabled, false);
    assert.equal(ctx.document.activeElement, replyInput);

    // Empty subject / reply validation blocks submit without fetch.
    subjectInput.value = "   ";
    dispatchSubmit(ctx.jsdom, form, saveBtn);
    await flushMicrotasks();
    assert.equal(status.textContent, "Enter a subject and a reply before sending.");
    assert.equal(calls.length, 0);

    subjectInput.value = "  Updated subject  ";
    replyInput.value = "   ";
    dispatchSubmit(ctx.jsdom, form, saveBtn);
    await flushMicrotasks();
    assert.equal(status.textContent, "Enter a subject and a reply before sending.");
    assert.equal(calls.length, 0);

    // First save fails with 500 -> shows error, re-enables controls, retains idempotency key.
    replyInput.value = "Revised body text.";
    dispatchSubmit(ctx.jsdom, form, saveBtn);
    await flushMicrotasks();
    assert.equal(status.textContent, "Could not confirm the draft save. Try again.");
    assert.equal(saveBtn.disabled, false);
    assert.equal(calls.length, 1);
    const firstCall = required(calls[0]);
    assert.equal(firstCall.path, "/api/engine/reply-drafts/draft-1/edit");
    assert.equal(firstCall.body.subject, "Updated subject");
    assert.equal(firstCall.body.body, "Revised body text.");
    assert.equal(firstCall.body.version, 3);
    assert.equal(firstCall.body.rewrite_id, null);
    assert.equal(typeof firstCall.body.idempotency_key, "string");
    const firstKey = firstCall.body.idempotency_key;

    // Identical retry reuses exact same idempotency key.
    dispatchSubmit(ctx.jsdom, form, saveBtn);
    await flushMicrotasks();
    assert.equal(calls.length, 2);
    assert.equal(required(calls[1]).body.idempotency_key, firstKey);

    // Changing action (edit -> submission) with identical text mints a new idempotency key.
    dispatchSubmit(ctx.jsdom, form, sendBtn);
    await flushMicrotasks();
    assert.equal(calls.length, 3);
    const sendAttemptCall = required(calls[2]);
    assert.equal(sendAttemptCall.path, "/api/engine/reply-drafts/draft-1/submission");
    assert.notEqual(sendAttemptCall.body.idempotency_key, firstKey);
    assert.equal(status.textContent, "Could not confirm the reply. Try again.");

    // Changing text mints a new idempotency key; apply rewrite first to confirm rewrite_id & previous clear on save.
    const latestSteering = required(steering.updates.at(-1));
    latestSteering.apply({
      subject: "Steered subject",
      body: "Steered body",
      rewrite_id: "rw-1",
    });
    assert.equal(typeof required(steering.updates.at(-1)).undo, "function");

    nextResponse = async () => jsonResponse({ draft_id: "draft-1", status: "pending", version: 4 });
    dispatchSubmit(ctx.jsdom, form, saveBtn);
    await flushMicrotasks();
    assert.equal(calls.length, 4);
    const savedCall = required(calls[3]);
    assert.notEqual(savedCall.body.idempotency_key, firstKey);
    assert.notEqual(savedCall.body.idempotency_key, sendAttemptCall.body.idempotency_key);
    assert.equal(savedCall.body.rewrite_id, "rw-1");
    assert.equal(status.textContent, "Draft saved.");
    assert.equal(saveBtn.disabled, false);
    assert.equal(required(steering.updates.at(-1)).liveVersion, "4");
    assert.equal(required(steering.updates.at(-1)).text.rewrite_id, null);
    assert.equal(required(steering.updates.at(-1)).undo, undefined);

    // Next submit after successful save uses bumped version 4 and fresh idempotency key.
    nextResponse = async () => jsonResponse({ draft_id: "draft-1", status: "approved", version: 5 });
    dispatchSubmit(ctx.jsdom, form, sendBtn);
    await flushMicrotasks();
    assert.equal(calls.length, 5);
    const sendCall = required(calls[4]);
    assert.equal(sendCall.path, "/api/engine/reply-drafts/draft-1/submission");
    assert.notEqual(sendCall.body.idempotency_key, savedCall.body.idempotency_key);
    assert.deepEqual(sendCall.body, {
      idempotency_key: sendCall.body.idempotency_key,
      subject: "Steered subject",
      body: "Steered body",
      rewrite_id: null,
      version: 4,
      delivery_contract: "managed",
      to: "broker@example.test",
      cc: "team@example.test",
      document_ids: ["doc-1"],
    });
    assert.equal(status.textContent, "Reply submitted. Delivery is pending.");
    assert.equal(sendBtn.disabled, true);
    assert.equal(saveBtn.disabled, true);
  } finally {
    ctx.jsdom.window.close();
  }
});

test("stageOverviewReply handles 409 conflict, receipt mismatch, and managed send disabled states", async () => {
  const ctx = createOverlayDom();
  try {
    const steering = createSteeringSpy();

    // Disabled send when cc or managed_sender.state !== "ready"
    const statusDisabled = ctx.document.createElement("p");
    statusDisabled.setAttribute("role", "status");
    const dialogDisabled = ctx.openDealOverlay("dealUnansweredDialog", "Email unanswered", statusDisabled);
    stageOverviewReply(
      dialogDisabled,
      required(dialogDisabled.querySelector(".dialog-body")),
      statusDisabled,
      "/api/engine/reply-drafts/draft-1",
      sampleDraft({ cc: null, managed_sender: { state: "missing" } }),
      {
        document: ctx.document,
        getPanelDeal: () => "deal-1",
        mountDealReplySteering: steering.mount,
        sessionFetch: async () => {
          throw new Error("Should not submit disabled send");
        },
      },
    );
    const sendDisabled = required(dialogDisabled.querySelector<HTMLButtonElement>('button[value="submission"]'));
    assert.equal(sendDisabled.disabled, true);
    assert.equal(
      statusDisabled.textContent,
      "This reply cannot be sent until its recipients and Outlook sender are available.",
    );
    dispatchSubmit(ctx.jsdom, required(dialogDisabled.querySelector("form")), sendDisabled);
    await flushMicrotasks();
    dialogDisabled.close();

    // Receipt mismatch (status mismatch / version regression / wrong draft_id) then 409 conflict
    const statusConflict = ctx.document.createElement("p");
    statusConflict.setAttribute("role", "status");
    const dialogConflict = ctx.openDealOverlay("dealUnansweredDialog", "Email unanswered", statusConflict);
    const responses: Response[] = [
      jsonResponse({ draft_id: "draft-wrong", status: "approved", version: 4 }),
      jsonResponse({ draft_id: "draft-1", status: "pending", version: 4 }),
      jsonResponse({ draft_id: "draft-1", status: "approved", version: 2 }),
      jsonResponse({ error: "conflict" }, 409),
    ];
    const keys: unknown[] = [];

    stageOverviewReply(
      dialogConflict,
      required(dialogConflict.querySelector(".dialog-body")),
      statusConflict,
      "/api/engine/reply-drafts/draft-1",
      sampleDraft({ version: 3 }),
      {
        document: ctx.document,
        getPanelDeal: () => "deal-1",
        mountDealReplySteering: steering.mount,
        sessionFetch: async (_path, init) => {
          const parsed: unknown = JSON.parse(String(init?.body ?? "{}"));
          if (typeof parsed === "object" && parsed !== null && "idempotency_key" in parsed) {
            keys.push(parsed.idempotency_key);
          }
          return required(responses.shift());
        },
      },
    );

    const form = required(dialogConflict.querySelector<HTMLFormElement>("form"));
    const sendBtn = required(form.querySelector<HTMLButtonElement>('button[value="submission"]'));

    for (let attempt = 0; attempt < 3; attempt += 1) {
      dispatchSubmit(ctx.jsdom, form, sendBtn);
      await flushMicrotasks();
      assert.equal(statusConflict.textContent, "Could not confirm the reply. Try again.");
      assert.equal(sendBtn.disabled, false);
    }
    assert.equal(keys.length, 3);
    assert.equal(keys[0], keys[1]);
    assert.equal(keys[1], keys[2]);

    // 409 conflict leaves controls disabled and reports conflict message.
    dispatchSubmit(ctx.jsdom, form, sendBtn);
    await flushMicrotasks();
    assert.equal(
      statusConflict.textContent,
      "This draft changed. Close and reopen the email to review the current draft.",
    );
    assert.equal(sendBtn.disabled, true);
    dialogConflict.close();
  } finally {
    ctx.jsdom.window.close();
  }
});

test("stageOverviewReply wires steering apply/undo, clears undo on manual input, and guards stale deal", async () => {
  const ctx = createOverlayDom();
  try {
    const steering = createSteeringSpy();
    let activeDeal: string | null = "deal-1";
    const status = ctx.document.createElement("p");
    status.setAttribute("role", "status");
    const dialog = ctx.openDealOverlay("dealUnansweredDialog", "Email unanswered", status);

    stageOverviewReply(
      dialog,
      required(dialog.querySelector(".dialog-body")),
      status,
      "/api/engine/reply-drafts/draft-1",
      sampleDraft(),
      {
        document: ctx.document,
        getPanelDeal: () => activeDeal,
        mountDealReplySteering: steering.mount,
      },
    );

    const form = required(dialog.querySelector<HTMLFormElement>("form.deal-overview-reply"));
    const subjectInput = required(form.querySelector<HTMLInputElement>('input[name="subject"]'));
    const replyInput = required(form.querySelector<HTMLTextAreaElement>('textarea[name="body"]'));
    const saveBtn = required(form.querySelector<HTMLButtonElement>('button[value="edit"]'));

    const initial = required(steering.updates.at(-1));
    assert.deepEqual(initial.target, { kind: "reply", draft_id: "draft-1", version: 3 });
    assert.equal(initial.liveVersion, "3");
    assert.equal(initial.owner, form);
    assert.deepEqual(initial.text, {
      subject: "Re: Example suite counter",
      body: "Thanks for sending the updated terms.",
      rewrite_id: null,
    });
    assert.equal(initial.disabled, false);
    assert.equal(initial.undo, undefined);

    const rewritten: AttributedDraft = {
      subject: "Shorter subject",
      body: "Thursday works.",
      rewrite_id: "rw-9",
    };
    initial.apply(rewritten);
    assert.equal(saveBtn.hidden, false);
    assert.equal(subjectInput.value, "Shorter subject");
    assert.equal(replyInput.value, "Thursday works.");

    const afterApply = required(steering.updates.at(-1));
    assert.deepEqual(afterApply.text, rewritten);
    assert.equal(typeof afterApply.undo, "function");

    afterApply.undo?.();
    assert.equal(subjectInput.value, "Re: Example suite counter");
    assert.equal(replyInput.value, "Thanks for sending the updated terms.");
    const afterUndo = required(steering.updates.at(-1));
    assert.equal(afterUndo.text.rewrite_id, null);
    assert.equal(afterUndo.undo, undefined);

    // Apply again, then manual input clears undo.
    afterUndo.apply(rewritten);
    assert.equal(typeof required(steering.updates.at(-1)).undo, "function");
    replyInput.value = "Thursday works for us.";
    replyInput.dispatchEvent(new ctx.jsdom.window.Event("input", { bubbles: true }));
    const afterManualEdit = required(steering.updates.at(-1));
    assert.equal(afterManualEdit.undo, undefined);
    assert.equal(afterManualEdit.text.body, "Thursday works for us.");

    // Switching panelDeal makes subsequent steering apply a no-op.
    activeDeal = "deal-2";
    afterManualEdit.apply({ subject: "Stale", body: "Stale body", rewrite_id: "rw-stale" });
    assert.equal(subjectInput.value, "Shorter subject");
    assert.equal(replyInput.value, "Thursday works for us.");

    dialog.close();
    assert.equal(steering.disposed, 1);
  } finally {
    ctx.jsdom.window.close();
  }
});
