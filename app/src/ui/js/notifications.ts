import type { SplitClient } from "../commission-split-model.ts";
import { mountAutoRefresh } from "./auto-refresh.ts";
import { resolveDealroomBoot } from "./boot-mode.ts";
import { createCommandDock } from "./command-dock.ts";
import { type CommandState, performCommand } from "./command-feedback.ts";
import { createLiveClient, type LiveClient } from "./live-client.ts";
import {
  classifyPreferenceFailure,
  classifyPreferenceReadFailure,
  enginePreferenceArgs,
  PREFERENCE_OPERATION_KEY,
  type PreferenceFormInput,
  type PreferenceView,
  preferenceSaveView,
  preferenceState,
  preferenceSummary,
  preferenceTimeLabel,
  preferenceView,
  setPreferenceArgs,
  updateFailure,
} from "./notifications-model.ts";
import { type PrivateSessionHandle, privateSession, sessionFetch } from "./private-session.ts";
import { mountPrefs } from "./shell.ts";
import { uuidv4 } from "./uuid.ts";

type PreferenceRead =
  | { state: "pending"; payload?: undefined }
  | { state: "read"; payload: unknown; observed_at: string }
  | { state: "unknown" | "refused" | "unavailable"; payload?: undefined };

type PreferenceClient = {
  preferences?: LiveClient["preferences"];
  savePreferences?: LiveClient["savePreferences"];
  notificationPreferences?: () => Promise<unknown>;
  setNotificationPreference?: (request: Record<string, unknown>) => Promise<unknown>;
};

type SettingsWindow = Pick<
  Window & typeof globalThis,
  "document" | "Element" | "HTMLElement" | "HTMLInputElement" | "HTMLButtonElement"
>;

type PreferenceBuilt =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; message: string; field?: string; fields?: readonly string[] };

type PreferenceSource = {
  preference: () => Promise<unknown>;
  preferenceArgs: (form: PreferenceFormInput, current: PreferenceView | null | undefined) => PreferenceBuilt;
  savePreference: (request: Record<string, unknown>) => Promise<unknown>;
};

/** Settings: notification preferences, the opening page and the account sections. */
function requireElement(document: Document, id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing settings element #${id}`);
  return node;
}

const isPreferenceView = (value: unknown): value is PreferenceView =>
  typeof value === "object" &&
  value !== null &&
  "version" in value &&
  typeof value.version === "number" &&
  "deviceOptIn" in value &&
  typeof value.deviceOptIn === "boolean";

const preferenceInputs: Readonly<Record<string, string>> = {
  quiet_from: "quietStart",
  quiet_until: "quietEnd",
  push_to_device: "deviceOptIn",
  sweep_times: "sweepTimes",
};

/** The saved values, each part of the summary starting with a capital as its own fact. */
const savedSummary = (model: PreferenceView): string =>
  `Saved: ${preferenceSummary(model)
    .split(" · ")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" · ")}`;

