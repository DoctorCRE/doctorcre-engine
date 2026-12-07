import { dom, sameChildren } from "./ui-dom.generated.js";
import { saveStepItemProgress, stepChecklist } from './ui-step-item-progress.generated.js';
import { repeatDateMessage, repeatMark, repeatOptionNodes, writeStep } from "./ui-step-repeat.generated.js";
import { createSharedNote, sharedNotesOn } from './leads-workspace-app.js';
import { quickAddDeals, stepUnavailable, takeQuickAdd } from './ui-quick-add.generated.js';
import { boardPlaceholder, dealPlaceholder, dealTabs, requestedDealTab, workspaceTabs } from './ui-page-placeholders.generated.js';
import { mountDealPlan, signingCaption } from './ui-deal-plan.generated.js';
import { mountCommissionInstallment } from './ui-commission-installment.generated.js';
import { invoiceInstallmentVersion, projectInvoices, SPLIT_PENDING } from './invoice-tracker-model.js';
import { hasTourDrafts, legacyTourDraftScope, TOUR_DRAFT_KEYS } from './offline-tour-session.js';
import { createDayStore } from '../tours/day-store.js';
import { emailConversation, redactEmailAddresses, suggestionEmail } from './ui-deal-suggestion-email.generated.js';
import { createMcpRequests } from './mcp-requests.mjs';
import { dealPath, pathQuestion } from './ui-deal-path.generated.js';
import { clientPortalNodes, copyClientLink, mountClientCopy } from './ui-deal-client-portal.generated.js';
import { workCardNode } from './work-card.js';
import { bindCardQuickMenu } from './ui-card-menu.generated.js';
import { cardDueLabel } from './ui-card-due.generated.js';
import {
  attentionLine, automaticMoveNode, automaticPhaseReceipt, dealDueDate, dealNextStep, dealTypeFacts, lossReasonLabel, dealFactNodes, dealItemButton,
  missingNextStep, dealItemNodes, renderEndedDealList, invoiceCloseNodes, overdueFlagNode, phaseReceiptNodes, stepText,
} from './deal-items.js';
import { mountDealItemSheet } from './deal-item-sheet.js';
import { OWNER_FILTERS } from './owner-filters.js';
import { engagementWriterFor } from './prospect-engagement.mjs';
import { showToast } from './toast.js';
import { submitOnEnter } from './ui-keyboard-input.generated.js';
import { foldEmailBody } from './ui-email-fold.generated.js';
import { mountActivityEmailQuote, openActivityFind, renderDealActivity, renderLatestActivity, renderOverviewNoteForm, showActivityFilter } from './ui-deal-activity.generated.js';
import { filedSendOutcome } from './ui-send-outcome.generated.js';
import { dealInvoiceSection, dealOverviewCatchUpSlot, dealPeopleSection, dealProposalHolders, hasPendingProposalAsk, mountDealCatchUp, mountDealDate, mountDealSkills, mountHeldInvoices } from './ui-deal-overview-side.generated.js';
import { dealVendorNodes } from './deal-vendors.js';
import { openEngineClientWebsite, clientPortalLink } from './client-portal-link.js';
import { clearPrivateTextDrafts, privateSession, privateTextDraft, sessionFetch } from './private-session.js';
import { pageDocContext, selectDocRecord, setDocFilters, publishDocRead } from './doc-context.js';
import { createCommandDock } from './command-dock.js';
import { readWithDeadline } from './auto-refresh.mjs';
import { createCurrentRead, fetchRead } from './current-read.mjs';
import { preserveBoardFocus } from './board-focus.mjs';
import { mountLiveRefresh } from './ui-live-channel.generated.js';
import { showScrollThumbs } from './ui-scroll-thumb.generated.js';
import { performCommand, pendingCommand } from './command-feedback.mjs';
import { createLiveClient, dealTypeLabel, prospectClient, readCurrentStepDeal, readDealDetail } from './live-client.js';
import { emailSubject, emailPlaceholderText, loadEvidence, evidenceNodes } from './correspondence.js';
import { dealToursFromEngine, dealsSaveToEngine, deploymentIdentity, markPageEntryLoaded, resolveDealroomBoot } from './boot-mode.js';
import { dealsPageOrigin, returnToDealsPage } from './routes.js';
import { ACTOR_LABEL, authorLabel } from './client.js';
import { mountNotificationBadge, mountPrefs } from './shell.js';
import { formatCalendarDate } from './visual-system.js';
import { BUSINESS_TIME_ZONE, businessDay } from './business-date.js';
import {
  createBoardSync, batchTouchesBoard, HEALTH, SYNC_STATES,
} from './board-sync.mjs';
import {
  cellKey, createPhaseObserver, performFieldWrite, unresolvedFieldWrites, fieldWriteMessage, nextCellBase, prepareAutomaticPhaseUndo,
} from './field-write-reconciliation.mjs';
import {
  compareInstants, escapeText, fieldLabel, readableValue, ingestChangeEvents, receiptViews, receiptListNodes,
  receiptsSignature, createFeedProgress, observeChangeBatch, performUndo,
} from './change-receipts.mjs';
import {
  CLOSED_SLUG, COLUMNS, OPEN_COLUMNS, closedColumnCaption, columnBySlug, columnByValue,
  boardHeadline, columnLabel, completionPlan, groupByColumn, keyboardTarget,
  moveIntent, moveSummary, moveTitle, noteText, dealName,
} from './pipeline-model.js';
import { attentionReason, isClosedDeal, localDeals, overdueLabel, overdueSince } from './deal-review-model.js';
import {
  lostDeals, closedDeals, urgencyOrder, concise, invoiceClose, isPhaseMoveReceipt, isEngineDealDetail,
  dealNoteArgs, dealStepVersion, dealUpdateKey, nextStepKey, prepareNextStep,
  nationalMarketLabel, ordinaryOpenSteps, partnerDealStep, PARKING_REASONS, PHASE_TRIGGERS,
} from './local-deals-model.js';
import { sourceTime, stepOriginLabel } from './email-source-line.js';
import {
  mountActivityAttribution, dealTimelineNodes, dealUpdateNodes, criticalDateNodes, askDateReason,
  dealTimeline, dateCaption, calendarDay, changeText, importedHistoryEntries, timelineActor, CRITICAL_DATE_OPTIONS,
} from './deal-timeline.js';
import { uuidv4 } from './uuid.js';
import { linkedRecordNodes } from './ui-record-links.generated.js';
import { mountVisibilityPoll } from './visibility-poll.mjs';
import { mountSavedListViews } from './ui-saved-list-views.generated.js';
import { mountDealsBoardControls } from './ui-deals-board-controls.generated.js';
import { bindNoteBullets } from './ui-note-bullets.generated.js';
import { pageScroller } from './touch-layout.js';


const $ = (id) => document.getElementById(id);
const { el, fragment, template: templateNode } = dom(document);
const actorName = (slug) => ACTOR_LABEL[slug] || slug || 'Unassigned';
const incomingScope = new URLSearchParams(globalThis.location?.search);
const scopeFilters = new Set(['all', 'flagged', 'no-next-step']);
const listGrouping = new Set(['phase', 'owner', 'market', 'client']);
const listColumns = {
  critical: 'Next critical date',
  'step-date': 'Next step date',
  market: 'Market',
  activity: 'Last activity',
};

const state = {
  client: null,
  selfActor: null,
  mode: 'fixture',
  /** Rows by id, replaced wholesale by every applied snapshot. */
  deals: new Map(),
  boardSync: null,
  /** Per cell, the newest event SEEN for it — the base its next write sends. */
  fieldBase: new Map(),
  fieldWrites: {},
  presence: [],
  receipts: [],
  undo: {},
  feed: createFeedProgress(),
  receiptSignature: null,
  filter: ['joe','dell'].includes(incomingScope.get('owner')) ? incomingScope.get('owner') : 'all',
  personalScope: incomingScope.get('owner') === 'me',
  scopeFilter: scopeFilters.has(incomingScope.get('filter')) ? incomingScope.get('filter') : 'all',
  view: ['list','timeline','closed','lost'].includes(incomingScope.get('view')) ? incomingScope.get('view') : 'board',
  closedDeals: null,
  lostDeals: null,
  parkedOpen: false,
  closedOpen: false,
  boardFolds: new Set(),
  list: { groupBy: 'phase', folds: new Set(), columns: new Set(), parkedOpen: false },
  /** Ids, never rows: a lifted card, a chosen column, an open panel, a move in hand. */
  lifted: null,
  target: null,
  panelDeal: null,
  panelStepId: null,
  panelReturnTo: null,
  intent: null,
  boardStatus: 'starting',
  nextDealSaves: false,
  boardFromEngine: false,
  boardRead: false,
  openDealCount: undefined,
  prospectCount: null,
  unplaced: 0,
};

let prospects, listViewsTrigger, boardControls;
/** The phase Home linked to, focused once on the first painted board. */
let linkedColumn = incomingScope.get('column');

let commandState = {};
let dock = { record: () => {}, mount: () => {}, render: () => {}, forget: () => {} };
const operations = new Map();

function announce(text) {
  const live = $('dragLive');
  if (live) live.textContent = text;
}

function say(text) {
  const live = $('boardLive');
  if (live && live.textContent !== text) live.textContent = text;
}

const dateWords = (value) => (value ? formatCalendarDate(value) || value : 'no date recorded');
const phaseObserver = createPhaseObserver();

const automaticPhase = prepareAutomaticPhaseUndo({
  state, performCommand, newKey: uuidv4, render: renderBoard, report: announce,
  renderDetail: renderPhaseUndo, refreshDetail: () => refreshPanel({ fresh: true }),
  refreshedMessage: 'The deal page was refreshed.',
});

const phaseReceiptSnapshot = new WeakMap();

function renderPhaseUndo(detail = state.panelDetail) {
  const host = $('workspacePhaseMove');
  if (!host || !detail) return;
  const deal = detail.deal;
  const content = fragment(isEngineDealDetail(detail)
    ? phaseReceiptNodes(el, deal, automaticPhaseReceipt(deal, automaticPhase.detailFeedback(deal.id), {
        showEngineMoves: isPhaseMoveReceipt(deal.phase_change), canUndo: detail.next_deal_saves === true,
      }), null, true)
    : null);
  if (phaseReceiptSnapshot.get(host)?.isEqualNode(content)) return;
  const previous = host.querySelector('details');
  const focused = host.contains(document.activeElement);
  const toggle = focused && document.activeElement.matches('summary');
  phaseReceiptSnapshot.set(host, content.cloneNode(true));
  host.replaceChildren(content);
  const next = host.querySelector('details');
  if (next && previous?.open) next.open = true;
  if (focused) {
    const target = toggle ? next?.querySelector('summary') : host.querySelector('button');
    (target || $('panelBody').querySelector('[data-refresh-detail]'))?.focus({ preventScroll: true });
  }
}

const dealTitle = (deal) => dealName(deal.name);
function parkingAttributionHtml(deal) {
  if (deal.parked_automatically === true) return el("p", null, "Parked automatically");
  const parker = Object.hasOwn(ACTOR_LABEL, deal.parked_by) ? actorName(deal.parked_by) : '';
  return parker ? el("p", null, "Parked by ", parker) : '';
}
function parkingNoteText(deal) {
  return deal.parking_note === 'unverified import — 2026-10-01 records audit; revive if active' ? 'Imported Oct 1, not yet confirmed. Revive if still active.' : deal.parking_note;
}
function parkingDetailsHtml(deal) {
  const note = parkingNoteText(deal);
  const reason = PARKING_REASONS.get(deal.parking_reason);
  const timestamp = deal.parked_at ? new Date(deal.parked_at) : null;
  const day = Number.isFinite(timestamp?.getTime()) ? businessDay(timestamp) : null;
  return [reason ? el("p", null, reason) : el("p", null, "Parked"), note ? el("p", { "class": "note-original" }, note) : '', day ? el("p", null, "Parked on ", el("time", { "datetime": day }, dateWords(day))) : '', parkingAttributionHtml(deal)];
}
function parkFormHtml(nextDealSaves) {
  const fields = nextDealSaves
    ? [el("label", null,
      "Park reason",
      el("select", { "name": "reason", "required": "" },
        el("option", { "value": "" }, "Choose a reason"),
        Array.from(PARKING_REASONS, ([value, label]) => el("option", { "value": value }, label)),
      ),
    ), el("label", null, "Parking note (optional)", el("textarea", { "name": "note", "maxlength": "500" }))]
    : el("label", null, "Park reason", el("input", { "name": "reason", "maxlength": "500", "required": "" }));
  return el("details", { "class": "park-options" },
    el("summary", { "class": "park-control" }, "Park deal"),
    el("form", { "id": "detailParkForm" }, fields, el("button", { "class": "btn park-control", "type": "submit" }, "Park")),
  );
}
function dealOwnerFirstSteps(deal, actions) {
  const steps = ordinaryOpenSteps(actions);
  const ownerStep = steps.find(step => step.owner === deal.owner);
  return ownerStep ? [ownerStep, ...steps.filter(step => step !== ownerStep)] : steps;
}
function listNextStep(deal) {
  const [step] = state.boardFromEngine ? dealOwnerFirstSteps(deal, deal.open_actions) : [];
  const text = state.boardFromEngine ? (step ? stepText(step) : '') : noteText(deal.next_step).trim();
  return {
    text,
    day: calendarDay(state.boardFromEngine ? step?.due_on : text ? deal.next_date : null),
  };
}
function listNextStepHtml(deal, { text, day }) {
  const today = businessDay();
  const due = day && cardDueLabel(day, today);
  const label = due ? el("time", { "datetime": day, "data-tone": due.tone }, due.text)
    : text ? el("span", null, "No due date") : '';
  const legacyToday = state.boardFromEngine ? null : todayIso();
  const overdue = legacyToday && overdueLabel(overdueSince(deal, legacyToday), legacyToday);
  const late = state.boardFromEngine && due?.tone === 'late' && dealDueDate(day, today)?.late;
  const age = overdue ? overdueFlagNode(el, deal.id, dealTitle(deal), overdue)
    : late ? [el("span", null, " · "), el("span", null, late)] : '';
  const caption = label ? el("span", { "class": "deal-row-due", "data-tone": due?.tone || '' }, label, age) : age;
  const missing = state.boardFromEngine ? 'No next step set' : 'Next step missing';
  return el("div", { "class": "deal-row-next" },
    el("p", { "class": "next-line deal-list-next-step", ...(text ? { "title": text } : null) }, text || missing),
    state.list.columns.has('step-date') ? '' : caption,
  );
}
function dealAttentionHtml(deal) {
  return attentionReason(deal) ? el("span", { "class": "deal-attention-label" }, "Needs attention") : '';
}
function ownerMarkHtml(name) {
  return el("span", { "class": "owner", "title": `Owner: ${name}` },
    el("span", { "aria-hidden": "true" }, name === 'Unassigned' ? '?' : name.slice(0, 1)),
    el("span", { "class": "sr-only" }, "Owner: ", name),
  );
}
function cardAttentionHtml(deal) {
  const reason = attentionReason(deal) ?? '';
  if (!reason) return '';
  const reasonId = `board-attention-${deal.id}`;
  return [el("button", { "class": "deal-board-attention", "type": "button", "aria-label": `Needs attention: ${reason}`, "aria-expanded": "false", "aria-controls": reasonId },
    el("span", { "class": "deal-board-badge" }, "Needs attention"),
  ), el("span", { "class": "deal-board-reason", "id": reasonId, "hidden": "" }, reason)];
}
function cardHtml(deal) {
  const parked = deal.operating_state === 'parked';
  const pending = pendingCommand(state.fieldWrites, cellKey(deal.id, 'phase'));
  const moveAttrs = parked ? { tabindex: -1 } : {
    draggable: "true", tabindex: 0, "data-phase": deal.phase,
    "data-pending": pending ? "true" : null, "data-lifted": state.lifted === deal.id ? "true" : null,
  };
  const parkingLabel = deal.parking_reason === 'other' ? 'Parked' : PARKING_REASONS.get(deal.parking_reason) || 'Parked';
  const badge = parked ? el("span", { "class": "deal-board-badge" }, parkingLabel) : cardAttentionHtml(deal);
  return workCardNode(el, { variant: 'tile', className: `kanban-card deal-card${parked ? ' parked-card' : ''}`, heading: 'h4',
    attributes: { "data-id": deal.id, "data-shortcut-card": "", ...moveAttrs, "aria-label": `${dealTitle(deal)}, ${parked ? "Parked" : columnLabel(deal.phase)}` },
    title: el("button", { "class": "card-open", "type": "button", "data-open": deal.id, "data-shortcut-open": "" }, dealTitle(deal)),
    meta: [badge, ownerMarkHtml(actorName(deal.owner))] });
}
const closedDate = deal => deal.closed_on || deal.invoiced_on || deal.phase_at || '';

function closedCardHtml(deal, variant) {
  const row = variant === 'row';
  const label = deal.invoiced_on || deal.phase?.toLowerCase() === 'invoiced' ? 'Invoiced' : 'Closed';
  const day = calendarDay(deal.invoiced_on || closedDate(deal));
  const date = day ? [" · ", el("time", { "datetime": day }, dateCaption(day))] : '';
  return workCardNode(el, { variant, className: `kanban-card closed-card${row ? ' deal-row' : ' deal-card'}`, heading: 'h4',
    attributes: { "data-id": deal.id, "data-shortcut-card": row ? "" : null, tabindex: row ? 0 : -1 },
    title: el("button", { "class": "card-open", "type": "button", "data-open": deal.id, ...(row ? { "data-shortcut-open": "" } : null) },
      dealTitle(deal),
    ),
    meta: [el("span", { "class": "deal-board-badge" }, label, date), ownerMarkHtml(actorName(deal.owner))] });
}

function closedCardsHtml(deals) {
  return deals.map(deal => closedCardHtml(deal, 'tile'));
}

function rowHtml(deal) {
  const parked = deal.operating_state === 'parked';
  const attention = attentionReason(deal) !== null;
  const parking = parked ? el("div", { "class": "deal-row-parking" }, el("span", { "class": "deal-stage" }, columnLabel(deal.phase)), parkingSummaryHtml(deal)) : '';
  const website = parked && state.nextDealSaves ? clientPortalLink(el, deal.client_portal_url, deal.id) : '';
  const revive = parked ? el("button", { "class": "btn btn-quiet", "type": "button", "data-revive": deal.id }, "Revive") : '';
  const move = automaticPhaseReceipt(deal, null, { showEngineMoves: state.boardFromEngine, canUndo: false });
  const receipt = phaseReceiptNodes(el, deal, move, automaticMoveNode(el, deal));
  const vendors = dealVendorNodes(el, deal.vendors, { linkRecords: true });
  const nextStep = listNextStep(deal);
  return workCardNode(el, { variant: 'row', className: `kanban-card deal-row${parked && !state.boardFromEngine ? ' parked-card' : ''}`, heading: 'h4', attributes: { "data-id": deal.id, "data-shortcut-card": "", tabindex: 0, "data-attention": attention },
    title: el("button", { "class": "card-open", "type": "button", "data-open": deal.id, "data-shortcut-open": "" }, dealTitle(deal)),
    meta: [ownerMarkHtml(actorName(deal.owner)), dealAttentionHtml(deal)],
    body: [listNextStepHtml(deal, nextStep), dealListFactsHtml(deal, nextStep.day)],
    actions: [receipt, parking, website, revive, vendors] });
}
function parkingSummaryHtml(deal) {
  return state.nextDealSaves ? parkingDetailsHtml(deal)
    : [el("p", { "class": "next-line" }, parkingNoteText(deal) || deal.parking_reason?.replaceAll('_',' ') || 'Parked'), state.boardFromEngine ? parkingAttributionHtml(deal) : ''];
}
let dealCreation = null;
let nextDealCreation = false;
let prospectConversion = null;
let addDealPhase = null;
let unmountDealClientPicker;
let creatingDeal = false;
function syncDealCreation() {
  $('addDealFields').disabled = creatingDeal || Boolean(dealCreation);
  $('addDealSubmit').disabled = creatingDeal;
  $('addDealCancel').disabled = creatingDeal;
  $('addDealSubmit').textContent = creatingDeal ? 'Saving…' : dealCreation ? 'Check creation outcome' : 'Create deal';
}

async function openAddDeal(client = null, conversion = null, phase = null) {
  const dialog = $('addDealDialog');
  if (dialog.open) return;
  addDealPhase = phase;
  if (!dealCreation) {
    const prospect = conversion?.prospect;
    const next = state.nextDealSaves;
    const usePicker = Boolean(prospect || next);
    let mountDealClientPicker;
    if (usePicker) {
      try {
        ({ mountDealClientPicker } = await import('./ui-deal-prospects.generated.js'));
      } catch {
        showToast('Could not open Add deal. Try again.', { error: true });
        return;
      }
      if (dialog.open) return;
    }

    prospectConversion = conversion;
    nextDealCreation = next;
    unmountDealClientPicker?.();
    $('addDealForm').reset();
    $('addDealLegacyClient').hidden = usePicker;
    $('addDealClient').disabled = usePicker;
    const picker = $('addDealClientPicker');
    picker.hidden = !usePicker;
    unmountDealClientPicker = mountDealClientPicker?.(picker, {
      ...(prospect ? { prospect } : { client: client ?? undefined }),
      labels: { kind: fieldLabel('kind'), reason: fieldLabel('reason') },
      request: fetchRead, leaseDate: formatCalendarDate, onPick: () => { $('addDealError').textContent = ''; },
    });
    $('addDealOwner').value = prospect ? prospect.owner ?? '' : state.selfActor || 'joe';
    $('addDealStageLabel').textContent = usePicker ? 'Phase' : 'Stage';
    if (phase) $('addDealStage').value = phase;
    else $('addDealStage').selectedIndex = prospect ? 0 : 1;
    const legacyType = $('addDealType');
    dialog.classList.toggle('add-deal-with-terms', next);
    $('addDealTypeField').hidden = next;
    legacyType.disabled = next;
    legacyType.selectedIndex = 1;
    if (prospect) {
      $('addDealName').value = prospect.name;
      $('addDealNotes').value = prospect.latest_note?.summary ?? '';
    } else if (client) {
      $('addDealClient').value = client.name;
      $('addDealName').value = client.name;
    }
    $('addDealError').textContent = '';
  }
  syncDealCreation();
  dialog.showModal();
}
async function submitDeal(event) {
  event.preventDefault();
  if (creatingDeal) return;
  const errorBox = $('addDealError');
  if (!dealCreation) {
    const { client_id, kind, reason, renews_lease_id, ...args } = Object.fromEntries(new FormData($('addDealForm')));
    for (const name of ['name','client','notes']) args[name] = args[name].trim();
    if (!args.name || !args.client) {
      errorBox.textContent = 'Enter a deal name and an existing client.'; errorBox.focus(); return;
    }
    if ((nextDealCreation || prospectConversion) && !client_id) {
      errorBox.textContent = 'Choose a client from the matches.'; errorBox.focus(); return;
    }
    dealCreation = {...args, client_id, prospect_id: prospectConversion?.prospect.party_id,
      kind:kind || undefined, reason:reason || undefined, renews_lease_id,
      lane:'territory', next_deal_save:nextDealCreation, idempotency_key:uuidv4()};
  }
  const request = dealCreation;
  creatingDeal = true; syncDealCreation(); errorBox.textContent = '';
  try {
    const result = await state.client.createDeal(request);
    if (result?.status !== 'ok') throw new Error('Creation receipt unavailable');
    dealCreation = null;
    state.filter = request.owner; state.personalScope = false; state.scopeFilter = 'all';
    const url = new URL(location.href); url.searchParams.set('owner',request.owner); url.searchParams.delete('filter');
    if (request.prospect_id) {
      url.searchParams.delete('prospect');
      url.searchParams.delete('focus');
    }
    writeWorkspaceHistory({},url);
    await loadBoard();
    changeView('board');
    $('addDealDialog').close();
    const id = result.deal_id || result.deal?.id;
    if (request.prospect_id) {
      prospectConversion.completed();
      await openWorkspace(id);
    } else document.querySelector(`.kanban-card[data-id="${CSS.escape(id || '')}"] .card-open`)?.focus();
    showToast('Deal created');
  } catch (error) {
    if (error.creationRefused) {
      dealCreation = null;
      const clientOptions = 'Check the spelling or pick an existing client.';
      const reasons = {
        deal_save_unavailable: 'Adding a deal is temporarily unavailable.',
        subject_not_found: `There’s no client named “${request.client}”. ${clientOptions}`,
        not_a_client: `“${request.client}” is not an existing client. ${clientOptions}`,
        needs_disambiguation: 'More than one client matches. Use the client reference.',
        deal_name_exists: 'A deal with this name already exists. Use a distinct name.',
      };
      errorBox.textContent = error.creationHint || ((request.next_deal_save || error.payload?.error === 'reload_deals') && error.payload?.hint)
        || reasons[error.payload?.error] || 'Deal creation was refused. Check the client, name, type, and stage.';
    } else errorBox.textContent = 'Creation not confirmed. The original request is retained. Check creation outcome to finish the same deal, owner, and notes.';
    errorBox.focus();
  } finally { creatingDeal = false; syncDealCreation(); }
}

function renderClosedDeals() {
  const lost = state.view === 'lost';
  $('closedDealsTitle').textContent = lost ? 'Lost deals' : 'Closed deals';
  document.querySelector('label[for=closedSearch]').textContent = lost ? 'Search lost deals' : 'Search closed deals';
  const archived = lost ? state.lostDeals : state.closedDeals;
  let rows;
  if (state.boardFromEngine) {
    rows = (archived || []).filter(deal => deal.workspace_kind !== 'national_account' && !deal.account_client_id
      && (state.filter === 'all' || deal.owner === state.filter));
  } else {
    const records = new Map(state.deals);
    for (const deal of archived || []) records.set(deal.id, {...records.get(deal.id), ...deal});
    rows = (lost ? lostDeals : closedDeals)([...records.values()], state.filter, $('closedSearch').value);
  }
  renderEndedDealList($('closedDealsView'), {
    rows, dealTypeLabel, lost, fromEngine: state.boardFromEngine, canUndo: state.nextDealSaves, feedback: automaticPhase.feedback, unavailable: archived === null, unavailableMessage: '',
  });
  renderHistoryStatus(state.boardSync.status());
}

function renderHistoryStatus(status) {
  const archived = state.view === 'lost' ? state.lostDeals : state.closedDeals;
  const failed = !status.online || status.board_health === HEALTH.FAILED;
  const missing = status.board_health === HEALTH.OK && archived === null;
  const retry = (failed || missing) && (state.boardFromEngine || status.board_error_code === 'engine_unavailable');
  $('retryHistory').hidden = !retry;
  const message = retry ? `Could not load ${state.view} deals.`
    : archived === null ? (failed || missing ? 'Closed history is unavailable. Refresh to try again.' : 'Updating…') : '';
  const readStatus = $('closedReadStatus');
  if (readStatus.textContent !== message) readStatus.textContent = message;
  readStatus.hidden = !message;
}

// The board has one header band (flows B2). Status, refresh, Recent changes, Monday review and Add deal sit in
// the top bar on every screen; on a computer the open count and What counts? join the owner and view toolbar.
const phoneWidth = matchMedia('(max-width: 760px)');
function placeBoardHeading() {
  const topbar = $('appTopbar');
  const heading = $('boardHeading');
  if (topbar && heading.parentElement !== topbar) topbar.append(heading);
  const toolbar = document.querySelector('.board-toolbar');
  const summary = $('boardSummary');
  const summaryHome = phoneWidth.matches ? document.querySelector('.board-header') : toolbar;
  if (summaryHome && summary.parentElement !== summaryHome) summaryHome.append(summary);
}
phoneWidth.addEventListener('change', placeBoardHeading);

function visibleBoardDeals() {
  return localDeals([...state.deals.values()], state.personalScope ? state.selfActor : state.filter)
    .filter(d => state.scopeFilter !== 'flagged' || attentionReason(d) !== null)
    .filter(d => state.scopeFilter !== 'no-next-step' || missingNextStep(d));
}
function visibleClosedDeals() {
  const owner = state.personalScope ? state.selfActor : state.filter;
  const local = (state.closedDeals ?? (state.boardFromEngine ? [] : [...state.deals.values()])).filter(deal => {
    const phase = deal.phase?.toLowerCase();
    return deal.workspace_kind !== 'national_account' && !deal.account_client_id
      && deal.outcome !== 'lost' && phase !== 'dead' && phase !== 'lost'
      && (deal.outcome === 'won' || phase === 'closed' || phase === 'invoiced' || deal.closed_on || deal.invoiced_on);
  });
  if (!state.boardFromEngine && state.closedDeals === null && !local.length) return null;
  return local.filter(deal => owner === 'all' || deal.owner === owner)
    .sort((a, b) => closedDate(b).localeCompare(closedDate(a)) || dealTitle(a).localeCompare(dealTitle(b)));
}

function closedColumnHtml(deals) {
  return el("section", { "class": "closed-column", "data-column": "closed", "data-collapsed": !state.closedOpen, "aria-label": "Closed deals" },
    el("h3", null,
      el("button", { "type": "button", "data-collapse-stage": "closed", "aria-expanded": state.closedOpen, "aria-controls": "closedCards", "aria-label": `Closed · ${deals.length}` },
        el("span", null, "Closed"),
        el("small", null, deals.length),
      ),
    ),
    el("div", { "id": "closedCards", "class": "closed-cards", ...(state.closedOpen ? null : { "inert": "" }) },
      state.closedOpen ? closedCardsHtml(deals) : '',
    ),
  );
}

function toggleClosedColumn(button) {
  const column = button.closest('.closed-column');
  const cards = column.querySelector('.closed-cards');
  if (state.closedOpen && !cards.hasChildNodes()) cards.replaceChildren(fragment(closedCardsHtml(visibleClosedDeals() ?? [])));
  cards.inert = !state.closedOpen;
  column.dataset.collapsed = String(!state.closedOpen);
  button.setAttribute('aria-expanded', String(state.closedOpen));
}

function renderBoardMessage(status = state.boardSync?.status()) {
  const failed = status && (!status.online || [HEALTH.FAILED,HEALTH.RENDER_FAILED].includes(status.board_health));
  $('openDealsDefinitionOpen').hidden = failed || !state.boardRead;
  if (failed) {
    say('The board is unavailable. Refresh to try again.');
    return;
  }
  if (!state.boardRead) { say('Updating…'); return; }
  const unfiltered = !state.personalScope && state.filter === 'all' && state.scopeFilter === 'all';
  const headline = boardHeadline(groupByColumn(visibleBoardDeals()), unfiltered ? state.openDealCount : undefined);
  // Deals without a next step leave prospects out: they are not deals yet.
  const count = state.scopeFilter === 'no-next-step' ? null : state.prospectCount;
  say(typeof count === 'number' ? `${headline} · ${count} prospect${count === 1 ? '' : 's'}` : headline);
}

function toggleParked() {
  setParked(!(state.view === 'list' ? state.list.parkedOpen : state.parkedOpen));
}

function setParked(open) {
  if (state.view === 'list') {
    state.list.parkedOpen = open;
    saveDealListPreferences();
  } else state.parkedOpen = open;
  renderBoard();
}

function changeView(view) {
  state.view = view;
  const url = new URL(location.href);
  url.searchParams.set('view', view);
  writeWorkspaceHistory({}, url);
  renderBoard();
}

function dealListFactsHtml(deal, stepDate) {
  if (!state.list.columns.size) return '';
  const facts = {
    critical: formatCalendarDate(deal.next_critical_date?.due_on),
    'step-date': formatCalendarDate(stepDate),
    market: deal.market,
    activity: formatCalendarDate(deal.last_touch),
  };
  return el("div", { "class": "deal-list-facts" },
    Object.entries(listColumns)
    .filter(([key]) => state.list.columns.has(key))
    .map(([key, label]) => {
      const value = facts[key] || 'Not recorded';
      return el("div", { "class": "deal-list-fact", "title": value },
        el("span", { "class": "deal-list-fact-label" }, label, ": "),
        el("span", null, value),
      );
    }),
  );
}

function dealListGroups({ columns, unplaced }) {
  const groupBy = state.list.groupBy;
  if (groupBy === 'phase') {
    return unplaced.length ? [...columns, { slug: 'unplaced', label: 'Not recorded', deals: unplaced }] : columns;
  }
  const groups = new Map();
  for (const deal of [...columns.flatMap(column => column.deals), ...unplaced]) {
    const [id, name] = groupBy === 'owner' ? [deal.owner, actorName(deal.owner)]
      : groupBy === 'market' ? [deal.market_id || deal.market, deal.market]
      : [deal.client_id, deal.client_name];
    const label = id && name ? name : 'Not recorded';
    const slug = `${groupBy}:${id && name ? id : ''}`;
    if (!groups.has(slug)) groups.set(slug, { slug, label, deals: [] });
    groups.get(slug).deals.push(deal);
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label) || a.slug.localeCompare(b.slug));
}

function dealListGroupHtml({ slug, label, deals }, expanded, index) {
  const headingId = `deal-list-group-${index}`;
  const region = slug === "parked" ? { "aria-label": `${label} · ${deals.length}` } : { "aria-labelledby": headingId };
  const rows = !expanded ? [] : slug === 'closed'
    ? deals.map(deal => closedCardHtml(deal, 'row'))
    : urgencyOrder(deals, businessDay()).map(rowHtml);
  return el("section", { "class": "deal-list-phase", "data-column": slug, ...region },
    el("h3", { "id": headingId },
      el("button", { "type": "button", "data-collapse-stage": slug, "aria-expanded": expanded }, label, " ", el("small", null, deals.length)),
    ),
    "\n    ",
    rows,
    "\n  ",
  );
}

