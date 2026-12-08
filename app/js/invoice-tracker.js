import { BUSINESS_TIME_ZONE } from './business-date.js';
import {onDialogClosed} from './dialog-lifecycle.js';
import { createClient } from './client.js';
import { invoiceReturnPath, resolveDealroomBoot } from './boot-mode.js';
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from './auto-refresh.mjs';
import { mountLiveRefresh as subscribeLive } from './ui-live-channel.generated.js';
import { mountCommissionInstallment } from './ui-commission-installment.generated.js';
import { readInvoicePayment } from './ui-record-contracts.generated.js';
import { localToday, isCalendarDay } from './calendar-model.js';
import { partnerName } from './visual-system.js';
import { uuidv4 } from './uuid.js';
import { AGES, projectInvoices, validInvoiceTracker, isInvoiceBaseVersion, invoiceSummary, invoiceMoney, invoiceDate, invoiceInstallmentVersion, SPLIT_PENDING } from './invoice-tracker-model.js';
const ownerLabel = owner => partnerName(owner) || 'Unassigned';
const missingAmounts = count => count ? ` · ${count} without a recorded amount` : '';
const statusLabel=row=>row.status==='paid'?'Paid':row.status==='awaiting'?'Awaiting invoice':row.overdue?'Overdue':'Unpaid';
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
    return { ...tracker, entries };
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
  }
  const pageParams = new URL(window.location.href).searchParams;
  const requested = pageParams.get('invoice');
  let requestHandled=false;
  const focusVisible=element=>{const target=element?.isConnected&&!element.disabled&&!element.closest('[inert]')&&element.getClientRects().length?element:$('refreshInvoices');target.focus();};
  function element(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    node.append(...children);
    return node;
  }
  const paragraph = text => element('p', {}, text);
  const missingNote = (count, text) => count ? [element('small', { class: 'invoice-missing' }, `${count} ${text}`)] : [];
  const paint = (target, ...children) => {
    const content = document.createDocumentFragment();
    content.append(...children);
    content.normalize();
    if (target.childNodes.length === content.childNodes.length &&
        [...content.childNodes].every((node, index) => node.isEqualNode(target.childNodes[index]))) return false;
    const key = target.contains(document.activeElement) ? document.activeElement.dataset.invoiceKey : null;
    target.replaceChildren(content);
    if (key) focusVisible([...target.querySelectorAll('[data-invoice-key]')].find(node => node.dataset.invoiceKey === key));
    return true;
  };
  const scoped=()=>rows?.filter(row=>!$('invoiceOwner').value || row.owner===$('invoiceOwner').value);
  function render() {
    const owned=scoped();
    $('invoiceRows').setAttribute('aria-busy',String(!rows));
    $('invoiceUpdated').textContent=updatedLabel(snapshot?.observed_at, BUSINESS_TIME_ZONE);
    if(!owned){paint($('invoiceTotals'));paint($('invoiceAging'));paint($('invoiceRows'),paragraph('Updating…'));return;}
    const totals=invoiceSummary(owned);
    const hasOwedAmount = totals.unpaid > totals.unknown;
    paint($('invoiceTotals'), '\n      ', element('span', { class: 'invoice-total owed' },
      '\n        ', element('span', {}, 'Owed'),
      '\n        ', hasOwedAmount ? element('strong', {}, invoiceMoney(totals.owed))
        : element('strong', { class: 'invoice-missing-amount' }, 'No invoice amounts recorded yet'),
      '\n        ', element('small', {}, `${totals.unpaid} unpaid`),
      ...(hasOwedAmount ? missingNote(totals.unknown, 'without a recorded amount') : []), '\n      '));
    paint($('invoiceAging'), ...totals.buckets.map(bucket => {
      const money = bucket.count > bucket.unknown ? invoiceMoney(bucket.amount) : '';
      const count = `${bucket.count} ${bucket.count===1?'invoice':'invoices'}${money ? missingAmounts(bucket.unknown) : ''}`;
      return element('button', {
        class: 'invoice-chip invoice-age', 'data-age': bucket.index, 'data-invoice-key': `age:${bucket.index}`,
        'aria-pressed': age === bucket.index, 'aria-label': [bucket.label, money, count].filter(Boolean).join(', '),
        title: count,
      }, '\n        ', element('span', { class: 'age-label' }, bucket.label, element('b', { class: 'age-count' }, String(bucket.count))),
      '\n        ', ...(money ? [element('strong', {}, money), ...missingNote(bucket.unknown, 'no amount')] : []), '\n      ');
    }));
    const term=$('invoiceSearch').value.trim().toLocaleLowerCase();
    const visible=owned.filter(row=>(status==='all'||row.status===status)&&(age===null||(row.status==='unpaid'&&row.bucket===age))&&row.name.toLocaleLowerCase().includes(term));
    $('invoiceCount').textContent=`Invoices · ${visible.length}`;$('invoiceFiltered').textContent=age===null?'':AGES[age];
    paint($('invoiceRows'), ...(visible.length ? visible.flatMap(row => {
      const age = element('span', { class: 'row-age' });
      if (row.age !== null) age.append(String(row.age), element('small', {}, 'days',
        element('span', { class: 'row-age-tail' }, row.status === 'paid' ? ' to payment' : ' outstanding')));
      const button = element('button', {
        type: 'button', class: `invoice-row ${row.status}${row.overdue ? ' overdue' : ''}`, 'data-age': row.bucket ?? '',
        'data-invoice-key': row.key, 'data-invoice': row.key,
        ...(row.key === selected ? { 'aria-current': 'true' } : {}),
      }, '\n        ', element('span', {}, element('strong', { title: row.name }, row.name),
        element('span', { class: 'invoice-sub' }, ...(row.splitPending
          ? [element('span', { class: 'invoice-split' }, SPLIT_PENDING), ' · '] : []), ownerLabel(row.owner))),
      '\n        ', element('span', { class: 'row-date' }, row.invoiceDay ? invoiceDate(row.invoiceDay) : ''),
      '\n        ', element('span', { class: 'row-money' }, row.amount === null ? '' : invoiceMoney(row.amount)),
      '\n        ', element('span', { class: 'invoice-state' }, statusLabel(row)),
      '\n        ', age, '\n      ');
      return ['\n      ', button];
    }) : [paragraph('No invoices match')]));
    $('allAges').setAttribute('aria-pressed',String(age===null));
    for(const button of $('invoiceTabs').querySelectorAll('[data-status]'))button.setAttribute('aria-pressed',String(button.dataset.status===status));
    if(selected)renderDetail();
    if(requested&&!requestHandled){const row=rows.find(row=>row.key===requested);if(row){requestHandled=true;openDetail(row.key);}}
  }
  function renderDetail() {
    const row=rows?.find(row=>row.key===selected);
    if(!row){closeDetail();return;}
    $('invoiceDetailTitle').textContent=row.name;
    paint($('invoiceDealAction'), /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(row.deal_id)
      ? element('a', { 'data-invoice-key': `deal:${row.key}`, href: `/deals?deal=${encodeURIComponent(row.deal_id)}` }, 'Open deal')
      : element('span', {}, 'Deal unavailable'));
    const docParams = new URLSearchParams({ deal: row.deal_id, invoice: row.key });
    if (pageParams.get('mode') === 'live') docParams.set('mode', 'live');
    const installments = rows.filter(entry => entry.deal_id === row.deal_id && entry.commission_id)
      .sort((a, b) => (a.invoiceDay ?? a.due_on ?? '9999').localeCompare(b.invoiceDay ?? b.due_on ?? '9999')
        || (a.due_on ?? '').localeCompare(b.due_on ?? '') || a.key.localeCompare(b.key));
    const installment = installments.length > 1 && row.commission_id
      ? installments.indexOf(row) + 1 : null;
    const amount = row.amount === null ? '' : invoiceMoney(row.amount);
    const due = row.due_on ? invoiceDate(row.due_on) : '';
    const invoice = installment ? `installment ${installment} invoice` : 'invoice';
    const status = row.status === 'awaiting' ? 'awaiting invoice' : row.status;
    const question = `About the ${invoice}${amount ? ` for ${amount}` : ''}${due ? ` due ${due}` : ''} (${status}): `;
    // The fragment keeps the draft's invoice facts out of HTTP requests.
    $('invoiceDocAction').href = `/doc-chats?${docParams}#${new URLSearchParams({ question })}`;
    const commissionLabel = row.status === 'paid' ? 'Paid to DoctorCRE'
      : row.status === 'awaiting' ? 'DoctorCRE commission' : 'Owed to DoctorCRE';
    const fact = (label, value, attributes = {}) =>
      element('div', {}, element('span', {}, label), element('strong', attributes, String(value)));
    paint($('invoiceDetailFacts'), '\n      ', element('div', { class: 'invoice-detail-facts' },
      '\n        ', ...(amount ? [fact(commissionLabel, amount)] : []),
      '\n        ', fact('Status', statusLabel(row), { class: 'invoice-status-value' }),
      '\n        ', ...(row.age === null ? [] : [fact(row.status === 'paid' ? 'Days to payment' : 'Days outstanding', row.age)]),
      '\n      '), ...(row.splitPending ? [element('p', { class: 'invoice-split' }, SPLIT_PENDING)] : []));
    paint($('invoiceTimeline'), ...[['Closed', row.closed_on], ['Invoiced', row.invoiceDay], ['Paid', row.received_on]]
      .map(([label, day]) => element('div', { class: day ? 'invoice-milestone done' : 'invoice-milestone' },
        element('strong', {}, label), ...(day ? [element('time', { datetime: day }, invoiceDate(day))] : []))));
    $('invoiceActivity').textContent=row.status==='paid'?`Payment recorded ${invoiceDate(row.received_on)}.`:row.status==='awaiting'?'Waiting for an invoice date.':row.overdue?`Payment due ${invoiceDate(row.due_on)}.`:`Invoiced ${invoiceDate(row.invoiceDay)}.`;
    paint($('invoiceOriginalFacts'), ...[['Installment',installment],['Owner',ownerLabel(row.owner)],['Closed',row.closed_on && invoiceDate(row.closed_on)],['Invoiced',row.invoiceDay && invoiceDate(row.invoiceDay)],['Commission',amount],['Due',due],['Paid',row.received_on && invoiceDate(row.received_on)]]
      .filter(([, value]) => value).flatMap(([label, value]) => [element('dt', {}, label), element('dd', {}, String(value))]));
    $('invoicePayment').hidden=!row.canMarkPaid;
    $('invoicePaidDate').min=row.invoiceDay || '';$('invoicePaidDate').max=today();
    const intent=invoiceStates.get(row.key)?.pending;
    const sending = intent?.readAfter === null;
    $('invoicePaidDate').disabled=Boolean(intent);
    if(intent)$('invoicePaidDate').value=intent.args.received_on;
    $('markInvoicePaid').disabled=preparingPayments.has(row.key) || sending;
    $('markInvoicePaid').textContent=intent && !sending?'Retry payment':'Mark paid';
    if(intent){$('invoicePaymentNotice').hidden=false;$('invoicePaymentNotice').textContent=sending?'Confirming payment…':'Payment confirmation pending.';}
    else $('invoicePaymentNotice').hidden=true;
    renderInstallment(row.deal_id);
  }
  function renderInstallment(deal) {
    const writable = client.recordCommissionInstallment && snapshot?.invoice_status_by_deal?.[deal];
    const current = writable ? deal : null;
    if (current === installmentDeal) return;
    installmentDeal = current;
    const host = $('invoiceInstallment');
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
  // A computer keeps the table beside the drawer; a phone or small touch screen gives the drawer the screen.
  const beside=window.matchMedia?.('(min-width: 1024px)');
  const listening=new window.AbortController();
  const showDetail=()=>beside?.matches ? $('invoiceDetail').show() : $('invoiceDetail').showModal();
  const rowButton=key=>[...$('invoiceRows').querySelectorAll('[data-invoice]')].find(node=>node.dataset.invoice===key);
  function openDetail(key,element) {
    const switching=$('invoiceDetail').open;
    if(!switching || selected!==key){$('invoicePaidDate').value=today();$('invoiceOriginal').open=false;$('invoicePaymentNotice').hidden=true;}
    selected=key;opener=element || document.activeElement;
    render();
    if(!switching)showDetail();
    rowButton(key)?.scrollIntoView?.({block:'nearest'});
  }
  function returnFocus(){
    if(!selected)return;
    const key=selected;selected=null;
    installmentDeal = null;
    $('invoiceInstallment').replaceChildren();
    render();
    focusVisible(rowButton(key) || opener);
  }
  function closeDetail(){ $('invoiceDetail').close();returnFocus(); }
  onDialogClosed($('invoiceDetail'),returnFocus);
  // Rows scroll under the column names, whose height follows how the totals wrap, so that height is the table's scroll padding.
  const columnHead=document.querySelector('.invoice-column-head');
  const columnHeadSize=window.ResizeObserver?new window.ResizeObserver(()=>columnHead.parentElement.style.setProperty('--invoice-head-size',`${columnHead.getBoundingClientRect().height}px`)):null;
  columnHeadSize?.observe(columnHead,{box:'border-box'});
  // Crossing the computer width moves an open drawer between beside the table and over it.
  beside?.addEventListener('change',()=>{if(!$('invoiceDetail').open)return;$('invoiceDetail').close();showDetail();},{signal:listening.signal});
  // Escape closes a drawer open beside the table, as it closes one over it; in the search field it clears the search.
  document.addEventListener('keydown',event=>{
    const detail=$('invoiceDetail');
    if(event.key==='Escape'&&detail.open&&!detail.matches(':modal')&&!event.target.closest?.('#appToolsSlot'))closeDetail();
  },{signal:listening.signal});
  $('closeInvoiceDetail').addEventListener('click',closeDetail);
  $('invoiceRows').addEventListener('click',event=>{const button=event.target.closest('[data-invoice]');if(button)openDetail(button.dataset.invoice,button);});
  $('invoiceTabs').addEventListener('click',event=>{const button=event.target.closest('[data-status]');if(button){status=button.dataset.status;if(['paid','awaiting'].includes(status))age=null;render();}});
  $('invoiceAging').addEventListener('click',event=>{const button=event.target.closest('[data-age]');if(button){age=age===Number(button.dataset.age)?null:Number(button.dataset.age);status='unpaid';render();}});
  $('allAges').addEventListener('click',()=>{age=null;render();});
  $('invoiceSearch').addEventListener('input',render);$('invoiceOwner').addEventListener('change',render);
  $('clearInvoiceFilters').addEventListener('click',()=>{status='all';age=null;$('invoiceSearch').value='';$('invoiceOwner').value='';render();});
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
      const owner=$('invoiceOwner').value;const owners=[...new Set([...rows.map(row=>row.owner),owner].filter(Boolean))].sort();
      const options = [element('option', { value: '' }, 'All owners'),
        ...owners.map(value => element('option', { value }, ownerLabel(value)))];
      if (paint($('invoiceOwner'), ...options)) $('invoiceOwner').value = owner;
      render();
    }catch(error){if(disposed||signal?.aborted)return;$('invoiceNotice').hidden=false;
      const signedOut=[401,403].includes(error?.status);
      const returnTo = invoiceReturnPath(pageParams) ?? '/invoices';
      $('invoiceNotice').replaceChildren(signedOut
        ? element('a', { href: `/auth/login?return_to=${encodeURIComponent(returnTo)}` }, 'Sign in')
        : 'Invoices temporarily unavailable');
      if(signedOut){snapshot=null;rows=null;invoiceStates.clear();paymentStore=null;closeDetail();render();}
      else if(!rows){$('invoiceRows').replaceChildren(paragraph('Invoices unavailable'));$('invoiceRows').setAttribute('aria-busy','false');}
    }
  }
  function selectSavedInstallment(deal) {
    const installment = savedInstallment;
    if (!installment || !rows.some(row => row.key === installment.id)) return;
    savedInstallment = null;
    if (installment.deal === deal && !rows.some(row => row.key === selected)) selected = installment.id;
  }
  const liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: ['invoices'], refresh });
  const auto = mountAutoRefresh({ document, window, refresh: liveRefresh.refresh, periodic: false });
  $('refreshInvoices').addEventListener('click',()=>auto.refresh());
  $('invoicePayment').addEventListener('submit',async event=>{
    event.preventDefault();const row=rows?.find(row=>row.key===selected);
    if(!row?.canMarkPaid || disposed || preparingPayments.has(row.key))return;
    let intent = invoiceStates.get(row.key).pending;
    const replay = Boolean(intent);
    if (intent?.readAfter === null || (!intent && !$('invoicePayment').reportValidity())) return;
    if(!intent){
      const receivedOn=$('invoicePaidDate').value;
      preparingPayments.add(row.key);$('markInvoicePaid').disabled=true;
      let current;
      try{
        const sequence = ++readSequence;
        const next = await client.getInvoiceTracker();
        if (disposed) return;
        if (!validInvoiceTracker(next)) throw new Error('Invalid invoice snapshot');
        if(next.actor!==paymentActor){snapshot=null;rows=null;invoiceStates.clear();paymentStore=null;closeDetail();render();throw new Error('Account changed');}
        if (!snapshot || selected !== row.key) return;
        const displayedVersion = rows.find(item => item.key === row.key)?.base_version;
        applyRead(next, sequence, row.key);
        current = rows.find(item => item.key === row.key);
        render();
        if(!current?.canMarkPaid || current.base_version!==displayedVersion){
          $('invoicePaymentNotice').hidden=false;
          $('invoicePaymentNotice').textContent='Invoice changed. Review its current details before recording payment.';
          return;
        }
      }catch{
        if(!disposed){$('invoicePaymentNotice').hidden=false;$('invoicePaymentNotice').textContent='Payment not sent. Current invoice could not be verified.';}
        return;
      }finally{preparingPayments.delete(row.key);if(!disposed && selected===row.key)$('markInvoicePaid').disabled=false;}
      intent = { args: Object.freeze({ commission_id: current.commission_id, base_version: current.base_version,
        received_on: receivedOn, idempotency_key: uuidv4() }), readAfter: null };
      const payment = invoiceStates.get(row.key);
      payment.pending = intent;
      try{savePayments();}catch{
        payment.pending=null;renderDetail();$('invoicePaymentNotice').hidden=false;$('invoicePaymentNotice').textContent='Payment not recorded. Recovery storage unavailable.';return;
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
    if(refusalMessage){$('invoicePaymentNotice').hidden=false;$('invoicePaymentNotice').textContent=refusalMessage;}
  });
  render();const ready=auto.refresh();
  return {ready,refresh:()=>auto.refresh(),dispose(){disposed=true;listening.abort();columnHeadSize?.disconnect();liveRefresh.dispose();auto.dispose();}};
}
if(typeof document!=='undefined'&&document.getElementById('invoiceRows')){
  const boot=resolveDealroomBoot(window.location);
  createClient(boot.mode,boot.options).then(client=>mountInvoiceTracker({document,window,client})).catch(()=>{document.getElementById('invoiceRows').textContent='Invoices unavailable';});
}
