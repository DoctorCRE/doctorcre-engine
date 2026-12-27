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
  type RefObject,
} from "react";
import type { z } from "zod";
import type { DocTemplateReview, DocTurn, DocWorkflow, DocWorkflowList } from "../../shared/doc.ts";
import type { DraftField } from "../src/ui/doc-chat-requests.ts";
import type { DocChoice, DocLink, DocPicker } from "../src/ui/doc-link.ts";
import type { TextDraft } from "../src/ui/home/draft-edits.ts";

type DocumentSkill =
  | { kind: "deal"; id: string; skill: "client_website" | "compare_lois" | "requirement_email" | "presentation" }
  | { kind: "lead"; id: string; skill: "lead_outreach" };

type EmailQuoteAsk = { kind: "email"; id: string; quote: string; deal_id?: string };

type FiledDocument = { document_id: string; name: string; extraction_id: string | null };

type LinkedRecord = { kind: "deal" | "lead" | "client" | "vendor"; id: string };

type PickerRecord = {
  ref: { kind: "deal" | "lead" | "client"; id: string };
  label: string;
  city?: string | null | undefined;
  phase?: string | null | undefined;
  owner?: string | null | undefined;
};

type RecordPicks = [] | [PickerRecord] | [PickerRecord, PickerRecord];

type Turn = DocTurn & {
  playbook_choices?: Array<{ item_id: string; version: number; title: string }> | undefined;
};

type DisplayedFiledText = {
  document_id: string;
  extraction_id: string | null;
  pages: Array<{ number: number; text: string }>;
};

type DocComposerHandle = {
  read(): string;
  write(text: string, caret?: number): void;
  show(text: string, caret?: boolean | number): void;
  append(text: string, separator?: string): void;
  clear(): void;
  resetRecall(): void;
};

type DocumentUpload = { file: File; key: string };

type FilingState =
  | { kind: "idle" | "filing" }
  | { kind: "notice"; message: string }
  | { kind: "retry"; attempt: DocumentUpload };

type QuestionFile = { id: string; file: File };

type QuickChoice =
  | { key: string; title: string; label: string; launch: DocWorkflow["launches"][number] }
  | { key: string; label: string; review: DocWorkflow; handoffs: DocWorkflowList["workflows"][number]["handoffs"] };

type EmailRevisionSelection = {
  context: {
    kind: "deal" | "lead" | "vendor";
    id: string;
    skill: "requirement_email" | "lead_outreach" | "vendor_outreach";
    email_revision: { draft_id: string; version: number; fields: Array<"subject" | "body" | "recipients"> };
  };
  stale: boolean;
};

type DocChatDockProps = {
  ready: boolean;
  id: string | null;
  composerId: string | null;
  busy: boolean;
  hasPendingAsk: boolean;
  composerReadOnly: boolean;
  newEmptyChat: boolean;
  panel: boolean;
  launch: { send?: boolean | undefined } | undefined;
  offeredQuestion: { text: string; label: string } | null;
  onClearOfferedQuestion: () => void;
  writeQuestion: (text: string, caret?: number) => void;
  draggingFile: boolean;
  onDraggingFileChange: (dragging: boolean) => void;
  canAttach: boolean;
  chooseAttachments: (files: File[]) => void;
  sendQuestion: (focusComposer?: boolean) => void;
  emailQuote:
    | { context: EmailQuoteAsk; sender: string | null; subject: string | null; href: string | null }
    | undefined;
  emailQuoteMessage: string | undefined;
  onRemoveEmailQuote: () => void;
  initialTourAsk: { id: string } | undefined;
  liveMode: boolean;
  linked: LinkedRecord | undefined;
  linkedLabel: string | undefined;
  choice: QuickChoice | undefined;
  onQuickActionChange: (choice: QuickChoice | undefined) => void;
  hasWorkflowContext: boolean;
  templateDealId: string | undefined;
  loadTemplateReview: (id: string, signal: AbortSignal) => Promise<DocTemplateReview | null>;
  pickedRecords: RecordPicks;
  onPickedRecordsChange: (records: RecordPicks) => void;
  onClearRejectedComparison: () => void;
  questionFiles: readonly QuestionFile[];
  onQuestionFilesChange: (updater: (files: QuestionFile[]) => QuestionFile[]) => void;
  questionFileMessage: string | undefined;
  onClearQuestionFileMessage: () => void;
  documents: readonly FiledDocument[];
  onDocumentsChange: (updater: (files: FiledDocument[]) => FiledDocument[]) => void;
  filingRecord: DocumentSkill | undefined;
  filing: FilingState;
  onFilingChange: (next: FilingState) => void;
  onFileDocument: (attempt: DocumentUpload) => void;
  openDocument: FiledDocument | undefined;
  onOpenDocumentChange: (file: FiledDocument | undefined) => void;
  readFiledText: (
    record: { kind: "deal" | "lead"; id: string },
    documentId: string,
    signal: AbortSignal,
    extractionId?: string,
  ) => Promise<DisplayedFiledText>;
  emailRevision: EmailRevisionSelection | undefined;
  onEmailRevisionChange: (next: EmailRevisionSelection | undefined) => void;
  hasPlaybookTask: boolean;
  latest: Turn | undefined;
  playbookPicker: RefObject<HTMLSelectElement | null>;
  quickActions: {
    menu: false | ReactElement;
    selectionOffered: boolean;
    input: {
      "aria-controls": string | undefined;
      "aria-activedescendant": string | undefined;
      onBlur: () => void;
      onSelect: () => void;
    };
    update: (box: HTMLTextAreaElement) => void;
    keyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean;
  };
  quickActionsReady: boolean;
  composer: RefObject<DocComposerHandle | null>;
  questionBox: RefObject<HTMLTextAreaElement | null>;
  documentInput: RefObject<HTMLInputElement | null>;
  modelPickerButton: RefObject<HTMLButtonElement | null>;
  privateDraft: RefObject<((field: DraftField, id: string | null) => TextDraft) | null>;
  baseCanSend: boolean;
  allowBlankQuote: boolean;
  activeTurn: Turn | undefined;
  questions: readonly string[];
  onStopTurn: (turn: Turn) => void;
  onHasQuestionChange: (hasQuestion: boolean) => void;
  canPick: boolean;
  pickerOpen: boolean;
  onPickerOpenChange: (open: boolean) => void;
  macStatus: DocLink | null | undefined;
  needsModel: boolean;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  onModelChoiceSaved: (choice: DocPicker["choice"]) => void;
  edit: Turn | null;
  onEditChange: (turn: Turn | null) => void;
  opinionSource: Turn | null;
  onOpinionSourceChange: (turn: Turn | null) => void;
  opinionModels: (turn: Turn) => {
    originalProvider: DocChoice["provider"] | undefined;
    providers: DocPicker["providers"];
  };
  requestOpinion: (sourceId: string, choice: DocChoice) => Promise<string | undefined>;
  docFetch: <T>(
    path: string,
    schema: z.ZodType<T>,
    options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
  ) => Promise<T>;
};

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

