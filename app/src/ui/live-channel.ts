import {
  type CallHubMessage,
  type CallTabMessage,
  type LiveFrame,
  type LiveNoticeFrame,
  parseCallHubMessage,
} from "../../../shared/live.ts";
import { reportAppFailure } from "./failure-report.ts";

const IDLE_MS = 30 * 60_000;
const PING_MS = 30_000;
const MAX_TRIES = 8;
const MAX_DELAY_MS = 60_000;
const NOT_LIVE_HINT = "Changes show when you come back to this tab or reload";
const CALL_RENEW_MS = 20_000;
const CALL_LEASE_MS = 60_000;
const CALL_MOTION_MS = 60;
const POINTER_IDLE_MS = 3_000;

const directory = ["clients", "vendors", "relationships", "contact-reasons", "search"] as const;
const dealViews = ["deals-board", "deal", "pipeline", "home-deals", "home-drop-reasons"] as const;
const invoiceViews = ["invoices", "deal"] as const;
const tours = ["calendar", "home-tours", "deal"] as const;
const leadViews = ["leads"] as const;

const topics = {
  deal: [
    ...dealViews,
    "clients",
    "vendors",
    ...leadViews,
    "home-inbox",
    "home-partner-activity",
    "search",
    "invoices",
    "home-coming-up",
    "home-tours",
    "calendar",
    "home-meetings",
    "relationships",
    "weekly-call",
  ],
  lead: [...leadViews, "home-inbox", "search", "contact-reasons", "home-deals", "relationships"],
  candidate: [...leadViews, "search"],
  party: [...directory, "leads", "deals-board", "deal", "calendar", "home-inbox", "home-meetings", "pipeline"],
  party_company: [...directory, "calendar", "home-meetings", "leads"],
  party_email: [...directory, "calendar", "home-meetings", "leads"],
  party_link: directory,
  party_phone: [...directory, "leads"],
  party_specialty: ["clients", "search", "leads"],
  specialty: ["clients", "search", "leads"],
  client_vertical: ["clients"],
  vendor_loan_program: ["vendors"],
  party_territory: ["vendors"],
  vendor_vertical: ["vendors"],
  outside_id: ["search", "leads"],
  client: ["clients", "deal", "search", "calendar", "pipeline", "relationships", ...leadViews],
  do_not_contact: [...leadViews, "clients", "vendors", "home-inbox", "relationships"],
  client_brand: ["clients", "national-accounts", "home-deals", "search"],
  national_account: ["clients", "national-accounts", "home-deals", "search"],
  national_account_owner: ["clients", "national-accounts", "home-deals", "search"],
  activity: [
    "clients",
    "vendors",
    "home-inbox",
    "home-partner-activity",
    "deal",
    "relationships",
    "contact-reasons",
    "search",
    "home-deals",
    "pipeline",
    ...leadViews,
  ],
  next_step: [
    "clients",
    "vendors",
    "home-inbox",
    "home-partner-activity",
    "home-deals",
    "calendar",
    "deals-board",
    "deal",
    "pipeline",
    "contact-reasons",
    ...leadViews,
  ],
  email: ["home-inbox", "deal", "search", "home-deals", "pipeline"],
  document: ["search", "pipeline", "home-partner-activity"],
  meeting: ["calendar", "home-meetings", "home-tours", "home-inbox", "deal"],
  critical_date: ["clients", "calendar", "home-coming-up", "deals-board", "deal", "pipeline", "home-deals"],
  invoice: invoiceViews,
  commission: invoiceViews,
  commission_payment: [
    ...invoiceViews,
    "home-deals",
    "home-coming-up",
    "home-tours",
    "search",
    "calendar",
    "home-meetings",
  ],
  tour_plan: tours,
  tour_stop: tours,
  introduction: ["clients", "vendors", "relationships", "contact-reasons"],
  calendar_agenda: ["calendar", "home-meetings", "home-inbox"],
  calendar_review_dismissal: ["calendar", "home-meetings", "home-inbox"],
  proposal: ["home-inbox", "home-linked-review", "deal", "home-deals", "pipeline"],
  reply_draft: ["home-inbox", "home-linked-review", "deal"],
  home_mark: ["home-inbox", "covered-home", "partner-ask", "calendar"],
  home_update: ["home-inbox"],
  weekly_review: ["home-deals"],
  weekly_call: ["weekly-call"],
  user_preference: ["home-inbox", "calendar"],
  doc_turn: ["doc-turn"],
  call_report: ["call-report"],
  phone_transfer: ["phone-transfer"],
  doc_work: [],
  partner_ping: [],
  reply_delivery: [],
  meeting_record: [],
  day: "all",
} as const satisfies Record<string, readonly string[] | "all">;

