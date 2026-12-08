import { domElements, paintChangedChildren } from "./navigation.js";
import { fetchRead } from "./current-read.mjs";
import { createPageBudget } from './read-budget.mjs';
import { createCommandDock } from "./command-dock.js";
import { performCommand } from "./command-feedback.mjs";
import { mountAutoRefresh } from "./auto-refresh.mjs";
import { createLiveClient } from "./live-client.js";
import { privateSession, sessionFetch } from "./private-session.js";
import { resolveDealroomBoot } from "./boot-mode.js";
import { mountNotificationBadge, mountPrefs, renderNotificationBadge } from "./shell.js";
import { BUSINESS_TIME_ZONE, businessDay, meetingTime } from "./business-date.js";
import {
  PREFERENCE_OPERATION_KEY, QUIET_SUPPRESSED_MARK,
  acknowledgeArgs, acknowledgeOperationKey, activityRows, assistantRunLine, changeRows, classifyPreferenceFailure, foldChanges, groupByDay, groupRecords,
  classifyPreferenceReadFailure, classifyReadFailure, enginePreferenceArgs, feedState, updateFailure,
  notificationCards, parseChangesPage, parseFilings, parseUpdates, unreadCards, preferenceState, preferenceSummary, preferenceView,
  quietNowBanner, setPreferenceArgs, unreadLine, validFeedPayload,
  preferenceSaveView, preferenceTimeLabel,
} from "./notifications-model.js";
import { uuidv4 } from "./uuid.js";

const { el, svg } = domElements();
const $ = (id) => document.getElementById(id);
/** Updates shows the feed and Settings the preference form; both read preferences. */
const updatesPage = Boolean($("feedList"));


/** The second line of a feed state: what fills this space, or what to do next. */
const FEED_HINT = {
  no_match: "Nothing in this view. Refresh to read the whole feed again.",
  refused: "Sign in again to read your notifications.",
};

/** The cap this page asks for, and the number it compares the count against. */
const LIMIT = 25;

/** One place holds what this page believes; nothing else keeps a copy. */
const view = {
  after: null,
  sequence: 0,
  feed: { state: "pending" },
  activity: { state: "pending" },
  preference: { state: "pending" },
  unreadOnly: false,
  tab: "all",
  day: null,
};

let client = null;
let recordPanel = null;
let scopedUpdates = false;
let attentionAvailable = false;
const attentionTier = (tab) => tab === "decide" ? 1 : tab === "sweep" ? 2 : null;
const tabButtons = [...document.querySelectorAll("[data-updates-tab]")];
const scopeCounts = new Map();
const checkingFilings = new Set();
const personalTab = tab => tab === "tour_feedback" || tab === "asks";
const personalFeed = () => view.tab === "all" || personalTab(view.tab);
const FEED_PATH = "/api/engine/updates";

async function engineRequest(path, init) {
  const response = await fetchRead(path, init);
  let payload = null;
  try {
    payload = await response.json();
  } catch (error) {
    if (response.ok || !(error instanceof SyntaxError)) throw error;
  }
  if (!response.ok) throw Object.assign(new Error("Updates request unavailable"), { status: response.status, payload });
  return payload;
}

function reportUpdatesFailure(operation, error) {
  if ([401, 403].includes(error?.status) || error?.name === "AbortError") return;
  console.warn("Updates operation failed", { operation, name: error?.name });
}

