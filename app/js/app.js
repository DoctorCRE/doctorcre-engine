import { domElements, domChildren as childNodes, paintChangedChildren } from "./navigation.js";
import { mountDealRoomForm } from './ui-deal-room-forms.generated.js';
import { mountDealDate } from './ui-deal-overview-side.generated.js';
import { bindNoteBullets } from './ui-note-bullets.generated.js';
import { nameMatchDetails } from './ui-name-match.generated.js';
import { mountDealRoomBoard } from './ui-board.generated.js';
import { mountDealRoomAgenda } from './ui-agenda.generated.js';
import { dealStepVersion, nationalMarketLabel, partnerDealStep } from './local-deals-model.js';
import { businessDay } from './business-date.js';
import { daysBetween, toDay } from './calendar-model.js';
import { formatCalendarDate } from './visual-system.js';
import { automaticPhaseReceipt, dealDueDate, dealItemRows, dealLastCaption, dealNextCaption, renderEndedDealList } from './deal-items.js';
import { dealTypeLabel, fetchRead } from './live-client.js';
import { attentionReason, requireReviewReceipt } from './deal-review-model.js';
import { showToast } from './toast.js';
import {onDialogClosed} from './dialog-lifecycle.js';
import { CLOSED_SLUG, boardColumnLabel, columnByValue, groupByColumn } from './pipeline-model.js';
import { selectDocRecord, setDocFilters, publishDocRead } from './doc-context.js';
import { createClient, PHASES, ACTOR_LABEL, phaseLabel } from './client.js';
import { dealsSaveToEngine, deploymentIdentity, resolveDealroomBoot } from './boot-mode.js';
import { uuidv4 } from './uuid.js';
import { TOUCH_LAYOUT } from './touch-layout.js';
import { createPostCallClient } from './post-call-review-client.js';
import { createCallMode, CALL_MODE_URL, CALL_MODE_HEADER } from './call-mode.js';
import {
  REVERTIBLE_FIELDS, parkingReasonLabel, ingestChangeEvents, receiptViews,
  receiptsSignature, receiptsAnnouncement, createFeedProgress, observeChangeBatch,
  performUndo, fieldLabel, readableValue,
} from './change-receipts.mjs';
import {
  createBoardSync, batchTouchesBoard, resolveCurrentRow, SYNC_STATES, HEALTH,
} from './board-sync.mjs';
import {
  cellKey, performFieldWrite, unresolvedFieldWrites, fieldWriteMessage, nextCellBase, prepareAutomaticPhaseUndo,
} from './field-write-reconciliation.mjs';
import { beginCommand, settleCommand, classifyCommandOutcome, commandMessage, pendingCommand, performCommand } from './command-feedback.mjs';
import { todayMove } from "./today-moves.mjs";
import { updatedLabel } from './auto-refresh.mjs';
import { workCardNode } from './work-card.js';
import { mountVisibilityPoll } from './visibility-poll.mjs';
import { createRetainedCommands } from './retained-commands.mjs';

const { el } = domElements();
const state = {
  client: null, selfActor: null, deals: new Map(), accounts: [], closedDeals: null, accountView: 'open',
  // Every displayed value comes from a board snapshot this coordinator applied;
  // the changes feed drives receipts, presence and capture, and asks for a new
  // snapshot, but never writes a value. See board-sync.mjs.
  boardSync: null,
  // Which applied snapshot is on screen; the account's locations read again on each new one.
  boardSnapshot: 0,
  mode: 'fixture',
  accountId: null, filter: 'active', query: '',
  changed: new Set(),
  // Per cell, the newest event this session has SEEN for it — `{id, recorded_at}`
  // — which is the base its next write will send. THREE sources and one rule:
  // the authoritative board read, which now carries each editable cell's latest
  // committed event beside its value; the changes feed; and the answer to a write
  // this board made. All of them go through noteCellBase, which only ever moves a
  // base forward, so a read that was already open when a write was confirmed
  // cannot walk it back onto the event that write superseded.
  //
  // A cell with no history has no entry, and its write correctly sends null —
  // which the record layer reads as "any prior event conflicts", and on a cell
  // with no prior event that is simply no conflict. Nothing here is invented: an
  // absent base is absent, never a guess.
  fieldBase: new Map(),
  // One entry per edited cell, and only while its write is unanswered: the
  // request as it was sent — value, base and idempotency key — so a retry is the
  // SAME operation and not a second one. Never a value store; the board's values
  // come from a snapshot. See field-write-reconciliation.mjs.
  fieldWrites: {},
  nextStepRequests: new Map(), nextStepInFlight: new Set(),
  nationalCreations: {}, nationalConfirmations: {},
  presence: [], captureSessions: [],
  confirms: [], review: null,
  // Recent changes are session memory only: bounded, never stored, and never
  // a substitute for the deal's own Change history. The feed cursor starts at
  // the beginning of the log, so nothing is shown until it reaches the present.
  receipts: [], undo: {}, feed: createFeedProgress(),
  receiptSignature: null, receiptFocus: null, receiptAnnounced: null,
  // What the unconfirmed-changes bar last drew, so a poll does not rewrite it —
  // a render memo, exactly like receiptSignature. The operations themselves live
  // in fieldWrites and nowhere else.
  pendingSignature: null,
  // The Call Mode controller (./call-mode.js) owns every piece of call state.
  callModeUi: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const today = () => new Date(new Date().toDateString());
const engineToday = () => state.boardFromEngine ? businessDay() : undefined;
const actorName = (slug) => ACTOR_LABEL[slug] || slug || 'Unassigned';
const account = () => state.accounts.find((item) => item.account_client_id === state.accountId) || null;
const automaticPhase = prepareAutomaticPhaseUndo({
  state, performCommand, newKey: uuidv4, render: renderBoardOnly, report: message => showToast(message), refreshedMessage: 'The row was refreshed.',
});

function daysFromNow(value, centralToday) {
  if (!value) return null;
  if (centralToday) {
    const day = toDay(value);
    return day ? daysBetween(centralToday, day) : null;
  }
  const baseline = today();
  baseline.setHours(12);
  return Math.round((new Date(`${value}T12:00:00`) - baseline) / 864e5);
}

function dateLabel(value, centralToday) {
  if (!value) return 'Not set';
  if (centralToday) {
    const due = dealDueDate(value, centralToday);
    return due ? `Due ${due.date}${due.late ? ` · ${due.late}` : ''}` : 'Not set';
  }
  const days = daysFromNow(value);
  const date = new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month:'short', day:'numeric' });
  if (days < 0) return `${date} · ${Math.abs(days)}d overdue`;
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `${date} · ${days}d`;
}

