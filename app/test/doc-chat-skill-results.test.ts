import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { z } from "zod";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;
type DocumentRequest = (path: string, init: RequestInit) => Promise<Response>;
type TextDraft = { read(): string; write(text: string): void };
type MacFolder =
  | { status: "unconfigured" }
  | { link_id: string; canonical_root: string; status: "folder_not_writable" | "ready" | "root_changed" }
  | undefined;

type PresentationChange =
  | {
      op: "dropCandidate";
      candidateId: string;
      label: string;
      displayNumber: number;
      removedStopIds: string[];
    }
  | {
      op: "setWebsiteOrder";
      candidateIds: string[];
      labels: string[];
      movedCandidateIds: string[];
    }
  | {
      op: "setTourOrder";
      stopIds: string[];
      labels: string[];
      infeasibleWarnings: string[];
    }
  | {
      op: "setSourcedFact";
      candidateId: string;
      label: string;
      fields: string[];
      details: { field: string; value: string; sources: string[] }[];
    }
  | {
      op: "setWebsiteNote";
      candidateId: string;
      label: string;
      fields: ["websiteNote"];
      note: string | null;
    };

type SkillArtifact =
  | { kind: "website_preview"; deal_id: string; sha256: string; preview_href: string }
  | {
      kind: "website_publish";
      deal_id: string;
      sha256: string;
      preview_href: string;
      slug: string;
      shortlist?: true;
    }
  | {
      kind: "presentation_edit";
      deal_id: string;
      sha256: string;
      preview_href: string;
      base_revision: number;
      summary: string;
      changes: PresentationChange[];
      guidance_refs: { itemId: string; version: number }[];
    }
  | {
      kind: "loi_comparison";
      deal_id: string;
      sha256: string;
      preview_href: string;
      name: string;
      document_kind: string;
      supersedes_id?: string;
    }
  | {
      kind: "document_template";
      deal_id: string;
      sha256: string;
      preview_href: string;
      name: string;
      document_kind: string;
      supersedes_id?: string;
      deal_name?: string;
      template_key: string;
      format: "docx" | "xlsx";
      unfilled_slots: { label: string }[];
    };

type SkillReceipt =
  | { kind: "website_publish"; deal_id: string; client_portal_url: string }
  | { kind: "presentation_edit"; deal_id: string; sha256: string; base_revision: number; revision: number }
  | { kind: "loi_comparison"; deal_id: string; document_id: string; href: string }
  | { kind: "document_template"; deal_id: string; document_id: string; href: string; operation_id?: string };

type LocalFilingPayload = {
  operation_id: string;
  mode: "local_only" | "both";
  file: { name: string; format: string; sha256: string; byte_count: number };
  target: { relative_path: string; canonical_target: string } | null;
  folder?: string;
  approval_id: string | null;
  deal: { deal_id: string; document_id: string; href: string } | null;
  download_href: string;
  local:
    | { state: "pending" | "failed"; reason: string }
    | { state: "review" | "denied" | "blocked_by_deal" }
    | { state: "saved"; receipt: { relative_path: string } };
};

type LocalFilingCardProps = {
  id: string;
  reviewed: boolean;
  docFetch: DocFetch;
  primaryClass: string;
  onBoth?: (id: string) => Promise<void>;
  onChoosePath?: (path?: string) => void;
  pendingApproval?: string | undefined;
  retryApproval?: string | undefined;
};

type SkillResultCardProps = {
  turnId: string;
  artifact: SkillArtifact;
  receipt: SkillReceipt | null;
  dealLabel: string | undefined;
  storage: TextDraft;
  onSaved: (result: SkillReceipt) => void;
  macFolder: MacFolder;
  localFilingId: string | undefined;
  docFetch: DocFetch;
  documentRequest: DocumentRequest;
  primaryClass: string;
  saveUncertain: string;
  formatRefusal: (error: Error) => string;
};

type SkillResultExports = {
  describePresentationChange(change: PresentationChange): string;
  PresentationEditChangeItem: ComponentType<{ change: PresentationChange }>;
  matchesArtifactReceipt(result: SkillReceipt, artifact: SkillArtifact): boolean;
  LocalFilingCard: ComponentType<LocalFilingCardProps>;
  SkillResultCard: ComponentType<SkillResultCardProps>;
};

