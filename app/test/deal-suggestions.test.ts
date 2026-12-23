import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { dealProposalHolders, hasPendingProposalAsk } from "../src/ui/deal-overview-side.ts";
import { redactEmailAddresses } from "../src/ui/home/source-excerpt.ts";
import { createDealSuggestions, type SuggestionRow } from "../src/ui/js/deal-suggestions.ts";
import { required } from "./test-values.ts";

type Ports = Parameters<typeof createDealSuggestions>[0];
type Detail = NonNullable<ReturnType<Ports["getPanelDetail"]>>;

const deal = { id: "example-deal" };
const proposal = "00000000-0000-4000-8000-000000000001";
const joe = "00000000-0000-4000-8000-000000000002";
const dell = "00000000-0000-4000-8000-000000000003";
const ownerRows = [
  { slug: "dell", owner_party_id: dell, label: "Dell" },
  { slug: "joe", owner_party_id: joe, label: "Joe" },
];
const holder = { proposal_id: proposal, user_id: joe, display_name: "Joe", routing_revision: "1" };
const step = { proposal_id: proposal, kind: "next_step", what: "Confirm parking", owner: "joe" };
const heldStep = { ...step, ball_user_id: joe };

function fixture({
  detail = { deal, email_follow_ups: [step], next_deal_saves: true },
  search = "",
  ...overrides
}: Partial<Ports> & { detail?: Detail; search?: string } = {}) {
  const jsdom = new JSDOM('<main id="panelBody"></main>', { url: `https://app.example.test/deals${search}` });
  const { document } = jsdom.window;
  const panel = required(document.getElementById("panelBody"));
  const ports: Ports = {
    document,
    window: jsdom.window,
    escapeSelector: (id) => id,
    getPanelBody: () => panel,
    getPanelDetail: () => detail,
    getPanelDeal: () => deal.id,
    getSelfActor: () => "joe",
    actorName: (slug) => ownerRows.find((row) => row.slug === slug)?.label ?? "Unassigned",
    dueDateHtml: () => "Due date",
    enhanceDealDate: () => {},
    setDealDate: (input, value) => {
      input.value = value;
    },
    restoreDetailFocus: (root, focused) => {
      if (focused instanceof jsdom.window.HTMLElement && root.contains(focused)) focused.focus();
    },
    dealProposalHolders,
    hasPendingProposalAsk,
    suggestionEmail: () => null,
    redactEmailAddresses,
    fetchRead: async () => Response.json(ownerRows),
    mcpRequest: async () => ({ kind: "payload", isError: false, payload: null }),
    savePartnerRecord: async () => {
      throw Error("Unexpected save");
    },
    refreshPanel: async () => false,
    reportDealFailure: () => {},
    showToast: () => {},
    ...overrides,
  };
  const suggestions = createDealSuggestions(ports);

  function section(value = detail) {
    const root = document.createElement("section");
    root.dataset.detailRead = "suggested";
    root.append(suggestions.dealSuggestionsHtml(value, [], undefined));
    return root;
  }

  function mount() {
    const root = section();
    panel.replaceChildren(root);
    return {
      root,
      form: required(root.querySelector("form")),
      what: required(root.querySelector<HTMLInputElement>('input[name="what"]')),
      owner: required(root.querySelector("select")),
    };
  }

  return { ...suggestions, document, panel, detail, section, mount, window: jsdom.window };
}

test("suggestion source uses the first name and the Central weekday for a valid date", () => {
  const ui = fixture();
  for (const [email, source] of [
    [
      { sender_name: "Example Sender", sender: "other@example.test", happened_at: "2026-12-02T02:00:00Z" },
      "From Example's email, Tue, Dec 1",
    ],
    [{ sender: '"Example Sender" <sender@example.test>', happened_at: "invalid" }, "From Example's email"],
    [{ sender: "sender@example.test" }, "From an email"],
  ] as const) {
    const item = ui.suggestionHtml({ ...step, email }, undefined, false, false, null);
    assert.ok(item.textContent.includes(source));
  }
});

