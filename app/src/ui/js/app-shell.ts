import { mountDocCompanion } from "../doc-companion.ts";
import { installBrowserFailureListeners } from "../failure-report.ts";
import { isTextEntry } from "../keyboard-input.ts";
import { mountKeyboardShortcuts, mountSingleKeySetting } from "../keyboard-shortcuts.ts";
import { mountLiveChannel } from "../live-channel.ts";
import { mountReleaseRefresh } from "../new-version.ts";
import {
  createQuickAddButton,
  createQuickAddCapture,
  mountQuickAdd,
  openQuickAddDealForm,
  quickAddDeals,
  quickAddParty,
  stepUnavailable,
  takeQuickAdd,
} from "../quick-add.ts";
import { mountScrollMotion } from "../scroll-motion.ts";
import { mountAppLayout } from "./app-layout.ts";
import { mountAutoRefresh } from "./auto-refresh.ts";
import { dealsSaveToEngine, resolveDealroomBoot } from "./boot-mode.ts";
import { browserFailureDelivery } from "./browser-failure-delivery.ts";
import { currentDocFocus, pageDocContext } from "./doc-context.ts";
import type { GlobalCallModeHandle } from "./global-call-mode.ts";
import type { LiveClient } from "./live-client.ts";
import { createMcpRequests } from "./mcp-requests.ts";
import { activeDestination, mountNavigation } from "./navigation.ts";
import { type PartnerSession, type PrivateSessionHandle, privateSession } from "./private-session.ts";
import { mountPrefs, warnPreferenceStorage } from "./shell.ts";

type PartnerIdentity = {
  slug: "joe" | "dell";
  name: "Joe" | "Dell";
  initial: "J" | "D";
};

type QuickAddPartyTarget = NonNullable<ReturnType<NonNullable<typeof quickAddParty.forms>["activeRecord"]>>;
type SessionLike = { actor?: { slug?: unknown } | null; csrf_token?: string | null } | PartnerSession | null;

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;

const hasSaveData = (nav: Navigator): boolean => {
  if (!("connection" in nav)) return false;
  const connection: unknown = Reflect.get(nav, "connection");
  return typeof connection === "object" && connection !== null && Reflect.get(connection, "saveData") === true;
};

