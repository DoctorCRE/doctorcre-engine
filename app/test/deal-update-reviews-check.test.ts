import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import test from "node:test";
import { JSDOM } from "jsdom";
import { ensureBrowserAssets } from "./browser-assets.ts";

type ReviewRequest = { assessment_id: string; decision: string; reason: string; idempotency_key: string };
type ReviewOptions = {
  container: HTMLElement;
  client: {
    readDealUpdateReviews(): Promise<unknown>;
    reviewDealUpdate?(request: ReviewRequest): Promise<unknown>;
  };
  onChange?: () => void;
};
type ReviewView = {
  dispose(): void;
  refresh(): Promise<void>;
  click(event: { target: HTMLButtonElement | undefined }): Promise<void>;
};
type UiDealReviewsModule = {
  mountDealUpdateReviews: (
    options: ReviewOptions & {
      sourceTime: typeof sourceTime;
      readWithDeadline: typeof readWithDeadline;
      uuidv4: typeof uuidv4;
    },
  ) => ReviewView;
};
function isUiDealReviewsModule(value: unknown): value is UiDealReviewsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountDealUpdateReviews" in value &&
    typeof value.mountDealUpdateReviews === "function"
  );
}
await ensureBrowserAssets();
const uiDealReviewsModule: unknown = await import(import.meta.resolve("../js/ui-deal-reviews.generated.js"));
if (!isUiDealReviewsModule(uiDealReviewsModule))
  throw new Error("Missing expected exports from ../js/ui-deal-reviews.generated.js");
const { mountDealUpdateReviews: mount } = uiDealReviewsModule;

type UuidModule = {
  uuidv4: () => string;
};
function isUuidModule(value: unknown): value is UuidModule {
  return typeof value === "object" && value !== null && "uuidv4" in value && typeof value.uuidv4 === "function";
}
const uuidModule: unknown = await import(import.meta.resolve("../src/ui/js/uuid.ts"));
if (!isUuidModule(uuidModule)) throw new Error("Missing expected exports from ../src/ui/js/uuid.ts");
const { uuidv4 } = uuidModule;

type EmailSourceLineModule = {
  sourceTime: (time: string, now: undefined, fallback: string) => string;
};
function isEmailSourceLineModule(value: unknown): value is EmailSourceLineModule {
  return typeof value === "object" && value !== null && "sourceTime" in value && typeof value.sourceTime === "function";
}
const emailSourceLineModule: unknown = await import(import.meta.resolve("../src/ui/js/email-source-line.ts"));
if (!isEmailSourceLineModule(emailSourceLineModule))
  throw new Error("Missing expected exports from ../js/email-source-line.js");
const { sourceTime } = emailSourceLineModule;

type CurrentReadModule = {
  readWithDeadline: <T>(read: () => Promise<T>, options: { timeoutMs: number }) => Promise<T>;
};
function isCurrentReadModule(value: unknown): value is CurrentReadModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "readWithDeadline" in value &&
    typeof value.readWithDeadline === "function"
  );
}
const currentReadModule: unknown = await import(import.meta.resolve("../src/ui/js/current-read.ts"));
if (!isCurrentReadModule(currentReadModule))
  throw new Error("Missing expected exports from ../src/ui/js/current-read.ts");
const { readWithDeadline } = currentReadModule;

const mountDealUpdateReviews = (options: ReviewOptions) => mount({ ...options, sourceTime, readWithDeadline, uuidv4 });

