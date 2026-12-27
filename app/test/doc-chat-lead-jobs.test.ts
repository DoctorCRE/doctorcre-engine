import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { z } from "zod";
import type { DocChildJob as ChildJob } from "../../shared/doc.ts";

type QueueProps = {
  chatId: string;
  parent: string | undefined;
  jobs: ChildJob[];
  initialJob: string | undefined;
  initialQuestion: string | undefined;
  onCloseAdd(): void;
  onJobs(jobs: ChildJob[]): void;
  childKeyStorage(jobId: string): { read(): string; write(text: string): void } | undefined;
  docFetch: <T>(
    path: string,
    schema: z.ZodType<T>,
    options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
  ) => Promise<T>;
};

type LeadJobComponents = {
  LeadJobCount: ComponentType<{ total: number; waiting: number }>;
  LeadJobAnswer: ComponentType<{
    question: NonNullable<ChildJob["question"]>;
    busy: boolean;
    focusOnOpen: boolean;
    onAnswer(answer: string): void;
  }>;
  ReviewedPreview: ComponentType<{ jobs: ChildJob[] }>;
  LeadJobs: ComponentType<QueueProps>;
};

const uiSource = new URL("../src/ui/", import.meta.url).href;
const campaignSession = new URL("lead-management/ui-private-session.generated.js", uiSource).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === campaignSession) return { url: campaignSession, shortCircuit: true };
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
    if (url === campaignSession) {
      return {
        format: "module",
        source: "export const sessionFetch = (...args) => fetch(...args)",
        shortCircuit: true,
      };
    }
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});

const { window } = new JSDOM("");
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
window.HTMLElement.prototype.scrollIntoView = () => {};
window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
window.HTMLDialogElement.prototype.close = function () {
  this.open = false;
  this.dispatchEvent(new window.Event("close"));
};
const { createRoot } = await import("react-dom/client");
const require = createRequire(import.meta.url);
const {
  LeadJobAnswer,
  LeadJobCount,
  LeadJobs,
  ReviewedPreview,
}: LeadJobComponents = require("../src/ui/doc-chat-lead-jobs.tsx");
const { DocRequestFailed }: { DocRequestFailed: new (status: number, payload: unknown) => Error } = await import(
  new URL("doc-email-card.tsx", uiSource).href
);

test.after(() => {
  window.close();
  hook.deregister();
});

const host = window.document.createElement("main");
window.document.body.append(host);
const guid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const chatId = guid(1);
const parent = guid(2);
const leadId = guid(10);
const campaignUrl = "/api/engine/lead-management";
const question = { id: guid(20), text: "Which example market?" };

function job(queue_position: number, fields: Partial<ChildJob> = {}): ChildJob {
  return {
    id: guid(30 + queue_position),
    conversation_id: chatId,
    parent_turn_id: parent,
    lead_id: guid(40 + queue_position),
    queue_position,
    prompt: `Research example lead ${queue_position}.`,
    state: "ready",
    question: null,
    result: null,
    retry_of: null,
    ...fields,
  };
}

async function mount(t: TestContext, element: ReactElement) {
  const root = createRoot(host);
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(() => root.unmount());
  };
  t.after(unmount);
  const render = (child: ReactElement) => act(async () => root.render(child));
  await render(element);
  return { render, unmount };
}

function button(name: string, scope: ParentNode = host) {
  const match = [...scope.querySelectorAll("button")].find((element) => element.textContent?.trim() === name);
  assert.ok(match, `Missing button ${name}`);
  return match;
}

function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, scope: ParentNode = host) {
  const match = scope.querySelector(tag);
  assert.ok(match, `Missing ${tag}`);
  return match;
}

function click(target: HTMLElement) {
  return act(async () => target.click());
}

function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
  assert.ok(setter);
  return act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

function sequence(number: number, name: string, active = true, hasSteps = true) {
  return {
    id: guid(number),
    slug: `example-${number}`,
    name,
    play_category: "associate",
    vertical: null,
    description: "",
    active,
    updated_at: "2026-01-01T00:00:00Z",
    steps: hasSteps
      ? [
          {
            id: guid(70 + number),
            step_order: 1,
            delay_days: 0,
            subject_template: "Example subject",
            body_template: "Example note.",
            offer_label: "Example offer",
          },
        ]
      : [],
  };
}

