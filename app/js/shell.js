// Shared presentation preferences, notification badge and local page tabs.
// The app shell owns header controls. Legacy preference keys migrate on entry.
import { DEFAULT_PREFERENCES, preferenceAttributes, resolvePreferences } from "./visual-system.js";
import { mountAutoRefresh } from "./auto-refresh.mjs";

export const PREFERENCES_KEY = "doctorcre.visual-preferences";
const LEGACY_PREFERENCE_KEYS = Object.freeze(["doctorcre.presentation.v1"]);

const PREF_WORDS = {
  theme: { light: "Light theme", dark: "Dark theme" },
  density: { compact: "Compact density", comfortable: "Comfortable density" },
  motion: { reduced: "Motion paused", full: "Motion on" },
};

export function warnPreferenceStorage(error) {
  if (!["SecurityError", "QuotaExceededError"].includes(error?.name)) console.warn("Browser preferences could not be accessed.");
}

function parse(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    console.warn("Saved browser preferences could not be read.");
    return {};
  }
}

/**
 * What is stored for this person, after the one-time move off any legacy key.
 *
 * A legacy key is read ONLY when the current key holds nothing: a person who has
 * since made a choice under the current key is never taken back to an older one.
 * The legacy entry is removed as it is migrated, so the read happens once and the
 * page writes exactly one key from then on.
 *
 * Storage is a convenience and never a requirement: a browser that refuses it
 * (private mode, blocked site data) falls through to the defaults.
 *
 * @param {Storage|null} storage
 * @param {{storageKey?: string, legacyKeys?: string[]}} [options]
 */
export function migratePreferences(storage, { storageKey = PREFERENCES_KEY, legacyKeys = LEGACY_PREFERENCE_KEYS } = {}) {
  if (!storage) return {};
  let current = {};
  try {
    current = parse(storage.getItem(storageKey));
  } catch (error) {
    warnPreferenceStorage(error);
    return {};
  }
  if (Object.keys(current).length > 0) {
    for (const key of legacyKeys) {
      try { storage.removeItem(key); } catch (error) { warnPreferenceStorage(error); }
    }
    return current;
  }
  for (const key of legacyKeys) {
    let legacy = {};
    try { legacy = parse(storage.getItem(key)); }
    catch (error) {
      warnPreferenceStorage(error);
      continue;
    }
    try { storage.removeItem(key); } catch (error) { warnPreferenceStorage(error); }
    if (Object.keys(legacy).length === 0) continue;
    try { storage.setItem(storageKey, JSON.stringify(legacy)); } catch (error) { warnPreferenceStorage(error); }
    return legacy;
  }
  return current;
}

function systemPreferences() {
  return { prefersReducedMotion: globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true };
}

/** Each preference is ONE icon button: filled is on, hollow is off, and the only words are the label. */
function applyPreferences(preferences) {
  for (const [name, value] of Object.entries(preferenceAttributes(preferences))) document.documentElement.setAttribute(name, value);
  document.querySelectorAll("button[data-pref][data-on]").forEach((button) => {
    const key = button.dataset.pref;
    const on = preferences[key] === button.dataset.on;
    button.setAttribute("aria-pressed", String(on));
    const words = key === "theme" ? "Dark mode" : PREF_WORDS[key][preferences[key]];
    button.setAttribute("aria-label", words);
    button.setAttribute("title", words);
  });
  try { globalThis.localStorage?.setItem("dealroom-theme", preferences.theme === "dark" ? "night" : "light"); }
  catch (error) { warnPreferenceStorage(error); }
  const live = document.getElementById("prefsLive");
  if (live) live.textContent = `${PREF_WORDS.theme[preferences.theme]}.`;
}

/**
 * Wire the three presentation icons on the page that is already rendered.
 *
 * @param {{storageKey?: string, legacyKeys?: string[], storage?: Storage|null}} [options]
 * @returns {{current: () => object, hasSeenWalkthrough: (actor: string) => boolean, rememberWalkthrough: (actor: string) => void}}
 */
const mountedPrefs = new WeakMap();

