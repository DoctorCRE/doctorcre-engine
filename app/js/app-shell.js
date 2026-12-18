import { mountDocCompanion } from './ui-doc-companion.generated.js';
import { currentDocFocus, pageDocContext } from './ui-doc-context.generated.js';
import { createQuickAddButton, createQuickAddCapture, mountQuickAdd, openQuickAddDealForm, quickAddDeals, quickAddParty, stepUnavailable, takeQuickAdd } from './ui-quick-add.generated.js';
import { isTextEntry } from './ui-keyboard-input.generated.js';
import { mountKeyboardShortcuts, mountSingleKeySetting } from './ui-keyboard-shortcuts.generated.js';
import { createMcpRequests } from './ui-mcp-requests.generated.js';
import { privateSession } from './ui-private-session.generated.js';
import { mountAppLayout } from "./ui-app-layout.generated.js";
import { mountPrefs, warnPreferenceStorage } from "./ui-shell.generated.js";
import { dealsSaveToEngine, resolveDealroomBoot } from "./ui-boot-mode.generated.js";
import { mountAutoRefresh } from "./ui-auto-refresh.generated.js";
import { mountNavigation } from "./ui-navigation.generated.js";
import { mountLiveChannel } from "./ui-live-channel.generated.js";
import { mountReleaseRefresh } from "./ui-new-version.generated.js";
import { mountScrollMotion } from "./ui-scroll-motion.generated.js";

function mountShellQuickAdd(root, pathname) {
  const plus = createQuickAddButton(root);
  plus.setAttribute('aria-keyshortcuts', 'N');
  const detailControl = root.getElementById(pathname === '/vendors' ? 'recordClose' : 'copyLeadLink');
  if (detailControl) detailControl.before(createQuickAddButton(root));
  let partyClient;
  const activeParty = () => quickAddParty.forms?.activeRecord();
  function openPartyEditor(kind, target, opener) {
    const { id: party_id, actor } = target;
    if (!actor || kind === 'critical-date') return false;
    const path = kind === 'step' ? '/api/engine/next-steps' : '/api/engine/activities';
    const receipt = kind === 'step' ? 'next_step_id' : 'activity_id';
    let draft;
    return picker.editParty(kind, target, opener, async text => {
      const current = activeParty();
      if (current?.id !== party_id || current.actor !== actor || current.kind !== target.kind || privateSession()?.revoked)
        return 'refused';
      if (partyClient?.actor !== actor) {
        const client = import('./ui-live-client.generated.js').then(({ createLiveClient }) => createLiveClient({ selfActor: actor }));
        partyClient = { actor, client };
      }
      const client = await partyClient.client;
      let args;
      if (text !== undefined) {
        draft = text;
        args = kind === 'step' ? { party_id, what: text, owner: actor } : { kind: 'note', about: [{ party_id }], summary: text };
      }
      const result = await client.savePartnerRecord(path, `quick-add:${kind}:${party_id}`, receipt, args);
      if (!result.ok) {
        if (result.pending) return 'pending';
        return result.problem?.error === 'open_step_exists' ? 'open-step' : 'refused';
      }
      if (activeParty()?.id === party_id) quickAddParty.forms.refresh();
      return (result.sent.what ?? result.sent.summary) === draft ? 'saved' : 'previous';
    });
  }
  let captureClient;
  const liveClient = () => (captureClient ??= import('./ui-live-client.generated.js').then(({ createLiveClient }) => createLiveClient()));
  const capture = createQuickAddCapture({
    active() {
      const target = activeParty() ?? quickAddDeals.forms?.activeRecord();
      return target ? { kind: target.kind === 'deal' ? 'deal' : 'party', id: target.id, name: target.label, roles: [], city: null } : null;
    },
    async find(query) {
      return (await liveClient()).find({ query }, { searchRecords: true });
    },
    async post(path, receipt, body) {
      if (privateSession()?.revoked) return { ok: false };
      const result = await (await liveClient()).savePartnerRecordOnce(path, receipt, body);
      return result.ok ? { ok: true, data: result.data } : { ok: false, error: result.problem?.error };
    },
  });
  const picker = mountQuickAdd(plus, {
    capture,
    disabledReason(kind) {
      const party = activeParty();
      if (party && (kind === 'step' || kind === 'note')) {
        return party.disabledReason ?? null;
      }
      if (quickAddDeals.forms) return quickAddDeals.forms.disabledReason(kind);
      const saves = dealsSaveToEngine(root);
      if (kind === 'step' && !saves) return stepUnavailable;
      if (kind === 'prospect' && (!saves || !root.documentElement.hasAttribute('data-deals-from-engine')))
        return 'Prospect creation is unavailable.';
      if (kind === 'critical-date' && !saves) return 'Critical date saves are unavailable.';
      return null;
    },
    activeRecord() {
      return activeParty() ?? quickAddDeals.forms?.activeRecord() ?? null;
    },
    canTarget(kind, target) {
      if (target.kind !== 'deal') return kind !== 'critical-date' && Boolean(target.actor);
      return quickAddDeals.forms?.canAdd(kind, target.id) ?? (kind === 'note' || target.engineSaves === true);
    },
    async targets() {
      if (quickAddDeals.forms) return quickAddDeals.forms.targets();
      const [{ createClient }, { dealName }] = await Promise.all([import('./ui-client.generated.js'), import('./ui-pipeline-model.generated.js')]);
      const { mode, options } = resolveDealroomBoot(root.defaultView.location);
      const client = await createClient(mode, options);
      const board = await client.getBoard({ workspace: 'team' });
      if (!Array.isArray(board?.deals)) throw new Error('Deals are unavailable');
      return board.deals.map(row => ({
        kind: 'deal', id: row.id, label: dealName(row.name),
        engineSaves: board.next_deal_saves === true && Number.isSafeInteger(row.seen),
      }));
    },
    openForm(request, opener) {
      if ('target' in request && request.target.kind !== 'deal') {
        return openPartyEditor(request.kind, request.target, opener);
      }
      return openQuickAddDealForm('target' in request ? { kind: request.kind, deal: request.target.id } : request);
    },
  });
  const win = root.defaultView;
  win.addEventListener('popstate', picker.dismiss);
  win.addEventListener('hashchange', picker.dismiss);
  win.addEventListener('pagehide', picker.dismiss);
  win.addEventListener('doctorcre-session-invalidated', () => {
    takeQuickAdd(null);
    partyClient = undefined;
    captureClient = undefined;
    for (const trigger of root.querySelectorAll('[data-quick-add-trigger]')) trigger.disabled = true;
    picker.dispose();
  }, { once: true });
  return { picker, plus };
}

