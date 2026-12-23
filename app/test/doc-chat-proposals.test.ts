import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { z } from "zod";

type TextDraft = { read(): string; write(text: string): void };

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type RecordKind = "deal" | "lead" | "client" | "email";
type RecordRef = { kind: RecordKind; id: string };
type AnswerSource = {
  ref: RecordRef | { kind: "reply_draft" | "contact" | "vendor"; id: string };
  label: string;
  href: string;
  version?: number;
};

type PreferenceProposal = {
  kind: "preference";
  key: string;
  label: string;
  scope: "personal" | "team";
  value: string | null;
  value_label: string;
};

type SavePlan = {
  kind: "save_plan";
  lines: Array<
    | {
        kind: "new_deal";
        line_id: string;
        client: { ref: { kind: "client"; id: string }; label: string; href: string };
        fields: { name: string; owner: string; phase: string; kind?: string | null; reason?: string | null };
      }
    | {
        kind: "requirement_email";
        line_id: string;
        target: { line_id: string } | { ref: { kind: "deal"; id: string }; label: string; href: string };
        fields: { recipients: string[]; subject: string; body: string };
      }
  >;
};

type Proposal =
  | PreferenceProposal
  | SavePlan
  | { kind: "note"; target: AnswerSource; text: string }
  | { kind: "next_step"; target: AnswerSource; what: string; due_on: string | null }
  | { kind: "reply_draft"; target: AnswerSource; subject: string; body: string }
  | {
      kind: "reply_revision";
      target: { ref: { kind: "reply_draft"; id: string }; label: string; href: string; version: number };
      subject?: string;
      body?: string;
    };

type SavePlanReceipt = {
  kind: "save_plan";
  lines: Array<
    | {
        line_id: string;
        status: "applied";
        idempotency_key: string;
        result:
          | {
              kind: "new_deal";
              id: string;
              deal_id: string;
              href: string;
              fields?: { name: string; owner: string; phase: string; kind?: string | null; reason?: string | null };
            }
          | { kind: "requirement_email"; id: string; deal_id: string; href: string };
      }
    | { line_id: string; status: "failed"; error: string }
    | { line_id: string; status: "blocked" | "skipped" }
  >;
};

type Confirmation =
  | SavePlanReceipt
  | { kind: "preference" }
  | { kind: "note" | "next_step"; id: string; href: string }
  | { kind: "reply_draft"; id: string; href: string; existing: boolean }
  | { kind: "reply_revision"; id: string; href: string; version: number };

type EmailSkill =
  | { kind: "deal"; id: string; skill: "requirement_email" }
  | { kind: "lead"; id: string; skill: "lead_outreach" }
  | { kind: "vendor"; id: string; skill: "vendor_outreach" };

type EmailDraft = {
  unavailable?: true;
  id: string;
  conversation_id: string;
  target_kind: "deal" | "lead" | "vendor";
  target_id: string;
  version: number;
  approved: boolean;
  cc?: string | null;
  recipients: string[];
  subject: string;
  body: string;
  copies: Array<{
    recipient: string;
    draft_id: string;
    version: number;
    attempt_id: string | null;
    outcome: "confirmed_sent" | "pending" | "failed";
    retry_eligible: boolean;
  }>;
};

type VendorOutreachSession = {
  skill: "vendor_outreach";
  title: string;
  record: { ref: { kind: "vendor"; id: string }; label: string };
  conversation_id: string | null;
  hold_reason: string | null;
  eligible_contacts: Array<{ contact_id: string; name: string; email: string }>;
};

type Turn = {
  id: string;
  position: number;
  created_at: string;
  question: string;
  idempotency_key: string;
  context: EmailSkill | null;
  draft_review: null;
  state: "answered";
  answer: {
    kind: "answer";
    text: string | null;
    sources: AnswerSource[];
    proposal: Proposal | null;
    visuals: never[];
  } | null;
  confirmation: Confirmation | null;
  email_draft?: EmailDraft | null;
  waiting_reason: string | null;
};

type ProposalNotice = {
  text: string;
  fields?: string[];
  link?: { href: string; label: string } | undefined;
  requiresReview?: boolean;
};

