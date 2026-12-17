import { isStorageUnavailable, reportAppFailure } from "./failure-report.ts";

export type DocFocus = {
  key: string;
  label: string;
  href: string;
  suggestions: { label: string; question: string }[];
};

export function presentationDocHref(deal: string) {
  return `/doc-chats?deal=${encodeURIComponent(deal)}&skill=presentation`;
}

export function presentationDocFocus(deal: string, label?: string): DocFocus {
  return {
    key: `presentation:${deal}`,
    label: label ? `Presentation · ${label}` : "Presentation builder",
    href: presentationDocHref(deal),
    suggestions: [
      { label: "Drop property 3", question: "Drop property 3" },
      { label: "Lead with the medical park", question: "Lead with the medical park" },
      { label: "Add a note on TI allowance", question: "Add a note on TI allowance" },
      { label: "Reorder stops south to north", question: "Reorder stops south to north" },
    ],
  };
}
type Options = { question?: string; send?: boolean; label?: string };
type ShowDoc = (href: string, options?: Options) => void;
let show: ShowDoc | undefined;
let showMounted:
  | ((href: string, options: Options, stillCurrent: () => boolean, opener: HTMLElement | null) => Promise<boolean>)
  | undefined;
let selected: DocFocus | undefined;
let onSelection: (() => void) | undefined;

// A mounted detail can provide a narrower, already-authorized selection than its page.
export function setDocFocus(focus: DocFocus) {
  selected = focus;
  onSelection?.();
  return () => {
    if (selected !== focus) return;
    selected = undefined;
    onSelection?.();
  };
}

// The shell owns one companion. Standalone surfaces and modified link clicks keep the real destination.
export function openDoc(href: string, options?: Options) {
  if (show) return show(href, options);
  const url = new URL(href, location.href);
  openFallback(url, options);
}

export function openMountedDoc(
  href: string,
  options: Options,
  stillCurrent: () => boolean,
  opener: HTMLElement | null,
) {
  return showMounted?.(href, options, stillCurrent, opener) ?? Promise.resolve(false);
}

function openFallback(url: URL, options?: Options) {
  if (options?.question) url.hash = new URLSearchParams({ question: options.question }).toString();
  location.assign(url.href);
}

export function docLaunch(request: URL, focus: DocFocus, options?: Options) {
  const explicit = new URL(request);
  explicit.searchParams.delete("mode");
  const ambient = !explicit.search && !explicit.hash && !options;
  const url = ambient ? new URL(focus.href, request) : new URL(request);
  if (request.searchParams.get("mode") === "live") url.searchParams.set("mode", "live");
  const matches = ambient || (focus.href !== "/doc-chats" && focus.href === explicit.pathname + explicit.search);
  return {
    url,
    ambient,
    originKey: focus.key,
    label: options?.label ?? (matches ? focus.label : undefined),
    suggestions: matches ? focus.suggestions : [],
    question: options?.question?.trim(),
    send: options?.send,
  };
}

export function fullDocHref(
  url: URL,
  chat: string | null,
  current?: { removedQuote?: boolean; workspace?: string | undefined },
) {
  const params = chat ? new URLSearchParams({ chat }) : new URLSearchParams(url.search);
  if (url.searchParams.get("mode") === "live") params.set("mode", "live");
  params.delete("popout");
  params.delete("return_to");
  const hash = new URLSearchParams(chat ? "" : url.hash.slice(1));
  hash.delete("question");
  hash.delete("home");
  if (!chat && current?.removedQuote) {
    params.delete("email");
    for (const key of ["quote", "sender", "subject", "source_href"]) hash.delete(key);
  }
  if (!chat && current?.workspace !== undefined) hash.set("workspace", current.workspace);
  return `/doc-chats${params.size ? `?${params}` : ""}${hash.size ? `#${hash}` : ""}`;
}

const lastDocScreen = "doctorcre.doc-last-screen";
const docHandoff = "doctorcre.doc-dock-handoff";

export function docReturnPath(path: string | null, origin: string) {
  if (!path?.startsWith("/") || path.startsWith("//") || /[\\\s]/.test(path)) return null;
  const url = new URL(path, origin);
  if (
    url.origin !== origin ||
    url.pathname.startsWith("//") ||
    /^\/(?:(?:doc-chats|conversations)(?:\.html)?(?:\/|$)|doc\/conversations\/)/.test(url.pathname)
  )
    return null;
  return url.pathname + url.search;
}

function readDocSession(key: string) {
  try {
    return window.sessionStorage.getItem(key);
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not read Ask Doc navigation.", error);
    return null;
  }
}

export function rememberDocScreen() {
  const path = docReturnPath(location.pathname + location.search, location.origin);
  if (path) writeDocSession(lastDocScreen, path);
}

function writeDocSession(key: string, value: string | null) {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not save Ask Doc navigation.", error);
    return false;
  }
  return true;
}

export function docReturnDestination(url: URL) {
  return docReturnPath(url.searchParams.get("return_to") ?? readDocSession(lastDocScreen), url.origin) ?? "/";
}

