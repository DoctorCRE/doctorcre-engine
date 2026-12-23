import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, type ReactElement, useState } from "react";
import { createRoot } from "react-dom/client";
import type { z } from "zod";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type PlanTarget = typeof existing | { line_id: string };
type SavePlan = {
  kind: "save_plan";
  lines: Array<
    | typeof newDeal
    | typeof contact
    | (Omit<typeof date, "line_id"> & { line_id: string })
    | (Omit<typeof email, "line_id" | "target"> & { line_id: string; target: PlanTarget })
  >;
};

type PlanDraft = {
  lines: Array<{ line_id: string; selected: boolean; edits?: Record<string, string | null> }>;
};

type AppliedLine = {
  line_id: string;
  status: "applied";
  idempotency_key: string;
  result: {
    kind: SavePlan["lines"][number]["kind"];
    id: string;
    deal_id: string;
    href: string;
    fields?: Record<string, string>;
    contact_label?: string;
  };
  undo?: { idempotency_key: string };
};

type SavePlanReceipt = {
  kind: "save_plan";
  lines: Array<
    | AppliedLine
    | { line_id: string; status: "failed"; error: string }
    | { line_id: string; status: "blocked" | "skipped" }
  >;
};

type TestedPlanExports = {
  PlanEditor: ComponentType<{ plan: SavePlan; draft: PlanDraft; onEdit: (draft: PlanDraft) => void }>;
  SavedPlan: ComponentType<{ turnId: string; plan: SavePlan; receipt: SavePlanReceipt; docFetch: DocFetch }>;
  planEmailLine(result: SavePlanReceipt | { kind: "preference" } | null | undefined): AppliedLine | undefined;
  planSelection(
    plan: SavePlan,
    draft: PlanDraft,
  ): Array<{
    line_id: string;
    edits?: Record<string, string | string[] | null>;
  }>;
  savedPlanTarget(plan: SavePlan, receipt: SavePlanReceipt, target: PlanTarget): string | undefined;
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

const planUrl = new URL("doc-chat-plan.tsx", uiSource).href;
const emailCardUrl = new URL("doc-email-card.tsx", uiSource).href;
const { PlanEditor, planEmailLine, planSelection, SavedPlan, savedPlanTarget }: TestedPlanExports = await import(
  planUrl
);
const { DocRequestFailed }: { DocRequestFailed: new (status: number, payload: unknown) => Error } = await import(
  emailCardUrl
);
test.after(() => hook.deregister());

const dealId = "11111111-1111-4111-8111-111111111111";
const resultId = "22222222-2222-4222-8222-222222222222";
const key = "33333333-3333-4333-8333-333333333333";
const turnId = "sample-turn";
const href = `/deals?deal=${dealId}`;
const existing = { ref: { kind: "deal", id: dealId }, label: "Existing example deal", href } as const;
const newDeal = {
  kind: "new_deal",
  line_id: "new-deal",
  client: { ref: { kind: "client", id: resultId }, label: "Example client", href: `/clients?client=${resultId}` },
  fields: { name: "Proposed example deal", owner: "joe", phase: "future_phase", kind: "lease" },
} as const;
const contact = {
  kind: "client_contact",
  line_id: "link",
  target: { line_id: newDeal.line_id },
  contact: { ref: { kind: "contact", id: resultId }, label: "Example contact", href: "" },
} as const;
const date = {
  kind: "critical_date",
  line_id: "date",
  target: existing,
  fields: { kind: "rent_start", due_on: "2026-12-22", source: "Example notes" },
} as const;
const email = {
  kind: "requirement_email",
  line_id: "draft",
  target: { line_id: newDeal.line_id },
  fields: { recipients: ["first@example.test"], subject: "Example requirements", body: "Example draft" },
} as const;
const plan: SavePlan = { kind: "save_plan", lines: [newDeal, contact, date, email] };
const selected: PlanDraft = { lines: plan.lines.map(({ line_id }) => ({ line_id, selected: true })) };

function receipt(...lines: SavePlanReceipt["lines"]): SavePlanReceipt {
  return { kind: "save_plan", lines };
}

function applied(
  line_id: string,
  result: Pick<AppliedLine["result"], "kind" | "fields" | "contact_label">,
): AppliedLine {
  return {
    line_id,
    status: "applied",
    idempotency_key: key,
    result: { id: resultId, deal_id: dealId, href, ...result },
  };
}

async function mount(t: TestContext, element: ReactElement) {
  const { window } = new JSDOM("<main></main>", { url: "https://app.example.test/doc-chats" });
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const prior = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const host = window.document.querySelector("main");
  assert.ok(host);
  const root = createRoot(host);
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  await act(() => root.render(element));
  return { window, host };
}

function checkboxes(host: HTMLElement) {
  return [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
}

function select(host: HTMLElement, label: string) {
  const field = [...host.querySelectorAll("select")].find(
    (item) => item.labels?.[0]?.firstChild?.textContent === label,
  );
  assert.ok(field, `Missing ${label} select`);
  return field;
}

function Editor({ onEdit }: { onEdit: (draft: PlanDraft) => void }) {
  const [draft, setDraft] = useState(selected);
  return createElement(PlanEditor, {
    plan,
    draft,
    onEdit(next) {
      setDraft(next);
      onEdit(next);
    },
  });
}

test("plan selection keeps eligible lines, normalizes recipients, and omits empty edits", () => {
  const existingEmail = { ...email, target: existing, line_id: "existing-email" };
  const proposal: SavePlan = { ...plan, lines: [...plan.lines, existingEmail] };
  const draft: PlanDraft = {
    lines: [
      { line_id: newDeal.line_id, selected: false, edits: { name: "Unsaved deal" } },
      { line_id: contact.line_id, selected: true, edits: {} },
      { line_id: date.line_id, selected: false },
      { line_id: email.line_id, selected: true },
      {
        line_id: existingEmail.line_id,
        selected: true,
        edits: {
          recipients: " FIRST@example.test;second@example.test, third@example.test ",
          subject: "Edited subject",
        },
      },
    ],
  };
  assert.deepEqual(planSelection(proposal, draft), [
    { line_id: "link" },
    {
      line_id: "existing-email",
      edits: {
        recipients: ["first@example.test", "second@example.test", "third@example.test"],
        subject: "Edited subject",
      },
    },
  ]);
  assert.deepEqual(
    planSelection(plan, selected),
    plan.lines.map(({ line_id }) => ({ line_id })),
  );
});

test("the editor disables dependent email until its new deal is selected again", async (t) => {
  let changed: PlanDraft = selected;
  const { host } = await mount(
    t,
    createElement(Editor, {
      onEdit: (next) => {
        changed = next;
      },
    }),
  );
  const [dealChoice, contactChoice, , emailChoice] = checkboxes(host);
  assert.ok(dealChoice && contactChoice && emailChoice);
  assert.equal(emailChoice.checked, true);
  assert.equal(emailChoice.disabled, false);
  await act(() => dealChoice.click());
  assert.equal(changed.lines[0]?.selected, false);
  assert.equal(contactChoice.checked, true);
  assert.equal(contactChoice.disabled, false);
  assert.equal(emailChoice.checked, false);
  assert.equal(emailChoice.disabled, true);
  assert.equal(emailChoice.closest("li")?.querySelector("fieldset")?.disabled, true);
  assert.match(host.textContent, /Include the new deal to save this draft\./);
  await act(() => dealChoice.click());
  assert.equal(emailChoice.checked, true);
  assert.equal(emailChoice.disabled, false);
  assert.equal(emailChoice.closest("li")?.querySelector("fieldset")?.disabled, false);
  assert.doesNotMatch(host.textContent, /Include the new deal/);
  await act(() => emailChoice.click());
  assert.equal(changed.lines.find(({ line_id }) => line_id === email.line_id)?.selected, false);
});

test("the editor preserves unknown choices and removes edits restored to their original values", async (t) => {
  let changed: PlanDraft = selected;
  const { host, window } = await mount(
    t,
    createElement(Editor, {
      onEdit: (next) => {
        changed = next;
      },
    }),
  );
  async function pick(field: HTMLSelectElement, value: string) {
    await act(() => {
      field.value = value;
      field.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  }
  const phase = select(host, "Phase");
  const dealType = select(host, "Deal type");
  assert.equal(phase.selectedOptions[0]?.text, "future phase");
  assert.equal(phase.value, "future_phase");
  await pick(phase, "research");
  await pick(dealType, "");
  assert.deepEqual(changed.lines[0]?.edits, { phase: "research", kind: null });
  await pick(dealType, "lease");
  assert.deepEqual(changed.lines[0]?.edits, { phase: "research" });
  assert.deepEqual(planSelection(plan, changed)[0], { line_id: "new-deal", edits: { phase: "research" } });
});

test("saved targets prefer the committed deal name and fall back to the proposed name", () => {
  const committed = applied(newDeal.line_id, {
    kind: "new_deal",
    fields: { ...newDeal.fields, name: "Committed example deal" },
  });
  assert.equal(savedPlanTarget(plan, receipt(committed), existing), existing.label);
  assert.equal(savedPlanTarget(plan, receipt(committed), email.target), "Committed example deal");
  assert.equal(
    savedPlanTarget(plan, receipt(applied(newDeal.line_id, { kind: "new_deal" })), email.target),
    newDeal.fields.name,
  );
  assert.equal(savedPlanTarget(plan, receipt(committed), { line_id: "missing" }), undefined);
});

test("planEmailLine finds the first applied requirement draft across mixed outcomes", () => {
  const appliedEmail = applied("second-draft", { kind: "requirement_email" });
  const failed = { line_id: email.line_id, status: "failed", error: "target_changed" } as const;
  assert.equal(planEmailLine({ kind: "preference" }), undefined);
  assert.equal(planEmailLine(null), undefined);
  assert.equal(planEmailLine(receipt(failed)), undefined);
  assert.equal(planEmailLine(receipt(failed, applied("link", { kind: "client_contact" }), appliedEmail)), appliedEmail);
});

const unexpectedFetch: DocFetch = async () => {
  assert.fail("Rendering a receipt must not send an undo request");
};

test("saved results identify committed edits, disambiguate repeated labels, and show every line outcome", async (t) => {
  const dateLine = applied(date.line_id, {
    kind: "critical_date",
    fields: { ...date.fields, kind: "lease_end", due_on: "2027-01-05" },
  });
  const dealLine = applied(newDeal.line_id, {
    kind: "new_deal",
    fields: { ...newDeal.fields, name: "Committed example deal" },
  });
  const failures = [
    ["guidance_changed", "The guidance for this task changed. Ask Doc for a fresh proposal."],
    ["target_changed", "The record has changed."],
    ["version_conflict", "The record has changed."],
    ["deal_name_exists", "A deal with this name already exists."],
    ["other", "Doc couldn’t save this change."],
  ] as const;
  const cases = failures.map(([error], index) => ({ ...date, line_id: `failed-${index}`, error }));
  const proposal: SavePlan = {
    ...plan,
    lines: [
      ...plan.lines,
      { ...date, line_id: "second-date" },
      ...cases,
      { ...date, line_id: "blocked-date" },
      { ...date, line_id: "skipped-date" },
    ],
  };
  const saved = receipt(
    dealLine,
    applied(contact.line_id, { kind: "client_contact", contact_label: "Committed example contact" }),
    dateLine,
    applied(email.line_id, { kind: "requirement_email" }),
    { ...dateLine, line_id: "second-date" },
    ...cases.map(({ line_id, error }) => ({ line_id, status: "failed" as const, error })),
    { line_id: "blocked-date", status: "blocked" },
    { line_id: "skipped-date", status: "skipped" },
  );
  const { host } = await mount(
    t,
    createElement(SavedPlan, { turnId, plan: proposal, receipt: saved, docFetch: unexpectedFetch }),
  );
  assert.deepEqual(
    [...host.querySelectorAll('[aria-label="Save results"] > li')].map((line) => line.textContent),
    [
      "Deal saved · Committed example deal (change 1) · Open deal",
      "Client contact linked · Committed example contact · Open deal",
      "Critical date saved · Lease expiration on Jan 5, 2027 (change 3) · Open deal",
      "Requirement email draft saved · Committed example deal (change 4) · Saved for review · Open deal",
      "Critical date saved · Lease expiration on Jan 5, 2027 (change 5) · Open deal",
      ...failures.map(([, message]) => `Rent start · ${message}`),
      "Rent start · Didn’t run",
      "Rent start · Skipped",
    ],
  );
});

for (const [proposed, success] of [
  [contact, "Contact link undone"],
  [date, "Critical date undone"],
] as const) {
  test(`Undo changes a saved ${proposed.kind} only after receiving its matching receipt`, async (t) => {
    const undo = { idempotency_key: key };
    const line = { ...applied(proposed.line_id, { kind: proposed.kind }), undo };
    const docFetch: DocFetch = async (path, schema, options) => {
      assert.equal(path, `/turns/${turnId}/confirmation/${proposed.line_id}/undo`);
      assert.deepEqual(options?.body, undo);
      assert.equal(options?.signal?.aborted, false);
      return schema.parse({ result: { ...line.result, kind: "save_plan_undo", line_id: proposed.line_id } });
    };
    const { host } = await mount(t, createElement(SavedPlan, { turnId, plan, receipt: receipt(line), docFetch }));
    const button = host.querySelector("button");
    assert.ok(button);
    assert.equal(button.textContent, "Undo");
    await act(async () => button.click());
    assert.ok(host.textContent.includes(success));
    assert.equal(host.querySelector("button"), null);
    assert.equal(host.querySelector('[role="alert"]'), null);
  });
}

for (const failure of ["version_conflict", "request", "line_id", "id", "deal_id"] as const) {
  test(`Undo reports ${failure} and offers retry only if the outcome is uncertain`, async (t) => {
    const line = { ...applied(date.line_id, { kind: date.kind }), undo: { idempotency_key: key } };
    const docFetch: DocFetch = async (_path, schema) => {
      if (failure === "version_conflict") throw new DocRequestFailed(409, { error: "version_conflict" });
      if (failure === "request") throw Error("Example request failed");
      return schema.parse({
        result: {
          ...line.result,
          kind: "save_plan_undo",
          line_id: date.line_id,
          [failure]: failure === "line_id" ? contact.line_id : key,
        },
      });
    };
    const { host } = await mount(t, createElement(SavedPlan, { turnId, plan, receipt: receipt(line), docFetch }));
    const button = host.querySelector("button");
    assert.ok(button);
    await act(async () => button.click());
    const changed = failure === "version_conflict";
    assert.equal(
      host.querySelector('[role="alert"]')?.textContent,
      changed
        ? "The deal has changed. Open the deal to review it."
        : "Doc couldn’t tell if this was undone. Try again.",
    );
    assert.equal(host.querySelector("button")?.textContent, changed ? undefined : "Retry Undo");
    assert.doesNotMatch(host.textContent, /Critical date undone/);
  });
}