function dealListHtml(grouped, closed) {
  const groups = dealListGroups(grouped).map((group, index) =>
    dealListGroupHtml(group, !state.list.folds.has(group.slug), index));
  groups.push(dealListGroupHtml({ slug: 'parked', label: 'Parked', deals: grouped.parked }, state.list.parkedOpen, groups.length));
  if (closed) groups.push(dealListGroupHtml({ slug: 'closed', label: 'Closed', deals: closed }, state.closedOpen, groups.length));
  const columns = Object.entries(listColumns).filter(([key]) => state.list.columns.has(key));
  const headers = columns.map(([, label]) => el("span", null, label));
  return el("div", { "class": "deal-list", "data-facts": columns.length || null },
    el("div", { "class": "deal-list-head", "aria-hidden": "true" },
      el("span", null, "Deal"),
      el("span", null, "Next step"),
      el("span", null, "Owner"),
      headers,
    ),
    groups,
  );
}

// Until the first snapshot lands the board shows its shape; a failed or offline first read leaves it empty.
function renderBoardPlaceholder() {
  placeBoardHeading();
  const board = $('kanban');
  if (state.boardRead || ['closed','lost'].includes(state.view)) return;
  const status = state.boardSync.status();
  const reading = status.online && ![HEALTH.FAILED, HEALTH.RENDER_FAILED].includes(status.board_health);
  board.setAttribute('aria-busy', String(reading));
  board.replaceChildren(fragment(reading ? boardPlaceholder(document, state.view) : ''));
}

let closeWorkflowTodo;
async function showWorkflowTodo(item, opener) {
  const initial = state.panelDetail;
  if (initial?.checklist?.workflow?.state !== 'current' ||
      !initial.checklist.phases?.some(phase => phase.items.some(todo => todo.id === item && todo.position != null))) return;
  const deal = initial.deal.id;
  const { openWorkflowTodo } = await import('./ui-workflow-todo.generated.js');
  if (state.panelDeal !== deal || !opener.isConnected) return;
  closeWorkflowTodo?.();
  closeWorkflowTodo = openWorkflowTodo(opener, { deal, item, title: 'Workflow to-do', ports: state.client, initial,
    read: async () => {
      const applied = await refreshPanel({ changed: true });
      if (!applied || state.panelDeal !== deal) throw new Error('Deal changed');
      return state.panelDetail;
    } });
}

let boardTimeline;
let dealPlan;
function renderPlan(detail) {
  if (!detail?.plan) {
    dealPlan?.dispose(); dealPlan = null;
    return;
  }
  const host = $('workspace-plan');
  if (!host || (!dealPlan && workspaceTab !== 'plan')) return;
  dealPlan ??= mountDealPlan(host);
  dealPlan.update({
    mode: 'plan', today: businessDay(), viewer: state.selfActor, request: sessionFetch,
    reload: () => refreshPanel({ changed: true }), plan: detail.plan, deal: detail.deal.id,
    phase: columnByValue(detail.deal.phase)?.slug, steps: detail.next_actions || [],
    active: !isClosedDeal(detail.deal) && detail.deal.operating_state !== 'parked',
    kind: detail.deal.kind, canSave: state.nextDealSaves, statusHost: $('workspacePlanStatus'),
    openWorkflow: detail.checklist?.workflow?.state === 'current' ? {
      items: new Set(detail.checklist.phases?.flatMap(phase => phase.items.filter(todo => todo.position != null).map(todo => todo.id))),
      open: showWorkflowTodo,
    } : undefined,
  });
}

function renderBoard({ revealFocusedStage = false } = {}) {
  const board = $('kanban');
  if (!board) return;
  const timeline = state.view === 'timeline';
  $('boardTimeline').hidden = !timeline;
  $('boardTimelineTools').hidden = !timeline;
  const summary = $('boardSummary');
  placeBoardHeading();
  board.hidden = timeline || ['closed','lost'].includes(state.view);
  summary.hidden = timeline || ['closed','lost'].includes(state.view);
  $('closedDealsView').hidden = !['closed','lost'].includes(state.view);
  syncBoardControls();
  if (['closed','lost'].includes(state.view)) { renderClosedDeals(); return; }
  if (!state.boardRead) { renderBoardPlaceholder(); return; }
  board.removeAttribute('aria-busy');
  if (board.dataset.pressed === 'true' || board.dataset.quickMenuOpen === 'true' || board.querySelector('[data-dragging="true"]')) { state.paintDeferred = true; return; }
  state.paintDeferred = false;
  const rows = visibleBoardDeals();
  setDocFilters({ owner: state.personalScope ? state.selfActor : state.filter, filter: state.scopeFilter });
  if (state.panelDeal) {
    if (state.panelDetail) publishDocRead('getDeal', state.panelDetail, [state.panelDeal]);
    selectDocRecord('deal', state.panelDeal);
  }
  publishDocRead('getBoard', { deals: rows });
  renderBoardMessage();
  if (timeline) {
    boardTimeline ??= mountDealPlan($('boardTimeline'));
    const deals = rows.flatMap(deal => {
      const phase = columnByValue(deal.phase)?.slug;
      return phase && deal.timeline ? [{ ...deal, phase }] : [];
    });
    boardTimeline.update({ mode: 'board', deals, toolsHost: $('boardTimelineTools'), today: businessDay(), viewer: state.selfActor,
      request: sessionFetch, reload: loadBoard, canSave: state.nextDealSaves });
    return;
  }
  const grouped = groupByColumn(rows);
  const closed = visibleClosedDeals();
  state.unplaced = grouped.unplaced.length;
  const focusedStage = board.contains(document.activeElement) ? document.activeElement?.dataset?.collapseStage : null;
  const lane = $('prospectsLane');
  const list = state.view === 'list';
  const scroller = pageScroller();
  const pageTop = scroller.scrollTop;
  const boardTop = board.scrollTop;
  const columnTops = new Map([...board.querySelectorAll('.kanban-column')]
    .map(column => [column.dataset.column, column.scrollTop]));
  preserveBoardFocus({ board, document, announce, paint() {
    for (const child of [...board.children]) if (child !== lane) child.remove();
    const content = fragment(list ? dealListHtml(grouped, closed) : [grouped.columns.map((column) => {
      const cards = urgencyOrder(column.deals, businessDay());
      const collapsed = state.boardFolds.has(column.slug);
      const chosen = state.lifted && state.target === column.slug;
      return el("section", { "class": "kanban-column", "data-column": column.slug, ...(!state.boardFromEngine && !cards.length && !state.showEmptyStages ? { "data-hide-empty": "true" } : null), "data-collapsed": collapsed, ...(chosen ? { "data-drop": "true" } : null), "aria-label": `${column.label}, ${cards.length} cards` },
        el("h3", { "title": PHASE_TRIGGERS[column.slug] },
          el("button", { "type": "button", "data-collapse-stage": column.slug, "aria-expanded": !collapsed, "aria-label": `${collapsed ? 'Expand' : 'Collapse'} ${column.label}` },
            el("span", null, column.label),
            el("small", null, cards.length),
          ),
        ),
        "\n        ",
        collapsed ? '' : [cards.map(cardHtml), el("button", { "class": "column-add", "type": "button", "data-add-to": column.value, "aria-label": `Add deal to ${column.label}` },
          "+ Add deal",
        )],
        "\n      ",
      );
    }), closed ? closedColumnHtml(closed) : '', state.boardFromEngine ? '' : emptyStagesNote(grouped.columns.filter(c => !c.deals.length).length), el("details", { "class": "parked-lane", ...(state.parkedOpen ? { "open": "" } : null) },
      el("summary", null, "Parked · ", grouped.parked.length),
      el("div", { "class": "parked-cards" }, grouped.parked.map(cardHtml)),
    )]);
    if (!lane) board.prepend(content);
    else if (list) lane.before(content);
    else lane.after(content);
  } });
  const note = $('boardNote');
  if (note) {
    note.hidden = state.unplaced === 0;
    note.textContent = state.unplaced
      ? `${state.unplaced} deals need a phase`
      : '';
  }
  showProspects();
  const stage = focusedStage ?? linkedColumn;
  linkedColumn = null;
  for (const column of board.querySelectorAll('.kanban-column')) column.scrollTop = columnTops.get(column.dataset.column) ?? 0;
  board.scrollTop = boardTop;
  scroller.scrollTop = pageTop;
  if (stage) board.querySelector(`[data-collapse-stage="${CSS.escape(stage)}"]`)?.focus({ preventScroll: Boolean(focusedStage) && !revealFocusedStage });
  renderPendingWrites();
}

const emptyStagesNote = count => count ? el("p", { "class": "stages-hidden" },
  el("span", null,
    state.showEmptyStages ? `Showing ${count} stage${count === 1 ? '' : 's'} with no deals` : `${count} stage${count === 1 ? '' : 's'} hidden`,
  ),
  " ",
  el("button", { "type": "button", "data-toggle-empty-stages": "", "aria-pressed": Boolean(state.showEmptyStages) },
    el("span", { "aria-hidden": "true" }, state.showEmptyStages ? '− ' : '+ '),
    state.showEmptyStages ? 'Hide empty stages' : 'Show empty stages',
  ),
) : '';

function boardControlsState() {
  if (!OWNER_FILTERS.some((entry) => entry.value === state.filter)) state.filter = 'all';
  const timeline = state.view === 'timeline';
  const history = ['closed', 'lost'].includes(state.view);
  return {
    owners: OWNER_FILTERS,
    owner: state.filter,
    view: state.view,
    timelineEnabled: state.boardFromEngine,
    parkedVisible: !timeline && !history,
    parkedOpen: state.view === 'list' ? state.list.parkedOpen : state.parkedOpen,
    listOptionsVisible: state.view === 'list' && state.boardRead,
    groupBy: state.list.groupBy,
    columns: [...state.list.columns],
  };
}

function syncBoardControls() {
  boardControls?.update(boardControlsState());
  if (listViewsTrigger) listViewsTrigger.hidden = !(state.view === 'list' && state.boardRead);
}

function mountBoardControls() {
  const host = $('dealsBoardControls');
  if (!host) return;
  boardControls = mountDealsBoardControls(host, boardControlsState(), {
    onOwnerChange: (owner) => {
      state.personalScope = false;
      state.filter = owner;
      writeDealFilters();
    },
    onViewChange: changeView,
    onParkedToggle: setParked,
    onGroupByChange: (groupBy) => {
      if (!listGrouping.has(groupBy)) return;
      state.list.groupBy = groupBy;
      saveDealListPreferences();
      renderBoard();
    },
    onColumnChange: (column, checked) => {
      if (!Object.hasOwn(listColumns, column)) return;
      if (checked) state.list.columns.add(column);
      else state.list.columns.delete(column);
      saveDealListPreferences();
      renderBoard();
    },
  });
}

function renderStatus(status) {
  if (state.view === 'closed' || state.view === 'lost') {
    // A failed first read must reveal the history view so Retry is visible.
    if (status.board_error_code === 'engine_unavailable' && $('closedDealsView').hidden) renderBoard();
    else renderHistoryStatus(status);
  }
  renderBoardMessage(status);
  state.boardStatus = status.state;
  const label = status.state === SYNC_STATES.OFFLINE ? 'Offline'
    : status.state === SYNC_STATES.ERROR ? 'Board view error'
    : status.state === SYNC_STATES.RECONNECTING ? 'Reconnecting'
    : status.state === SYNC_STATES.READY ? 'Current'
    : 'Updating…';
  const orbState = status.state === SYNC_STATES.READY ? 'healthy'
    : status.state === SYNC_STATES.ERROR || status.state === SYNC_STATES.OFFLINE ? 'urgent'
    : status.state === SYNC_STATES.RECONNECTING ? 'attention' : 'refreshing';
  $('boardOrb')?.setAttribute('data-state', orbState);
  const badge = $('boardStatus');
  badge.dataset.state = orbState;
  badge.hidden = !['urgent', 'attention'].includes(orbState);
  const text = $('boardStatusLabel');
  if (text && text.textContent !== label) text.textContent = label;
  const asOf = $('boardAsOf');
  if (asOf) {
    asOf.textContent = [HEALTH.FAILED,HEALTH.RENDER_FAILED].includes(status.board_health) || !status.online ? 'Unavailable' : status.last_read_at
      ? `Updated ${new Date(status.last_read_at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',hour12:true})}`
      : [SYNC_STATES.STARTING, SYNC_STATES.SYNCING].includes(status.state) ? '' : 'Unavailable';
  }
}

function renderPendingWrites() {
  const node = $('pendingWrites');
  if (!node) return;
  const pending = unresolvedFieldWrites(state.fieldWrites);
  node.hidden = pending.length === 0;
  if (!pending.length) { node.replaceChildren(); return; }
  node.replaceChildren(fragment([el("b", null, "Unconfirmed changes · ", pending.length), pending.map((entry) => {
      const name = state.deals.get(entry.deal)?.name || 'a record this board is not showing right now';
      const button = el("button", { class: "btn btn-quiet", type: "button" }, "Send again");
      button.dataset.retryWrite = entry.cell;
      return el("span", null, fieldLabel(entry.field), " on ", name, " — not confirmed\n        ", button);
    })]));
}

function renderReceipts() {
  const list = $('receiptsList');
  if (!list) return;
  const engineDeals = state.boardFromEngine || state.nextDealSaves;
  const views = !engineDeals && state.feed.caught_up
    ? receiptViews(state.receipts, { selfActor: state.selfActor, undo: state.undo, now: Date.now() })
    : [];
  const count = $('receiptsCount');
  if (count) count.textContent = String(views.length);
  const signature = engineDeals ? 'engine-deals' : receiptsSignature(views);
  if (signature === state.receiptSignature) return;
  state.receiptSignature = signature;
  list.replaceChildren(fragment(views.length ? receiptListNodes(el, views.map(view => ({...view, can_undo:false}))) : el("li", { "class": "receipt" },
    el("p", { "class": "receipt-line" },
      engineDeals ? 'Open a deal to see its recent changes.' : 'Nothing has changed in this session yet.',
    ),
  )));
}


function noteCellBase(cell, event) {
  if (!event?.id) return;
  const seen = { id: event.id, recorded_at: event.recorded_at ?? null };
  state.fieldBase.set(cell, nextCellBase(state.fieldBase.get(cell) || null, seen));
}

// Device layout preferences survive sign-out, like dealroom-theme.
const boardFoldKey = (actor, phase) => `dealroom-board-fold:${actor}:${phase}`;

function reportDealStorageFailure(operation, error) {
  if (error?.name === 'SecurityError' || error?.name === 'QuotaExceededError') return;
  console.warn('Deals storage operation failed', { operation, name: error?.name });
}

function reportDealFailure(operation, error) {
  if ([401, 403].includes(error?.status) || error?.name === 'AbortError') return;
  console.warn('Deals operation failed', { operation, name: error?.name });
}

function readBoardFolds(actor) {
  if (actor) {
    try {
      return new Set(OPEN_COLUMNS.map(({ slug }) => slug)
        .filter(slug => localStorage.getItem(boardFoldKey(actor, slug)) === 'true'));
    } catch (error) {
      reportDealStorageFailure('read board layout', error);
    }
  }
  return new Set();
}

const listPreferencesKey = actor => `dealroom-list-preferences:${actor}`;

function readDealListPreferences(actor) {
  let saved;
  try { if (actor) saved = JSON.parse(localStorage.getItem(listPreferencesKey(actor))); }
  catch (error) {
    if (!(error instanceof SyntaxError)) reportDealStorageFailure('read list layout', error);
  }
  return {
    groupBy: listGrouping.has(saved?.groupBy) ? saved.groupBy : 'phase',
    parkedOpen: saved?.parkedOpen === true,
    folds: new Set(Array.isArray(saved?.folds) ? saved.folds.filter(value => typeof value === 'string') : []),
    columns: new Set(Array.isArray(saved?.columns) ? saved.columns.filter(value => Object.hasOwn(listColumns, value)) : []),
  };
}

function saveDealListPreferences() {
  if (!state.selfActor) return;
  const { groupBy, folds, columns, parkedOpen } = state.list;
  try {
    localStorage.setItem(listPreferencesKey(state.selfActor), JSON.stringify({ groupBy, folds: [...folds], columns: [...columns], parkedOpen }));
  } catch (error) {
    reportDealStorageFailure('save list layout', error);
  }
}

