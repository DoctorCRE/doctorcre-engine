import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import vm, { type Module, type SourceTextModule } from "node:vm";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { JSDOM, VirtualConsole } from "jsdom";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import {
  applyPath,
  cookie,
  csrf,
  deal,
  dealPath,
  heldInvoiceRecording,
  heldPath,
  name,
  receipt,
  selectedPayment,
} from "./fixtures/held-invoices.ts";

const warning = "Applying this invoice date will close this deal and move it to Invoiced.";
const savedDay = /\b(?:2020-04-01|Apr(?:il)?\s+1\b)/i;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Scenario = "success" | "conflict" | "timeout" | "single" | "empty";

const words = (node: Element | null) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const visible = (element: Element) => !element.closest("[hidden], dialog:not([open]), [aria-hidden=true]");
const enabled = (element: Element) => !element.matches(":disabled, [aria-disabled=true]");
function visibleWords(root: Element | null) {
  if (!root) return "";
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  const text = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement && visible(node.parentElement)) text.push(node.nodeValue);
  }
  return text.join(" ").replace(/\s+/g, " ").trim();
}

const buttonName = (element: Element) => element.getAttribute("aria-label") || words(element);

function buttons(root: ParentNode, label: RegExp) {
  return [...root.querySelectorAll<HTMLElement>("button, [role=button]")].filter(
    (button) => visible(button) && label.test(buttonName(button)),
  );
}

function button(root: ParentNode, label: RegExp) {
  const found = buttons(root, label).find(enabled);
  assert.ok(found, `Expected an enabled ${label} button`);
  return found;
}

const reviewAction = /^(?:review|(?:review|apply|confirm)\b.*\b(?:invoice|email)\b.*|(?:held|captured) invoice)$/i;
const emptyApplyAction = /^(?:apply|confirm)(?:\b.*\b(?:invoice|date|installment)\b.*)?$/i;
const confirmAction = /^(?:confirm\b.*|apply\b.*|yes\b.*)$/i;