export function mountAppShell(root = document, pathname = globalThis.location?.pathname || "/") {
  const location = globalThis.location;
  const host = mountNavigation(root, pathname, { location });
  if (!host) return;
  if (privateSession() && pageDocContext && !root.querySelector('.doc-chat-page') && pathname !== '/doc-chats') {
    mountDocCompanion(root, currentDocFocus, listener => pageDocContext.subscribe(snapshot => {
      if (snapshot.state !== "updating") listener();
    }), () => import('./ui-doc-chat.generated.js'));
  }
  const engineSignIn = root.documentElement.dataset.partnerSignIn === 'engine';
  if (engineSignIn) {
    const scope = new URL('/tours/', location.href);
    void root.defaultView.navigator.serviceWorker?.getRegistration(scope.href).then(registration => {
      if (registration?.scope === scope.href) return registration.update();
    }).catch(error => {
      if (error?.name !== 'AbortError') console.warn('Could not update the offline tour service worker.');
    });
  }
  const history = () => import('./ui-switcher-history.generated.js');
  const warnRecents = () => console.warn('Could not record recent workspace destinations.');
  // eslint-disable-next-line no-restricted-syntax -- One frame after initial page readiness records local recents; it performs no network reads or polling.
  const track = () => root.defaultView.requestAnimationFrame(() => {
    void history().then(({ rememberAddress, rememberDestination }) => {
      if (retired) return;
      rememberAddress(location.href);
      pageDocContext?.subscribe(snapshot => {
        if (!retired && snapshot.selected?.kind === 'deal') rememberDestination(`deal:${snapshot.selected.id}`);
      });
    }).catch(warnRecents);
  });
  const homeRoot = pathname === '/' && root.getElementById('homeRoot');
  if (homeRoot && !homeRoot.dataset.homeReady) homeRoot.addEventListener('doctorcre:home-ready', track, { once: true });
  else track();
  root.defaultView.addEventListener('popstate', () => {
    if (!retired) void history().then(({ rememberAddress }) => rememberAddress(location.href)).catch(warnRecents);
  });
  const search = host.querySelector('.app-shell-search');
  const toggle = root.createElement('button');
  toggle.type = 'button';
  toggle.className = 'app-shell-search quick-switcher-toggle v2-btn v2-btn--quiet';
  toggle.setAttribute('aria-haspopup', 'dialog');
  // On a Mac, Ctrl+K is the text fields' delete-to-end-of-line.
  const mac = /Mac|iPhone|iPad/.test(root.defaultView.navigator.platform);
  toggle.setAttribute('aria-keyshortcuts', mac ? 'Meta+K' : 'Control+K');
  toggle.title = mac ? 'Search (⌘K)' : 'Search (Ctrl+K)';
  const srLabel = root.createElement('span');
  srLabel.className = 'sr-only';
  srLabel.textContent = 'Search and quick switcher';
  toggle.append(srLabel, ...Array.from(search.childNodes, (node) => node.cloneNode(true)));
  toggle.querySelector('.app-shell-search-label')?.setAttribute('aria-hidden', 'true');
  if (!mac) toggle.querySelector('kbd').textContent = 'Ctrl+K';
  if (search.hasAttribute("aria-current")) toggle.setAttribute("aria-current", "page");
  search.replaceWith(toggle);
  const { picker, plus } = mountShellQuickAdd(root, pathname);
  let opening = false, retired = false;
  const open = async () => {
    if (opening || retired) return;
    opening = true;
    const opener = root.activeElement instanceof HTMLElement && root.activeElement !== root.body ? root.activeElement : toggle;
    try {
      const [{ openQuickSwitcher, readQuickSwitcherSources, switcherInboxReader }, { navigationItems, switcherUtilityPages }, { createClient }] = await Promise.all([
        import('./ui-quick-switcher.generated.js'), import('./ui-routes.generated.js'), import('./ui-client.generated.js'),
      ]);
      if (retired) return;
      const boot = resolveDealroomBoot(location);
      const pages = [...navigationItems, ...switcherUtilityPages];
      openQuickSwitcher({ opener, pages, newDeal: () => picker.newDeal(opener), read: async (publish) => {
        const client = await createClient(boot.mode, boot.options);
        return readQuickSwitcherSources(() => client.getBoard({ include: 'all' }), () => client.getRelationshipNetwork(), switcherInboxReader(createMcpRequests(), boot.mode === "fixture"), publish);
      } });
    } catch {
      if (!retired) location.assign('/search');
    } finally { opening = false; }
  };
  toggle.addEventListener('click', open);
  root.defaultView.addEventListener('keydown', event => {
    if (isTextEntry(event)) return;
    if ((mac ? event.metaKey : event.ctrlKey) && event.code === 'KeyK' && !event.altKey && !event.shiftKey) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!event.repeat) void open();
    }
  }, true);
  const shortcuts = mountKeyboardShortcuts({ root, openSearch: open, openAdd: event => picker.handleShortcut(event, false) });
  root.defaultView.addEventListener('doctorcre-session-invalidated', () => {
    retired = true;
    toggle.disabled = true;
    shortcuts.dispose();
    void history().then(({ clearRecents }) => clearRecents()).catch(() => console.warn('Could not clear recent workspace destinations.'));
  }, { once: true });
  const home = pathname === '/' && root.getElementById('homeRoot');
  const ready = home && !home.dataset.homeReady
    ? new Promise(resolve => home.addEventListener('doctorcre:home-ready', resolve, { once: true }))
    : Promise.resolve();
  mountAccount(root, host, pathname, ready);
  mountAppLayout(root, host, pathname);
  mountReleaseRefresh(root);
  root.getElementById("accountWorkspaceControls").hidden = false;
  host.querySelector("[data-shell-add-placeholder]").replaceWith(plus);
  if (pathname === '/settings') mountSingleKeySetting(root);
  const statusLine = root.getElementById("appStatusLine");
  if (engineSignIn && statusLine && resolveDealroomBoot(location).mode === "live") mountLiveChannel(root, statusLine);

}

