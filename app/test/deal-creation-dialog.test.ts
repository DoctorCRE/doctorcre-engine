import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  createDealCreationDialog,
  type DealCreationRequest,
  refusedCreationText,
} from "../src/ui/js/deal-creation-dialog.ts";
import { required } from "./test-values.ts";

const markup = readFileSync(new URL("../pipeline.html", import.meta.url), "utf8");
const lease = "00000000-0000-4000-8000-000000000001";
const leaseVersion = "00000000-0000-4000-8000-000000000002";
const client = { id: "demo-client", name: "Example Practice" };
const prospect = {
  party_id: "demo-prospect",
  name: "Example Lead",
  owner: "dell",
  latest_note: { summary: "Ask about timing." },
  review: { changeId: 7, client, details: ["Lead source · Referral"] },
};
const dealId = "demo:deal";
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
type Ports = Parameters<typeof createDealCreationDialog>[0];

function fixture({
  next = false,
  createDeal = async () => ({ status: "ok", deal_id: dealId }),
  renew = false,
  prospectLink = false,
}: {
  next?: boolean;
  createDeal?: Ports["createDeal"];
  renew?: boolean;
  prospectLink?: boolean;
} = {}) {
  const url = new URL("https://app.example.test/deals?owner=me&filter=date&view=list&focus=19&mode=live");
  if (renew) {
    url.searchParams.set("renew", lease);
    url.searchParams.set("leaseVersion", leaseVersion);
  }
  if (prospectLink) url.searchParams.set("prospect", prospect.party_id);
  const { window } = new JSDOM(markup, { url: url.href });
  const { document } = window;
  document.body.tabIndex = -1;
  const find = <T extends Element = HTMLElement>(selector: string) => required(document.querySelector<T>(selector));
  const dialog = find<HTMLDialogElement>("#addDealDialog");
  const name = find<HTMLInputElement>("#addDealName");
  const legacy = find<HTMLInputElement>("#addDealClient");
  const submitButton = find<HTMLButtonElement>("#addDealSubmit");
  const cancelButton = find<HTMLButtonElement>("#addDealCancel");
  const fields = find<HTMLFieldSetElement>("#addDealFields");
  const error = find("#addDealError");
  const opener = find<HTMLButtonElement>("#addDealOpen");
  const card = document.createElement("div");
  card.className = "kanban-card";
  card.dataset.id = dealId;
  const cardOpen = document.createElement("button");
  cardOpen.className = "card-open";
  card.append(cardOpen);
  document.body.append(card);
  dialog.showModal = () => {
    dialog.open = true;
    name.focus();
  };
  dialog.close = () => {
    dialog.open = false;
    document.body.focus();
    queueMicrotask(() => dialog.dispatchEvent(new window.Event("close")));
  };
  const requests: DealCreationRequest[] = [];
  const effects: string[] = [];
  const history: URL[] = [];
  const toasts: string[] = [];
  const picker = { loads: 0, unmounts: 0 };
  const reads: string[] = [];
  const controller = createDealCreationDialog({
    document,
    getSelfActor: () => "joe",
    getNextDealSaves: () => next,
    renewalBlocked: () => false,
    loadRenewalClient: async () => async (params, signal) => {
      reads.push(`/lease-decisions?lease_id=${params.get("renew")}`);
      if (signal.aborted || params.get("leaseVersion") !== leaseVersion) return;
      return {
        ...client,
        renewal: { lease, version: leaseVersion, address: "10 Example Road", decision: "Expires Jul 1, 2029" },
      };
    },
    loadDealClientPicker: async () => {
      picker.loads++;
      return (host, { prospect, client, onPick }) => {
        const picked = prospect?.review?.client ?? client;
        const input = (name: string, value: string, type = "hidden") => {
          const field = document.createElement("input");
          field.name = name;
          field.type = type;
          field.value = value;
          host.append(field);
          return field;
        };
        input("client", picked?.name ?? "", "text").addEventListener("input", onPick);
        if (picked) input("client_id", picked.id);
        if (client?.renewal) {
          input("kind", "lease");
          input("reason", "renewal");
          input("renews_lease_id", client.renewal.lease);
          input("seen_lease_version_id", client.renewal.version);
        }
        return () => {
          picker.unmounts++;
          host.replaceChildren();
        };
      };
    },
    fetchRead: async () => new Response(null, { status: 404 }),
    pickerLabels: { kind: "Kind", reason: "Reason" },
    createDeal: (request) => {
      requests.push(request);
      return createDeal(request);
    },
    selectBoardOwner: (owner) => effects.push(`owner ${owner}`),
    writeHistory: (nextUrl) => {
      effects.push("history");
      history.push(nextUrl);
      window.history.replaceState({}, "", nextUrl);
    },
    loadBoard: async () => {
      effects.push("reload");
    },
    showBoard: () => effects.push("board"),
    openWorkspace: async (id) => {
      effects.push(`workspace ${id}`);
    },
    showToast: (message) => toasts.push(message),
    reportDealFailure: (operation) => assert.fail(operation),
    escapeSelector: (value) => value.replaceAll(":", "\\:"),
  });
  const phaseOptions = document.createDocumentFragment();
  for (const [value, label] of [
    ["", "Choose a phase"],
    ["search", "Search"],
  ] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    phaseOptions.append(option);
  }
  controller.wire(phaseOptions);
  function submit() {
    const event = new window.SubmitEvent("submit", { cancelable: true });
    find<HTMLFormElement>("#addDealForm").dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    return settle();
  }
  async function openLegacy() {
    opener.click();
    await settle();
    assert.equal(dialog.open, true);
    name.value = "  Example Deal ";
    legacy.value = ` ${client.name}  `;
  }
  return {
    window,
    document,
    find,
    dialog,
    name,
    legacy,
    opener,
    cardOpen,
    fields,
    submitButton,
    cancelButton,
    error,
    controller,
    submit,
    openLegacy,
    requests,
    effects,
    history,
    toasts,
    picker,
    reads,
  };
}