type ProposalsModule = {
  draftChangeText: { changed: string; gone: string };
  saveUncertain: string;
  keptSavedDraft(result: Confirmation): boolean;
  preferenceSummary(suggestion: PreferenceProposal): string;
  readProposalDraft(storage: TextDraft, suggestion: Proposal): unknown;
  proposalRefusal(error: Error, draftId?: string): ProposalNotice;
  turnEmailTarget(turn: Turn, draft: EmailDraft): { label: string | undefined; revision: EmailSkill | undefined };
  SavedProposal: ComponentType<{
    result: Confirmation;
    suggestion: Proposal;
    turnId: string;
    docFetch: DocFetch;
  }>;
  TurnEmailCard: ComponentType<{
    turn: Turn;
    conversationId: string;
    vendorOutreach: VendorOutreachSession | undefined;
    storage: (field: "doc-email-action", id: string) => TextDraft;
    disabled: boolean;
    docFetch: DocFetch;
    primaryClass: string;
    onRevise: (draft: EmailDraft, context: EmailSkill) => void;
    onOutreachRefused: () => void;
  }>;
  ProposalEditor: ComponentType<{
    turnId: string;
    suggestion: Proposal;
    storage: TextDraft;
    docFetch: DocFetch;
    primaryClass: string;
    embedded: boolean;
    onSaved: (result: Confirmation) => void;
    onAccessRefused: () => void;
    onNavigate?: (href: string) => void;
  }>;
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
Object.assign(globalThis, {
  window,
  document: window.document,
  location: window.location,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import("react-dom/client");
const require = createRequire(import.meta.url);
const {
  draftChangeText,
  keptSavedDraft,
  preferenceSummary,
  ProposalEditor,
  proposalRefusal,
  readProposalDraft,
  SavedProposal,
  saveUncertain,
  TurnEmailCard,
  turnEmailTarget,
}: ProposalsModule = require("../src/ui/doc-chat-proposals.tsx");
const { DocRequestFailed }: { DocRequestFailed: new (status: number, payload: unknown, retryAfter?: string) => Error } =
  await import(new URL("doc-email-card.tsx", uiSource).href);

test.after(() => {
  window.close();
  hook.deregister();
});

const host = window.document.createElement("main");
window.document.body.append(host);

const guid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const turnId = guid(1);
const conversationId = guid(2);
const dealId = guid(3);
const draftId = guid(4);
const stepId = guid(5);
const clientId = guid(6);
const vendorId = guid(7);
const leadId = guid(8);
const keyA = guid(9);
const rewriteId = guid(10);
const emailId = guid(11);
const freshReviewHref = `/inbox/card/reply_draft%3A${draftId}`;

const dealTarget = {
  ref: { kind: "deal" as const, id: dealId },
  label: "Example Plaza Lease",
  href: `/deals?deal=${dealId}`,
};
const emailTarget = {
  ref: { kind: "email" as const, id: emailId },
  label: "Example Plaza inquiry",
  href: `/inbox?email=${emailId}`,
};
const revisionTarget = {
  ref: { kind: "reply_draft" as const, id: draftId },
  label: "Example Plaza reply",
  href: freshReviewHref,
  version: 2,
};

const samplePreference: PreferenceProposal = {
  kind: "preference",
  key: "reply_tone",
  label: "Reply tone",
  scope: "personal",
  value: "brief",
  value_label: "Brief",
};

const sampleNote: Extract<Proposal, { kind: "note" }> = {
  kind: "note",
  target: dealTarget,
  text: "Initial example note.",
};

const sampleNextStep: Extract<Proposal, { kind: "next_step" }> = {
  kind: "next_step",
  target: dealTarget,
  what: "Send example LOI",
  due_on: "2026-12-30",
};

const sampleReplyDraft: Extract<Proposal, { kind: "reply_draft" }> = {
  kind: "reply_draft",
  target: emailTarget,
  subject: "Re: Example Plaza",
  body: "Thanks for sending the example package.",
};

const sampleReplyRevision: Extract<Proposal, { kind: "reply_revision" }> = {
  kind: "reply_revision",
  target: revisionTarget,
  subject: "Updated example subject",
  body: "Updated example reply body.",
};

const samplePlan: SavePlan = {
  kind: "save_plan",
  lines: [
    {
      kind: "new_deal",
      line_id: "new-deal",
      client: {
        ref: { kind: "client", id: clientId },
        label: "Example Dental Group",
        href: `/clients?client=${clientId}`,
      },
      fields: { name: "Example North Clinic", owner: "joe", phase: "research", kind: "lease" },
    },
    {
      kind: "requirement_email",
      line_id: "req-email",
      target: { line_id: "new-deal" },
      fields: {
        recipients: ["broker@example.test"],
        subject: "Example clinic requirements",
        body: "Looking for 3,200 SF in Example City.",
      },
    },
  ],
};

function samplePlanReceipt(overrides: Partial<SavePlanReceipt> = {}): SavePlanReceipt {
  return {
    kind: "save_plan",
    lines: [
      {
        line_id: "new-deal",
        status: "applied",
        idempotency_key: keyA,
        result: {
          kind: "new_deal",
          id: dealId,
          deal_id: dealId,
          href: `/deals?deal=${dealId}`,
          fields: { name: "Committed North Clinic", owner: "joe", phase: "research", kind: "lease" },
        },
      },
      {
        line_id: "req-email",
        status: "applied",
        idempotency_key: keyA,
        result: {
          kind: "requirement_email",
          id: draftId,
          deal_id: dealId,
          href: `/deals?deal=${dealId}`,
        },
      },
    ],
    ...overrides,
  };
}

function sampleEmailDraft(overrides: Partial<EmailDraft> = {}): EmailDraft {
  return {
    id: draftId,
    conversation_id: conversationId,
    target_kind: "deal",
    target_id: dealId,
    version: 1,
    approved: false,
    cc: "joe@example.test",
    recipients: ["broker@example.test"],
    subject: "Example clinic requirements",
    body: "Looking for 3,200 SF.",
    copies: [],
    ...overrides,
  };
}

function sampleTurn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: turnId,
    position: 1,
    created_at: "2026-12-22T12:00:00Z",
    question: "Draft the example requirements email.",
    idempotency_key: keyA,
    context: null,
    draft_review: null,
    state: "answered",
    answer: {
      kind: "answer",
      text: "Here is the draft.",
      sources: [],
      proposal: null,
      visuals: [],
    },
    confirmation: null,
    waiting_reason: null,
    ...overrides,
  };
}

function storageWith(initial = "") {
  let value = initial;
  const writes: string[] = [];
  return {
    writes,
    readValue: () => value,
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
  const container = window.document.createElement("div");
  host.append(container);
  const root = createRoot(container);
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(() => root.unmount());
    container.remove();
  };
  t.after(unmount);
  const render = (element: ReactElement) => act(async () => root.render(element));
  await render(child);
  return { container, render, unmount };
}

function button(name: string, scope: ParentNode) {
  const match = [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);
  assert.ok(match, `Missing button ${name}`);
  return match;
}

function click(target: HTMLElement) {
  return act(async () => target.click());
}

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  assert.ok(setter);
  return act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    field.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const unexpectedFetch: DocFetch = async (path) => {
  assert.fail(`Unexpected Doc request ${path}`);
};

test("keptSavedDraft identifies existing reply drafts only", () => {
  assert.equal(keptSavedDraft({ kind: "reply_draft", id: draftId, href: "/inbox", existing: true }), true);
  assert.equal(keptSavedDraft({ kind: "reply_draft", id: draftId, href: "/inbox", existing: false }), false);
  assert.equal(keptSavedDraft({ kind: "note", id: draftId, href: "/deals" }), false);
  assert.equal(keptSavedDraft({ kind: "preference" }), false);
});

test("preferenceSummary formats team and personal preference labels", () => {
  assert.equal(preferenceSummary(samplePreference), "Reply tone · Brief · Personal");
  assert.equal(
    preferenceSummary({ ...samplePreference, scope: "team", value: null, value_label: "Standard" }),
    "Reply tone · Standard · Team",
  );
});

test("readProposalDraft returns parsed defaults and honors valid stored drafts while ignoring corrupt storage", () => {
  assert.deepEqual(readProposalDraft(storageWith().draft, samplePreference), {
    edits: { kind: "preference" },
  });
  assert.deepEqual(readProposalDraft(storageWith().draft, sampleNote), {
    edits: { text: "Initial example note." },
  });
  assert.deepEqual(readProposalDraft(storageWith().draft, sampleNextStep), {
    edits: { what: "Send example LOI", due_on: "2026-12-30" },
  });
  assert.deepEqual(readProposalDraft(storageWith().draft, samplePlan), {
    edits: {
      lines: [
        { line_id: "new-deal", selected: true },
        { line_id: "req-email", selected: true },
      ],
    },
  });

  const defaultReply = readProposalDraft(storageWith().draft, sampleReplyDraft);
  assert.deepEqual(defaultReply, {
    edits: {
      subject: "Re: Example Plaza",
      body: "Thanks for sending the example package.",
      provenance: { kind: "unchanged" },
    },
  });

  const storedReply = storageWith(
    JSON.stringify({
      idempotency_key: keyA,
      edits: { subject: "Edited subject", body: "Edited body", rewrite_id: rewriteId },
    }),
  );
  assert.deepEqual(readProposalDraft(storedReply.draft, sampleReplyDraft), {
    idempotency_key: keyA,
    edits: {
      subject: "Edited subject",
      body: "Edited body",
      provenance: { kind: "rewrite", rewriteId },
    },
  });

  const storedManual = storageWith(
    JSON.stringify({
      edits: { subject: "Manual subject", body: "Manual body", rewrite_id: null },
    }),
  );
  assert.deepEqual(readProposalDraft(storedManual.draft, sampleReplyDraft), {
    edits: {
      subject: "Manual subject",
      body: "Manual body",
      provenance: { kind: "manual" },
    },
  });

  const storedRevision = storageWith(
    JSON.stringify({
      edits: { body: "Only revised body", rewrite_id: rewriteId },
    }),
  );
  assert.deepEqual(readProposalDraft(storedRevision.draft, sampleReplyRevision), {
    edits: {
      body: "Only revised body",
      provenance: { kind: "rewrite", rewriteId },
    },
  });

  assert.deepEqual(readProposalDraft(storageWith("{not-json").draft, sampleNote), {
    edits: { text: "Initial example note." },
  });
  assert.deepEqual(readProposalDraft(storageWith(JSON.stringify({ edits: { wrong: 123 } })).draft, sampleNote), {
    edits: { text: "Initial example note." },
  });
});

test("proposalRefusal maps conflicts, field validation, 404, refusal codes, and fallback", () => {
  assert.deepEqual(proposalRefusal(new DocRequestFailed(409, { error: "version_conflict" }), draftId), {
    text: draftChangeText.changed,
    link: { href: freshReviewHref, label: "Open fresh review" },
    requiresReview: true,
  });
  assert.deepEqual(proposalRefusal(new DocRequestFailed(409, { error: "draft_changed" }), draftId), {
    text: draftChangeText.gone,
    link: { href: freshReviewHref, label: "Open fresh review" },
    requiresReview: true,
  });
  assert.deepEqual(proposalRefusal(new DocRequestFailed(409, { error: "version_conflict" })), {
    text: "Doc couldn’t save this. Check your edits and try again.",
  });

  assert.deepEqual(proposalRefusal(new DocRequestFailed(400, { error: "invalid", fields: ["subject", "body"] })), {
    text: "Keep the subject under 998 characters. Enter a reply.",
    fields: ["subject", "body"],
  });
  assert.deepEqual(
    proposalRefusal(new DocRequestFailed(400, { error: "invalid", fields: ["text", "what", "due_on"] })),
    {
      text: "Enter the note. Enter the next step. Choose a valid due date.",
      fields: ["text", "what", "due_on"],
    },
  );
  assert.deepEqual(
    proposalRefusal(new DocRequestFailed(400, { error: "invalid", fields: ["subject", "unknown_field"] })),
    {
      text: "Doc couldn’t save this. Check your edits and try again.",
    },
  );

  assert.deepEqual(proposalRefusal(new DocRequestFailed(404, { error: "not_found" })), {
    text: "This record is no longer available.",
  });

  assert.deepEqual(
    proposalRefusal(
      new DocRequestFailed(409, {
        error: "open_step_exists",
        href: `/deals?deal=${dealId}`,
        next_step_id: stepId,
      }),
    ),
    {
      text: "You already have an open next step on this record.",
      link: { href: `/deals?deal=${dealId}`, label: "Open existing next step" },
    },
  );
  assert.deepEqual(
    proposalRefusal(
      new DocRequestFailed(409, {
        error: "open_step_exists",
        href: `/deals?deal=${dealId}`,
      }),
    ),
    {
      text: "You already have an open next step on this record.",
      link: { href: `/deals?deal=${dealId}`, label: "Open record" },
    },
  );
  assert.deepEqual(
    proposalRefusal(
      new DocRequestFailed(409, {
        error: "open_step_exists",
        href: "https://evil.example/phish",
      }),
    ),
    {
      text: "You already have an open next step on this record.",
      link: undefined,
    },
  );

  assert.deepEqual(proposalRefusal(new DocRequestFailed(409, { error: "guidance_changed" })), {
    text: "The guidance for this task changed. Ask Doc for a fresh proposal.",
  });
  assert.deepEqual(proposalRefusal(new DocRequestFailed(409, { error: "target_changed" })), {
    text: "This record has changed. Open the record or ask Doc again.",
  });
  assert.deepEqual(proposalRefusal(new DocRequestFailed(409, { error: "already_confirmed" })), {
    text: "Reload this chat to check whether this suggestion was saved.",
  });
  assert.deepEqual(proposalRefusal(new DocRequestFailed(409, { error: "key_reuse" })), {
    text: "Reload this chat to check whether this suggestion was saved.",
  });
  assert.deepEqual(proposalRefusal(new DocRequestFailed(422, { error: "unexpected" })), {
    text: "Doc couldn’t save this. Check your edits and try again.",
  });
});

test("turnEmailTarget resolves saved plan requirement email target and falls back to turn sources and context", () => {
  const planTurn = sampleTurn({
    answer: {
      kind: "answer",
      text: "Plan ready.",
      sources: [],
      proposal: samplePlan,
      visuals: [],
    },
    confirmation: samplePlanReceipt(),
  });
  assert.deepEqual(turnEmailTarget(planTurn, sampleEmailDraft()), {
    label: "Committed North Clinic",
    revision: { kind: "deal", id: dealId, skill: "requirement_email" },
  });

  const leadTurn = sampleTurn({
    context: { kind: "lead", id: leadId, skill: "lead_outreach" },
    answer: {
      kind: "answer",
      text: "Lead outreach ready.",
      sources: [{ ref: { kind: "lead", id: leadId }, label: "Example Lead Clinic", href: `/leads?lead=${leadId}` }],
      proposal: null,
      visuals: [],
    },
  });
  assert.deepEqual(turnEmailTarget(leadTurn, sampleEmailDraft({ target_kind: "lead", target_id: leadId })), {
    label: "Example Lead Clinic",
    revision: { kind: "lead", id: leadId, skill: "lead_outreach" },
  });
  assert.deepEqual(turnEmailTarget(leadTurn, sampleEmailDraft({ target_kind: "vendor", target_id: vendorId })), {
    label: undefined,
    revision: undefined,
  });
});

test("SavedProposal renders preference, note, next_step, reply_draft (new vs existing), reply_revision, and save_plan", () => {
  const prefHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "preference" },
      suggestion: samplePreference,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(prefHtml, /Saved preference · Reply tone · Brief · Personal/);

  const resetPrefHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "preference" },
      suggestion: { ...samplePreference, value: null, value_label: "Default" },
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(resetPrefHtml, /Restored default · Reply tone · Default · Personal/);

  const noteHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "note", id: guid(20), href: `/deals?deal=${dealId}` },
      suggestion: sampleNote,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(noteHtml, /Saved note on/);
  assert.match(noteHtml, new RegExp(`href="/deals\\?deal=${dealId}"`));
  assert.match(noteHtml, /Example Plaza Lease/);

  const stepHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "next_step", id: stepId, href: "https://evil.example/bad" },
      suggestion: sampleNextStep,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(stepHtml, /Saved next step on Example Plaza Lease/);
  assert.doesNotMatch(stepHtml, /<a\b/);

  const existingReplyHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "reply_draft", id: draftId, href: freshReviewHref, existing: true },
      suggestion: sampleReplyDraft,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(existingReplyHtml, /Opened your saved draft\. Doc’s new wording wasn’t used\./);
  assert.match(existingReplyHtml, /Open reply review/);

  const newReplyHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "reply_draft", id: draftId, href: freshReviewHref, existing: false },
      suggestion: sampleReplyDraft,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(newReplyHtml, /Saved reply to/);
  assert.match(newReplyHtml, /Example Plaza inquiry/);

  const revisionHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "reply_revision", id: draftId, href: freshReviewHref, version: 3 },
      suggestion: sampleReplyRevision,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(revisionHtml, /Saved revision of/);
  assert.match(revisionHtml, /Example Plaza reply/);

  const planHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: samplePlanReceipt(),
      suggestion: samplePlan,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.match(planHtml, /aria-label="Save results"/);
  assert.match(planHtml, /Committed North Clinic/);

  const mismatchedHtml = renderToStaticMarkup(
    createElement(SavedProposal, {
      result: { kind: "note", id: guid(21), href: "/deals" },
      suggestion: sampleNextStep,
      turnId,
      docFetch: unexpectedFetch,
    }),
  );
  assert.equal(mismatchedHtml, "");
});

