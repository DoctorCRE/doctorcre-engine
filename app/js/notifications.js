import { createCommandDock } from "./ui-command-dock.generated.js";
import { performCommand } from "./ui-command-feedback.generated.js";
import { mountAutoRefresh } from "./ui-auto-refresh.generated.js";
import { createLiveClient } from "./ui-live-client.generated.js";
import { privateSession, sessionFetch } from "./ui-private-session.generated.js";
import { resolveDealroomBoot } from "./ui-boot-mode.generated.js";
import { mountPrefs } from "./ui-shell.generated.js";
import {
  PREFERENCE_OPERATION_KEY,
  classifyPreferenceFailure, classifyPreferenceReadFailure, enginePreferenceArgs, updateFailure,
  preferenceState, preferenceSummary, preferenceView, setPreferenceArgs,
  preferenceSaveView, preferenceTimeLabel,
} from "./ui-notifications-model.generated.js";
import { uuidv4 } from "./ui-uuid.generated.js";

/** Settings: notification preferences, the opening page and the account sections. */
const $ = (id) => document.getElementById(id);

/** One place holds what this page believes; nothing else keeps a copy. */
const view = {
  preference: { state: "pending" },
};

let client = null;
const sources = {
  engine: {
    preference: () => client.preferences(),
    preferenceArgs: enginePreferenceArgs,
    savePreference: (request) => client.savePreferences(request),
  },
  fixture: {
    preference: () => client.notificationPreferences(),
    preferenceArgs: setPreferenceArgs,
    savePreference: (request) => client.setNotificationPreference(request),
  },
};
let source = sources.fixture;
let commandState = {};
let dock = { record: () => {}, mount: () => {}, render: () => {} };
/** True while a save is in flight, and true while the fields hold an edit. */
let saving = false;
let dirty = false;
/** A conflict clears the draft version until the current preferences are read. */
let draftBaseVersion = null;
let preferenceSequence = 0;
const preferenceInputs = {
  quiet_from: "quietStart", quiet_until: "quietEnd", push_to_device: "deviceOptIn", sweep_times: "sweepTimes",
};

function showPreferenceMessage(text) {
  const message = $("prefMessage");
  if (message.textContent !== text) message.textContent = text;
}

/** The saved values, each part of the summary starting with a capital as its own fact. */
const savedSummary = model =>
  `Saved: ${preferenceSummary(model).split(" · ").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" · ")}`;

const preferenceModel = () => source === sources.engine ? view.preference.payload : preferenceView(view.preference.payload);

/**
 * The preference panel. The fields are painted from the ANSWER and never from
 * what was typed: a save that landed shows what the record layer now holds, and
 * a save that was refused shows what it still holds. While a save is in flight
 * the form is disabled, because a second save would carry the same stale
 * version and earn a conflict this page could have prevented.
 */
function renderPreference() {
  const read = view.preference;
  const model = preferenceModel();
  const state = preferenceState(read, model);
  const block = $("prefState");
  block.setAttribute("data-state", state.state);
  $("prefStateTitle").textContent = state.sentence || "";
  block.hidden = state.state === "ready";
  $("retryPreference").hidden = state.state === "ready" || state.state === "loading";
  $("prefSummary").textContent = model ? savedSummary(model) : "";
  $("prefSummary").hidden = !model;
  $("prefClear").hidden = !model?.quietHoursSet;
  const form = $("prefForm");
  form.hidden = !model && !dirty;
  form.setAttribute("data-disabled", String(saving));
  const retained = commandState[PREFERENCE_OPERATION_KEY];
  $("sweepSchedule").hidden = !model?.sweepTimes;
  for (const id of ["deviceOptIn", "quietStart", "quietEnd", "sweepTimes", "prefSave", "prefClear"]) {
    const field = $(id);
    if (field) field.disabled = saving || !model || (Boolean(retained) && id !== "prefSave");
  }
  $("prefSave").textContent = retained ? "Check outcome" : "Save preferences";
  if (!model || dirty) return;
  $("deviceOptIn").checked = model.deviceOptIn;
  $("quietStart").value = preferenceTimeLabel(model.start);
  $("quietEnd").value = preferenceTimeLabel(model.end);
  $("sweepTimes").value = model.sweepTimes?.join(", ") ?? "";
}

/**
 * The preference read. It passes NOTHING: the verb declares zero properties,
 * and the client method takes no arguments, so there is no place an actor, a
 * tenant or a filter could be introduced here.
 */
