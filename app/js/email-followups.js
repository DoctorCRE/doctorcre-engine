import { domElements, domChildren as childNodes } from "./ui-navigation.generated.js";
import { mountLocalTicker } from './ui-visibility-poll.generated.js';
import { createPageBudget } from './ui-read-budget.generated.js';
import { homeListLimit } from './ui-limit.generated.js';
import { emailSubject, emailPlaceholderText } from './ui-correspondence.generated.js';
import { homeWorkCard } from "./ui-home-call-tasks.generated.js";
import { validEmailDraftAddresses } from './ui-email-draft.generated.js';
import { PHASE_BY_SLUG } from './ui-client.generated.js';
import { uuidv4 } from './ui-uuid.generated.js';
import { readWithDeadline } from './ui-current-read.generated.js';
import { sourceTime, waitingDays } from './ui-email-source-line.generated.js';
import { privateSession } from './ui-private-session.generated.js';

const emailSource = source => `${String(source.sender || '').split('<', 1)[0].replace(/^[\"'\s]+|[\"'\s]+$/g, '') || 'Sender unavailable'} · ${sourceTime(source.occurred_at)} · ${waitingDays(source.occurred_at)}`;
const day = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'No date';
const owner = value => ({ joe: 'Joe', dell: 'Dell' })[value] || 'Owner unavailable';
const phase = value => PHASE_BY_SLUG[value] || 'Phase unavailable';
const KINDS = {
  file_to_deal: { confirm: 'confirmEmailFiling', verb: 'confirm-email-filing', contract: 'email-filing.v1' },
  possible_new_deal: { confirm: 'confirmEmailFiling', verb: 'confirm-email-filing', contract: 'email-filing.v1' },
  next_step: { preview: 'previewEmailNextStep', confirm: 'confirmEmailNextStep', verb: 'confirm-email-next-step', contract: 'email-next-step.v1' },
  reply_draft: { verb: 'submit-email-draft' },
  phase_move: { preview: 'previewEmailDealProgress', confirm: 'confirmEmailDealProgress', verb: 'confirm-email-deal-progress', contract: 'email-deal-progress.v1' },
};

const SUBJECT_LABELS = new Map([['client','Client'],['lead','Lead'],['vendor','Vendor']]);
const subjectLabel = type => SUBJECT_LABELS.get(type);
const filing = row => ['file_to_deal', 'possible_new_deal'].includes(row.kind);
const change = (row, preview) => filing(row) ? (row.kind === 'possible_new_deal' ? row.proposed_matter || 'Possible new deal' : 'File email to this deal') : row.kind === 'reply_draft' ? `Reply draft · ${row.reply_draft.subject} · ${owner(row.reply_draft.owner)}` : !preview ? 'Proposal needs a fresh review'
  : row.kind === 'next_step' ? `${preview.text} · ${day(preview.next_date)} · ${owner(preview.owner)}`
    : `${phase(preview.from_phase)} → ${phase(preview.to_phase)}`;
const argsFor = (row, preview) => ({ deal: row.deal, activity_id: row.source.activity_id, evidence_quote: row.source.evidence_quote,
  ...(row.kind === 'next_step' ? { text: preview.text, next_date: preview.next_date, owner: preview.owner } : {}) });
const validDraft = row => row.preview === null && typeof row.reply_draft?.subject === 'string' && row.reply_draft.subject.trim()
  && row.reply_draft.subject.length <= 998 && typeof row.reply_draft.body === 'string' && row.reply_draft.body.length <= 20000
  && ['joe', 'dell'].includes(row.reply_draft.owner)
  && (row.confirm_verb === 'submit-email-draft' ? validEmailDraftAddresses(row.reply_draft.to) && validEmailDraftAddresses(row.reply_draft.cc)
    : row.confirm_verb === null && ['email_draft_source_missing', 'email_draft_copy_address_missing'].includes(row.preview_error)
      && !Object.hasOwn(row.reply_draft, 'to') && !Object.hasOwn(row.reply_draft, 'cc'));
