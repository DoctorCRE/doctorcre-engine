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
  type ReactNode,
  type RefObject,
} from "react";
import type { z } from "zod";
import type { DocChildJob, DocTurn } from "../../shared/doc.ts";
import type { DocPanel } from "../src/ui/doc-companion.ts";
import type { TextDraft } from "../src/ui/home/draft-edits.ts";

type Conversation = {
  id: string;
  title: string;
  created_at: string;
  last_message_at?: string | undefined;
  state?: "working" | "waiting_ok" | null | undefined;
  custom_title?: string | null | undefined;
  pinned_at?: string | null | undefined;
  archived_at?: string | null | undefined;
  unseen?: boolean | undefined;
};

type ChatChange =
  | { kind: "title"; title: string | null }
  | { kind: "pin"; pinned: boolean }
  | { kind: "archive"; archived: boolean }
  | { kind: "seen"; unseen: boolean };

type ChatView = { q: string; archived: boolean };
type LinkedRecord = { kind: "deal" | "lead" | "client" | "vendor"; id: string };
type ShareSummary = { share_id: string; created_at: string };

type Turn = DocTurn & {
  playbook_choices?: Array<{ item_id: string; version: number; title: string }> | undefined;
};

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type DocChatPortals = {
  topbar: Element | null;
  topbarStart: Element | null;
  topbarTitle: Element | null;
  band: Element | null;
  windowActions: Element | null;
};

type DocContextSidebarProps = {
  open: boolean;
  onClose: () => void;
  linked: LinkedRecord | undefined;
  linkedLabel: string | undefined;
  ready: boolean;
  id: string | null;
  initialJob: string | undefined;
  initialQuestion: string | undefined;
  addingJobsFor: string | undefined;
  jobs: DocChildJob[];
  onCloseAddJobs: () => void;
  childKeyStorage: (jobId: string) => TextDraft | undefined;
  docFetch: DocFetch;
  onJobs: (updated: DocChildJob[]) => void;
};

type DocConversationToolbarProps = {
  band: Element | null;
  ready: boolean;
  id: string | null;
  findRequest: number;
  conversationPane: RefObject<HTMLDivElement | null>;
  turns: Turn[];
  onCloseFind: () => void;
  onOpenFind: () => void;
  draftId: string | undefined;
  hasReviewReason: boolean;
  initialInvoiceKey: string | undefined;
  forkedFromId: string | undefined;
  outreach:
    | {
        kind: "deal" | "lead" | "vendor";
        id: string;
        label?: string | undefined;
        dealSkill?: "client_website" | "compare_lois" | "requirement_email" | "presentation" | undefined;
      }
    | undefined;
  contextShown: boolean;
  contextOpen: boolean;
  onToggleContext: () => void;
  childParent: string | undefined;
  addingJobsFor: string | undefined;
  onToggleAddingJobs: () => void;
  onOpenShare: () => void;
};

type DocCompanionSuggestionsProps = {
  panel: DocPanel;
  lastChat: Conversation | undefined;
  needsAttention: Conversation | undefined;
  onWriteQuestion: (question: string) => void;
};

type DocChatShellProps = {
  portals: Pick<DocChatPortals, "windowActions" | "topbarStart" | "topbar" | "topbarTitle">;
  panel: DocPanel | undefined;
  popout: boolean;
  url: URL;
  start: DocLaunchState;
  workspace: string | null;
  composerId: string | null;
  hasEmail: boolean;
  hasEmailQuote: boolean;
  hasInvoice: boolean;
  hasQuestion: boolean;
  hasPendingAsk: boolean;
  hasTransientState: boolean;
  readQuestion: () => string;
  getDraft: (draftKey: string | null) => TextDraft | undefined;
  onWindowNotice: (message: string) => void;
  chatsToggle: RefObject<HTMLButtonElement | null>;
  chatsPanel: RefObject<HTMLElement | null>;
  chatsOpen: boolean;
  visible: boolean;
  onToggleChats: () => void;
  onCloseChats: () => void;
  onNewChat: () => void;
  id: string | null;
  chatTitle: string;
  customTitle: string | null | undefined;
  linkedLabel: string | undefined;
  hasOutreachOrigin: boolean;
  renamingTitle: boolean;
  onRenamingTitleChange: (renaming: boolean) => void;
  view: ChatView;
  onView: (view: ChatView) => void;
  archivedChat: string | null;
  viewFailed: boolean;
  changeFailed: boolean;
  listedChats: readonly Conversation[];
  sharedChats: readonly ShareSummary[];
  initialShare: string | null;
  sharedBy: string;
  hasPartner: boolean;
  nextBefore: string | null;
  busy: boolean;
  ready: boolean;
  latest: Turn | undefined;
  pendingTurnId: string | undefined;
  turns: readonly Turn[];
  onChangeChat: (chatId: string, change: ChatChange) => void;
  onLoadOlder: () => void;
  confirm?: (message: string) => boolean;
  openWindow?: (url: string, target: string, features: string) => { opener: unknown } | null;
  collapsePanel?: (url: URL, href: string) => boolean;
  rememberScreen?: () => void;
  now?: Date;
  children: ReactNode;
};