type Topic = keyof typeof topics;
type QueryKey = (typeof topics)[Exclude<Topic, "day">][number];
type Cursor = { epoch: string; seq: number };
type Reader = (notice?: LiveNoticeFrame) => void | Promise<void>;
type View = { keys: readonly QueryKey[]; read: Reader; onResume?: () => void | Promise<void> };
type CallPeer = Extract<CallHubMessage, { type: "call_presence" }>["peers"][number];
type CallFocus = Omit<CallPeer, "partner">;
export type CallPointer = Omit<Extract<CallHubMessage, { type: "call_pointer" }>, "type" | "sessionId">;
export type PointerSample = Omit<CallPointer, "partner">;
export type CallPresence = { readonly peers: readonly CallPeer[]; readonly pointers: readonly CallPointer[] };
type Call = { rejoin(): void; receive(message: CallHubMessage): void; lost(): void; stop(): void };
type Tab = { views: Set<View>; mounted: boolean; socket?: WebSocket | undefined; call?: Call | undefined };

const tabs = new WeakMap<Document, Tab>();

function tabFor(root: Document) {
  const existing = tabs.get(root);
  if (existing) return existing;
  const tab: Tab = { views: new Set<View>(), mounted: false };
  tabs.set(root, tab);
  return tab;
}

function sendCall(tab: Tab, message: CallTabMessage) {
  if (tab.socket?.readyState !== 1) return false;
  tab.socket.send(JSON.stringify(message));
  return true;
}

// Joins the weekly call on the tab's one socket; only ids, a field and fractions cross it.
export function joinWeeklyCall(root: Document, sessionId: string, onPresence: (presence: CallPresence) => void) {
  const tab = tabFor(root);
  tab.call?.stop();
  const view = root.defaultView;
  if (!view) throw Error("A weekly call needs a window");
  const win: Window = view;
  let focus: CallFocus = { dealId: null, field: null };
  const peers = new Map<CallPeer["partner"], { peer: CallPeer; timer: number }>();
  const pointers = new Map<CallPeer["partner"], { pointer: CallPointer; timer: number }>();
  let sample: PointerSample | undefined;
  let motionAt = -Infinity;
  let motionTimer: number | undefined;
  let renewTimer: number | undefined;

  const send = (message: CallTabMessage) => sendCall(tab, message);
  const show = () =>
    onPresence({
      peers: [...peers.values()].map(({ peer }) => peer),
      pointers: [...pointers.values()].map(({ pointer }) => pointer),
    });
  function drop<T>(map: Map<CallPeer["partner"], { timer: number } & T>, partner?: CallPeer["partner"]) {
    for (const [key, { timer }] of map) {
      if (partner && key !== partner) continue;
      win.clearTimeout(timer);
      map.delete(key);
    }
  }
  function renew() {
    win.clearTimeout(renewTimer);
    // eslint-disable-next-line no-restricted-syntax -- Only one renewal per joined tab; a failed send ends the chain.
    renewTimer = win.setTimeout(() => {
      if (send({ type: "call_renew", sessionId })) renew();
    }, CALL_RENEW_MS);
  }
  function flushMotion() {
    motionTimer = undefined;
    const next = sample;
    sample = undefined;
    // A backed-up socket drops motion rather than queue stale positions.
    if (!next || (tab.socket?.bufferedAmount ?? 0) > 0) return;
    if (send({ type: "call_pointer", sessionId, ...next })) motionAt = Date.now();
  }

  const call: Call = {
    rejoin() {
      if (!send({ type: "call_join", sessionId })) return;
      send({ type: "call_focus", sessionId, ...focus });
      renew();
    },
    receive(message) {
      if (message.type === "call_resync") {
        drop(pointers);
        show();
        call.rejoin();
        return;
      }
      if (message.sessionId !== sessionId) return;
      if (message.type === "call_closed") {
        call.stop();
        show();
      } else if (message.type === "call_presence") {
        const present = new Set(message.peers.map(({ partner }) => partner));
        for (const partner of peers.keys()) if (!present.has(partner)) drop(peers, partner);
        for (const partner of pointers.keys()) if (!present.has(partner)) drop(pointers, partner);
        for (const peer of message.peers) {
          drop(peers, peer.partner);
          // eslint-disable-next-line no-restricted-syntax -- A peer the hub stops confirming leaves after its lease.
          const timer = win.setTimeout(() => {
            drop(peers, peer.partner);
            drop(pointers, peer.partner);
            show();
          }, CALL_LEASE_MS);
          peers.set(peer.partner, { peer, timer });
        }
        show();
      } else if (message.type === "call_clear") {
        drop(pointers, message.partner);
        show();
      } else if (peers.has(message.partner)) {
        const { partner, dealId, anchor, x, y } = message;
        const pointer = { partner, dealId, anchor, x, y };
        drop(pointers, partner);
        // eslint-disable-next-line no-restricted-syntax -- A still pointer hides after a short pause.
        const timer = win.setTimeout(() => {
          drop(pointers, pointer.partner);
          show();
        }, POINTER_IDLE_MS);
        pointers.set(pointer.partner, { pointer, timer });
        show();
      }
    },
    lost() {
      win.clearTimeout(renewTimer);
      if (pointers.size) {
        drop(pointers);
        show();
      }
    },
    stop() {
      win.clearTimeout(renewTimer);
      win.clearTimeout(motionTimer);
      drop(peers);
      drop(pointers);
      if (tab.call === call) tab.call = undefined;
    },
  };
  tab.call = call;
  call.rejoin();

  return {
    focus(dealId: string | null, field: CallFocus["field"]) {
      focus = { dealId, field };
      if (tab.call === call) send({ type: "call_focus", sessionId, ...focus });
    },
    move(next: PointerSample | null) {
      if (tab.call !== call) return;
      if (!next) {
        sample = undefined;
        win.clearTimeout(motionTimer);
        motionTimer = undefined;
        send({ type: "call_clear", sessionId });
        return;
      }
      sample = next;
      if (motionTimer !== undefined) return;
      // eslint-disable-next-line no-restricted-syntax -- Throttle motion to the latest sample every 60 ms.
      motionTimer = win.setTimeout(flushMotion, Math.max(0, motionAt + CALL_MOTION_MS - Date.now()));
    },
    leave() {
      if (tab.call !== call) return;
      send({ type: "call_leave", sessionId });
      call.stop();
      show();
    },
  };
}

