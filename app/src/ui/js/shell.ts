// Shared presentation preferences, notification badge and local page tabs.
// The app shell owns header controls. Legacy preference keys migrate on entry.
import { mountAutoRefresh } from "./auto-refresh.ts";
import {
  DARK_PALETTES,
  isRecord,
  LEGACY_PREFERENCE_KEYS,
  LEGACY_THEME_KEY,
  LIGHT_PALETTES,
  PREFERENCES_KEY,
  parsePreferenceRecord,
  resolveThemePreferences,
  type ThemePreferences,
} from "./theme-preferences.ts";
import { DEFAULT_PREFERENCES, type Preferences, preferenceAttributes, resolvePreferences } from "./visual-system.ts";

export { PREFERENCES_KEY };

type PrefKey = "theme" | "density" | "motion";
type VisualPreferences = Preferences & ThemePreferences;

const PREF_WORDS: Record<PrefKey, Record<string, string>> = {
  theme: { light: "Light theme", dark: "Dark theme" },
  density: { compact: "Compact density", comfortable: "Comfortable density" },
  motion: { reduced: "Motion paused", full: "Motion on" },
};

const errorName = (error: unknown): string | undefined =>
  isRecord(error) && typeof error.name === "string" ? error.name : undefined;

const isPrefKey = (value: string | undefined): value is PrefKey =>
  value === "theme" || value === "density" || value === "motion";

export function warnPreferenceStorage(error: unknown): void {
  const name = errorName(error);
  if (name !== "SecurityError" && name !== "QuotaExceededError") {
    console.warn("Browser preferences could not be accessed.");
  }
}

function parse(value: string | null | undefined): Record<string, unknown> {
  try {
    return parsePreferenceRecord(value);
  } catch {
    console.warn("Saved browser preferences could not be read.");
    return {};
  }
}

export type MigratePreferencesOptions = {
  storageKey?: string | undefined;
  legacyKeys?: readonly string[] | undefined;
};

/**
 * What is stored for this person, after the one-time move off any legacy key.
 *
 * A legacy key is read ONLY when the current key holds nothing: a person who has
 * since made a choice under the current key is never taken back to an older one.
 * The legacy entry is removed as it is migrated, so the read happens once and the
 * page writes its preferences to the current key from then on.
 *
 * Storage is a convenience and never a requirement: a browser that refuses it
 * (private mode, blocked site data) falls through to the defaults.
 */
export function migratePreferences(
  storage: Storage | null | undefined,
  { storageKey = PREFERENCES_KEY, legacyKeys = LEGACY_PREFERENCE_KEYS }: MigratePreferencesOptions = {},
): Record<string, unknown> {
  if (!storage) return {};
  let current: Record<string, unknown> = {};
  try {
    current = parse(storage.getItem(storageKey));
  } catch (error) {
    warnPreferenceStorage(error);
    return {};
  }
  if (Object.keys(current).length > 0) {
    for (const key of legacyKeys) {
      try {
        storage.removeItem(key);
      } catch (error) {
        warnPreferenceStorage(error);
      }
    }
    return current;
  }
  for (const key of legacyKeys) {
    let legacy: Record<string, unknown> = {};
    try {
      legacy = parse(storage.getItem(key));
    } catch (error) {
      warnPreferenceStorage(error);
      continue;
    }
    try {
      storage.removeItem(key);
    } catch (error) {
      warnPreferenceStorage(error);
    }
    if (Object.keys(legacy).length === 0) continue;
    try {
      storage.setItem(storageKey, JSON.stringify(legacy));
    } catch (error) {
      warnPreferenceStorage(error);
    }
    return legacy;
  }
  return current;
}

function systemPreferences(): { prefersReducedMotion: boolean } {
  return { prefersReducedMotion: globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true };
}

