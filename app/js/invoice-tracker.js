import { BUSINESS_TIME_ZONE } from './ui-business-date.generated.js';
import { createClient } from './ui-client.generated.js';
import { invoiceReturnPath, resolveDealroomBoot } from './ui-boot-mode.generated.js';
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from './ui-auto-refresh.generated.js';
import { mountLiveRefresh as subscribeLive } from './ui-live-channel.generated.js';
import { mountCommissionInstallment } from './ui-commission-installment.generated.js';
import { openDoc, setDocFocus } from './ui-doc-companion.generated.js';
import { button, icon, pane, popover, sheet, tag } from './ui-primitives.generated.js';
import { TOUCH_LAYOUT } from './ui-touch-layout.generated.js';
import { readInvoicePayment, renderBillingReview } from './ui-record-contracts.generated.js';
import { localToday, isCalendarDay } from './ui-calendar-model.generated.js';
import { partnerName } from './ui-visual-system.generated.js';
import { uuidv4 } from './ui-uuid.generated.js';
import { AGES, projectInvoices, validInvoiceTracker, isInvoiceBaseVersion, invoiceSummary, invoiceMoney, invoiceDate, invoiceInstallmentVersion, daysPastDue } from './ui-invoice-tracker-model.generated.js';
const ownerLabel = owner => partnerName(owner) || 'Unassigned';
const missingAmounts = count => count ? ` · ${count} without a recorded amount` : '';
const statusLabel=row=>row.status==='paid'?'Paid':row.status==='awaiting'?'Awaiting invoice':row.overdue?'Overdue':'Unpaid';
const ageText = row => row.age === null ? '—' : row.status === 'paid' ? `Paid in ${row.age} days` : `${row.age} days open`;
// A unit-free share of the whole; a 4% sliver keeps a small but real part visible beside a large one.
const barPercent = (part, whole) => whole > 0 && part > 0 ? Math.max(4, part * 100 / whole) : 0;
const dayCount = days => `${days} ${days === 1 ? 'day' : 'days'}`;
const isEarlierVersion = (version, current) => current != null && (version === null || version < current);
const paymentRefusals = new Map([
  ['version_conflict', 'Invoice changed before the payment could be saved.'],
  ['invoice_not_unpaid', 'Only unpaid invoices can be marked paid.'],
  ['invalid_received_on', 'Enter a valid payment date.'],
  ['invalid_field_value', 'Check the payment details and try again.'],
  ['missing_required', 'Fill in the payment details and try again.'],
  ['payment_date_out_of_range', 'Choose a payment date from the invoice date through today.'],
  ['invoice_not_found', 'This invoice could not be found.'],
  ['key_reuse', 'Review the invoice before trying again.'],
  ['actor_not_provisioned', 'Your account cannot mark this invoice paid.'],
  ['database_refused_the_statement', 'This payment could not be saved.'],
]);
export function mountInvoiceTracker({ document, window, client, today=localToday }) {
  const $=id=>document.getElementById(id);
  let rows=null,status='all',age=null,selected=null,opener=null,disposed=false;
  let snapshot=null, readSequence=0;
  let installmentDeal = null;
  let savedInstallment = null;
  let invoiceStates = new Map();
  const preparingPayments=new Set();
  let paymentStore=null;
  let paymentActor=null;
  function loadPayments(actor) {
    const key=`doctorcre:invoice-payments:v1:${client.mode || 'live'}:${actor}`;
    if(paymentStore===key)return;
    const restored=new Map();
    const saved=JSON.parse(window.sessionStorage.getItem(key) || '[]');
    if(!Array.isArray(saved))throw new Error('Invalid payment recovery');
    for(const args of saved){
      if(!args || typeof args.commission_id!=='string' || !isInvoiceBaseVersion(args.base_version)
        || !isCalendarDay(args.received_on) || typeof args.idempotency_key!=='string' || !args.idempotency_key)throw new Error('Invalid payment recovery');
      restored.set(args.commission_id, { sequence: 0, confirmed: false, pending: { args: Object.freeze(args), readAfter: 0 } });
    }
    paymentStore=key;paymentActor=actor;invoiceStates=restored;
  }
  function savePayments() {
    const requests = [...invoiceStates.values()].flatMap(({ pending }) => pending ? [pending.args] : []);
    window.sessionStorage.setItem(paymentStore, JSON.stringify(requests));
  }
  function confirmPayment(payment) {
    payment.sequence = readSequence;
    payment.confirmed = true;
    payment.pending = null;
    savePayments();
  }
  function withEntry(tracker, id, entry) {
    const entries = tracker.entries.filter(row => row.commission_id !== id);
    if (entry) entries.push(entry);
    return { ...tracker, entries, billing_review: undefined };
  }
  function entriesByCommissionId(tracker) {
    return new Map(tracker?.entries.filter(row => row.commission_id).map(row => [row.commission_id, row]));
  }
  function applyRead(next, sequence, invoiceId) {
    const currentEntries = entriesByCommissionId(snapshot);
    const entries = entriesByCommissionId(next);
    // A save checks only its own invoice, even though the tracker returns the whole list.
    const ids = invoiceId ? [invoiceId] : new Set([...entries.keys(), ...currentEntries.keys()]);
    for (const id of ids) {
      const state = invoiceStates.get(id) ?? { sequence: 0, confirmed: false, pending: null };
      const entry = entries.get(id);
      const current = currentEntries.get(id);
      const stale = sequence <= state.sequence || (state.confirmed && isEarlierVersion(entry?.base_version, current?.base_version));
      const received = entry?.status === 'received' && state.pending;
      const checksSave = received && received.readAfter !== null && sequence > received.readAfter;
      if (stale || (received && !checksSave)) {
        if (current) entries.set(id, current);
        else entries.delete(id);
        continue;
      }
      state.sequence = sequence;
      invoiceStates.set(id, state);
      if (checksSave) confirmPayment(state);
    }
    setSnapshot(invoiceId ? withEntry(snapshot, invoiceId, entries.get(invoiceId))
      : { ...next, entries: [...next.entries.filter(row => !row.commission_id), ...entries.values()] });
  }
  function setSnapshot(next) {
    const projected = projectInvoices(next, { today: today() });
    if (!projected) throw new Error('Invalid invoice snapshot');
    snapshot = next;
    rows = projected;
    renderBillingReview($('billingReview'), snapshot);
  }
  const pageParams = new URL(window.location.href).searchParams;
  const requested = pageParams.get('invoice');
  const phone = window.matchMedia?.(TOUCH_LAYOUT);
  const listening = new window.AbortController();
  const paneHost = $('invoicePaneHost');
  const toggle = $('invoicePaneToggle');
  const filter = $('invoiceFilter');
  const tabs = $('invoiceTabs');
  const clear = $('clearInvoiceFilters');
  const refreshButton = $('appSyncRefresh');
  const refreshIcon = refreshButton?.firstElementChild;
  let requestHandled = false;
  // A computer opens the first invoice beside the table once; closing the pane keeps it closed.
  let arrivalHandled = false;
  const wide = window.matchMedia?.('(min-width: 1280px)');
  let owner = '', overThreshold = false;
  let scope = pageParams.get('view') === 'national' ? 'national' : 'local';
  let visible = [], lastSelected = null;
  let detail = null, clientRead = null;
  let filterPopover;

  paneHost.hidden = !(wide?.matches && !phone?.matches);
  toggle.append(icon('pane'));
  filter.prepend(icon('filter'));
  $('invoiceSearch').before(icon('search'));
  toggle.setAttribute('aria-controls', paneHost.id);
  function element(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    node.append(...children);
    return node;
  }
  const fields = element('div', {});
  fields.append($('invoiceDetails').content.cloneNode(true));
  const field = id => fields.querySelector(`#${id}`);
  const paymentForm = field('invoicePayment');
  const paymentDate = field('invoicePaidDate');
  const paymentNotice = field('invoicePaymentNotice');
  const confirm = field('markInvoicePaid');
  const cancelPayment = field('cancelInvoicePayment');
  const docQuestion = element('input', { class: 'v2-field', 'aria-label': 'Ask Doc about this invoice',
    autocomplete: 'off' });
  const askDoc = element('form', { id: 'invoiceAskDoc', 'aria-label': 'Ask Doc' }, docQuestion,
    element('button', { class: 'v2-btn v2-btn--secondary', type: 'submit' }, icon('spark'), 'Ask Doc'));
  let pickedInvoice = false;
  let clearDocFocus;
  let invoiceSubject;
  askDoc.addEventListener('submit', event => {
    event.preventDefault();
    const row = selectedRow();
    if (!row || disposed) return;
    openDoc(docHref(row, `About ${invoiceSubject}: ${docQuestion.value.trim()}`), { label: row.name });
  });
  const focusVisible = node => {
    (node?.isConnected && !node.disabled && node.getClientRects().length ? node : refreshButton || toggle)?.focus();
  };
  const paint = (target, ...children) => {
    const current = target.childNodes;
    if (current.length === children.length && children.every((child, i) => child.isEqualNode(current[i]))) return;
    const key = target.contains(document.activeElement) ? document.activeElement.dataset.invoiceKey : null;
    target.replaceChildren(...children);
    if (key) focusVisible([...target.querySelectorAll('[data-invoice-key]')].find(node => node.dataset.invoiceKey === key));
  };
  // Cents read quieter than dollars; the text stays the one formatted amount.
  const money = amount => {
    const decimal = amount.lastIndexOf('.');
    return decimal < 0 ? [amount] : [amount.slice(0, decimal), element('span', { class: 'row-cents' }, amount.slice(decimal))];
  };
  function invoiceTag(row) {
    const tone = row.overdue ? 'danger' : { paid: 'ok', unpaid: 'info', awaiting: 'hold' }[row.status];
    return tag(statusLabel(row), tone);
  }
  function renderFreshness() {
    if (!refreshButton) return;
    const observed = snapshot?.observed_at;
    const stamp = updatedLabel(observed, BUSINESS_TIME_ZONE);
    refreshButton.setAttribute('aria-label', `Refresh invoices. ${stamp}`);
    const label = observed
      ? element('span', {}, 'Updated ', element('time', { datetime: observed }, stamp.slice('Updated '.length)))
      : stamp;
    refreshButton.replaceChildren(refreshIcon, label);
  }
  function renderSummary(owned) {
    const totals = invoiceSummary(owned);
    const knownTotal = totals.unpaid === 0 || totals.unpaid > totals.unknown;
    $('invoiceOwed').replaceChildren(...money(knownTotal ? invoiceMoney(totals.owed) : '—'));
    const overdue = owned.filter(row => row.overdue).length;
    $('invoiceUnpaid').replaceChildren(`${totals.unpaid} unpaid`,
      ...(overdue ? [' · ', element('span', { class: 'invoice-overdue' }, `${overdue} overdue`)] : []),
      missingAmounts(totals.unknown));
    paint($('invoiceAging'), ...totals.buckets.map(({ label, index, count, unknown, amount }) => {
      const owed = count === 0 || count > unknown ? invoiceMoney(amount) : '—';
      const segment = element('button', {
        type: 'button', class: 'invoice-age v2-btn v2-btn--secondary', 'data-age': index,
        'data-invoice-key': `age:${index}`, 'aria-pressed': age === index,
        'aria-label': `${label}, ${owed}, ${count} ${count === 1 ? 'invoice' : 'invoices'}${missingAmounts(unknown)}`,
      }, element('span', { class: 'invoice-age-bar', 'aria-hidden': 'true' }),
      element('span', { class: 'invoice-age-label' }, label),
      element('strong', {}, ...money(owed)),
      element('span', { class: 'invoice-age-count', 'aria-hidden': 'true' }, ` ${count}`));
      const share = barPercent(amount, totals.owed);
      segment.style.setProperty('--bucket-color', `var(--age-${index})`);
      segment.style.setProperty('--bucket-share', `${share}%`);
      return segment;
    }));
  }
  function renderRow(row) {
    const invoiceDay = invoiceDate(row.invoiceDay);
    const shortDay = invoiceDay.replace(/,\s*\d{4}$/, '');
    const amount = invoiceMoney(row.amount);
    const commission = row.amount === null
      ? element('span', { class: 'row-money', 'data-empty': 'true' }, amount)
      : element('span', { class: 'row-money' }, ...money(amount));
    const ageLabel = ageText(row);
    const partner = ownerLabel(row.owner);
    return element('button', {
      type: 'button', class: `invoice-row v2-row${row.key === selected ? ' is-selected' : ''}`,
      'data-age': row.bucket ?? '', 'data-invoice-key': row.key, 'data-invoice': row.key,
      'aria-label': `${row.name}, ${partner}, invoiced ${invoiceDay}, ${statusLabel(row)}, ${ageLabel}, commission ${amount}${row.splitLabel ? `, ${row.splitLabel}` : ''}`,
      ...(row.key === selected ? { 'aria-current': 'true' } : {}),
    }, element('strong', { class: 'v2-row-title', title: row.name }, row.name),
    element('span', { class: 'invoice-sub v2-row-meta' },
      ...(row.splitLabel ? [element('span', { class: 'invoice-split' }, row.splitLabel)] : []), partner,
      ...(row.invoiceDay ? [element('span', { class: 'invoice-sub-date' }, ` · ${shortDay}`)] : []),
      ...(row.age === null ? [] : [element('span', { class: 'invoice-sub-age' }, ` · ${ageLabel}`)])),
    element('span', { class: 'row-date' }, invoiceDay),
    element('span', { class: 'invoice-state' }, invoiceTag(row)),
    element('span', { class: 'row-age' }, ageLabel), commission);
  }
  function renderFilters() {
    const chip = (label, key, remove) => {
      const close = button({ kind: 'ghost', label: `Remove filter: ${label}`, icon: 'close', iconOnly: true });
      close.dataset.invoiceKey = key;
      close.addEventListener('click', () => { remove(); render(); focusVisible(clear.hidden ? filter : clear); });
      return element('span', { class: 'v2-chip' }, label, close);
    };
    const search = $('invoiceSearch').value.trim();
    const chips = [];
    if (age !== null) chips.push(chip(AGES[age], 'filter:age', () => { age = null; }));
    if (overThreshold) chips.push(chip('Over $10,000', 'filter:amount', () => { overThreshold = false; }));
    clear.hidden = !chips.length && !search && !owner && status === 'all';
    paint($('invoiceFiltered'), ...chips);
    filter.setAttribute('aria-pressed', String(overThreshold || age !== null));
    for (const control of tabs.querySelectorAll('button')) {
      control.setAttribute('aria-pressed', String(control.dataset.status === status));
    }
    for (const control of $('invoiceScope').querySelectorAll('button')) {
      control.setAttribute('aria-pressed', String(control.dataset.scope === scope));
    }
    for (const control of $('invoiceOwner').querySelectorAll('button')) {
      control.setAttribute('aria-pressed', String(control.dataset.owner === owner));
    }
  }
  function render() {
    renderFreshness();
    $('invoiceRows').setAttribute('aria-busy', String(!rows));
    // The strip keeps its height while loading, so the table below never moves when totals arrive.
    $('invoiceSummary').toggleAttribute('data-loading', !rows);
    const asked = requested && !requestHandled && rows?.find(row => row.key === requested);
    if (asked) scope = asked.national ? 'national' : 'local';
    renderFilters();
    if (!rows) {
      renderBillingReview($('billingReview'), null);
      renderSummary([]);
      visible = [];
      toggle.disabled = true;
      toggle.setAttribute('aria-expanded', 'false');
      $('invoiceCount').textContent = '';
      paint($('invoiceRows'), element('p', {}, 'Updating…'));
      return;
    }
    const scoped = rows.filter(row => row.national === (scope === 'national'));
    const owned = scoped.filter(row => !owner || row.owner === owner);
    renderSummary(owned);
    const term = $('invoiceSearch').value.trim().toLocaleLowerCase();
    visible = owned.filter(row => (status === 'all' || row.status === status)
      && (age === null || (row.status === 'unpaid' && row.bucket === age))
      && (!overThreshold || row.amount > 10000)
      && row.name.toLocaleLowerCase().includes(term));
    $('invoiceCount').textContent = `${visible.length} ${visible.length === 1 ? 'invoice' : 'invoices'}`;
    toggle.disabled = !selected && !visible.length;
    toggle.setAttribute('aria-expanded', String(Boolean(selected)));
    const empty = scoped.length ? 'No invoices match' : `No ${scope === 'national' ? 'national' : 'local'} invoices`;
    paint($('invoiceRows'), ...(visible.length ? visible.map(renderRow) : [element('p', {}, empty)]));
    if (selected) renderDetail();
    if (requested && !requestHandled && rows.some(row => row.key === requested)) {
      requestHandled = true;
      arrivalHandled = true;
      openDetail(requested);
    }
    if (!arrivalHandled) {
      arrivalHandled = true;
      if (!selected && visible.length && wide?.matches && !phone?.matches) openDetail(visible[0].key, null, false);
      else if (!detail) paneHost.hidden = true;
    }
  }

  const dealAvailable = id => /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id);
  const selectedRow = () => rows?.find(row => row.key === selected);
  function docHref(row, question) {
    const params = new URLSearchParams({ deal: row.deal_id, invoice: row.key });
    if (question && pageParams.get('mode') === 'live') params.set('mode', 'live');
    // Keep draft context in the fragment, outside HTTP requests.
    return `/doc-chats?${params}` + (question ? `#${new URLSearchParams({ question })}` : '');
  }
  function renderDetail() {
    const row = selectedRow();
    if (!row) { closeDetail(); return; }
    const amount = invoiceMoney(row.amount);
    detail.querySelector('.v2-pane-title').replaceChildren(...money(amount));
    detail.setAttribute('aria-label', row.name);
    detail.querySelector('.v2-pane-eyebrow').textContent = row.name;
    const open = detail.querySelector('#invoiceOpenDeal');
    open.hidden = !dealAvailable(row.deal_id);
    if (open.hidden) open.removeAttribute('href');
    else open.href = `/deals?deal=${encodeURIComponent(row.deal_id)}`;
    paint(field('invoiceDetailStatus'), invoiceTag(row));
    field('invoiceDue').textContent = invoiceDate(row.due_on);
    const currentDay = today();
    const days = daysPastDue(row, currentDay);
    const dueNote = field('invoiceDueNote');
    let dueText = '';
    if (row.overdue) dueText = `${dayCount(days)} overdue`;
    else if (row.status === 'unpaid' && days !== null) {
      if (days === 0) dueText = 'due today';
      else if (days < 0) dueText = `due in ${dayCount(-days)}`;
    }
    dueNote.classList.toggle('invoice-overdue', row.overdue);
    dueNote.textContent = dueText;
    dueNote.hidden = !dueText;
    field('invoiceAgeLabel').hidden = field('invoiceAge').hidden = row.status !== 'paid';
    field('invoiceAge').textContent = row.age ?? '—';
    field('invoiceSplit').textContent = row.splitLabel;
    field('invoiceSplit').hidden = !row.splitLabel;
    const installments = rows.filter(entry => entry.deal_id === row.deal_id && entry.commission_id)
      .sort((a, b) => (a.invoiceDay ?? a.due_on ?? '9999').localeCompare(b.invoiceDay ?? b.due_on ?? '9999')
        || (a.due_on ?? '').localeCompare(b.due_on ?? '') || a.key.localeCompare(b.key));
    const installment = installments.length > 1 && row.commission_id ? installments.indexOf(row) + 1 : null;
    field('invoiceInstallmentLabel').hidden = field('invoiceInstallmentNumber').hidden = !installment;
    field('invoiceInstallmentNumber').textContent = installment ?? '';
    const invoice = installment ? `installment ${installment} invoice` : 'invoice';
    const status = row.status === 'awaiting' ? 'awaiting invoice' : row.status;
    const subject = `the ${invoice}${row.amount === null ? '' : ` for ${amount}`}${row.due_on ? ` due ${invoiceDate(row.due_on)}` : ''} (${status})`;
    invoiceSubject = subject;
    const draft = `Draft a payment reminder for ${subject}.`;
    const reminder = detail.querySelector('#invoiceReminder');
    reminder.hidden = row.status !== 'unpaid';
    reminder.href = docHref(row, draft);
    if (pickedInvoice) {
      const next = row.status === 'awaiting'
        ? { label: 'Check missing details', question: `What do we still need before sending ${subject}?` }
        : { label: 'Check payment history', question: `Find evidence for ${subject}. Which dates and payments are confirmed?` };
      clearDocFocus = setDocFocus({
        key: `invoice:${row.key}`, label: `${row.name} · ${amount}`, href: docHref(row),
        suggestions: row.status === 'unpaid' ? [next, { label: 'Draft a reminder', question: draft }] : [next],
      });
    }
    paint(field('invoiceTimeline'), ...[['Deal closed', row.closed_on], ['Invoice sent', row.invoiceDay], ['Payment received', row.received_on]]
      .flatMap(([label, day]) => [element('dt', { 'data-step': day ? 'done' : 'pending' }, label), element('dd', {}, day
        ? element('time', { datetime: day }, invoiceDate(day)) : '—')]));

    if (!row.canMarkPaid) paymentForm.hidden = true;
    const intent = invoiceStates.get(row.key)?.pending;
    const sending = intent?.readAfter === null;
    const mark = detail.querySelector('#openInvoicePayment');
    mark.hidden = !row.canMarkPaid || !paymentForm.hidden;
    mark.textContent = intent ? 'Review payment' : 'Mark paid';
    field('invoicePaymentAmount').textContent = amount;
    paymentDate.min = row.invoiceDay || '';
    paymentDate.max = currentDay;
    paymentDate.disabled = Boolean(intent);
    if (intent) paymentDate.value = intent.args.received_on;
    cancelPayment.disabled = confirm.disabled = preparingPayments.has(row.key) || sending;
    confirm.textContent = intent && !sending ? 'Retry payment' : 'Confirm payment';
    paymentNotice.hidden = !intent;
    if (intent) paymentNotice.textContent = sending ? 'Confirming payment…' : 'Payment confirmation pending.';
    renderInstallment(row.deal_id);
    const installmentAction = detail.querySelector('#openInvoiceInstallment');
    installmentAction.hidden = !installmentDeal;
    installmentAction.setAttribute('aria-expanded', String(Boolean(field('invoiceInstallment').firstElementChild?.open)));
  }
  function renderInstallment(deal) {
    const writable = client.recordCommissionInstallment && snapshot?.invoice_status_by_deal?.[deal];
    const current = writable ? deal : null;
    if (current === installmentDeal) return;
    installmentDeal = current;
    const host = field('invoiceInstallment');
    if (!current) {
      host.replaceChildren();
      return;
    }
    mountCommissionInstallment(host, {
      client, deal, today,
      baseVersion: () => invoiceInstallmentVersion(rows ?? [], deal),
      onSaved: id => {
        savedInstallment = { deal, id };
        void auto.revalidate();
      },
      onConflict: () => void auto.revalidate(),
    });
  }
  function showPayment() {
    paymentForm.hidden = false;
    renderDetail();
    focusVisible(paymentDate.disabled ? confirm : paymentDate);
  }
  function showInstallment() {
    const disclosure = field('invoiceInstallment').firstElementChild;
    if (!disclosure) return;
    disclosure.open = !disclosure.open;
    if (disclosure.open) disclosure.querySelector('input:not(:disabled), button:not(:disabled)')?.focus();
    detail.querySelector('#openInvoiceInstallment').setAttribute('aria-expanded', String(disclosure.open));
  }
  function mountDetail(focus = true) {
    const row = selectedRow();
    const makePane = phone?.matches ? sheet : pane;
    const view = makePane({
      docTab: false,
      record: {
        eyebrow: row.name, title: invoiceMoney(row.amount), facts: [],
        renderDetails: body => body.append(fields),
      },
      onClose: () => { if (detail === view) closeDetail(); },
    });
    detail = view;
    view.id = 'invoiceDetail';
    view.querySelector('.v2-pane-title').id = 'invoiceDetailTitle';
    const close = view.querySelector('.v2-pane-band > button');
    close.id = 'closeInvoiceDetail';
    close.setAttribute('aria-label', 'Close invoice');
    const mark = button({ kind: 'primary', label: 'Mark paid' });
    mark.id = 'openInvoicePayment';
    mark.addEventListener('click', showPayment);
    const installment = button({ kind: 'secondary', label: 'Record installment' });
    installment.id = 'openInvoiceInstallment';
    installment.setAttribute('aria-controls', 'invoiceInstallment');
    installment.setAttribute('aria-expanded', String(Boolean(field('invoiceInstallment').firstElementChild?.open)));
    installment.addEventListener('click', showInstallment);
    const reminder = element('a', { id: 'invoiceReminder', class: 'v2-btn v2-btn--secondary' }, 'Draft reminder');
    view.querySelector('.v2-pane-actions').append(mark, installment, reminder);
    view.querySelector('.v2-pane-body').after(askDoc);
    close.before(element('a', { id: 'invoiceOpenDeal', class: 'v2-btn v2-btn--quiet' }, 'Open deal', icon('arrow-up-right')));
    paneHost.hidden = false;
    paneHost.replaceChildren(view);
    render();
    if (phone?.matches) view.showModal();
    if (focus) close.focus({ preventScroll: true });
  }
  const rowButton = key => [...$('invoiceRows').querySelectorAll('[data-invoice]')].find(node => node.dataset.invoice === key);
  function openDetail(key, from, focus = true) {
    const first = !detail;
    // The wide ledger previews a row on arrival. Only an intentional selection scopes Ask Doc.
    pickedInvoice = focus;
    if (selected !== key) {
      // A docked pane eases its new invoice in; the phone sheet keeps its own rise.
      const body = detail?.matches('.v2-pane:not(.v2-sheet)') && detail.querySelector('.v2-pane-body');
      if (body) {
        delete body.dataset.entering;
        void body.offsetWidth;
        body.dataset.entering = '';
      }
      docQuestion.value = '';
      const previousDeal = selectedRow()?.deal_id;
      selected = lastSelected = key;
      const row = selectedRow();
      docQuestion.placeholder = `Ask about ${row.name}`;
      paymentForm.hidden = paymentNotice.hidden = true;
      paymentDate.value = today();
      if (row.deal_id !== previousDeal) readClient(row.deal_id);
    }
    opener = from || rowButton(key);
    if (first) mountDetail(focus);
    else render();
    rowButton(key)?.scrollIntoView?.({ block: 'nearest' });
  }
  function readClient(deal) {
    clientRead?.abort();
    const target = field('invoiceClient');
    const label = field('invoiceClientLabel');
    target.textContent = '';
    label.hidden = target.hidden = true;
    if (!client.getDeal || !dealAvailable(deal)) return;
    const request = new window.AbortController();
    clientRead = request;
    void client.getDeal(deal, { signal: request.signal }).then(result => {
      const name = result?.deal?.client_name;
      if (!request.signal.aborted && typeof name === 'string' && name.trim()) {
        target.textContent = name;
        label.hidden = target.hidden = false;
      }
    }).catch(error => {
      if (!request.signal.aborted) console.warn('Could not read invoice client name', { name: error?.name });
    });
  }
  function closeDetail() {
    if (!detail) return;
    const key = selected;
    selected = null;
    detail = null;
    clearDocFocus?.();
    clearDocFocus = undefined;
    docQuestion.value = '';
    clientRead?.abort();
    paneHost.firstElementChild?.close?.();
    paneHost.replaceChildren();
    paneHost.hidden = true;
    installmentDeal = null;
    field('invoiceInstallment').replaceChildren();
    render();
    focusVisible(rowButton(key) || opener);
  }
  function placeTabs() {
    const destination = phone?.matches ? $('invoicePhoneTabs') : toggle.parentElement;
    destination.prepend(tabs);
    if (detail) mountDetail();
  }
  phone?.addEventListener('change', placeTabs, { signal: listening.signal });
  placeTabs();
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && detail && !phone?.matches
        && filter.getAttribute('aria-expanded') !== 'true' && !event.target.closest?.('#appToolsSlot')) closeDetail();
  }, { signal: listening.signal });
  toggle.addEventListener('click', () => {
    if (detail) closeDetail();
    else {
      const row = visible.find(row => row.key === lastSelected) ?? visible[0];
      if (row) openDetail(row.key, toggle);
    }
  });
  cancelPayment.addEventListener('click', () => {
    paymentForm.hidden = true;
    renderDetail();
    focusVisible(detail?.querySelector('#openInvoicePayment'));
  });
  $('invoiceRows').addEventListener('click', event => {
    const control = event.target.closest('[data-invoice]');
    if (control) openDetail(control.dataset.invoice, control);
  });
  tabs.addEventListener('click', event => {
    const control = event.target.closest('[data-status]');
    if (!control) return;
    status = control.dataset.status;
    if (status === 'paid' || status === 'awaiting') age = null;
    render();
  });
  $('invoiceScope').addEventListener('click', event => {
    const control = event.target.closest('[data-scope]');
    if (!control || control.dataset.scope === scope) return;
    scope = control.dataset.scope;
    const url = new URL(window.location.href);
    if (scope === 'national') url.searchParams.set('view', 'national');
    else url.searchParams.delete('view');
    window.history.replaceState(window.history.state, '', url);
    render();
  });
  $('invoiceAging').addEventListener('click', event => {
    const control = event.target.closest('button[data-age]');
    if (!control) return;
    const index = Number(control.dataset.age);
    age = age === index ? null : index;
    if (age !== null && (status === 'paid' || status === 'awaiting')) status = 'all';
    render();
  });
  $('invoiceSearch').addEventListener('input', render);
  $('invoiceOwner').addEventListener('click', event => {
    const control = event.target.closest('[data-owner]');
    if (!control) return;
    owner = control.dataset.owner;
    render();
  });
  filter.addEventListener('click', () => {
    if (filter.getAttribute('aria-expanded') === 'true') { filterPopover?.close(); return; }
    const option = button({ kind: 'quiet', label: 'Over $10,000' });
    option.setAttribute('aria-pressed', String(overThreshold));
    option.addEventListener('click', () => {
      overThreshold = !overThreshold;
      filterPopover.close();
      render();
      filter.focus();
    });
    filterPopover = popover(filter, option);
    option.focus();
  });
  clear.addEventListener('click', () => {
    status = 'all'; age = null; owner = ''; overThreshold = false; $('invoiceSearch').value = '';
    render();
    filter.focus();
  });
  async function refresh({signal}={}) {
    try{
      const sequence = ++readSequence;
      const next = await client.getInvoiceTracker({ signal });
      if (disposed || signal?.aborted) return;
      if (!validInvoiceTracker(next)) throw new Error('Invalid invoice snapshot');
      loadPayments(next.actor);
      const selectedDeal = rows?.find(row => row.key === selected)?.deal_id;
      applyRead(next, sequence);
      selectSavedInstallment(selectedDeal);
      $('invoiceNotice').hidden = true;
      render();
    }catch(error){if(disposed||signal?.aborted)return;$('invoiceNotice').hidden=false;
      renderBillingReview($('billingReview'), null);
      const signedOut=[401,403].includes(error?.status);
      const returnTo = invoiceReturnPath(pageParams) ?? '/invoices';
      $('invoiceNotice').replaceChildren(signedOut
        ? element('a', { href: `/auth/login?return_to=${encodeURIComponent(returnTo)}` }, 'Sign in')
        : 'Invoices temporarily unavailable');
      if(signedOut){snapshot=null;rows=null;invoiceStates.clear();paymentStore=null;closeDetail();render();}
      else if(!rows){$('invoiceRows').replaceChildren(element('p', {}, 'Invoices unavailable'));$('invoiceRows').setAttribute('aria-busy','false');if(!detail)paneHost.hidden=true;}
    }
  }
  function selectSavedInstallment(deal) {
    const installment = savedInstallment;
    if (!installment || !rows.some(row => row.key === installment.id)) return;
    savedInstallment = null;
    if (installment.deal === deal && !rows.some(row => row.key === selected)) {
      selected = lastSelected = installment.id;
      docQuestion.value = '';
      paymentForm.hidden = true;
    }
  }
  const liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: ['invoices'], refresh });
  const auto = mountAutoRefresh({ document, window, refresh: liveRefresh.refresh, periodic: false });
  if (refreshButton) {
    refreshButton.disabled = false;
    refreshButton.addEventListener('click', () => auto.refresh(), { signal: listening.signal });
  }
  paymentForm.addEventListener('submit',async event=>{
    event.preventDefault();const row=rows?.find(row=>row.key===selected);
    if(!row?.canMarkPaid || paymentForm.hidden || disposed || preparingPayments.has(row.key))return;
    let intent = invoiceStates.get(row.key).pending;
    const replay = Boolean(intent);
    if (intent?.readAfter === null || (!intent && !paymentForm.reportValidity())) return;
    if(!intent){
      const receivedOn=paymentDate.value;
      preparingPayments.add(row.key);
      cancelPayment.disabled = confirm.disabled = true;
      let current;
      try{
        const sequence = ++readSequence;
        const next = await client.getInvoiceTracker();
        if (disposed) return;
        if (!validInvoiceTracker(next)) throw new Error('Invalid invoice snapshot');
        if(next.actor!==paymentActor){snapshot=null;rows=null;invoiceStates.clear();paymentStore=null;closeDetail();render();throw new Error('Account changed');}
        if (!snapshot || selected !== row.key) return;
        applyRead(next, sequence, row.key);
        current = rows.find(item => item.key === row.key);
        render();
        if(!current?.canMarkPaid || current.base_version !== row.base_version || current.amount !== row.amount){
          paymentNotice.hidden=false;
          paymentNotice.textContent='Invoice changed. Review its current details before recording payment.';
          return;
        }
      }catch{
        if(!disposed){paymentNotice.hidden=false;paymentNotice.textContent='Payment not sent. Current invoice could not be verified.';}
        return;
      } finally {
        preparingPayments.delete(row.key);
        if (!disposed && selected === row.key) cancelPayment.disabled = confirm.disabled = false;
      }
      intent = { args: Object.freeze({ commission_id: current.commission_id, base_version: current.base_version,
        received_on: receivedOn, idempotency_key: uuidv4() }), readAfter: null };
      const payment = invoiceStates.get(row.key);
      payment.pending = intent;
      try{savePayments();}catch{
        payment.pending=null;renderDetail();paymentNotice.hidden=false;paymentNotice.textContent='Payment not recorded. Recovery storage unavailable.';return;
      }
    }
    intent.readAfter = null;
    renderDetail();
    const paymentEntry = snapshot.entries.find(entry => entry.commission_id === row.key);
    let receipt,refusalMessage;
    try{receipt=readInvoicePayment(await client.markInvoicePaid(intent.args));}
    catch(error){
      const code=error?.payload?.error;
      refusalMessage=paymentRefusals.get(code);
      // An offline replay says nothing about the original unanswered request.
      if(!replay&&code==='offline')refusalMessage='Payment not recorded. You are offline.';
      if(!replay&&[401,403].includes(error?.status))refusalMessage='Payment not recorded.';
    }
    if(disposed)return;
    const payment = invoiceStates.get(row.key);
    if (payment?.pending === intent) {
      if(receipt?.id === intent.args.commission_id && receipt.received_on === intent.args.received_on
        && isEarlierVersion(intent.args.base_version, receipt.base_version)
        && !isEarlierVersion(receipt.base_version, paymentEntry.base_version)
        && receipt.received_on >= paymentEntry.commission_invoiced_on){
        const paid = { ...paymentEntry, status: 'received', base_version: receipt.base_version, received_on: receipt.received_on };
        confirmPayment(payment);
        setSnapshot(withEntry(snapshot, row.key, paid));
        render();
      } else if (refusalMessage) {
        payment.pending = null;
        savePayments();
      } else {
        intent.readAfter = readSequence;
        if (selected === row.key) renderDetail();
      }
    }
    await auto.revalidate();
    if(disposed || selected!==row.key)return;
    renderDetail();
    if(refusalMessage){paymentNotice.hidden=false;paymentNotice.textContent=refusalMessage;}
  });
  render();const ready=auto.refresh();
  return {ready,refresh:()=>auto.refresh(),dispose(){disposed=true;clearDocFocus?.();listening.abort();clientRead?.abort();filterPopover?.close();liveRefresh.dispose();auto.dispose();}};
}
if(typeof document!=='undefined'&&document.getElementById('invoiceRows')){
  const boot=resolveDealroomBoot(window.location);
  createClient(boot.mode,boot.options).then(client=>mountInvoiceTracker({document,window,client})).catch(()=>{document.getElementById('invoiceRows').textContent='Invoices unavailable';});
}