export function mountPrefs({ storageKey = PREFERENCES_KEY, legacyKeys = LEGACY_PREFERENCE_KEYS, storage } = {}) {
  if (mountedPrefs.has(document)) return mountedPrefs.get(document);
  let store = storage ?? null;
  if (storage === undefined) {
    try { store = globalThis.localStorage || null; } catch (error) { warnPreferenceStorage(error); }
  }
  const system = systemPreferences();
  const saved = migratePreferences(store, { storageKey, legacyKeys });
  try { if (!saved.theme && store?.getItem("dealroom-theme") === "light") saved.theme = "light"; }
  catch (error) { warnPreferenceStorage(error); }
  let current = resolvePreferences({ ...DEFAULT_PREFERENCES, ...saved, density: "comfortable", motion: system.prefersReducedMotion ? "reduced" : "full" }, system);
  let walkthroughSeen = {};
  const readWalkthrough = () => {
    let stored;
    try { stored = parse(store?.getItem(storageKey)).walkthroughSeen; }
    catch (error) { warnPreferenceStorage(error); }
    walkthroughSeen = Object.fromEntries(['joe', 'dell'].map(actor => [actor, walkthroughSeen[actor] === true || stored?.[actor] === true]));
    return walkthroughSeen;
  };
  const persist = () => {
    const seen = readWalkthrough();
    const value = Object.values(seen).some(Boolean) ? { ...current, walkthroughSeen: seen } : current;
    try { store?.setItem(storageKey, JSON.stringify(value)); } catch (error) { warnPreferenceStorage(error); }
  };
  applyPreferences(current);
  document.querySelectorAll("button[data-pref][data-on]").forEach((button) => button.addEventListener("click", () => {
    const key = button.dataset.pref;
    const next = current[key] === button.dataset.on ? button.dataset.off : button.dataset.on;
    current = resolvePreferences({ ...current, [key]: next }, system);
    persist();
    applyPreferences(current);
  }));
  const mounted = {
    current: () => ({ ...current }),
    hasSeenWalkthrough: actor => readWalkthrough()[actor] === true,
    rememberWalkthrough(actor) {
      if (!['joe', 'dell'].includes(actor)) return;
      walkthroughSeen[actor] = true;
      persist();
    },
  };
  mountedPrefs.set(document, mounted);
  if (document.getElementById("homeRoot")) {
    document.addEventListener("doctorcre:home-count", event => syncNotificationBadge(event.detail));
  } else if (document.documentElement.hasAttribute?.("data-home-today-from-engine")) {
    void mountNotificationBadge({
      async rankedHomeCount() {
        const { createLiveClient } = await import("./live-client.js");
        return createLiveClient({ docContext: false }).rankedHomeCount();
      },
    });
  }
  return mounted;
}

export function renderNotificationBadge(count, badge = document.getElementById("navUnreadBadge")) {
  if (!badge) return;
  const visible = Number.isInteger(count) && count > 0;
  badge.hidden = !visible;
  badge.textContent = visible ? String(count) : "";
  if (visible) badge.setAttribute("aria-label", count === 1 ? "1 unread notification" : `${count} unread notifications`);
  else badge.removeAttribute("aria-label");
}

function syncNotificationBadge(count) {
  for (const link of document.querySelectorAll('[data-app-nav-item][href="/"]')) {
    let badge = link.querySelector("[data-home-count]");
    if (!badge) {
      badge = document.createElement("span");
      badge.dataset.homeCount = "";
      badge.className = "v2-count v2-count--unread";
      if (link.closest("#appShellNavigation")) badge.id = "navUnreadBadge";
      link.style.position = "relative";
      Object.assign(badge.style, { position: "absolute", insetInlineEnd: "2px", insetBlockStart: "2px" });
      link.append(badge);
    }
    renderNotificationBadge(count, badge);
    link.title = count ? `Home (${count})` : "Home";
  }
}

/** @param {{rankedHomeCount?: () => Promise<number>, updatesCount?: () => Promise<object>}} client
 * @param {{elementId?: string}} [options]
 */
export async function mountNotificationBadge(client, { elementId = "navUnreadBadge" } = {}) {
  const badge = document.getElementById(elementId);
  const ranked = typeof client?.rankedHomeCount === "function";
  if (ranked && document.querySelector?.('[data-app-nav-item][href="/"]')) {
    if (badge?.dataset.homeCount !== undefined) return;
  } else if (!badge || !ranked && typeof client?.updatesCount !== "function") return;
  let readSequence = 0;
  const read = async () => {
    const sequence = ++readSequence;
    const render = count => badge ? renderNotificationBadge(count, badge) : syncNotificationBadge(count);
    render(null);
    try {
      const count = ranked ? await client.rankedHomeCount() : (await client.updatesCount())?.unread_count;
      if (sequence !== readSequence) return;
      render(count);
    } catch (error) {
      if (error?.name !== "AbortError") console.warn("Could not read the unread notification count.");
      return false;
    }
  };
  if (typeof document.addEventListener === "function" && typeof globalThis.window?.addEventListener === "function") {
    mountAutoRefresh({ document, window: globalThis.window, refresh: read });
  }
  await read();
}