function choose(root: ParentNode, amount: string) {
  const select = [...root.querySelectorAll("select")].find(
    (control) => visible(control) && [...control.options].some((option) => words(option).includes(amount)),
  );
  if (select) {
    const option = [...select.options].find((item) => words(item).includes(amount));
    assert.ok(option && enabled(option));
    select.value = option.value;
    const Event = select.ownerDocument.defaultView?.Event;
    assert.ok(Event);
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  const label = [...root.querySelectorAll("label")].find(
    (element) => visible(element) && words(element).includes(amount) && element.control?.matches("input[type=radio]"),
  );
  if (label?.control) {
    assert.ok(enabled(label.control));
    label.control.click();
    return;
  }
  const option = [...root.querySelectorAll<HTMLElement>("button, [role=radio], [role=option]")].find(
    (element) => visible(element) && enabled(element) && buttonName(element).includes(amount),
  );
  assert.ok(option, `Expected a selectable ${amount} installment`);
  option.click();
}

async function until(check: () => unknown, message: string) {
  const signal = AbortSignal.timeout(2500);
  while (!check()) {
    await setImmediate(undefined, { signal }).catch((cause: unknown) => {
      throw new Error(message, { cause });
    });
  }
}

async function runScenario(scenario: Scenario) {
  const record = heldInvoiceRecording(
    scenario === "empty" ? 0 : scenario === "single" ? 1 : 2,
    scenario === "conflict",
  );
  const server = await startWorkerFixture({
    assets: new Map([
      [
        "/pipeline.html",
        {
          body: await readFile(new URL("../pipeline.html", import.meta.url), "utf8"),
          contentType: "text/html",
        },
      ],
    ]),
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: record,
      ENGINE_ROUTING: { get: (key) => (key === "deals-from-engine" ? "on" : null) },
    },
  });

  const pageUrl = new URL(`/deals?mode=live&deal=${deal}`, server.origin);
  const browserRequests: { method: string; url: URL }[] = [];
  const applyBodies: string[] = [];
  const replies: { status: number; body: unknown }[] = [];
  const refreshedInstallment = Promise.withResolvers<void>();
  const inFlight = new Set<Promise<Response>>();
  const delayedRead = Promise.withResolvers<void>();
  let delayedRequest: Promise<Response> | undefined;
  let skillReadPending = false;
  let skillReadSettledAfterClose = false;
  function browserFetch(path: string, init?: RequestInit) {
    const url = new URL(path, pageUrl);
    assert.equal(url.origin, pageUrl.origin, "The live deal page uses the App origin");
    const method = init?.method ?? "GET";
    browserRequests.push({ method, url });
    if (method === "POST" && url.pathname === applyPath) {
      const body = init?.body;
      assert.ok(typeof body === "string");
      applyBodies.push(body);
      if (scenario === "timeout" && applyBodies.length === 1) {
        return new Promise<Response>(() => {});
      }
    }
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    headers.set("sec-fetch-site", "same-origin");
    if (method === "POST") headers.set("origin", pageUrl.origin);
    const signal = new AbortController();
    if (init?.signal?.aborted) signal.abort(init.signal.reason);
    else init?.signal?.addEventListener("abort", () => signal.abort(init.signal?.reason), { once: true });
    const response = fetch(url, { ...init, headers, signal: signal.signal }).then(async (reply) => {
      if (method === "POST" && url.pathname === applyPath)
        replies.push({ status: reply.status, body: await reply.clone().json() });
      if (method === "GET" && url.pathname === heldPath && replies.some(({ status }) => status === 409))
        await refreshedInstallment.promise;
      if (scenario === "empty" && response === delayedRequest) {
        skillReadPending = true;
        await delayedRead.promise;
        skillReadSettledAfterClose = !dom?.window.document;
      }
      return reply;
    });
    if (scenario === "empty" && !delayedRequest && url.pathname.includes("/doc/skill-sessions/"))
      delayedRequest = response;
    inFlight.add(response);
    void response.then(
      () => inFlight.delete(response),
      () => inFlight.delete(response),
    );
    return response;
  }

  const console = new VirtualConsole();
  const errors: Error[] = [];
  console.on("jsdomError", (error) => errors.push(error));
  let dom: JSDOM | undefined;
  try {
    const page = await browserFetch(pageUrl.href, { headers: { accept: "text/html" } });
    assert.equal(page.status, 200);
    assert.equal(page.url, pageUrl.href);
    dom = new JSDOM(await page.text(), { url: pageUrl.href, runScripts: "outside-only", virtualConsole: console });
    const win = dom.window;
    const doc = win.document;
    const deadlines = new Map<number, () => void>();
    if (scenario === "timeout") {
      const setTimeout = win.setTimeout.bind(win);
      const clearTimeout = win.clearTimeout.bind(win);
      win.setTimeout = (callback, ms, ...args) => {
        const id = setTimeout(callback, ms, ...args);
        if (ms === 10_000 && typeof callback === "function") deadlines.set(id, () => callback(...args));
        return id;
      };
      win.clearTimeout = (id) => {
        if (id !== undefined) deadlines.delete(id);
        clearTimeout(id);
      };
    }
    Object.assign(win, {
      CSS: {
        escape: (value: string) => {
          assert.equal(value, deal);
          return value;
        },
      },
      fetch: browserFetch,
      Headers,
      Request,
      Response,
      TextEncoder,
      TextDecoder,
      structuredClone,
      matchMedia: (media: string) => Object.assign(new win.EventTarget(), { media, matches: false }),
      reportError: (error: Error) => errors.push(error),
    });
    Object.defineProperty(win.crypto, "subtle", { value: webcrypto.subtle });
    Object.defineProperty(win.performance, "getEntriesByType", { value: () => [] });
    Object.defineProperty(doc, "scrollingElement", { value: doc.documentElement });
    win.HTMLElement.prototype.scrollTo = () => {};
    win.HTMLElement.prototype.scrollIntoView = () => {};
    win.HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    win.HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new win.Event("close"));
    };
    win.addEventListener("error", (event) => errors.push(event.error));

    // Run the page's actual ES module graph in the DOM realm, including its session and live client.
    const context = dom.getInternalVMContext();
    const modules = new Map<string, Promise<SourceTextModule>>();
    const load = (url: URL): Promise<SourceTextModule> => {
      const existing = modules.get(url.href);
      if (existing) return existing;
      assert.equal(url.origin, pageUrl.origin);
      const pending = readFile(new URL(`..${url.pathname}`, import.meta.url), "utf8").then(
        (source) =>
          new vm.SourceTextModule(source, {
            context,
            identifier: url.href,
            initializeImportMeta: (meta) => {
              meta.url = url.href;
            },
            importModuleDynamically: async (specifier, referencing) => {
              const module = await link(specifier, referencing);
              if (module.status === "unlinked") await module.link(link);
              if (module.status === "linked") await module.evaluate();
              return module;
            },
          }),
      );
      modules.set(url.href, pending);
      return pending;
    };
    const link = (specifier: string, referencing: Module): Promise<SourceTextModule> =>
      load(new URL(specifier, referencing.identifier));
    const source = doc.querySelector<HTMLScriptElement>("script[data-page-entry]")?.src;
    assert.ok(source);
    const module = await load(new URL(source));
    await module.link(link);
    await module.evaluate();

    const ready = (check: () => unknown, message: string) =>
      until(() => {
        assert.deepEqual(errors, [], "The deal page mounted without script errors");
        return check();
      }, message);
    const panel = doc.getElementById("recordPanel");
    const overview = () => doc.getElementById("workspace-overview");
    const card = () => doc.querySelector(`#kanban button[data-open="${deal}"]`);
    await ready(
      () =>
        panel &&
        !panel.hidden &&
        words(doc.querySelector("#panelTitle")) === name &&
        card() &&
        overview()?.querySelector(scenario === "empty" ? "#dealHeldInvoices" : ".deal-invoice"),
      "The signed-in deal Overview and active board card did not render",
    );
    // Before close, Invoice waits for a trigger or an installment; a held email still shows for review.
    if (scenario === "empty") assert.equal(overview()?.querySelector(".deal-invoice"), null);

    const writes = () => record.requests.filter(({ method }) => method === "POST");
    const sends = () =>
      browserRequests.filter(({ method, url }) => method === "POST" && url.pathname.includes("/held-invoices/"));
    async function noApply() {
      // Drain requests made by the preceding DOM action, including any session check.
      do {
        await setImmediate();
        await Promise.allSettled([...inFlight].filter((request) => request !== delayedRequest));
      } while ([...inFlight].some((request) => request !== delayedRequest));
      assert.equal(sends().length, 0);
      assert.equal(writes().length, 0);
    }
    await ready(
      () => record.requests.some(({ method, path }) => method === "GET" && path === heldPath),
      "The live Deal Overview did not read held invoices through PARTNER_APP",
    );
    await ready(() => savedDay.test(visibleWords(overview())), "The captured April 1 email did not render");
    if (scenario === "empty") {
      const section = overview();
      assert.ok(section);
      const review = buttons(section, /review\b.*invoice|invoice\b.*review/i).find(enabled);
      review?.click();
      await noApply();
      assert.equal(buttons(doc, emptyApplyAction).filter(enabled).length, 0);
      await ready(() => skillReadPending, "The background skill read did not start");
      return writes().length;
    }

    const openReview = () => {
      const section = overview();
      assert.ok(section);
      button(section, reviewAction).click();
    };
    const confirmation = () =>
      [...doc.querySelectorAll<HTMLElement>("p, span, div, legend, h2, h3, strong")].find(
        (element) => visible(element) && words(element) === warning,
      );
    const confirmationControls = () => {
      const text = confirmation();
      assert.ok(text, "The confirmation states that applying the date closes the deal");
      return text.closest("dialog, [role=dialog]") ?? text.closest("form, section") ?? text.parentElement ?? text;
    };

    await noApply();
    openReview();
    await ready(confirmation, "The review did not show the exact Invoiced confirmation");
    await noApply();

    if (scenario !== "single") {
      buttons(confirmationControls(), confirmAction).find(enabled)?.click();
      await noApply();
      choose(confirmationControls(), "$400.00");
      assert.ok(button(confirmationControls(), confirmAction));
      await noApply();
    }
    button(confirmationControls(), /^cancel\b/i).click();
    await ready(() => !confirmation(), "Cancelling did not close the confirmation");
    await noApply();

    openReview();
    await ready(confirmation, "The cancelled review could not be reopened");
    if (scenario !== "single") choose(confirmationControls(), "$600.00");
    await noApply();
    const noticeText = () => [...doc.querySelectorAll("p, [role=alert], [role=status]")].filter(visible).map(words);
    const beforeSave = new Set(noticeText());
    button(confirmationControls(), confirmAction).click();

    if (scenario === "timeout") {
      await ready(() => applyBodies.length === 1, "The first apply was not sent");
      assert.equal(buttons(confirmationControls(), confirmAction).filter(enabled).length, 0);
      for (const expire of deadlines.values()) expire();
      await ready(
        () => noticeText().some((text) => /save result could not be confirmed/i.test(text)),
        "The request deadline did not release the confirmation",
      );
      openReview();
      choose(confirmationControls(), "$600.00");
      button(confirmationControls(), confirmAction).click();
      await ready(() => applyBodies.length === 2, "The same installment could not be retried");
      assert.equal(applyBodies[1], applyBodies[0], "Retry resends the original body and idempotency key");
    }

    const fresh = (path: string) => {
      const saved = record.requests.findIndex((entry) => entry.method === "POST" && entry.path === applyPath);
      return (
        saved !== -1 && record.requests.slice(saved + 1).some((entry) => entry.method === "GET" && entry.path === path)
      );
    };
    await ready(() => fresh(heldPath), "The apply reply was not followed by a fresh held-invoice read");
    assert.deepEqual(
      sends().map(({ method, url }) => [method, url.href]),
      Array.from({ length: scenario === "timeout" ? 2 : 1 }, () => ["POST", new URL(applyPath, pageUrl).href]),
    );
    assert.equal(writes().length, 1);
    const [write] = writes();
    assert.ok(write);
    assert.deepEqual(
      { method: write.method, path: write.path, origin: write.origin, csrf: write.csrf },
      { method: "POST", path: applyPath, origin: pageUrl.origin, csrf },
    );
    assert.ok(write.body && typeof write.body === "object" && "idempotency_key" in write.body);
    const idempotency_key = write.body.idempotency_key;
    assert.ok(typeof idempotency_key === "string" && uuid.test(idempotency_key));
    assert.deepEqual(write.body, {
      idempotency_key,
      payment_id: receipt.payment_id,
      base_version: selectedPayment.base_version,
    });

    if (scenario === "conflict") {
      assert.deepEqual(replies, [
        {
          status: 409,
          body: { error: "version_conflict", current_version: selectedPayment.base_version + 1 },
        },
      ]);
      const refusal = /\b(?:changed|conflict|refused|not saved|couldn.t|could not|can.t|cannot|stale)\b/i;
      await ready(
        () => noticeText().some((text) => !beforeSave.has(text) && refusal.test(text)),
        "A stale payment version did not show a visible refusal",
      );
      assert.ok(panel && !panel.hidden && card(), "The refused save leaves the deal open and on the active board");
      const section = overview();
      assert.ok(section);
      assert.equal(buttons(section, reviewAction).filter(enabled).length, 0);
      refreshedInstallment.resolve();
      await ready(
        () => buttons(section, reviewAction).some(enabled),
        "The still-captured email could not be reviewed after the fresh read",
      );
      assert.match(visibleWords(section), savedDay);
      openReview();
      await ready(confirmation, "The still-captured email is available for review after the refusal");
      assert.equal(sends().length, 1);
      choose(confirmationControls(), "$600.00");
      button(confirmationControls(), confirmAction).click();
      await ready(() => replies.length === 2, "The refreshed installment could not be applied");
      assert.deepEqual(replies[1], { status: 200, body: receipt });
      const retry = writes()[1]?.body;
      assert.ok(retry && typeof retry === "object" && "idempotency_key" in retry);
      assert.ok(typeof retry.idempotency_key === "string" && uuid.test(retry.idempotency_key));
      assert.notEqual(retry.idempotency_key, idempotency_key);
      assert.deepEqual(retry, {
        idempotency_key: retry.idempotency_key,
        payment_id: receipt.payment_id,
        base_version: selectedPayment.base_version + 1,
      });
    }

    assert.deepEqual(replies.at(-1), { status: 200, body: receipt });
    const mark = (label: string) =>
      [...doc.querySelectorAll(".deal-invoice dt")].find((element) => words(element) === label)?.nextElementSibling ??
      null;
    await ready(
      () => fresh(dealPath) && fresh("/api/engine/deals") && !card() && savedDay.test(words(mark("Sent"))),
      "Fresh detail and board reads did not show the sent invoice and remove the active card",
    );
    assert.equal(words(mark("Paid")), "Not yet");
    const section = overview();
    assert.ok(section);
    assert.equal(buttons(section, reviewAction).length, 0, "The handled invoice is no longer available for review");
    assert.equal(sends().length, scenario === "timeout" || scenario === "conflict" ? 2 : 1);
    return writes().length;
  } finally {
    dom?.window.document.getElementById("panelClose")?.click();
    delayedRead.resolve();
    refreshedInstallment.resolve();
    do {
      await setImmediate();
      await Promise.allSettled(inFlight);
    } while (inFlight.size);
    await server.close();
    dom?.window.close();
    assert.equal(skillReadSettledAfterClose, false, "The background read settled after DOM teardown");
    assert.deepEqual(errors, [], "The deal page shut down without script errors");
  }
}

