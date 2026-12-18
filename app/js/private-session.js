import { createRequestBudget } from './ui-request-budget.generated.js';
import { invoiceReturnPath, resolveDealroomBoot, sessionReturnPath } from './ui-boot-mode.generated.js';
import { clearPrivateStorage, offlineTourSession, sessionEpoch, SESSION_EPOCH_KEY, TOUR_SIGN_IN_EPOCH_KEY, warnPrivateStorage } from './ui-offline-tour-session.generated.js';

// Twice the 60 s poll, so a steady tab checks once per window. Denials still
// end the view at once, and every /mcp POST carries the verified CSRF token,
// which the server refuses once the cookie changes.
export const SESSION_TRUST_MS = 2 * 60_000;
const PARTNER_SIGN_IN_HEADER = 'x-doctorcre-partner-sign-in';
const PRIVATE_DRAFT_PREFIX = 'doctorcre:draft:';

export function privateTextDraft(win, actor, ...scope) {
  const key = actor ? PRIVATE_DRAFT_PREFIX + JSON.stringify([actor, ...scope]) : null;
  return storedText(win, 'sessionStorage', () => key);
}

function storedText(win, storage, activeKey) {
  return {
    read() {
      const key = activeKey();
      try { return key ? win[storage].getItem(key) ?? '' : ''; }
      catch (error) {
        warnPrivateStorage(error, 'Could not read a private text draft.');
        return '';
      }
    },
    write(text, { evictOnFailure = false } = {}) {
      const key = activeKey();
      if (!key) return;
      try {
        if (text) win[storage].setItem(key, text);
        else win[storage].removeItem(key);
      } catch (error) {
        warnPrivateStorage(error, 'Could not write a private text draft.');
        if (!evictOnFailure) return;
        try { win[storage].removeItem(key); }
        catch (error) { warnPrivateStorage(error, 'Could not evict a private text draft.'); }
      }
    },
  };
}

export function clearPrivateTextDrafts(win, actor) {
  if (!actor) return;
  clearTextDrafts(win, 'sessionStorage', PRIVATE_DRAFT_PREFIX + JSON.stringify([actor]));
}

function clearTextDrafts(win, storageName, scopeKey) {
  const prefix = scopeKey.slice(0, -1) + ',';
  try {
    const storage = win[storageName];
    for (const key of Object.keys(storage)) {
      if (key === scopeKey || key.startsWith(prefix)) storage.removeItem(key);
    }
  } catch (error) {
    warnPrivateStorage(error, 'Could not clear private text drafts.');
  }
}

const verifiedShape = session => typeof session?.actor?.slug === 'string' && !!session.actor.slug && typeof session.csrf_token === 'string' && !!session.csrf_token;

// The Worker embeds the session it verified while serving this page; it is read once and leaves the DOM.
export function takePageSession(document) {
  const element = document.getElementById('doctorcre-session');
  if (!element) return null;
  element.remove();
  let session;
  try { session = JSON.parse(element.textContent); }
  catch { return null; }
  if (!verifiedShape(session)) return null;
  const signIn = document.documentElement.dataset.partnerSignIn;
  return Response.json(session, signIn ? { headers: { [PARTNER_SIGN_IN_HEADER]: signIn } } : undefined);
}