test("missing deal name or client focuses the form error without saving", async () => {
  const f = fixture();
  await f.openLegacy();
  f.name.value = " ";
  await f.submit();
  assert.equal(f.error.textContent, "Enter a deal name and an existing client.");
  f.name.value = "Example Deal";
  f.legacy.value = "";
  await f.submit();
  assert.equal(f.document.activeElement, f.error);
  assert.equal(f.requests.length, 0);
});

test("legacy mode uses the text client and stage controls without loading the picker", async () => {
  const f = fixture();
  await f.openLegacy();
  assert.equal(f.picker.loads, 0);
  assert.equal(f.legacy.disabled, false);
  assert.equal(f.find("#addDealLegacyClient").hidden, false);
  assert.equal(f.find("#addDealClientPicker").hidden, true);
  assert.equal(f.find("#addDealStageLabel").textContent, "Stage");
  assert.equal(f.find<HTMLSelectElement>("#addDealStage").value, "search");
  assert.equal(f.find<HTMLSelectElement>("#addDealType").selectedIndex, 1);
  assert.equal(f.find<HTMLSelectElement>("#addDealType").disabled, false);
});

for (const mode of ["next", "prospect"] as const) {
  test(`${mode} mode requires a picked client when the typed name has no client ID`, async () => {
    const f = fixture({ next: mode === "next" });
    await f.controller.openAddDeal(
      null,
      mode === "prospect"
        ? {
            prospect: { ...prospect, review: undefined },
            completed: () => assert.fail("An incomplete conversion cannot finish"),
          }
        : null,
    );
    const picked = f.find<HTMLInputElement>("#addDealClientPicker input[name=client]");
    picked.value = client.name;
    f.name.value = "Example Deal";
    assert.equal(f.picker.loads, 1);
    assert.equal(f.legacy.disabled, true);
    assert.equal(f.find("#addDealLegacyClient").hidden, true);
    assert.equal(f.find("#addDealClientPicker").hidden, false);
    assert.equal(f.find("#addDealStageLabel").textContent, "Phase");
    assert.equal(f.find("#addDealTypeField").hidden, mode === "next");
    assert.equal(f.dialog.classList.contains("add-deal-with-terms"), mode === "next");
    await f.submit();
    assert.equal(f.error.textContent, "Choose a client from the matches.");
    assert.equal(f.document.activeElement, f.error);
    assert.equal(f.requests.length, 0);
    picked.dispatchEvent(new f.window.Event("input"));
    assert.equal(f.error.textContent, "");
  });
}

