import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { z } from "zod";
import type { DocLink } from "../src/ui/doc-link.ts";

type SourceRef =
  | {
      kind:
        | "deal"
        | "lead"
        | "client"
        | "email"
        | "contact"
        | "vendor"
        | "corporate_vendor"
        | "document"
        | "meeting"
        | "reply_draft"
        | "knowledge"
        | "knowledge_source"
        | "territory_radar_item"
        | "filing_review"
        | "attention_item";
      id: string;
    }
  | { kind: "ontology"; id: string };

type AnswerSource = {
  ref: SourceRef;
  label: string;
  href: string;
  definition?: { release_key: string; kind: "concept" | "relationship" | "metric"; key: string; version: number };
  city?: string | null;
  deal_count?: number;
  phase?: string | null;
  owner?: string | null;
  version?: number;
  happened_at?: string;
  filing_state?: "no_pending_review" | "dismissed" | "accepted" | "superseded";
};

type Turn = {
  id: string;
  position: number;
  created_at: string;
  question: string;
  idempotency_key: string;
  context: { kind: "deal"; id: string; workflow: "deal_follow_up" } | null;
  draft_review: null;
  state: "queued" | "working" | "waiting" | "failed" | "answered" | "cancelled";
  answer: null;
  answered_by?: string | null;
  answered_model?: { provider: "claude" | "codex"; model: string; effort: "low" | "medium" | "high" } | null;
  confirmation: null;
  progress?: { text: string; step: string | null } | null;
  failure_reason?: string | null;
  waiting_reason: string | null;
};

type WhyDocActed = {
  target: AnswerSource | null;
  evidence: AnswerSource[];
  reason: string | null;
  actor_user_id: string | null;
  actor_name?: string | null;
  confirmed_at: string | null;
  outcome:
    | { kind: "proposed" }
    | { kind: "saved"; version: 1; id?: string; href?: string }
    | { kind: "existing"; id?: string; href?: string };
};

type SharedCopy = {
  read_only: true;
  turns: Array<{
    id: string;
    created_at: string;
    question: string;
    answer: {
      kind: "answer" | "clarification" | "refusal";
      text: string | null;
      sources: AnswerSource[];
      proposal: null;
      visuals: [];
    };
  }>;
  withheld_turn_count: number;
  review_token: string;
};

