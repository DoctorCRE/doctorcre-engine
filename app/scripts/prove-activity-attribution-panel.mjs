import assert from 'node:assert/strict';
import { chromium as proofChromium } from './proof-browser.mjs';
import { chromium } from 'playwright';
import { CHROMIUM_SAFETY_ARGS } from './chromium-safety-args.mjs';
import { readAppRelease, proofFetch, launchProofBrowser } from './app-release-reader.mjs';
import { requireContainingRelease } from './containing-release.ts';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
const defaultEngine = {
  launch: options => proofChromium.launch({ ...options, args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])] }),
  connectOverCDP: (endpoint, options) => chromium.connectOverCDP(endpoint, options),
};
const unavailable = message => Object.assign(new Error(message), {exitCode:78});
export async function observeNatural(page, origin) {
  await page.goto(new URL('/deals',origin).href);
  const card=page.locator('.kanban-card .card-open:visible').first();
  try { await card.waitFor({state:'visible'}); }
  catch { throw unavailable('No natural deal available'); }
  await card.click();
  await page.locator('#detailUpdateForm').waitFor();
  const history=page.locator('.updates-history > summary');
  if (!await history.count()) throw unavailable('No natural activity available');
  await history.click();
  const button=page.locator('[data-attribution-id]').first();
  if (!await button.count()) throw unavailable('No canonical natural activity available');
  const activityId=await button.getAttribute('data-attribution-id');
  const endpoint = new URL(`/api/engine/activities/${encodeURIComponent(activityId)}/deal-attribution`, origin).href;
  const [response] = await Promise.all([
    page.waitForResponse(reply => reply.url() === endpoint && reply.request().method() === 'GET'),
    button.click(),
  ]);
  const unknown = response.status() === 404;
  assert.ok(response.ok() || unknown, 'Engine attribution read succeeded or found no deal');
  const evidence = unknown ? { kind: 'unknown' } : await response.json().catch(() => {
    throw Error('Unreadable Engine attribution evidence');
  });
  const outcomes = {
    credited: { attribution: 'direct', heading: 'Direct deal attribution', credit: 1, deals: [evidence.deal] },
    ambiguous: { attribution: 'ambiguous', heading: 'Ambiguous deals need review', credit: 0, deals: evidence.candidates },
    unknown: { attribution: 'unknown', heading: 'Activity attribution unknown', credit: 0, deals: [] },
  };
  assert.ok(unknown || evidence?.kind === 'credited' || evidence?.kind === 'ambiguous', 'Engine returned an attribution outcome');
  const { attribution, heading, credit, deals } = outcomes[evidence.kind];
  const panel = page.locator('[aria-label="Activity deal attribution"]');
  await panel.locator('h4').waitFor();
  assert.ok(await panel.locator('h4').textContent() === heading, 'Rendered attribution agrees with Engine evidence');
  const paragraphs = [`${credit} credited activities`];
  if (attribution === 'ambiguous') paragraphs.push('Review candidates. These links receive no activity credit.');
  assert.ok(isDeepStrictEqual(await panel.locator(':scope > p').allTextContents(), paragraphs), 'Rendered credit and review guidance');
  const links = await panel.locator('a').evaluateAll(nodes => nodes.map(node => ({
    label: node.textContent, href: node.getAttribute('href'),
  })));
  const expectedLinks = deals.map(deal => ({
    label: deal.name || 'Name not available', href: `/deals?deal=${encodeURIComponent(deal.id)}`,
  }));
  assert.ok(isDeepStrictEqual(links, expectedLinks), 'Rendered links match Engine deals');
  return {
    activity_id: activityId, state: evidence.kind, attribution, credited_activity_count: credit,
    assertions: ['state', 'credit', 'review guidance', 'recorded links'],
  };
}
export async function prove({origin,expectedCommit,cdpUrl,timeoutMs=30000,engine=defaultEngine,readRelease,contains=requireContainingRelease,observe=observeNatural}={}) {
  const receipt={status:'insufficient_evidence',exitCode:78};
  let browser,timer,containing=false;
  const pages=[],acquisitions=[];
  const controller=new AbortController();
  const deadline=Date.now()+timeoutMs;
  const remaining=()=>{const value=deadline-Date.now();if(value<=0 || controller.signal.aborted)throw unavailable('Total proof deadline exceeded');return value;};
  const read=readRelease || (async()=>readAppRelease(origin,async url=>{
    const response=await proofFetch(url,{signal:controller.signal,cache:'no-store'});
    return {type:response.headers.get('content-type')||'',body:await response.arrayBuffer().then(b=>Buffer.from(b))};
  }));
  const work=async()=>{
    if(!/^[a-f0-9]{40}$/.test(expectedCommit||'') || /^0+$/.test(expectedCommit))throw unavailable('Expected merge commit required');
    const url=new URL(origin);
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password || url.pathname!=='/' || url.search || url.hash)throw unavailable('Expected an origin');
    receipt.release=await read();remaining();
    await contains(expectedCommit,receipt.release.source_commit,{signal:controller.signal});remaining();containing=true;
    let page;
    try {
      if(cdpUrl){
        const endpoint=new URL(cdpUrl);
        if(!['http:','ws:'].includes(endpoint.protocol) || !['localhost','127.0.0.1'].includes(endpoint.hostname) || endpoint.username || endpoint.password)throw unavailable('Loopback CDP endpoint required');
      }
      if(cdpUrl){
        const connection=engine.connectOverCDP(cdpUrl,{timeout:remaining()}).then(async acquired=>{
          if(controller.signal.aborted){await acquired.close();throw unavailable('Total proof deadline exceeded');}
          return acquired;
        });
        acquisitions.push(connection);
        browser=await connection;
      }else browser=await launchProofBrowser(engine,{headless:true,timeout:remaining()},{signal:controller.signal});
      const context=cdpUrl?browser.contexts()[0]:browser;
      if(!context)throw unavailable('Existing signed-in context unavailable');
      const acquisition=context.newPage().then(async acquired=>{
        if(controller.signal.aborted){await acquired.close();throw unavailable('Total proof deadline exceeded');}
        if(cdpUrl)pages.push(acquired);
        return acquired;
      });
      acquisitions.push(acquisition);
      page=await acquisition;
      remaining();
    }catch(error){throw unavailable(`Browser session unavailable: ${error.message}`);}
    if(!cdpUrl && observe===observeNatural)throw unavailable('Existing signed-in browser session required');
    receipt.natural=await observe(page,origin);remaining();
    receipt.after=await read();remaining();
    if(receipt.release.source_commit!==receipt.after.source_commit)throw unavailable('Release changed during proof');
    return {...receipt,status:'passed',exitCode:0};
  };
  try {
    return await Promise.race([work(),new Promise((_,reject)=>{timer=setTimeout(()=>{const error=unavailable('Total proof deadline exceeded');controller.abort(error);reject(error);},timeoutMs);})]);
  }catch(error){return {...receipt,status:containing && error.exitCode!==78?'failed':'insufficient_evidence',exitCode:containing && error.exitCode!==78?1:78,error:error.message};}
  finally{
    clearTimeout(timer);controller.abort();
    await Promise.allSettled(acquisitions);
    try{await Promise.all(pages.map(page=>page.close()));}
    finally{await browser?.close();}
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {values}=parseArgs({options:{origin:{type:'string'},'expected-commit':{type:'string'},'cdp-url':{type:'string'},'timeout-ms':{type:'string',default:'30000'}}});
    const timeoutMs=Number(values['timeout-ms']);
    if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw unavailable('Deadline must be 1 to 30000 milliseconds');
    const result=await prove({origin:values.origin,expectedCommit:values['expected-commit'],cdpUrl:values['cdp-url'],timeoutMs});
    console.log(JSON.stringify(result));process.exitCode=result.exitCode;
  }catch(error){console.log(JSON.stringify({status:'insufficient_evidence',error:error.message}));process.exitCode=78;}
}