async function takePreference() {
  const sequence = ++preferenceSequence;
  if (view.preference.state !== "read" || (dirty && draftBaseVersion === null)) {
    view.preference = { state: "pending" };
    renderPreference();
  }
  try {
    const payload = await source.preference();
    if (preferenceSequence !== sequence) return;
    view.preference = { state: "read", payload, observed_at: new Date().toISOString() };
    if (!preferenceModel()) throw new Error("Preferences unavailable");
    if (dirty) {
      const version = preferenceModel().version;
      if (draftBaseVersion === null) draftBaseVersion = version;
      else if (version !== draftBaseVersion) {
        showPreferenceMessage("Preferences changed while you were editing. Save will check your earlier version before changing anything.");
      }
    }
  } catch (error) {
    if (preferenceSequence !== sequence) return;
    view.preference = classifyPreferenceReadFailure(error);
  }
  renderPreference();
}

/**
 * One save. The arguments are built from the form and from the LAST READ's
 * version; a refusal is rendered by the record layer's own reason id, and a
 * `version_conflict` re-reads before it says anything, so the sentence a person
 * reads is true about the values now on screen.
 */
async function savePreference(form) {
  const origin = document.activeElement;
  const heldFocus = origin instanceof HTMLElement && $("prefForm").contains(origin) ? origin : null;
  try {
    return await sendPreference(form);
  } finally {
    // The save disables the form and Clear hides when it lands, and either drops focus to the page.
    if (heldFocus && document.activeElement === document.body) [heldFocus, $("quietStart"), $("prefSave")].find((el) => el.isConnected && !el.hidden && !el.disabled)?.focus();
  }
}

async function sendPreference(form) {
  if (saving) return;
  const model = preferenceModel();
  const retained = commandState[PREFERENCE_OPERATION_KEY];
  const built = retained ? { ok: true, args: retained.request } : source.preferenceArgs(form, preferenceSaveView(model, draftBaseVersion));
  for (const id of Object.values(preferenceInputs)) {
    const input = $(id);
    input.removeAttribute("aria-invalid");
    if (id === "quietStart" || id === "quietEnd") input.setAttribute("aria-describedby", "quietHoursHint");
  }
  if (!built.ok) {
    const invalidFields = built.fields ?? (built.field ? [built.field] : []);
    for (const field of invalidFields) {
      const id = preferenceInputs[field];
      if (!id) continue;
      const input = $(id);
      input.setAttribute("aria-invalid", "true");
      if (id === "quietStart" || id === "quietEnd") input.setAttribute("aria-describedby", "quietHoursHint prefMessage");
    }
    showPreferenceMessage(built.message);
    return built;
  }
  saving = true;
  showPreferenceMessage("");
  renderPreference();
  if (source === sources.fixture && !retained) {
    try {
      const payload = await source.preference(), current = preferenceView(payload);
      if (!current) throw new Error("Preferences unavailable");
      view.preference = { state: "read", payload, observed_at: new Date().toISOString() };
      if (current.version !== built.args.base_version) {
        // Current saved values appear in the summary beside the held draft.
        // The next deliberate save reviews this version and reads again.
        dirty = true; draftBaseVersion = current.version; saving = false;
        renderPreference();
        showPreferenceMessage("Preferences changed. Review the current saved preferences above and your kept draft before saving again.");
        return;
      }
    } catch {
      saving = false; renderPreference();
      showPreferenceMessage("Preferences not sent. Their current version could not be verified.");
      return;
    }
  }
  const summary = form.clear_quiet_hours === true
    ? "Clear quiet hours"
    : "Save notification preferences";
  dock.record(PREFERENCE_OPERATION_KEY, { summary, status: "sending", undo: false });
  let failure;
  const result = await performCommand({
    operationKey: PREFERENCE_OPERATION_KEY,
    args: built.args,
    getState: () => commandState,
    setState: (next) => { commandState = next; },
    newKey: uuidv4,
    call: async (request) => {
      try { return await source.savePreference(request); }
      catch (error) { failure = updateFailure(error); throw error; }
    },
  });
  saving = false;
  let sentence = result.message || null;
  if (result.status === "refused" || result.status === "conflict") {
    // The kernel classifies `version_conflict` as a CONFLICT and every other
    // reason id as a REFUSAL, and both are settled answers that saved nothing,
    // so both are rendered by the record layer's own name for them.
    const refusal = classifyPreferenceFailure(result);
    sentence = refusal.message;
    if (failure?.kind === "invalid_fields") {
      for (const field of failure.fields) {
        if (Object.hasOwn(preferenceInputs, field)) $(preferenceInputs[field]).setAttribute("aria-invalid", "true");
      }
      sentence = "Check the highlighted fields and save again.";
    }
    // A conflict is not retried. Show the current saved values beside the
    // unsaved fields so the person can review both before another save.
    if (failure?.kind === "conflict" || (source === sources.fixture && refusal.conflict)) {
      dirty = true;
      draftBaseVersion = null;
      sentence = `${sentence} Your draft is kept. Review the current saved preferences above before saving again.`;
      showPreferenceMessage(sentence);
      await takePreference();
    }
  }
  dock.record(PREFERENCE_OPERATION_KEY, {
    // eslint-disable-next-line no-restricted-syntax -- Only an explicit save or retry dispatches preferences; the receipt flag schedules no attempts.
    summary, status: result.status, reason: sentence, retry: result.retry, undo: false,
    request: result.request,
  });
  if (result.status === "ok") {
    dirty = false;
    draftBaseVersion = null;
    sentence = sentence || "Saved";
  }
  showPreferenceMessage(sentence || "");
  if (result.status === "ok") {
    if (source === sources.engine) {
      const preference = result.response.preference;
      if (preference.version >= (preferenceModel()?.version ?? 0)) {
        ++preferenceSequence;
        view.preference = { state: "read", payload: preference, observed_at: new Date().toISOString() };
      }
    } else await takePreference();
  }
  renderPreference();
  return result;
}