const uiSource = new URL("../src/ui/", import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(uiSource) && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      const base = new URL(specifier, context.parentURL);
      for (const extension of [".tsx", ".ts"]) {
        const candidate = new URL(base.href + extension);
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

const { window } = new JSDOM("", { url: "https://app.example.test/doc-chats" });
const nativeCustomEvent = globalThis.CustomEvent;
Object.assign(globalThis, {
  window,
  document: window.document,
  CustomEvent: window.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import("react-dom/client");
const require = createRequire(import.meta.url);
const {
  describePresentationChange,
  PresentationEditChangeItem,
  matchesArtifactReceipt,
  LocalFilingCard,
  SkillResultCard,
}: SkillResultExports = require("../src/ui/doc-chat-skill-results.tsx");
const { DocRequestFailed }: { DocRequestFailed: new (status: number, payload: unknown, retryAfter?: string) => Error } =
  await import(new URL("doc-email-card.tsx", uiSource).href);

test.after(() => {
  Object.assign(globalThis, { CustomEvent: nativeCustomEvent });
  window.close();
  hook.deregister();
});

const host = window.document.createElement("main");
window.document.body.append(host);

const guid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const turnId = guid(1);
const dealId = guid(2);
const otherDealId = guid(3);
const docId = guid(4);
const opId = guid(5);
const approvalId = guid(6);
const portalId = guid(7);
const digestA = "a".repeat(64);
const digestB = "b".repeat(64);
const previewHref = (sha: string) => `/api/engine/doc/turns/${turnId}/skill-artifact/${sha}`;
const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const saveUncertainCopy = "Doc couldn’t tell if this saved. Try again.";

async function sha256Hex(text: string) {
  const bytes = new TextEncoder().encode(text);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function storageWith(initial = "") {
  let value = initial;
  const writes: string[] = [];
  return {
    writes,
    draft: {
      read: () => value,
      write(next: string) {
        value = next;
        writes.push(next);
      },
    } satisfies TextDraft,
  };
}

async function mount(t: TestContext, child: ReactElement) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const root = createRoot(host);
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(() => root.unmount());
  };
  t.after(unmount);
  const render = (element: ReactElement) => act(async () => root.render(element));
  await render(child);
  return { render, unmount };
}

function button(name: string, scope: ParentNode = host) {
  const match = [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);
  assert.ok(match, `Missing button ${name}`);
  return match;
}

function click(target: HTMLElement) {
  return act(async () => target.click());
}

function trackDigests(t: TestContext) {
  const realDigest = crypto.subtle.digest.bind(crypto.subtle);
  const pending = new Set<Promise<void>>();
  t.mock.method(crypto.subtle, "digest", (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    const promise = realDigest(algorithm, data);
    const tracked = promise.then(
      () => {},
      () => {},
    );
    pending.add(tracked);
    void tracked.then(() => pending.delete(tracked));
    return promise;
  });
  return async function flushDigests() {
    while (pending.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await act(async () => {
          await Promise.race([
            Promise.all([...pending]),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(Error("Timed out waiting for digest")), 2_000);
            }),
          ]);
        });
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

function edit(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
  assert.ok(setter);
  return act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

function filingPayload(overrides: Partial<LocalFilingPayload> = {}): LocalFilingPayload {
  return {
    operation_id: opId,
    mode: "local_only",
    file: { name: "Example-LOI.docx", format: "docx", sha256: digestA, byte_count: 1024 },
    target: {
      relative_path: "Example Plaza/Example-LOI.docx",
      canonical_target: "/sync/Example Plaza/Example-LOI.docx",
    },
    folder: "Brokerage Sync",
    approval_id: approvalId,
    deal: null,
    download_href: `/api/engine/doc/local-filing/${opId}/download`,
    local: { state: "review" },
    ...overrides,
  };
}

function baseSkillProps(artifact: SkillArtifact, overrides: Partial<SkillResultCardProps> = {}): SkillResultCardProps {
  return {
    turnId,
    artifact,
    receipt: null,
    dealLabel: "Example Plaza",
    storage: storageWith().draft,
    onSaved() {},
    macFolder: undefined,
    localFilingId: undefined,
    async docFetch(path) {
      assert.fail(`Unexpected Doc request ${path}`);
    },
    async documentRequest(path) {
      assert.fail(`Unexpected document request ${path}`);
    },
    primaryClass: "v2-btn v2-btn--primary",
    saveUncertain: saveUncertainCopy,
    formatRefusal: () => "Fallback refusal message.",
    ...overrides,
  };
}

test("matchesArtifactReceipt validates presentation_edit, website_publish, document_template, and loi_comparison", () => {
  const editArtifact: SkillArtifact = {
    kind: "presentation_edit",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    base_revision: 3,
    summary: "Update candidate order",
    changes: [{ op: "setWebsiteOrder", candidateIds: ["c1"], labels: ["Example Suite"], movedCandidateIds: ["c1"] }],
    guidance_refs: [],
  };
  assert.equal(
    matchesArtifactReceipt(
      { kind: "presentation_edit", deal_id: dealId, sha256: digestA, base_revision: 3, revision: 4 },
      editArtifact,
    ),
    true,
  );
  assert.equal(
    matchesArtifactReceipt(
      { kind: "presentation_edit", deal_id: dealId, sha256: digestB, base_revision: 3, revision: 4 },
      editArtifact,
    ),
    false,
  );
  assert.equal(
    matchesArtifactReceipt(
      { kind: "presentation_edit", deal_id: dealId, sha256: digestA, base_revision: 2, revision: 4 },
      editArtifact,
    ),
    false,
  );
  assert.equal(
    matchesArtifactReceipt(
      { kind: "presentation_edit", deal_id: dealId, sha256: digestA, base_revision: 3, revision: 3 },
      editArtifact,
    ),
    false,
  );

  const webArtifact: SkillArtifact = {
    kind: "website_publish",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    slug: "example-plaza",
  };
  assert.equal(
    matchesArtifactReceipt(
      { kind: "website_publish", deal_id: dealId, client_portal_url: `https://portal.example.test/w/${portalId}` },
      webArtifact,
    ),
    true,
  );
  for (const badUrl of [
    `http://portal.example.test/w/${portalId}`,
    `https://user@portal.example.test/w/${portalId}`,
    `https://user:pass@portal.example.test/w/${portalId}`,
    `https://portal.example.test/w/${portalId}?draft=1`,
    `https://portal.example.test/w/${portalId}#top`,
    `https://portal.example.test/p/${portalId}`,
    "https://portal.example.test/w/not-a-guid",
    "not a url",
  ]) {
    assert.equal(
      matchesArtifactReceipt({ kind: "website_publish", deal_id: dealId, client_portal_url: badUrl }, webArtifact),
      false,
      `Expected ${badUrl} to be rejected`,
    );
  }

  const templateArtifact: SkillArtifact = {
    kind: "document_template",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    name: "Example-LOI.docx",
    document_kind: "loi",
    template_key: "standard_loi",
    format: "docx",
    unfilled_slots: [],
  };
  assert.equal(
    matchesArtifactReceipt(
      { kind: "document_template", deal_id: dealId, document_id: docId, href: `/api/engine/documents/${docId}` },
      templateArtifact,
    ),
    true,
  );
  assert.equal(
    matchesArtifactReceipt(
      { kind: "document_template", deal_id: dealId, document_id: docId, href: "/api/engine/documents/other" },
      templateArtifact,
    ),
    false,
  );

  const loiArtifact: SkillArtifact = {
    kind: "loi_comparison",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    name: "Comparison.xlsx",
    document_kind: "loi_comparison",
  };
  assert.equal(
    matchesArtifactReceipt(
      { kind: "loi_comparison", deal_id: dealId, document_id: docId, href: `/api/engine/documents/${docId}` },
      loiArtifact,
    ),
    true,
  );
  assert.equal(
    matchesArtifactReceipt(
      { kind: "loi_comparison", deal_id: otherDealId, document_id: docId, href: `/api/engine/documents/${docId}` },
      loiArtifact,
    ),
    false,
  );
  assert.equal(
    matchesArtifactReceipt(
      { kind: "document_template", deal_id: dealId, document_id: docId, href: `/api/engine/documents/${docId}` },
      loiArtifact,
    ),
    false,
  );
});

test("describePresentationChange and PresentationEditChangeItem format all five presentation edit ops", () => {
  const dropWithStops: PresentationChange = {
    op: "dropCandidate",
    candidateId: "cand-1",
    label: "Example Plaza",
    displayNumber: 2,
    removedStopIds: ["stop-a", "stop-b"],
  };
  assert.equal(
    describePresentationChange(dropWithStops),
    "Drop #2 · Example Plaza (cand-1) · Removes stops: stop-a, stop-b",
  );
  assert.equal(
    describePresentationChange({ ...dropWithStops, removedStopIds: [] }),
    "Drop #2 · Example Plaza (cand-1)",
  );

  const webOrder: PresentationChange = {
    op: "setWebsiteOrder",
    candidateIds: ["cand-2", "cand-1"],
    labels: ["Suite B", "Suite A"],
    movedCandidateIds: ["cand-2"],
  };
  assert.equal(describePresentationChange(webOrder), "Website order · Suite B → Suite A (cand-2, cand-1)");

  const tourOrder: PresentationChange = {
    op: "setTourOrder",
    stopIds: ["stop-1", "stop-2"],
    labels: ["Stop 1", "Stop 2"],
    infeasibleWarnings: ["Tight drive window"],
  };
  assert.equal(
    describePresentationChange(tourOrder),
    "Tour order · Stop 1 → Stop 2 (stop-1, stop-2) · Warnings: Tight drive window",
  );
  assert.equal(
    describePresentationChange({ ...tourOrder, infeasibleWarnings: [] }),
    "Tour order · Stop 1 → Stop 2 (stop-1, stop-2)",
  );

  const sourcedFact: PresentationChange = {
    op: "setSourcedFact",
    candidateId: "cand-3",
    label: "North Building",
    fields: ["rent", "ti"],
    details: [
      { field: "rent", value: "$32/SF", sources: ["Broker flyer", "Email"] },
      { field: "ti", value: "$40/SF", sources: [] },
    ],
  };
  const factMarkup = renderToStaticMarkup(createElement(PresentationEditChangeItem, { change: sourcedFact }));
  assert.match(factMarkup, /Update rent, ti on North Building \(cand-3\)/);
  assert.match(factMarkup, /<strong>rent:<\/strong> \$32\/SF<span> · Source: Broker flyer; Email<\/span>/);
  assert.match(factMarkup, /<strong>ti:<\/strong> \$40\/SF<\/li>/);

  const setNote: PresentationChange = {
    op: "setWebsiteNote",
    candidateId: "cand-4",
    label: "South Tower",
    fields: ["websiteNote"],
    note: "Corner signage available.",
  };
  const setNoteMarkup = renderToStaticMarkup(createElement(PresentationEditChangeItem, { change: setNote }));
  assert.match(setNoteMarkup, /Set websiteNote on South Tower \(cand-4\)/);
  assert.match(setNoteMarkup, /<p class="doc-chat__note">Corner signage available\.<\/p>/);

  const clearNoteMarkup = renderToStaticMarkup(
    createElement(PresentationEditChangeItem, { change: { ...setNote, note: null } }),
  );
  assert.match(clearNoteMarkup, /Clear websiteNote on South Tower \(cand-4\)/);
  assert.doesNotMatch(clearNoteMarkup, /doc-chat__note/);
});

test("LocalFilingCard polls until terminal state, suppresses matching pendingApproval, and validates download_href", async (t) => {
  let reads = 0;
  const responses: LocalFilingPayload[] = [
    filingPayload({ local: { state: "pending", reason: "work_in_progress" }, download_href: "/bad/href" }),
    filingPayload({ local: { state: "pending", reason: "work_in_progress" }, download_href: "/bad/href" }),
    filingPayload({ operation_id: guid(999), local: { state: "saved", receipt: { relative_path: "wrong.docx" } } }),
    filingPayload({
      local: { state: "saved", receipt: { relative_path: "Example Plaza/Example-LOI.docx" } },
      deal: { deal_id: dealId, document_id: docId, href: `/api/engine/documents/${docId}` },
    }),
  ];
  const docFetch: DocFetch = async <T>(path: string, schema: z.ZodType<T>) => {
    assert.equal(path, `/local-filing/${opId}`);
    const next = responses[Math.min(reads, responses.length - 1)];
    reads += 1;
    return schema.parse(next);
  };
  await mount(
    t,
    createElement(LocalFilingCard, {
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
    }),
  );
  assert.equal(reads, 2);
  assert.match(host.textContent ?? "", /Local folder save pending\. Your Mac is preparing the save\./);
  assert.equal(host.querySelector("a[download]"), null);

  await act(async () => t.mock.timers.tick(2500));
  assert.equal(reads, 3);
  assert.doesNotMatch(host.textContent ?? "", /wrong\.docx/);

  await act(async () => t.mock.timers.tick(2500));
  const readsAtTerminal = reads;
  assert.match(host.textContent ?? "", /Saved to Deal/);
  assert.match(host.textContent ?? "", /Saved to local folder · Example Plaza\/Example-LOI\.docx/);

  await act(async () => t.mock.timers.tick(10_000));
  assert.equal(reads, readsAtTerminal);
});

test("LocalFilingCard suppresses review card when pendingApproval matches and allows retryApproval without reviewed", async (t) => {
  const docFetch: DocFetch = async <T>(_path: string, schema: z.ZodType<T>) => schema.parse(filingPayload());
  const { render } = await mount(
    t,
    createElement(LocalFilingCard, {
      id: opId,
      reviewed: false,
      docFetch,
      primaryClass: "v2-btn v2-btn--secondary",
      pendingApproval: approvalId,
    }),
  );
  assert.equal(host.querySelector("section"), null);

  await render(
    createElement(LocalFilingCard, {
      id: opId,
      reviewed: false,
      docFetch,
      primaryClass: "v2-btn v2-btn--secondary",
      retryApproval: approvalId,
    }),
  );
  const confirmBtn = button("Confirm local folder");
  assert.equal(confirmBtn.className, "v2-btn v2-btn--secondary");
  assert.equal(confirmBtn.disabled, false);
  const downloadLink = host.querySelector<HTMLAnchorElement>("a[download]");
  assert.equal(downloadLink?.getAttribute("href"), `/api/engine/doc/local-filing/${opId}/download`);
});

test("LocalFilingCard reuses decision idempotency key on retry, delegates awaitingBoth to onBoth, and handles freshPath retry", async (t) => {
  const decisions: unknown[] = [];
  const retries: unknown[] = [];
  let bothCalls: string[] = [];
  let mode: "local_only" | "both" = "local_only";
  let state: LocalFilingPayload["local"] = { state: "review" };
  let failDecision = true;
  const docFetch: DocFetch = async <T>(path: string, schema: z.ZodType<T>, options?: { body?: object }) => {
    if (path === `/local-filing/${opId}`) return schema.parse(filingPayload({ mode, local: state }));
    if (path === `/approvals/${approvalId}/decision`) {
      decisions.push(options?.body);
      if (failDecision) throw new DocRequestFailed(500, { error: "boom" });
      state = { state: "failed", reason: "target_conflict" };
      return schema.parse({ result: { id: approvalId, decision: "approve" } });
    }
    if (path === `/local-filing/${opId}/retry`) {
      retries.push(options?.body);
      state = { state: "saved", receipt: { relative_path: "Example Plaza/Renamed.docx" } };
      return schema.parse(filingPayload({ mode, local: state }));
    }
    assert.fail(`Unexpected path ${path}`);
  };

  const { render } = await mount(
    t,
    createElement(LocalFilingCard, {
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
      onBoth: async (id) => {
        bothCalls.push(id);
      },
    }),
  );

  await click(button("Confirm local folder"));
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Couldn’t confirm the local save/);

  failDecision = false;
  await click(button("Confirm local folder"));
  assert.equal(decisions.length, 2);
  assert.deepEqual(decisions[1], decisions[0]);
  assert.match(host.textContent ?? "", /A file already has this name\. Choose a new filename\./);

  const retryBtn = button("Retry local save only");
  assert.equal(retryBtn.disabled, true);
  const input = host.querySelector<HTMLInputElement>("input");
  assert.ok(input);
  await edit(input, "   ");
  assert.equal(retryBtn.disabled, true);
  await edit(input, "Renamed.docx");
  assert.equal(retryBtn.disabled, false);
  await click(retryBtn);
  assert.deepEqual(retries, [{ path: "Renamed.docx" }]);
  assert.match(host.textContent ?? "", /Saved to local folder · Example Plaza\/Renamed\.docx/);

  mode = "both";
  state = { state: "review" };
  bothCalls = [];
  await render(
    createElement(LocalFilingCard, {
      key: "both-case",
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
      onBoth: async (id) => {
        bothCalls.push(id);
      },
    }),
  );
  await click(button("Confirm Deal and local folder"));
  assert.deepEqual(bothCalls, [approvalId]);
  assert.equal(decisions.length, 2);
});

test("LocalFilingCard offers onChoosePath for awaitingBoth conflicts and expired approvals", async (t) => {
  const chosen: string[] = [];
  let reason = "claim_superseded";
  const docFetch: DocFetch = async <T>(_path: string, schema: z.ZodType<T>) =>
    schema.parse(filingPayload({ mode: "both", local: { state: "failed", reason } }));

  const { render } = await mount(
    t,
    createElement(LocalFilingCard, {
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
      onChoosePath: (path) => chosen.push(path ?? ""),
    }),
  );
  await click(button("Review local folder again"));
  assert.deepEqual(chosen, ["Example Plaza/Example-LOI.docx"]);

  reason = "path_rejected";
  await render(
    createElement(LocalFilingCard, {
      key: "path-rejected",
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
      onChoosePath: (path) => chosen.push(path ?? ""),
    }),
  );
  await click(button("Choose a new filename"));
  assert.deepEqual(chosen, ["Example Plaza/Example-LOI.docx", "Example Plaza/Example-LOI.docx"]);
});

test("SkillResultCard returns null for an invalid preview_href", async (t) => {
  const artifact: SkillArtifact = {
    kind: "website_preview",
    deal_id: dealId,
    sha256: digestA,
    preview_href: "/api/engine/doc/turns/wrong/skill-artifact/bad",
  };
  await mount(t, createElement(SkillResultCard, baseSkillProps(artifact)));
  assert.equal(host.querySelector("section"), null);
});

test("SkillResultCard verifies website preview digest, injects CSP policy, and gates shortlist photo approval", async (t) => {
  const rawHtml = "<!doctype html><html><body><h1>Example Shortlist</h1></body></html>";
  const renderedDigest = await sha256Hex(rawHtml);
  const flushDigests = trackDigests(t);
  const reviewDigest = digestB;
  const saved: SkillReceipt[] = [];
  const confirmBodies: unknown[] = [];
  let badDigest = true;

  const artifact: SkillArtifact = {
    kind: "website_publish",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    slug: "example-plaza",
    shortlist: true,
  };

  const props = baseSkillProps(artifact, {
    onSaved: (result) => saved.push(result),
    documentRequest: async (path) => {
      assert.equal(path, previewHref(digestA));
      return new Response(rawHtml, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "X-Website-Artifact-Sha256": digestA,
          "X-Website-Preview-Sha256": badDigest ? "0".repeat(64) : renderedDigest,
          "X-Shortlist-Review": reviewDigest,
          "X-Shortlist-Photos": "required",
        },
      });
    },
    docFetch: async <T>(path: string, schema: z.ZodType<T>, options?: { body?: object }) => {
      assert.equal(path, `/turns/${turnId}/confirmation`);
      confirmBodies.push(options?.body);
      return schema.parse({
        result: {
          kind: "website_publish",
          deal_id: dealId,
          client_portal_url: `https://portal.example.test/w/${portalId}`,
        },
      });
    },
  });

  await mount(t, createElement(SkillResultCard, props));
  assert.equal(button("Publish").disabled, true);

  await click(button("Open website preview"));
  await flushDigests();
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Could not open the website preview/);
  assert.equal(button("Retry").getAttribute("aria-expanded"), "false");

  badDigest = false;
  await click(button("Retry"));
  await flushDigests();
  const iframe = host.querySelector<HTMLIFrameElement>("iframe");
  assert.ok(iframe);
  assert.equal(iframe.getAttribute("sandbox"), "");
  assert.match(iframe.srcdoc, /Content-Security-Policy/);
  assert.match(iframe.srcdoc, /default-src 'none'/);
  assert.doesNotMatch(iframe.srcdoc, /<!doctype html>.*<!doctype html>/i);
  assert.equal(button("Close website preview").getAttribute("aria-expanded"), "true");

  const approvePhotos = button("Approve these photos");
  await act(async () => {
    iframe.dispatchEvent(new window.Event("load"));
  });
  assert.equal(approvePhotos.disabled, false);
  assert.equal(button("Publish").disabled, true);

  await click(approvePhotos);
  assert.equal(button("Photos approved").getAttribute("aria-pressed"), "true");
  assert.equal(button("Publish").disabled, false);

  await click(button("Publish"));
  assert.equal(saved.length, 1);
  assert.partialDeepStrictEqual(confirmBodies[0], {
    edits: {
      kind: "website_publish",
      deal_id: dealId,
      sha256: digestA,
      slug: "example-plaza",
      shortlist_review: { digest: reviewDigest, approve_photos: true },
    },
  });
});

