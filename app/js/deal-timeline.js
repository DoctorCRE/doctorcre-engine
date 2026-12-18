import { createMcpRequests } from './ui-mcp-requests.generated.js';
import { createCurrentRead } from './ui-current-read.generated.js';
import { sessionFetch } from './ui-private-session.generated.js';

import { businessDay } from './ui-business-date.generated.js';
import { COLUMNS, columnBySlug, columnByValue, noteText, PHASE_DATE_KIND } from './ui-pipeline-model.generated.js';
import { escapeText, fieldLabel, readableValue } from './ui-change-receipts.generated.js';
import { sourceTime } from './ui-email-source-line.generated.js';
import { concise, isEngineDealDetail, PARKING_REASONS } from './ui-local-deals-model.generated.js';
import { ACTOR_LABEL, authorLabel, dealTypeLabel, knownAuthor } from './ui-client.generated.js';
import { dealActivityContacts, emailActivity, isEmailActivity, recentDay } from './ui-activity-phrasing.generated.js';

const DAY = 86400000;
const esc = escapeText;
// Wire kinds, never prose matching or dates inferred from lease duration.
const DATE_KINDS = [
  { kind: 'loi_expiry', label: 'LOI expiry', aliases: ['loi', 'loi_due'], saveKind: 'loi_expiry', deadline: true },
  { kind: 'due_diligence', label: 'Due diligence', aliases: ['due_diligence_deadline', 'dd_deadline'], saveKind: 'due_diligence', deadline: true },
  { kind: 'lease_commencement', label: 'Lease commencement', aliases: ['commencement'] },
  { kind: 'lease_expiration', label: 'Lease expiration', saveKind: 'lease_end', deadline: true },
  { kind: 'rent_start', label: 'Rent start', aliases: ['rent_commencement'], saveKind: 'rent_start' },
  { kind: 'option_window', label: 'Option notice', aliases: ['option_exercise'], saveKind: 'option_notice', deadline: true },
  { kind: PHASE_DATE_KIND, label: 'Phase effective date', saveKind: PHASE_DATE_KIND },
  { kind: 'other', label: 'Other', saveKind: 'other' },
];

export const CRITICAL_DATE_OPTIONS = DATE_KINDS.flatMap(({ saveKind, label }) => saveKind ? [[saveKind, label]] : []);
const dateKind = kind => kind && DATE_KINDS.find(d => d.kind === kind || d.saveKind === kind || d.aliases?.includes(kind));

function criticalDateLabel(kind, definition = dateKind(kind)) {
  const words = kind?.replace(/[_-]+/g, ' ') || '';
  return definition?.label || words.charAt(0).toUpperCase() + words.slice(1);
}

export function calendarDay(value) {
  if (typeof value !== 'string') return null;
  const day = value.slice(0,10);
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return null;
  const stamp = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10) === day ? day : null;
}
const today = now => businessDay(new Date(now));
export function dateCaption(day) {
  return day ? new Date(day+'T12:00:00Z').toLocaleDateString([], {month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}) : '—';
}
export function countdown(date, now = Date.now()) {
  if (!calendarDay(date.day)) return { state:'unknown', text:'—' };
  if (date.status === 'cleared') return {state:'complete',text:'Cleared'};
  if (date.status === 'passed') return {state:'past',text:'Passed'};
  const days = Math.round((Date.parse(date.day)-Date.parse(today(now)))/DAY);
  if (!days) return {state:'today',text:date.deadline ? 'Due today' : 'Today'};
  if (days > 0) return {state:days <= 7 && date.deadline ? 'soon':'upcoming',text:`in ${spanText(days)}`};
  return {state:'past',text:`${spanText(-days)} ago`};
}
const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const spanText = days => days > 60 ? plural(Math.round(days / 30.4), 'month') : plural(days, 'day');
function dateReview(date) {
  if (date.review_reason === 'conflict') return 'Review the confirmed date before accepting this proposal.';
  if (date.review_reason === 'overdue') return 'This proposed date has passed. Review it before confirming.';
  if (date.review_reason === 'superseded') return date.status === 'proposed'
    ? 'Review the newer terms. This proposal no longer applies.'
    : 'Review the changed terms. This confirmed date stays active until resolved.';
  return '';
}
const canConfirm = date => date.review_reason !== 'superseded' && date.review_reason !== 'conflict';