type AnswerTable = {
  head: Array<{ key: number; text: string }>;
  body: Array<{ key: number; cells: Array<{ key: number; text: string }> }>;
};

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type TestedDisplayExports = {
  AnswerTableBlock: ComponentType<{ table: AnswerTable }>;
  creditedModel(turn: Turn, compared: boolean): string | null;
  currentTurn(turns: Turn[]): Turn | undefined;
  DocRecordPicker: ComponentType<{
    leadOnly?: boolean;
    onClose: () => void;
    onPick: (record: unknown) => void;
    docFetch: DocFetch;
  }>;
  DocReply: ComponentType<{ text: string | null; sources?: readonly { href?: string | null }[]; turnId?: string }>;
  FiledDocumentText: ComponentType<{
    record: { kind: "deal" | "lead"; id: string; skill: string };
    file: { document_id: string; extraction_id: string | null; name: string };
    onClose(): void;
    readFiledText: (
      record: { kind: "deal" | "lead"; id: string },
      documentId: string,
      signal: AbortSignal,
      extractionId?: string,
    ) => Promise<{ document_id: string; extraction_id: string | null; pages: Array<{ number: number; text: string }> }>;
  }>;
  isActiveTurn(turn: Turn): boolean;
  isPendingTurn(turn: Turn): boolean;
  linkedRecordName: Record<string, string>;
  MacStatus: ComponentType<{ status: DocLink }>;
  OntologyChip: ComponentType<{ item: AnswerSource; href: string; docFetch: DocFetch }>;
  ReplyExplanation: ComponentType<{ explanation: WhyDocActed; docFetch: DocFetch }>;
  recordChoiceLabel<T extends { label: string; city?: string | null | undefined }>(
    record: T,
    choices: readonly T[],
  ): string;
  SharedTurns: ComponentType<{ copy: SharedCopy; preview?: boolean; docFetch: DocFetch }>;
  Sources: ComponentType<{
    sources: AnswerSource[];
    matches: boolean;
    comparisonPicks:
      | [{ kind: "deal" | "lead" | "client"; id: string }, { kind: "deal" | "lead" | "client"; id: string }]
      | undefined;
    docFetch: DocFetch;
  }>;
  sourceHref(item: AnswerSource): string | undefined;
  sourceIcon: Record<string, string>;
  sourceLabel(item: AnswerSource, matches: AnswerSource[] | null): string;
  TurnStatus: ComponentType<{
    turn: Turn;
    withQuestionFiles: boolean;
    onResend?: (() => void) | undefined;
    busy: boolean;
    resendLabel?: string;
  }>;
  useLinkedRecordLabel(
    record: { kind: "deal" | "lead" | "client" | "vendor"; id: string } | undefined,
    knownLabel: string | undefined,
    docFetch: DocFetch,
  ): string | undefined;
  WaitingQuestion: ComponentType<{
    turn: Turn;
    editable: boolean;
    busy: boolean;
    onEdit: (question: string) => Promise<boolean | undefined>;
    onRemove: () => void;
  }>;
  WorkflowRecordBadge: ComponentType<{
    record: { kind: "deal" | "lead" | "client" | "vendor"; id: string };
    label?: string | undefined;
  }>;
  WorkingElapsed: ComponentType<{ from: string }>;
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

const launchUrl = new URL("../src/ui/doc-chat-launch.ts", import.meta.url).href;
const displayUrl = new URL("../src/ui/doc-chat-display.tsx", import.meta.url).href;
const { chatTimes }: { chatTimes: { older: Intl.DateTimeFormat; today: Intl.DateTimeFormat } } = await import(
  launchUrl
);
const {
  AnswerTableBlock,
  creditedModel,
  currentTurn,
  DocRecordPicker,
  DocReply,
  FiledDocumentText,
  isActiveTurn,
  isPendingTurn,
  linkedRecordName,
  MacStatus,
  OntologyChip,
  ReplyExplanation,
  recordChoiceLabel,
  SharedTurns,
  Sources,
  sourceHref,
  sourceIcon,
  sourceLabel,
  TurnStatus,
  useLinkedRecordLabel,
  WaitingQuestion,
  WorkflowRecordBadge,
  WorkingElapsed,
}: TestedDisplayExports = await import(displayUrl);
test.after(() => hook.deregister());

const idA = "11111111-1111-4111-8111-111111111111";
const idB = "22222222-2222-4222-8222-222222222222";
const idC = "33333333-3333-4333-8333-333333333333";
const createdAt = "2026-08-15T15:30:00Z";

const staticDocFetch: DocFetch = async () => {
  throw Error("not called during static render");
};

function renderBody(element: ReactElement) {
  return new JSDOM(renderToStaticMarkup(element)).window.document.body;
}

function mountElement(t: TestContext, element: ReactElement) {
  const { window } = new JSDOM("<main></main>", { url: "https://app.example.test/doc-chats" });
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const prior = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, entry] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: entry });
  }
  const host = window.document.querySelector("main");
  assert.ok(host);
  const root = createRoot(host);
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return {
    window,
    document: window.document,
    render: () => act(() => root.render(element)),
  };
}

function LinkedProbe({ known }: { known?: string }) {
  const label = useLinkedRecordLabel({ kind: "deal", id: idA }, known, staticDocFetch);
  return createElement("span", null, label ?? "none");
}

function makeTurn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: idA,
    position: 1,
    created_at: createdAt,
    question: "Summarize the example deal",
    idempotency_key: idB,
    context: null,
    draft_review: null,
    state: "answered",
    answer: null,
    confirmation: null,
    waiting_reason: null,
    ...overrides,
  };
}

function makeSource(overrides: Partial<AnswerSource> = {}): AnswerSource {
  return {
    ref: { kind: "deal", id: idA },
    label: "Example Plaza",
    href: `/deals?deal=${idA}`,
    ...overrides,
  };
}

