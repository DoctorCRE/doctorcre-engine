import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { z } from "zod";
import type { ApprovalScope } from "../src/ui/doc-link-settings.tsx";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type TestedShareExports = {
  ShareChatDialog: ComponentType<{ chatId: string; onClose(): void; docFetch: DocFetch }>;
  SharedChat: ComponentType<{ id: string; onUnavailable(): void; windowNotice: string; docFetch: DocFetch }>;
  DocApprovalCard: ComponentType<{
    scope: ApprovalScope;
    onDecided: () => void;
    docFetch: DocFetch;
    primaryClass: string;
  }>;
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

const shareUrl = new URL("doc-chat-share.tsx", uiSource).href;
const emailCardUrl = new URL("doc-email-card.tsx", uiSource).href;
const { DocApprovalCard, ShareChatDialog, SharedChat }: TestedShareExports = await import(shareUrl);
const { DocRequestFailed }: { DocRequestFailed: new (status: number, payload: unknown) => Error } = await import(
  emailCardUrl
);
test.after(() => hook.deregister());

const chatId = "11111111-1111-4111-8111-111111111111";
const shareId = "22222222-2222-4222-8222-222222222222";
const partnerId = "33333333-3333-4333-8333-333333333333";
const turnId = "44444444-4444-4444-8444-444444444444";
const continuedChatId = "55555555-5555-4555-8555-555555555555";
const approvalId = "66666666-6666-4666-8666-666666666666";
const dealId = "77777777-7777-4777-8777-777777777777";
const createdAt = "2026-12-22T15:30:00.000Z";
const tokenA = "a".repeat(64);
const tokenB = "b".repeat(64);

function makeSharedCopy(reviewToken: string, question = "What is the deal status?", withTurns = true) {
  return {
    read_only: true as const,
    turns: withTurns
      ? [
          {
            id: turnId,
            created_at: createdAt,
            question,
            answer: {
              kind: "answer" as const,
              text: "The example deal is in site selection.",
              sources: [
                {
                  ref: { kind: "deal" as const, id: dealId },
                  label: "Example Plaza",
                  href: `/deals?deal=${dealId}`,
                },
              ],
              proposal: null,
              visuals: [],
            },
          },
        ]
      : [],
    withheld_turn_count: 1,
    review_token: reviewToken,
  };
}

function deferred<T>() {
  return Promise.withResolvers<T>();
}

async function mount(t: TestContext, element: ReactElement) {
  const { window } = new JSDOM("<main></main>", { url: "https://app.example.test/doc-chats" });
  const navigated: string[] = [];
  let showModalCount = 0;
  Object.defineProperty(window.HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      showModalCount += 1;
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(window.HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new window.Event("close"));
    },
  });
  const stubLocation = {
    href: "https://app.example.test/doc-chats",
    assign(href: string) {
      navigated.push(href);
    },
  };
  const globals = {
    window,
    document: window.document,
    location: stubLocation,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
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
  await act(async () => {
    root.render(element);
  });
  return { window, host, navigated, getShowModalCount: () => showModalCount };
}

function buttonByText(host: HTMLElement, text: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent === text);
  assert.ok(button, `Missing button "${text}"`);
  return button;
}