export function dealTimeline(detail, now = Date.now(), dateDecisions = false) {
  const entryByPhase = new Map();
  for (const [phase, value] of Object.entries(detail.deal.phase_started_on || {})) {
    const column = columnBySlug(phase) || columnByValue(phase);
    const day = calendarDay(value);
    if (column && day) entryByPhase.set(column.slug, day);
  }
  const phases = COLUMNS.map(c => ({...c,day:entryByPhase.get(c.slug) || null,current:detail.deal.phase === c.value}));
  const lease = detail.lease?.status === 'current' ? detail.lease : null;
  const recordedDates = [...(detail.critical_dates || [])];
  if (lease) {
    if (calendarDay(lease.commencement_on)) recordedDates.unshift({id:`lease-${lease.id}-commencement`,kind:'lease_commencement',due_on:lease.commencement_on,note:lease.evidence_ref,source:lease.source});
    if (calendarDay(lease.expiration_on)) recordedDates.push({id:`lease-${lease.id}-expiration`,kind:'lease_expiration',due_on:lease.expiration_on,note:lease.evidence_ref,source:lease.source});
  }
  const rows = recordedDates.map((row,i) => {
    const definition = dateKind(row.kind);
    const value = row.due_on ?? row.date;
    const original = noteText(row.note);
    const namedOther = row.kind === 'other' && !isEngineDealDetail(detail) && original;
    const kindLabel = criticalDateLabel(row.kind, definition);
    return {dateState:calendarDay(value) ? 'dated' : value == null || value === '' ? 'missing' : 'invalid',id:row.id || `date-${i}`,kind:definition?.kind || row.kind,label:namedOther || kindLabel || row.label || 'Date',
      day:calendarDay(value),original:namedOther ? '' : original,
      evidence:row.source_reference || row.source || '',status:row.status,
      ...(row.review_reason && { review_reason: row.review_reason }),deadline:Boolean(definition?.deadline)};
  });
  // Co-located dates share a card, preserving every original and status.
  const grouped = new Map();
  const undated = rows.filter(row => !row.day);
  for (const row of rows.filter(row => row.day)) {
    const key = dateDecisions && isSavedDate(row) ? row.id
      : JSON.stringify([row.kind, row.day, row.status || '', row.kind === 'other' ? row.original || row.label : null]);
    const existing = grouped.get(key);
    const references = [dateReview(row),row.original,row.evidence].filter(Boolean);
    if (existing) existing.references.push(...references);
    else grouped.set(key,{...row,references});
  }
  const dates = [...grouped.values()].map(({references,...row}) => ({...row,
    original:[...new Set(references)].join('\n\n')})).sort((a,b) => a.day.localeCompare(b.day));
  const entries = (detail.entries || []).filter(e => e.source !== 'hold').map(e => ({...e, day:calendarDay(e.when), type:e.kind}));
  return {phases,dates,undated,entries,today:today(now)};
}

const isSavedDate = row => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(row.id);
// Settled dates no longer matter for what is coming; Activity keeps their history.
const SETTLED = new Set(['cleared', 'done', 'dropped', 'passed']);
const unsettled = d => !SETTLED.has(d.status);
const DATE_STATES = new Map([['proposed','Proposed'], ['open','Confirmed'], ['cleared','Done'], ['done','Done'], ['dropped','Dropped'], ['passed','Passed']]);
// A confirmed date passes on its own; Drop is only for one recorded in error.
const DATE_RESOLUTIONS = new Map([['dropped', 'Drop']]);
const dateStatus = (d, count) => d.status === 'open' && count.state === 'past' ? 'Passed' : DATE_STATES.get(d.status);
const dateAsk = resolution => `<button type="button" class="btn" data-date-ask="${resolution}">${DATE_RESOLUTIONS.get(resolution)}</button>`;
const dateFormId = id => `critical-date-form-${id}`;
function dateDecisionsHtml(date) {
  const proposed = date.status === 'proposed';
  return date.status === 'open' || proposed ? `
    <form id="${esc(dateFormId(date.id))}" data-date-decision="${esc(date.id)}"${proposed ? ' data-proposal="true"' : ''}>
      <div class="date-reason" hidden>
        <label>Reason <input name="reason" required maxlength="1000" data-detail-focus="date-reason:${esc(date.id)}"></label>
        <button type="submit" class="btn"></button>
        <button type="button" class="btn btn-quiet" data-date-ask="">Cancel</button>
      </div>
      <div class="date-actions">
        ${proposed && canConfirm(date) ? '<button type="submit" class="btn" value="confirm" formnovalidate>Confirm</button>' : ''}
        ${dateAsk('dropped')}
      </div>
    </form>` : '';
}
// A resolution needs a reason, asked in place; an empty choice goes back to the actions.
export function askDateReason(form, resolution) {
  const label = DATE_RESOLUTIONS.get(resolution);
  const panel = form.querySelector('.date-reason');
  form.querySelector('.date-actions').hidden = Boolean(label);
  panel.hidden = !label;
  if (!label) return;
  const submit = panel.querySelector('[type="submit"]');
  submit.value = resolution;
  submit.textContent = label;
}