type DocLaunchState = {
  params: URLSearchParams;
  initialEmailQuote: unknown;
};

type ShellModule = {
  readDocChatPortals: (root?: Document) => DocChatPortals;
  DocContextSidebar: ComponentType<DocContextSidebarProps>;
  DocConversationToolbar: ComponentType<DocConversationToolbarProps>;
  DocCompanionSuggestions: ComponentType<DocCompanionSuggestionsProps>;
  DocChatShell: ComponentType<DocChatShellProps>;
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
window.HTMLElement.prototype.scrollIntoView = () => {};

const { createRoot } = await import("react-dom/client");
const { readDocLaunch }: { readDocLaunch: (url: URL) => DocLaunchState } = await import(
  new URL("doc-chat-launch.ts", uiSource).href
);
const shell: ShellModule = await import(new URL("doc-chat-shell.tsx", uiSource).href);

test.after(() => {
  window.close();
  hook.deregister();
});

const CHAT_ID = "00000000-0000-4000-8000-00000000c001";
const CHAT_ID_2 = "00000000-0000-4000-8000-00000000c002";
const CHAT_ID_3 = "00000000-0000-4000-8000-00000000c003";
const DEAL_ID = "00000000-0000-4000-8000-00000000d001";
const LEAD_ID = "00000000-0000-4000-8000-00000000e001";
const JOB_ID = "00000000-0000-4000-8000-00000000f001";
const TURN_ID = "00000000-0000-4000-8000-00000000b001";
const TURN_ID_2 = "00000000-0000-4000-8000-00000000b002";
const SHARE_ID = "00000000-0000-4000-8000-00000000a001";

const unusedFetch: DocFetch = async () => {
  throw Error("Unexpected network request in unit test");
};

const emptyPortals: Pick<DocChatPortals, "windowActions" | "topbarStart" | "topbar" | "topbarTitle"> = {
  windowActions: null,
  topbarStart: null,
  topbar: null,
  topbarTitle: null,
};

function makeTurn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: TURN_ID,
    position: 1,
    created_at: "2026-06-10T15:00:00Z",
    question: "Summarize the Harbor Clinic lease.",
    idempotency_key: "00000000-0000-4000-8000-00000000b099",
    state: "answered",
    context: null,
    draft_review: null,
    waiting_reason: null,
    answer: { kind: "answer", text: "Done.", sources: [], proposal: null, visuals: [] },
    confirmation: null,
    ...overrides,
  };
}

function makeJob(overrides: Partial<DocChildJob> = {}): DocChildJob {
  return {
    id: JOB_ID,
    conversation_id: CHAT_ID,
    parent_turn_id: TURN_ID,
    queue_position: 1,
    lead_id: LEAD_ID,
    prompt: "Research Cedar Medical expansion.",
    state: "queued",
    retry_of: null,
    question: null,
    result: null,
    ...overrides,
  };
}

function makeChat(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: CHAT_ID,
    title: "Harbor Clinic · Lease review",
    created_at: "2026-06-10T15:00:00Z",
    last_message_at: "2026-06-10T16:00:00Z",
    state: null,
    unseen: false,
    ...overrides,
  };
}

function makePanel(
  overrides: Partial<DocPanel> = {},
  calls: { started: number; closed: number } = { started: 0, closed: 0 },
): DocPanel {
  return {
    launch: {
      url: new URL(`https://app.example.invalid/doc-chats?deal=${DEAL_ID}`),
      ambient: false,
      originKey: `deal:${DEAL_ID}`,
      label: "Harbor Clinic Deal",
      suggestions: [{ label: "Summarize LOI", question: "Summarize the latest LOI." }],
      question: undefined,
      send: undefined,
    },
    current: {
      key: `deal:${DEAL_ID}`,
      label: "Harbor Clinic Deal",
      href: `/doc-chats?deal=${DEAL_ID}`,
      suggestions: [],
    },
    visible: true,
    close() {
      calls.closed += 1;
    },
    resume() {},
    received() {},
    start() {
      calls.started += 1;
    },
    state() {},
    ...overrides,
  };
}