const dom = new JSDOM("<main></main>", { url: "https://app.example.invalid/doc-chats" });
const { window } = dom;
const { document } = window;
Object.assign(globalThis, {
  window,
  document,
  location: window.location,
  Node: window.Node,
  HTMLElement: window.HTMLElement,
  HTMLDialogElement: window.HTMLDialogElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

if (!window.HTMLDialogElement.prototype.showModal) {
  window.HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
}
if (!window.HTMLDialogElement.prototype.close) {
  window.HTMLDialogElement.prototype.close = function close() {
    this.open = false;
    this.dispatchEvent(new window.Event("close"));
  };
}

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const revokedUrls: string[] = [];
URL.createObjectURL = (blob: Blob | MediaSource) => `blob:synthetic/${blob instanceof File ? blob.name : "object"}`;
URL.revokeObjectURL = (url: string) => {
  revokedUrls.push(url);
};

const { createRoot } = await import("react-dom/client");
const { DocChatDock }: { DocChatDock: ComponentType<DocChatDockProps> } = await import(
  new URL("doc-chat-dock.tsx", uiSource).href
);

test.after(() => {
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  window.close();
  hook.deregister();
});

const DEAL_ID = "00000000-0000-4000-8000-00000000d001";
const DEAL_ID_2 = "00000000-0000-4000-8000-00000000d002";
const EMAIL_ID = "00000000-0000-4000-8000-00000000e001";
const DOC_ID = "00000000-0000-4000-8000-00000000f001";
const DRAFT_ID = "00000000-0000-4000-8000-00000000a001";
const TURN_ID = "00000000-0000-4000-8000-00000000b001";
const CHAT_ID = "00000000-0000-4000-8000-00000000c001";
const ITEM_ID = "00000000-0000-4000-8000-000000000101";

const sampleTurn: Turn = {
  id: TURN_ID,
  position: 1,
  created_at: "2026-01-01T00:00:00Z",
  question: "Summarize the synthetic lease.",
  idempotency_key: "00000000-0000-4000-8000-00000000b002",
  state: "answered",
  context: null,
  draft_review: null,
  waiting_reason: null,
  answer: { kind: "answer", text: "Summary.", sources: [], proposal: null, visuals: [] },
  confirmation: null,
  playbook_choices: [{ item_id: ITEM_ID, version: 2, title: "Lease Review Playbook" }],
};

const samplePicker: DocPicker = {
  providers: [
    {
      provider: "claude",
      readiness: "ready",
      models: [{ id: "claude-sonnet", label: "Claude Sonnet", efforts: ["medium", "high"] }],
    },
    {
      provider: "codex",
      readiness: "ready",
      models: [{ id: "codex-5", label: "Codex 5", efforts: ["medium", "high"] }],
    },
  ],
  choice: {
    first: { provider: "claude", model: "claude-sonnet", effort: "high" },
    second: null,
  },
};

const sampleMacStatus: DocLink = {
  status: "ready",
  backend: "claude",
  picker: samplePicker,
};

const dealPickOne: PickerRecord = {
  ref: { kind: "deal", id: DEAL_ID },
  label: "Harbor Clinic Deal",
  city: "Example City",
  phase: "LOI",
  owner: "Joe",
};

const dealPickTwo: PickerRecord = {
  ref: { kind: "deal", id: DEAL_ID_2 },
  label: "Oak Plaza Deal",
  city: "Sample Town",
  phase: "Tour",
  owner: "Dell",
};

type MountResult = {
  host: HTMLElement;
  composer: { current: DocComposerHandle | null };
  questionBox: { current: HTMLTextAreaElement | null };
  documentInput: { current: HTMLInputElement | null };
  modelPickerButton: { current: HTMLButtonElement | null };
  playbookPicker: { current: HTMLSelectElement | null };
  calls: {
    written: Array<{ text: string; caret?: number | undefined }>;
    clearedOffered: number;
    dragging: boolean[];
    attachments: File[][];
    sent: Array<boolean | undefined>;
    removedEmailQuote: number;
    quickActionChanges: Array<QuickChoice | undefined>;
    pickedRecordsChanges: RecordPicks[];
    clearedRejectedComparison: number;
    questionFileMessageCleared: number;
    openDocumentChanges: Array<FiledDocument | undefined>;
    filingChanges: FilingState[];
    filedAttempts: DocumentUpload[];
    emailRevisionChanges: Array<EmailRevisionSelection | undefined>;
    pickerOpenChanges: boolean[];
    modelPickerOpenChanges: boolean[];
    modelChoiceSaved: DocPicker["choice"][];
    editChanges: Array<Turn | null>;
    opinionSourceChanges: Array<Turn | null>;
    docFetches: Array<{ path: string; body?: object | undefined }>;
  };
  rerender: (overrides?: Partial<DocChatDockProps>) => Promise<void>;
};

async function mountDock(t: TestContext, overrides: Partial<DocChatDockProps> = {}): Promise<MountResult> {
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const composer = createRef<DocComposerHandle>();
  const questionBox = createRef<HTMLTextAreaElement>();
  const documentInput = createRef<HTMLInputElement>();
  const modelPickerButton = createRef<HTMLButtonElement>();
  const playbookPicker = createRef<HTMLSelectElement>();
  const privateDraft = createRef<((field: DraftField, id: string | null) => TextDraft) | null>();
  privateDraft.current = () => ({ read: () => "", write() {} });

  const calls: MountResult["calls"] = {
    written: [],
    clearedOffered: 0,
    dragging: [],
    attachments: [],
    sent: [],
    removedEmailQuote: 0,
    quickActionChanges: [],
    pickedRecordsChanges: [],
    clearedRejectedComparison: 0,
    questionFileMessageCleared: 0,
    openDocumentChanges: [],
    filingChanges: [],
    filedAttempts: [],
    emailRevisionChanges: [],
    pickerOpenChanges: [],
    modelPickerOpenChanges: [],
    modelChoiceSaved: [],
    editChanges: [],
    opinionSourceChanges: [],
    docFetches: [],
  };

  let currentOverrides = overrides;
  const buildProps = (next: Partial<DocChatDockProps>): DocChatDockProps => ({
    ready: true,
    id: null,
    composerId: "new",
    busy: false,
    hasPendingAsk: false,
    composerReadOnly: false,
    newEmptyChat: true,
    panel: false,
    launch: undefined,
    offeredQuestion: null,
    onClearOfferedQuestion() {
      calls.clearedOffered += 1;
    },
    writeQuestion(text, caret) {
      calls.written.push({ text, caret });
      composer.current?.write(text, caret);
    },
    draggingFile: false,
    onDraggingFileChange(dragging) {
      calls.dragging.push(dragging);
    },
    canAttach: true,
    chooseAttachments(files) {
      calls.attachments.push(files);
    },
    sendQuestion(focusComposer) {
      calls.sent.push(focusComposer);
    },
    emailQuote: undefined,
    emailQuoteMessage: undefined,
    onRemoveEmailQuote() {
      calls.removedEmailQuote += 1;
    },
    initialTourAsk: undefined,
    liveMode: false,
    linked: undefined,
    linkedLabel: undefined,
    choice: undefined,
    onQuickActionChange(choice) {
      calls.quickActionChanges.push(choice);
    },
    hasWorkflowContext: false,
    templateDealId: undefined,
    loadTemplateReview: async () => null,
    pickedRecords: [],
    onPickedRecordsChange(records) {
      calls.pickedRecordsChanges.push(records);
    },
    onClearRejectedComparison() {
      calls.clearedRejectedComparison += 1;
    },
    questionFiles: [],
    onQuestionFilesChange() {},
    questionFileMessage: undefined,
    onClearQuestionFileMessage() {
      calls.questionFileMessageCleared += 1;
    },
    documents: [],
    onDocumentsChange() {},
    filingRecord: undefined,
    filing: { kind: "idle" },
    onFilingChange(nextFiling) {
      calls.filingChanges.push(nextFiling);
    },
    onFileDocument(attempt) {
      calls.filedAttempts.push(attempt);
    },
    openDocument: undefined,
    onOpenDocumentChange(file) {
      calls.openDocumentChanges.push(file);
    },
    readFiledText: async () => ({ document_id: DOC_ID, extraction_id: null, pages: [] }),
    emailRevision: undefined,
    onEmailRevisionChange(nextRevision) {
      calls.emailRevisionChanges.push(nextRevision);
    },
    hasPlaybookTask: false,
    latest: undefined,
    playbookPicker,
    quickActions: {
      menu: false,
      selectionOffered: true,
      input: {
        "aria-controls": undefined,
        "aria-activedescendant": undefined,
        onBlur() {},
        onSelect() {},
      },
      update() {},
      keyDown: () => false,
    },
    quickActionsReady: true,
    composer,
    questionBox,
    documentInput,
    modelPickerButton,
    privateDraft,
    baseCanSend: true,
    allowBlankQuote: false,
    activeTurn: undefined,
    questions: [],
    onStopTurn() {},
    onHasQuestionChange() {},
    canPick: true,
    pickerOpen: false,
    onPickerOpenChange(open) {
      calls.pickerOpenChanges.push(open);
    },
    macStatus: sampleMacStatus,
    needsModel: false,
    modelPickerOpen: false,
    onModelPickerOpenChange(open) {
      calls.modelPickerOpenChanges.push(open);
    },
    onModelChoiceSaved(choice) {
      calls.modelChoiceSaved.push(choice);
    },
    edit: null,
    onEditChange(turn) {
      calls.editChanges.push(turn);
    },
    opinionSource: null,
    onOpinionSourceChange(turn) {
      calls.opinionSourceChanges.push(turn);
    },
    opinionModels: () => ({ originalProvider: "claude", providers: samplePicker.providers }),
    requestOpinion: async () => undefined,
    docFetch: async (path, schema, options) => {
      calls.docFetches.push({ path, body: options?.body });
      if (path === "/link/choice") {
        return schema.parse({ choice: samplePicker.choice });
      }
      if (path.startsWith("/records")) {
        return schema.parse({ records: [dealPickTwo] });
      }
      throw new Error(`Unexpected docFetch path: ${path}`);
    },
    ...next,
  });

  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  await act(async () => root.render(createElement(DocChatDock, buildProps(currentOverrides))));

  return {
    host,
    composer,
    questionBox,
    documentInput,
    modelPickerButton,
    playbookPicker,
    calls,
    rerender: async (next = {}) => {
      currentOverrides = { ...currentOverrides, ...next };
      await act(async () => root.render(createElement(DocChatDock, buildProps(currentOverrides))));
    },
  };
}

function dispatchDragEvent(
  target: HTMLElement,
  type: "dragover" | "dragleave" | "drop",
  options: { types?: string[]; files?: File[]; relatedTarget?: EventTarget | null } = {},
) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: options.types ?? [],
      files: options.files ?? [],
    },
  });
  if ("relatedTarget" in options) {
    Object.defineProperty(event, "relatedTarget", { value: options.relatedTarget });
  }
  target.dispatchEvent(event);
  return event;
}