test("suggestions hide filed emails and existing steps, deduplicate checklist wording and share the email slot", () => {
  const filed = { proposal_id: "filed", kind: "file_to_deal", email: { activity_id: "filed-email" } };
  const open = { proposal_id: "open", kind: "next_step", what: "Check  signage" };
  const email = { activity_id: "shared-email" };
  const detail = {
    deal,
    next_deal_saves: true,
    correspondence: [{ kind: "email", activity_id: "filed-email" }],
    email_follow_ups: [filed, open, { ...step, email }, { proposal_id: "move", kind: "phase_move", email }],
    workflow_suggestions: [
      { proposal_id: "duplicated", what: " confirm PARKING " },
      { proposal_id: "checklist-only", what: "Collect floor plans" },
    ],
  };
  const openSteps = [{ description: "Check signage" }];
  const decisions = (root: Element) =>
    Array.from(
      root.querySelectorAll<HTMLElement>("[data-suggestion-decision]"),
      (node) => node.dataset.suggestionDecision,
    );
  const ui = fixture();
  const list = ui.dealSuggestionsHtml(detail, openSteps, undefined);
  assert.deepEqual(decisions(list), [proposal, "move", "checklist-only"]);
  assert.deepEqual(
    Array.from(list.querySelectorAll("[data-suggestion-email]"), (node) => node.getAttribute("data-suggestion-email")),
    [proposal],
  );
  for (const id of ["filed", "open", "duplicated"]) {
    const selected = fixture({ search: `?deal=${deal.id}&proposal=${id}` });
    assert.ok(decisions(selected.dealSuggestionsHtml(detail, openSteps, undefined)).includes(id));
  }
  const unrelated = fixture({ search: "?deal=another-deal&proposal=filed" });
  assert.deepEqual(decisions(unrelated.dealSuggestionsHtml(detail, openSteps, undefined)), decisions(list));
  assert.equal(
    ui.dealSuggestionsHtml(
      { deal, correspondence: detail.correspondence, email_follow_ups: [filed, open] },
      openSteps,
      undefined,
    ).textContent,
    "No suggested steps.",
  );
});

test("suggestion cards name the change and only steps offer inline edits", () => {
  const ui = fixture();
  for (const [row, action, change, editable] of [
    [{ ...step, kind: "file_to_deal" }, "File to this deal", "File email to this deal", false],
    [{ ...step, kind: "phase_move", to_phase: "research" }, "Move phase", "Move to Research", false],
    [step, "Add step", "Confirm parking", true],
    [{ ...step, kind: "workflow_step", evidence: "Checklist evidence" }, "Add step", "Confirm parking", true],
  ] as const) {
    const item = ui.suggestionHtml(row, undefined, true, false, null, "activity-suggestion");
    assert.equal(item.getAttribute("aria-labelledby"), `activity-suggestion-${proposal}`);
    assert.equal(item.querySelector('[value="accept"]')?.textContent, action);
    assert.ok(item.textContent.includes(change));
    assert.equal(Boolean(item.querySelector("[data-edit-suggestion]")), editable);
    assert.equal(item.querySelector("[data-suggestion-email]"), null);
  }
});

test("proposal attention gates the pending ask by routing revision and the handoff by sign-in", () => {
  const ui = fixture();
  const card = (row: SuggestionRow = heldStep, route = holder, canDecide = true) =>
    ui.suggestionHtml(row, undefined, canDecide, false, route);
  assert.ok(card().textContent.includes("With Joe"));
  assert.equal(card().querySelector("[data-proposal-ask]")?.hasAttribute("hidden"), true);
  assert.equal(card().querySelector("[data-proposal-handoff]"), null);

  ui.document.documentElement.dataset.partnerSignIn = "engine";
  const firstRoute = card(heldStep, { ...holder, routing_revision: "0" }, false);
  assert.equal(firstRoute.querySelector("[data-proposal-ask]"), null);
  assert.equal(firstRoute.querySelector("[data-proposal-handoff]")?.textContent, "Hand off");
  assert.equal(firstRoute.querySelector("form"), null);

  const otherHolder = card({ ...heldStep, ball_user_id: dell });
  assert.equal(otherHolder.querySelector("[data-proposal-ask]"), null);
  assert.equal(otherHolder.querySelector("[data-proposal-handoff]"), null);
});

