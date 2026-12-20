import { markSaveWhenChanged } from "./settings-save.ts";

// This bundle is the Settings page's own script, so it also marks the Notifications section's Save.
const preferences = typeof document === "undefined" ? null : document.getElementById("prefForm");
const preferenceSave = typeof document === "undefined" ? null : document.getElementById("prefSave");
if (preferences instanceof HTMLFormElement && preferenceSave instanceof HTMLButtonElement) {
  markSaveWhenChanged(
    preferences,
    preferenceSave,
    () => !preferences.querySelector('[aria-invalid="true"]') && preferenceSave.textContent === "Save preferences",
  );
}

// Chromium leaves a half-shown band link where it is when Tab reaches it; bring the whole link in.
const band = typeof document === "undefined" ? null : document.querySelector(".settings-nav");
band?.addEventListener("focusin", (event) => {
  if (event.target instanceof HTMLElement) event.target.scrollIntoView({ block: "nearest", inline: "nearest" });
});