test("DocChatDock renders empty prompt only outside panel and accepts offered questions", async (t) => {
  const ctx = await mountDock(t, {
    newEmptyChat: true,
    panel: false,
    offeredQuestion: { label: "Replace draft with suggested question", text: "Review the synthetic LOI." },
  });

  assert.equal(ctx.host.querySelector(".doc-chat__empty")?.textContent, "What do you need?");
  assert.equal(ctx.questionBox.current?.placeholder, "Ask Doc");
  const offerButton = Array.from(ctx.host.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Replace draft with suggested question",
  );
  assert.ok(offerButton);

  await act(async () => {
    offerButton.click();
  });
  assert.deepEqual(ctx.calls.written, [{ text: "Review the synthetic LOI.", caret: undefined }]);
  assert.equal(ctx.calls.clearedOffered, 1);

  await ctx.rerender({ newEmptyChat: true, panel: true });
  assert.equal(ctx.host.querySelector(".doc-chat__empty"), null);
  assert.equal(ctx.questionBox.current?.placeholder, "Ask Doc");

  await ctx.rerender({ newEmptyChat: false, panel: false, launch: { send: false } });
  const launchOfferButton = Array.from(ctx.host.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Replace draft with suggested question",
  );
  assert.ok(launchOfferButton);

  await ctx.rerender({ newEmptyChat: false, panel: false, launch: { send: true } });
  const hiddenOfferButton = Array.from(ctx.host.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Replace draft with suggested question",
  );
  assert.equal(hiddenOfferButton, undefined);
});