function mountShellQuickAdd(root: Document, pathname: string) {
  const plus = createQuickAddButton(root);
  plus.setAttribute("aria-keyshortcuts", "N");
  const detailControl = root.getElementById(pathname === "/vendors" ? "recordClose" : "copyLeadLink");
  if (detailControl) detailControl.before(createQuickAddButton(root));
  let partyClient: { actor: "joe" | "dell"; client: Promise<LiveClient> } | undefined;
  const activeParty = () => quickAddParty.forms?.activeRecord() ?? null;
  function openPartyEditor(kind: "step" | "note" | "critical-date", target: QuickAddPartyTarget, opener: HTMLElement) {
    const { id: party_id, actor } = target;
    if (!actor || kind === "critical-date") return false;
    const path = kind === "step" ? "/api/engine/next-steps" : "/api/engine/activities";
    const receipt = kind === "step" ? "next_step_id" : "activity_id";
    let draft: string | undefined;
    return picker.editParty(kind, target, opener, async (text) => {
      const current = activeParty();
      if (
        current?.id !== party_id ||
        current.actor !== actor ||
        current.kind !== target.kind ||
        privateSession()?.revoked
      ) {
        return "refused";
      }
      if (partyClient?.actor !== actor) {
        const client = import("./live-client.ts").then(({ createLiveClient }) =>
          createLiveClient({ selfActor: actor }),
        );
        partyClient = { actor, client };
      }
      const client = await partyClient.client;
      let args: Record<string, unknown> | undefined;
      if (text !== undefined) {
        draft = text;
        args =
          kind === "step"
            ? { party_id, what: text, owner: actor }
            : { kind: "note", about: [{ party_id }], summary: text };
      }
      const result = await client.savePartnerRecord(path, `quick-add:${kind}:${party_id}`, receipt, args);
      if (!result.ok) {
        if ("pending" in result && result.pending) return "pending";
        const problemError = "problem" in result ? result.problem?.error : undefined;
        return problemError === "open_step_exists" ? "open-step" : "refused";
      }
      if (activeParty()?.id === party_id) quickAddParty.forms?.refresh();
      const sent = result.sent;
      const sentText = typeof sent.what === "string" ? sent.what : typeof sent.summary === "string" ? sent.summary : "";
      return sentText === draft ? "saved" : "previous";
    });
  }
  let captureClient: Promise<LiveClient> | undefined;
  const liveClient = () => {
    captureClient ??= import("./live-client.ts").then(({ createLiveClient }) => createLiveClient());
    return captureClient;
  };
  const capture = createQuickAddCapture({
    active() {
      const target = activeParty() ?? quickAddDeals.forms?.activeRecord();
      return target
        ? { kind: target.kind === "deal" ? "deal" : "party", id: target.id, name: target.label, roles: [], city: null }
        : null;
    },
    async find(query) {
      return (await liveClient()).find({ query }, { searchRecords: true });
    },
    async post(path, receipt, body) {
      if (privateSession()?.revoked) return { ok: false };
      const result = await (await liveClient()).savePartnerRecordOnce(path, receipt, { ...body });
      if (result.ok) return { ok: true, data: result.data };
      const error = result.problem?.error;
      return typeof error === "string" ? { ok: false, error } : { ok: false };
    },
  });
  const picker = mountQuickAdd(plus, {
    capture,
    disabledReason(kind) {
      const party = activeParty();
      if (party && (kind === "step" || kind === "note")) {
        return party.disabledReason ?? null;
      }
      if (quickAddDeals.forms) return quickAddDeals.forms.disabledReason(kind);
      const saves = dealsSaveToEngine(root);
      if (kind === "step" && !saves) return stepUnavailable;
      if (kind === "prospect" && (!saves || !root.documentElement.hasAttribute("data-deals-from-engine"))) {
        return "Prospect creation is unavailable.";
      }
      if (kind === "critical-date" && !saves) return "Critical date saves are unavailable.";
      return null;
    },
    activeRecord() {
      return activeParty() ?? quickAddDeals.forms?.activeRecord() ?? null;
    },
    canTarget(kind, target) {
      if (target.kind !== "deal") return kind !== "critical-date" && Boolean(target.actor);
      return quickAddDeals.forms?.canAdd(kind, target.id) ?? (kind === "note" || target.engineSaves === true);
    },
    async targets() {
      if (quickAddDeals.forms) return quickAddDeals.forms.targets();
      const [{ createClient }, { dealName }] = await Promise.all([
        import("./client.ts"),
        import("./pipeline-model.ts"),
      ]);
      const win = root.defaultView;
      const { mode, options } = resolveDealroomBoot(win?.location);
      const client = await createClient(mode, { ...options });
      const board = await client.getBoard({ workspace: "team" });
      if (!Array.isArray(board?.deals)) throw new Error("Deals are unavailable");
      const nextDealSaves = "next_deal_saves" in board && board.next_deal_saves === true;
      return board.deals.map((row: unknown) => {
        const record = typeof row === "object" && row !== null ? row : {};
        const rawId: unknown = Reflect.get(record, "id");
        const rawName: unknown = Reflect.get(record, "name");
        const rawSeen: unknown = Reflect.get(record, "seen");
        return {
          kind: "deal" as const,
          id: typeof rawId === "string" ? rawId : String(rawId ?? ""),
          label: dealName(rawName),
          engineSaves: nextDealSaves && Number.isSafeInteger(rawSeen),
        };
      });
    },
    openForm(request, opener) {
      if ("target" in request && request.target.kind !== "deal") {
        return openPartyEditor(request.kind, request.target, opener);
      }
      return openQuickAddDealForm("target" in request ? { kind: request.kind, deal: request.target.id } : request);
    },
  });
  const win = root.defaultView;
  if (win) {
    win.addEventListener("popstate", picker.dismiss);
    win.addEventListener("hashchange", picker.dismiss);
    win.addEventListener("pagehide", picker.dismiss);
    win.addEventListener(
      "doctorcre-session-invalidated",
      () => {
        takeQuickAdd(null);
        partyClient = undefined;
        captureClient = undefined;
        for (const trigger of root.querySelectorAll<HTMLButtonElement>("[data-quick-add-trigger]")) {
          trigger.disabled = true;
        }
        picker.dispose();
      },
      { once: true },
    );
  }
  return { picker, plus };
}