function makeShellProps(overrides: Partial<DocChatShellProps> = {}): DocChatShellProps {
  const url = overrides.url ?? new URL(`https://app.example.invalid/doc-chats?chat=${CHAT_ID}`);
  return {
    portals: emptyPortals,
    panel: undefined,
    popout: false,
    url,
    start: readDocLaunch(url),
    workspace: null,
    composerId: null,
    hasEmail: false,
    hasEmailQuote: false,
    hasInvoice: false,
    hasQuestion: false,
    hasPendingAsk: false,
    hasTransientState: false,
    readQuestion: () => "",
    getDraft: () => undefined,
    onWindowNotice: () => {},
    chatsToggle: createRef<HTMLButtonElement>(),
    chatsPanel: createRef<HTMLElement>(),
    chatsOpen: false,
    visible: true,
    onToggleChats: () => {},
    onCloseChats: () => {},
    onNewChat: () => {},
    id: CHAT_ID,
    chatTitle: "",
    customTitle: undefined,
    linkedLabel: undefined,
    hasOutreachOrigin: false,
    renamingTitle: false,
    onRenamingTitleChange: () => {},
    view: { q: "", archived: false },
    onView: () => {},
    archivedChat: null,
    viewFailed: false,
    changeFailed: false,
    listedChats: [],
    sharedChats: [],
    initialShare: null,
    sharedBy: "Dell",
    hasPartner: true,
    nextBefore: null,
    busy: false,
    ready: true,
    latest: makeTurn(),
    pendingTurnId: undefined,
    turns: [makeTurn()],
    onChangeChat: () => {},
    onLoadOlder: () => {},
    now: new Date("2026-06-10T18:00:00Z"),
    children: createElement("div", { "data-body": "true" }, "Body"),
    ...overrides,
  };
}

function mountElement(t: TestContext, element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(element);
  });
  t.after(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return {
    host,
    rerender(next: ReactElement) {
      act(() => {
        root.render(next);
      });
    },
  };
}

function click(el: Element | null) {
  assert.ok(el instanceof window.HTMLElement, "Expected clickable HTMLElement");
  act(() => {
    el.click();
  });
}

test("readDocChatPortals locates every Ask Doc shell slot by ID", (t) => {
  const ids = ["docTopbar", "docTopbarStart", "docTitle", "docBand", "docWindowActions"] as const;
  const created = ids.map((id) => {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
    return el;
  });
  t.after(() => {
    for (const el of created) el.remove();
  });
  const found = shell.readDocChatPortals(document);
  assert.equal(found.topbar, created[0]);
  assert.equal(found.topbarStart, created[1]);
  assert.equal(found.topbarTitle, created[2]);
  assert.equal(found.band, created[3]);
  assert.equal(found.windowActions, created[4]);
});

test("DocContextSidebar renders linked record badge/link, close callback, hidden state, and LeadJobs only when ready && id", (t) => {
  let closed = 0;
  const { host, rerender } = mountElement(
    t,
    createElement(shell.DocContextSidebar, {
      open: true,
      onClose: () => {
        closed += 1;
      },
      linked: { kind: "deal", id: DEAL_ID },
      linkedLabel: "Harbor Clinic Deal",
      ready: true,
      id: CHAT_ID,
      initialJob: undefined,
      initialQuestion: undefined,
      addingJobsFor: undefined,
      jobs: [makeJob()],
      onCloseAddJobs: () => {},
      childKeyStorage: () => undefined,
      docFetch: unusedFetch,
      onJobs: () => {},
    }),
  );

  const aside = host.querySelector<HTMLElement>("aside#docContext");
  assert.ok(aside);
  assert.equal(aside.hidden, false);
  assert.equal(aside.getAttribute("aria-label"), "Context");
  assert.equal(aside.querySelector(".doc-chat__context-record .v2-pane-title")?.textContent, "Harbor Clinic Deal");
  const recordLink = aside.querySelector<HTMLAnchorElement>(".doc-chat__context-record a");
  assert.equal(recordLink?.getAttribute("href"), `/deals?deal=${DEAL_ID}`);
  assert.equal(recordLink?.textContent, "Open deal");
  assert.ok(aside.textContent?.includes("Research Cedar Medical expansion"), "LeadJobs mounts when ready && id");

  click(aside.querySelector('button[aria-label="Close context"]'));
  assert.equal(closed, 1);

  rerender(
    createElement(shell.DocContextSidebar, {
      open: false,
      onClose: () => {},
      linked: { kind: "lead", id: LEAD_ID },
      linkedLabel: undefined,
      ready: false,
      id: CHAT_ID,
      initialJob: undefined,
      initialQuestion: undefined,
      addingJobsFor: undefined,
      jobs: [makeJob()],
      onCloseAddJobs: () => {},
      childKeyStorage: () => undefined,
      docFetch: unusedFetch,
      onJobs: () => {},
    }),
  );

  assert.equal(aside.hidden, true);
  assert.equal(aside.querySelector(".doc-chat__context-record .v2-pane-title")?.textContent, "Lead");
  assert.equal(aside.querySelector(".doc-chat__context-record a")?.getAttribute("href"), `/leads?lead=${LEAD_ID}`);
  assert.equal(aside.querySelector(".doc-chat__context-record a")?.textContent, "Open lead");
  assert.equal(
    aside.textContent?.includes("Research Cedar Medical expansion"),
    false,
    "LeadJobs unmounts when not ready",
  );
});

