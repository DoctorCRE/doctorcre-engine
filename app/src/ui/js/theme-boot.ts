// Runs in <head> before first paint: put the saved palette and Color Assist on <html>
// so css/tokens.css paints the right ground at once. js/shell.js keeps them current.
import {
  LEGACY_PREFERENCE_KEYS,
  LEGACY_THEME_KEY,
  PREFERENCES_KEY,
  parsePreferenceRecord,
  resolveThemePreferences,
} from "./theme-preferences.ts";

const errorName = (error: unknown) =>
  typeof error === "object" && error !== null && "name" in error ? error.name : undefined;

function showPageLoadFailure() {
  const loading = document.querySelector(".app-first-loading");
  if (!loading) return;
  const reload = document.createElement("button");
  reload.type = "button";
  reload.className = "btn";
  reload.textContent = "Reload";
  reload.addEventListener("click", () => location.reload());
  loading.replaceChildren("This page couldn’t load. ", reload);
  document.documentElement.setAttribute("data-first-paint", "");
}
function showFailedEntry(event: Event) {
  if (event.target instanceof HTMLScriptElement && event.target.matches("script[data-page-entry]"))
    showPageLoadFailure();
}
function markComposing(composing: boolean) {
  return (event: Event) => {
    if (!(event.target instanceof HTMLElement) || event.target.id !== "searchQuery") return;
    if (composing) event.target.dataset.composing = "true";
    else delete event.target.dataset.composing;
  };
}
document.addEventListener("doctorcre:page-startup-failed", showPageLoadFailure);
document.addEventListener("error", showFailedEntry, true);
document.addEventListener(
  "load",
  (event) => {
    // A module can fire load after a syntax or linking error without running its code.
    showFailedEntry(event);
  },
  true,
);
if (location.pathname === "/search") {
  document.addEventListener("compositionstart", markComposing(true), true);
  document.addEventListener("compositionend", markComposing(false), true);
}
const root = document.documentElement;
function readPreferences(key: string) {
  try {
    return parsePreferenceRecord(localStorage.getItem(key));
  } catch (error) {
    if (errorName(error) === "SyntaxError") return {};
    throw error;
  }
}

let preferences = resolveThemePreferences({});
try {
  let saved = readPreferences(PREFERENCES_KEY);
  for (const key of LEGACY_PREFERENCE_KEYS) {
    if (Object.keys(saved).length > 0) break;
    saved = readPreferences(key);
  }
  preferences = resolveThemePreferences(saved, localStorage.getItem(LEGACY_THEME_KEY));
  if (localStorage.getItem("dealroom-color-assist") === "on") root.dataset.colorAssist = "on";
  const sidebar = localStorage.getItem("doctorcre:sidebar-mode");
  if (sidebar === "rail" || sidebar === "expanded") root.dataset.sidebarMode = sidebar;
} catch (error) {
  const name = errorName(error);
  if (!["SecurityError", "QuotaExceededError"].includes(String(name)))
    console.warn("Could not read first paint preferences", { name });
}
root.dataset.theme = preferences.theme;
root.dataset.palette = preferences.palettes[preferences.theme];