test("TurnEmailCard loads saved plan email drafts, handles retry after invalid readback, and aborts on unmount", async (t) => {
  const planTurn = sampleTurn({
    answer: {
      kind: "answer",
      text: "Saved plan.",
      sources: [],
      proposal: samplePlan,
      visuals: [],
    },
    confirmation: samplePlanReceipt(),
  });

  const firstLoad = Promise.withResolvers<EmailDraft>();
  const secondLoad = Promise.withResolvers<EmailDraft>();
  const calls: Array<{ path: string; boundRead: boolean | undefined; signal: AbortSignal | undefined }> = [];
  const docFetch: DocFetch = async (path, schema, options) => {
    calls.push({ path, boundRead: options?.boundRead, signal: options?.signal });
    const raw = await (calls.length === 1 ? firstLoad.promise : secondLoad.promise);
    return schema.parse(raw);
  };

  const first = await mount(
    t,
    createElement(TurnEmailCard, {
      turn: planTurn,
      conversationId,
      vendorOutreach: undefined,
      storage: () => storageWith().draft,
      disabled: false,
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
      onRevise() {},
      onOutreachRefused() {},
    }),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.path, `/email-drafts/${turnId}`);
  assert.equal(calls[0]?.boundRead, true);
  assert.equal(calls[0]?.signal?.aborted, false);

  await act(async () => {
    firstLoad.resolve(sampleEmailDraft({ target_id: guid(99) }));
    await firstLoad.promise;
  });
  assert.match(first.container.textContent ?? "", /Doc couldn’t open the saved email draft\./);

  await click(button("Retry loading email draft", first.container));
  assert.equal(calls.length, 2);

  await act(async () => {
    secondLoad.resolve(sampleEmailDraft());
    await secondLoad.promise;
  });
  assert.match(first.container.textContent ?? "", /Committed North Clinic/);
  assert.ok(button("Ask Doc to revise", first.container));
  await first.unmount();

  const pendingLoad = Promise.withResolvers<EmailDraft>();
  let abortSignal: AbortSignal | undefined;
  const second = await mount(
    t,
    createElement(TurnEmailCard, {
      turn: planTurn,
      conversationId,
      vendorOutreach: undefined,
      storage: () => storageWith().draft,
      disabled: false,
      docFetch: async (_path, schema, options) => {
        abortSignal = options?.signal;
        return schema.parse(await pendingLoad.promise);
      },
      primaryClass: "v2-btn v2-btn--primary",
      onRevise() {},
      onOutreachRefused() {},
    }),
  );
  assert.equal(abortSignal?.aborted, false);
  await second.unmount();
  assert.equal(abortSignal?.aborted, true);
  pendingLoad.reject(Error("aborted"));
  await pendingLoad.promise.catch(() => {});
});