const proposal = () => ({
  assessment_id: "demo-assessment",
  deal_id: "demo-deal",
  deal_name: "Demo Harbor expansion",
  confirm_verb: "review-deal-update",
  assessment: {
    action: { id: "demo-action", description: "Request revised terms", due_on: "2026-10-01" },
    update: "The landlord sent the revised terms today.",
    quote: "The landlord sent the revised terms today.",
    review_required: true,
  },
});
const response = (proposals: unknown[]) => ({ schema_version: "deal-update-reviews.v1", proposals });
function setup(t: TestContext, client: ReviewOptions["client"], options: Pick<ReviewOptions, "onChange"> = {}) {
  const dom = new JSDOM("<section></section>");
  const container = required(dom.window.document.querySelector("section"));
  const view = mountDealUpdateReviews({ container, client, ...options });
  t.after(() => {
    view.dispose();
    dom.window.close();
  });
  return {
    container,
    view,
    action: (name: string | undefined) =>
      view.click({ target: [...container.querySelectorAll("button")].find((b) => b.textContent === name) }),
  };
}
test("Home overdue review names the deal, overdue task, evidence and exact proposed change", async (t) => {
  const { container, view } = setup(t, { readDealUpdateReviews: async () => response([proposal()]) });
  await view.refresh();
  assert.ok(container.querySelector("article.work-card"));
  assert.equal(required(container.querySelector("a")).getAttribute("href"), "/deals?deal=demo-deal");
  assert.match(required(container.textContent), /Demo Harbor expansion/);
  assert.match(required(container.textContent), /Request revised terms/);
  assert.doesNotMatch(required(container.textContent), /Date unavailable|Update ·/);
  assert.equal(required(container.querySelector("q")).textContent, proposal().assessment.quote);
  assert.match(required(container.textContent), /Mark this overdue task as done/);
});
for (const [label, decision] of [
  ["Confirm", "resolve"],
  ["Dismiss", "dismiss"],
])
  test(`${label} reviews only the displayed assessment with a reason`, async (t) => {
    const writes: ReviewRequest[] = [];
    const { container, view, action } = setup(t, {
      readDealUpdateReviews: async () => response([proposal()]),
      reviewDealUpdate: async (request) => {
        writes.push(request);
        return { ok: true, decision: request.decision, action_id: "demo-action" };
      },
    });
    await view.refresh();
    await action(label);
    assert.equal(writes.length, 1);
    assert.equal(required(writes[0]).assessment_id, "demo-assessment");
    assert.equal(required(writes[0]).decision, decision);
    assert.ok(required(writes[0]).reason.trim());
    assert.ok(required(writes[0]).idempotency_key);
    assert.match(
      required(container.textContent),
      decision === "resolve" ? /Task marked done/ : /Dismissed. Task remains open/,
    );
    assert.equal(container.querySelectorAll("button").length, 0);
  });