function writeDealFilters() {
  const url = new URL(location.href);
  for (const [key, value] of [['owner', state.personalScope ? 'me' : state.filter], ['filter', state.scopeFilter]]) {
    if (value === 'all') url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  writeWorkspaceHistory({}, url);
  syncBoardControls();
  renderBoard();
}

function mountDealListViews() {
  listViewsTrigger = mountSavedListViews($('dealsBoardControls').parentElement, {
    feedbackAfter: $('boardLive'),
    list: () => 'deals-list',
    actor: async () => {
      const actor = state.selfActor;
      if (state.view !== 'list' || !state.boardRead || !actor) return null;
      const session = privateSession();
      if (!session) return actor;
      const verified = await session.verify();
      return verified.actor.slug === state.selfActor && state.view === 'list' ? verified.actor.slug : null;
    },
    capture: () => new URLSearchParams({
      owner: state.personalScope ? 'me' : state.filter,
      filter: state.scopeFilter,
      group: state.list.groupBy,
    }).toString(),
    apply: saved => {
      const params = new URLSearchParams(saved);
      const owner = params.get('owner') || 'all';
      const filter = params.get('filter') || 'all';
      const group = params.get('group') || 'phase';
      const validOwner = owner === 'me' || OWNER_FILTERS.some(entry => entry.value === owner);
      const validFilter = scopeFilters.has(filter);
      const validGroup = listGrouping.has(group);
      state.personalScope = owner === 'me';
      state.filter = state.personalScope ? state.selfActor : validOwner ? owner : 'all';
      state.scopeFilter = validFilter ? filter : 'all';
      state.list.groupBy = validGroup ? group : 'phase';
      saveDealListPreferences();
      writeDealFilters();
      return !(validOwner && validFilter && validGroup);
    },
  });
  listViewsTrigger.hidden = true;
}

function applyBoardSnapshot(board, { ticket }) {
  const previousPanelRow = state.deals.get(state.panelDeal);
  const previousActor = state.selfActor;
  const firstRead = !state.boardRead;
  state.boardRead = true;
  const saveSwitchChanged = Boolean(state.nextDealSaves) !== (board.next_deal_saves === true);
  state.selfActor = board.actor || state.client.selfActor || state.selfActor;
  state.nextDealSaves = board.next_deal_saves === true;
  const boardFromEngine = board.board_from_engine === true;
  const boardSourceChanged = state.boardFromEngine !== boardFromEngine;
  state.boardFromEngine = boardFromEngine;
  const count = board.open_deals?.count;
  // Legacy boards do not return a metric; an unavailable metric must not be recomputed.
  state.openDealCount = board.open_deals === undefined ? undefined : Number.isSafeInteger(count) && count >= 0 ? count : null;
  $('mondayReviewLink').hidden = board.engine_prospects !== true;
  syncProspects(board.engine_prospects === true);
  if (boardSourceChanged || saveSwitchChanged) renderReceipts();
  const actorChanged = previousActor && previousActor !== state.selfActor;
  if (firstRead || previousActor !== state.selfActor) {
    state.boardFolds = readBoardFolds(state.selfActor);
    state.list = readDealListPreferences(state.selfActor);
  }
  bindDraftActor(state.selfActor);
  if (actorChanged || saveSwitchChanged) automaticPhase.clear();
  if (actorChanged) {
    pageDocContext?.clear();
    const contextRead = pageDocContext?.begin('getBoard');
    pageDocContext?.finish(contextRead, board);
    ++panelReadSequence;
    state.panelDetail = null;
    dealPlan?.dispose(); dealPlan = null;
    disposeOverviewPanels();
    disposeActivityAttribution();
    disposePanelCallReview();
    disposePanelEmailFollowups();
    $('panelTitle').textContent = 'Deal';
    $('workspaceFacts').replaceChildren();
    $('panelBody').replaceChildren(dealPlaceholder(document));
  }
  if (state.personalScope && ['joe','dell'].includes(state.selfActor)) state.filter = state.selfActor;
  state.lostDeals = Array.isArray(board.lost_deals) ? board.lost_deals : null;
  state.closedDeals = Array.isArray(board.closed_deals) ? board.closed_deals : null;
  state.deals = new Map((board.deals || []).map((deal) => [deal.id, deal]));
  phaseObserver.observeBoard(state.deals.values());
  for (const deal of state.deals.values()) {
    for (const [field, seen] of Object.entries(deal.field_base || {})) {
      noteCellBase(cellKey(deal.id, field), seen);
    }
  }
  syncBoardControls();
  renderBoard();
  if (actorChanged && state.panelDeal) {
    void refreshPanel();
    return;
  }
  syncUpdateForm();
  if (!previousActor && state.panelDetail) mountDealSharedNote(state.panelDetail);
  if (!previousPanelRow && state.panelDetail && state.deals.has(state.panelDeal)) {
    const template = document.createElement('div'); template.replaceChildren(fragment(workspaceHtml(state.panelDetail)));
    for (const section of ['path', 'board-controls', 'prospect']) {
      const selector = `[data-detail-read="${section}"]`;
      $('panelBody').querySelector(selector)?.replaceWith(template.querySelector(selector));
      if (section === 'path') revealCurrentPhase();
    }
  }
  if (!state.panelDeal || $('recordPanel')?.hidden) return;
  const rowChanged = ticket.reason !== 'live-notice' && previousPanelRow
    && JSON.stringify(previousPanelRow) !== JSON.stringify(state.deals.get(state.panelDeal));
  if ((state.panelDetail && saveSwitchChanged) || rowChanged) {
    void refreshPanel({changed:true});
  }
}

function dealTarget(deal) {
  return { kind: 'deal', id: deal.id, label: dealName(deal.name) };
}

function canAddDealDate(detail) {
  return detail?.next_deal_saves === true && Number.isSafeInteger(detail.deal.seen);
}

function quickAddDisabledReason(kind) {
  if (kind === 'deal') return state.boardRead ? null : 'Deal creation is unavailable. Wait for Deals to load.';
  if (kind === 'prospect' && (!state.nextDealSaves || !$('prospectsLane')))
    return 'Prospect creation is unavailable.';
  if (kind === 'step' && !state.nextDealSaves && !canEditOwnDealStep(state.panelDetail))
    return stepUnavailable;
  if (kind === 'critical-date' && !state.nextDealSaves && !canAddDealDate(state.panelDetail))
    return 'Critical date saves are unavailable.';
  if (!state.selfActor) return 'Sign in to add to a record.';
  return null;
}

function openDealEditor({ kind, deal }) {
  if (state.panelDetail?.deal.id !== deal || !state.selfActor) return false;
  selectWorkspaceTab('overview');
  if (kind === 'critical-date') {
    const add = $('workspace-overview').querySelector('[popovertarget="addDatePanel"]');
    if (!add) return false;
    add.click();
    $('criticalDateKind').focus();
    return true;
  }
  if (kind === 'step') {
    const step = $('dealUpdateStep');
    if (!canEditOwnDealStep(state.panelDetail) || !step || step.disabled) return false;
    $('detailNextStepEditor').open = true;
    step.focus();
    return true;
  }
  const note = $('overviewNote') ?? $('dealUpdate');
  if (!note || note.disabled) return false;
  for (const id of ['detailNextStepEditor', 'detailNoteEditor']) {
    const disclosure = $(id);
    if (disclosure?.contains(note)) disclosure.open = true;
  }
  note.focus();
  return true;
}

function openProspectFromQuickAdd() {
  const lane = $('prospectsLane');
  if (!lane || lane.hidden || state.panelDeal || !['board', 'list'].includes(state.view)) return false;
  const open = () => {
    if (!lane.isConnected || privateSession()?.revoked || state.panelDeal) return true;
    const editor = lane.querySelector('.prospect-add input[aria-label="Prospect name"]');
    if (editor) editor.focus();
    const button = lane.querySelector('button[aria-label="Add prospect"]');
    button?.click();
    return Boolean(editor || button);
  };
  if (!open()) {
    const waiting = new AbortController();
    const observer = new MutationObserver(() => {
      if (!open()) return;
      observer.disconnect();
      waiting.abort();
    });
    AbortSignal.timeout(5000).addEventListener('abort', () => {
      observer.disconnect();
      if (lane.isConnected && !state.panelDeal && !privateSession()?.revoked)
        showToast('Could not open Add prospect. Try again.', { error: true });
    }, { once: true, signal: waiting.signal });
    observer.observe(lane, { childList: true, subtree: true });
  }
  return true;
}

function openQuickAddForm(action) {
  if (quickAddDisabledReason(action.kind) || privateSession()?.revoked) return false;
  if (action.kind === 'deal') {
    void openAddDeal();
    return true;
  }
  if (action.kind === 'prospect') return openProspectFromQuickAdd();
  if (state.panelDeal === action.deal) return openDealEditor(action);
  void openWorkspace(action.deal, document.activeElement).then(() => {
    if (state.panelDeal === action.deal && !openDealEditor(action))
      showToast('This form is unavailable for the selected deal.', { error: true });
  });
  return true;
}

function showProspects() {
  const lane = $('prospectsLane');
  if (lane) lane.hidden = state.scopeFilter === 'no-next-step';
  prospects?.show(state.filter, state.scopeFilter === 'flagged', state.selfActor, state.nextDealSaves, state.view === 'list' ? 'row' : 'tile');
}

function syncProspects(enabled) {
  let lane = $('prospectsLane');
  if (!enabled) {
    prospects?.dispose();
    lane?.remove();
    prospects = undefined;
    state.prospectCount = null;
    return;
  }
  if (lane) { prospects?.refresh(); return; }
  lane = document.createElement('section');
  lane.id = 'prospectsLane';
  lane.className = 'kanban-column';
  lane.setAttribute('aria-labelledby', 'prospects-title');
  $('kanban').prepend(lane);
  void import('./ui-deal-prospects.generated.js').then(({ mountProspects }) => {
    if (!lane.isConnected) return;
    prospects = mountProspects(lane, prospectClient(state.client), count => {
      state.prospectCount = count;
      renderBoardMessage();
    }, authorLabel, stepOriginLabel, {
      addDeal: openAddDeal,
      turnIntoDeal: (prospect, completed) => openAddDeal(null, { prospect, completed }),
      backToReview: incomingScope.has('prospect') && dealsPageOrigin('review') ? () => returnToDealsPage(dealsPageOrigin('review')) : null,
    });
    showProspects();
  });
}

async function loadBoard() {
  renderBoardPlaceholder();
  const outcome = await state.boardSync.refreshBoard({ reason: 'load-board' });
  if (!outcome.applied && state.boardSync.status().snapshots === 0) {
    renderBoardPlaceholder();
    say('The board could not be read. Nothing here has been inferred, and no record is shown.');
    return;
  }
  await pollOnce(true);
}

async function pollOnce(initial = false) {
  const outcome = await state.boardSync.pollChanges();
  if (!outcome.applied) return;
  const result = outcome.changes;
  state.presence = result.presence || [];
  const capture = (result.capture_sessions || []).find(session => !['done','completed','failed','cancelled'].includes(session.state));
  $('captureStatus').hidden = !capture;
  if (capture) $('captureStatus').textContent = `Capture: ${String(capture.state).replaceAll('_',' ')}`;
  const batch = result.events || [];
  state.feed = observeChangeBatch(state.feed, batch);
  for (const event of batch) {
    if (event.field) noteCellBase(cellKey(event.subject_id, event.field), event);
    if (!initial && state.feed.caught_up && event.actor !== state.selfActor && event.field === 'phase') {
      const deal = state.deals.get(event.subject_id);
      if (deal) showToast(`${actorName(event.actor)} moved ${dealTitle(deal)}`);
    }
  }
  if (state.feed.caught_up && batchTouchesBoard(batch)) state.boardSync.requestRefresh('change-feed');
  if (!initial && state.feed.caught_up && batch.some(event => event.subject_id === state.panelDeal)) void refreshPanel({changed:true});
  state.receipts = ingestChangeEvents(state.receipts, batch, {
    dealName: (dealId) => (state.deals.has(dealId) ? dealTitle(state.deals.get(dealId)) : null),
    actorLabel: actorName,
  });
  renderReceipts();
}


function confirmLocalWrite(dealId, patch) {
  const deal = state.deals.get(dealId) || null;
  // The engine read supplies parking state and attribution together.
  if (!state.nextDealSaves || !Object.hasOwn(patch, 'operating_state')) {
    if (deal) Object.assign(deal, patch);
    if (Object.hasOwn(patch, 'phase')) phaseObserver.noteLocalPhase(dealId, patch.phase);
    state.boardSync.noteLocalWrite(dealId, patch);
  }
  state.boardSync.requestRefresh('after-write');
  if (state.panelDeal === dealId && Number.isSafeInteger(state.panelDetail?.deal?.seen)) void refreshPanel({ changed: true });
  return deal;
}

async function sendPhaseWrite(dealId, value, extra = null) { return sendFieldWrite(dealId, 'phase', value, extra); }
async function sendFieldWrite(dealId, field, value, extra = null) {
  const cell = cellKey(dealId, field);
  const snapshot = state.panelDeal === dealId ? state.panelDetail?.deal : state.deals.get(dealId);
  if (field !== 'phase' && Number.isSafeInteger(snapshot?.seen)) extra = { ...extra, seen_change_id: snapshot.seen };
  const result = await performFieldWrite({
    deal: dealId,
    field,
    value,
    extra,
    base: state.fieldBase.get(cell)?.id || null,
    baseNow: () => state.fieldBase.get(cell)?.id || null,
    phaseObserver,
    fallbackPhase: snapshot?.phase ?? null,
    getState: () => state.fieldWrites,
    setState: (next) => { state.fieldWrites = next; },
    newKey: uuidv4,
    patch: (request) => state.client.patchDealField(request),
  });
  if (result.status === 'ok' && !result.superseded && result.event_id) {
    noteCellBase(cell, { id: result.event_id, recorded_at: result.event_recorded_at });
  }
  return result;
}

const FOLLOW_UP_SENDERS = {
  'resolve-conflict': request => state.client.resolveConflict(request),
  'add-deal-note': (request) => state.client.addDealNote(request),
  'set-next-step': (request) => state.client.setNextStep(request),
  'instruct-deal-item': request => state.client.instructDealItem(request),
  'complete-deal-item': request => state.client.completeDealItem(request),
  'record-deal-item': (request) => state.client.recordDealItem(request),
  'add-critical-date': (request) => state.client.addCriticalDate(request),
  'confirm-critical-date': request => state.client.confirmCriticalDate(request),
  'resolve-critical-date': request => state.client.resolveCriticalDate(request),
  'decide-engine-deal-email': request => state.client.decideDealEmail(request),
  'update-deal': (request) => state.client.updateDeal(request),
  'undo-invoice-close': (request) => state.client.undoInvoiceClose(request),
};
const newItemKey = deal => `new-item:${deal}`;

async function runOutcomeWrite(operationKey, step, intent) {
  operations.set(operationKey, { kind: 'outcome-read', step, intent, summary: step.summary });
  dock.record(operationKey, { summary: step.summary, status: 'sending', undo: false });

  let version = null;
  try {
    const fresh = await state.client.getDeal(intent.deal);
    version = fresh?.deal?.version ?? null;
  } catch {
    version = null;
  }
  if (!Number.isInteger(version)) {
    dock.record(operationKey, {
      // eslint-disable-next-line no-restricted-syntax -- Failed post-move read offers a manual retry button; 0 automatic outcome writes after the failed version read.
      summary: step.summary, status: 'failed', retry: true, undo: false,
      reason: `${intent.name} moved, but the record could not be re-read for its version, so the outcome was not written. Nothing was guessed.`,
    });
    return null;
  }

  const args = { ...step.args, base_version: version };
  const send = (request) => state.client.updateDeal(request);
  operations.set(operationKey, { kind: 'command', verb: step.verb, args, send, summary: step.summary });
  const result = await performCommand({
    operationKey,
    args,
    getState: () => commandState,
    setState: (next) => { commandState = next; },
    newKey: uuidv4,
    call: (request) => send(request),
  });
  dock.record(operationKey, {
    summary: step.summary, status: result.status, reason: result.message || null,
    // eslint-disable-next-line no-restricted-syntax -- Only a manual retry resends the retained outcome command; receipt metadata schedules no attempts.
    retry: result.retry, undo: false, request: result.request,
  });
  if (result.status === 'ok') state.boardSync.requestRefresh('after-write');
  return result;
}

/** One follow-up, its own key, its own receipt. A failure never un-moves a card. */
async function runFollowUp(operationKey, step) {
  // One unresolved item creation per deal retains its request across moves.
  if (step.verb === 'record-deal-item') operationKey = newItemKey(step.args.deal);
  const isUpdate = step.verb === 'add-deal-note' && operationKey.startsWith('deal-update:');
  if (isUpdate && operationKey !== updateKey(step.args.deal)) return {status:'blocked'};

  if (step.verb === 'set-next-step') operationKey = nextStepKey(step.args.deal);
  const send = FOLLOW_UP_SENDERS[step.verb];
  if (!send) return null;
  const pending = pendingCommand(commandState, operationKey);
  let args = step.args;
  if (['add-deal-note', 'set-next-step', 'record-deal-item', 'complete-deal-item', 'add-critical-date'].includes(step.verb)) {
    const deal = (state.panelDeal === args.deal ? state.panelDetail?.deal : state.deals.get(args.deal)) ?? step.reviewed;
    const seen = pending ? pending.request.seen_change_id
      : step.verb === 'add-critical-date' && !state.nextDealSaves ? undefined : deal?.seen;
    if (Number.isSafeInteger(seen)) {
      args = step.verb === 'add-deal-note' ? dealNoteArgs(args, seen, pending, new Date().toISOString()) : { ...args, seen_change_id: seen };
    }
  }
  if (step.verb === 'set-next-step') {
    if (pending) args = { ...pending.request, ...args };
    else {
      operations.set(operationKey, { kind: 'follow-up-read', step, summary: step.summary });
      const detail = await readCurrentStepDeal(state.client, args.deal);
      const prepared = prepareNextStep({
        detail, actor: state.selfActor, args, reviewed: step.reviewed || state.deals.get(args.deal),
      });
      if (prepared.status !== 'ready') {
        // eslint-disable-next-line no-restricted-syntax -- Only the manual retry button can reread the step after a failed read.
        dock.record(operationKey, { summary: step.summary, status: prepared.status, retry: prepared.status === 'failed',
          undo: false, reason: prepared.message });
        return prepared.status === 'failed' ? null : prepared;
      }
      args = prepared.args;
    }
  }
  const decidesEmail = step.verb === 'decide-engine-deal-email';
  const fromEngine = decidesEmail || Number.isSafeInteger(args.seen_change_id);
  if (!pending) operations.set(operationKey, { kind: 'command', verb: step.verb, args, send, summary: step.summary });
  dock.record(operationKey, { summary: step.summary, status: 'sending', undo: false });
  const updateActor = isUpdate ? state.selfActor : null;
  const result = await performCommand({
    operationKey,
    args,
    getState: () => commandState,
    setState: (next) => { commandState = next; },
    newKey: uuidv4,
    call: (request) => send(request),
  });
  if (updateActor !== null && updateActor !== state.selfActor) return result;
  const reload = decidesEmail
    ? ['already_decided', 'not_found', 'deal_email_routing_changed'].includes(result.code)
    : fromEngine && result.code === 'version_conflict';
  dock.record(operationKey, {
    summary: operations.get(operationKey).summary,
    status: result.status === 'blocked' ? 'unknown' : result.status,
    reason: (fromEngine && result.hint) || result.message || null,
    // eslint-disable-next-line no-restricted-syntax -- Only another dock action can resend the retained follow-up; this receipt exposes retry state.
    retry: !reload && (result.status === 'blocked' || result.retry), reload, canDispatch: !decidesEmail, undo: false, request: result.request,
  });
  if (fromEngine && result.status === 'ok') {
    state.boardSync?.requestRefresh('after-write');
    if (state.panelDeal === args.deal) await refreshPanel({ changed: true });
  }
  if (step.verb === 'set-next-step' && reload && state.panelDeal === args.deal) await refreshPanel({ changed: true });
  if (step.verb === 'add-deal-note' && operationKey === updateKey(state.panelDeal) && state.panelDetail) {
    if ([401,403].includes(result.http_status)) { refusePanelDetail({status:result.http_status}); return result; }
    syncUpdateForm();
    if (!fromEngine && result.status === 'ok' && !isUpdate) await refreshPanel();
  }
  if (step.verb === 'resolve-conflict') await settleConflictChoice(step.args.conflict_id, result);
  return result;
}

async function runMove(intent, form) {
  const plan = completionPlan(intent, form);
  if (plan.errors.length) return { ok: false, errors: plan.errors };

  const [phaseStep, ...followUps] = plan.steps;
  if (phaseStep.verb === 'update-deal') {
    const operationKey = `close-deal:${intent.deal}`;
    const result = await runFollowUp(operationKey, phaseStep);
    if (result.code === 'version_conflict') return { ok: false, errors: [], reload: true };
    if (result.status !== 'ok') return { ok: false, errors: [result.hint || result.message],
      inlineRefusal: result.status === 'refused' && result.code === 'invalid_field_value' ? operationKey : null };
    showToast(phaseStep.args.fields.outcome === 'won' ? 'Deal marked won' : 'Deal marked lost');
    return { ok: true, errors: [] };
  }
  const cell = cellKey(intent.deal, 'phase');
  if (!pendingCommand(state.fieldWrites, cell)) {
    operations.set(cell, { kind: 'field', deal: intent.deal, value: phaseStep.args.value,
      summary: moveSummary(intent), intent: { ...intent }, followUps, followUpToken: uuidv4(), followUpsStarted: false });
  }
  dock.record(cell, { summary: moveSummary(intent), status: 'sending', undo: false });
  renderBoard();

  const phaseExtra = Number.isSafeInteger(intent.seen) ? { seen_change_id: intent.seen, phase_from: intent.from } : {};
  if (phaseStep.args.change_reason) phaseExtra.change_reason = phaseStep.args.change_reason;

  const result = await sendPhaseWrite(intent.deal, phaseStep.args.value, Object.keys(phaseExtra).length ? phaseExtra : null);
  const reload = recordFieldReceipt(cell, moveSummary(intent), `${fieldLabel('phase')} on ${intent.name}`, result);

  if (result.status === 'conflict') {
    renderBoard();
    if (reload) return { ok: false, errors: [], reload };
    if (result.conflict) showConflict(result.conflict);
    return { ok: false, errors: result.conflict ? [] : [fieldWriteMessage(result) || 'Reload the deal before saving.'] };
  }
  if (result.status !== 'ok') {
    renderBoard();
    const message = fieldWriteMessage(result, `${fieldLabel('phase')} on ${intent.name}`);
    if (message) { showToast(message, {error:true}); say(message); }
    return { ok: false, errors: [] };
  }
  if (result.superseded) {
    state.boardSync.requestRefresh('after-write');
    renderBoard();
    const message = fieldWriteMessage(result, `${fieldLabel('phase')} on ${intent.name}`);
    if (message) showToast(message);
  } else {
    confirmLocalWrite(intent.deal, { phase: phaseStep.args.value });
    renderBoard();
    const back = state.nextDealSaves ? moveBack(intent, result.response?.change_id) : null;
    // The toast is the move's only announcement; #dragLive keeps the drag steps.
    showToast(`${intent.name} moved to ${intent.to_label}`, back ? { onUndo: () => void runMoveBack(back) } : { eventId: result.event_id });
  }

  if (!result.superseded) await resumeMoveFollowUps(cell);
  return { ok: true, errors: [] };
}

async function resumeMoveFollowUps(cell) {
  const move = operations.get(cell);
  if (!move?.followUps || move.followUpsStarted) return;
  move.followUpsStarted = true;
  // eslint-disable-next-line no-restricted-syntax -- Move follow-ups run once per finite move.followUps entry; followUpsStarted prevents a second automatic pass.
  for (const step of move.followUps) {
    const operationKey = `${step.verb}:${move.intent.deal}:${move.followUpToken}`;
    if (step.verb === 'update-deal') await runOutcomeWrite(operationKey, step, move.intent);
    else await runFollowUp(operationKey, step);
  }
}

function recordFieldReceipt(cell, summary, subject, result) {
  const reload = result.code === 'version_conflict';
  dock.record(cell, {
    summary, status: result.status, reason: fieldWriteMessage(result, subject) || null,
    // eslint-disable-next-line no-restricted-syntax -- Only an explicit receipt click can resend a retained write.
    retry: !reload && result.retry, reload, request: result.request,
  });
  return reload;
}

async function retryFieldWrite(cell) {
  const entry = pendingCommand(state.fieldWrites, cell);
  if (!entry) { renderBoard(); return; }
  const { deal, field, value } = entry.request;
  const row = state.deals.get(deal);
  const result = await sendFieldWrite(deal, field, value);
  const subject = `${fieldLabel(field)} on ${row?.name || 'this deal'}`;
  recordFieldReceipt(cell, `${row?.name || 'Deal'} · ${fieldLabel(field)}`, subject, result);
  if (result.status === 'ok' && !result.superseded) {
    confirmLocalWrite(deal, fieldPatch(field, value));
    if (field === 'phase') await resumeMoveFollowUps(cell);
    await refreshPanel();
  }
  renderBoard();
  const message = fieldWriteMessage(result, subject);
  if (message) showToast(message, {error:result.status !== 'ok'});
}

// Engine saves have no revert route; a move is undone by moving the deal back from the version it made.
function moveBack(intent, changeId) {
  if (!Number.isSafeInteger(changeId) || !intent.from) return null;
  return moveIntent({ id: intent.deal, name: intent.name, phase: intent.value, seen: changeId }, intent.from);
}

async function runMoveBack(back) {
  const result = await sendPhaseWrite(back.deal, back.value, { seen_change_id: back.seen, phase_from: back.from });
  if (result.status === 'ok' && !result.superseded) {
    confirmLocalWrite(back.deal, { phase: back.value });
    renderBoard();
    showToast(`${back.name} moved back to ${back.to_label}`);
    return;
  }
  state.boardSync.requestRefresh('after-undo');
  renderBoard();
  showToast(
    fieldWriteMessage(result, `${fieldLabel('phase')} on ${back.name}`) || 'Undo was not saved. Reload Deals and try again.',
    { error: result.status !== 'ok' },
  );
}

async function runUndo(eventId) {
  const result = await performUndo({
    eventId,
    getState: () => state.undo,
    setState: (next) => { state.undo = next; renderReceipts(); },
    newKey: uuidv4,
    revert: (request) => state.client.revertDealField(request),
  });
  if (!result.started) return;
  if (result.outcome.status === 'succeeded') {
    state.boardSync.requestRefresh('after-undo');
    await refreshPanel();
    showToast('Change undone');
    return;
  }
  showToast(result.outcome.message, {error:true});
}


function showWorkflowAdvisories(intent, host, stillOpen) {
  if (!host) return;
  host.hidden = true;
  host.replaceChildren();
  if (!state.nextDealSaves || !state.client.getDealPlaybook) return;
  const target = COLUMNS.findIndex(({ slug }) => slug === intent.to);
  const current = COLUMNS.findIndex(({ slug }) => slug === intent.from);
  if (target <= current) return;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = 'Checking playbook advisories…';
  host.replaceChildren(status);
  host.hidden = false;
  void state.client.getDealPlaybook(intent.deal).then(({ deal, gates }) => {
    if (!stillOpen() || !status.isConnected) return;
    if (!deal) throw new Error('Deal workflow is unavailable');
    const warnings = deal.advisories.filter(({ target_phase }) =>
      COLUMNS.some(({ slug }, index) => slug === target_phase && index <= target));
    if (!warnings.length) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    const list = document.createElement('ul');
    for (const { gate_key, missing } of warnings) {
      const item = document.createElement('li');
      const label = gates.find(gate => gate.key === gate_key && gate.kind === deal.kind)?.label;
      item.textContent = [label, ...missing.map(proof => proof.label)].filter(Boolean).join(' · ');
      list.append(item);
    }
    status.textContent = 'Advisory only. You can still move this deal.';
    host.replaceChildren(status, list);
  }).catch(() => {
    if (stillOpen() && status.isConnected) status.textContent = 'Could not check playbook advisories.';
  });
}

function openCompletion(intent) {
  state.intent = intent;
  const dialog = $('completionDialog');
  if (!dialog) return;

  const isClosed = intent.to === CLOSED_SLUG;
  const closingInEngine = isClosed && Number.isSafeInteger(intent.seen);
  const wonOrLost = closingInEngine || intent.wonOrLost;
  $('completionTitle').textContent = wonOrLost ? `Close ${intent.name}` : moveTitle(intent);
  $('completionContext').textContent = wonOrLost ? 'Phase change' : intent.name;
  $('completionPaused').hidden = Boolean(wonOrLost);
  $('completionMoveDetails').hidden = Boolean(wonOrLost && !closingInEngine);
  $('completionLostReason').value = '';
  const closed = $('completionClosedNote');
  if (closed) {
    closed.hidden = !isClosed;
    closed.textContent = closedColumnCaption();
  }
  const outcomeField = $('completionOutcomeField');
  if (outcomeField) outcomeField.hidden = !isClosed;
  for (const radio of outcomeRadios()) radio.checked = false;
  const closedOn = $('completionClosedOn');
  if (closedOn) {
    closedOn.value = isClosed ? (closingInEngine ? businessDay() : todayIso()) : '';
    closedOn.max = closingInEngine ? closedOn.value : '';
  }
  const wonValue = $('completionWonValue');
  if (wonValue) wonValue.value = '';
  renderOutcomeState();
  const confirm = $('completionConfirm');
  if (confirm) confirm.textContent = wonOrLost ? 'Save outcome' : `Move to ${intent.to_label}`;
  $('completionReason').value = '';
  showWorkflowAdvisories(intent, $('completionAdvisories'), () => dialog.open && state.intent === intent);
  const errors = $('completionErrors');
  if (errors) { errors.hidden = true; errors.textContent = ''; }
  if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
  if (!wonOrLost) $('completionReason')?.focus();
}

const outcomeRadios = () => [...document.querySelectorAll('input[name="completionOutcome"]')];
const chosenOutcome = () => outcomeRadios().find((radio) => radio.checked)?.value || '';
/** Today as the calendar's own YYYY-MM-DD, in the reader's timezone, not UTC. */
function todayIso() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function renderOutcomeState() {
  const field = $('completionWonValueField');
  if (field) field.hidden = chosenOutcome() !== 'won';
  const lost = chosenOutcome() === 'lost';
  $('completionLostReasonField').hidden = !Number.isSafeInteger(state.intent?.seen) || !lost;
  if (state.intent?.to === CLOSED_SLUG && Number.isSafeInteger(state.intent.seen)) $('completionMoveDetails').hidden = lost;
}

function closeCompletion({ cancelled }) {
  const dialog = $('completionDialog');
  if (dialog?.open) dialog.close();
  const intent = state.intent;
  state.intent = null;
  state.lifted = null;
  state.target = null;
  renderBoard();
  if (cancelled && intent) announce(`Move cancelled. ${intent.name} stays in ${intent.from_label}.`);
  if (intent) {
    const phase = columnByValue(state.deals.get(intent.deal)?.phase)?.slug || '';
    const returnTo = state.panelDeal === intent.deal && !$('recordPanel')?.hidden
      ? $('panelBody')?.querySelector(`.deal-path [data-path-phase="${CSS.escape(intent.to)}"]`)
        || $('panelBody')?.querySelector('.deal-path-name')
      : document.querySelector(`.kanban-card[data-id="${CSS.escape(intent.deal)}"]`)
        || document.querySelector(`[data-collapse-stage="${CSS.escape(phase)}"]`);
    returnTo?.focus({ preventScroll: !returnTo.dataset.collapseStage });
  }
}

function showConflict(conflict) {
  const dialog = $('conflictDialog');
  if (!conflict || !dialog) return;
  const display = value => conflict.field === 'operating_state' && value && typeof value === 'object'
    ? [value.state, value.reason, value.note].filter(Boolean).join(' · ')
    : readableValue(conflict.field, value, {actorLabel:actorName});
  $('conflictTitle').textContent = `Choose the value for ${fieldLabel(conflict.field)}`;
  $('conflictChoices').replaceChildren(fragment(['a', 'b'].map((side) => el("label", { "class": "field" },
      el("input", { "type": "radio", "name": "winner", "value": side, ...(side === 'a' ? { "checked": "" } : null) }),
      el("span", null,
        actorName(conflict[side].actor),
        ": ",
        display(conflict[side].value),
        conflict[side].recorded_at ? ` · ${dateWords(conflict[side].recorded_at)}` : '',
      ),
    ))));
  dialog.dataset.conflict = conflict.conflict_id;
  if (!$('conflictStatus')) { const status = document.createElement('p'); status.id = 'conflictStatus'; status.setAttribute('role','status'); $('conflictChoices').after(status); }
  syncConflictForm();
  if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
}

function syncConflictForm() {
  const dialog = $('conflictDialog');
  const pending = pendingCommand(commandState, `resolve-conflict:${dialog.dataset.conflict}`);
  dialog.querySelectorAll('input[name="winner"]').forEach(input => {
    input.disabled = Boolean(pending);
    if (pending) input.checked = input.value === pending.request.winner;
  });
  const button = dialog.querySelector('button[type="submit"]');
  button.disabled = pending?.status === 'pending';
  button.textContent = pending ? 'Check outcome' : 'Keep selected value';
  $('conflictStatus').textContent = pending?.message || '';
}
async function resolveConflictChoice() {
  const dialog = $('conflictDialog');
  const conflictId = dialog?.dataset.conflict;
  if (!conflictId) return;
  const key = `resolve-conflict:${conflictId}`;
  const pending = pendingCommand(commandState, key);
  const winner = pending?.request.winner || dialog.querySelector('input[name="winner"]:checked')?.value;
  if (!winner) return;
  const promise = runFollowUp(key, {verb:'resolve-conflict',args:{conflict_id:conflictId,winner},summary:'Conflict resolution'});
  syncConflictForm();
  await promise;
}
async function settleConflictChoice(conflictId, result) {
  const dialog = $('conflictDialog');
  if (dialog.dataset.conflict !== conflictId) return;
  syncConflictForm();
  if (result.status === 'ok') {
    dialog.close();
    state.boardSync.requestRefresh('after-conflict');
    await refreshPanel();
    showToast('Conflict resolved with both values kept in history');
  } else $('conflictStatus').textContent = result.message || 'Resolution not confirmed';
}


let activityAttribution = null;
function disposeActivityAttribution() { activityAttribution?.dispose(); activityAttribution = null; }
function mountPanelActivityAttribution() {
  disposeActivityAttribution();
  const root = $('panelBody').querySelector('.deal-updates');
  if (root?.querySelector('[data-attribution-id]')) activityAttribution = mountActivityAttribution(root, { engineSignIn: privateSession()?.engineSignIn, onDenied: refusePanelDetail });
}
let panelCallReview = null;
function disposePanelCallReview() {
  panelCallReview?.dispose();
  panelCallReview = null;
}
async function openPanelCallReview(disclosure) {
  if (!disclosure.open || panelCallReview) return;
  const container = disclosure.querySelector('div'), id = state.panelDeal;
  try {
    const { mountEngineCallReview } = await import('./ui-call.generated.js');
    if (!container.isConnected || !disclosure.open || panelCallReview || state.panelDeal !== id) return;
    panelCallReview = mountEngineCallReview(container, {
      dealIds: [id], client: state.client, dateLabel: formatCalendarDate,
      phaseLabel: phase => columnBySlug(phase)?.label || phase,
      onChange: () => void refreshPanel({ changed: true }),
    });
    void panelCallReview.refresh();
  } catch {
    if (container.isConnected) container.textContent = 'Could not open call review. Close and reopen it to try again.';
  }
}
let panelEmailFollowups = null;
let emailMountSequence = 0;
function disposePanelEmailFollowups() {
  emailMountSequence++;
  panelEmailFollowups?.dispose(); panelEmailFollowups = null;
}
async function mountPanelEmailFollowups(id) {
  if (isEngineDealDetail(state.panelDetail)) return;
  const container = $('panelEmailFollowups'), sequence = ++emailMountSequence;
  try {
    const { mountEmailFollowups } = await import('./email-followups.js');
    if (sequence !== emailMountSequence || state.panelDeal !== id || !container?.isConnected) return;
    panelEmailFollowups = mountEmailFollowups({ container, client: state.client, deal: id,
      onChange: () => { if (state.panelDeal === id) void refreshPanel({ changed: true }); } });
    void panelEmailFollowups.refresh();
  } catch {
    if (sequence === emailMountSequence && container?.isConnected) container.replaceChildren(fragment([el("p", { "role": "status" }, "Could not load email follow-ups."), el("button", { "class": "btn", "type": "button", "data-refresh-detail": "" }, "Retry email follow-ups")]));
  }
}
let panelReadSequence = 0;
let panelRead = null;
let updateDraft = null;
const updateDrafts = new Map();
const dealSharedNotes = new Map();
const requirementDrafts = new Map();
const requirementFields = [['use','Use'],['size','Size'],['location','Location'],['timing','Timing'],['budget','Budget'],['requirements','Approved requirements']];
let draftActor = null;
function bindDraftActor(actor) {
  if (draftActor === actor) return;
  closeActivityFind?.();
  clearPrivateTextDrafts(window, draftActor);
  draftActor = actor;
  updateDrafts.clear();
  requirementDrafts.clear();
  activityNoteDrafts = new Map();
  dealSharedNotes.clear();
  updateDraft = null;
  for (const key of Object.keys(commandState)) {
    if (key.startsWith('deal-update:')) dock.forget(key);
  }
}
function updateKey(id) { return dealUpdateKey(state.selfActor, id); }
function updateTextDraft(id) { return privateTextDraft(window, draftActor, 'deal-update', id); }
function discardUpdate(id) {
  updateTextDraft(id).write('');
  updateDrafts.delete(id);
  if (updateDraft?.id === id) updateDraft = null;
}
function refusePanelDetail(error) {
  if (![401,403].includes(error?.status) && !['unauthorized','not_authenticated','forbidden'].includes(error?.payload?.error)) return false;
  ++panelReadSequence;
  automaticPhase.setOpenDeal(state.panelDeal);
  state.panelDetail = null;
  closeWorkflowTodo?.(); closeWorkflowTodo = null;
  disposeOverviewPanels();
  dealDocumentsPanel?.dispose(); dealDocumentsPanel = null;
  dealToursPanel?.dispose(); dealToursPanel = null;
  bindDraftActor(null);
  disposeActivityAttribution();
  disposePanelCallReview();
  disposePanelEmailFollowups();
  $('panelTitle').textContent = 'Deal';
  $('workspaceFacts').replaceChildren();
  $('panelBody').replaceChildren(fragment(el("p", { "role": "status" },
    "Unavailable. Sign in to reload this record. ",
    el("a", { "href": "/auth/login" }, "Sign in"),
    " ",
    el("button", { "class": "btn", "type": "button", "data-refresh-detail": "" }, "Retry"),
  )));
  return true;
}
function canEditOwnDealStep(detail) {
  return (state.nextDealSaves || detail?.next_deal_saves) && Number.isSafeInteger(detail?.deal.seen);
}
function reviewedDealStep(detail) {
  if (!canEditOwnDealStep(detail)) return detail.deal;
  const currentStep = partnerDealStep(detail, state.selfActor);
  return { currentStep, next_step: currentStep?.description, next_date: currentStep?.due_on };
}
function editableStepDate(reviewed) {
  const date = reviewed.next_date || '';
  return reviewed.currentStep !== undefined && !reviewed.currentStep?.repeat_cadence && date < businessDay() ? '' : date;
}
const dealDateInputs = new WeakMap();
function enhanceDealDate(input, label, changed) {
  if (!input || dealDateInputs.has(input)) return;
  const editor = mountDealDate(input, label, changed);
  dealDateInputs.set(editor.field, editor);
}
function setDealDate(input, value) {
  const editor = dealDateInputs.get(input);
  if (editor) editor.setValue(value);
  else input.value = value;
}
function resolvedDealDate(input) {
  const editor = dealDateInputs.get(input);
  return editor ? editor.day : input.value || null;
}

function updateStepChanged(draft, day) {
  return draft.step.trim() !== noteText(draft.reviewed.next_step).trim() || day === undefined || (day ?? '') !== editableStepDate(draft.reviewed) ||
    draft.cadence !== (draft.reviewed.currentStep?.repeat_cadence ?? '');
}
function syncUpdateForm() {
  const form = $('detailUpdateForm');
  if (!form || !state.panelDeal) return;
  const pending = pendingCommand(commandState, updateKey(state.panelDeal));
  const pendingStep = pendingCommand(commandState, nextStepKey(state.panelDeal));
  bindDraftActor(state.selfActor);
  const requirementFieldset = $('requirementEmailForm')?.querySelector('fieldset');
  if (requirementFieldset) requirementFieldset.disabled = !state.selfActor;
  if (!updateDraft || updateDraft.id !== state.panelDeal) {
    const reviewed = reviewedDealStep(state.panelDetail);
    updateDraft = updateDrafts.get(state.panelDeal) || {id:state.panelDeal,text:updateTextDraft(state.panelDeal).read(), step:noteText(reviewed.next_step), date:editableStepDate(reviewed), cadence:reviewed.currentStep?.repeat_cadence ?? '', reviewed, noteSaved:false};
    updateDrafts.set(state.panelDeal, updateDraft);
  }
  form.elements.text.value = pending ? pending.request.text : updateDraft.text;
  form.elements.text.disabled = Boolean(pending) || updateDraft.noteSaved || !state.selfActor;
  form.elements.step.value = updateDraft.step;
  if (form.elements.date.value !== updateDraft.date) setDealDate(form.elements.date, updateDraft.date);
  const repeat = form.elements.cadence;
  if (repeat) {
    $('dealStepRepeatLabel').hidden = repeat.hidden = updateDraft.reviewed.currentStep?.set_from === 'call';
    repeat.value = updateDraft.cadence;
    repeat.disabled = Boolean(pending || pendingStep) || !state.selfActor;
    const min = updateDraft.reviewed.currentStep?.repeat_cadence && updateDraft.reviewed.next_date < businessDay()
      ? updateDraft.reviewed.next_date : businessDay();
    form.elements.date.min = min;
    const calendar = form.elements.date.closest('fieldset')?.querySelector('input[type="date"]');
    if (calendar) calendar.min = min;
    $('detailNextStepEditor').querySelector('summary').textContent = updateDraft.reviewed.currentStep ? 'Edit step' : 'Add step';
  }
  const canSaveStepOnly = updateDraft.reviewed.currentStep !== undefined;
  const changed = updateStepChanged(updateDraft, resolvedDealDate(form.elements.date));
  const overdue = !isClosedDeal(state.panelDetail.deal)
    && Boolean(updateDraft.reviewed.next_date && updateDraft.reviewed.next_date < businessDay());
  $('detailUpdateDateHint').hidden = !overdue;
  if (overdue) form.elements.date.setAttribute('aria-describedby', 'detailUpdateDateHint');
  else form.elements.date.removeAttribute('aria-describedby');
  form.elements.step.disabled = form.elements.date.disabled = Boolean(pending || pendingStep) || !state.selfActor;
  dealDateInputs.get(form.elements.date)?.setDisabled(form.elements.date.disabled);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = pending?.status === 'pending' || pendingStep?.status === 'pending' || !state.selfActor;
  const noteOnly = updateDraft.text.trim() && !changed && !updateDraft.noteSaved;
  const saveLabel = canSaveStepOnly ? (noteOnly ? 'Save note' : 'Save next step') : 'Add update';
  button.textContent = pending || pendingStep ? 'Check outcome' : saveLabel;
  form.querySelector('[data-review-update-step]').hidden = !updateDraft.conflict;
  const discard = form.querySelector('[data-discard-update]');
  discard.hidden = !(pending || pendingStep || updateDraft.text || changed);
  discard.disabled = Boolean(pending || pendingStep);
  if (!pending) $('detailUpdateStatus').textContent = updateDraft.noteSaved ? updateDraft.message || 'Update added; next step still needs to be saved.' : updateDraft.text ? 'Unsent draft' : updateDraft.message || '';
  if (pending) $('detailUpdateStatus').textContent = pending.message || 'Saving update…';
}
function validateUpdateStep(draft, form, day) {
  $('detailNextStepEditor').open = true;
  if (!draft.step.trim()) { $('detailUpdateStatus').textContent = 'Enter a next step'; form.elements.step.focus(); return false; }
  if (day === undefined) {
    $('detailUpdateStatus').textContent = form.elements.date.validationMessage;
    form.elements.date.focus();
    return false;
  }
  if (draft.cadence && !day) {
    $('detailUpdateStatus').textContent = repeatDateMessage;
    form.elements.date.focus(); return false;
  }
  const keepsRepeatDate = draft.reviewed.currentStep?.repeat_cadence && day === draft.reviewed.next_date;
  if (!keepsRepeatDate && day && day < businessDay()) {
    $('detailUpdateStatus').textContent = day === draft.reviewed.next_date
      ? 'Current next date is overdue. Enter a new date today or later.'
      : 'Next date must be today or later';
    form.elements.date.focus(); return false;
  }
  return true;
}
function saveEngineDealStep(draft, day) {
  const operationKey = nextStepKey(draft.id);
  const pending = pendingCommand(commandState, operationKey);
  const current = draft.reviewed.currentStep;
  const seen = dealStepVersion(current);
  if (seen === undefined) return { status: 'conflict', message: 'The current step could not be checked. Review it before saving.' };
  const what = draft.step.trim();
  const fields = { due_on: day, repeat_cadence: draft.cadence || null };
  const args = seen ? { id: seen.next_step_id, action: 'changes', seen_change_id: seen.change_id,
    strict_version: true, ...fields, ...(what !== current.description && { what }) }
    : { action: 'create', deal_id: draft.id, what, ...fields };
  return performCommand({
    operationKey,
    args: pending?.request ?? args,
    getState: () => commandState,
    setState: next => { commandState = next; },
    newKey: uuidv4,
    call: writeStep,
  });
}
async function saveUpdate(id) {
  const key = updateKey(id);
  const pending = pendingCommand(commandState, key);
  if (pending?.status === 'pending' || !state.selfActor || draftActor !== state.selfActor) return;
  const form = $('detailUpdateForm');
  const text = form?.elements.text.value.trim();
  const draft = updateDraft;
  const actor = state.selfActor;
  const step = draft.step.trim();
  const day = resolvedDealDate(form.elements.date);
  const changed = updateStepChanged(draft, day);
  const stepOnly = draft.reviewed.currentStep !== undefined && changed;
  if (!pending && !text && !draft.noteSaved && !stepOnly) {
    $('detailUpdateStatus').textContent = draft.reviewed.currentStep !== undefined
      ? 'Enter a new next step or change the date.' : 'Enter an update';
    return;
  }
  if (changed && draft.conflict) { form.querySelector('[data-review-update-step]').focus(); return; }
  const pendingStep = pendingCommand(commandState, nextStepKey(id));
  if (changed && !pendingStep && !validateUpdateStep(draft, form, day)) return;
  if (draft.sending) return;
  if (!draft.stepStarted && pendingCommand(commandState, nextStepKey(id))) { $('detailUpdateStatus').textContent = 'Resolve the pending next step before adding an update.'; return; }
  draft.sending = true;
  try {
    if (!draft.noteSaved && (pending || text)) {
      const args = pending?.request || {deal:id,text};
      const promise = runFollowUp(key,{verb:'add-deal-note',args,summary:'Deal update'});
      syncUpdateForm();
      const result = await promise;
      state.boardSync.requestRefresh('deal-update');
      if (result?.status !== 'ok') {
        if (state.panelDeal === id && $('detailUpdateStatus')) $('detailUpdateStatus').textContent = result?.message || 'Update not confirmed';
        return;
      }
      if (actor !== state.selfActor || draftActor !== actor) return;
      draft.noteSaved = true;
      updateTextDraft(id).write('');
    }
    if (changed) {
      if (!pendingStep && !validateUpdateStep(draft, form, day)) return;
      draft.stepStarted = true;
      const request = form.elements.cadence
        ? saveEngineDealStep(draft, day)
        : runFollowUp(nextStepKey(id), {verb:'set-next-step', args:{deal:id,text:step,next_date:day}, reviewed:draft.reviewed, summary:'Next step'});
      syncUpdateForm();
      const result = await request;
      if (result?.status !== 'ok') {
        draft.conflict = result?.status === 'conflict' || ['open_step_exists', 'step_ended', 'not_found'].includes(result?.code);
        draft.message = `${draft.noteSaved ? 'Update added; next step not saved. ' : ''}${result?.hint || result?.message || 'Review the current next step and retry.'}`;
        if (state.panelDeal === id && $('detailUpdateStatus')) {
          syncUpdateForm();
          $('detailUpdateStatus').textContent = draft.message;
          if (draft.conflict) $('detailUpdateForm').querySelector('[data-review-update-step]').focus();
          else $('detailUpdateStatus').scrollIntoView({block:'center'});
        }
        return;
      }
      if (repeatUndo?.successor && draft.reviewed.currentStep?.id === repeatUndo.successor)
        repeatUndo = undefined;
    }
    if (actor !== state.selfActor || draftActor !== actor) return;
    if (changed && form.elements.cadence && form.isConnected) $('detailNextStepEditor').open = false;
    if (state.panelDeal === id) await refreshPanel({ changed });
    if (actor !== state.selfActor || draftActor !== actor) return;
    discardUpdate(id);
    if (changed) state.boardSync.requestRefresh('deal-update');
    if (state.panelDeal === id) {
      syncUpdateForm();
      if (updateDraft?.id === id) {
        updateDraft.message = draft.noteSaved ? 'Update added' : 'Next step saved.';
        syncUpdateForm();
      }
    }
  } finally { draft.sending = false; }
}
let activityNoteSending = false;
function writeActivityNoteDraft(id, draft) {
  if (draft === undefined) activityNoteDrafts.delete(id);
  else activityNoteDrafts.set(id, draft);
  if (state.panelDeal !== id) return;
  const value = draft ?? '';
  for (const field of [$('overviewNote'), $('activityNote')]) {
    if (field && field.value !== value) field.value = value;
  }
}
async function saveActivityNote(id, formId) {
  if ($(formId)?.dataset.sharedNote) return;
  const drafts = activityNoteDrafts;
  const draft = drafts.get(id) ?? '';
  const text = draft.trim();
  if (!text || !state.selfActor || activityNoteSending) {
    const status = $(formId)?.querySelector('[role="status"]');
    if (status && !text) status.textContent = 'Enter a note';
    return;
  }
  activityNoteSending = true;
  writeActivityNoteDraft(id, undefined);
  try {
    const result = await runFollowUp(`activity-note:${id}`, { verb: 'add-deal-note', args: { deal: id, text }, summary: 'Deal note' });
    if (drafts !== activityNoteDrafts) return;
    if (result?.status !== 'ok') {
      if (!drafts.has(id)) writeActivityNoteDraft(id, draft);
      if (state.panelDeal === id) {
        const status = $(formId)?.querySelector('[role="status"]');
        if (status) status.textContent = result?.message || 'Note not confirmed';
      }
      return;
    }
    state.boardSync.requestRefresh('deal-update');
    if (state.panelDeal === id) await refreshPanel();
  } finally { activityNoteSending = false; }
}
function requirementEmailHtml(deal) {
  const draft = requirementDrafts.get(deal.id) || {};
  return el("details", { "id": "requirementEmail" },
    el("summary", null, "Draft requirement email"),
    el("p", null, "Unsent draft · kept while this page is open."),
    el("p", null, "Enter only requirements approved for sharing. Client details are never added automatically."),
    el("form", { "id": "requirementEmailForm", "class": "deal-update-form" },
      el("fieldset", { "class": "add-deal-fields", ...(state.selfActor ? null : { "disabled": "" }) },
        "\n      ",
        requirementFields.map(([name,label]) => el("div", { "class": "field" },
            el("label", { "for": `requirement-${name}` }, label),
            name === 'requirements' ? el("textarea", { "id": `requirement-${name}`, "name": name, "rows": "3", "maxlength": "2000" }, draft[name] || '') : el("input", { "id": `requirement-${name}`, "name": name, "maxlength": "2000", "value": draft[name] || '', ...(['use','location'].includes(name) ? { "required": "" } : null) }),
          )),
        "\n      ",
        el("button", { "class": "btn", "type": "button", "data-generate-requirement": "" }, "Generate email preview"),
        el("div", { "class": "field" },
          el("label", { "for": "requirementSubject" }, "Email subject"),
          el("input", { "id": "requirementSubject", "name": "subject", "maxlength": "500", "value": draft.subject || '' }),
        ),
        el("div", { "class": "field" },
          el("label", { "for": "requirementMessage" }, "Email message"),
          el("textarea", { "id": "requirementMessage", "name": "message", "rows": "10", "maxlength": "15000" }, draft.message || ''),
        ),
        el("button", { "class": "btn", "type": "button", "data-copy-requirement": "" }, "Copy email draft"),
        el("button", { "class": "btn btn-quiet", "type": "button", "data-discard-requirement": "" }, "Discard email draft"),
        el("p", { "id": "requirementEmailStatus", "role": "status" }, "Preview and copy only. Nothing is sent."),
      ),
    ),
  );
}
async function copyRequirementDraft() {
  const form = $('requirementEmailForm');
  const status = $('requirementEmailStatus');
  const actor = state.selfActor;
  const id = state.panelDeal;
  const draft = requirementDrafts.get(id);
  if (!form || !actor || draftActor !== actor) return;
  const subject = form.elements.subject.value.trim();
  const message = form.elements.message.value.trim();
  if (!subject || !message) { status.textContent = 'Generate or enter a subject and message first.'; return; }
  try {
    await navigator.clipboard.writeText(`Subject: ${subject}\n\n${message}`);
    if (form.isConnected && state.selfActor === actor && draftActor === actor && requirementDrafts.get(id) === draft) status.textContent = 'Email draft copied. Nothing sent.';
  } catch {
    if (!form.isConnected || state.selfActor !== actor || draftActor !== actor || requirementDrafts.get(id) !== draft) return;
    status.textContent = 'Copy unavailable. Select the subject and message to copy manually.';
    form.elements.message.focus(); form.elements.message.select();
  }
}
let workspaceTab = 'overview', pendingWorkspaceTab = null, pendingActivityFocus = false;
let boardScroll = 0;
let timelineType = '';
let activityFilter = 'all';
/** @type {Map<string, string>} */
let activityNoteDrafts = new Map();
history.scrollRestoration = 'manual';
let workspaceHistory = history.state;
function writeWorkspaceHistory(data, url, push = false) {
  const index = (workspaceHistory?.doctorcreWorkspaceIndex ?? 0) + Number(push);
  workspaceHistory = {...data, doctorcreWorkspaceIndex:index};
  history[push ? 'pushState' : 'replaceState'](workspaceHistory, '', url);
}
writeWorkspaceHistory(history.state, location.href);
function workspaceFacts(detail) {
  const d = detail.deal;
  const fromEngine = isEngineDealDetail(detail);
  const client = d.client_name || d.client_ref;
  const parked = fromEngine && !isClosedDeal(d) && d.operating_state === 'parked';
  const phase = fromEngine && d.outcome === 'lost' ? 'Lost' : columnByValue(d.phase)?.label || d.phase || 'Not recorded';
  const national = d.workspace_kind === 'national_account' || d.account_client_id;
  const marketId = d.closing_market_id ?? d.market_id;
  const recordedMarket = fromEngine && national ? nationalMarketLabel(d.market) : d.market;
  const market = (marketId === d.market_id && recordedMarket) || (d.closing_market_id ? 'Closing market' : '');
  return [
    client && (fromEngine || client !== dealTitle(d))
      ? { label: 'Client', value: client, href: fromEngine && d.client_id ? `/clients?record=${encodeURIComponent(d.client_id)}` : '' } : null,
    { label: 'Phase', value: `${phase}${parked ? ' · Parked' : ''}`, slvField: 'phase' },
    { label: 'Owner', value: actorName(d.owner) || 'Unassigned', slvField: 'owner_user_id' },
    ...(fromEngine ? dealTypeFacts(d, dealTypeLabel).map(fact => ({
      ...fact,
      slvField: fact.label === 'Deal kind' ? 'kind' : fact.label === 'Deal reason' ? 'reason' : undefined,
    })) : []),
    fromEngine && (market || marketId) ? { label: 'Market', value: market || 'Market knowledge', slvField: 'market_id',
      href: marketId ? `/api/engine/markets/${encodeURIComponent(marketId)}/knowledge?deal_id=${encodeURIComponent(d.id)}` : '' } : null,
  ].filter(Boolean);
}
function renderWorkspaceFacts(detail) {
  const host = $('workspaceFacts');
  const markup = el("dl", { "class": "workspace-facts" },
    workspaceFacts(detail).map(({ label, value, href, note, slvField }) => {
    const text = note ? `${value} · ${note}` : value;
    return el("div", { "data-slv-field": slvField, class: label === "Client" ? "workspace-client" : null },
        el("dt", null, label),
        el("dd", { "title": text }, href ? el("a", { "href": href, "data-detail-focus": `workspace-fact:${label}` }, text) : text),
      );
  }),
  );
  if (!host.firstChild?.isEqualNode(markup)) {
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    host.replaceChildren(markup);
    restoreDetailFocus(host, focused);
  }
  renderPhaseUndo(detail);
  const signing = signingCaption(detail.plan, businessDay());
  if ($('workspaceSigning').textContent !== signing) $('workspaceSigning').replaceChildren(fragment(signing ? el("button", { "class": "btn btn-quiet deal-plan-signing-link", "type": "button", "data-open-deal-plan": "", "title": signing },
    signing,
  ) : ''));
}
// The updated time follows the dates on Overview and heads every other tab.
function placeFreshness(id) {
  const line = $('panelBody').querySelector('.deal-freshness');
  if (!line) return;
  const status = $('detailReadStatus');
  const heading = $(`workspace-${id}`).querySelector('.workspace-tab-heading');
  line.hidden = id === 'plan';
  const playbook = line.querySelector('[data-deal-playbook]');
  if (playbook) playbook.hidden = id !== 'overview';
  if (id === 'overview') $('workspace-overview').querySelector('[data-detail-read="add-critical-date"]').after(line, status);
  else if (heading) {
    heading.append(line);
    heading.after(status);
  } else $('panelBody').prepend(line, status);
}
// An empty Tours or Documents tab leaves the strip for one Overview row; a link straight to it still opens it.
// Only the engine's Overview has that row, so other deal reads keep both tabs.
const emptyDealTabs = new Set();
let toursEmpty = null;
function foldEmptyTabs(detail = state.panelDetail) {
  if (!detail) return;
  if (!isEngineDealDetail(detail)) $('tab-tours').hidden = $('tab-documents').hidden = false;
  else {
    foldEmptyTab('documents', !detail.documents?.length && !detail.offers?.length);
    // Tours and Documents wait out of the strip until their reads land, so a tab never shows and then folds.
    if (toursEmpty === null) $('tab-tours').hidden = (pendingWorkspaceTab ?? workspaceTab) !== 'tours';
    else foldEmptyTab('tours', toursEmpty);
  }
  // A tab that joins the strip can push the open tab out of view.
  revealSelectedTab();
}
const emptyTabCopy = { tours: ['No tours planned', 'Plan a tour'], documents: ['No files', 'Add a document'] };
const emptyTabRowsHtml = () => [...emptyDealTabs].filter(id => $(`tab-${id}`)?.hidden)
  .map(id => el("p", { "class": "deal-empty-tab" },
    emptyTabCopy[id][0],
    " · ",
    el("button", { "type": "button", "class": "btn btn-quiet", "data-open-tab": id }, emptyTabCopy[id][1]),
  ));
function foldEmptyTab(id, empty) {
  if (empty) emptyDealTabs.add(id);
  else emptyDealTabs.delete(id);
  $(`tab-${id}`).hidden = empty && (pendingWorkspaceTab ?? workspaceTab) !== id;
  const rows = document.querySelector('#workspace-overview [data-empty-tabs]');
  if (rows) rows.replaceChildren(fragment(emptyTabRowsHtml()));
}
function mountClientPortal() {
  const template = $('workspace-client-portal')?.querySelector('[data-detail-read="client-website"] > template');
  if (template) template.replaceWith(template.content);
}
function selectWorkspaceTab(id) {
  pendingWorkspaceTab = null;
  if ($(`tab-${id}`).hidden) id = 'overview';
  if (id !== 'activity') closeActivityFind?.();
  workspaceTab = id;
  for (const tab of workspaceTabs) {
    const selected = tab.id === id;
    $(`tab-${tab.id}`).setAttribute('aria-selected', String(selected));
    $(`tab-${tab.id}`).tabIndex = selected ? 0 : -1;
    if ($(`workspace-${tab.id}`)) $(`workspace-${tab.id}`).hidden = !selected;
  }
  revealSelectedTab();
  placeFreshness(id);
  // Leaving a tab that is known to be empty folds it back into its Overview row.
  foldEmptyTabs();
  dealSinceLastVisitPanel?.setVisible(!$('recordPanel').hidden && id === 'overview');
  if (id === 'overview') {
    void dealCatchUpPanel?.refresh();
    void heldInvoicePanel?.refresh();
    refreshDealInstallments();
  }
  if (['overview', 'client-portal', 'tours'].includes(id)) void dealSkillsPanel?.refresh();
  if (id === 'plan') renderPlan(state.panelDetail);
  if (id === 'documents') void dealDocumentsPanel?.load();
  if (id === 'tours') void dealToursPanel?.load();
  if (id === 'client-portal') mountClientPortal();
  if (id === 'activity') {
    const legacyEvidence = $('panelEvidenceSection');
    if (legacyEvidence) legacyEvidence.open = true;
  }
}
function workspaceNotesHtml(detail) {
  return el("section", { "aria-label": "Deal notes" },
    el("h3", null, "Deal notes"),
    detail.thread?.length ? detail.thread.map(note => el("article", { "class": "workspace-note" },
        el("b", null, authorLabel(note.actor)),
        " ",
        el("time", { "datetime": note.at || note.created_at || note.recorded_at || '' },
          sourceTime(note.at || note.created_at || note.recorded_at, undefined, 'Date not recorded'),
        ),
        el("p", { "class": "note-original" }, linkedRecordNodes(document, noteText(note.text), detail.record_links)),
      )) : el("p", null, "No notes recorded."),
  );
}
function legacyTimelineEntries(detail, nextItem) {
  const view = dealTimeline(detail);
  return [
    ...view.entries.filter(e => e.day).map(e => ({type:e.type, day:e.day, text:[...new Set([e.summary,e.original].filter(Boolean))].join('\n\n')})),
    ...(detail.items || detail.deal.items || []).filter(e => e !== nextItem && calendarDay(e.due_on)).map(e => ({type:'Checklist item', day:calendarDay(e.due_on), text:noteText(e.title)})),
    ...view.dates.map(e => ({type:'Critical date', day:e.day, text:[e.label,e.original].filter(Boolean).join(' · ')})),
    ...view.phases.filter(e => e.day).map(e => ({type:'Phase', day:e.day, text:e.label})),
    ...(detail.next_actions || []).flatMap(e => [['due_on','Due'],['hold_until','Held until']].filter(([key]) => (key !== 'due_on' || e.status === 'done') && calendarDay(e[key])).map(([key,label]) => ({type:'Next step', day:calendarDay(e[key]), text:`${label} · ${noteText(e.description)}`}))),
    ...(detail.history || []).filter(e => calendarDay(e.recorded_at) && !view.entries.some(entry => entry.id === e.id)).map(e => ({type:'Change', day:calendarDay(e.recorded_at), text:noteText(e.summary) || `${fieldLabel(e.field)} · ${readableValue(e.field, e.new_value)}`})),
  ].sort((a,b) => b.day.localeCompare(a.day))
    .map(({ type, day, text }) => ({ type, when: day, caption: dateCaption(day), actor: '', text }));
}
function workspaceEventsHtml(detail, nextItem) {
  const events = legacyTimelineEntries(detail, nextItem).filter(event => event.text.trim());
  if (!events.some(event => event.type === timelineType)) timelineType = '';
  return [el("div", { "class": "workspace-tab-heading" },
    el("h2", null, "Dated events"),
    el("label", { "class": "sr-only", "for": "timelineType" }, "Filter by kind"),
    el("select", { "id": "timelineType" },
      el("option", { "value": "" }, "All types"),
      [...new Set(events.map(e => e.type))].map(type => el("option", { ...(type === timelineType ? { "selected": "" } : null) }, type)),
    ),
  ), el("ol", { "class": "workspace-events" },
    events.map(e => el("li", { "data-event-type": e.type, ...(timelineType && e.type !== timelineType ? { "hidden": "" } : null) },
        e.actor ? [el("b", null, e.actor), " "] : '',
        el("time", { "datetime": e.when }, e.caption),
        el("small", null, e.type),
        el("p", { "class": "note-original" }, linkedRecordNodes(document, e.text, detail.record_links)),
      )),
  ), events.length ? '' : el("p", null, "No dated events recorded.")];
}
let dealToursPanel, dealDocumentsPanel, heldInvoicePanel, dealInstallmentPanel;
let checklistPanel, dealCatchUpPanel, dealSkillsPanel, dealFieldHistoryPanel, dealSinceLastVisitPanel;
function refreshDealInstallments() {
  if (state.panelDetail?.invoice?.payments?.length) void dealInstallmentPanel?.refresh();
}
function mountDealInvoiceInstallments(host, { client, deal, today, canSave, onSaved }) {
  const document = host.ownerDocument;
  const status = document.createElement('p');
  status.className = 'deal-invoice-allocation';
  status.hidden = true;
  const formHost = document.createElement('div');
  host.replaceChildren(status, formHost);
  let rows = [];
  let read;
  let disposed = false;

  async function refresh() {
    if (disposed) return;
    read?.abort();
    const controller = new AbortController();
    read = controller;
    try {
      const data = await client.getInvoiceTracker({ signal: controller.signal });
      if (controller.signal.aborted) return;
      const projected = projectInvoices(data, { today: today() });
      if (!projected) throw Error('Invalid invoice tracker read');
      rows = projected.filter(row => row.deal_id === deal);
      status.textContent = rows.some(row => row.splitPending) ? SPLIT_PENDING : '';
      status.hidden = !status.textContent;
    } catch {
      if (controller.signal.aborted) return;
      console.warn('Deal installment details could not be read.');
      if (!status.textContent) {
        status.textContent = 'Installment details unavailable.';
        status.hidden = false;
      }
    }
  }

  if (canSave) mountCommissionInstallment(formHost, {
    client, deal, today,
    baseVersion: () => invoiceInstallmentVersion(rows, deal),
    onSaved: () => {
      if (disposed) return;
      void refresh();
      onSaved();
    },
    onConflict: () => void refresh(),
  });
  return { refresh, dispose() { disposed = true; read?.abort(); } };
}

function disposeOverviewPanels() {
  heldInvoicePanel?.dispose(); heldInvoicePanel = null;
  dealInstallmentPanel?.dispose(); dealInstallmentPanel = null;
  checklistPanel?.dispose(); checklistPanel = null;
  dealCatchUpPanel?.dispose(); dealCatchUpPanel = null;
  dealSkillsPanel?.dispose(); dealSkillsPanel = null;
  dealFieldHistoryPanel?.dispose(); dealFieldHistoryPanel = null;
  dealSinceLastVisitPanel?.dispose(); dealSinceLastVisitPanel = null;
}
const focusedChecklistItem = dealId => {
  const params = new URL(location.href).searchParams;
  return params.get('deal') === dealId ? params.get('checklist') : null;
};
function mountChecklist(detail) {
  const host = $('panelBody').querySelector('[data-detail-read="checklist"]');
  if (!host) return;
  let retired = false, mounted, latest = detail;
  const props = value => ({dealId: value.deal.id, checklist: value.checklist, showProgress: isEngineDealDetail(value),
    focusedItem: focusedChecklistItem(value.deal.id)});
  checklistPanel = {
    update(value) { latest = value; mounted?.update(props(value)); },
    dispose() { retired = true; mounted?.dispose(); },
  };
  void import('./ui-checklist.generated.js').then(({mountDealChecklist}) => {
    if (retired) return;
    mounted = mountDealChecklist(host, props(latest));
  }).catch(() => { if (!retired) host.textContent = 'Checklist unavailable. Reopen the deal to try again.'; });
}

// A phone's sideways tab strip shows the open tab; scrollIntoView would also move the page.
function revealSelectedTab() {
  const strip = $('workspaceTabs');
  const tab = strip.querySelector('[aria-selected="true"]');
  if (!tab) return;
  const [box, edge] = [tab.getBoundingClientRect(), strip.getBoundingClientRect()];
  strip.scrollLeft += Math.min(0, box.left - edge.left) + Math.max(0, box.right - edge.right);
}
// A phone's path opens on the current phase; scrollIntoView would also move the page.
function revealCurrentPhase() {
  const path = $('panelBody').querySelector('.deal-path');
  const now = path?.querySelector('[data-place="current"]');
  if (now) path.scrollLeft += now.getBoundingClientRect().left - path.getBoundingClientRect().left - (path.clientWidth - now.offsetWidth) / 2;
}
function closePathQuestion({ focus = true } = {}) {
  const ask = $('panelBody').querySelector('.deal-path-ask');
  const phase = ask?.closest('.deal-path-section')?.querySelector(`[data-path-phase="${CSS.escape(ask.dataset.pathMove)}"]`);
  ask?.remove();
  phase?.setAttribute('aria-expanded', 'false');
  if (focus) phase?.focus();
}
function askPathMove(button) {
  const wasOpen = button.getAttribute('aria-expanded') === 'true';
  closePathQuestion({ focus: wasOpen });
  if (wasOpen) return;
  const phase = columnBySlug(button.dataset.pathPhase);
  if (!phase) return;
  button.setAttribute('aria-expanded', 'true');
  const path = button.closest('.deal-path-section');
  path.append(fragment(pathQuestion(document, phase, businessDay())));
  const ask = path.querySelector('.deal-path-ask');
  ask.querySelector('input')?.focus();
  const detail = state.panelDetail;
  const intent = detail && moveIntent(detail.deal, phase.slug);
  if (intent) showWorkflowAdvisories(intent, ask.querySelector('[data-path-advisories]'), () => ask.isConnected && state.panelDeal === intent.deal);
}
async function movePathPhase(ask) {
  const detail = state.panelDetail;
  const intent = detail && moveIntent(detail.deal, ask.dataset.pathMove);
  const submit = ask.querySelector('button[type="submit"]');
  if (!intent || submit.disabled) return;
  const field = name => ask.elements[name]?.value;
  submit.disabled = true;
  try {
    const outcome = await runMove(intent, { changeReason: field('reason'), outcome: ask.elements.outcome?.value,
      closedOn: field('closedOn'), wonValue: field('wonValue'), lostReason: field('lostReason') });
    if (!ask.isConnected) {
      if (outcome.ok && state.panelDeal === intent.deal) await refreshPanel({ changed: true });
      return;
    }
    if (outcome.errors.length) {
      ask.querySelector('[data-path-status]').textContent = outcome.errors.join(' ');
      if (outcome.inlineRefusal) dock.forget(outcome.inlineRefusal);
      return;
    }
    closePathQuestion({ focus: false });
    if (outcome.ok) await refreshPanel({ changed: true });
  } finally { submit.disabled = false; }
}

function dueDateHtml(day, today) {
  const due = dealDueDate(day, today);
  return due ? ["Due ", el("time", { "datetime": due.day }, due.date), due.late ? ` · ${due.late}` : ''] : 'No due date';
}
function undoInvoiceClose() {
  const deal = state.panelDetail?.deal;
  const invoice = invoiceClose(deal);
  if (!state.nextDealSaves || !invoice) return;
  return runFollowUp(`invoice-undo:${invoice.event_id}`, {
    verb: 'undo-invoice-close', summary: 'Undo invoice close',
    args: { deal: deal.id, invoice_id: invoice.event_id, seen_change_id: deal.seen },
  });
}

function filedDocumentsHtml(documents) {
  return documents.length ? el("ul", { "class": "deal-document-list" },
    documents.map(file => {
    const version = `Version ${file.version}`;
    return el("li", null,
        el("h3", null,
          el("a", { "href": `/api/engine/documents/${encodeURIComponent(file.id)}`, "aria-label": `${file.name}, ${version}`, "data-detail-focus": `file-${file.id}` },
            file.name,
          ),
        ),
        el("p", null, version, file.prepared_at ? ` · ${sourceTime(file.prepared_at)}` : ''),
        el("button", { "class": "btn", "type": "button", "data-open-document-text": file.id, "data-detail-focus": `text-${file.id}`, "aria-label": `Open text for ${file.name}, ${version}` },
          "Open text",
        ),
      );
  }),
  ) : el("p", null, "No documents filed for this deal.");
}

function closeFiledDocumentText() {
  $('workspace-documents')?.querySelector('.deal-document-text[open]')?.close();
}

async function clauseCommentsRequest(path, init = {}) {
  const boundary = privateSession();
  if (!boundary) return sessionFetch(path, init);
  try {
    return await boundary.fetch(path, init, {
      recheckForbidden: (init.method || 'GET').toUpperCase() === 'POST',
    });
  } catch (error) {
    if (boundary.revoked) return new Promise(() => {});
    throw error;
  }
}

function openFiledDocumentText(documentId, { fromHistory = false, initialExtractionId = null, initialPage = 1, fromUrl = false } = {}) {
  const detail = state.panelDetail;
  if (!isEngineDealDetail(detail)) return;
  const normalizedId = String(documentId || '').toLowerCase();
  const file = detail.documents.find(entry => entry.id.toLowerCase() === normalizedId);
  const documents = $('workspace-documents');
  if (!file || !documents || documents.querySelector('.deal-document-text[open]')) return;

  const dialog = document.createElement('dialog');
  dialog.className = 'dialog deal-dialog deal-document-text';
  dialog.setAttribute('aria-labelledby', 'filed-document-text-title');
  dialog.replaceChildren(fragment(el("article", null,
    el("header", null,
      el("h2", { "id": "filed-document-text-title" }, file.name),
      el("button", { "class": "btn icon-btn", "type": "button", "aria-label": "Close document text" }, "×"),
    ),
    el("div", { "class": "dialog-body" },
      el("p", { "role": "status" }),
      el("button", { "class": "btn", "type": "button", "hidden": "" }, "Retry"),
      el("div", { "data-clause-viewer-host": "" }),
    ),
  )));
  const status = dialog.querySelector('[role="status"]');
  const retry = dialog.querySelector('.dialog-body button');
  const viewerHost = dialog.querySelector('[data-clause-viewer-host]');
  const lifetime = new AbortController();
  const pushedHistory = !fromUrl;
  const query = initialExtractionId
    ? `extraction_id=${encodeURIComponent(initialExtractionId.toLowerCase())}`
    : 'include_extraction=true';
  const path = `/api/engine/deals/${encodeURIComponent(detail.deal.id)}/documents/${encodeURIComponent(file.id)}/text?${query}`;
  let mountedViewer = null;
  let closing = false;

  const close = dialog.querySelector('header button');
  function dismiss(event) {
    event?.preventDefault();
    if (closing) return;
    closing = true;
    close.disabled = true;
    if (pushedHistory) {
      history.back();
      return;
    }
    if (fromUrl) {
      const cleaned = new URL(location.href);
      for (const key of ['document', 'extraction', 'page']) cleaned.searchParams.delete(key);
      writeWorkspaceHistory(history.state, cleaned);
    }
    dialog.close();
  }

  async function load() {
    status.textContent = 'Loading document text…';
    retry.hidden = true;
    mountedViewer?.dispose();
    mountedViewer = null;
    viewerHost.replaceChildren();
    for (const section of dialog.querySelectorAll('.dialog-body > section')) section.remove();
    try {
      const result = await readWithDeadline(async signal => {
        const response = await clauseCommentsRequest(path, { signal });
        if (!response.ok) throw Error('Document text is unavailable.');
        return response.json();
      }, { signal: lifetime.signal });
      if (!dialog.open || !dialog.isConnected) return;
      const hasExtractionMetadata = Boolean(
        result &&
        typeof result === 'object' &&
        'extraction_id' in result &&
        typeof result.document_id === 'string' &&
        typeof result.content_hash === 'string',
      );
      if (hasExtractionMetadata) {
        const { mountEngineDocumentTextViewer } = await import('./ui-deal-documents.generated.js');
        if (!dialog.open || !dialog.isConnected || lifetime.signal.aborted) return;
        status.textContent = '';
        mountedViewer = mountEngineDocumentTextViewer(viewerHost, {
          dealId: detail.deal.id,
          documentId: file.id,
          filename: file.name,
          request: clauseCommentsRequest,
          initialExtraction: result,
          initialExtractionId,
          initialPage,
          hideHeader: true,
          onClose: () => dismiss(),
          onNoteFiled: () => {
            state.boardSync.requestRefresh('deal-update');
            if (state.panelDeal === detail.deal.id) void refreshPanel({ changed: true });
          },
        });
        return;
      }
      if (!Array.isArray(result?.pages) || !result.pages.every(page => typeof page === 'string'))
        throw Error('Invalid document text');
      status.textContent = result.pages.length ? '' : 'No text found in this file.';
      for (const [index, text] of result.pages.entries()) {
        const page = document.createElement('section');
        const heading = document.createElement('h3');
        heading.textContent = `Page ${index + 1}`;
        page.setAttribute('aria-label', heading.textContent);
        const content = document.createElement('pre');
        content.textContent = text;
        page.append(heading, content);
        retry.before(page);
      }
    } catch {
      if (!dialog.open || !dialog.isConnected) return;
      status.textContent = 'Document text is unavailable.';
      retry.hidden = false;
    }
  }

  close.addEventListener('click', dismiss);
  dialog.addEventListener('cancel', dismiss);
  dialog.addEventListener('close', () => {
    lifetime.abort();
    mountedViewer?.dispose();
    mountedViewer = null;
    dialog.remove();
  }, { once: true });
  retry.addEventListener('click', () => void load());
  if (fromHistory || fromUrl) selectWorkspaceTab('documents');
  documents.append(dialog);
  dialog.showModal();
  if (!fromHistory && !fromUrl) writeWorkspaceHistory({...history.state, doctorcreDocumentText: file.id}, location.href, true);
  void load();
}

const emailDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE });

