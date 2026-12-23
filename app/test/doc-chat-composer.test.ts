import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import {
  act,
  type ComponentType,
  createElement,
  createRef,
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { DocTurn } from "../../shared/doc.ts";
import {
  askedQuestions,
  prefillQuestionFromHash,
  type QuestionRecall,
  recallQuestion,
  withQuote,
} from "../src/ui/doc-chat-composer.ts";
import type { DraftField } from "../src/ui/doc-chat-requests.ts";
import type { TextDraft } from "../src/ui/home/draft-edits.ts";
import { askDocHref, signalFromItem } from "../src/ui/territory-radar/model.ts";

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
Object.assign(globalThis, { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
type ComposerHandle = {
  read(): string;
  write(text: string, caret?: number): void;
  show(text: string, caret?: boolean | number): void;
  append(text: string, separator?: string): void;
  clear(): void;
  resetRecall(): void;
};

type ComposerProps = {
  handleRef: RefObject<ComposerHandle | null>;
  questionBox: RefObject<HTMLTextAreaElement | null>;
  privateDraft: RefObject<((field: DraftField, id: string | null) => TextDraft) | null>;
  draftKey: string | null;
  launch: boolean;
  placeholder: string;
  disabled: boolean;
  readOnly: boolean;
  baseCanSend: boolean;
  allowBlankQuote: boolean;
  activeTurn: DocTurn | undefined;
  stopDisabled: boolean;
  questions: readonly string[];
  quickActionsInput: {
    "aria-controls": string | undefined;
    "aria-activedescendant": string | undefined;
    onBlur: () => void;
    onSelect: () => void;
  };
  onQuickActionUpdate: (box: HTMLTextAreaElement) => void;
  onQuickActionKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean;
  onStop: (turn: DocTurn) => void;
  onSend: (focusComposer: boolean) => void;
  onHasQuestionChange: (hasQuestion: boolean) => void;
  leadingTools: ReactNode;
  modelButton: ReactNode;
  children: ReactNode;
};

const { createRoot } = await import("react-dom/client");
const { DocComposerControls }: { DocComposerControls: ComponentType<ComposerProps> } = await import(
  new URL("doc-chat-composer.tsx", uiSource).href
);

test.after(() => {
  window.close();
  hook.deregister();
});

const questions = askedQuestions([
  "Which example deals are open?",
  "Which example deals are open?",
  "Summarize the LOI.",
]);
const box = (value: string, caret = value.length, end = caret) => ({ value, selectionStart: caret, selectionEnd: end });

test("Repeated questions collapse so each step recalls a different one", () => {
  assert.deepEqual(questions, ["Which example deals are open?", "Summarize the LOI."]);
});

test("ArrowUp steps back through every question and ArrowDown returns to the unsent draft", () => {
  let recall: QuestionRecall = null;
  const first = recallQuestion("ArrowUp", box(""), questions, recall);
  assert.deepEqual(first, { recall: { index: 1, draft: "" }, text: "Summarize the LOI." });
  recall = first?.recall ?? null;
  const second = recallQuestion("ArrowUp", box("Summarize the LOI.", 0), questions, recall);
  assert.equal(second?.text, "Which example deals are open?");
  recall = second?.recall ?? null;
  assert.equal(recallQuestion("ArrowUp", box("Which example deals are open?", 0), questions, recall), null);
  const back = recallQuestion("ArrowDown", box("Which example deals are open?"), questions, recall);
  assert.equal(back?.text, "Summarize the LOI.");
  recall = back?.recall ?? null;
  assert.deepEqual(recallQuestion("ArrowDown", box("Summarize the LOI."), questions, recall), {
    recall: null,
    text: "",
  });
});

test("A draft is recalled from its start and restored after the newest question", () => {
  assert.equal(recallQuestion("ArrowUp", box("Half typed"), questions, null), null);
  const step = recallQuestion("ArrowUp", box("Half typed", 0), questions, null);
  assert.deepEqual(step?.recall, { index: 1, draft: "Half typed" });
  assert.deepEqual(recallQuestion("ArrowDown", box("Summarize the LOI."), questions, step?.recall ?? null), {
    recall: null,
    text: "Half typed",
  });
});

test("Arrows move between lines of a recalled question before stepping again", () => {
  const recall = { index: 1, draft: "" };
  assert.equal(recallQuestion("ArrowUp", box("First line\nSecond line"), questions, recall), null);
  assert.equal(recallQuestion("ArrowDown", box("First line\nSecond line", 2), questions, recall), null);
  assert.equal(recallQuestion("ArrowDown", box("Summarize", 0, 4), questions, recall), null);
  assert.equal(recallQuestion("ArrowDown", box(""), questions, null), null);
  assert.equal(recallQuestion("ArrowUp", box(""), [], null), null);
});

test("A quoted selection leads the question and keeps what was typed", () => {
  assert.equal(
    withQuote("", "  Rent rises 3% a year.\n\nTerm is ten years. "),
    "> Rent rises 3% a year.\n>\n> Term is ten years.\n\n",
  );
  assert.equal(
    withQuote("What does this mean?", "Rent rises 3% a year."),
    "> Rent rises 3% a year.\n\nWhat does this mean?",
  );
});

test("prefillQuestionFromHash reads Territory Radar #question handoffs without invoice/email query context", () => {
  const signal = signalFromItem({
    id: "00000000-0000-4000-8000-00000000a001",
    story_key: "a".repeat(64),
    source_id: "escambia-drc",
    corridor: "pensacola",
    market_id: null,
    jurisdiction: "Escambia County",
    category: "medical",
    stage: "hearing_scheduled",
    previous_stage: "filed",
    stage_changed_at: "2026-12-05T15:00:00Z",
    signal_tier: 1,
    confidence: "official",
    relevance: 90,
    title: "Westside Outpatient Surgery Center site plan review",
    summary: "Synthetic development review agenda entry.",
    location_text: "Synthetic Parkway corridor",
    source_url: "https://example.test/agenda/101",
    source_name: "Escambia Development Review Committee",
    published_at: "2026-12-04T18:00:00Z",
    detected_at: "2026-12-06T02:00:00Z",
    my_state: null,
  });
  const href = askDocHref(signal);
  const url = new URL(href, "https://app.example.invalid");
  assert.equal(url.pathname, "/doc-chats");
  assert.equal(url.search, "");

  const prefilled = prefillQuestionFromHash(url.hash, {
    chatId: null,
    hasInvoiceOrEmail: false,
    hasInitialContext: false,
  });
  assert.ok(prefilled);
  assert.match(prefilled, /Westside Outpatient Surgery Center site plan review/);
  assert.match(prefilled, /Pensacola · Escambia/);

  assert.equal(
    prefillQuestionFromHash("#question=Follow+up+on+this+invoice", {
      chatId: null,
      hasInvoiceOrEmail: true,
      hasInitialContext: true,
    }),
    "Follow up on this invoice",
  );
  assert.equal(
    prefillQuestionFromHash("#question=", { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash("#question=%20%20", { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash("#home=catch-up", { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash(url.hash, { chatId: "chat-1", hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash(url.hash, { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: true }),
    null,
  );
});

const sampleTurn: DocTurn = {
  id: "00000000-0000-4000-8000-000000000010",
  position: 1,
  created_at: "2026-01-01T00:00:00Z",
  question: "Which example deals are open?",
  idempotency_key: "00000000-0000-4000-8000-000000000011",
  state: "working",
  context: null,
  draft_review: null,
  waiting_reason: null,
  answer: null,
  confirmation: null,
};

type ComposerMount = {
  host: HTMLElement;
  form: HTMLFormElement;
  box: HTMLTextAreaElement;
  handleRef: { current: ComposerHandle | null };
  questionBox: { current: HTMLTextAreaElement | null };
  drafts: { field: DraftField; id: string | null; text: string }[];
  hasQuestionEvents: boolean[];
  quickActionUpdates: string[];
  sent: boolean[];
  stopped: DocTurn[];
  submitted: number[];
  rerender: (overrides?: Partial<ComposerProps>) => Promise<void>;
};

async function mountComposer(
  t: TestContext,
  overrides: Partial<ComposerProps> = {},
  { wrapInDialog = false } = {},
): Promise<ComposerMount> {
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const handleRef = createRef<ComposerHandle>();
  const questionBox = createRef<HTMLTextAreaElement>();
  const drafts: { field: DraftField; id: string | null; text: string }[] = [];
  const privateDraft = createRef<((field: DraftField, id: string | null) => TextDraft) | null>();
  privateDraft.current = (field, id) => ({
    read: () => "",
    write(text: string) {
      drafts.push({ field, id, text });
    },
  });
  const hasQuestionEvents: boolean[] = [];
  const quickActionUpdates: string[] = [];
  const sent: boolean[] = [];
  const stopped: DocTurn[] = [];
  const submitted: number[] = [];

  const buildProps = (nextOverrides: Partial<ComposerProps>): ComposerProps => ({
    handleRef,
    questionBox,
    privateDraft,
    draftKey: "chat-1",
    launch: false,
    placeholder: "Ask Doc",
    disabled: false,
    readOnly: false,
    baseCanSend: true,
    allowBlankQuote: false,
    activeTurn: undefined,
    stopDisabled: false,
    questions: ["First example question", "Second example question"],
    quickActionsInput: {
      "aria-controls": undefined,
      "aria-activedescendant": undefined,
      onBlur() {},
      onSelect() {},
    },
    onQuickActionUpdate(target) {
      quickActionUpdates.push(target.value);
    },
    onQuickActionKeyDown: () => false,
    onStop(turn) {
      stopped.push(turn);
    },
    onSend(focusComposer) {
      sent.push(focusComposer);
    },
    onHasQuestionChange(hasQuestion) {
      hasQuestionEvents.push(hasQuestion);
    },
    leadingTools: createElement("span", { "data-slot": "leading" }, "Lead"),
    modelButton: createElement("span", { "data-slot": "model" }, "Model"),
    children: createElement("span", { "data-slot": "child" }, "Child"),
    ...nextOverrides,
  });

  let currentOverrides = overrides;
  const renderTree = (props: ComposerProps): ReactElement => {
    const formElement = createElement(
      "form",
      {
        onSubmit(event: { preventDefault(): void }) {
          event.preventDefault();
          submitted.push(1);
        },
      },
      createElement(DocComposerControls, props),
    );
    return wrapInDialog ? createElement("dialog", { open: true }, formElement) : formElement;
  };

  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  await act(async () => root.render(renderTree(buildProps(currentOverrides))));
  const form = host.querySelector("form");
  const textarea = host.querySelector("textarea");
  assert.ok(form instanceof window.HTMLFormElement);
  assert.ok(textarea instanceof window.HTMLTextAreaElement);

  const rerender = async (nextOverrides: Partial<ComposerProps> = {}) => {
    currentOverrides = { ...currentOverrides, ...nextOverrides };
    await act(async () => root.render(renderTree(buildProps(currentOverrides))));
  };

  return {
    host,
    form,
    box: textarea,
    handleRef,
    questionBox,
    drafts,
    hasQuestionEvents,
    quickActionUpdates,
    sent,
    stopped,
    submitted,
    rerender,
  };
}

async function typeInto(box: HTMLTextAreaElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  assert.ok(setter);
  await act(async () => {
    setter.call(box, text);
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

async function pressKey(box: HTMLTextAreaElement, key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    box.dispatchEvent(event);
  });
  return event;
}

test("DocComposerControls handle manages read, write, show, append, clear, draft keys, and onHasQuestionChange transitions", async (t) => {
  const ctx = await mountComposer(t);
  assert.equal(ctx.handleRef.current?.read(), "");
  assert.deepEqual(ctx.hasQuestionEvents, []);

  await act(async () => {
    ctx.handleRef.current?.write("Draft one", 5);
  });
  assert.equal(ctx.handleRef.current?.read(), "Draft one");
  assert.equal(ctx.box.value, "Draft one");
  assert.equal(document.activeElement, ctx.box);
  assert.equal(ctx.box.selectionStart, 5);
  assert.equal(ctx.box.selectionEnd, 5);
  assert.deepEqual(ctx.drafts, [{ field: "doc-question", id: "chat-1", text: "Draft one" }]);
  assert.deepEqual(ctx.hasQuestionEvents, [true]);

  await ctx.rerender({ draftKey: "chat-2" });
  await act(async () => {
    ctx.handleRef.current?.append("more", "\n");
  });
  assert.equal(ctx.handleRef.current?.read(), "Draft one\nmore");
  assert.equal(ctx.box.selectionStart, "Draft one\nmore".length);
  assert.deepEqual(ctx.drafts, [
    { field: "doc-question", id: "chat-1", text: "Draft one" },
    { field: "doc-question", id: "chat-2", text: "Draft one\nmore" },
  ]);
  assert.deepEqual(ctx.hasQuestionEvents, [true]);

  const outside = document.createElement("button");
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  await act(async () => {
    ctx.handleRef.current?.show("Shown only", false);
  });
  assert.equal(ctx.box.value, "Shown only");
  assert.equal(document.activeElement, outside);
  assert.equal(ctx.drafts.length, 2);

  await act(async () => {
    ctx.handleRef.current?.show("Caret start", 0);
  });
  assert.equal(document.activeElement, ctx.box);
  assert.equal(ctx.box.selectionStart, 0);
  assert.equal(ctx.box.selectionEnd, 0);
  assert.equal(ctx.drafts.length, 2);

  outside.focus();
  await act(async () => {
    ctx.handleRef.current?.clear();
  });
  assert.equal(ctx.handleRef.current?.read(), "");
  assert.equal(ctx.box.value, "");
  assert.equal(document.activeElement, outside);
  assert.equal(ctx.drafts.length, 2);
  assert.deepEqual(ctx.hasQuestionEvents, [true, false]);

  await act(async () => {
    ctx.handleRef.current?.clear();
  });
  assert.deepEqual(ctx.hasQuestionEvents, [true, false]);

  await act(async () => {
    ctx.handleRef.current?.append("Fresh", "\n");
  });
  assert.equal(ctx.handleRef.current?.read(), "Fresh");
  assert.deepEqual(ctx.hasQuestionEvents, [true, false, true]);
});

test("DocComposerControls recalls questions without overwriting privateDraft, and resetRecall/onChange clear recall", async (t) => {
  const ctx = await mountComposer(t);
  await typeInto(ctx.box, "Unsent draft");
  assert.deepEqual(ctx.drafts, [{ field: "doc-question", id: "chat-1", text: "Unsent draft" }]);
  assert.deepEqual(ctx.quickActionUpdates, ["Unsent draft"]);

  ctx.box.setSelectionRange(0, 0);
  const up1 = await pressKey(ctx.box, "ArrowUp");
  assert.equal(up1.defaultPrevented, true);
  assert.equal(ctx.box.value, "Second example question");
  assert.equal(ctx.drafts.length, 1);

  ctx.box.setSelectionRange(0, 0);
  const up2 = await pressKey(ctx.box, "ArrowUp");
  assert.equal(up2.defaultPrevented, true);
  assert.equal(ctx.box.value, "First example question");
  assert.equal(ctx.drafts.length, 1);

  const down1 = await pressKey(ctx.box, "ArrowDown");
  assert.equal(down1.defaultPrevented, true);
  assert.equal(ctx.box.value, "Second example question");
  assert.equal(ctx.drafts.length, 1);

  const down2 = await pressKey(ctx.box, "ArrowDown");
  assert.equal(down2.defaultPrevented, true);
  assert.equal(ctx.box.value, "Unsent draft");
  assert.equal(ctx.drafts.length, 1);

  ctx.box.setSelectionRange(0, 0);
  await pressKey(ctx.box, "ArrowUp");
  assert.equal(ctx.box.value, "Second example question");
  await act(async () => {
    ctx.handleRef.current?.resetRecall();
  });
  const downAfterReset = await pressKey(ctx.box, "ArrowDown");
  assert.equal(downAfterReset.defaultPrevented, false);
  assert.equal(ctx.box.value, "Second example question");

  await typeInto(ctx.box, "Edited text");
  assert.deepEqual(ctx.drafts, [
    { field: "doc-question", id: "chat-1", text: "Unsent draft" },
    { field: "doc-question", id: "chat-1", text: "Edited text" },
  ]);
});

test("DocComposerControls orders onQuickActionKeyDown before recall and handles Cmd+Enter vs Enter submit", async (t) => {
  const quickKeys: string[] = [];
  let interceptQuick = true;
  const ctx = await mountComposer(t, {
    onQuickActionKeyDown(event) {
      quickKeys.push(event.key);
      return interceptQuick;
    },
  });

  await pressKey(ctx.box, "ArrowUp");
  assert.deepEqual(quickKeys, ["ArrowUp"]);
  assert.equal(ctx.box.value, "");

  await pressKey(ctx.box, "Enter");
  assert.deepEqual(quickKeys, ["ArrowUp", "Enter"]);
  assert.deepEqual(ctx.submitted, []);

  const cmdEnter = await pressKey(ctx.box, "Enter", { metaKey: true });
  assert.equal(cmdEnter.defaultPrevented, true);
  assert.deepEqual(quickKeys, ["ArrowUp", "Enter"]);
  assert.deepEqual(ctx.sent, [true]);
  assert.deepEqual(ctx.submitted, []);

  const cmdEnterRepeat = await pressKey(ctx.box, "Enter", { metaKey: true, repeat: true });
  assert.equal(cmdEnterRepeat.defaultPrevented, true);
  assert.deepEqual(ctx.sent, [true]);

  const cmdShiftEnter = await pressKey(ctx.box, "Enter", { metaKey: true, shiftKey: true });
  assert.equal(cmdShiftEnter.defaultPrevented, false);
  assert.deepEqual(ctx.sent, [true]);

  interceptQuick = false;
  let requestSubmitCalls = 0;
  ctx.form.requestSubmit = () => {
    requestSubmitCalls += 1;
  };
  const plainEnter = await pressKey(ctx.box, "Enter");
  assert.equal(plainEnter.defaultPrevented, true);
  assert.equal(requestSubmitCalls, 1);

  const shiftEnter = await pressKey(ctx.box, "Enter", { shiftKey: true });
  assert.equal(shiftEnter.defaultPrevented, false);
  assert.equal(requestSubmitCalls, 1);
});

test("DocComposerControls enforces questionCountFrom, questionLimit code points, allowBlankQuote, and null-byte rejection", async (t) => {
  const ctx = await mountComposer(t);
  const sendButton = () => {
    const btn = ctx.host.querySelector('button[type="submit"]');
    assert.ok(btn instanceof window.HTMLButtonElement);
    return btn;
  };

  assert.equal(sendButton().disabled, true);
  assert.match(sendButton().className, /v2-btn--secondary/);
  assert.equal(ctx.host.querySelector("#docQuestionLength"), null);
  assert.equal(ctx.box.getAttribute("aria-describedby"), null);

  await ctx.rerender({ allowBlankQuote: true });
  assert.equal(sendButton().disabled, false);
  assert.match(sendButton().className, /v2-btn--secondary/);

  await typeInto(ctx.box, "   \0");
  assert.equal(sendButton().disabled, true);

  await typeInto(ctx.box, "Hello\0world");
  assert.equal(sendButton().disabled, true);

  await typeInto(ctx.box, "Check the lease.");
  assert.equal(sendButton().disabled, false);
  assert.match(sendButton().className, /v2-btn--primary/);

  await ctx.rerender({ baseCanSend: false });
  assert.equal(sendButton().disabled, true);
  assert.match(sendButton().className, /v2-btn--secondary/);
  await ctx.rerender({ baseCanSend: true });

  await typeInto(ctx.box, "a".repeat(3499));
  assert.equal(ctx.host.querySelector("#docQuestionLength"), null);
  assert.equal(ctx.box.getAttribute("aria-describedby"), null);

  await typeInto(ctx.box, "a".repeat(3500));
  const counterAtThreshold = ctx.host.querySelector("#docQuestionLength");
  assert.equal(counterAtThreshold?.textContent, "3,500 / 4,000");
  assert.equal(counterAtThreshold?.getAttribute("data-over"), null);
  assert.equal(ctx.box.getAttribute("aria-describedby"), "docQuestionLength");
  assert.equal(sendButton().disabled, false);

  await typeInto(ctx.box, "😀".repeat(4000));
  const counterAtLimit = ctx.host.querySelector("#docQuestionLength");
  assert.equal(counterAtLimit?.textContent, "4,000 / 4,000");
  assert.equal(counterAtLimit?.getAttribute("data-over"), null);
  assert.equal(sendButton().disabled, false);

  await typeInto(ctx.box, "a".repeat(4001));
  const counterOverLimit = ctx.host.querySelector("#docQuestionLength");
  assert.equal(counterOverLimit?.textContent, "4,001 / 4,000");
  assert.equal(counterOverLimit?.getAttribute("data-over"), "true");
  assert.equal(sendButton().disabled, true);
});

test("DocComposerControls toggles Stop vs Send button based on activeTurn and empty question", async (t) => {
  const ctx = await mountComposer(t, { activeTurn: sampleTurn, stopDisabled: false });
  assert.equal(ctx.host.querySelector('button[type="submit"]'), null);
  const stopButton = ctx.host.querySelector('button[aria-label="Stop"]');
  assert.ok(stopButton instanceof window.HTMLButtonElement);
  assert.equal(stopButton.disabled, false);
  await act(async () => {
    stopButton.click();
  });
  assert.deepEqual(ctx.stopped, [sampleTurn]);

  await ctx.rerender({ stopDisabled: true });
  assert.equal(stopButton.disabled, true);

  await typeInto(ctx.box, "Follow up");
  assert.equal(ctx.host.querySelector('button[aria-label="Stop"]'), null);
  assert.ok(ctx.host.querySelector('button[type="submit"]'));

  await act(async () => {
    ctx.handleRef.current?.clear();
  });
  assert.ok(ctx.host.querySelector('button[aria-label="Stop"]'));

  assert.equal(ctx.host.querySelector('[data-slot="leading"]')?.textContent, "Lead");
  assert.equal(ctx.host.querySelector('[data-slot="model"]')?.textContent, "Model");
  assert.equal(ctx.host.querySelector('[data-slot="child"]')?.textContent, "Child");
});

test("DocComposerControls auto-resizes textarea and applies launch focus guard outside vs inside a dialog", async (t) => {
  const outsideButton = document.createElement("button");
  document.body.append(outsideButton);
  t.after(() => outsideButton.remove());

  const ctx = await mountComposer(t, { launch: true });
  Object.defineProperty(ctx.box, "scrollHeight", { configurable: true, get: () => 84 });

  outsideButton.focus();
  await act(async () => {
    ctx.handleRef.current?.show("Prefilled while focus elsewhere", true);
  });
  assert.equal(ctx.box.style.height, "84px");
  assert.equal(document.activeElement, outsideButton);

  outsideButton.blur();
  assert.equal(document.activeElement, document.body);
  await act(async () => {
    ctx.handleRef.current?.show("Prefilled from body focus", 4);
  });
  assert.equal(document.activeElement, ctx.box);
  assert.equal(ctx.box.selectionStart, 4);

  await act(async () => {
    ctx.handleRef.current?.clear();
  });
  assert.equal(ctx.box.style.height, "auto");

  const dialogCtx = await mountComposer(t, { launch: true }, { wrapInDialog: true });
  const dialogButton = document.createElement("button");
  dialogCtx.form.prepend(dialogButton);
  dialogButton.focus();
  await act(async () => {
    dialogCtx.handleRef.current?.show("Inside dialog prefill", true);
  });
  assert.equal(document.activeElement, dialogCtx.box);
  assert.equal(dialogCtx.box.selectionStart, "Inside dialog prefill".length);
});
