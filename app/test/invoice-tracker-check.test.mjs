import test from 'node:test';
import assert from 'node:assert/strict';
import { daysPastDue, projectInvoices, invoiceSummary, validInvoiceTracker, invoiceHref } from '../js/invoice-tracker-model.js';
import { invoiceTrackerFixture, createInvoiceFixture } from '../js/invoice-tracker-fixture.js';
import { createLiveClient } from '../js/live-client.js';
import { readHomeDashboard } from '../js/home-dashboard-model.js';

const today='2026-10-02';
const payload=()=>invoiceTrackerFixture(today);
test('due dates count calendar days before, on, and after today', () => {
 for (const [due_on, days] of [['2026-09-01', 31], [today, 0], ['2026-10-04', -2], [null, null]]) {
  assert.equal(daysPastDue({ due_on }, today), days);
 }
});
test('aging buckets retain unknown amounts separately from confirmed zero',()=>{
 const data=payload();data.entries=[{...data.entries[0],gross_amount:null},{...data.entries[1],gross_amount:'0'}];
 const summary=invoiceSummary(projectInvoices(data,{today}));
 assert.equal(summary.buckets[0].unknown,1);assert.equal(summary.buckets[0].amount,0);
 assert.equal(summary.buckets[1].unknown,0);assert.equal(summary.buckets[1].amount,0);
});
test('fixture binds receipt keys to the immutable request and requires a key',async()=>{
 const adapter=createInvoiceFixture({today:()=>today}),data=await adapter.getInvoiceTracker();
 const args={commission_id:data.entries[0].commission_id,base_version:1,received_on:today,idempotency_key:'K'};
 await assert.rejects(adapter.markInvoicePaid({...args,idempotency_key:undefined}),e=>e.payload.error==='missing_idempotency_key');
 const receipt=await adapter.markInvoicePaid(args);
 for(const changed of [{commission_id:data.entries[1].commission_id},{received_on:'2026-10-01'},{base_version:2}])
  await assert.rejects(adapter.markInvoicePaid({...args,...changed}),e=>e.payload.error==='key_reuse');
 assert.deepEqual(await adapter.markInvoicePaid({...args}),receipt);
 assert.equal((await adapter.getInvoiceTracker()).entries[1].status,'invoiced');
});
test('invoice dates use the shared calendar rule with strict date-only inputs',async()=>{
 for(const day of ['0099-01-01','2026-02-30','2026-10-01T00:00:00Z']){
  const data=payload();data.entries[0].due_on=day;assert.equal(validInvoiceTracker(data),false,day);
  const adapter=createInvoiceFixture({today:()=>today});
  await assert.rejects(adapter.markInvoicePaid({commission_id:data.entries[0].commission_id,base_version:1,received_on:day,idempotency_key:day}),e=>e.payload.error==='invalid_received_on',day);
 }
});
test('receipt transport bounds a hung fetch and hung body without replay',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const phase of ['fetch','body']){
  let writes=0,signal;
   const bodyStarted = Promise.withResolvers();
  const client=createLiveClient({writeTimeoutMs:20,fetchImpl:async(_,init)=>{writes++;signal=init.signal;
    return phase==='fetch'?new Promise(()=>{}):{ok:true,json:()=>{bodyStarted.resolve();return new Promise(()=>{});}};}});
   const pending=client.markInvoicePaid({commission_id:'demo',base_version:1,received_on:today,idempotency_key:'hung'});
   if(phase==='body') await bodyStarted.promise;
   t.mock.timers.tick(20);
   await assert.rejects(pending);
   assert.equal(writes,1);assert.equal(signal.aborted,true);
 }
});
test('awaiting is a normal closed-deal state; commission amounts remain separate from benefits',()=>{
 const data=payload();data.entries[0].won_value=9999999;
 const rows=projectInvoices(data,{today});const waiting=rows.find(row=>row.status==='awaiting');
 assert.equal(waiting.age,null);assert.equal(waiting.amount,null);assert.equal(waiting.canMarkPaid,false);
 assert.equal(invoiceSummary(rows).owed,47600);assert.equal(rows.find(row=>row.deal_id==='demo-invoice-deal-1').amount,12500);
 assert.equal(invoiceSummary(rows).awaiting,1);assert.equal(invoiceSummary(rows).paid,1);
});
test('age buckets cover boundaries; overdue requires an explicit past due date; paid age freezes',()=>{
 for(const [age,bucket] of [[0,0],[30,0],[31,1],[60,1],[61,2],[90,2],[91,3]]){
  const data=payload();data.entries=[data.entries[0]];data.entries[0].commission_invoiced_on=new Date(Date.parse(today)-age*86400000).toISOString().slice(0,10);
  data.entries[0].due_on=null;const row=projectInvoices(data,{today})[0];assert.equal(row.age,age);assert.equal(row.bucket,bucket);assert.equal(row.overdue,false);
 }
 const rows=projectInvoices(payload(),{today});assert.equal(rows.filter(row=>row.overdue).length,3);
 const paid=rows.find(row=>row.status==='paid');assert.equal(paid.age,16);assert.equal(projectInvoices(payload(),{today:'2026-10-12'}).find(row=>row.key===paid.key).age,16);
});
test('one commission identity per installment; expected installments do not start aging',()=>{
 const data=payload();const row=data.entries[0];data.entries.push({...row,commission_id:'demo-second-installment',status:'expected',commission_invoiced_on:null,due_on:null,gross_amount:'3000'});
 const rows=projectInvoices(data,{today});assert.equal(rows.length,7);assert.equal(rows.find(row=>row.key==='demo-second-installment').status,'awaiting');
 assert.equal(invoiceSummary(rows).owed,47600);assert.equal(projectInvoices(data,{today,scope:'mine'}).some(row=>row.owner==='dell'),false);
});
test('invalid or incomplete snapshots remain unavailable rather than false zero',()=>{
 for(const change of [d=>d.schema_version='unversioned',d=>delete d.observed_at,d=>delete d.entries[0].commission_invoiced_on,d=>d.entries[0].gross_amount='NaN',d=>delete d.entries[0].invoiced_on,d=>d.entries.push(d.entries[0]),d=>d.entries[0].received_on='2026-02-30',d=>d.entries[0].status='received']){
  const data=payload();change(data);assert.equal(validInvoiceTracker(data),false);assert.equal(projectInvoices(data,{today}),null);
 }
 assert.equal(projectInvoices({...payload(),entries:[]},{today}).length,0);
});
test('fixture receipt changes one commission, guards date/version and replays the same key',async()=>{
 const adapter=createInvoiceFixture({today:()=>today});const before=await adapter.getInvoiceTracker();const first=before.entries[0];
 const args={commission_id:first.commission_id,base_version:first.base_version,received_on:today,idempotency_key:'demo-pay'};
 await assert.rejects(adapter.markInvoicePaid({...args,base_version:9}),e=>e.payload.error==='version_conflict');
 await assert.rejects(adapter.markInvoicePaid({...args,received_on:'2026-02-30'}),e=>e.payload.error==='invalid_received_on');
 await assert.rejects(adapter.markInvoicePaid({...args,received_on:'2026-10-03'}),e=>e.payload.error==='payment_date_out_of_range');
 const receipt=await adapter.markInvoicePaid(args);assert.deepEqual(await adapter.markInvoicePaid(args),receipt);
 const after=await adapter.getInvoiceTracker();assert.equal(after.entries[0].status,'received');assert.equal(after.entries[0].received_on,today);assert.deepEqual(after.entries.slice(1),before.entries.slice(1));assert.equal(after.entries[0].gross_amount,first.gross_amount);
});
test('live snapshot uses authenticated MCP and caller cancellation; receipt preserves its explicit identity',async()=>{
 const calls=[];const live=createLiveClient({fetchImpl:async(path,init)=>{calls.push({path,init});return new Response(JSON.stringify({result:{content:[{text:JSON.stringify(payload())}]}}));}});
 const signal=new AbortController().signal;await live.getInvoiceTracker({signal});const args={commission_id:'demo',base_version:1,received_on:today,idempotency_key:'demo-intent'};await live.markInvoicePaid(args);
 assert.deepEqual(calls.map(call=>JSON.parse(call.init.body).params.name),['read-invoice-tracker','record-commission-receipt']);assert.deepEqual(JSON.parse(calls[1].init.body).params.arguments,args);assert.ok(calls.every(call=>call.path==='/mcp'&&call.init.credentials==='same-origin'));assert.ok(calls[0].init.signal);
});
test('Home reads the same invoice snapshot and fails closed when it is malformed',async()=>{
 const client={getBoard:async()=>({actor:'joe',deals:[]}),getLeadBoard:async()=>({leads:[]}),getInvoiceTracker:async()=>payload()};
 const result=await readHomeDashboard(client, { now: () => Date.parse('2026-10-01T15:00:00Z') });assert.equal(result.reads.invoices.state,'read');assert.equal(projectInvoices(result.invoices,{today}).filter(row=>row.overdue).length,3);
 client.getInvoiceTracker=async()=>({entries:[]});const bad=await readHomeDashboard(client, { now: () => Date.parse('2026-10-01T15:00:00Z') });assert.equal(bad.invoices,null);assert.equal(bad.reads.invoices.state,'error');assert.equal(invoiceHref('demo 1'),'/invoices?invoice=demo%201');
});
test('the App routes invoices to the invoice tracker',async()=>{
 const routes=(await import("../js/routes.js")).routeContract;
 assert.equal(routes.routes['/invoices'],'invoices.html');
});

