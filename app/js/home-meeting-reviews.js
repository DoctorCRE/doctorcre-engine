import { domElements, domChildren as childNodes } from "./ui-navigation.generated.js";
import { homeWorkCard } from "./ui-home-call-tasks.generated.js";
import { sessionFetch } from './ui-private-session.generated.js';
import { BUSINESS_TIME_ZONE } from './ui-business-date.generated.js';

const text = value => typeof value === 'string' && value.trim().length > 0;
const instant = value => text(value) && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
/** The well-formed meeting reviews in a brief calendar section, newest first. */
export function meetingReviews(calendar) {
  const rows = Array.isArray(calendar?.follow_up_reviews) ? calendar.follow_up_reviews : [];
  return rows.filter(row => row?.state === 'needs_review' && row.confirmed !== true && row.dismissed !== true && typeof row.key === 'string' && /^[a-f0-9]{16}$/.test(row.key)
    && text(row.title) && instant(row.start) !== null && instant(row.end) !== null && instant(row.end) > instant(row.start))
    .map(row => ({ key: row.key, title: row.title.trim(), start: row.start, end: row.end }))
    .sort((a, b) => instant(b.end) - instant(a.end) || a.key.localeCompare(b.key));
}

const when = review => {
  const options = { timeZone: BUSINESS_TIME_ZONE, hour: 'numeric', minute: '2-digit' };
  const day = new Date(review.start).toLocaleDateString(undefined, { timeZone: BUSINESS_TIME_ZONE, month: 'short', day: 'numeric' });
  return `${day}, ${new Date(review.start).toLocaleTimeString(undefined, options)} to ${new Date(review.end).toLocaleTimeString(undefined, options)}`;
};

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

// Both answers share the engine receipt key so the first one wins across tabs.
async function engineReviewArgs(actor, key) {
  const identity = new TextEncoder().encode(JSON.stringify(['home-meeting-review', actor, key]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', identity), 0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return { idempotency_key: hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') };
}

const receiptConflict = Symbol('receipt conflict');
const unknownAnswer = () => Object.assign(new Error('Meeting answer could not be verified'), { code: 'unknown_outcome' });
const isDismissal = (receipt, key) => receipt?.key === key && instant(receipt.dismissed_at) !== null;

async function postReviewAnswer(path, args) {
  const response = await sessionFetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(10_000),
  });
  const receipt = await response.json();
  if (response.status === 409 && receipt?.error === 'key_reuse') return receiptConflict;
  if (!response.ok) throw Object.assign(new Error('Meeting answer refused'), { status: response.status, payload: receipt });
  return receipt;
}

async function saveEngineReview({ args, key, action, deal }) {
  const dismiss = action === 'dismiss';
  const dismissalPath = `/api/engine/calendar/reviews/${key}/dismissal`;
  const receipt = await postReviewAnswer(dismiss ? dismissalPath : '/api/engine/activities', args);
  if (receipt === receiptConflict) {
    // The shared receipt is committed, and a dismissal can be reconstructed from its key.
    const stored = dismiss ? receipt : await postReviewAnswer(dismissalPath, { idempotency_key: args.idempotency_key });
    if (stored === receiptConflict) return { ok: true, notice: 'Meeting already logged.' };
    if (stored?.replayed === true && isDismissal(stored, key)) return { ok: true, notice: 'Meeting already dismissed.' };
    throw unknownAnswer();
  }
  if (dismiss ? !isDismissal(receipt, key) : !uuid(receipt?.activity_id) || typeof receipt.existing !== 'boolean')
    throw unknownAnswer();
  const notice = dismiss ? (receipt.replayed ? 'Meeting already dismissed.' : 'Meeting dismissed.')
    : receipt.existing || receipt.replayed ? 'Meeting already logged.' : `Meeting logged on ${deal.name}.`;
  return { ok: true, notice };
}

export async function dismissMeetingReview(actor, key) {
  const args = await engineReviewArgs(actor, key);
  return saveEngineReview({ args, key, action: "dismiss" });
}