test("ShareChatDialog loads shares with loading status, recovers on retry, previews, handles 409 refresh, confirms, and revokes", async (t) => {
  const initialLoad = deferred<{ recipients: Array<{ id: string; name: string }>; shares: [] }>();
  const calls: Array<{ path: string; body: unknown }> = [];
  let loadAttempt = 0;
  let previewAttempt = 0;
  let confirmAttempt = 0;
  let activeShares: Array<{ share_id: string; recipient_user_id: string; created_at: string }> = [];

  const docFetch: DocFetch = async (path, schema, options) => {
    calls.push({ path, body: options?.body });
    if (path === `/conversations/${chatId}/shares` && !options?.body) {
      loadAttempt += 1;
      if (loadAttempt === 1) return schema.parse(await initialLoad.promise);
      return schema.parse({
        recipients: [{ id: partnerId, name: "Dell Example" }],
        shares: activeShares,
      });
    }
    if (path === `/conversations/${chatId}/shares/preview`) {
      previewAttempt += 1;
      const question = previewAttempt === 1 ? "Initial question?" : "Updated question?";
      const token = previewAttempt === 1 ? tokenA : tokenB;
      return schema.parse(makeSharedCopy(token, question));
    }
    if (path === `/conversations/${chatId}/shares` && options?.body) {
      confirmAttempt += 1;
      if (confirmAttempt === 1) throw new DocRequestFailed(409, { error: "version_conflict" });
      activeShares = [{ share_id: shareId, recipient_user_id: partnerId, created_at: createdAt }];
      return schema.parse({ share_id: shareId });
    }
    if (path === `/shares/${shareId}/revoke`) {
      activeShares = [];
      return schema.parse({ share_id: shareId, revoked_at: createdAt });
    }
    throw Error(`Unexpected path ${path}`);
  };

  let closed = 0;
  const { host, getShowModalCount } = await mount(
    t,
    createElement(ShareChatDialog, {
      chatId,
      onClose: () => {
        closed += 1;
      },
      docFetch,
    }),
  );

  assert.equal(getShowModalCount(), 1);
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Loading shares…");

  await act(async () => {
    initialLoad.reject(Error("Network down"));
  });

  assert.equal(host.querySelector('[role="status"]')?.textContent, "Shares couldn’t be loaded.");
  const retryButton = buttonByText(host, "Retry loading shares");
  await act(async () => retryButton.click());

  assert.equal(host.querySelector('[role="status"]')?.textContent, "");
  const previewButton = buttonByText(host, "Preview for Dell");
  await act(async () => previewButton.click());

  assert.match(host.textContent, /Preview for Dell/);
  assert.doesNotMatch(host.textContent, /Dell Example/);
  assert.match(host.textContent, /Initial question\?/);
  assert.deepEqual(calls.at(-1), {
    path: `/conversations/${chatId}/shares/preview`,
    body: { recipient_user_id: partnerId },
  });

  await act(async () => buttonByText(host, "Confirm share").click());
  assert.equal(
    host.querySelector('[role="status"]')?.textContent,
    "The preview changed. Review it again before sharing.",
  );
  assert.match(host.textContent, /Updated question\?/);

  await act(async () => buttonByText(host, "Confirm share").click());
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Copy shared.");
  assert.match(host.textContent, /Shared with Dell/);
  assert.doesNotMatch(host.textContent, /Dell Example/);
  assert.equal(host.querySelectorAll('[aria-label="Active shares"] > li').length, 1);

  await act(async () => buttonByText(host, "Revoke").click());
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Copy revoked.");
  assert.equal(host.querySelector('[aria-label="Active shares"]'), null);
  assert.deepEqual(calls.at(-1), { path: `/shares/${shareId}/revoke`, body: {} });

  await act(async () => buttonByText(host, "Close").click());
  assert.equal(closed, 1);
});

test("ShareChatDialog disables Confirm share for empty previews and shows partial notice when share reload fails", async (t) => {
  let loadCalls = 0;
  let previewCalls = 0;
  const docFetch: DocFetch = async (path, schema, options) => {
    if (path === `/conversations/${chatId}/shares` && !options?.body) {
      loadCalls += 1;
      if (loadCalls === 2) throw Error("Reload failed");
      return schema.parse({ recipients: [{ id: partnerId, name: "Joe Example" }], shares: [] });
    }
    if (path === `/conversations/${chatId}/shares/preview`) {
      previewCalls += 1;
      return schema.parse(makeSharedCopy(tokenA, "Question?", previewCalls > 1));
    }
    if (path === `/conversations/${chatId}/shares` && options?.body) {
      return schema.parse({ share_id: shareId });
    }
    throw Error(`Unexpected path ${path}`);
  };

  const { host } = await mount(t, createElement(ShareChatDialog, { chatId, onClose: () => {}, docFetch }));
  await act(async () => buttonByText(host, "Preview for Joe").click());
  assert.equal(buttonByText(host, "Confirm share").disabled, true);

  await act(async () => buttonByText(host, "Preview for Joe").click());
  assert.equal(buttonByText(host, "Confirm share").disabled, false);
  await act(async () => buttonByText(host, "Confirm share").click());
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Copy shared. Active shares couldn’t be loaded.");
});

test("SharedChat marks invalid UUID unavailable immediately without fetching", async (t) => {
  let fetchCalls = 0;
  let unavailableCalls = 0;
  const docFetch: DocFetch = async () => {
    fetchCalls += 1;
    throw Error("Must not fetch invalid share UUID");
  };

  const { host } = await mount(
    t,
    createElement(SharedChat, {
      id: "not-a-uuid",
      onUnavailable: () => {
        unavailableCalls += 1;
      },
      windowNotice: "",
      docFetch,
    }),
  );

  assert.equal(fetchCalls, 0);
  assert.equal(unavailableCalls, 1);
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Shared conversation unavailable.");
});