function applyPreferences(
  preferences: VisualPreferences,
  radios: NodeListOf<HTMLInputElement>,
  store: Storage | null,
): void {
  const palette = preferences.palettes[preferences.theme];
  for (const [name, value] of Object.entries({ ...preferenceAttributes(preferences), "data-palette": palette })) {
    document.documentElement.setAttribute(name, value);
  }
  for (const radio of radios) radio.checked = radio.value === palette;
  document.querySelectorAll<HTMLButtonElement>("button[data-pref][data-on]").forEach((button) => {
    const key = button.dataset.pref;
    if (!isPrefKey(key)) return;
    const on = preferences[key] === button.dataset.on;
    button.setAttribute("aria-pressed", String(on));
    const words = key === "theme" ? "Dark mode" : (PREF_WORDS[key][preferences[key]] ?? "");
    button.setAttribute("aria-label", words);
    button.setAttribute("title", words);
  });
  try {
    store?.setItem(LEGACY_THEME_KEY, preferences.theme === "dark" ? "night" : "light");
  } catch (error) {
    warnPreferenceStorage(error);
  }
  const live = document.getElementById("prefsLive");
  if (live) live.textContent = `${PREF_WORDS.theme[preferences.theme] ?? ""}.`;
}

export type MountPrefsOptions = MigratePreferencesOptions & {
  storage?: Storage | null | undefined;
};

export type MountedPrefs = {
  current(): Preferences;
  hasSeenWalkthrough(actor: string): boolean;
  rememberWalkthrough(actor: string): void;
};

const mountedPrefs = new WeakMap<Document, MountedPrefs>();

export function mountPrefs({
  storageKey = PREFERENCES_KEY,
  legacyKeys = LEGACY_PREFERENCE_KEYS,
  storage,
}: MountPrefsOptions = {}): MountedPrefs {
  const existing = mountedPrefs.get(document);
  if (existing) return existing;
  let store: Storage | null = storage ?? null;
  if (storage === undefined) {
    try {
      store = globalThis.localStorage || null;
    } catch (error) {
      warnPreferenceStorage(error);
    }
  }
  const system = systemPreferences();
  const saved = migratePreferences(store, { storageKey, legacyKeys });
  let legacyTheme: string | null | undefined;
  try {
    legacyTheme = store?.getItem(LEGACY_THEME_KEY);
  } catch (error) {
    warnPreferenceStorage(error);
  }
  let current: VisualPreferences = {
    ...resolvePreferences(
      {
        ...DEFAULT_PREFERENCES,
        ...saved,
        density: "comfortable",
        motion: system.prefersReducedMotion ? "reduced" : "full",
      },
      system,
    ),
    ...resolveThemePreferences(saved, legacyTheme),
  };
  let walkthroughSeen: Record<string, boolean> = {};
  const readWalkthrough = (): Record<string, boolean> => {
    let stored: unknown;
    try {
      stored = parse(store?.getItem(storageKey)).walkthroughSeen;
    } catch (error) {
      warnPreferenceStorage(error);
    }
    const storedMap = isRecord(stored) ? stored : null;
    walkthroughSeen = Object.fromEntries(
      ["joe", "dell"].map((actor) => [actor, walkthroughSeen[actor] === true || storedMap?.[actor] === true]),
    );
    return walkthroughSeen;
  };
  const persist = () => {
    const seen = readWalkthrough();
    const value = Object.values(seen).some(Boolean) ? { ...current, walkthroughSeen: seen } : current;
    try {
      store?.setItem(storageKey, JSON.stringify(value));
    } catch (error) {
      warnPreferenceStorage(error);
    }
  };
  const radios = document.querySelectorAll<HTMLInputElement>('input[type="radio"][name="theme-palette"]');
  const apply = () => applyPreferences(current, radios, store);
  const update = (next: VisualPreferences) => {
    current = next;
    persist();
    apply();
  };
  apply();
  for (const radio of radios) {
    radio.addEventListener("change", () => {
      const dark = DARK_PALETTES.find((palette) => palette === radio.value);
      const light = LIGHT_PALETTES.find((palette) => palette === radio.value);
      if (dark) update({ ...current, theme: "dark", palettes: { ...current.palettes, dark } });
      else if (light) update({ ...current, theme: "light", palettes: { ...current.palettes, light } });
    });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-pref][data-on]")) {
    button.addEventListener("click", () => {
      const key = button.dataset.pref;
      if (!isPrefKey(key)) return;
      const next = current[key] === button.dataset.on ? button.dataset.off : button.dataset.on;
      if (key === "theme") update({ ...current, theme: current.theme === "dark" ? "light" : "dark" });
      else update({ ...current, [key]: resolvePreferences({ ...current, [key]: next }, system)[key] });
    });
  }
  const mounted: MountedPrefs = {
    current: () => ({ ...current }),
    hasSeenWalkthrough: (actor) => readWalkthrough()[actor] === true,
    rememberWalkthrough(actor) {
      if (actor !== "joe" && actor !== "dell") return;
      walkthroughSeen[actor] = true;
      persist();
    },
  };
  mountedPrefs.set(document, mounted);
  const home = document.getElementById("homeRoot");
  if (home) {
    const visibleCount = home.querySelector<HTMLElement>("[data-home-visible-count]")?.dataset.homeVisibleCount;
    if (visibleCount !== undefined) syncNotificationBadge(Number(visibleCount));
    document.addEventListener("doctorcre:home-count", (event) => {
      const detail = "detail" in event ? event.detail : undefined;
      syncNotificationBadge(detail);
    });
  }
  return mounted;
}