export function createNotificationsController({
  document,
  Element,
  HTMLElement,
  HTMLInputElement,
  HTMLButtonElement,
}: SettingsWindow) {
  function requireInput(id: string): HTMLInputElement {
    const node = document.getElementById(id);
    if (!(node instanceof HTMLInputElement)) throw new Error(`Missing settings input #${id}`);
    return node;
  }

  const view: { preference: PreferenceRead } = {
    preference: { state: "pending" },
  };

  let client: PreferenceClient | null = null;
  const sources: { engine: PreferenceSource; fixture: PreferenceSource } = {
    engine: {
      preference: () => {
        if (!client?.preferences) throw new Error("Preferences unavailable");
        return client.preferences();
      },
      preferenceArgs: (form, current) => {
        const built = enginePreferenceArgs(form, current);
        return built.ok ? { ok: true, args: built.args } : built;
      },
      savePreference: (request) => {
        if (!client?.savePreferences) throw new Error("Preferences unavailable");
        return client.savePreferences(request);
      },
    },
    fixture: {
      preference: () => {
        if (!client?.notificationPreferences) throw new Error("Preferences unavailable");
        return client.notificationPreferences();
      },
      preferenceArgs: (form, current) => {
        const built = setPreferenceArgs(form, current);
        return built.ok ? { ok: true, args: built.args } : built;
      },
      savePreference: (request) => {
        if (!client?.setNotificationPreference) throw new Error("Preferences unavailable");
        return client.setNotificationPreference(request);
      },
    },
  };
  let source: PreferenceSource = sources.fixture;
  let commandState: CommandState = {};
  let dock: ReturnType<typeof createCommandDock> | undefined;
  /** True while a save is in flight, and true while the fields hold an edit. */
  let saving = false;
  let dirty = false;
  /** A conflict clears the draft version until the current preferences are read. */
  let draftBaseVersion: number | null = null;
  let preferenceSequence = 0;
  function showPreferenceMessage(text: string): void {
    const message = requireElement(document, "prefMessage");
    if (message.textContent !== text) message.textContent = text;
  }

  const preferenceModel = (): PreferenceView | null => {
    if (source === sources.engine) {
      return isPreferenceView(view.preference.payload) ? view.preference.payload : null;
    }
    return preferenceView(view.preference.payload);
  };

  /**
   * The preference panel. The fields are painted from the ANSWER and never from
   * what was typed: a save that landed shows what the record layer now holds, and
   * a save that was refused shows what it still holds. While a save is in flight
   * the form is disabled, because a second save would carry the same stale
   * version and earn a conflict this page could have prevented.
   */
  function renderPreference(): void {
    const read = view.preference;
    const model = preferenceModel();
    const state = preferenceState(read, model);
    const block = requireElement(document, "prefState");
    block.setAttribute("data-state", state.state);
    requireElement(document, "prefStateTitle").textContent = state.sentence || "";
    block.hidden = state.state === "ready";
    requireElement(document, "retryPreference").hidden = state.state === "ready" || state.state === "loading";
    const summary = requireElement(document, "prefSummary");
    summary.textContent = model ? savedSummary(model) : "";
    summary.hidden = !model;
    requireElement(document, "prefClear").hidden = !model?.quietHoursSet;
    const form = requireElement(document, "prefForm");
    form.hidden = !model && !dirty;
    form.setAttribute("data-disabled", String(saving));
    const retained = commandState[PREFERENCE_OPERATION_KEY];
    requireElement(document, "sweepSchedule").hidden = !model?.sweepTimes;
    for (const id of ["deviceOptIn", "quietStart", "quietEnd", "sweepTimes", "prefSave", "prefClear"]) {
      const field = document.getElementById(id);
      if (field instanceof HTMLInputElement || field instanceof HTMLButtonElement) {
        field.disabled = saving || !model || (Boolean(retained) && id !== "prefSave");
      }
    }
    requireElement(document, "prefSave").textContent = retained ? "Check outcome" : "Save preferences";
    if (!model || dirty) return;
    requireInput("deviceOptIn").checked = model.deviceOptIn;
    requireInput("quietStart").value = preferenceTimeLabel(model.start);
    requireInput("quietEnd").value = preferenceTimeLabel(model.end);
    requireInput("sweepTimes").value = model.sweepTimes?.join(", ") ?? "";
  }

  /**
   * The preference read. It passes NOTHING: the verb declares zero properties,
   * and the client method takes no arguments, so there is no place an actor, a
   * tenant or a filter could be introduced here.
   */
  async function takePreference(): Promise<void> {
    const sequence = ++preferenceSequence;
    if (view.preference.state !== "read" || (dirty && draftBaseVersion === null)) {
      view.preference = { state: "pending" };
      renderPreference();
    }
    try {
      const payload = await source.preference();
      if (preferenceSequence !== sequence) return;
      view.preference = { state: "read", payload, observed_at: new Date().toISOString() };
      const current = preferenceModel();
      if (!current) throw new Error("Preferences unavailable");
      if (dirty) {
        const version = current.version;
        if (draftBaseVersion === null) draftBaseVersion = version;
        else if (version !== draftBaseVersion) {
          showPreferenceMessage(
            "Preferences changed while you were editing. Save will check your earlier version before changing anything.",
          );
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
  async function savePreference(form: PreferenceFormInput) {
    const origin = document.activeElement;
    const heldFocus =
      origin instanceof HTMLElement && requireElement(document, "prefForm").contains(origin) ? origin : null;
    try {
      return await sendPreference(form);
    } finally {
      // The save disables the form and Clear hides when it lands, and either drops focus to the page.
      if (heldFocus && document.activeElement === document.body) {
        const candidates = [heldFocus, requireInput("quietStart"), requireElement(document, "prefSave")];
        candidates
          .find((node) => {
            const disabled = (node instanceof HTMLInputElement || node instanceof HTMLButtonElement) && node.disabled;
            return node.isConnected && !node.hidden && !disabled;
          })
          ?.focus();
      }
    }
  }

  function resetPreferenceAria(): void {
    for (const id of Object.values(preferenceInputs)) {
      const input = requireElement(document, id);
      input.removeAttribute("aria-invalid");
      if (id === "quietStart" || id === "quietEnd") input.setAttribute("aria-describedby", "quietHoursHint");
    }
  }

  function markInvalidFields(fields: readonly string[]): void {
    for (const field of fields) {
      const id = preferenceInputs[field];
      if (!id) continue;
      const input = requireElement(document, id);
      input.setAttribute("aria-invalid", "true");
      if (id === "quietStart" || id === "quietEnd")
        input.setAttribute("aria-describedby", "quietHoursHint prefMessage");
    }
  }

  async function verifyFixtureVersion(baseVersion: unknown): Promise<boolean> {
    try {
      const payload = await source.preference();
      const current = preferenceView(payload);
      if (!current) throw new Error("Preferences unavailable");
      view.preference = { state: "read", payload, observed_at: new Date().toISOString() };
      if (current.version !== baseVersion) {
        // Current saved values appear in the summary beside the held draft.
        // The next deliberate save reviews this version and reads again.
        dirty = true;
        draftBaseVersion = current.version;
        saving = false;
        renderPreference();
        showPreferenceMessage(
          "Preferences changed. Review the current saved preferences above and your kept draft before saving again.",
        );
        return false;
      }
      return true;
    } catch {
      saving = false;
      renderPreference();
      showPreferenceMessage("Preferences not sent. Their current version could not be verified.");
      return false;
    }
  }

  async function handlePreferenceRefusal(
    result: Awaited<ReturnType<typeof performCommand>>,
    failure: ReturnType<typeof updateFailure> | undefined,
  ): Promise<string> {
    // The kernel classifies `version_conflict` as a CONFLICT and every other
    // reason id as a REFUSAL, and both are settled answers that saved nothing,
    // so both are rendered by the record layer's own name for them.
    const refusal = classifyPreferenceFailure(result);
    let sentence = refusal.message;
    if (failure?.kind === "invalid_fields") {
      for (const field of failure.fields) {
        const inputId = Object.hasOwn(preferenceInputs, field) ? preferenceInputs[field] : undefined;
        if (inputId) requireElement(document, inputId).setAttribute("aria-invalid", "true");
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
    return sentence;
  }

  async function applySavedPreference(response: unknown): Promise<void> {
    const saved =
      typeof response === "object" && response !== null && "preference" in response ? response.preference : null;
    if (source === sources.engine && isPreferenceView(saved)) {
      if (saved.version >= (preferenceModel()?.version ?? 0)) {
        ++preferenceSequence;
        view.preference = { state: "read", payload: saved, observed_at: new Date().toISOString() };
      }
      return;
    }
    await takePreference();
  }

  async function sendPreference(form: PreferenceFormInput) {
    if (saving) return;
    const model = preferenceModel();
    const retained = commandState[PREFERENCE_OPERATION_KEY];
    const built: PreferenceBuilt = retained
      ? { ok: true, args: retained.request }
      : source.preferenceArgs(form, preferenceSaveView(model, draftBaseVersion));
    resetPreferenceAria();
    if (!built.ok) {
      markInvalidFields(built.fields ?? (built.field ? [built.field] : []));
      showPreferenceMessage(built.message);
      return built;
    }
    saving = true;
    showPreferenceMessage("");
    renderPreference();
    if (source === sources.fixture && !retained && !(await verifyFixtureVersion(built.args.base_version))) return;
    const summary = form.clear_quiet_hours === true ? "Clear quiet hours" : "Save notification preferences";
    dock?.record(PREFERENCE_OPERATION_KEY, { summary, status: "sending", undo: false });
    let failure: ReturnType<typeof updateFailure> | undefined;
    const result = await performCommand({
      operationKey: PREFERENCE_OPERATION_KEY,
      args: built.args,
      getState: () => commandState,
      setState: (next) => {
        commandState = next;
      },
      newKey: uuidv4,
      call: async (request) => {
        try {
          return await source.savePreference(request);
        } catch (error) {
          failure = updateFailure(error);
          throw error;
        }
      },
    });
    saving = false;
    let sentence: string | null = result.message || null;
    if (result.status === "refused" || result.status === "conflict") {
      sentence = await handlePreferenceRefusal(result, failure);
    }
    dock?.record(PREFERENCE_OPERATION_KEY, {
      summary,
      status: result.status,
      reason: sentence,
      // eslint-disable-next-line no-restricted-syntax -- Only an explicit save or retry dispatches preferences; the receipt flag schedules no attempts.
      retry: result.retry,
      undo: false,
      request: result.request,
    });
    if (result.status === "ok") {
      dirty = false;
      draftBaseVersion = null;
      sentence = sentence || "Saved";
    }
    showPreferenceMessage(sentence || "");
    if (result.status === "ok") await applySavedPreference(result.response);
    renderPreference();
    return result;
  }

  /** What the four controls currently say, read once, at submit time. */
  const formValues = (): PreferenceFormInput => ({
    device_opt_in: requireInput("deviceOptIn").checked,
    quiet_hours_start: requireInput("quietStart").value,
    quiet_hours_end: requireInput("quietEnd").value,
    sweep_times: requireInput("sweepTimes").value,
  });

  function mountDock(): void {
    const root = document.getElementById("receiptDock");
    if (!root) return;
    const resend = (operationKey: string) => {
      if (operationKey === PREFERENCE_OPERATION_KEY) void savePreference(formValues());
    };
    dock = createCommandDock({
      root,
      onDispatch: resend,
      onReconcile: resend,
      onUndo: null,
    });
    dock.mount();
  }

  function mountEditor(): void {
    document.getElementById("retryPreference")?.addEventListener("click", () => {
      void takePreference();
    });
    document.getElementById("prefForm")?.addEventListener("submit", (event) => {
      event.preventDefault();
      void savePreference(formValues());
    });
    document.getElementById("prefForm")?.addEventListener("input", (event) => {
      const target = event.target;
      if (target instanceof Element) {
        target.removeAttribute("aria-invalid");
        if (target.id === "quietStart" || target.id === "quietEnd") {
          for (const id of ["quietStart", "quietEnd"]) {
            const input = document.getElementById(id);
            input?.removeAttribute("aria-invalid");
            input?.setAttribute("aria-describedby", "quietHoursHint");
          }
        }
      }
      if (!dirty) {
        draftBaseVersion = view.preference.state === "read" ? (preferenceModel()?.version ?? null) : null;
      }
      dirty = true;
    });
    document.getElementById("prefClear")?.addEventListener("click", () => {
      void savePreference({ clear_quiet_hours: true });
    });
  }

  function setClient(mode: keyof typeof sources, next: PreferenceClient): void {
    source = sources[mode];
    client = next;
  }

  return {
    get view(): Readonly<typeof view> {
      return view;
    },
    mountDock,
    mountEditor,
    savePreference,
    setClient,
    takePreference,
  };
}

function mountOpeningPageSetting(): void {
  const select = document.getElementById("openingPage");
  if (!(select instanceof HTMLSelectElement)) return;
  const key = "dealroom-open-on";
  const message = requireElement(document, "openingPageMessage");
  let saved = select.value;
  try {
    const stored = localStorage.getItem(key);
    if (stored && Array.from(select.options).some((option) => option.value === stored)) saved = stored;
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
function mountSectionTabs(): void {
  const nav = document.querySelector(".settings-nav");
  if (!nav) return;
  const links = [...nav.querySelectorAll<HTMLAnchorElement>('a.v2-tab[href^="#"]')];
  const shownLinks = () => links.filter((link) => link.getClientRects().length > 0);
  const section = (link: HTMLAnchorElement) => document.getElementById(link.hash.slice(1));
  const mark = (current: HTMLAnchorElement | undefined) => {
    for (const link of links) {
      if (link === current) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  const sync = () => {
    const shown = shownLinks().filter((link) => section(link) !== null);
    const scroller = [document.getElementById("appMainSlot"), document.scrollingElement].find(
      (node): node is Element => node !== null && node.scrollHeight > node.clientHeight + 1,
    );
    const bandBottom = nav.getBoundingClientRect().bottom;
    if (scroller && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
      // Several jump links can land at the same scroll limit.
      const target = shown.find((link) => {
        const targetSection = section(link);
        return (
          link.hash === location.hash &&
          targetSection !== null &&
          targetSection.getBoundingClientRect().top >= bandBottom
        );
      });
      mark(target ?? shown.at(-1));
      return;
    }
    const line = bandBottom + 48;
    const reached = shown.filter((link) => {
      const targetSection = section(link);
      return targetSection !== null && targetSection.getBoundingClientRect().top <= line;
    });
    mark(reached.at(-1) ?? shown[0]);
  };
  document.addEventListener("scroll", sync, { capture: true, passive: true });
  nav.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest<HTMLAnchorElement>("a.v2-tab");
    if (link) mark(link);
  });
  sync();
}

function mountEngineSettingsPanels(session: PrivateSessionHandle | null): void {
  if (!session) return;
  const isEngineSignIn = document.documentElement.dataset.partnerSignIn === "engine";
  const dateReminders = document.getElementById("dateReminderSettings");
  if (dateReminders && isEngineSignIn) {
    void session
      .verify()
      .then(async (identity) => {
        if (session.revoked || !session.engineSignIn) return;
        const { mountDateReminderSettings } = await import("../date-reminder-settings.tsx");
        if (session.revoked || !session.engineSignIn) return;
        const partnerName =
          identity?.actor?.slug === "joe" ? "Joe" : identity?.actor?.slug === "dell" ? "Dell" : undefined;
        const mounted = mountDateReminderSettings(dateReminders, {
          request: (path, init) => session.fetch(path, init, { recheckForbidden: init?.method === "POST" }),
          ...(partnerName ? { partnerName } : {}),
        });
        window.addEventListener("doctorcre-session-invalidated", mounted.dispose, { once: true });
      })
      .catch(() => {
        if (!session.revoked && session.engineSignIn) {
          dateReminders.textContent = "Couldn't load date reminder settings.";
        }
      });
  }
  const sourceHealth = document.getElementById("sourceHealth");
  if (sourceHealth && isEngineSignIn) {
    void session
      .verify()
      .then(async () => {
        if (!session.engineSignIn) return;
        const { mountSourceHealth } = await import("../app-status.ts");
        if (!session.engineSignIn) return;
        // mountSourceHealth expects a fetch-shaped function and only passes string URLs.
        const sourceFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
          sessionFetch(
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
            init,
          )) as typeof fetch;
        const dispose = mountSourceHealth(sourceHealth, sourceFetch);
        window.addEventListener("doctorcre-session-invalidated", dispose, { once: true });
      })
      .catch(() => {
        if (session.engineSignIn) sourceHealth.textContent = "Couldn’t check source activity.";
      });
  }
  const signIns = document.getElementById("signIns");
  if (signIns && isEngineSignIn) {
    void import("../sign-ins.ts")
      .then(({ mountSignIns }) => {
        if (session.revoked) return;
        const mounted = mountSignIns(signIns, {
          request: (path, init) =>
            session.fetch(typeof path === "string" ? path : path instanceof URL ? path.toString() : path.url, init, {
              recheckForbidden: init?.method === "POST",
            }),
          signOutCurrent(event) {
            const button = document.getElementById("accountSignOut");
            const avatar = document.getElementById("selfAvatar");
            if (!(button instanceof HTMLButtonElement) || button.disabled) return;
            event.stopPropagation();
            if (document.getElementById("accountMenu")?.hidden) avatar?.click();
            button.focus();
            button.click();
          },
        });
        window.addEventListener("doctorcre-session-invalidated", mounted.dispose, { once: true });
      })
      .catch(() => {
        if (!session.revoked) signIns.textContent = "Couldn't load sign-ins.";
      });
  }
  const claudeConnections = document.getElementById("claudeConnections");
  if (claudeConnections && isEngineSignIn) {
    void import("../own-claude.ts")
      .then(({ mountClaudeConnections }) => {
        if (session.revoked) return;
        const mounted = mountClaudeConnections(claudeConnections, {
          request: (path, init) =>
            session.fetch(typeof path === "string" ? path : path instanceof URL ? path.toString() : path.url, init, {
              recheckForbidden: init?.method === "POST",
            }),
        });
        window.addEventListener("doctorcre-session-invalidated", mounted.dispose, { once: true });
      })
      .catch(() => {
        if (!session.revoked) claudeConnections.textContent = "Couldn't load Claude connections.";
      });
  }
  const docLink = document.getElementById("docLinkSettings");
  if (docLink) {
    void session
      .verify()
      .then(async () => {
        if (!session.engineSignIn) return;
        const { mountDocLinkSettings } = await import("../doc-link-settings.tsx");
        if (session.engineSignIn) mountDocLinkSettings(docLink, sessionFetch);
      })
      .catch(() => {
        if (session.engineSignIn) docLink.textContent = "Couldn't load Doc link settings.";
      });
  }
}

async function boot(): Promise<void> {
  mountPrefs();
  mountOpeningPageSetting();
  mountSectionTabs();
  const { mountDock, mountEditor, setClient, takePreference } = createNotificationsController(window);
  mountDock();
  const location = globalThis.location || { hostname: "", search: "" };
  const params = new URLSearchParams(location.search || "");
  mountEditor();
  const boot_ = resolveDealroomBoot(location);
  const session = privateSession();
  mountEngineSettingsPanels(session);
  const outage = params.get("outage");
  const client =
    boot_.mode === "live"
      ? createLiveClient()
      : await (await import("./fixture-client.ts")).createFixtureClient({
          ...boot_.options,
          ...(outage ? { outage } : {}),
        });
  setClient(boot_.mode === "live" ? "engine" : "fixture", client);
  const commissionSplits = document.getElementById("commissionSplits");
  if (commissionSplits && (boot_.mode === "fixture" || document.documentElement.dataset.partnerSignIn === "engine")) {
    // Live and fixture clients both return the commission-split wire contract parsed by the panel.
    const splitClient = client as SplitClient;
    void import("../commission-split-settings.tsx")
      .then(async ({ mountCommissionSplitSettings }) => {
        if (session) {
          await session.verify();
          if (!session.engineSignIn) return;
        }
        const dispose = mountCommissionSplitSettings(commissionSplits, splitClient);
        window.addEventListener("doctorcre-session-invalidated", dispose, { once: true });
      })
      .catch(() => {
        if (!session?.revoked) commissionSplits.textContent = "Couldn’t load commission splits.";
      });
  }
  mountAutoRefresh({ document, window: globalThis.window, refresh: takePreference });
  await takePreference();
}

if (typeof window !== "undefined" && typeof document !== "undefined") void boot();