test("an unconfirmed save retains the same request and key through close and reopen", async () => {
  let attempts = 0;
  const f = fixture({
    next: true,
    createDeal: async () => (++attempts === 1 ? null : { status: "ok", deal_id: dealId }),
  });
  await f.controller.openAddDeal(client);
  await f.submit();
  const initial = required(f.requests[0]);
  assert.match(initial.idempotency_key, /^[0-9a-f-]{36}$/i);
  assert.match(f.error.textContent ?? "", /Creation not confirmed. The original request is retained/);
  assert.equal(f.document.activeElement, f.error);
  assert.equal(f.submitButton.textContent, "Check creation outcome");
  assert.equal(f.fields.disabled, true);
  assert.equal(f.cancelButton.disabled, false);

  f.cancelButton.click();
  await settle();
  assert.equal(f.picker.unmounts, 0);
  await f.controller.openAddDeal();
  assert.equal(f.picker.loads, 1);
  assert.equal(f.submitButton.textContent, "Check creation outcome");
  f.name.value = "A different name";
  await f.submit();
  assert.strictEqual(f.requests[1], initial);
  assert.equal(f.requests[1]?.idempotency_key, initial.idempotency_key);
  assert.equal(f.requests[1]?.name, client.name);
  assert.equal(f.dialog.open, false);
  assert.equal(f.picker.unmounts, 1);
});

test("a refused creation maps the reason and lets the edited form send a new request", async () => {
  let calls = 0;
  const f = fixture({
    createDeal: async () => {
      if (++calls === 1) throw { creationRefused: true, payload: { error: "subject_not_found", hint: "Unused hint" } };
      return { status: "ok", deal_id: dealId };
    },
  });
  await f.openLegacy();
  await f.submit();
  assert.equal(
    f.error.textContent,
    "There’s no client named “Example Practice”. Check the spelling or pick an existing client.",
  );
  assert.equal(f.submitButton.textContent, "Create deal");
  assert.equal(f.fields.disabled, false);

  f.name.value = "Corrected Deal";
  await f.submit();
  assert.equal(f.requests[1]?.name, "Corrected Deal");
  assert.notEqual(f.requests[1]?.idempotency_key, f.requests[0]?.idempotency_key);
  assert.equal(f.dialog.open, false);
});

test("creation refusal text prefers the creation hint, then applicable Engine hints, then the mapped reason", () => {
  const legacy = { client: client.name, next_deal_save: false };
  const next = { ...legacy, next_deal_save: true };
  const conflict = { error: "version_conflict", hint: "Review the latest lease." };
  assert.equal(refusedCreationText({ creationHint: "Pick again.", payload: conflict }, next), "Pick again.");
  assert.equal(refusedCreationText({ payload: conflict }, next), "Review the latest lease.");
  assert.equal(
    refusedCreationText({ payload: conflict }, legacy),
    "The lead changed. Reopen it to review the latest facts.",
  );
  assert.equal(
    refusedCreationText({ payload: { error: "reload_deals", hint: "Refresh Deals." } }, legacy),
    "Refresh Deals.",
  );
  assert.equal(refusedCreationText({}, legacy), "Deal creation was refused. Check the client, name, type, and stage.");
});

test("saving disables the controls and prevents cancellation and a duplicate submit", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<Ports["createDeal"]>>>();
  const f = fixture({ createDeal: () => save.promise });
  await f.openLegacy();
  await f.submit();
  assert.equal(f.submitButton.textContent, "Saving…");
  assert.equal(f.submitButton.disabled, true);
  assert.equal(f.cancelButton.disabled, true);
  assert.equal(f.fields.disabled, true);

  const cancel = new f.window.Event("cancel", { cancelable: true });
  f.dialog.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  await f.submit();
  assert.equal(f.requests.length, 1);
  save.resolve({ status: "ok", deal_id: dealId });
  await settle();
  assert.equal(f.dialog.open, false);
  assert.equal(f.cancelButton.disabled, false);
});