test("sourceLabel formats filing states, knowledge versions, duplicate deal options, and city/deal counts", () => {
  const formattedDate = chatTimes.older.format(new Date(createdAt));
  const filingStates = [
    ["no_pending_review", "No pending filing review"],
    ["dismissed", "Filing dismissed"],
    ["accepted", "Filed"],
    ["superseded", "Filing review replaced"],
  ] as const;
  for (const [filing_state, expectedStatus] of filingStates) {
    assert.equal(
      sourceLabel(
        makeSource({
          ref: { kind: "filing_review", id: idA },
          label: "Example Subject",
          happened_at: createdAt,
          filing_state,
        }),
        null,
      ),
      `Example Subject · ${formattedDate} · ${expectedStatus}`,
    );
  }
  assert.equal(
    sourceLabel(
      makeSource({ ref: { kind: "filing_review", id: idA }, label: "Example Subject", filing_state: "accepted" }),
      null,
    ),
    "Example Subject · Filed",
  );

  assert.equal(
    sourceLabel(
      makeSource({
        ref: { kind: "knowledge", id: idA },
        label: "Lease Rule",
        href: `/api/engine/knowledge/${idA}/3`,
        version: 3,
      }),
      null,
    ),
    "Lease Rule · Version 3",
  );
  assert.equal(
    sourceLabel(
      makeSource({ ref: { kind: "knowledge", id: idA }, label: "Lease Rule", href: `/api/engine/knowledge/${idA}/1` }),
      null,
    ),
    "Lease Rule",
  );

  const dupDeal1 = makeSource({ ref: { kind: "deal", id: idA }, label: "Example Lease", phase: "Legal", owner: "Joe" });
  const dupDeal2 = makeSource({ ref: { kind: "deal", id: idB }, label: "Example Lease", phase: "Legal", owner: "Joe" });
  const uniqueDeal = makeSource({
    ref: { kind: "deal", id: idC },
    label: "Example Lease",
    phase: "Closing",
    owner: "Dell",
  });
  const dealMatches = [dupDeal1, dupDeal2, uniqueDeal];
  assert.equal(sourceLabel(dupDeal1, dealMatches), "Example Lease · Legal · Joe · Option 1");
  assert.equal(sourceLabel(dupDeal2, dealMatches), "Example Lease · Legal · Joe · Option 2");
  assert.equal(sourceLabel(uniqueDeal, dealMatches), "Example Lease · Closing · Dell");

  const dupFiling1 = makeSource({ ref: { kind: "filing_review", id: idA }, label: "Example Thread" });
  const dupFiling2 = makeSource({ ref: { kind: "filing_review", id: idB }, label: "Example Thread" });
  assert.equal(sourceLabel(dupFiling1, [dupFiling1, dupFiling2]), "Example Thread · Option 1");
  assert.equal(sourceLabel(dupFiling2, [dupFiling1, dupFiling2]), "Example Thread · Option 2");

  const singleClient = makeSource({
    ref: { kind: "client", id: idA },
    label: "Example Clinic",
    city: "Example City",
    deal_count: 1,
  });
  const multiClient = makeSource({
    ref: { kind: "client", id: idB },
    label: "Example Group",
    city: "Example Town",
    deal_count: 3,
  });
  const zeroCountClient = makeSource({
    ref: { kind: "client", id: idC },
    label: "Example Prospect",
    city: null,
    deal_count: 0,
  });
  assert.equal(sourceLabel(singleClient, [singleClient]), "Example Clinic · Example City · 1 deal");
  assert.equal(sourceLabel(multiClient, [multiClient]), "Example Group · Example Town · 3 deals");
  assert.equal(sourceLabel(zeroCountClient, [zeroCountClient]), "Example Prospect · 0 deals");
});

test("sourceHref validates meeting, territory radar, corporate vendor, document, knowledge, and fallback links", () => {
  assert.equal(
    sourceHref(
      makeSource({
        ref: { kind: "meeting", id: idA },
        href: "/calendar?view=list&day=2026-08-15&kind=meeting",
      }),
    ),
    "/calendar?view=list&day=2026-08-15&kind=meeting",
  );
  assert.equal(
    sourceHref(
      makeSource({
        ref: { kind: "meeting", id: idA },
        href: "/calendar?view=list&day=2026-02-30&kind=meeting",
      }),
    ),
    undefined,
  );
  assert.equal(
    sourceHref(
      makeSource({
        ref: { kind: "meeting", id: idA },
        href: "/calendar?view=list&day=2026-08-15&kind=meeting&extra=1",
      }),
    ),
    undefined,
  );

  assert.equal(
    sourceHref(makeSource({ ref: { kind: "territory_radar_item", id: idA }, href: "https://example.com/news/1" })),
    "https://example.com/news/1",
  );
  assert.equal(
    sourceHref(makeSource({ ref: { kind: "territory_radar_item", id: idA }, href: "http://example.com/news/2" })),
    "http://example.com/news/2",
  );
  assert.equal(
    sourceHref(makeSource({ ref: { kind: "territory_radar_item", id: idA }, href: "javascript:alert(1)" })),
    undefined,
  );
  assert.equal(
    sourceHref(makeSource({ ref: { kind: "territory_radar_item", id: idA }, href: "/relative/path" })),
    undefined,
  );

  assert.equal(
    sourceHref(makeSource({ ref: { kind: "corporate_vendor", id: idA }, href: `/vendors?corporate=${idA}` })),
    `/vendors?corporate=${idA}`,
  );
  assert.equal(
    sourceHref(makeSource({ ref: { kind: "corporate_vendor", id: idA }, href: `/vendors?corporate=${idB}` })),
    undefined,
  );

  const validDocHref = `/deals?deal=${idA}&document=${idB}&extraction=${idC}&page=2`;
  assert.equal(sourceHref(makeSource({ ref: { kind: "document", id: idB }, href: validDocHref })), validDocHref);
  assert.equal(
    sourceHref(
      makeSource({
        ref: { kind: "document", id: idA },
        href: validDocHref,
      }),
    ),
    undefined,
  );
  assert.equal(
    sourceHref(
      makeSource({
        ref: { kind: "document", id: idB },
        href: `/deals?deal=not-a-uuid&document=${idB}&extraction=${idC}&page=1`,
      }),
    ),
    undefined,
  );
  assert.equal(
    sourceHref(
      makeSource({
        ref: { kind: "document", id: idB },
        href: `/deals?deal=${idA}&document=${idB}&extraction=${idC}&page=0`,
      }),
    ),
    undefined,
  );

  for (const kind of ["knowledge", "knowledge_source"] as const) {
    assert.equal(
      sourceHref(makeSource({ ref: { kind, id: idA }, href: `/api/engine/knowledge/${idA}/4` })),
      `/knowledge?item=${idA}&version=4`,
    );
    assert.equal(
      sourceHref(makeSource({ ref: { kind, id: idA }, href: "/api/engine/knowledge/not-uuid/4" })),
      undefined,
    );
    assert.equal(sourceHref(makeSource({ ref: { kind, id: idA }, href: `/api/engine/knowledge/${idA}/0` })), undefined);
  }

  assert.equal(
    sourceHref(makeSource({ ref: { kind: "deal", id: idA }, href: `/deals?deal=${idA}` })),
    `/deals?deal=${idA}`,
  );
  assert.equal(
    sourceHref(makeSource({ ref: { kind: "deal", id: idA }, href: "https://example.com/deals" })),
    undefined,
  );
  assert.equal(sourceHref(makeSource({ ref: { kind: "deal", id: idA }, href: "//example.com/deals" })), undefined);
});