function engineWrite(path, body = {}) {
  return engineRequest(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

function scopedPath(tab, unreadOnly, day, before = null) {
  const query = new URLSearchParams();
  if (tab === "partner") query.set("scope", "partner");
  else if (tab === "filings") query.set("day", day);
  else if (tab !== "quiet") {
    const tier = attentionTier(tab);
    if (tier) query.set("attention_tier", String(tier));
    else if (tab !== "all") query.set("tab", tab);
    if (unreadOnly && tab !== "client_portal") query.set("unread_only", "true");
  }
  if (before) query.set("before", before);
  const resource = (tab === "partner" || tab === "quiet") ? "/changes" : tab === "filings" ? "/filings" : "";
  return `${FEED_PATH}${resource}${query.size ? `?${query}` : ""}`;
}

async function readScope(tab, unreadOnly, day, before = null) {
  const payload = await engineRequest(scopedPath(tab, unreadOnly, day, before));
  if (tab === "client_portal" && payload?.available === false) return payload;
  if (tab === "partner" || tab === "quiet") {
    const page = parseChangesPage(payload);
    return { changes: page.changes, next_before: page.cursor.before };
  }
  return tab === "filings" ? parseFilings(payload, day) : parseUpdates(payload, { tier: attentionTier(tab) });
}
const sources = {
  engine: {
    feed: () => client.updates(),
    markRead: (request) => client.markUpdatesRead(request),
    preference: () => client.preferences(),
    preferenceArgs: enginePreferenceArgs,
    savePreference: (request) => client.savePreferences(request),
  },
  fixture: {
    feed: () => client.notificationFeed(view.after ? { after: view.after, limit: LIMIT } : { limit: LIMIT }),
    markRead: (request) => client.acknowledgeNotification(request),
    preference: () => client.notificationPreferences(),
    preferenceArgs: setPreferenceArgs,
    savePreference: (request) => client.setNotificationPreference(request),
  },
};
let source = sources.fixture;
let commandState = {};
let dock = { record: () => {}, mount: () => {}, render: () => {} };
/** What each open operation would send again: the dock's buttons need it. */
const operations = new Map();
/** True while a save is in flight, and true while the fields hold an edit. */
let saving = false;
let dirty = false;
/** A conflict clears the draft version until the current preferences are read. */
let draftBaseVersion = null;
let preferenceSequence = 0;
let readWrites = Promise.resolve();
const preferenceInputs = {
  quiet_from: "quietStart", quiet_until: "quietEnd", push_to_device: "deviceOptIn", sweep_times: "sweepTimes",
};

function announceFeed(text) {
  const live = $("feedLive");
  if (live && live.textContent !== text) live.textContent = text;
}

function showPreferenceMessage(text) {
  const message = $("prefMessage");
  if (message.textContent !== text) message.textContent = text;
}

const preferenceModel = () => source === sources.engine ? view.preference.payload : preferenceView(view.preference.payload);
const savedZone = () => {
  const pref = preferenceModel();
  // An unsaved preference row carries a default UTC placeholder; show business Central time until a partner saves a zone.
  return (pref?.exists === false ? null : pref?.timezone) || BUSINESS_TIME_ZONE;
};
const asOf = (read) => {
  const clock = read.state === "read" && Number.isFinite(Date.parse(read.observed_at)) ? meetingTime(read.observed_at, savedZone()) : "";
  return clock ? `As of ${clock}` : "";
};

/* -------------------------------------------------------------------- painting */

function recordDetails(details, path = null) {
  const rows = [
    ["Actor", details.actor],
    ["Record type", details.subjectType],
    ["Reference", details.subjectRef],
    ["Action", details.verb],
    ["Route", path],
  ].filter(([, value]) => value);
  if (!rows.length) return "";
  return el("details", { class: "record-details" },
    el("summary", null, "Details"),
    el("dl", null,
      rows.map(([label, value]) => [el("dt", null, label), el("dd", { class: "mono" }, String(value ?? ""))]),
    ),
  );
}

const unreadDot = () => el("span", { class: "unread-dot" }, el("span", { class: "sr-only" }, "Unread"));
const checkIcon = () =>
  svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" },
    svg("path", { d: "M5 12.5l4.5 4.5L19 7.5" }),
  );

/** Each day's rows sit under one quiet heading, so a row's clock never needs its date. */
const rowsByDay = (rows, renderRows) =>
  groupByDay(rows, savedZone()).map(({ day, rows: dayRows }) => [
    el("li", { class: "day-head" }, String(day ?? "")),
    renderRows(dayRows),
  ]);

/** Rows a partner opened stay open across refreshes. */
const openRows = new Set();

/** A compact row: its title opens it, and everything in `more` stays folded until then. */
function updateRow({
  key,
  source,
  chip = "",
  lead = "",
  title,
  detail,
  meta = "",
  actions = "",
  more = "",
  attrs = {},
}) {
  const open = openRows.has(key);
  const panel = `more-${key.replace(/[^\w-]/g, "_")}`;
  return el("li", {
      class: "update-row",
      "data-row": key ?? "",
      "data-source-kind": source ? source : null,
      "data-open": open ? "" : null,
      ...attrs,
    },
    "\n    ",
    chip,
    "\n    ", el("h3", { class: "row-title" },
      lead,
      el("button", {
          type: "button",
          class: "row-toggle",
          ...(source ? { "aria-haspopup": "dialog" } : { "aria-expanded": open, "aria-controls": panel ?? "" }),
        },
        String(title ?? ""),
      ),
    ),
    "\n    ", el("span", { class: "row-meta" }, meta),
    "\n    ", el("p", { class: "note-subject" }, String(detail ?? "")),
    "\n    ", el("div", { class: "row-act" }, actions),
    "\n    ", el("div", { class: "row-more", id: panel ?? "", hidden: open ? null : "" }, more),
    "\n  ",
  );
}

function deliveryList(delivery) {
  if (!delivery.length) return null;
  return el("ul", { class: "note-delivery" },
    delivery.map((row) =>
      el("li", { "data-channel": row.channel ?? "", "data-delivery": row.state ?? "" }, row.phrase),
    ),
  );
}

function notificationLink(card, beside, unread) {
  if (!card.link.path || !card.link.href) return null;
  const target = beside
    ? { "data-open-beside": "", "aria-haspopup": "dialog" }
    : { target: "_blank", rel: "noopener" };
  const openUnread = unread && card.canMarkRead && card.kind !== "partner_ask";
  return el("span", { class: "note-link", "data-link": "routed" },
    el("a", { href: card.link.href, ...target, "data-open-unread": openUnread ? card.id : null }, card.link.label),
  );
}

function readMark(card, unread) {
  const attrs = { class: "read-mark", "data-read": "true" };
  if (card.reading) return unread || !card.readClock ? null : el("span", attrs, "Read at ", card.readClock);
  return card.read ? el("span", attrs, "Acknowledged", card.readClock ? ` at ${card.readClock}` : "") : null;
}

function notificationAction(card, unread) {
  if (!card.reading) {
    return card.read ? null : el("button", { class: "btn", type: "button", "data-ack": card.id }, "Acknowledge");
  }
  return unread && card.canMarkRead
    ? el("button", {
          class: "btn icon-act",
          type: "button",
          "data-mark-read": card.id,
          "aria-label": "Mark read",
          title: "Mark read",
        },
        checkIcon(),
      )
    : null;
}

function notificationRow(card) {
  const unread = card.reading?.kind === "unread";
  const routed = card.link.path && card.link.href;
  const beside = scopedUpdates && routed && recordPanel?.canOpen(card.kind, card.id, routed) ? card.kind : null;
  const unreadRow = unread || (!card.reading && !card.read);
  const priority = card.severity === "failure" ? "overdue" : "deadline";
  const quiet = card.quietSuppressed
    ? el("span", {
          class: "quiet-mark",
          "data-quiet": "suppressed",
          title: QUIET_SUPPRESSED_MARK,
        },
        el("span", { class: "sr-only" }, QUIET_SUPPRESSED_MARK),
      )
    : null;
  return updateRow({
    key: card.id,
    source: beside,
    attrs: {
      "data-priority": card.reading ? null : priority,
      "data-notification": card.id,
      "data-update-kind": card.kind === "partner_ask" ? "partner_ask" : null,
      "data-unread": unreadRow ? "" : null,
    },
    chip: card.severityLabel
      ? el("span", { class: "severity-chip", "data-severity": card.severity || "" }, card.severityLabel)
      : null,
    title: card.reason,
    detail: card.subject,
    meta: [quiet, unreadRow ? unreadDot() : null, el("span", { class: "row-clock" }, card.clock)],
    actions: [notificationLink(card, beside, unread), notificationAction(card, unread), readMark(card, unread)],
    more: [
      deliveryList(card.delivery),
      card.link.path && !routed
        ? el("p", { class: "note-link", "data-link": "unrouted" }, card.link.sentence)
        : null,
      card.reading ? null : recordDetails(card.details, card.link.path),
    ],
  });
}

function toggleRow(row) {
  const key = row.dataset.row;
  const open = !openRows.delete(key);
  if (open) openRows.add(key);
  row.toggleAttribute("data-open", open);
  row.querySelector(":scope > .row-title .row-toggle").setAttribute("aria-expanded", String(open));
  row.querySelector(":scope > .row-more").hidden = !open;
}

/**
 * Repaints a list and keeps keyboard focus on the row it was in, or on the row
 * that took its place when that row left the list.
 */
function paintList(list, children) {
  const rowsOf = () => [...list.querySelectorAll(".update-row[data-row]")];
  const row = document.activeElement?.closest(".update-row[data-row]");
  const index = row ? rowsOf().indexOf(row) : -1;
  const scroll = list.scrollTop;
  if (!paintChangedChildren(list, children)) return;
  list.scrollTop = scroll;
  if (index < 0) return;
  const rows = rowsOf();
  const target = rows.find((next) => next.dataset.row === row.dataset.row) ?? rows[Math.min(index, rows.length - 1)];
  target?.querySelector(".row-toggle").focus({ preventScroll: true });
}

/** A click anywhere on a row that is not one of its own controls opens or closes it. */
function onRowClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  const row = target?.closest(".update-row[data-row]");
  // A row inside an open run sits in the run's panel, so only the row's own panel is off limits.
  if (!row || row.contains(target.closest(".row-more"))) return false;
  const control = target.closest("a, button");
  const besideLink = control?.matches("a[data-open-beside]");
  if (control && !besideLink && !control.matches(".row-toggle")) return false;
  if (besideLink && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return false;
  if (recordPanel && row.dataset.sourceKind) {
    const link = row.querySelector(".note-link a, .row-lead")?.getAttribute("href");
    if (link && recordPanel.open(row.dataset.sourceKind, row.dataset.row, link)) {
      if (besideLink) event.preventDefault();
      return !besideLink;
    }
  }
  if (besideLink) return false;
  toggleRow(row);
  return true;
}

function currentFeedState() {
  const read = view.feed;
  if (read.refreshFailed) return { state: "unavailable", sentence: "Updates unavailable" };
  const payload = read.state === "read" ? read.payload : null;
  if (payload?.available === false) return { state: "empty", sentence: "Client portal updates are unavailable" };
  if (payload?.filings || payload?.changes) {
    if (payload.filings?.length || payload.changes?.length) return { state: "ready", sentence: null };
    return { state: "empty", sentence: payload.filings ? "No filings for this day" : "No recent partner activity" };
  }
  if (scopedUpdates && view.unreadOnly && payload?.updates.length === 0) {
    return { state: "empty", sentence: "No unread updates" };
  }
  return feedState(read, {
    ...(source === sources.fixture ? { after: view.after, limit: LIMIT } : {}),
    unreadOnly: view.unreadOnly,
  });
}

function filingRow(row) {
  return updateRow({
    key: row.change_id,
    source: row.open_url && recordPanel?.canOpen("filing", row.change_id, row.open_url) ? "filing" : null,
    title: row.subject || "Email filing",
    detail: [row.deal_name, row.sender_name].filter(Boolean).join(" · "),
    meta: el("span", { class: "row-clock" }, String(meetingTime(row.filed_at, savedZone()) ?? "")),
    actions: [
      row.open_url
        ? el("span", { class: "note-link" }, el("a", { href: row.open_url ?? "" }, "Open filing review"))
        : "",
      "\n      ",
      row.checked_at
        ? el("span", { class: "read-mark" }, "Checked")
        : el("button", {
              class: "btn",
              type: "button",
              "data-filing-check": row.change_id,
              disabled: checkingFilings.has(row.change_id) ? "" : null,
            },
            "Check",
          ),
    ],
  });
}

function renderFeed() {
  const read = view.feed;
  const payload = read.state === "read" ? read.payload : null;
  $("feedAsOf").textContent = asOf(read);
  const state = currentFeedState();
  const block = $("feedState");
  block.setAttribute("data-state", state.state);
  const failed = ["refused", "unavailable", "unknown"].includes(state.state);
  const retry = $("retryRead");
  if (failed) {
    retry.textContent = "Retry";
  } else {
    retry.replaceChildren(
      svg("svg", { class: "app-shell-icon app-refresh-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
        svg("path", { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8" }),
        svg("path", { d: "M21 3v5h-5" }),
      ),
    );
  }
  retry.classList.toggle("icon-btn", !failed);
  retry.title = failed ? "" : "Refresh";
  if (failed) retry.removeAttribute("aria-label");
  else retry.setAttribute("aria-label", "Refresh");
  $("feedStateHint").textContent = read.refreshFailed ? "Showing the last successful read." : FEED_HINT[state.state] || "";
  block.hidden = state.state === "ready";
  if (view.tab === "all") renderNotificationBadge(payload?.unread_count);
  const markAll = $("markAllRead");
  markAll.hidden = !personalFeed() || !(scopedUpdates ? payload?.unread_count : unreadUpdateIds().length);
  if (scopedUpdates) markAll.disabled = Boolean(commandState[markAllOperation(view.tab)]);
  const unread = unreadLine(payload);
  $("unreadLine").textContent = unread;
  announceFeed(state.sentence || unread);
  if (payload?.filings) {
    paintList(
      $("feedList"),
      rowsByDay(
        payload.filings.map((row) => ({ ...row, at: row.filed_at })),
        (rows) => rows.map(filingRow),
      ),
    );
  } else if (payload?.changes) {
    paintList(
      $("feedList"),
      rowsByDay(changeRows(payload.changes, savedZone()), (rows) => rows.map((row) => changeRow([row], true))),
    );
  } else {
    const cards = unreadCards(notificationCards(payload, undefined, savedZone()), view.unreadOnly);
    paintList(
      $("feedList"),
      rowsByDay(cards, (rows) => rows.map(notificationRow)),
    );
  }
  $("unreadOnly").hidden = !personalFeed() && !attentionTier(view.tab);
  $("unreadOnly").setAttribute("aria-pressed", String(view.unreadOnly));
  $("filingControls").hidden = view.tab !== "filings";
  $("filingDay").value = view.day ?? "";
  $("filingCount").textContent = payload?.filings ? `${payload.checked_count} of ${payload.total_count} checked` : "";
  $("feedMore").hidden = !payload?.next_before;
  $("feedMore").disabled = Boolean(read.loadingMore);
  $("feedMoreState").textContent = read.moreFailed ? "Couldn’t load more updates." : "";
  for (const button of tabButtons) {
    const tab = button.dataset.updatesTab;
    button.setAttribute("aria-pressed", String(tab === view.tab));
    const count = button.querySelector("[data-scope-count]");
    if (count) count.textContent = scopeCounts.get(tab) ? ` ${scopeCounts.get(tab)} unread` : "";
  }
  const banner = $("quietNowBanner");
  const sentence = quietNowBanner(payload, view.preference.payload);
  banner.textContent = sentence || "";
  banner.setAttribute("data-quiet", sentence ? "now" : "off");
  banner.hidden = !sentence;
  renderEmpty();
}

/**
 * The preference panel. The fields are painted from the ANSWER and never from
 * what was typed: a save that landed shows what the record layer now holds, and
 * a save that was refused shows what it still holds. While a save is in flight
 * the form is disabled, because a second save would carry the same stale
 * version and earn a conflict this page could have prevented.
 */
function renderPreference() {
  if (updatesPage) return;
  const read = view.preference;
  const model = preferenceModel();
  const state = preferenceState(read, model);
  const block = $("prefState");
  block.setAttribute("data-state", state.state);
  $("prefStateTitle").textContent = state.sentence || "";
  block.hidden = state.state === "ready";
  $("retryPreference").hidden = state.state === "ready" || state.state === "loading";
  $("prefSummary").textContent = preferenceSummary(model);
  $("prefSummary").hidden = !model;
  $("prefClear").hidden = !model?.quietHoursSet;
  const form = $("prefForm");
  form.hidden = !model && !dirty;
  form.setAttribute("data-disabled", String(saving));
  const retained = commandState[PREFERENCE_OPERATION_KEY];
  $("sweepSchedule").hidden = !model?.sweepTimes;
  for (const id of ["deviceOptIn", "quietStart", "quietEnd", "sweepTimes", "prefSave", "prefClear"]) {
    const field = $(id);
    if (field) field.disabled = saving || !model || (Boolean(retained) && id !== "prefSave");
  }
  $("prefSave").textContent = retained ? "Check outcome" : "Save preferences";
  if (!model || dirty) return;
  $("deviceOptIn").checked = model.deviceOptIn;
  $("quietStart").value = preferenceTimeLabel(model.start);
  $("quietEnd").value = preferenceTimeLabel(model.end);
  $("sweepTimes").value = model.sweepTimes?.join(", ") ?? "";
}

const recordName = (row, className = "") =>
  row.link?.href
    ? el("a", { class: className, href: row.link.href ?? "" }, String(row.subject ?? ""))
    : el("span", { class: className }, String(row.subject ?? ""));

/** One change led by its record and action, or a run of the same change folded into one row that lists its records. */
function changeRow(group, beside = false) {
  const [row] = group;
  const many = group.length > 1;
  return updateRow({
    key: `activity:${group.at(-1).id}`,
    source:
      beside && row.link?.href && recordPanel?.canOpen("partner_change", row.id, row.link.href)
        ? "partner_change"
        : null,
    attrs: { "data-priority": "ordinary" },
    lead: many ? "" : [recordName(row, "row-lead"), el("span", { class: "row-sep" }, " · ")],
    title: many ? `${group.length} records · ${row.verb}` : row.verb,
    detail: row.actor,
    meta: el("span", { class: "row-clock" }, String(row.clock ?? "" ?? "")),
    more: many
      ? el("ul", { class: "fold-list" },
          group.map((one) =>
            el("li", null,
              recordName(one),
              el("span", { class: "row-clock" }, String(one.clock ?? "")),
              recordDetails(one.details),
            ),
          ),
        )
      : recordDetails(row.details),
  });
}

/** A run of the assistant's work is one line that opens, in place, to each of its changes as its own row. */
function activityGroupRow(group) {
  const line = assistantRunLine(group);
  if (!line) return changeRow(group);
  return updateRow({
    key: `activity:run:${group.at(-1).id}`,
    attrs: { "data-priority": "ordinary" },
    title: line,
    detail: groupRecords(group),
    meta: el("span", { class: "row-clock" }, String(group[0].clock ?? "" ?? "")),
    more: el("ul", { class: "run-list" },
      group.map((row) => changeRow([row])),
    ),
  });
}

const activityRowsOf = (payload) => payload?.changes ? changeRows(payload.changes, savedZone()) : activityRows(payload?.events, savedZone());

const NOTHING_YET = "No updates yet";

/** Each empty list says so in one line, and when both are empty the page says it once. */
function renderEmpty() {
  const feed = currentFeedState();
  const activity = view.activity;
  const both = view.tab === "all" && !view.unreadOnly && feed.state === "empty" && activity.state === "read" && !activity.refreshFailed && !activityRowsOf(activity.payload).length;
  $("feedStateTitle").textContent = both ? NOTHING_YET : feed.sentence || "";
  if (both) announceFeed(NOTHING_YET);
  // The old change feed retires when Deals reads move to the engine before its saves do.
  $("activityBlock").hidden = view.tab !== "all" || both || activity.state === "retired" || activity.state === "pending";
}

function renderActivity() {
  const read = view.activity;
  const payload = read.state === "read" ? read.payload : null;
  const rows = activityRowsOf(payload);
  $("activityState").hidden = read.state === "pending" || (Boolean(payload) && !read.refreshFailed);
  $("retryActivity").hidden = source === sources.fixture;
  const more = $("activityMore");
  more.hidden = payload?.cursor?.kind !== "more";
  more.disabled = read.loadingMore === true;
  more.textContent = read.moreFailed === "invalid_fields" ? "Reload activity" : read.moreFailed ? "Retry" : "Show more";
  $("activityMoreState").textContent = read.moreFailed ? "Couldn't load more" : "";
  paintList(
    $("activityList"),
    rows.length
      ? rowsByDay(rows, (dayRows) => foldChanges(dayRows).map(activityGroupRow))
      : payload
        ? el("li", { class: "update-row empty-row" }, el("h3", { class: "row-title" }, "No recent activity"))
        : "",
  );
  renderEmpty();
}

function render() {
  if (updatesPage) {
    renderFeed();
    renderActivity();
  }
  renderPreference();
}

/* --------------------------------------------------------------------- reading */

/**
 * One read, settled on its own. A failure is classified from its STATUS and its
 * CODE, which is what tells a decision apart from a silence; the server's own
 * text is never carried into the sentence a person reads.
 */
function mergeFeed(prior, page) {
  const field = page.changes ? "changes" : "updates";
  return { ...page, [field]: uniqueChanges([...(prior?.[field] ?? []), ...page[field]]) };
}

async function takeFeed({ more = false, keepExtent = false, restoreExtent = 0 } = {}) {
  const prior = view.feed;
  const before = more ? prior.payload?.next_before : null;
  if (more && (!before || prior.loadingMore)) return;
  const pending = prior.state === "read"
    ? { ...prior, loadingMore: more }
    : { state: "pending" };
  view.feed = pending;
  const { tab, unreadOnly, day } = view;
  renderFeed();
  try {
    let payload = scopedUpdates ? await readScope(tab, unreadOnly, day, before) : await source.feed();
    if (view.feed !== pending) return;
    if (source === sources.fixture && !validFeedPayload(payload)) throw new Error("Invalid notification feed");
    if (more) {
      if (payload.next_before === before) throw new Error("Updates cursor did not advance");
      payload = mergeFeed(prior.payload, payload);
    }
    if ((keepExtent || restoreExtent) && payload.next_before) {
      const field = payload.changes ? "changes" : "updates";
      const takePage = createPageBudget();
      // eslint-disable-next-line no-restricted-syntax -- The shared read budget stops after at most 100 pages.
      while (payload.next_before && payload[field].length < Math.max(restoreExtent, prior.payload?.[field]?.length ?? 0)) {
        takePage();
        const cursor = payload.next_before;
        const page = await readScope(tab, unreadOnly, day, cursor);
        if (view.feed !== pending) return;
        if (page.next_before === cursor) throw new Error("Updates cursor did not advance");
        payload = mergeFeed(payload, page);
      }
    }
    if (personalTab(tab)) scopeCounts.set(tab, payload.unread_count);
    view.feed = { state: "read", payload, observed_at: new Date().toISOString() };
  } catch (error) {
    if (view.feed !== pending) return;
    view.feed = more ? { ...prior, loadingMore: false, moreFailed: true }
      : (attentionTier(tab) || tab === "quiet") && prior.state === "read" && error?.status !== 401 && error?.status !== 403
        ? { ...prior, refreshFailed: true } : classifyReadFailure(error);
  }
  renderFeed();
}

function syncScope(url) {
  const query = url.searchParams;
  const tab = tabButtons.some(button => (!button.hasAttribute("data-attention-tab") || attentionAvailable) && button.dataset.updatesTab === query.get("updates")) ? query.get("updates") : "all";
  const unreadOnly = tab !== "quiet" && query.get("unread_only") === "true";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(query.get("day") ?? "") ? query.get("day") : businessDay();
  if (tab === view.tab && unreadOnly === view.unreadOnly && day === view.day) return;
  Object.assign(view, { tab, unreadOnly, day, feed: { state: "pending" } });
  $("filingStatus").textContent = "";
  if (!$("updatesTabs").hidden) void takeFeed();
}

function selectScope(tab, unreadOnly = view.unreadOnly, day = view.day) {
  const url = new URL(location.href);
  for (const key of ["updates", "unread_only", "day", "beside", "beside-source", "beside-item"]) url.searchParams.delete(key);
  if (tab !== "all") url.searchParams.set("updates", tab);
  if (unreadOnly) url.searchParams.set("unread_only", "true");
  if (tab === "filings") url.searchParams.set("day", day);
  if (recordPanel) void recordPanel.visit(url);
  else {
    history.replaceState(history.state, "", url);
    syncScope(url);
  }
}

/**
 * The preference read. It passes NOTHING: the verb declares zero properties,
 * and the client method takes no arguments, so there is no place an actor, a
 * tenant or a filter could be introduced here.
 */
async function takePreference() {
  const sequence = ++preferenceSequence;
  if (view.preference.state !== "read" || (dirty && draftBaseVersion === null)) {
    view.preference = { state: "pending" };
    renderPreference();
  }
  try {
    const payload = await source.preference();
    if (preferenceSequence !== sequence) return;
    view.preference = { state: "read", payload, observed_at: new Date().toISOString() };
    if (!preferenceModel()) throw new Error("Preferences unavailable");
    if (scopedUpdates && !attentionAvailable && preferenceModel()?.sweepTimes) {
      attentionAvailable = true;
      for (const button of tabButtons) if (button.hasAttribute("data-attention-tab")) button.hidden = false;
      syncScope(new URL(location.href));
    }
    if (dirty) {
      const version = preferenceModel().version;
      if (draftBaseVersion === null) draftBaseVersion = version;
      else if (version !== draftBaseVersion) {
        showPreferenceMessage("Preferences changed while you were editing. Save will check your earlier version before changing anything.");
      }
    }
  } catch (error) {
    if (preferenceSequence !== sequence) return;
    view.preference = classifyPreferenceReadFailure(error);
  }
  render();
}

async function takeChanges() {
  const sequence = view.sequence;
  const shown = new Set(view.activity.payload?.changes.map((row) => row.id));
  const newer = [];
  let before = null;
  const takePage = createPageBudget();
  try {
    // eslint-disable-next-line no-restricted-syntax -- takePage checks the budget before each read, with a max of 100 pages per refresh.
    do {
      takePage();
      const page = await readChanges(before);
      if (view.sequence !== sequence) return;
      before = page.cursor.before ?? null;
      const overlap = page.changes.findIndex((row) => shown.has(row.id));
      newer.push(...(overlap < 0 ? page.changes : page.changes.slice(0, overlap)));
      if (overlap >= 0) break;
    } while (shown.size && before);
    const current = view.activity.payload;
    const changes = uniqueChanges([...newer, ...(current?.changes ?? [])]);
    view.activity = {
      ...view.activity,
      state: "read", observed_at: new Date().toISOString(), refreshFailed: false,
      payload: { changes, cursor: shown.size ? current.cursor : before ? { kind: "more", before } : { kind: "end" } },
    };
  } catch {
    if (view.sequence !== sequence) return;
    view.activity = view.activity.state === "read" ? { ...view.activity, refreshFailed: true } : { state: "unknown" };
  }
  renderActivity();
}

async function readChanges(before) {
  const page = await client.updateChanges(before);
  if (before && page.cursor.before === before) throw new Error("Who did what unavailable");
  return page;
}

function uniqueChanges(changes) {
  return [...new Map(changes.map((row) => [row.id, row])).values()];
}

async function takeMoreChanges() {
  const before = view.activity.payload?.cursor?.before;
  if (!before || view.activity.loadingMore) return;
  if (view.activity.moreFailed === "invalid_fields") {
    view.activity = { state: "pending" };
    return takeChanges();
  }
  view.activity = { ...view.activity, loadingMore: true, moreFailed: false };
  renderActivity();
  try {
    const page = await readChanges(before);
    const changes = uniqueChanges([...view.activity.payload.changes, ...page.changes]);
    view.activity = {
      state: "read", observed_at: new Date().toISOString(),
      payload: { changes, cursor: page.cursor },
    };
  } catch (error) {
    view.activity = { ...view.activity, loadingMore: false, moreFailed: updateFailure(error).kind };
  }
  renderActivity();
}

async function takeActivity() {
  if (source === sources.engine) return takeChanges();
  const sequence = view.sequence;
  try {
    let cursor = view.activity?.payload?.cursor || null;
    let events = view.activity?.payload?.events || [];
    const seen = new Set();
    let payload;
    const takePage = createPageBudget();
    // eslint-disable-next-line no-restricted-syntax -- Feed pagination consumes takePage before each read; a max of 100 pages per refresh.
    do {
      takePage();
      payload = await client.getChanges(cursor);
      if (view.sequence !== sequence) return;
      if (payload === null) {
        view.activity = { state: "retired" };
        renderActivity();
        return;
      }
      if (!Array.isArray(payload?.events) || typeof payload.cursor !== "string" || payload.ok === false) throw new Error("Activity page unavailable.");
      const rows = payload.events;
      if (rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("Activity event unavailable.");
      events = [...events, ...rows].slice(-12);
      if (!rows.length) break;
      if (!payload.cursor || payload.cursor === cursor || seen.has(payload.cursor)) throw new Error("Activity cursor did not advance.");
      seen.add(payload.cursor);
      cursor = payload.cursor;
    } while (true);
    view.activity = { state: "read", payload: { ...payload, cursor: cursor || payload.cursor, events }, observed_at: new Date().toISOString() };
  } catch {
    if (view.sequence !== sequence) return;
    view.activity = { state: "unknown" };
  }
  render();
}

async function load() {
  ++view.sequence;
  await Promise.all(updatesPage ? [takeFeed({ keepExtent: true }), takeActivity(), takePreference()] : [takePreference()]);
}

/* --------------------------------------------------------------------- writing */

async function dispatch(operationKey, args, summary, kind = "read") {
  const feedAtDispatch = view.feed;
  let failure;
  const result = await performCommand({
    operationKey,
    args,
    getState: () => commandState,
    setState: (next) => { commandState = next; },
    newKey: uuidv4,
    call: async (request) => {
      try {
        if (kind === "all") {
          const receipt = await engineWrite(`${FEED_PATH}/read-all`, request);
          if (receipt?.ok !== true || !Number.isFinite(Date.parse(receipt.cutoff)) ||
              !Number.isSafeInteger(receipt.marked_count) || receipt.marked_count < 0) throw Error("Invalid read receipt");
          return receipt;
        }
        if (kind === "ask") {
          const receipt = await engineWrite(`/api/engine/home/partner-asks/${args.id}/read`, { idempotency_key: request.idempotency_key });
          if (receipt?.notice_id !== args.id || !Number.isFinite(Date.parse(receipt.first_read_at))) throw Error("Invalid ask receipt");
          return { ok: true };
        }
        return await source.markRead(request);
      }
      catch (error) { failure = updateFailure(error); throw error; }
    },
  });
  operations.set(operationKey, { args, summary, kind });
  dock.record(operationKey, {
    summary, status: result.status, reason: result.message || null, canDispatch: failure?.kind !== "missing",
    // eslint-disable-next-line no-restricted-syntax -- The dock only retries on a click.
    retry: result.retry, undo: false, request: result.request,
  });
  if (result.message) announceFeed(result.message);
  if (source === sources.fixture) {
    if (result.status === "ok") await load();
    return;
  }
  if (kind !== "read" && (result.status === "ok" || failure?.kind === "missing")) {
    if (kind === "all") {
      if (args.tab) scopeCounts.delete(args.tab);
      else scopeCounts.clear();
    }
    await takeFeed({ keepExtent: true });
    if (view.tab !== "all") await refreshGlobalBadge();
  } else if (failure?.kind === "missing") {
    await takeFeed({ keepExtent: true });
  } else if (result.status === "ok") {
    const { readTimes, unread_count } = result.response;
    const payload = view.feed.payload;
    if (!payload?.updates) return refreshGlobalBadge();
    const needsFreshCount = result.replayed || view.feed !== feedAtDispatch;
    const updates = payload.updates.map((row) => row.reading.kind === "unread" && readTimes.has(row.id)
      ? { ...row, reading: { kind: "read", at: readTimes.get(row.id) } }
      : row);
    view.feed = {
      state: "read",
      payload: { ...payload, updates, unread_count: needsFreshCount || view.tab !== "all" ? payload.unread_count : unread_count },
      observed_at: needsFreshCount ? view.feed.observed_at : new Date().toISOString(),
    };
    if (needsFreshCount || view.tab !== "all") await takeFeed({ keepExtent: true });
    else renderFeed();
    if (view.tab !== "all") await refreshGlobalBadge();
  }
}

function sendRead(operationKey, args, summary, kind) {
  const send = () => dispatch(operationKey, args, summary, kind);
  if (source === sources.fixture) return send();
  readWrites = readWrites.then(send, send);
}

const unreadUpdateIds = () => (view.feed.payload?.updates ?? [])
  .filter((row) => row.reading.kind === "unread").map((row) => row.id);

const markAllOperation = tab => `updates:mark-all:${tab}`;

async function refreshGlobalBadge() {
  try { renderNotificationBadge((await client.updatesCount()).unread_count); }
  catch (error) { reportUpdatesFailure("refresh unread badge", error); }
}

function markAllUpdates() {
  if (!scopedUpdates) return markUpdates(unreadUpdateIds(), "updates:mark-all");
  if (!personalFeed() || !view.feed.payload?.unread_count) return;
  const operationKey = markAllOperation(view.tab);
  if (commandState[operationKey]) return;
  const summary = "Mark all updates as read";
  dock.record(operationKey, { summary, status: "sending", undo: false });
  sendRead(operationKey, personalTab(view.tab) ? { tab: view.tab } : {}, summary, "all");
}

async function checkFiling(button) {
  const id = button.dataset.filingCheck;
  const day = view.day;
  if (checkingFilings.has(id) || !view.feed.payload?.filings?.some(row => row.change_id === id && !row.checked_at)) return;
  checkingFilings.add(id);
  button.disabled = true;
  $("filingStatus").textContent = "";
  try {
    const receipt = await engineWrite(`${FEED_PATH}/filings/${id}/check`);
    if (receipt?.change_id !== id || !Number.isFinite(Date.parse(receipt.checked_at))) throw Error("Invalid filing receipt");
    if (view.tab === "filings" && view.day === day) await takeFeed();
  } catch (error) {
    if (view.tab === "filings" && view.day === day) {
      if (error.status === 404) await takeFeed();
      $("filingStatus").textContent = "Couldn’t confirm the filing check.";
    }
  } finally {
    checkingFilings.delete(id);
    const current = $("feedList").querySelector(`[data-filing-check="${CSS.escape(id)}"]`);
    if (current) current.disabled = false;
  }
}

function markUpdates(ids, operationKey) {
  if (!ids.length || commandState[operationKey]) return;
  const summary = ids.length === 1 ? "Mark update as read" : "Mark updates as read";
  dock.record(operationKey, { summary, status: "sending", undo: false });
  sendRead(operationKey, { update_ids: ids }, summary);
}

function acknowledge(id) {
  const built = acknowledgeArgs(id);
  if (!built.ok) {
    announceFeed(built.message);
    return;
  }
  const operationKey = acknowledgeOperationKey(id);
  const summary = "Acknowledge notification";
  dock.record(operationKey, { summary, status: "sending", undo: false });
  sendRead(operationKey, built.args, summary);
}

/* --------------------------------------------------- the preference write */

/**
 * One save. The arguments are built from the form and from the LAST READ's
 * version; a refusal is rendered by the record layer's own reason id, and a
 * `version_conflict` re-reads before it says anything, so the sentence a person
 * reads is true about the values now on screen.
 */
async function savePreference(form) {
  const origin = document.activeElement;
  const heldFocus = origin instanceof HTMLElement && $("prefForm").contains(origin) ? origin : null;
  try {
    return await sendPreference(form);
  } finally {
    // The save disables the form and Clear hides when it lands, and either drops focus to the page.
    if (heldFocus && document.activeElement === document.body) [heldFocus, $("quietStart"), $("prefSave")].find((el) => el.isConnected && !el.hidden && !el.disabled)?.focus();
  }
}

async function sendPreference(form) {
  if (saving) return;
  const model = preferenceModel();
  const retained = commandState[PREFERENCE_OPERATION_KEY];
  const built = retained ? { ok: true, args: retained.request } : source.preferenceArgs(form, preferenceSaveView(model, draftBaseVersion));
  for (const id of Object.values(preferenceInputs)) {
    const input = $(id);
    input.removeAttribute("aria-invalid");
    if (id === "quietStart" || id === "quietEnd") input.setAttribute("aria-describedby", "quietHoursHint");
  }
  if (!built.ok) {
    const invalidFields = built.fields ?? (built.field ? [built.field] : []);
    for (const field of invalidFields) {
      const id = preferenceInputs[field];
      if (!id) continue;
      const input = $(id);
      input.setAttribute("aria-invalid", "true");
      if (id === "quietStart" || id === "quietEnd") input.setAttribute("aria-describedby", "quietHoursHint prefMessage");
    }
    showPreferenceMessage(built.message);
    return built;
  }
  saving = true;
  showPreferenceMessage("");
  renderPreference();
  if (source === sources.fixture && !retained) {
    try {
      const payload = await source.preference(), current = preferenceView(payload);
      if (!current) throw new Error("Preferences unavailable");
      view.preference = { state: "read", payload, observed_at: new Date().toISOString() };
      if (current.version !== built.args.base_version) {
        // Current saved values appear in the summary beside the held draft.
        // The next deliberate save reviews this version and reads again.
        dirty = true; draftBaseVersion = current.version; saving = false;
        renderPreference();
        showPreferenceMessage("Preferences changed. Review the current saved preferences above and your kept draft before saving again.");
        return;
      }
    } catch {
      saving = false; renderPreference();
      showPreferenceMessage("Preferences not sent. Their current version could not be verified.");
      return;
    }
  }
  const summary = form.clear_quiet_hours === true
    ? "Clear quiet hours"
    : "Save notification preferences";
  dock.record(PREFERENCE_OPERATION_KEY, { summary, status: "sending", undo: false });
  let failure;
  const result = await performCommand({
    operationKey: PREFERENCE_OPERATION_KEY,
    args: built.args,
    getState: () => commandState,
    setState: (next) => { commandState = next; },
    newKey: uuidv4,
    call: async (request) => {
      try { return await source.savePreference(request); }
      catch (error) { failure = updateFailure(error); throw error; }
    },
  });
  saving = false;
  let sentence = result.message || null;
  if (result.status === "refused" || result.status === "conflict") {
    // The kernel classifies `version_conflict` as a CONFLICT and every other
    // reason id as a REFUSAL, and both are settled answers that saved nothing,
    // so both are rendered by the record layer's own name for them.
    const refusal = classifyPreferenceFailure(result);
    sentence = refusal.message;
    if (failure?.kind === "invalid_fields") {
      for (const field of failure.fields) {
        if (Object.hasOwn(preferenceInputs, field)) $(preferenceInputs[field]).setAttribute("aria-invalid", "true");
      }
      sentence = "Check the highlighted fields and save again.";
    }
    // A conflict is not retried. Show the current saved values beside the
    // unsaved fields so the person can review both before another save.
    if (failure?.kind === "conflict" || (source === sources.fixture && refusal.conflict)) {
      dirty = true;
      draftBaseVersion = null;
      sentence = `${sentence} Your draft is kept. Review the current saved preferences above before saving again.`;
      showPreferenceMessage(sentence);
      await takePreference();
    }
  }
  dock.record(PREFERENCE_OPERATION_KEY, {
    // eslint-disable-next-line no-restricted-syntax -- Only an explicit save or retry dispatches preferences; the receipt flag schedules no attempts.
    summary, status: result.status, reason: sentence, retry: result.retry, undo: false,
    request: result.request,
  });
  if (result.status === "ok") {
    dirty = false;
    draftBaseVersion = null;
    sentence = sentence || "Saved";
  }
  showPreferenceMessage(sentence || "");
  if (result.status === "ok") {
    if (source === sources.engine) {
      const preference = result.response.preference;
      if (preference.version >= (preferenceModel()?.version ?? 0)) {
        ++preferenceSequence;
        view.preference = { state: "read", payload: preference, observed_at: new Date().toISOString() };
      }
    } else await load();
  }
  renderPreference();
  return result;
}

/** What the four controls currently say, read once, at submit time. */
const formValues = () => ({
  device_opt_in: $("deviceOptIn").checked,
  quiet_hours_start: $("quietStart").value,
  quiet_hours_end: $("quietEnd").value,
  sweep_times: $("sweepTimes").value,
});

function mountDock() {
  const root = $("receiptDock");
  if (!root) return;
  const resend = (operationKey) => {
    if (operationKey === PREFERENCE_OPERATION_KEY) return savePreference(formValues());
    const entry = operations.get(operationKey);
    if (entry) sendRead(operationKey, entry.args, entry.summary, entry.kind);
  };
  dock = createCommandDock({
    root,
    onDispatch: resend,
    onReconcile: resend,
    onUndo: null,
  });
  dock.mount();
}

/* ------------------------------------------------------------------------ boot */

function mountOpeningPageSetting() {
  const select = $("openingPage");
  if (!select) return;
  const key = "dealroom-open-on";
  const message = $("openingPageMessage");
  let saved = select.value;
  try {
    const stored = localStorage.getItem(key);
    if (Array.from(select.options).some(option => option.value === stored)) saved = stored;
  } catch {
    message.textContent = "Couldn’t read the opening page on this device.";
  }
  select.value = saved;
  select.disabled = false;
  select.addEventListener("change", () => {
    try {
      localStorage.setItem(key, select.value);
      saved = select.value;
      message.textContent = "";
    } catch {
      select.value = saved;
      message.textContent = "Couldn’t save on this device.";
    }
  });
}

async function boot() {
  mountPrefs();
  mountOpeningPageSetting();

  mountDock();
  const location = globalThis.location || { hostname: "", search: "" };
  const params = new URLSearchParams(location.search || "");
  view.after = params.get("after") || null;
  $("retryRead")?.addEventListener("click", () => load());
  $("retryPreference")?.addEventListener("click", () => takePreference());
  $("retryActivity")?.addEventListener("click", () => takeActivity());
  $("unreadOnly")?.addEventListener("click", () => {
    if (scopedUpdates) selectScope(view.tab, !view.unreadOnly);
    else {
      view.unreadOnly = !view.unreadOnly;
      renderFeed();
    }
  });
  $("markAllRead")?.addEventListener("click", markAllUpdates);
  $("feedMore")?.addEventListener("click", () => takeFeed({ more: true }));
  $("filingDay")?.addEventListener("change", event => { if (event.target.value) selectScope("filings", view.unreadOnly, event.target.value); });
  for (const button of tabButtons) button.addEventListener("click", () => {
    if (button.dataset.updatesTab !== view.tab || $("updateRecord").open) selectScope(button.dataset.updatesTab);
  });
  // Chrome leaves a view half past the edge of the shell's sideways bar when Tab reaches it, clipping its ring.
  $("updatesTabs")?.addEventListener("focusin", (event) => event.target.scrollIntoView({ block: "nearest", inline: "nearest" }));
  $("activityMore")?.addEventListener("click", () => takeMoreChanges());
  $("prefForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    savePreference(formValues());
  });
  $("prefForm")?.addEventListener("input", (event) => {
    event.target.removeAttribute("aria-invalid");
    if (event.target.id === "quietStart" || event.target.id === "quietEnd") {
      for (const id of ["quietStart", "quietEnd"]) {
        const input = $(id);
        input?.removeAttribute("aria-invalid");
        input?.setAttribute("aria-describedby", "quietHoursHint");
      }
    }
    if (!dirty) draftBaseVersion = view.preference.state === "read"
      ? preferenceModel()?.version ?? null
      : null;
    dirty = true;
  });
  $("prefClear")?.addEventListener("click", () => {
    savePreference({ clear_quiet_hours: true });
  });
  $("feedList")?.addEventListener("click", (event) => {
    const check = event.target.closest?.("[data-filing-check]");
    if (check) return checkFiling(check);
    if (onRowClick(event)) return;
    const target = event.target instanceof Element ? event.target.closest("[data-ack], [data-open-unread], [data-mark-read]") : null;
    if (!target) return;
    const read = target.dataset.openUnread ?? target.dataset.markRead;
    const operationKey = acknowledgeOperationKey(read);
    if (read && target.closest("[data-update-kind='partner_ask']")) {
      if (commandState[operationKey]) return;
      dock.record(operationKey, { summary: "Mark ask as read", status: "sending", undo: false });
      sendRead(operationKey, { id: read }, "Mark ask as read", "ask");
    } else if (read) markUpdates([read], operationKey);
    else acknowledge(target.dataset.ack);
  });
  $("activityList")?.addEventListener("click", onRowClick);
  const boot_ = resolveDealroomBoot(location);
  const docLink = $("docLinkSettings");
  const session = privateSession();
  const dateReminders = $("dateReminderSettings");
  if (dateReminders && session && document.documentElement.dataset.partnerSignIn === "engine") {
    void session.verify().then(async (identity) => {
      if (session.revoked || !session.engineSignIn) return;
      const { mountDateReminderSettings } = await import("./ui-date-reminder-settings.generated.js");
      if (session.revoked || !session.engineSignIn) return;
      const partnerName = identity?.actor?.slug === "joe" ? "Joe" : identity?.actor?.slug === "dell" ? "Dell" : undefined;
      const view = mountDateReminderSettings(dateReminders, {
        request: (path, init) => session.fetch(path, init, { recheckForbidden: init?.method === "POST" }),
        ...(partnerName ? { partnerName } : {}),
      });
      window.addEventListener("doctorcre-session-invalidated", view.dispose, { once: true });
    }).catch(() => {
      if (!session.revoked && session.engineSignIn) dateReminders.textContent = "Couldn't load date reminder settings.";
    });
  }
  const signIns = $("signIns");
  if (signIns && session && document.documentElement.dataset.partnerSignIn === "engine") {
    void import("./ui-sign-ins.generated.js").then(({ mountSignIns }) => {
      if (session.revoked) return;
      const view = mountSignIns(signIns, {
        request: (path, init) => session.fetch(path, init, { recheckForbidden: init?.method === "POST" }),
        signOutCurrent(event) {
          const button = $("accountSignOut");
          const avatar = $("selfAvatar");
          if (!button || button.disabled) return;
          event.stopPropagation();
          if ($("accountMenu")?.hidden) avatar?.click();
          button.focus();
          button.click();
        },
      });
      window.addEventListener("doctorcre-session-invalidated", view.dispose, { once: true });
    }).catch(() => {
      if (!session.revoked) signIns.textContent = "Couldn't load sign-ins.";
    });
  }
  const claudeConnections = $("claudeConnections");
  if (claudeConnections && session && document.documentElement.dataset.partnerSignIn === "engine") {
    void import("./ui-own-claude.generated.js").then(({ mountClaudeConnections }) => {
      if (session.revoked) return;
      const view = mountClaudeConnections(claudeConnections, {
        request: (path, init) => session.fetch(path, init, { recheckForbidden: init?.method === "POST" }),
      });
      window.addEventListener("doctorcre-session-invalidated", view.dispose, { once: true });
    }).catch(() => {
      if (!session.revoked) claudeConnections.textContent = "Couldn't load Claude connections.";
    });
  }
  if (docLink && session) {
    void session.verify().then(async () => {
      if (!session.engineSignIn) return;
      const { mountDocLinkSettings } = await import("./ui-doc-link-settings.generated.js");
      if (session.engineSignIn) mountDocLinkSettings(docLink, sessionFetch);
    }).catch(() => {
      if (session.engineSignIn) docLink.textContent = "Couldn't load Doc link settings.";
    });
  }
  const outage = params.get("outage");
  source = boot_.mode === "live" ? sources.engine : sources.fixture;
  client = boot_.mode === "live"
    ? createLiveClient()
    : await (await import("./fixture-client.js")).createFixtureClient({ ...boot_.options, ...(outage ? { outage } : {}) });
  scopedUpdates = updatesPage && source === sources.engine && boot_.mode === "live";
  let restoredFeed = null;
  if (scopedUpdates) {
    syncScope(new URL(location.href));
    try {
      const identity = await session?.verify();
      if (identity && !session.revoked) {
        const { mountUpdatesPanel } = await import("./ui-updates-side-panel.generated.js");
        if (!session.revoked) recordPanel = mountUpdatesPanel({
          partner: identity.actor.slug,
          request: engineRequest,
          visitRequest: sessionFetch,
          renderHost: syncScope,
          restoreExtent: extent => {
            const task = takeFeed({ restoreExtent: extent });
            restoredFeed = task;
            return task;
          },
          onSessionEnd: callback => window.addEventListener("doctorcre-session-invalidated", callback, { once: true }),
          refresh: () => takeFeed({ keepExtent: true }),
        });
      }
    } catch (error) {
      if (!session?.revoked) reportUpdatesFailure("open record panel", error);
    }
    $("updatesTabs").hidden = false;
  }
  if (!updatesPage) mountNotificationBadge(client);
  else if (view.tab !== "all") void refreshGlobalBadge();
  mountAutoRefresh({ document, window: globalThis.window, refresh: load });
  if (restoredFeed) {
    ++view.sequence;
    await Promise.all([restoredFeed, takeActivity(), takePreference()]);
  } else await load();
}

boot();

export { view };
