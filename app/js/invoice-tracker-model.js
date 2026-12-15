import { AWAITING_INVOICE_PREFIX } from './boot-mode.js';
import { localToday, isCalendarDay as date } from './calendar-model.js';
import { isInvoiceBaseVersion, validateInvoiceSnapshot } from './ui-record-contracts.generated.js';
const DAY = 86_400_000;
export const AGES = ['0–30 days', '31–60 days', '61–90 days', '91+ days'];
export { invoiceHref } from './boot-mode.js';
const invoiceKey = row => row.commission_id || `${AWAITING_INVOICE_PREFIX}${row.deal_id}`;
export { isInvoiceBaseVersion };
export function validInvoiceTracker(payload) {
  return validateInvoiceSnapshot(payload, date, invoiceKey);
}

function splitLabel(payload, row) {
  const take = payload.your_take_by_deal?.[row.deal_id];
  if (take != null) return `Your take ${invoiceMoney(take)} (deal)`;
  const pending = take === null || payload.invoice_status_by_deal?.[row.deal_id]?.allocation === 'pending';
  return row.commission_id && pending ? 'Split pending' : '';
}
export const daysPastDue = (row, today) => row.due_on ? Math.floor((Date.parse(today) - Date.parse(row.due_on)) / DAY) : null;

export function invoiceInstallmentVersion(rows, deal) {
  return rows.reduce((version, row) => row.deal_id === deal && row.commission_id && row.base_version > (version ?? 0)
    ? row.base_version : version, null);
}
// The Engine's flag decides; until it arrives, the deal's own national-account marks do, as on Deals.
const nationalAccount = row => typeof row.is_national_account === 'boolean' ? row.is_national_account
  : row.workspace_kind === 'national_account' || Boolean(row.account_client_id);
// One projection decides status, invoice age and Home attention. Client-benefit
// values are deliberately outside this contract, including unknown amounts.
export function projectInvoices(payload, { today = localToday(), scope = 'team' } = {}) {
  if (!validInvoiceTracker(payload) || !date(today)) return null;
  return payload.entries.filter(row => scope !== 'mine' || row.owner === payload.actor).map(row => {
    const invoiceDay = row.commission_id ? row.commission_invoiced_on : row.invoiced_on;
    const status = row.status === 'received' ? 'paid' : invoiceDay && row.status !== 'expected' ? 'unpaid' : 'awaiting';
    const age = status === 'awaiting' ? null : Math.max(0, Math.floor((Date.parse(status === 'paid' ? row.received_on : today) - Date.parse(invoiceDay)) / DAY));
    const bucket = age === null ? null : age > 90 ? 3 : age > 60 ? 2 : age > 30 ? 1 : 0;
    return { ...row, key: invoiceKey(row), invoiceDay, status, age, bucket,
      amount: row.gross_amount === null ? null : Number(row.gross_amount), national: nationalAccount(row),
      splitLabel: splitLabel(payload, row),
      overdue: status === 'unpaid' && row.due_on !== null && row.due_on < today,
      canMarkPaid: status === 'unpaid' && Boolean(row.commission_id) };
  }).sort((a, b) => Number(b.overdue) - Number(a.overdue) || (b.age ?? -1) - (a.age ?? -1) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}
export function invoiceSummary(rows) {
  const unpaid = rows.filter(row => row.status === 'unpaid');
  return { unpaid: unpaid.length, owed: unpaid.reduce((sum,row)=>sum+(row.amount ?? 0),0),
    unknown: unpaid.filter(row=>row.amount===null).length, awaiting: rows.filter(row=>row.status==='awaiting').length,
    paid: rows.filter(row=>row.status==='paid').length,
    buckets: AGES.map((label,index)=>{
      const entries=unpaid.filter(row=>row.bucket===index);
      return {label, index, count:entries.length, unknown:entries.filter(row=>row.amount===null).length,
        amount:entries.reduce((sum,row)=>sum+(row.amount ?? 0),0)};
    }) };
}
export const invoiceMoney = value => value === null ? '—' : new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(value);
export const invoiceDate = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : '—';