function isolatedPage(scenario: Scenario) {
  // The pinned check uses no VM module flag. Enable it only in the JSDOM worker.
  return new Promise<number>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: scenario,
      execArgv: ["--experimental-vm-modules", "--disable-warning=ExperimentalWarning"],
    });
    let writes: unknown;
    worker.once("message", (count: unknown) => {
      writes = count;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0 && typeof writes === "number") resolve(writes);
      else reject(new Error(`Deal Overview worker exited with code ${code}`));
    });
  });
}

if (isMainThread) {
  test("Deal Overview confirms the selected $600 invoice before the App forwards it", async () =>
    assert.equal(await isolatedPage("success"), 1));
  test("a version conflict refreshes the installment and the next confirmation uses a new key", async () =>
    assert.equal(await isolatedPage("conflict"), 2));
  test("an apply deadline releases confirmation and retry uses the original request", async () =>
    assert.equal(await isolatedPage("timeout"), 1));
  test("a single installment still needs partner confirmation", async () =>
    assert.equal(await isolatedPage("single"), 1));
  test("an email with no installment has no enabled apply action", async () =>
    assert.equal(await isolatedPage("empty"), 0));
} else {
  const scenario: unknown = workerData;
  assert.ok(
    scenario === "success" ||
      scenario === "conflict" ||
      scenario === "timeout" ||
      scenario === "single" ||
      scenario === "empty",
  );
  parentPort?.postMessage(await runScenario(scenario));
}