function tileDay(day, now) {
  const sameYear = day.slice(0, 4) === today(now).slice(0, 4);
  return new Date(`${day}T12:00:00Z`).toLocaleDateString([], sameYear
    ? { weekday:'short', month:'short', day:'numeric', timeZone:'UTC' }
    : { month:'short', day:'numeric', year:'numeric', timeZone:'UTC' });
}
// The name is the tile's one button; its hit area stretches over the whole tile.
function dateTile(d, body, { proposed = false, panel }) {
  const panelId = `critical-date-${d.id}`;
  return `<article class="critical-date" data-date-id="${esc(d.id)}" data-state="${body.state}">
    <h3><button type="button" class="date-open" popovertarget="${esc(panelId)}" data-detail-focus="date-open:${esc(d.id)}">${esc(d.label)}</button>${d.review_reason ? '<span class="date-proposed">Review</span>' : proposed ? '<span class="date-proposed">proposed</span>' : ''}</h3>
    ${body.html}
    <div popover id="${esc(panelId)}" class="date-panel" role="dialog" aria-label="${esc(d.label)}">${panel}</div></article>`;
}
// A dated row's original already folds in its source; an undated row keeps them apart.
function datePanel(d, status, decided) {
  return `<h3>${esc(d.label)}</h3>
    <p>${d.day ? `<time datetime="${esc(d.day)}">${esc(dateCaption(d.day))}</time>` : 'Date not recorded'}${status ? ` · ${esc(status)}` : ''}</p>
    ${d.original ? `<p class="note-original">${esc(d.original)}</p>` : ''}${!d.day && d.evidence ? `<p class="date-source">Source: ${esc(d.evidence)}</p>` : ''}
    ${decided ? dateDecisionsHtml(d) : ''}`;
}
function datedTile(d, now, dateDecisions) {
  const decided = dateDecisions && isSavedDate(d);
  const proposed = decided && d.status === 'proposed';
  const count = countdown(d, now);
  const day = `<time datetime="${esc(d.day)}">${esc(tileDay(d.day, now))}</time>`;
  const until = `<strong data-countdown="${esc(d.day)}" data-deadline="${Boolean(d.deadline)}" data-date-status="${esc(d.status || '')}">${esc(count.text)}</strong>`;
  const confirm = proposed && canConfirm(d) ? `<button type="submit" class="btn date-confirm" form="${esc(dateFormId(d.id))}" value="confirm" formnovalidate>Confirm</button>` : '';
  return dateTile(d, { state: count.state, html: `<p>${day}<span>${until}${confirm}</span></p>` },
    { proposed, panel: datePanel(d, decided && dateStatus(d, count), decided) });
}
function undatedTile(d) {
  const text = d.dateState === 'missing' ? 'Date not recorded' : 'Date unavailable';
  return dateTile(d, { state: 'unknown', html: `<p><strong>${text}</strong>${d.status ? `<small>Status: ${esc(d.status)}</small>` : ''}</p>` },
    { panel: datePanel(d, d.status, false) });
}

// One row, soonest first; the add tile closes it, or one line says there are none.
export function renderCriticalDates(detail, now = Date.now(), dateDecisions = false, canAdd = false) {
  const view = dealTimeline(detail, now, dateDecisions);
  const tiles = [
    ...view.dates.filter(unsettled).map(d => datedTile(d, now, dateDecisions)),
    ...view.undated.filter(unsettled).map(undatedTile),
  ];
  const addDate = 'type="button" popovertarget="addDatePanel" data-detail-focus="add-date"';
  const body = tiles.length
    ? `${tiles.join('')}${canAdd ? `<button ${addDate} class="critical-date-add" aria-label="Add date">+</button>` : ''}`
    : `<p class="critical-dates-empty">No critical dates${canAdd ? `<button ${addDate} class="btn">+ Add date</button>` : ''}</p>`;
  return `<section class="critical-dates" data-detail-read="dates" aria-label="Critical dates">${body}</section>`;
}

export const timelineActor = actor => knownAuthor(actor) ?? (actor ? 'Automatically' : '');
const activityLabels = { call: 'Call', email: 'Email', meeting: 'Meeting' };
const closedMoney = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', trailingZeroDisplay: 'stripIfInteger' });