export function mountLiveRefresh(
  root: Document,
  keys: readonly QueryKey[],
  read: Reader,
  { onResume }: Pick<View, "onResume"> = {},
) {
  const view: View = { keys, read, ...(onResume && { onResume }) };
  const { views } = tabFor(root);
  views.add(view);
  return () => {
    views.delete(view);
  };
}

type QuietReader = (notice: LiveNoticeFrame | undefined, heardAt: number) => void | Promise<void>;

let liveTick = 0;
// Orders a heard notice against a read's start without trusting clock resolution, which coarse browser clocks share.
export const nextLiveTick = () => ++liveTick;

// Gathers the notices heard within `quietMs` of the first into one read. A new day or a full reread goes at once.
export function mountQuietLiveRefresh(root: Document, keys: readonly QueryKey[], quietMs: number, read: QuietReader) {
  const win = root.defaultView;
  const { views } = tabFor(root);
  let held: { timer: number; notice: LiveNoticeFrame; heardAt: number } | undefined;
  function release() {
    win?.clearTimeout(held?.timer);
    held = undefined;
  }
  const view: View = {
    keys,
    read(notice) {
      const heardAt = nextLiveTick();
      if (!win || !notice || notice.topic === "day") {
        release();
        return read(notice, heardAt);
      }
      if (held) {
        held = { ...held, notice, heardAt };
        return;
      }
      // eslint-disable-next-line no-restricted-syntax -- One gathering window per view, cleared when the view leaves.
      const timer = win.setTimeout(() => {
        const gathered = held;
        held = undefined;
        if (gathered && views.has(view)) notify([() => read(gathered.notice, gathered.heardAt)]);
      }, quietMs);
      held = { timer, notice, heardAt };
    },
  };
  views.add(view);
  return () => {
    views.delete(view);
    release();
  };
}

function isTopic(topic: string): topic is Topic {
  return Object.hasOwn(topics, topic);
}