test("DocChatShell companion header covers title fallback chain, switch-record button, chatsToggle ref, and open-full guards", (t) => {
  const calls = { started: 0, closed: 0 };
  let toggled = 0;
  let remembered = 0;
  const chatsToggle = createRef<HTMLButtonElement>();

  const { host, rerender } = mountElement(
    t,
    createElement(
      shell.DocChatShell,
      makeShellProps({
        panel: makePanel({}, calls),
        chatsToggle,
        chatsOpen: false,
        onToggleChats: () => {
          toggled += 1;
        },
        chatTitle: "Saved chat title",
        rememberScreen: () => {
          remembered += 1;
        },
      }),
    ),
  );

  assert.equal(host.querySelector(".doc-companion__head h2 span")?.textContent, "Saved chat title");
  assert.equal(chatsToggle.current, host.querySelector('.doc-companion__head button[aria-label="Recent chats"]'));
  assert.equal(chatsToggle.current?.getAttribute("aria-expanded"), "false");
  assert.equal(host.querySelector(".doc-companion__switch") === null, true);

  click(chatsToggle.current);
  assert.equal(toggled, 1);
  click(host.querySelector('.doc-companion__head button[aria-label="New chat"]'));
  assert.equal(calls.started, 1);
  click(host.querySelector('.doc-companion__head button[aria-label="Close"]'));
  assert.equal(calls.closed, 1);

  const openFull = host.querySelector<HTMLAnchorElement>("a[data-doc-full]");
  assert.equal(openFull?.getAttribute("href"), `/doc-chats?chat=${CHAT_ID}`);
  assert.equal(openFull?.getAttribute("aria-disabled"), "false");

  const allowedEvent = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  act(() => {
    openFull?.dispatchEvent(allowedEvent);
  });
  assert.equal(allowedEvent.defaultPrevented, false);
  assert.equal(remembered, 1);

  // Switch-record button when current.key !== launch.originKey and fallback to panel.launch.label
  rerender(
    createElement(
      shell.DocChatShell,
      makeShellProps({
        panel: makePanel(
          {
            current: {
              key: `lead:${LEAD_ID}`,
              label: "Cedar Medical Lead",
              href: `/doc-chats?lead=${LEAD_ID}`,
              suggestions: [],
            },
          },
          calls,
        ),
        chatsToggle,
        chatsOpen: true,
        hasTransientState: true,
        confirm: () => false,
        rememberScreen: () => {
          remembered += 1;
        },
      }),
    ),
  );
  assert.equal(host.querySelector(".doc-companion__head h2 span")?.textContent, "Harbor Clinic Deal");
  assert.equal(chatsToggle.current?.getAttribute("aria-expanded"), "true");
  const switchBtn = host.querySelector<HTMLButtonElement>(".doc-companion__switch");
  assert.equal(switchBtn?.textContent, "Ask about Cedar Medical Lead");
  click(switchBtn);
  assert.equal(calls.started, 2);

  // Declining transient confirm cancels navigation and skips rememberScreen
  const blockedEvent = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  act(() => {
    host.querySelector<HTMLAnchorElement>("a[data-doc-full]")?.dispatchEvent(blockedEvent);
  });
  assert.equal(blockedEvent.defaultPrevented, true);
  assert.equal(remembered, 1);

  // Fallback chain: Email -> Invoice -> Private chat + disabled controls during pendingAsk
  const noLabelPanel = makePanel({ launch: { ...makePanel().launch, label: undefined } });
  rerender(createElement(shell.DocChatShell, makeShellProps({ panel: noLabelPanel, hasEmail: true })));
  assert.equal(host.querySelector(".doc-companion__head h2 span")?.textContent, "Email");

  rerender(createElement(shell.DocChatShell, makeShellProps({ panel: noLabelPanel, hasInvoice: true })));
  assert.equal(host.querySelector(".doc-companion__head h2 span")?.textContent, "Invoice");

  rerender(createElement(shell.DocChatShell, makeShellProps({ panel: noLabelPanel, hasPendingAsk: true })));
  assert.equal(host.querySelector(".doc-companion__head h2 span")?.textContent, "Private chat");
  const disabledFull = host.querySelector<HTMLAnchorElement>("a[data-doc-full]");
  assert.equal(disabledFull?.getAttribute("href"), null);
  assert.equal(disabledFull?.getAttribute("aria-disabled"), "true");
  assert.equal(host.querySelector<HTMLButtonElement>('button[aria-label="Pop out"]')?.disabled, true);
});