function suggestionSource({ sender_name, sender, happened_at }) {
  const name = (sender_name || sender || '').split('<', 1)[0].trim().replace(/^["']|["']$/g, '').split(/\s+/, 1)[0];
  const from = name && !name.includes('@') ? `From ${name}'s email` : 'From an email';
  const date = Date.parse(happened_at);
  return Number.isFinite(date) ? `${from}, ${emailDay.format(date)}` : from;
}

// Each suggestion reads its email once. Null is pending, and false is unreadable.
const suggestionEmails = new Map();
const mcpRequest = createMcpRequests();
async function readDealProposal(id) {
  const result = await mcpRequest('read-engine-home-proposal', { id }, { timeoutMs: 10000 });
  return result.kind === 'payload' && !result.isError ? result.payload : null;
}
function cleanedEmailHtml(email) {
  return email ? [el("p", { "class": "deal-suggestion-from" }, "From ", email.sender, " · ", el("time", { "datetime": email.occurredAt }, email.sent)), email.paragraphs.map(paragraph => el("p", null, paragraph))] : '';
}
function loadSuggestionEmails(detail) {
  if (!isEngineDealDetail(detail)) return;
  const slot = id => $('panelBody').querySelector(`[data-suggestion-email="${CSS.escape(id)}"]`);
  const show = (node, id) => {
    if (!node) return;
    const markup = suggestionEmailSlot(node.dataset.fallback, id);
    if (!node.isEqualNode(markup)) node.replaceWith(markup);
  };
  for (const { proposal_id: id, email } of detail.email_follow_ups) {
    const node = slot(id);
    if (!node) continue;
    const cached = suggestionEmails.get(id);
    if (cached !== undefined) {
      if (cached !== null) show(node, id);
      continue;
    }
    suggestionEmails.set(id, null);
    void readDealProposal(id).catch(error => {
      if (slot(id)) reportDealFailure('read suggestion email', error);
      return null;
    }).then(read => {
      suggestionEmails.set(id, suggestionEmail(read, email?.activity_id) || false);
      show(slot(id), id);
    });
  }
}
const suggestionFormMarkup = new WeakMap();
const deferredSuggestions = new WeakMap();

function sameSuggestionMarkup(current, fresh) {
  const forms = [...current.querySelectorAll('[data-suggestion-decision]')];
  if (!forms.some(form => suggestionFormMarkup.has(form))) return false;
  const snapshot = current.cloneNode(true);
  snapshot.querySelectorAll('[data-suggestion-decision]').forEach((form, index) => {
    const markup = suggestionFormMarkup.get(forms[index]);
    if (markup) form.replaceWith(markup.cloneNode(true));
  });
  for (const slot of snapshot.querySelectorAll('[data-proposal-ask]')) slot.hidden = true;
  for (const button of snapshot.querySelectorAll('[data-proposal-handoff]')) {
    button.disabled = false;
    delete button.dataset.pending;
    button.textContent = 'Hand off';
  }
  return sameChildren(snapshot, fresh);
}

function suggestionReplacement(form, fresh) {
  return fresh.querySelector(`[data-suggestion-decision="${CSS.escape(form.dataset.suggestionDecision)}"]`);
}

function patchSuggestions(current, fresh) {
  if (sameChildren(current, fresh) || sameSuggestionMarkup(current, fresh)) {
    deferredSuggestions.delete(current);
    return;
  }
  const editors = [...current.querySelectorAll('[data-suggestion-edit]:not([hidden])')].map(edit => {
    const form = edit.closest('form');
    return { form, replacement: suggestionReplacement(form, fresh) };
  });
  if (editors.some(({ form, replacement }) => !suggestionFormMarkup.get(form)?.isEqualNode(replacement))) {
    deferredSuggestions.set(current, fresh);
    return;
  }
  deferredSuggestions.delete(current);
  const focused = current.contains(document.activeElement) ? document.activeElement : null;
  for (const { form, replacement } of editors) replacement.replaceWith(form);
  current.replaceWith(fresh);
  restoreDetailFocus(fresh, focused);
  loadSuggestionEmails(state.panelDetail);
}

function closeSuggestionEdit(form, focus = true) {
  setSuggestionEdit(form, false, focus);
  const current = form.closest('[data-detail-read="suggested"]');
  const fresh = deferredSuggestions.get(current);
  if (!fresh) return;
  patchSuggestions(current, fresh);
  if (fresh.isConnected) readProposalAsks(state.panelDetail);
}

async function loadSuggestionOwners(select) {
  const response = await fetchRead('/api/engine/deals/step-owners');
  const rows = response.ok ? await response.json() : null;
  if (!Array.isArray(rows) || !select.isConnected || !select.disabled) return;
  const partners = ['joe', 'dell'].map(slug => rows.find(row => row?.slug === slug &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row?.owner_party_id ?? '')));
  if (partners.some(row => !row)) return;
  const original = select.dataset.ownerSlug;
  if (!partners.some(row => row.slug === original)) select.add(new Option('Suggested owner', '', true, true));
  for (const { slug, owner_party_id } of partners) {
    const selected = slug === original;
    select.add(new Option(actorName(slug), owner_party_id, selected, selected));
  }
  select.disabled = false;
  select.closest('[data-suggestion-owner]').hidden = false;
}

function suggestionOwnerEdit(select) {
  return select?.value && !select.selectedOptions[0]?.defaultSelected ? select.value : undefined;
}

function setSuggestionEdit(form, editing, focus = true) {
  const fields = form?.querySelector('[data-suggestion-edit]');
  if (!fields) return;
  if (editing && !suggestionFormMarkup.has(form)) suggestionFormMarkup.set(form, form.cloneNode(true));
  fields.hidden = !editing;
  form.querySelector('[data-edit-suggestion]').hidden = editing;
  form.querySelector('[data-cancel-edit]').hidden = !editing;
  const owner = form.elements.owner_party_id;
  if (editing) {
    enhanceDealDate(form.elements.due_on, 'Due date');
    if (owner.disabled) void loadSuggestionOwners(owner).catch(error => {
      if (owner.isConnected && !fields.hidden) reportDealFailure('read suggestion owners', error);
    });
  } else {
    form.elements.what.value = form.elements.what.defaultValue;
    setDealDate(form.elements.due_on, form.elements.due_on.defaultValue);
    owner.selectedIndex = [...owner.options].findIndex(option => option.defaultSelected);
  }
  if (focus) (editing ? form.elements.what : form.querySelector('[data-edit-suggestion]')).focus();
}
function suggestionEmailSlot(fallback, id) {
  const cleaned = suggestionEmails.get(id);
  const body = cleaned ? cleanedEmailHtml(cleaned) : cleaned === false && fallback ? el("p", null, fallback) : null;
  return el("div", { "class": "deal-suggestion-email", "data-suggestion-email": id, "data-fallback": fallback, ...(body ? null : { "hidden": "" }) },
    body,
  );
}

function proposalAttentionHtml(holder, actionable) {
  if (!holder) return '';
  const id = holder.proposal_id;
  const signedIn = document.documentElement.dataset.partnerSignIn === 'engine';
  return [el("p", null, "With ", holder.display_name), "\n    ", actionable && holder.routing_revision !== '0' ? el("p", { "data-proposal-ask": id, "hidden": "" }, "Pending partner ask") : '', "\n    ", actionable && signedIn ? el("button", { "class": "btn btn-quiet", "type": "button", "data-proposal-handoff": id, "data-detail-focus": `handoff-${id}` },
    "Hand off",
  ) : ''];
}

function readProposalAsks(detail) {
  const holders = dealProposalHolders(detail.proposal_ball_holders);
  for (const slot of $('panelBody').querySelectorAll('[data-proposal-ask]')) {
    const holder = holders.get(slot.dataset.proposalAsk);
    if (!holder) continue;
    void readDealProposal(holder.proposal_id).then(answer => {
      if (slot.isConnected && state.panelDetail === detail)
        slot.hidden = !hasPendingProposalAsk(answer, holder);
    }).catch(error => {
      if (slot.isConnected && state.panelDetail === detail) reportDealFailure('read proposal ask', error);
    });
  }
}

async function handoffProposal(button) {
  const detail = state.panelDetail;
  const holder = dealProposalHolders(detail?.proposal_ball_holders).get(button.dataset.proposalHandoff);
  if (!holder || button.disabled) return;
  button.disabled = true;
  try {
    const id = holder.proposal_id;
    const path = '/api/engine/home/handoff';
    const key = `proposal-handoff:${id}`;
    let args;
    if (button.dataset.pending !== 'true') {
      const response = await fetchRead('/api/engine/deals/step-owners');
      const partners = response.ok ? await response.json() : [];
      const owner = Array.isArray(partners) && partners.find(row => row?.slug === state.selfActor);
      const recipients = Array.isArray(partners) ? partners.filter(row => row?.owner_party_id !== holder.user_id &&
        /^[0-9a-f-]{36}$/i.test(row?.owner_party_id ?? '') && typeof row?.label === 'string') : [];
      if (!button.isConnected || state.panelDetail !== detail) return;
      if (owner?.owner_party_id !== holder.user_id || recipients.length !== 1) {
        showToast('Partner handoff is unavailable.', { error: true });
        return;
      }
      if (!window.confirm(`Hand off to ${recipients[0].label}?`)) return;
      if (!button.isConnected || state.panelDetail !== detail) return;
      args = { proposal_id: id, expected_ball_user_id: holder.user_id,
        expected_routing_revision: holder.routing_revision, recipient_id: recipients[0].owner_party_id };
    }
    const result = await state.client.savePartnerRecord(path, key, 'partner_ask_id', args);
    if (!button.isConnected || state.panelDeal !== detail.deal.id) return;
    const changed = ['handoff_changed', 'version_conflict'].includes(result.problem?.error);
    if (result.ok || changed) await refreshPanel({ fresh: true });
    if (result.ok && result.data.proposal_id === id && result.data.ball_user_id === result.sent.recipient_id)
      showToast('Proposal handed off.');
    else if (changed) showToast('The proposal changed. Review the current holder before handing it off.', { error: true });
    else if (result.pending) {
      button.dataset.pending = 'true';
      button.textContent = 'Check handoff';
      showToast('Handoff outcome unavailable. Check the handoff to retry.', { error: true });
    } else showToast('Could not hand off this proposal.', { error: true });
  } catch {
    if (button.isConnected) showToast('Partner handoff is unavailable.', { error: true });
  } finally {
    button.disabled = false;
  }
}

function suggestionHtml(row, today, canDecide, showEmail, holder, idPrefix = "suggestion") {
  const workflow = row.kind === 'workflow_step';
  const email = row.email || {};
  const subject = emailSubject(redactEmailAddresses(email.subject || ''));
  const change = workflow ? row.what
    : row.kind === 'file_to_deal' ? 'File email to this deal'
    : row.kind === 'phase_move' ? `Move to ${columnBySlug(row.to_phase)?.label || 'the next phase'}`
    : row.what && emailPlaceholderText(redactEmailAddresses(row.what)) || 'Review email';
  const title = workflow ? change : row.title || (subject === '(No subject)' ? 'Email follow-up' : subject);
  const step = workflow || row.kind === 'next_step';
  const line = [
    workflow ? row.evidence : suggestionSource(email),
    title !== change && change,
    step && row.owner && `For ${actorName(row.owner)}`,
    row.due_on && dueDateHtml(row.due_on, today),
  ].filter(Boolean).flatMap((part, index) => [index ? " · " : "", part]);
  const id = row.proposal_id;
  const actions = canDecide ? el("form", { "class": "deal-suggestion-actions", "data-suggestion-decision": id },
    el("div", { "class": "deal-suggestion-buttons" },
      el("button", { "class": "btn", "type": "submit", "value": "accept", "data-detail-focus": `accept-${id}` }, "Accept"),
      "\n        ",
      step ? [el("button", { "class": "btn btn-quiet", "type": "button", "data-edit-suggestion": "", "data-detail-focus": `edit-${id}` }, "Edit"), el("button", { "class": "btn btn-quiet", "type": "button", "data-cancel-edit": "", "data-detail-focus": `cancel-${id}`, "hidden": "" },
        "Cancel",
      )] : '',
      "\n        ",
      el("button", { "class": "btn btn-quiet", "type": "submit", "value": "dismiss", "formnovalidate": "", "data-detail-focus": `dismiss-${id}` },
        "Dismiss",
      ),
    ),
    "\n      ",
    step ? el("div", { "class": "deal-next-step-fields", "data-suggestion-edit": "", "hidden": "" },
      el("label", null,
        "Next step",
        el("input", { "name": "what", "value": row.what, "maxlength": "10000", "data-detail-focus": `step-${id}` }),
      ),
      el("label", null,
        "Due date",
        el("input", { "type": "date", "name": "due_on", "value": row.due_on ?? "", "data-detail-focus": `date-${id}` }),
      ),
      el("div", { "class": "field", "data-suggestion-owner": "", "hidden": "" },
        el("label", { "for": `${idPrefix}-owner-${id}` }, "Owner"),
        el("select", { "id": `${idPrefix}-owner-${id}`, "name": "owner_party_id", "data-owner-slug": row.owner || state.selfActor, "data-detail-focus": `owner-${id}`, "disabled": "" }),
      ),
    ) : '',
    "\n    ",
  ) : '';
  const emailBody = showEmail ? suggestionEmailSlot(redactEmailAddresses(row.evidence || email.summary || ''), row.proposal_id) : '';
  return el("li", { "class": "deal-suggestion", "aria-labelledby": `${idPrefix}-${id}` },
    el("div", { "class": "deal-suggestion-row" },
      el("div", null,
        el("h3", { "id": `${idPrefix}-${id}`, "tabindex": "-1" }, title),
        el("p", null, line),
        proposalAttentionHtml(holder, Boolean(row.ball_user_id && row.ball_user_id === holder?.user_id)),
      ),
      actions,
      "\n    ",
    ),
    emailBody,
  );
}

const stepWording = text => typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').toLowerCase() : '';

function dealSuggestionsHtml({ deal, correspondence, email_follow_ups, workflow_suggestions = [], next_deal_saves, proposal_ball_holders }, openSteps, today) {
  const scope = new URLSearchParams(location.search);
  const selected = scope.get('deal') === deal.id ? scope.get('proposal') : null;
  const isSelected = row => selected !== null && row.proposal_id === selected;
  const filed = new Set(correspondence?.filter(entry => entry.kind === 'email' && entry.activity_id).map(entry => entry.activity_id));
  const openWording = new Set(openSteps.map(step => stepWording(step.description)));
  const emailSuggestions = email_follow_ups.filter(row =>
    isSelected(row) || (!(row.kind === 'file_to_deal' && filed.has(row.email?.activity_id))
    && !(row.kind === 'next_step' && openWording.has(stepWording(row.what)))));
  const emailWording = new Set(emailSuggestions.filter(row => row.kind === 'next_step').map(row => stepWording(row.what)).filter(Boolean));
  // Keep the email's evidence and decision when the checklist proposes the same step.
  const checklistSuggestions = workflow_suggestions.filter(row => {
    const wording = stepWording(row.what);
    return isSelected(row) || (!openWording.has(wording) && !emailWording.has(wording));
  }).map(row => ({ ...row, kind: 'workflow_step' }));
  const holders = dealProposalHolders(proposal_ball_holders);
  const seenEmails = new Set();
  const suggestions = [...emailSuggestions, ...checklistSuggestions].map(row => {
    const email = row.email?.activity_id ?? row.proposal_id;
    const showEmail = row.kind !== 'workflow_step' && !seenEmails.has(email);
    if (showEmail) seenEmails.add(email);
    const holder = holders.get(row.proposal_id);
    holders.delete(row.proposal_id);
    return suggestionHtml(row, today, next_deal_saves, showEmail, holder);
  });
  for (const holder of holders.values()) suggestions.push(el("li", { "class": "deal-suggestion", "data-proposal-id": holder.proposal_id },
    el("p", null, "Proposal ", holder.proposal_id),
    proposalAttentionHtml(holder, false),
  ));
  return suggestions.length ? [el("h3", { "class": "deal-steps-group" }, "Suggested"), el("ul", { "class": "deal-suggestions", "aria-label": "Suggested steps", "role": "list" }, suggestions)] : '';
}

function renderSnapshotFacts(deal, fromEngine) {
  const facts = [];
  if (deal.workspace_kind === 'national_account' || deal.account_client_id) {
    facts.push({ label: 'Market agent', value: deal.market_agent || 'Unassigned' });
  }
  if (!fromEngine && deal.type) facts.push({ label: 'Type', value: deal.type });
  if (deal.outcome) facts.push({ label: 'Outcome', value: deal.outcome[0].toUpperCase() + deal.outcome.slice(1) });
  if (fromEngine && deal.outcome === 'lost') {
    facts.push(
      { label: 'Reason for loss', value: lossReasonLabel(deal.lost_reason) },
      { label: 'Close date', value: formatCalendarDate(calendarDay(deal.closed_on)) || 'Close date not recorded' },
    );
  }

  const value = Number(deal.closed_value);
  const closedValue = value > 0 && (!fromEngine || isClosedDeal(deal))
    ? { label: 'Closed value', value: value.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) }
    : null;
  if (fromEngine && closedValue) facts.push(closedValue);
  return [el("dl", { "class": "deal-snapshot-facts" }, dealFactNodes(el, facts)), "\n    ", !fromEngine && closedValue ? el("dl", { "class": "deal-snapshot-facts" }, dealFactNodes(el, [closedValue])) : ''];
}