test("recordChoiceLabel keeps unique names, disambiguates unique cities, and falls back to Option N", () => {
  const unique = { label: "Example North", city: "Austin" };
  const cityA = { label: "Example Clinic", city: "Austin" };
  const cityB = { label: "Example Clinic", city: "Dallas" };
  const dupA = { label: "Example Tower", city: "Houston" };
  const dupB = { label: "Example Tower", city: "Houston" };
  const noCityA = { label: "Example Suite", city: null };
  const noCityB = { label: "Example Suite", city: null };
  const choices = [unique, cityA, cityB, dupA, dupB, noCityA, noCityB];

  assert.equal(recordChoiceLabel(unique, choices), "Example North");
  assert.equal(recordChoiceLabel(cityA, choices), "Example Clinic · Austin");
  assert.equal(recordChoiceLabel(cityB, choices), "Example Clinic · Dallas");
  assert.equal(recordChoiceLabel(dupA, choices), "Example Tower · Option 1");
  assert.equal(recordChoiceLabel(dupB, choices), "Example Tower · Option 2");
  assert.equal(recordChoiceLabel(noCityA, choices), "Example Suite · Option 1");
  assert.equal(recordChoiceLabel(noCityB, choices), "Example Suite · Option 2");
});

test("isActiveTurn, isPendingTurn, creditedModel, and currentTurn reflect turn states and model credit", () => {
  const queued = makeTurn({ id: idA, state: "queued" });
  const working = makeTurn({ id: idB, state: "working" });
  const waiting = makeTurn({ id: idC, state: "waiting" });
  const answered = makeTurn({ state: "answered" });
  const failed = makeTurn({ state: "failed" });
  const cancelled = makeTurn({ state: "cancelled" });

  assert.equal(isActiveTurn(queued), true);
  assert.equal(isActiveTurn(working), true);
  assert.equal(isActiveTurn(waiting), false);
  assert.equal(isActiveTurn(answered), false);

  assert.equal(isPendingTurn(queued), true);
  assert.equal(isPendingTurn(working), true);
  assert.equal(isPendingTurn(waiting), true);
  assert.equal(isPendingTurn(answered), false);
  assert.equal(isPendingTurn(failed), false);
  assert.equal(isPendingTurn(cancelled), false);

  assert.equal(currentTurn([]), undefined);
  assert.equal(currentTurn([answered]), undefined);
  assert.equal(currentTurn([answered, working]), working);
  assert.equal(currentTurn([working, waiting]), working);
  assert.equal(currentTurn([answered, waiting]), undefined);

  assert.equal(
    creditedModel(makeTurn({ answered_model: { provider: "codex", model: "gpt-5", effort: "high" } }), false),
    "Codex · gpt-5",
  );
  assert.equal(
    creditedModel(makeTurn({ answered_model: { provider: "claude", model: "", effort: "high" } }), false),
    "Claude Code",
  );
  assert.equal(creditedModel(makeTurn({ answered_by: "backup" }), false), "backup");
  assert.equal(creditedModel(makeTurn({ answered_by: "claude" }), false), null);
  assert.equal(creditedModel(makeTurn({ answered_by: "claude" }), true), "Claude Code");
  assert.equal(creditedModel(makeTurn({ answered_by: "codex" }), false), "Codex");
  assert.equal(creditedModel(makeTurn({ answered_by: "unknown" }), true), null);
});

