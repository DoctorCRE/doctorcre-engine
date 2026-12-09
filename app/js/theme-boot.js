// Runs in <head> before first paint: put the saved theme and Color Assist on <html>
// so css/tokens.css paints the right ground at once. js/shell.js keeps them current.
(() => {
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
  function showFailedEntry(event) {
    if (event.target instanceof HTMLScriptElement && event.target.matches("script[data-page-entry]")) showPageLoadFailure();
  }
  document.addEventListener("doctorcre:page-startup-failed", showPageLoadFailure);
  document.addEventListener("error", showFailedEntry, true);
  document.addEventListener("load", event => {
    // A module can fire load after a syntax or linking error without running its code.
    showFailedEntry(event);
  }, true);
  if (location.pathname === "/search") {
    document.addEventListener("compositionstart", event => {
      if (event.target.id === "searchQuery") event.target.dataset.composing = "true";
    }, true);
    document.addEventListener("compositionend", event => {
      if (event.target.id === "searchQuery") delete event.target.dataset.composing;
    }, true);
  }
  const root = document.documentElement;
  let theme = "dark", assist = false;
  try {
    const saved = JSON.parse(localStorage.getItem("doctorcre.visual-preferences") || "{}");
    if (saved.theme === "light" || saved.theme === "dark") theme = saved.theme;
    else if (localStorage.getItem("dealroom-theme") === "light") theme = "light";
    assist = localStorage.getItem("dealroom-color-assist") === "on";
    const sidebar = localStorage.getItem("doctorcre:sidebar-mode");
    if (sidebar === "rail" || sidebar === "expanded") root.dataset.sidebarMode = sidebar;
  } catch (error) {
    if (!["SecurityError", "QuotaExceededError", "SyntaxError"].includes(error?.name))
      console.warn("Could not read first paint preferences", { name: error?.name });
  }
  root.dataset.theme = theme;
  if (assist) root.dataset.colorAssist = "on";
})();