export function mountHomeMeetingReviews({ document, client, host, engine = false, onAnswer, onSaving }) {
  const { el } = domElements(document);
  let view = {}, actor = null, handled = new Set(), generation = 0, disposed = false, notice = '', commands, openKey = null;
  const decisions = new Map(), choices = new Map();
  const deals = () => {
    const rows = (view.deals || []).filter(
      (deal) => text(deal?.id) && text(deal?.name) && (!engine || uuid(deal.id)),
    );
    return [...rows.filter(deal => deal.owner === actor), ...rows.filter(deal => deal.owner !== actor)];
  };
  const visible = () => {
    if (view.signedOut || !text(actor)) return [];
    const reviews = meetingReviews(view.calendar);
    const unique = engine ? new Map(reviews.map(review => [review.key, review])).values() : reviews;
    return Array.from(unique).filter(review => !handled.has(review.key) || decisions.get(review.key)?.state === 'uncertain');
  };
  function dealChooser(review, options, chosen, disabled) {
    if (options.length) {
      return el("label", null, "Deal ",
        el("select", { "data-review-deal": review.key, "data-home-key": `review:${review.key}:deal`,
          disabled: disabled ? "" : null },
          el("option", { value: "" }, "Choose a deal"),
          options.map(deal => el("option", { value: deal.id, selected: deal.id === chosen ? "" : null }, deal.name)),
        ),
      );
    }
    if (view.deals !== null) return el("span", null, "No open deals to log this meeting on.");
    return el("span", null, onAnswer ? "Couldn’t load deals." : "Couldn’t load deals. Retry Today to choose a deal.");
  }

  function reviewDecisionButtons(review, options, { decision, busy, uncertain, expanded }) {
    const dismissing = decision?.action === "dismiss" && (busy || uncertain);
    const chosen = decision?.deal?.id || choices.get(review.key) || "";
    function label(action, ready, saving, check) {
      if (decision?.action !== action) return ready;
      if (uncertain) return check;
      return busy ? saving : ready;
    }
    const dismiss = el("button", { type: "button", class: "home-outline",
      "data-review-dismiss": review.key, "data-home-key": `review:${review.key}:dismiss`,
      disabled: busy || uncertain && !dismissing ? "" : null,
    }, label("dismiss", "Dismiss", "Saving…", "Check dismissal"));
    const quickDismiss = onAnswer && engine && !expanded;
    const answerControls = [
      dealChooser(review, options, chosen, busy || uncertain),
      el("button", { type: "button", class: "home-outline",
        "data-review-log": review.key, "data-home-key": `review:${review.key}:log`,
        disabled: busy || dismissing || !chosen ? "" : null,
      }, label("log", "It happened", "Logging…", "Check meeting log")),
      quickDismiss ? null : dismiss,
    ];
    return { answerControls, besideConfirm: quickDismiss ? [" ", dismiss] : null };
  }

  function reviewCard(review, options) {
    const decision = decisions.get(review.key);
    const busy = decision?.state === "submitting";
    const uncertain = decision?.state === "uncertain";
    const expanded = openKey === review.key;
    const { answerControls, besideConfirm } = reviewDecisionButtons(review, options, { decision, busy, uncertain, expanded });
    const reviewButton = (label) =>
      el("button", {
          type: "button",
          class: "home-outline",
          "data-review-open": review.key ?? "",
          "data-home-key": `review:${review.key ?? ""}:open`,
          "aria-expanded": expanded,
          "aria-controls": `meeting-review-${review.key ?? ""}`,
        },
        el("span", { class: "home-meeting-preview" }, String(label ?? "")),
      );
    return homeWorkCard(el, {
      className: "home-call-task home-meeting-review",
      attributes: { "data-review": review.key },
      title: onAnswer
        ? [reviewButton(`Confirm ${review.title}`), besideConfirm]
        : String((engine ? `${review.title} was scheduled — confirm it happened` : review.title) ?? ""),
      meta: [
        onAnswer ? [el("span", { class: "home-tag home-tag-meeting" }, "Meeting"), " "] : "",
        engine ? "Scheduled for " : "",
        el("time", { datetime: review.start ?? "" }, String(when(review) ?? "")),
      ],
      status: uncertain ? "Unconfirmed" : "",
      body: [
        decision?.error
          ? el("p", { class: "home-call-task-error", role: "alert" }, String(decision.error ?? ""))
          : "",
      ],
      actions: engine
        ? [
            onAnswer ? "" : reviewButton("Review meeting"),
            el("div", {
                class: "home-meeting-decision",
                id: `meeting-review-${review.key ?? ""}`,
                hidden: expanded ? null : "",
              },
              answerControls,
            ),
          ]
        : answerControls,
    });
  }

  const render = () => {
    if (disposed) return;
    const focused = host.contains(document.activeElement) ? document.activeElement?.dataset.homeKey : null;
    const reviews = visible(),
      options = deals();
    host.hidden = !reviews.length && !notice;
    if (host.hidden) {
      host.replaceChildren();
      return;
    }
    const rows = reviews.map(review => reviewCard(review, options));
    const heading = onAnswer
      ? ""
      : engine
        ? el("h3", null, "Did these meetings happen?")
        : [
            el("header", { class: "home-panel-head" },
              el("h2", null, "Did these meetings happen?"),
              el("span", { class: "home-period" }, "Last 24 hours"),
            ),
            el("p", { class: "home-empty" },
              "From your Outlook calendar. Pick the deal and log the meeting, or dismiss it.",
            ),
          ];
    host.replaceChildren(
      ...childNodes([
        heading,
        notice ? el("p", { class: "home-call-task-notice", role: "status" }, String(notice ?? "")) : "",
        rows,
      ]),
    );
    if (focused)
      (
        [...host.querySelectorAll("[data-home-key]")].find((node) => node.dataset.homeKey === focused) ||
        document.getElementById("homePrimaryAction")
      )?.focus();
  };
  const answer = async (review, action = 'log') => {
    const prior = decisions.get(review.key);
    const operation = `meeting-review:${review.key}`;
    const uncertain = prior?.state === 'uncertain';
    const retained = uncertain ? commands?.pending(operation) : null;
    const deal = uncertain ? prior.deal : deals().find(row => row.id === choices.get(review.key));
    if (prior?.state === 'submitting' || (uncertain && (!retained || prior.action !== action)) || (action === 'log' && !deal)) return;
    const ticket = generation, binding = actor;
    decisions.set(review.key, { state: 'submitting', deal, action }); notice = ''; render();
    onSaving?.(true);
    try {
      if (!commands) {
        const { createRetainedCommands } = await import('./ui-retained-commands.generated.js');
        commands ||= createRetainedCommands({ scope: () => actor });
      }
      let request = retained;
      if (!request) {
        const happenedAt = new Date(review.start).toISOString();
        const summary = `Meeting: ${review.title}`;
        request = engine
          ? { ...await engineReviewArgs(binding, review.key), ...(action === 'log' && {
            kind: 'meeting', calendar_review_key: review.key, happened_at: happenedAt, about: [{ deal_id: deal.id }], summary,
          }) }
          : action === 'dismiss'
            ? { board_id: 'calendar-agenda', question_id: review.key, base_version: 1, answer_text: 'Dismiss' }
            : { ref: deal.id, kind: 'meeting', summary, occurred_at: happenedAt, calendar_event_key: review.key };
      }
      if (disposed || ticket !== generation || actor !== binding) return;
      const receipt = await commands.send(operation, request, async args => {
        if (engine) return saveEngineReview({ args, key: review.key, action, deal });
        const receipt = action === 'dismiss' ? await client.answerBoardQuestion(args) : await client.logActivity(args);
        if (receipt?.ok !== true || (action === 'dismiss'
          ? receipt.answer?.question_id !== review.key || receipt.answer?.answer_text !== 'Dismiss'
          : !text(receipt.activity_id)))
          throw Object.assign(new Error('Meeting answer could not be verified'), { code: 'unknown_outcome' });
        return receipt;
      }, action);
      if (disposed || ticket !== generation || actor !== binding) return;
      decisions.delete(review.key); handled.add(review.key);
      if (openKey === review.key) openKey = null;
      notice = engine ? receipt.notice : action === 'dismiss' ? '' : `Meeting logged on ${deal.name}.`;
      onAnswer?.(notice);
    } catch (error) {
      if (disposed || ticket !== generation || actor !== binding) return;
      if (error.pendingRequest) decisions.set(review.key, { state: 'uncertain', deal, action, error: action === 'dismiss' ? 'Dismissal not confirmed yet. Check dismissal before choosing again.' : 'Not confirmed yet. Check the meeting log before choosing again.' });
      else decisions.set(review.key, { state: 'failed', action, error: action === 'dismiss' ? 'The meeting was not dismissed. Try again.' : 'The meeting was not logged. Try again or choose another deal.' });
    } finally {
      onSaving?.(false);
    }
    render();
  };
  const onClick = event => {
    // On Home the whole card opens its decision, apart from the controls inside it.
    const card = onAnswer && !event.target.closest('button, select, a, input, label, .home-meeting-decision')
      ? event.target.closest('[data-review]')?.dataset.review : undefined;
    const requested = event.target.closest('[data-review-open]')?.dataset.reviewOpen || card;
    if (requested) {
      openKey = openKey === requested ? null : requested;
      render();
      return;
    }
    const logButton = event.target.closest('[data-review-log]'), dismiss = event.target.closest('[data-review-dismiss]');
    const key = logButton?.dataset.reviewLog || dismiss?.dataset.reviewDismiss;
    const review = key && visible().find(row => row.key === key);
    if (!review || (logButton || dismiss).disabled) return;
    if (logButton) { void answer(review); return; }
    void answer(review, 'dismiss');
  };
  const onChange = event => {
    const select = event.target.closest('[data-review-deal]');
    if (!select) return;
    choices.set(select.dataset.reviewDeal, select.value);
    if (decisions.get(select.dataset.reviewDeal)?.state === 'failed') decisions.delete(select.dataset.reviewDeal);
    render();
  };
  const retire = () => { generation++; decisions.clear(); choices.clear(); notice = ''; actor = null; handled = new Set(); commands = null; openKey = null; host.replaceChildren(); host.hidden = true; };
  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  return {
    update(next) {
      if (disposed) return;
      if (next.signedOut || actor && text(next.actor) && actor !== next.actor) retire();
      if (!actor && text(next.actor) && !next.signedOut) { actor = next.actor; }
      view = next;
      render();
    },
    dispose() { retire(); disposed = true; host.removeEventListener('click', onClick); host.removeEventListener('change', onChange); },
  };
}