function relative(value) {
  if (!value) return 'not captured';
  const days = Math.round((Date.now() - new Date(value).getTime()) / 864e5);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

function isStale(deal) {
  if (!deal.last_touch) return true;
  return (Date.now() - new Date(`${deal.last_touch}T12:00:00`).getTime()) / 864e5 >= 14;
}

function reasonFor(deal) {
  if (deal.operating_state === 'parked') return parkingReasonLabel(deal.parking_reason);
  const days = daysFromNow(deal.next_date, engineToday());
  const attention = attentionReason(deal);
  if (attention) return attention;
  if (days !== null && days < 0) return `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} overdue`;
  if (!deal.next_step) return 'No next step';
  if (isStale(deal)) return deal.last_touch ? `Gone quiet ${relative(deal.last_touch)}` : 'No recent touch captured';
  if (!deal.market_agent && deal.workspace_kind === 'national_account') return 'Market agent unassigned';
  return `Ready for review · ${phaseLabel(deal.phase)}`;
}

function priority(deal) {
  const days = daysFromNow(deal.next_date, engineToday());
  return (attentionReason(deal) ? 10000 : 0) + (days !== null && days < 0 ? 7000 + Math.abs(days) : 0)
    + (!deal.next_step ? 4000 : 0) + (isStale(deal) ? 2000 : 0)
    + (deal.workspace_kind === 'national_account' && !deal.market_agent ? 1000 : 0);
}

function setSync(status) {
  const badge = $('#syncStatus');
  const label = status.state === SYNC_STATES.OFFLINE ? 'Offline'
    : status.state === SYNC_STATES.ERROR ? 'Board view error'
    : status.state === SYNC_STATES.RECONNECTING ? 'Reconnecting'
    : status.feed_health === HEALTH.FAILED ? 'Activity temporarily unavailable'
    : status.state === SYNC_STATES.READY ? '' : 'Syncing…';
  badge.classList.toggle('offline',
    [SYNC_STATES.OFFLINE, SYNC_STATES.RECONNECTING, SYNC_STATES.ERROR].includes(status.state));
  if (badge.textContent !== label) badge.textContent = label;
  badge.hidden = !label;
  const stamp = $('#nationalUpdated');
  stamp.hidden = !status.last_read_at;
  if (status.last_read_at) {
    stamp.dateTime = new Date(status.last_read_at).toISOString();
    stamp.textContent = updatedLabel(status.last_read_at);
  }
}

/**
 * A failed read leaves the previous values on screen and says so in the badge —
 * except on the very first load, where there is nothing to leave: an empty
 * board would read as "no deals", which is a different claim from "the
 * board could not be read", so that one is raised.
 */
async function loadHome() {
  const outcome = await state.boardSync.refreshBoard({ reason:'load-home' });
  if (!outcome.applied && state.boardSync.status().snapshots === 0) {
    throw outcome.error || new Error('The board did not answer.');
  }
  await pollOnce(true);
  render();
}

function applyBoardSnapshot(home) {
  if (state.accessDenied) return;
  const previousActor = state.selfActor;
  const previousSaveSwitch = Boolean(state.nextDealSaves);
  state.nextDealSaves = home.next_deal_saves === true;
  state.boardFromEngine = home.board_from_engine === true;
  state.selfActor = home.actor || state.client.selfActor || state.selfActor;
  if (previousActor !== state.selfActor || previousSaveSwitch !== state.nextDealSaves) automaticPhase.clear();
  state.deals = new Map((home.deals || []).map((deal) => [deal.id, {
    workspace_kind: deal.account_client_id ? 'national_account' : 'team', ...deal,
  }]));
  // The base for each editable cell, from the same read as the values — so the
  // FIRST edit of a session sends what the record layer actually holds instead
  // of nothing, which that layer reads as "any prior event conflicts".
  //
  // Through noteCellBase, which is forward-only, because a snapshot is not
  // always the newest thing this page knows: a read that was already open when a
  // write was confirmed carries that cell's OLDER base, and its value is being
  // held over on the row for the same reason. Taking it would walk this cell's
  // base backwards and make the next edit collide with our own committed one.
  for (const deal of state.deals.values()) {
    for (const [field, seen] of Object.entries(deal.field_base || {})) {
      noteCellBase(cellKey(deal.id, field), seen);
    }
  }
  state.accounts = home.accounts || [];
  state.closedDeals = Array.isArray(home.closed_deals) ? home.closed_deals : null;
  for (const deal of state.deals.values()) if (!deal.last_review_at) state.changed.add(deal.id);
  $('#selfAvatar').textContent = state.selfActor === 'dell' ? 'D' : state.selfActor === 'joe' ? 'J' : '?';
  document.dispatchEvent(new CustomEvent('doctorcre:partner', { detail: state.selfActor }));
}

async function pollOnce(initial = false, { force = false } = {}) {
  if (state.accessDenied) return;
  const outcome = await state.boardSync.pollChanges({ force });
  if (outcome.reason === 'disabled' && (state.boardFromEngine || state.client.changeFeedEnabled === false)) {
    if (state.client.getPendingConfirms) await loadConfirms();
    return;
  }
  // Skipped (a poll was already open) or superseded (the answer stopped being
  // current before it arrived). Neither is news and neither moves the cursor.
  if (!outcome.applied) {
    if (outcome.reason === 'read_failed') console.warn('Deal Room poll failed', outcome.error);
    return;
  }
  if (state.accessDenied) return;
  const result = outcome.changes;
  state.presence = result.presence || [];
  state.captureSessions = result.capture_sessions || [];
  renderCaptureStatus();
  const batch = result.events || [];
  state.feed = observeChangeBatch(state.feed, batch);
  // Until the cursor reaches the present, these are pages of history, not
  // news: no toast announces them and the panel stays closed.
  const announce = !initial && state.feed.caught_up;
  for (const event of batch) {
    // The base for the NEXT write to this cell. It never rewrites a write that
    // is already out and unanswered: that request is a statement about what was
    // on screen when the person acted, and replay depends on it unchanged.
    if (event.field) noteCellBase(cellKey(event.subject_id, event.field), event);
    const deal = state.deals.get(event.subject_id);
    if (!deal) continue;
    if (!deal.last_review_at || String(event.recorded_at) > String(deal.last_review_at)) state.changed.add(deal.id);
    // NO VALUE IS TAKEN FROM AN EVENT. The feed is an ascending cursor over the
    // whole log, so an early page holds values that are months old; writing them
    // onto a deal put history back on the board. What an event does is mark the
    // record as changed, name the base for the next write, and — below — ask for
    // a fresh authoritative snapshot.
    if (announce && event.actor === state.selfActor && REVERTIBLE_FIELDS.includes(event.field)) {
      showToast(`${deal.name} updated`, {eventId:event.id});
    } else if (announce && event.actor !== state.selfActor && event.field) {
      showToast(`${actorName(event.actor)} updated ${deal.name}`);
    }
  }
  // News, not history: once the cursor is current, anything about a deal — including
  // one this board has never seen, which is what a new record looks like to an
  // empty board — is a reason to re-read the board. Requests coalesce into one
  // read, so a burst of partner edits costs one refresh, not one per event.
  if (state.feed.caught_up && batchTouchesBoard(batch)) state.boardSync.requestRefresh('change-feed');
  // Same events, kept instead of discarded once the toast fades. No second
  // read: this is the batch the board just consumed.
  state.receipts = ingestChangeEvents(state.receipts, batch, {
    dealName: (dealId) => state.deals.get(dealId)?.name || null,
    actorLabel: actorName,
  });
  renderReceipts();
  if (state.client.getPendingConfirms) await loadConfirms();
  if (!userIsEditing()) renderPreservingFocus(renderBoardOnly);
}

function userIsEditing() {
  return Boolean(document.querySelector('dialog[open]') || document.activeElement?.matches('input,textarea,select'));
}

function renderPreservingFocus(paint = render) {
  const active = document.activeElement;
  const root = active?.closest('#accountGrid, #accountKanban, #stats, #emptyState, #closedDealsList');
  const attribute = ['data-account', 'data-add-account', 'data-open-deal', 'data-clear-search'].find(key => active?.hasAttribute(key));
  const selector = root && attribute ? `#${root.id} [${attribute}="${CSS.escape(active.getAttribute(attribute))}"]` : null;
  paint();
  if (selector && document.activeElement === document.body) $(selector)?.focus({ preventScroll: true });
}

function workspaceDeals() {
  let deals = [...state.deals.values()];
  if (state.query) {
    const query = state.query.toLowerCase();
    deals = deals.filter((deal) => [deal.name,deal.client_name,deal.account_name,deal.market,
      deal.market_agent,deal.next_step,deal.segment].some((value) => String(value || '').toLowerCase().includes(query)));
  } else if (state.accountId) {
    deals = deals.filter((deal) => deal.account_client_id === state.accountId);
  } else {
    deals = [];
  }
  if (state.filter === 'parked') deals = deals.filter((deal) => deal.operating_state === 'parked');
  else deals = deals.filter((deal) => (deal.operating_state || 'active') === 'active');
  if (state.filter === 'mine') deals = deals.filter((deal) => deal.owner === state.selfActor);
  if (state.filter === 'attention') deals = deals.filter((deal) => attentionReason(deal) !== null);
  if (state.filter === 'stale') deals = deals.filter(isStale);
  if (state.filter === 'missing') deals = deals.filter((deal) => !deal.next_step);
  if (state.filter === 'delta') deals = deals.filter((deal) => state.changed.has(deal.id));
  return deals.sort((a,b) => priority(b) - priority(a) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function render() {
  renderChrome();
  renderAccounts();
  renderBoardOnly();
}

function renderChrome() {
  $('#dealFilter').value = state.filter;
  const selected = account();
  const isAccountHome = !state.accountId && !state.query;
  $('#accountBack').hidden = !state.accountId;
  $('#workspaceTitle').textContent = state.query ? 'Search results' : selected?.account_name || 'National Accounts';
  $('#workspaceTitle').classList.toggle('repeats-page', isAccountHome);
  $('#stickyAddButton').hidden = !selected;
  $('#ownerButton').hidden = !selected || Boolean(state.query);
  $('#ownerButton').textContent = selected ? `Owned by ${actorName(selected.account_owner)}` : '';
  renderAgendaView();
  $('#accountGrid').hidden = Boolean(state.query);
  const showAccountViews = state.boardFromEngine && selected && !state.query;
  $('#accountDealViews').hidden = !showAccountViews;
  const closed = Boolean(showAccountViews && state.accountView === 'closed');
  $$('#accountDealViews button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.accountView === state.accountView)));
  $('#closedDealsView').hidden = !closed;
  // The filter and search narrow open deals; account cards and closed deals do not use them.
  $('#dealFilter').hidden = isAccountHome || closed;
  $('#search').closest('.search-wrap').hidden = closed;
  $('#boardSection').hidden = isAccountHome;
  $('#boardSection').classList.toggle('show-closed-deals', closed);
}

function openNationalAccount(id, view = 'open') {
  state.accountId = id;
  setAccountDealView(view);
  $('#closedSearch').value = '';
  state.query = '';
  $('#search').value = '';
  render();
}

function linkedNationalAccount(params) {
  const id = params.get('account');
  return state.accounts.some(item => item.account_client_id === id) ? id : null;
}

function setAccountDealView(view) {
  state.accountView = view;
  const url = new URL(location.href);
  url.searchParams.set('view', 'national');
  if (state.accountId) url.searchParams.set('account', state.accountId);
  else url.searchParams.delete('account');
  if (view === 'closed') url.searchParams.set('account_view', 'closed');
  else url.searchParams.delete('account_view');
  history.replaceState(history.state, '', url);
}

function renderNationalClosedDeals() {
  const rows = (state.closedDeals || []).filter(deal => deal.account_client_id === state.accountId);
  renderEndedDealList($('#closedDealsView'), { rows, dealTypeLabel, canUndo: state.nextDealSaves, feedback: automaticPhase.feedback, unavailable: state.closedDeals === null });
}

function accountPriority(deals) {
  const ordered = [...deals].sort((a, b) => (a.next_date || '9999-12-31').localeCompare(b.next_date || '9999-12-31')
    || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const overdue = ordered.filter((deal) => (daysFromNow(deal.next_date, engineToday()) ?? 0) < 0);
  return { overdue, next: ordered[0] };
}

function accountPulse(item, count, overdue) {
  if (overdue > 0) return "overdue";
  if (Number(item.attention_deals) > 0 || Number(item.stale_deals) > 0) return "attention";
  return count > 0 ? "healthy" : "dormant";
}

// One initial in the round owner mark; the full name stays for screen readers and the tooltip.
const ownerMark = (owner, caption) =>
  el("span", { class: "account-owner", title: caption },
    el("span", { "aria-hidden": "true" }, owner === 'Unassigned' ? '?' : owner.slice(0, 1)),
    el("span", { class: "sr-only" }, caption));

const accountMetric = (label, count, alert = false) =>
  el("div", { class: alert ? "is-alert" : null }, el("b", null, count), el("span", null, label));

function engineAccountCard(item, attrs, name, owner, count, overdue) {
  const parked = Number(item.parked_deals || 0);
  return [
    "\n      ", el(
      "button",
      attrs,
      "\n        ", el("header", null,
        el("h2", null, name),
        ownerMark(owner, `Owned by ${owner}`),
      ),
      "\n        ", el("div", { class: "account-metrics" },
        "\n          ",
        accountMetric(count === 1 ? "Open deal" : "Open deals", count),
        "\n          ",
        accountMetric(overdue === 1 ? "Late deal" : "Late deals", overdue, overdue > 0),
        "\n          ",
        accountMetric(parked === 1 ? "Parked deal" : "Parked deals", parked),
        "\n        ",
      ),
      "\n      ",
    ),
  ];
}

function portfolioNextAction(next, count, overdue, dateLabel) {
  if (!next?.next_step) {
    const summary = overdue ? `${overdue} overdue dates` : count ? `${count} active deals` : "No active deals";
    return el("p", { class: "account-next-action" }, el("strong", null, summary));
  }
  return el("div", { class: "account-next-action" },
    el("span", { class: overdue ? "is-alert" : null }, overdue ? "Oldest overdue action" : "Next step"),
    el("strong", null, next.next_step),
    el("span", null, next.name, next.next_date ? ` · ${dateLabel(next.next_date)}` : ""),
  );
}

function portfolioCard(item, attrs, name, owner, count, overdue, { relative, dateLabel }) {
  return [
    "\n    ", el(
      "button",
      attrs,
      "\n      ", el("header", null,
        el("div", null,
          el("h2", null, name),
          el("p", { class: "account-ref" }, item.account_client_ref || "National account"),
        ),
        "\n        ", el("span", { class: "account-owner", title: `Owned by ${owner}` },
          { dell: "D", joe: "J" }[item.account_owner] || "?",
        ),
      ),
      "\n      ",
      portfolioNextAction(item.next_action, count, overdue, dateLabel),
      "\n      ", el("div", { class: "account-metrics" },
        accountMetric("Active work", count),
        "\n        ",
        accountMetric("Attention", Number(item.attention_deals || 0)),
        "\n        ",
        accountMetric("Overdue", overdue, overdue > 0),
        "\n        ",
        accountMetric("Gone quiet", Number(item.stale_deals || 0)),
      ),
      "\n      ", el("div", { class: "account-flow-labels", "aria-label": "Account structure" },
        ["Account", "Sub-clients", "Market deals"].map((label) => el("span", null, label)),
      ),
      "\n      ", el("p", { class: "account-summary" },
        `${Number(item.parked_deals || 0)} parked · Last account review: ${relative(item.last_review_at) ?? ""} · `,
        el("span", { class: "account-open" }, "Open account"),
      ),
      "\n    ",
    ),
  ];
}

function accountCards(accounts, helpers) {
  return accounts.map((item) => {
    const name = item.account_name || "National account";
    const count = Number(item.open_deals || 0);
    const overdue = Number(item.overdue_deals || 0);
    const owner = helpers.actorName(item.account_owner) ?? "";
    const attrs = {
      type: "button",
      class: "account-card",
      "data-account": item.account_client_id ?? "",
      "aria-pressed": item.account_client_id === state.accountId,
      "data-pulse": accountPulse(item, count, overdue),
    };
    return helpers.engine
      ? engineAccountCard(item, attrs, name, owner, count, overdue)
      : portfolioCard(item, attrs, name, owner, count, overdue, helpers);
  });
}

function renderAccounts() {
  const grid = $('#accountGrid');
  paintChangedChildren(grid, [
    accountCards(
      state.accounts.map((item) => ({
        ...item,
        next_action: accountPriority(
          [...state.deals.values()].filter(
            (deal) =>
              deal.account_client_id === item.account_client_id &&
              (deal.operating_state || "active") === "active" &&
              !deal.invoiced_on,
          ),
        ).next,
      })),
      { relative, actorName, dateLabel: (value) => dateLabel(value, engineToday()), engine: state.nextDealSaves },
    ),
    el("button", { type: "button", class: "account-card account-add", "data-add-account": "", "aria-label": "Add national account" },
      el("span", { "aria-hidden": "true" }, "+")),
  ]);
}

/**
 * Where an unconfirmed change can always be found.
 *
 * The row's own Retry is the natural place for one, and it is the place a filter,
 * a search or a workspace switch takes away — so the sentence that says "send it
 * again" was pointing at a control the person might not be able to see. This bar
 * is the answer to that: one line per operation this page has not had an answer
 * to, above the workspace, outside every filter, naming the actual record and the
 * actual cell, carrying the SAME deliberate retry as everywhere else.
 *
 * Built here rather than in the markup, the way the freshness detail is: it is
 * the one control whose existence depends on something having gone wrong.
 */
function pendingWritesNode() {
  const existing = $('#pendingWrites');
  if (existing) return existing;
  const main = $('#main');
  if (!main) return null;
  const node = document.createElement('section');
  node.id = 'pendingWrites';
  node.className = 'parking-banner';
  // A status region, not an alert: it is a standing list, and it is only rewritten
  // when the set of unconfirmed operations actually changes — so a background
  // poll neither re-announces it nor destroys the button under a finger.
  node.setAttribute('role', 'status');
  node.setAttribute('aria-label', 'Unconfirmed changes');
  main.insertAdjacentElement('afterbegin', node);
  return node;
}

function resendFieldButton(cell, caption, description = null) {
  const button = el("button", { type: "button", class: "park-button", "aria-label": description }, caption);
  button.dataset.retryWrite = cell ?? "";
  return button;
}

function renderPendingWrites() {
  const node = pendingWritesNode();
  if (!node) return;
  const pending = unresolvedFieldWrites(state.fieldWrites);
  node.hidden = pending.length === 0;
  const signature = JSON.stringify(pending.map((entry) => [entry.cell, state.deals.get(entry.deal)?.name || ""]));
  if (signature === state.pendingSignature) return;
  state.pendingSignature = signature;
  if (!pending.length) {
    node.replaceChildren();
    return;
  }
  node.replaceChildren(
    ...childNodes([
      el("b", null, "Unconfirmed changes · ", pending.length),
      pending.map((entry) => {
        // The record as this board actually knows it. A deal the last snapshot did
        // not return is not given a borrowed name: the cell is still nameable and
        // the operation is still re-sendable, and Open record still reaches it,
        // because a detail read asks the record layer by id.
        const deal = state.deals.get(entry.deal);
        const name = deal?.name || "a record this board is not showing right now";
        return el("span", null,
          String(fieldLabel(entry.field) ?? ""),
          " on ",
          String(name ?? ""),
          " — not confirmed\n        ",
          resendFieldButton(
            entry.cell,
            "Send again",
            `Send the unconfirmed ${fieldLabel(entry.field)} change on ${name} again`,
          ),
          "\n        ", el("button", {
              type: "button",
              class: "park-button",
              "data-open-deal": entry.deal ?? "",
              "aria-label": `Open ${name ?? ""} and check what it holds`,
            },
            "Open record",
          ),
        );
      }),
    ]),
  );
}

function nationalDealCard(deal) {
  const owner = actorName(deal.owner);
  const reason = attentionReason(deal);
  return workCardNode(el, {
    variant: 'tile', className: 'account-deal-card', heading: 'h4',
    attributes: { 'data-shortcut-card': '' },
    title: el("button", { type: "button", class: "card-open", 'data-open-deal': deal.id, 'data-shortcut-open': '' }, deal.name),
    meta: ownerMark(owner, `Owner: ${owner}`),
    body: [el("p", null, nationalMarketLabel(deal.market)),
      reason ? el("span", { class: "account-attention", title: reason }, "Needs attention") : null,
      el("button", { type: "button", class: "agent-button", "data-market-agent": deal.id,
        title: "Market agent", disabled: deal.operating_state === 'parked' ? '' : null },
      deal.market_agent || 'Assign agent…')],
  });
}

function renderAccountKanban(deals) {
  const { columns, parked, unplaced } = groupByColumn(deals);
  const loneLane = state.filter === 'parked';
  const stages = loneLane ? [{ slug: 'parked', label: 'Parked', deals: parked }] : columns;
  if (unplaced.length) stages.push({ slug: 'unplaced', label: 'Phase not recorded', deals: unplaced });
  const board = $('#accountKanban');
  board.classList.toggle('account-kanban-parked', loneLane);
  paintChangedChildren(board, stages.map(column => el("section", { class: "account-stage", "data-column": column.slug },
    el("h3", null, boardColumnLabel(column), el("small", null, column.deals.length)),
    column.deals.map(nationalDealCard),
  )));
}

let boardRows;
// Props for the open account's rollup, or null; each queued step brings the island to the latest.
let rollupWanted = null;
let accountRollup = Promise.resolve(null);
// A partner's Refresh still reading the board; the open account's copy waits for it.
let manualBoardRead = null;

async function readEngine(path, signal) {
  const response = await fetchRead(`/api/engine/${path}`, { headers: { accept: 'application/json' }, cache: 'no-store', signal });
  if (!response.ok) throw new Error(`Engine read answered ${response.status}`);
  return response.json();
}

async function settleAccountRollup(handle) {
  if (!rollupWanted) { handle?.dispose(); return null; }
  if (handle) { handle.update(rollupWanted); return handle; }
  const { mountNationalAccountRollup } = await import('./ui-client-deals.generated.js');
  // Leaving the account while the bundle loaded means there is nothing to mount.
  return rollupWanted && mountNationalAccountRollup($('#accountRollup'), rollupWanted);
}

const accountDetailShown = () => Boolean(state.accountId) && !state.query && $('#closedDealsView').hidden;

// The open account's locations, deal owners, territory flags and brand update come from the engine.
function syncAccountRollup() {
  const accountId = accountDetailShown() && state.boardFromEngine ? state.accountId : null;
  const host = $('#accountRollup');
  host.hidden = !accountId;
  rollupWanted = accountId && {
    accountId, read: readEngine, boardSnapshot: state.boardSnapshot, boardReading: Boolean(manualBoardRead),
  };
  accountRollup = accountRollup.then(settleAccountRollup)
    .catch(() => { host.textContent = "Couldn't load locations."; return null; });
}

function renderBoardOnly() {
  // Before the board's own visibility is considered: an unconfirmed change
  // belongs to the page, not to whichever workspace or filter is showing.
  renderPendingWrites();
  const closed = !$('#closedDealsView').hidden;
  const accountDetail = accountDetailShown();
  $('#accountKanban').hidden = !accountDetail;
  syncAccountRollup();
  $('#tableFrame').hidden = accountDetail || closed;
  $('.sticky-table-header').hidden = accountDetail || closed;
  if (closed) { renderNationalClosedDeals(); return; }
  if ($('#boardSection').hidden) return;
  const deals = workspaceDeals();
  setDocFilters({ workspace:'national_account', account:state.accountId, filter:state.filter, query:state.query });
  if (state.boardSync?.status().board_health === 'ok' && !state.boardSync.status().board_read_in_flight) publishDocRead('getBoard', { deals }, []);
  renderStats(deals, accountDetail && state.filter !== 'parked');
  renderFocus(deals);
  $('#stats').hidden = Boolean(state.query && !deals.length);
  if (accountDetail) { renderAccountKanban(deals); return; }
  const rows = $('#rows');
  const undoDeal = document.activeElement?.dataset?.undoPhase;
  boardRows ||= mountDealRoomBoard(rows);
  boardRows.render({
    rows: deals.map(deal => boardRow(deal, accountDetail)),
    phases: PHASES.map(value => ({ value, label: phaseLabel(value) })),
    nationalAccountRows: false,
  });
  if (undoDeal && document.activeElement === document.body) {
    const id = CSS.escape(undoDeal);
    ($(`[data-undo-phase="${id}"]`, rows) || $(`[data-open-deal="${id}"]`, rows))?.focus({ preventScroll: true });
  }
  $('#tableFrame').classList.toggle('has-deal-summaries', deals.length > 0 && deals.every(deal => deal.workspace_kind === 'national_account'));
  const emptySearch = Boolean(state.query && !deals.length);
  $('#tableFrame table').hidden = emptySearch;
  $('.sticky-table-header').hidden = emptySearch;
  $('#emptyState').hidden = deals.length > 0;
  $("#emptyState").replaceChildren(
    ...childNodes(
      emptySearch
        ? [
            el("strong", null, "No deals match “", String(state.query ?? ""), "”"),
            el("p", null, "Try another name, market, or next step."),
            el("button", { type: "button", class: "secondary", "data-clear-search": "" }, "Clear search"),
          ]
        : state.filter === "parked"
          ? "No parked deals."
          : "No active work matches this filter.",
    ),
  );
}

function accountStats(deals) {
  const { overdue, next } = accountPriority(deals);
  if (!next) return [];
  const closing = deals.filter((deal) => deal.phase === "Closing").length;
  const late = el("span", { class: overdue.length ? "is-alert" : null },
    `${overdue.length} ${state.nextDealSaves ? "late" : "overdue dates"}`,
  );
  const counts = state.nextDealSaves
    ? [`${deals.length} open deals · `, late, ` · ${closing} closing`]
    : [`${deals.length} active work · `, late, ` · ${closing} at closing`];
  return [
    "\n      ", el("span", { class: overdue.length ? "next-action-label is-alert" : "next-action-label" },
      overdue.length ? "Next overdue action" : "Next step",
    ),
    "\n      ", el("button", { type: "button", class: "next-account-action", "data-open-deal": next.id },
      "\n        ", el("strong", null, next.next_step || "Set the next step"),
      "\n        ", el("span", null, next.name, " · ", dateLabel(next.next_date, engineToday())),
      "\n        ", el("span", { class: "next-action-open" }, "Open deal →"),
      "\n      ",
    ),
    "\n      ", el("p", { class: "account-urgency" }, counts),
  ];
}

function renderStats(deals, accountDetail) {
  const stats = $("#stats");
  stats.classList.toggle("account-priority", accountDetail);
  if (accountDetail) {
    stats.replaceChildren(...accountStats(deals));
    return;
  }
  const stat = (label, count, risk = false) => [
    state.filter === "parked" ? "\n      " : "\n    ",
    el("div", { class: risk ? "stat risk" : "stat" }, el("strong", null, count), el("span", null, label)),
  ];
  if (state.filter === "parked") {
    const reason = (value) => deals.filter((deal) => deal.parking_reason === value).length;
    stats.replaceChildren(
      ...[
        stat("Parked records", deals.length),
        stat("Never activated", reason("prospect_never_active")),
        stat("Client paused", reason("client_paused")),
        stat("Other reason", reason("other")),
      ].flat(),
    );
    return;
  }
  const overdue = deals.filter((deal) => (daysFromNow(deal.next_date, engineToday()) ?? 0) < 0).length;
  const clarity = deals.filter((deal) => !deal.next_step || isStale(deal)).length;
  stats.replaceChildren(
    ...[
      stat("Active work", deals.length),
      stat("At closing", deals.filter((deal) => deal.phase === "Closing").length),
      stat("Overdue dates", overdue, overdue),
      stat("Need clarity", clarity),
    ].flat(),
  );
}

function renderFocus(deals) {
  if (state.filter === "parked" || (state.accountId && !state.query)) {
    $("#focusStrip").replaceChildren();
    return;
  }
  const items = deals.filter((deal) => priority(deal) > 0).slice(0, 4);
  $("#focusStrip").replaceChildren(
    ...childNodes(
      items.length
        ? [
            el("span", { class: "focus-label" }, "Focus first"),
            items.map((deal) => [
              "\n    ", el("button", { type: "button", class: "focus-item", "data-open-deal": deal.id ?? "" },
                el("b", null, String(deal.name ?? "")),
                el("span", null, String(reasonFor(deal) ?? "")),
              ),
            ]),
          ]
        : "",
    ),
  );
}


function boardRow(deal, accountDetail) {
  const days = daysFromNow(deal.next_date, engineToday());
  const parked = deal.operating_state === 'parked';
  const presence = state.presence.filter(lease => lease.deal_id === deal.id && lease.actor !== state.selfActor && new Date(lease.expires_at) > new Date());
  const today = state.boardFromEngine ? businessDay() : new Date().toLocaleDateString('en-CA');
  const market = state.boardFromEngine && deal.account_client_id ? nationalMarketLabel(deal.market) : deal.market;
  const attention = attentionReason(deal) !== null;
  return {
    id: deal.id, name: deal.name, parked, attention, phase: deal.phase,
    classes: [parked ? 'parked' : '', attention ? 'attention' : '', days !== null && days < 0 ? 'overdue' : ''].join(' '),
    meta: Object.entries({
      attention: attention ? 'Needs attention' : null,
      market,
      type: deal.type,
      account: state.query ? deal.account_name : null,
      parking: parked ? parkingReasonLabel(deal.parking_reason) : null,
      presence: presence[0] ? `${actorName(presence[0].actor)} is editing` : null,
    }).filter(([, value]) => value),
    phaseMove: accountDetail && state.boardFromEngine ? automaticPhaseReceipt(deal, automaticPhase.feedback(deal.id), { showEngineMoves: state.boardFromEngine, canUndo: state.nextDealSaves }) : null,
    title: presence.length ? `${actorName(presence.at(-1).actor)} is editing ${presence.at(-1).field}` : '',
    due: dateLabel(deal.next_date, engineToday()), dueClass: days !== null && days < 0 ? 'over' : days !== null && days <= 3 ? 'soon' : '',
    retries: unresolvedFieldWrites(state.fieldWrites, deal.id).map(entry => ({ cell: entry.cell, label: fieldLabel(entry.field) })),
    step: deal.workspace_kind === 'national_account'
      ? { kind: 'national', next: dealNextCaption(deal, { today, viewer: state.selfActor, actorName }),
        last: dealLastCaption(deal.last_step), items: dealItemRows(deal, { today, board: true }), agent: deal.market_agent || 'Assign agent…' }
      : { kind: 'local', text: deal.next_step || 'Set the next step…', empty: !deal.next_step, owner: deal.owner || '' },
  };
}

function renderCaptureStatus() {
  const active = state.captureSessions.find((session) => !['done','completed','failed','cancelled'].includes(session.state));
  const badge = $('#captureStatus');
  badge.hidden = !active;
  if (active) badge.textContent = `Capture: ${String(active.state).replaceAll('_',' ')}`;
}

/**
 * Deal Room Call Mode lives in ./call-mode.js (restored per decision 7dc47eea):
 * record Joe and Dell's pipeline call through the local call recorder, then
 * review a post-call pack in which every item waits for a partner's approval.
 * This shell only builds the controller and forwards clicks to it.
 */
function installCallMode() {
  state.callModeUi = createCallMode({
    root: document,
    client: () => state.client,
    postCallClient: createPostCallClient({ loopbackUrl: CALL_MODE_URL, postHeaders: CALL_MODE_HEADER }),
    agendaDeals,
    scope: () => ({ workspace_kind: 'national_account', ...(state.accountId ? { account_client_id: state.accountId } : {}) }),
    dealName: (id) => state.deals.get(id)?.name,
    dateLabel: value => dateLabel(value, engineToday()),
    toast: (message) => showToast(message),
    get startAgenda() { return state.nextDealSaves ? undefined : startAgenda; },
    onConfirmed: loadHome,
  });
  state.callModeUi.render();
  return state.callModeUi;
}

let screenCommands = {};
const screenActions = new Map();
function screenStatusNode() {
  let node = $('#screenActionStatus');
  if (!node) { node = document.createElement('div'); node.id = 'screenActionStatus'; node.className = 'state-block'; }
  const host = state.review ? $('#agendaPanel') : $('#main');
  if (node.parentElement !== host) host.prepend(node);
  return node;
}
function screenActionButton(key, pending) {
  const button = el("button", { type: "button" }, pending ? "Check outcome" : "Retry");
  button.dataset.screenRetry = key;
  return button;
}

function renderScreenActions() {
  const node = screenStatusNode();
  node.hidden = !screenActions.size;
  node.replaceChildren(
    ...childNodes(
      [...screenActions.entries()].map(([key, entry]) => {
        const pending = pendingCommand(screenCommands, key);
        const busy = pending?.status === "pending";
        return el("div", { "data-screen-outcome": key ?? "", role: "status" },
          el("p", null,
            String(entry.label ?? ""),
            ": ",
            busy
              ? "Saving…"
              : String((entry.message || "Outcome unknown. Check the original request before changing it.") ?? ""),
          ),
          entry.denied
            ? el("a", { href: "/auth/login" }, "Sign in")
            : busy
              ? null
              : screenActionButton(key, pending),
        );
      }),
    ),
  );
  renderAgendaView();
}
function refuseScreenAccess() {
  state.accessDenied = true;
  automaticPhase.clear();
  screenCommands = {};
  state.review = null; state.confirms = []; state.deals.clear();
  renderAgendaView();
  boardRows?.dispose(); boardRows = null;
  $('#rows').replaceChildren();
  $('#accountKanban').replaceChildren();
  selectDocRecord(null,null);
}
async function runScreenAction(key,args,method,label,accepted) {
  if (state.accessDenied) return false;
  const held = screenActions.get(key);
  if (pendingCommand(screenCommands,key) && held && held.args !== args) { renderScreenActions(); return false; }
  const entry = pendingCommand(screenCommands,key) && held ? held : {args,label,run:() => runScreenAction(key,args,method,label,accepted)};
  screenActions.set(key,entry);
  const result = await performCommand({operationKey:key,args,newKey:uuidv4,
    getState:() => screenCommands,setState:next => {screenCommands=next;renderScreenActions();},
    call:async request => {
      return appWrite(key, request, async retained => {
        const response = await state.client[method](retained);
        if (response?.ok === false) throw Object.assign(new Error('Action refused'),{payload:response});
        if (method === 'startReview') requireReviewReceipt(response);
        return response;
      });
    }});
  if (state.accessDenied) return false;
  if (result.status !== 'ok') {
    entry.message = commandMessage(result,label).replace('on the command dock, or open the record to check','below');
    entry.denied = [401,403].includes(result.http_status);
    if (entry.denied) refuseScreenAccess();
    renderScreenActions(); return false;
  }
  screenActions.delete(key); renderScreenActions();
  try { await accepted(result.response); }
  catch { entry.message = 'Change confirmed. The board refresh is unavailable.'; entry.run = async () => { try {await loadHome();screenActions.delete(key);renderScreenActions();} catch {renderScreenActions();} }; screenActions.set(key,entry);renderScreenActions(); }
  return true;
}
async function loadConfirms() {
  if (state.nextDealSaves || dealsSaveToEngine()) { renderConfirms(); return; }
  if (state.accessDenied) return;
  try {
    const pending = await state.client.getPendingConfirms();
    if (state.accessDenied) return;
    if (!Array.isArray(pending?.proposals)) throw new Error('Invalid capture queue');
    state.confirms = pending.proposals;
    state.confirmError = null;
  } catch (error) {
    state.confirmError = [401,403].includes(error?.status) ? 'denied' : 'unavailable';
    if (state.confirmError === 'denied') refuseScreenAccess();
  }
  renderConfirms();
}
function renderConfirms() {
  renderAgendaView();
}

let agendaView;
function agendaAction(action) {
  const work = action === 'start' ? startAgenda
    : action === 'reviewed' || action === 'skipped' ? () => advanceAgenda(action)
    : () => finishAgenda(action);
  Promise.resolve().then(work).catch(error => showToast(
    error.pendingRequest ? 'Outcome unknown. Repeat the same agenda action to check its original request.' : error.message));
}
function renderAgendaView() {
  agendaView ||= mountDealRoomAgenda({ button: $('#agendaButton'), panel: $('#agendaPanel'), dock: $('#confirmDock') }, agendaAction);
  $('#mondayReviewLink').hidden = !state.nextDealSaves || state.accessDenied;
  const review = state.review;
  const captured = review && (review.deals[review.index] || review.deals.at(-1));
  const deal = review && resolveCurrentRow(captured, state.deals);
  const engineSaves = state.nextDealSaves || dealsSaveToEngine();
  agendaView.render({
    buttonHidden: state.nextDealSaves || (!state.accountId && !state.query),
    disabled: state.accessDenied || Object.values(screenCommands).some(command => command.status === 'pending'),
    review: review && deal ? { title: review.title, index: review.index, total: review.deals.length,
      deal: { id: deal.id, name: deal.name, context: deal.market || deal.client_name || '', reason: reasonFor(deal),
        phase: phaseLabel(deal.phase), nextStep: deal.next_step || 'Not set', nextDate: dateLabel(deal.next_date, engineToday()),
        marketAgent: deal.workspace_kind === 'national_account' ? deal.market_agent || 'Unassigned' : null } } : null,
    confirms: engineSaves ? [] : state.confirms.map(({ id, label }) => ({ id, label })),
    confirmError: engineSaves ? null : state.confirmError || null,
  });
}

function renderReceipts() {
  const panel = $('#receiptsPanel');
  if (!panel) return;
  const list = $('#receiptsList');
  const jump = $('#receiptsJump');
  // Nothing is shown while the cursor is still working through history: an old
  // page is not "recent", and its newest row is not safely undoable.
  const views = state.feed.caught_up
    ? receiptViews(state.receipts, { selfActor: state.selfActor, undo: state.undo, now: Date.now() })
    : [];
  panel.hidden = views.length === 0;
  // The board is long. A counted control sits with the other board controls so
  // the panel below the table is findable without scrolling for it.
  jump.hidden = views.length === 0;
  $('#receiptsCount').textContent = String(views.length);
  jump.setAttribute('aria-label', `Go to recent changes — ${views.length} seen in this session`);
  // Read the focus request whether or not this render proceeds, so a skipped
  // render cannot leave it to be spent on an unrelated one later.
  const active = document.activeElement;
  const keep = state.receiptFocus
    || (active && list.contains(active) ? active.closest('[data-receipt]')?.dataset.receipt : null)
    || null;
  state.receiptFocus = null;
  const signature = receiptsSignature(views);
  if (signature === state.receiptSignature) return;
  state.receiptSignature = signature;
  // Re-render only on a real change, so an Undo button under the partner's
  // finger keeps its focus. The list is NOT a live region — announcing it
  // wholesale would read all 25 rows back for one change — so what actually
  // arrived is named on its own short status line.
  // Renders while the list is closed hold no news and leave the baseline
  // unset, so the render that finally opens it announces nothing either.
  const opened = views.length > 0;
  const announcement = opened ? receiptsAnnouncement(state.receiptAnnounced, views) : '';
  if (opened) state.receiptAnnounced = views.map((view) => view.event_id);
  $('#receiptsLive').textContent = announcement;
  list.replaceChildren(...views.map(receiptRow));
  if (keep) focusReceipt(keep);
}

function receiptRow(view) {
  return el("li", { class: view.superseded ? "receipt superseded" : "receipt", "data-receipt": view.event_id, tabindex: "-1" },
    "\n    ", el("p", { class: "receipt-line" },
      el("button", { type: "button", class: "receipt-deal", "data-open-deal": view.deal_id }, view.deal_name),
      el("span", { class: "receipt-action" }, todayMove(view).action),
    ),
    "\n    ", el("p", { class: "receipt-meta" },
      el("span", { class: "receipt-actor" },
        { joe: "Joe", dell: "Dell", doc: "Doc" }[view.actor] || "Team member",
      ),
      el("span", { "aria-hidden": "true" }, "·"),
      el("time", { class: "receipt-time", datetime: view.recorded_at || "" }, view.time_label),
      view.badge ? el("span", { class: `receipt-badge ${view.undo_status ?? ""}` }, view.badge) : null,
    ),
    "\n    ",
    view.undo_status === "pending"
      ? el("div", { class: "receipt-actions" },
          el("button", { type: "button", class: "receipt-undo", disabled: "" }, "Undoing…"),
        )
      : null,
    view.message ? el("p", { class: `receipt-message ${view.message_tone || ""}` }, view.message) : null,
    "\n  ",
  );
}

/**
 * Land the keyboard somewhere sensible after a row is rebuilt. The Undo button
 * is gone once the change is undone or refused, and is disabled while pending,
 * so the row itself is the next best position; the panel heading is the last
 * resort when the row has fallen off the end of the list.
 */
function focusReceipt(eventId) {
  const list = $('#receiptsList');
  const target = $(`[data-undo="${CSS.escape(eventId)}"]`, list)
    || $(`[data-receipt="${CSS.escape(eventId)}"]`, list)
    || $('#receiptsTitle');
  // Restoring focus must not yank the page: this runs on poll-driven renders.
  target?.focus({ preventScroll: true });
}

function goToReceipts() {
  const panel = $('#receiptsPanel');
  if (panel.hidden) return;
  document.dispatchEvent(new Event('doctorcre:open-today'));
  if (!document.getElementById('appToday')) panel.scrollIntoView({ block: 'start' });
  $('#receiptsTitle').focus({ preventScroll: true });
}

/**
 * A write the server has already confirmed, applied to the page.
 *
 * Four things happen together, and the order is the point:
 *   1. the value lands on the CURRENT board row, looked up now — a row captured
 *      before a snapshot arrived is no longer the object being rendered;
 *   2. it is HELD, so a board read that was already open when the write was
 *      confirmed cannot put the old value back when it answers;
 *   3. the record is marked as changed for the delta filter;
 *   4. a fresh authoritative read is REQUESTED, never awaited — acknowledgement
 *      is immediate and the re-read follows it.
 *
 * @returns the live deal row, or null if the board does not hold it.
 */
function confirmLocalWrite(dealId, patch) {
  const deal = state.deals.get(dealId) || null;
  if (deal) Object.assign(deal, patch);
  state.boardSync.noteLocalWrite(dealId, patch);
  state.changed.add(dealId);
  state.boardSync.requestRefresh('after-write');
  return deal;
}

/**
 * One undo, one event, one in-flight request, one idempotency key.
 *
 * Nothing about the deal is changed here before the server answers, and the
 * row is marked undone only on a confirmed success. A refusal stays on the
 * row; an unconfirmed answer is left unconfirmed rather than retried.
 */
async function runUndo(eventId, trigger = null) {
  if (!eventId) return;
  // Focus is only moved when the click came from the list itself; a toast Undo
  // must not drag the keyboard down the page.
  const fromList = Boolean(trigger && $('#receiptsList')?.contains(trigger));
  const result = await performUndo({
    eventId,
    getState: () => state.undo,
    setState: (next) => { state.undo = next; if (fromList) state.receiptFocus = eventId; renderReceipts(); },
    newKey: uuidv4,
    revert: (request) => state.client.revertDealField(request),
  });
  if (!result.started) return;
  if (result.outcome.status === 'succeeded') {
    await loadHome();
    showToast('Change undone');
    return;
  }
  showToast(result.outcome.message, {error:true});
}

/**
 * Send one cell change — or put the one that was never answered back out.
 *
 * The key is minted per intended action, not per attempt, and the retained
 * request is sent unchanged: same value, same base, same key. That is what makes
 * a retry a replay at the server instead of a second write that collides with
 * the first one and manufactures a conflict between a person and themselves.
 * Nothing here decides anything about the deal; the answer does.
 */
async function sendCellWrite(dealId, field, value) {
  const cell = cellKey(dealId, field);
  const deal = state.deals.get(dealId);
  const extra = Number.isSafeInteger(deal?.seen) ? { seen_change_id: deal.seen,
    ...(field === 'phase' && { phase_from: columnByValue(deal.phase)?.slug ?? null }) } : null;
  const result = await performFieldWrite({
    deal: dealId, field, value, extra,
    base: state.fieldBase.get(cell)?.id || null,
    // Read AGAIN when the answer lands. If the base moved while the request was
    // out, the answer — a replayed one especially — is the recorded result of an
    // operation the board has since learned something newer about, and its value
    // must not be painted over what it learned.
    baseNow: () => state.fieldBase.get(cell)?.id || null,
    getState: () => state.fieldWrites,
    setState: (next) => { state.fieldWrites = next; },
    newKey: uuidv4,
    patch: (request) => state.client.patchDealField(request),
  });
  // The base for the NEXT write to this cell, taken from the record's own answer
  // about this one instead of waiting a poll for the feed to say the same thing.
  // That wait is what made a second, different edit inside the poll window send a
  // base its own first edit had already superseded — a conflict with itself.
  //
  // Only an accepted answer names an event. `superseded` is checked as well as
  // ordered against: an answer replayed from an older operation must not reset
  // the base even if the record layer sent no time to order it by.
  if (result.status === 'ok' && !result.superseded && result.event_id) {
    noteCellBase(cell, { id: result.event_id, recorded_at: result.event_recorded_at });
  }
  return result;
}

/**
 * Record the newest event seen for one cell.
 *
 * One home for the rule, because there are now two sources: the changes feed —
 * partner events, and this board's own arriving late — and the answer to a write
 * this board made. `nextCellBase` keeps whichever is newer by `(recorded_at, id)`,
 * the record layer's own ordering, so an old page of catch-up history and a
 * replayed answer about an older operation both leave a newer base alone.
 */
function noteCellBase(cell, event) {
  if (!event?.id) return;
  // Identity and time only. A feed event carries values too, and none of them
  // belong in this map — the board's values come from a snapshot, and this is a
  // base, not a value.
  const seen = { id: event.id, recorded_at: event.recorded_at ?? null };
  state.fieldBase.set(cell, nextCellBase(state.fieldBase.get(cell) || null, seen));
}

/** The cell, named the way a person reading a toast about it would name it. */
function cellSubject(dealId, field) {
  return `${fieldLabel(field)} on ${state.deals.get(dealId)?.name || 'this record'}`;
}

/** Where an answer must appear: inside the modal the control was pressed in. */
function writeSurfaceFor(trigger) {
  const dialog = $('#dealDialog');
  return trigger && dialog?.open && dialog.contains(trigger) ? 'dialog' : 'toast';
}

/**
 * Put the answer where the person is actually looking.
 *
 * A dialog opened with showModal() is in the top layer — above every z-index and
 * behind its own backdrop — so a toast raised while #dealDialog is open is
 * dimmed, blurred and unreadable, and the row control that would act on it is
 * behind the same backdrop. The sentence goes INSIDE the dialog instead, and
 * carries the same deliberate retry the row carries: the same operation, the
 * same key, never a fresh one. It takes the keyboard because it is the answer to
 * what was just pressed here.
 *
 * It belongs to the dialog's own content: re-opening a record rebuilds it away,
 * and every settled answer on this path closes the dialog, so nothing has to
 * remember to take it down.
 *
 * @returns true when the notice was placed; false when no deal dialog is open
 *   and the caller should say it the ordinary way.
 */
function showDealDialogNotice(message, retryCell = null) {
  const dialog = $('#dealDialog');
  if (!dialog?.open) return false;
  const host = $('.deal-content', dialog) || $('#dealDetail');
  if (!host) return false;
  let notice = $('#dealNotice', dialog);
  if (!notice) {
    notice = document.createElement('div');
    notice.id = 'dealNotice';
    notice.className = 'parking-banner';
    notice.setAttribute('role', 'alert');
    notice.setAttribute('tabindex', '-1');
    host.prepend(notice);
  }
  notice.replaceChildren(
    ...childNodes([
      el("b", null, String(message ?? "")),
      retryCell ? resendFieldButton(retryCell, "Send this change again") : null,
    ]),
  );
  ($('[data-retry-write]', notice) || notice).focus({ preventScroll: true });
  return true;
}

/**
 * Say what happened to a change — and only what is known — where it can be read.
 *
 * A refusal names the server's own reason; an unanswered write says it could not
 * be confirmed and stays retryable under its own key; a cell whose earlier write
 * is still unresolved says so rather than quietly taking a different intent; an
 * answer that arrived after the feed moved says which value the board is showing.
 *
 * Three surfaces, because a modal changes what "visible" means: a form owns its
 * own error line and keeps its draft, a control pressed inside the deal dialog is
 * answered inside that dialog, and everything else is the toast. Whatever the
 * surface, an operation still unresolved carries its retry with it.
 *
 * The board is redrawn first — deliberately without the `userIsEditing()` guard
 * the feed path uses, because the edit being corrected is the one the person just
 * made: a select left showing a value the server never took is the failure this
 * slice exists to remove, and the row's Retry has to appear with the sentence.
 */
function reportCellWrite(dealId, field, result, { surface = 'toast' } = {}) {
  renderBoardOnly();
  if (state.nextDealSaves && result.code === 'version_conflict') {
    const focused = document.activeElement;
    void state.boardSync.requestRefresh('conflict').then(({ applied }) => {
      if (applied && focused === document.activeElement && focused?.matches('#rows select')) renderBoardOnly();
    });
  }
  if (surface === 'inline' && result.status !== 'ok') return result;
  const message = fieldWriteMessage(result, cellSubject(dealId, field));
  if (!message) return result;
  const retryCell = result.status === 'unknown' || result.status === 'blocked'
    ? result.pending?.cell || null : null;
  if (surface === 'dialog' && showDealDialogNotice(message, retryCell)) return result;
  showToast(message, {error:result.status !== 'ok'});
  return result;
}

/**
 * The server accepted this operation, and the board has since learned something
 * newer about the same cell.
 *
 * The request's value is NOT written to the row. This cell's base has moved past
 * the one the operation was built on, to an event that operation did not commit —
 * its own event arriving on the feed is recognised and does not come here — so
 * applying the value, and HOLDING it against the next snapshot the way
 * confirmLocalWrite does, would put a stale value on the board and then defend it
 * against the truth.
 *
 * What happens instead is what the board does anywhere else it does not know:
 * mark the record changed, ask for an authoritative read, and say plainly which
 * value is on screen. No event id is invented, nothing is inferred about who
 * wrote what, and the read — not this function — decides what the cell holds.
 */
function reconcileNewerState(dealId, field, result, options = {}) {
  state.changed.add(dealId);
  state.boardSync.requestRefresh('after-write');
  return reportCellWrite(dealId, field, result, options);
}

/**
 * Send an unconfirmed cell change again, exactly as it was sent.
 *
 * Deliberate and person-driven: nothing on a timer re-sends a write nobody asked
 * to re-send. It goes back through the ordinary write path, which is what keeps
 * the key, the base and the value identical.
 */
async function retryCellWrite(cell, trigger = null) {
  const entry = pendingCommand(state.fieldWrites, cell);
  if (!entry) { renderBoardOnly(); return null; }
  const { deal, field, value } = entry.request;
  // The retry is answered on the surface it was asked from: a Retry pressed in
  // the deal dialog is answered in the deal dialog, not under its backdrop.
  const options = { surface: writeSurfaceFor(trigger) };
  if (field === 'operating_state') return patchOperatingState(deal, value, options);
  return patchField(deal, field, value, options);
}

async function patchField(dealId, field, value, options = {}) {
  const result = await sendCellWrite(dealId, field, value);
  if (result.status === 'conflict' && result.conflict) return showConflict(result.conflict);
  if (result.status !== 'ok') return reportCellWrite(dealId, field, result, options);
  if (result.superseded) return reconcileNewerState(dealId, field, result, options);
  const deal = confirmLocalWrite(dealId, { [field]: value });
  renderBoardOnly();
  showToast(`${deal?.name || 'Deal'} updated`);
  return result;
}

async function patchOperatingState(dealId, value, options = {}) {
  const result = await sendCellWrite(dealId, 'operating_state', value);
  if (result.status === 'conflict' && result.conflict) { showConflict(result.conflict); return result; }
  if (result.status !== 'ok') return reportCellWrite(dealId, 'operating_state', result, options);
  if (result.superseded) {
    // An answer is an answer: the dialog closes exactly as it does on the plain
    // ok path. Only the value is withheld, because the board knows something
    // newer about this record's active-work state than this operation does.
    if ($('#dealDialog').open) $('#dealDialog').close();
    return reconcileNewerState(dealId, 'operating_state', result, options);
  }
  const deal = confirmLocalWrite(dealId, {
    operating_state: value.state,
    parking_reason: value.state === 'parked' ? value.reason : null,
    parking_note: value.state === 'parked' ? value.note || null : null,
    parked_at: value.state === 'parked' ? new Date().toISOString() : null,
    parked_by: value.state === 'parked' ? state.selfActor : null,
  });
  if ($('#dealDialog').open) $('#dealDialog').close();
  render();
  showToast(value.state === 'parked'
    ? `${deal?.name || 'Deal'} parked`
    : `${deal?.name || 'Deal'} restored to active work`);
  return result;
}

function appWrite(operationKey, args, send) {
  state.commands ||= createRetainedCommands({ scope: () => state.selfActor });
  return state.commands.send(operationKey, args, send);
}

let formView;
function openForm({ context='Deal Room', title, submit='Save', form, national, onSubmit, operationKey = null, draftKey = null, reviewed = undefined }) {
  const dialog = $('#formDialog');
  $('#dialogContext').textContent = context;
  $('#dialogTitle').textContent = title;
  $('#dialogSubmit').textContent = submit;
  $('#dialogSubmit').classList.replace('secondary', 'primary');
  formView?.dispose();
  if (Array.isArray(form)) {
    $("#dialogBody").replaceChildren(
      ...childNodes(
        national
          ? [
              national.name
                ? el("p", null,
                    "Check creation outcome for ",
                    String(national.name ?? ""),
                    " before starting another record.",
                  )
                : "",
              "\n        ", el("fieldset", { id: "nationalCreationFields", disabled: national.disabled ? "" : null }, form),
            ]
          : form,
      ),
    );
    formView = null;
  } else formView = mountDealRoomForm($("#dialogBody"), form, national);
  if (form?.kind === 'park') bindNoteBullets($('#parkingNote'));
  $('#formError').hidden = true;
  let draft = null;
  const stepDate = form?.kind === 'next-step' ? mountDealDate($('#stepDate'), 'When?', raw => {
    if (draft) draft.values.next_date = raw;
  }) : null;
  if (draftKey) {
    state.formDrafts ||= new Map();
    draft = state.formDrafts.get(draftKey) || { values: {}, reviewed };
    state.formDrafts.set(draftKey, draft);
    for (const control of $$('#dialogBody [name]')) {
      if (control === stepDate?.field) {
        if (!form.pending && Object.hasOwn(draft.values, control.name)) stepDate.setValue(draft.values[control.name]);
        continue;
      }
      if (Object.hasOwn(draft.values, control.name)) control.value = draft.values[control.name];
      control.addEventListener('input', () => { draft.values[control.name] = control.value; });
    }
  }
  const renderReview = () => {
    $('#reviewCurrentValues')?.remove();
    if (!draft?.conflict) return;
    $('#formError').textContent = draft.conflict.message;
    $('#formError').hidden = false;
    const review = document.createElement('button');
    review.id = 'reviewCurrentValues'; review.type = 'button'; review.textContent = 'Review current values';
    review.onclick = () => {
      draft.reviewed = draft.conflict.current;
      delete draft.conflict;
      review.remove(); $('#formError').hidden = true;
    };
    $('#formError').after(review);
  };
  renderReview();
  const retained = () => operationKey && state.commands?.pending(operationKey);
  const renderPending = () => {
    if (!operationKey) return;
    const request = retained();
    if (!request) {
      for (const control of $$('#dialogBody input, #dialogBody textarea, #dialogBody select')) control.disabled = false;
      $('#dialogSubmit').textContent = submit;
      return;
    }
    for (const control of $$('#dialogBody input, #dialogBody textarea, #dialogBody select')) {
      if (control.name && Object.hasOwn(request, control.name)) control.value = request[control.name] ?? '';
      control.disabled = true;
    }
    $('#dialogSubmit').textContent = 'Check outcome';
  };
  renderPending();
  $('#dialogForm').onsubmit = async (event) => {
    event.preventDefault();
    if (draft?.conflict) { renderReview(); return; }
    if (draft) draft.values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const data = new FormData(event.currentTarget, event.submitter);
    if (stepDate && data.has('next_date')) {
      if (stepDate.day === undefined) { stepDate.field.reportValidity(); return; }
      data.set('next_date', stepDate.day ?? '');
    }
    const button = $('#dialogSubmit');
    button.disabled = true;
    $('#formError').hidden = true;
    try {
      if (await onSubmit(data) !== false) {
        if (draftKey) state.formDrafts.delete(draftKey);
        dialog.close();
      }
    } catch (error) {
      const detail = retained() ? 'Outcome unknown. Check outcome replays the original request. Keep this tab open until it is confirmed.'
        : error.payload?.hint || error.payload?.error || error.message;
      $('#formError').textContent = detail;
      $('#formError').hidden = false;
      if (draft && error.replacementConflict) { draft.conflict = error.replacementConflict; renderReview(); }
      renderPending();
      if (stepDate) {
        stepDate.setValue(stepDate.field.value);
        stepDate.setDisabled(stepDate.field.disabled);
      }
    } finally { button.disabled = false; }
  };
  // One dialog element serves every form, so a form raised FROM a form — the
  // conflict chooser opened while the park form is still up — is a content
  // swap, not a second opening. showModal() on an already-open dialog throws,
  // and that exception used to land on the error line the submit handler had
  // just cleared: the person got the conflict chooser with a browser message
  // above it. The body and the submit handler are already replaced above; this
  // only has to make the dialog visible when it is not.
  if (!dialog.open) dialog.showModal();
  // eslint-disable-next-line no-restricted-syntax -- A single focus callback runs after each dialog opens and performs no reads.
  setTimeout(() => $('input,textarea,select', dialog)?.focus(), 0);
}

function reviewedReplacementVersion(reviewed, current, fields, draftKey) {
  const version = record => record?.base_version ?? record?.version ?? record?.client_version;
  const expected = version(state.formDrafts?.get(draftKey)?.reviewed || reviewed), fresh = version(current);
  if (!Number.isSafeInteger(expected) || !Number.isSafeInteger(fresh) || expected < 1 || fresh < 1)
    throw new Error('The current version is unavailable. Reopen this record before saving.');
  if (fresh !== expected) {
    const detail = fields.map(field => `${field.replaceAll('_', ' ')}: ${current[field] ?? 'Not recorded'}`).join('; ');
    const message = `This record changed. Current ${detail}. Your draft is kept. Review current values before saving.`;
    throw Object.assign(new Error(message), { payload: { error: 'version_conflict', hint: message }, replacementConflict: { current, message } });
  }
  return fresh;
}

async function nextStepForm(dealId) {
  const deal = state.deals.get(dealId);
  const pending = state.nextStepRequests.get(dealId);
  const actor = state.selfActor;
  const fromEngine = state.nextDealSaves && Number.isSafeInteger(deal.seen);
  const draftKey = fromEngine ? `next-step:${actor}:${dealId}` : `next-step:${dealId}`;
  const readStep = async () => {
    const detail = await state.client.getDeal(dealId);
    if (detail?.deal?.id !== dealId || !Number.isSafeInteger(detail.deal.seen) || !actor || state.selfActor !== actor)
      throw new Error('The current next step could not be read. Reopen the deal and try again.');
    return { seen: detail.deal.seen, currentStep: partnerDealStep(detail, actor) };
  };
  const reviewed = fromEngine && !pending ? await readStep() : undefined;
  const kept = state.formDrafts?.get(draftKey);
  if (reviewed && kept && !kept.conflict && Object.keys(kept.values).length === 0) {
    state.formDrafts.delete(draftKey);
  }
  const step = (state.formDrafts?.get(draftKey)?.reviewed ?? reviewed)?.currentStep;
  const date = fromEngine ? (step?.due_on >= businessDay() ? step.due_on : '') : deal.next_date;
  openForm({ draftKey, reviewed, title:`Next step — ${deal.name}`, submit:pending ? 'Check outcome' : 'Set next step',
    form:{ kind:'next-step', text:pending?.text ?? (fromEngine ? step?.description : deal.next_step) ?? '',
      date:pending ? pending.next_date ?? '' : date ?? '', pending:Boolean(pending) },
    onSubmit:async (data) => {
      if (state.nextStepInFlight.has(dealId)) throw new Error('Next step is still being sent. Wait for the server to answer.');
      const checking = state.nextStepRequests.has(dealId);
      let request = state.nextStepRequests.get(dealId);
      state.nextStepInFlight.add(dealId);
      try {
        if (!request) {
          let version;
          if (fromEngine) {
            const snapshot = state.formDrafts?.get(draftKey)?.reviewed ?? reviewed;
            const seen_current_step = dealStepVersion(snapshot?.currentStep);
            if (state.selfActor !== actor || seen_current_step === undefined)
              throw new Error('The current next step could not be verified. Reopen the deal and try again.');
            version = { seen_change_id: snapshot.seen, seen_current_step };
          } else {
            const current = (await state.client.getDeal(dealId))?.deal;
            if (current?.id !== dealId) throw new Error('The current record could not be verified. No write was sent.');
            state.deals.set(dealId, { ...deal, ...current });
            version = { base_version: reviewedReplacementVersion(deal, current, ['next_step', 'next_date'], draftKey) };
          }
          request = { deal:dealId, text:String(data.get('text') || '').trim(), next_date:data.get('next_date') || null,
            ...version, idempotency_key:uuidv4() };
          state.nextStepRequests.set(dealId, request);
        }
        await state.client.setNextStep(request);
      } catch (error) {
        if (!request) throw error;
        const outcome = classifyCommandOutcome({ error });
        if (error.pendingRequest || error.code === 'session_changed' ||
          (outcome.status === 'unknown' && (checking || outcome.reason !== 'offline')) || (checking && [401,403].includes(error.status))) {
          // The write may have landed. Keep its text, date and key intact until
          // CARR answers a deliberate replay of that same request.
          $('#stepText').value = request.text;
          $('#stepDate').value = request.next_date || '';
          $('#stepText').disabled = true;
          $('#stepDate').disabled = true;
          $('#dialogSubmit').textContent = 'Check outcome';
          throw new Error(commandMessage(outcome, 'Next step'));
        }
        state.nextStepRequests.delete(dealId); // Definitive refusal or a local offline no-send.
        $('#stepText').disabled = false;
        $('#stepDate').disabled = false;
        $('#dialogSubmit').textContent = 'Set next step';
        if (fromEngine && (error.payload?.error ?? error.code) === 'version_conflict') {
          const current = await readStep();
          const message = `The next step changed. Current next step: ${current.currentStep?.description || 'None'} (${formatCalendarDate(current.currentStep?.due_on) || 'no date'}). Review it before saving again.`;
          throw Object.assign(new Error(message), { replacementConflict: { current, message } });
        }
        throw error;
      } finally {
        state.nextStepInFlight.delete(dealId);
      }
      state.nextStepRequests.delete(dealId);
      // A replay can confirm an older action after a partner made a newer one.
      // Read the current board instead of painting the replay over it.
      const current = checking || fromEngine ? state.deals.get(dealId) : confirmLocalWrite(dealId, { next_step:request.text, next_date:request.next_date });
      if (checking || fromEngine) state.boardSync.requestRefresh('after-write');
      showToast(`Next step confirmed on ${current?.name || deal.name}`); renderBoardOnly();
    } });
}

function parkDealForm(dealId) {
  const deal = state.deals.get(dealId);
  openForm({ context:'Active work', title:`Park — ${deal.name}`, submit:'Park record', form:{ kind:'park' },
    onSubmit:async (data) => {
      const result = await patchOperatingState(dealId, {
        state:'parked', reason:String(data.get('reason')), note:String(data.get('note') || '').trim() || null,
      }, { surface:'inline' });
      // Only a parked record closes this form. An answer that did not park it —
      // refused, or never confirmed — keeps the reason and the note the partner
      // typed, and says why on the form's own error line instead of in a toast
      // over a dialog that has already thrown the draft away.
      if (result.status !== 'ok') throw new Error(result.hint || result.message || 'This record was not parked.');
    } });
}

// Producer tools.js@804a3794: typed HTTPS sources and non-future observations,
// with source indexes for all five required fields. Never invent research.
function nationalResearchEvidence(data) {
  const observed = new Date(String(data.get('research_observed_at') || ''));
  if (!Number.isFinite(observed.getTime()) || observed.getTime() > Date.now() + 300000)
    throw new Error('Enter when you reviewed the research sources; the time cannot be in the future.');
  const sources = [], field_evidence = {};
  for (const field of ['name','company','phone','specialty','market']) {
    let url;
    try { url = new URL(String(data.get(`research_${field}`) || '').trim()); }
    catch (error) {
      if (!(error instanceof TypeError)) console.warn('Could not parse the research source URL', { name: error?.name });
    }
    if (url?.protocol !== 'https:') throw new Error(`Research evidence needs an HTTPS source for ${field}. Review and link that source before creating the record.`);
    let index = sources.findIndex(source => source.url === url.href);
    if (index < 0) { index = sources.length; sources.push({url:url.href, observed_at:observed.toISOString()}); }
    field_evidence[field] = [index];
  }
  return {sources, field_evidence, discrepancies:String(data.get('research_discrepancies') || '').split('\n').map(line => line.trim()).filter(Boolean)};
}

function nationalCreationForm({operationKey, context, title, submit, form, request, send, receiptId, success, accountId, separate, chooseCompany}) {
  const actor = state.selfActor;
  const key = `${actor}:${operationKey}`;
  const held = state.nationalCreations[key];
  if (form.kind === 'market-deal') form = { ...form, existing:Boolean(held && !held.request.research_evidence) };
  let confirmation = state.nationalConfirmations[key];
  const renderCandidates = () => {
    const onEdit = () => {
      delete state.nationalConfirmations[key];
      confirmation = null;
      renderCandidates();
      $("#nationalCreationFields").disabled = false;
      $("#dialogSubmit").textContent = submit;
      $("#formError").hidden = true;
    };
    const pending = state.nationalCreations[key];
    const held = Boolean(pending);
    if (formView) {
      formView.candidates(confirmation ? { ...confirmation, held, onEdit } : null);
      return;
    }
    const separateButton = $("#dialogSubmit");
    separateButton.classList.toggle("primary", !confirmation || held);
    separateButton.classList.toggle("secondary", !!confirmation && !held);
    $("#nationalCandidates")?.remove();
    if (!confirmation) return;
    const candidateRows = confirmation.candidates.map((candidate, index) => {
      const { id, name, is_national_account, unavailable } = candidate;
      const description = `nationalCompanyName${index}`;
      const details = nameMatchDetails(candidate);
      const status =
        pending?.request.company_id === id
          ? "Checking creation outcome."
          : unavailable
            ? "This company is no longer available."
            : "";
      const disabled = { disabled: held || unavailable ? "" : null };
      return el("li", null,
        el("span", { id: description }, String([name, details].filter(Boolean).join(" · ") ?? "")),
        "\n        ",
        status ? el("small", { role: "status" }, status) : "",
        "\n        ",
        is_national_account === true
          ? el("button", {
                class: "secondary",
                type: "button",
                "data-open-candidate": id ?? "",
                "aria-describedby": description,
                ...disabled,
              },
              "Open account",
            )
          : el("button", {
                class: "primary",
                type: "submit",
                name: "company_id",
                value: id ?? "",
                "aria-describedby": description,
                formnovalidate: "",
                ...disabled,
              },
              "\n            Make this company a national account",
            ),
        "\n      ",
      );
    });
    $("#dialogBody").append(
      ...childNodes(
        el("div", { id: "nationalCandidates" },
          "\n      ", el("p", null, String(confirmation.hint ?? "")),
          "\n      ", el("ul", { class: "national-company-choices" }, candidateRows),
          "\n      ", el("div", { class: "field" },
            el("label", null,
              el("input", {
                type: "checkbox",
                name: "confirm_separate",
                required: "",
                checked: pending?.request.force_new ? "" : null,
                disabled: held ? "" : null,
              }),
              "\n        This is a separate company.",
            ),
          ),
          "\n      ", el("button", { type: "button", class: "text-button", id: "nationalEditDetails", disabled: held ? "" : null },
            "Edit account details",
          ),
          "\n    ",
        ),
      ),
    );
    $("#nationalCandidates").onclick = async (event) => {
      const button = event.target.closest("[data-open-candidate]");
      if (!button || button.disabled) return;
      const id = button.dataset.openCandidate;
      const hasAccount = () => state.accounts.some((item) => item.account_client_id === id);
      if (!hasAccount()) await loadHome().catch(error => {
        if (!state.accessDenied && error?.name !== 'AbortError')
          console.warn('Could not refresh the board to open an account', { name: error?.name });
      });
      if (!button.isConnected || !$("#formDialog").open || state.nationalCreations[key]) return;
      if (!hasAccount()) {
        $("#formError").textContent = "This account could not be opened. Try again.";
        $("#formError").hidden = false;
        return;
      }
      delete state.nationalConfirmations[key];
      $("#formDialog").close();
      openNationalAccount(id);
      $("#accountBack").focus();
    };
    $("#nationalEditDetails").onclick = onEdit;
  };
  openForm({context, title, submit:held ? 'Check creation outcome' : confirmation ? `Create ${separate}` : submit,
    form, national:{ name:held ? held.request.name || held.request.deal_name : null, disabled:Boolean(held || confirmation) },
    onSubmit:async data => {
      if (state.selfActor !== actor || accountId && account()?.account_client_id !== accountId)
        throw new Error('The account or signed-in partner changed. Reopen this form in its original account and session.');
      const pending = state.nationalCreations[key];
      const company = chooseCompany && confirmation?.candidates.find(({id}) => id === data.get('company_id'));
      if (company?.unavailable || company?.is_national_account === true) return false;
      if (!pending && confirmation && !company && data.get('confirm_separate') !== 'on')
        throw new Error(`Confirm this is a ${separate} before creating it.`);
      const args = pending?.request || (confirmation
        ? {...confirmation.request, ...(company ? {company_id:company.id} : {force_new:true})}
        : request(data));
      const started = beginCommand(state.nationalCreations, {operationKey:key,args,newKey:uuidv4});
      if (!started.started) throw new Error('Creation is still being sent. Wait for the server to answer.');
      state.nationalCreations = started.state;
      $('#nationalCreationFields').disabled = true;
      if (chooseCompany) renderCandidates();
      else for (const button of $$('#nationalCandidates button')) button.disabled = true;
      try {
        const result = await send(started.request);
        if (separate && result?.needs_confirm === true && result.ok !== false && !result.error && !result.conflict && !started.request.force_new &&
            !started.request.company_id && Array.isArray(result.candidates) && result.candidates.length && result.candidates.every(candidate => typeof candidate.id === 'string' && typeof candidate.name === 'string')) {
          state.nationalCreations = settleCommand(state.nationalCreations,key,{status:'conflict'});
          confirmation = {request:started.request,candidates:result.candidates,hint:result.hint};
          state.nationalConfirmations[key] = confirmation;
          renderCandidates();
          $('#dialogSubmit').textContent = `Create ${separate}`;
          $('#nationalCandidates li button')?.focus();
          return false;
        }
        if (result?.ok !== true || result.needs_confirm || result.error || result.conflict ||
            typeof result[receiptId] !== 'string' || !result[receiptId].trim() ||
            accountId && !started.request.next_deal_save && result.account_client_id !== accountId) {
          if (result?.ok === false || result?.error) throw Object.assign(new Error(result.hint || 'Creation was refused. Review the fields before trying again.'), {payload:{error:result.error || 'creation_refused',hint:result.hint}});
          throw new Error('Creation could not be confirmed. Check creation outcome before starting another record.');
        }
      } catch (error) {
        const classified = classifyCommandOutcome({error});
        const outcome = classified.reason === 'offline' && pending ? pending : classified;
        const unknown = outcome.status === 'unknown' && outcome.reason !== 'offline';
        state.nationalCreations = settleCommand(state.nationalCreations,key,unknown ? outcome : {status:'refused'});
        $('#nationalCreationFields').disabled = unknown || Boolean(confirmation);
        if (chooseCompany) {
          const refusal = error.payload?.error;
          const rejected = confirmation?.candidates.find(({id}) => id === started.request.company_id);
          if (rejected && refusal === 'not_found') rejected.unavailable = true;
          if (rejected && refusal === 'already_national_account') rejected.is_national_account = true;
          renderCandidates();
        } else {
          for (const button of $$('#nationalCandidates button')) button.disabled = unknown;
          const confirm = $('[name="confirm_separate"]');
          if (confirm) {
            confirm.disabled = unknown;
            if (!unknown) confirm.checked = false;
          }
        }
        $('#dialogSubmit').textContent = unknown ? 'Check creation outcome' : confirmation ? `Create ${separate}` : submit;
        if (unknown) throw new Error(commandMessage(outcome,'Creation'));
        if (error.payload?.error === 'research_evidence_required') throw new Error('Research evidence is required: the sub-client name did not match an existing client under this account. Choose New sub-client and provide reviewed sources.');
        throw error;
      }
      state.nationalCreations = settleCommand(state.nationalCreations,key,{status:'ok'});
      delete state.nationalConfirmations[key];
      // Creation is confirmed independently of whether the subsequent read works.
      showToast(success);
      try { await loadHome(); } catch { showToast('Creation confirmed. The board could not refresh; reload to see the current records.'); }
    }});
  renderCandidates();
  const retained = held?.request || confirmation?.request;
  if (retained) {
    const values = {...retained,client_mode:retained.research_evidence ? 'new' : 'existing'};
    const evidence = retained.research_evidence;
    if (evidence) {
      for (const [field,indexes] of Object.entries(evidence.field_evidence)) values[`research_${field}`] = evidence.sources[indexes[0]].url;
      const observed = new Date(evidence.sources[0].observed_at);
      values.research_observed_at = new Date(observed.getTime() - observed.getTimezoneOffset()*60000).toISOString().slice(0,16);
      values.research_discrepancies = evidence.discrepancies.join('\n');
    }
    for (const [name,value] of Object.entries(values)) {
      const input = $(`#nationalCreationFields [name="${name}"]`);
      if (input) input.value = value;
    }
  }
}

function marketAgentPicker(optional = false) {
  return [
    el("div", { class: "field" },
      el("label", { for: "agentSearch" }, "Search people"),
      "\n    ", el("input", { id: "agentSearch", maxlength: "100" }),
      "\n    ", el("button", { id: "agentFind", type: "button", class: "btn" }, "Find people"),
      "\n    ", el("small", { id: "agentSearchStatus", role: "status" }),
    ),
    "\n    ", el("div", { class: "field" },
      el("label", { for: "agentPerson" }, "Market agent", optional ? " (optional)" : ""),
      "\n    ", el("select", { id: "agentPerson", name: "agent_party_id", required: optional ? null : "" },
        el("option", { value: "" }, optional ? "No market agent" : "Choose a person"),
      ),
    ),
  ];
}

function wireMarketAgentPicker() {
  const input = $('#agentSearch'), people = $('#agentPerson'), status = $('#agentSearchStatus');
  let search;
  const placeholder = people.options[0];
  const clear = () => {
    search?.abort();
    people.replaceChildren(placeholder);
    people.value = '';
    status.textContent = '';
  };
  input.oninput = clear;
  $('#agentFind').onclick = async () => {
    clear();
    const query = input.value.trim();
    if (!query) { status.textContent = 'Enter a name to find people.'; return; }
    const request = new AbortController();
    search = request;
    status.textContent = 'Finding people…';
    try {
      const matches = await state.client.searchPeople(query, request.signal);
      if (request.signal.aborted) return;
      people.append(...matches.map(([id, name]) => new Option(name, id)));
      status.textContent = matches.length ? '' : 'No people matched that name.';
    } catch {
      if (!request.signal.aborted) status.textContent = 'People could not be loaded, so try again.';
    }
  };
}

function marketAgentForm(dealId) {
  const operationKey = `market-agent:${dealId}`;
  const deal = state.deals.get(dealId);
  const next = state.nextDealSaves;
  const form = next
    ? [el("p", null, "Current agent: ", String((deal.market_agent || "Unassigned") ?? "")), marketAgentPicker()]
    : { kind: "market-agent", agent: deal.market_agent || "", market: deal.market || "" };
  openForm({ operationKey, draftKey:next ? null : operationKey,
    title:`${next ? 'Market agent' : 'Market assignment'} — ${deal.name}`, submit:next ? 'Save market agent' : 'Save assignment', form,
    onSubmit:async (data) => {
      let request = state.commands?.pending(operationKey);
      if (!request && next) {
        const party = data.get('agent_party_id');
        if (!party) throw new Error('Choose an existing person as the market agent.');
        request = { deal:dealId, agent_party_id:party, seen_change_id:deal.seen };
      } else if (!request) {
        const current = (await state.client.getDeal(dealId))?.deal;
        if (current?.id !== dealId) throw new Error('The current record could not be verified. No write was sent.');
        state.deals.set(dealId, { ...deal, ...current });
        request = { deal:dealId, agent_name:data.get('agent_name'),
          ...(String(data.get('market') || '').trim() ? { market:String(data.get('market')).trim() } : {}), source:'partner stated in Deal Room',
          base_version: reviewedReplacementVersion(deal, current, ['market_agent', 'market'], operationKey) };
      }
      await appWrite(operationKey, request, async args => {
        const result = await state.client.setMarketAgent(args);
        if (result?.ok !== true || result.error || result.needs_confirm || result.deal_id !== dealId)
          throw Object.assign(new Error('Market assignment receipt is incomplete. Check outcome before changing it.'), { code:'unknown_outcome' });
        return result;
      });
      await loadHome(); showToast(`Market agent confirmed on ${deal.name}`);
    } });
  if (next) wireMarketAgentPicker();
}

function accountOwnerField(id, owner) {
  return el("div", { class: "field" },
    el("label", { for: id }, "Account owner"),
    el("select", { id: id, name: "owner" },
      "\n    ",
      ["joe", "dell"].map((partner) =>
        el("option", { value: partner, selected: owner === partner ? "" : null }, actorName(partner)),
      ),
      "\n  ",
    ),
  );
}

function addAccountForm() {
  const engine = state.nextDealSaves === true;
  const owners = [state.selfActor, state.selfActor === 'joe' ? 'dell' : 'joe'].map(value => [value,actorName(value)]);
  const form = engine
    ? [
        el("div", { class: "field" },
          el("label", { for: "accountName" }, "Company name"),
          el("input", { id: "accountName", name: "name", required: "" }),
        ),
        "\n    ",
        accountOwnerField("accountOwner", state.selfActor),
      ]
    : { kind: "account", owners };
  nationalCreationForm({ operationKey:'account', context:'National accounts', title:'Add national account', submit:'Create account', form,
    separate:engine ? 'separate company' : 'separate brand', chooseCompany:engine,
    request:data => ({
      name:String(data.get('name') || '').trim(), owner:String(data.get('owner')),
      ...(engine ? {next_deal_save:true} : {vertical:String(data.get('vertical') || '').trim(),research_evidence:nationalResearchEvidence(data)}),
    }),
    send:args => state.client.createNationalAccount(args), receiptId:'account_client_id', success:'National account created' });
}

function engineMarketDealForm(selected) {
  const accountId = selected.account_client_id;
  const form = [
    el("div", { class: "field" },
      el("label", { for: "marketDealName" }, "Deal name"),
      el("input", { id: "marketDealName", name: "name", required: "" }),
    ),
    "\n    ", el("div", { class: "field" },
      el("label", { for: "marketChoice" }, "Market"),
      "\n      ", el("select", { id: "marketChoice", name: "market_id", required: "" },
        el("option", { value: "" }, "Choose a market"),
      ),
      "\n      ", el("small", { id: "marketChoicesStatus", role: "status" }),
      "\n      ", el("button", { id: "marketChoicesReload", type: "button", class: "btn", hidden: "" }, "Reload choices"),
    ),
    "\n    ", el("div", { class: "field" },
      el("label", { for: "marketLocationMode" }, "Location"),
      el("select", { id: "marketLocationMode", name: "location_mode" },
        "\n      ", el("option", { value: "existing" }, "Existing location"),
        el("option", { value: "new" }, "New location"),
      ),
    ),
    "\n    ", el("div", { class: "field", id: "existingMarketLocation" },
      el("label", { for: "marketLocation" }, "Existing location"),
      "\n      ", el("select", { id: "marketLocation", name: "client_id", required: "" },
        el("option", { value: "" }, "Choose a location"),
      ),
    ),
    "\n    ", el("fieldset", { id: "newMarketLocation", hidden: "", disabled: "" },
      "\n      ", el("div", { class: "field" },
        el("label", { for: "marketLocationKind" }, "Location type"),
        el("select", { id: "marketLocationKind", name: "location_kind", required: "" },
          "\n        ", el("option", { value: "" }, "Choose a type"),
          el("option", { value: "person" }, "Person"),
          el("option", { value: "company" }, "Company"),
        ),
      ),
      "\n      ", el("div", { class: "field" },
        el("label", { for: "marketLocationName" }, "Name"),
        el("input", { id: "marketLocationName", name: "location_name", required: "" }),
      ),
      "\n    ",
    ),
    "\n    ",
    marketAgentPicker(true),
  ];
  const owner = state.selfActor;
  nationalCreationForm({ operationKey:`market:${accountId}`, accountId, context:selected.account_name, title:'Add market deal',
    submit:'Create market deal', form, request:data => {
      const name = String(data.get('name') || '').trim();
      const market_id = data.get('market_id');
      const market_agent_id = data.get('agent_party_id');
      const location = data.get('location_mode') === 'new'
        ? {new_location:{name:String(data.get('location_name') || '').trim(),kind:data.get('location_kind')}}
        : {client_id:data.get('client_id')};
      if (!name || !market_id || !(location.client_id || location.new_location?.name && location.new_location.kind))
        throw new Error('Enter a deal name and choose a market and location.');
      return {next_deal_save:true, account_client_id:accountId, name, market_id, owner, phase:'pending', reason:'start_up',
        ...location, ...(market_agent_id && {market_agent_id})};
    },
    send:args => state.client.createNationalMarketDeal(args), receiptId:'deal_id', success:`Market deal added to ${selected.account_name}` });
  wireMarketAgentPicker();
  const mode = $('#marketLocationMode'), existing = $('#existingMarketLocation'), added = $('#newMarketLocation');
  const market = $('#marketChoice'), location = $('#marketLocation'), status = $('#marketChoicesStatus');
  const reload = $('#marketChoicesReload');
  mode.onchange = () => {
    const creating = mode.value === 'new';
    existing.hidden = location.disabled = creating;
    added.hidden = added.disabled = !creating;
  };
  const loadChoices = async () => {
    reload.hidden = true;
    status.textContent = 'Loading markets and locations…';
    try {
      const choices = await state.client.getMarketDealChoices(accountId);
      market.append(...choices.markets.map(([id,name]) => new Option(name,id)));
      location.append(...choices.locations.map(([id,name]) => new Option(name,id)));
      mode.options[0].disabled = !choices.locations.length;
      if (!choices.locations.length) mode.value = 'new';
      mode.onchange();
      status.textContent = choices.markets.length ? '' : 'No markets are available.';
    } catch {
      status.textContent = 'Markets and locations could not be loaded.';
      reload.hidden = false;
    }
  };
  reload.onclick = loadChoices;
  void loadChoices();
}

function addMarketDealForm() {
  const selected = account();
  if (state.nextDealSaves) { engineMarketDealForm(selected); return; }
  nationalCreationForm({ operationKey:`market:${selected.account_client_id}`, accountId:selected.account_client_id, context:selected.account_name, title:'Add market transaction', submit:'Create market deal', form:{ kind:'market-deal', accountName:selected.account_name, existing:false },
    request:data => ({account_client_id:selected.account_client_id,
      ...Object.fromEntries(['client_name','deal_name','market','state','agent_name','segment'].map(field => [field,String(data.get(field) || '').trim()])),
      deal_type:'startup',phase:'pending',...(data.get('client_mode') === 'existing' ? {} : {research_evidence:nationalResearchEvidence(data)})}),
    send:args => state.client.createNationalMarketDeal(args), receiptId:'deal_id', success:`Market deal added to ${selected.account_name}` });
}

function accountOwnerForm() {
  const selected = account();
  const operationKey = `national-owner:${selected.account_client_id}`;
  const engine = state.nextDealSaves === true;
  const form = engine
    ? [accountOwnerField("newAccountOwner", selected.account_owner)]
    : { kind: "account-owner", owner: selected.account_owner };
  openForm({ operationKey, draftKey:operationKey, context:selected.account_name, title:'Change account owner', submit:'Save owner', form,
    onSubmit:async (data) => {
      let request = state.commands?.pending(operationKey);
      if (!request && engine) {
        const version = selected.base_version;
        if (!Number.isSafeInteger(version) || version < 0)
          throw new Error('Reload Deals before saving the account owner.');
        request = { account_client_id:selected.account_client_id, owner:data.get('owner'),
          base_version:version, next_deal_save:true };
      } else if (!request) {
        const board = await state.client.getBoard({ workspace: 'national_account' });
        if (board.actor !== state.selfActor) throw new Error('Session changed. Reopen this account before saving.');
        const current = board.accounts?.find(row => row.account_client_id === selected.account_client_id);
        if (!current) throw new Error('The current account could not be verified. No write was sent.');
        state.accounts = board.accounts;
        request = { account_client_id:selected.account_client_id, owner:data.get('owner'),
          base_version: reviewedReplacementVersion(selected, current, ['account_owner'], operationKey) };
      }
      await appWrite(operationKey, request, args => state.client.setNationalAccountOwner(args));
      try {
        await loadHome();
        showToast(`${selected.account_name} owner updated`);
      } catch { showToast('Owner saved. Reload Deals to see the current owner.'); }
    } });
}

function showConflict(conflict) {
  // Keep the request whole after an unanswered send. A second click must ask
  // about the same choice under the same key, never create a second decision.
  let request = null;
  openForm({ context:'Two edits crossed', title:`Choose the ${fieldLabel(conflict.field)} value`, submit:'Keep selected value', form:{ kind:'conflict', choices:[['a','Previously recorded value'],['b','Your proposed value']].map(([side,caption]) => ({
      side, caption, actor:actorName(conflict[side].actor), value:readableValue(conflict.field, conflict[side].value, { actorLabel:actorName }),
    })) },
    onSubmit:async (data) => {
      if (!request) request = { conflict_id:conflict.conflict_id, winner:data.get('winner'), idempotency_key:uuidv4() };
      // Once a resolution may have reached CARR, changing sides would reuse a
      // key with different arguments. Hold the selected side for reconciliation.
      for (const radio of $$('#dialogBody input[name="winner"]')) radio.disabled = true;
      try {
        await state.client.resolveConflict(request);
        await loadHome();
        showToast('Conflict resolved with both values preserved in history');
      } catch (error) {
        const outcome = classifyCommandOutcome({ error });
        if (outcome.status !== 'unknown' || outcome.reason === 'offline') {
          request = null; // The server refused, or the client never sent it.
          for (const radio of $$('#dialogBody input[name="winner"]')) radio.disabled = false;
        } else {
          $('#dialogSubmit').textContent = 'Check outcome';
        }
        throw error;
      }
    } });
}

async function openDeal(dealId, { close = false } = {}) {
  const params = new URLSearchParams({ deal: dealId });
  if (close) params.set('close', '1');
  const mode = new URLSearchParams(location.search).get('mode');
  if (mode) params.set('mode', mode);
  location.assign(`/deals?${params}`);
}

function agendaDeals() {
  let deals = [...state.deals.values()].filter((deal) => (deal.operating_state || 'active') === 'active');
  if (state.accountId) deals = deals.filter((deal) => deal.account_client_id === state.accountId);
  else deals = [];
  return deals.sort((a,b) => priority(b) - priority(a) || a.name.localeCompare(b.name));
}

async function startAgenda() {
  if (state.review) { renderAgendaView(); return true; }
  const deals = agendaDeals();
  if (!deals.length) return showToast('No active work in this agenda');
  const title = account()?.account_name || 'National account';
  return runScreenAction('agenda-start',{workspace_kind:'national_account',
    ...(state.accountId ? {account_client_id:state.accountId} : {})},'startReview','Start agenda',async result => {
    state.review = {sessionId:result.session_id,deals,index:0,reviewed:0,skipped:0,title};
    renderAgenda();
    $('#agendaTitle').focus();
  });
}

function renderAgenda() {
  const review = state.review;
  if (!review) return;
  if (!resolveCurrentRow(review.deals[review.index], state.deals)) return finishAgenda();
  renderAgendaView();
}

async function advanceAgenda(disposition) {
  const review = state.review;
  const deal = review?.deals[review.index];
  if (!review || !deal || review.advancing) return;
  review.advancing = true;
  try {
    return await runScreenAction(`agenda:${review.sessionId}`,{session_id:review.sessionId,deal:deal.id,disposition},'reviewDeal','Review record',async () => {
    if (state.review !== review) return;
    review[disposition === 'reviewed' ? 'reviewed' : 'skipped'] += 1;
    review.index += 1;
    renderAgenda();
    });
  } finally { review.advancing = false; }
}

async function finishAgenda(status = 'completed') {
  if (!state.review) return;
  const review = state.review;
  return runScreenAction(`agenda:${review.sessionId}`,{session_id:review.sessionId,status},'endReview','Finish agenda',async result => {
  state.review = null;
  renderAgendaView();
  await loadHome();
  showToast(status === 'completed' ? `Agenda finished · ${result.reviewed ?? review.reviewed} records reviewed` : 'Agenda closed without changing the review clock');
  });
}

function wireEvents() {
  document.addEventListener('click', async (event) => {
    try {
    if (event.target.closest('[data-clear-search]')) {
      state.query = ''; $('#search').value = '';
      render();
      const target = state.accountId ? $('#workspaceTitle')
        : $('#accountGrid:not([hidden]) [data-account]') || $('#rows .deal-link') || $('#workspaceTitle');
      target.focus({ preventScroll: true });
      return;
    }
    if (event.target.closest('[data-add-account]')) { addAccountForm(); return; }
    const accountButton = event.target.closest('[data-account]');
    if (accountButton) {
      openNationalAccount(accountButton.dataset.account);
      $('[data-account][aria-pressed="true"]')?.focus({ preventScroll: true });
      return;
    }
    const accountView = event.target.closest('[data-account-view]');
    if (accountView) { setAccountDealView(accountView.dataset.accountView); render(); return; }
    const retryWrite = event.target.closest('[data-retry-write]');
    // eslint-disable-next-line no-restricted-syntax -- Only an explicit retry-button click reconciles the retained cell-write request with its original idempotency key.
    if (retryWrite) { await retryCellWrite(retryWrite.dataset.retryWrite, retryWrite); return; }
    const operating = event.target.closest('[data-operating-state]');
    if (operating) {
      const dealId = operating.dataset.deal;
      // Restore from the open deal dialog is answered inside that dialog: the
      // modal's backdrop dims and covers a toast, and the row's Retry with it.
      if (operating.dataset.operatingState === 'active') await patchOperatingState(dealId, { state:'active' }, { surface:writeSurfaceFor(operating) });
      else { if ($('#dealDialog').open) $('#dealDialog').close(); parkDealForm(dealId); }
      return;
    }
    const phaseUndo = event.target.closest('[data-undo-phase], #closedDealsView [data-undo-invoice]'); if (phaseUndo) { await automaticPhase.undo(phaseUndo); return; }
    const agent = event.target.closest('[data-market-agent]'); if (agent) { marketAgentForm(agent.dataset.marketAgent); return; }
    const open = event.target.closest('[data-open-deal]') || event.target.closest('.account-deal-card')?.querySelector('[data-open-deal]');
    if (open) { await openDeal(open.dataset.openDeal); return; }
    const step = event.target.closest('[data-next-step],[data-agenda-step]');
    if (step) {
      try { await nextStepForm(step.dataset.nextStep || step.dataset.agendaStep); }
      catch (error) { showToast(error.message, { error: true }); }
      return;
    }
    if (event.target.closest('[data-close-deal]')) { $('#dealDialog').close(); return; }
    const undoButton = event.target.closest('[data-undo]'); if (undoButton) { await runUndo(undoButton.dataset.undo, undoButton); return; }
    const retry = event.target.closest('[data-screen-retry]'); if (retry) { await screenActions.get(retry.dataset.screenRetry)?.run(); return; }
    if (event.target.closest('[data-confirms-retry]')) { await loadConfirms(); return; }
    const confirm = event.target.closest('[data-confirm]'); if (confirm) {
      const proposal_id=confirm.closest('[data-proposal]').dataset.proposal, accept=confirm.dataset.confirm==='yes';
      await runScreenAction(`confirm:${proposal_id}`,{proposal_id,accept},'resolveConfirm','Suggestion',async () => {
        state.confirms=state.confirms.filter(p=>p.id!==proposal_id); renderConfirms();
        if(accept) await loadHome(); showToast(accept?'Suggestion confirmed':'Suggestion skipped');
      }); return;
    }
    if (state.callModeUi && await state.callModeUi.handleClick(event.target)) return;
    if (event.target.closest('[data-dialog-cancel]')) { $('#formDialog').close(); return; }
    } catch (error) {
      showToast(error.pendingRequest ? 'Outcome unknown. Repeat the same action to check its original request.' : error.message);
    }
  });

  document.addEventListener('change', async (event) => {
    if (event.target.matches('[data-phase]')) {
      const id = event.target.dataset.phase;
      const phase = event.target.value;
      if (columnByValue(phase)?.slug === CLOSED_SLUG) {
        event.target.value = state.deals.get(id)?.phase || '';
        await openDeal(id, { close: true });
      } else await patchField(id, 'phase', phase);
    }
    if (event.target.id === 'dealFilter') { state.filter = event.target.value; renderBoardOnly(); }
    if (event.target.matches('[data-owner]')) await patchField(event.target.dataset.owner,'owner',event.target.value || null);
  });

  $('#search').addEventListener('input', (event) => { state.query=event.target.value.trim(); render(); });
  $('#closedSearch').addEventListener('input', renderNationalClosedDeals);
  $('#accountBack').onclick = () => {
    const accountId = state.accountId;
    state.accountId = null;
    setAccountDealView('open');
    state.query = ''; $('#search').value = '';
    render();
    if (accountId) $(`[data-account="${CSS.escape(accountId)}"]`)?.focus({ preventScroll: true });
  };
  $('#stickyAddButton').onclick = addMarketDealForm;
  $('#nationalRefresh').onclick = async () => {
    const read = state.boardSync.refreshBoard({ reason: 'manual' });
    manualBoardRead = read;
    syncAccountRollup();
    try { await read; } finally {
      if (manualBoardRead === read) manualBoardRead = null;
      syncAccountRollup();
    }
  };
  $('#receiptsJump').onclick = goToReceipts;
  $('#ownerButton').onclick = accountOwnerForm;
  $('#callModeButton').onclick = () => state.callModeUi.open();
  $('#callModeStop').onclick = () => state.callModeUi.stop();
  $('#postCallRefresh').onclick = () => state.callModeUi.refreshPostCall();

  // Coming back is not the same as being current: BOTH reads start again from
  // scratch, and `force` supersedes whatever was left hanging when the
  // connection went away rather than queueing behind it. Without the forced
  // poll, a feed read that never answers would leave every later tick skipping
  // as "already polling" for the rest of the session.
  // eslint-disable-next-line no-restricted-syntax -- Online events only update offline banner and board-sync connectivity; the shared poller owns subsequent reads.
  window.addEventListener('online', () => {
    $('#offlineBanner').hidden = true;
    state.boardSync.setOnline(true);
  });
  window.addEventListener('offline', () => {
    $('#offlineBanner').hidden = false;
    state.boardSync.setOnline(false);
  });
}

async function boot() {
  // Theme and Color Assist live on <html>, set before paint by js/theme-boot.js
  // and kept current by the shell; this page reads them through css/tokens.css.
  const bootConfig = resolveDealroomBoot(location);
  const params = new URLSearchParams(location.search);
  if (params.get('mode') === 'live') $('#mondayReviewLink').href = '/deals?view=review&mode=live';
  window.addEventListener('popstate', () => {
    const current = new URLSearchParams(location.search);
    const id = linkedNationalAccount(current);
    if (id) { openNationalAccount(id, current.get('account_view') === 'closed' ? 'closed' : 'open'); return; }
    state.accountId = null;
    render();
  });
  const identity = deploymentIdentity(bootConfig.mode);
  state.mode = bootConfig.mode;
  const badge = $('#deploymentBadge');
  badge.textContent = identity.label;
  badge.dataset.mode = identity.mode;
  badge.title = identity.detail;
  badge.setAttribute('aria-label', identity.detail);
  state.client = await createClient(bootConfig.mode, bootConfig.options);
  state.boardSync = createBoardSync({
    readBoard: () => state.client.getBoard({ workspace:'all' }),
    readChanges: (cursor) => state.client.getChanges(cursor),
    usesChangeFeed: () => !state.boardFromEngine && !state.nextDealSaves && state.client.changeFeedEnabled !== false,
    // Only a snapshot that is still current reaches this callback, and it
    // already carries any value a confirmed local write is holding.
    applyBoard: (board, { snapshot }) => {
      state.boardSnapshot = snapshot;
      applyBoardSnapshot(board);
      // Editing defers the board's repaint, never the open account's locations.
      if (userIsEditing()) syncAccountRollup(); else renderPreservingFocus();
    },
    onStatus: setSync,
  });
  installCallMode();
  wireEvents();
  // The phone's tab row leaves the connection controls in the toolbar.
  const touch = matchMedia(TOUCH_LAYOUT);
  const placeStatus = () => (touch.matches ? $('#openDealToolbar') : $('#appTabsSlot')).append($('.deal-status'));
  placeStatus();
  touch.addEventListener('change', placeStatus);
  await loadHome();
  const linkedAccount = linkedNationalAccount(params);
  if (linkedAccount) openNationalAccount(linkedAccount, params.get('account_view') === 'closed' ? 'closed' : 'open');
  const linkedDeal = params.get('deal');
  // A tick that arrives while the last poll is still open is dropped by the
  // coordinator rather than run alongside it, so a slow answer cannot land
  // after a newer one. Both clocks run once a minute (MIN_POLL_MS) and sleep
  // while the tab is hidden or idle.
  mountVisibilityPoll({ lifecycle: true, poll: () => {
    return pollOnce().catch((error) => { console.error('Deal Room poll failed to render', error); return false; });
  } });
  // The backstop for what the feed cannot promise. A change whose commit landed
  // out of order with its recorded time can slip past the cursor, and a board
  // that only re-reads on news would then hold that wrong value for as long as
  // the page stayed open. This asks anyway. It coalesces with the feed-driven
  // and post-write refreshes through the same single-read queue, so it adds one
  // read per interval at most and none while another is already running. It
  // bounds how long the board goes without asking, never how old a value is.
  mountVisibilityPoll({ lifecycle: true, poll: () => {
    return state.boardSync.requestRefresh('periodic');
  } });
  if (linkedDeal && state.deals.has(linkedDeal)) {
    try {
      await openDeal(linkedDeal);
    } catch (error) {
      $("#dealDetail").replaceChildren(
        ...childNodes(
          el("header", null,
            el("h2", null, "Deal details unavailable."),
            el("button", { type: "button", class: "icon-button", "data-close-deal": "", "aria-label": "Close details" },
              "×",
            ),
          ),
        ),
      );
      $("#dealDialog").dataset.dealId = linkedDeal;
      $("#dealDialog").showModal();
      console.error("Linked deal details unavailable", error);
    }
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    void navigator.serviceWorker.register('/sw.js').catch(error => {
      if (error?.name !== 'AbortError') console.warn('Could not register the app service worker', { name: error?.name });
    });
  }
}

/**
 * The shell starts itself only when it is actually in its own page: `#rows` is
 * the board's root element. A harness that imports this module gets the
 * functions and none of the timers, reads or listeners.
 */
if (typeof document !== 'undefined' && document.getElementById('rows')) {
  boot().catch((error) => {
    console.error(error);
    document.body.prepend(
      ...childNodes(el("div", { class: "offline" }, "Deal Room could not start: ", String(error.message ?? ""))),
    );
  });
}

if (typeof document !== 'undefined') onDialogClosed(document.getElementById('dealDialog'), () => selectDocRecord(null, null));