const queueProps: QueueProps = {
  chatId,
  parent: undefined,
  jobs: [],
  initialJob: undefined,
  initialQuestion: undefined,
  onCloseAdd() {},
  onJobs() {},
  childKeyStorage: () => undefined,
  async docFetch(path) {
    assert.fail(`Unexpected Doc request ${path}`);
  },
};

test("the count omits an empty queue and marks one or several waiting jobs", () => {
  const count = (total: number, waiting: number) =>
    renderToStaticMarkup(createElement(LeadJobCount, { total, waiting }));
  assert.equal(count(0, 0), "");
  assert.equal(count(3, 0), '<span class="doc-chat__jobs-count">3 total</span>');
  assert.match(count(3, 1), /class="doc-chat__jobs-waiting">1 needs an answer/);
  assert.match(count(3, 2), /class="doc-chat__jobs-waiting">2 need an answer/);
});

test("an opened question takes focus and submits only a valid trimmed answer", async (t) => {
  const answers: string[] = [];
  const answer = (busy: boolean) =>
    createElement(LeadJobAnswer, { question, busy, focusOnOpen: true, onAnswer: (text) => answers.push(text) });
  const { render } = await mount(t, answer(false));
  const input = element("textarea");
  const send = button("Send answer");
  assert.match(host.textContent ?? "", /Which example market\?/);
  assert.equal(window.document.activeElement, input);
  assert.equal(send.disabled, true);
  await edit(input, "   ");
  assert.equal(send.disabled, true);
  await edit(input, "  Example market  ");
  await render(answer(true));
  assert.equal(send.disabled, true);
  await click(send);
  assert.deepEqual(answers, []);
  await render(answer(false));
  assert.equal(send.disabled, false);
  await click(send);
  assert.deepEqual(answers, ["Example market"]);
});