/** What the four controls currently say, read once, at submit time. */
const formValues = () => ({
  device_opt_in: $("deviceOptIn").checked,
  quiet_hours_start: $("quietStart").value,
  quiet_hours_end: $("quietEnd").value,
  sweep_times: $("sweepTimes").value,
});

function mountDock() {
  const root = $("receiptDock");
  if (!root) return;
  const resend = (operationKey) => {
    if (operationKey === PREFERENCE_OPERATION_KEY) return savePreference(formValues());
  };
  dock = createCommandDock({
    root,
    onDispatch: resend,
    onReconcile: resend,
    onUndo: null,
  });
  dock.mount();
}

/* ------------------------------------------------------------------------ boot */

function mountOpeningPageSetting() {
  const select = $("openingPage");
  if (!select) return;
  const key = "dealroom-open-on";
  const message = $("openingPageMessage");
  let saved = select.value;
  try {
    const stored = localStorage.getItem(key);
    if (Array.from(select.options).some(option => option.value === stored)) saved = stored;
  } catch {
    message.textContent = "Couldn’t read the opening page on this device.";
  }
  select.value = saved;
  select.disabled = false;
  select.addEventListener("change", () => {
    try {
      localStorage.setItem(key, select.value);
      saved = select.value;
      message.textContent = "";
    } catch {
      select.value = saved;
      message.textContent = "Couldn’t save on this device.";
    }
  });
}

