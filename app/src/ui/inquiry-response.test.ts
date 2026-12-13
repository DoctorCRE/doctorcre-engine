import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { z } from "zod";
import { responseCard, responseSchema } from "./inquiry-response.ts";
import { mountLeadInquiries } from "./lead-inquiries.ts";

test("the inquiry action records the selected manual outcome only when confirmed", async () => {
  const window = new JSDOM("<body></body>").window;
  const card = responseSchema.parse({
    revision: 1,
    owner: "Example",
    actions: ["zone", "email", "prepared"],
    next: "Verify the time zone.",
    zone: null,
    target_at: "2027-01-01T15:05:00Z",
    first_attempt_at: null,
    late: false,
    deliverable: "Check the lease.",
    draft: "Confirm the lease.",
    evidence: null,
    stage: "Requested",
  });
  const saved: string[] = [];
  const form = responseCard(window.document, card, async (action, detail) => {
    saved.push(action, detail ?? "");
  });
  window.document.body.append(form);
  assert.match(form.textContent, /Check the lease/);
  assert.doesNotMatch(form.textContent, /Log a call/);
  const action = form.querySelector("select");
  assert.ok(action);
  action.value = "prepared";
  action.dispatchEvent(new window.Event("change"));
  const evidence = form.querySelector("input");
  assert.ok(evidence?.required);
  evidence.value = "Example source";
  assert.deepEqual(saved, []);
  form.querySelector("button")?.click();
  assert.deepEqual(saved, ["prepared", "Example source"]);
  window.close();
});

const inquiryId = "23261000-0000-4000-8000-000000000770";
const plan = (response: Partial<z.input<typeof responseSchema>>) => ({
  revision: 1,
  owner: "joe",
  actions: [],
  next: "Day 0 · Call manually.",
  zone: "America/Chicago",
  target_at: "2027-01-12T15:05:00Z",
  first_attempt_at: null,
  late: false,
  deliverable: "Check the lease.",
  draft: null,
  evidence: null,
  stage: "Requested",
  ...response,
});
const reachable = plan({ actions: ["zone", "call", "email", "text", "reached", "replied", "opt_out", "prepared"] });

function inquiry(response: ReturnType<typeof plan>) {
  return {
    id: inquiryId,
    received_at: "2027-01-12T15:00:00+00:00",
    offer: { label: "Lease timeline audit" },
    name: "Dr. Example Prospect",
    outcome: "known_contact",
    party: { party_id: "23261000-0000-4000-8000-000000000801", name: "Dr. Example Prospect" },
    email: "prospect@example.test",
    phone: "+12025550100",
    seen: true,
    response,
  };
}