export function createSessionBoundary({ fetchImpl, invalidate, epoch = () => '', acceptSession = async () => true, anonymousDiagnostics = false, pageSession = null, now = () => performance.now() }) {
  let binding = null, generation = 0, revoked = false, checking = null, trusted = null, embedded = pageSession, preloaded = null;
  let engineSessionSeen = false;
  const active = new Set();
  const failure = () => Object.assign(new Error('Sign in to continue'), { status: 401, code: 'authentication_required' });
  function revoke(reason = 'denied') {
    if (revoked) return;
    revoked = true; generation++;
    for (const controller of active) controller.abort();
    active.clear(); binding = null; preloaded = null;
    invalidate(reason, engineSessionSeen);
  }
  function current(ticket, startedEpoch) {
    if (startedEpoch !== epoch()) revoke('session-changed');
    if (revoked || ticket !== generation) throw failure();
  }
  // now() counts from navigation, so a page session stays usable for one trust window after load.
  function takeEmbedded() {
    const response = embedded;
    embedded = null;
    return response && now() < SESSION_TRUST_MS ? response : null;
  }
  async function verify({ fresh = false, waitForBudget = false, signal } = {}) {
    if (revoked) throw failure();
    if (!fresh && trusted && now() - trusted.at < SESSION_TRUST_MS) return trusted;
    if (!fresh && checking) return checking;
    const ticket = generation, startedEpoch = epoch(), startedAt = now();
    const pending = (async () => {
      const response = takeEmbedded() ?? await fetchImpl('/auth/session', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { accept: 'application/json' }, signal: signal ?? AbortSignal.timeout(10_000) }, { waitForBudget });
      const signIn = response.headers.get(PARTNER_SIGN_IN_HEADER);
      engineSessionSeen ||= signIn === 'engine';
      if ([401,403].includes(response.status)) { if (!(anonymousDiagnostics && !binding)) revoke(); throw failure(); }
      if (response.status !== 200) throw new Error('Session verification unavailable');
      const session = await response.json();
      current(ticket, startedEpoch);
      if (!verifiedShape(session)) throw new Error('Session verification unavailable');
      const next = JSON.stringify([session.actor.slug, session.csrf_token]);
      if (binding && next !== binding) { revoke('session-changed'); throw failure(); }
      if (!await acceptSession(session, engineSessionSeen)) { revoke('session-changed'); throw failure(); }
      current(ticket, startedEpoch);
      binding = next;
      trusted = { session, at: startedAt, signIn, epoch: startedEpoch };
      return trusted;
    })().finally(() => { if (checking === pending) checking = null; });
    checking = pending;
    return pending;
  }
  return {
    revoke,
    async verify(options) { return (await verify(options)).session; },
    get revoked() { return revoked; },
    get engineSignIn() { return !revoked && trusted?.signIn === 'engine'; },
    // A page can share one initial boot read across its first GETs; each key answers once.
    preload(take) { preloaded = take; },
    async fetch(path, init = {}, { boundRead = false, waitForBudget = false, recheckForbidden = false } = {}) {
      // Writes read the session to scope themselves; that read is a fresh, bound check.
      if (path === '/auth/session') {
        const { session, signIn } = await verify({ fresh: true, waitForBudget, signal: init.signal ?? undefined });
        return Response.json(session, signIn ? { headers: { [PARTNER_SIGN_IN_HEADER]: signIn } } : undefined);
      }
      // Bound reads are for URLs whose records belong to the already verified partner.
      if (boundRead && (!trusted || (init.method ?? 'GET') !== 'GET')) throw failure();
      const ticket = generation, startedEpoch = boundRead ? trusted.epoch : epoch();
      current(ticket, startedEpoch);
      const { session } = boundRead ? trusted : await verify({ waitForBudget });
      current(ticket, startedEpoch);
      const controller = new AbortController(); active.add(controller);
      const signal = init.signal ?? AbortSignal.timeout(30_000);
      const cancel = () => controller.abort(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      try {
        const headers = new Headers(init.headers);
        if (!['GET','HEAD'].includes((init.method || 'GET').toUpperCase())) {
          if (headers.has('x-carr-csrf') && headers.get('x-carr-csrf') !== session.csrf_token) { revoke('session-changed'); throw failure(); }
          headers.set('x-carr-csrf', session.csrf_token);
        }
        const read = (init.method ?? 'GET').toUpperCase() === 'GET' ? await preloaded?.(path, controller.signal) : null;
        current(ticket, startedEpoch);
        const response = read ?? await fetchImpl(path, { ...init, headers, cache: 'no-store', redirect: 'error', signal: controller.signal }, { waitForBudget });
        if (response.status === 403 && recheckForbidden) {
          // A refused write can leave the current session valid; preserve its error body once verified.
          const bytes = await response.arrayBuffer();
          try { await verify({ fresh: true, waitForBudget }); }
          catch { revoke(); throw failure(); }
          current(ticket, startedEpoch);
          return new Response(bytes.byteLength ? bytes : null, {
            status: 403,
            statusText: response.statusText,
            headers: response.headers,
          });
        }
        // Even an older read's denial revokes the entire view.
        if ([401,403].includes(response.status)) { revoke(); throw failure(); }
        const bytes = await response.arrayBuffer();
        let refused = false;
        if (bytes.byteLength) {
          try {
            const envelope = JSON.parse(new TextDecoder().decode(bytes));
            const payload = envelope?.result?.isError ? JSON.parse(envelope.result.content?.find(item => item.type === 'text')?.text || '{}') : envelope;
            refused = ['unauthorized','not_authenticated','forbidden','permission_denied','authentication_required','authorization_refused','session_expired'].includes(String(payload?.error || '').toLowerCase());
          } catch (error) {
            if (!(error instanceof SyntaxError) || response.headers.get('content-type')?.includes('application/json'))
              console.warn('Could not check the response for a session refusal.');
          }
        }
        if (refused) { revoke(); throw failure(); }
        current(ticket, startedEpoch);
        return new Response([204,205,304].includes(response.status) ? null : bytes, {status:response.status,statusText:response.statusText,headers:response.headers});
      } finally { active.delete(controller); signal.removeEventListener('abort', cancel); }
    },
  };
}