test("the email preview and pending ask share one proposal read", async () => {
  const email = { activity_id: "source-email" };
  const answer = {
    proposal_id: proposal,
    ball_user_id: joe,
    routing_revision: "1",
    partner_ask_id: "00000000-0000-4000-8000-000000000004",
  };
  const reads: Parameters<NonNullable<Ports["mcpRequest"]>>[] = [];
  const ui = fixture({
    detail: { deal, email_follow_ups: [{ ...heldStep, email }], proposal_ball_holders: [holder] },
    mcpRequest: async (...args) => {
      reads.push(args);
      return { kind: "payload", isError: false, payload: answer };
    },
    suggestionEmail: (read, emailId) => {
      assert.equal(read, answer);
      assert.equal(emailId, email.activity_id);
      return {
        sender: "Example Sender",
        occurredAt: "2026-12-01T15:00:00Z",
        sent: "Tue, Dec 1, 9:00 AM",
        paragraphs: ["The parking plan is ready."],
      };
    },
  });
  const root = ui.section();
  ui.panel.append(root);
  const ask = required(root.querySelector<HTMLElement>("[data-proposal-ask]"));
  assert.equal(ask.hidden, true);
  ui.loadSuggestionEmails(ui.detail);
  ui.readProposalAsks(ui.detail);
  await setImmediate();
  assert.deepEqual(reads, [["read-engine-home-proposal", { id: proposal }, { timeoutMs: 10000 }]]);
  assert.equal(ask.hidden, false);
  const preview = required(root.querySelector<HTMLElement>("[data-suggestion-email]"));
  assert.equal(preview.hidden, false);
  assert.ok(preview.textContent.includes("The parking plan is ready."));
  ui.loadSuggestionEmails(ui.detail);
  assert.equal(root.querySelector("[data-suggestion-email]"), preview);
  assert.equal(reads.length, 1);
});

test("refresh retains an open editor and focus when the form matches its original markup", async () => {
  const ui = fixture();
  const { root, form, what } = ui.mount();
  ui.setSuggestionEdit(form, true);
  what.value = "Draft edit";
  ui.patchSuggestions(root, ui.section());
  assert.equal(ui.panel.firstElementChild, root);

  const fresh = ui.section({
    ...ui.detail,
    email_follow_ups: [{ ...step, evidence: "New evidence", title: "New title" }],
  });
  ui.patchSuggestions(root, fresh);
  assert.equal(ui.panel.firstElementChild, fresh);
  assert.equal(fresh.querySelector("form"), form);
  assert.equal(ui.document.activeElement, what);
  assert.equal(what.value, "Draft edit");
  assert.equal(form.querySelector("[data-suggestion-edit]")?.hasAttribute("hidden"), false);
  await setImmediate();
});

test("refresh defers changed suggestion controls until the editor closes", async () => {
  const ui = fixture();
  const { root, form, what } = ui.mount();
  ui.setSuggestionEdit(form, true);
  what.value = "Draft edit";
  const fresh = ui.section({ ...ui.detail, email_follow_ups: [{ ...step, what: "Updated suggestion" }] });
  ui.patchSuggestions(root, fresh);
  assert.equal(ui.panel.firstElementChild, root);
  assert.equal(what.value, "Draft edit");
  assert.equal(ui.suggestionChanged(form), true);
  ui.closeSuggestionEdit(form);
  assert.equal(ui.panel.firstElementChild, fresh);
  assert.equal(fresh.querySelector<HTMLInputElement>('[name="what"]')?.value, "Updated suggestion");
  assert.equal(fresh.querySelector("[data-suggestion-edit]")?.hasAttribute("hidden"), true);
  await setImmediate();
});

test("the owner editor retries failed and incomplete reads, then records only changed owners", async () => {
  const reported: string[] = [];
  let reads = 0;
  const ui = fixture({
    fetchRead: async (path) => {
      assert.equal(path, "/api/engine/deals/step-owners");
      reads += 1;
      if (reads === 1) throw Error("Offline");
      return Response.json(reads === 2 ? ownerRows.slice(0, 1) : ownerRows);
    },
    reportDealFailure: (operation) => {
      reported.push(operation);
    },
  });
  const { form, owner, what } = ui.mount();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    ui.setSuggestionEdit(form, true);
    await setImmediate();
    assert.equal(reads, attempt);
    assert.equal(owner.disabled, attempt < 3);
    assert.equal(owner.closest("[data-suggestion-owner]")?.hasAttribute("hidden"), attempt < 3);
    if (attempt < 3) ui.closeSuggestionEdit(form);
  }
  assert.deepEqual(reported, ["read suggestion owners"]);
  assert.deepEqual(
    Array.from(owner.options, (option) => option.text),
    ["Joe", "Dell"],
  );
  assert.equal(owner.value, joe);
  assert.equal(ui.suggestionOwnerEdit(owner), undefined);
  owner.value = dell;
  assert.equal(ui.suggestionOwnerEdit(owner), dell);
  what.value = "Changed";
  ui.closeSuggestionEdit(form);
  assert.equal(owner.value, joe);
  assert.equal(what.value, step.what);
  ui.setSuggestionEdit(form, true);
  await setImmediate();
  assert.equal(reads, 3);
});