export function renderNotificationBadge(
  count: unknown,
  badge: HTMLElement | null = document.getElementById("navUnreadBadge"),
): void {
  if (!badge) return;
  const visible = typeof count === "number" && Number.isInteger(count) && count > 0;
  badge.hidden = !visible;
  badge.textContent = visible ? String(count) : "";
  if (visible) {
    badge.setAttribute("aria-label", count === 1 ? "1 unread notification" : `${count} unread notifications`);
  } else {
    badge.removeAttribute("aria-label");
  }
}

function syncNotificationBadge(count: unknown): void {
  for (const link of document.querySelectorAll<HTMLElement>('[data-app-nav-item][href="/"]')) {
    let badge = link.querySelector<HTMLElement>("[data-home-count]");
    if (!badge) {
      badge = document.createElement("span");
      badge.dataset.homeCount = "";
      badge.className = "v2-count v2-count--unread";
      if (link.closest("#appShellNavigation")) badge.id = "navUnreadBadge";
      // The space keeps the count a separate word, so the visible "Home 1" matches the link's spoken name.
      link.append(" ", badge);
    }
    renderNotificationBadge(count, badge);
    const visible = typeof count === "number" && Number.isInteger(count) && count > 0;
    link.title = visible ? `Home (${count})` : "Home";
    link.setAttribute("aria-label", visible ? `Home ${count}` : "Home");
  }
}

export type NotificationBadgeClient = {
  rankedHomeCount?: (() => Promise<number | null | undefined>) | undefined;
  updatesCount?: (() => Promise<{ unread_count?: number | null | undefined } | null | undefined>) | undefined;
};

export async function mountNotificationBadge(
  client: NotificationBadgeClient | null | undefined,
  { elementId = "navUnreadBadge" }: { elementId?: string | undefined } = {},
): Promise<void> {
  const badge = document.getElementById(elementId);
  const ranked = typeof client?.rankedHomeCount === "function";
  if (!badge || (!ranked && typeof client?.updatesCount !== "function")) return;
  let readSequence = 0;
  const read = async () => {
    const sequence = ++readSequence;
    renderNotificationBadge(null, badge);
    try {
      const count = ranked ? await client?.rankedHomeCount?.() : (await client?.updatesCount?.())?.unread_count;
      if (sequence !== readSequence) return;
      renderNotificationBadge(count, badge);
    } catch (error) {
      if (errorName(error) !== "AbortError") console.warn("Could not read the unread notification count.");
      return false;
    }
  };
  if (typeof document.addEventListener === "function" && typeof globalThis.window?.addEventListener === "function") {
    mountAutoRefresh({ document, window: globalThis.window, refresh: read });
  }
  await read();
}