function buildSearchToggle(root: Document, host: Element, mac: boolean): HTMLButtonElement | null {
  const search = host.querySelector(".app-shell-search");
  if (!search) return null;
  const toggle = root.createElement("button");
  toggle.type = "button";
  toggle.className = "app-shell-search quick-switcher-toggle v2-btn v2-btn--quiet";
  toggle.setAttribute("aria-haspopup", "dialog");
  toggle.setAttribute("aria-keyshortcuts", mac ? "Meta+K" : "Control+K");
  toggle.title = mac ? "Search (⌘K)" : "Search (Ctrl+K)";
  const srLabel = root.createElement("span");
  srLabel.className = "sr-only";
  srLabel.textContent = "Search and quick switcher";
  toggle.append(srLabel, ...Array.from(search.childNodes, (node) => node.cloneNode(true)));
  toggle.querySelector(".app-shell-search-label")?.setAttribute("aria-hidden", "true");
  const kbd = toggle.querySelector("kbd");
  if (!mac && kbd) kbd.textContent = "Ctrl+K";
  if (search.hasAttribute("aria-current")) toggle.setAttribute("aria-current", "page");
  search.replaceWith(toggle);
  return toggle;
}

export function mountAppShell(root: Document = document, pathname = globalThis.location?.pathname || "/"): void {
  const location = globalThis.location;
  const host = mountNavigation(root, pathname);
  if (!host) return;
  const win = root.defaultView;
  if (privateSession() && pageDocContext && !root.querySelector(".doc-chat-page") && pathname !== "/doc-chats") {
    const context = pageDocContext;
    mountDocCompanion(
      root,
      currentDocFocus,
      (listener) =>
        context.subscribe((snapshot) => {
          if (snapshot.state !== "updating") listener();
        }),
      () => import("../doc-chat.tsx"),
    );
  }
  const engineSignIn = root.documentElement.dataset.partnerSignIn === "engine";
  if (engineSignIn && win) {
    const scope = new URL("/tours/", location.href);
    void win.navigator.serviceWorker
      ?.getRegistration(scope.href)
      .then((registration) => {
        if (registration?.scope === scope.href) return registration.update();
      })
      .catch((error: unknown) => {
        if (errorName(error) !== "AbortError") console.warn("Could not update the offline tour service worker.");
      });
  }
  let opening = false;
  let retired = false;
  let relationshipObserver: MutationObserver | undefined;
  let lastRelationshipKey = "";
  const historyModule = () => import("../switcher-history.ts");
  const warnRecents = () => console.warn("Could not record recent workspace destinations.");
  const recentAddress = () =>
    location.pathname === "/" ? new URL(activeDestination("/", location.search), location.href).href : location.href;
  const track = () =>
    // eslint-disable-next-line no-restricted-syntax -- One frame after initial page readiness records local recents; it performs no network reads or polling.
    win?.requestAnimationFrame(() => {
      void Promise.all([historyModule(), import("./routes.ts")])
        .then(
          ([
            { relationshipDestination, rememberAddress, rememberDestination },
            { navigationItems, switcherUtilityPages },
          ]) => {
            if (retired) return;
            const pages = [...navigationItems, ...switcherUtilityPages];
            rememberAddress(recentAddress(), pages);
            pageDocContext?.subscribe((snapshot) => {
              if (!retired && snapshot.active?.kind === "deal" && snapshot.active.title) {
                rememberDestination({
                  id: `deal:${snapshot.active.id}`,
                  label: snapshot.active.title,
                  kind: "Deal",
                  href: `/deals?deal=${encodeURIComponent(snapshot.active.id)}`,
                });
              }
            });
            const recordHost =
              pathname === "/relationships"
                ? (root.getElementById("relationshipsPage") ?? root.getElementById("networkPaneHost"))
                : null;
            if (recordHost && win?.MutationObserver) {
              const recordRelationship = () => {
                if (retired) return;
                const node = new URLSearchParams(location.search).get("node") ?? "";
                const title =
                  root.getElementById("relationshipTitle") ??
                  recordHost.querySelector(`[data-record="${CSS.escape(node)}"]`);
                const destination = relationshipDestination(location.href, title?.textContent);
                if (!destination) return;
                const key = `${destination.id}\0${destination.label}`;
                if (key === lastRelationshipKey) return;
                lastRelationshipKey = key;
                rememberDestination(destination);
              };
              recordRelationship();
              relationshipObserver = new win.MutationObserver(recordRelationship);
              relationshipObserver.observe(recordHost, { childList: true, subtree: true, characterData: true });
            }
          },
        )
        .catch(warnRecents);
    });
  const homeRoot = pathname === "/" ? root.getElementById("homeRoot") : null;
  if (homeRoot && !homeRoot.dataset.homeReady) {
    homeRoot.addEventListener("doctorcre:home-ready", track, { once: true });
  } else {
    track();
  }
  win?.addEventListener("popstate", () => {
    if (!retired) {
      void Promise.all([historyModule(), import("./routes.ts")])
        .then(([{ rememberAddress }, { navigationItems, switcherUtilityPages }]) =>
          rememberAddress(recentAddress(), [...navigationItems, ...switcherUtilityPages]),
        )
        .catch(warnRecents);
    }
  });
  // On a Mac, Ctrl+K is the text fields' delete-to-end-of-line.
  const mac = /Mac|iPhone|iPad/.test(win?.navigator.platform ?? "");
  const toggle = buildSearchToggle(root, host, mac);
  const { picker, plus } = mountShellQuickAdd(root, pathname);
  const open = async () => {
    if (opening || retired || !toggle) return;
    opening = true;
    const opener =
      root.activeElement instanceof HTMLElement && root.activeElement !== root.body ? root.activeElement : toggle;
    try {
      const [
        { openQuickSwitcher, searchQuickSwitcherFixture, searchQuickSwitcherLive },
        { navigationItems, switcherUtilityPages },
      ] = await Promise.all([import("../quick-switcher.tsx"), import("./routes.ts")]);
      if (retired) return;
      const boot = resolveDealroomBoot(location);
      const pages = [...navigationItems, ...switcherUtilityPages];
      openQuickSwitcher({
        opener,
        pages,
        newDeal: () => picker.newDeal(opener),
        search: boot.mode === "fixture" ? searchQuickSwitcherFixture : searchQuickSwitcherLive,
      });
    } catch {
      if (!retired) location.assign("/search");
    } finally {
      opening = false;
    }
  };
  toggle?.addEventListener("click", () => {
    void open();
  });
  win?.addEventListener(
    "keydown",
    (event) => {
      if (isTextEntry(event)) return;
      if ((mac ? event.metaKey : event.ctrlKey) && event.code === "KeyK" && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) void open();
      }
    },
    true,
  );
  const shortcuts = mountKeyboardShortcuts({
    root,
    openSearch: open,
    openAdd: (event) => picker.handleShortcut(event, false),
  });
  win?.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      retired = true;
      relationshipObserver?.disconnect();
      if (toggle) toggle.disabled = true;
      shortcuts.dispose();
      void historyModule()
        .then(({ clearRecents }) => clearRecents())
        .catch(() => console.warn("Could not clear recent workspace destinations."));
    },
    { once: true },
  );
  const ready =
    homeRoot && !homeRoot.dataset.homeReady
      ? new Promise<unknown>((resolve) => homeRoot.addEventListener("doctorcre:home-ready", resolve, { once: true }))
      : Promise.resolve();
  mountAccount(root, host, pathname, ready);
  mountAppLayout(root, host, pathname);
  mountReleaseRefresh(root);
  host.querySelector("[data-shell-add-placeholder]")?.replaceWith(plus);
  if (pathname === "/settings") mountSingleKeySetting(root);
  const statusLine = root.getElementById("appStatusLine");
  if (engineSignIn && statusLine && resolveDealroomBoot(location).mode === "live") {
    mountLiveChannel(root, statusLine);
  }
}