test("DocChatShell popout enforces view-change confirms, blocked popup notice, opener severing, and panel close", (t) => {
  const confirms: string[] = [];
  const confirmWith = (answer: boolean) => (message: string) => {
    confirms.push(message);
    return answer;
  };
  const notices: string[] = [];
  const calls = { started: 0, closed: 0 };
  let remembered = 0;
  let saved = "Older saved question";
  const written: string[] = [];
  const draft: TextDraft = {
    read: () => saved,
    write: (text) => {
      saved = text;
      written.push(text);
    },
  };
  const openedCalls: Array<{ url: string; target: string; features: string }> = [];
  const url = new URL(`https://app.example.invalid/doc-chats?chat=${CHAT_ID}&return_to=%2Fdeals`);

  // Transient confirm declined stops popout before window.open
  const { host, rerender } = mountElement(
    t,
    createElement(
      shell.DocChatShell,
      makeShellProps({
        url,
        panel: makePanel({}, calls),
        hasTransientState: true,
        readQuestion: () => "Draft question",
        getDraft: () => draft,
        confirm: confirmWith(false),
        onWindowNotice: (msg) => notices.push(msg),
        rememberScreen: () => {
          remembered += 1;
        },
        openWindow: () => {
          throw Error("Should not call window.open when transient confirm is declined");
        },
      }),
    ),
  );
  click(host.querySelector('button[aria-label="Pop out"]'));
  assert.deepEqual(confirms, ["Switch views without your current files, selections or quick action?"]);
  assert.equal(remembered, 0);
  assert.deepEqual(written, []);

  // Conflicting saved draft declined stops popout
  confirms.length = 0;
  rerender(
    createElement(
      shell.DocChatShell,
      makeShellProps({
        url,
        panel: makePanel({}, calls),
        hasTransientState: false,
        readQuestion: () => "New unsaved question",
        getDraft: () => draft,
        confirm: confirmWith(false),
        onWindowNotice: (msg) => notices.push(msg),
        rememberScreen: () => {
          remembered += 1;
        },
        openWindow: () => {
          throw Error("Should not call window.open when draft replace is declined");
        },
      }),
    ),
  );
  click(host.querySelector('button[aria-label="Pop out"]'));
  assert.deepEqual(confirms, ["Replace your saved draft with this question?"]);
  assert.deepEqual(written, []);

  // Confirmed draft replace + blocked popup sets notice without closing panel
  confirms.length = 0;
  rerender(
    createElement(
      shell.DocChatShell,
      makeShellProps({
        url,
        panel: makePanel({}, calls),
        hasTransientState: false,
        readQuestion: () => "Confirmed replacement",
        getDraft: () => draft,
        confirm: confirmWith(true),
        onWindowNotice: (msg) => notices.push(msg),
        rememberScreen: () => {
          remembered += 1;
        },
        openWindow: (targetUrl, target, features) => {
          openedCalls.push({ url: targetUrl, target, features });
          return null;
        },
      }),
    ),
  );
  click(host.querySelector('button[aria-label="Pop out"]'));
  assert.deepEqual(confirms, ["Replace your saved draft with this question?"]);
  assert.equal(saved, "Confirmed replacement");
  assert.equal(remembered, 1);
  assert.equal(calls.closed, 0);
  assert.deepEqual(notices, ["Allow pop-ups to open Ask Doc in a new window."]);
  const firstOpened = openedCalls[0];
  assert.ok(firstOpened);
  assert.equal(firstOpened.target, "doctorcre-ask-doc");
  assert.equal(firstOpened.features, "popup=yes,width=560,height=820");
  const openedUrl = new URL(firstOpened.url);
  assert.equal(openedUrl.searchParams.get("chat"), CHAT_ID);
  assert.equal(openedUrl.searchParams.get("return_to"), "/deals");
  assert.equal(openedUrl.searchParams.get("popout"), "1");

  // Matching draft skips confirm, severs opener, clears notice, and closes panel
  confirms.length = 0;
  const fakeWindow: { opener: unknown } = { opener: "parent-window" };
  rerender(
    createElement(
      shell.DocChatShell,
      makeShellProps({
        url,
        panel: makePanel({}, calls),
        hasTransientState: false,
        readQuestion: () => "Confirmed replacement",
        getDraft: () => draft,
        confirm: confirmWith(false),
        onWindowNotice: (msg) => notices.push(msg),
        rememberScreen: () => {
          remembered += 1;
        },
        openWindow: () => fakeWindow,
      }),
    ),
  );
  click(host.querySelector('button[aria-label="Pop out"]'));
  assert.deepEqual(confirms, []);
  assert.equal(fakeWindow.opener, null);
  assert.equal(notices.at(-1), "");
  assert.equal(calls.closed, 1);
});