test("TurnEmailCard renders unavailable state, guards conversation_id, and wires onRevise and onOutreachRefused", async (t) => {
  const mismatch = await mount(
    t,
    createElement(TurnEmailCard, {
      turn: sampleTurn({ email_draft: sampleEmailDraft({ conversation_id: guid(77) }) }),
      conversationId,
      vendorOutreach: undefined,
      storage: () => storageWith().draft,
      disabled: false,
      docFetch: unexpectedFetch,
      primaryClass: "v2-btn v2-btn--primary",
      onRevise() {},
      onOutreachRefused() {},
    }),
  );
  assert.equal(mismatch.container.textContent, "");
  await mismatch.unmount();

  const unavailable = await mount(
    t,
    createElement(TurnEmailCard, {
      turn: sampleTurn({
        email_draft: sampleEmailDraft({
          unavailable: true,
          subject: "Stale example subject",
          body: "Stale example body",
        }),
      }),
      conversationId,
      vendorOutreach: undefined,
      storage: () => storageWith().draft,
      disabled: false,
      docFetch: unexpectedFetch,
      primaryClass: "v2-btn v2-btn--primary",
      onRevise() {},
      onOutreachRefused() {},
    }),
  );
  const review = unavailable.container.querySelector('section[aria-label="Email needs review"]');
  assert.ok(review);
  assert.match(review.textContent ?? "", /The source changed\. Review the evidence before sending\./);
  assert.match(review.textContent ?? "", /Stale example subject/);
  assert.match(review.textContent ?? "", /Stale example body/);
  await unavailable.unmount();

  const vendorDraft = sampleEmailDraft({ target_kind: "vendor", target_id: vendorId });
  const vendorOutreach: VendorOutreachSession = {
    skill: "vendor_outreach",
    title: "Example Vendor",
    record: { ref: { kind: "vendor", id: vendorId }, label: "Example Vendor" },
    conversation_id: conversationId,
    hold_reason: null,
    eligible_contacts: [{ contact_id: guid(12), email: "broker@example.test", name: "Example Contact" }],
  };
  const revised: Array<{ draft: EmailDraft; context: EmailSkill }> = [];
  let outreachRefused = 0;

  const active = await mount(
    t,
    createElement(TurnEmailCard, {
      turn: sampleTurn({
        context: { kind: "vendor", id: vendorId, skill: "vendor_outreach" },
        email_draft: vendorDraft,
      }),
      conversationId,
      vendorOutreach,
      storage: () => storageWith().draft,
      disabled: false,
      docFetch: async () => {
        throw new DocRequestFailed(409, { error: "vendor_outreach_blocked" });
      },
      primaryClass: "v2-btn v2-btn--secondary",
      onRevise(card, context) {
        revised.push({ draft: card, context });
      },
      onOutreachRefused() {
        outreachRefused += 1;
      },
    }),
  );

  assert.equal(button("Approve and send", active.container).className, "v2-btn v2-btn--secondary");
  await click(button("Ask Doc to revise", active.container));
  assert.equal(revised.length, 1);
  assert.equal(revised[0]?.draft.id, draftId);
  assert.deepEqual(revised[0]?.context, { kind: "vendor", id: vendorId, skill: "vendor_outreach" });

  await click(button("Approve and send", active.container));
  assert.equal(outreachRefused, 1);
});