let browserBoundary, browserRequests, browserPause;
function showBudgetPause(document, notice) {
  if (!notice) {
    browserPause?.remove();
    return;
  }
  if (!browserPause) {
    browserPause = document.createElement('aside');
    browserPause.setAttribute('role', 'status');
    browserPause.style.cssText = 'position:fixed;visibility:visible;inset:1rem 1rem auto;z-index:2147483647;padding:1rem;border:1px solid;background:Canvas;color:CanvasText';
  }
  browserPause.textContent = notice;
  if (!browserPause.isConnected) document.body.prepend(browserPause);
}

function browserFetch(path, init, budgetOptions) {
  const signal = init?.signal ?? AbortSignal.timeout(30_000);
  if (typeof window === 'undefined' || globalThis !== window || resolveDealroomBoot(window.location).mode !== 'live') return globalThis.fetch(path, { ...init, signal });
  return (browserRequests ??= createRequestBudget({
    fetchImpl: (url, options) => window.fetch(url, { ...options, signal: options.signal }),
    onPauseChange: notice => showBudgetPause(window.document, notice),
  })).fetch(path, { ...init, signal }, budgetOptions);
}
export function privateSession() {
  if (browserBoundary) return browserBoundary;
  if (typeof window === 'undefined' || globalThis !== window || resolveDealroomBoot(window.location).mode !== 'live') return null;
  const win = window;
  const { pathname } = win.location;
  const initialEpoch = sessionEpoch(win);
  let anonymousDiagnostics = false;
  try { anonymousDiagnostics = pathname === '/status' && !win.localStorage.getItem('doctorcre-session-binding-v1'); }
  catch (error) { warnPrivateStorage(error, 'Could not check the browser session binding.'); }
  let draftSession = null;
  const active = () => !browserBoundary.revoked && initialEpoch !== null && sessionEpoch(win) === initialEpoch;
  const deviceDraftKey = (kind, scope) => draftSession && `doctorcre:${kind}:v1:${JSON.stringify([draftSession.actor, ...scope])}`;
  browserBoundary = Object.assign(createSessionBoundary({ anonymousDiagnostics, epoch: () => sessionEpoch(win), pageSession: takePageSession(win.document),
    async fetchImpl(path, init, budgetOptions) {
      const response = await browserFetch(path, init, budgetOptions);
      if (pathname === '/tours/day.html' && path === '/auth/session' && response.headers.get(PARTNER_SIGN_IN_HEADER) === 'engine') {
        // The Tours entry is outside the old worker's scope.
        win.location.replace('/tours' + win.location.search);
        void response.body?.cancel().catch(error => {
          if (error?.name !== 'AbortError') console.warn('Could not cancel the retired Tour day session response.');
        });
        throw new Error('Tour day moved');
      }
      return response;
    },
    async acceptSession(session, engineSession) {
      const bytes = await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([session.actor.slug,session.csrf_token])));
      const digest = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2,'0')).join('');
      try {
        const previous = win.localStorage.getItem('doctorcre-session-binding-v1');
        if (previous && previous !== digest) {
          if (engineSession) browserBoundary.revoke('reload-after-sign-in');
          return false;
        }
        // Unbound data from older app versions must never be adopted by the
        // first principal to bootstrap this browser.
        if (!previous) await clearPrivateStorage(win);
        win.localStorage.setItem('doctorcre-session-binding-v1',digest);
        draftSession = { actor: session.actor.slug, digest };
      } catch (error) {
        warnPrivateStorage(error, 'Could not persist the browser session binding.');
      }
      return true;
    },
    invalidate(reason) {
      const url = new URL(win.location.href);
      const returnTo = url.pathname === '/invoices' ? invoiceReturnPath(url.searchParams) : sessionReturnPath(url.pathname);
      const returnQuery = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : '';
      // Clear before async cleanup/navigation so private text and controls
      // disappear immediately, including detached dialogs and account labels.
      win.dispatchEvent(new win.Event('doctorcre-session-invalidated'));
      const retiredDocument = win.document;
      const cleanup = offlineTourSession(win).revoke({ expectedEpoch: initialEpoch });
      const reload = reason === 'reload-after-sign-in';
      const view = win.document.createElement('main');
      const title = win.document.createElement('h1');
      title.textContent = reload ? 'Opening your workspace' : reason === 'signed-out' ? 'Signed out' : 'Session ended';
      const link = win.document.createElement('a'); link.href = '/auth/login' + returnQuery; link.textContent = 'Sign in again';
      win.document.title = reload ? title.textContent : 'Session ended';
      view.append(title);
      if (!reload) view.append(link);
      win.document.body.replaceChildren(view);
      // The new document releases controller closures, pending commands,
      // editor drafts, Doc context, media objects, and actor labels together.
      void cleanup.finally(() => {
        if (win.document !== retiredDocument) return;
        if (reload) win.location.reload();
        else win.location.replace('/public-shell/session-ended.html' + returnQuery);
      });
    },
  }), {
    textDraft(...scope) {
      return privateTextDraft(win, active() ? draftSession?.actor : null, draftSession?.digest, initialEpoch, ...scope);
    },
    deviceTextDraft(kind, ...scope) {
      // Shared storage lets sign-out erase drafts even when their originating tab has left the app.
      const key = deviceDraftKey(kind, scope);
      return storedText(win, 'localStorage', () => active() ? key : null);
    },
    clearDeviceTextDrafts(kind, ...scope) {
      const key = deviceDraftKey(kind, scope);
      if (key && active()) clearTextDrafts(win, 'localStorage', key);
    },
  });
  win.addEventListener('storage', event => {
    if (event.key !== SESSION_EPOCH_KEY && event.key !== TOUR_SIGN_IN_EPOCH_KEY) return;
    if (sessionEpoch(win) === initialEpoch) return;
    browserBoundary.revoke('session-changed');
  });
  // eslint-disable-next-line no-restricted-syntax -- A cached Back return navigates once and leaves session reads to normal boot.
  win.addEventListener('pageshow', event => { if (event.persisted) win.location.reload(); });
  return browserBoundary;
}

export async function sessionFetch(path, init, options) {
  // Release identity is public diagnostic metadata, including on signed-out
  // /status. It carries no actor or record data and needs no private lifetime.
  if (typeof window !== 'undefined' && window.location?.href && new URL(path,window.location.href).pathname === '/app-release') return browserFetch(path,init);
  const boundary = privateSession();
  try { return await (boundary ? boundary.fetch(path, init, options) : browserFetch(path, init)); }
  catch (error) {
    // Retired page controllers cannot repaint or issue a retry while the
    // replacement document is loading. Caller deadlines still cancel reads.
    if (boundary?.revoked) return new Promise(() => {});
    throw error;
  }
}

export function fetchPartnerIdentity(init, fetchImpl = sessionFetch) {
  return fetchImpl('/auth/session', init);
}