export function partnerIdentity(session: SessionLike): PartnerIdentity | null {
  const slug = session?.actor?.slug;
  return slug === "joe" || slug === "dell"
    ? { slug, name: slug === "joe" ? "Joe" : "Dell", initial: slug === "joe" ? "J" : "D" }
    : null;
}

function wireAccountSignOut(
  panel: HTMLElement,
  boot: ReturnType<typeof resolveDealroomBoot>,
  boundary: PrivateSessionHandle | null,
  getSession: () => SessionLike,
  clearSession: () => void,
): void {
  const signOut = panel.querySelector<HTMLButtonElement>("#accountSignOut");
  if (!signOut) return;
  const setStatus = (text: string) => {
    const status = panel.querySelector<HTMLElement>("#accountStatus");
    if (status) status.textContent = text;
  };
  signOut.onclick = async () => {
    if (boot.mode === "fixture") {
      setStatus("Demo account");
      return;
    }
    const current = getSession();
    const csrfToken = current && "csrf_token" in current ? current.csrf_token : null;
    if (!csrfToken || !boundary) {
      setStatus("Sign-in unavailable");
      return;
    }
    signOut.disabled = true;
    try {
      // The auth service responds with a redirect to /. Fetch must not follow
      // that redirect into a fresh login flow before we check revocation.
      await boundary.verify();
      const response = await fetch("/auth/signout", {
        method: "POST",
        credentials: "same-origin",
        redirect: "manual",
        headers: { "x-carr-csrf": csrfToken },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 || response.status === 403) {
        boundary.revoke();
        return;
      }
      if (response.type !== "opaqueredirect") throw new Error();
      const after = await fetch("/auth/session", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (after.status !== 401) throw new Error();
      clearSession();
      boundary.revoke("signed-out");
    } catch {
      if (!boundary.revoked) {
        setStatus("Sign-out unavailable");
        signOut.disabled = false;
      }
    }
  };
}

function wireAccountCallMode(
  root: Document,
  boundary: PrivateSessionHandle | null,
  close: () => void,
  ready: Promise<unknown>,
): void {
  if (root.getElementById("callModeDialog")) return;
  let callMode: Promise<GlobalCallModeHandle | null> | null = null;
  const loadCallMode = (): Promise<GlobalCallModeHandle | null> => {
    if (boundary?.revoked) return Promise.resolve(null);
    callMode ??= import("./global-call-mode.ts")
      .then(async ({ mountGlobalCallMode }) => {
        if (boundary?.revoked) return null;
        const call = await mountGlobalCallMode(root);
        if (boundary?.revoked) {
          call.dispose();
          return null;
        }
        const callButton = root.querySelector<HTMLButtonElement>("#callModeButton");
        if (callButton) {
          callButton.onclick = () => {
            close();
            call.open();
          };
        }
        return call;
      })
      .catch(() => {
        callMode = null;
        return null;
      });
    return callMode;
  };
  const retryButton = root.querySelector<HTMLButtonElement>("#callModeRetry");
  if (retryButton) {
    retryButton.onclick = () => {
      void loadCallMode().then((call) => {
        if (call && !boundary?.revoked) return call.handleClick(retryButton);
      });
    };
  }
  // Home's inbox shares the phone's bandwidth with this download, so passive loading waits for the inbox.
  void ready.then(() => {
    void loadCallMode();
  });
}

function wireColorAssist(root: Document, panel: HTMLElement): void {
  const assist = panel.querySelector<HTMLButtonElement>("#colorAssistButton");
  if (!assist) return;
  const applyAssist = (enabled: boolean) => {
    root.documentElement.dataset.colorAssist = enabled ? "on" : "off";
    assist.setAttribute("aria-pressed", String(enabled));
  };
  let colorAssist = false;
  try {
    colorAssist = localStorage.getItem("dealroom-color-assist") === "on";
  } catch (error) {
    warnPreferenceStorage(error);
  }
  applyAssist(colorAssist);
  assist.onclick = () => {
    const enabled = root.documentElement.dataset.colorAssist !== "on";
    applyAssist(enabled);
    try {
      localStorage.setItem("dealroom-color-assist", enabled ? "on" : "off");
    } catch (error) {
      warnPreferenceStorage(error);
    }
  };
}

function mountAccount(root: Document, host: Element, pathname: string, ready: Promise<unknown>): void {
  const preferences = mountPrefs();
  const avatar = host.querySelector<HTMLButtonElement>("#selfAvatar");
  const panel = host.querySelector<HTMLElement>("#accountMenu");
  if (!avatar || !panel) return;
  const askDocLinks = root.querySelectorAll<HTMLElement>("[data-ask-doc]");
  root.body.append(panel);
  let session: SessionLike = null;
  const showPartner = (identity: PartnerIdentity | null) => {
    if (!identity) return;
    const title = `${identity.name}'s Workspace`;
    const initialNode = avatar.querySelector<HTMLElement>("#selfAvatarInitial");
    if (initialNode) initialNode.dataset.initial = identity.initial;
    const nameNode = avatar.querySelector<HTMLElement>("#selfAvatarName");
    if (nameNode) nameNode.textContent = identity.name;
    avatar.setAttribute("aria-label", `${identity.name}: account and settings`);
    const accountWorkspace = panel.querySelector<HTMLElement>("#accountWorkspace");
    if (accountWorkspace) accountWorkspace.textContent = title;
    const workspace = root.getElementById("viewerWorkspace");
    if (workspace) workspace.textContent = title;
  };
  const close = () => {
    panel.hidden = true;
    avatar.setAttribute("aria-expanded", "false");
  };
  avatar.onclick = () => {
    panel.hidden = !panel.hidden;
    avatar.setAttribute("aria-expanded", String(!panel.hidden));
  };
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || panel.hidden) return;
    const options = [...panel.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]")].filter(
      (node) => node.getClientRects().length,
    );
    const focused = root.activeElement;
    if (focused === avatar && !event.shiftKey) {
      event.preventDefault();
      options[0]?.focus();
    } else if ((focused === options[0] && event.shiftKey) || (focused === options.at(-1) && !event.shiftKey)) {
      event.preventDefault();
      close();
      avatar.focus();
    }
  });
  const boot = resolveDealroomBoot(globalThis.location);
  const boundary = privateSession();
  const help = panel.querySelector<HTMLButtonElement>("#accountHelp");
  if (help) {
    help.onclick = async () => {
      close();
      const { openWalkthrough } = await import("./app-walkthrough.ts");
      if (!boundary?.revoked) openWalkthrough(root);
    };
  }
  root.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Node && !panel.contains(target) && !avatar.contains(target)) close();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      close();
      avatar.focus();
    }
  });
  wireColorAssist(root, panel);
  let lastVerified: string | null = null;
  const sessionStatus = root.createElement("p");
  sessionStatus.setAttribute("role", "status");
  sessionStatus.hidden = true;
  host.after(sessionStatus);
  const readIdentity = async () => {
    try {
      if (boot.mode === "fixture") {
        session = { actor: { slug: boot.options.selfActor || "joe" } };
      } else {
        if (!boundary) throw new Error("Sign-in unavailable");
        session = await boundary.verify();
        for (const link of askDocLinks) link.hidden = !boundary.engineSignIn;
        lastVerified = new Date().toLocaleTimeString();
        sessionStatus.hidden = true;
        const accountStatus = panel.querySelector<HTMLElement>("#accountStatus");
        if (accountStatus) accountStatus.textContent = "";
      }
      const identity = partnerIdentity(session);
      showPartner(identity);
      if (
        boot.mode === "live" &&
        pathname === "/" &&
        identity &&
        help &&
        !preferences.hasSeenWalkthrough(identity.slug)
      ) {
        void Promise.all([ready, import("./app-walkthrough.ts")])
          .then(([, { openWalkthrough }]) => {
            if (
              boundary?.revoked ||
              !panel.hidden ||
              root.querySelector("dialog:modal") ||
              preferences.hasSeenWalkthrough(identity.slug)
            ) {
              return;
            }
            openWalkthrough(root);
            preferences.rememberWalkthrough(identity.slug);
          })
          .catch(() => console.warn("Could not open the App walkthrough."));
      }
    } catch {
      if (!boundary?.revoked) {
        sessionStatus.textContent = lastVerified
          ? `Connection unavailable · Last verified ${lastVerified}`
          : "Sign-in unavailable";
        sessionStatus.hidden = false;
      }
    }
  };
  void readIdentity();
  mountAutoRefresh({ document: root, window: globalThis.window, refresh: readIdentity, periodic: false });
  wireAccountSignOut(
    panel,
    boot,
    boundary,
    () => session,
    () => {
      session = null;
    },
  );
  wireAccountCallMode(root, boundary, close, ready);
}