export function partnerIdentity(session) {
  const slug = session?.actor?.slug;
  return slug === "joe" || slug === "dell" ? { slug, name: slug === "joe" ? "Joe" : "Dell", initial: slug === "joe" ? "J" : "D" } : null;
}

function mountAccount(root, host, pathname, ready) {
  const preferences = mountPrefs();
  const avatar = host.querySelector("#selfAvatar");
  const panel = host.querySelector("#accountMenu");
  const askDocLinks = root.querySelectorAll("[data-ask-doc]");
  const assist = panel.querySelector("#colorAssistButton");
  root.body.append(panel);
  let session = null;
  const showPartner = (identity) => {
    if (!identity) return;
    const title = `${identity.name}'s Workspace`;
    avatar.querySelector("#selfAvatarInitial").dataset.initial = identity.initial;
    avatar.querySelector("#selfAvatarName").textContent = identity.name;
    avatar.setAttribute("aria-label", `${identity.name}: account and settings`);
    panel.querySelector("#accountWorkspace").textContent = title;
    const workspace = root.getElementById("viewerWorkspace");
    if (workspace) workspace.textContent = title;
  };
  const close = () => { panel.hidden = true; avatar.setAttribute("aria-expanded", "false"); };
  avatar.onclick = () => { panel.hidden = !panel.hidden; avatar.setAttribute("aria-expanded", String(!panel.hidden)); };
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || panel.hidden) return;
    const options = [...panel.querySelectorAll("button:not(:disabled), a[href]")].filter(node => node.getClientRects().length);
    const focused = root.activeElement;
    if (focused === avatar && !event.shiftKey) { event.preventDefault(); options[0]?.focus(); }
    else if ((focused === options[0] && event.shiftKey) || (focused === options.at(-1) && !event.shiftKey)) {
      event.preventDefault(); close(); avatar.focus();
    }
  });
  const help = panel.querySelector("#accountHelp");
  if (help) help.onclick = async () => {
    close();
    const { openWalkthrough } = await import("./ui-app-walkthrough.generated.js");
    if (!boundary?.revoked) openWalkthrough(root);
  };
  root.addEventListener("click", (event) => { if (!panel.contains(event.target) && !avatar.contains(event.target)) close(); });
  root.addEventListener("keydown", (event) => { if (event.key === "Escape" && !panel.hidden) { close(); avatar.focus(); } });
  const applyAssist = (enabled) => { root.documentElement.dataset.colorAssist = enabled ? "on" : "off"; assist.setAttribute("aria-pressed", String(enabled)); };
  let colorAssist = false;
  try { colorAssist = localStorage.getItem("dealroom-color-assist") === "on"; }
  catch (error) { warnPreferenceStorage(error); }
  applyAssist(colorAssist);
  assist.onclick = () => {
    const enabled = root.documentElement.dataset.colorAssist !== "on";
    applyAssist(enabled);
    try { localStorage.setItem("dealroom-color-assist", enabled ? "on" : "off"); }
    catch (error) { warnPreferenceStorage(error); }
  };
  const boot = resolveDealroomBoot(globalThis.location);
  const boundary = privateSession();
  let lastVerified = null;
  const sessionStatus = root.createElement('p');
  sessionStatus.setAttribute('role','status'); sessionStatus.hidden = true;
  host.after(sessionStatus);
  const readIdentity = async () => {
    try {
      if (boot.mode === "fixture") session = { actor: { slug: boot.options.selfActor || "joe" } };
      else {
        session = await boundary.verify();
        for (const link of askDocLinks) link.hidden = !boundary.engineSignIn;
        lastVerified = new Date().toLocaleTimeString(); sessionStatus.hidden = true;
        panel.querySelector("#accountStatus").textContent = "";
      }
      const identity = partnerIdentity(session);
      showPartner(identity);
      if (boot.mode === "live" && pathname === "/" && identity && help && !preferences.hasSeenWalkthrough(identity.slug)) {
        void Promise.all([ready, import("./ui-app-walkthrough.generated.js")]).then(([, { openWalkthrough }]) => {
          if (boundary.revoked || !panel.hidden || root.querySelector('dialog:modal') || preferences.hasSeenWalkthrough(identity.slug)) return;
          openWalkthrough(root);
          preferences.rememberWalkthrough(identity.slug);
        }).catch(() => console.warn('Could not open the App walkthrough.'));
      }
    } catch {
      if (!boundary?.revoked) {
        sessionStatus.textContent = lastVerified ? `Connection unavailable · Last verified ${lastVerified}` : 'Sign-in unavailable';
        sessionStatus.hidden = false;
      }
    }
  };
  readIdentity();
  mountAutoRefresh({ document: root, window: globalThis.window, refresh: readIdentity, periodic: false });
  panel.querySelector("#accountSignOut").onclick = async (event) => {
    if (boot.mode === "fixture") { panel.querySelector("#accountStatus").textContent = "Demo account"; return; }
    if (!session?.csrf_token) { panel.querySelector("#accountStatus").textContent = "Sign-in unavailable"; return; }
    const button = event.currentTarget;
    button.disabled = true;
    try {
      // The auth service responds with a redirect to /. Fetch must not follow
      // that redirect into a fresh login flow before we check revocation.
      await boundary.verify();
      const response = await fetch("/auth/signout", { method: "POST", credentials: "same-origin",
        redirect: "manual", headers: { "x-carr-csrf": session.csrf_token }, signal: AbortSignal.timeout(10_000) });
      if ([401,403].includes(response.status)) { boundary.revoke(); return; }
      if (response.type !== "opaqueredirect") throw new Error();
      const after = await fetch("/auth/session", { credentials: "same-origin", cache: "no-store",
        redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (after.status !== 401) throw new Error();
      session = null;
      boundary.revoke('signed-out');
    } catch { if (!boundary?.revoked) { panel.querySelector("#accountStatus").textContent = "Sign-out unavailable"; button.disabled = false; } }
  };
  if (!root.getElementById("callModeDialog")) {
    let callMode;
    const loadCallMode = () => {
      if (boundary?.revoked) return Promise.resolve(null);
      return (callMode ??= import("./ui-global-call-mode.generated.js").then(async ({ mountGlobalCallMode }) => {
        if (boundary?.revoked) return null;
        const call = await mountGlobalCallMode(root);
        if (boundary?.revoked) { call.dispose(); return null; }
        root.querySelector("#callModeButton").onclick = () => { close(); call.open(); };
        return call;
      }).catch(() => {
        callMode = null;
        return null;
      }));
    };
    root.querySelector("#callModeRetry").onclick = (event) => {
      const button = event.currentTarget;
      void loadCallMode().then((call) => {
        if (call && !boundary?.revoked) return call.handleClick(button);
      });
    };
    // Home's inbox shares the phone's bandwidth with this download, so passive loading waits for the inbox.
    ready.then(() => { void loadCallMode(); });
  }
}

// Nav pages are no-store, so a hover or focus warms the page's own module instead; that file is new after every release.
const PAGE_MODULES = new Map([
  ['/', '/js/ui-inbox.generated.js'], ['/deals', '/js/pipeline.js'], ['/calendar', '/js/calendar.js'],
  ['/clients', '/js/workspace-business.js'], ['/leads', '/js/ui-lead-management.generated.js'], ['/vendors', '/js/workspace-business.js'],
]);
// Chrome keeps a prefetched file for five minutes, so a module is fetched again only after that.
const PREFETCH_REUSE_MS = 5 * 60_000;
function mountNavPrefetch(win) {
  const hints = new Map();
  const prefetch = event => {
    const link = event.target instanceof win.Element ? event.target.closest('a[data-app-nav-item][href]') : null;
    if (!link || win.navigator.connection?.saveData) return;
    const { origin, pathname } = new URL(link.href, win.location.href);
    const module = PAGE_MODULES.get(pathname);
    if (!module || origin !== win.location.origin || module === PAGE_MODULES.get(win.location.pathname)) return;
    const previous = hints.get(module);
    if (previous && Date.now() - previous.at < PREFETCH_REUSE_MS) return;
    previous?.hint.remove();
    const hint = win.document.createElement('link');
    hint.rel = 'prefetch';
    hint.crossOrigin = 'anonymous';
    hint.href = module;
    win.document.head.append(hint);
    hints.set(module, { hint, at: Date.now() });
  };
  win.document.addEventListener('pointerover', prefetch);
  win.document.addEventListener('focusin', prefetch);
}

let playbookMounted = false;
// Knowledge holds Revisions and the Workflow playbook; the playbook reads only once its tab opens.
function showKnowledgeTab(name) {
  for (const tab of document.querySelectorAll('[aria-label="Knowledge views"] [role=tab]')) {
    const selected = (tab.id === 'knowledgeTabPlaybook') === (name === 'playbook');
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
  }
  const host = document.getElementById('dealPlaybook');
  if (name !== 'playbook' || playbookMounted) return;
  playbookMounted = true;
  void Promise.all([import('./ui-deal-playbook.generated.js'), import('./ui-live-client.generated.js')])
    .then(([{ mountDealPlaybook }, { createLiveClient }]) => {
      if (privateSession()?.revoked) return;
      const deal = new URLSearchParams(location.search).get('deal');
      const dispose = mountDealPlaybook(host, createLiveClient(), deal, dealsSaveToEngine());
      window.addEventListener('doctorcre-session-invalidated', dispose, { once: true });
    }).catch(() => { host.textContent = 'Workflow unavailable. Reload to try again.'; });
}

if (typeof document !== "undefined") {
  mountAppShell();
  mountScrollMotion();
  mountNavPrefetch(window);
  const knowledgeHost = document.getElementById('knowledgeReview');
  if (knowledgeHost) {
    const boot = resolveDealroomBoot(location);
    void Promise.all([import('./ui-knowledge.generated.js'), import('./ui-client.generated.js'), import('./ui-business-date.generated.js')])
      .then(async ([{ mountKnowledge }, { createClient }, { businessDay }]) => {
        const client = await createClient(boot.mode, boot.options);
        if (!privateSession()?.revoked) mountKnowledge(knowledgeHost, client, businessDay());
      }).catch(() => { knowledgeHost.textContent = 'Knowledge is unavailable.'; });
    showKnowledgeTab(new URLSearchParams(location.search).get('tab') === 'playbook' ? 'playbook' : 'revisions');
    const views = document.querySelector('[aria-label="Knowledge views"]');
    const choose = tab => {
      const name = tab.id === 'knowledgeTabPlaybook' ? 'playbook' : 'revisions';
      const url = new URL(location.href);
      if (name === 'playbook') url.searchParams.set('tab', name); else url.searchParams.delete('tab');
      history.replaceState(history.state, '', url);
      showKnowledgeTab(name);
    };
    views?.addEventListener('click', event => {
      const tab = event.target.closest('[role=tab]');
      if (tab) choose(tab);
    });
    // The tablist keeps one tab stop; arrows, Home and End move between its tabs (app-layout.js leaves nested tablists alone).
    views?.addEventListener('keydown', event => {
      const tabs = [...views.querySelectorAll('[role=tab]')];
      const at = tabs.indexOf(event.target.closest('[role=tab]'));
      if (at < 0) return;
      const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const tab = tabs[(next + tabs.length) % tabs.length];
      choose(tab);
      tab.focus();
    });
  }
  const actionHost = document.getElementById('actionLink');
  if (actionHost && location.pathname.startsWith('/a/')) {
    const { mountActionLink } = await import("./ui-action.generated.js");
    if (!privateSession()?.revoked) {
      const view = mountActionLink(actionHost, { ref: location.pathname.slice(3), request: createMcpRequests() });
      window.addEventListener('doctorcre-session-invalidated', () => view.dispose(), { once: true });
    }
  }
}