function handoffFixture(results: Awaited<ReturnType<Ports["savePartnerRecord"]>>[], owners = ownerRows) {
  const saves: Parameters<Ports["savePartnerRecord"]>[] = [];
  const confirmations: string[] = [];
  const toasts: [string, boolean][] = [];
  const refreshes: Parameters<Ports["refreshPanel"]>[0][] = [];
  const ui = fixture({
    detail: { deal, email_follow_ups: [heldStep], proposal_ball_holders: [holder] },
    fetchRead: async () => Response.json(owners),
    savePartnerRecord: async (...args) => {
      saves.push(args);
      return required(results.shift());
    },
    refreshPanel: async (options) => {
      refreshes.push(options);
      return true;
    },
    showToast: (message, options) => {
      toasts.push([message, Boolean(options?.error)]);
    },
  });
  ui.window.confirm = (message = "") => {
    confirmations.push(message);
    return true;
  };
  ui.document.documentElement.dataset.partnerSignIn = "engine";
  const root = ui.section();
  ui.panel.append(root);
  const button = required(root.querySelector<HTMLButtonElement>("[data-proposal-handoff]"));
  return { ...ui, saves, confirmations, toasts, refreshes, button };
}

const handedOff = {
  ok: true,
  data: { proposal_id: proposal, ball_user_id: dell },
  sent: { recipient_id: dell },
} as const;

test("confirmed proposal handoff submits the current route and refreshes the panel", async () => {
  const ui = handoffFixture([handedOff]);
  await ui.handoffProposal(ui.button);
  assert.deepEqual(ui.confirmations, ["Hand off to Dell?"]);
  assert.deepEqual(ui.saves, [
    [
      "/api/engine/home/handoff",
      `proposal-handoff:${proposal}`,
      "partner_ask_id",
      { proposal_id: proposal, expected_ball_user_id: joe, expected_routing_revision: "1", recipient_id: dell },
    ],
  ]);
  assert.deepEqual(ui.refreshes, [{ fresh: true }]);
  assert.deepEqual(ui.toasts, [["Proposal handed off.", false]]);
  assert.equal(ui.button.disabled, false);
});

for (const error of ["handoff_changed", "version_conflict"]) {
  test(`${error} refreshes the panel and asks the partner to review the current holder`, async () => {
    const ui = handoffFixture([{ ok: false, problem: { error }, pending: false }]);
    await ui.handoffProposal(ui.button);
    assert.deepEqual(ui.refreshes, [{ fresh: true }]);
    assert.deepEqual(ui.toasts, [["The proposal changed. Review the current holder before handing it off.", true]]);
  });
}

test("pending handoff offers an outcome check without confirming or submitting a new route", async () => {
  const ui = handoffFixture([{ ok: false, problem: {}, pending: true }, handedOff]);
  await ui.handoffProposal(ui.button);
  assert.equal(ui.button.dataset.pending, "true");
  assert.equal(ui.button.textContent, "Check handoff");
  assert.equal(ui.button.disabled, false);
  assert.deepEqual(ui.refreshes, []);
  assert.deepEqual(ui.toasts, [["Handoff outcome unavailable. Check the handoff to retry.", true]]);
  await ui.handoffProposal(ui.button);
  assert.equal(ui.saves.length, 2);
  assert.deepEqual(ui.saves[1], [
    "/api/engine/home/handoff",
    `proposal-handoff:${proposal}`,
    "partner_ask_id",
    undefined,
  ]);
  assert.deepEqual(ui.confirmations, ["Hand off to Dell?"]);
});

test("handoff reports an unavailable partner before confirmation or saving", async () => {
  const ui = handoffFixture([], ownerRows.slice(0, 1));
  await ui.handoffProposal(ui.button);
  assert.deepEqual(ui.toasts, [["Partner handoff is unavailable.", true]]);
  assert.deepEqual(ui.confirmations, []);
  assert.deepEqual(ui.saves, []);
  assert.equal(ui.button.disabled, false);
});
