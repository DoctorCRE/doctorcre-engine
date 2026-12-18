import { openDoc } from "./ui-doc-companion.generated.js";
import { emailActivity, isEmailActivity, recentDay } from "./ui-plain-activity.generated.js";
import { dom } from "./ui-dom.generated.js";
import { filedSendOutcome } from "./ui-send-outcome.generated.js";
import { formatCalendarDate, partnerName, phoneLabel, withoutRecordCodes } from './ui-visual-system.generated.js';
import { mountEngineDirectorySelection } from "./ui-directory-selection.generated.js";
import { createReopenLastRecord } from "./ui-keyboard-shortcuts.generated.js";
import { bindCardQuickMenu, dismissCardQuickMenu } from "./ui-card-menu.generated.js";
import { TOUCH_LAYOUT } from './ui-touch-layout.generated.js';
import { openQuickAddDealForm, quickAddParty } from "./ui-quick-add.generated.js";
import { icon } from "./ui-primitives.generated.js";
import { dealsSaveToEngine, resolveDealroomBoot } from "./ui-boot-mode.generated.js";
import { parseOpportunityTiming, renderTiming } from './ui-lead-opportunity-timing.generated.js';
import { parseReachability } from './ui-lead-reachability.generated.js';
import { mountLeadResearch } from './ui-lead-research.generated.js';
import { mountLeadInquiries } from './ui-lead-inquiries.generated.js';
import { leadAttention, mountLeadGuidance } from './ui-lead.generated.js';
import { createPageBudget } from './ui-read-budget.generated.js';
import { linkedRecordNodes } from './ui-record-links.generated.js';
import { businessDay, BUSINESS_TIME_ZONE } from './ui-business-date.generated.js';
import { shortDay, toDay } from './ui-calendar-model.generated.js';
import { mountPartyStep, repeatMark } from "./ui-step-repeat.generated.js";
import { stepOriginLabel } from './ui-email-source-line.generated.js';
import { engagementWriterFor, engagementStorage } from './ui-prospect-engagement.generated.js';
import { clearPrivateTextDrafts, privateSession, privateTextDraft, sessionFetch } from "./ui-private-session.generated.js";
import {onDialogClosed} from './ui-dialog-lifecycle.generated.js';
import { observeDocRead, pageDocContext, publishDocRead, selectDocRecord, setDocFilters } from './ui-doc-context.generated.js';
import { createLeadBoardClient, hasLeadVersion, validateLeadWorkspace as validateWorkspace, validateLeadDetail as validateDetail } from "./ui-leads-client.generated.js";
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from "./ui-auto-refresh.generated.js";
import { mountLiveRefresh as subscribeLive } from "./ui-live-channel.generated.js";
import { BOARD_STAGES, FILTER_STAGES, LANE_STAGES, stageLabel, normalizedStage, eligibleLead, leadTitle, leadMarket, marketKey, specialtyKey,
  visibleLeads, marketCounts, quietLeadIndex, quietFollowUp, stageReview, automaticMove, undoReview, leadTimestamp, leadReachability, ownerOrder } from "./ui-leads-model.generated.js";
import { mountTerritoryCoverage, mountTerritoryMap, renderLeadLocation } from "./ui-leads-territory-map.generated.js";

const historyKeys = { correspondence: "id", stage_history: "event_id" };
const historyKinds = Object.keys(historyKeys);
const historyTail = (detail, kind) => detail?.[kind].at(-1)?.[historyKeys[kind]];

const validateLeadWorkspace = value => validateWorkspace(value, parseOpportunityTiming);
const validateLeadDetail = (value, id) => validateDetail(value, id, parseOpportunityTiming);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const yearIfNeeded = date => businessDay(date).slice(0, 4) !== businessDay().slice(0, 4) ? "numeric" : undefined;
const shortDate = (value, calendarDate = false) => {
  const day = (calendarDate && toDay(value)) || (Number.isFinite(Date.parse(value)) && businessDay(new Date(value)));
  return day ? shortDay(day, businessDay()) : "Date pending";
};
const stamp = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("en-US", { timeZone: BUSINESS_TIME_ZONE, month: "short", day: "numeric", year: yearIfNeeded(new Date(value)), hour: "numeric", minute: "2-digit", hour12: true }) : "—";
const summary = value => String(value || "").split(/\n\s*\n/)[0].slice(0, 230);
const ownerName = owner => owner ? partnerName(owner) : "Unclaimed";
const claimButton = (el, lead) => !lead.owner && normalizedStage(lead) !== "archived"
  ? el("button", { "class": "v2-btn v2-btn--secondary", "type": "button", "data-claim": lead.id }, "Claim") : "";
// Opportunity and qualified leads hand off to the Prospects lane's Add deal, the same conversion it runs.
const turnIntoDealLink = (el, lead) => ["opportunity", "qualified"].includes(normalizedStage(lead)) && UUID.test(lead.party_id ?? "")
  ? el("a", { "class": "v2-btn v2-btn--secondary", "href": `/deals?${new URLSearchParams({ prospect: lead.party_id, convert: "1" })}` }, "Convert to deal") : "";
const readOnlyMessage = "Can't edit right now. Refresh to try again.";
const LANE_LIMIT = 5;
const skeletonCard = el => el("div", { "class": "v2-card lead-skeleton", "aria-hidden": "true" },
  el("span", { "class": "skeleton-line" }),
  el("span", { "class": "skeleton-line" }),
);
const options = (el, rows, selected, all) => [el("option", { "value": "" }, all), rows.map(([key, text]) => el("option", { "value": key, ...(key === selected ? { "selected": "" } : null) }, text))];

export const sharedNotesOn = (doc = document) => dealsSaveToEngine(doc) &&
  doc.documentElement.hasAttribute("data-home-today-from-engine");

export const sharedNoteForm = (doc = document) => {
  const { el } = dom(doc);
  return el("form", { "class": "activity-note" },
  el("label", null, el("span", { "data-activity-label": "" }, "Note"), " ", el("textarea", { "name": "text", "rows": "2", "maxlength": "10000", "required": "" })),
  " ",
  el("button", { "class": "btn", "type": "submit" }, "Add note"),
  el("p", { "role": "status" }),
  );
};

export function createSharedNote(target, actor, onSaved, { callPartyId } = {}) {
  let value = "", typedAt = null, confirmedPrefix = null, attempt = null, saving = false, message = "";
  const forms = new Map();
  const other = actor === "joe" ? "Dell" : actor === "dell" ? "Joe" : null;
  async function addressedPartner() {
    const response = await sessionFetch("/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", { signal: AbortSignal.timeout(10_000) });
    const body = await response.json();
    if (!response.ok || !UUID.test(body?.cover?.user_id ?? "")) throw Error(`Couldn’t find ${other}. Try again.`);
    return body.cover.user_id;
  }

  async function saveActivity(kind, summary, addressed) {
    const session = await privateSession()?.verify({ fresh: true });
    if (!session || session.actor.slug !== actor) throw Error(`Sign in again to save this ${kind}.`);
    if (attempt?.summary !== summary || attempt.kind !== kind || attempt.addressed !== addressed)
      attempt = { summary, kind, addressed, key: crypto.randomUUID() };
    if (addressed && !attempt.partner) attempt.partner = await addressedPartner();
    const filing = kind === "call" ? { about: [{ party_id: callPartyId }] } : {
      target, ...(attempt.partner && { addressed_partner_id: attempt.partner }),
    };
    const response = await sessionFetch("/api/engine/activities", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ kind, summary, idempotency_key: attempt.key, ...filing }),
    });
    const receipt = await response.json();
    return response.ok && UUID.test(receipt?.activity_id ?? "") && (!addressed || UUID.test(receipt?.partner_ask_id ?? ""));
  }

  function paint() {
    for (const [mounted, picker] of forms) {
      if (!mounted.isConnected) {
        forms.delete(mounted);
        continue;
      }
      picker.hidden = true;
      mounted.elements.text.value = value;
      mounted.elements.text.disabled = saving;
      const button = mounted.querySelector('button[type="submit"]');
      if (button) button.disabled = saving;
      const label = mounted.querySelector("[data-activity-label]");
      if (label) {
        const call = mounted.dataset.activityKind === "call";
        label.textContent = call ? "Call summary" : "Note";
        button.textContent = call ? "Log a call" : "Add note";
      }
      mounted.querySelector('[role="status"]').textContent = message;
    }
  }

  function open(form, kind) {
    if (saving || kind === (form.dataset.activityKind ?? "note")) return;
    form.dataset.activityKind = kind;
    typedAt = null;
    confirmedPrefix = null;
    message = "";
    paint();
  }

  function mount(form) {
    if (!form || form.dataset.sharedNote) return;
    form.dataset.sharedNote = "true";
    const field = form.elements.text;
    const status = form.querySelector('[role="status"]');
    const mention = form.ownerDocument.createElement("button");
    mention.type = "button";
    mention.className = "btn";
    mention.hidden = true;
    mention.textContent = `Ask ${other}`;
    status.before(mention);
    forms.set(form, mention);

    paint();
    field.addEventListener("beforeinput", () => {
      if (confirmedPrefix && field.selectionStart < confirmedPrefix.length) {
        confirmedPrefix = null;
        message = "";
        status.textContent = "";
      }
    });
    field.addEventListener("input", (event) => {
      value = field.value;
      if (form.dataset.activityKind === "call") return;
      if (confirmedPrefix && (!value.startsWith(confirmedPrefix) || /^\w/.test(value.slice(confirmedPrefix.length)))) {
        confirmedPrefix = null;
        message = "";
        status.textContent = "";
      }
      for (const [mounted, picker] of forms) {
        if (mounted !== form) {
          picker.hidden = true;
          mounted.elements.text.value = value;
          mounted.querySelector('[role="status"]').textContent = message;
        }
      }
      const end = field.selectionStart;
      if (event.inputType === "insertText" && event.data === "@" && (end === 1 || /\s/.test(value[end - 2]))) typedAt = end - 1;
      else if (typedAt !== null && (event.inputType !== "insertText" || !other ||
          !`@${other.toLowerCase()}`.startsWith(value.slice(typedAt, end).toLowerCase()))) typedAt = null;
      mention.hidden = !other || typedAt === null || value.slice(typedAt, end).toLowerCase() !== `@${other.toLowerCase()}` ||
        /^\w/.test(value.slice(end));
    });
    mention.addEventListener("click", () => {
      if (mention.hidden) return;
      const end = typedAt + other.length + 1;
      confirmedPrefix = value.slice(0, end);
      typedAt = null;
      mention.hidden = true;
      message = `${other} will get this ask.`;
      status.textContent = message;
      field.focus();
      field.setSelectionRange(end, end);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const summary = value.trim();
      if (!summary || saving) return;
      const kind = form.dataset.activityKind === "call" ? "call" : "note";
      const activityName = kind === "call" ? "Call" : "Note";
      const addressed = kind === "note" && confirmedPrefix !== null;
      saving = true;
      typedAt = null;
      message = `Saving ${kind}…`;
      paint();
      try {
        if (!await saveActivity(kind, summary, addressed))
          throw Error(`${activityName} couldn’t be confirmed. Retry to check the save.`);
        value = "";
        confirmedPrefix = null;
        attempt = null;
        delete form.dataset.activityKind;
        message = addressed ? `Note saved. ${other} has the ask.` : `${activityName} saved.`;
        onSaved();
      } catch (error) {
        message = error instanceof Error ? error.message : `${activityName} couldn’t be confirmed. Retry to check the save.`;
      } finally {
        saving = false;
        paint();
        if (field.isConnected && form.ownerDocument.activeElement === form.ownerDocument.body) field.focus();
      }
    });
  }
  function preserve(root) {
    const form = root?.querySelector("form.activity-note[data-shared-note]");
    if (!form || !forms.has(form)) return null;
    const active = form.contains(form.ownerDocument.activeElement) ? form.ownerDocument.activeElement : null;
    return (slot) => {
      slot.replaceWith(form);
      active?.focus({ preventScroll: true });
    };
  }
  return { mount, open, preserve, unmount: () => forms.clear() };
}