test("the preview filters sequences, lists job exclusions and approves the reviewed messages", async (t) => {
  const approval = Promise.withResolvers<Response>();
  const missing = job(5);
  const excluded = job(9);
  const jobs = [job(2), missing, excluded];
  const preview = {
    batch_id: guid(67),
    preview_fingerprint: "a".repeat(64),
    previews: [
      {
        recipient_email: "lead@example.test",
        step_order: 1,
        delay_days: 0,
        subject: "Example subject",
        body: "Example note.",
      },
    ],
    missing_contact: [{ candidate_id: missing.lead_id }],
    excluded: [{ candidate_id: excluded.lead_id, reason: "Example exclusion" }],
  };
  const requests: { path: string; body: unknown }[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init?: RequestInit) => {
    if (path === `${campaignUrl}/sequences`) {
      return Response.json({
        sequences: [
          sequence(60, "Inactive sequence", false),
          sequence(61, "Empty sequence", true, false),
          sequence(62, "First sequence"),
          sequence(63, "Second sequence"),
        ],
      });
    }
    requests.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    if (path === `${campaignUrl}/campaigns/enroll`) return Response.json(preview);
    if (path === `${campaignUrl}/campaigns/approve-batch`) return approval.promise;
    assert.fail(`Unexpected campaign request ${path}`);
  });
  await mount(t, createElement(ReviewedPreview, { jobs }));
  const select = element("select");
  assert.deepEqual(
    [...select.options].map((option) => option.text),
    ["First sequence", "Second sequence"],
  );
  assert.equal(select.value, guid(62));
  await act(async () => {
    select.value = guid(63);
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await click(button("Preview 3 reviewed leads"));
  assert.equal(host.querySelector('[role="status"]')?.textContent, "1 message to review");
  assert.match(host.textContent ?? "", /No email on file for job #5\./);
  assert.match(host.textContent ?? "", /Not added: #9\./);
  assert.equal(element("summary").textContent, "Touch 1 · lead@example.test · Example subject");
  assert.equal(element("p", element("details")).textContent, "Example note.");
  const approve = button("Approve these messages");
  await click(approve);
  assert.equal(approve.disabled, true);
  await act(async () => approval.resolve(Response.json({ approved: 1, sends_queued: 2 })));
  assert.equal(host.querySelector('[role="status"]')?.textContent, "1 enrolled · 2 sends scheduled");
  assert.equal(host.querySelector('section[aria-label="Reviewed leads preview"]'), null);
  assert.deepEqual(requests, [
    {
      path: `${campaignUrl}/campaigns/enroll`,
      body: { sequence_id: guid(63), child_job_ids: jobs.map(({ id }) => id), allow_mx_only: false },
    },
    {
      path: `${campaignUrl}/campaigns/approve-batch`,
      body: { batch_id: preview.batch_id, preview_fingerprint: preview.preview_fingerprint, allow_mx_only: false },
    },
  ]);
});

test("the phone toggle clears the selected job while Reviewed controls the preview", async (t) => {
  const ready = job(1, { result: { text: "Example result.", href: "/example" } });
  const waiting = job(2, { state: "needs_answer", question });
  t.mock.method(globalThis, "fetch", async (path: string) => {
    assert.equal(path, `${campaignUrl}/sequences`);
    return Response.json({ sequences: [sequence(61, "Empty sequence", true, false)] });
  });
  await mount(t, createElement(LeadJobs, { ...queueProps, jobs: [ready, waiting], initialJob: waiting.id }));
  const queue = element("section");
  const answer = button("Answer");
  assert.equal(queue.id, "docLeadJobs");
  assert.equal(queue.dataset.shown, "true");
  assert.equal(button("Hide").getAttribute("aria-controls"), queue.id);
  assert.equal(answer.getAttribute("aria-expanded"), "true");
  assert.equal(element("h3").textContent, "Job #2");
  await click(button("View result"));
  assert.equal(answer.getAttribute("aria-expanded"), "false");
  assert.equal(element("h3").textContent, "Job #1");
  assert.match(host.textContent ?? "", /Example result\./);
  await click(button("Hide"));
  assert.equal(queue.dataset.shown, undefined);
  assert.equal(button("Show").getAttribute("aria-expanded"), "false");
  assert.equal(host.querySelector("h3"), null);
  await click(button("Show"));
  assert.equal(queue.dataset.shown, "true");
  assert.equal(host.querySelector("h3"), null);
  assert.equal(host.querySelectorAll('input[type="checkbox"]').length, 1);
  const reviewed = element("input");
  await click(reviewed);
  assert.equal(reviewed.checked, true);
  assert.match(host.textContent ?? "", /No active sequence can take these leads\./);
  await click(reviewed);
  assert.equal(reviewed.checked, false);
  assert.doesNotMatch(host.textContent ?? "", /No active sequence/);
});

test("the queue uses the picked lead and trimmed instructions and reuses the batch key after a failed request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(window, "setTimeout", globalThis.setTimeout);
  const queued = job(1, { lead_id: leadId, state: "queued" });
  const writes: (object | undefined)[] = [];
  const updates: ChildJob[][] = [];
  let closed = 0;
  const docFetch: QueueProps["docFetch"] = async <T>(
    path: string,
    schema: z.ZodType<T>,
    options?: { body?: object },
  ) => {
    if (path === "/records?query=Example") {
      return schema.parse({
        records: [
          { ref: { kind: "lead", id: leadId }, label: "Example practice", city: "Example North" },
          { ref: { kind: "deal", id: guid(11) }, label: "Example deal", city: null },
        ],
      });
    }
    assert.equal(path, `/conversations/${chatId}/turns/${parent}/child-jobs`);
    writes.push(options?.body);
    if (writes.length === 1) throw new DocRequestFailed(409, { reason: "held_by_partner" });
    return schema.parse({ child_jobs: [queued] });
  };
  await mount(
    t,
    createElement(LeadJobs, {
      ...queueProps,
      parent,
      docFetch,
      onCloseAdd: () => {
        closed += 1;
      },
      onJobs: (jobs) => updates.push(jobs),
    }),
  );
  const queue = button("Queue lead jobs");
  assert.doesNotMatch(document.body.textContent, /five active jobs|two at a time/i);
  const instructions = element("textarea");
  assert.equal(queue.disabled, true);
  await click(button("Pick a lead"));
  const dialog = element("dialog");
  await edit(element("input", dialog), " Example ");
  await act(async () => t.mock.timers.tick(200));
  const choices = [...dialog.querySelectorAll<HTMLButtonElement>("li button")];
  assert.equal(choices.length, 1);
  const [choice] = choices;
  assert.ok(choice);
  assert.equal(choice.textContent, "Example practiceLead · Example North");
  await click(choice);
  assert.equal(dialog.isConnected, false);
  assert.equal(queue.disabled, true);
  assert.match(
    host.querySelector('[aria-label="Selected leads"]')?.textContent ?? "",
    /Example practice · Example North/,
  );
  await edit(instructions, "  Research the example lead.  ");
  assert.equal(queue.disabled, false);
  await click(queue);
  assert.match(
    host.querySelector('[role="alert"]')?.textContent ?? "",
    /Another partner is working one of these leads/,
  );
  assert.equal(closed, 0);
  await click(queue);
  assert.equal(writes.length, 2);
  const [first, second] = writes;
  assert.deepEqual(second, first);
  assert.partialDeepStrictEqual(first, { jobs: [{ lead_id: leadId, prompt: "Research the example lead." }] });
  assert.match(JSON.stringify(first), /"idempotency_key":"[0-9a-f-]{36}"/);
  assert.deepEqual(updates, [[queued]]);
  assert.equal(closed, 1);
  assert.equal(instructions.value, "");
  assert.equal(host.querySelector('[aria-label="Selected leads"]'), null);
  assert.equal(host.querySelector('[role="alert"]'), null);
});

test("retry uses the failed job’s stored key and keeps it across an uncertain receipt", async (t) => {
  const failed = job(1, { state: "failed" });
  const retry = job(2, { state: "queued", retry_of: failed.id });
  const writes: (object | undefined)[] = [];
  const updates: ChildJob[][] = [];
  const storedKeys: string[] = [];
  const persistedKey = guid(95);
  let stored = persistedKey;
  const docFetch: QueueProps["docFetch"] = async <T>(
    path: string,
    schema: z.ZodType<T>,
    options?: { body?: object },
  ) => {
    assert.equal(path, `/child-jobs/${failed.id}/retry`);
    writes.push(options?.body);
    return schema.parse(writes.length === 1 ? { ...retry, retry_of: guid(99) } : retry);
  };
  const props: QueueProps = {
    ...queueProps,
    jobs: [failed],
    docFetch,
    onJobs: (jobs) => updates.push(jobs),
    childKeyStorage: (jobId) => {
      assert.equal(jobId, failed.id);
      return { read: () => stored, write: (key) => storedKeys.push(key) };
    },
  };
  const { render } = await mount(t, createElement(LeadJobs, props));
  await click(button("Retry"));
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Couldn’t confirm this lead job change/);
  assert.deepEqual(updates, []);
  stored = guid(96);
  await click(button("Retry"));
  assert.deepEqual(writes, [{ idempotency_key: persistedKey }, { idempotency_key: persistedKey }]);
  assert.deepEqual(storedKeys, [persistedKey, persistedKey]);
  assert.deepEqual(updates, [[retry]]);
  await render(createElement(LeadJobs, { ...props, jobs: [failed, retry] }));
  assert.ok(![...host.querySelectorAll("button")].some(({ textContent }) => textContent === "Retry"));
});

test("unmount aborts an in-flight job change and discards its late receipt", async (t) => {
  const working = job(1, { state: "working" });
  const response = Promise.withResolvers<ChildJob>();
  const updates: ChildJob[][] = [];
  let signal: AbortSignal | undefined;
  const docFetch: QueueProps["docFetch"] = async <T>(
    path: string,
    schema: z.ZodType<T>,
    options?: { signal?: AbortSignal },
  ) => {
    assert.equal(path, `/child-jobs/${working.id}/cancel`);
    signal = options?.signal;
    return schema.parse(await response.promise);
  };
  const { unmount } = await mount(
    t,
    createElement(LeadJobs, { ...queueProps, jobs: [working], docFetch, onJobs: (jobs) => updates.push(jobs) }),
  );
  const cancel = button("Cancel");
  await click(cancel);
  assert.equal(cancel.disabled, true);
  assert.equal(signal?.aborted, false);
  await unmount();
  assert.equal(signal?.aborted, true);
  await act(async () => response.resolve({ ...working, state: "cancelled" }));
  assert.deepEqual(updates, []);
});
