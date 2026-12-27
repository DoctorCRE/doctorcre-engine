import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, createRef, type ReactElement } from "react";
import type { DocTurn } from "../../shared/doc.ts";
import type { createDocChatRequests, DraftField } from "../src/ui/doc-chat-requests.ts";
import type { TextDraft } from "../src/ui/home/draft-edits.ts";

const uiSource = new URL("../src/ui/", import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(uiSource) && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      const base = new URL(specifier, context.parentURL);
      for (const ext of [".tsx", ".ts"]) {
        const candidate = new URL(`${base.href}${ext}`);
        if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});

const { window } = new JSDOM("<main></main>");
const { document } = window;
const navigated: string[] = [];
Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: {
    href: "https://app.example.test/doc-chats?mode=live",
    assign(href: string) {
      navigated.push(href);
    },
  },
});
Object.defineProperty(window.HTMLDialogElement.prototype, "showModal", {
  value(this: HTMLDialogElement) {
    this.open = true;
  },
});
const { createRoot } = await import("react-dom/client");
type DocFetch = ReturnType<typeof createDocChatRequests>["docFetch"];
type DocumentRequest = ReturnType<typeof createDocChatRequests>["documentRequest"];
type DraftStorage = (field: DraftField, id: string | null) => TextDraft;
const {
  ConversationTurn,
  EditQuestion,
}: {
  ConversationTurn: ComponentType<ReturnType<typeof turnProps>>;
  EditQuestion: ComponentType<{ chatId: string; turn: DocTurn; docFetch: DocFetch; onClose: () => void }>;
} = await import(new URL("doc-chat-turn.tsx", uiSource).href);
const { DocRequestFailed }: typeof import("../src/ui/doc-email-card.tsx") = await import(
  new URL("doc-email-card.tsx", uiSource).href
);
test.after(() => {
  window.close();
  hook.deregister();
});

function guid(suffix: string) {
  return `00000000-0000-4000-8000-0000000000${suffix}`;
}
const chatId = guid("01");
const turnId = guid("02");
const newChatId = guid("03");
const dealId = guid("04");
const approvalId = guid("05");
const filingId = guid("06");
const draftId = guid("07");
const turn: DocTurn = {
  id: turnId,
  position: 1,
  created_at: "2026-01-01T00:00:00Z",
  question: "Which example deals are open?",
  idempotency_key: guid("08"),
  state: "answered",
  context: null,
  draft_review: null,
  waiting_reason: null,
  answer: { kind: "answer", text: "One example deal is open.", sources: [], proposal: null, visuals: [] },
  confirmation: null,
};

async function mount(t: TestContext, child: ReactElement) {
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const render = (element: ReactElement | null) => act(async () => root.render(element));
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await render(child);
  return { host, render };
}

function button(host: Element, text: string) {
  const result = [...host.querySelectorAll("button")].find((entry) => entry.textContent === text);
  assert.ok(result, `Missing button "${text}"`);
  return result;
}

function click(host: Element, text: string) {
  return act(async () => button(host, text).click());
}