test("ProposalEditor edits fields, persists drafts, defers with Not now, and reuses idempotency_key on uncertain save", async (t) => {
  const store = storageWith();
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const saved: Confirmation[] = [];
  let attempt = 0;

  const { container } = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleNextStep,
      storage: store.draft,
      docFetch: async (path, schema, options) => {
        attempt += 1;
        const body = isObjectRecord(options?.body) ? options.body : {};
        requests.push({ path, body });
        if (attempt === 1) throw new DocRequestFailed(503, { error: "unavailable" });
        return schema.parse({ result: { kind: "next_step", id: stepId, href: `/deals?deal=${dealId}` } });
      },
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved(result) {
        saved.push(result);
      },
      onAccessRefused() {
        assert.fail("Unexpected onAccessRefused");
      },
    }),
  );

  const stepBox = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Next step"]');
  const dateInput = container.querySelector<HTMLInputElement>('input[aria-label="Due date"]');
  assert.ok(stepBox && dateInput);
  assert.equal(stepBox.value, "Send example LOI");
  assert.equal(dateInput.value, "2026-12-30");

  await setFieldValue(stepBox, "Confirm example LOI terms");
  await setFieldValue(dateInput, "2027-01-15");
  assert.deepEqual(JSON.parse(store.readValue()), {
    edits: { what: "Confirm example LOI terms", due_on: "2027-01-15" },
  });

  await click(button("Not now", container));
  assert.match(container.textContent ?? "", /Not now · Next step on Example Plaza Lease/);
  await click(button("Review", container));
  assert.ok(container.querySelector('textarea[aria-label="Next step"]'));

  await click(button("Confirm", container));
  assert.equal(requests.length, 1);
  const firstKey = requests[0]?.body.idempotency_key;
  assert.equal(typeof firstKey, "string");
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", new RegExp(saveUncertain));
  assert.equal(container.querySelector("fieldset")?.disabled, true);
  assert.ok(button("Retry save", container));
  assert.equal(JSON.parse(store.readValue()).idempotency_key, firstKey);

  await click(button("Retry save", container));
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.body.idempotency_key, firstKey);
  assert.deepEqual(requests[1]?.body.edits, { what: "Confirm example LOI terms", due_on: "2027-01-15" });
  assert.equal(store.readValue(), "");
  assert.deepEqual(saved, [{ kind: "next_step", id: stepId, href: `/deals?deal=${dealId}` }]);
});