test("SkillResultCard downloads and verifies document_template SHA-256, handles 5xx saveUncertain, and resets on 422 refusal", async (t) => {
  const fileText = "Example Word template payload";
  const fileDigest = await sha256Hex(fileText);
  const flushDigests = trackDigests(t);
  const downloads: { href: string; name: string }[] = [];
  const revoked: string[] = [];
  t.mock.method(window.HTMLAnchorElement.prototype, "click", function (this: HTMLAnchorElement) {
    downloads.push({ href: this.href, name: this.download });
  });
  t.mock.method(URL, "createObjectURL", () => "blob:example-template");
  t.mock.method(URL, "revokeObjectURL", (url: string) => revoked.push(url));

  const storage = storageWith();
  const artifact: SkillArtifact = {
    kind: "document_template",
    deal_id: dealId,
    sha256: fileDigest,
    preview_href: previewHref(fileDigest),
    name: "Example-LOI.docx",
    document_kind: "loi",
    template_key: "standard_loi",
    format: "docx",
    unfilled_slots: [{ label: "Tenant Name" }, { label: "Tenant Name" }, { label: "Suite Size" }],
  };

  let mime = "application/octet-stream";
  let payload = fileText;
  let confirmError: Error | null = new DocRequestFailed(503, {});
  const confirmBodies: unknown[] = [];

  await mount(
    t,
    createElement(
      SkillResultCard,
      baseSkillProps(artifact, {
        dealLabel: undefined,
        storage: storage.draft,
        documentRequest: async () => new Response(payload, { status: 200, headers: { "content-type": mime } }),
        docFetch: async <T>(path: string, schema: z.ZodType<T>, options?: { body?: object }) => {
          if (path === `/api/engine/deals/${dealId}`) {
            return schema.parse({ deal_id: dealId, name: "Resolved Example Deal" });
          }
          assert.equal(path, `/turns/${turnId}/confirmation`);
          confirmBodies.push(options?.body);
          if (confirmError) throw confirmError;
          return schema.parse({
            result: {
              kind: "document_template",
              deal_id: dealId,
              document_id: docId,
              href: `/api/engine/documents/${docId}`,
            },
          });
        },
      }),
    ),
  );

  assert.match(host.textContent ?? "", /Resolved Example Deal/);
  assert.deepEqual(
    [...host.querySelectorAll("li")].map((item) => item.textContent),
    ["Tenant Name", "Suite Size"],
  );
  assert.equal(button("Confirm & file").disabled, true);

  await click(button("Download preview"));
  await flushDigests();
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Could not download the preview/);
  assert.equal(downloads.length, 0);

  mime = docxMime;
  payload = "Tampered Word template payload";
  await click(button("Download preview"));
  await flushDigests();
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Could not download the preview/);
  assert.equal(downloads.length, 0);

  payload = fileText;
  await click(button("Download preview"));
  await flushDigests();
  assert.deepEqual(downloads, [{ href: "blob:example-template", name: "Example-LOI.docx" }]);
  assert.deepEqual(revoked, ["blob:example-template"]);
  assert.equal(button("Confirm & file").disabled, false);

  await click(button("Confirm & file"));
  assert.equal(host.querySelector('[role="alert"]')?.textContent, saveUncertainCopy);
  assert.equal(button("Retry filing").disabled, false);
  assert.ok(storage.draft.read().length > 0);

  confirmError = new DocRequestFailed(422, { error: "sha256_mismatch" });
  await click(button("Retry filing"));
  assert.equal(confirmBodies.length, 2);
  assert.deepEqual(confirmBodies[1], confirmBodies[0]);
  assert.equal(host.querySelector('[role="alert"]')?.textContent, "The file changed during upload. Choose it again.");
  assert.equal(storage.draft.read(), "");
  assert.equal(button("Confirm & file").disabled, true);
});