/** The jump link for the section now under the band carries the selected state, as a tab does. */
function mountSectionTabs() {
  const nav = document.querySelector(".settings-nav");
  if (!nav) return;
  const links = [...nav.querySelectorAll('a.v2-tab[href^="#"]')];
  const shownLinks = () => links.filter((link) => link.getClientRects().length > 0);
  const section = (link) => document.getElementById(link.hash.slice(1));
  const mark = (current) => {
    for (const link of links) {
      if (link === current) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  const sync = () => {
    const shown = shownLinks().filter(section);
    const scroller = [$("appMainSlot"), document.scrollingElement].find((node) => node && node.scrollHeight > node.clientHeight + 1);
    const bandBottom = nav.getBoundingClientRect().bottom;
    if (scroller && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
      // Several jump links can land at the same scroll limit.
      const target = shown.find((link) => link.hash === location.hash && section(link).getBoundingClientRect().top >= bandBottom);
      mark(target ?? shown.at(-1));
      return;
    }
    const line = bandBottom + 48;
    const reached = shown.filter((link) => section(link).getBoundingClientRect().top <= line);
    mark(reached.at(-1) ?? shown[0]);
  };
  document.addEventListener("scroll", sync, { capture: true, passive: true });
  nav.addEventListener("click", (event) => {
    const link = event.target.closest?.("a.v2-tab");
    if (link) mark(link);
  });
  sync();
}

async function boot() {
  mountPrefs();
  mountOpeningPageSetting();
  mountSectionTabs();

  mountDock();
  const location = globalThis.location || { hostname: "", search: "" };
  const params = new URLSearchParams(location.search || "");
  $("retryPreference")?.addEventListener("click", () => takePreference());
  $("prefForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    savePreference(formValues());
  });
  $("prefForm")?.addEventListener("input", (event) => {
    event.target.removeAttribute("aria-invalid");
    if (event.target.id === "quietStart" || event.target.id === "quietEnd") {
      for (const id of ["quietStart", "quietEnd"]) {
        const input = $(id);
        input?.removeAttribute("aria-invalid");
        input?.setAttribute("aria-describedby", "quietHoursHint");
      }
    }
    if (!dirty) draftBaseVersion = view.preference.state === "read"
      ? preferenceModel()?.version ?? null
      : null;
    dirty = true;
  });
  $("prefClear")?.addEventListener("click", () => {
    savePreference({ clear_quiet_hours: true });
  });
  const boot_ = resolveDealroomBoot(location);
  const session = privateSession();
  const dateReminders = $("dateReminderSettings");
  const docLink = $("docLinkSettings");
  if (dateReminders && session && document.documentElement.dataset.partnerSignIn === "engine") {
    void session.verify().then(async (identity) => {
      if (session.revoked || !session.engineSignIn) return;
      const { mountDateReminderSettings } = await import("./ui-date-reminder-settings.generated.js");
      if (session.revoked || !session.engineSignIn) return;
      const partnerName = identity?.actor?.slug === "joe" ? "Joe" : identity?.actor?.slug === "dell" ? "Dell" : undefined;
      const view = mountDateReminderSettings(dateReminders, {
        request: (path, init) => session.fetch(path, init, { recheckForbidden: init?.method === "POST" }),
        ...(partnerName ? { partnerName } : {}),
      });
      window.addEventListener("doctorcre-session-invalidated", view.dispose, { once: true });
    }).catch(() => {
      if (!session.revoked && session.engineSignIn) dateReminders.textContent = "Couldn't load date reminder settings.";
    });
  }
  const sourceHealth = $("sourceHealth");
  if (sourceHealth && session && document.documentElement.dataset.partnerSignIn === "engine") {
    void session.verify().then(async () => {
      if (!session.engineSignIn) return;
      const { mountSourceHealth } = await import("./ui-app-status.generated.js");
      if (!session.engineSignIn) return;
      const dispose = mountSourceHealth(sourceHealth, sessionFetch);
      window.addEventListener("doctorcre-session-invalidated", dispose, { once: true });
    }).catch(() => {
      if (session.engineSignIn) sourceHealth.textContent = "Couldn’t check source activity.";
    });
  }
  const signIns = $("signIns");
  if (signIns && session && document.documentElement.dataset.partnerSignIn === "engine") {
    void import("./ui-sign-ins.generated.js").then(({ mountSignIns }) => {
      if (session.revoked) return;
      const view = mountSignIns(signIns, {
        request: (path, init) => session.fetch(path, init, { recheckForbidden: init?.method === "POST" }),
        signOutCurrent(event) {
          const button = $("accountSignOut");
          const avatar = $("selfAvatar");
          if (!button || button.disabled) return;
          event.stopPropagation();
          if ($("accountMenu")?.hidden) avatar?.click();
          button.focus();
          button.click();
        },
      });
      window.addEventListener("doctorcre-session-invalidated", view.dispose, { once: true });
    }).catch(() => {
      if (!session.revoked) signIns.textContent = "Couldn't load sign-ins.";
    });
  }
  const claudeConnections = $("claudeConnections");
  if (claudeConnections && session && document.documentElement.dataset.partnerSignIn === "engine") {
    void import("./ui-own-claude.generated.js").then(({ mountClaudeConnections }) => {
      if (session.revoked) return;
      const view = mountClaudeConnections(claudeConnections, {
        request: (path, init) => session.fetch(path, init, { recheckForbidden: init?.method === "POST" }),
      });
      window.addEventListener("doctorcre-session-invalidated", view.dispose, { once: true });
    }).catch(() => {
      if (!session.revoked) claudeConnections.textContent = "Couldn't load Claude connections.";
    });
  }
  if (docLink && session) {
    void session.verify().then(async () => {
      if (!session.engineSignIn) return;
      const { mountDocLinkSettings } = await import("./ui-doc-link-settings.generated.js");
      if (session.engineSignIn) mountDocLinkSettings(docLink, sessionFetch);
    }).catch(() => {
      if (session.engineSignIn) docLink.textContent = "Couldn't load Doc link settings.";
    });
  }
  const outage = params.get("outage");
  source = boot_.mode === "live" ? sources.engine : sources.fixture;
  client = boot_.mode === "live"
    ? createLiveClient()
    : await (await import("./fixture-client.js")).createFixtureClient({ ...boot_.options, ...(outage ? { outage } : {}) });
  const commissionSplits = $("commissionSplits");
  if (commissionSplits && (boot_.mode === "fixture" || document.documentElement.dataset.partnerSignIn === "engine")) {
    void import("./ui-commission-split-settings.generated.js").then(async ({ mountCommissionSplitSettings }) => {
      if (session) {
        await session.verify();
        if (!session.engineSignIn) return;
      }
      const dispose = mountCommissionSplitSettings(commissionSplits, client);
      window.addEventListener("doctorcre-session-invalidated", dispose, { once: true });
    }).catch(() => {
      if (!session?.revoked) commissionSplits.textContent = "Couldn’t load commission splits.";
    });
  }
  mountAutoRefresh({ document, window: globalThis.window, refresh: takePreference });
  await takePreference();
}

boot();

export { view };