test("SharedChat handles 404 by calling onUnavailable", async (t) => {
  let unavailableCalls = 0;
  const docFetch: DocFetch = async () => {
    throw new DocRequestFailed(404, { error: "not_found" });
  };

  const { host } = await mount(
    t,
    createElement(SharedChat, {
      id: shareId,
      onUnavailable: () => {
        unavailableCalls += 1;
      },
      windowNotice: "",
      docFetch,
    }),
  );

  assert.equal(unavailableCalls, 1);
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Shared conversation unavailable.");
});

test("SharedChat retries after load failure, refreshes on 409 continue conflict, and continues into own chat", async (t) => {
  let readAttempt = 0;
  let continueAttempt = 0;
  const calls: Array<{ path: string; body: unknown }> = [];

  const docFetch: DocFetch = async (path, schema, options) => {
    calls.push({ path, body: options?.body });
    if (path === `/shares/${shareId}` && !options?.body) {
      readAttempt += 1;
      if (readAttempt === 1) throw Error("Temporary network error");
      if (readAttempt === 2) return schema.parse(makeSharedCopy(tokenA, "First snapshot?"));
      return schema.parse(makeSharedCopy(tokenB, "Refreshed snapshot?"));
    }
    if (path === `/shares/${shareId}/continue`) {
      continueAttempt += 1;
      if (continueAttempt === 1) throw new DocRequestFailed(409, { error: "version_conflict" });
      return schema.parse({ conversation_id: continuedChatId });
    }
    throw Error(`Unexpected path ${path}`);
  };

  const { host, navigated } = await mount(
    t,
    createElement(SharedChat, {
      id: shareId,
      onUnavailable: () => assert.fail("Should not call onUnavailable"),
      windowNotice: "Read-only session active.",
      docFetch,
    }),
  );

  const statuses = () => [...host.querySelectorAll('[role="status"]')].map((node) => node.textContent);
  assert.deepEqual(statuses(), ["Read-only session active.", "The shared conversation couldn’t be loaded."]);

  await act(async () => buttonByText(host, "Retry loading").click());
  assert.match(host.textContent, /First snapshot\?/);
  assert.deepEqual(statuses(), ["Read-only session active.", ""]);

  await act(async () => buttonByText(host, "Continue in my own chat").click());
  assert.deepEqual(statuses(), ["Read-only session active.", "The copy changed. Review it again before continuing."]);
  assert.match(host.textContent, /Refreshed snapshot\?/);
  assert.deepEqual(calls[2], { path: `/shares/${shareId}/continue`, body: { review_token: tokenA } });

  await act(async () => buttonByText(host, "Continue in my own chat").click());
  assert.deepEqual(calls.at(-1), { path: `/shares/${shareId}/continue`, body: { review_token: tokenB } });
  assert.deepEqual(navigated, [`https://app.example.test/doc-chats?chat=${continuedChatId}`]);
});

test("SharedChat handles generic failure and 404 during Continue in my own chat", async (t) => {
  let unavailableCalls = 0;
  let continueAttempt = 0;
  const docFetch: DocFetch = async (path, schema, options) => {
    if (path === `/shares/${shareId}` && !options?.body) {
      return schema.parse(makeSharedCopy(tokenA));
    }
    if (path === `/shares/${shareId}/continue`) {
      continueAttempt += 1;
      if (continueAttempt === 1) throw Error("Network blip");
      throw new DocRequestFailed(404, { error: "not_found" });
    }
    throw Error(`Unexpected path ${path}`);
  };

  const { host } = await mount(
    t,
    createElement(SharedChat, {
      id: shareId,
      onUnavailable: () => {
        unavailableCalls += 1;
      },
      windowNotice: "",
      docFetch,
    }),
  );

  await act(async () => buttonByText(host, "Continue in my own chat").click());
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Couldn’t continue this chat. Try again.");
  assert.equal(buttonByText(host, "Continue in my own chat").disabled, false);

  await act(async () => buttonByText(host, "Continue in my own chat").click());
  assert.equal(unavailableCalls, 1);
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Shared conversation unavailable.");
});

test("DocApprovalCard disables Approve for file_write without preview and applies primaryClass", async (t) => {
  const scopeWithoutPreview: ApprovalScope = {
    id: approvalId,
    capability: "file_write",
    target: "Deals/example.txt",
    limits: "Single write",
  };
  const docFetch: DocFetch = async () => {
    assert.fail("Rendering must not submit a decision");
  };

  const { host } = await mount(
    t,
    createElement(DocApprovalCard, {
      scope: scopeWithoutPreview,
      onDecided: () => {},
      docFetch,
      primaryClass: "v2-btn v2-btn--secondary",
    }),
  );

  assert.equal(host.querySelector('[role="status"]')?.textContent, "The exact file preview is unavailable.");
  const approve = buttonByText(host, "Approve");
  const deny = buttonByText(host, "Deny");
  assert.equal(approve.disabled, true);
  assert.equal(approve.className, "v2-btn v2-btn--secondary");
  assert.equal(deny.disabled, false);
});