// Nav pages are no-store, so a hover or focus warms the page's own module instead; that file is new after every release.
const PAGE_MODULES = new Map<string, string>([
  ["/", "/js/ui-inbox.generated.js"],
  ["/deals", "/js/ui-pipeline.generated.js"],
  ["/calendar", "/js/ui-calendar.generated.js"],
  ["/clients", "/js/ui-workspace-business.generated.js"],
  ["/leads", "/js/ui-lead-management.generated.js"],
  ["/vendors", "/js/ui-workspace-business.generated.js"],
]);
// Chrome keeps a prefetched file for five minutes, so a module is fetched again only after that.
const PREFETCH_REUSE_MS = 5 * 60_000;

function mountNavPrefetch(win: Window): void {
  const hints = new Map<string, { hint: HTMLLinkElement; at: number }>();
  const prefetch = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest<HTMLAnchorElement>("a[data-app-nav-item][href]");
    if (!link || hasSaveData(win.navigator)) return;
    const { origin, pathname } = new URL(link.href, win.location.href);
    const modulePath = PAGE_MODULES.get(pathname);
    if (!modulePath || origin !== win.location.origin || modulePath === PAGE_MODULES.get(win.location.pathname)) return;
    const previous = hints.get(modulePath);
    if (previous && Date.now() - previous.at < PREFETCH_REUSE_MS) return;
    previous?.hint.remove();
    const hint = win.document.createElement("link");
    hint.rel = "prefetch";
    hint.crossOrigin = "anonymous";
    hint.href = modulePath;
    win.document.head.append(hint);
    hints.set(modulePath, { hint, at: Date.now() });
  };
  win.document.addEventListener("pointerover", prefetch);
  win.document.addEventListener("focusin", prefetch);
}