function stepFocusAttrs(step) {
  return step?.id ? { tabindex: -1, "data-detail-focus": `next-step-${step.id}` } : null;
}

function stepOrigin(step) {
  const origin = stepOriginLabel(step, { showDateOnly: true });
  return origin ? el("small", null, origin) : '';
}

let repeatUndo;
const completeStepKey = id => `complete-step:${state.selfActor}:${id}`;
const savingStepItems = new Set();

function dealStepChecklistHtml(checklist, canSave, saving) {
  if (!checklist) return '';
  return el("div", { "class": "step-checklist" },
    el("p", { "aria-live": "polite" }, checklist.summary),
    "\n    ",
    checklist.items.map(({id, text, date, checked}) => el("label", null,
        el("input", { "type": "checkbox", "data-step-item": id, "data-detail-focus": `step-item-${id}`, ...(checked ? { "checked": "" } : null), ...(canSave ? null : { "disabled": "" }), ...(saving ? { "aria-disabled": "true" } : null) }),
        el("span", null, date ? [el("time", { "datetime": date }, date), " · "] : '', text),
      )),
    "\n  ",
  );
}

function openStepOwnerHtml(step, textId, canSave, today) {
  const id = step.id;
  const canFinish = canSave && dealStepVersion(step);
  const savingItems = savingStepItems.has(step.id);
  const saving = savingItems || pendingCommand(commandState, completeStepKey(step.id))?.status === 'pending';
  const repeat = repeatMark(step.repeat_cadence);
  return el("div", { "class": "deal-step-owner", "role": "group", "aria-labelledby": `${textId} step-owner-${id}`, "data-open-step": id, ...stepFocusAttrs(step) },
    "\n    ",
    canFinish ? el("button", { "class": "deal-step-done", "type": "button", "data-complete-step": id, "data-detail-focus": `done-${id}`, "aria-label": "Done", "title": "Mark done", "aria-describedby": `${textId} step-owner-${id}`, ...(saving ? { "aria-disabled": "true" } : null) }) : '',
    "\n    ",
    el("div", null,
      el("p", { "id": `step-owner-${id}` },
        actorName(step.owner),
        " · ",
        dueDateHtml(calendarDay(step.due_on), today),
        repeat ? [" · ", el("small", null, repeat)] : '',
      ),
      "\n      ",
      stepOrigin(step),
      dealStepChecklistHtml(stepChecklist(step), canFinish, savingItems),
    ),
  );
}

function openDealStepsHtml(detail, steps, today) {
  const successor = repeatUndo?.dealId === detail.deal.id && repeatUndo.actor === state.selfActor
    ? steps.find(step => step.id === repeatUndo.successor) : null;
  const canUndo = successor && (repeatUndo.successorVersion === undefined || successor.change_id === repeatUndo.successorVersion);
  const undo = canUndo ? el("button", { "type": "button", "class": "btn", "data-undo-repeat-step": "", "data-detail-focus": "undo-repeat-step" }, "Undo") : '';
  const label = isClosedDeal(detail.deal) && steps.length ? 'Open before this deal ended' : 'Open';
  const canSave = detail.next_deal_saves && Number.isSafeInteger(detail.deal.seen);
  const displayedSteps = steps.map(step => {
    const description = step.description?.trim();
    const { display_title: title = step.title || description, display_instruction: instruction = description } = step;
    return { step, title, instruction: instruction && instruction !== title ? instruction : null };
  });
  const groups = Map.groupBy(displayedSteps, ({ title, instruction }) => JSON.stringify([title, instruction]));
  const rows = Array.from(groups.values(), owners => {
    const { step, title, instruction } = owners[0];
    const textId = `step-text-${step.id}`;
    return el("li", null,
      el("strong", { "id": textId }, title),
      "\n      ",
      instruction ? el("p", null, instruction) : '',
      "\n      ",
      owners.map(({ step }) => openStepOwnerHtml(step, textId, canSave, today)),
      "\n    ",
    );
  });
  return [el("h3", { "class": "deal-steps-group" }, label), "\n    ", rows.length ? el("ul", { "aria-label": "Open steps", "role": "list" }, rows) : el("p", null, "No next step set."), undo];
}

function dealNextStepsHtml(detail, today, { addStep, callReview, askDoc }) {
  const openSteps = dealOwnerFirstSteps(detail.deal, detail.next_actions);
  const checklists = (detail.next_actions ?? []).filter(step => step.title && step.status === 'open' && stepChecklist(step));
  return el("section", { "class": "deal-next-steps", "aria-labelledby": "deal-next-steps-heading" },
    el("h2", { "id": "deal-next-steps-heading" }, "Next steps"),
    el("div", { "data-detail-read": "step-attention" }, attentionLine(el, detail.deal)),
    addStep,
    "\n    ",
    el("div", { "class": "deal-open-steps", "data-detail-read": "open-steps" },
      openDealStepsHtml(detail, [...openSteps, ...checklists], today),
    ),
    el("div", { "data-detail-read": "suggested" }, dealSuggestionsHtml(detail, openSteps, today)),
    "\n    ",
    callReview,
    askDoc,
    "\n  ",
  );
}

function displayedDealStep(id) {
  return state.panelDetail?.next_actions?.find(row => row.id === id && (row.status === 'open' || row.status === undefined));
}

async function changeDealStepItem(input) {
  const group = input.closest('[data-open-step]');
  const id = group?.dataset.openStep;
  const step = displayedDealStep(id);
  const item = stepChecklist(step)?.items.find(item => item.id === input.dataset.stepItem);
  if (!item) return;
  const completed = input.checked;
  input.checked = item.checked;
  if (!state.panelDetail?.next_deal_saves || !dealStepVersion(step) ||
      savingStepItems.has(id) || pendingCommand(commandState, completeStepKey(id))?.status === 'pending') return;

  const notice = $('detailStepStatus');
  const controls = '[data-step-item], [data-complete-step]';
  savingStepItems.add(id);
  group.querySelectorAll(controls).forEach(control => control.setAttribute('aria-disabled', 'true'));
  notice.textContent = 'Saving…';
  try {
    const result = await saveStepItemProgress(state.selfActor, id, item.id, {
      base_version: step.change_id, completed,
    }, sessionFetch);
    if (!notice.isConnected) return;
    const refreshed = !result.refresh || await refreshPanel({ changed: true });
    if (notice.isConnected) notice.textContent = refreshed
      ? result.message
      : 'Could not refresh this step. Reload the deal to see the latest progress.';
  } catch {
    if (notice.isConnected) notice.textContent = 'Could not confirm this item changed. Try again.';
  } finally {
    savingStepItems.delete(id);
    $('panelBody').querySelector(`[data-open-step="${CSS.escape(id)}"]`)?.querySelectorAll(controls)
      .forEach(control => control.removeAttribute('aria-disabled'));
  }
}

async function completeDealStep(button) {
  const detail = state.panelDetail;
  const step = displayedDealStep(button.dataset.completeStep);
  const version = dealStepVersion(step);
  if (!detail?.next_deal_saves || !version || savingStepItems.has(step.id) || button.getAttribute('aria-disabled') === 'true') return;
  const operationKey = completeStepKey(step.id);
  const actor = state.selfActor;
  const notice = $('detailStepStatus');
  notice.textContent = 'Saving…';
  button.setAttribute('aria-disabled', 'true');
  const pending = pendingCommand(commandState, operationKey);
  const result = await performCommand({
    operationKey,
    args: pending?.request ?? { next_step_id: step.id, base_version: version.change_id },
    getState: () => commandState,
    setState: next => { commandState = next; },
    newKey: uuidv4,
    call: request => state.client.completeDealStep(request),
  });
  if (actor !== state.selfActor) return;
  const saved = result.status === 'ok';
  const changed = ['version_conflict', 'step_ended', 'not_found'].includes(result.code);
  if (saved) {
    const receipt = result.response;
    if (receipt.successor?.next_step_id && step.repeat_cadence)
      repeatUndo = { dealId: detail.deal.id, actor, id: step.id,
        base_version: receipt.change_id, successor: receipt.successor.next_step_id };
    state.boardSync.requestRefresh('after-write');
  }
  if (!notice.isConnected) return;
  if (saved || changed) await refreshPanel({ changed: true });
  if (!notice.isConnected) return;
  if (saved && repeatUndo?.id === step.id && repeatUndo.dealId === state.panelDeal)
    repeatUndo.successorVersion = state.panelDetail?.next_actions?.find(item => item.id === repeatUndo.successor)?.change_id;
  $('panelBody').querySelector(`[data-complete-step="${CSS.escape(step.id)}"]`)?.removeAttribute('aria-disabled');
  notice.textContent = saved
    ? $('detailReadStatus').textContent ? 'Step marked done. Refresh to update this deal.' : 'Step marked done.'
    : changed ? 'This step changed. Review the latest version.'
    : result.status === 'unknown' ? 'Could not confirm this step is done. Choose Done again to check.'
    : 'Could not mark this step done. Try again.';
}