test("ProposalEditor blocks blank reply, handles 4xx refusals and 404 access refused, and enforces redirect rules", async (t) => {
  const store = storageWith();
  const navigated: string[] = [];
  let accessRefused = 0;

  const blank = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyDraft,
      storage: store.draft,
      docFetch: unexpectedFetch,
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
      onNavigate(href) {
        navigated.push(href);
      },
    }),
  );
  const replyBox = blank.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]');
  assert.ok(replyBox);
  await setFieldValue(replyBox, "   ");
  await click(button("Confirm", blank.container));
  assert.match(blank.container.querySelector('[role="alert"]')?.textContent ?? "", /Enter a reply\./);
  await blank.unmount();

  const refused = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyDraft,
      storage: store.draft,
      docFetch: async () => {
        throw new DocRequestFailed(404, { error: "not_found" });
      },
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {
        accessRefused += 1;
      },
    }),
  );
  const replyBox2 = refused.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]');
  assert.ok(replyBox2);
  await setFieldValue(replyBox2, "Non-empty reply");
  await click(button("Confirm", refused.container));
  assert.equal(accessRefused, 1);
  assert.equal(store.readValue(), "");
  await refused.unmount();

  const revStore = storageWith();
  const conflicted = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyRevision,
      storage: revStore.draft,
      docFetch: async () => {
        throw new DocRequestFailed(409, { error: "version_conflict" });
      },
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
    }),
  );
  await click(button("Confirm", conflicted.container));
  assert.equal(JSON.parse(revStore.readValue()).idempotency_key, undefined);
  assert.match(
    conflicted.container.querySelector('[role="alert"]')?.textContent ?? "",
    /This draft has a newer revision\./,
  );
  assert.ok(conflicted.container.querySelector(`a[href="${freshReviewHref}"]`));
  assert.equal(button("Confirm", conflicted.container).disabled, true);
  await conflicted.unmount();

  const savedResults: Confirmation[] = [];
  const embeddedDiffPath = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyDraft,
      storage: storageWith().draft,
      docFetch: async (_path, schema) =>
        schema.parse({
          result: { kind: "reply_draft", id: draftId, href: freshReviewHref, existing: false },
        }),
      primaryClass: "v2-btn v2-btn--primary",
      embedded: true,
      onSaved(result) {
        savedResults.push(result);
      },
      onAccessRefused() {},
      onNavigate(href) {
        navigated.push(href);
      },
    }),
  );
  await click(button("Confirm", embeddedDiffPath.container));
  assert.equal(savedResults.length, 1);
  assert.equal(navigated.length, 0);
  await embeddedDiffPath.unmount();

  const nonEmbedded = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyDraft,
      storage: storageWith().draft,
      docFetch: async (_path, schema) =>
        schema.parse({
          result: { kind: "reply_draft", id: draftId, href: freshReviewHref, existing: false },
        }),
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
      onNavigate(href) {
        navigated.push(href);
      },
    }),
  );
  await click(button("Confirm", nonEmbedded.container));
  assert.deepEqual(navigated, [freshReviewHref]);
  await nonEmbedded.unmount();

  const keptExisting = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyDraft,
      storage: storageWith().draft,
      docFetch: async (_path, schema) =>
        schema.parse({
          result: { kind: "reply_draft", id: draftId, href: freshReviewHref, existing: true },
        }),
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
      onNavigate(href) {
        navigated.push(href);
      },
    }),
  );
  await click(button("Confirm", keptExisting.container));
  assert.deepEqual(navigated, [freshReviewHref]);
  await keptExisting.unmount();

  const embeddedSamePath = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyRevision,
      storage: storageWith().draft,
      docFetch: async (_path, schema) =>
        schema.parse({
          result: { kind: "reply_revision", id: draftId, href: `/doc-chats?draft=${draftId}`, version: 3 },
        }),
      primaryClass: "v2-btn v2-btn--primary",
      embedded: true,
      onSaved() {},
      onAccessRefused() {},
      onNavigate(href) {
        navigated.push(href);
      },
    }),
  );
  await click(button("Confirm", embeddedSamePath.container));
  assert.deepEqual(navigated, [freshReviewHref, `/doc-chats?draft=${draftId}`]);
  await embeddedSamePath.unmount();

  // 429 is treated as uncertain (keeps idempotency_key) rather than a permanent 4xx refusal.
  const rateLimitedStore = storageWith();
  const rateLimited = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleNote,
      storage: rateLimitedStore.draft,
      docFetch: async () => {
        throw new DocRequestFailed(429, { error: "rate_limited" });
      },
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
    }),
  );
  const noteBox = rateLimited.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]');
  assert.ok(noteBox);
  await setFieldValue(noteBox, "Updated example note");
  await click(button("Confirm", rateLimited.container));
  assert.equal(typeof JSON.parse(rateLimitedStore.readValue()).idempotency_key, "string");
  assert.match(rateLimited.container.querySelector('[role="alert"]')?.textContent ?? "", new RegExp(saveUncertain));
  await rateLimited.unmount();

  // reply_revision receipt with a different draft ID is rejected as uncertain.
  const wrongRevisionStore = storageWith();
  const wrongRevisionSaved: Confirmation[] = [];
  const wrongRevisionId = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyRevision,
      storage: wrongRevisionStore.draft,
      docFetch: async (_path, schema) =>
        schema.parse({
          result: { kind: "reply_revision", id: guid(88), href: freshReviewHref, version: 3 },
        }),
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved(result) {
        wrongRevisionSaved.push(result);
      },
      onAccessRefused() {},
    }),
  );
  await click(button("Confirm", wrongRevisionId.container));
  assert.equal(wrongRevisionSaved.length, 0);
  assert.equal(typeof JSON.parse(wrongRevisionStore.readValue()).idempotency_key, "string");
  assert.match(wrongRevisionId.container.querySelector('[role="alert"]')?.textContent ?? "", new RegExp(saveUncertain));
  await wrongRevisionId.unmount();

  // Preference reset header shows "Reset to default · " and subject edits serialize provenance on submit.
  const resetPref = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: { ...samplePreference, value: null, value_label: "Default" },
      storage: storageWith().draft,
      docFetch: unexpectedFetch,
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
    }),
  );
  assert.match(resetPref.container.textContent ?? "", /Reset to default · Reply tone · Default · Personal/);
  await resetPref.unmount();

  const replyBodies: Array<Record<string, unknown>> = [];
  const replySubmit = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleReplyDraft,
      storage: storageWith().draft,
      docFetch: async (_path, schema, options) => {
        if (isObjectRecord(options?.body)) replyBodies.push(options.body);
        return schema.parse({
          result: { kind: "reply_draft", id: draftId, href: freshReviewHref, existing: true },
        });
      },
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
    }),
  );
  const subjectInput = replySubmit.container.querySelector<HTMLInputElement>('input[aria-label="Subject"]');
  assert.ok(subjectInput);
  await setFieldValue(subjectInput, "Edited example subject");
  await click(button("Confirm", replySubmit.container));
  assert.equal(replyBodies.length, 1);
  assert.deepEqual(replyBodies[0]?.edits, {
    subject: "Edited example subject",
    body: "Thanks for sending the example package.",
    rewrite_id: null,
  });
});