test("ReplyExplanation renders target, evidence, reason, confirmation time, and outcome variants", () => {
  const target = makeSource({ ref: { kind: "email", id: idA }, label: "Example inquiry", href: `/mail?email=${idA}` });
  const evidence = makeSource({ ref: { kind: "deal", id: idB }, label: "Example Plaza", href: `/deals?deal=${idB}` });

  const savedBody = renderBody(
    createElement(ReplyExplanation, {
      docFetch: staticDocFetch,
      explanation: {
        target,
        evidence: [evidence],
        reason: "Client asked for renewal timing.",
        actor_user_id: idC,
        actor_name: "Joe",
        confirmed_at: createdAt,
        outcome: { kind: "saved", version: 1, href: `/mail?draft=${idC}` },
      },
    }),
  );
  assert.equal(savedBody.querySelector("summary")?.textContent, "Why Doc acted");
  assert.equal(savedBody.querySelector("dd a")?.getAttribute("href"), `/mail?email=${idA}`);
  assert.match(savedBody.textContent ?? "", /Client asked for renewal timing\./);
  assert.match(savedBody.textContent ?? "", /Joe · /);
  assert.match(savedBody.textContent ?? "", /Draft saved · Version 1/);
  assert.equal(savedBody.querySelector(`a[href="/mail?draft=${idC}"]`)?.textContent, "Open reply review");

  const proposedBody = renderBody(
    createElement(ReplyExplanation, {
      docFetch: staticDocFetch,
      explanation: {
        target: null,
        evidence: [],
        reason: null,
        actor_user_id: null,
        actor_name: null,
        confirmed_at: null,
        outcome: { kind: "proposed" },
      },
    }),
  );
  assert.match(proposedBody.textContent ?? "", /Source unavailable/);
  assert.match(proposedBody.textContent ?? "", /Draft proposed · Awaiting your confirmation/);
  assert.doesNotMatch(proposedBody.textContent ?? "", /Draft unavailable/);

  const existingUnavailable = renderBody(
    createElement(ReplyExplanation, {
      docFetch: staticDocFetch,
      explanation: {
        target,
        evidence: [],
        reason: null,
        actor_user_id: idC,
        actor_name: null,
        confirmed_at: createdAt,
        outcome: { kind: "existing", href: "https://example.com/unsafe" },
      },
    }),
  );
  assert.match(existingUnavailable.textContent ?? "", /You · /);
  assert.match(existingUnavailable.textContent ?? "", /Opened existing draft · Draft unavailable/);
});

test("Sources and OntologyChip render links, comparison disambiguation, external attributes, and fallbacks", () => {
  assert.equal(
    renderToStaticMarkup(
      createElement(Sources, { sources: [], matches: false, comparisonPicks: undefined, docFetch: staticDocFetch }),
    ),
    "",
  );

  const compA = makeSource({
    ref: { kind: "deal", id: idA },
    label: "Example Suite",
    city: "Austin",
    href: `/deals?deal=${idA}`,
  });
  const compB = makeSource({
    ref: { kind: "deal", id: idB },
    label: "Example Suite",
    city: "Dallas",
    href: `/deals?deal=${idB}`,
  });
  const radar = makeSource({
    ref: { kind: "territory_radar_item", id: idC },
    label: "Market Signal",
    href: "https://example.com/signal",
  });
  const ontology = makeSource({
    ref: { kind: "ontology", id: "concept:renewal" },
    label: "Renewal Option",
    href: `/api/engine/doc/turns/${idA}/ontology/rel-1/concept/renewal/2`,
    definition: { release_key: "rel-1", kind: "concept", key: "renewal", version: 2 },
  });
  const unsafe = makeSource({ ref: { kind: "deal", id: idC }, label: "Broken Link", href: "javascript:void(0)" });

  const body = renderBody(
    createElement(Sources, {
      sources: [compA, compB, radar, ontology, unsafe],
      matches: false,
      comparisonPicks: [
        { kind: "deal", id: idA },
        { kind: "deal", id: idB },
      ],
      docFetch: staticDocFetch,
    }),
  );
  const list = body.querySelector("ul");
  assert.equal(list?.getAttribute("aria-label"), "Sources");
  assert.equal(list?.className, "doc-chat__sources");
  const links = [...body.querySelectorAll("a")];
  assert.deepEqual(
    links.map((link) => [link.getAttribute("href"), link.textContent?.trim()]),
    [
      [`/deals?deal=${idA}`, "Example Suite · Austin"],
      [`/deals?deal=${idB}`, "Example Suite · Dallas"],
      ["https://example.com/signal", "Market Signal"],
      [`/api/engine/doc/turns/${idA}/ontology/rel-1/concept/renewal/2`, "Renewal Option · Version 2"],
    ],
  );
  assert.equal(links[2]?.getAttribute("target"), "_blank");
  assert.equal(links[2]?.getAttribute("rel"), "noopener noreferrer");
  assert.equal(body.querySelector("li:last-child > span")?.textContent, "Broken Link");

  const fallbackChip = renderBody(
    createElement(OntologyChip, {
      item: makeSource({ ref: { kind: "ontology", id: "x" }, label: "Plain Term" }),
      href: "/bad",
      docFetch: staticDocFetch,
    }),
  );
  assert.equal(fallbackChip.querySelector("a"), null);
  assert.equal(fallbackChip.querySelector("span")?.textContent, "Plain Term");
});