test("DocChatShell topbar portals render windowActions, topbarStart, topbar, and topbarTitle rename vs read-only modes", (t) => {
  const windowActions = document.createElement("div");
  const topbarStart = document.createElement("div");
  const topbar = document.createElement("div");
  const topbarTitle = document.createElement("div");
  document.body.append(windowActions, topbarStart, topbar, topbarTitle);
  t.after(() => {
    windowActions.remove();
    topbarStart.remove();
    topbar.remove();
    topbarTitle.remove();
  });

  const portals = { windowActions, topbarStart, topbar, topbarTitle };
  const chatsToggle = createRef<HTMLButtonElement>();
  const notices: string[] = [];
  const changes: Array<{ id: string; change: ChatChange }> = [];
  const renamingStates: boolean[] = [];
  let newChats = 0;
  let toggled = 0;
  let collapseOk = false;
  let openedPopout = 0;

  const baseProps = (overrides: Partial<DocChatShellProps> = {}) =>
    makeShellProps({
      portals,
      chatsToggle,
      onToggleChats: () => {
        toggled += 1;
      },
      onNewChat: () => {
        newChats += 1;
      },
      onWindowNotice: (msg) => notices.push(msg),
      chatTitle: "Harbor Clinic · Lease review",
      customTitle: "Custom Lease Title",
      linkedLabel: "Harbor Clinic",
      onRenamingTitleChange: (next) => renamingStates.push(next),
      onChangeChat: (chatId, change) => changes.push({ id: chatId, change }),
      collapsePanel: () => collapseOk,
      openWindow: () => {
        openedPopout += 1;
        return { opener: "parent-window" };
      },
      ...overrides,
    });

  const { rerender } = mountElement(t, createElement(shell.DocChatShell, baseProps()));

  // Non-popout windowActions shows Collapse (with failure notice) + Pop out
  const collapseBtn = windowActions.querySelector<HTMLButtonElement>('button[aria-label="Collapse to side panel"]');
  assert.ok(collapseBtn);
  click(collapseBtn);
  assert.deepEqual(notices, ["The side panel couldn’t open. Try again."]);
  collapseOk = true;
  click(collapseBtn);
  assert.equal(notices.length, 1);
  click(windowActions.querySelector('button[aria-label="Pop out"]'));
  assert.equal(openedPopout, 1);

  // topbarStart chats toggle wires ref and aria-expanded
  assert.equal(chatsToggle.current, topbarStart.querySelector("button.doc-chat__chats-toggle"));
  assert.equal(chatsToggle.current?.getAttribute("aria-expanded"), "false");
  click(chatsToggle.current);
  assert.equal(toggled, 1);

  // topbar renders New chat icon link
  const newChatLink = topbar.querySelector<HTMLAnchorElement>("a.doc-chat__topbar-new");
  assert.equal(newChatLink?.getAttribute("href"), "/doc-chats");
  assert.equal(newChatLink?.getAttribute("aria-label"), "New chat");
  click(newChatLink);
  assert.equal(newChats, 1);

  // topbarTitle renders editable TitleText with topic + lead split
  const editButton = topbarTitle.querySelector<HTMLButtonElement>("button.doc-chat__title-edit");
  assert.ok(editButton);
  assert.equal(editButton.querySelector(".doc-chat__title-topic")?.textContent, "Lease review");
  assert.equal(editButton.querySelector(".doc-chat__title-lead")?.textContent, "Harbor Clinic");
  click(editButton);
  assert.deepEqual(renamingStates, [true]);

  // TitleEditor mode saves renamed title on Enter
  rerender(createElement(shell.DocChatShell, baseProps({ renamingTitle: true })));
  const titleInput = topbarTitle.querySelector<HTMLInputElement>("input.doc-chat__rename");
  assert.ok(titleInput);
  assert.equal(titleInput.value, "Custom Lease Title");
  const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  assert.ok(valueSetter);
  act(() => {
    valueSetter.call(titleInput, "Updated Lease Title");
    titleInput.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  act(() => {
    titleInput.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  assert.deepEqual(changes, [{ id: CHAT_ID, change: { kind: "title", title: "Updated Lease Title" } }]);
  assert.equal(renamingStates.at(-1), false);

  // chatsOpen updates aria-expanded on topbarStart toggle
  rerender(createElement(shell.DocChatShell, baseProps({ chatsOpen: true })));
  assert.equal(chatsToggle.current?.getAttribute("aria-expanded"), "true");

  // Outreach origin makes title read-only and popout renders "Open in full app" link
  rerender(
    createElement(
      shell.DocChatShell,
      baseProps({ popout: true, hasOutreachOrigin: true, chatTitle: "Plain Outreach Title" }),
    ),
  );
  assert.equal(topbarTitle.querySelector("button.doc-chat__title-edit") === null, true);
  assert.equal(topbarTitle.querySelector(".doc-chat__title-text")?.textContent, "Plain Outreach Title");
  const fullAppLink = windowActions.querySelector<HTMLAnchorElement>("a.doc-chat__action");
  assert.equal(fullAppLink?.textContent, "Open in full app");
  assert.equal(fullAppLink?.getAttribute("href"), `https://app.example.invalid/doc-chats?chat=${CHAT_ID}`);

  // Companion panel hides windowActions portal
  rerender(createElement(shell.DocChatShell, baseProps({ panel: makePanel() })));
  assert.equal(windowActions.childElementCount, 0);
});

test("DocChatShell chats sidebar covers data-open, archived undo, failures, row marks, shared chats, empty text, older pagination, and scrim", (t) => {
  const changes: Array<{ id: string; change: ChatChange }> = [];
  let loadedOlder = 0;
  let closedChats = 0;
  const chatsPanel = createRef<HTMLElement>();

  const proposalTurn = makeTurn({
    id: TURN_ID_2,
    answer: {
      kind: "answer",
      text: "Ready to update.",
      sources: [],
      proposal: {
        kind: "complete_step",
        step_id: "00000000-0000-4000-8000-000000009999",
        summary: "Complete follow-up",
      },
      visuals: [],
    },
  });

  const activeChat = makeChat({ id: CHAT_ID, title: "Harbor Clinic · Active work", state: null });
  const workingChat = makeChat({ id: CHAT_ID_2, title: "Oak Plaza · Background", state: "working" });
  const waitingChat = makeChat({ id: CHAT_ID_3, title: "Pine Medical · Waiting", state: "waiting_ok" });
  const chats: Conversation[] = [activeChat, workingChat, waitingChat];

  const baseProps = (overrides: Partial<DocChatShellProps> = {}) =>
    makeShellProps({
      chatsPanel,
      chatsOpen: true,
      archivedChat: CHAT_ID_3,
      viewFailed: true,
      changeFailed: true,
      listedChats: chats,
      sharedChats: [{ share_id: SHARE_ID, created_at: "2026-06-10T14:00:00Z" }],
      initialShare: SHARE_ID,
      sharedBy: "Dell",
      nextBefore: "cursor-1",
      pendingTurnId: TURN_ID,
      linkedLabel: "Harbor Clinic",
      onChangeChat: (chatId, change) => changes.push({ id: chatId, change }),
      onLoadOlder: () => {
        loadedOlder += 1;
      },
      onCloseChats: () => {
        closedChats += 1;
      },
      ...overrides,
    });

  const { host, rerender } = mountElement(t, createElement(shell.DocChatShell, baseProps()));

  const aside = host.querySelector<HTMLElement>("aside#docChats");
  assert.ok(aside);
  assert.equal(chatsPanel.current, aside);
  assert.equal(aside.getAttribute("data-open"), "true");

  // Status messages: archived undo + viewFailed + changeFailed
  const statuses = [...aside.querySelectorAll('p[role="status"]')].map((el) => el.textContent);
  assert.ok(statuses.some((text) => text?.includes("Archived")));
  assert.ok(statuses.includes("Chats could not be loaded"));
  assert.ok(statuses.includes("Chat could not be changed"));
  click(aside.querySelector(".doc-chat__undo button"));
  assert.deepEqual(changes, [{ id: CHAT_ID_3, change: { kind: "archive", archived: false } }]);

  // Row marks: active pending -> working, background -> working, waiting -> waiting_ok
  const readMarks = () => [...aside.querySelectorAll(".doc-chat__chat-mark")].map((el) => el.getAttribute("data-mark"));
  assert.deepEqual(readMarks(), ["working", "working", "waiting_ok"]);

  // Active clarification -> waiting_ok
  rerender(
    createElement(
      shell.DocChatShell,
      baseProps({
        pendingTurnId: undefined,
        latest: makeTurn({ answer: { kind: "clarification", text: "Which property?", sources: [] } }),
      }),
    ),
  );
  assert.deepEqual(readMarks(), ["waiting_ok", "working", "waiting_ok"]);

  // Active unconfirmed proposal -> waiting_ok
  rerender(createElement(shell.DocChatShell, baseProps({ pendingTurnId: undefined, turns: [proposalTurn] })));
  assert.deepEqual(readMarks(), ["waiting_ok", "working", "waiting_ok"]);

  // Active settled -> null (data-mark absent)
  rerender(createElement(shell.DocChatShell, baseProps({ pendingTurnId: undefined, turns: [makeTurn()] })));
  assert.deepEqual(readMarks(), [null, "working", "waiting_ok"]);

  // Shared with me section
  assert.equal(aside.querySelector("#docSharedChats")?.textContent, "Shared with me");
  const sharedLink = aside.querySelector<HTMLAnchorElement>('ul[aria-labelledby="docSharedChats"] a');
  assert.equal(sharedLink?.getAttribute("href"), `/doc-chats?share=${SHARE_ID}`);
  assert.equal(sharedLink?.getAttribute("aria-current"), "page");
  assert.ok(sharedLink?.textContent?.includes("Read-only copy from Dell"));

  // Older chats pagination button
  const olderBtn = aside.querySelector<HTMLButtonElement>("button.doc-chat__older");
  assert.equal(olderBtn?.textContent, "Older chats");
  assert.equal(olderBtn?.getAttribute("aria-disabled"), null);
  click(olderBtn);
  assert.equal(loadedOlder, 1);

  // Scrim closes chats
  const scrim = host.querySelector<HTMLButtonElement>("button.doc-chat__scrim");
  assert.equal(scrim?.getAttribute("aria-label"), "Close chats");
  click(scrim);
  assert.equal(closedChats, 1);

  // Empty text states (default, search, archived) and closed scrim hidden
  rerender(
    createElement(
      shell.DocChatShell,
      baseProps({
        chatsOpen: false,
        archivedChat: null,
        viewFailed: false,
        changeFailed: false,
        listedChats: [],
        sharedChats: [],
        nextBefore: null,
        view: { q: "", archived: false },
      }),
    ),
  );
  assert.equal(aside.getAttribute("data-open"), null);
  assert.equal(host.querySelector("button.doc-chat__scrim") === null, true);
  assert.ok(aside.textContent?.includes("No conversations yet"));

  rerender(
    createElement(
      shell.DocChatShell,
      baseProps({
        chatsOpen: false,
        listedChats: [],
        sharedChats: [{ share_id: SHARE_ID, created_at: "2026-06-10T14:00:00Z" }],
        view: { q: "medical", archived: false },
      }),
    ),
  );
  assert.equal(aside.querySelector("#docSharedChats") === null, true);
  assert.ok(aside.textContent?.includes("No chats match"));

  rerender(
    createElement(
      shell.DocChatShell,
      baseProps({
        chatsOpen: false,
        listedChats: [],
        sharedChats: [],
        view: { q: "", archived: true },
      }),
    ),
  );
  assert.ok(aside.textContent?.includes("No archived chats"));
});

test("DocConversationToolbar portals into band and renders links, outreach skill, find, context, jobs, and share", (t) => {
  const band = document.createElement("div");
  document.body.append(band);
  t.after(() => band.remove());

  const pane = createRef<HTMLDivElement>();
  let openedFind = 0;
  let toggledContext = 0;
  let toggledJobs = 0;
  let openedShare = 0;

  const { rerender } = mountElement(
    t,
    createElement(shell.DocConversationToolbar, {
      band,
      ready: false,
      id: null,
      findRequest: 0,
      conversationPane: pane,
      turns: [],
      onCloseFind: () => {},
      onOpenFind: () => {
        openedFind += 1;
      },
      draftId: undefined,
      hasReviewReason: false,
      initialInvoiceKey: undefined,
      forkedFromId: undefined,
      outreach: undefined,
      contextShown: false,
      contextOpen: false,
      onToggleContext: () => {
        toggledContext += 1;
      },
      childParent: undefined,
      addingJobsFor: undefined,
      onToggleAddingJobs: () => {
        toggledJobs += 1;
      },
      onOpenShare: () => {
        openedShare += 1;
      },
    }),
  );

  assert.equal(band.querySelectorAll(".doc-chat__toolbar").length, 1);
  assert.equal(band.querySelector("button") === null, true);

  rerender(
    createElement(shell.DocConversationToolbar, {
      band,
      ready: true,
      id: CHAT_ID,
      findRequest: 0,
      conversationPane: pane,
      turns: [makeTurn()],
      onCloseFind: () => {},
      onOpenFind: () => {
        openedFind += 1;
      },
      draftId: "draft-1",
      hasReviewReason: true,
      initialInvoiceKey: "inv-2026-01",
      forkedFromId: CHAT_ID_2,
      outreach: { kind: "deal", id: DEAL_ID, label: "Harbor Clinic Deal", dealSkill: "presentation" },
      contextShown: true,
      contextOpen: true,
      onToggleContext: () => {
        toggledContext += 1;
      },
      childParent: TURN_ID,
      addingJobsFor: undefined,
      onToggleAddingJobs: () => {
        toggledJobs += 1;
      },
      onOpenShare: () => {
        openedShare += 1;
      },
    }),
  );

  assert.ok(band.textContent?.includes("Open fresh review"));
  assert.ok(band.textContent?.includes("Open invoice"));
  assert.ok(band.textContent?.includes("Open previous version"));
  assert.ok(band.textContent?.includes("Started from Harbor Clinic Deal"));
  assert.ok(band.textContent?.includes("Edit presentation"));
  click(band.querySelector('button[aria-label="Find in chat"]'));
  click(band.querySelector('button[aria-label="Context"]'));
  click(band.querySelector('button[title="Add lead jobs"]'));
  click(band.querySelector('button[aria-label="Share read-only copy"]'));
  assert.deepEqual([openedFind, toggledContext, toggledJobs, openedShare], [1, 1, 1, 1]);
});

test("DocCompanionSuggestions renders attention link, continue link, and suggestion buttons", (t) => {
  const written: string[] = [];
  const { host } = mountElement(
    t,
    createElement(shell.DocCompanionSuggestions, {
      panel: makePanel(),
      needsAttention: makeChat({ id: CHAT_ID_2, title: "Oak Plaza review", state: "waiting_ok" }),
      lastChat: makeChat({ id: CHAT_ID, title: "Harbor Clinic lease" }),
      onWriteQuestion: (q) => written.push(q),
    }),
  );

  const links = [...host.querySelectorAll<HTMLAnchorElement>(".doc-companion__suggestions a")];
  assert.equal(links.length, 2);
  assert.ok(links[0]?.textContent?.includes("Needs review · Oak Plaza review"));
  assert.ok(links[1]?.textContent?.includes("Continue Harbor Clinic lease"));
  click(host.querySelector(".doc-companion__suggestions button"));
  assert.deepEqual(written, ["Summarize the latest LOI."]);
});