test("DocChatDock gates dragOver/dragLeave/drop on Files type and canAttach, and submits with panel flag", async (t) => {
  const ctx = await mountDock(t, { canAttach: true, panel: false });
  const form = ctx.host.querySelector("form.doc-chat__composer");
  assert.ok(form instanceof window.HTMLFormElement);

  const nonFileDrag = dispatchDragEvent(form, "dragover", { types: ["text/plain"] });
  assert.equal(nonFileDrag.defaultPrevented, false);
  assert.deepEqual(ctx.calls.dragging, []);

  const fileDrag = dispatchDragEvent(form, "dragover", { types: ["Files"] });
  assert.equal(fileDrag.defaultPrevented, true);
  assert.deepEqual(ctx.calls.dragging, [true]);

  const insideChild = ctx.questionBox.current;
  assert.ok(insideChild);
  dispatchDragEvent(form, "dragleave", { relatedTarget: insideChild });
  assert.deepEqual(ctx.calls.dragging, [true]);

  const outsideNode = document.createElement("div");
  document.body.append(outsideNode);
  t.after(() => outsideNode.remove());
  dispatchDragEvent(form, "dragleave", { relatedTarget: outsideNode });
  assert.deepEqual(ctx.calls.dragging, [true, false]);

  const pdf = new window.File(["%PDF-1.4"], "lease.pdf", { type: "application/pdf" });
  const nonFileDrop = dispatchDragEvent(form, "drop", { types: ["text/plain"], files: [pdf] });
  assert.equal(nonFileDrop.defaultPrevented, false);
  assert.equal(ctx.calls.attachments.length, 0);

  const fileDrop = dispatchDragEvent(form, "drop", { types: ["Files"], files: [pdf] });
  assert.equal(fileDrop.defaultPrevented, true);
  assert.deepEqual(ctx.calls.dragging, [true, false, false]);
  assert.equal(ctx.calls.attachments.length, 1);
  assert.equal(ctx.calls.attachments[0]?.[0]?.name, "lease.pdf");

  await ctx.rerender({ canAttach: false, draggingFile: true });
  assert.equal(form.getAttribute("data-dragging-file"), "true");
  const blockedDrag = dispatchDragEvent(form, "dragover", { types: ["Files"] });
  assert.equal(blockedDrag.defaultPrevented, true);
  assert.deepEqual(ctx.calls.dragging, [true, false, false]);

  const submitEvent = new window.Event("submit", { bubbles: true, cancelable: true });
  await act(async () => {
    form.dispatchEvent(submitEvent);
  });
  assert.equal(submitEvent.defaultPrevented, true);
  assert.deepEqual(ctx.calls.sent, [false]);

  await ctx.rerender({ panel: true });
  await act(async () => {
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });
  assert.deepEqual(ctx.calls.sent, [false, true]);
});