test("OntologyChip, Sources, SharedTurns, and ReplyExplanation forward and invoke docFetch on click", async (t) => {
  const ontologyHref = `/api/engine/doc/turns/${idA}/ontology/rel-1/concept/renewal/2`;
  const ontology = makeSource({
    ref: { kind: "ontology", id: "concept:renewal" },
    label: "Renewal Option",
    href: ontologyHref,
    definition: { release_key: "rel-1", kind: "concept", key: "renewal", version: 2 },
  });
  const definitionText = "Tenant option to extend the lease term.";

  const cases: Array<{ name: string; build: (docFetch: DocFetch) => ReactElement }> = [
    {
      name: "OntologyChip",
      build: (docFetch) => createElement(OntologyChip, { item: ontology, href: ontologyHref, docFetch }),
    },
    {
      name: "Sources",
      build: (docFetch) =>
        createElement(Sources, { sources: [ontology], matches: false, comparisonPicks: undefined, docFetch }),
    },
    {
      name: "SharedTurns",
      build: (docFetch) =>
        createElement(SharedTurns, {
          docFetch,
          copy: {
            read_only: true,
            withheld_turn_count: 0,
            review_token: "a".repeat(64),
            turns: [
              {
                id: idA,
                created_at: createdAt,
                question: "Define renewal option.",
                answer: { kind: "answer", text: "See definition.", sources: [ontology], proposal: null, visuals: [] },
              },
            ],
          },
        }),
    },
    {
      name: "ReplyExplanation",
      build: (docFetch) =>
        createElement(ReplyExplanation, {
          docFetch,
          explanation: {
            target: null,
            evidence: [ontology],
            reason: null,
            actor_user_id: null,
            actor_name: null,
            confirmed_at: null,
            outcome: { kind: "proposed" },
          },
        }),
    },
  ];

  for (const { name, build } of cases) {
    await t.test(name, async (sub) => {
      let shouldReject = false;
      const calls: Array<{ path: string; hasSignal: boolean }> = [];
      const docFetch: DocFetch = async (path, schema, options) => {
        calls.push({ path, hasSignal: options?.signal instanceof AbortSignal });
        if (shouldReject) throw Error("ontology read failed");
        return schema.parse({
          definition: {
            release_key: "rel-1",
            kind: "concept",
            key: "renewal",
            version: 2,
            label: "Renewal Option",
            definition: definitionText,
          },
        });
      };

      const view = mountElement(sub, build(docFetch));
      await view.render();
      const link = view.document.querySelector(`a[href="${ontologyHref}"]`);
      assert.ok(link, `${name} renders the ontology link`);

      await act(async () => {
        link.dispatchEvent(new view.window.MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      assert.deepEqual(calls, [{ path: ontologyHref, hasSignal: true }]);
      assert.equal(view.document.querySelector('[role="status"]')?.textContent, definitionText);

      shouldReject = true;
      await act(async () => {
        link.dispatchEvent(new view.window.MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      assert.equal(calls.length, 2);
      assert.equal(view.document.querySelector('[role="status"]')?.textContent, "Source unavailable");
    });
  }
});

test("AnswerTableBlock and DocReply render tables, markdown, speaker controls, and allowed links", () => {
  const tableBody = renderBody(
    createElement(AnswerTableBlock, {
      table: {
        head: [
          { key: 0, text: "Suite" },
          { key: 1, text: "Rent" },
        ],
        body: [
          {
            key: 0,
            cells: [
              { key: 0, text: "Suite 100" },
              { key: 1, text: "$34/SF" },
            ],
          },
        ],
      },
    }),
  );
  assert.deepEqual(
    [...tableBody.querySelectorAll('th[scope="col"]')].map((node) => node.textContent),
    ["Suite", "Rent"],
  );
  assert.deepEqual(
    [...tableBody.querySelectorAll("td")].map((node) => node.textContent),
    ["Suite 100", "$34/SF"],
  );
  assert.equal(tableBody.querySelector("button")?.getAttribute("aria-label"), "Copy table");

  assert.equal(renderToStaticMarkup(createElement(DocReply, { text: null })), "");

  const replyText = [
    "Review [Signal](https://example.com/signal) and [Other](https://unlisted.example/item).",
    "",
    "| Deal | Phase |",
    "| --- | --- |",
    "| Example Plaza | Legal |",
  ].join("\n");
  const withTurn = renderBody(
    createElement(DocReply, {
      text: replyText,
      sources: [{ href: "https://example.com/signal" }],
      turnId: idA,
    }),
  );
  assert.equal(withTurn.querySelector(".doc-chat__speaker")?.textContent, "Doc");
  assert.deepEqual(
    [...withTurn.querySelectorAll(".doc-chat__speaker-row button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent?.trim(),
    ),
    ["Copy answer", "Flag mistake"],
  );
  assert.equal(withTurn.querySelector('a[href="https://example.com/signal"]')?.textContent, "Signal");
  assert.equal(withTurn.querySelector('a[href="https://unlisted.example/item"]'), null);
  assert.equal(withTurn.querySelector("table td")?.textContent, "Example Plaza");

  const withoutTurn = renderBody(createElement(DocReply, { text: "Plain answer" }));
  assert.equal(withoutTurn.querySelector(".doc-chat__speaker-row"), null);
  assert.equal(withoutTurn.querySelector(".doc-chat__answer p")?.textContent, "Plain answer");
});

test("SharedTurns renders singular/plural withheld counts, empty state, and clarification matches", () => {
  const baseCopy: SharedCopy = {
    read_only: true,
    turns: [],
    withheld_turn_count: 0,
    review_token: "a".repeat(64),
  };

  const emptyHidden = renderBody(createElement(SharedTurns, { copy: baseCopy, docFetch: staticDocFetch }));
  assert.equal(emptyHidden.querySelector(".doc-chat__note"), null);
  assert.equal(emptyHidden.querySelector("p")?.textContent, "No turns are available in this copy.");

  const previewZero = renderBody(
    createElement(SharedTurns, { copy: baseCopy, preview: true, docFetch: staticDocFetch }),
  );
  assert.equal(previewZero.querySelector(".doc-chat__note")?.textContent, "0 turns withheld.");

  const oneWithheld = renderBody(
    createElement(SharedTurns, { copy: { ...baseCopy, withheld_turn_count: 1 }, docFetch: staticDocFetch }),
  );
  assert.equal(oneWithheld.querySelector(".doc-chat__note")?.textContent, "1 turn withheld.");

  const twoWithheld = renderBody(
    createElement(SharedTurns, {
      docFetch: staticDocFetch,
      copy: {
        ...baseCopy,
        withheld_turn_count: 2,
        turns: [
          {
            id: idA,
            created_at: createdAt,
            question: "Which clinic?",
            answer: {
              kind: "clarification",
              text: "Pick one below.",
              sources: [
                {
                  ref: { kind: "deal", id: idB },
                  label: "Example Plaza",
                  href: `/deals?deal=${idB}`,
                },
              ],
              proposal: null,
              visuals: [],
            },
          },
        ],
      },
    }),
  );
  assert.equal(twoWithheld.querySelector(".doc-chat__note")?.textContent, "2 turns withheld.");
  assert.equal(twoWithheld.querySelector(".doc-chat__question")?.textContent, "Which clinic?");
  assert.equal(twoWithheld.querySelector("ul")?.getAttribute("aria-label"), "Matches");
  assert.equal(twoWithheld.querySelector("ul")?.className, "doc-chat__sources doc-chat__sources--matches");
});

test("MacStatus, TurnStatus, WorkflowRecordBadge, WaitingQuestion, FiledDocumentText, and DocRecordPicker render expected states", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-08-15T15:30:12Z") });

  const readyMac: DocLink = { status: "ready", backend: "claude" };
  const readyBody = renderBody(createElement(MacStatus, { status: readyMac }));
  assert.equal(readyBody.querySelector("p")?.className, "doc-chat__mac sr-only");
  assert.equal(readyBody.querySelector("p")?.getAttribute("data-ready"), "true");

  const readyWithReason = renderBody(
    createElement(MacStatus, { status: { ...readyMac, reason: "Using backup model." } }),
  );
  assert.equal(readyWithReason.querySelector("p")?.className, "doc-chat__mac");
  assert.equal(readyWithReason.textContent, "Using backup model.");

  const notSetUp = renderBody(createElement(MacStatus, { status: { status: "not_set_up", backend: null } }));
  assert.equal(notSetUp.querySelector('a[href="/settings"]')?.textContent, "Set up in Settings");

  assert.equal(
    renderBody(
      createElement(TurnStatus, { turn: makeTurn({ state: "cancelled" }), withQuestionFiles: false, busy: false }),
    ).textContent,
    "Stopped",
  );
  const failedWithFiles = renderBody(
    createElement(TurnStatus, {
      turn: makeTurn({ state: "failed", failure_reason: "Ignored when files attached" }),
      withQuestionFiles: true,
      busy: false,
      onResend: () => {},
      resendLabel: "Try again",
    }),
  );
  assert.match(failedWithFiles.textContent ?? "", /Attach the files again and send a new question\./);
  assert.equal(failedWithFiles.querySelector("button")?.textContent, "Try again");

  const failedReason = renderBody(
    createElement(TurnStatus, {
      turn: makeTurn({ state: "failed", failure_reason: "  Timeout reached  " }),
      withQuestionFiles: false,
      busy: true,
      onResend: () => {},
    }),
  );
  assert.match(failedReason.textContent ?? "", /Timeout reached/);
  assert.equal(failedReason.querySelector("button")?.hasAttribute("disabled"), true);

  const failedFallback = renderBody(
    createElement(TurnStatus, {
      turn: makeTurn({ state: "failed", failure_reason: "   " }),
      withQuestionFiles: false,
      busy: false,
    }),
  );
  assert.equal(failedFallback.textContent, "Doc couldn’t answer.");

  const progressText = renderBody(
    createElement(TurnStatus, {
      turn: makeTurn({ state: "working", progress: { text: "Drafting reply…", step: "Reading deal" } }),
      withQuestionFiles: false,
      busy: false,
    }),
  );
  assert.equal(progressText.querySelector(".doc-chat__reply")?.textContent, "Drafting reply…");

  const waitingStatus = renderBody(
    createElement(TurnStatus, {
      turn: makeTurn({ state: "queued", waiting_reason: "Waiting for your Mac." }),
      withQuestionFiles: false,
      busy: false,
    }),
  );
  assert.equal(waitingStatus.textContent, "Waiting for your Mac.");

  const dealWorkflowWorking = renderBody(
    createElement(TurnStatus, {
      turn: makeTurn({
        state: "working",
        context: { kind: "deal", id: idA, workflow: "deal_follow_up" },
      }),
      withQuestionFiles: false,
      busy: false,
    }),
  );
  assert.match(dealWorkflowWorking.textContent ?? "", /Checking your deal records… · 12s/);

  const elapsedOnly = renderBody(createElement(WorkingElapsed, { from: createdAt }));
  assert.equal(elapsedOnly.textContent, "12s");

  const badge = renderBody(
    createElement(WorkflowRecordBadge, { record: { kind: "deal", id: idA }, label: "Example Plaza" }),
  );
  assert.equal(badge.querySelector("a")?.getAttribute("href"), `/deals?deal=${idA}`);
  assert.equal(badge.querySelector("a")?.getAttribute("aria-label"), "Linked deal: Example Plaza");

  const fallbackBadge = renderBody(createElement(WorkflowRecordBadge, { record: { kind: "vendor", id: idB } }));
  assert.equal(
    fallbackBadge.querySelector("a")?.getAttribute("aria-label"),
    `Linked vendor: ${linkedRecordName.vendor}`,
  );
  assert.ok(sourceIcon.deal && sourceIcon.deal.length > 0);

  const waitingEditable = renderBody(
    createElement(WaitingQuestion, {
      turn: makeTurn({ state: "waiting", question: "Next question" }),
      editable: true,
      busy: false,
      onEdit: async () => true,
      onRemove: () => {},
    }),
  );
  assert.deepEqual(
    [...waitingEditable.querySelectorAll("button")].map((button) => button.textContent),
    ["Edit", "Remove"],
  );

  const noTextDialog = renderBody(
    createElement(FiledDocumentText, {
      record: { kind: "deal", id: idA, skill: "compare_lois" },
      file: { document_id: idB, extraction_id: null, name: "Example.pdf" },
      onClose: () => {},
      readFiledText: async () => ({ document_id: idB, extraction_id: null, pages: [] }),
    }),
  );
  assert.equal(noTextDialog.querySelector("h2")?.textContent, "Example.pdf");
  assert.equal(noTextDialog.querySelector("p")?.textContent, "No extracted text is available.");

  const picker = renderBody(
    createElement(DocRecordPicker, {
      leadOnly: true,
      onClose: () => {},
      onPick: () => {},
      docFetch: async () => {
        throw Error("not called during static render");
      },
    }),
  );
  assert.equal(picker.querySelector("#docPickerTitle")?.textContent, "Find a lead");
  assert.equal(renderBody(createElement(LinkedProbe, { known: "Example Plaza" })).textContent, "Example Plaza");
  assert.equal(renderBody(createElement(LinkedProbe, {})).textContent, "none");
});