function reread(views: Set<View>, notice?: LiveNoticeFrame) {
  const keys: readonly QueryKey[] | "all" = notice ? (isTopic(notice.topic) ? topics[notice.topic] : []) : "all";
  notify(
    [...views].filter((view) => keys === "all" || view.keys.some((key) => keys.includes(key))).map((view) => view.read),
    notice,
  );
}

function notify(readers: readonly Reader[], notice?: LiveNoticeFrame) {
  for (const read of new Set(readers)) {
    try {
      void Promise.resolve(notice ? read(notice) : read()).catch(reportRefreshFailure);
    } catch (error) {
      reportRefreshFailure(error);
    }
  }
}

function reportRefreshFailure(error: unknown) {
  reportAppFailure("Could not refresh a live view.", error);
}

function isSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseFrame(data: string): LiveFrame | undefined {
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch (error) {
    if (!(error instanceof SyntaxError)) reportAppFailure("Could not read a live channel frame.", error);
    return;
  }
  if (!frame || typeof frame !== "object" || !("type" in frame) || !("seq" in frame) || !isSequence(frame.seq)) return;
  const { type, seq } = frame;
  if ((type === "hello" || type === "reset") && "epoch" in frame && typeof frame.epoch === "string" && frame.epoch) {
    return { type, seq, epoch: frame.epoch };
  }
  if (
    type === "notice" &&
    "topic" in frame &&
    typeof frame.topic === "string" &&
    "id" in frame &&
    typeof frame.id === "string" &&
    "version" in frame &&
    (frame.version === null || isSequence(frame.version))
  ) {
    const dealId = "deal_id" in frame ? frame.deal_id : undefined;
    if (dealId !== undefined && dealId !== null && typeof dealId !== "string") return;
    return {
      type,
      seq,
      topic: frame.topic,
      id: frame.id,
      version: frame.version,
      ...(dealId !== undefined && { deal_id: dealId }),
    };
  }
}