let playbookMounted = false;
// Knowledge holds Revisions and the Workflow playbook; the playbook reads only once its tab opens.
function showKnowledgeTab(name: "playbook" | "revisions"): void {
  for (const tab of document.querySelectorAll<HTMLElement>('[aria-label="Knowledge views"] [role=tab]')) {
    const selected = (tab.id === "knowledgeTabPlaybook") === (name === "playbook");
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    const panelId = tab.getAttribute("aria-controls");
    const controlled = panelId ? document.getElementById(panelId) : null;
    if (controlled) controlled.hidden = !selected;
  }
  const host = document.getElementById("dealPlaybook");
  if (!host || name !== "playbook" || playbookMounted) return;
  playbookMounted = true;
  void Promise.all([import("../deal-playbook.tsx"), import("./live-client.ts")])
    .then(([{ mountDealPlaybook }, { createLiveClient }]) => {
      if (privateSession()?.revoked) return;
      const deal = new URLSearchParams(location.search).get("deal");
      // LiveClient returns unknown JSON payloads that mountDealPlaybook parses at runtime.
      const ports = createLiveClient() as unknown as Parameters<typeof mountDealPlaybook>[1];
      const dispose = mountDealPlaybook(host, ports, deal, dealsSaveToEngine());
      window.addEventListener("doctorcre-session-invalidated", dispose, { once: true });
    })
    .catch(() => {
      host.textContent = "Workflow unavailable. Reload to try again.";
    });
}