export function mountLeadsWorkspace(doc = document, client = createLeadBoardClient(), { mapFactory = mountTerritoryMap, locationFactory = renderLeadLocation } = {}) {
  const { el, fragment } = dom(doc);
  const $ = id => doc.getElementById(id), win = doc.defaultView || globalThis.window;
  // The primitives draw icons in the global document; a page mounted in another window (a unit test) goes without them.
  // The pane band and actions stay put; only the body scrolls.
  const paneBody = () => $("leadDetail").querySelector(".v2-pane-body");
  const glyph = name => globalThis.document ? doc.importNode(icon(name), true) : "";
  const parseLeadRoute = search => {
    const query = new URLSearchParams(search || "");
    const nativeRef = query.get("lead") ?? query.get("id");
    if (nativeRef) return { id: nativeRef, mode: query.get("record-view") === "page" ? "page" : "native" };
    const besideRaw = query.get("beside") || "";
    if (besideRaw.startsWith("lead:") && besideRaw.length > 5) return { id: besideRaw.slice(5), mode: "beside" };
    return null;
  };
  const params = new URL(win.location.href).searchParams;
  const groupLabels = new Map([["hot-leads", "Hot Leads"], ["engaged", "Engaged"], ["etl-sent", "ETL Sent"]]);
  const routeGroup = () => {
    const key = new URLSearchParams(win.location.search).get("group");
    return groupLabels.has(key) ? key : null;
  };
  let group = routeGroup();
  const initialRoute = parseLeadRoute(win.location.search);
  const leadRef = initialRoute?.id ?? null, activity = params.get("activity"), step = params.get("step");
  const stepId = step && UUID.test(step) ? step.toLowerCase() : null;
  const activityId = !stepId && activity && UUID.test(activity) ? activity.toLowerCase() : null;
  let linkedLeadId = null;
  const phoneLeads = win.matchMedia?.(TOUCH_LAYOUT) ?? null;
  let detailMode = null;
  let switchingDialog = false;
  let closingSilently = false;
  let closingFromPopstate = false;
  let reopenLastRecord = null;
  $("detailTitle").tabIndex = -1;
  const setLeadUrl = (id, mode, { replace = false } = {}) => {
    const next = new URL(win.location.href);
    for (const key of ["lead", "id", "beside", "record-view"]) next.searchParams.delete(key);
    if (id && mode === "beside") next.searchParams.set("beside", `lead:${id}`);
    else if (id && mode === "page") {
      next.searchParams.set("lead", id);
      next.searchParams.set("record-view", "page");
    }
    const href = `${next.pathname}${next.search}`;
    if (href !== `${win.location.pathname}${win.location.search}`) {
      win.history[replace ? "replaceState" : "pushState"](win.history.state, "", href);
    }
  };
  const closeDetailSilently = () => {
    if (!$("leadDetail").open) return;
    closingSilently = true;
    $("leadDetail").close();
    closingSilently = false;
  };
  const settleBoard = () => {
    const root = doc.documentElement;
    if (root.dataset.motion === "reduced" || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const style = win.getComputedStyle(root);
    doc.querySelector(".lead-main")?.animate?.([{ opacity: .72 }, { opacity: 1 }], {
      duration: parseFloat(style.getPropertyValue("--duration-panel")),
      easing: style.getPropertyValue("--ease-move").trim(),
    });
  };
  const openDetailDialog = mode => {
    const dialog = $("leadDetail");
    const wasClosed = !dialog.open;
    detailMode = mode;
    dialog.dataset.view = mode;
    doc.body.dataset.leadView = mode;
    // A computer docks the lead beside the board; a phone raises it as a sheet; a page fills the sheet.
    const wantModal = mode !== "page" && Boolean(phoneLeads?.matches);
    dialog.classList.toggle("v2-sheet", wantModal);
    dialog.classList.toggle("v2-pane", !wantModal);
    if (dialog.open && dialog.matches(":modal") !== wantModal) {
      switchingDialog = true;
      dialog.close();
      switchingDialog = false;
    }
    if (!dialog.open) {
      if (wantModal) dialog.showModal();
      else {
        // show() would pull focus into the docked pane; the lead's own reader moves focus only when asked.
        const keep = doc.activeElement;
        dialog.show();
        if (wasClosed && mode !== "page") settleBoard();
        if (keep instanceof win.HTMLElement && keep !== doc.body) keep.focus({ preventScroll: true });
        else if (dialog.contains(doc.activeElement)) doc.activeElement.blur();
      }
    }
  };
  const onPhoneChange = () => {
    if ($("leadDetail").open && detailMode !== "page") openDetailDialog(detailMode);
    render();
  };
  phoneLeads?.addEventListener("change", onPhoneChange);
  const board = $("leadBoard");
  const selectionOn = resolveDealroomBoot(win.location).mode === "live" && doc.documentElement.hasAttribute("data-directory-selection");
  const selectionHost = doc.createElement("section");
  const selectionPanel = doc.createElement("div");
  if (selectionOn) {
    selectionHost.append(selectionPanel);
    selectionHost.hidden = true;
    board.before(selectionHost);
  }
  let selection = null;
  function clearSelection() {
    selection?.dispose();
    selection = null;
    selectionHost.hidden = true;
  }
  const quietFilter = $("quietFilter");
  quietFilter.hidden = typeof client.getQuietFollowUps !== "function";
  const engagement = engagementWriterFor(client, engagementStorage(win));
  let researchView = null, researchSubject = null, researchKind = '', researchAttention = '';
  function clearResearch() { researchView?.dispose(); researchView = null; researchSubject = null; researchKind = ''; researchAttention = ''; }
  let guidance = null;
  function clearGuidance() { guidance?.dispose(); guidance = null; clearResearch(); }
  const engagementChecks = new Set();
  const expandedStages = new Set();
  let renderedQuiet;
  let drawerEmailAttempted = false;
  const emailAcknowledgements = new Map();
  const state = { board: null, readFailed: false, actor: null, epoch: 0, detailEpoch: 0, reviewEpoch: 0, quietEpoch: 0, quiet: null, openedRequestedLead: false, view: "board", filters: { quiet: false, reachability: "", search: "", owner: "", stage: "", market: "", specialty: "" },
    historyRequest: null, historyError: null, selectedId: null, detail: null, detailId: null, resumeDetail: null, resumeReview: null, commandFeedback: null, connectionFeedback: null, proposal: null, reviewTarget: null, pending: null, writing: false, identityReady: false, trigger: null, drag: null, map: null };
  const live = resolveDealroomBoot(win.location).mode === "live";
  if (doc === globalThis.document) quickAddParty.forms = {
    activeRecord() {
      if (!$("leadDetail").open || !state.detailId) return null;
      const partyId = state.detail?.party_id;
      const actor = state.actor;
      const canSave = live && UUID.test(partyId ?? "") && state.identityReady && (actor === "joe" || actor === "dell");
      return { kind: "lead", id: partyId ?? state.detailId, label: $("detailTitle").textContent,
        ...(canSave ? { actor } : { disabledReason: live ? "Wait for the lead to load before adding to it." : "Lead saves are unavailable on this page." }) };
    },
    refresh() { void readDetail(state.detailId, { open: false }); },
  };
  const leadById = id => state.board?.leads.find(lead => lead.id === id && eligibleLead(lead));
  // Inquiries is another way to look at leads, so it sits with Board and List rather than after the count.
  $("leadView")?.after($("showInquiries"));
  const inquiries = mountLeadInquiries({
    trigger: $("showInquiries"),
    leadDialog: $("leadDetail"),
    request: sessionFetch,
    leadId: partyId => state.board?.leads.find(lead => lead.party_id === partyId && eligibleLead(lead))?.id,
    openLead: (id, trigger) => { void readDetail(id, { trigger, viewMode: "beside", updateUrl: true }); },
    refreshLeads: () => { void refresh(); },
  });
  const canEditLead = lead => hasLeadVersion(lead) && hasLeadVersion(leadById(lead.id));
  const reviewComplete = (lead, target, undoEventId) => (undoEventId ? lead.stage : normalizedStage(lead)) === target;
  const reviewAnswer = (actor, id, target, undoEventId) => privateTextDraft(win, actor, "lead-review", id, target, undoEventId);
  function clearReviewAnswer(pending) {
    if (pending.kind === "stage") reviewAnswer(pending.actor, pending.lead.id, pending.stage, pending.review.undo_event_id ?? null).write("");
  }
  function captureReviewDraft() {
    const draft = state.reviewTarget, input = $("stageQuestions").querySelector("textarea");
    if (draft && input) draft.answer = input.value;
    return draft;
  }
  const followUp = lead => state.quiet?.rows && quietFollowUp(state.quiet.rows, lead);
  function paintDetailFollowUp() {
    const lead = leadById(state.detailId);
    const row = lead && followUp(lead);
    const target = $("detailFollowUp");
    target.hidden = !row;
    if (!row) { target.textContent = ""; return; }
    const { last_contact_on: lastContact = row.basis === "last_contact" ? row.anchor_on : null } = row;
    const basis = lastContact ? `Last contact ${shortDate(lastContact, true)}.` : `No contact recorded. Added ${shortDate(row.anchor_on, true)}.`;
    target.textContent = `${basis} Follow-up due ${shortDate(row.due_on, true)}.`;
  }
  const outreachKeys = new Map();
  let outreach = null;
  const outreachMessage = id => outreach?.id === id
    ? outreach.pending ? "Opening Ask Doc…" : "Couldn’t open Ask Doc. Try again."
    : "";

  function reachOutButton(lead) {
    if (doc.documentElement.dataset.partnerSignIn !== "engine" || !UUID.test(lead.id)) return "";
    // Reach out stays neutral: no lead carries a ready draft yet, and orange is kept for a ready decision.
    return [el("button", { "class": "v2-btn v2-btn--secondary", "type": "button", "data-reach-out": lead.id, "aria-disabled": Boolean(outreach?.pending) }, "Reach out"), el("span", { "class": "outreach-status", "role": "status" }, outreachMessage(lead.id))];
  }

  function paintOutreach() {
    for (const button of doc.querySelectorAll("[data-reach-out]")) {
      button.setAttribute("aria-disabled", String(Boolean(outreach?.pending)));
      button.nextElementSibling.textContent = outreachMessage(button.dataset.reachOut);
    }
  }

  async function openOutreach(id) {
    if (!state.identityReady || outreach?.pending || state.detail?.id !== id) return;
    // A migrated lead's board address can differ from the party Doc reads.
    const party = state.detail.party_id ?? id;
    if (!UUID.test(party)) return;
    const actor = state.actor;
    const session = privateSession();
    if (!session) return;
    const attempt = { id, pending: true };
    outreach = attempt;
    paintOutreach();
    const idempotency_key = outreachKeys.get(party) ?? win.crypto.randomUUID();
    outreachKeys.set(party, idempotency_key);
    const signal = AbortSignal.timeout(12_000);
    try {
      const verified = await session.verify({ fresh: true, waitForBudget: true });
      if (verified.actor.slug !== actor || outreach !== attempt) throw new Error("Lead session changed");
      const response = await session.fetch(`/api/engine/doc/skill-sessions/lead/${party}/lead_outreach`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotency_key }), signal,
      }, { waitForBudget: true });
      if (!response.ok) throw new Error("Lead outreach unavailable");
      const result = await response.json();
      if (result?.skill !== "lead_outreach" || result.record?.ref?.kind !== "lead" ||
          result.record.ref.id !== party || typeof result.conversation_id !== "string" || !UUID.test(result.conversation_id))
        throw new Error("Outreach response does not match this lead");
      const current = await session.verify({ fresh: true, waitForBudget: true });
      if (outreach !== attempt || current.actor.slug !== actor || state.actor !== actor || !state.identityReady)
        throw new Error("Lead session changed");
      const query = new URLSearchParams({ chat: result.conversation_id });
      if (new URLSearchParams(win.location.search).get("mode") === "live") query.set("mode", "live");
      outreach = null;
      paintOutreach();
      if (state.detail?.id === id && (state.detail.party_id ?? id) === party)
        openDoc(`/doc-chats?${query}`, { label: leadTitle(state.detail) });
    } catch {
      if (outreach === attempt) {
        attempt.pending = false;
        paintOutreach();
      }
    }
  }

  const canSelectLead = lead => eligibleLead(lead) && !lead.owner && BOARD_STAGES.some(([stage]) => stage === normalizedStage(lead))
    && typeof lead.revision === "string" && Boolean(lead.revision) && UUID.test(lead.id);
  function selectionControl(lead) {
    return selectionOn && state.identityReady && canSelectLead(lead)
      ? el("label", { "class": "directory-select" },
        el("input", { "type": "checkbox", "id": `select-${lead.id}`, "data-select-lead": lead.id, "aria-label": `Select ${leadTitle(lead)}` }),
      ) : "";
  }
  // The v2 tag's markup, built on this page's document so a mounted test document works too.
  const badge = (label, status, id) => el("span", { "class": "v2-tag lead-badge", "data-status": status ?? null, "id": id ?? null },
    status ? el("span", { "class": "v2-status-glyph", "aria-hidden": "true" }) : "", label);
  // A state, not an action: an outlined tag that never reads as the filled Claim button.
  const unclaimedTag = id => el("span", { "class": "v2-tag lead-unclaimed", "id": id ?? null, "title": "Unclaimed" }, "Unclaimed");
  const leadStatus = (status, id) => status ? badge(status.label, status.tone, id) : "";
  const leadSource = lead => {
    const offer = inquiries.card(lead);
    if (offer) return [offer];
    const specialty = lead.specialty || lead.vertical, place = leadMarket(lead);
    return [specialty && el("span", { "class": "lead-specialty" }, specialty), specialty && place ? " " : "",
      place && el("span", { "class": "lead-place" }, place)].filter(Boolean);
  };
  function ownerMark(lead, id) {
    if (lead.owner) {
      const name = ownerName(lead.owner);
      return el("span", { "class": "lead-owner", "id": id ?? null }, el("span", { "class": "v2-avatar", "aria-hidden": "true" }, name.slice(0, 1)), el("span", { "class": "sr-only" }, name));
    }
    return claimButton(el, lead) || unclaimedTag(id);
  }
  function card(lead, attentionBadge) {
    const editable = hasLeadVersion(lead);
    const selected = lead.id === state.selectedId;
    const source = leadSource(lead);
    const owner = ownerMark(lead, `lead-owner-${lead.id}`);
    const status = leadStatus(attentionBadge, `lead-status-${lead.id}`);
    const select = selectionControl(lead);
    const tags = select || status ? el("div", { "class": "lead-tags" }, status, select) : "";
    const sourceId = `lead-source-${lead.id}`;
    // Claim has no ID and stays a separate control.
    const describedBy = [status && status.id, owner.id, source.length && sourceId].filter(Boolean).join(" ") || null;
    return el("article", { "class": `v2-card lead-card${selected ? " is-selected" : ""}`, "data-lead-id": lead.id, "data-shortcut-card": "", "draggable": editable, "data-status": attentionBadge?.tone === "danger" ? "danger" : null },
      tags,
      el("h3", { "class": "v2-card-title" },
        el("button", { "type": "button", "class": "lead-open", "data-open": lead.id, "data-shortcut-open": "", "aria-pressed": selected, "aria-describedby": describedBy },
          el("span", { "id": `lead-name-${lead.id}`, "data-lead-name": "" }, leadTitle(lead)))),
      el("div", { "class": "v2-card-meta" }, owner),
      source.length ? el("p", { "class": "lead-source", "id": sourceId }, ...source) : "",
      editable ? "" : el("p", { "class": "lead-source" }, readOnlyMessage),
    );
  }
  // As on a card, an unclaimed lead shows Claim or the Unclaimed tag, never both.
  function row(lead, attentionBadge, stageName = "") {
    const selected = lead.id === state.selectedId;
    const source = leadSource(lead);
    const claim = claimButton(el, lead);
    const status = leadStatus(attentionBadge, `lead-status-${lead.id}`);
    return el("li", { "class": "lead-row", "data-lead-id": lead.id, "data-shortcut-card": "" },
      status,
      el("button", { "type": "button", "class": `v2-row lead-open${selected ? " is-selected" : ""}`, "data-open": lead.id, "data-shortcut-open": "", "aria-pressed": selected, "aria-describedby": [status && status.id, `lead-meta-${lead.id}`].filter(Boolean).join(" ") },
        el("span", { "class": "v2-row-title", "data-lead-name": "" }, leadTitle(lead))),
      el("span", { "class": "v2-row-meta", "id": `lead-meta-${lead.id}` },
        ...[
          stageName ? el("span", { "class": "lead-row-stage" }, stageName) : "",
          lead.owner ? el("span", { "class": "lead-owner-name" }, ownerName(lead.owner)) : claim ? "" : unclaimedTag(),
          source.length ? el("span", { "class": "lead-source" }, ...source) : "",
        ].filter(Boolean).flatMap((part, index) => (index ? [" ", part] : [part]))),
      selectionControl(lead),
      claim,
    );
  }
  function focusIdentity(node) {
    const container = node?.closest?.("#leadBoard, #detailBody, #leadPaneActions, #marketCounts, #territoryMapFrame, #ownerScope, #leadChips");
    if (container) {
      for (const attr of ["data-reach-out", "data-select-lead", "data-claim", "data-not-fit", "data-undo", "data-link", "data-open", "data-lead-id", "data-market", "data-owner", "data-chip", "data-expand-stage", "data-map-lead", "data-map-marker"]) {
        if (node.hasAttribute(attr)) return { container: container.id, attr, value: node.getAttribute(attr), client: node.dataset.clientId };
      }
    }
    return node?.id ? { id: node.id } : null;
  }
  function restoreFocus(identity) {
    if (!identity) return;
    const node = identity.id ? $(identity.id) : [...$(identity.container).querySelectorAll(`[${identity.attr}]`)]
      .find(node => node.getAttribute(identity.attr) === identity.value && node.dataset.clientId === identity.client);
    (node || $(["detailBody", "leadPaneActions"].includes(identity.container) ? "closeDetail" : identity.container === "leadChips" ? "leadFilter" : "refreshBoard")).focus({ preventScroll: true });
  }
  function paintBoardStatus(shown, resultsReady) {
    const loading = !state.board && !state.readFailed;
    $("leadBoard").toggleAttribute("data-unavailable", !state.board && state.readFailed);
    const count = `${shown.length} ${shown.length === 1 ? "lead" : "leads"}`;
    const quietStatus = $("quietStatus");
    quietStatus.textContent = state.quiet?.error || (resultsReady && state.filters.quiet
      ? `Showing ${count} needing attention` : "");
    quietStatus.hidden = !quietStatus.textContent;
    $("leadCount").textContent = resultsReady ? count : loading ? "Loading leads…" : "";
    $("leadPaneToggle").disabled = !resultsReady || (!shown.length && !$("leadDetail").open);
    $("filterSummary").textContent = resultsReady ? `${shown.length} matching ${shown.length === 1 ? "lead" : "leads"}` : "";
    return loading;
  }

  function stageLane(shown, key, text) {
    const rows = shown.filter(({ lead }) => normalizedStage(lead) === key), expanded = expandedStages.has(key);
    const more = rows.length - LANE_LIMIT;
    return el("section", { "class": "v2-lane stage-column", "data-stage": key, "aria-labelledby": `lane-${key}`, ...(rows.length ? null : { "data-empty": "" }) },
      el("h2", { "class": "v2-lane-heading", "id": `lane-${key}` }, text, " ", el("span", { "class": "v2-count" }, rows.length)),
      el("div", { "class": "lead-stack", "id": `leads-${key}` },
        rows.length ? (expanded ? rows : rows.slice(0, LANE_LIMIT)).map(({ lead, attention }) => card(lead, attention.badge)) : el("p", { "class": "stage-empty" }, "No leads"),
        more > 0 ? el("button", { "class": "v2-btn v2-btn--ghost", "type": "button", "data-expand-stage": key, "aria-expanded": expanded, "aria-controls": `leads-${key}`, "aria-label": expanded ? `Show fewer ${text} leads` : `Show all ${rows.length} ${text} leads` },
          expanded ? "Show fewer" : `Show all ${rows.length}`) : "",
      ),
    );
  }
  // A phone keeps each stage to the board's five leads too, so the first screen reaches past New.
  function stageGroup(shown, key, text) {
    const rows = shown.filter(({ lead }) => normalizedStage(lead) === key), expanded = expandedStages.has(key);
    const more = phoneLeads?.matches && !state.filters.stage ? rows.length - LANE_LIMIT : 0;
    return rows.length ? el("section", { "class": "lead-group", "data-stage": key, "aria-labelledby": `group-${key}` },
      el("h2", { "class": "lead-group-heading", "id": `group-${key}` }, text, " ", el("span", { "class": "v2-count" }, rows.length)),
      el("ul", { "class": "lead-rows", "role": "list", "id": `leads-${key}` }, (more > 0 && !expanded ? rows.slice(0, LANE_LIMIT) : rows).map(({ lead, attention }) => row(lead, attention.badge))),
      more > 0 ? el("button", { "class": "v2-btn v2-btn--ghost lead-group-more", "type": "button", "data-expand-stage": key, "aria-expanded": expanded, "aria-controls": `leads-${key}`, "aria-label": expanded ? `Show fewer ${text} leads` : `Show all ${rows.length} ${text} leads` },
        expanded ? "Show fewer" : `Show all ${rows.length}`) : "",
    ) : "";
  }
  const listView = () => Boolean(group) || state.view === "list" || Boolean(state.filters.stage) || Boolean(phoneLeads?.matches);
  // The board's five lanes leave Nurture to List and the Stage filter, so the board counts only what it shows.
  const viewLeads = shown => (group || state.view === "list" || state.filters.stage)
    ? shown
    : shown.filter(lead => LANE_STAGES.some(([key]) => key === normalizedStage(lead)));

  const attentionFor = (lead, today) => leadAttention(lead, {
    quiet: followUp(lead), emailAcknowledged: emailAcknowledgements.get(lead.id) === "cleared",
    nextActionDay: toDay(lead.next_action_date), today,
  });

  function rankedRows(ordered) {
    return ordered.length ? el("ul", { "class": "lead-rows", "role": "list" }, ordered.map(({ lead, attention }) =>
      row(lead, attention.badge, stageLabel(normalizedStage(lead))))) : "";
  }

  function stageList(ordered) {
    if (state.filters.quiet) return rankedRows(ordered);
    const urgent = state.filters.stage ? [] : ordered.filter(({ attention }) => attention.urgent);
    const remaining = ordered.slice(urgent.length);
    return [rankedRows(urgent), ...FILTER_STAGES.map(([key, text]) => stageGroup(remaining, key, text))];
  }

  function paintBoardRows(shown, { loading, resultsReady }, attentionById) {
    const board = $("leadBoard");
    board.dataset.view = listView() ? "list" : "board";
    if (loading) {
      board.replaceChildren(fragment([el("span", { "class": "sr-only", "role": "status" }, "Loading leads…"), el("div", { "class": "stage-columns", "aria-hidden": "true" },
        LANE_STAGES.map(() => el("section", { "class": "v2-lane stage-column" },
            el("div", { "class": "v2-lane-heading" }, el("span", { "class": "skeleton-line" })),
            el("div", { "class": "lead-stack" }, skeletonCard(el), skeletonCard(el)),
          )),
      )]));
    } else if (!resultsReady) {
      board.replaceChildren();
    } else if (!shown.length && Object.values(state.filters).some(Boolean)) {
      board.replaceChildren(fragment(el("div", { "class": "filtered-empty" },
        el("p", null, "No leads match these filters."),
        el("button", { "id": "resetFilters", "class": "v2-btn v2-btn--secondary", "type": "button" }, "Reset filters"),
      )));
      $("resetFilters").addEventListener("click", () => {
        state.filters = { quiet: false, reachability: "", search: "", owner: "", stage: "", market: "", specialty: "" };
        $("leadSearch").value = "";
        render();
        $("leadSearch").focus({ preventScroll: true });
      });
    } else if (!shown.length && group) {
      board.replaceChildren(fragment(el("div", { "class": "filtered-empty" }, el("p", null, `No leads in ${groupLabels.get(group)}.`))));
    } else if (!shown.length) {
      board.replaceChildren(fragment(el("div", { "class": "filtered-empty" },
        el("p", null, "No active leads are on the board."),
        el("button", { "id": "refreshEmptyBoard", "class": "v2-btn v2-btn--secondary", "type": "button" }, "Refresh leads"),
      )));
      $("refreshEmptyBoard").addEventListener("click", () => refresh());
    } else {
      const ordered = shown.map(lead => ({ lead, attention: attentionById.get(lead.id) }))
        .sort(({ attention: a }, { attention: b }) => a.priority - b.priority || a.commitment.localeCompare(b.commitment));
      if (listView()) {
        board.replaceChildren(fragment(el("div", { "class": "lead-list" }, stageList(ordered))));
      } else {
        board.replaceChildren(fragment(el("div", { "class": "stage-columns" }, LANE_STAGES.map(([key, text]) => stageLane(ordered, key, text)))));
      }
    }
  }

  function bindLeadSelection(leads, shown) {
    if (selectionOn && state.identityReady && state.board) {
      selection ??= mountEngineDirectorySelection(selectionPanel, { dataset: "leads", request: sessionFetch, refresh: () => void refresh() });
      selection.bind(shown.flatMap(lead => {
        const control = $(`select-${lead.id}`);
        return control ? [{ control, record: { id: lead.id, revision: lead.revision, label: leadTitle(lead) } }] : [];
      }), leads.filter(lead => !canSelectLead(lead)).map(lead => lead.id));
      selectionHost.hidden = false;
    } else {
      selectionHost.hidden = true;
      selectionHost.querySelector("dialog[open]")?.close();
      selection?.bind([]);
    }
  }

  function keepVisibleLeadSelected(leads, shown) {
    if (!shown.some(lead => lead.id === state.selectedId)) state.selectedId = null;
    if (state.detailId && leads.some(lead => lead.id === state.detailId) && !shown.some(lead => lead.id === state.detailId)) {
      clearGuidance(); ++state.detailEpoch; state.detailId = null; state.detail = null; closeDetailSilently();
    }
  }

  function paintMarketFilters(cohort, owners, markets, specialties) {
    $("ownerScope").replaceChildren(fragment([["", "All"], ...owners.map(k => [k, ownerName(k)]), ["unclaimed", "Unclaimed"]].map(([key, text]) =>
      el("button", { "class": "v2-segment", "type": "button", "data-owner": key, "aria-pressed": state.filters.owner === key }, text))));
    const groups = marketCounts(cohort, state.filters, state.map?.locate, followUp);
    $("marketFilter").replaceChildren(fragment(options(el, markets.map(k => [k, k]), state.filters.market, "All markets")));
    $("specialtyFilter").replaceChildren(fragment(options(el, specialties.map(k => [k, k]), state.filters.specialty, "All specialties")));
    $("clearMarket").hidden = !state.filters.market;
    const marketsContent = groups.length
      ? groups.map(g => el("button", { "class": "v2-btn v2-btn--secondary", "type": "button", "data-market": g.key, "aria-pressed": g.key === state.filters.market },
          el("span", null, g.key), el("span", { "class": "v2-count" }, g.count)))
      : state.board ? [el("p", { class: "empty" }, "No leads in these markets")] : [];
    $("marketCounts").replaceChildren(...marketsContent);
    foldMarkets();
    state.map?.update(groups, state.selectedId);
  }

  // Chosen filters show as chips in the band; each one clears with its own remove button.
  function paintFilterChips() {
    const chosen = [
      ["group", groupLabels.get(group)],
      ["market", state.filters.market],
      ["specialty", state.filters.specialty],
      ["stage", state.filters.stage && stageLabel(state.filters.stage)],
      ["reachability", state.filters.reachability && (state.filters.reachability === "reachable" ? "Reachable" : "Research")],
    ].filter(([, label]) => label);
    $("leadChips").replaceChildren(fragment(chosen.map(([key, label]) => el("span", { "class": "v2-chip" }, label,
      el("button", { "type": "button", "data-chip": key, "aria-label": `Remove filter: ${label}` }, glyph("close"))))));
    $("leadFilter").setAttribute("aria-pressed", String(chosen.length > 0));
  }

  function paintBoardFreshness() {
    // The time states the snapshot on screen, as Deals does: a failed refresh
    // that keeps the board keeps its time beside the reconnecting line, and
    // only a failed read with nothing to show is "Unavailable".
    $("boardUpdated").textContent = state.board ? updatedLabel(state.board.generated_at, BUSINESS_TIME_ZONE) : state.readFailed ? "Unavailable" : "Updating…";
    $("boardUpdated").dateTime = state.board?.generated_at || "";
    $("searchUpdated").textContent = state.board?.last_search_at ? `New-lead search ${stamp(state.board.last_search_at)}` : "";
  }

  function render({ filterSelectedLead = false } = {}) {
    dismissCardQuickMenu($("leadBoard"));
    renderedQuiet = state.quiet;
    const focused = focusIdentity(doc.activeElement);
    const boardScroll = $("leadBoard").querySelector(".stage-columns")?.scrollLeft || 0;
    const laneScroll = new Map([...$("leadBoard").querySelectorAll(".stage-column[data-stage]")].map(node => [node.dataset.stage, node.scrollTop]));
    const leads = state.board?.leads || [];
    const owners = ownerOrder([...leads.filter(eligibleLead).map(l => l.owner),
      group && state.filters.owner !== "unclaimed" && state.filters.owner]);
    const markets = [...new Set([...leads.filter(eligibleLead).map(marketKey), group && state.filters.market].filter(Boolean))].sort();
    const specialties = [...new Set([...leads.filter(eligibleLead).map(specialtyKey), state.filters.specialty].filter(Boolean))].sort();
    if (state.board && state.filters.owner !== "unclaimed" && !owners.includes(state.filters.owner)) state.filters.owner = "";
    if (state.board && !markets.includes(state.filters.market)) state.filters.market = "";
    const today = businessDay();
    const attentionById = new Map(leads.map(lead => [lead.id, attentionFor(lead, today)]));
    const needsAttention = lead => attentionById.get(lead.id).needsAttention;
    const scoped = visibleLeads(leads, state.filters);
    const attention = scoped.filter(needsAttention);
    const matching = state.filters.quiet ? attention : scoped;
    const shown = viewLeads(matching);
    const quietReady = Boolean(state.quiet?.rows);
    const attentionCount = quietReady || attention.length ? viewLeads(attention).length : null;
    quietFilter.replaceChildren(el("span", { "class": "v2-status-glyph", "data-status": "warn", "aria-hidden": "true" }), "Needs attention", ...(attentionCount === null ? [] : [" ", el("span", { class: "v2-count" }, String(attentionCount))]));
    quietFilter.setAttribute("aria-label", attentionCount === null ? "Needs attention" : `Needs attention, ${attentionCount}`);
    quietFilter.setAttribute("aria-pressed", String(state.filters.quiet));
    quietFilter.disabled = attentionCount === null && !state.filters.quiet;
    // Reading the last signal can remove its row from Needs attention while the partner is still reading the lead.
    keepVisibleLeadSelected(leads, filterSelectedLead ? shown : viewLeads(scoped));
    paintDetailFollowUp();
    const cohort = state.filters.quiet ? leads.filter(needsAttention) : leads;
    const contactCohort = visibleLeads(cohort, { ...state.filters, reachability: "" });
    const hasReachability = classification => contactCohort.some(lead => leadReachability(lead) === classification);
    $("reachabilityFilter").value = state.filters.reachability;
    $("reachabilityFilter").parentElement.hidden = !state.filters.reachability &&
      !(hasReachability("reachable") && hasReachability("research"));
    if (state.identityReady) {
      setDocFilters(state.filters);
      if (state.board) publishDocRead("getWorkspace", { ...state.board, leads: matching });
    }
    const resultsReady = Boolean(state.board) && (!state.filters.quiet || quietReady || attention.length > 0);
    const loading = paintBoardStatus(shown, resultsReady);
    // Markets and the map count what the board shows, so the board's lanes leave Nurture out of them too.
    paintMarketFilters(viewLeads(cohort), owners, markets, specialties);
    const currentStage = state.filters.stage;
    const stageCount = stage => resultsReady ? ` · ${visibleLeads(cohort, { ...state.filters, stage }).length}` : "";
    $("stageFilter").replaceChildren(fragment(options(el,
      FILTER_STAGES.map(([key, label]) => [key, label + stageCount(key)]), currentStage, "All stages" + stageCount("")
    )));
    $("territoryMap").setAttribute("aria-busy", String(loading));
    paintBoardRows(shown, { loading, resultsReady }, attentionById);
    const nurture = matching.length - shown.length;
    $("showNurture").hidden = !resultsReady || !nurture;
    $("showNurture").textContent = `${nurture} in Nurture`;
    $("leadView").hidden = Boolean(group);
    for (const control of $("leadView").querySelectorAll("[data-lead-view]")) control.setAttribute("aria-pressed", String(control.dataset.leadView === state.view));
    paintFilterChips();

    bindLeadSelection(leads, shown);

    paintBoardFreshness();
    paintWriteControls();
    const columns = $("leadBoard").querySelector(".stage-columns");
    if (columns) columns.scrollLeft = boardScroll;
    for (const node of $("leadBoard").querySelectorAll(".stage-column[data-stage]")) node.scrollTop = laneScroll.get(node.dataset.stage) || 0;
    if (focused?.container) restoreFocus(focused);
  }
  function paintWriteControls() {
    const disabled = !state.identityReady || state.writing || Boolean(state.pending);
    const detailEditable = canEditLead(state.detail);
    for (const control of $("leadBoard").querySelectorAll("[data-claim]")) {
      control.disabled = disabled || !hasLeadVersion(leadById(control.dataset.claim));
    }
    for (const control of [...$("detailBody").querySelectorAll("[data-link], [data-undo], #detailStage"), ...$("leadPaneActions").querySelectorAll("[data-claim], [data-not-fit]")]) {
      control.disabled = disabled || !detailEditable;
    }
    const note = $("leadReadOnly");
    if (note) note.hidden = detailEditable;
    const activationForm = $("activateProspect");
    if (activationForm) {
      activationForm.elements.reason.disabled = !detailEditable;
      activationForm.querySelector("button").disabled = !state.identityReady || !detailEditable ||
        Boolean(engagement.get(state.detail?.prospect_client_id, state.actor)?.sending);
    }
    $("checkDetailPending").disabled = state.writing;
  }
  function paintCommandFeedback() {
    paintWriteControls();
    const box = $("leadBoardError");
    const pending = state.pending;
    $("leadDetailRecovery").hidden = !($("leadDetail").open && pending && pending.kind !== "stage" && pending.lead.id === state.detailId);
    const command = state.pending ? ["Confirmation pending ", el("button", { "type": "button", "class": "v2-btn v2-btn--secondary", "id": "checkPending" }, "Check outcome")] : state.commandFeedback;
    const engagements = engagement.values(state.actor).map(pending => [leadTitle(state.board?.leads.find(lead => lead.prospect_client_id === pending.request.client_id) || { name: "Prospect" }), ": Confirmation pending ", el("button", { "data-check-engagement": pending.request.client_id, ...(pending.sending ? { "disabled": "" } : null) }, "Check outcome")]);
    const leftOut = state.board?.left_out;
    const leftOutNote = leftOut ? `${leftOut} ${leftOut === 1 ? "lead" : "leads"} couldn't be shown` : "";
    box.hidden = !state.pending && !engagements.length && !state.commandFeedback && !state.connectionFeedback && !leftOut;
    box.replaceChildren(fragment([command, ...engagements, state.connectionFeedback, leftOutNote].filter(Boolean).flatMap((item, index) => [index ? " · " : "", item])));
    if (!state.actor && state.connectionFeedback === "Sign-in required") box.append(fragment([" · ", el("a", { "href": `/auth/login?return_to=${encodeURIComponent(win.location.pathname + win.location.search)}` }, "Sign in")]));
    if (state.readFailed && state.connectionFeedback && state.connectionFeedback !== "Sign-in required") {
      box.append(fragment([" ", el("button", { "type": "button", "class": "v2-btn v2-btn--secondary", "id": "retryLeadRead" }, "Retry")]));
      $("retryLeadRead").addEventListener("click", () => auto.refresh());
    }
    $("checkPending")?.addEventListener("click", executePending);
    for (const button of box.querySelectorAll("[data-check-engagement]")) button.addEventListener("click", () => executeEngagement(engagement.get(button.dataset.checkEngagement, state.actor)?.request));
    const form = $("activateProspect"), activation = engagement.get(state.detail?.prospect_client_id, state.actor);
    if (form) {
      form.elements.reason.readOnly = Boolean(activation);
      if (activation) form.elements.reason.value = activation.request.reason;
      form.querySelector("button").textContent = activation ? "Check outcome" : "Mark active";
    }
    if (state.pending && $("stageDialog").open) {
      $("saveStage").textContent = "Check outcome"; $("saveStage").disabled = state.writing;
      for (const input of $("stageQuestions").querySelectorAll("textarea")) input.disabled = true;
    }
  }
  function clearPrivateView() {
    inquiries.clear();
    reopenLastRecord?.clear();
    clearSelection();
    clearPrivateTextDrafts(win, state.actor);
    sharedNote = null;
    emailAcknowledgements.clear();
    outreachKeys.clear(); outreach = null;
    clearGuidance();
    clearQuiet();
    expandedStages.clear();
    pageDocContext?.clear();
    state.historyRequest = null; state.historyError = null;
    state.selectedId = null; state.commandFeedback = null; state.connectionFeedback = null; state.board = null; state.detailId = null; state.detail = null; state.proposal = null; state.reviewTarget = null; state.resumeReview = null; state.resumeDetail = null; state.pending = null;
    state.filters = { quiet: false, reachability: "", search: "", owner: "", stage: "", market: "", specialty: "" }; state.trigger = null; state.drag = null;
    $("leadSearch").value = ""; $("detailTitle").textContent = ""; $("stageTitle").textContent = "";
    $("stageError").textContent = ""; $("moveAnnouncement").textContent = ""; $("saveStage").disabled = true;
    ++state.detailEpoch; ++state.reviewEpoch; closeDetailSilently(); $("stageDialog").close();
    $("detailBody").replaceChildren(); $("stageContext").replaceChildren(); $("stageQuestions").replaceChildren();
    render();
  }
  function authorizationFailure(error) {
    if (!["unauthorized", "not_authenticated", "forbidden"].includes(error.code) && ![401, 403].includes(error.status)) return false;
    ++state.epoch; state.readFailed = true; state.identityReady = false; clearPrivateView(); state.actor = null;
    $("leadBoard").setAttribute("aria-busy", "false");
    state.connectionFeedback = "Sign-in required";
    paintCommandFeedback();
    return true;
  }
  // Resolves false when the read failed for a reason other than sign-in, so
  // background refresh retries soon; a superseded read resolves undefined.
  const sessionDenied = error => ["unauthorized", "not_authenticated"].includes(error?.code) || [401, 403].includes(error?.status);
  function reportLeadFailure(operation, error) {
    if (disposed || sessionDenied(error) || error?.name === "AbortError") return;
    console.warn("Lead operation failed", { operation, name: error?.name });
  }
  function clearQuiet() {
    ++state.quietEpoch;
    state.quiet = null;
  }
  function startQuietRead(boardEpoch) {
    if (quietFilter.hidden) return;
    const epoch = ++state.quietEpoch;
    const current = () => epoch === state.quietEpoch && boardEpoch === state.epoch;
    const paint = () => {
      if (state.board && $("leadBoard").getAttribute("aria-busy") === "false" && !state.drag) render();
    };
    client.getQuietFollowUps().then(payload => {
      if (!current()) return;
      state.quiet = { rows: quietLeadIndex(payload.proposals) };
      paint();
    }, error => {
      if (!current() || (sessionDenied(error) && authorizationFailure(error))) return;
      state.quiet = { error: "Quiet leads unavailable. Refresh to try again." };
      paint();
    });
  }
  function openLinkedLead(lead, resolvedDetail) {
    linkedLeadId = lead.id;
    return readDetail(lead.id, { resolvedDetail, linkedEmail: params.get("email"), viewMode: initialRoute?.mode ?? "native" });
  }
  async function openRequestedLead() {
    if (state.openedRequestedLead || !state.board || !leadRef) return;
    const ref = leadRef;
    state.openedRequestedLead = true;
    const lead = state.board.leads.find(row => row.registry_ref === ref || row.id === ref);
    if (lead) {
      if (eligibleLead(lead)) void openLinkedLead(lead);
      return;
    }
    if (initialRoute && (initialRoute.mode === "beside" || initialRoute.mode === "page")) {
      void readDetail(ref, { viewMode: initialRoute.mode, allowMissing: true });
      return;
    }
    if (!UUID.test(ref)) return;
    const { actor, detailEpoch } = state;
    try {
      const { detail } = await client.getLeadDetail({ id: ref });
      if (detailEpoch !== state.detailEpoch || actor !== state.actor || !state.identityReady || !detail?.party_id) return;
      // The engine echoes the requested UUID; party_id identifies the board record.
      const row = state.board?.leads.find(lead => lead.party_id === detail.party_id && eligibleLead(lead));
      if (row && eligibleLead(detail)) void openLinkedLead(row, { ...detail, id: row.id });
    } catch (error) {
      if (detailEpoch === state.detailEpoch && actor === state.actor) authorizationFailure(error);
    }
  }
  function reconcilePendingLead(leads) {
    if (state.pending) {
      const current = leads.find(l => l.id === state.pending.lead.id);
      const move = current?.last_stage_move;
      if ((state.pending.kind === "link" && current?.client_id === state.pending.clientId) ||
          (state.pending.kind === "stage" && move?.idempotency_key === state.pending.key) ||
          (state.pending.kind === "claim" && current?.owner === state.pending.actor)) {
        clearReviewAnswer(state.pending);
        state.pending = null; state.commandFeedback = null; $("stageDialog").close();
      }
    }
  }

  function restoreStageReview() {
    const resumeReview = state.resumeReview;
    state.resumeReview = null;
    if (resumeReview?.actor === state.actor && !state.pending) {
      return openReview(resumeReview.id, resumeReview.target, { undoEventId: resumeReview.undoEventId, draft: resumeReview });
    }
    if (!resumeReview && state.reviewTarget && $("stageDialog").open && !state.writing && !state.pending) {
      const { id, target, undoEventId } = state.reviewTarget, current = leadById(id);
      if (!hasLeadVersion(current) || reviewComplete(current, target, undoEventId)) $("stageDialog").close();
      else return openReview(id, target, { updating: true, undoEventId });
    }
  }

  async function refreshOpenLead(epoch, detailFocus) {
    const detailEpoch = state.detailEpoch, dialog = $("leadDetail");
    const history = state.historyRequest;
    if (history?.epoch === detailEpoch) await history.done;
    if (epoch !== state.epoch) return;
    if (detailEpoch === state.detailEpoch && dialog.open) {
      await readDetail(state.detailId, { open: false });
      if (dialog.open && detailFocus?.container === "detailBody" && detailFocus.value === state.detailId &&
          (doc.activeElement === doc.body || doc.activeElement === dialog)) restoreFocus(detailFocus);
    }
    await openRequestedLead();
    return true;
  }

  function clearMissingLead(leads) {
    if (group || leads.some(lead => lead.id === state.detailId)) {
      if (group) {
        clearGuidance(); ++state.detailEpoch; state.detailId = null;
        if (parseLeadRoute(win.location.search)) setLeadUrl(null, null, { replace: true });
      }
      state.detail = null; closeDetailSilently();
      return;
    }
    clearGuidance(); state.detail = null; ++state.detailEpoch;
    $("detailTitle").textContent = "Lead unavailable";
    $("detailBody").replaceChildren(fragment(el("p", { "class": "empty" }, "Unavailable")));
  }

  function applyLeadWorkspace(response) {
    const next = validateLeadWorkspace(response);
    const leads = next.leads.map(lead => {
      try { parseReachability(lead.reachability); }
      catch (error) {
        if (error?.code !== "invalid_projection") throw error;
        return { ...lead, reachability: null };
      }
      return lead;
    });
    state.connectionFeedback = null;
    state.readFailed = false; state.board = { ...next, leads };
    void inquiries.refresh();
    for (const lead of leads) engagement.confirm({ client_id: lead.prospect_client_id,
      status: lead.prospect_engagement_status, version: lead.prospect_client_version }, state.actor);
    reconcilePendingLead(leads);
    render();
    paintCommandFeedback();
    return leads;
  }

  function showLeadRefreshFailure(error) {
    state.readFailed = true;
    if (authorizationFailure(error)) return;
    // A refused verification/read cannot leave the previous private snapshot visible, nor a board read that ran beside it.
    if (!state.identityReady) { state.board = null; pageDocContext?.clear(); }
    state.identityReady = false; state.detail = null; state.detailId = null;
    ++state.detailEpoch; state.trigger = null;
    clearGuidance(); closeDetailSilently(); $("detailTitle").textContent = ""; $("detailBody").replaceChildren();
    render();
    state.connectionFeedback = error.code === "invalid_projection" ? `Leads couldn't be loaded.${state.board ? " Showing the last update." : ""}` : state.board ? "Connection interrupted · Source stale · reconnecting…" : "Connection interrupted · reconnecting…";
    paintCommandFeedback();
    return false;
  }

  function readResumableLead() {
    const resume = state.resumeDetail;
    if (resume && (resume.actor !== state.actor || !leadById(resume.id))) state.resumeDetail = null;
    return state.resumeDetail;
  }

  function finishLeadRefresh(epoch) {
    if (epoch === state.epoch) {
      $("leadBoard").setAttribute("aria-busy", "false");
      if (state.board && state.identityReady && renderedQuiet !== state.quiet && !state.drag) render();
    }
    paintWriteControls();
  }

  async function refresh() {
    if (disposed) return false;
    const detailFocus = focusIdentity(doc.activeElement);
    pageDocContext?.clear();
    const epoch = ++state.epoch;
    startQuietRead(epoch);
    state.identityReady = false;
    paintWriteControls();
    $("leadBoard").setAttribute("aria-busy", "true");
    // The board read rides the same session cookie, so it starts beside the identity check; nothing renders until both agree.
    const workspace = client.getWorkspace(group).then(response => ({ response }), error => ({ error }));
    try {
      const actor = await client.getActor();
      if (epoch !== state.epoch) return;
      if (!actor) throw Object.assign(new Error("Sign-in required"), { code: "unauthorized" });
      if (state.actor && actor !== state.actor) { clearPrivateView(); startQuietRead(epoch); }
      state.actor = actor;
      state.identityReady = true;
      const response = await observeDocRead("getWorkspace", [], async () => {
        const result = await workspace;
        if ("error" in result) throw result.error;
        return result.response;
      });
      if (epoch !== state.epoch) return;
      const leads = applyLeadWorkspace(response);
      const review = restoreStageReview();
      if (review) await review;
      const resumeDetail = readResumableLead();
      if (state.resumeDetail) await readDetail(resumeDetail.id, { intent: resumeDetail });
      else if (state.detailId && $("leadDetail").open) {
        if (leadById(state.detailId)) return await refreshOpenLead(epoch, detailFocus);
        clearMissingLead(leads);
      }
      await openRequestedLead();
      return true;
    } catch (error) {
      if (epoch !== state.epoch) return;
      return showLeadRefreshFailure(error);
    } finally {
      finishLeadRefresh(epoch);
    }
  }
  function loadGroup(nextGroup) {
    group = nextGroup;
    state.board = null;
    state.readFailed = false;
    const loaded = refresh();
    render();
    return loaded;
  }
  function historySummary(detail, kind) {
    const page = detail[`${kind}_page`];
    if (!page) return el("p", null, "History counts unavailable");
    const count = detail[kind].length;
    const entries = kind === "correspondence" ? "captured entries" : "stage changes";
    const counts = el("p", null, "Showing ", count, " of ", page.total, " ", entries, page.has_more ? ". Newest entries first." : ".");
    if (!page.has_more) return counts;
    const unavailable = state.historyError?.kind === kind ? el("p", { "role": "status" }, "Older entries unavailable. Try again.") : "";
    const label = state.historyRequest?.kind === kind ? "Loading…" : kind === "correspondence" ? "Load older correspondence" : "Load older stage changes";
    return [counts, unavailable, el("button", { "type": "button", "id": `load-${kind}`, "data-load-history": kind, ...(state.historyRequest ? { "disabled": "" } : null) },
      label,
    )];
  }
  function docResults(results) {
    if (!Array.isArray(results)) return "";
    const entries = results.filter(entry => entry && typeof entry.text === "string" &&
      typeof entry.job_id === "string" && /^[0-9a-f-]{36}$/i.test(entry.job_id) &&
      entry.href === `/api/engine/doc/child-jobs/${entry.job_id}`);
    if (!entries.length) return "";
    return el("section", { "class": "detail-panel lead-doc", "aria-label": "Doc results" },
      el("h3", null, "Doc results"),
      el("ul", { "class": "lead-doc-results" },
        entries.map(({ job_id, text }) =>
      el("li", null, el("p", null, text), el("a", { "href": `/doc-chats?job=${job_id}` }, "Open in Doc chat"))),
      ),
    );
  }


  let sharedNote;
  let leadSinceLastVisit = null;
  let leadSinceLastVisitGen = 0;
  function disposeLeadSinceLastVisit() {
    ++leadSinceLastVisitGen;
    leadSinceLastVisit?.handle?.dispose();
    leadSinceLastVisit = null;
    const host = $("leadSinceLastVisit");
    if (host) {
      host.replaceChildren();
      host.hidden = true;
    }
  }
  function syncLeadSinceLastVisit(detail) {
    const host = $("leadSinceLastVisit");
    const partyId = detail?.party_id;
    const open = Boolean($("leadDetail")?.open);
    if (!host || !open || doc.documentElement.dataset.partnerSignIn !== "engine" || !UUID.test(partyId ?? "")) {
      disposeLeadSinceLastVisit();
      return;
    }
    const mode = detailMode === "page" ? "overview" : "beside";
    if (leadSinceLastVisit?.id === partyId) {
      leadSinceLastVisit.handle?.update({ mode, visible: open });
      return;
    }
    disposeLeadSinceLastVisit();
    const gen = ++leadSinceLastVisitGen;
    leadSinceLastVisit = { id: partyId, handle: null };
    void import("./ui-since-last-visit.generated.js").then(({ mountSinceLastVisit }) => {
      if (gen !== leadSinceLastVisitGen || !$("leadDetail")?.open || state.detail?.party_id !== partyId) return;
      host.hidden = false;
      leadSinceLastVisit = {
        id: partyId,
        handle: mountSinceLastVisit(host, {
          recordKind: "lead",
          recordId: partyId,
          mode,
          visible: Boolean($("leadDetail")?.open),
          request: sessionFetch,
        }),
      };
    }).catch(error => {
      if (gen !== leadSinceLastVisitGen) return;
      host.hidden = true;
      reportLeadFailure("open visit history", error);
    });
  }
  win.addEventListener("doctorcre-session-invalidated", disposeLeadSinceLastVisit);
  function leadContactPanel(detail) {
    const fields = [
      ["Owner", ownerName(detail.owner_label || detail.owner)],
      ["Phone", detail.phone && el("a", { "href": `tel:${detail.phone}` }, phoneLabel(detail.phone))],
      ["Email", detail.email && el("a", { "href": `mailto:${detail.email}` }, detail.email)],
      ["Market", leadMarket(detail)],
      ["Vertical", detail.specialty || detail.vertical],
    ];
    return el("section", { "class": "detail-panel" },
  el("h3", null, "Contact"),
  el("dl", null, fields.filter(([, value]) => value).map(([label, value]) => [el("dt", null, label), el("dd", null, value)])),
);
  }

  function leadReasonPanel(reason) {
    if (reason.confidence === "unknown") return "";
    const evidence = reason.evidence;
    const evidenceLabel = evidence.kind === "segment" ? "Recorded segment" : "Estimated lease date";
    const value = evidence.kind === "segment" ? evidence.value
      : el("time", { "datetime": evidence.date }, shortDate(evidence.date, true));
    return el("section", { "class": "detail-panel" },
      el("h3", null, reason.label),
      el("dl", evidence.kind === "lease_estimate" ? { "class": "plan-window" } : null,
        el("dt", null, evidenceLabel), el("dd", null, value),
        evidence.kind === "lease_estimate" && evidence.confidence
          ? [el("dt", null, "Estimate confidence"), el("dd", null, evidence.confidence)] : ""),
    );
  }

  function leadNotes(detail) {
    const plans = (detail.plans ?? detail.notes ?? "").split(/\n\s*\n/)
      .map(text => withoutRecordCodes(text.replace(/\bT\d+\s+(?:open|closed)\b[.]?/gi, ""))).filter(Boolean);
    const notes = Array.isArray(detail.note_entries) ? detail.note_entries : [];
    // The engine's Plans text is a cleaned copy of the newest note with a summary.
    const latestNote = notes.find(({ summary }) => typeof summary === "string");
    const [plan, ...planDetails] = latestNote ? [] : plans;
    const noteHistory = notes.length ? el("ol", { "class": "correspondence lead-notes" },
      notes.map(note => {
      const linked = detail.id === linkedLeadId && note.id === activityId;
      const text = note === latestNote && plans.length ? plans.join("\n\n") : note.summary;
      return el("li", { ...(linked ? { "id": `lead-note-${note.id}`, "data-linked-entry": "", "tabindex": "-1" } : null) },
          el("time", { "datetime": note.occurred_at }, stamp(note.occurred_at)),
          note.author_name ? el("small", null, " · ", note.author_name) : "",
          "\n        ",
          el("div", { "class": "original-entry" }, linkedRecordNodes(doc, text, detail.record_links)),
        );
    }),
    ) : "";
    return { plan, planDetails, noteHistory, notes };
  }

  function linkedLeadStep(detail) {
    const linkedStep = detail.focused_step;
    const stepOrigin = stepOriginLabel(linkedStep);
    const linkedRepeat = repeatMark(linkedStep?.repeat_cadence);
    return linkedStep ? el("section", { "class": "detail-panel" },
      el("h3", null, linkedStep.status === "done" ? "Completed step" : "Next step"),
      el("p", { "id": "lead-linked-step", "class": "original-entry", "data-linked-entry": "", "tabindex": "-1" },
        linkedStep.what,
        stepOrigin ? el("small", null, " · ", stepOrigin) : "",
        linkedRepeat ? el("small", null, " · ", linkedRepeat) : "",
      ),
    ) : "";
  }

  function leadPlansPanel(detail, plan, planDetails, leaseDate) {
    return plan || leaseDate ? el("section", { "class": "detail-panel" },
  el("h3", null, "Plans"),
  plan ? el("p", null, linkedRecordNodes(doc, plan, detail.record_links)) : "",
  planDetails.length ? el("details", { "class": "plan-details", "data-entry-key": "plans" },
    el("summary", null, "More about these plans"),
    el("div", { "class": "original-entry" }, linkedRecordNodes(doc, planDetails.join("\n\n"), detail.record_links)),
  ) : "",
  leaseDate ? el("dl", { "class": "plan-window" },
    el("dt", null, "Estimated lease date"),
    el("dd", null, el("time", { "datetime": leaseDate }, shortDate(leaseDate, true))),
  ) : "",
) : "";
  }

  function leadSourceEmail(detail) {
    const source = detail.source_email;
    const sourceExcerpt = source && summary(source.summary?.trim() || source.detail?.trim());
    return source ? el("section", { "class": "detail-panel" },
      el("h3", null, "Source email"),
      el("time", null, stamp(source.occurred_at)),
      sourceExcerpt ? el("p", null, sourceExcerpt) : "",
      source.detail?.trim() ? el("details", { "data-entry-key": "source-email" },
        el("summary", null, "Details"),
        el("div", { "class": "original-entry" }, source.detail),
      ) : "",
    ) : "";
  }

  function correspondenceRow(entry, detail) {
    const mail = isEmailActivity(entry.kind);
    const line = mail ? emailActivity({
      summary: entry.summary,
      contacts: [{ name: detail.name ?? detail.doctor_name, email: detail.email, role: "lead" }],
    }) : entry.summary;
    return el("li", null,
      el("p", null, summary(line), " ", el("time", { datetime: entry.occurred_at }, recentDay(entry.occurred_at))),
      entry.kind === "email" ? filedSendOutcome(doc, entry.send_outcome, entry.id) : "",
      el("details", { "data-entry-key": entry.id },
        el("summary", null, "Details"),
        el("time", { datetime: entry.occurred_at }, stamp(entry.occurred_at)),
        mail && entry.detail && entry.summary ? el("p", null, entry.summary) : "",
        el("div", { "class": "original-entry" }, entry.detail || entry.summary),
      ),
    );
  }

  function leadHistoryPanels(detail) {
    return el("div", { "class": "detail-columns" },
      el("section", { "class": "detail-panel" },
        el("h3", null, "Captured correspondence"),
        el("p", null, "Other communication may not have been captured."),
        historySummary(detail, "correspondence"),
        el("ol", { "class": "correspondence" },
          detail.correspondence?.length ? detail.correspondence.map(entry => correspondenceRow(entry, detail)) : el("li", { "class": "empty" }, "No captured correspondence"),
        ),
      ),
      el("section", { "class": "detail-panel" },
        el("h3", null, "Stage history"),
        historySummary(detail, "stage_history"),
        el("ol", { "class": "history" },
          detail.stage_history?.length ? detail.stage_history.map(entry => el("li", null,
              el("time", null, stamp(entry.occurred_at)),
              stageLabel(entry.prior_stage),
              " → ",
              stageLabel(entry.stage),
              entry.reason ? [el("br", null), el("small", null, summary(entry.reason))] : "",
            )) : el("li", { "class": "empty" }, "No stage changes"),
        ),
      ),
    );
  }

  function mountDetailNotes(detail, stepHost) {
    const stepSlot = $("detailBody").querySelector("[data-step-slot]");
    if (stepSlot) {
      if (stepHost?.dataset.partyStep === detail.party_id) stepSlot.replaceWith(stepHost);
      else mountPartyStep(stepSlot, detail.party_id, formatCalendarDate);
    }
    const noteForm = $("detailBody").querySelector("form.activity-note");
    if (noteForm) {
      if (sharedNote?.detailId !== detail.id || sharedNote.actor !== state.actor) {
        const { id } = detail;
        sharedNote = { detailId: id, actor: state.actor, ...createSharedNote(
          { kind: "lead", id: detail.party_id }, state.actor,
          () => { if ($("leadDetail").open && state.detailId === id) void readDetail(id, { open: false }); },
        ) };
      }
      sharedNote.mount(noteForm);
    }
  }

  function bindDetailControls(detail) {
    for (const button of $("detailBody").querySelectorAll("[data-load-history]")) button.addEventListener("click", () => loadHistory(button.dataset.loadHistory));
    $("detailStage").addEventListener("change", event => openReview(detail.id, event.target.value));
    $("activateProspect")?.addEventListener("submit", event => {
      event.preventDefault();
      const reason = event.currentTarget.elements.reason.value.trim();
      if (reason) command({kind:"engagement",lead:detail,reason});
    });
  }

  function mountDetailGuidance(detail, becameDeal, selectedKind, selectedAttention) {
    researchSubject = detail.id;
    researchKind = detail.research?.evidence.some(item => item.kind === selectedKind) ? selectedKind : '';
    researchAttention = selectedAttention;
    researchView = mountLeadResearch($("leadResearch"), detail.research, researchKind, kind => { researchKind = kind; }, { attention: researchAttention, onAttention: attention => { researchAttention = attention; } });
    if (!becameDeal || detail.do_not_contact || detail.suppressed) guidance = mountLeadGuidance($("leadGuidance"), detail);
  }

  function restoreDetailView({ expanded, focusedId, focusedEntry, focusedAction, scroll }) {
    for (const node of $("detailBody").querySelectorAll("details")) node.open = expanded.has(node.dataset.entryKey);
    const focused = focusedId ? $(focusedId) : [...$("detailBody").querySelectorAll("details")]
      .find(node => node.dataset.entryKey === focusedEntry)?.querySelector("summary");
    if (focusedAction?.container === "detailBody") restoreFocus(focusedAction);
    else focused?.focus({ preventScroll: true });
    paneBody().scrollTop = scroll;
  }

  // Stage, score and the actions available now share one bar at the top of the lead.
  function leadCommandBar(detail, move, undo) {
    return el("section", { "class": "detail-summary" },
      el("label", { "class": "detail-stage" },
        "Stage",
        el("select", { "id": "detailStage", "class": "v2-field" },
          FILTER_STAGES.filter(([key]) => key !== "do_not_contact").map(([key,text]) => el("option", { "value": key, ...(normalizedStage(detail) === key ? { "selected": "" } : null) }, text)),
        ),
      ),
      detail.score == null ? "" : el("div", { "class": "detail-score-box" },
        el("h3", null, "Lead score"),
        el("div", { "class": "detail-score" }, Math.round(Number(detail.score)), el("span", null, "/ 100")),
      ),
      leadDetailActions(detail, move, undo),
    );
  }

  // The location picture is drawn once per lead and market and kept across repaints.
  let leadLocation = null;
  function mountLeadLocation(detail) {
    const slot = $("detailBody").querySelector("[data-lead-location]");
    const key = [detail.id, detail.city, detail.state, detail.market?.name].join("|");
    if (slot && leadLocation?.key === key) { slot.replaceWith(leadLocation.node); return; }
    leadLocation?.observer?.disconnect();
    leadLocation = slot ? { key, node: slot } : null;
    if (!slot) return;
    const body = slot.querySelector(".lead-location-body");
    const draw = () => locationFactory(body, detail).catch(() => {
      body.replaceChildren(fragment(el("p", { "class": "empty" }, "Map unavailable")));
      if (leadLocation?.node === slot) leadLocation = null;
    });
    // The picture reads its map data once half of it is on screen, so a phone that opens a lead to call never pays for it.
    const Observer = doc.defaultView?.IntersectionObserver;
    if (!Observer) return void draw();
    leadLocation.observer = new Observer((entries, observer) => {
      if (!entries.some(entry => entry.intersectionRatio >= 0.5)) return;
      observer.disconnect();
      draw();
    }, { threshold: 0.5 });
    leadLocation.observer.observe(body);
  }

  function leadDetailActions(detail, move, undo) {
    return el("div", { "class": "detail-actions" },
      move ? el("p", { "class": "auto-move" },
        "Moved automatically: ",
        move.reason || "stage updated",
        " ",
        shortDate(move.evidence_date || move.occurred_at, !!move.evidence_date),
        undo ? el("button", { "class": "v2-btn v2-btn--ghost", "type": "button", "data-undo": detail.id }, "Undo") : "",
      ) : "",
      detail.possible_clients.map(match => el("button", { "class": "v2-btn v2-btn--secondary client-hint", "type": "button", "data-link": detail.id, "data-client-id": match.client_id }, "Link to client ", match.name)),
    );
  }
  // The pane's one action bar: what a partner does with this lead now.
  function paintPaneActions(detail) {
    const open = detail && normalizedStage(detail) !== "archived";
    $("leadPaneActions").replaceChildren(fragment(detail ? [
      reachOutButton(detail),
      claimButton(el, detail),
      turnIntoDealLink(el, detail),
      open ? el("button", { "class": "v2-btn v2-btn--quiet", "type": "button", "data-not-fit": detail.id }, "Not a fit") : "",
    ] : []));
  }
  function paintPaneDoc(detail) {
    const lead = detail?.party_id ?? detail?.id;
    $("leadPaneDoc").replaceChildren(fragment(detail ? [
      docResults(detail.doc_results),
      el("a", { "class": "v2-btn v2-btn--secondary", "href": `/doc-chats?${new URLSearchParams({ lead })}` }, "Ask Doc about this lead"),
    ] : []));
  }

  function paintDetail(detail, intent = null) {
    const active = doc.activeElement;
    const focusedEntry = active?.matches("summary") ? active.closest("#detailBody details")?.dataset.entryKey : null;
    const focusedId = $("detailBody").contains(active) ? active.id : null;
    const focusedAction = focusIdentity(active);
    const expanded = new Set(intent?.expanded ?? [...$("detailBody").querySelectorAll("details[open]")].map(node => node.dataset.entryKey));
    const scroll = intent?.scroll ?? paneBody().scrollTop;
    $("detailTitle").textContent = leadTitle(detail);
    $("detailEyebrow").textContent = stageLabel(normalizedStage(detail));
    const contact = leadContactPanel(detail);
    const { plan, planDetails, noteHistory, notes } = leadNotes(detail);
    const addNote = sharedNotesOn(doc) && UUID.test(detail.party_id ?? "");
    const stepHost = $("detailBody").querySelector("[data-party-step]");
    const leaseDate = toDay(detail.est_lease_event);
    const { reason } = attentionFor(detail, businessDay());
    const planLeaseDate = reason.evidence?.kind === "lease_estimate" ? null : leaseDate;
    const lastArchive = detail.stage_history.find(entry => entry.stage === "archived");
    const becameDeal = normalizedStage(detail) === "archived" && lastArchive?.reason === "became a deal in the old system";
    const move = automaticMove(detail), undo = undoReview(detail);
    const selectedKind = researchSubject === detail.id ? researchKind : '';
    const selectedAttention = researchSubject === detail.id ? researchAttention : '';
    clearGuidance();
    $("detailBody").replaceChildren(fragment([
      leadCommandBar(detail, move, undo),
      becameDeal ? el("p", { "class": "detail-archive-reason" }, "Became a deal.") : "",
      el("p", { "id": "leadReadOnly", "hidden": "" }, readOnlyMessage),
      linkedLeadStep(detail),
      addNote ? el("section", { "class": "detail-panel", "data-step-slot": "" }) : "",
      el("div", { "class": "detail-overview" },
        contact,
        leadReasonPanel(reason),
        leadPlansPanel(detail, plan, planDetails, planLeaseDate),
        leadMarket(detail) ? el("section", { "class": "detail-panel lead-location", "data-lead-location": "" }, el("h3", null, "Where"), el("div", { "class": "lead-location-body" })) : "",
      ),
      leadSourceEmail(detail), renderTiming(doc, detail.opportunity_timing, true, !!leaseDate),
      el("div", { "id": "leadGuidance" }), el("div", { "id": "leadResearch" }),
      addNote || noteHistory ? el("section", { "class": "detail-panel" },
        el("h3", null, notes.length ? "Shared notes" : "Shared note"),
        addNote ? sharedNoteForm(doc) : "",
        noteHistory,
      ) : "",
      !dealsSaveToEngine(doc) && detail.prospect_client_id && detail.prospect_engagement_status === "inactive" ? el("form", { "id": "activateProspect" },
        el("label", null, "Reason", el("input", { "name": "reason", "maxlength": "1000", "required": "" })),
        el("button", { "type": "submit" }, "Mark active"),
      ) : "",
      inquiries.detail(detail), leadHistoryPanels(detail)]));
    paintPaneActions(detail);
    paintPaneDoc(detail);
    mountLeadLocation(detail);
    mountDetailNotes(detail, stepHost);
    mountDetailGuidance(detail, becameDeal, selectedKind, selectedAttention);
    bindDetailControls(detail);
    restoreDetailView({ expanded, focusedId, focusedEntry, focusedAction, scroll });
    syncLeadSinceLastVisit(detail);
    paintCommandFeedback();
  }
  function appendHistory(detail, nextDetail, kind) {
    const page = detail[`${kind}_page`], next = nextDetail[`${kind}_page`];
    if (!next || (next.has_more && JSON.stringify(next.next_cursor) === JSON.stringify(page.next_cursor))) throw new Error("History did not advance");
    const key = historyKeys[kind];
    const entries = new Map(detail[kind].map(entry => [entry[key], entry]));
    for (const entry of nextDetail[kind]) entries.set(entry[key], entry);
    if (entries.size === detail[kind].length && next.has_more) throw new Error("History did not advance");
    return { ...detail, [kind]: [...entries.values()], [`${kind}_page`]: next };
  }
  function loadHistory(kind) {
    const detail = state.detail, page = detail?.[`${kind}_page`];
    if (!state.identityReady || !detail || !page?.has_more || !page.next_cursor || state.historyRequest) return;
    const request = { kind, epoch: state.detailEpoch, actor: state.actor, detail };
    state.historyRequest = request; state.historyError = null;
    request.done = readHistoryPage(request, page.next_cursor);
  }
  async function readHistoryPage(request, cursor) {
    const { kind, detail } = request;
    paintDetail(detail);
    const current = () => request.epoch === state.detailEpoch && request.actor === state.actor &&
      state.detail === detail && state.detailId === detail.id && $("leadDetail").open;
    try {
      const response = await client.getLeadDetail(detail, { [`${kind}_cursor`]: cursor });
      if (!current()) return;
      if (!response.detail || !leadById(detail.id) || !eligibleLead(response.detail)) {
        state.detail = null; $("leadDetail").close(); return;
      }
      validateLeadDetail(response.detail, detail.id);
      state.detail = appendHistory(detail, response.detail, kind);
    } catch (error) {
      if (!current() || authorizationFailure(error)) return;
      state.historyError = { kind };
    } finally {
      if (state.historyRequest === request) {
        state.historyRequest = null;
        if (request.epoch === state.detailEpoch && request.actor === state.actor && state.detail && $("leadDetail").open) paintDetail(state.detail);
      }
    }
  }
  function clearEmailBadge(id) {
    emailAcknowledgements.set(id, "cleared");
    if (!state.drag) render();
  }
  async function acknowledgeDrawerEmail(lead, actor) {
    if (!canEditLead(lead) || !lead.new_from_email || drawerEmailAttempted || emailAcknowledgements.has(lead.id)) return;
    drawerEmailAttempted = true;
    const attempt = Symbol();
    emailAcknowledgements.set(lead.id, attempt);
    try {
      const saved = await client.acknowledgeLeadEmail(lead, crypto.randomUUID(), actor);
      if (saved.lead_id === lead.id && emailAcknowledgements.get(lead.id) === attempt) clearEmailBadge(lead.id);
    } catch (error) {
      if (emailAcknowledgements.get(lead.id) === attempt) reportLeadFailure("acknowledge email", error);
    } finally {
      if (emailAcknowledgements.get(lead.id) === attempt) emailAcknowledgements.delete(lead.id);
    }
  }
  const leadLink = id => `${win.location.origin}/leads?lead=${encodeURIComponent(id)}`;

  function showDetailLoading(id, lead, { intent, viewMode, updateUrl, trigger, savedTrigger, focusStage }) {
    inquiries.close();
    const replacingBeside = $("leadDetail").open && detailMode === "beside" && viewMode === "beside";
    if (updateUrl && (viewMode === "beside" || viewMode === "page")) {
      setLeadUrl(id, viewMode, { replace: replacingBeside });
    }
    clearGuidance();
    state.resumeDetail = intent;
    // Name the opener before the board repaints its selection and replaces it.
    state.trigger = savedTrigger ?? focusIdentity(trigger ?? doc.activeElement);
    state.selectedId = id;
    render();
    selectDocRecord("lead", id);
    state.detailId = id;
    state.detail = null;
    paintDetailFollowUp();
    $("detailTitle").textContent = lead ? leadTitle(lead) : "Loading record";
    $("detailEyebrow").textContent = lead ? stageLabel(normalizedStage(lead)) : "";
    $("openLeadPage").href = `/leads?${new URLSearchParams({ lead: id, "record-view": "page" })}`;
    $("openLeadPage").hidden = viewMode === "page";
    $("detailBody").replaceChildren(fragment(el("p", { "class": "empty" }, "Updating…")));
    paintPaneActions(null);
    paintPaneDoc(null);
    openDetailDialog(viewMode);
    if (detailMode === "beside" && !listView()) {
      [...$("leadBoard").querySelectorAll("[data-lead-id]")]
        .find(node => node.dataset.leadId === id)
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    $("leadPaneToggle").setAttribute("aria-pressed", "true");
    if (!focusStage) $("detailTitle").focus({ preventScroll: true });
    reopenLastRecord?.refresh();
  }

  function focusLoadedLead(id, actor, email, { open, intent, focusStage }) {
    const linkedEntry = open && !intent && id === linkedLeadId ? $("detailBody").querySelector("[data-linked-entry]") : null;
    const emailEntry = email ? $("detailBody").querySelector(`.correspondence details[data-entry-key="${CSS.escape(email)}"]`) : null;
    // Centered, the linked entry keeps room for the panels above it that are still loading.
    if (linkedEntry) {
      linkedEntry.focus({ preventScroll: true });
      linkedEntry.scrollIntoView({ block: "center" });
    }
    if (emailEntry) {
      emailEntry.open = true;
      emailEntry.querySelector("summary")?.focus();
    } else if (!linkedEntry && open && !focusStage) {
      $("detailTitle").focus({ preventScroll: true });
    }
    state.resumeDetail = null;
    if (focusStage) $("detailStage").focus();
    if ($("leadDetail").open && state.identityReady) void acknowledgeDrawerEmail(state.detail, actor);
  }

  function missingLeadHistory(detail, { open, intent, searchOlderEmail, email }) {
    return historyKinds.find(kind => {
        if (!detail[`${kind}_page`]?.has_more) return;
        const tail = intent?.historyTails[kind] ?? historyTail(open ? null : state.detail, kind);
        const missing = target => target && !detail[kind].some(entry => entry[historyKeys[kind]] === target);
        return missing(tail) || (kind === "correspondence" && searchOlderEmail && missing(email));
      });
  }

  function clearResolvedHistoryError(detail) {
    const failedKind = state.historyError?.kind;
    if (failedKind && !detail[`${failedKind}_page`]?.has_more) state.historyError = null;
  }

  async function restoreAndShowLeadDetail(response, record, { id, open, intent, email, current, stepRead, actor, focusStage }) {
    let searchOlderEmail = Boolean(email);
    const budgets = new Map(historyKinds.map(kind => [kind, createPageBudget({ document: doc })]));
    // eslint-disable-next-line no-restricted-syntax -- Max 100 continuation reads per history kind.
    for (;;) {
      if (state.historyRequest) {
        await state.historyRequest.done;
        if (!current()) return;
      }
      const kind = missingLeadHistory(response.detail, { open, intent, searchOlderEmail, email });
      if (!kind) break;
      const remaining = budgets.get(kind)();
      if (kind === "correspondence" && remaining === 0) searchOlderEmail = false;
      const older = await client.getLeadDetail(record, { [`${kind}_cursor`]: response.detail[`${kind}_page`].next_cursor });
      if (!current()) return;
      if (!older.detail || !eligibleLead(older.detail)) {
        closeDetailSilently(); state.detail = null;
        return;
      }
      validateLeadDetail(older.detail, id);
      response.detail = appendHistory(response.detail, older.detail, kind);
    }
    clearResolvedHistoryError(response.detail);
    let detail = response.detail;
    if (stepRead) {
      const focusedStep = (await stepRead)?.focused_step;
      if (!current()) return;
      detail = withFocusedLeadStep(detail, focusedStep);
    }
    showLeadDetail(detail, id, actor, email, { open, intent, focusStage });
  }

  function showLeadUnavailable(focusStage) {
    clearGuidance();
    state.resumeDetail = null;
    state.detail = null;
    $("detailTitle").textContent = "Record unavailable";
    $("detailBody").replaceChildren(fragment(el("p", { "class": "empty", "role": "alert" }, "Record unavailable.")));
    if (!focusStage) $("detailTitle").focus({ preventScroll: true });
  }

  function showLeadDetailFailure(error, epoch, focusStage) {
    if (epoch !== state.detailEpoch) return;
    if (error?.status === 404 || error?.code === "not_found" || error?.code === "lead_not_found") {
      showLeadUnavailable(focusStage);
      return;
    }
    if (authorizationFailure(error)) return;
    clearGuidance(); state.detail = null;
    const unreachable = error?.code === "network_error" || error?.code === "read_timeout";
    $("detailBody").replaceChildren(fragment(el("p", { "class": "empty", "role": "alert" }, unreachable ? "Connection interrupted · reconnecting…" : "Lead details were refused.")));
  }

  function canShowLeadDetail(detail, id, allowMissing) {
    return detail && detail.id === id && eligibleLead(detail) && (allowMissing || leadById(id));
  }

  function readLinkedLeadStep(id, current) {
    return id === linkedLeadId && stepId
      ? import("./ui-live-client.generated.js")
        .then(({ createLiveClient }) => createLiveClient().getRelationshipNetwork({ step: stepId }))
        .catch(error => {
          if (current()) reportLeadFailure("read linked step", error);
          return null;
        })
      : null;
  }

  function clearUnavailableDetail(allowMissing, viewMode, focusStage) {
    if (allowMissing || viewMode === "beside" || viewMode === "page") {
      showLeadUnavailable(focusStage);
      return;
    }
    state.resumeDetail = null; closeDetailSilently(); state.detail = null;
  }

  function showLeadDetail(detail, id, actor, email, { open, intent, focusStage }) {
    const unchanged = JSON.stringify(state.detail) === JSON.stringify(detail);
    state.detail = detail;
    if (!unchanged || !researchView) paintDetail(detail, intent);
    focusLoadedLead(id, actor, email, { open, intent, focusStage });
  }

  function withFocusedLeadStep(detail, focusedStep) {
    if (focusedStep?.id === stepId && focusedStep.party_id === detail.party_id && typeof focusedStep.what === "string") {
      return { ...detail, focused_step: focusedStep };
    }
    return detail;
  }

  async function readDetail(id, { open = true, intent = null, resolvedDetail = null, focusStage = false, linkedEmail = null, viewMode = "native", allowMissing = false, updateUrl = false, trigger = null, savedTrigger = null } = {}) {
    const lead = leadById(id), epoch = ++state.detailEpoch, actor = state.actor;
    state.historyRequest = null;
    if (open) state.historyError = null;
    if (!state.identityReady || (!lead && !allowMissing)) return;
    if (open && !intent) drawerEmailAttempted = false;
    if (open) {
      showDetailLoading(id, lead, { intent, viewMode, updateUrl, trigger, savedTrigger, focusStage });
    }
    const current = () => epoch === state.detailEpoch && actor === state.actor &&
      state.detailId === id && $("leadDetail").open;
    const stepRead = readLinkedLeadStep(id, current);
    try {
      const response = resolvedDetail ? { detail: resolvedDetail } : await client.getLeadDetail(lead ?? { id });
      if (!current()) return;
      if (!canShowLeadDetail(response.detail, id, allowMissing)) {
        clearUnavailableDetail(allowMissing, viewMode, focusStage);
        return;
      }
      validateLeadDetail(response.detail, id);
      if (resolvedDetail) publishDocRead("getLeadDetail", response, [lead ?? { id }]);
      selectDocRecord("lead", id);
      const email = linkedEmail && UUID.test(linkedEmail) ? linkedEmail.toLowerCase() : null;
      await restoreAndShowLeadDetail(response, lead ?? { id }, { id, open, intent, email, current, stepRead, actor, focusStage });
    } catch (error) {
      showLeadDetailFailure(error, epoch, focusStage);
    }
  }
  function paintStageReview(draft, detail, review, undo, updating, priorQuestion) {
    const { actor, id, target, undoEventId } = draft;
    if (review.question !== priorQuestion) {
      draft.answer = !updating && review.question ? reviewAnswer(actor, id, target, undoEventId).read() : "";
    }
    draft.question = review.question;
    state.proposal = { lead: detail, target, review, actor, undoEventId };
    $("stageContext").replaceChildren(fragment([el("div", { "class": "stage-proposal" }, stageLabel(normalizedStage(detail)), " ", el("span", null, "→"), " ", stageLabel(target)), el("ul", { "class": "stage-evidence" },
      review.evidence.length ? review.evidence.map(entry => el("li", null, el("b", null, summary(entry.summary)), " · ", shortDate(entry.occurred_at))) : el("li", null, "No supporting mail or calendar entry"),
    )]));
    if (!updating || review.question !== priorQuestion) {
      $("stageQuestions").replaceChildren(fragment(review.question ? el("label", null, review.question, el("textarea", { "name": "answer", "required": "", "maxlength": "1000", "autofocus": "" })) : ""));
      const input = $("stageQuestions").querySelector("textarea");
      if (input) input.value = draft.answer;
    }
    for (const input of $("stageQuestions").querySelectorAll("textarea")) input.disabled = false;
    $("saveStage").disabled = false; $("saveStage").textContent = undo ? "Restore stage" : target === "archived" ? "Archive lead" : `Confirm ${stageLabel(target)}`;
    if (!updating || review.question !== priorQuestion) $("stageQuestions").querySelector("textarea")?.focus();
  }

  function validateReviewLead(detail, id, target, undoEventId) {
    if (!canEditLead(detail) || detail.id !== id || !eligibleLead(detail) || reviewComplete(detail, target, undoEventId)) { state.proposal = null; $("stageDialog").close(); return; }
    validateLeadDetail(detail, id);
    const undo = undoEventId ? undoReview(detail) : null;
    if (undoEventId && (undo?.stage_review.undo_event_id !== undoEventId || undo.stage !== target)) { $("stageDialog").close(); return; }
    return { undo };
  }

  async function openReview(id, target, { updating = false, undoEventId = null, draft = null } = {}) {
    const lead = leadById(id);
    if (!hasLeadVersion(lead) || !state.identityReady || state.writing || state.pending || reviewComplete(lead, target, undoEventId) || (!undoEventId && !FILTER_STAGES.some(([key]) => key === target))) return;
    if (updating) draft = captureReviewDraft();
    if (!draft || draft.actor !== state.actor || draft.id !== id || draft.target !== target || draft.undoEventId !== undoEventId) {
      draft = { id, target, undoEventId, actor: state.actor, question: null, answer: "" };
    }
    const priorQuestion = draft.question;
    state.proposal = null;
    if (!updating) { if (!$("leadDetail").open) state.trigger = focusIdentity(doc.activeElement); ++state.detailEpoch; closeDetailSilently(); }
    selectDocRecord("lead", id);
    state.reviewTarget = draft;
    const epoch = ++state.reviewEpoch, actor = state.actor;
    $("stageTitle").textContent = `Doc · ${leadTitle(lead)}`;
    if (!updating) { $("stageContext").replaceChildren(fragment(el("p", { "class": "empty" }, "Checking correspondence…"))); $("stageQuestions").replaceChildren(); $("stageDialog").showModal(); }
    $("saveStage").disabled = true; $("stageError").hidden = true;
    try {
      const response = await client.getLeadDetail(lead);
      if (epoch !== state.reviewEpoch || actor !== state.actor || state.reviewTarget !== draft || !$("stageDialog").open) return;
      const detail = response.detail;
      const checked = validateReviewLead(detail, id, target, undoEventId);
      if (!checked) return;
      const { undo } = checked;
      const review = undo ? { evidence: [], question: undo.question, reason: undo.stage_review.reason } : stageReview(detail, target);
      paintStageReview(draft, detail, review, undo, updating, priorQuestion);
    } catch (error) {
      if (epoch !== state.reviewEpoch || authorizationFailure(error)) return;
      $("stageError").textContent = "Correspondence unavailable · reconnecting…"; $("stageError").hidden = false;
    }
  }
  async function command(intent) {
    if (!state.identityReady || !canEditLead(intent.lead)) return;
    if (intent.kind === "engagement") {
      const clientId = intent.lead.prospect_client_id;
      return executeEngagement({ client_id: clientId, base_version: intent.lead.prospect_client_version,
        status: "active", reason: intent.reason, human_quote: intent.reason, expected_actor: state.actor });
    }
    if (state.writing || state.pending) return;
    state.commandFeedback = null;
    state.pending = { ...intent, key: win.crypto.randomUUID(), actor: state.actor };
    return executePending();
  }
  function canChangeEngagement(current, args) {
    return canEditLead(current) && current.prospect_client_id === args.client_id &&
      current.prospect_client_version === args.base_version;
  }

  function showChangedEngagementLead(args) {
    const form = $("activateProspect");
    if (form && state.detail?.prospect_client_id === args.client_id) form.elements.reason.value = args.reason;
    state.commandFeedback = "This prospect changed. Review the current record and your kept reason before confirming again.";
    paintCommandFeedback();
  }

  async function executeEngagement(args) {
    if (!args || engagement.get(args.client_id, state.actor)?.sending || engagementChecks.has(args.client_id)) return;
    if (!engagement.get(args.client_id, state.actor)) {
      engagementChecks.add(args.client_id);
      try {
        const lead = state.board?.leads.find(lead => lead.prospect_client_id === args.client_id);
        if (!lead) throw new Error("Prospect unavailable");
        const current = (await client.getLeadDetail(lead)).detail;
        validateLeadDetail(current, lead.id);
        if (state.actor !== args.expected_actor) return;
        if (!canChangeEngagement(current, args)) {
          await refresh();
          showChangedEngagementLead(args);
          return;
        }
      } catch (error) {
        if (authorizationFailure(error)) return;
        state.commandFeedback = "Change not sent. The current prospect could not be verified.";
        paintCommandFeedback();
        return;
      } finally { engagementChecks.delete(args.client_id); }
    }
    return sendEngagement(args);
  }

  async function sendEngagement(args) {
    const status = engagement.get(args.client_id, state.actor)?.request.status || args.status;
    state.commandFeedback = null;
    const operation = engagement(args, {
      readBack: async () => {
        if (await refresh() !== true) return null;
        const lead = state.board?.leads.find(lead => lead.prospect_client_id === args.client_id);
        return { client_id: lead?.prospect_client_id, status: lead?.prospect_engagement_status, version: lead?.prospect_client_version };
      },
      beforeSend: async request => {
        const actor = await client.getActor();
        if (actor !== request.expected_actor) {
          clearPrivateView(); state.actor = actor; await refresh();
          throw Object.assign(new Error("Account changed"), { code: "account_changed" });
        }
      },
    });
    paintCommandFeedback();
    try {
      await operation;
      if (state.actor !== args.expected_actor) return;
      $("moveAnnouncement").textContent = status === "active" ? "Prospect returned to the deal board" : "Prospect returned to Leads";
      await refresh();
    } catch (error) {
      if (state.actor !== args.expected_actor || authorizationFailure(error)) return;
      if (!engagement.get(args.client_id, state.actor)) state.commandFeedback = error.code === "version_conflict" ? "Lead updated" : "Change unavailable";
      await refresh();
    } finally { paintCommandFeedback(); }
  }
  function showChangedPendingLead() {
    const message = "This lead changed. Review the current record before confirming again.";
    state.commandFeedback = message;
    $("stageError").textContent = message; $("stageError").hidden = false;
    paintCommandFeedback();
  }

  function confirmPendingLead(pending, claim) {
    clearReviewAnswer(pending);
    if (claim?.lead_id === pending.lead.id && leadById(pending.lead.id)?.new_from_email) clearEmailBadge(pending.lead.id);
    state.pending = null; state.commandFeedback = null; $("stageDialog").close();
    $("moveAnnouncement").textContent = pending.kind === "link" ? "Client linked" : pending.kind === "claim" ? "Lead claimed" : pending.review.undo_event_id ? "Stage restored" : `Moved to ${stageLabel(pending.stage)}`;
  }

  function showLeadWriteFailure(error) {
    const refusals = {
      lead_not_claimable: "This lead is no longer available to claim. Reload to see its current status.",
      lead_not_linkable: "This lead cannot be linked to a client now. Reload to see its current status.",
      client_not_found: "That client could not be found. Reload and choose an existing client.",
      client_not_suggested: "That client isn't one of this lead's matches. Reload and pick one of the suggested clients.",
      account_changed: "Your account changed. Reload Leads before saving again."
    };
    const message = error.code === "unknown_outcome" ? "Confirmation pending · checking current stage…" :
      ["version_conflict", "undo_changed"].includes(error.code) ? "Lead updated" : refusals[error.code] || "Change unavailable";
    state.commandFeedback = message;
    $("stageError").textContent = message; $("stageError").hidden = false;
    paintCommandFeedback();
  }

  function currentPendingLead(pending, epoch) {
    return epoch === state.epoch && state.pending === pending;
  }

  function canSendPendingLead(actor, pending) {
    return actor && actor === pending.actor;
  }

  function pendingLeadAccountChanged(actor) {
    if (!actor) { authorizationFailure({ code: "unauthorized" }); return; }
    clearPrivateView();
    state.actor = actor;
    return refresh();
  }

  function recoverLeadWrite(error, mutationAttempted) {
    if (mutationAttempted && error.code !== "unknown_outcome") state.pending = null;
    showLeadWriteFailure(error);
    if (error.code !== "unknown_outcome") state.writing = false;
  }

  async function executePending() {
    if (state.writing || !state.pending) return;
    state.writing = true;
    paintWriteControls();
    $("saveStage").disabled = true;
    const pending = state.pending, epoch = state.epoch;
    let mutationAttempted = false;
    try {
      const actor = await client.getActor();
      if (epoch !== state.epoch) return;
      if (!canSendPendingLead(actor, pending)) {
        const refreshAccount = pendingLeadAccountChanged(actor);
        if (refreshAccount) await refreshAccount;
        return;
      }
      // A review can remain open while a partner edits. Check the exact lead
      // once before sending; an unanswered write keeps its reviewed request.
      if (!pending.attempted) {
        const current = (await client.getLeadDetail(pending.lead)).detail;
        if (!currentPendingLead(pending, epoch)) return;
        validateLeadDetail(current, pending.lead.id);
        if (current.base_version !== pending.lead.base_version) {
          state.pending = null; state.writing = false;
          await refresh();
          showChangedPendingLead();
          return;
        }
        pending.attempted = true;
      }
      mutationAttempted = true;
      let claim;
      if (pending.kind === "link") await client.linkClient(pending.lead, pending.clientId, pending.key, pending.actor);
      else if (pending.kind === "claim") claim = await client.claimLead(pending.lead, pending.key, pending.actor);
      else await client.recordStage(pending.lead, pending.stage, pending.review, pending.key, pending.actor);
      if (state.pending !== pending || state.actor !== actor) return;
      confirmPendingLead(pending, claim);
      await refresh();
    } catch (error) {
      if (state.pending !== pending) return;
      if (authorizationFailure(error)) return;
      recoverLeadWrite(error, mutationAttempted);
      await refresh(); // Read only. An unknown write is never sent again automatically.
      paintCommandFeedback();
    } finally { state.writing = false; paintCommandFeedback(); }
  }
  const reopenSlot = $("appTabsSlot") || $("leadChips").parentElement;
  const reopenButton = doc.createElement("button");
  reopenButton.id = "reopenLastRecord";
  reopenButton.className = "reopen-record v2-btn v2-btn--quiet";
  reopenSlot?.append(reopenButton);
  reopenLastRecord = createReopenLastRecord({
    doc,
    button: reopenButton,
    hostKey: () => "leads",
    isOpen: () => $("leadDetail").open || $("stageDialog").open,
    canReopen: () => state.identityReady && !state.pending && !state.writing,
    reopen: ({ id, trigger }) => {
      void readDetail(id, { viewMode: "beside", allowMissing: true, updateUrl: true, savedTrigger: trigger });
    },
  });
  $("reachabilityFilter")?.addEventListener("change", event => { state.filters.reachability = event.target.value; render(); });
  quietFilter.addEventListener("click", () => { state.filters.quiet = !state.filters.quiet; render({ filterSelectedLead: true }); });
  // Markets past the strip's one line fold into a "+N" chip; folded chips leave the tab order.
  function foldMarkets() {
    const strip = $("marketCounts"), more = $("moreMarkets");
    const open = more.getAttribute("aria-expanded") === "true";
    const bounds = strip.getBoundingClientRect();
    const chips = [...strip.querySelectorAll("[data-market]")];
    for (const chip of chips) {
      chip.inert = !open && chip.getBoundingClientRect().top >= bounds.bottom;
      // The native tip, as Calendar's chips use, names a truncated market in full.
      const name = chip.firstElementChild;
      chip.title = name.scrollWidth > name.clientWidth ? chip.dataset.market : "";
    }
    const folded = chips.filter(chip => chip.inert).length;
    const lastVisible = chips.findLast(chip => !chip.inert);
    more.style.setProperty("--market-remainder", lastVisible ? `${bounds.right - lastVisible.getBoundingClientRect().right}px` : "0px");
    more.hidden = !open && !folded;
    more.textContent = open ? "Fewer" : `+${folded}`;
    if (open || folded) more.setAttribute("aria-label", open ? "Show fewer markets" : `Show ${folded} more markets`);
    else more.removeAttribute("aria-label");
  }
  function selectMarket(key) { state.filters.market = state.filters.market === key ? "" : key; render(); }
  for (const [id, key] of [["leadSearch", "search"], ["marketFilter", "market"], ["specialtyFilter", "specialty"], ["stageFilter", "stage"]]) {
    // eslint-disable-next-line no-restricted-syntax -- Registers input/change handlers for only 4 filter controls; 0 lifecycle reads.
    $(id).addEventListener(id === "leadSearch" ? "input" : "change", event => { state.filters[key] = event.target.value; render(); });
  }
  $("ownerScope").addEventListener("click", event => {
    const control = event.target.closest("[data-owner]");
    if (control) { state.filters.owner = control.dataset.owner; render(); }
  });
  $("leadView").addEventListener("click", event => {
    const control = event.target.closest("[data-lead-view]");
    if (control) { state.view = control.dataset.leadView; render(); }
  });
  $("leadChips").addEventListener("click", event => {
    const control = event.target.closest("[data-chip]");
    if (!control) return;
    const key = control.dataset.chip;
    if (key === "group") {
      const next = new URL(win.location.href);
      next.searchParams.delete("group");
      win.history.replaceState(win.history.state, "", next);
      void loadGroup(null);
    } else {
      state.filters[key] = "";
      render();
    }
    $("leadFilter").focus({ preventScroll: true });
  });
  $("showNurture").addEventListener("click", () => { state.filters.stage = "nurture_drip"; render(); });
  $("addLead").prepend(glyph("plus"));
  $("addLead").addEventListener("click", () => openQuickAddDealForm({ kind: "prospect" }));
  $("leadFilter").prepend(glyph("filter"));
  $("leadSearch").before(glyph("search"));
  $("leadPaneToggle").append(glyph("pane"));
  $("refreshBoard").append(glyph("refresh"));
  $("closeDetail").append(glyph("close"));
  $("closeStage").append(glyph("close"));
  // The Filter popover opens under its button, inside the window.
  $("leadFilterPanel").addEventListener("toggle", event => {
    if (event.newState !== "open") return;
    const panel = event.currentTarget, anchor = $("leadFilter").getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(anchor.left, doc.documentElement.clientWidth - panel.offsetWidth - 8))}px`;
    panel.style.top = `${anchor.bottom + 4}px`;
  });
  $("leadPaneToggle").addEventListener("click", () => {
    if ($("leadDetail").open) { closeDetailFromUser(); return; }
    const id = leadById(state.selectedId)?.id ?? $("leadBoard").querySelector("[data-lead-id]")?.dataset.leadId;
    if (id) void readDetail(id, { viewMode: "beside", updateUrl: true });
  });
  $("leadPaneTabs").addEventListener("click", event => {
    const control = event.target.closest("[data-pane-tab]");
    if (!control) return;
    const docTab = control.dataset.paneTab === "doc";
    for (const tab of $("leadPaneTabs").querySelectorAll("[data-pane-tab]")) tab.setAttribute("aria-pressed", String(tab === control));
    $("leadPaneDetails").hidden = docTab;
    $("leadPaneDoc").hidden = !docTab;
    $("leadPaneActions").hidden = docTab;
  });
  $("openLeadPage").addEventListener("click", event => {
    if (!state.detailId || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void readDetail(state.detailId, { viewMode: "page", allowMissing: true, updateUrl: true });
  });
  $("clearMarket").addEventListener("click", () => { state.filters.market = ""; render(); });
  $("marketCounts").addEventListener("click", event => { const button = event.target.closest("[data-market]"); if (button) selectMarket(button.dataset.market); });
  $("moreMarkets").addEventListener("click", event => { const more = event.currentTarget; more.setAttribute("aria-expanded", String(more.getAttribute("aria-expanded") !== "true")); foldMarkets(); });
  if (win.ResizeObserver) new win.ResizeObserver(foldMarkets).observe($("marketCounts"));
  // A late web font rewraps the chips without resizing the strip.
  doc.fonts?.ready.then(foldMarkets);
  $("refreshBoard").addEventListener("click", () => { refresh(); });
  $("checkDetailPending").addEventListener("click", executePending);
  const closeDetailFromUser = () => {
    if (!$("leadDetail").open) return;
    if (!closingSilently && !closingFromPopstate && parseLeadRoute(win.location.search)) {
      setLeadUrl(null, null, { replace: true });
    }
    $("leadDetail").close();
  };
  $("closeDetail").addEventListener("click", closeDetailFromUser);
  $("closeStage").addEventListener("click", () => $("stageDialog").close());
  function retireLeadDetail() {
    const closedId = state.detailId;
    const closedMode = detailMode;
    const closedTrigger = state.trigger;
    detailMode = null;
    delete $("leadDetail").dataset.view;
    delete doc.body.dataset.leadView;
    clearGuidance(); disposeLeadSinceLastVisit(); ++state.detailEpoch; if (state.detailId) state.resumeDetail = null; state.detailId = null; state.detail = null;
    if (closedId && !closingSilently && closedMode !== "page") {
      reopenLastRecord?.remember({ id: closedId, trigger: closedTrigger }, "leads");
    }
    if (!closingSilently && !closingFromPopstate && parseLeadRoute(win.location.search)) {
      setLeadUrl(null, null, { replace: true });
    }
    closingFromPopstate = false;
  }

  for (const id of ["leadDetail", "stageDialog"]) onDialogClosed($(id), () => {
    if (id === "leadDetail" && switchingDialog) return;
    if (id === "stageDialog") { ++state.reviewEpoch; state.reviewTarget = null; state.proposal = null; }
    else {
      if (detailMode !== "page" && $("leadDetail").classList.contains("v2-pane")) settleBoard();
      retireLeadDetail();
      $("leadPaneToggle").setAttribute("aria-pressed", "false");
    }
    paintCommandFeedback();
    reopenLastRecord?.refresh();
    if (!$("leadDetail").open && !$("stageDialog").open) {
      selectDocRecord("lead", null);
      pageDocContext?.release("getLeadDetail");
      if (doc.activeElement === doc.body || $(id).contains(doc.activeElement)) restoreFocus(state.trigger);
    }
  });
  const onNonModalEscape = event => {
    if (event.defaultPrevented || event.key !== "Escape") return;
    const dialog = $("leadDetail");
    if (!dialog.open || dialog.matches(":modal") || $("stageDialog").open || doc.querySelector("dialog:modal") || board.dataset.quickMenuOpen) return;
    event.preventDefault();
    closeDetailFromUser();
  };
  doc.addEventListener("keydown", onNonModalEscape);
  const onPopstate = async () => {
    const nextGroup = routeGroup();
    if (nextGroup !== group) await loadGroup(nextGroup);
    const route = parseLeadRoute(win.location.search);
    if (!route) {
      if ($("leadDetail").open) {
        closingFromPopstate = true;
        $("leadDetail").close();
      }
      return;
    }
    if (state.identityReady && (route.id !== state.detailId || route.mode !== detailMode || !$("leadDetail").open)) {
      void readDetail(route.id, { viewMode: route.mode, allowMissing: true });
    }
  };
  win.addEventListener("popstate", onPopstate);
  $("stageQuestions").addEventListener("input", () => {
    const draft = captureReviewDraft();
    if (draft?.question) reviewAnswer(draft.actor, draft.id, draft.target, draft.undoEventId).write(draft.answer);
  });
  $("stageForm").addEventListener("submit", event => {
    event.preventDefault(); if (state.pending) { executePending(); return; } const p = state.proposal;
    if (!p || p.actor !== state.actor || $("saveStage").disabled) return;
    const answer = String(new win.FormData(event.target).get("answer") || "").trim();
    if (p.review.question && !answer) return;
    command({ kind: "stage", lead: p.lead, stage: p.target, review: p.undoEventId ? undoReview(p.lead, answer).stage_review : { reason: p.review.reason || answer,
      evidence_ids: p.review.evidence.map(entry => entry.id), ...(answer ? { human_quote: answer } : {}) } });
  });
  function clickLeadAction(action) {
    if (action.hasAttribute("data-undo")) { const lead = state.detail, review = lead && undoReview(lead); if (review) openReview(lead.id, review.stage, { undoEventId: review.stage_review.undo_event_id }); return; }
    if (action.hasAttribute("data-link")) { const lead = state.detail; if (lead) command({ kind: "link", lead, clientId: action.dataset.clientId }); return; }
    if (action.hasAttribute("data-claim")) { const lead = $("leadDetail").contains(action) ? state.detail : leadById(action.dataset.claim); if (lead) command({ kind: "claim", lead }); }
  }

  function clickLead(event) {
    if (event.target.closest(".directory-select")) return;
    const notFit = event.target.closest("[data-not-fit]");
    if (notFit) { if (!notFit.disabled) openReview(notFit.dataset.notFit, "archived"); return; }
    const expand = event.target.closest("[data-expand-stage]");
    if (expand) {
      const key = expand.dataset.expandStage;
      const expanding = !expandedStages.has(key);
      if (expanding) expandedStages.add(key); else expandedStages.delete(key);
      render();
      if (expanding) {
        $("leadBoard").querySelector(`#leads-${key} > li:nth-child(${LANE_LIMIT + 1}) [data-open]`)?.focus();
      }
      return;
    }
    const reachOut = event.target.closest("[data-reach-out]");
    if (reachOut) { void openOutreach(reachOut.dataset.reachOut); return; }
    const action = event.target.closest("[data-undo]") || event.target.closest("[data-link]") || event.target.closest("[data-claim]");
    if (action) { clickLeadAction(action); return; }
    const card = event.target.closest("[data-lead-id]");
    if (card) void readDetail(card.dataset.leadId, { viewMode: "beside", updateUrl: true, trigger: card.querySelector("[data-open]") });
  }
  $("detailBody").addEventListener("click", clickLead);
  $("leadPaneActions").addEventListener("click", clickLead);
  const quickMenuStatus = doc.createElement("p");
  quickMenuStatus.setAttribute("role", "status");
  quickMenuStatus.hidden = true;
  board.before(quickMenuStatus);
  const unbindQuickMenu = bindCardQuickMenu(board, {
    card: "[data-lead-id]",
    exclude: ".directory-select, [data-claim]",
    rowLink: "[data-open]",
    name: card => leadTitle(leadById(card.dataset.leadId)),
    focusTarget: card => card.querySelector("[data-open]"),
    actions: card => {
      const control = card.querySelector("[data-open]");
      if (!control) return [];
      const id = card.dataset.leadId;
      const actions = [
        { label: "Open beside", control, run: () => {
          void readDetail(id, { viewMode: "beside", allowMissing: true, updateUrl: true, trigger: control });
        } },
        { label: "Open as page", control, run: () => {
          void readDetail(id, { viewMode: "page", allowMissing: true, updateUrl: true, trigger: control });
        } },
        { label: "Copy link", control, run: async () => {
          quickMenuStatus.hidden = false;
          quickMenuStatus.textContent = "";
          try {
            await win.navigator.clipboard.writeText(leadLink(id));
            quickMenuStatus.textContent = "Link copied";
          } catch {
            quickMenuStatus.textContent = "Could not copy link.";
          }
        } },
      ];
      if (state.identityReady && !state.pending && !state.writing && hasLeadVersion(leadById(id))) {
        actions.push({ label: "Move phase", control, run: () => readDetail(id, { focusStage: true }) });
      }
      return actions;
    },
  });
  board.addEventListener("click", clickLead);
  board.addEventListener("keydown", event => {
    if (event.target.closest("button:not([data-open]), .directory-select")) return;
    const card = event.target.closest("[data-lead-id]"); if (!card) return;
    if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault(); const lead = leadById(card.dataset.leadId);
      const index = LANE_STAGES.findIndex(([key]) => key === normalizedStage(lead));
      const next = index < 0 ? null : LANE_STAGES[index + (event.key === "ArrowRight" ? 1 : -1)]; if (next) openReview(lead.id, next[0]);
    }
  });
  board.addEventListener("dragstart", event => { const card = event.target.closest("[data-lead-id][draggable='true']"); if (!card || state.pending || event.target.closest(".directory-select")) { event.preventDefault(); return; } state.drag = card.dataset.leadId; event.dataTransfer.setData("text/plain", state.drag); event.dataTransfer.effectAllowed = "move"; card.setAttribute("aria-grabbed", "true"); });
  board.addEventListener("dragover", event => { const column = event.target.closest(".stage-column[data-stage]"); if (column && state.drag) { event.preventDefault(); column.dataset.dropActive = "true"; } });
  board.addEventListener("dragleave", event => { const column = event.target.closest(".stage-column[data-stage]"); if (column && !column.contains(event.relatedTarget)) delete column.dataset.dropActive; });
  board.addEventListener("drop", event => { event.preventDefault(); const column = event.target.closest(".stage-column[data-stage]"); if (column && state.drag) openReview(state.drag, column.dataset.stage); state.drag = null; });
  board.addEventListener("dragend", () => { state.drag = null; render(); });
  const retireDetail = () => { clearGuidance(); ++state.detailEpoch; };
  win.addEventListener("pagehide", retireDetail);
  render();
  let disposed = false;
  // The map loads on its first opening and is kept; later clicks only show or hide it.
  let territoryLoaded = false;
  const coverageRoot = el("div");
  coverageRoot.hidden = true;
  $("territoryMap").after(coverageRoot);
  const coverage = mountTerritoryCoverage(coverageRoot, sessionFetch, () => ({
    market: $("marketFilter").value.split(",")[0],
    specialty: $("specialtyFilter").value,
  }));
  function showTerritoryMap(open) {
    const button = $("showTerritory");
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "Hide territory" : "Show territory";
    $("territoryMap").hidden = !open;
    coverageRoot.hidden = !open;
    if (!open) coverage.close();
  }
  $("showTerritory").addEventListener("click", async () => {
    const button = $("showTerritory"), root = $("territoryMap");
    if (disposed || button.disabled) return;
    if (territoryLoaded) {
      const open = root.hidden;
      showTerritoryMap(open);
      // A map drawn while hidden has no size, so it measures again on showing.
      if (open) state.map?.resize();
      return;
    }
    button.disabled = true; button.textContent = "Loading territory…";
    button.setAttribute("aria-expanded", "true"); root.hidden = false;
    try {
      const map = await mapFactory(root, readDetail, { describeLead: id => leadTitle(leadById(id) || {}) });
      if (disposed) { map.dispose(); return; }
      state.map = map;
      if (!state.drag) render();
    } catch {
      if (disposed) return;
      root.replaceChildren(fragment(el("p", { "class": "empty", "role": "status" }, "Map unavailable. Use the Market filter to find leads.")));
    }
    territoryLoaded = true; button.disabled = false;
    showTerritoryMap(true);
    if (params.get("coverage") === "1") coverage.open();
  });
  function suspendPrivateView() {
    coverage.close();
    inquiries.clear();
    emailAcknowledgements.clear();
    outreachKeys.clear(); outreach = null;
    clearQuiet();
    pageDocContext?.clear();
    if (state.reviewTarget && $("stageDialog").open) state.resumeReview = captureReviewDraft();
    if (state.detailId && $("leadDetail").open && !state.resumeDetail) state.resumeDetail = {
      historyTails: Object.fromEntries(historyKinds.map(kind => [kind, historyTail(state.detail, kind)])),
      actor: state.actor, id: state.detailId, scroll: paneBody().scrollTop,
      expanded: [...$("detailBody").querySelectorAll("details[open]")].map(node => node.dataset.entryKey),
    };
    clearGuidance();
    ++state.epoch; ++state.detailEpoch; ++state.reviewEpoch;
    state.identityReady = false; state.selectedId = null; state.board = null; state.detail = null; state.detailId = null;
    state.proposal = null; state.reviewTarget = null; state.trigger = null; state.drag = null;
    closeDetailSilently(); $("stageDialog").close();
    for (const id of ["detailTitle", "detailBody", "stageTitle", "stageContext", "stageQuestions", "stageError", "moveAnnouncement"]) $(id).replaceChildren();
    render();
  }
  function invalidatePrivateView() {
    reopenLastRecord?.clear();
    clearSelection();
    suspendPrivateView();
  }
  win.addEventListener("doctorcre-session-invalidated", invalidatePrivateView);
  const shouldRefresh = () => !state.writing && !state.drag;
  const liveRefresh = mountLiveRefresh({
    document: doc, subscribe: subscribeLive, keys: ["leads"], shouldRefresh,
    refresh: async () => { if (shouldRefresh() && await refresh() === false) throw new Error("Lead board read failed"); },
  });
  const auto = mountAutoRefresh({
    document: doc, window: win, refresh: liveRefresh.refresh, shouldRefresh, periodic: false,
    onResume: () => { suspendPrivateView(); liveRefresh.invalidate(); },
  });
  const resume = () => { if (doc.visibilityState === "hidden") { clearQuiet(); clearResearch(); pageDocContext?.clear(); state.identityReady = false; ++state.epoch; ++state.detailEpoch; ++state.reviewEpoch; render(); } };
  // eslint-disable-next-line no-restricted-syntax -- Hidden-state events only clear lead identity, document context, and drag state; they perform no HTTP reads.
  doc.addEventListener("visibilitychange", resume);
  auto.refresh();
  if (params.get("coverage") === "1") $("showTerritory").click();
  return { state, refresh, openReview, readDetail, dispose() { if (disposed) return; disposed = true; invalidatePrivateView(); coverage.dispose(); coverageRoot.remove(); inquiries.dispose(); disposeLeadSinceLastVisit(); reopenLastRecord?.dispose(); unbindQuickMenu(); liveRefresh.dispose(); auto.dispose(); phoneLeads?.removeEventListener("change", onPhoneChange); doc.removeEventListener("keydown", onNonModalEscape); win.removeEventListener("popstate", onPopstate); win.removeEventListener("doctorcre-session-invalidated", disposeLeadSinceLastVisit); win.removeEventListener("doctorcre-session-invalidated", invalidatePrivateView); state.map?.dispose(); win.removeEventListener("pagehide", retireDetail); doc.removeEventListener("visibilitychange", resume); } };
}
if (typeof document !== "undefined" && document.getElementById("leadBoard")) mountLeadsWorkspace();