export function changeText({ verb, field, new_value }, planTours) {
  if (planTours && verb === 'cancel-tour') return 'Tour cancelled';
  if (field === 'phase') {
    const phase = new_value === 'dead' ? 'Lost' : columnBySlug(new_value)?.label || readableValue(field, new_value);
    return `Moved to ${phase}`;
  }
  if (field === 'operating_state') {
    if (new_value?.state === 'parked') {
      const reason = PARKING_REASONS.get(new_value.reason);
      const note = typeof new_value.note === 'string' ? new_value.note : '';
      return ['Parked', reason, note].filter(Boolean).join(' · ');
    }
    const state = typeof new_value === 'string' ? new_value : readableValue(field, new_value);
    return /^(active|active work)$/i.test(state) ? 'Active again' : state;
  }
  if (field === 'attention' && typeof new_value === 'boolean') {
    return new_value ? 'Needs attention' : 'Needs attention cleared';
  }
  const label = field === 'won_value' ? 'Closed value' : fieldLabel(field);
  let value = readableValue(field, new_value, { actorLabel: timelineActor });
  if (field === 'won_value' && Number.isFinite(new_value)) value = closedMoney.format(new_value);
  if (typeof new_value === 'string' && new_value.length === 10 && calendarDay(new_value)) value = dateCaption(new_value);
  return label ? `${label} · ${value}` : 'Deal changed';
}

const OLD_HISTORY_ACTION = new Map(Object.entries({
  'add-critical-date': 'Added a critical date',
  'add-premises': 'Added space to the deal',
  'backfill-document-attachments:document.attachments': 'Added document attachments',
  'complete-action:status': 'Finished a next step',
  'complete-one-action:status': 'Finished a next step',
  'create-national-market-deal': 'Opened a national account deal',
  'dismiss-email-proposal': 'Dismissed an email suggestion',
  import: 'Imported the deal',
  'log-activity': 'Logged an activity',
  'log-decision:decision': 'Added a decision',
  'new-deal': 'Opened the deal',
  'prepare-document:document': 'Prepared a document',
  'reattach-deal:client_id': 'Linked the deal to a client',
  'record-counter': 'Logged a counteroffer',
  'record-finding:address': 'Checked the address',
  'record-finding:code_requirement': 'Checked building code requirements',
  'record-finding:discrepancy': 'Checked for a discrepancy',
  'record-finding:market_study': 'Added market research',
  'record-finding:verified': 'Ran a verification check',
  'register-client-portal:client_portal': 'Set up the client website',
  'resolve-post-call-candidate:next_action': 'Confirmed a next step from a call',
  'set-lead': 'Changed the deal owner',
  'set-market-agent:market_agent': 'Changed the market agent',
  'set-next-action': 'Set a next step',
  'set-next-action:next_date': 'Changed the next step date',
  'set-next-step:next_step': 'Changed the next step',
  'update-deal:closed_on': 'Changed the closing date',
  'update-deal:invoiced_on': 'Changed the invoice date',
  'update-deal:lane': 'Changed the board lane',
  'update-deal:notes_path': 'Updated where the deal notes are kept',
  'update-deal:outcome': 'Changed the deal outcome',
  'update-deal:phase': 'Changed the phase',
  'update-deal:salesforce_id': 'Changed the Salesforce reference',
}));

const historicalActor = slug => timelineActor(slug) || 'Author unavailable';
// As a field value, a partner's machine sign-in names that partner; as an author it is the automation.
const HISTORY_PARTNER = { ...ACTOR_LABEL, 'joe-local': ACTOR_LABEL.joe, 'dell-local': ACTOR_LABEL.dell };
const historicalPartner = slug => typeof slug === 'string' && Object.hasOwn(HISTORY_PARTNER, slug) ? HISTORY_PARTNER[slug] : undefined;
const words = value => value.replace(/(^|[_-]+)([a-z])/g, (_, separator, letter) =>
  separator ? ' ' + letter : letter.toUpperCase());
function historicalDay(value) {
  const day = calendarDay(value);
  return day ? dateCaption(day) : 'Date unavailable';
}
const COUNTER_BASIS = new Map([
  ['usd_sf_yr', 'per square foot per year'], ['usd_sf_mo', 'per square foot per month'],
  ['usd_mo_gross', 'gross per month'], ['usd_yr_gross', 'gross per year'],
]);

const OLD_ACTIVITY_NAMES = new Map([
  ...Object.entries(activityLabels),
  ['email_in', 'Email received'], ['email_out', 'Email sent'], ['text', 'Text message'],
  ['counter_sent', 'Counteroffer sent'], ['counter_received', 'Counteroffer received'],
  ['loi', 'Letter of intent'], ['lease_signed', 'Lease signed'],
]);
const OLD_SUGGESTION_NAMES = new Map([
  ['file_to_deal', 'File email to this deal'], ['possible_new_deal', 'Possible new deal'],
  ['phase_move', 'Move to another phase'], ['next_step', 'Set a next step'], ['reply_draft', 'Draft a reply'],
]);
const OLD_HISTORY_KIND = new Map([
  ['add-critical-date', ['Date type', criticalDateLabel]],
  ['log-activity', ['Activity type', kind => OLD_ACTIVITY_NAMES.get(kind) || words(kind)]],
  ['dismiss-email-proposal', ['Suggestion type', kind => OLD_SUGGESTION_NAMES.get(kind) || words(kind)]],
]);

