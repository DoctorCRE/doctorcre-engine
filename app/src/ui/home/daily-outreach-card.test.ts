/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement, Fragment } from "react";
import type { LeadDailyOutreach } from "../../../../shared/lead-management-wire.ts";
import { createLeadClient, type LeadClient } from "../lead-management/client.ts";

type CardModule = typeof import("./daily-outreach-card.tsx");

const require = createRequire(import.meta.url);
// Query ships separate ESM and CommonJS builds; the CommonJS bundle below must see this same QueryClient context.
const query = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { QueryClient, QueryClientProvider, notifyManager } = query;

const compiled = await build({
  entryPoints: [new URL("./daily-outreach-card.tsx", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  logLevel: "silent",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const moduleBag: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), moduleBag, moduleBag.exports);
// Built directly from app/src/ui/home/daily-outreach-card.tsx in this checkout.
const { DailyOutreachDetail, DailyOutreachRows, useDailyOutreach } = moduleBag.exports as CardModule;

// eslint-disable-next-line no-restricted-syntax -- Query runs each notice once on a microtask instead of a timer, so answers settle before assertions.
notifyManager.setScheduler((callback) => queueMicrotask(callback));
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
// React DOM decides at load whether the page fires input events, so it loads once the page exists.
const { createRoot } = await import("react-dom/client");

const api = "/api/engine/lead-management/outreach/daily-batch";
const fingerprint = "a".repeat(64);

function draft(n: number, name: string): LeadDailyOutreach["drafts"][number] {
  return {
    enrollment_id: `00000000-0000-4000-8000-00000000030${n}`,
    profile_id: `00000000-0000-4000-8000-00000000040${n}`,
    name,
    vertical: "dental",
    city: "Example City",
    sequence_name: "Dental and Optometry Associates",
    reason: "Associate planning a first office · verified email",
    touches: [1, 2, 3].map((step_order) => ({
      step_order,
      delay_days: (step_order - 1) * 7,
      subject: `Example subject ${step_order}`,
      body: `Example note ${step_order} for ${name}.`,
    })),
  };
}

function batch(patch: Partial<LeadDailyOutreach> = {}): LeadDailyOutreach {
  return {
    schema_version: "lead-daily-outreach.v1",
    date: "2026-12-15",
    state: "ready",
    preview_fingerprint: fingerprint,
    approved: 0,
    drafts: [draft(1, "Avery Example"), draft(2, "Blair Example")],
    ...patch,
  };
}

type Reply = { status: number; body: unknown };
type Call = { path: string; method: string; body: unknown };

async function flush(work: () => unknown = () => {}): Promise<void> {
  await act(async () => {
    await work();
    // Event-loop turns only, no clock: the answer, its body read, Query's notice and the mutation settle.
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    await turn();
    await turn();
    await turn();
    await turn();
  });
}

/** Home's wiring: the list sits in the queue and the picked draft fills the detail pane. */
function Desk(props: { client: LeadClient; store: Pick<Storage, "getItem" | "setItem">; readOnly: boolean }) {
  const outreach = useDailyOutreach({ enabled: true, ...props });
  return createElement(
    Fragment,
    null,
    createElement(
      "div",
      { className: "queue" },
      createElement(DailyOutreachRows, { outreach, locked: false }),
      // Picking any other move clears the outreach pick, as Home's selectMove does.
      createElement("button", { type: "button", className: "other-move", onClick: () => outreach.pick(null) }),
    ),
    createElement("div", { className: "pane" }, createElement(DailyOutreachDetail, { outreach, phone: false })),
  );
}

async function mount(answer: (call: Call) => Reply | Promise<Reply>, readOnly = false) {
  const calls: Call[] = [];
  const client = createLeadClient(async (path, init) => {
    const call = {
      path,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const reply = await answer(call);
    return Response.json(reply.body, { status: reply.status });
  });
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.append(host);
  const queries = new QueryClient({
    // eslint-disable-next-line no-restricted-syntax -- Matches Home's client: a failed read stops after one attempt and schedules no retry timer.
    defaultOptions: { queries: { retry: false, gcTime: Number.POSITIVE_INFINITY } },
  });
  const root = createRoot(host);
  const element = createElement(Desk, { client, store, readOnly });
  await flush(() => root.render(createElement(QueryClientProvider, { client: queries }, element)));
  return {
    calls,
    values,
    text: () => host.textContent ?? "",
    all: (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)],
    pane: () => host.querySelector(".pane")?.textContent ?? "",
    async click(selector: string) {
      const target = host.querySelector<HTMLElement>(selector);
      assert.ok(target, `${selector} is shown`);
      await flush(() => target.click());
    },
    async type(selector: string, value: string) {
      const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
      assert.ok(field, `${selector} is shown`);
      // React tracks the value through the element's own setter, so typing sets it there before the input event.
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
      await flush(() => {
        setter?.call(field, value);
        field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    },
    value: (selector: string) => host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)?.value,
    disabled: (selector: string) => host.querySelector<HTMLButtonElement>(selector)?.disabled,
    async refresh() {
      await flush(() => queries.refetchQueries({ queryKey: ["home-daily-outreach"] }));
    },
    async unmount() {
      await flush(() => root.unmount());
      queries.clear();
      host.remove();
    },
  };
}

const row = ".queue .home-move-row";
const approve = ".home-daily-outreach-approve";

test("Home lists today's drafts as rows, opens each written draft in the pane, skips one, then approves the rest", async () => {
  let current = batch();
  const home = await mount(({ path, method, body }) => {
    if (method === "GET" && path === api) return { status: 200, body: current };
    if (path === `${api}/skip`) {
      assert.deepEqual(body, { enrollment_id: draft(2, "").enrollment_id });
      current = batch({ drafts: [draft(1, "Avery Example")], preview_fingerprint: "b".repeat(64) });
      return { status: 200, body: current };
    }
    if (path === `${api}/approve`) {
      assert.deepEqual(body, { preview_fingerprint: "b".repeat(64) });
      return {
        status: 200,
        body: {
          batch_id: draft(9, "").enrollment_id,
          approved: 1,
          sends_queued: 3,
          first_scheduled_at: "2026-12-15T14:05:00Z",
          excluded: [],
        },
      };
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  assert.equal(home.all(".queue .home-move-row").length, 2);
  assert.equal(home.all("details").length, 0, "no draft hides behind an expander");
  assert.equal(home.all("input[type=checkbox]").length, 0);
  assert.deepEqual(
    home
      .all(row)
      .map((button) => [button.querySelector(".v2-row-title")?.textContent, button.getAttribute("aria-pressed")]),
    [
      ["Avery Example", "false"],
      ["Blair Example", "false"],
    ],
  );
  assert.match(home.all(row)[0]?.textContent ?? "", /Dental · Example City · Dental and Optometry Associates/);
  assert.equal(home.pane(), "", "the pane stays with the queue until a draft is picked");

  await home.click(row);
  assert.equal(home.all(row)[0]?.getAttribute("aria-pressed"), "true");
  assert.match(home.pane(), /Avery Example/);
  assert.match(home.pane(), /1 of 2/);
  assert.match(home.pane(), /Associate planning a first office · verified email/);
  assert.match(home.pane(), /Example subject 1Example note 1 for Avery Example\./);
  assert.doesNotMatch(home.pane(), /Example subject 2/, "only Touch 1 is shown");
  assert.equal(
    home
      .all(".pane a")
      .find((link) => /Open lead/.test(link.textContent ?? ""))
      ?.getAttribute("href"),
    `/leads/${draft(1, "").profile_id}`,
  );
  assert.equal(home.all(approve)[0]?.textContent, "Approve all 2 & send");
  assert.ok(home.all(".pane [aria-label='Previous draft']")[0]?.hasAttribute("disabled"));

  await home.click(".pane [aria-label='Next draft']");
  assert.match(home.pane(), /Blair Example/);
  assert.equal(home.all(row)[1]?.getAttribute("aria-pressed"), "true");
  assert.ok(home.all(".pane [aria-label='Next draft']")[0]?.hasAttribute("disabled"));

  await home.click(".pane .home-daily-outreach-skip");
  assert.equal(home.all(".queue .home-move-row").length, 1);
  assert.doesNotMatch(home.text(), /Blair Example/);
  assert.match(home.pane(), /Avery Example/, "skipping the last draft opens the one before it");

  await home.click(approve);
  assert.match(home.text(), /1 approved\. Touch 1 starts today through Outlook; Touch 2 and 3 follow automatically\./);
  assert.equal(home.all(approve).length, 0);
  assert.equal(home.pane(), "", "after approval the pane returns to the queue");
  assert.equal(home.all("a[href='/leads?tab=campaigns']").length, 1);
  assert.deepEqual(
    home.calls.map(({ method, path }) => `${method} ${path.slice(api.length) || "/"}`),
    ["GET /", "POST /skip", "POST /approve"],
  );
  await home.unmount();
});

test("skipping the open draft opens the next one, and skipping the last leaves the pane to the queue", async () => {
  let current = batch({ drafts: [draft(1, "Avery Example"), draft(2, "Blair Example"), draft(3, "Casey Example")] });
  const home = await mount(({ method, body }) => {
    if (method === "GET") return { status: 200, body: current };
    const drafts = current.drafts.filter((left) => !JSON.stringify(body).includes(left.enrollment_id));
    current = drafts.length
      ? batch({ drafts, preview_fingerprint: "c".repeat(64) })
      : batch({ state: "settled", drafts, preview_fingerprint: null });
    return { status: 200, body: current };
  });
  const [, blair] = home.all(row);
  assert.ok(blair);
  await flush(() => blair.click());
  await home.click(".pane .home-daily-outreach-skip");
  assert.match(home.pane(), /Casey Example/, "the draft after the skipped one opens");
  assert.match(home.pane(), /2 of 2/);
  assert.equal(home.all(".pane [aria-label='Next draft']")[0]?.hasAttribute("disabled"), true);
  await home.click(".pane .home-daily-outreach-skip");
  assert.match(home.pane(), /Avery Example/, "skipping the last draft opens the one before it");
  assert.match(home.pane(), /1 of 1/);
  await home.click(".pane .home-daily-outreach-skip");
  assert.equal(home.pane(), "");
  assert.equal(home.text(), "");
  await home.unmount();
});

test("a Skip that answers after the partner opened another draft leaves that draft open", async () => {
  let current = batch({ drafts: [draft(1, "Avery Example"), draft(2, "Blair Example"), draft(3, "Casey Example")] });
  let answer = (_reply: Reply) => {};
  const home = await mount(({ method }) => {
    if (method === "GET") return { status: 200, body: current };
    current = batch({ drafts: current.drafts.slice(1), preview_fingerprint: "c".repeat(64) });
    return new Promise<Reply>((resolve) => {
      answer = resolve;
    });
  });
  await home.click(row);
  await home.click(".pane .home-daily-outreach-skip");
  const casey = home.all(row)[2];
  assert.ok(casey);
  await flush(() => casey.click());
  assert.match(home.pane(), /Casey Example/);
  await flush(() => answer({ status: 200, body: current }));
  assert.equal(home.all(".queue .home-move-row").length, 2);
  assert.match(home.pane(), /Casey Example/, "the answer does not pull the pane back to the skipped draft's place");
  await home.unmount();
});

test("the pane shows the prospect in natural case and the draft exactly as the Engine queues it", async () => {
  const shouted = {
    ...draft(1, "AVERY EXAMPLE"),
    city: "EXAMPLE BEACH",
    touches: [
      {
        step_order: 1,
        delay_days: 0,
        subject: "*Confidential* space in EXAMPLE BEACH",
        body: "AVERY,\n\nA suite in EXAMPLE BEACH.\n\nBest regards,\nJoe Example",
      },
    ],
  };
  const home = await mount(() => ({ status: 200, body: batch({ drafts: [shouted] }) }));
  assert.equal(home.all(row)[0]?.querySelector(".v2-row-title")?.textContent, "Avery Example");
  assert.match(home.all(row)[0]?.textContent ?? "", /Dental · Example Beach ·/);
  await home.click(row);
  assert.ok(home.pane().includes("*Confidential* space in EXAMPLE BEACH"), home.pane());
  assert.ok(home.pane().includes("AVERY,\n\nA suite in EXAMPLE BEACH.\n\nBest regards,\nJoe Example"), home.pane());
  await home.unmount();
});

test("Home drafts today's batch once a day in a writable session", async () => {
  const drafted = await mount(({ method }) =>
    method === "GET"
      ? { status: 200, body: batch({ state: "unprepared", preview_fingerprint: null, drafts: [] }) }
      : { status: 200, body: batch() },
  );
  assert.deepEqual(
    drafted.calls.map(({ method, path }) => `${method} ${path}`),
    [`GET ${api}`, `POST ${api}/prepare`],
  );
  assert.equal(drafted.all(".queue .home-move-row").length, 2);
  assert.equal(drafted.values.get("doctorcre-daily-outreach:2026-12-15"), "1");

  await drafted.refresh();
  assert.deepEqual(
    drafted.calls.map(({ method }) => method),
    ["GET", "POST", "GET"],
  );
  assert.equal(drafted.text(), "");
  await drafted.unmount();
});

test("Home reads the unprepared batch without drafting in a read-only session", async () => {
  const unprepared = batch({ state: "unprepared", preview_fingerprint: null, drafts: [] });
  const readOnly = await mount(() => ({ status: 200, body: unprepared }), true);
  assert.deepEqual(
    readOnly.calls.map(({ method }) => method),
    ["GET"],
  );
  assert.equal(readOnly.values.size, 0);
  assert.equal(readOnly.text(), "");
  await readOnly.unmount();
});

test("Home shows nothing for a settled, paused or unavailable batch and keeps a changed batch for review", async () => {
  const quiet = async (reply: Reply) => {
    const home = await mount(() => reply);
    assert.equal(home.text(), "");
    await home.unmount();
  };
  await quiet({ status: 200, body: batch({ state: "settled", preview_fingerprint: null, drafts: [], approved: 5 }) });
  await quiet({ status: 200, body: batch({ state: "paused", preview_fingerprint: null, drafts: [] }) });
  await quiet({ status: 503, body: { error: "database_unavailable" } });

  const changed = await mount(({ method }) =>
    method === "GET" ? { status: 200, body: batch() } : { status: 409, body: { error: "batch_preview_changed" } },
  );
  await changed.click(row);
  await changed.click(approve);
  assert.match(changed.text(), /Today’s outreach changed\. Review the refreshed drafts and approve again\./);
  assert.deepEqual(
    changed.calls.map(({ method }) => method),
    ["GET", "POST", "GET"],
  );
  assert.equal(changed.all(approve).length, 1);
  await changed.unmount();
});

test("a late same-day approval says Touch 1 starts today without promising the whole batch goes out today", async () => {
  const home = await mount(({ method }) =>
    method === "GET"
      ? { status: 200, body: batch() }
      : {
          status: 200,
          // 4:01 PM Central approval; one Touch 1 goes today and the rest spill into the next day.
          body: {
            batch_id: draft(9, "").enrollment_id,
            approved: 5,
            sends_queued: 15,
            first_scheduled_at: "2026-12-15T22:01:00Z",
            excluded: [],
          },
        },
  );
  await home.click(row);
  await home.click(approve);
  assert.match(home.text(), /5 approved\. Touch 1 starts today through Outlook;/);
  assert.doesNotMatch(home.text(), /across today[’']s send window/);
  assert.doesNotMatch(home.text(), /next send window/);
  await home.unmount();
});

test("a late approval names the next send window and a new day's batch replaces yesterday's confirmation", async () => {
  let current = batch();
  const home = await mount(({ method, path }) => {
    if (method === "GET") return { status: 200, body: current };
    if (path === `${api}/approve`)
      return {
        status: 200,
        // 5:00 PM Central approval; the first send is Wednesday morning.
        body: {
          batch_id: draft(9, "").enrollment_id,
          approved: 2,
          sends_queued: 6,
          first_scheduled_at: "2026-12-16T13:50:00Z",
          excluded: [],
        },
      };
    throw new Error(`unexpected ${method} ${path}`);
  });
  await home.click(row);
  await home.click(approve);
  assert.match(home.text(), /2 approved\. Touch 1 goes out through Outlook in the next send window, Wed, Dec 16;/);
  assert.doesNotMatch(home.text(), /today’s send window/);

  current = batch({ date: "2026-12-16", drafts: [draft(3, "Casey Example")], preview_fingerprint: "c".repeat(64) });
  await home.refresh();
  assert.equal(home.all(".queue .home-move-row").length, 1);
  assert.match(home.text(), /Casey Example/);
  assert.doesNotMatch(home.text(), /approved\./);
  await home.unmount();
});

const subjectField = ".pane input[name=subject]";
const bodyField = ".pane textarea[name=body]";
const save = ".pane .home-daily-outreach-save";
const lockedWhileEditing = [
  approve,
  ".pane .home-daily-outreach-skip",
  ".pane [aria-label='Previous draft']",
  ".pane [aria-label='Next draft']",
];

test("the partner edits the open draft, saves it, and approves the saved text under its new fingerprint", async () => {
  const skipped = draft(2, "Blair Example");
  const drafts = [
    draft(1, "Avery Example"),
    {
      ...skipped,
      touches: skipped.touches.map((touch) =>
        touch.step_order === 1 ? { ...touch, body: "Unlock new opportunities." } : touch,
      ),
    },
  ];
  let current = batch({ drafts });
  const home = await mount(({ method, path, body }) => {
    if (method === "GET") return { status: 200, body: current };
    if (path === `${api}/edit`) {
      assert.partialDeepStrictEqual(body, {
        enrollment_id: draft(1, "").enrollment_id,
        preview_fingerprint: fingerprint,
        rewrite_id: null,
        subject: "A suite near you",
        body: "Avery,\n\nA suite just opened.",
      });
      const [first, second] = current.drafts;
      assert.ok(first && second);
      const edited = {
        ...first,
        touches: first.touches.map((touch) =>
          touch.step_order === 1
            ? { ...touch, subject: "A suite near you", body: "Avery,\n\nA suite just opened." }
            : touch,
        ),
      };
      current = batch({ drafts: [edited, second], preview_fingerprint: "d".repeat(64) });
      return { status: 200, body: current };
    }
    if (path === `${api}/approve`) {
      assert.deepEqual(body, { preview_fingerprint: "d".repeat(64) });
      return {
        status: 200,
        body: {
          batch_id: draft(9, "").enrollment_id,
          approved: 2,
          sends_queued: 6,
          first_scheduled_at: null,
          excluded: [],
        },
      };
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  await home.click(row);
  assert.match(home.pane(), /1 draft has wording to review/);
  await home.click(".pane .home-daily-outreach-edit");
  assert.equal(home.value(subjectField), "Example subject 1", "the editor starts from the draft shown");
  assert.equal(home.value(bodyField), "Example note 1 for Avery Example.");
  for (const locked of lockedWhileEditing) assert.equal(home.disabled(locked), true, `${locked} waits for the edit`);
  assert.ok(home.all(row).every((button) => button.getAttribute("aria-disabled") === "true"));

  await home.type(subjectField, "Unlock new opportunities");
  assert.match(home.pane(), /Subject.*Unlock new opportunities.*concrete/);
  await home.type(subjectField, "A suite near you");
  assert.doesNotMatch(home.pane(), /Subject.*Unlock new opportunities/);
  await home.type(
    bodyField,
    "Avery,\n\nA suite just opened. https://example.invalid/unlock-new-opportunities\n\nBest,\nAvery Example\navery@example.test\nhttps://example.invalid\nNotice: Unlock new opportunities.\n\nOn Mon, Pat wrote:\n> Unlock new opportunities.",
  );
  assert.doesNotMatch(home.pane(), /Message.*Unlock new opportunities.*concrete/);
  await home.type(bodyField, "Avery,\n\nA suite just opened.");
  await home.click(save);
  assert.equal(home.all(subjectField).length, 0, "the pane leaves the editor once saved");
  assert.match(home.pane(), /A suite near youAvery,\s+A suite just opened\./);
  assert.equal(home.disabled(approve), false);
  assert.equal(home.disabled(".pane [aria-label='Next draft']"), false);

  await home.click(approve);
  assert.match(home.text(), /2 approved\./);
  assert.deepEqual(
    home.calls.map(({ method, path }) => `${method} ${path.slice(api.length) || "/"}`),
    ["GET /", "POST /edit", "POST /approve"],
  );
  await home.unmount();
});

test("saved wording shows and re-edits exactly as saved, and a subject-only edit posts the saved email untouched", async () => {
  const saved = "A *suite* just opened near you.\n\nBest regards,\nExample Partner";
  let current = batch();
  const home = await mount(({ method, path, body }) => {
    if (method === "GET") return { status: 200, body: current };
    assert.equal(path, `${api}/edit`);
    // The card posts the edit route's own shape, which the assertion below checks exactly.
    const { subject, body: email } = body as { subject: string; body: string };
    current = batch({
      drafts: current.drafts.map((open, at) =>
        at === 0
          ? {
              ...open,
              touches: open.touches.map((touch) =>
                touch.step_order === 1 ? { ...touch, subject, body: email } : touch,
              ),
            }
          : open,
      ),
    });
    return { status: 200, body: current };
  });
  await home.click(row);
  await home.click(".pane .home-daily-outreach-edit");
  await home.type(bodyField, saved);
  await home.click(save);
  assert.ok(home.pane().includes(`Example subject 1${saved}`), home.pane());

  await home.click(".pane .home-daily-outreach-edit");
  assert.equal(home.value(bodyField), saved);
  await home.type(subjectField, "A suite near you");
  await home.click(save);
  assert.ok(home.pane().includes(`A suite near you${saved}`), home.pane());
  assert.partialDeepStrictEqual(
    home.calls.filter(({ method }) => method === "POST").map(({ body }) => body),
    [
      {
        enrollment_id: draft(1, "").enrollment_id,
        preview_fingerprint: fingerprint,
        subject: "Example subject 1",
        body: saved,
      },
      {
        enrollment_id: draft(1, "").enrollment_id,
        preview_fingerprint: fingerprint,
        subject: "A suite near you",
        body: saved,
      },
    ],
  );
  await home.unmount();
});

test("Cancel puts the draft back without saving, and blank fields cannot be saved", async () => {
  const home = await mount(({ method, path }) => {
    if (method === "GET")
      return {
        status: 200,
        body: batch({ drafts: [draft(1, "Avery Example"), draft(2, "Blair Example"), draft(3, "Casey Example")] }),
      };
    throw new Error(`unexpected ${method} ${path}`);
  });
  const blair = home.all(row)[1];
  assert.ok(blair);
  await flush(() => blair.click());
  await home.click(".pane .home-daily-outreach-edit");
  for (const locked of lockedWhileEditing) assert.equal(home.disabled(locked), true, `${locked} waits for the edit`);
  await home.type(subjectField, "   ");
  assert.equal(home.disabled(save), true);
  assert.match(home.pane(), /Add a subject and an email before saving\./);
  await home.type(subjectField, "Changed subject");
  await home.type(bodyField, "");
  assert.equal(home.disabled(save), true);
  await home.click(".pane .home-daily-outreach-cancel");
  assert.equal(home.all(subjectField).length, 0);
  assert.match(home.pane(), /Example subject 1Example note 1 for Blair Example\./);
  assert.doesNotMatch(home.pane(), /Changed subject/);
  for (const unlocked of lockedWhileEditing) assert.equal(home.disabled(unlocked), false);
  assert.deepEqual(
    home.calls.map(({ method }) => method),
    ["GET"],
  );
  await home.unmount();
});

test("a failed save keeps the typed text in the editor and Approve stays locked", async () => {
  const home = await mount(({ method }) =>
    method === "GET" ? { status: 200, body: batch() } : { status: 503, body: { error: "database_unavailable" } },
  );
  await home.click(row);
  await home.click(".pane .home-daily-outreach-edit");
  await home.type(subjectField, "Kept subject");
  await home.type(bodyField, "Kept note.");
  await home.click(save);
  assert.match(home.pane(), /Lead Management is temporarily unavailable\./);
  assert.equal(home.value(subjectField), "Kept subject");
  assert.equal(home.value(bodyField), "Kept note.");
  assert.equal(home.disabled(approve), true);
  await home.click(save);
  const [first, retry] = home.calls.filter(({ method }) => method === "POST").map(({ body }) => body);
  assert.ok(first);
  assert.deepEqual(retry, first, "a retry after a lost response reuses the save intent");
  await home.unmount();
});

test("moving on discards an open edit, and a save that answers after the partner moved on does not reopen the draft", async () => {
  let answer = (_reply: Reply) => {};
  const edited = batch({ preview_fingerprint: "e".repeat(64) });
  const home = await mount(({ method }) =>
    method === "GET"
      ? { status: 200, body: batch() }
      : new Promise<Reply>((resolve) => {
          answer = resolve;
        }),
  );
  await home.click(row);
  await home.click(".pane .home-daily-outreach-edit");
  await home.type(subjectField, "Left behind");
  await home.click(".other-move");
  assert.ok(
    home.all(row).every((button) => !button.hasAttribute("aria-disabled")),
    "moving on discards the edit",
  );
  await home.click(row);
  assert.equal(home.all(subjectField).length, 0);
  assert.match(home.pane(), /Example subject 1/);

  await home.click(".pane .home-daily-outreach-edit");
  await home.click(save);
  await home.click(".other-move");
  assert.equal(home.pane(), "");
  await flush(() => answer({ status: 200, body: edited }));
  assert.equal(home.pane(), "", "the answer does not reopen the closed draft");
  assert.ok(home.all(row).every((button) => button.getAttribute("aria-pressed") === "false"));
  await home.unmount();
});