async function undoRepeatStep(button) {
  if (!repeatUndo || repeatUndo.dealId !== state.panelDeal || repeatUndo.actor !== state.selfActor || button.disabled) return;
  const { dealId, actor, successor, id, base_version } = repeatUndo;
  const operationKey = `undo-repeat:${actor}:${id}`;
  button.disabled = true;
  const result = await performCommand({
    operationKey,
    args: pendingCommand(commandState, operationKey)?.request ?? { id, action: 'reopen', base_version },
    getState: () => commandState,
    setState: next => { commandState = next; },
    newKey: uuidv4,
    call: writeStep,
  });
  const notice = $('detailStepStatus');
  if (result.status === 'unknown') {
    button.disabled = false;
    button.textContent = 'Check outcome';
    if (notice && state.panelDeal === dealId) notice.textContent = 'Could not confirm Undo. Check outcome.';
    return;
  }
  if (repeatUndo?.successor === successor) repeatUndo = undefined;
  state.boardSync.requestRefresh('after-write');
  if (state.panelDeal !== dealId) return;
  await refreshPanel({ fresh: true });
  if (!notice?.isConnected) return;
  notice.textContent = result.status === 'ok' ? 'Step reopened.' : 'This completion changed. Check the latest steps.';
  if (result.status === 'ok')
    $('panelBody').querySelector(`[data-complete-step="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

const callReviewHtml = () => el("details", { "id": "panelCallReview" }, el("summary", null, "Review calls"), el("div", null));
function workspaceHtml(detail, engineMode = privateSession()?.engineSignIn) {
  const fromEngine = isEngineDealDetail(detail);
  const planTours = dealToursFromEngine();
  const ownStep = canEditOwnDealStep(detail);
  const d = detail.deal;
  const items = detail.items || d.items || [];
  const { text: nextStep, dueOn, item: nextItem, otherActions } = fromEngine
    ? {} : dealNextStep(d, detail.next_actions || [], items);
  const today = fromEngine ? businessDay() : todayIso();
  const ended = isClosedDeal(d);
  const stepToday = ended ? undefined : today;
  const stepLabel = stepToday && dueOn && dueOn < stepToday ? 'Overdue action' : 'Next action';
  const stepSummary = fromEngine ? '' : ["\n    ", nextStep ? el("p", { "class": "deal-current-action" },
    el("span", null, stepLabel),
    ": ",
    el("strong", null, nextItem ? dealItemButton(el, d.id, nextItem, nextStep, 'btn btn-quiet') : nextStep),
    " · ",
    el("span", null, dueDateHtml(dueOn)),
  ) : el("p", null, "No next step or key date set."), "\n    ", otherActions.length ? [ended ? '' : el("p", { "class": "deal-items-label" }, "Also open:"), el("ul", { "class": "deal-items", "aria-label": "Other open steps" },
    otherActions.map(action =>
      el("li", null, action.description.trim(), " · ", actorName(action.owner), " · ", dueDateHtml(calendarDay(action.due_on), stepToday))
    ),
  )] : ''];
  const stepId = state.panelStepId;
  const completedStep = fromEngine && stepId && detail.next_actions?.find(step => step.id === stepId && step.status === 'done');
  const itemOwners = fromEngine ? new Map(detail.next_actions?.map(step => [step.id, step.owner])) : undefined;
  const prospect = state.deals.get(d.id);
  const pendingProspect = engagementWriterFor(state.client).get(prospect?.client_id, state.selfActor);
  const parked = !ended && d.operating_state === 'parked';
  const parker = fromEngine && parked ? parkingAttributionHtml(d) : '';
  const parkingNote = concise(parkingNoteText(d));
  const nextParking = detail.next_deal_saves === true;
  const engineSaves = nextParking || dealsSaveToEngine();
  const parkingSummary = nextParking && parked ? parkingDetailsHtml(d)
    : parkingNote ? [el("p", null, parkingNote), parker] : parker || el("p", null, "Parked");
  const controlsAvailable = (state.deals.has(d.id) || (state.nextDealSaves && Number.isSafeInteger(d.seen))) && !ended;
  const canAddCriticalDate = canAddDealDate(detail);
  const phaseMove = !fromEngine && !ended ? automaticMoveNode(el, d) : '';
  const stepsHtml = (tail = '') => el("section", { "class": "deal-opening-snapshot", "aria-label": "Deal snapshot" },
    el("div", { "data-detail-read": "step-overview" },
      "\n      ",
      invoiceCloseNodes(el, d, state.nextDealSaves),
      "\n      ",
      !fromEngine && phaseMove ? el("div", { "data-phase-move": "", "aria-live": "polite" }, phaseMove) : '',
      "\n      ",
      !fromEngine && ended && (nextStep || otherActions.length) ? el("section", { "aria-labelledby": "ended-deal-steps" },
        el("h3", { "id": "ended-deal-steps" }, "Open before this deal ended"),
        stepSummary,
      ) : stepSummary,
      "\n      ",
      completedStep ? el("section", { "aria-label": "Completed step", ...stepFocusAttrs(completedStep) },
        el("h2", null, "Completed step"),
        el("p", null, completedStep.description),
        stepOrigin(completedStep),
        "\n    ",
      ) : '',
      "\n      ",
    ),
    "\n      ",
    fromEngine ? dealNextStepsHtml(detail, stepToday, {
        addStep: ownStep ? el("details", { "id": "detailNextStepEditor", "class": "deal-step-editor" },
          el("summary", null, "Add step"),
          dealUpdateFormHtml(true, true),
        ) : '',
        callReview: engineMode ? callReviewHtml() : '',
        askDoc: engineMode ? el("a", { "class": "btn btn-quiet", "href": `/doc-chats?deal=${encodeURIComponent(d.id)}&workflow=deal_follow_up` },
          "Ask Doc for an update",
        ) : '' }) : ownStep ? el("details", { "id": "detailNextStepEditor", "class": "deal-step-editor" },
      el("summary", null, "Add next step"),
      dealUpdateFormHtml(true),
    ) : '',
    "\n    ",
    tail,
  );
  const snapshotHtml = el("div", { "data-detail-read": "snapshot" },
    el("div", { "class": "deal-alert" },
      dealItemNodes(el, {...d,items:items.filter(item => item !== nextItem)},{today:stepToday,buttons:true,empty:false,itemOwners}),
    ),
    "\n      ",
    renderSnapshotFacts(d, fromEngine),
    "\n      ",
    !fromEngine && d.client_portal_url ? clientPortalLink(el, d.client_portal_url) || el("p", null, "Client website link is invalid.") : '',
    "\n      ",
  );
  const ownerHtml = el("div", { "data-detail-read": "board-controls", "data-available": controlsAvailable },
    controlsAvailable ? el("div", { "class": "detail-actions" },
      el("div", { "class": "detail-controls", "data-slv-field": "owner_user_id" },
        el("label", null,
          "Owner",
          el("select", { "id": "detailOwner" },
            fromEngine ? '' : el("option", { "value": "" }, "Unassigned"),
            ['joe','dell'].map(owner => el("option", { "value": owner, ...(owner === d.owner ? { "selected": "" } : null) }, actorName(owner))),
          ),
        ),
      ),
      fromEngine ? '' : el("div", { "data-detail-read": "parking", "data-parked": parked, "data-next-parking": nextParking },
        parked ? [parkingSummary, el("button", { "type": "button", "class": "btn", "data-revive": d.id }, "Revive")] : parkFormHtml(nextParking),
      ),
    ) : '',
  );
  const prospectHtml = el("div", { "data-detail-read": "prospect" },
    !engineSaves && controlsAvailable && prospect?.client_status === 'prospect' ? el("form", { "id": "detailInactiveForm" },
      el("p", null, "Inactive prospects return to Leads."),
      el("label", null,
        "Reason",
        el("input", { "name": "reason", "maxlength": "1000", "required": "", "value": pendingProspect?.request.reason || '', ...(pendingProspect ? { "readonly": "" } : null) }),
      ),
      el("button", { "class": "btn", "type": "submit" }, pendingProspect ? 'Check outcome' : 'Mark inactive'),
      el("p", { "role": "status", "data-prospect-status": "" },
        pendingProspect ? 'Confirmation pending for this prospect. Check outcome to retry the same request.' : '',
      ),
    ) : '',
  );
  return [el("section", { "id": "workspace-overview", "role": "tabpanel", "aria-labelledby": "tab-overview" },
    criticalDateNodes(el, detail, Date.now(), state.nextDealSaves && Number.isSafeInteger(d.seen), canAddCriticalDate),
    "\n    ",
    el("div", { "data-detail-read": "add-critical-date", "data-available": canAddCriticalDate },
      canAddCriticalDate ? criticalDateFormHtml() : '',
    ),
    el("div", { "class": "deal-freshness" },
      fromEngine ? el("a", { "class": "btn btn-quiet", "data-deal-playbook": "", "href": `/knowledge?tab=playbook&deal=${encodeURIComponent(d.id)}` },
        "Deal workflow playbook",
      ) : '',
      el("time", { "id": "detailUpdated", "title": "Last updated" }),
      el("button", { "class": "btn icon-btn", "type": "button", "data-refresh-detail": "", "aria-label": "Refresh deal", "title": "Refresh" },
        "↻",
      ),
    ),
    el("p", { "id": "detailReadStatus", "role": "status" }),
    "\n    ",
    fromEngine ? [el("p", { "id": "detailStepStatus", "role": "status" }), el("div", { "class": "deal-parked-line notice", "data-tone": "hold", "data-detail-read": "parked", "data-slv-field": "operating_state" },
      parked ? [parkingSummary, controlsAvailable ? el("button", { "type": "button", "class": "btn", "data-revive": d.id }, "Revive") : ''] : '',
    )] : '',
    "\n    ",
    el("div", { "data-detail-read": "path", "data-slv-field": "phase" },
      dealPath(document, { phases: COLUMNS, current: columnByValue(d.phase)?.slug ?? null, checklist: detail.checklist, showTodos: fromEngine, today, canMove: controlsAvailable && !parked, focusedItem: focusedChecklistItem(d.id) }),
    ),
    fromEngine ? el("div", { "class": "deal-overview-grid" },
      el("div", { "class": "deal-overview-primary" },
        engineMode ? el("div", { "id": "dealSinceLastVisit" }) : '',
        stepsHtml([snapshotHtml, ownStep ? '' : dealUpdateFormHtml(false)]),
        "\n      ",
        el("div", { "data-detail-read": "overview-note", "data-can-note": Boolean(state.selfActor) },
          renderOverviewNoteForm(document, { note: activityNoteDrafts.get(d.id) ?? '', canNote: Boolean(state.selfActor) }),
        ),
      ),
      el("div", { "class": "deal-overview-side" },
        el("div", { "data-empty-tabs": "" }, emptyTabRowsHtml()),
        el("div", { "data-detail-read": "latest" }, renderLatestActivity(document, detail, { planTours, ports: activityPorts })),
        "\n        ",
        dealOverviewCatchUpSlot(document, { id: d.id, name: dealTitle(d) }, Boolean(engineMode)),
        "\n      ",
      ),
      el("div", { "class": "deal-overview-details" },
        "\n        ",
        engineMode ? el("section", { "class": "deal-side-tile", "aria-label": "Ask Doc about this deal" },
          el("h2", null, "Ask Doc to"),
          el("div", { "id": "dealSkills" }),
        ) : '',
        "\n        ",
        el("div", { "data-detail-read": "invoice" }, dealInvoiceSection(document, detail.invoice, dateCaption,
          Boolean(engineMode && state.client.getInvoiceTracker))),
        "\n        ",
        engineMode ? el("div", { "id": "dealHeldInvoices" }) : '',
        "\n        ",
        el("div", { "data-detail-read": "vendors" }, dealPeopleSection(document, d, detail.participants)),
        "\n        ",
        ownerHtml,
        prospectHtml,
        requirementEmailHtml(d),
        "\n        ",
        detail.next_deal_saves ? el("details", { "class": "deal-side-tile deal-field-history-disclosure", "id": "dealFieldHistoryDetails" },
          el("summary", null, "Earlier values & restore"),
          el("div", { "id": "dealFieldHistory" }),
        ) : '',
        "\n        ",
        el("div", { "class": "deal-park-line", "data-detail-read": "parking", "data-parked": parked, "data-next-parking": nextParking, "data-available": controlsAvailable },
          controlsAvailable && !parked ? parkFormHtml(nextParking) : '',
        ),
      ),
    ) : el("div", { "class": "deal-overview-grid" },
      el("div", { "class": "deal-overview-primary" },
        stepsHtml(snapshotHtml),
        "\n      ",
        el("div", { "data-detail-read": "checklist" }),
        "\n      ",
        ownStep ? '' : dealUpdateFormHtml(false),
      ),
      el("div", { "class": "deal-overview-side" },
        el("div", { "data-detail-read": "updates" },
          dealUpdateNodes(el, detail, Date.now(), { engineSignIn: engineMode, noteNodes: text => linkedRecordNodes(document, text, detail.record_links) }),
        ),
      ),
      el("div", { "class": "deal-overview-details" },
        el("section", { "id": "panelEmailFollowups", "aria-label": "Email follow-ups" },
          el("p", { "role": "status" }, "Updating email follow-ups…"),
        ),
        "\n      ",
        engineMode ? [callReviewHtml(), "\n      "] : '',
        requirementEmailHtml(d),
        "\n      ",
        el("div", { "data-detail-read": "vendors" }, dealVendorNodes(el, d.vendors)),
        ownerHtml,
        prospectHtml,
      ),
    ),
  ), el("section", { "id": "workspace-documents", "role": "tabpanel", "aria-labelledby": "tab-documents", "hidden": "" },
    fromEngine ? [el("div", { "class": "workspace-tab-heading" }, el("h2", null, "Documents")), el("div", { "data-detail-read": "filed-documents" }, filedDocumentsHtml(detail.documents)), detail.next_deal_saves ? el("div", { "id": "deal-document-upload" }) : '', el("div", { "id": "dealOfferRounds" })] : '',
  ), el("section", { "id": "workspace-client-portal", "role": "tabpanel", "aria-labelledby": "tab-client-portal", "hidden": "" },
    fromEngine ? [el("div", { "data-detail-read": "client-website" }, templateNode(clientPortalNodes(document, { deal: d.id, url: d.client_portal_url, clientName: d.client_name }))), engineMode ? el("div", { "id": "dealPortalWebsiteSkill" }) : '', el("div", { "id": "deal-client-copy" })] : '',
  ), el("section", { "id": "workspace-tours", "role": "tabpanel", "aria-labelledby": "tab-tours", "hidden": "" },
    fromEngine && engineMode && planTours ? el("div", { "id": "dealToursWebsiteSkill", "hidden": "" }) : '',
    el("div", { "id": "dealToursContent" }, engineMode ? el("p", null, "Not available yet") : ''),
  ), el("section", { "id": "workspace-plan", "role": "tabpanel", "aria-labelledby": "tab-plan", "hidden": "" }), el("section", { "id": "workspace-activity", "role": "tabpanel", "aria-labelledby": "tab-activity", "hidden": "" },
    fromEngine ? [el("div", { "class": "workspace-tab-heading" },
      el("h2", null, "Activity"),
      el("button", { "class": "btn btn-quiet", "type": "button", "data-activity-find": "" }, "Find in Activity"),
    ), activityPanel(detail, planTours)] : [el("div", { "data-detail-read": "events" }, workspaceEventsHtml(detail, nextItem)), dealTimelineNodes(el, detail), "\n      ", el("h2", null, "Correspondence & notes"), el("details", { "id": "panelEvidenceSection" }, el("summary", null, "Threads & meetings"), el("div", { "id": "panelEvidence" })), el("div", { "data-detail-read": "notes" }, workspaceNotesHtml(detail))],
  )];
}
const activityPorts = {
  businessDay, compareInstants, escapeText, emailSubject, calendarDay, changeText, dateCaption,
  importedHistoryEntries, timelineActor, sourceTime, noteText,
};
function mountDealSharedNote(detail) {
  const actor = state.selfActor;
  if (!sharedNotesOn() || !detail.next_deal_saves || !actor) return;
  bindDraftActor(actor);
  const { id } = detail.deal;
  if (!dealSharedNotes.has(id)) {
    const note = createSharedNote({ kind: "deal", id }, actor, () => {
      if (dealSharedNotes.get(id) !== note) return;
      activityNoteDrafts.delete(id);
      state.boardSync.requestRefresh("deal-update");
      if (state.panelDeal === id) void refreshPanel({ changed: true });
    });
    dealSharedNotes.set(id, note);
  }
  const note = dealSharedNotes.get(id);
  for (const formId of ["activityNoteForm", "overviewNoteForm"]) note.mount($(formId));
}
function activityPanel(detail, planTours) {
  const view = renderDealActivity(document, detail, {
    planTours, now: new Date(), fold: foldEmailBody, filter: activityFilter, note: activityNoteDrafts.get(detail.deal.id) ?? '',
    canNote: Boolean(state.selfActor), link: text => linkedRecordNodes(document, text, detail.record_links),
    open: activityOpen, emailNodes: id => activityEmailHtml(detail, id), ports: activityPorts,
  });
  activityFilter = view.filter;
  activityOpen = view.open;
  return view.element;
}

// A filed email's cleaned conversation by deal and email: null while its read runs, 'failed' when it could not be read.
const activityThreads = new Map();
let activityOpen = null, activityFullEmails = false, activityAttributionPane = null, activityQuotePane = null, activityChipScroll = 0;
let closeActivityFind;
function showActivityFind() {
  if (!state.panelDetail || closeActivityFind) return;
  const scroller = pageScroller();
  const top = scroller.scrollTop;
  const list = () => $('workspace-activity')?.querySelector('.activity-list');
  const listTop = list()?.scrollTop ?? 0;
  closeActivityFind = openActivityFind({
    deal: state.panelDeal, ports: activityPorts,
    read: async (path, signal) => {
      const response = await fetchRead(path, { signal });
      if (!response.ok) throw new Error('Activity unavailable');
      return response.json();
    },
    onClose: restore => {
      closeActivityFind = undefined;
      if (!restore) return;
      if (document.activeElement === document.body)
        $('workspace-activity')?.querySelector('[data-activity-find]')?.focus({ preventScroll: true });
      scroller.scrollTop = top;
      const activityList = list();
      if (activityList) activityList.scrollTop = listTop;
    },
  });
}
const threadKey = (detail, id) => `${detail.deal.id}:${id}`;
function activityEmailHtml(detail, id) {
  const today = businessDay(new Date());
  // An opened email is already filed to this deal, so filing it again is never offered.
  const suggestions = detail.email_follow_ups.filter(row => row.email?.activity_id === id && row.kind !== "file_to_deal")
    .map(row => suggestionHtml(row, today, detail.next_deal_saves, false, null, "activity-suggestion"));
  return [
    suggestions.length ? el("ul", { class: "deal-suggestions activity-suggestions" }, suggestions) : null,
    el("div", { "data-activity-thread": id }, activityThreadHtml(activityThreads.get(threadKey(detail, id)))),
  ];
}
function activityThreadHtml(thread) {
  if (thread === undefined || thread === null) return el("p", { "role": "status" }, "Loading the conversation…");
  if (thread === 'failed') {
    const button = el("button", { class: "btn", type: "button" }, "Retry");
    button.dataset.activityRetry = "";
    return [el("p", { role: "status" }, "The conversation couldn't be loaded."), button];
  }
  if (!thread.length) return el("p", null, "This email's text isn't in your mailbox.");
  const earlier = thread.some(message => message.earlier.length);
  return [thread.map(message => {
    const mark = filedSendOutcome(document, message.sendOutcome, message.id);
    return el("article", { "class": "activity-message" },
      el("p", { "class": "deal-suggestion-from" },
        "From ",
        message.sender,
        " · ",
        el("time", { "datetime": message.occurredAt }, message.sent),
        mark ? [' ', mark] : null,
      ),
      el("div", { "class": "activity-message-body", "data-email-quote-source": message.id },
        message.paragraphs.map(text => el("p", null, text)),
      ),
      message.earlier.length ? el("div", { "class": "activity-earlier", "data-email-quote-source": message.id, "data-email-quote-part": "folded", ...(activityFullEmails ? null : { "hidden": "" }) },
        message.earlier.map(text => el("p", null, text)),
      ) : '',
    );
  }), earlier ? el("button", { "class": "btn btn-quiet", "type": "button", "data-activity-full": "", "aria-expanded": activityFullEmails },
    activityFullEmails ? 'Hide the full emails' : 'Show the full emails',
  ) : ''];
}
function mountActivityQuotes(pane, detail, emailId, thread) {
  activityQuotePane?.dispose();
  activityQuotePane = null;
  if (!pane || !Array.isArray(thread) || !thread.length) return;
  const subject = pane.querySelector('#activityPaneTitle')?.textContent?.trim() || null;
  activityQuotePane = mountActivityEmailQuote(pane, { dealId: detail.deal.id, emailId, subject, messages: thread });
}
async function loadActivityThread(detail) {
  const pane = $('panelBody').querySelector('.activity-pane');
  const id = pane?.querySelector('[data-activity-thread]')?.dataset.activityThread;
  const key = id && threadKey(detail, id);
  if (!key) return;
  if (activityThreads.has(key) && activityThreads.get(key) !== 'failed') {
    mountActivityQuotes(pane, detail, id, activityThreads.get(key));
    return;
  }
  activityThreads.set(key, null);
  const path = `/api/engine/deals/${encodeURIComponent(detail.deal.id)}/emails/${encodeURIComponent(id)}`;
  const thread = await readWithDeadline(async signal => {
    const response = await sessionFetch(path, { signal });
    if (!response.ok) throw Error('Email unavailable');
    return emailConversation(await response.json());
  }).catch(() => 'failed');
  activityThreads.set(key, thread);
  const activePane = $('panelBody').querySelector('.activity-pane');
  const slot = activePane?.querySelector(`[data-activity-thread="${CSS.escape(id)}"]`);
  if (slot && state.panelDetail?.deal.id === detail.deal.id) {
    slot.replaceChildren(fragment(activityThreadHtml(thread)));
    mountActivityQuotes(activePane, detail, id, thread);
  }
}
function disposeActivityPane() {
  activityAttributionPane?.dispose(); activityAttributionPane = null;
  activityQuotePane?.dispose(); activityQuotePane = null;
}
function mountActivityPane(detail) {
  mountDealSharedNote(detail);
  disposeActivityPane();
  const pane = $('panelBody').querySelector('.activity-pane');
  if (!pane || !isEngineDealDetail(detail)) return;
  if (pane.querySelector('[data-attribution-id]')) activityAttributionPane = mountActivityAttribution(pane, { engineSignIn: privateSession()?.engineSignIn, onDenied: refusePanelDetail });
  void loadActivityThread(detail);
}
function showActivityItem(key) {
  const current = $('panelBody').querySelector('[data-detail-read="activity"]');
  const detail = state.panelDetail;
  if (!current || !detail) return;
  const scroll = current.querySelector('.activity-list')?.scrollTop ?? 0;
  // A phone hides the filters while an item is open, so their slide is kept from the last time they showed.
  const chips = current.querySelector('.chip-bar');
  if (chips?.checkVisibility()) activityChipScroll = chips.scrollLeft;
  if (key !== activityOpen) activityFullEmails = false;
  activityOpen = key;
  disposeActivityPane();
  const template = document.createElement('div');
  template.replaceChildren(fragment(activityPanel(detail, dealToursFromEngine())));
  const fresh = template.firstElementChild;
  current.replaceWith(fresh);
  fresh.querySelector('.activity-list').scrollTop = scroll;
  showChosenFilter(fresh.querySelector('.chip-bar'));
  mountActivityPane(detail);
  const target = key ? $('activityPaneTitle')
    : fresh.querySelector(`[data-activity-open="${CSS.escape(current.querySelector('.activity-open[aria-current]')?.dataset.activityOpen ?? '')}"]`);
  target?.focus({ preventScroll: true });
  if (key) revealOpenedItem(target?.closest('.activity-pane'));
  else if (target) revealRow(target);
}
function showChosenFilter(chips) {
  if (!chips?.checkVisibility()) return;
  chips.scrollLeft = activityChipScroll;
  const chosen = chips.querySelector('.chip[aria-pressed="true"]')?.getBoundingClientRect();
  const { left, right } = chips.getBoundingClientRect();
  if (chosen && chosen.left < left) chips.scrollLeft -= left - chosen.left;
  else if (chosen && chosen.right > right) chips.scrollLeft += chosen.right - right;
}
// A phone's page scrolls under the pinned top bar and deal header, so an item it opens starts just below them.
function revealOpenedItem(pane) {
  if (!pane) return;
  const floor = pinnedFloor();
  const { top, bottom } = pane.getBoundingClientRect();
  if (top < floor || (bottom > innerHeight && top > floor + innerHeight / 2)) pageScroller().scrollTop += top - floor - 8;
}
// A computer's list scrolls in its frame under the month heading; a phone's page scrolls over the docked note box and menu.
function revealRow(row) {
  const list = row.closest('.activity-list');
  const box = row.getBoundingClientRect();
  if (['auto', 'scroll'].includes(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight) {
    const frame = list.getBoundingClientRect();
    const heading = row.closest('section')?.querySelector(':scope > h3')?.getBoundingClientRect().height ?? 0;
    list.scrollTop += clearance(box, frame.top + heading, frame.bottom);
    return;
  }
  const note = list.closest('.activity-side')?.querySelector('.activity-note');
  const docked = note?.checkVisibility() && getComputedStyle(note).position === 'fixed' ? note.getBoundingClientRect().top : innerHeight;
  pageScroller().scrollTop += clearance(box, pinnedFloor(), Math.min(docked, innerHeight - parseFloat(getComputedStyle(document.body).paddingBottom)));
}
function pinnedFloor() {
  return Math.max(0, ...[$('appTopbar'), $('recordPanel')?.querySelector(':scope > .workspace-header')]
    .filter(bar => bar && ['sticky', 'fixed'].includes(getComputedStyle(bar).position))
    .map(bar => bar.getBoundingClientRect().bottom));
}
// How far to scroll so a box clears both edges with a little room.
function clearance({ top, bottom }, floor, ceiling) {
  if (top < floor + 8) return top - floor - 8;
  if (bottom > ceiling - 8) return bottom - ceiling + 8;
  return 0;
}
function dealUpdateFormHtml(stepEditor, engine = false) {
  const stepFields = el("div", { "class": "deal-next-step-fields" },
    el("label", { "for": "dealUpdateStep" }, stepEditor ? 'Your next step' : 'Next step'),
    el("textarea", { "id": "dealUpdateStep", "name": "step", "maxlength": "10000", "autocomplete": "off" }),
    el("label", { "for": "dealUpdateDate" }, "Next date"),
    el("input", { "id": "dealUpdateDate", "name": "date", "type": "date", "min": businessDay() }),
    el("small", { "id": "detailUpdateDateHint", "hidden": "" }, "Current next date is overdue."),
  );
  const noteField = [el("label", { "for": "dealUpdate" }, stepEditor ? 'Note' : 'Update'), el("textarea", { "id": "dealUpdate", "name": "text", "rows": "2", "maxlength": "10000", ...(stepEditor ? null : { "required": "" }) })];
  return el("form", { "id": "detailUpdateForm", "class": "deal-update-form", "novalidate": "" },
    "\n    ",
    stepEditor ? [stepFields, engine ? [el("label", { "id": "dealStepRepeatLabel", "for": "dealStepRepeat" }, "Repeat"), el("select", { "id": "dealStepRepeat", "name": "cadence" }, repeatOptionNodes(document))] : '', el("details", { "id": "detailNoteEditor" }, el("summary", null, "Add a note"), noteField)] : [noteField, el("details", { "id": "detailNextStepEditor" }, el("summary", null, "Change next step"), stepFields)],
    "\n    ",
    el("button", { "class": "btn btn-primary", "type": "submit" }, stepEditor ? 'Save next step' : 'Add update'),
    el("button", { "class": "btn", "type": "button", "data-review-update-step": "", "hidden": "" }, "Review current next step"),
    el("button", { "class": "btn btn-quiet", "type": "button", "data-discard-update": "", "hidden": "" }, "Discard draft"),
    el("p", { "id": "detailUpdateStatus", "role": "status" }),
  );
}
function criticalDateFormHtml() {
  return el("div", { "popover": "", "id": "addDatePanel", "class": "date-panel", "role": "dialog", "aria-labelledby": "addDateTitle" },
    el("h3", { "id": "addDateTitle" }, "Add critical date"),
    el("form", { "id": "detailAddDateForm" },
      el("div", null,
        el("label", { "for": "criticalDateKind" }, "Kind"),
        el("select", { "id": "criticalDateKind", "name": "kind", "required": "" },
          el("option", { "value": "" }, "Choose a kind"),
          "\n        ",
          CRITICAL_DATE_OPTIONS.map(([kind, label]) => el("option", { "value": kind }, label)),
          "\n      ",
        ),
      ),
      el("label", null, "Date", el("input", { "name": "due_on", "type": "date", "required": "" })),
      el("label", null, "Where did this date come from?", el("input", { "name": "source", "maxlength": "1000", "required": "" })),
      el("label", null, "Note (optional)", el("input", { "name": "note", "maxlength": "1000" })),
      el("button", { "class": "btn", "type": "submit" }, "Save critical date"),
      el("p", { "role": "status" }),
    ),
  );
}

async function addCriticalDate(deal, form, values) {
  if (!state.panelDetail?.next_deal_saves) return;
  const dueOn = resolvedDealDate(form.elements.due_on);
  if (!dueOn) { form.elements.due_on.reportValidity(); return; }
  const source = String(values.get('source')).trim();
  const status = form.querySelector('[role="status"]');
  if (!source) {
    status.textContent = 'Enter where the date came from.';
    form.elements.source.focus();
    return;
  }
  const note = String(values.get('note')).trim();
  for (const control of form.elements) control.disabled = true;
  status.textContent = 'Saving…';
  try {
    const result = await runFollowUp(`add-critical-date:${deal}`, {
      verb: 'add-critical-date',
      args: { deal, kind: values.get('kind'), due_on: dueOn, source, note: note || undefined },
      summary: 'Add critical date',
    });
    if (result?.status !== 'ok') {
      status.textContent = result?.hint || result?.message || 'The date could not be confirmed.';
      return;
    }
    if (!form.isConnected) return;
    form.reset();
    setDealDate(form.elements.due_on, '');
    status.textContent = '';
    form.closest('[popover]').hidePopover();
    showToast('Critical date added');
  } finally {
    for (const control of form.elements) control.disabled = false;
  }
}

function restoreDetailFocus(root, focused) {
  if (!focused) return;
  if (root.contains(focused)) {
    focused.focus({ preventScroll: true });
    return;
  }
  const key = focused.dataset.detailFocus;
  const target = key
    ? root.querySelector(`[data-detail-focus="${CSS.escape(key)}"]`) ?? $('panelBody').querySelector('.deal-freshness [data-refresh-detail]')
    : (focused.id ? document.getElementById(focused.id) : null);
  target?.focus({ preventScroll: true });
}

function replaceActivityRead(current, fresh, focused) {
  const nextNote = fresh.querySelector('#activityNote:enabled');
  if (focused?.id !== 'activityNote' || !nextNote) {
    current.replaceWith(fresh);
    return fresh;
  }

  // Detaching the focused note would discard its native undo history.
  const form = focused.form;
  const nextForm = nextNote.form;
  for (const child of [...form.parentElement.children]) {
    if (child !== form) child.remove();
  }
  form.after(...[...nextForm.parentElement.children].filter(child => child !== nextForm));
  current.querySelector('.activity-pane')?.remove();
  const pane = fresh.querySelector('.activity-pane');
  if (pane) current.append(pane);
  current.toggleAttribute('data-open', fresh.hasAttribute('data-open'));
  return current;
}

function refreshPanel({ changed = false, fresh = false } = {}) {
  const id = state.panelDeal;
  if (!id) return Promise.resolve(false);
  if (!fresh && panelRead?.id === id && panelRead.sequence === panelReadSequence) {
    if (changed) panelRead.again = true;
    return panelRead.promise;
  }
  const reading = readPanel(id);
  const current = { id, sequence: panelReadSequence, again: false, promise: null };
  panelRead = current;
  current.promise = reading.then(applied => {
    if (panelRead === current) panelRead = null;
    if (current.again && state.panelDeal === id && current.sequence === panelReadSequence) return refreshPanel();
    return applied;
  });
  return current.promise;
}
async function readPanel(id) {
  const seq = ++panelReadSequence;
  try {
    const detail = await readDealDetail(state.client, id);
    if (state.panelDeal !== id || seq !== panelReadSequence) return false;
    // Let the opening snapshot paint while its queued refresh is pending.
    if (state.panelDetail && panelRead?.again) return false;
    const wasEngineDetail = isEngineDealDetail(state.panelDetail);
    const savesChanged = state.panelDetail?.next_deal_saves !== detail.next_deal_saves;
    state.panelDetail = detail;
    automaticPhase.detailReadApplied(id);
    const contextRead = pageDocContext?.begin('getDeal', [id]);
    pageDocContext?.finish(contextRead, detail);
    selectDocRecord('deal', id);
    updateDetailTimestamp();
    $('tab-client-portal').hidden = !isEngineDealDetail(detail);
    $('tab-plan').hidden = !detail.plan;
    foldEmptyTabs(detail);
    if (!$('panelBody').querySelector('.deal-opening-snapshot') || wasEngineDetail !== isEngineDealDetail(detail) || savesChanged) paintPanel(detail);
    else {
      if ($('detailUpdateForm')?.elements.cadence && updateDraft && !updateDraft.sending &&
        !updateDraft.text && !updateDraft.conflict && !updateStepChanged(updateDraft, resolvedDealDate($('detailUpdateForm').elements.date)) &&
        !pendingCommand(commandState, nextStepKey(id))) {
        const before = updateDraft.reviewed.currentStep;
        const after = partnerDealStep(detail, state.selfActor);
        if (before?.id !== after?.id || before?.change_id !== after?.change_id) discardUpdate(id);
      }
      if ($('detailOwner') && document.activeElement !== $('detailOwner')) $('detailOwner').value = detail.deal.owner || '';
      syncUpdateForm();
      $('detailReadStatus').textContent = '';
      $('panelTitle').textContent = dealTitle(detail.deal);
      renderWorkspaceFacts(detail);
      const template = document.createElement('div'); template.replaceChildren(fragment(workspaceHtml(detail)));
      for (let fresh of template.querySelectorAll('[data-detail-read]')) {
        const current = $('panelBody').querySelector(`[data-detail-read="${fresh.dataset.detailRead}"]`);
        if (!current) continue;
        if (fresh.dataset.detailRead === 'checklist') { checklistPanel?.update(detail); continue; }
        if (fresh.dataset.detailRead === 'suggested') { patchSuggestions(current, fresh); continue; }
        if (fresh.dataset.detailRead === 'invoice' && current.querySelector('#dealInstallment')) {
          const summary = current.querySelector('[data-invoice-summary]');
          const next = fresh.querySelector('[data-invoice-summary]');
          if (summary && next && !sameChildren(summary, next)) summary.replaceWith(next);
          if (next) continue;
        }
        if (fresh.dataset.detailRead === 'path' && current.querySelector('.deal-path-ask')) continue;
        if (['board-controls', 'add-critical-date'].includes(fresh.dataset.detailRead) && current.dataset.available === fresh.dataset.available) continue;
        if (fresh.dataset.detailRead === 'overview-note' && current.dataset.canNote === fresh.dataset.canNote) continue;
        if (fresh.dataset.detailRead === 'parking' && fresh.dataset.parked === 'false'
            && current.dataset.parked === 'false' && current.dataset.nextParking === fresh.dataset.nextParking
            && current.dataset.available === fresh.dataset.available) continue;
        if (!sameChildren(current, fresh)) {
          const expanded = new Set([...current.querySelectorAll('.deal-note details[open]')].map(n => n.closest('.deal-note').dataset.id));
          const focused = current.contains(document.activeElement) ? document.activeElement : null;
          const historyOpen = current.querySelector('.updates-history')?.open;
          const openDate = [...current.querySelectorAll('.date-panel')].find(n => n.matches(':popover-open'))?.id;
          const openMeetings = new Set([...current.querySelectorAll('details[data-meeting-id][open]')].map(n => n.dataset.meetingId));
          const dateAsks = [...current.querySelectorAll('[data-date-decision] .date-reason:not([hidden])')].map(n => [
            n.closest('form').dataset.dateDecision, n.querySelector('[type="submit"]').value, n.querySelector('input').value]);
          const oldScroll = current.scrollLeft;
          const pathScroll = current.querySelector('.deal-path')?.scrollLeft;
          const activityScroll = current.querySelector('.activity-list')?.scrollTop ?? null;
          const openTodos = new Set([...current.querySelectorAll('[data-todo] > details[open]')].map(n => n.parentElement.dataset.todo));
          if (fresh.dataset.detailRead === 'updates') disposeActivityAttribution();
          if (fresh.dataset.detailRead === 'activity') {
            disposeActivityPane();
            fresh = replaceActivityRead(current, fresh, focused);
          } else current.replaceWith(fresh);
          if (fresh.dataset.detailRead === 'client-website' && workspaceTab === 'client-portal') mountClientPortal();
          if (fresh.dataset.detailRead === 'add-critical-date') enhanceDealDate($('detailAddDateForm')?.elements.due_on, 'Date');
          if (fresh.dataset.detailRead === 'updates') mountPanelActivityAttribution();
          if (fresh.dataset.detailRead === 'activity') mountActivityPane(detail);
          fresh.scrollLeft = oldScroll;
          if (openDate) document.getElementById(openDate)?.showPopover();
          if (activityScroll !== null) {
            const list = fresh.querySelector('.activity-list');
            if (list) list.scrollTop = activityScroll;
          }
          fresh.querySelectorAll('[data-todo] > details').forEach(n => { n.open ||= openTodos.has(n.parentElement.dataset.todo); });
          const path = fresh.querySelector('.deal-path');
          if (path && pathScroll !== undefined) path.scrollLeft = pathScroll;
          if (historyOpen && fresh.querySelector('.updates-history')) fresh.querySelector('.updates-history').open = true;
          fresh.querySelectorAll('.deal-note').forEach(n => { if (expanded.has(n.dataset.id)) n.querySelector('details').open = true; });
          fresh.querySelectorAll('details[data-meeting-id]').forEach(n => { n.open = openMeetings.has(n.dataset.meetingId); });
          for (const [id, resolution, reason] of dateAsks) {
            const form = fresh.querySelector(`[data-date-decision="${CSS.escape(id)}"]`);
            if (!form?.querySelector(`[data-date-ask="${resolution}"]`)) continue;
            askDateReason(form, resolution);
            form.elements.reason.value = reason;
          }
          restoreDetailFocus(fresh, focused);
        }
      }
      mountDealSharedNote(detail);
      mountPanelClientCopy(detail);
      if ($(`tab-${workspaceTab}`).hidden) selectWorkspaceTab('overview');
      renderPlan(detail);
      void dealToursPanel?.refresh();
      void dealDocumentsPanel?.refresh();
      void dealCatchUpPanel?.refresh();
      void dealSkillsPanel?.refresh();
      if (workspaceTab === 'overview') {
        void heldInvoicePanel?.refresh();
        refreshDealInstallments();
      }
      readProposalAsks(detail);
      if ($('panelEvidenceSection')?.open) await refreshEvidence(detail, id, seq);
    }
    if (state.panelDeal !== id || seq !== panelReadSequence) return false;
    return true;
  } catch (error) {
    if (state.panelDeal !== id || seq !== panelReadSequence || refusePanelDetail(error)) return false;
    const message = 'Updates temporarily unavailable';
    const status = $('detailReadStatus');
    if (status) status.textContent = message;
    else $('panelBody').replaceChildren(fragment([el("p", { "role": "status" }, message), el("button", { "class": "btn", "type": "button", "data-refresh-detail": "" }, "Retry")]));
    return false;
  }
}
function updateDetailTimestamp() {
  const at = new Date().toISOString();
  $('recordPanel').dataset.updated = at;
  const time = $('detailUpdated');
  if (time) { time.dateTime = at; time.textContent = new Date(at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',hour12:true}); }
}
async function refreshEvidence(detail, id, seq) {
  const evidence = await loadEvidence(detail);
  if (state.panelDeal !== id || seq !== panelReadSequence) return;
  if (!$('panelEvidenceSection')?.open) return;
  const root = $('panelEvidence');
  const template = document.createElement('div'); template.replaceChildren(fragment(evidenceNodes(el, evidence)));
  if (sameChildren(root, template)) return;
  const expanded = new Set([...root.querySelectorAll('details[open]')].map(n => n.querySelector('summary')?.textContent));
  root.replaceChildren(...template.childNodes);
  root.querySelectorAll('details').forEach(n => { if (expanded.has(n.querySelector('summary')?.textContent)) n.open = true; });
}

let fieldHistoryUsersCache = null;
let fieldHistoryMarketsCache = null;

function clearFieldHistoryLabelCaches() {
  fieldHistoryUsersCache = null;
  fieldHistoryMarketsCache = null;
}

async function loadFieldHistoryLabels(detail) {
  const users = { joe: 'Joe', dell: 'Dell', ...(fieldHistoryUsersCache || {}) };
  const markets = { ...(fieldHistoryMarketsCache || {}) };
  for (const deal of state.deals.values()) {
    if (deal.market_id && deal.market) markets[deal.market_id] = deal.market;
  }
  if (detail.deal.market_id && detail.deal.market) {
    markets[detail.deal.market_id] = detail.deal.market;
  }
  const reads = [];
  if (!fieldHistoryUsersCache) {
    reads.push(
      sessionFetch('/api/engine/deals/step-owners')
        .then(res => (res.ok ? res.json() : null))
        .then(rows => {
          if (!Array.isArray(rows)) return;
          const next = {};
          for (const row of rows) {
            const label = typeof row?.label === 'string' && row.label ? row.label : actorName(row?.slug);
            if (typeof row?.owner_party_id === 'string' && label) next[row.owner_party_id] = label;
            if (typeof row?.slug === 'string' && label) next[row.slug] = label;
          }
          fieldHistoryUsersCache = next;
          Object.assign(users, next);
        })
        .catch(error => reportDealFailure('read field history authors', error)),
    );
  }
  if (!fieldHistoryMarketsCache) {
    reads.push(
      sessionFetch('/api/engine/markets')
        .then(res => (res.ok ? res.json() : null))
        .then(rows => {
          if (!Array.isArray(rows)) return;
          const next = {};
          for (const row of rows) {
            if (typeof row?.market_id === 'string' && typeof row?.name === 'string' && row.name) {
              next[row.market_id] = row.name;
            }
          }
          fieldHistoryMarketsCache = next;
          Object.assign(markets, next);
        })
        .catch(error => reportDealFailure('read field history markets', error)),
    );
  }
  if (reads.length) await Promise.all(reads);
  return { users, ...(Object.keys(markets).length ? { markets } : {}) };
}

function mountPanelClientCopy(detail) {
  const host = $('deal-client-copy');
  const canPrepare = detail.checklist?.workflow?.state === 'current';
  const snapshot = detail.client_copy?.latest_released?.snapshot_id;
  const latestReleased = typeof snapshot === 'string' ? snapshot : null;
  if (host && !host.firstElementChild && (canPrepare || latestReleased)) {
    mountClientCopy(host, { deal: detail.deal.id, canPrepare, latestReleased }, state.client);
  }
}

function paintPanel(detail) {
  dealPlan?.dispose(); dealPlan = null;
  $('panelTitle').textContent = dealTitle(detail.deal);
  renderWorkspaceFacts(detail);
  disposeOverviewPanels();
  dealDocumentsPanel?.dispose(); dealDocumentsPanel = null;
  dealToursPanel?.dispose();
  const engineMode = privateSession()?.engineSignIn;
  const toursParams = new URLSearchParams(location.search);
  const linkedProperty = toursParams.get('deal') === detail.deal.id ? toursParams.get('property') : null;
  const property = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(linkedProperty ?? '') ? linkedProperty : null;
  disposePanelCallReview();
  $('panelBody').replaceChildren(fragment(workspaceHtml(detail, engineMode)));
  const updateForm = $('detailUpdateForm');
  enhanceDealDate(updateForm?.elements.date, 'Next date', raw => {
    if (!updateDraft) return;
    updateDraft.date = raw;
    syncUpdateForm();
  });
  enhanceDealDate($('detailAddDateForm')?.elements.due_on, 'Date');
  mountPanelClientCopy(detail);
  mountChecklist(detail);
  const installment = $('dealInstallment');
  if (installment) {
    dealInstallmentPanel = mountDealInvoiceInstallments(installment, {
      client: state.client, deal: detail.deal.id, today: businessDay,
      canSave: detail.next_deal_saves && state.client.recordCommissionInstallment,
      onSaved: () => void refreshPanel({ fresh: true }),
    });
  }
  const heldInvoices = $('dealHeldInvoices');
  if (heldInvoices && state.client.getHeldInvoices) {
    const client = state.client;
    const { id } = detail.deal;
    heldInvoicePanel = mountHeldInvoices(heldInvoices, {
      read: signal => client.getHeldInvoices(id, signal),
      apply: (invoice, selection) => client.applyHeldInvoice(id, invoice, selection),
      dateWords: dateCaption,
      onApplied() {
        state.boardSync.requestRefresh('deal-update');
        if (state.panelDeal === id) void refreshPanel({ fresh: true });
      },
    });
  }
  const catchUp = $('dealCatchUp');
  const session = privateSession();
  if (catchUp && session) {
    const docRequest = async (path, init) => {
      const waitForBudget = init.method === 'POST';
      if (waitForBudget) await session.verify({ fresh: true, waitForBudget });
      init.signal?.throwIfAborted();
      const response = await session.fetch(path, init, { waitForBudget });
      await session.verify({ fresh: true, waitForBudget });
      return response;
    };
    dealCatchUpPanel = mountDealCatchUp(catchUp, detail.deal.id, docRequest);
    const skills = $('dealSkills');
    if (skills) dealSkillsPanel = mountDealSkills({
      overview: skills,
      website: [$('dealPortalWebsiteSkill'), property ? null : $('dealToursWebsiteSkill')].filter(Boolean),
    }, detail.deal.id, () => Boolean(state.panelDetail?.deal.client_portal_url), docRequest);
  }
  const sinceLastVisitHost = $('dealSinceLastVisit');
  if (sinceLastVisitHost && isEngineDealDetail(detail) && engineMode && session) {
    let retired = false, mounted, visible = !$('recordPanel').hidden && (pendingWorkspaceTab ?? workspaceTab) === 'overview';
    const highlightFields = fields => {
      const active = new Set(fields);
      for (const node of $('recordPanel')?.querySelectorAll('[data-slv-field]') ?? []) {
        node.toggleAttribute('data-since-last-visit-changed', active.has(node.dataset.slvField));
      }
    };
    dealSinceLastVisitPanel = {
      setVisible(next) { visible = next; mounted?.setVisible(next); },
      dispose() { retired = true; mounted?.dispose(); mounted = null; highlightFields([]); },
    };
    void import('./ui-since-last-visit.generated.js').then(({ mountSinceLastVisit }) => {
      if (retired || session.revoked) return;
      mounted = mountSinceLastVisit(sinceLastVisitHost, {
        recordKind: 'deal',
        recordId: detail.deal.id,
        mode: 'overview',
        visible,
        request: sessionFetch,
        onHighlightFields: highlightFields,
      });
    }).catch(error => {
      if (!retired && !session.revoked) reportDealFailure('open visit history', error);
    });
  }
  const fieldHistoryDetails = $('dealFieldHistoryDetails');
  const fieldHistoryHost = $('dealFieldHistory');
  if (fieldHistoryDetails && fieldHistoryHost && isEngineDealDetail(detail) && detail.next_deal_saves) {
    let retired = false, loading = false, mounted;
    const openHistory = async () => {
      if (retired || loading || mounted || !fieldHistoryDetails.open) return;
      loading = true;
      try {
        const [{ mountDealFieldHistory }, labels] = await Promise.all([
          import('./ui-deal-field-history.generated.js'),
          loadFieldHistoryLabels(detail),
        ]);
        if (retired || !fieldHistoryDetails.open) return;
        mounted = mountDealFieldHistory(fieldHistoryHost, {
          dealId: detail.deal.id,
          fetchImpl: sessionFetch,
          labels,
          onMutated() {
            state.boardSync.requestRefresh('deal-update');
            if (state.panelDeal === detail.deal.id) void refreshPanel({ changed: true });
          },
        });
      } catch {
        if (!retired) fieldHistoryHost.textContent = 'Field history unavailable.';
      } finally { loading = false; }
    };
    fieldHistoryDetails.addEventListener('toggle', () => { if (fieldHistoryDetails.open) void openHistory(); });
    dealFieldHistoryPanel = {
      dispose() { retired = true; mounted?.dispose(); mounted = null; },
    };
  }
  loadSuggestionEmails(detail);
  readProposalAsks(detail);
  mountActivityPane(detail);
  const focusedTodo = $('panelBody').querySelector('.deal-path [data-focused] > summary');
  focusedTodo?.focus({ preventScroll: true });
  focusedTodo?.scrollIntoView({ block: 'center', inline: 'center' });
  if (!focusedTodo) revealCurrentPhase();
  disposeActivityAttribution();
  disposePanelEmailFollowups();
  syncUpdateForm();
  if ($('detailNoteEditor') && updateDraft) {
    $('detailNoteEditor').open = Boolean(updateDraft.text);
    $('detailNextStepEditor').open = !$('detailUpdateForm').querySelector('[data-discard-update]').hidden;
  }
  updateDetailTimestamp();
  const planTours = dealToursFromEngine();
  const propertyRead = new AbortController();
  let toursDisposed = false, toursLoading = false, toursMounted;
  dealToursPanel = engineMode && !planTours && !property ? null : {
    async load() {
      if (toursDisposed || toursLoading || toursMounted) return;
      toursLoading = true;
      const root = $('dealToursContent');
      root.textContent = 'Loading tours…';
      const toursUrl = `/deals?deal=${encodeURIComponent(detail.deal.id)}&tab=tours`;
      if (engineMode && property) {
        const engineProperty = detail.properties?.find(({ id }) => id === property.toLowerCase());
        if (!engineProperty) {
          root.replaceChildren(fragment(el("p", null, "This property is no longer on this deal.")));
          return;
        }
        const { name, address } = engineProperty;
        root.replaceChildren(fragment(el("section", { "aria-label": "Property from tour feedback" },
          el("h2", { "tabindex": "-1" }, name || address),
          "\n          ",
          name ? el("p", null, address) : '',
          "\n          ",
          planTours ? el("a", { "href": toursUrl }, "See deal tours") : '',
          "\n        ",
        )));
        root.querySelector('h2').focus();
        return;
      }
      if (property) {
        root.replaceChildren(fragment(el("section", { "aria-label": "Property from tour feedback" },
          el("h2", { "tabindex": "-1" }, "Property from tour feedback"),
          el("p", { "role": "status" }, "Loading property…"),
          el("a", { "href": toursUrl }, "See deal tours"),
        )));
        const section = root.firstElementChild;
        section.querySelector('h2').focus();
        const params = new URLSearchParams({ property_id: property, as_of: new Date().toISOString() });
        try {
          const [{ propertyPanelView }, { data }] = await Promise.all([
            import('../tours/property-panel.js'),
            readWithDeadline(async signal => {
              const response = await sessionFetch(`/api/tours/property-evidence/v1?${params}`, { signal });
              if (!response.ok) throw Error('Property unavailable');
              return response.json();
            }, { signal: propertyRead.signal }),
          ]);
          if (toursDisposed) return;
          if (data?.schema !== 'tour-property-evidence.v1' || data.property_id !== property) throw Error('Property unavailable');
          const facts = propertyPanelView(data).filter(fact => fact.status === 'reviewed');
          section.querySelector('[role="status"]').remove();
          section.append(fragment(facts.length ? el("dl", null, facts.map(fact => [el("dt", null, fact.label), el("dd", null, fact.value)])) : el("p", null, "No reviewed property details are recorded.")));
        } catch {
          if (!toursDisposed) section.querySelector('[role="status"]').textContent = 'Property details are unavailable.';
        }
        return;
      }
      try {
        if (planTours) {
          const { mountDealTourPlans } = await import('./ui-deal-tour-plans.generated.js');
          if (!toursDisposed) toursMounted = mountDealTourPlans(root, {
            dealId: detail.deal.id, properties: state.panelDetail?.properties, request: sessionFetch,
            initialTourId: new URLSearchParams(location.search).get('tour'),
            tourSaved: () => void refreshPanel({ changed: true }),
            counted: (count) => { toursEmpty = count === 0; foldEmptyTabs(); },
          });
          return;
        }
        const [{ mountDealTours }, { createPlannerClient }] = await Promise.all([
          import('./ui-deal-tours.generated.js'), import('../tours/planner-client.js'),
        ]);
        if (toursDisposed) return;
        root.replaceChildren();
        toursMounted = mountDealTours(root, { dealId: detail.deal.id, client: createPlannerClient(), readOnly: detail.next_deal_saves === true || dealsSaveToEngine(), initialTourId: new URLSearchParams(location.search).get('tour'), navigate: (url, push) => writeWorkspaceHistory({...history.state, ...(push ? {doctorcreTourWorkspace:detail.deal.id} : {})}, url, push) });
      } catch {
        if (!toursDisposed) {
          root.textContent = 'Tours unavailable. ';
          const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn'; retry.textContent = 'Retry tours';
          retry.addEventListener('click', () => void dealToursPanel?.load()); root.append(retry);
        }
      } finally { toursLoading = false; }
    },
    refresh() { return toursMounted?.refresh?.(); },
    hasUnsavedChanges() { return toursMounted?.hasUnsavedChanges() || false; },
    confirmLeave() { return toursMounted?.confirmLeave() ?? Promise.resolve(true); },
    dispose() { toursDisposed = true; propertyRead.abort(); toursMounted?.dispose(); },
  };
  let documentsDisposed = false, documentsLoading = false, documentsMounted, offerRoundsMounted, documentsModule = null;
  const fromEngine = isEngineDealDetail(detail);
  const currentOffersMeta = () => ({
    propertyLabels: new Map((state.panelDetail?.properties || []).map(prop => [prop.id, prop.name || prop.address || ''])),
    documentNames: new Map((state.panelDetail?.documents || []).map(doc => [doc.id, doc.name])),
  });
  const saveCounterofferNote = async payload => {
    const result = await runFollowUp(`offer-note:${detail.deal.id}`, {
      verb: 'add-deal-note',
      args: { deal: detail.deal.id, text: payload.text },
      summary: 'Counteroffer note',
    });
    if (result?.status !== 'ok') throw Error(result?.message || 'Note not confirmed');
    state.boardSync.requestRefresh('deal-update');
    if (state.panelDeal === detail.deal.id) await refreshPanel({ changed: true });
  };
  const syncOfferRounds = () => {
    if (!fromEngine || documentsDisposed || !documentsModule) return;
    const offersRoot = $('dealOfferRounds');
    const offers = Array.isArray(state.panelDetail?.offers) ? state.panelDetail.offers : [];
    const meta = currentOffersMeta();
    if (offerRoundsMounted) {
      offerRoundsMounted.update(offers, meta);
      return;
    }
    if (!offersRoot || !offers.length) return;
    offersRoot.replaceChildren();
    offerRoundsMounted = documentsModule.mountDealOfferRounds(offersRoot, {
      dealId: detail.deal.id,
      dealName: dealTitle(detail.deal),
      offers,
      propertyLabels: meta.propertyLabels,
      documentNames: meta.documentNames,
      onSaveDealNote: saveCounterofferNote,
      onOpenDocument: documentId => openFiledDocumentText(documentId),
    });
  };
  dealDocumentsPanel = {
    async load() {
      const needsUpload = !fromEngine || Boolean(detail.next_deal_saves);
      const hasOffersNow = fromEngine && Array.isArray(state.panelDetail?.offers) && state.panelDetail.offers.length > 0;
      if (documentsDisposed || documentsLoading) return;
      if ((!needsUpload || documentsMounted) && (!hasOffersNow || offerRoundsMounted)) return;
      documentsLoading = true;
      const root = fromEngine ? $('deal-document-upload') : $('workspace-documents');
      const offersRoot = fromEngine ? $('dealOfferRounds') : null;
      if (root && !documentsMounted) root.textContent = fromEngine ? 'Loading upload form…' : 'Loading documents…';
      try {
        documentsModule ??= await import('./ui-deal-documents.generated.js');
        if (documentsDisposed) return;
        if (root && !documentsMounted) {
          root.replaceChildren();
          documentsMounted = fromEngine ? documentsModule.mountDealDocumentUpload(root, {
            dealId: detail.deal.id,
            documents: state.panelDetail.documents,
            request: sessionFetch,
            async refreshDocuments() {
              await refreshPanel({ changed: true });
              return documentsDisposed ? [] : state.panelDetail.documents;
            },
          }) : documentsModule.mountDealDocuments(root, { dealId: detail.deal.id, client: state.client });
        }
        syncOfferRounds();
      } catch {
        const errorHost = root && !documentsMounted ? root : offersRoot && !offerRoundsMounted ? offersRoot : null;
        if (!documentsDisposed && errorHost) {
          const uploadError = fromEngine && errorHost === root;
          errorHost.textContent = uploadError ? 'Upload form unavailable. ' : fromEngine ? 'Offer rounds unavailable. ' : 'Documents unavailable. ';
          const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn';
          retry.textContent = uploadError ? 'Retry upload form' : fromEngine ? 'Retry offer rounds' : 'Retry documents';
          retry.addEventListener('click', () => void dealDocumentsPanel?.load()); errorHost.append(retry);
        }
      } finally { documentsLoading = false; }
    },
    refresh() {
      if (fromEngine) {
        documentsMounted?.update(state.panelDetail.documents);
        if (offerRoundsMounted || documentsModule) syncOfferRounds();
        else if (workspaceTab === 'documents' && Array.isArray(state.panelDetail?.offers) && state.panelDetail.offers.length > 0) {
          void dealDocumentsPanel?.load();
        }
      }
      else return documentsMounted?.refresh();
    },
    hasUnsavedChanges() { return documentsMounted?.hasUnsavedChanges?.() || false; },
    confirmLeave() { return documentsMounted?.confirmLeave?.() ?? true; },
    dispose() { documentsDisposed = true; documentsMounted?.dispose(); offerRoundsMounted?.dispose(); },
  };
  selectWorkspaceTab(pendingWorkspaceTab ?? workspaceTab);
  // Focus the deep-linked activity pane on first paint so a racing board refresh cannot delay it.
  if (pendingActivityFocus) {
    pendingActivityFocus = false;
    if (activityOpen) $('activityPaneTitle')?.focus();
  }
  mountPanelActivityAttribution();
  void mountPanelEmailFollowups(detail.deal.id);
}
async function openWorkspace(dealId, trigger, { fromHistory = false } = {}) {
  closeWorkflowTodo?.(); closeWorkflowTodo = null;
  if (!fromHistory && dealDocumentsPanel && !dealDocumentsPanel.confirmLeave()) return;
  if (!fromHistory && dealToursPanel && !await dealToursPanel.confirmLeave()) return;
  dealPlan?.dispose(); dealPlan = null;
  disposeOverviewPanels();
  dealDocumentsPanel?.dispose(); dealDocumentsPanel = null;
  dealToursPanel?.dispose(); dealToursPanel = null;
  closeFiledDocumentText();
  selectDocRecord('deal', dealId);
  const panel = $('recordPanel');
  disposeActivityAttribution();
  disposePanelCallReview();
  disposePanelEmailFollowups();
  if (!state.panelDeal) boardScroll = history.state?.boardScroll ?? pageScroller().scrollTop;
  const scope = new URLSearchParams(location.search);
  const focusStep = scope.get('deal') === dealId && scope.get('focus') === 'next-step';
  state.panelStepId = focusStep ? scope.get('step') : null;
  const matchesDeal = scope.get('deal') === dealId;
  const activity = matchesDeal ? scope.get('activity') : null;
  const linkedNote = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(activity ?? '') ? activity : null;
  const linkedTab = linkedNote ? 'activity' : matchesDeal ? requestedDealTab(scope) : 'overview';
  const linkedEmail = matchesDeal && linkedTab === 'activity' ? scope.get('email') : null;
  const linkedDocument = matchesDeal ? scope.get('document') : null;
  const linkedExtraction = matchesDeal ? scope.get('extraction') : null;
  const linkedPageRaw = matchesDeal ? Number(scope.get('page')) : NaN;
  const linkedPage = Number.isInteger(linkedPageRaw) && linkedPageRaw >= 1 ? linkedPageRaw : undefined;
  timelineType = '';
  closeActivityFind?.();
  activityFilter = 'all';
  dealSharedNotes.get(state.panelDeal)?.unmount();
  activityOpen = linkedNote ? `notes:${linkedNote}` : linkedEmail ? `emails:${linkedEmail}` : null;
  activityFullEmails = false;
  activityChipScroll = 0;
  ++panelReadSequence;
  automaticPhase.setOpenDeal(dealId);
  state.panelDeal = dealId; state.panelDetail = null; updateDraft = null;
  const url = new URL(location.href);
  if (!fromHistory && url.searchParams.get('deal') !== dealId) {
    for (const key of [...url.searchParams.keys()]) {
      if (!['owner', 'view', 'mode'].includes(key)) url.searchParams.delete(key);
    }
    url.searchParams.set('deal',dealId);
    writeWorkspaceHistory({...history.state, boardScroll:pageScroller().scrollTop}, location.href);
    writeWorkspaceHistory({doctorcreDealWorkspace:true},url,true);
  }
  state.panelReturnTo = trigger?.closest('.kanban-card')?.dataset.id || dealId;
  $('panelTitle').textContent = state.deals.get(dealId)?.name || 'Deal';
  document.title = 'Deal · DoctorCRE';
  $('panelBody').replaceChildren(dealPlaceholder(document));
  $('workspaceFacts').replaceChildren();
  $('workspacePhaseMove').replaceChildren();
  phaseReceiptSnapshot.delete($('workspacePhaseMove'));
  $('workspaceSigning').replaceChildren();
  $('workspaceTabs').replaceChildren(...dealTabs(document, linkedTab));
  emptyDealTabs.clear();
  if (linkedTab !== 'documents') $('tab-documents').hidden = true;
  toursEmpty = dealToursFromEngine() ? null : false;
  if (toursEmpty === null) {
    if (linkedTab !== 'tours') $('tab-tours').hidden = true;
    void import('./ui-deal-tour-plans.generated.js')
      .then(({ dealTourCount }) => dealTourCount(dealId, sessionFetch))
      .then(count => count === 0, () => false)
      .then(empty => { if (state.panelDeal === dealId) { toursEmpty = empty; foldEmptyTabs(); } });
  }
  workspaceTab = $('workspaceTabs').querySelector('[aria-selected="true"]').dataset.workspaceTab;
  pendingWorkspaceTab = linkedTab;
  pendingActivityFocus = Boolean(activityOpen);
  dealPlan?.dispose(); dealPlan = null;
  $('main').hidden = true; panel.hidden = false;
  document.body.classList.add('workspace-open');
  pageScroller().scrollTo({ top: 0, behavior: 'instant' });
  $('panelTitle').focus({preventScroll:true});
  await refreshPanel();
  const proposal = matchesDeal && scope.get('proposal');
  if (proposal && state.panelDeal === dealId) {
    const selected = document.getElementById(`suggestion-${proposal}`);
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'center' });
  }
  if (state.panelDeal === dealId && history.state?.doctorcreDocumentText) {
    openFiledDocumentText(history.state.doctorcreDocumentText, { fromHistory: true });
  } else if (state.panelDeal === dealId && linkedDocument) {
    openFiledDocumentText(linkedDocument, {
      fromUrl: true,
      initialExtractionId: linkedExtraction,
      initialPage: linkedPage,
    });
  }
  if (focusStep && state.panelDeal === dealId) {
    if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
    await document.fonts.ready;
    if (state.panelDeal !== dealId) return;
    const current = new URL(location.href);
    const step = state.panelStepId;
    const selector = step === null ? '' : CSS.escape(step);
    const target = step === null
      ? $('dealUpdateStep')
      : $('panelBody').querySelector(`[data-detail-focus="next-step-${selector}"], [data-deal-item="${selector}"]`);
    if (target) {
      if (step === null) $('detailNextStepEditor').open = true;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      const observer = new ResizeObserver(() => {
        if (document.activeElement !== target) return observer.disconnect();
        const rect = target.getBoundingClientRect();
        if (rect.bottom > innerHeight || rect.top < 0) target.scrollIntoView({ block: 'center', behavior: 'instant' });
      });
      observer.observe($('recordPanel'));
      target.addEventListener('blur', () => observer.disconnect(), { once: true });
    }
    current.searchParams.delete('focus');
    current.searchParams.delete('step');
    writeWorkspaceHistory(history.state, current);
  }
}
async function closeWorkspace({ fromHistory = false } = {}) {
  if (!fromHistory && dealDocumentsPanel && !dealDocumentsPanel.confirmLeave()) return;
  if (!fromHistory && dealToursPanel && !await dealToursPanel.confirmLeave()) return;
  dealPlan?.dispose(); dealPlan = null;
  disposeOverviewPanels();
  dealDocumentsPanel?.dispose(); dealDocumentsPanel = null;
  dealToursPanel?.dispose(); dealToursPanel = null;
  if (!fromHistory && history.state?.doctorcreDealWorkspace) { history.back(); return; }
  if (!fromHistory && incomingScope.has('deal')) {
    const origin = dealsPageOrigin('review') || dealsPageOrigin('national');
    if (origin) { returnToDealsPage(origin); return; }
  }
  closeActivityFind?.();
  selectDocRecord('deal', null);
  pageDocContext?.release('getDeal');
  ++panelReadSequence;
  const id = state.panelReturnTo;
  disposeActivityAttribution();
  disposePanelCallReview();
  disposePanelEmailFollowups();
  if (!fromHistory) {
    const url = new URL(location.href);
    for (const key of ['deal', 'checklist', 'property', 'tab', 'tour', 'focus', 'step', 'item', 'email', 'document', 'extraction', 'page']) url.searchParams.delete(key);
    writeWorkspaceHistory({},url,true);
  }
  closeFiledDocumentText();
  $('recordPanel').hidden = true; $('main').hidden = false;
  document.body.classList.remove('workspace-open');
  document.title = 'Deals · DoctorCRE';
  automaticPhase.setOpenDeal(null);
  dealSharedNotes.get(state.panelDeal)?.unmount();
  pendingWorkspaceTab = null;
  pendingActivityFocus = false;
  state.panelDeal = null; state.panelStepId = null; state.panelDetail = null;
  pageScroller().scrollTo(0, history.state?.boardScroll ?? boardScroll);
  state.panelReturnTo = null;
  if (id) document.querySelector(`.kanban-card[data-id="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
}
function fieldPatch(field, value) {
  if (field !== 'operating_state') return {[field]:value};
  return {
    operating_state: value.state,
    parking_note: value.note || null,
    parking_reason: value.reason || null,
  };
}

async function setOperatingState(id, value) {
  const result = await sendFieldWrite(id, 'operating_state', value);
  if (result.status === 'ok' && !result.superseded) {
    const accepted = result.request.value;
    confirmLocalWrite(id, fieldPatch('operating_state', accepted));
    showToast(accepted.state === 'active' ? 'Deal revived' : 'Deal parked');
    if (state.panelDeal === id) closeWorkspace();
  } else if (result.conflict) showConflict(result.conflict);
  else if (result.code === 'version_conflict' && Number.isSafeInteger(result.request?.seen_change_id)) {
    recordFieldReceipt(cellKey(id, 'operating_state'), 'Park or revive deal', 'Operating state', result);
  } else { showToast(fieldWriteMessage(result,'Operating state') || 'Change not confirmed', {error:true}); state.boardSync.requestRefresh('operating-state'); }
  renderPendingWrites();
}

async function markProspectInactive(form,id,reason) {
  const prospect = state.deals.get(id);
  if (!prospect || !reason) return;
  const engagement = engagementWriterFor(state.client);
  if (engagement.get(prospect.client_id, state.selfActor)?.sending) return;
  const status = engagement.get(prospect.client_id, state.selfActor)?.request.status || 'inactive';
  form.querySelector('button').disabled = true;
  try {
    await engagement({ client_id: prospect.client_id, base_version: prospect.client_version,
      status: 'inactive', reason, human_quote: reason, expected_actor: state.selfActor }, {
      readBack: async () => {
        const { deal } = await state.client.getDeal(id);
        return { client_id: deal.client_id, status: deal.prospect_engagement_status, version: deal.client_version };
      },
    });
    await state.boardSync.refreshBoard({reason:'prospect-inactive'});
    if (state.panelDeal === id) closeWorkspace();
    showToast(status === 'inactive' ? 'Prospect returned to Leads' : 'Prospect returned to the deal board');
  } catch (error) {
    await state.boardSync.refreshBoard({reason:'prospect-check'});
    if (state.panelDeal === id) await refreshPanel();
    if (error.code !== 'unknown_outcome') showToast('Change unavailable. Refresh and try again.',{error:true});
  } finally {
    const pending = engagement.get(prospect.client_id, state.selfActor);
    const current = $('detailInactiveForm');
    if (current && state.panelDeal === id) {
      current.querySelector('button').disabled = false;
      current.querySelector('button').textContent = pending ? 'Check outcome' : 'Mark inactive';
      current.elements.reason.readOnly = Boolean(pending);
      if (pending) current.elements.reason.value = pending.request.reason;
      current.querySelector('[data-prospect-status]').textContent = pending ? 'Confirmation pending for this prospect. Check outcome to retry the same request.' : '';
    }
  }
}

function beginMove(dealId, toSlug, deal = state.deals.get(dealId), { wonOrLost = false } = {}) {
  const intent = moveIntent(deal, toSlug);
  state.lifted = null;
  state.target = null;
  if (!intent) { renderBoard(); return; }
  announce(`Reviewing ${intent.name} for ${intent.to_label}. Nothing has been saved yet.`);
  openCompletion({ ...intent, wonOrLost });
}


function wireBoard() {
  const board = $('kanban');
  if (!board) return;
  showScrollThumbs(board, '.kanban, .kanban-column');

  const openAttention = () => board.querySelector('.deal-board-attention[aria-expanded="true"]');
  const setAttention = (button, expanded) => {
    delete button.dataset.pinned;
    button.setAttribute('aria-expanded', String(expanded));
    $(button.getAttribute('aria-controls')).hidden = !expanded;
  };
  const showAttention = button => {
    const current = openAttention();
    if (current && current !== button) setAttention(current, false);
    setAttention(button, true);
  };
  board.addEventListener('focusin', event => {
    if (event.target.matches('.deal-board-attention:focus-visible')) showAttention(event.target);
  });
  // A mouse shows the reason while it rests on the badge; a click or tap keeps it open.
  const hovered = event => event.pointerType === 'mouse' && event.target.closest('.deal-board-attention');
  board.addEventListener('pointerover', event => { const button = hovered(event); if (button) showAttention(button); });
  board.addEventListener('pointerout', event => {
    const button = hovered(event);
    if (button && !button.contains(event.relatedTarget) && !button.dataset.pinned && button !== document.activeElement) setAttention(button, false);
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('.deal-board-attention');
    const current = openAttention();
    if (current && current !== button && !event.target.closest('.deal-board-reason')) setAttention(current, false);
    if (button?.dataset.pinned) setAttention(button, false);
    else if (button) { showAttention(button); button.dataset.pinned = 'true'; }
  });

  board.addEventListener('click', (event) => {
    if (event.target.closest('[data-toggle-empty-stages]')) { state.showEmptyStages = !state.showEmptyStages; renderBoard(); return; }
    const add = event.target.closest('[data-add-to]');
    if (add) { openAddDeal(null, null, add.dataset.addTo); return; }
    const toggle = event.target.closest('[data-collapse-stage]');
    if (!toggle) return;
    const slug = toggle.dataset.collapseStage;
    if (slug === 'parked') { toggleParked(); return; }
    if (slug === 'closed') {
      state.closedOpen = !state.closedOpen;
      if (state.view === 'board') toggleClosedColumn(toggle);
      else renderBoard({ revealFocusedStage: true });
      return;
    }
    const list = state.view === 'list';
    const folds = list ? state.list.folds : state.boardFolds;
    const folded = !folds.has(slug);
    if (folded) folds.add(slug);
    else folds.delete(slug);
    if (list) saveDealListPreferences();
    else if (state.selfActor) {
      try {
        const key = boardFoldKey(state.selfActor, slug);
        if (folded) localStorage.setItem(key, 'true');
        else localStorage.removeItem(key);
      } catch (error) {
        reportDealStorageFailure('save board layout', error);
      }
    }
    renderBoard({ revealFocusedStage: true });
  });

  board.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.kanban-card')) board.dataset.pressed = 'true';
  });
  const release = () => {
    if (board.dataset.pressed !== 'true') return;
    delete board.dataset.pressed;
    // eslint-disable-next-line no-restricted-syntax -- 1 deferred board paint after pointer release, only when paintDeferred is set; 0 HTTP reads.
    if (state.paintDeferred) setTimeout(renderBoard);
  };
  addEventListener('pointerup', release, true);
  addEventListener('pointercancel', release, true);

  // Right-click or long-press on a card offers that card's own controls.
  const quickControls = [
    ['Open', '.card-open'], ['Revive', '[data-revive]'], ['Undo', '[data-undo-phase]'], ['Client website', '[data-open-client-website]'],
  ];
  bindCardQuickMenu(board, {
    card: '.kanban-card',
    name: card => card.querySelector('.card-open')?.textContent?.trim() || '',
    actions: card => (card.classList.contains('deal-row') ? quickControls : quickControls.slice(0, 1))
      .map(([label, selector]) => [label, card.querySelector(selector)])
      .filter(([, control]) => control && control.getAttribute('aria-disabled') !== 'true')
      .map(([label, control]) => ({ label, control })),
  });
  board.addEventListener('quickmenuclose', () => {
    // eslint-disable-next-line no-restricted-syntax -- 1 deferred board paint after the quick menu closes, only when paintDeferred is set; 0 HTTP reads.
    if (state.paintDeferred) setTimeout(renderBoard);
  });

  // Columns end after their cards, so the board's empty space below a column still drops into that column.
  const dragColumn = ({ target, clientX }) => {
    if (!(target instanceof Element)) return null;
    if (target !== board) return target.closest('.kanban-column[data-column]');
    return [...board.querySelectorAll(':scope > .kanban-column[data-column]')]
      .find(column => { const box = column.getBoundingClientRect(); return clientX >= box.left && clientX <= box.right; }) ?? null;
  };
  const markDropColumn = (active) => {
    for (const column of board.querySelectorAll('.kanban-column[data-drop]')) {
      if (column !== active) column.removeAttribute('data-drop');
    }
    if (active) active.dataset.drop = 'true';
  };
  board.addEventListener('dragstart', (event) => {
    const card = event.target instanceof Element ? event.target.closest('.kanban-card') : null;
    if (!card) return;
    card.dataset.dragging = 'true';
    event.dataTransfer.setData('text/plain', card.dataset.id);
    event.dataTransfer.effectAllowed = 'move';
  });
  board.addEventListener('dragend', () => {
    board.querySelectorAll('[data-dragging="true"]').forEach((card) => card.removeAttribute('data-dragging'));
    markDropColumn(null);
    state.target = null;
    renderBoard();
  });
  board.addEventListener('dragenter', (event) => {
    const column = dragColumn(event);
    if (!column) return;
    event.preventDefault();
    markDropColumn(column);
  });
  board.addEventListener('dragover', (event) => {
    const column = dragColumn(event);
    if (!column) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    markDropColumn(column);
  });
  board.addEventListener('dragleave', (event) => {
    const column = dragColumn(event);
    if (!column || (event.relatedTarget instanceof Node && column.contains(event.relatedTarget))) return;
    column.removeAttribute('data-drop');
  });
  board.addEventListener('drop', (event) => {
    const column = dragColumn(event);
    if (!column) return;
    event.preventDefault();
    markDropColumn(null);
    beginMove(event.dataTransfer.getData('text/plain'), column.dataset.column);
  });

  board.addEventListener('keydown', (event) => {
    const current = openAttention();
    if (event.key === 'Escape' && current) {
      event.preventDefault();
      setAttention(current, false);
      return;
    }
    const card = event.target.closest('.kanban-card');
    if (!card) return;
    // A lifted card keeps focus, even from its own controls: j/k would leave the lift and its target column behind.
    if ((event.key === 'j' || event.key === 'k') && state.lifted && state.lifted === card.dataset.id) { event.preventDefault(); return; }
    if (event.target.closest('button,input,select,a,summary,.deal-vendors')) return;
    if (!card.draggable) { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openWorkspace(card.dataset.id, card); } return; }
    const id = card.dataset.id;
    const deal = state.deals.get(id);
    if (!deal) return;
    const here = columnByValue(deal.phase);

    if ((event.key === 'Enter' || event.key === ' ') && state.lifted !== id) {
      event.preventDefault();
      state.lifted = id;
      state.target = here ? here.slug : COLUMNS[0].slug;
      announce(`${dealTitle(deal)} lifted from ${columnLabel(deal.phase)}. Use the arrow keys to choose a column, Enter to drop, Escape to cancel.`);
      renderBoard();
      document.querySelector(`.kanban-card[data-id="${CSS.escape(id)}"]`)?.focus();
      return;
    }
    if (state.lifted !== id) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      state.lifted = null;
      state.target = null;
      announce(`Move cancelled. ${dealTitle(deal)} stays in ${columnLabel(deal.phase)}.`);
      renderBoard();
      document.querySelector(`.kanban-card[data-id="${CSS.escape(id)}"]`)?.focus();
      return;
    }
    const next = keyboardTarget(state.target, event.key, OPEN_COLUMNS);
    if (next) {
      event.preventDefault();
      state.target = next;
      announce(`${columnBySlug(next).label} selected. Enter drops ${dealTitle(deal)} here.`);
      renderBoard();
      document.querySelector(`.kanban-card[data-id="${CSS.escape(id)}"]`)?.focus();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      beginMove(id, state.target);
    }
  });
}