async function edit(box: HTMLTextAreaElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  assert.ok(setter);
  await act(async () => {
    setter.call(box, text);
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

type DocRequest = { path: string; body: object | undefined; signal: AbortSignal | undefined };

function requests(respond: (request: DocRequest) => unknown) {
  const calls: DocRequest[] = [];
  const docFetch: DocFetch = async (path, schema, options) => {
    const request = { path, body: options?.body, signal: options?.signal };
    calls.push(request);
    return schema.parse(await respond(request));
  };
  return { docFetch, calls };
}

async function mountEditor(t: TestContext, respond: (request: DocRequest) => unknown, original = turn) {
  navigated.length = 0;
  const { docFetch, calls } = requests(respond);
  const { host, render } = await mount(
    t,
    createElement(EditQuestion, { chatId, turn: original, docFetch, onClose() {} }),
  );
  const dialog = host.querySelector("dialog");
  const box = host.querySelector("textarea");
  assert.ok(dialog?.open);
  assert.ok(box);
  assert.ok(document.activeElement === box, "The question editor receives focus");
  return { host, render, dialog, box, calls };
}

const sent = { conversation_id: newChatId, turn };
const destination = `https://app.example.test/doc-chats?mode=live&chat=${newChatId}`;
const sendLabel = "Send revised question";

test("Edit from here retries with the same key and issues a new key after the question changes", async (t) => {
  const key = guid("11");
  const newKey = guid("12");
  let keys = 0;
  t.mock.method(crypto, "randomUUID", () => (++keys === 1 ? key : newKey));
  let attempts = 0;
  const context = { kind: "deal", id: dealId } as const;
  const { host, box, calls } = await mountEditor(
    t,
    () => {
      if (++attempts < 3) throw new DocRequestFailed(503, {});
      return sent;
    },
    { ...turn, context },
  );
  assert.equal(box.value, turn.question);
  const path = `/conversations/${chatId}/turns/${turnId}/edit?knowledge_draft=1&debrief=1`;
  await click(host, sendLabel);
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /couldn’t be sent/);
  assert.deepEqual(navigated, []);
  await click(host, sendLabel);

  const revised = "Compare the example deals.";
  await edit(box, revised);
  assert.equal(host.querySelector('[role="alert"]'), null);
  await click(host, sendLabel);

  assert.deepEqual(
    calls.map(({ path, body }) => ({ path, body })),
    [
      { path, body: { idempotency_key: key, question: turn.question, context } },
      { path, body: { idempotency_key: key, question: turn.question, context } },
      { path, body: { idempotency_key: newKey, question: revised, context } },
    ],
  );
  assert.deepEqual(navigated, [destination]);
});

test("Edit from here focuses pending-work review and confirms with the review token", async (t) => {
  const key = guid("13");
  t.mock.method(crypto, "randomUUID", () => key);
  let attempts = 0;
  const token = "a".repeat(64);
  const { host, box, calls } = await mountEditor(t, () => {
    if (++attempts === 1) {
      throw new DocRequestFailed(409, {
        error: "version_conflict",
        review_token: token,
        pending_turns: [{ id: guid("14"), question: "Check the example lease.", state: "working" }],
      });
    }
    return sent;
  });
  await click(host, sendLabel);
  assert.equal(document.activeElement?.textContent, "Review pending questions");
  assert.equal(box.readOnly, true);
  assert.match(host.textContent ?? "", /Pending work changed\. Review it again\./);
  assert.match(host.textContent ?? "", /Check the example lease\. · Working/);
  assert.deepEqual(navigated, []);
  await click(host, "Stop pending questions and send");
  assert.deepEqual(
    calls.map(({ body }) => body),
    [
      { idempotency_key: key, question: turn.question },
      { idempotency_key: key, question: turn.question, review_token: token },
    ],
  );
  assert.deepEqual(navigated, [destination]);
});

for (const outcome of ["success", "conflict"] as const) {
  test(`Edit from here blocks busy cancel and ignores a late ${outcome} after unmount`, async (t) => {
    const pending = Promise.withResolvers<typeof sent>();
    const { host, render, dialog, box, calls } = await mountEditor(t, () => pending.promise);
    await click(host, sendLabel);
    assert.equal(dialog.getAttribute("aria-busy"), "true");
    assert.equal(box.readOnly, true);
    assert.equal(button(host, "Cancel").disabled, true);
    const cancel = new window.Event("cancel", { cancelable: true, bubbles: true });
    await act(async () => dialog.dispatchEvent(cancel));
    assert.equal(cancel.defaultPrevented, true);

    const signal = calls[0]?.signal;
    assert.equal(signal?.aborted, false);
    await render(null);
    assert.equal(signal?.aborted, true);
    let readConflict = false;
    await act(async () => {
      if (outcome === "success") pending.resolve(sent);
      else {
        const conflict = new DocRequestFailed(409, {});
        Object.defineProperty(conflict, "payload", {
          get() {
            readConflict = true;
            return {};
          },
        });
        pending.reject(conflict);
      }
    });
    assert.equal(readConflict, false);
    assert.deepEqual(navigated, []);
    assert.equal(host.childElementCount, 0);
  });
}

const unexpectedDocFetch: DocFetch = async () => {
  throw Error("Unexpected Doc request");
};
const unexpectedDocumentRequest: DocumentRequest = async () => {
  throw Error("Unexpected document request");
};

function turnProps(current: DocTurn, draftStorage: DraftStorage | null = null) {
  return {
    turn: current,
    conversationId: chatId,
    ready: true,
    busy: false,
    uploading: false,
    hasPendingAsk: false,
    hasPendingTurn: false,
    isLinkedTurn: false,
    linkedTurnRef: createRef<HTMLLIElement>(),
    isLeadDecision: false,
    hasQuestionFiles: false,
    isCompared: false,
    shortlistReplaced: false,
    offersOpinion: false,
    noAlternative: false,
    macStatusLoaded: true,
    macFolder: undefined,
    sharedBy: "Example partner",
    draftStorage,
    vendorOutreach: undefined,
    revisingActiveDraft: false,
    canResend: false,
    resendLabel: "Retry",
    docFetch: unexpectedDocFetch,
    documentRequest: unexpectedDocumentRequest,
    async onEditWaiting(_turn: DocTurn, _question: string) {
      return true;
    },
    onRemoveWaiting(_turn: DocTurn) {},
    onEditFromHere(_turn: DocTurn) {},
    onFollowUp() {},
    onOpinion(_turn: DocTurn) {},
    onResend() {},
    onApprovalDecided(_turnId: string) {},
    onSaveConfirmation() {},
    async onRefreshTurn() {},
    async onRefreshRefusedReply() {},
    onAddStop() {},
    onReviseEmail() {},
    onOutreachRefused() {},
  };
}

function row(props: ReturnType<typeof turnProps>) {
  return createElement("ol", null, createElement(ConversationTurn, props));
}

test("A linked waiting turn sends edits and removes the original turn", async (t) => {
  const waiting: DocTurn = { ...turn, state: "waiting", answer: null };
  const props = turnProps(waiting);
  const change = t.mock.fn(async (_turn: DocTurn, _question: string) => true);
  const remove = t.mock.fn((_turn: DocTurn) => {});
  const waitingProps = { ...props, isLinkedTurn: true, onEditWaiting: change, onRemoveWaiting: remove };
  const { host, render } = await mount(t, row(waitingProps));
  const item = host.querySelector("li");
  assert.ok(props.linkedTurnRef.current === item, "The linked row receives the ref");
  assert.equal(item?.getAttribute("tabindex"), "-1");
  assert.match(host.textContent ?? "", /Sends when Doc finishes/);
  await click(host, "Edit");
  const box = host.querySelector("textarea");
  assert.ok(box);
  assert.ok(document.activeElement === box, "The question editor receives focus");
  await edit(box, "Check the example lease.");
  await click(host, "Save");
  assert.deepEqual(
    change.mock.calls.map(({ arguments: args }) => args),
    [[waiting, "Check the example lease."]],
  );
  await click(host, "Remove");
  assert.deepEqual(
    remove.mock.calls.map(({ arguments: args }) => args),
    [[waiting]],
  );
  await render(row({ ...waitingProps, hasQuestionFiles: true, busy: true }));
  assert.deepEqual(
    [...host.querySelectorAll("button")].map((entry) => entry.textContent),
    ["Remove"],
  );
  assert.equal(button(host, "Remove").disabled, true);
});

test("only compared answers name the model", async (t) => {
  const props = turnProps({ ...turn, answered_model: { provider: "codex", model: "sample", effort: "high" } });
  const { host, render } = await mount(t, row(props));
  assert.doesNotMatch(host.textContent, /Answered by/);
  await render(row({ ...props, isCompared: true }));
  assert.match(host.textContent, /Answered by Codex · sample/);
});

test("An answered turn labels its actions and links a second opinion to the original question", async (t) => {
  const props = turnProps(turn);
  const editFromHere = t.mock.fn((_turn: DocTurn) => {});
  const opinion = t.mock.fn((_turn: DocTurn) => {});
  const offered = { ...props, onEditFromHere: editFromHere, offersOpinion: true, onOpinion: opinion };
  const { host, render } = await mount(t, row({ ...offered, noAlternative: true }));
  const questionId = `doc-question-${turnId}`;
  const reasonId = `doc-opinion-reason-${turnId}`;
  assert.equal(host.querySelector(`#${questionId}`)?.textContent, turn.question);
  assert.match(host.textContent ?? "", /One example deal is open\./);

  const editButton = button(host, "Edit from here");
  assert.equal(editButton.getAttribute("aria-haspopup"), "dialog");
  assert.equal(editButton.getAttribute("aria-describedby"), questionId);
  await click(host, "Edit from here");
  assert.deepEqual(
    editFromHere.mock.calls.map(({ arguments: args }) => args),
    [[turn]],
  );

  const opinionButton = button(host, "Get a second opinion");
  assert.equal(opinionButton.getAttribute("aria-haspopup"), "dialog");
  assert.equal(opinionButton.getAttribute("aria-describedby"), `${questionId} ${reasonId}`);
  assert.equal(host.querySelector(`#${reasonId}`)?.textContent, "No other model is ready for a second opinion.");
  assert.equal(opinionButton.disabled, true);
  await click(host, "Get a second opinion");
  assert.equal(opinion.mock.callCount(), 0);

  await render(row({ ...offered, hasPendingAsk: true }));
  assert.equal(button(host, "Edit from here").disabled, true);
  assert.equal(button(host, "Get a second opinion").disabled, true);
  await render(row(offered));
  assert.equal(button(host, "Get a second opinion").getAttribute("aria-describedby"), questionId);
  await click(host, "Get a second opinion");
  assert.deepEqual(
    opinion.mock.calls.map(({ arguments: args }) => args),
    [[turn]],
  );

  await render(row({ ...props, turn: { ...turn, id: guid("15"), second_opinion_of: turnId } }));
  const link = host.querySelector("a");
  assert.equal(link?.textContent, "Second opinion");
  assert.equal(link?.getAttribute("href"), `#${questionId}`);
  assert.equal(host.querySelector(".doc-chat__question"), null);
  assert.ok(![...host.querySelectorAll("button")].some((entry) => entry.textContent === "Edit from here"));
});

test("A working turn shows the approval and forwards the decision for that turn", async (t) => {
  const working: DocTurn = {
    ...turn,
    state: "working",
    answer: null,
    approval: {
      id: approvalId,
      capability: "external_change",
      target: "Example document",
      limits: "Approved page only",
    },
  };
  const decided = t.mock.fn((_turnId: string) => {});
  const { docFetch, calls } = requests(() => ({ result: { id: approvalId, decision: "approve" } }));
  const { host, render } = await mount(
    t,
    row({ ...turnProps(working), docFetch, isLeadDecision: true, onApprovalDecided: decided }),
  );
  const card = host.querySelector(`section[aria-labelledby="approval-${approvalId}"]`);
  assert.ok(card);
  assert.match(card.textContent ?? "", /Example document/);
  assert.equal(button(card, "Approve").className, "v2-btn v2-btn--primary");
  await click(card, "Approve");
  assert.equal(calls[0]?.path, `/approvals/${approvalId}/decision`);
  assert.deepEqual(
    decided.mock.calls.map(({ arguments: args }) => args),
    [[turnId]],
  );
  await render(row({ ...turnProps({ ...working, state: "answered" }), docFetch }));
  assert.equal(host.querySelector(`#approval-${approvalId}`), null);
  assert.equal(calls.length, 1);
});

test("An answered turn shows the local filing, proposal, explanation and its email draft", async (t) => {
  const answered: DocTurn = {
    ...turn,
    local_filing_id: filingId,
    answer: {
      kind: "answer",
      text: "Here is the example draft.",
      sources: [],
      visuals: [],
      proposal: {
        kind: "knowledge_draft",
        knowledge_kind: "company_rule",
        revision: { title: "Review example plans", notes: "Check the example layout." },
        scopes: [],
        sources: [],
        topics: [],
        gate_on: [],
      },
    },
    why_doc_acted: {
      target: null,
      evidence: [],
      reason: "The example lease changed.",
      actor_user_id: null,
      confirmed_at: null,
      outcome: { kind: "proposed" },
    },
    email_draft: {
      id: draftId,
      conversation_id: chatId,
      target_kind: "deal",
      target_id: dealId,
      version: 1,
      approved: false,
      cc: "",
      recipients: ["broker@example.test"],
      subject: "Example requirements",
      body: "Review this mock draft.",
      copies: [],
    },
  };
  const { docFetch, calls } = requests(() => ({
    operation_id: filingId,
    mode: "local_only",
    file: { name: "example.txt", format: "txt", sha256: "a".repeat(64), byte_count: 10 },
    target: null,
    approval_id: null,
    deal: null,
    download_href: "",
    local: { state: "saved", receipt: { relative_path: "example.txt" } },
  }));
  const draftStorage = t.mock.fn((_field: string, _id: string | null) => ({ read: () => "", write() {} }));
  const props = { ...turnProps(answered), docFetch, draftStorage };
  const { host, render } = await mount(t, row(props));
  assert.match(
    host.querySelector('[aria-label="Local folder save"]')?.textContent ?? "",
    /Saved to local folder · example\.txt/,
  );
  assert.equal(calls[0]?.path, `/local-filing/${filingId}`);
  assert.ok(draftStorage.mock.calls.some(({ arguments: args }) => args[0] === "doc-proposal" && args[1] === turnId));
  assert.ok([...host.querySelectorAll("input")].some((input) => input.value === "Review example plans"));
  assert.match(host.querySelector(".doc-chat__why")?.textContent ?? "", /Why Doc acted.*The example lease changed\./s);
  const draft = host.querySelector('[aria-label="Email draft"]');
  assert.equal(
    [...(draft?.querySelectorAll("input") ?? [])].some((input) => input.value === "Example requirements"),
    true,
  );
  await render(row({ ...props, draftStorage: null }));
  assert.equal(host.querySelector('[aria-label="Email draft"]'), null);
  assert.ok(![...host.querySelectorAll("input")].some((input) => input.value === "Review example plans"));
});

test("A website proposal requests its preview and folds away when replaced", async (t) => {
  const sha256 = "a".repeat(64);
  const path = `/api/engine/doc/turns/${turnId}/skill-artifact/${sha256}`;
  const current: DocTurn = {
    ...turn,
    answer: {
      kind: "answer",
      text: "Here is the website draft.",
      sources: [],
      visuals: [],
      proposal: { kind: "website_publish", slug: "example-site", deal_id: dealId, sha256, preview_href: path },
    },
  };
  const documentRequest = t.mock.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 503 }));
  const props = { ...turnProps(current), documentRequest, draftStorage: () => ({ read: () => "", write() {} }) };
  const { host, render } = await mount(t, row(props));
  await click(host, "Open website preview");
  const [previewPath, previewInit] = documentRequest.mock.calls[0]?.arguments ?? [];
  assert.equal(previewPath, path);
  assert.equal(previewInit?.signal?.aborted, false);
  assert.equal(button(host, "Retry").disabled, false);

  await render(row({ ...props, shortlistReplaced: true }));
  assert.match(host.textContent ?? "", /A newer website draft is ready to review\./);
  assert.equal(documentRequest.mock.callCount(), 1);
});