test("SkillResultCard downloads loi_comparison on confirm and opens filed comparison receipt", async (t) => {
  const downloads: { href: string; name: string }[] = [];
  t.mock.method(window.HTMLAnchorElement.prototype, "click", function (this: HTMLAnchorElement) {
    downloads.push({ href: this.href, name: this.download });
  });
  t.mock.method(URL, "createObjectURL", () => "blob:example-workbook");
  t.mock.method(URL, "revokeObjectURL", () => {});

  const saved: SkillReceipt[] = [];
  const artifact: SkillArtifact = {
    kind: "loi_comparison",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    name: "Comparison.xlsx",
    document_kind: "loi_comparison",
  };
  const receipt: SkillReceipt = {
    kind: "loi_comparison",
    deal_id: dealId,
    document_id: docId,
    href: `/api/engine/documents/${docId}`,
  };
  const props = baseSkillProps(artifact, {
    onSaved: (result) => saved.push(result),
    documentRequest: async () => new Response("workbook-bytes", { status: 200 }),
    docFetch: async <T>(_path: string, schema: z.ZodType<T>) => schema.parse({ result: receipt }),
  });

  const { render } = await mount(t, createElement(SkillResultCard, props));
  await click(button("Open comparison workbook"));
  await click(button("File comparison"));
  assert.deepEqual(saved, [receipt]);
  assert.deepEqual(downloads, [
    { href: "blob:example-workbook", name: "Comparison.xlsx" },
    { href: `https://app.example.test/api/engine/documents/${docId}`, name: "Comparison.xlsx" },
  ]);

  await render(createElement(SkillResultCard, { ...props, receipt }));
  assert.equal(host.querySelector("a")?.textContent, "Open filed comparison");
});