test('reversed payment chronology refuses the snapshot while genuine same-day payment remains zero',()=>{
 const data=payload(),paid=data.entries.find(row=>row.status==='received');
 paid.received_on=paid.commission_invoiced_on;
 assert.equal(validInvoiceTracker(data),true);
 assert.equal(projectInvoices(data,{today}).find(row=>row.key===paid.commission_id).age,0);
 paid.received_on='2026-03-01';paid.commission_invoiced_on='2026-03-05';
 assert.equal(validInvoiceTracker(data),false);
 assert.equal(projectInvoices(data,{today}),null);
});

test('split pending is shown only for an installment with a pending Engine allocation', () => {
 const data = payload();
 const [payment, ready] = data.entries;
 const awaiting = data.entries.find(row => !row.commission_id);
 const pending = { invoiced_on: null, schedule: 'unknown', received: 'none', allocation: 'pending', allocation_label: 'split pending' };
 data.invoice_status_by_deal = {
   [payment.deal_id]: pending,
   [ready.deal_id]: { ...pending, schedule: 'complete', allocation: 'ready', allocation_label: null },
   [awaiting.deal_id]: pending,
 };
 const byDeal = new Map(projectInvoices(data, { today }).map(row => [row.deal_id, row]));
 assert.equal(byDeal.get(payment.deal_id).splitPending, true);
 assert.equal(byDeal.get(ready.deal_id).splitPending, false);
 assert.equal(byDeal.get(awaiting.deal_id).splitPending, false);
 delete data.invoice_status_by_deal;
 assert.equal(projectInvoices(data, { today }).some(row => row.splitPending), false);
});

test('the Engine national-account flag decides the scope, else the deal marks Deals uses', () => {
  const data = payload();
  const [first] = data.entries;
  data.entries = [
    { ...first, deal_id: 'scope-flag', is_national_account: true },
    { ...first, deal_id: 'scope-flag-off', is_national_account: false, workspace_kind: 'national_account' },
    { ...first, deal_id: 'scope-workspace', workspace_kind: 'national_account' },
    { ...first, deal_id: 'scope-account', account_client_id: 'synthetic-account' },
    { ...first, deal_id: 'scope-local' },
  ].map((row, i) => ({ ...row, commission_id: `00000000-0000-4000-8000-00000000000${i}` }));
  const national = Object.fromEntries(projectInvoices(data, { today }).map(row => [row.deal_id, row.national]));
  assert.deepEqual(national, {
    'scope-flag': true, 'scope-flag-off': false, 'scope-workspace': true, 'scope-account': true, 'scope-local': false,
  });
});