// References to old rows carry no display name. Only show facts the event actually held.
const OLD_HISTORY_FACTS = {
  name: ['Deal name'], client_name: ['Client'],
  phase: ['Phase', value => value === 'dead' ? 'Lost' : columnBySlug(value)?.label || words(value)],
  deal_type: [fieldLabel('kind'), words], market: ['Market'], agent_name: ['Market agent'],
  market_agent: ['Market agent'], lead: ['Deal owner', historicalPartner], owner: ['Assigned to', historicalPartner],
  assignee: ['Assigned to', historicalPartner], set_by: ['Set by', historicalActor],
  lane: ['Board lane', words], next_action: ['Next step'], next_step: ['Next step'],
  description: ['Next step'], summary: ['Summary'], reason: ['Reason'], outcome: ['Outcome', words],
  status: ['Status', words], closed_on: ['Closing date', historicalDay], invoiced_on: ['Invoice date', historicalDay],
  next_date: ['Next step date', historicalDay], due: ['Due date', historicalDay], due_on: ['Due date', historicalDay],
  found: ['Result', value => value ? 'Found' : 'Nothing found'], expires_on: ['Expires', historicalDay],
  proposes_correction: ['Suggested correction to', words], source: ['Where it came from'],
  building_created: ['New building added'], spaces: ['Spaces'], ownership: ['Owners listed'],
  client_portal_url: ['Client website'],
  salesforce_id: ['Salesforce reference'], round: ['Round'], side: ['From', words],
  rate: ['Rate', value => closedMoney.format(value)],
  basis: ['Rate basis', value => COUNTER_BASIS.get(value) || 'Details unavailable'],
  template: ['Template', words], filled: ['Fields filled'], owed: ['Fields still needed'],
  attachments: ['Attachments', value =>
    [value.pdf && 'PDF', value.working && 'Working copy'].filter(Boolean).join(', ') || 'None'],
  dropped_post_call_action_ids: ['Earlier call follow-ups cleared', value => String(value.length)],
};