test("SkillResultCard confirms presentation_edit, dispatches custom event, and resets on 409 conflict", async (t) => {
  const events: unknown[] = [];
  const listener = (event: Event) => {
    if (event instanceof window.CustomEvent) events.push(event.detail);
  };
  window.addEventListener("doctorcre-presentation-doc-applied", listener);
  t.after(() => window.removeEventListener("doctorcre-presentation-doc-applied", listener));

  const saved: SkillReceipt[] = [];
  const storage = storageWith();
  const artifact: SkillArtifact = {
    kind: "presentation_edit",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    base_revision: 5,
    summary: "Reorder top two suites",
    changes: [
      { op: "setWebsiteOrder", candidateIds: ["c2", "c1"], labels: ["Suite 2", "Suite 1"], movedCandidateIds: ["c2"] },
    ],
    guidance_refs: [],
  };
  const receipt: SkillReceipt = {
    kind: "presentation_edit",
    deal_id: dealId,
    sha256: digestA,
    base_revision: 5,
    revision: 6,
  };
  let failConflict = true;

  const props = baseSkillProps(artifact, {
    storage: storage.draft,
    onSaved: (result) => saved.push(result),
    formatRefusal: () => "Draft revision conflict.",
    docFetch: async <T>(path: string, schema: z.ZodType<T>, options?: { body?: object }) => {
      assert.equal(path, `/turns/${turnId}/confirmation`);
      assert.partialDeepStrictEqual(options?.body, {
        edits: { kind: "presentation_edit", deal_id: dealId, sha256: digestA, base_revision: 5 },
      });
      if (failConflict) throw new DocRequestFailed(409, { error: "version_conflict" });
      return schema.parse({ result: receipt });
    },
  });

  const { render } = await mount(t, createElement(SkillResultCard, props));
  assert.match(host.textContent ?? "", /Reorder top two suites/);
  assert.match(host.textContent ?? "", /Base draft revision 5/);

  await click(button("Apply edit"));
  assert.equal(host.querySelector('[role="alert"]')?.textContent, "Draft revision conflict.");
  assert.equal(storage.draft.read(), "");
  assert.equal(events.length, 0);

  failConflict = false;
  await click(button("Apply edit"));
  assert.deepEqual(saved, [receipt]);
  assert.deepEqual(events, [receipt]);

  await render(createElement(SkillResultCard, { ...props, receipt }));
  assert.match(host.textContent ?? "", /Applied to draft revision 6/);
});