function positionPathList(more) {
  const panel = more.querySelector('.deal-path-list-panel');
  const tile = more.closest('.deal-path-tile').getBoundingClientRect();
  const width = Math.min(innerWidth, Math.max(tile.width, 220));
  Object.assign(panel.style, { top: `${tile.bottom}px`, left: `${Math.max(0, Math.min(tile.left, innerWidth - width))}px`, width: `${width}px`, maxHeight: `${Math.max(0, innerHeight - tile.bottom)}px` });
}

const openDealsDefinitionPath = '/api/engine/ontology/definitions/open_deals';

function restoreOpenDealsDefinitionFocus(opener) {
  const openerAvailable = opener.isConnected && !opener.matches(':disabled') &&
    opener.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const heading = $('recordPanel').hidden ? $('pageTitle') : $('panelTitle');
  (openerAvailable ? opener : heading).focus({preventScroll:true});
}

function wireOpenDealsDefinition() {
  const dialog = $('openDealsDefinition');
  const open = $('openDealsDefinitionOpen');
  const close = $('openDealsDefinitionClose');
  const text = $('openDealsDefinitionText');
  const local = $('openDealsDefinitionLocal');
  const approval = $('openDealsDefinitionApproval');
  const retry = $('openDealsDefinitionRetry');
  const read = createCurrentRead({ timeoutMs: 10000 });

  function load() {
    text.textContent = 'Loading the Open deals definition…';
    local.hidden = approval.hidden = retry.hidden = true;
    void read.run(async ({ signal }) => {
      const response = await sessionFetch(openDealsDefinitionPath, { signal });
      if (response.status === 204) return null;
      if (!response.ok) throw new Error('Definition unavailable');
      const result = await response.json();
      if (result === null) return null;
      const { key, definition, scope_definitions, revision, effective_on } = result;
      const localDeals = scope_definitions?.local_deals;
      const effective = typeof effective_on === 'string' && formatCalendarDate(effective_on);
      if (key !== 'open_deals' || typeof definition !== 'string' || !definition.trim() ||
          typeof localDeals !== 'string' || !localDeals.trim() || !Number.isSafeInteger(revision) || revision < 1 || !effective)
        throw new Error('Invalid Open deals definition');
      return { definition, localDeals, revision, effective };
    }, {
      success(result) {
        if (!dialog.open) return;
        if (!result) {
          text.textContent = 'There is no approved Open deals definition yet.';
          retry.hidden = false;
          return;
        }
        text.textContent = result.definition;
        local.textContent = result.localDeals;
        approval.textContent = `Version ${result.revision} · Approved definition · Effective ${result.effective}`;
        local.hidden = approval.hidden = false;
      },
      failure() {
        if (!dialog.open) return;
        text.textContent = 'The Open deals definition is unavailable.';
        retry.hidden = false;
      },
    });
  }

  open.addEventListener('click', () => {
    dialog.showModal();
    load();
  });
  retry.addEventListener('click', () => {
    close.focus();
    load();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    read.invalidate();
    restoreOpenDealsDefinitionFocus(open);
  });
}