test("ProposalEditor handles save_plan empty selection, stored retry state, receipt mismatch, and unmount abort", async (t) => {
  const storedPlan = storageWith(
    JSON.stringify({
      idempotency_key: keyA,
      edits: {
        lines: [
          { line_id: "new-deal", selected: true },
          { line_id: "req-email", selected: true },
        ],
      },
    }),
  );
  const retryPlan = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: samplePlan,
      storage: storedPlan.draft,
      docFetch: unexpectedFetch,
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
    }),
  );
  assert.ok(retryPlan.container.querySelector(`form[aria-labelledby="plan-${turnId}"]`));
  assert.equal(retryPlan.container.querySelector(`#plan-${turnId}`)?.textContent, "Proposed changes");
  assert.match(retryPlan.container.querySelector('[role="alert"]')?.textContent ?? "", new RegExp(saveUncertain));
  assert.ok(button("Retry", retryPlan.container));
  assert.equal(retryPlan.container.querySelector("fieldset")?.disabled, true);
  await retryPlan.unmount();

  const emptyPlan = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: samplePlan,
      storage: storageWith().draft,
      docFetch: unexpectedFetch,
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {},
      onAccessRefused() {},
    }),
  );
  const [dealCheckbox] = emptyPlan.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(dealCheckbox);
  await click(dealCheckbox);
  assert.equal(button("Confirm", emptyPlan.container).disabled, true);
  await emptyPlan.unmount();

  let savedCount = 0;
  const mismatch = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: sampleNote,
      storage: storageWith().draft,
      docFetch: async (_path, schema) => schema.parse({ result: { kind: "preference" } }),
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {
        savedCount += 1;
      },
      onAccessRefused() {},
    }),
  );
  await click(button("Confirm", mismatch.container));
  assert.equal(savedCount, 0);
  assert.match(mismatch.container.querySelector('[role="alert"]')?.textContent ?? "", new RegExp(saveUncertain));
  await mismatch.unmount();

  const pendingSave = Promise.withResolvers<{ result: Confirmation }>();
  let saveSignal: AbortSignal | undefined;
  let fetchSettled: Promise<unknown> | undefined;
  const abortStore = storageWith();
  const aborting = await mount(
    t,
    createElement(ProposalEditor, {
      turnId,
      suggestion: samplePreference,
      storage: abortStore.draft,
      docFetch: (_path, schema, options) => {
        saveSignal = options?.signal;
        const request = pendingSave.promise.then((value) => schema.parse(value));
        fetchSettled = request;
        return request;
      },
      primaryClass: "v2-btn v2-btn--primary",
      embedded: false,
      onSaved() {
        savedCount += 1;
      },
      onAccessRefused() {},
    }),
  );
  await click(button("Confirm", aborting.container));
  assert.equal(saveSignal?.aborted, false);
  const abortKey = JSON.parse(abortStore.readValue()).idempotency_key;
  assert.equal(typeof abortKey, "string");
  await aborting.unmount();
  assert.equal(saveSignal?.aborted, true);
  await act(async () => {
    pendingSave.resolve({ result: { kind: "preference" } });
    await fetchSettled;
  });
  assert.equal(savedCount, 0);
  assert.equal(JSON.parse(abortStore.readValue()).idempotency_key, abortKey);
});