test("SkillResultCard starts local folder review and hands off to LocalFilingCard", async (t) => {
  const fileText = "Local folder test document";
  const fileDigest = await sha256Hex(fileText);
  const flushDigests = trackDigests(t);
  t.mock.method(window.HTMLAnchorElement.prototype, "click", () => {});
  t.mock.method(URL, "createObjectURL", () => "blob:example-local");
  t.mock.method(URL, "revokeObjectURL", () => {});

  const requests: { path: string; body: unknown }[] = [];
  const artifact: SkillArtifact = {
    kind: "document_template",
    deal_id: dealId,
    sha256: fileDigest,
    preview_href: previewHref(fileDigest),
    name: "Example-LOI.docx",
    document_kind: "loi",
    deal_name: "Example Plaza",
    template_key: "standard_loi",
    format: "docx",
    unfilled_slots: [],
  };

  await mount(
    t,
    createElement(
      SkillResultCard,
      baseSkillProps(artifact, {
        macFolder: { status: "ready", link_id: guid(8), canonical_root: "/sync/Brokerage Sync" },
        documentRequest: async () => new Response(fileText, { status: 200, headers: { "content-type": docxMime } }),
        docFetch: async <T>(path: string, schema: z.ZodType<T>, options?: { body?: object }) => {
          requests.push({ path, body: options?.body });
          if (path === `/turns/${turnId}/local-filing`) return schema.parse({ operation_id: opId });
          if (path === `/local-filing/${opId}`) return schema.parse(filingPayload({ mode: "both" }));
          if (path === `/turns/${turnId}/confirmation`) {
            throw new DocRequestFailed(422, { error: "invalid_field_value" });
          }
          assert.fail(`Unexpected path ${path}`);
        },
      }),
    ),
  );

  assert.ok(button("Save to Deal"));
  await click(button("Save to Deal + Local Synced Folder"));
  assert.equal(button("Review local target").disabled, true);

  await click(button("Download preview"));
  await flushDigests();
  assert.equal(button("Review local target").disabled, false);

  const pathInput = host.querySelector<HTMLInputElement>("input");
  assert.ok(pathInput);
  await edit(pathInput, "Subfolder/Example-LOI.docx");
  await click(button("Review local target"));
  assert.deepEqual(requests[0], {
    path: `/turns/${turnId}/local-filing`,
    body: { mode: "both", path: "Subfolder/Example-LOI.docx", sha256: fileDigest },
  });

  await click(button("Confirm Deal and local folder"));
  const confirmReq = requests.find(({ path }) => path === `/turns/${turnId}/confirmation`);
  assert.ok(confirmReq);
  assert.partialDeepStrictEqual(confirmReq, {
    path: `/turns/${turnId}/confirmation`,
    body: {
      edits: { kind: "document_template", deal_id: dealId, sha256: fileDigest, mode: "both", approval_id: approvalId },
    },
  });
  assert.match(
    host.querySelector('[role="alert"]')?.textContent ?? "",
    /Couldn’t save to Deal\. Check the file name and document type, then try again\./,
  );
});