const validPreview = (row, preview) => filing(row) ? preview?.contract === 'email-filing.v1' && preview.proposal_id === row.id && preview.kind === row.kind
  && preview.deal === row.deal && preview.activity_id === row.source.activity_id && preview.evidence_quote === row.source.evidence_quote
  && preview.requires_confirmation === true && /^sha256:[a-f0-9]{64}$/.test(preview.proposal_digest) && preview.sender && Array.isArray(preview.new_people)
  : preview?.contract === KINDS[row.kind]?.contract && preview.status === 'proposed'
  && preview.requires_confirmation === true && /^sha256:[a-f0-9]{64}$/.test(preview.proposal_digest)
  && preview.deal === row.deal && (row.deal !== null || (row.kind === 'next_step' && subjectLabel(row.subject_type)
    && preview.subject_type === row.subject_type && preview.subject_id === row.subject_id && preview.subject_name === row.subject_name
    && typeof row.subject_id === 'string' && row.subject_id && typeof row.subject_name === 'string' && row.subject_name.trim()))
  && preview.source?.activity_id === row.source.activity_id && preview.evidence_quote === row.source.evidence_quote
  && (row.kind === 'next_step' ? typeof preview.text === 'string' && preview.text.trim() && /^\d{4}-\d{2}-\d{2}$/.test(preview.next_date)
    && ['joe', 'dell'].includes(preview.owner) : Boolean(PHASE_BY_SLUG[preview.from_phase] && PHASE_BY_SLUG[preview.to_phase]));
const validProposal = (row, deal) => typeof row.id === 'string' && row.id && Number.isInteger(row.version) && row.version >= 1
  && (!deal || row.deal === deal) && (row.confirm_verb === KINDS[row.kind].verb || (row.kind === 'reply_draft' && row.confirm_verb === null))
  && (row.deal === null ? ['possible_new_deal','next_step','reply_draft'].includes(row.kind) : row.deal && row.deal_name)
  && typeof row.source?.activity_id === 'string' && row.source.activity_id && typeof row.source.evidence_quote === 'string'
  && (row.kind === 'reply_draft' ? validDraft(row) : row.preview === null || validPreview(row, row.preview));
// Seconds a submitted reply waits, undoable, before submit-email-draft is called.
const SEND_GRACE_SECONDS = 10;
const denied = error => [401, 403].includes(error.status) || error.code === 'session_changed';


async function readEmailProposalPage(client, { deal, cursor = null, signal } = {}) {
  const result = await readWithDeadline(bounded => client.listEmailProposals({
    limit: 50, ...(deal ? { deal } : { include_non_deal: true }), ...(cursor ? { cursor } : {}),
  }, bounded), { signal, timeoutMs: 10_000 });
  if (result?.schema_version !== 'email-proposals.v1' || result.send !== false || !Array.isArray(result.proposals)
    || typeof result.more !== 'boolean' || (result.more
      ? typeof result.next_cursor !== 'string' || !result.next_cursor || result.next_cursor === cursor || result.next_cursor !== result.proposals.at(-1)?.id
      : result.next_cursor !== null)) throw Error('Invalid email proposals');
  return result;
}