export function collapseDoc(url: URL, href: string) {
  const target = docReturnDestination(url);
  const handoff = new URLSearchParams({ target, href });
  if (!writeDocSession(docHandoff, handoff.toString())) return false;
  location.assign(target);
  return true;
}

export type DocPanel = {
  launch: ReturnType<typeof docLaunch>;
  current: DocFocus;
  visible: boolean;
  close(): void;
  resume(): void;
  received(href: string): void;
  start(): void;
  state(state: { clean: boolean; working: boolean; answered: string; files: boolean }): void;
};

function loadStyle(root: Document) {
  const link = root.createElement("link");
  link.rel = "stylesheet";
  link.href = "/css/doc-chats.css";
  const ready = new Promise<void>((resolve, reject) => {
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(Error("Could not load Ask Doc styles"));
    };
  });
  root.head.append(link);
  return ready;
}

type ChatView = { update(key: number, panel: DocPanel): void; dispose(): void };

export function mountDocCompanion(
  root: Document,
  pageFocus: () => DocFocus,
  subscribe: (changed: () => void) => () => void,
  load: () => Promise<{ mountCompanionChat(host: HTMLDialogElement): ChatView }>,
) {
  const focus = () => selected ?? pageFocus();
  const host = root.createElement("dialog");
  host.setAttribute("closedby", "closerequest");
  host.id = "docCompanion";
  host.tabIndex = -1;
  host.setAttribute("aria-label", "Ask Doc");
  const links = root.querySelectorAll<HTMLAnchorElement>('a:is(.app-shell-nav-row,.app-phone-tab)[href="/doc-chats"]');
  const phone = matchMedia("(max-width: 1000px), (pointer: coarse) and (max-width: 1023px)");
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let view: ChatView | undefined;
  let ready: Promise<unknown> | undefined;
  let active: DocPanel["launch"] | undefined;
  let opener: HTMLElement | null = null;
  let resumePhoneEntry: (() => boolean) | undefined;
  let unsubscribe: (() => void) | undefined;
  let generation = 0;
  let clean = false;
  let files = false;
  let working = false;
  let answered = "";
  let unread = false;

  function reflect() {
    const docked = host.open && !host.matches(":modal");
    root.documentElement.toggleAttribute("data-doc-open", docked);
    root.documentElement.toggleAttribute("data-deal-doc-panel", docked && location.pathname === "/deals");
    for (const link of links) {
      link.setAttribute("aria-expanded", String(host.open));
      link.setAttribute("aria-haspopup", "dialog");
      link.setAttribute("aria-keyshortcuts", "Alt+J");
      link.title = unread ? "Answer ready" : working ? "Doc is working" : "Ask Doc (Alt+J)";
      link.toggleAttribute("data-doc-answer", unread);
      link.toggleAttribute("data-doc-working", working);
    }
  }

  function render(current = focus()) {
    if (!active || !view) return;
    view.update(generation, {
      launch: active,
      current,
      visible: host.open,
      close,
      resume,
      received(href) {
        if (signal.aborted || !active) return;
        active = {
          ...active,
          url: new URL(href, location.href),
          ambient: false,
          suggestions: [],
          question: undefined,
          send: undefined,
        };
        generation++;
        files = false;
        clean = false;
        render();
      },
      start: () => void open("/doc-chats", undefined, true),
      state(next) {
        if (active?.ambient && next.clean && !clean && active.originKey !== focus().key) onSelection?.();
        clean = next.clean;
        files = next.files;
        if (!host.open && next.answered && next.answered !== answered && working) unread = true;
        working = next.working;
        answered = next.answered;
        reflect();
      },
    });
  }

  function close() {
    if (!host.open) return;
    if (resumePhoneEntry && history.state?.docCompanion) history.back();
    else dismiss();
  }

  function dismiss() {
    if (!host.open) return;
    host.close();
    unsubscribe?.();
    unsubscribe = undefined;
    onSelection = undefined;
    render();
    reflect();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    else root.getElementById("askDocLink")?.focus({ preventScroll: true });
  }

  function resume(focusComposer = true, replacing = false) {
    if (signal.aborted) return;
    if (focusComposer && host.open && !host.matches(":modal") && root.querySelector("dialog:modal")) {
      host.close();
      host.showModal();
    }
    if (!host.open) {
      if (!host.isConnected) root.body.append(host);
      if (phone.matches || root.querySelector("dialog:modal")) host.showModal();
      else host.show();
      unread = false;
      subscribeToFocus();
    }
    reflect();
    if (replacing && (focusComposer || host.contains(root.activeElement))) host.focus({ preventScroll: true });
    render();
    if (!focusComposer || replacing) return;
    const field = host.querySelector<HTMLElement>("#docQuestion:enabled");
    (field ?? host).focus({ preventScroll: true });
  }

  function subscribeToFocus() {
    let scheduled = false;
    const changed = () => {
      if (scheduled) return;
      scheduled = true;
      // eslint-disable-next-line no-restricted-syntax -- Coalesce selection cleanup and replacement once per render and stop when the companion closes.
      queueMicrotask(() => {
        scheduled = false;
        if (signal.aborted || !host.open || !active) return;
        const current = focus();
        if (active.ambient && clean && active.originKey !== current.key) {
          void open("/doc-chats", undefined, true, false);
        } else {
          if (active.ambient && current.key === active.originKey) active.suggestions = current.suggestions;
          render(current);
        }
      });
    };
    onSelection = changed;
    unsubscribe = subscribe(changed);
  }

  type Mounted = { stillCurrent: () => boolean; opener: HTMLElement | null };

  async function prepare(ticket: number, url: URL, options: Options | undefined, mounted: Mounted | undefined) {
    try {
      ready ??= loadStyle(root);
      const [module] = await Promise.all([load(), ready]);
      if (signal.aborted || ticket !== generation || (mounted && !mounted.stillCurrent())) return false;
      view = module.mountCompanionChat(host);
      host.addEventListener("keydown", closeOnEscape);
      return true;
    } catch {
      ready = undefined;
      if (!mounted && !signal.aborted && ticket === generation) openFallback(url, options);
      return false;
    }
  }

  async function open(href: string, options?: Options, fresh = false, focusComposer = true, mounted?: Mounted) {
    const url = new URL(href, location.href);
    if (
      url.origin !== location.origin ||
      url.pathname !== "/doc-chats" ||
      signal.aborted ||
      (mounted && !mounted.stillCurrent())
    )
      return false;
    const source = mounted?.opener ?? root.activeElement;
    if (source instanceof HTMLElement && !host.contains(source)) opener = source;
    if (new URLSearchParams(location.search).get("mode") === "live") url.searchParams.set("mode", "live");
    const launch = docLaunch(url, focus(), options);
    function present(replacing = false) {
      if (!host.open) {
        resumePhoneEntry = phone.matches ? mounted?.stillCurrent : undefined;
        if (resumePhoneEntry && !history.state?.docCompanion) {
          history.pushState({ ...history.state, docCompanion: true }, "");
        }
      }
      resume(focusComposer, replacing);
    }
    const chat = url.searchParams.get("chat");
    const resuming = mounted && chat && !launch.question && active?.url.searchParams.get("chat") === chat;
    if (resuming || (!fresh && launch.ambient && active && (!clean || launch.originKey === active.originKey))) {
      present();
      return true;
    }
    if (files && !window.confirm("Leave the files attached to this question behind?")) return false;
    const ticket = ++generation;
    if (!view && !(await prepare(ticket, url, options, mounted))) return false;
    if (signal.aborted || ticket !== generation || (mounted && !mounted.stillCurrent())) return false;
    active = launch;
    clean = false;
    files = false;
    working = false;
    unread = false;
    answered = "";
    present(true);
    return true;
  }

  showMounted = (href, options, stillCurrent, opener) => open(href, options, false, true, { stillCurrent, opener });
  show = (href, options) => void open(href, options);
  reflect();
  rememberDocScreen();
  const pendingHandoff = readDocSession(docHandoff);
  if (pendingHandoff) {
    writeDocSession(docHandoff, null);
    const handoff = new URLSearchParams(pendingHandoff);
    const href = handoff.get("href");
    if (href && handoff.get("target") === location.pathname + location.search) void open(href, {}, true);
  }
  root.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
        return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (
        !link ||
        link.hasAttribute("download") ||
        link.hasAttribute("data-doc-full") ||
        (link.target && link.target !== "_self")
      )
        return;
      if (link.origin !== location.origin || link.pathname !== "/doc-chats") return;
      event.preventDefault();
      void open(link.href, undefined, host.contains(link));
    },
    { signal },
  );
  root.addEventListener(
    "keydown",
    (event) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !event.altKey ||
        event.code !== "KeyJ" ||
        (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable]"))
      )
        return;
      event.preventDefault();
      void open("/doc-chats");
    },
    { signal },
  );
  host.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  function closeOnEscape(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || host.querySelector("dialog[open]"))
      return;
    event.preventDefault();
    event.stopPropagation();
    const drawer = host.querySelector<HTMLButtonElement>(".doc-chat__scrim");
    if (drawer) drawer.click();
    else close();
  }
  window.addEventListener(
    "popstate",
    (event) => {
      if (!resumePhoneEntry) return;
      if (event.state?.docCompanion && resumePhoneEntry()) resume();
      else dismiss();
    },
    { signal },
  );
  phone.addEventListener(
    "change",
    () => {
      if (!host.open) return;
      dismiss();
      resume();
    },
    { signal },
  );
  window.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      lifetime.abort();
      unsubscribe?.();
      onSelection = undefined;
      selected = undefined;
      show = undefined;
      showMounted = undefined;
      host.close();
      working = false;
      unread = false;
      reflect();
      view?.dispose();
      host.remove();
    },
    { once: true },
  );
}
