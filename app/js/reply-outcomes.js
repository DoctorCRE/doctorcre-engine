import { domElements, domChildren as childNodes } from "./navigation.js";
import { readWithDeadline } from './ui-current-read.generated.js';

const PAGE_SIZE = 20;
const REASONS = {
  invalid_submission: 'The submitted reply was invalid.',
  submission_hash_mismatch: 'The submitted reply did not match the approved content.',
  submission_recipients_invalid: 'The submitted recipients were invalid.',
  aborted_before_dispatch: 'Sending stopped before dispatch.',
  unconfirmed_after_dispatch: 'Delivery could not be confirmed after dispatch.',
  delivery_failed: 'Delivery failed.',
};
const initial = () => ({ status: 'idle', rows: [], more: false, cursor: null, loaded: false, rejectedRows: false });
const partner = actor => ['joe', 'dell'].includes(actor);
function pageRows(value, stream, actor) {
  if (value?.schema_version !== (stream === 'recent' ? 'email-reply-outcomes.v1' : 'email-proposals.v1') || value.send !== false
    || !Array.isArray(value.proposals) || value.proposals.length > PAGE_SIZE || typeof value.more !== 'boolean'
    || (value.more ? !value.proposals.length || typeof value.next_cursor !== 'string' || !value.next_cursor
      || value.next_cursor !== value.proposals.at(-1)?.id : value.next_cursor !== null)) throw Error('Invalid reply outcomes page');
  const ids = value.proposals.map(row => row?.id).filter(id => typeof id === 'string' && id);
  if (new Set(ids).size !== ids.length) throw Error('Invalid reply outcomes page');
  const rows = stream === 'recent' ? value.proposals : value.proposals.filter(row => row?.kind === 'reply_draft' && row.reply_draft?.owner === actor);
  const valid = rows.flatMap(row => {
    if (!row || typeof row.id !== 'string' || !row.id) return [];
    const subject = stream === 'recent' ? row.subject : row.submitted_email?.subject;
    if (typeof subject !== 'string' || !subject.trim() || !(row.deal === null || typeof row.deal === 'string' && row.deal)
      || (stream === 'recent' ? !['sent', 'failed'].includes(row.outcome) || typeof row.result_recorded_at !== 'string'
        || !Number.isFinite(Date.parse(row.result_recorded_at)) || (row.outcome === 'sent' ? row.failure_reason_code !== null : !Object.hasOwn(REASONS, row.failure_reason_code))
        : row.status !== 'approved_to_send' || row.send_result != null)) return [];
    return [{ id: row.id, deal: row.deal, subject, outcome: stream === 'recent' ? row.outcome : 'pending',
      recordedAt: stream === 'recent' ? row.result_recorded_at : null,
      reason: stream === 'recent' && row.outcome === 'failed' ? REASONS[row.failure_reason_code] : null }];
  });
  return { rows: valid, rejectedRows: valid.length !== rows.length };
}