test("uncertain review locks the other decision and retries the exact original request after refresh", async (t) => {
  const writes: ReviewRequest[] = [];
  let rows = [proposal()];
  const { view, action, container } = setup(t, {
    readDealUpdateReviews: async () => response(rows),
    reviewDealUpdate: async (request) => {
      writes.push(structuredClone(request));
      if (writes.length === 1) throw Error("lost response");
      return { ok: true, decision: "resolve", action_id: "demo-action" };
    },
  });
  await view.refresh();
  await action("Confirm");
  rows = [];
  await view.refresh();
  assert.equal(container.querySelectorAll("button").length, 1);
  await action("Check outcome");
  assert.deepEqual(writes[1], writes[0]);
  assert.match(required(container.textContent), /Task marked done/);
});
test("stale action refusal requires a fresh read instead of offering an uncertain retry", async (t) => {
  const { view, action, container } = setup(t, {
    readDealUpdateReviews: async () => response([proposal()]),
    reviewDealUpdate: async () => {
      throw Object.assign(Error("changed"), { payload: { error: "overdue_action_changed" } });
    },
  });
  await view.refresh();
  await action("Confirm");
  assert.match(required(container.textContent), /The task changed. Refresh overdue reviews before deciding again/);
  assert.doesNotMatch(required(container.textContent), /Check outcome/);
});
test("read failure and malformed schema never claim empty and disable retained cards", async (t) => {
  let result: unknown = response([proposal()]);
  const { view, container } = setup(t, {
    readDealUpdateReviews: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
  });
  await view.refresh();
  result = Error("offline");
  await view.refresh();
  assert.match(required(container.textContent), /Could not load/);
  assert.match(required(container.textContent), /Request revised terms/);
  assert.ok([...container.querySelectorAll<HTMLButtonElement>("[data-update-id] button")].every((b) => b.disabled));
  result = { proposals: [] };
  await view.refresh();
  assert.doesNotMatch(required(container.textContent), /No overdue reviews/);
  result = response([]);
  await view.refresh();
  assert.match(required(container.textContent), /No overdue reviews/);
});
test("session loss clears evidence and rejects a late read", async (t) => {
  let resolve: ((value: unknown) => void) | undefined;
  const { view, container } = setup(t, {
    readDealUpdateReviews: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const pending = view.refresh();
  invalidateSession(container);
  required(resolve)(response([proposal()]));
  await pending;
  assert.match(required(container.textContent), /Sign in/);
  assert.doesNotMatch(required(container.textContent), /Demo Harbor/);
});

const refusals: [string, RegExp][] = [
  ["assessment_already_reviewed", /already reviewed by the other partner/i],
  ["partner_required", /partner.*required/i],
  ["assessment_not_found", /This update is no longer waiting for review/i],
  ["not_action_owner", /only the task owner/i],
  ["unexpected", /Review was refused/i],
];
for (const [code, message] of refusals)
  test(`review refusal ${code} explains the outcome`, async (t) => {
    const { view, action, container } = setup(t, {
      readDealUpdateReviews: async () => response([proposal()]),
      reviewDealUpdate: async () => {
        throw Object.assign(Error("refused"), { payload: { error: code } });
      },
    });
    await view.refresh();
    await action("Confirm");
    assert.match(required(container.textContent), message);
    if (code === "not_action_owner") assert.equal(container.querySelectorAll("article button").length, 0);
  });
for (const reason of ["awaiting_assessment", "assessment_in_progress", "interrupted"])
  test(`${reason} assessments stay visible without decisions`, async (t) => {
    const pending = {
      ...proposal(),
      assessment_id: "pending",
      assessment: { ...proposal().assessment, reason, quote: undefined },
    };
    const { view, container } = setup(t, { readDealUpdateReviews: async () => response([null, pending]) });
    await view.refresh();
    assert.match(required(container.textContent), /still assessing/i);
    assert.equal(container.querySelectorAll("article button").length, 0);
  });

const automatic = (id = "auto") => ({
  assessment_id: id,
  deal_id: "demo-deal",
  deal_name: "Demo Harbor",
  action_title: "Request terms",
  quote: "Terms arrived.",
  resolved_at: "2026-10-01T12:00:00Z",
  undo_possible: true,
});
test("a closed task that cannot be undone has no Undo button", async (t) => {
  const { view, container } = setup(t, {
    readDealUpdateReviews: async () => ({
      ...response([]),
      automatic_resolutions: [{ ...automatic(), undo_possible: false }],
    }),
  });
  await view.refresh();
  assert.equal(container.querySelector('[data-update-action="undo"]'), null);
});
test("empty reviews are named before automatic closes", async (t) => {
  const { view, container } = setup(t, {
    readDealUpdateReviews: async () => ({ ...response([]), automatic_resolutions: [automatic()] }),
  });
  await view.refresh();
  assert.match(required(container.textContent), /No overdue reviews\..*Closed automatically/s);
});
test("automatically closed task can be undone", async (t) => {
  const writes: ReviewRequest[] = [];
  const { view, action, container } = setup(t, {
    readDealUpdateReviews: async () => ({ ...response([]), automatic_resolutions: [automatic()] }),
    reviewDealUpdate: async (args) => {
      writes.push(args);
      return { ok: true, decision: "undo", action_id: "demo-action" };
    },
  });
  await view.refresh();
  assert.match(required(container.textContent), /Closed automatically.*Demo Harbor.*Request terms.*Terms arrived/s);
  assert.equal(required(container.querySelector("a")).getAttribute("href"), "/deals?deal=demo-deal");
  await action("Undo");
  assert.equal(required(writes[0]).decision, "undo");
  assert.equal(required(writes[0]).assessment_id, "auto");
  assert.ok(required(writes[0]).reason && required(writes[0]).idempotency_key);
  assert.match(required(container.textContent), /Task reopened/);
});
test("undo explains a newer change and other refusals", async (t) => {
  let code = "newer_change_exists";
  const { view, action, container } = setup(t, {
    readDealUpdateReviews: async () => ({ ...response([]), automatic_resolutions: [automatic()] }),
    reviewDealUpdate: async () => {
      throw Object.assign(Error("refused"), { payload: { error: code } });
    },
  });
  await view.refresh();
  await action("Undo");
  assert.match(required(container.textContent), /A newer change was made to this task, so this can't be undone here\./);
  code = "other";
  await view.refresh();
  await action("Undo");
  assert.match(required(container.textContent), /Review was refused/);
});
test("automatic closes share the panel cap and empty groups stay hidden", async (t) => {
  let closed = [automatic("one"), automatic("two"), automatic("three")];
  const { view, action, container } = setup(t, {
    readDealUpdateReviews: async () => ({ ...response([]), automatic_resolutions: closed }),
  });
  await view.refresh();
  assert.equal(container.querySelectorAll("article").length, 2);
  await action("Show 1 more");
  assert.equal(container.querySelectorAll("article").length, 3);
  closed = [];
  await view.refresh();
  assert.doesNotMatch(required(container.textContent), /Closed automatically/);
});
test("session loss clears automatically closed tasks", async (t) => {
  const { view, container } = setup(t, {
    readDealUpdateReviews: async () => ({ ...response([]), automatic_resolutions: [automatic()] }),
  });
  await view.refresh();
  invalidateSession(container);
  assert.doesNotMatch(required(container.textContent), /Demo Harbor|Terms arrived/);
});

for (const [label, receipt] of [
  ["verified", { ok: true, decision: "undo", action_id: "demo-action" }],
  ["wrong decision", { ok: true, decision: "resolve", action_id: "demo-action" }],
  ["ok false", { ok: false, decision: "undo", action_id: "demo-action" }],
  ["missing action_id", { ok: true, decision: "undo" }],
  ["lost response", null],
])
  test(`undo ${label} refreshes the agenda only after a verified receipt`, async (t) => {
    let changes = 0;
    let complete: (() => void) | undefined;
    const writes: ReviewRequest[] = [];
    const { view, action, container } = setup(
      t,
      {
        readDealUpdateReviews: async () => ({ ...response([]), automatic_resolutions: [automatic()] }),
        reviewDealUpdate: (request) => {
          writes.push(structuredClone(request));
          return new Promise((resolve, reject) => {
            complete = () => (receipt ? resolve(receipt) : reject(Error("lost response")));
          });
        },
      },
      {
        onChange: () => {
          changes += 1;
        },
      },
    );
    await view.refresh();
    const pending = action("Undo");
    assert.equal(changes, 0);
    required(complete)();
    await pending;
    if (label === "verified") {
      assert.equal(changes, 1);
      assert.match(required(container.textContent), /Task reopened/);
    } else {
      assert.equal(changes, 0);
      assert.match(required(container.textContent), /Review outcome unconfirmed/);
      assert.doesNotMatch(required(container.textContent), /Task reopened/);
      const replay = action("Check outcome");
      assert.deepEqual(writes[1], writes[0]);
      required(complete)();
      await replay;
      assert.equal(changes, 0);
      assert.match(required(container.textContent), /Review outcome unconfirmed/);
    }
  });

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}

function invalidateSession(container: HTMLElement) {
  const window = required(container.ownerDocument.defaultView);
  window.dispatchEvent(new window.Event("doctorcre-session-invalidated"));
}
