import { readWithDeadline } from './ui-current-read.generated.js';
import { sessionFetch } from './private-session.js';
import { requestCompanion, CALL_MODE_URL, CALL_MODE_HEADER } from './ui-post-call-client.generated.js';

export function createPostCallClient(options = {}) {
  const loopback = (options.loopbackUrl || CALL_MODE_URL).replace(/\/$/u, '');
  const fetchImpl = options.fetchImpl || fetch;
  const postHeaders = { 'content-type': 'application/json', ...CALL_MODE_HEADER,
    ...(options.postHeaders || {}) };

  function loopbackFetch(path, init = {}) {
    return requestCompanion(`${loopback}${path}`, init, {fetchImpl, timeoutMs:options.timeoutMs});
  }

  const capturePath = session => `/api/engine/call-captures/${encodeURIComponent(session)}`;
  const engineFetch = options.engineFetch || sessionFetch;
  const engine = (path, body) => readWithDeadline(async signal => {
    const response = await engineFetch(path, {
      signal,
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw Object.assign(new Error('The Engine could not confirm this call action.'), { status: response.status });
    return response.json();
  }, { timeoutMs: options.timeoutMs });
  async function draftDecision(session, draft, contentHash, decision) {
    const receipt = await engine(`${capturePath(session)}/drafts/${encodeURIComponent(draft)}/decision`,
      { decision, content_hash: contentHash });
    if (receipt?.effect_key !== draft || receipt.status !== (decision === 'approve' ? 'approved' : 'dismissed'))
      throw new Error('The Engine returned a different draft decision.');
  }

  function createOutlookDraft(session, draftId, approvedContentHash) {
    return loopbackFetch(`/api/post-call/drafts/${encodeURIComponent(draftId)}/create`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ session, approved_content_hash: approvedContentHash }),
    });
  }

  async function companionGrant(source) {
    const access = await engine(`${capturePath(source)}/companion-access`, {});
    if (!/^\d{1,12}\.[a-f0-9]{64}$/u.test(access?.grant || ''))
      throw new Error('The Engine did not authorize this recording.');
    return access.grant;
  }

  const nativeFetch = (path, body, grant) => loopbackFetch(`/api/engine-capture/${path}`, {
    headers: { 'X-DoctorCRE-Call-Mode': '1',
      ...(grant && { 'X-DoctorCRE-Capture-Grant': grant }),
      ...(body && { 'content-type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });

  return {
    async publishCallContext(context, native = false) {
      if (native) return nativeFetch('context', context);
      return loopbackFetch('/api/call-context', {
        method: 'POST', headers: postHeaders, body: JSON.stringify(context),
      });
    },

    async getStatus(session) {
      const body = await loopbackFetch(`/api/post-call?session=${encodeURIComponent(session)}`, {
        headers: { ...CALL_MODE_HEADER },
      });
      const status = typeof body.status === 'object' ? body.status?.state : body.status || body.state;
      if (typeof status !== 'string' || !status) throw new Error('Post-call report unavailable: invalid status.');
      return body;
    },

    async syncStatus(session) {
      return loopbackFetch('/api/post-call/sync', {
        method: 'POST', headers: postHeaders, body: JSON.stringify({ session }),
      });
    },

    async getNativeStatus(session, current = () => true) {
      const status = await nativeFetch(`status?session=${encodeURIComponent(session)}`);
      if (!current() || !['ready_review', 'filed'].includes(status.status?.state)) return status;
      const claim = status.claim_pending === true ? await nativeFetch('context', { session }) : status;
      const source = claim.source_session_id;
      if (!source || !current()) return status;
      const grant = await companionGrant(source).catch(error => {
        if (error.status !== 404) throw error;
        return null;
      });
      if (!grant || !current()) return { status: status.status, outcome: 'unavailable' };
      return nativeFetch('sync', { session }, grant);
    },

    createOutlookDraft,
    getCaptureReview: session => engine(capturePath(session)),
    dismissDraft: (session, draft, contentHash) => draftDecision(session, draft, contentHash, 'dismiss'),
    async approveAndCreateDraft(source, session, draft, contentHash, current = () => true) {
      await draftDecision(source, draft, contentHash, 'approve');
      if (!current()) throw new Error('This call review is no longer open.');
      const grant = await companionGrant(source);
      if (!current()) throw new Error('This call review is no longer open.');
      const result = await nativeFetch(`drafts/${encodeURIComponent(draft)}/create`,
        { session, approved_content_hash: contentHash }, grant);
      if (result.status !== 'created' && result.idempotent !== true)
        throw new Error('Check Outlook before retrying this draft.');
      return result;
    },
    async undoCaptureEffect(session, effect) {
      const receipt = await engine(`${capturePath(session)}/effects/${encodeURIComponent(effect)}/undo`, {});
      if (receipt?.effect_key !== effect || receipt.status !== 'undone')
        throw new Error('The Engine could not confirm Undo.');
    },
    async resolveQuestion(session, questionId, resolution) {
      return loopbackFetch(`/api/post-call/questions/${encodeURIComponent(questionId)}/resolve`, {
        method: 'POST', headers: postHeaders, body: JSON.stringify({ session, resolution }),
      });
    },
  };
}