function wire() {
  const noteEditors = new WeakSet();
  document.addEventListener('focusin', ({ target }) => {
    if (!(target instanceof HTMLTextAreaElement) || noteEditors.has(target)) return;
    if (!target.matches('#addDealNotes, #dealUpdate, #overviewNote, #activityNote, #detailParkForm [name="note"]')) return;
    bindNoteBullets(target, target.matches('#overviewNote, #activityNote') ? 'Shift+Enter' : 'Enter');
    noteEditors.add(target);
  });

  wireBoard();
  wireOpenDealsDefinition();
  const repositionPathList = () => {
    const more = $('panelBody')?.querySelector('.deal-path-more[open]');
    if (more) positionPathList(more);
  };
  window.addEventListener('resize', repositionPathList);
  document.addEventListener('scroll', repositionPathList, true);

  document.addEventListener('click', async (event) => {
    const more = $('panelBody')?.querySelector('.deal-path-more[open]');
    if (more && (event.target.closest('[data-path-less]') || !more.contains(event.target))) {
      const restoreFocus = event.target.closest('[data-path-less]') || document.activeElement === document.body;
      more.open = false;
      if (restoreFocus) more.querySelector('summary').focus();
    }

    if ($('panelBody')?.querySelector('.deal-path-ask')
        && !event.target.closest('.deal-path-ask, button[data-path-phase]')) {
      const interactive = event.target.closest('button, a, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])');
      closePathQuestion({ focus: !interactive });
    }
    const copyLink = event.target.closest('button[data-copy-client-link]');
    if (copyLink) { copyClientLink(copyLink, navigator.clipboard); return; }
    const website = event.target.closest('[data-open-client-website]');
    if (website) {
      const id = website.dataset.openClientWebsite;
      const onDealPage = $('panelBody').contains(website);
      website.disabled = true;
      const message = await openEngineClientWebsite(id);
      website.disabled = false;
      if (message && (!onDealPage || state.panelDeal === id)) showToast(message, { error: true });
      return;
    }
    const workflowTodo = event.target.closest('[data-workflow-todo]');
    if (workflowTodo) { void showWorkflowTodo(workflowTodo.dataset.workflowTodo, workflowTodo); return; }
    const item = event.target.closest('[data-deal-item]');
    if (item) { itemSheet.open(item.dataset.itemDeal,item.dataset.dealItem,item); return; }
    const editSuggestion = event.target.closest('button[data-edit-suggestion], button[data-cancel-edit]');
    if (editSuggestion) {
      if (editSuggestion.hasAttribute('data-edit-suggestion')) setSuggestionEdit(editSuggestion.form, true);
      else closeSuggestionEdit(editSuggestion.form);
      return;
    }
    const revive = event.target.closest('button[data-revive]');
    if (revive) { setOperatingState(revive.dataset.revive, {state:'active'}); return; }
    const pathPhase = event.target.closest('button[data-path-phase]');
    if (pathPhase) { askPathMove(pathPhase); return; }
    if (event.target.closest('[data-path-cancel]')) { closePathQuestion(); return; }
    // Deal-open buttons carry a deal ID; ui-sdk triggers use an empty data-open state flag.
    const open = event.target.closest('button[data-open]');
    if (open?.dataset.open) { openWorkspace(open.dataset.open, open); return; }
    const retry = event.target.closest('button[data-retry-write]');
    // eslint-disable-next-line no-restricted-syntax -- Only an explicit retry-button click reconciles the retained field write; no automatic resend occurs.
    if (retry) { retryFieldWrite(retry.dataset.retryWrite); return; }
    const phaseUndo = event.target.closest('button[data-undo-phase], #closedDealsView button[data-undo-invoice]');
    if (phaseUndo) {
      await automaticPhase.undo(phaseUndo, $('recordPanel').contains(phaseUndo));
      return;
    }
    const undo = event.target.closest('button[data-undo]');
    if (undo) { runUndo(undo.dataset.undo); return; }
    const openDeal = event.target.closest('button[data-open-deal]');
    const card = event.target.closest('.kanban-card');
    if (card && card.dataset.dragging !== 'true' && !event.target.closest('button,input,select,a,summary,.deal-vendors,.deal-board-reason')) { openWorkspace(card.dataset.id, card); return; }
    if (openDeal) {
      if ($('receiptsDialog')?.open) $('receiptsDialog').close();
      openWorkspace(openDeal.dataset.openDeal, null);
    }
  });

  $('addDealStage').replaceChildren(fragment([el("option", { "value": "", "hidden": "" }, "Choose a phase"), OPEN_COLUMNS.map(c => el("option", { "value": c.value }, c.label))]));
  $('addDealOpen').addEventListener('click', () => openAddDeal());
  $('addDealForm').addEventListener('submit', submitDeal);
  $('addDealCancel').addEventListener('click', () => $('addDealDialog').close());
  $('addDealDialog').addEventListener('cancel', event => { if (creatingDeal) event.preventDefault(); });
  $('addDealDialog').addEventListener('close', () => {
    if (!dealCreation && !$('addDealDialog').open) {
      unmountDealClientPicker?.();
      unmountDealClientPicker = undefined;
    }
    // The close event fires after a save has already focused the new card.
    const active = document.activeElement;
    if (prospectConversion || (active !== document.body && !$('addDealDialog').contains(active))) return;
    const columnAdd = addDealPhase && document.querySelector(`[data-add-to="${CSS.escape(addDealPhase)}"]`);
    (columnAdd ?? $('addDealOpen')).focus();
  });

  let restoreTourHistory = null, departurePending = false;
  addEventListener('popstate', async event => {
    const workspaceHistoryIndex = workspaceHistory?.doctorcreWorkspaceIndex ?? 0;
    const destinationIndex = event.state?.doctorcreWorkspaceIndex ?? 0;
    if (restoreTourHistory) {
      if (destinationIndex !== workspaceHistoryIndex) { history.go(workspaceHistoryIndex - destinationIndex); return; }
      const restored = restoreTourHistory; restoreTourHistory = null; restored(); return;
    }
    const deal = new URL(location.href).searchParams.get('deal');
    const documentId = event.state?.doctorcreDocumentText;
    const distance = destinationIndex - workspaceHistoryIndex;
    const closingDocument = distance === -1 && workspaceHistory?.doctorcreDocumentText;
    const openingDocument = distance === 1 && documentId;
    if (deal && deal === state.panelDeal && (closingDocument || openingDocument)) {
      workspaceHistory = event.state;
      closeFiledDocumentText();
      if (documentId) openFiledDocumentText(documentId, {fromHistory:true});
      return;
    }
    if (dealToursPanel?.hasUnsavedChanges() || dealDocumentsPanel?.hasUnsavedChanges()) {
      if (!distance) return;
      const restored = new Promise(resolve => { restoreTourHistory = resolve; });
      history.go(-distance);
      if (departurePending) return;
      departurePending = true;
      await restored;
      const leave = (dealDocumentsPanel?.confirmLeave() ?? true) && (await dealToursPanel?.confirmLeave() ?? true);
      departurePending = false;
      if (leave) history.go(distance);
      return;
    }
    workspaceHistory = event.state;
    if (deal) void openWorkspace(deal, null, {fromHistory:true});
    else closeWorkspace({fromHistory:true});
  });
  $('panelClose')?.addEventListener('click', () => closeWorkspace());
  $('workspaceSigning').addEventListener('click', event => {
    if (event.target.closest('[data-open-deal-plan]')) { selectWorkspaceTab('plan'); $('tab-plan').focus(); }
  });
  $('workspaceTabs').addEventListener('click', event => {
    const tab = event.target.closest('[data-workspace-tab]');
    if (tab) { selectWorkspaceTab(tab.dataset.workspaceTab); pageScroller().scrollTo(0,0); }
  });
  $('workspaceTabs').addEventListener('keydown', event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const visibleTabs = workspaceTabs.filter(tab => !$(`tab-${tab.id}`).hidden);
    const index = visibleTabs.findIndex(tab => tab.id === workspaceTab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? visibleTabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + visibleTabs.length) % visibleTabs.length;
    selectWorkspaceTab(visibleTabs[next].id);
    $(`tab-${workspaceTab}`).focus();
    pageScroller().scrollTo(0,0);
  });
  $('receiptsOpen')?.addEventListener('click', () => {
    renderReceipts();
    const dialog = $('receiptsDialog');
    if (dialog && !dialog.open) dialog.showModal();
  });
  $('receiptsClose')?.addEventListener('click', () => $('receiptsDialog')?.close());
  $('receiptsDialog')?.addEventListener('close', () => {
    if (document.activeElement === document.body) $('receiptsOpen')?.focus();
  });


  $('completionOutcomeField')?.addEventListener('change', renderOutcomeState);
  $('completionCancel')?.addEventListener('click', () => closeCompletion({ cancelled: true }));
  $('completionDismiss')?.addEventListener('click', () => closeCompletion({ cancelled: true }));
  $('completionForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const intent = state.intent;
    const confirm = $('completionConfirm');
    if (!intent || confirm.disabled) return;
    confirm.disabled = true;
    try {
      const outcome = await runMove(intent, {
        changeReason: $('completionReason')?.value,
        outcome: chosenOutcome(),
        closedOn: $('completionClosedOn')?.value,
        wonValue: $('completionWonValue')?.value,
        lostReason: $('completionLostReason')?.value,
      });
      if (state.intent !== intent) return;
      if (outcome.errors.length) {
        const errors = $('completionErrors');
        if (errors) {
          errors.hidden = false;
          errors.textContent = outcome.errors.join(' ');
          errors.focus?.();
        }
        return;
      }
      closeCompletion({ cancelled: false });
      if (!outcome.reload && state.panelDeal === intent.deal) await refreshPanel();
    } finally { confirm.disabled = false; }
  });

  $('conflictCancel')?.addEventListener('click', () => $('conflictDialog')?.close());
  $('conflictForm')?.addEventListener('submit', (event) => { event.preventDefault(); resolveConflictChoice(); });

  $('retryRead')?.addEventListener('click', () => loadBoard());
  $('closedSearch').addEventListener('input', renderClosedDeals);
  $('retryHistory').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await state.boardSync.refreshBoard({ reason: 'retry-history' }); }
    finally { button.disabled = false; }
  });
  $('kanban').addEventListener('toggle', e => { if (state.view === 'board' && e.target.classList.contains('parked-lane')) {
    state.parkedOpen = e.target.open;
    syncBoardControls();
  } },true);
  $('panelBody').addEventListener('toggle', event => {
    if (event.target.matches('.deal-path-more') && event.target.open) positionPathList(event.target);
    if (event.target.id === 'panelCallReview') return void openPanelCallReview(event.target);
    if (event.target.id !== 'panelEvidenceSection') return;
    if (event.target.open && state.panelDetail) void refreshEvidence(state.panelDetail, state.panelDeal, panelReadSequence);
  }, true);
  showScrollThumbs($('panelBody'), '.activity-list, .activity-pane, .deal-overview-grid > *');
  showScrollThumbs(document.body, '#appMainSlot:has(#workspace-overview:not([hidden]) > .deal-overview-grid)');
  $('panelBody').addEventListener('click', async e => {
    if (e.target.closest('[data-activity-find]')) return showActivityFind();
    const emptyTab = e.target.closest('[data-open-tab]')?.dataset.openTab;
    if (emptyTab) { $(`tab-${emptyTab}`).hidden = false; selectWorkspaceTab(emptyTab); return $(`tab-${emptyTab}`).focus(); }
    const chip = e.target.closest('[data-activity-filter]');
    if (chip && $('workspace-activity')?.contains(chip)) {
      activityFilter = showActivityFilter($('workspace-activity'), chip.dataset.activityFilter);
      return;
    }
    const latest = e.target.closest('[data-latest-activity], [data-all-activity]');
    if (latest) {
      selectWorkspaceTab('activity');
      if (latest.dataset.latestActivity) showActivityItem(latest.dataset.latestActivity);
      return;
    }
    const opener = e.target.closest('[data-activity-open]');
    if (opener) return showActivityItem(opener.dataset.activityOpen);
    if (e.target.closest('[data-activity-close]')) return showActivityItem(null);
    const handoff = e.target.closest('[data-proposal-handoff]');
    if (handoff) return void handoffProposal(handoff);
    if (e.target.closest('[data-activity-retry]') && state.panelDetail) return void loadActivityThread(state.panelDetail);
    if (e.target.closest('[data-activity-full]') && state.panelDetail) {
      activityFullEmails = !activityFullEmails;
      const slot = $('panelBody').querySelector('[data-activity-thread]');
      slot.replaceChildren(fragment(activityThreadHtml(activityThreads.get(threadKey(state.panelDetail, slot.dataset.activityThread)))));
      return slot.querySelector('[data-activity-full]')?.focus();
    }
    const documentText = e.target.closest('[data-open-document-text]');
    if (documentText) return openFiledDocumentText(documentText.dataset.openDocumentText);
    if (e.target.closest('[data-undo-invoice]')) void undoInvoiceClose();
    const undoRepeat = e.target.closest('[data-undo-repeat-step]');
    if (undoRepeat) return undoRepeatStep(undoRepeat);
    const done = e.target.closest('[data-complete-step]');
    if (done) return completeDealStep(done);
    const dateAsk = e.target.closest('[data-date-ask]');
    if (dateAsk) {
      const { form, dataset: { dateAsk: resolution } } = dateAsk;
      askDateReason(form, resolution);
      return (resolution ? form.elements.reason : form.querySelector('.date-actions button')).focus();
    }
    if (e.target.closest('[data-discard-update]') && !pendingCommand(commandState, updateKey(state.panelDeal)) && !pendingCommand(commandState, nextStepKey(state.panelDeal))) {
      discardUpdate(state.panelDeal);
      syncUpdateForm();
      ($('detailNoteEditor') ? $('dealUpdateStep') : $('dealUpdate')).focus();
    }
    if (e.target.closest('[data-review-update-step]') && updateDraft?.conflict) {
      const draft = updateDraft;
      void readDealDetail(state.client, draft.id).then(detail => {
        if (updateDraft !== draft || draftActor !== state.selfActor) return;
        draft.reviewed = reviewedDealStep(detail);
        draft.conflict = false;
        const next = noteText(draft.reviewed.next_step) || 'None';
        const date = formatCalendarDate(draft.reviewed.next_date) || 'no date';
        draft.message = `Current next step is ${next} (${date}). Review your changes and save again.`;
        syncUpdateForm();
      }).catch(() => { if (updateDraft === draft) $('detailUpdateStatus').textContent = 'Could not read the current next step.'; });
    }
    if (e.target.closest('[data-refresh-detail]')) {
      void refreshPanel();
      if (panelEmailFollowups) void panelEmailFollowups.refresh();
      else if (state.panelDetail) void mountPanelEmailFollowups(state.panelDeal);
    }
    if (e.target.closest('[data-generate-requirement]') && state.selfActor && draftActor === state.selfActor) {
      const form = $('requirementEmailForm');
      if (!form.reportValidity()) return;
      const id = state.panelDeal;
      const draft = Object.assign(requirementDrafts.get(id) || {}, Object.fromEntries(new FormData(form)));
      const subject = `Space requirement · ${draft.use.trim()} · ${draft.location.trim()}`.slice(0, form.elements.subject.maxLength);
      const message = `Hello,\n\nWe are looking for space with the following requirements:\n\n${requirementFields.map(([name,label]) => `${label}: ${draft[name].trim() || 'Not specified'}`).join('\n')}\n\nPlease share matching spaces and availability. Thank you.`;
      Object.assign(draft, {subject,message}); requirementDrafts.set(id,draft);
      form.elements.subject.value = subject;
      form.elements.message.value = message;
      $('requirementEmailStatus').textContent = 'Email preview generated. Review and edit before copying.';
    }
    if (e.target.closest('[data-copy-requirement]')) void copyRequirementDraft();
    if (e.target.closest('[data-discard-requirement]')) {
      requirementDrafts.delete(state.panelDeal);
      for (const input of $('requirementEmailForm').querySelectorAll('input,textarea')) input.value = '';
      $('requirementEmailStatus').textContent = 'Email draft discarded.';
    }

  });
  document.addEventListener('doctorcre:deal-activity-saved', ({ detail }) =>
    detail === state.panelDeal && void refreshPanel({ changed: true }));
  document.addEventListener('keydown', event => {
    const more = $('panelBody')?.querySelector('.deal-path-more[open]');
    if (event.key === 'Escape' && more && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      more.open = false;
      more.querySelector('summary').focus();
    }
    else if (event.key === 'Escape' && $('panelBody')?.querySelector('.deal-path-ask') && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      closePathQuestion();
    }
    else if (event.key === 'Escape' && activityOpen && !$('workspace-activity')?.hidden && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      showActivityItem(null);
    }
  });
  $('panelBody').addEventListener('keydown', event => {
    if (event.key === 'Escape' && event.target.closest('[data-suggestion-edit]')) {
      event.preventDefault();
      event.stopPropagation();
      closeSuggestionEdit(event.target.closest('form'));
      return;
    }
    if (event.target.id === 'overviewNote') return submitOnEnter(event, () => event.target.form.requestSubmit());
    if (event.target.id !== 'dealUpdateStep' && event.target.id !== 'activityNote') return;
    const form = event.target.form;
    const submit = form.querySelector('button[type="submit"]:enabled');
    if (submit) submitOnEnter(event, () => form.requestSubmit(submit));
  });
  $('panelBody').addEventListener('input', e => {
    if (e.target.closest('#requirementEmailForm') && state.selfActor && draftActor === state.selfActor) {
      const draft = requirementDrafts.get(state.panelDeal) || {};
      Object.assign(draft, Object.fromEntries(new FormData($('requirementEmailForm'))));
      requirementDrafts.set(state.panelDeal, draft);
    }
    if (state.panelDeal && state.selfActor && ['activityNote', 'overviewNote'].includes(e.target.id) && !e.target.form.dataset.sharedNote)
      writeActivityNoteDraft(state.panelDeal, e.target.value);
    if (e.target.closest('#detailUpdateForm') && updateDraft && ['text','step','cadence'].includes(e.target.name)) {
      updateDraft[e.target.name] = e.target.value;
      if (e.target.name === 'text') updateTextDraft(updateDraft.id).write(updateDraft.text);
      syncUpdateForm();
    }
  });
  $('panelBody').addEventListener('change', async e => {
    if (e.target.matches('[data-step-item]')) return changeDealStepItem(e.target);
    if (e.target.id === 'timelineType') {
      timelineType = e.target.value;
      $('workspace-activity').querySelectorAll('[data-event-type]').forEach(row => { row.hidden = Boolean(e.target.value && row.dataset.eventType !== e.target.value); });
      return;
    }
    const id = state.panelDeal;

    if (e.target.id === 'detailOwner') {
      const result = await sendFieldWrite(id, 'owner', e.target.value || null);
      if (result.status === 'ok' && !result.superseded) confirmLocalWrite(id, { owner: result.request.value });
      else if (result.conflict) showConflict(result.conflict);
      else if (result.code === 'version_conflict' && Number.isSafeInteger(result.request?.seen_change_id)) {
        recordFieldReceipt(cellKey(id, 'owner'), 'Change deal owner', 'Owner', result);
      } else showToast(fieldWriteMessage(result, 'Owner') || 'Change not confirmed', { error: true });
      renderPendingWrites();
    }
  });
  $('panelBody').addEventListener('submit', async e => {
    if (e.target.dataset.pathMove) { e.preventDefault(); await movePathPhase(e.target); return; }
    e.preventDefault(); const id=state.panelDeal; const form = new FormData(e.target);
    const proposal = e.target.dataset.suggestionDecision;
    const choice = e.submitter?.value;
    if (proposal && state.panelDetail?.next_deal_saves && ['accept', 'dismiss'].includes(choice)) {
      const suggestion = e.target;
      const fresh = deferredSuggestions.get(suggestion.closest('[data-detail-read="suggested"]'));
      if (fresh && !(suggestionFormMarkup.get(suggestion) ?? suggestion).isEqualNode(suggestionReplacement(suggestion, fresh))) {
        showToast('This suggestion changed while you were editing.', { error: true });
        return;
      }
      let edits;
      const owner = suggestion.elements.owner_party_id;
      const ownerEdit = suggestionOwnerEdit(owner);
      if (choice === 'accept' && form.has('what')) {
        const what = String(form.get('what')).trim();
        if (!what) {
          showToast('Enter a next step before accepting.', {error:true});
          setSuggestionEdit(e.target, true);
          return;
        }
        const dueOn = resolvedDealDate(e.target.elements.due_on);
        if (dueOn === undefined) { e.target.elements.due_on.reportValidity(); return; }
        edits = { what, due_on: dueOn, ...(ownerEdit && { owner_party_id: ownerEdit }) };
      }
      const result = await runFollowUp(`deal-email:${id}:${proposal}`, {
        verb:'decide-engine-deal-email',
        args:{ deal:id, proposal_id:proposal, decision:choice, ...(edits && { edits }) },
        summary:'Deal suggestion',
      });
      if (result?.status === 'ok' && suggestion.isConnected && suggestion.elements.what?.value === form.get('what')
          && suggestion.elements.due_on?.value === form.get('due_on')
          && suggestionOwnerEdit(owner) === ownerEdit) closeSuggestionEdit(suggestion, false);
      return;
    }
    if (e.target.id === 'detailAddDateForm') {
      await addCriticalDate(id, e.target, form);
      return;
    }
    const date = e.target.dataset.dateDecision;
    if (date && state.nextDealSaves && Number.isSafeInteger(state.panelDetail?.deal?.seen)) {
      const decision = e.submitter?.value;
      const reason = String(form.get('reason') || '').trim();
      if (decision !== 'confirm' && (!['done', 'dropped', 'passed'].includes(decision) || !reason)) {
        showToast('Enter a reason for changing this date.', {error:true});
        return;
      }
      const args = { deal:id, seen_change_id:state.panelDetail.deal.seen, critical_date_id:date,
        ...(decision !== 'confirm' && {resolution:decision, reason}) };
      await runFollowUp(`critical-date:${id}:${date}`, {
        verb:decision === 'confirm' ? 'confirm-critical-date' : 'resolve-critical-date', args, summary:'Critical date',
      });
    }
    if (e.target.id === 'detailParkForm') {
      const reason = String(form.get('reason') || '');
      if (form.has('note')) {
        if (!PARKING_REASONS.has(reason)) return;
        await setOperatingState(id, { state: 'parked', reason, note: String(form.get('note')).trim() || null });
      } else {
        await setOperatingState(id, { state: 'parked', reason: 'other', note: reason });
      }
    }
    if (e.target.id === 'detailInactiveForm') await markProspectInactive(e.target,id,String(form.get('reason')).trim());
    if (['activityNoteForm', 'overviewNoteForm'].includes(e.target.id)) { await saveActivityNote(id, e.target.id); return; }
    if (e.target.id === 'detailUpdateForm') await saveUpdate(id);
  });

  // eslint-disable-next-line no-restricted-syntax -- Online events only update board-sync connectivity; the shared capped poller owns reads.
  globalThis.addEventListener?.('online', () => { state.boardSync.setOnline(true); });
  globalThis.addEventListener?.('offline', () => state.boardSync.setOnline(false));
}

function mountDock() {
  const root = $('receiptDock');
  if (!root) return;
  dock = createCommandDock({
    root,
    onReload: (operationKey, { request }) => {
      dock.forget(operationKey);
      void loadBoard();
      if (request?.deal === state.panelDeal) void refreshPanel({ changed: true });
    },
    onDispatch: (operationKey) => {
      const entry = operations.get(operationKey);
      // eslint-disable-next-line no-restricted-syntax -- Only a dock retry click reconciles the retained field write; one reconciliation per click.
      if (entry?.kind === 'field') retryFieldWrite(operationKey);
      else if (entry?.kind === 'outcome-read') return runOutcomeWrite(operationKey, entry.step, entry.intent);
      else if (entry?.kind === 'follow-up-read') return runFollowUp(operationKey, entry.step);
      else if (entry?.args) runFollowUp(operationKey, { verb: entry.verb, args: entry.args, summary: entry.summary });
    },
    onReconcile: (operationKey) => {
      const entry = operations.get(operationKey);
      // eslint-disable-next-line no-restricted-syntax -- Only a dock undo/retry action reconciles the retained field write; one reconciliation per action.
      if (entry?.kind === 'field') retryFieldWrite(operationKey);
      else if (entry?.kind === 'outcome-read') return runOutcomeWrite(operationKey, entry.step, entry.intent);
      else if (entry?.kind === 'follow-up-read') return runFollowUp(operationKey, entry.step);
      else if (entry?.args && entry?.send) {
        runFollowUp(operationKey, { verb: entry.verb, args: entry.args, summary: entry.summary });
      }
    },
    onUndo: null,
  });
  dock.mount();
}


let itemSheet;
async function boot() {
  mountPrefs();
  const resolved = resolveDealroomBoot(globalThis.location || { hostname: '', search: '' });
  if (incomingScope.has('deal') && dealsPageOrigin('review')) {
    $('panelClose').textContent = '← Back to Monday review';
    $('panelClose').setAttribute('aria-label', 'Back to Monday review');
  }
  if (incomingScope.get('mode') === 'live') $('mondayReviewLink').href = '/deals?view=review&mode=live';

  let requestedAdd = takeQuickAdd(incomingScope.get('deal'));
  window.addEventListener('doctorcre-session-invalidated', () => {
    requestedAdd = null;
    quickAddDeals.forms = undefined;
    clearFieldHistoryLabelCaches();
    closeActivityFind?.();
    disposeOverviewPanels();
  }, { once: true });
  state.client = resolved.mode === 'live' ? createLiveClient() : await (await import("./fixture-client.js")).createFixtureClient(resolved.options);
  mountDock();
  mountBoardControls();
  mountDealListViews();
  wire();
  syncBoardControls();
  mountNotificationBadge(state.client);
  itemSheet = mountDealItemSheet({document,today:() => state.boardFromEngine || isEngineDealDetail(state.panelDetail) ? businessDay() : todayIso(),read:(id, signal) => readDealDetail(state.client, id, signal),send:runFollowUp,pending:key => pendingCommand(commandState,key),refresh:() => {state.boardSync.requestRefresh('deal-item');refreshPanel();}});
  state.mode = state.client.mode;
  const identity = deploymentIdentity(state.mode);
  $('deploymentBadge').textContent = identity.label;
  $('deploymentBadge').dataset.mode = identity.mode;
  $('deploymentBadge').title = identity.detail;
  state.selfActor = state.client.selfActor || null;
  state.boardSync = createBoardSync({
    readBoard: () => state.client.getBoard({ workspace: 'team' }),
    readChanges: (cursor) => state.client.getChanges(cursor),
    usesChangeFeed: () => !state.boardFromEngine && !state.nextDealSaves && state.client.changeFeedEnabled !== false,
    applyBoard: applyBoardSnapshot,
    onStatus: renderStatus,
  });
  quickAddDeals.forms = {
    activeRecord: () => state.panelDetail ? dealTarget(state.panelDetail.deal) : null,
    targets: () => Array.from(state.deals.values(), dealTarget),
    disabledReason: quickAddDisabledReason,
    canAdd: (kind, id) => {
      if (!state.selfActor) return false;
      if (kind === 'note') return true;
      if (state.panelDetail?.deal.id === id)
        return kind === 'step' ? canEditOwnDealStep(state.panelDetail) : canAddDealDate(state.panelDetail);
      return state.nextDealSaves && Number.isSafeInteger(state.deals.get(id)?.seen);
    },
    openForm: openQuickAddForm,
  };
  syncBoardControls();
  document.documentElement.removeAttribute('data-first-paint');
  const linkedDeal = incomingScope.get('deal');
  const opening = linkedDeal && openWorkspace(linkedDeal);
  const board = loadBoard();
  if (requestedAdd && !linkedDeal) void board.then(() => {
    if (requestedAdd && !openQuickAddForm(requestedAdd) && state.boardRead)
      showToast(quickAddDisabledReason(requestedAdd.kind) || 'Could not open the form. Try again.', { error: true });
    requestedAdd = null;
  });
  if (opening) void opening.then(async () => {
    if (state.panelDeal !== linkedDeal) return;
    if (requestedAdd) {
      await board;
      if (state.panelDeal !== linkedDeal) return;
      if (requestedAdd && !openQuickAddForm(requestedAdd))
        showToast('This form is unavailable for the selected deal.', { error: true });
      requestedAdd = null;
    }
    if (incomingScope.get('close') === '1') {
      const url = new URL(location.href);
      url.searchParams.delete('close');
      writeWorkspaceHistory(history.state, url);
      await board;
      const deal = state.panelDetail?.deal;
      if (state.panelDeal !== linkedDeal || !deal || isClosedDeal(deal)) return;
      if (state.nextDealSaves && !Number.isSafeInteger(deal.seen)) return;
      const closingDeal = state.nextDealSaves ? deal : { ...deal, seen: undefined };
      beginMove(linkedDeal, CLOSED_SLUG, closingDeal, { wonOrLost: true });
    } else if (incomingScope.get('item')) void itemSheet.open(linkedDeal, incomingScope.get('item'));
  });
  const live = state.mode === 'live';
  mountVisibilityPoll({ periodic: !live, lifecycle: true, poll: async () => { await refreshPanel(); } });
  mountVisibilityPoll({ periodic: !live, lifecycle: live, poll: () => pollOnce().catch(error => {
    reportDealFailure('refresh deal changes', error);
    return false;
  }) });
  mountVisibilityPoll({ periodic: !live, lifecycle: live || state.client.changeFeedEnabled === false,
    poll: () => state.boardSync.requestRefresh(live ? 'return' : 'periodic') });
  if (live) {
    const unsubscribe = mountLiveRefresh(document, ['pipeline'], notice => {
      void state.boardSync.requestRefresh('live-notice');
      // Step and date notices carry child IDs, including records the open deal has yet to read.
      if (notice?.topic !== 'deal' || notice.id === state.panelDeal) void refreshPanel({ changed: true });
    });
    window.addEventListener('doctorcre-session-invalidated', unsubscribe, { once: true });
    window.addEventListener('pagehide', event => { if (!event.persisted) unsubscribe(); });
  }
}

if (globalThis.document) {
  markPageEntryLoaded();
  void boot().catch(error => {
    if (document.documentElement.hasAttribute('data-first-paint')) {
      document.dispatchEvent(new Event('doctorcre:page-startup-failed'));
    }
    reportError(error);
  });
}

export { state };
/** Read-only view of the command dock's entries, for tests that prove what it retains. */
export const dockEntries = () => dock.entries ?? new Map();

function savedTourWrite(key, scope) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key));
    return draft?.sessionBinding === `sha256:${scope}` ? draft : null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) reportDealStorageFailure('read saved tour draft', error);
    return null;
  }
}

function tourDraftDownload(urls, [label, filename, blob]) {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.textContent = label;
  const row = document.createElement('li');
  row.append(link);
  return row;
}

async function readSavedTourDrafts(scope) {
  const drafts = [];
  if (!scope) return { drafts, recordingsUnavailable: false };
  const route = savedTourWrite(TOUR_DRAFT_KEYS.route, scope);
  const other = savedTourWrite(TOUR_DRAFT_KEYS.other, scope);
  if (route?.create || route?.composer) {
    const contents = route.create ?? { tour: route.composer.tourId, stops: route.composer.rows, endpoints: route.composer.endpointDraft };
    drafts.push(['Download saved route draft', 'tour-draft.json', new Blob([JSON.stringify(contents, null, 2)], { type: 'application/json' })]);
  }
  if (typeof other?.sheet?.draft === 'string') {
    drafts.push(['Download saved tour notes', 'tour-notes.txt', new Blob([other.sheet.draft], { type: 'text/plain' })]);
  }
  if (other?.action?.body) {
    const { path, body } = other.action;
    drafts.push(['Download pending tour change', 'tour-change.json', new Blob([JSON.stringify({ path, body }, null, 2)], { type: 'application/json' })]);
  }
  let store;
  try {
    store = createDayStore(window.indexedDB);
    const recordings = (await store.list(scope)).filter(note => note.audio instanceof Blob && note.audio.size);
    recordings.forEach(({ audio, property_name }, index) => {
      const extension = /^(?:audio\/)(webm|mp4|ogg)(?:;|$)/.exec(audio.type)?.[1] ?? 'audio';
      const label = typeof property_name === 'string' && property_name ? ` for ${property_name}` : '';
      drafts.push([`Download tour recording ${index + 1}${label}`, `tour-recording-${index + 1}.${extension}`, audio]);
    });
    return { drafts, recordingsUnavailable: false };
  } catch {
    return { drafts, recordingsUnavailable: true };
  } finally {
    await store?.close().catch(error => reportDealFailure('close tour recording storage', error));
  }
}

const tourRecovery = globalThis.document?.getElementById('oldToursRecovery');
if (tourRecovery && document.documentElement.dataset.partnerSignIn === 'engine') {
  const note = document.getElementById('oldToursMoved');
  const button = document.getElementById('recoverTourDrafts');
  const status = document.getElementById('tourDraftStatus');
  const list = document.getElementById('tourDraftDownloads');
  const session = privateSession();
  note.hidden = new URLSearchParams(location.search).get('tours-moved') !== '1';
  tourRecovery.hidden = note.hidden;
  if (session && hasTourDrafts(window)) {
    const urls = [];
    const revokeDownloads = () => { urls.splice(0).forEach(url => URL.revokeObjectURL(url)); };
    window.addEventListener('pagehide', revokeDownloads, { once: true });
    window.addEventListener('doctorcre-session-invalidated', revokeDownloads, { once: true });
    void session.verify().then(() => { tourRecovery.hidden = button.hidden = false; }).catch(error => {
      if (!session.revoked) reportDealFailure('verify tour draft access', error);
    });
    button.addEventListener('click', async () => {
      button.disabled = true;
      status.hidden = false;
      status.textContent = 'Looking for saved drafts on this device…';
      try {
        const { actor } = await session.verify({ fresh: true });
        const { drafts, recordingsUnavailable } = await readSavedTourDrafts(legacyTourDraftScope(window, actor.slug));
        if (session.revoked) return;
        list.replaceChildren(...drafts.map(draft => tourDraftDownload(urls, draft)));
        list.hidden = drafts.length === 0;
        status.textContent = recordingsUnavailable ? 'Saved recordings could not be opened.'
          : drafts.length ? 'Saved drafts from this browser are ready to download.'
          : 'There are no saved tour drafts this sign-in can verify.';
      } catch { status.textContent = 'Saved tour drafts could not be opened.'; }
      finally { button.disabled = !list.hidden; }
    });
  }
}