export function mountReplyOutcomes({ container, client }) {
  const { el } = domElements(container.ownerDocument);
  const win = container.ownerDocument.defaultView;
  let actor = null, retired = false, disposed = false, epoch = 0;
  let streams = { recent: initial(), pending: initial() };
  function render() {
    if (disposed) return;
    const focused = container.contains(container.ownerDocument.activeElement)
      ? container.ownerDocument.activeElement
      : null;
    const focusStream = focused?.dataset.replyRetry || focused?.dataset.replyMore || focused?.dataset.replyRefresh;
    const focusReply = focused?.closest("[data-reply-outcome]")?.dataset.replyOutcome;
    const focusHref = focused?.getAttribute("href");
    container.setAttribute(
      "aria-busy",
      String(Object.values(streams).some((state) => state.status === "loading")),
    );
    const sections = Object.entries(streams).map(([name, state]) => {
      const rows =
        name === "pending"
          ? state.rows.filter((row) => !streams.recent.rows.some((outcome) => outcome.id === row.id))
          : state.rows;
      const title = name === "recent" ? "recent reply outcomes" : "pending replies";
      const reload = el("button", { type: "button", class: "home-outline" }, "Retry ", title);
      reload.dataset.replyRetry = name;
      return el("section", { "aria-label": name === "recent" ? "Recent reply outcomes" : "Pending replies" },
        "\n        ", el("h3", null, name === "recent" ? "Recent outcomes" : "Pending replies"),
        "\n        ",
        state.status === "loading" ? el("p", { role: "status" }, "Updating sent replies…") : "",
        "\n        ",
        state.status === "error"
          ? [
              el("p", { role: "status" },
                "Could not load ",
                title,
                ".",
                state.loaded ? " Showing the last successful read." : "",
              ),
              reload,
            ]
          : "",
        "\n        ",
        state.rejectedRows && state.status === "ready"
          ? [
              el("p", { role: "status" }, "Some ", title, " could not be shown. Refresh to try again."),
              el("button", { type: "button", class: "home-outline", "data-reply-refresh": name },
                "Refresh ",
                title,
              ),
            ]
          : "",
        "\n        ",
        state.loaded && state.status === "ready" && !state.rejectedRows && !rows.length
          ? el("p", { class: "home-empty" },
              state.more
                ? "No matching replies on this page. More replies are available."
                : name === "recent"
                  ? "No recorded reply outcomes."
                  : "No replies pending delivery.",
            )
          : "",
        "\n        ",
        rows.map((row) =>
          el("article", { class: "email-proposal", "data-reply-outcome": row.id ?? "" },
            "\n          ", el("h4", null, String(row.subject ?? "")),
            "\n          ", el("p", null,
              row.outcome === "sent"
                ? "Sent"
                : row.outcome === "failed"
                  ? `Failed · ${row.reason ?? ""}`
                  : "Pending · Delivery is not yet confirmed.",
            ),
            "\n          ",
            row.recordedAt
              ? el("p", null,
                  "Result recorded ",
                  el("time", { datetime: row.recordedAt ?? "" },
                    String(new Date(row.recordedAt).toLocaleString() ?? ""),
                  ),
                )
              : "",
            "\n          ",
            row.deal === null ? "" : el("a", { href: `/deals?deal=${encodeURIComponent(row.deal)}` }, "Open deal"),
            "\n        ",
          ),
        ),
        "\n        ",
        state.more && state.status !== "error"
          ? el("button", {
                type: "button",
                class: "home-outline",
                "data-reply-more": name,
                disabled: state.status === "loading" ? "" : null,
              },
              "Load more ",
              name === "recent" ? "outcomes" : "pending replies",
            )
          : "",
        "\n      ",
      );
    });
    container.replaceChildren(
      ...childNodes([
        el("header", { class: "home-panel-head" }, el("h2", { tabindex: "-1" }, "Sent replies")),
        "\n      ",
        retired || !partner(actor)
          ? el("p", { role: "status" }, "Sign in as a partner to view sent replies.")
          : [
              el("p", null,
                "Replies submitted for sending. Sent means your email app sent the reply. It does not confirm recipient delivery or a read receipt.",
              ),
              sections,
            ],
      ]),
    );
    if (focused) {
      const replyLink =
        focusReply &&
        [...container.querySelectorAll("[data-reply-outcome]")]
          .find((node) => node.dataset.replyOutcome === focusReply)
          ?.querySelector("a");
      (replyLink?.getAttribute("href") === focusHref
        ? replyLink
        : container.querySelector(
            `[data-reply-retry="${focusStream}"], [data-reply-more="${focusStream}"], [data-reply-refresh="${focusStream}"]`,
          ) || container.querySelector("h2")
      )?.focus();
    }
  }
  function retire() {
    epoch++; retired = true; streams = { recent: initial(), pending: initial() }; render();
  }
  async function load(name, append = false) {
    if (disposed || retired || !partner(actor)) return;
    if (client.selfActor !== actor) return retire();
    const current = streams[name];
    if (current.status === 'loading') return;
    const ticket = epoch;
    streams[name] = { ...current, status: 'loading' }; render();
    try {
      const value = await readWithDeadline(() => client.listEmailProposals({ ...(name === 'recent' ? { mode: 'recent_outcomes' } : { status: 'approved_to_send' }), limit: PAGE_SIZE, ...(append ? { cursor: current.cursor } : {}) }), { timeoutMs: 10_000 });
      if (disposed || retired || ticket !== epoch) return;
      if (client.selfActor !== actor) return retire();
      const { rows, rejectedRows } = pageRows(value, name, actor);
      streams[name] = { status: 'ready', rows: append ? [...current.rows, ...rows.filter(row => !current.rows.some(old => old.id === row.id))] : rows,
        more: value.more, cursor: value.next_cursor, loaded: true, rejectedRows: rejectedRows || append && current.rejectedRows };
    } catch (error) {
      if (disposed || retired || ticket !== epoch) return;
      if ([401, 403].includes(error.status) || error.code === 'session_changed' || client.selfActor !== actor) return retire();
      streams[name] = { ...current, status: 'error', failedAppend: append };
    }
    render();
  }
  async function refresh() {
    if (disposed || retired) return;
    if (actor && client.selfActor !== actor) return retire();
    actor = partner(client.selfActor) ? client.selfActor : null;
    epoch++; streams = Object.fromEntries(Object.entries(streams).map(([name, state]) => [name, { ...state, status: 'idle' }]));
    if (!actor) { render(); return; }
    await Promise.all([load('recent'), load('pending')]);
  }
  function syncActor() {
    if (!actor && partner(client.selfActor) && !retired) void refresh();
    else if (actor && client.selfActor !== actor) retire();
  }
  const click = event => {
    const refresh = event.target?.closest('[data-reply-refresh]');
    if (refresh) void load(refresh.dataset.replyRefresh);
    const retry = event.target?.closest('[data-reply-retry]');
    if (retry) void load(retry.dataset.replyRetry, streams[retry.dataset.replyRetry].failedAppend === true);
    const more = event.target?.closest('[data-reply-more]');
    if (more) void load(more.dataset.replyMore, true);
  };
  container.addEventListener('click', click);
  win?.addEventListener('doctorcre-session-invalidated', retire);
  return { refresh, syncActor, dispose() { retire(); disposed = true; container.removeEventListener('click', click); win?.removeEventListener('doctorcre-session-invalidated', retire); } };
}