test("DocChatDock renders quoted email with safe href vs plain span fallback, restores focus on remove, and links tour asks", async (t) => {
  const ctx = await mountDock(t, {
    ready: true,
    id: null,
    emailQuote: {
      context: { kind: "email", id: EMAIL_ID, quote: "Lease term is 60 months." },
      sender: "Alex Example",
      subject: "Synthetic LOI terms",
      href: "/deals?deal=123",
    },
    emailQuoteMessage: "Quote check notice.",
    initialTourAsk: { id: DEAL_ID },
    liveMode: true,
  });

  const quoteSection = ctx.host.querySelector('section[aria-label="Quoted email"]');
  assert.ok(quoteSection);
  const safeLink = quoteSection.querySelector("a.doc-chat__record-chip");
  assert.ok(safeLink instanceof window.HTMLAnchorElement);
  assert.equal(safeLink.getAttribute("href"), "/deals?deal=123");
  assert.equal(safeLink.textContent, "Synthetic LOI terms");
  assert.equal(quoteSection.querySelector("blockquote")?.textContent, "Lease term is 60 months.");
  assert.equal(ctx.host.querySelector('p[role="alert"]')?.textContent, "Quote check notice.");

  const tourLink = Array.from(ctx.host.querySelectorAll("a")).find((link) => link.textContent === "Open this deal");
  assert.equal(tourLink?.getAttribute("href"), `/deals?deal=${DEAL_ID}&mode=live`);

  const removeButton = quoteSection.querySelector('button[aria-label="Remove quoted email"]');
  assert.ok(removeButton instanceof window.HTMLButtonElement);
  removeButton.focus();
  await act(async () => {
    removeButton.click();
  });
  assert.equal(ctx.calls.removedEmailQuote, 1);
  assert.equal(document.activeElement, ctx.questionBox.current);

  await ctx.rerender({
    emailQuote: {
      context: { kind: "email", id: EMAIL_ID, quote: "External quote" },
      sender: "Jordan Synthetic",
      subject: null,
      href: "https://evil.example/phish",
    },
    liveMode: false,
  });

  const fallbackSection = ctx.host.querySelector('section[aria-label="Quoted email"]');
  assert.ok(fallbackSection);
  assert.equal(fallbackSection.querySelector("a.doc-chat__record-chip"), null);
  const plainSpan = fallbackSection.querySelector("span.doc-chat__record-chip");
  assert.equal(plainSpan?.textContent, "From Jordan Synthetic");
  const nonLiveTourLink = Array.from(ctx.host.querySelectorAll("a")).find(
    (link) => link.textContent === "Open this deal",
  );
  assert.equal(nonLiveTourLink?.getAttribute("href"), `/deals?deal=${DEAL_ID}`);

  await ctx.rerender({ id: CHAT_ID });
  assert.equal(ctx.host.querySelector('section[aria-label="Quoted email"]'), null);
});