test("DocApprovalCard reuses idempotency key on Retry approval after network failure and validates receipt", async (t) => {
  const scope: ApprovalScope = {
    id: approvalId,
    capability: "file_write",
    target: "Deals/example.txt",
    limits: "Single write",
    file_write: { byte_count: 11, sha256: "0".repeat(64), text: "Hello world" },
  };
  const bodies: unknown[] = [];
  let attempt = 0;
  let decided = 0;

  const docFetch: DocFetch = async (path, schema, options) => {
    assert.equal(path, `/approvals/${approvalId}/decision`);
    bodies.push(options?.body);
    attempt += 1;
    if (attempt === 1) throw Error("Network timeout");
    if (attempt === 2) {
      return schema.parse({ result: { id: approvalId, decision: "deny" } });
    }
    if (attempt === 3) {
      return schema.parse({ result: { id: chatId, decision: "approve" } });
    }
    return schema.parse({ result: { id: approvalId, decision: "approve" } });
  };

  const { host } = await mount(
    t,
    createElement(DocApprovalCard, {
      scope,
      onDecided: () => {
        decided += 1;
      },
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
    }),
  );

  const approve = buttonByText(host, "Approve");
  assert.equal(approve.disabled, false);
  assert.equal(approve.className, "v2-btn v2-btn--primary");

  await act(async () => approve.click());
  assert.equal(decided, 0);
  const retry = buttonByText(host, "Retry approval");
  assert.equal(retry.className, "v2-btn v2-btn--primary");

  await act(async () => retry.click());
  assert.equal(decided, 0);
  assert.equal(buttonByText(host, "Retry approval").disabled, false);

  await act(async () => buttonByText(host, "Retry approval").click());
  assert.equal(decided, 0);
  assert.equal(buttonByText(host, "Retry approval").disabled, false);

  await act(async () => buttonByText(host, "Retry approval").click());
  assert.equal(decided, 1);
  assert.equal(bodies.length, 4);
  const first = bodies[0];
  assert.ok(
    first &&
      typeof first === "object" &&
      "decision" in first &&
      "idempotency_key" in first &&
      typeof first.idempotency_key === "string" &&
      first.idempotency_key.length > 0,
  );
  assert.equal(first.decision, "approve");
  assert.deepEqual(bodies[1], first);
  assert.deepEqual(bodies[2], first);
  assert.deepEqual(bodies[3], first);
});

for (const [status, payload, expectedMessage] of [
  [409, { error: "doc_approval_expired" }, "Doc lost this turn; ask again"],
  [400, { error: "invalid_state" }, "Doc couldn’t apply this decision."],
  [404, {}, "Doc couldn’t apply this decision."],
] as const) {
  test(`DocApprovalCard renders refusal copy for HTTP ${status} (${JSON.stringify(payload)})`, async (t) => {
    const scope: ApprovalScope = {
      id: approvalId,
      capability: "command_execution",
      target: "Example command",
      limits: "Once",
    };
    const docFetch: DocFetch = async () => {
      throw new DocRequestFailed(status, payload);
    };

    const { host } = await mount(
      t,
      createElement(DocApprovalCard, {
        scope,
        onDecided: () => assert.fail("Refusal must not call onDecided"),
        docFetch,
        primaryClass: "v2-btn v2-btn--primary",
      }),
    );

    await act(async () => buttonByText(host, "Deny").click());
    assert.equal(host.querySelector('[role="status"]')?.textContent, expectedMessage);
    assert.equal(host.querySelector("button"), null);
  });
}

test("DocApprovalCard keeps Retry approval on HTTP 429 instead of refusing", async (t) => {
  const scope: ApprovalScope = {
    id: approvalId,
    capability: "command_execution",
    target: "Example command",
    limits: "Once",
  };
  const docFetch: DocFetch = async () => {
    throw new DocRequestFailed(429, { error: "rate_limited" });
  };

  const { host } = await mount(
    t,
    createElement(DocApprovalCard, {
      scope,
      onDecided: () => assert.fail("429 must not call onDecided"),
      docFetch,
      primaryClass: "v2-btn v2-btn--primary",
    }),
  );

  await act(async () => buttonByText(host, "Deny").click());
  assert.equal(buttonByText(host, "Retry approval").disabled, false);
  assert.equal(host.querySelector('[role="status"]'), null);
});