export function mountEmailFollowups({ container, client, deal, linkedEmailId, onChange = () => {}, clock = container.ownerDocument.defaultView }) {
  const { el } = domElements(container.ownerDocument);
  const win = container.ownerDocument.defaultView;
  const session = privateSession();
  let storage = null;
  try { storage = win.localStorage; }
  catch (error) {
    if (error?.name !== 'SecurityError' && error?.name !== 'QuotaExceededError')
      console.warn('Could not access follow-up draft storage', { name: error?.name });
  }
  const deviceDrafts = () => actionModule.createReplyDeviceDrafts(storage, client.selfActor || '');
  const persistDraft = (id, state) => {
    const saved = deviceDrafts().save(id, state);
    if (saved) state.deviceSnapshot = { baseVersion: state.baseVersion, subject: state.subject, body: state.body, to: [...state.to], cc: [...state.cc] };
    state.deviceMessage = saved ? 'Draft saved on this device. Nothing was sent.' : 'Draft is only in this page. Device storage is unavailable.';
  };
  let visibleCount = deal ? Infinity : homeListLimit(win);
  let rows = [], rejectedRows = false, loaded = false, loadState = 'loading', epoch = 0, disposed = false, cursor = null, retryCursor = null, pages = 1;
  const disclosures = new Map();
  const sourceIdentity = row => JSON.stringify([row.source.activity_id, row.source.sender, row.source.subject, row.source.evidence_quote, row.source.occurred_at]);
  const decisions = new Map();
  const actionViews = new Map();
  let actionModule, actionNotice = '';
  const graces = new Map();
  const button = (action, label, disabled = false) =>
    el("button", { type: "button", class: "btn home-outline", "data-email-action": action, disabled: disabled ? "" : null },
      label,
    );

  function editReplyControls(row, state) {
    const disabled = loadState !== "ready";
    const save = state.conflict
      ? button("review-updated", state.method === "editEmailDraft" ? "Reload draft" : "Review updated draft", disabled)
      : [button("save-draft", "Save draft", disabled), button("submit-draft", "Submit", disabled || row.confirm_verb !== "submit-email-draft")];
    return el("div", { class: "email-review" },
      el("p", null, "To: ", state.to.join(", ")),
      el("p", null, "CC: ", state.cc.join(", ")),
      el("p", null, "Save draft keeps your edits without sending. Submit authorizes sending this exact reply to these recipients."),
      el("label", null, "Subject", el("input", {
        type: "text", maxlength: "998", "data-email-subject": "", value: state.subject ?? "",
      })),
      el("label", null, "Message", el("textarea", { rows: "8", maxlength: "20000", "data-email-body": "" }, state.body)),
      state.updatedDraft ? el("details", null,
        el("summary", null, "Updated saved draft"),
        el("p", null, state.updatedDraft.subject),
        el("p", null, state.updatedDraft.body),
      ) : null,
      el("p", { role: "status", "data-device-draft-status": "" }, state.deviceMessage || ""),
      button("discard-device-draft", "Discard device draft"),
      button("undo-edit", "Undo edit", !state.undo),
      save,
      button("cancel", "Cancel"),
    );
  }

  function previewExplanation(row, preview) {
    if (row.kind === "phase_move") return `Moves from ${phase(preview.from_phase)} to ${phase(preview.to_phase)}.`;
    if (preview.owner === "dell") {
      const actions = (preview.current_owner_actions || []).map(item => `${item.description} · ${day(item.due_date)}`).join("; ");
      return `Replaces Dell's open actions: ${actions || "None"}.`;
    }
    return `Replaces ${preview.current_next_step || "no current next step"} · ${day(preview.current_next_date)}.`;
  }

  function reviewControls(row, state, preview) {
    switch (state.status) {
      case "editing": return editReplyControls(row, state);
      case "grace": return el("p", { class: "email-grace" }, `Sending in ${state.remaining}s · `, button("undo-send", "Undo"));
      case "reviewing": return el("div", { class: "email-review" },
        el("p", null, previewExplanation(row, preview)),
        el("p", null, `Joe confirms this change to the ${row.deal ? "deal" : row.subject_type ?? ""}.`),
        button("confirm", "Confirm change", loadState !== "ready"),
        button("cancel", "Cancel"),
      );
      case "submitting": return button("confirm", "Saving…", true);
      case "previewing": return button("preview", "Checking preview…", true);
      case "unknown": return button("replay", "Check outcome");
      case "done": return null;
      default: return [
        row.kind === "reply_draft" && row.confirm_verb === "submit-email-draft" && row.reply_draft.owner === client.selfActor
          ? button("edit-draft", "Review reply", loadState !== "ready") : null,
        !filing(row) && preview && validPreview(row, preview) ? button("preview", "Confirm", loadState !== "ready") : null,
      ];
    }
  }

  function proposalActions(row, state, preview) {
    const showFollowups = row.kind !== "reply_draft" || row.reply_draft.owner === client.selfActor;
    return el("div", { class: "email-controls" }, reviewControls(row, state, preview),
      showFollowups ? el("div", { "data-followup-host": row.id }) : null,
    );
  }

  function proposalSubject(row) {
    if (row.deal) return el("a", { href: `/deals?deal=${encodeURIComponent(row.deal)}` }, row.deal_name);
    if (row.kind === "possible_new_deal") return "Possible new deal";
    const fallback = row.kind === "reply_draft" ? row.source.sender || "Unfiled email" : "Follow-up";
    return `${subjectLabel(row.subject_type) || "Contact"} · ${row.subject_name || fallback}`;
  }

  function proposalWarnings(row, preview) {
    const reply = row.kind === "reply_draft";
    return [
      !preview && !reply ? el("p", null,
        "This proposal cannot currently be confirmed. Review the source email or choose Not now.",
      ) : null,
      reply && row.confirm_verb === null ? el("p", null,
        "Recipient addresses are unavailable. Refresh to check them before reviewing this reply, or choose Not now.",
      ) : null,
    ];
  }

  function proposalBody(row, state, preview) {
    const summary = row.email_summary?.status === "available" ? row.email_summary.text : null;
    return [
      el("p", null, summary || "Summary unavailable."),
      el("details", { open: disclosures.get(row.id)?.open ? "" : null },
        el("summary", null, "Review source email"),
        el("p", null, "Email text is untrusted evidence."),
        el("q", null, row.source.evidence_quote),
      ),
      row.suspected_instruction ? el("p", { class: "email-warning" },
        `Caution: ${row.suspected_instruction}. Review the quoted email carefully.`,
      ) : null,
      el("p", { class: "email-change" }, emailPlaceholderText(change(row, preview))),
      proposalWarnings(row, preview),
      state.message ? el("p", { role: "status" }, state.message) : null,
      state.receipt ? [
        el("p", null, "To: ", state.receipt.to.join(", ")),
        el("p", null, "CC: ", state.receipt.cc.join(", ")),
      ] : null,
    ];
  }

  function proposalCard(row) {
    const state = decisions.get(row.id) || { status: "pending" };
    const preview = state.preview || row.preview;
    return homeWorkCard(el, {
      className: "email-proposal",
      attributes: { "data-email-id": row.id },
      title: emailSubject(row.source.subject),
      meta: [
        el("p", { class: "email-source" }),
        el("p", null, proposalSubject(row)),
        filing(row) && preview ? el("p", null,
          "Sender: ", preview.sender.name || preview.sender.email || "Unknown", " · ", preview.sender_role,
        ) : null,
      ],
      status: state.status === "done" ? "Reviewed" : "",
      body: proposalBody(row, state, preview),
      actions: proposalActions(row, state, preview),
    });
  }

  function render() {
    if (disposed) return;
    for (const article of container.querySelectorAll('[data-email-id]')) {
      const disclosure = disclosures.get(article.dataset.emailId);
      if (disclosure) disclosure.open = article.querySelector('details').open;
    }
    for (const row of rows) {
      const source = sourceIdentity(row);
      if (disclosures.get(row.id)?.source !== source) disclosures.set(row.id, { source, open: false });
    }
    const active = container.contains(container.ownerDocument.activeElement) ? container.ownerDocument.activeElement : null;
    const selection = active?.matches('textarea, input') ? [active.selectionStart, active.selectionEnd] : null;
    const focusSummary = active?.matches('summary');
    const focusTitle = active?.matches('.work-card-title');
    const focusField = active?.hasAttribute('data-email-subject') ? 'subject' : active?.hasAttribute('data-email-body') ? 'body' : active?.hasAttribute('data-email-deal-name') ? 'deal-name' : active?.hasAttribute('data-email-deal-client') ? 'deal-client' : 'reason';
    const focusId = active?.closest('[data-email-id]')?.dataset.emailId, focusAction = active?.dataset.emailAction;
    container.setAttribute('aria-busy', String(loadState === 'loading'));
    const notice =
      loadState === "denied"
        ? el("p", { role: "status" }, "Sign in to review email follow-ups.")
        : loadState === "error"
          ? [
              el("p", { role: "status" },
                "Could not load email follow-ups.",
                loaded && rows.length ? " Showing the last successful read." : "",
              ),
              button("retry", "Retry email follow-ups"),
            ]
          : loadState === "loading" && !loaded
            ? el("div", { class: "home-followup-skeleton", role: "status" }, "Loading email follow-ups…")
            : "";
    const partial =
      rejectedRows && loadState === "ready"
        ? [
            el("p", { role: "status" }, "Some email follow-ups could not be shown. Refresh to try again."),
            button("refresh-rows", "Refresh email follow-ups"),
          ]
        : "";
    const visibleRows = rows.filter((row, index) => index < visibleCount || row.id === linkedEmailId);
    const remainingRows = rows.length - visibleRows.length;
    const missingEmail =
      linkedEmailId && loadState === "ready" && !rows.some((row) => row.id === linkedEmailId)
        ? el("p", { role: "status" }, "This email is unavailable for review.")
        : "";
    container.replaceChildren(
      ...childNodes([
        el("header", { class: "home-panel-head" },
          el("h2", null, "Email follow-ups"),
          !deal && remainingRows
            ? el("span", { class: "home-list-count" },
                "Showing ",
                visibleRows.length,
                " of ",
                rows.length,
                cursor ? "+" : "",
              )
            : "",
        ),
        notice,
        actionNotice ? el("p", { role: "status" }, String(actionNotice ?? "")) : "",
        partial,
        missingEmail,
        loaded && !missingEmail && !rejectedRows && !rows.length && loadState === "ready"
          ? el("p", { class: "home-empty" }, "No email follow-ups.")
          : "",
        visibleRows.map(proposalCard),
        remainingRows ? button("show", `Show ${remainingRows} more`) : "",
        cursor && loadState === "ready" ? button("more", "Load more email follow-ups") : "",
      ]),
    );
    if (actionModule) for (const placeholder of container.querySelectorAll('[data-followup-host]')) {
      const row = rows.find(item => item.id === placeholder.dataset.followupHost);
      let view = actionViews.get(row.id);
      if (!view) {
        const host = container.ownerDocument.createElement('div');
        host.className = 'email-home-actions';
        view = { host, ...actionModule.mountEmailActions(host, row, client, actionModule.actionModel(), (message) => { actionNotice = message || ''; onChange(); refresh(); }, retire,
          session?.deviceTextDraft('home-filing-note', row.id)) };
        actionViews.set(row.id, view);
      }
      placeholder.replaceWith(view.host);
      view.update(row, loadState === 'ready' && !['editing', 'grace', 'submitting', 'unknown'].includes(decisions.get(row.id)?.status));
    }
    for (const article of container.querySelectorAll('[data-email-id]')) {
      const { source } = rows.find(row => row.id === article.dataset.emailId);
      article.querySelector('.email-source').textContent = emailSource(source);
      article.querySelector('.email-source').title = sourceTime(source.occurred_at);
    }
    if (active) {
      const article = [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === focusId);
      const replacement = container.contains(active) ? active : (focusTitle && article?.querySelector('.work-card-title')) || (focusSummary && article?.querySelector('summary')) || (selection && article?.querySelector(`[data-email-${focusField}]`)) || [...(article || container).querySelectorAll('[data-email-action]')].find(node => node.dataset.emailAction === focusAction && !node.disabled)
        || article?.querySelector('button:not(:disabled), a') || container.querySelector('button:not(:disabled), h2');
      if (focusTitle && replacement?.matches('.work-card-title')) replacement.tabIndex = -1;
      replacement?.focus();
      if (selection && replacement?.matches('textarea, input')) replacement.setSelectionRange(...selection);
    }
  }
  // A grace is one Submit's cancellation token. It outlives the countdown until submit-email-draft actually starts,
  // so leaving the page while the command loads still cancels it. Ending it cancels; restore puts the edited draft back on its card.
  function stopGrace(id, restore) {
    const grace = graces.get(id);
    if (!grace) return;
    clock.clearInterval(grace.timer); grace.cancelled = true; graces.delete(id);
    if (restore) decisions.set(id, grace.draft);
  }
  function startGrace(row, draft, request) {
    decisions.set(row.id, { status: 'grace', remaining: SEND_GRACE_SECONDS, draft });
    const grace = { draft, cancelled: false };
    // eslint-disable-next-line no-restricted-syntax -- Send grace countdown stops after SEND_GRACE_SECONDS ticks or on stopGrace; each tick only re-renders local state and performs no reads.
    grace.timer = clock.setInterval(() => {
      const state = decisions.get(row.id);
      if (graces.get(row.id) !== grace || state?.status !== 'grace') return;
      if (--state.remaining > 0) { render(); return; }
      clock.clearInterval(grace.timer);
      submit(row, { method: 'submitEmailDraft', request, deviceSnapshot: draft.deviceSnapshot }, grace);
    }, 1000);
    graces.set(row.id, grace);
    render();
  }
  const leave = () => { if (!graces.size) return; for (const id of [...graces.keys()]) stopGrace(id, true); render(); };
  function retire() {
    for (const id of [...graces.keys()]) stopGrace(id, false);
    minute.dispose(); actionNotice = ''; epoch++; disclosures.clear(); rows = []; cursor = null; retryCursor = null; pages = 1; rejectedRows = false; decisions.clear(); for (const view of actionViews.values()) view.dispose(); actionViews.clear(); loaded = false; loadState = 'denied'; render();
  }
  function focusLinkedEmail() {
    if (!linkedEmailId || loadState !== 'ready') return;
    const article = [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === linkedEmailId);
    const title = article?.querySelector('.work-card-title');
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: 'center', behavior: 'instant' });
  }
  async function refresh(pageCursor = null) {
    if (disposed || loadState === 'denied') return;
    const ticket = ++epoch;
    retryCursor = pageCursor;
    loadState = 'loading'; render();
    try {
      if (!actionModule) actionModule = await import('./ui-email-actions.generated.js');
      if (disposed || ticket !== epoch) return;
      let next = pageCursor ? [...rows] : [], nextRejected = pageCursor ? rejectedRows : false, currentCursor = pageCursor;
      const pageCount = pageCursor ? 1 : pages;
      let findingEmail = !pageCursor && !loaded && Boolean(linkedEmailId), pagesRead = 0;
      const takePage = createPageBudget({ document: container.ownerDocument });
      // eslint-disable-next-line no-restricted-syntax -- Stop after at most 100 pages even when the linked email is missing.
      while (pagesRead < pageCount || findingEmail) {
        takePage();
        const result = await readEmailProposalPage(client, { deal, cursor: currentCursor });
        if (disposed || ticket !== epoch) return;
        pagesRead++;
        const known = result.proposals.filter(row => Object.hasOwn(KINDS, row?.kind));
        const valid = known.filter(row => validProposal(row, deal));
        nextRejected ||= valid.length !== known.length;
        next.push(...valid.filter(item => !next.some(row => row.id === item.id)));
        if (findingEmail && valid.some(row => row.id === linkedEmailId)) findingEmail = false;
        currentCursor = result.next_cursor;
        if (!currentCursor) break;
      }
      if (!pageCursor) pages = pagesRead;
      cursor = currentCursor;
      const accepted = new Set(next.map(row => row.id));
      for (const id of disclosures.keys()) if (!accepted.has(id)) disclosures.delete(id);
      for (const row of rows) if (!next.some(item => item.id === row.id) && ['grace', 'submitting', 'unknown'].includes(decisions.get(row.id)?.status)) next.push(row);
      for (const row of rows) if (!next.some(item => item.id === row.id) && actionViews.get(row.id)?.pending()) next.push(row);
      for (const [id, view] of actionViews) if (view.done() && !next.some(row => row.id === id)) { view.dispose(); actionViews.delete(id); }
      rows = next; rejectedRows = nextRejected; loaded = true; loadState = 'ready';
    } catch (error) {
      if (disposed || ticket !== epoch) return;
      if (denied(error)) return retire();
      loadState = 'error';
    }
    render();
  }
  async function submit(row, state, grace) {
    decisions.set(row.id, { ...state, status: 'submitting' }); render();
    try {
      const { submitEmailProposal } = await import('./ui-email-proposal-command.generated.js');
      if (disposed || loadState === 'denied' || grace?.cancelled) return;
      if (grace) graces.delete(row.id);
      const decision = await submitEmailProposal(client, state);
      if (disposed || loadState === 'denied') return;
      const current = rows.find(item => item.id === row.id);
      if ((decision.saved || decision.status === 'done') && state.deviceSnapshot) deviceDrafts().remove(row.id, state.deviceSnapshot);
      if (decision.saved && current && current.version <= decision.baseVersion) {
        current.version = decision.baseVersion;
        current.reply_draft = { ...current.reply_draft, subject: decision.subject, body: decision.body };
      }
      decisions.set(row.id, { ...decision, ...(!decision.saved && decision.status !== 'done' ? { deviceSnapshot: state.deviceSnapshot } : {}) });
      if (decision.status === 'done') onChange();
    } catch (error) {
      if (disposed || loadState === 'denied' || grace?.cancelled) return;
      if (denied(error)) return retire();
      decisions.set(row.id, { ...state, request: error.pendingRequest || state.request, status: 'unknown', message: 'Outcome unknown. Check outcome to recover the original request.' });
    }
    render();
  }
  async function click(event) {
    const button = event.target?.closest('[data-email-action]');
    if (!button || button.disabled || !container.contains(button) || disposed || loadState === 'denied') return;
    const action = button.dataset.emailAction;
    if (action === 'show') { visibleCount = rows.length; render(); return; }
    if (action === 'retry') return refresh(retryCursor);
    if (action === 'refresh-rows') return refresh();
    if (action === 'more' && cursor) { pages++; return refresh(cursor); }
    const row = rows.find(item => item.id === button.closest('[data-email-id]')?.dataset.emailId);
    if (!row || actionViews.get(row.id)?.locked()) return;
    const state = decisions.get(row.id) || { status: 'pending' };
    if (action === 'undo-send' && state.status === 'grace') {
      stopGrace(row.id, true); render();
      [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === row.id)?.querySelector('[data-email-action="submit-draft"]')?.focus();
      return;
    }
    if (['grace', 'previewing', 'submitting', 'done'].includes(state.status)) return;
    if (action === 'replay' && state.status === 'unknown') return submit(row, state);
    if (state.status === 'unknown') return;
    if (action === 'cancel') { decisions.delete(row.id); render(); return; }
    if (loadState !== 'ready') return;
    if (action === 'edit-draft' && row.kind === 'reply_draft' && row.confirm_verb === 'submit-email-draft' && row.reply_draft.owner === client.selfActor) {
      const restored = deviceDrafts().restore(row);
      decisions.set(row.id, { status: 'editing', baseVersion: row.version, subject: row.reply_draft.subject, body: row.reply_draft.body, to: [...row.reply_draft.to], cc: [...row.reply_draft.cc], ...restored,
        ...(restored ? { deviceSnapshot: restored, method: 'editEmailDraft', deviceMessage: restored.conflict ? 'Device draft restored. The saved reply changed. Reload draft to review it before saving or submitting.' : 'Device draft restored. Nothing was sent.' } : {}) }); render();
      [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === row.id)?.querySelector('input')?.focus();
    }
    if (action === 'discard-device-draft' && state.status === 'editing') {
      deviceDrafts().remove(row.id);
      decisions.set(row.id, { status: 'editing', baseVersion: row.version, subject: row.reply_draft.subject, body: row.reply_draft.body, to: [...row.reply_draft.to], cc: [...row.reply_draft.cc], deviceMessage: 'Device draft discarded. Showing the saved draft.' }); render(); return;
    }
    if (action === 'review-updated' && state.status === 'editing' && state.conflict) {
      await refresh();
      if (disposed || loadState !== 'ready' || decisions.get(row.id) !== state) return;
      const current = rows.find(item => item.id === row.id && item.kind === 'reply_draft');
      if (current && current.confirm_verb === 'submit-email-draft' && current.reply_draft.owner === client.selfActor) decisions.set(row.id, { ...state, baseVersion: current.version, to: [...current.reply_draft.to], cc: [...current.reply_draft.cc], conflict: false, message: '', updatedDraft: current.reply_draft });
      render(); return;
    }
    if (['save-draft', 'submit-draft'].includes(action) && state.status === 'editing' && !state.conflict && row.confirm_verb === 'submit-email-draft' && row.reply_draft.owner === client.selfActor) {
      if (!state.subject.trim() || /[\r\n]/.test(state.subject) || state.subject.length > 998 || !state.body.trim() || state.body.length > 20000) {
        decisions.set(row.id, { ...state, message: 'Enter a subject without line breaks and a message before saving or submitting.' }); render(); return;
      }
      if (action === 'save-draft') return submit(row, { ...state, saved: false, method: 'editEmailDraft', request: {
        proposal_id: row.id, base_version: state.baseVersion, subject: state.subject, body: state.body, idempotency_key: uuidv4() } });
      return startGrace(row, { ...state, message: '' }, { proposal_id: row.id, base_version: state.baseVersion, subject: state.subject, body: state.body, to: [...state.to], cc: [...state.cc], idempotency_key: uuidv4() });
    }
    if (action === 'undo-edit' && state.status === 'editing' && state.undo) {
      const restored = { ...state, ...state.undo, undo: null, editField: null };
      persistDraft(row.id, restored);
      decisions.set(row.id, restored); render(); return;
    }
    if (action === 'preview' && validPreview(row, row.preview)) {
      decisions.set(row.id, { status: 'previewing' }); render();
      try {
        const preview = await readWithDeadline(() => client[KINDS[row.kind].preview](argsFor(row, row.preview)), { timeoutMs: 10_000 });
        if (disposed || loadState === 'denied') return;
        if (!validPreview(row, preview)) throw Error('Invalid preview');
        decisions.set(row.id, { status: 'reviewing', preview });
      } catch (error) {
        if (disposed || loadState === 'denied') return;
        if (denied(error)) return retire();
        decisions.set(row.id, { status: 'refused', message: 'Could not preview this change. Refresh and review it again.' });
      }
      render();
    }
    if (action === 'confirm' && state.status === 'reviewing') return submit(row, { method: KINDS[row.kind].confirm,
      request: { ...argsFor(row, state.preview), proposal_digest: state.preview.proposal_digest, idempotency_key: uuidv4() } });
  }
  const input = event => {
    if (!event.target.matches('[data-email-reason], [data-email-subject], [data-email-body], [data-email-deal-name], [data-email-deal-client]')) return;
    const state = decisions.get(event.target.closest('[data-email-id]').dataset.emailId);
    if (state?.status === 'editing') {
      const field = event.target.hasAttribute('data-email-subject') ? 'subject' : 'body';
      // One edit lasts while the partner keeps typing in one field; Undo edit returns to the draft before it.
      if (state.editField !== field) {
        state.undo = { subject: state.subject, body: state.body }; state.editField = field;
        const undo = event.target.closest('[data-email-id]').querySelector('[data-email-action="undo-edit"]');
        if (undo) undo.disabled = false;
      }
      state[field] = event.target.value;
      persistDraft(event.target.closest('[data-email-id]').dataset.emailId, state);
      const notice = event.target.closest('[data-email-id]').querySelector('[data-device-draft-status]');
      if (notice) notice.textContent = state.deviceMessage;
      if (state.saved) { state.saved = false; state.message = ''; event.target.closest('article').querySelector('[role="status"]:not([data-device-draft-status])')?.remove(); }
    }
  };
  const blur = event => {
    if (!event.target.matches?.('[data-email-subject], [data-email-body]')) return;
    const state = decisions.get(event.target.closest('[data-email-id]')?.dataset.emailId);
    if (state?.status === 'editing') state.editField = null;
  };
  container.addEventListener('focusout', blur);
  container.addEventListener('input', input);
  container.addEventListener('click', click);
  const minute = mountLocalTicker({ document: container.ownerDocument, window: win, intervalMs: 60_000, tick: () => {
    for (const article of container.querySelectorAll('[data-email-id]')) {
      const row = rows.find(row => row.id === article.dataset.emailId);
      if (row) {
        article.querySelector('.email-source').textContent = emailSource(row.source);
        article.querySelector('.email-source').title = sourceTime(row.source.occurred_at);
      }
    }
  } });
  win?.addEventListener('doctorcre-session-invalidated', retire);
  // A pending send never outlives the page, even one restored from the back-forward cache.
  win?.addEventListener('pagehide', leave);
  return { refresh, click, focusLinkedEmail, update: render, dispose() { retire(); disposed = true; container.removeEventListener('click', click); container.removeEventListener('input', input); container.removeEventListener('focusout', blur); win?.removeEventListener('doctorcre-session-invalidated', retire); win?.removeEventListener('pagehide', leave); } };
}
