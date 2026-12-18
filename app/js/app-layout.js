import { TOUCH_LAYOUT } from './ui-touch-layout.generated.js';
import { activeDestination } from './navigation.js';

const REFRESH_ICON = '<svg class="app-shell-icon app-refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5"/></svg>';

function createAppLayout(root, title) {
  const layout = root.createElement('div');
  layout.id = 'appLayout';
  layout.className = 'app-layout';
  layout.innerHTML = `<div id="appSheet" class="app-layout-center">
    <div id="appTopbar" class="app-layout-topbar" role="region" aria-label="App controls"><h1 class="app-layout-title"></h1><div id="appActionsSlot"></div></div>
    <div class="app-layout-tabbar" role="region" aria-label="Page controls"><div id="appTabsSlot" class="app-layout-tabs" role="group"></div><div id="appToolsSlot" class="app-layout-tools"></div></div>
    <div id="appMainSlot" class="app-layout-main"></div>
    <footer id="appStatusLine" class="app-freshness v2-status-line"><button id="appSyncRefresh" class="v2-btn v2-btn--ghost" type="button" aria-label="Refresh workspace" hidden>${REFRESH_ICON}</button><div id="appFreshnessSlot"></div><div id="appStatusFacts"></div></footer>
  </div>`;
  layout.querySelector('.app-layout-title').textContent = title;
  layout.querySelector('#appTabsSlot').setAttribute('aria-label', `${title} views`);
  return layout;
}

// Move the original nodes so page listeners, pending edits and reads keep their owners.
export function mountAppLayout(root, host, pathname) {
  if (root.getElementById('appLayout')) return;
  const win = root.defaultView;
  if (!win) return;
  const current = activeDestination(pathname, win.location.search);
  const label = host.querySelector('[aria-current="page"][data-app-nav-item]')?.getAttribute('aria-label');
  const title = (current === '/reports' ? 'Reports' : label) ?? root.title.split('·')[0].trim();
  const layout = createAppLayout(root, title);
  host.after(layout);
  const skip = root.querySelector('.skip');
  if (skip) root.body.prepend(skip);
  const main = layout.querySelector('#appMainSlot');
  root.querySelectorAll('.record-backdrop, aside.record-panel, .room-toast').forEach(node => root.body.append(node));
  const slots = {
    title: layout.querySelector('.app-layout-title'),
    tabs: layout.querySelector('#appTabsSlot'),
    actions: layout.querySelector('#appActionsSlot'),
    sidebar: layout.querySelector('#appToolsSlot'),
    freshness: layout.querySelector('#appFreshnessSlot'),
    status: layout.querySelector('#appStatusFacts'),
  };
  for (const node of [...root.querySelectorAll('[data-layout-slot]')]) {
    const slot = node.dataset.layoutSlot;
    const target = slots[slot];
    if (!target) continue;
    if (slot === 'title') {
      node.classList.add('app-layout-title');
      target.replaceWith(node);
      slots.title = node;
    } else target.append(node);
  }
  const toolsHeading = layout.querySelector('#appToolsSlot h1');
  if (toolsHeading && !root.querySelector('[data-layout-slot="title"]')) {
    toolsHeading.classList.add('app-layout-title');
    slots.title.replaceWith(toolsHeading);
    slots.title = toolsHeading;
  }
  for (const node of [...root.body.children]) {
    if (node === host || node === layout || ['SCRIPT','DIALOG'].includes(node.tagName) || node.matches('.app-first-loading, .app-shell-account-menu, .skip, .toast, .receipt-dock, .record-backdrop, aside.record-panel, .room-toast')) continue;
    const focusedSearch = pathname === '/search' && node.contains(root.getElementById('searchQuery')) && node.contains(root.activeElement);
    if (focusedSearch && main.moveBefore) main.moveBefore(node, null);
    else if (focusedSearch) {
      let composing = root.getElementById('searchQuery').dataset.composing === 'true';
      const moveWhenReady = event => {
        if (composing || node.contains(event?.relatedTarget) || node.contains(root.activeElement)) return;
        node.removeEventListener('focusout', moveWhenReady);
        node.removeEventListener('compositionstart', startComposition);
        node.removeEventListener('compositionend', endComposition);
        main.append(node);
      };
      const startComposition = () => { composing = true; };
      const endComposition = () => { composing = false; moveWhenReady(); };
      node.addEventListener('compositionstart', startComposition);
      node.addEventListener('compositionend', endComposition);
      node.addEventListener('focusout', moveWhenReady);
    }
    else main.append(node);
  }
  root.body.classList.add('has-app-layout');
  const phone = win.matchMedia(TOUCH_LAYOUT);
  const phoneTabs = [...slots.title.querySelectorAll('[data-phone-slot="tabs"]')];
  const placeTabs = () => {
    const target = phone.matches && !slots.title.querySelector('h1.repeats-page') ? slots.tabs : slots.title;
    for (const node of phoneTabs) if (node.parentNode !== target) target.prepend(node);
  };
  placeTabs();
  phone.addEventListener('change', placeTabs);
  if (phoneTabs.length) new win.MutationObserver(placeTabs).observe(slots.title, { attributeFilter: ['class'], subtree: true });
  // Page tab controllers retain selection and lazy reads. Give groups without
  // their own roving focus the same left/right keyboard affordance.
  const tabs = layout.querySelector('#appTabsSlot');
  const showSelectedTab = () => {
    const selected = tabs.querySelector('[aria-current="page"],[aria-selected="true"],[aria-pressed="true"]');
    if (!selected) return;
    const edge = selected.getBoundingClientRect(), viewport = tabs.getBoundingClientRect();
    if (edge.right > viewport.right) tabs.scrollLeft += edge.right - viewport.right;
    else if (edge.left < viewport.left) tabs.scrollLeft -= viewport.left - edge.left;
  };
  // eslint-disable-next-line no-restricted-syntax -- A single initial frame scrolls the selected tab into view; it performs no reads.
  win.requestAnimationFrame(showSelectedTab);
  phone.addEventListener('change', showSelectedTab);
  tabs.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.target.closest('[role="tablist"]') || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    const items = [...tabs.querySelectorAll('a,button')].filter(n => !n.disabled && n.getClientRects().length);
    const i = items.indexOf(root.activeElement); if (i < 0) return;
    event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  });
  const sourceRefresh = [...root.querySelectorAll('[data-layout-refresh]')];
  const refresh = layout.querySelector('#appStatusLine > #appSyncRefresh');
  if (sourceRefresh.length === 1) {
    const [original] = sourceRefresh;
    refresh.replaceWith(original);
    original.classList.add('app-status-refresh');
  } else if (sourceRefresh.length > 1) {
    refresh.hidden = false;
    refresh.onclick = () => sourceRefresh.forEach(control => control.click());
  }
  const pageMoves = main.querySelector('[data-layout-slot="moves"]');
  if (pageMoves) root.addEventListener('doctorcre:open-today', () => pageMoves.scrollIntoView({ block: 'start' }));
}