test("DocChatDock renders quick action chip with @ note and removes picked records while clearing rejectedComparison only when empty", async (t) => {
  const quickChoice: QuickChoice = {
    key: "k1:deal_follow_up",
    title: "Deal follow-up",
    label: "Deal follow-up",
    launch: { kind: "deal", workflow: "deal_follow_up" },
  };
  const ctx = await mountDock(t, {
    choice: quickChoice,
    hasWorkflowContext: false,
    pickedRecords: [dealPickOne, dealPickTwo],
  });

  assert.equal(ctx.host.querySelector(".doc-chat__note")?.textContent, "Choose a deal with @.");

  const removeQuick = ctx.host.querySelector('button[aria-label="Remove Deal follow-up"]');
  assert.ok(removeQuick instanceof window.HTMLButtonElement);
  removeQuick.focus();
  await act(async () => {
    removeQuick.click();
  });
  assert.deepEqual(ctx.calls.quickActionChanges, [undefined]);
  assert.equal(document.activeElement, ctx.questionBox.current);

  await ctx.rerender({ hasWorkflowContext: true });
  assert.equal(ctx.host.querySelector(".doc-chat__note"), null);

  const removeFirstPick = ctx.host.querySelector('button[aria-label="Remove Harbor Clinic Deal"]');
  assert.ok(removeFirstPick instanceof window.HTMLButtonElement);
  removeFirstPick.focus();
  await act(async () => {
    removeFirstPick.click();
  });
  assert.equal(ctx.calls.pickedRecordsChanges.length, 1);
  assert.deepEqual(ctx.calls.pickedRecordsChanges[0], [dealPickTwo]);
  assert.equal(ctx.calls.clearedRejectedComparison, 0);
  assert.equal(document.activeElement, ctx.questionBox.current);

  await ctx.rerender({ pickedRecords: [dealPickTwo] });
  const removeLastPick = ctx.host.querySelector('button[aria-label="Remove Oak Plaza Deal"]');
  assert.ok(removeLastPick instanceof window.HTMLButtonElement);
  await act(async () => {
    removeLastPick.click();
  });
  assert.equal(ctx.calls.pickedRecordsChanges.length, 2);
  assert.deepEqual(ctx.calls.pickedRecordsChanges[1], []);
  assert.equal(ctx.calls.clearedRejectedComparison, 1);
  assert.equal(document.activeElement, ctx.questionBox.current);
});

test("DocChatDock handles question file chip removal and filed document chip open/remove with filing notice reset", async (t) => {
  const imageFile = new window.File(["img"], "site-photo.png", { type: "image/png" });
  const pdfFile = new window.File(["pdf"], "summary.pdf", { type: "application/pdf" });
  let questionFilesState: QuestionFile[] = [
    { id: "qf-1", file: imageFile },
    { id: "qf-2", file: pdfFile },
  ];
  const filedDoc: FiledDocument = { document_id: DOC_ID, name: "LOI-draft.pdf", extraction_id: null };
  let documentsState: FiledDocument[] = [filedDoc];

  const ctx = await mountDock(t, {
    questionFiles: questionFilesState,
    onQuestionFilesChange(updater) {
      questionFilesState = updater(questionFilesState);
    },
    questionFileMessage: "File limit notice.",
    documents: documentsState,
    onDocumentsChange(updater) {
      documentsState = updater(documentsState);
    },
    filing: { kind: "notice", message: "Filed in Documents." },
  });

  assert.ok(ctx.host.querySelector('button[aria-label="Preview site-photo.png"]'));
  assert.equal(ctx.host.querySelector('button[aria-label="Preview summary.pdf"]'), null);
  assert.equal(ctx.host.querySelector('p[role="alert"]')?.textContent, "File limit notice.");

  const removeQuestionFile = ctx.host.querySelector('button[aria-label="Remove site-photo.png"]');
  assert.ok(removeQuestionFile instanceof window.HTMLButtonElement);
  await act(async () => {
    removeQuestionFile.click();
  });
  assert.deepEqual(
    questionFilesState.map((item) => item.id),
    ["qf-2"],
  );
  assert.equal(ctx.calls.questionFileMessageCleared, 1);

  const openDocButton = ctx.host.querySelector('button[aria-label="Open text for LOI-draft.pdf"]');
  assert.ok(openDocButton instanceof window.HTMLButtonElement);
  await act(async () => {
    openDocButton.click();
  });
  assert.deepEqual(ctx.calls.openDocumentChanges, [filedDoc]);

  const removeDocButton = ctx.host.querySelector('button[aria-label="Remove LOI-draft.pdf"]');
  assert.ok(removeDocButton instanceof window.HTMLButtonElement);
  removeDocButton.focus();
  await act(async () => {
    removeDocButton.click();
  });
  assert.deepEqual(documentsState, []);
  assert.deepEqual(ctx.calls.filingChanges, [{ kind: "idle" }]);
  assert.equal(document.activeElement, ctx.questionBox.current);

  documentsState = [filedDoc];
  const retryAttempt: DocumentUpload = { file: pdfFile, key: "retry-key" };
  await ctx.rerender({
    documents: documentsState,
    filing: { kind: "retry", attempt: retryAttempt },
  });
  const removeDocRetry = ctx.host.querySelector('button[aria-label="Remove LOI-draft.pdf"]');
  assert.ok(removeDocRetry instanceof window.HTMLButtonElement);
  await act(async () => {
    removeDocRetry.click();
  });
  assert.equal(ctx.calls.filingChanges.length, 1);
});