export function mountLiveChannel(root: Document, statusLine: HTMLElement) {
  if (!root.defaultView) return;
  const win = root.defaultView;
  const tab = tabFor(root);
  if (tab.mounted) return;
  tab.mounted = true;

  const status = root.createElement("span");
  status.className = "app-live-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-description", NOT_LIVE_HINT);
  status.title = NOT_LIVE_HINT;
  statusLine.append(status);

  const listeners = new win.AbortController();
  const options = { signal: listeners.signal };
  let connection: { socket: WebSocket; closing?: "paused" | "failed" } | undefined;
  let cursor: Cursor | undefined;
  // Views read on mount, so only a tab that lost time before its first cursor rereads on hello.
  let missed = false;
  let failures = 0;
  let lastInput = Date.now();
  let active = true;
  let away = false;
  let idleTimer: number | undefined;
  let attemptTimer: number | undefined;
  let socketTimer: number | undefined;

  const canConnect = () => !listeners.signal.aborted && !away && !root.hidden && active && win.navigator.onLine;

  function close(reason: "paused" | "failed") {
    win.clearTimeout(socketTimer);
    if (!connection || connection.closing) return;
    tab.socket = undefined;
    tab.call?.lost();
    connection.closing = reason;
    connection.socket.close(reason === "paused" ? 1000 : 4000);
  }

  function pause() {
    win.clearTimeout(attemptTimer);
    attemptTimer = undefined;
    close("paused");
  }

  function scheduleAttempt() {
    if (!canConnect()) return;
    if (++failures > MAX_TRIES) {
      status.textContent = "Not live";
      reread(tab.views);
      return;
    }
    const base = 1000 * 2 ** (failures - 1);
    const min = Math.min(base, MAX_DELAY_MS * 0.8);
    const max = Math.min(base * 1.5, MAX_DELAY_MS);
    const delay = min + (max - min) * Math.random();
    // eslint-disable-next-line no-restricted-syntax -- One pending connection attempt, cleared when the tab pauses.
    attemptTimer = win.setTimeout(() => {
      attemptTimer = undefined;
      connect();
    }, delay);
  }

  function connect() {
    if (connection || attemptTimer !== undefined || failures > MAX_TRIES || !canConnect()) return;
    const url = new URL("/api/engine/live", win.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (cursor) url.searchParams.set("after", `${cursor.epoch}:${cursor.seq}`);

    let socket: WebSocket;
    try {
      socket = new win.WebSocket(url.href);
    } catch {
      missed = true;
      scheduleAttempt();
      return;
    }
    connection = { socket };
    let ready = false;
    let awaitingPong = false;
    const current = () => connection?.socket === socket && !connection.closing;

    // eslint-disable-next-line no-restricted-syntax -- A missing handshake closes the socket after one deadline.
    socketTimer = win.setTimeout(() => close("failed"), PING_MS);

    function beat() {
      if (!current()) return;
      if (awaitingPong || socket.readyState !== 1) {
        close("failed");
        return;
      }
      awaitingPong = true;
      socket.send("ping");
      // eslint-disable-next-line no-restricted-syntax -- Only this socket owns its heartbeat, cleared when it closes.
      socketTimer = win.setTimeout(beat, PING_MS);
    }

    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (!current() || typeof event.data !== "string") return;
      if (event.data === "pong") {
        if (awaitingPong) failures = 0;
        awaitingPong = false;
        return;
      }
      const call = parseCallHubMessage(event.data);
      if (call) {
        tab.call?.receive(call);
        return;
      }
      const frame = parseFrame(event.data);
      if (!frame) return;
      if (frame.type === "notice") {
        if (cursor && frame.seq > cursor.seq) {
          cursor.seq = frame.seq;
          reread(tab.views, frame);
        }
        return;
      }
      if (ready && frame.type === "hello") return;
      if (!ready) {
        ready = true;
        win.clearTimeout(socketTimer);
        // eslint-disable-next-line no-restricted-syntax -- One heartbeat starts after the server handshake, cleared on close.
        socketTimer = win.setTimeout(beat, PING_MS);
        tab.socket = socket;
        tab.call?.rejoin();
      }
      const resumed = !!cursor;
      cursor = { epoch: frame.epoch, seq: frame.seq };
      if (frame.type === "reset" || (!resumed && missed)) reread(tab.views);
      else if (resumed) notify([...tab.views].flatMap(({ onResume }) => (onResume ? [onResume] : [])));
    };

    socket.onclose = () => {
      missed = true;
      const paused = connection?.closing === "paused";
      connection = undefined;
      if (tab.socket === socket) {
        tab.socket = undefined;
        tab.call?.lost();
      }
      win.clearTimeout(socketTimer);
      if (paused) connect();
      else scheduleAttempt();
    };
  }

  function checkIdle() {
    idleTimer = undefined;
    const remaining = IDLE_MS - (Date.now() - lastInput);
    if (remaining <= 0) {
      active = false;
      pause();
      return;
    }
    // eslint-disable-next-line no-restricted-syntax -- Only one idle alarm, cleared when the tab leaves view.
    idleTimer = win.setTimeout(checkIdle, remaining);
  }

  function activity() {
    if (root.hidden || away) return;
    active = true;
    lastInput = Date.now();
    if (idleTimer === undefined) checkIdle();
    connect();
  }

  function wake() {
    if (failures > MAX_TRIES) {
      failures = 0;
      status.textContent = "";
    }
    activity();
  }

  function leave() {
    win.clearTimeout(idleTimer);
    idleTimer = undefined;
    pause();
  }

  // eslint-disable-next-line no-restricted-syntax -- The tab owns these socket listeners until sign-out.
  root.addEventListener(
    "visibilitychange",
    () => {
      if (root.hidden) leave();
      else wake();
    },
    options,
  );
  // eslint-disable-next-line no-restricted-syntax -- A return to the tab can clear the connection warning once.
  win.addEventListener("focus", wake, options);
  // eslint-disable-next-line no-restricted-syntax -- Only online recovery can wake one paused connection.
  win.addEventListener("online", wake, options);
  win.addEventListener("offline", pause, options);
  win.addEventListener(
    "pagehide",
    () => {
      away = true;
      leave();
    },
    options,
  );
  // eslint-disable-next-line no-restricted-syntax -- Back-forward restoration wakes the socket only after the tab was parked.
  win.addEventListener(
    "pageshow",
    () => {
      if (away) {
        away = false;
        wake();
      }
    },
    options,
  );
  win.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      listeners.abort();
      leave();
      tab.call?.stop();
      tab.views.clear();
      status.textContent = "";
    },
    options,
  );
  for (const event of ["pointerdown", "pointermove", "keydown", "wheel"]) {
    // eslint-disable-next-line no-restricted-syntax -- Input renews one tab idle deadline until sign-out.
    win.addEventListener(event, activity, { ...options, passive: true });
  }
  missed = !canConnect();
  activity();
}
