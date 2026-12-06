import { domElements, domChildren as childNodes } from "./navigation.js";
import { workCard } from './work-card.js';
import { attentionReason, overdueLabel } from './deal-review-model.js';
import { dealName, noteText } from './pipeline-model.js';
import { calendarDay } from './deal-timeline.js';
import { daysBetween } from './calendar-model.js';
import { fieldLabel } from './change-receipts.mjs';
import { ACTOR_LABEL } from './client.js';
import { automaticMove, invoiceClose, isPhaseMoveReceipt } from './local-deals-model.js';
import { sourceTime } from './email-source-line.js';
import { formatCalendarDate } from './visual-system.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const openDealItems = deal => (Array.isArray(deal.items) ? deal.items : []).filter(item => item.status === 'open');
const dealItemHref = (deal, item) => `/deals?deal=${encodeURIComponent(deal)}&item=${encodeURIComponent(item)}`;
function shortDealName(deal) {
  return deal.short_name || deal.name || 'Deal';
}
const monthDay = value => {
  const day = String(value || '').slice(0, 10), date = new Date(`${day}T12:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
};
export function renderDealAlert(deal, { today = '' } = {}) {
  return workCard({ className: 'home-flag deal-alert',
    title: `<a data-home-key="deal:${esc(deal.id)}" href="/deals?deal=${encodeURIComponent(deal.id)}">${esc(shortDealName(deal))}</a>`,
    meta: esc(({ joe: 'Joe', dell: 'Dell' })[deal.owner] || deal.owner || 'Unassigned'),
    status: overdueLabel(deal.overdue_since, today) || '', body: renderDealItems(deal, { today }) });
}

export function dealItemRows(deal, { today = '', board = false } = {}) {
  const nextItem = board ? dealNextStep(deal).item : null;
  return openDealItems(deal).filter(item => item !== nextItem).map(item => ({
    item, href: dealItemHref(deal.id, item.id), date: monthDay(item.due_on) || item.due_on,
    overdue: Boolean(item.due_on && item.due_on < today),
  }));
}

export function renderDealItems(deal, { today = '', buttons = false, empty = true, board = false, itemOwners } = {}) {
  const rows = dealItemRows(deal, { today, board });
  if (!rows.length) return empty ? '<p class="deal-items-empty">No action items recorded</p>' : '';
  return `<p class="deal-items-label">Still needed:</p><ol class="deal-items">${rows.map(({ item, href, date, overdue }) => {
    const title = buttons ? renderDealItemButton(deal.id, item)
      : `<a data-home-key="deal:${esc(deal.id)}:${esc(item.id)}" href="${esc(href)}">${esc(item.title)}</a>`;
    const time = (day, text) => `<time class="deal-item-due" datetime="${esc(day)}">${esc(text)}</time>`;
    const owner = itemOwners?.get(item.id);
    const due = itemOwners && dealDueDate(item.due_on);
    const details = itemOwners
      ? ` · ${esc(ACTOR_LABEL[owner] || owner || 'Owner not recorded')} · ${due ? time(due.day, due.date) : 'No due date'}`
      : date ? time(item.due_on, date) : '';
    return `<li data-overdue="${overdue}">${title}${details}${itemInstructionHtml(item)}</li>`;
  }).join('')}</ol>`;
}

function shortDate(value, today) {
  const day = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const date = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  const options = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (!today || day >= today) options.weekday = 'short';
  return date.toLocaleDateString('en-US', options).replace(',', '');
}

export function dealDueDate(value, today) {
  const day = calendarDay(value);
  if (!day) return null;
  const daysLate = today && day < today ? daysBetween(day, today) : 0;
  return { day, date: formatCalendarDate(day), late: daysLate ? `${daysLate} day${daysLate === 1 ? '' : 's'} late` : '' };
}

/** The engine's own flag: the deal has no step, or its step has no date. */
export const missingNextStep = deal => deal.next_step_required === true;

/** A step read from the deal's client says so. */
export function stepText(step) {
  const text = step.description.trim();
  return step.client_step === true ? `Client step: ${text}` : text;
}

export function dealNextStep(deal, actions = deal.open_actions || [], items = deal.items || []) {
  const open = actions.filter(action => (action.status === undefined || action.status === 'open') && action.title == null)
    .sort((a, b) => (a.due_on || '9999').localeCompare(b.due_on || '9999') || a.id.localeCompare(b.id));
  const hasText = action => typeof action.description === 'string' && action.description.trim();
  // The board projects at most three rows before the display skips blanks.
  const action = open.slice(0, 3).find(hasText);
  const otherActions = open.filter(row => row !== action && hasText(row));
  const openItems = items.filter(item => item.status === 'open');
  if (action) {
    const text = action.description.trim();
    return { text, dueOn: calendarDay(action.due_on), action, item: openItems.find(item => item.title.trim() === text), otherActions };
  }
  const savedStep = noteText(deal.next_step).trim();
  const savedDate = calendarDay(deal.next_date);
  // Filing a call can keep the saved wording in the item's promised work.
  const item = savedStep ? openItems.find(item => calendarDay(item.due_on) === savedDate
    && (item.title.trim() === savedStep || item.bullets?.some(bullet => bullet.kind === 'promised' && noteText(bullet.text).trim() === savedStep))) : undefined;
  return { text: item?.title, dueOn: calendarDay(item?.due_on), action, item, otherActions };
}

function renderDealItemButton(dealId, item, text = item.title, className = '') {
  return `<button type="button"${className ? ` class="${className}"` : ''} data-deal-item="${esc(item.id)}" data-item-deal="${esc(dealId)}">${esc(text)}</button>`;
}

export function dealNextCaption(deal, { today = '', viewer = '', board = false, actorName = name => name } = {}) {
  const { text, dueOn: when, action, item } = dealNextStep(deal);
  if (!text) return null;
  const overdue = Boolean(when && when < today);
  const date = overdue ? dealDueDate(when, today).late : shortDate(when, today);
  const owner = !board && action?.owner && viewer && action.owner !== viewer ? ` · ${actorName(action.owner)}` : '';
  return { text, when, date, overdue, owner, item };
}

export function dealLastCaption(last) {
  const text = noteText(last?.summary);
  const date = shortDate(last?.occurred_at, '');
  return text && date ? { text, date, when: last.occurred_at } : null;
}

export function renderDealSummary(deal, options = {}) {
  const next = dealNextCaption(deal, options);
  const last = renderLastDealStep(deal.last_step);
  if (!next) return '<span class="deal-summary-line">No next step set</span>' + last;
  const { text, when, date, overdue, owner, item } = next;
  const label = options.board && item ? renderDealItemButton(deal.id, item, text, 'deal-summary-text') : `<span class="deal-summary-text">${esc(text)}</span>`;
  return `<span class="deal-summary-line"><span class="deal-summary-label">Next: </span>${label}<span class="deal-summary-facts">${date ? ` · <time data-overdue="${overdue}" datetime="${esc(when)}">${esc(date)}</time>` : ''}${esc(owner)}</span></span>` + last;
}

function renderLastDealStep(step) {
  const last = dealLastCaption(step);
  return last ? `<span class="deal-summary-line deal-summary-last"><span class="deal-summary-label">Last: </span><span class="deal-summary-text">${esc(last.text)}</span><span class="deal-summary-facts"> · <time datetime="${esc(last.when)}">${esc(last.date)}</time></span></span>` : '';
}

function itemInstructionHtml(item) {
  return item.instruction ? `<p class="deal-item-instruction">${esc(item.instruction)}</p>` : '';
}

function itemInstruction(el, item) {
  return item.instruction ? el("p", { class: "deal-item-instruction" }, String(item.instruction ?? "")) : "";
}

export function renderDealItemDetail(document, item, { today = "" } = {}) {
  const { el } = domElements(document);
  const overdue = item.status === "open" && item.due_on && item.due_on < today;
  const sections = [
    ["promised", "What was promised"],
    ["call", "From the call"],
    ["suggestion", "Suggested next steps"],
    ["status", "Status"],
  ];
  return childNodes(
    itemInstruction(el, item),
    el("div", { class: "deal-item-date", "data-overdue": Boolean(overdue) },
      overdue ? "Overdue" : "Due",
      " ",
      item.due_on
        ? el("time", { class: "deal-item-due", datetime: item.due_on ?? "" },
            String((monthDay(item.due_on) || item.due_on) ?? ""),
          )
        : "date not recorded",
    ),
    sections.map(([kind, label]) => {
      const bullets = (item.bullets || []).filter((bullet) => bullet.kind === kind);
      return bullets.length
        ? el("section", null,
            el("h3", null, label),
            el("ul", null,
              bullets.map((bullet) =>
                el("li", null,
                  bullet.date
                    ? [el("time", { datetime: bullet.date ?? "" }, String(bullet.date ?? "")), " · "]
                    : "",
                  String(bullet.text ?? ""),
                ),
              ),
            ),
          )
        : "";
    }),
    el("form", { "data-item-instruction": "" },
      el("label", { for: "dealItemInstruction" }, "Tell Dr. CRE"),
      el("textarea", {
        id: "dealItemInstruction",
        name: "text",
        "aria-label": "Tell Dr. CRE",
        rows: "3",
        maxlength: "240",
        required: "",
      }),
      el("button", { type: "submit", class: "btn btn-primary", disabled: "" }, "Save instruction"),
      el("p", null, "Not submitted. This control cannot send a request to Dr. CRE."),
    ),
    el("button", { type: "button", class: "btn", "data-complete-item": "", disabled: item.status === "done" ? "" : null },
      item.status === "done" ? "Done" : "Mark done",
    ),
    el("p", { role: "status", "data-item-status": "" }),
  );
}

export function autoHtml(deal) {
  const move = automaticMove(deal);
  if (!move) return '';
  const day = calendarDay(move.day);
  return day ? `<div class="auto-move"><span>${esc(move.label)}</span> <time datetime="${day}">${formatCalendarDate(day)}</time></div>` : '';
}
export function lossReasonLabel(reason) {
  const recorded = reason?.trim();
  return !recorded || recorded.toLowerCase() === 'not recorded before this system' ? 'Not recorded before this system' : recorded;
}

export function dealTypeFacts(deal, dealTypeLabel) {
  return [
    { label: fieldLabel('kind'), value: dealTypeLabel(deal.kind) || 'Not recorded' },
    { label: fieldLabel('reason'), value: dealTypeLabel(deal.reason) || 'Not recorded',
      note: deal.renewal_lease_unrecorded ? 'Lease not recorded' : '' },
  ];
}
export function renderInvoiceClose(deal, canUndo = false, feedback = null) {
  const day = calendarDay(invoiceClose(deal)?.evidence_date);
  if (!day) return '';
  const message = feedback && (!feedback.eventId || feedback.eventId === deal.phase_change.event_id) ? feedback.message : null;
  return `<div class="auto-move"><span>Closed automatically: Invoice received</span> <time datetime="${day}">${formatCalendarDate(day)}</time>${canUndo && deal.phase_change?.undoable !== false ? ` <button class="btn" type="button" data-undo-invoice="${esc(deal.id)}" data-event-id="${esc(deal.phase_change.event_id)}" data-base-version="${deal.seen}">Undo invoice close</button>` : ''}</div>${message ? `<p class="auto-move">${esc(message)}</p>` : ''}`;
}

function automaticMark(el, deal) {
  const move = automaticMove(deal);
  if (!move) return "";
  const day = calendarDay(move.day);
  return day
    ? el("div", { class: "auto-move" },
        el("span", null, String(move.label ?? "")),
        " ",
        el("time", { datetime: day }, formatCalendarDate(day)),
      )
    : "";
}
function dealFacts(el, facts) {
  return facts.map(({ label, value, note }) =>
    el("div", null,
      el("dt", null, String(label ?? "")),
      el("dd", null,
        note
          ? [el("span", null, String(value ?? "")), el("br", null), el("small", null, String(note ?? ""))]
          : String(value ?? ""),
      ),
    ),
  );
}
function invoiceMark(el, deal, canUndo = false, feedback = null) {
  const day = calendarDay(invoiceClose(deal)?.evidence_date);
  if (!day) return "";
  const message =
    feedback && (!feedback.eventId || feedback.eventId === deal.phase_change.event_id) ? feedback.message : null;
  return [
    el("div", { class: "auto-move" },
      el("span", null, "Closed automatically: Invoice received"),
      " ",
      el("time", { datetime: day }, formatCalendarDate(day)),
      canUndo && deal.phase_change?.undoable !== false
        ? [
            " ",
            el("button", {
                class: "btn",
                type: "button",
                "data-undo-invoice": deal.id ?? "",
                "data-event-id": deal.phase_change.event_id ?? "",
                "data-base-version": deal.seen,
              },
              "Undo invoice close",
            ),
          ]
        : "",
    ),
    message ? el("p", { class: "auto-move" }, String(message ?? "")) : "",
  ];
}

function phoneParts(phone) {
  const extension = phone.match(/(?:extension|ext\.?|x|#)\s*(\d+)\s*$/i);
  const digits = (extension ? phone.slice(0, extension.index) : phone).replace(/\D/g, "");
  return { digits, extension: extension?.[1] || "" };
}

function breakEmail(el, email) {
  return email.split(/([@.])/).flatMap(part => part === "@" || part === "." ? [el("wbr", null), part] : [part]);
}

function sameVendorField(row, vendor, field) {
  const left = row.contact?.[field]?.trim().toLowerCase();
  const right = vendor.contact?.[field]?.trim().toLowerCase();
  if (!left || !right) return true;
  if (field === "email") return left === right;
  const first = phoneParts(left);
  const second = phoneParts(right);
  return first.digits && second.digits
    ? first.digits === second.digits && first.extension === second.extension
    : left === right;
}

function mergeVendorContact(row, vendor, fields) {
  for (const field of fields) {
    if (row.contact?.[field]?.trim() || !vendor.contact?.[field]?.trim()) continue;
    row.contact = { ...row.contact, [field]: vendor.contact[field] };
  }
}

function vendorGroups(vendors) {
  const roles = new Map();
  const seen = new Map();
  for (const vendor of vendors) {
    const role = (vendor.role || "").trim();
    const company = (vendor.company?.name || "").trim();
    const contact = (vendor.contact?.name || "").trim();
    const roleKey = role.toLowerCase();
    const key = JSON.stringify([roleKey, company.toLowerCase(), contact.toLowerCase()]);
    const matches = seen.get(key) || [];
    const fields = ["email", "phone"];
    const existing = matches.find((row) => fields.every((field) => sameVendorField(row, vendor, field)));
    if (existing) {
      mergeVendorContact(existing, vendor, fields);
      continue;
    }
    const row = { ...vendor, contact: vendor.contact && { ...vendor.contact } };
    matches.push(row);
    seen.set(key, matches);
    if (!roles.has(roleKey)) roles.set(roleKey, { role, rows: [] });
    roles.get(roleKey).rows.push(row);
  }
  return [...roles.values()];
}

function vendorContact(el, { phone, email }) {
  if (!phone && !email) return null;
  const { digits, extension } = phoneParts(phone || "");
  const number = digits && `${phone.startsWith("+") ? "+" : ""}${digits}${extension ? `;ext=${extension}` : ""}`;
  return el("details", { class: "deal-vendor-details" },
    el("summary", null, "Contact details"),
    email
      ? el("p", null,
          "Email ",
          el("a", { href: `mailto:${encodeURIComponent(email).replaceAll("%40", "@")}` }, breakEmail(el, email)),
        )
      : null,
    phone ? el("p", null, "Phone ", number ? el("a", { href: `tel:${number}` }, phone) : phone) : null,
  );
}

function closedDealVendor(el, vendor) {
  const company = vendor.company?.name?.trim();
  const contact = vendor.contact?.name?.trim();
  return el("li", null,
    company ? el("span", { class: "deal-vendor-company" }, company) : null,
    contact ? el("span", { class: "deal-vendor-contact" }, contact) : null,
    vendorContact(el, { phone: vendor.contact?.phone?.trim(), email: vendor.contact?.email?.trim() }),
  );
}

function closedDealVendors(el, vendors = []) {
  if (!vendors.length) return null;
  return el("dl", { class: "deal-vendors", "aria-label": "Vendors" },
    vendorGroups(vendors).map(({ role, rows }) => {
      const label = role.replaceAll("_", " ");
      return el("div", { class: "deal-vendor-group" },
        el("dt", { class: "deal-vendor-role" }, label.charAt(0).toUpperCase() + label.slice(1)),
        el("dd", null,
          el("ul", null,
            rows.map((vendor) => closedDealVendor(el, vendor)),
          ),
        ),
      );
    }),
  );
}

function closedDealReceipt(el, deal, canUndo, feedback) {
  const invoice = invoiceMark(el, deal, canUndo, feedback);
  if (invoice) return invoice;
  const { move, message } = automaticPhaseReceipt(deal, feedback, { showEngineMoves: true, canUndo });
  const undo = move?.action;
  return [
    move
      ? el("div", { class: "auto-move" },
          el("span", null, move.label),
          " ",
          el("time", { datetime: move.day }, move.date),
          move.callTime ? el("div", null, "Call on ", move.callTime) : null,
          undo
            ? el("button", {
                  class: "btn btn-quiet",
                  type: "button",
                  "data-undo-phase": deal.id,
                  "data-event-id": undo.eventId,
                  "data-base-version": undo.version,
                  "data-detail-focus": "phase-undo",
                  "aria-disabled": undo.busy ? "true" : null,
                },
                "Undo",
              )
            : null,
        )
      : null,
    message ? el("p", { class: "auto-move" }, message) : null,
  ];
}

export function renderEndedDealList(view, {
  rows, dealTypeLabel, lost = false, fromEngine = true, unavailable = false,
  unavailableMessage = 'Closed history is unavailable. Refresh to try again.', canUndo = false, feedback = () => null,
}) {
  const { el } = domElements(view.ownerDocument ?? view);
  const search = view.querySelector('#closedSearch').value.trim().toLowerCase();
  const cards = rows.map(deal => {
    const formatted = formatCalendarDate(fromEngine ? calendarDay(deal.closed_on) || '' : deal.closed_on || '');
    const closeDate = fromEngine ? formatted || 'Close date not recorded' : formatted || deal.closed_on || 'Not recorded';
    const facts = [
      { label: 'Client', value: deal.client_name || (!fromEngine && deal.client_ref) || 'Not recorded' },
      ...(fromEngine ? dealTypeFacts(deal, dealTypeLabel) : [{ label: 'Type', value: deal.type || 'Not recorded' }]),
      { label: 'Close date', value: closeDate },
    ];
    if (lost) {
      facts.push({ label: fromEngine ? 'Reason for loss' : 'Reason', value: lossReasonLabel(deal.lost_reason) });
    }
    facts.push({ label: 'Owner', value: ACTOR_LABEL[deal.owner] || deal.owner || 'Unassigned' });
    return { deal, title: dealName(deal.name), facts };
  }).filter(({title, facts}) => !fromEngine || !search ||
    [title, ...facts.flatMap(({value, note}) => [value, note])].some(value => value?.toLowerCase().includes(search)));

  const label = lost ? 'lost' : 'closed';
  view.querySelector('#closedCount').textContent = unavailable ? unavailableMessage
    : `${cards.length} ${label} deal${cards.length === 1 ? '' : 's'}`;
  const empty = unavailable
    ? ""
    : el("p", null, "No ", label, " deals", search || !fromEngine ? " match this search" : "", ".");
  view.querySelector("#closedDealsList").replaceChildren(
    ...childNodes(
      cards.length
        ? cards.map(({ deal, title, facts }) => {
            const receipt = !fromEngine
              ? automaticMark(el, deal)
              : lost
                ? null
                : closedDealReceipt(el, deal, canUndo, feedback(deal.id));
            return el("article", { class: "closed-deal", "data-id": deal.id ?? "" },
              "\n      ", el("h3", null,
                el("button", { type: "button", class: "card-open", "data-open-deal": deal.id ?? "" },
                  String(title ?? ""),
                ),
              ),
              "\n      ", el("dl", null, dealFacts(el, facts)),
              closedDealVendors(el, deal.vendors),
              receipt,
            );
          })
        : empty,
    ),
  );
}

export function automaticPhaseReceipt(deal, entry, { showEngineMoves = false, canUndo = true } = {}) {
  const event = deal.phase_change;
  const day = calendarDay(event?.evidence_date);
  const datedMove = event?.automatic === true && event.event_id && day;
  const feedback = canUndo && (!entry?.eventId || entry.eventId === event?.event_id) ? entry : null;
  const undoableMove = canUndo && event?.undoable !== false && isPhaseMoveReceipt(event) && datedMove;
  const returnsToEndedDeals = undoableMove && (['closed', 'invoiced', 'dead'].includes(event.prior_phase)
    || feedback?.code === 'undo_returns_to_ended_deals');
  const message = returnsToEndedDeals ? 'Undo would return this deal to Closed deals or Lost deals.' : feedback?.message;
  const action = undoableMove && !returnsToEndedDeals && Number.isSafeInteger(deal.seen) && deal.seen >= 0
    ? { eventId: event.event_id, version: deal.seen, busy: Boolean(feedback?.busy) } : null;
  const callTime = event?.source === 'call_capture' ? sourceTime(event.call?.happened_at, undefined, '') : '';
  const move = datedMove && (showEngineMoves || undoableMove) ? { day, date: formatCalendarDate(day), callTime, action, label: event.source === 'invoice' ? 'Closed automatically: Invoice received'
    : isPhaseMoveReceipt(event) && event.phase?.toLowerCase() === 'closed' ? 'Closed automatically' : 'Moved automatically' } : null;
  return { move, message };
}

export function renderPhaseReceipt(deal, { move, message }, legacy, compact = false) {
  const undo = move?.action;
  const button = undo ? `<button class="btn btn-quiet" type="button" data-undo-phase="${esc(deal.id)}" data-event-id="${esc(undo.eventId)}" data-base-version="${undo.version}" data-detail-focus="phase-undo"${undo.busy ? ' aria-disabled="true"' : ''}>Undo</button>` : '';
  if (compact) {
    const receipt = move ? `<details><summary><span>${esc(move.label)}</span><span class="phase-move-evidence"> · <time datetime="${move.day}">${esc(move.date)}</time>${move.callTime ? ` · Call on ${esc(move.callTime)}` : ''}</span></summary></details>` : '';
    const notice = message ? `<p class="phase-move-notice" role="status">${esc(message)}</p>` : '';
    return receipt || notice ? `<div class="auto-move">${receipt}${button}${notice}</div>` : '';
  }
  const mark = move ? `<div class="auto-move"><span>${move.label}</span> <time datetime="${move.day}">${esc(move.date)}</time>${move.callTime ? `<div>Call on ${esc(move.callTime)}</div>` : ''}${button}</div>` : legacy;
  return mark + (message ? `<p class="auto-move">${esc(message)}</p>` : '');
}
export const overdueFlagNode = (el, id, name, overdue) =>
  el("button", { "type": "button", "class": "attention-flag", "data-open": id, "aria-label": `${overdue}, open ${name}` }, overdue);

export function dealItemNodes(el, deal, { today = '', buttons = false, empty = true, board = false, itemOwners } = {}) {
  const rows = dealItemRows(deal, { today, board });
  if (!rows.length) return empty ? el("p", { "class": "deal-items-empty" }, "No action items recorded") : '';
  return [el("p", { "class": "deal-items-label" }, "Still needed:"), el("ol", { "class": "deal-items" },
    rows.map(({ item, href, date, overdue }) => {
    const title = buttons ? dealItemButton(el, deal.id, item)
      : el("a", { "data-home-key": `deal:${deal.id}:${item.id}`, "href": href }, item.title);
    const time = (day, text) => el("time", { "class": "deal-item-due", "datetime": day }, text);
    const owner = itemOwners?.get(item.id);
    const due = itemOwners && dealDueDate(item.due_on);
    const details = itemOwners
      ? [" · ", ACTOR_LABEL[owner] || owner || 'Owner not recorded', " · ", due ? time(due.day, due.date) : 'No due date']
      : date ? time(item.due_on, date) : '';
    return el("li", { "data-overdue": overdue }, title, details, itemInstruction(el, item));
  }),
  )];
}

export function attentionLine(el, deal) {
  const reason = attentionReason(deal);
  return reason ? el("p", { "class": "deal-attention-line" },
    el("span", { "class": "deal-attention-dot", "aria-hidden": "true" }),
    el("span", null, el("strong", null, "Needs attention."), " ", reason),
  ) : '';
}

export function dealItemButton(el, dealId, item, text = item.title, className = '') {
  return el("button", { "type": "button", ...(className ? { "class": className } : null), "data-deal-item": item.id, "data-item-deal": dealId },
    text,
  );
}

export { automaticMark as automaticMoveNode, dealFacts as dealFactNodes, invoiceMark as invoiceCloseNodes };

export function phaseReceiptNodes(el, deal, { move, message }, legacy, compact = false) {
  const undo = move?.action;
  const button = undo ? el("button", { "class": "btn btn-quiet", "type": "button", "data-undo-phase": deal.id, "data-event-id": undo.eventId, "data-base-version": undo.version, "data-detail-focus": "phase-undo", ...(undo.busy ? { "aria-disabled": "true" } : null) },
    "Undo",
  ) : '';
  if (compact) {
    const receipt = move ? el("details", null,
      el("summary", null,
        el("span", null, move.label),
        el("span", { "class": "phase-move-evidence" },
          " · ",
          el("time", { "datetime": move.day }, move.date),
          move.callTime ? ` · Call on ${move.callTime}` : '',
        ),
      ),
    ) : '';
    const notice = message ? el("p", { "class": "phase-move-notice", "role": "status" }, message) : '';
    return receipt || notice ? el("div", { "class": "auto-move" }, receipt, button, notice) : '';
  }
  const mark = move ? el("div", { "class": "auto-move" },
    el("span", null, move.label),
    " ",
    el("time", { "datetime": move.day }, move.date),
    move.callTime ? el("div", null, "Call on ", move.callTime) : '',
    button,
  ) : legacy;
  return [mark, message ? el("p", { "class": "auto-move" }, message) : ''];
}