function mountKnowledgePage(knowledgeHost: HTMLElement): void {
  const boot = resolveDealroomBoot(location);
  void Promise.all([import("../knowledge.tsx"), import("./client.ts"), import("./business-date.ts")])
    .then(async ([{ mountKnowledge }, { createClient }, { businessDay }]) => {
      const client = await createClient(boot.mode, { ...boot.options });
      if (!privateSession()?.revoked) {
        // Both live and fixture clients satisfy mountKnowledge's runtime transport contract.
        const knowledgeClient = client as unknown as Parameters<typeof mountKnowledge>[1];
        mountKnowledge(knowledgeHost, knowledgeClient, businessDay());
      }
    })
    .catch(() => {
      knowledgeHost.textContent = "Knowledge is unavailable.";
    });
  showKnowledgeTab(new URLSearchParams(location.search).get("tab") === "playbook" ? "playbook" : "revisions");
  const views = document.querySelector('[aria-label="Knowledge views"]');
  const choose = (tab: HTMLElement) => {
    const name = tab.id === "knowledgeTabPlaybook" ? "playbook" : "revisions";
    const url = new URL(location.href);
    if (name === "playbook") url.searchParams.set("tab", name);
    else url.searchParams.delete("tab");
    history.replaceState(history.state, "", url);
    showKnowledgeTab(name);
  };
  views?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const tab = target.closest<HTMLElement>("[role=tab]");
    if (tab) choose(tab);
  });
  // The tablist keeps one tab stop; arrows, Home and End move between its tabs (app-layout.ts leaves nested tablists alone).
  views?.addEventListener("keydown", (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const tabs = [...views.querySelectorAll<HTMLElement>("[role=tab]")];
    const current = target.closest<HTMLElement>("[role=tab]");
    const at = current ? tabs.indexOf(current) : -1;
    if (at < 0) return;
    const nextMap: Readonly<Record<string, number>> = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      Home: 0,
      End: tabs.length - 1,
    };
    const next = nextMap[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length];
    if (!tab) return;
    choose(tab);
    tab.focus();
  });
}

if (typeof document !== "undefined") {
  installBrowserFailureListeners(window, browserFailureDelivery(window, privateSession));
  mountAppShell();
  mountScrollMotion();
  mountNavPrefetch(window);
  const knowledgeHost = document.getElementById("knowledgeReview");
  if (knowledgeHost) mountKnowledgePage(knowledgeHost);
  const actionHost = document.getElementById("actionLink");
  if (actionHost && location.pathname.startsWith("/a/")) {
    const { mountActionLink } = await import("../action-link.tsx");
    if (!privateSession()?.revoked) {
      const view = mountActionLink(actionHost, { ref: location.pathname.slice(3), request: createMcpRequests() });
      window.addEventListener("doctorcre-session-invalidated", () => view.dispose(), { once: true });
    }
  }
}