function mountPane(answers: (() => Response | Promise<Response>)[]) {
  const window = new JSDOM('<body><dialog id="lead"></dialog><button id="trigger"></button></body>', {
    url: "https://app.example.test/leads",
  }).window;
  for (const name of ["show", "showModal"])
    Reflect.set(window.HTMLDialogElement.prototype, name, function open(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
  Reflect.set(window.HTMLDialogElement.prototype, "close", function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  let tick = () => {};
  Reflect.set(window, "setInterval", (callback: () => void) => {
    tick = callback;
    return 1;
  });
  const trigger = window.document.querySelector<HTMLButtonElement>("#trigger");
  const leadDialog = window.document.querySelector<HTMLDialogElement>("#lead");
  assert.ok(trigger && leadDialog);
  const sent: string[] = [];
  mountLeadInquiries({
    trigger,
    leadDialog,
    request: async (path, init) => {
      sent.push(`${init.method ?? "GET"} ${path}`);
      const answer = answers.shift();
      assert.ok(answer, `unexpected ${path}`);
      return answer();
    },
    leadId: () => undefined,
    openLead: () => {},
    refreshLeads: () => {},
  });
  const pane = window.document.querySelector("#inquiryPane");
  assert.ok(pane);
  return { window, trigger, pane, sent, tick: () => tick() };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const listing = (response: ReturnType<typeof plan>) => () => Response.json({ inquiries: [inquiry(response)] });
const links = (pane: Element) =>
  [...pane.querySelectorAll("a[href^='mailto:'], a[href^='tel:']")].map((a) => a.getAttribute("href"));

async function openWith(response: ReturnType<typeof plan>) {
  const view = mountPane([listing(response)]);
  view.trigger.click();
  await settle();
  return view;
}

test("contact links appear only for channels the partner may use now", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-12T15:01:00Z") });
  const joe = await openWith(reachable);
  assert.deepEqual(links(joe.pane), ["mailto:prospect@example.test", "tel:+12025550100"]);
  joe.window.close();

  const refusals = {
    dell: plan({ next: "Assigned to another partner." }),
    held: plan({ owner: null, next: "Do not contact." }),
    optedOut: plan({ actions: [], next: "Do not contact." }),
    unverifiedZone: plan({ zone: null, actions: ["zone", "email", "reached", "replied", "opt_out", "prepared"] }),
  };
  await Promise.all(
    Object.entries(refusals).map(async ([name, response]) => {
      const view = await openWith(response);
      const expected = name === "unverifiedZone" ? ["mailto:prospect@example.test"] : [];
      assert.deepEqual(links(view.pane), expected, name);
      assert.match(view.pane.textContent ?? "", /prospect@example\.test/, name);
      assert.match(view.pane.textContent ?? "", /\+12025550100/, name);
      view.window.close();
    }),
  );
});

test("the call link goes plain when the prospect's calling hours end while the pane is open", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-13T01:59:00Z") });
  const view = await openWith(reachable);
  assert.deepEqual(links(view.pane), ["mailto:prospect@example.test", "tel:+12025550100"]);
  t.mock.timers.setTime(Date.parse("2027-01-13T02:00:00Z"));
  view.tick();
  assert.deepEqual(links(view.pane), ["mailto:prospect@example.test"]);
  assert.match(view.pane.textContent ?? "", /Phone: \+12025550100/);
  view.window.close();
  t.mock.timers.setTime(Date.parse("2027-01-13T13:59:00Z"));
  const early = await openWith(reachable);
  assert.deepEqual(links(early.pane), ["mailto:prospect@example.test"]);
  early.window.close();
});

function staleAfterSave(outcome: string, saved: () => Response) {
  test(`after ${outcome}, a failed refresh leaves no stale contact actions`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-12T15:01:00Z") });
    let answerRefresh = (_: Response) => {};
    const refreshed = new Promise<Response>((resolve) => {
      answerRefresh = resolve;
    });
    const view = mountPane([
      listing(plan({ ...reachable, draft: "Thank you for requesting the review." })),
      saved,
      () => refreshed,
    ]);
    view.trigger.click();
    await settle();
    const choice = view.pane.querySelector<HTMLSelectElement>("select[aria-label='Response action']");
    assert.ok(choice);
    choice.value = "opt_out";
    choice.dispatchEvent(new view.window.Event("change"));
    choice.form?.dispatchEvent(new view.window.Event("submit", { cancelable: true }));
    await settle();
    assert.deepEqual(links(view.pane), []);
    assert.match(view.pane.textContent ?? "", /Loading inquiries/);
    answerRefresh(new Response("unavailable", { status: 503 }));
    await settle();
    assert.deepEqual(view.sent, [
      "GET /api/engine/marketing/inquiries?scope=response",
      `POST /api/engine/marketing/inquiries/${inquiryId}/response`,
      "GET /api/engine/marketing/inquiries?scope=response",
    ]);
    assert.deepEqual(links(view.pane), []);
    assert.equal(view.pane.querySelector("form, details"), null);
    assert.match(view.pane.textContent ?? "", /unavailable/i);
    view.window.close();
  });
}

staleAfterSave("a recorded opt-out", () => Response.json({ inquiry_id: inquiryId, revision: 2 }));
staleAfterSave("a conflict", () => Response.json({ error: "version_conflict" }, { status: 409 }));

test("a call link clicked after calling hours end does not open the dialer before the next tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-13T01:59:59Z") });
  const view = await openWith(reachable);
  const call = view.pane.querySelector<HTMLAnchorElement>("a[href^='tel:']");
  assert.ok(call);
  const click = () => {
    const event = new view.window.MouseEvent("click", { bubbles: true, cancelable: true });
    call.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(click(), false);
  t.mock.timers.setTime(Date.parse("2027-01-13T02:00:02Z"));
  assert.equal(click(), true);
  assert.deepEqual(links(view.pane), ["mailto:prospect@example.test"]);
  assert.match(view.pane.textContent ?? "", /Phone: \+12025550100/);
  view.window.close();
});

function deferred() {
  let answer = (_: Response) => {};
  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { answer, read: () => promise };
}

function saveDuringReopen(outcome: string, saved: () => Response) {
  test(`after ${outcome} from a reopened pane, the list read that lands first leaves no stale contact actions`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-12T15:01:00Z") });
    const cached = plan({ ...reachable, draft: "Thank you for requesting the review." });
    const reopenRead = deferred();
    const save = deferred();
    const followUp = deferred();
    const view = mountPane([listing(cached), reopenRead.read, save.read, followUp.read]);
    view.trigger.click();
    await settle();
    view.trigger.click();
    view.trigger.click();
    const choice = view.pane.querySelector<HTMLSelectElement>("select[aria-label='Response action']");
    assert.ok(choice);
    choice.value = "opt_out";
    choice.dispatchEvent(new view.window.Event("change"));
    choice.form?.dispatchEvent(new view.window.Event("submit", { cancelable: true }));
    await settle();
    reopenRead.answer(listing(cached)());
    await settle();
    assert.deepEqual(links(view.pane), ["mailto:prospect@example.test", "tel:+12025550100"]);
    save.answer(saved());
    await settle();
    assert.deepEqual(links(view.pane), []);
    assert.match(view.pane.textContent ?? "", /Loading inquiries/);
    followUp.answer(new Response("unavailable", { status: 503 }));
    await settle();
    assert.deepEqual(view.sent, [
      "GET /api/engine/marketing/inquiries?scope=response",
      "GET /api/engine/marketing/inquiries?scope=response",
      `POST /api/engine/marketing/inquiries/${inquiryId}/response`,
      "GET /api/engine/marketing/inquiries?scope=response",
    ]);
    assert.deepEqual(links(view.pane), []);
    assert.equal(view.pane.querySelector("form, details"), null);
    view.window.close();
  });
}

saveDuringReopen("a recorded opt-out", () => Response.json({ inquiry_id: inquiryId, revision: 2 }));
saveDuringReopen("a conflict", () => Response.json({ error: "version_conflict" }, { status: 409 }));