test("close unmounts the picker and restores opener focus only when focus has no other destination", async () => {
  const f = fixture({ next: true });
  await f.controller.openAddDeal(client);
  const cancel = new f.window.Event("cancel", { cancelable: true });
  assert.equal(f.dialog.dispatchEvent(cancel), true);
  f.cancelButton.click();
  await settle();
  assert.equal(f.picker.unmounts, 1);
  assert.equal(f.document.activeElement, f.opener);

  await f.controller.openAddDeal(client);
  f.cancelButton.click();
  f.cardOpen.focus();
  await settle();
  assert.equal(f.picker.unmounts, 2);
  assert.equal(f.document.activeElement, f.cardOpen);
});

test("ordinary creation updates board history, reloads, and focuses the new card", async () => {
  const f = fixture({ createDeal: async () => ({ status: "ok", deal: { id: dealId } }) });
  await f.openLegacy();
  f.find<HTMLTextAreaElement>("#addDealNotes").value = "  Call next week.  ";
  await f.submit();
  assert.deepEqual(f.effects, ["owner joe", "history", "reload", "board"]);
  assert.equal(f.history[0]?.search, "?owner=joe&view=list&focus=19&mode=live");
  assert.partialDeepStrictEqual(required(f.requests[0]), {
    name: "Example Deal",
    client: client.name,
    notes: "Call next week.",
    owner: "joe",
    phase: "search",
    lane: "territory",
    next_deal_save: false,
  });
  assert.deepEqual(f.toasts, ["Deal created"]);
  assert.equal(f.dialog.open, false);
  assert.equal(f.document.activeElement, f.cardOpen);
});

test("prospect conversion prefills the lead and opens the deal after completing the conversion", async () => {
  const f = fixture({ next: true, prospectLink: true });
  await f.controller.openAddDeal(null, { prospect, completed: () => f.effects.push("completed") });
  assert.equal(f.name.value, prospect.name);
  assert.equal(f.find<HTMLTextAreaElement>("#addDealNotes").value, prospect.latest_note.summary);
  assert.equal(f.find<HTMLSelectElement>("#addDealOwner").value, "dell");
  const stage = f.find<HTMLSelectElement>("#addDealStage");
  assert.equal(stage.selectedIndex, 0);
  stage.value = "search";

  await f.submit();
  assert.partialDeepStrictEqual(required(f.requests[0]), {
    client_id: client.id,
    prospect_id: prospect.party_id,
    seen_prospect_change_id: 7,
    owner: "dell",
  });
  assert.equal(f.history[0]?.search, "?owner=dell&view=list&mode=live");
  assert.deepEqual(f.effects, ["owner dell", "history", "reload", "board", "completed", `workspace ${dealId}`]);
  assert.equal(f.document.activeElement, f.document.body);
});

test("reviewing a renewal prefills its lease and opens the new workspace after clearing the link", async () => {
  const f = fixture({ next: true, renew: true });
  await f.controller.reviewRenewal(new URLSearchParams(f.window.location.search));
  assert.deepEqual(f.reads, [`/lease-decisions?lease_id=${lease}`]);
  assert.equal(f.name.value, `${client.name} · Renewal`);
  await f.submit();
  assert.partialDeepStrictEqual(required(f.requests[0]), {
    client_id: client.id,
    kind: "lease",
    reason: "renewal",
    renews_lease_id: lease,
    seen_lease_version_id: leaseVersion,
    next_deal_save: true,
  });
  assert.equal(f.history[0]?.search, "?owner=joe&view=list&focus=19&mode=live");
  assert.deepEqual(f.effects, ["owner joe", "history", "reload", "board", `workspace ${dealId}`]);
});