test("DocChatDock email revision fieldset renders stale alert, toggles checkboxes, and cancels", async (t) => {
  const revision: EmailRevisionSelection = {
    context: {
      kind: "deal",
      id: DEAL_ID,
      skill: "requirement_email",
      email_revision: { draft_id: DRAFT_ID, version: 1, fields: ["subject"] },
    },
    stale: false,
  };
  const ctx = await mountDock(t, { emailRevision: revision });

  const fieldset = ctx.host.querySelector("fieldset.doc-chat__email-revision");
  assert.ok(fieldset instanceof window.HTMLFieldSetElement);
  assert.equal(fieldset.disabled, false);

  const checkboxes = Array.from(fieldset.querySelectorAll('input[type="checkbox"]')).filter(
    (el): el is HTMLInputElement => el instanceof window.HTMLInputElement,
  );
  assert.ok(checkboxes.length >= 2);
  const subjectBox = checkboxes.find((cb) => cb.parentElement?.textContent?.includes("Subject"));
  const bodyBox = checkboxes.find((cb) => cb.parentElement?.textContent?.includes("Body"));
  assert.ok(subjectBox && bodyBox);
  assert.equal(subjectBox.checked, true);
  assert.equal(bodyBox.checked, false);

  await act(async () => {
    bodyBox.click();
  });
  assert.deepEqual(ctx.calls.emailRevisionChanges.at(-1)?.context.email_revision.fields, ["subject", "body"]);
  assert.equal(ctx.calls.emailRevisionChanges.at(-1)?.stale, false);

  await act(async () => {
    subjectBox.click();
  });
  assert.deepEqual(ctx.calls.emailRevisionChanges.at(-1)?.context.email_revision.fields, []);

  const cancelButton = Array.from(fieldset.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Cancel revision",
  );
  assert.ok(cancelButton);
  await act(async () => {
    cancelButton.click();
  });
  assert.equal(ctx.calls.emailRevisionChanges.at(-1), undefined);

  await ctx.rerender({ emailRevision: { ...revision, stale: true }, busy: true });
  const staleFieldset = ctx.host.querySelector("fieldset.doc-chat__email-revision");
  assert.ok(staleFieldset instanceof window.HTMLFieldSetElement);
  assert.equal(staleFieldset.disabled, true);
  assert.equal(staleFieldset.querySelectorAll('input[type="checkbox"]').length, 0);
  assert.equal(
    staleFieldset.querySelector('p[role="alert"]')?.textContent,
    "The email draft changed. Choose Ask Doc to revise on the latest card.",
  );
});