function historicalValue(value, format) {
  if (value == null || value === '') return 'None';
  if (format) return format(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

function importedFacts({ verb, old_value, new_value }) {
  const before = old_value ?? {};
  const after = new_value ?? {};
  const kind = OLD_HISTORY_KIND.get(verb);
  const facts = { ...OLD_HISTORY_FACTS, ...(kind ? { kind } : {}),
    ...(verb === 'new-deal' ? { reason: [fieldLabel('reason'), value => dealTypeLabel(value) || words(value)] } : {}) };
  return Object.entries(facts).flatMap(([key, [label, format]]) => {
    const had = Object.hasOwn(before, key);
    const has = Object.hasOwn(after, key);
    const oldText = had ? historicalValue(before[key], format) : undefined;
    const newText = has ? historicalValue(after[key], format) : undefined;
    // A new value with no name drops the fact: the old name alone would read as current.
    if (has && newText === undefined) return [];
    if (oldText !== undefined && newText !== undefined && oldText !== newText) {
      return [after[key] === null ? `${label} cleared (was ${oldText})` : `${label}: ${oldText} to ${newText}`];
    }
    const text = newText ?? oldText;
    return text === undefined ? [] : [`${label}: ${text}`];
  }).join('\n');
}

export function importedHistoryEntries(history) {
  if (!Array.isArray(history)) return [];
  return history.filter(entry => entry?.imported === true).reverse().map(event => {
    const key = event.field == null ? event.verb : `${event.verb}:${event.field}`;
    const known = OLD_HISTORY_ACTION.get(key);
    return {
      id: typeof event.id === 'string' ? event.id : key,
      when: event.recorded_at,
      actor: historicalActor(event.actor),
      action: known || 'Earlier deal activity',
      facts: known ? importedFacts(event) : '',
    };
  });
}

export function renderImportedDealHistory(history) {
  const rows = importedHistoryEntries(history);
  if (!rows.length) return '';
  return `<section aria-labelledby="old-deal-history"><h2 id="old-deal-history">History from the old system</h2><ol class="workspace-events">${rows.map(event =>
    `<li><b>${esc(event.actor)}</b> <time datetime="${esc(event.when)}">${esc(sourceTime(event.when))}</time>
      <div>${esc(event.action)}</div>${event.facts ? `<p class="note-original">${esc(event.facts)}</p>` : ''}</li>`).join('')}</ol></section>`;
}

export function renderDealTimeline(detail, now = Date.now()) {
  const view = dealTimeline(detail,now);
  return `<section class="deal-timeline" data-detail-read="timeline" aria-label="Deal phases and timeline"><h3>Phase timeline</h3><ol class="phase-rail">${view.phases.map(p => `<li${p.current ? ' aria-current="step"' : ''}><span>${esc(p.label)}</span>${p.day ? `<time datetime="${esc(p.day)}">${esc(dateCaption(p.day))}</time>` : ''}</li>`).join('')}</ol></section>`;
}

function updatePreview(entries, detail, now) {
  const [entry] = entries;
  const count = `${entries.length} update${entries.length === 1 ? '' : 's'}`;
  if (isEmailActivity(entry.kind ?? '')) {
    const summary = emailActivity({
      summary: entry.summary,
      contacts: dealActivityContacts(detail.participants, detail.deal),
      properties: detail.properties ?? [],
    });
    const when = recentDay(entry.when, today(now)) || 'Date not recorded';
    return `${concise(summary, 72)} ${when} · ${count}`;
  }
  const date = new Date(entry.when || NaN);
  const day = Number.isFinite(date.getTime())
    ? date.toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' })
    : 'Date not recorded';
  return `${count} · ${day} · ${concise(entry.summary, 72)}`;
}

export function renderDealUpdates(detail, now = Date.now(), { engineSignIn = false, noteHtml = esc } = {}) {
  const entries = (detail.entries || []).filter(e => e.source !== 'document' && (e.source !== 'hold' || calendarDay(e.holdUntil) > today(now)))
    .map(e => e.source === 'hold' ? {...e, kind:`Held until ${dateCaption(calendarDay(e.holdUntil))}`} : e);
  if (!entries.length) return '';
  const notes = engineSignIn && isEngineDealDetail(detail) ? (detail.thread || []).filter(note => note.kind === 'note') : [];
  const activityIds = new Set([...(detail.activities || []), ...notes]
    .map(activity => activity.id)
    .filter(id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)));
  const attribution = id => activityIds.has(id)
    ? `<button type="button" class="btn" data-attribution-id="${esc(id)}" aria-expanded="false">Show deal attribution</button>`
    : '';
  return `<section class="deal-updates" data-detail-read="updates" aria-label="Deal updates"><h3>Updates</h3>${entries.length ? `<details class="updates-history"><summary data-detail-focus="update-history"><span>${esc(updatePreview(entries, detail, now))}</span></summary>${(detail.activities || []).length >= 50 ? '<p class="updates-scope">Includes the latest 50 activities; older activities may be omitted.</p>' : ''}${entries.map(e => `<article class="deal-note" data-id="${esc(e.id)}" data-kind="${esc(e.kind)}"><div class="timeline-entry-top"><b>${esc(authorLabel(e.actor))}</b><time datetime="${esc(e.when || '')}">${esc(sourceTime(e.when, undefined, 'Date not recorded'))}</time></div><small>${esc(e.kind)}</small><p>${noteHtml(e.summary)}</p>${attribution(e.id)}${e.original && e.original !== e.summary ? `<details><summary data-detail-focus="entry-original:${esc(e.id)}">Read full update</summary><p class="note-original">${noteHtml(e.original)}</p></details>` : ''}</article>`).join('')}</details>` : '<p>No updates recorded.</p>'}</section>`;
}
export function updateCountdowns(root, now = Date.now()) {
  for (const node of root.querySelectorAll('[data-countdown]')) {
    const value = countdown({day:node.dataset.countdown,deadline:node.dataset.deadline === 'true',status:node.dataset.dateStatus},now);
    node.textContent = value.text; node.closest('.critical-date').dataset.state = value.state;
  }
}

function createActivityAttributionRead(options = {}) {
  const request = createMcpRequests(options);
  return async (activityId, signal) => {
    const result = await request('read-activity-deal-attribution', { activity_id: activityId }, { signal });
    if (result.kind === 'authorization') throw Object.assign(new Error('Sign in to read attribution'), { status: result.status });
    if (result.kind !== 'payload' || result.isError) throw new Error('Activity attribution unavailable');
    return result.payload;
  };
}
export function mountActivityAttribution(root, { engineSignIn = false, read = createActivityAttributionRead(), load = () => import('./ui-activity-attribution.generated.js'), onDenied = () => {} } = {}) {
  const current = createCurrentRead();
  let selected = null, view = null, host = null, busy = false, disposed = false;
  function clear(returnFocus = true) {
    current.invalidate(); busy = false;
    view?.dispose(); view = null; host?.remove(); host = null;
    const trigger = selected; selected = null;
    root.querySelectorAll('[data-attribution-id]').forEach(button => { button.disabled = false; button.setAttribute('aria-expanded','false'); });
    if (returnFocus && trigger?.isConnected) trigger.focus();
  }
  async function show(trigger) {
    if (busy || disposed || !root.isConnected) return;
    clear(false); selected = trigger; busy = true;
    trigger.setAttribute('aria-expanded','true');
    root.querySelectorAll('[data-attribution-id]').forEach(button => { button.disabled = button !== trigger; });
    host = document.createElement('div'); root.append(host);
    host.setAttribute('role','status'); host.textContent = 'Loading deal attribution…';
    const container = host;
    await current.run(async operation => {
      const module = await operation.read(load());
      view = module.mountActivityAttributionView(container, () => clear(), () => void show(trigger));
      view.update({kind:'loading'});
      const activityId = trigger.dataset.attributionId;
      if (engineSignIn) {
        const response = await operation.read(sessionFetch(`/api/engine/activities/${encodeURIComponent(activityId)}/deal-attribution`, {
          signal: operation.signal,
        }));
        return module.decodeEngineActivityDealAttribution(response);
      }
      const response = await operation.read(read(activityId, operation.signal));
      return module.parseActivityDealAttribution(response, activityId);
    }, {
      success(value) { view.update({kind:'result',value}); },
      failure(error) {
        if ([401,403].includes(error?.status)) { retire(); onDenied(error); return; }
        const timedOut = error?.code === 'read_timeout' || error?.name === 'TimeoutError';
        if (view) view.update({kind: engineSignIn && timedOut ? 'sign-in' : 'failure'});
        else {
          container.textContent = 'Deal attribution could not be loaded. ';
          const retry = document.createElement('button'); retry.type='button'; retry.className='btn'; retry.textContent='Retry attribution';
          retry.onclick=()=>void show(trigger); container.append(retry);
        }
      },
    });
    if (selected === trigger && host === container) {
      busy = false;
      root.querySelectorAll('[data-attribution-id]').forEach(button => { button.disabled = false; });
    }
  }
  const click = event => { const trigger = event.target.closest?.('[data-attribution-id]'); if (trigger && root.contains(trigger)) void show(trigger); };
  const keydown = event => { if (event.key === 'Escape' && selected) { event.preventDefault(); event.stopPropagation(); clear(); } };
  root.addEventListener('click',click); window.addEventListener('keydown',keydown,true);
  const retire = () => { disposed = true; clear(false); current.dispose(); root.removeEventListener('click',click); window.removeEventListener('keydown',keydown,true); window.removeEventListener('doctorcre-session-invalidated',retire); };
  window.addEventListener('doctorcre-session-invalidated',retire);
  return {dispose:retire};
}

const dateAskNode = (el, resolution) => el("button", { "type": "button", "class": "btn", "data-date-ask": resolution }, DATE_RESOLUTIONS.get(resolution));

function dateDecisionNodes(el, date) {
  const proposed = date.status === 'proposed';
  return date.status === 'open' || proposed ? el("form", { "id": dateFormId(date.id), "data-date-decision": date.id, "data-proposal": proposed ? "true" : null },
    el("div", { "class": "date-reason", "hidden": "" },
      el("label", null,
        "Reason ",
        el("input", { "name": "reason", "required": "", "maxlength": "1000", "data-detail-focus": `date-reason:${date.id}` }),
      ),
      el("button", { "type": "submit", "class": "btn" }),
      el("button", { "type": "button", "class": "btn btn-quiet", "data-date-ask": "" }, "Cancel"),
    ),
    el("div", { "class": "date-actions" },
      "\n        ",
      proposed && canConfirm(date) ? el("button", { "type": "submit", "class": "btn", "value": "confirm", "formnovalidate": "" }, "Confirm") : '',
      "\n        ",
      dateAskNode(el, 'dropped'),
      "\n      ",
    ),
  ) : '';
}

function dateTileNode(el, d, body, { proposed = false, panel }) {
  const panelId = `critical-date-${d.id}`;
  return el("article", { "class": "critical-date", "data-date-id": d.id, "data-state": body.state },
    el("h3", null,
      el("button", { "type": "button", "class": "date-open", "popovertarget": panelId, "data-detail-focus": `date-open:${d.id}` }, d.label),
      proposed || d.review_reason ? el("span", { "class": "date-proposed" }, d.review_reason ? "Review" : "proposed") : '',
    ),
    "\n    ",
    body.content,
    "\n    ",
    el("div", { "popover": "", "id": panelId, "class": "date-panel", "role": "dialog", "aria-label": d.label }, panel),
  );
}

function datePanelNodes(el, d, status, decided) {
  return [el("h3", null, d.label), el("p", null, d.day ? el("time", { "datetime": d.day }, dateCaption(d.day)) : 'Date not recorded', status ? ` · ${status}` : ''), "\n    ", d.original ? el("p", { "class": "note-original" }, d.original) : '', !d.day && d.evidence ? el("p", { "class": "date-source" }, "Source: ", d.evidence) : '', "\n    ", decided ? dateDecisionNodes(el, d) : ''];
}

function datedTileNode(el, d, now, dateDecisions) {
  const decided = dateDecisions && isSavedDate(d);
  const proposed = decided && d.status === 'proposed';
  const count = countdown(d, now);
  const day = el("time", { "datetime": d.day }, tileDay(d.day, now));
  const until = el("strong", { "data-countdown": d.day, "data-deadline": Boolean(d.deadline), "data-date-status": d.status || '' }, count.text);
  const confirm = proposed && canConfirm(d) ? el("button", { "type": "submit", "class": "btn date-confirm", "form": dateFormId(d.id), "value": "confirm", "formnovalidate": "" },
    "Confirm",
  ) : '';
  return dateTileNode(el, d, { state: count.state, content: el("p", null, day, el("span", null, until, confirm)) },
    { proposed, panel: datePanelNodes(el, d, decided && dateStatus(d, count), decided) });
}

function undatedTileNode(el, d) {
  const text = d.dateState === 'missing' ? 'Date not recorded' : 'Date unavailable';
  return dateTileNode(el, d, { state: 'unknown', content: el("p", null, el("strong", null, text), d.status ? el("small", null, "Status: ", d.status) : '') },
    { panel: datePanelNodes(el, d, d.status, false) });
}

export function criticalDateNodes(el, detail, now = Date.now(), dateDecisions = false, canAdd = false) {
  const view = dealTimeline(detail, now, dateDecisions);
  const tiles = [
    ...view.dates.filter(unsettled).map(d => datedTileNode(el, d, now, dateDecisions)),
    ...view.undated.filter(unsettled).map(d => undatedTileNode(el, d)),
  ];
  const addDate = { type: "button", popovertarget: "addDatePanel", "data-detail-focus": "add-date" };
  const body = tiles.length
    ? [tiles, canAdd ? el("button", { ...addDate, "class": "critical-date-add", "aria-label": "Add date" }, "+") : '']
    : el("p", { "class": "critical-dates-empty" },
      "No critical dates",
      canAdd ? el("button", { ...addDate, "class": "btn" }, "+ Add date") : '',
    );
  return el("section", { "class": "critical-dates", "data-detail-read": "dates", "aria-label": "Critical dates" }, body);
}

export function dealTimelineNodes(el, detail, now = Date.now()) {
  const view = dealTimeline(detail,now);
  return el("section", { "class": "deal-timeline", "data-detail-read": "timeline", "aria-label": "Deal phases and timeline" },
    el("h3", null, "Phase timeline"),
    el("ol", { "class": "phase-rail" },
      view.phases.map(p => el("li", { ...(p.current ? { "aria-current": "step" } : null) },
          el("span", null, p.label),
          p.day ? el("time", { "datetime": p.day }, dateCaption(p.day)) : '',
        )),
    ),
  );
}

export function dealUpdateNodes(el, detail, now = Date.now(), { engineSignIn = false, noteNodes = value => value } = {}) {
  const entries = (detail.entries || []).filter(e => e.source !== 'document' && (e.source !== 'hold' || calendarDay(e.holdUntil) > today(now)))
    .map(e => e.source === 'hold' ? {...e, kind:`Held until ${dateCaption(calendarDay(e.holdUntil))}`} : e);
  if (!entries.length) return '';
  const notes = engineSignIn && isEngineDealDetail(detail) ? (detail.thread || []).filter(note => note.kind === 'note') : [];
  const activityIds = new Set([...(detail.activities || []), ...notes]
    .map(activity => activity.id)
    .filter(id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)));
  const attribution = id => activityIds.has(id)
    ? el("button", { "type": "button", "class": "btn", "data-attribution-id": id, "aria-expanded": "false" }, "Show deal attribution")
    : '';
  return el("section", { "class": "deal-updates", "data-detail-read": "updates", "aria-label": "Deal updates" },
    el("h3", null, "Updates"),
    entries.length ? el("details", { "class": "updates-history" },
      el("summary", { "data-detail-focus": "update-history" },
        el("span", null, updatePreview(entries, detail, now)),
      ),
      (detail.activities || []).length >= 50 ? el("p", { "class": "updates-scope" }, "Includes the latest 50 activities; older activities may be omitted.") : '',
      entries.map(e => el("article", { "class": "deal-note", "data-id": e.id, "data-kind": e.kind },
          el("div", { "class": "timeline-entry-top" },
            el("b", null, authorLabel(e.actor)),
            el("time", { "datetime": e.when || '' }, sourceTime(e.when, undefined, 'Date not recorded')),
          ),
          el("small", null, e.kind),
          el("p", null, noteNodes(e.summary)),
          attribution(e.id),
          e.original && e.original !== e.summary ? el("details", null,
            el("summary", { "data-detail-focus": `entry-original:${e.id}` }, "Read full update"),
            el("p", { "class": "note-original" }, noteNodes(e.original)),
          ) : '',
        )),
    ) : el("p", null, "No updates recorded."),
  );
}