test("LocalFilingCard surfaces deny, retry, load-failure notices and blocked_by_deal copy", async (t) => {
  let mode: "failLoad" | "blocked" | "failed" = "failLoad";
  const docFetch: DocFetch = async <T>(path: string, schema: z.ZodType<T>) => {
    if (mode === "failLoad") throw new DocRequestFailed(500, {});
    if (path === `/local-filing/${opId}`) {
      return schema.parse(
        filingPayload(
          mode === "blocked"
            ? { mode: "both", local: { state: "blocked_by_deal" } }
            : { mode: "local_only", local: { state: "failed", reason: "write_failed" } },
        ),
      );
    }
    throw new DocRequestFailed(500, {});
  };

  const { render } = await mount(
    t,
    createElement(LocalFilingCard, {
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
    }),
  );
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Couldn’t load the local save status.");

  mode = "blocked";
  await render(
    createElement(LocalFilingCard, {
      key: "blocked",
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
    }),
  );
  assert.match(host.textContent ?? "", /Local save blocked because the Deal filing failed\./);
  assert.ok(button("Retry Deal and local folder"));
  await click(button("Decline local save"));
  assert.equal(host.querySelector('[role="alert"]')?.textContent, "Couldn’t decline the local save. Try again.");

  mode = "failed";
  await render(
    createElement(LocalFilingCard, {
      key: "failed",
      id: opId,
      reviewed: true,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
    }),
  );
  await click(button("Retry local save only"));
  assert.equal(host.querySelector('[role="alert"]')?.textContent, "Couldn’t retry the local save.");
});

test("SkillResultCard omits submit form for website_preview and supports Decline on document_template", async (t) => {
  const previewArtifact: SkillArtifact = {
    kind: "website_preview",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
  };
  const { render } = await mount(t, createElement(SkillResultCard, baseSkillProps(previewArtifact)));
  assert.equal(host.querySelector("form"), null);

  const storage = storageWith();
  const templateArtifact: SkillArtifact = {
    kind: "document_template",
    deal_id: dealId,
    sha256: digestA,
    preview_href: previewHref(digestA),
    name: "Example-LOI.docx",
    document_kind: "loi",
    template_key: "standard_loi",
    format: "docx",
    unfilled_slots: [],
  };
  await render(
    createElement(SkillResultCard, {
      key: "decline-template",
      ...baseSkillProps(templateArtifact, {
        dealLabel: undefined,
        storage: storage.draft,
        docFetch: async () => {
          throw new DocRequestFailed(404, {});
        },
      }),
    }),
  );
  assert.match(host.textContent ?? "", /Destination deal unavailable/);
  await click(button("Decline"));
  assert.equal(storage.draft.read(), "declined");
  assert.match(host.textContent ?? "", /Dismissed in this tab/);
});