test("DocChatDock playbook picker auto-populates composer only when empty", async (t) => {
  const ctx = await mountDock(t, {
    hasPlaybookTask: true,
    latest: sampleTurn,
  });

  const select = ctx.playbookPicker.current;
  assert.ok(select instanceof window.HTMLSelectElement);
  assert.equal(select.options.length, 2);
  assert.equal(select.options[1]?.textContent, "Lease Review Playbook (v2)");

  await act(async () => {
    select.value = `${ITEM_ID}:2`;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  assert.deepEqual(ctx.calls.written, [{ text: "Use the selected playbook.", caret: undefined }]);

  await act(async () => {
    ctx.composer.current?.write("Already typed question");
  });
  ctx.calls.written.length = 0;

  await act(async () => {
    select.value = "";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    select.value = `${ITEM_ID}:2`;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  assert.deepEqual(ctx.calls.written, []);
});

test("DocChatDock renders document upload states, needsModel vs MacStatus, and docked modal focus restoration", async (t) => {
  const pdf = new window.File(["pdf"], "rent-roll.pdf", { type: "application/pdf" });
  const retryAttempt: DocumentUpload = { file: pdf, key: "attempt-1" };
  const filingRecord = { kind: "deal" as const, id: DEAL_ID, skill: "compare_lois" as const };

  const ctx = await mountDock(t, {
    filingRecord,
    filing: { kind: "filing" },
    needsModel: true,
    macStatus: sampleMacStatus,
  });

  assert.equal(ctx.questionBox.current?.placeholder, "Ask Doc or drop LOIs");
  assert.equal(ctx.host.querySelector(".doc-chat__upload p[role='status']")?.textContent, "Filing document…");
  assert.equal(ctx.host.querySelector(".doc-chat__mac")?.textContent, "Choose Codex before asking Doc.");

  await ctx.rerender({
    filing: { kind: "notice", message: "Filed in Documents." },
    needsModel: false,
    macStatus: { status: "mac_off", backend: null, picker: samplePicker },
  });
  assert.equal(ctx.host.querySelector(".doc-chat__upload p[role='status']")?.textContent, "Filed in Documents.");
  assert.match(ctx.host.querySelector(".doc-chat__mac")?.textContent ?? "", /Mac/i);

  await ctx.rerender({
    filing: { kind: "retry", attempt: retryAttempt },
    canAttach: true,
  });
  assert.equal(
    ctx.host.querySelector(".doc-chat__upload p[role='status']")?.textContent,
    "Could not confirm the document. Try again.",
  );
  const retryButton = Array.from(ctx.host.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Retry document upload",
  );
  assert.ok(retryButton instanceof window.HTMLButtonElement);
  assert.equal(retryButton.disabled, false);
  await act(async () => {
    retryButton.click();
  });
  assert.deepEqual(ctx.calls.filedAttempts, [retryAttempt]);

  await ctx.rerender({ modelPickerOpen: true, macStatus: sampleMacStatus });
  const modelDialog = ctx.host.querySelector('dialog[aria-labelledby="docModelPickerTitle"]');
  assert.ok(modelDialog instanceof window.HTMLDialogElement);
  const closeModelButton = Array.from(modelDialog.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Close",
  );
  assert.ok(closeModelButton);
  await act(async () => {
    closeModelButton.click();
  });
  assert.deepEqual(ctx.calls.modelPickerOpenChanges, [false]);
  assert.equal(document.activeElement, ctx.modelPickerButton.current);

  const saveModelButton = Array.from(modelDialog.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Save model choices",
  );
  assert.ok(saveModelButton);
  await act(async () => {
    saveModelButton.click();
  });
  assert.equal(
    ctx.calls.docFetches.some((entry) => entry.path === "/link/choice"),
    true,
  );
  assert.equal(ctx.calls.modelChoiceSaved.length, 1);

  await ctx.rerender({
    modelPickerOpen: false,
    filingRecord,
    openDocument: { document_id: DOC_ID, name: "LOI-draft.pdf", extraction_id: null },
    id: CHAT_ID,
    edit: sampleTurn,
    opinionSource: sampleTurn,
    pickerOpen: true,
  });
  assert.ok(ctx.host.querySelector("dialog.doc-chat__document-text"));
  assert.ok(ctx.host.querySelector('dialog[aria-labelledby="docOpinionPickerTitle"]'));
  assert.ok(ctx.host.querySelectorAll("dialog").length >= 4);
});

test("DocChatDock derives attach/pick/model labels, closes GuidanceReview, handles file input change, and picks records", async (t) => {
  const guidanceChoice: QuickChoice = {
    key: "g1",
    label: "Review Deal Guide",
    review: {
      item_id: ITEM_ID,
      version: 1,
      kind: "workflow",
      title: "Deal Guide",
      summary: "Synthetic guidance summary.",
      topics: [],
      deal_kind: null,
      selector: null,
      private: false,
      launches: [],
      handoffs: [],
    },
    handoffs: [],
  };

  const ctx = await mountDock(t, {
    choice: guidanceChoice,
    pickedRecords: [dealPickOne],
    macStatus: {
      status: "ready",
      backend: "codex",
      picker: {
        providers: samplePicker.providers,
        choice: { first: { provider: "codex", model: null, effort: null }, second: null },
      },
    },
  });

  assert.ok(ctx.host.querySelector('button[aria-label="Attach files"]'));
  assert.ok(ctx.host.querySelector('button[aria-label="Add a second record"]'));
  assert.ok(ctx.host.querySelector('button[aria-label="Choose Doc model: Codex"]'));

  const closeGuidance = Array.from(ctx.host.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Close guidance",
  );
  assert.ok(closeGuidance);
  await act(async () => {
    closeGuidance.click();
  });
  assert.deepEqual(ctx.calls.quickActionChanges, [undefined]);

  const input = ctx.documentInput.current;
  assert.ok(input instanceof window.HTMLInputElement);
  const dropped = new window.File(["hello"], "notes.pdf", { type: "application/pdf" });
  Object.defineProperty(input, "files", { configurable: true, value: [dropped] });
  await act(async () => {
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  assert.equal(ctx.calls.attachments.length, 1);
  assert.equal(ctx.calls.attachments[0]?.[0]?.name, "notes.pdf");

  const openPickerButton = ctx.host.querySelector('button[aria-label="Add a second record"]');
  assert.ok(openPickerButton instanceof window.HTMLButtonElement);
  await act(async () => {
    openPickerButton.click();
  });
  assert.deepEqual(ctx.calls.pickerOpenChanges, [true]);

  await ctx.rerender({
    filingRecord: { kind: "deal", id: DEAL_ID, skill: "requirement_email" },
    macStatus: {
      status: "ready",
      backend: null,
      picker: {
        providers: [],
        choice: { first: { provider: "codex", model: null, effort: null }, second: null },
      },
    },
  });
  assert.ok(ctx.host.querySelector('button[aria-label="File a document"]'));
  assert.ok(ctx.host.querySelector('button[aria-label="Choose Doc model: Choose model"]'));
  assert.equal(ctx.documentInput.current?.multiple, false);
});
