import { domChildren as childNodes, domElements } from "../../../js/navigation.js";
import { readWithDeadline } from "./current-read.ts";

const PAGE_SIZE = 20;

const REASONS: Readonly<Record<string, string>> = Object.freeze({
  invalid_submission: "The submitted reply was invalid.",
  submission_hash_mismatch: "The submitted reply did not match the approved content.",
  submission_recipients_invalid: "The submitted recipients were invalid.",
  aborted_before_dispatch: "Sending stopped before dispatch.",
  unconfirmed_after_dispatch: "Delivery could not be confirmed after dispatch.",
  delivery_failed: "Delivery failed.",
});

type StreamName = "recent" | "pending";

type ReplyOutcomeRow = {
  id: string;
  deal: string | null;
  subject: string;
  outcome: "sent" | "failed" | "pending";
  recordedAt: string | null;
  reason: string | null;
};

type StreamState = {
  status: "idle" | "loading" | "ready" | "error";
  rows: ReplyOutcomeRow[];
  more: boolean;
  cursor: string | null;
  loaded: boolean;
  rejectedRows: boolean;
  failedAppend?: boolean;
};

export type ReplyOutcomesClient = {
  selfActor?: string | null | undefined;
  listEmailProposals(args: {
    mode?: "recent_outcomes";
    status?: "approved_to_send";
    limit: number;
    cursor?: string | null;
  }): Promise<unknown>;
};

export type MountReplyOutcomesOptions = {
  container: HTMLElement;
  client: ReplyOutcomesClient;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const initial = (): StreamState => ({
  status: "idle",
  rows: [],
  more: false,
  cursor: null,
  loaded: false,
  rejectedRows: false,
});

const partner = (actor: unknown): actor is "joe" | "dell" => actor === "joe" || actor === "dell";

type ValidPageEnvelope = {
  proposals: unknown[];
  more: boolean;
  next_cursor: string | null;
};

function validatePageEnvelope(value: unknown, stream: StreamName): ValidPageEnvelope {
  const expectedSchema = stream === "recent" ? "email-reply-outcomes.v1" : "email-proposals.v1";
  if (
    !isRecord(value) ||
    value.schema_version !== expectedSchema ||
    value.send !== false ||
    !Array.isArray(value.proposals) ||
    value.proposals.length > PAGE_SIZE ||
    typeof value.more !== "boolean"
  ) {
    throw Error("Invalid reply outcomes page");
  }
  const lastProposal = value.proposals.at(-1);
  const lastId = isRecord(lastProposal) ? lastProposal.id : undefined;
  const cursorValid = value.more
    ? value.proposals.length > 0 &&
      typeof value.next_cursor === "string" &&
      Boolean(value.next_cursor) &&
      value.next_cursor === lastId
    : value.next_cursor === null;
  if (!cursorValid) throw Error("Invalid reply outcomes page");
  const ids = value.proposals
    .map((row) => (isRecord(row) ? row.id : undefined))
    .filter((id): id is string => typeof id === "string" && Boolean(id));
  if (new Set(ids).size !== ids.length) throw Error("Invalid reply outcomes page");
  return {
    proposals: value.proposals,
    more: value.more,
    next_cursor: typeof value.next_cursor === "string" ? value.next_cursor : null,
  };
}

function parseRecentOutcomeRow(
  row: Record<string, unknown>,
  id: string,
  deal: string | null,
  subject: string,
): ReplyOutcomeRow | null {
  const outcome = row.outcome === "sent" || row.outcome === "failed" ? row.outcome : null;
  const recordedAt = typeof row.result_recorded_at === "string" ? row.result_recorded_at : null;
  if (!outcome || !recordedAt || !Number.isFinite(Date.parse(recordedAt))) return null;
  if (outcome === "sent") {
    return row.failure_reason_code === null ? { id, deal, subject, outcome, recordedAt, reason: null } : null;
  }
  const reasonCode = typeof row.failure_reason_code === "string" ? row.failure_reason_code : "";
  if (!reasonCode || !Object.hasOwn(REASONS, reasonCode)) return null;
  return { id, deal, subject, outcome, recordedAt, reason: REASONS[reasonCode] ?? null };
}

function parseOutcomeRow(row: unknown, stream: StreamName): ReplyOutcomeRow | null {
  if (!isRecord(row) || typeof row.id !== "string" || !row.id) return null;
  const submitted = isRecord(row.submitted_email) ? row.submitted_email : null;
  const subject = stream === "recent" ? row.subject : submitted?.subject;
  const deal = row.deal === null || (typeof row.deal === "string" && row.deal) ? row.deal : undefined;
  if (typeof subject !== "string" || !subject.trim() || deal === undefined) return null;
  if (stream === "recent") return parseRecentOutcomeRow(row, row.id, deal, subject);
  if (row.status !== "approved_to_send" || row.send_result != null) return null;
  return { id: row.id, deal, subject, outcome: "pending", recordedAt: null, reason: null };
}

function pageRows(
  value: unknown,
  stream: StreamName,
  actor: string,
): { rows: ReplyOutcomeRow[]; rejectedRows: boolean; more: boolean; nextCursor: string | null } {
  const envelope = validatePageEnvelope(value, stream);
  const rows =
    stream === "recent"
      ? envelope.proposals
      : envelope.proposals.filter(
          (row) =>
            isRecord(row) && row.kind === "reply_draft" && isRecord(row.reply_draft) && row.reply_draft.owner === actor,
        );
  const valid = rows.flatMap((row) => {
    const parsed = parseOutcomeRow(row, stream);
    return parsed ? [parsed] : [];
  });
  return {
    rows: valid,
    rejectedRows: valid.length !== rows.length,
    more: envelope.more,
    nextCursor: envelope.next_cursor,
  };
}

type El = ReturnType<typeof domElements>["el"];

function renderOutcomeCard(el: El, row: ReplyOutcomeRow): HTMLElement {
  const statusText =
    row.outcome === "sent"
      ? "Sent"
      : row.outcome === "failed"
        ? `Failed · ${row.reason ?? ""}`
        : "Pending · Delivery is not yet confirmed.";
  return el(
    "article",
    { class: "email-proposal", "data-reply-outcome": row.id ?? "" },
    "\n          ",
    el("h4", null, String(row.subject ?? "")),
    "\n          ",
    el("p", null, statusText),
    "\n          ",
    row.recordedAt
      ? el(
          "p",
          null,
          "Result recorded ",
          el("time", { datetime: row.recordedAt }, String(new Date(row.recordedAt).toLocaleString())),
        )
      : "",
    "\n          ",
    row.deal === null ? "" : el("a", { href: `/deals?deal=${encodeURIComponent(row.deal)}` }, "Open deal"),
    "\n        ",
  );
}

function renderStreamNotices(
  el: El,
  name: StreamName,
  title: string,
  state: StreamState,
  hasRows: boolean,
): (HTMLElement | string | HTMLElement[])[] {
  const reload = el("button", { type: "button", class: "home-outline" }, "Retry ", title);
  reload.dataset.replyRetry = name;
  const emptyText = state.more
    ? "No matching replies on this page. More replies are available."
    : name === "recent"
      ? "No recorded reply outcomes."
      : "No replies pending delivery.";
  return [
    state.status === "loading" ? el("p", { role: "status" }, "Updating sent replies…") : "",
    "\n        ",
    state.status === "error"
      ? [
          el(
            "p",
            { role: "status" },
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
          el("button", { type: "button", class: "home-outline", "data-reply-refresh": name }, "Refresh ", title),
        ]
      : "",
    "\n        ",
    state.loaded && state.status === "ready" && !state.rejectedRows && !hasRows
      ? el("p", { class: "home-empty" }, emptyText)
      : "",
  ];
}

function renderStreamSection(
  el: El,
  name: StreamName,
  state: StreamState,
  recentRows: readonly ReplyOutcomeRow[],
): HTMLElement {
  const rows =
    name === "pending" ? state.rows.filter((row) => !recentRows.some((outcome) => outcome.id === row.id)) : state.rows;
  const title = name === "recent" ? "recent reply outcomes" : "pending replies";
  const moreControl =
    state.more && state.status !== "error"
      ? el(
          "button",
          {
            type: "button",
            class: "home-outline",
            "data-reply-more": name,
            disabled: state.status === "loading" ? "" : null,
          },
          "Load more ",
          name === "recent" ? "outcomes" : "pending replies",
        )
      : "";
  return el(
    "section",
    { "aria-label": name === "recent" ? "Recent reply outcomes" : "Pending replies" },
    "\n        ",
    el("h3", null, name === "recent" ? "Recent outcomes" : "Pending replies"),
    "\n        ",
    ...renderStreamNotices(el, name, title, state, rows.length > 0),
    "\n        ",
    rows.map((row) => renderOutcomeCard(el, row)),
    "\n        ",
    moreControl,
    "\n      ",
  );
}

type FocusSnapshot = {
  stream: string | undefined;
  reply: string | undefined;
  href: string | null;
};

function isClosestElement(value: unknown): value is Element {
  return typeof value === "object" && value !== null && "closest" in value && typeof value.closest === "function";
}

function isDatasetElement(value: unknown): value is HTMLElement {
  return typeof value === "object" && value !== null && "dataset" in value && typeof value.dataset === "object";
}

function captureFocus(container: HTMLElement): FocusSnapshot | null {
  const active = container.ownerDocument.activeElement;
  if (!active || !container.contains(active) || !isDatasetElement(active)) return null;
  const replyHost = active.closest("[data-reply-outcome]");
  return {
    stream: active.dataset.replyRetry || active.dataset.replyMore || active.dataset.replyRefresh,
    reply: isDatasetElement(replyHost) ? replyHost.dataset.replyOutcome : undefined,
    href: active.getAttribute("href"),
  };
}

function restoreFocus(container: HTMLElement, focus: FocusSnapshot): void {
  const replyNode = focus.reply
    ? [...container.querySelectorAll("[data-reply-outcome]")].find(
        (node): node is HTMLElement => isDatasetElement(node) && node.dataset.replyOutcome === focus.reply,
      )
    : undefined;
  const replyLink = replyNode?.querySelector("a");
  const target =
    replyLink && replyLink.getAttribute("href") === focus.href
      ? replyLink
      : container.querySelector(
          `[data-reply-retry="${focus.stream}"], [data-reply-more="${focus.stream}"], [data-reply-refresh="${focus.stream}"]`,
        ) || container.querySelector("h2");
  if (target && "focus" in target && typeof target.focus === "function") target.focus();
}

const isStreamName = (value: string | undefined): value is StreamName => value === "recent" || value === "pending";

function isSessionFailure(error: unknown): boolean {
  if (!isRecord(error)) return false;
  return error.status === 401 || error.status === 403 || error.code === "session_changed";
}

export function mountReplyOutcomes({ container, client }: MountReplyOutcomesOptions) {
  const { el } = domElements(container.ownerDocument);
  const win = container.ownerDocument.defaultView;
  let actor: "joe" | "dell" | null = null;
  let retired = false;
  let disposed = false;
  let epoch = 0;
  let streams: Record<StreamName, StreamState> = { recent: initial(), pending: initial() };

  function render(): void {
    if (disposed) return;
    const focus = captureFocus(container);
    container.setAttribute("aria-busy", String(Object.values(streams).some((state) => state.status === "loading")));
    const sections = (["recent", "pending"] as const).map((name) =>
      renderStreamSection(el, name, streams[name], streams.recent.rows),
    );
    container.replaceChildren(
      ...childNodes([
        el("header", { class: "home-panel-head" }, el("h2", { tabindex: "-1" }, "Sent replies")),
        "\n      ",
        retired || !partner(actor)
          ? el("p", { role: "status" }, "Sign in as a partner to view sent replies.")
          : [
              el(
                "p",
                null,
                "Replies submitted for sending. Sent means your email app sent the reply. It does not confirm recipient delivery or a read receipt.",
              ),
              sections,
            ],
      ]),
    );
    if (focus) restoreFocus(container, focus);
  }

  function retire(): void {
    epoch += 1;
    retired = true;
    streams = { recent: initial(), pending: initial() };
    render();
  }

  async function load(name: StreamName, append = false): Promise<void> {
    if (disposed || retired || !partner(actor)) return;
    if (client.selfActor !== actor) return retire();
    const current = streams[name];
    if (current.status === "loading") return;
    const ticket = epoch;
    streams[name] = { ...current, status: "loading" };
    render();
    try {
      const value = await readWithDeadline(
        () =>
          client.listEmailProposals({
            ...(name === "recent" ? { mode: "recent_outcomes" } : { status: "approved_to_send" }),
            limit: PAGE_SIZE,
            ...(append ? { cursor: current.cursor } : {}),
          }),
        { timeoutMs: 10_000 },
      );
      if (disposed || retired || ticket !== epoch) return;
      if (client.selfActor !== actor) return retire();
      const parsed = pageRows(value, name, actor);
      streams[name] = {
        status: "ready",
        rows: append
          ? [...current.rows, ...parsed.rows.filter((row) => !current.rows.some((old) => old.id === row.id))]
          : parsed.rows,
        more: parsed.more,
        cursor: parsed.nextCursor,
        loaded: true,
        rejectedRows: parsed.rejectedRows || (append && current.rejectedRows),
      };
    } catch (error) {
      if (disposed || retired || ticket !== epoch) return;
      if (isSessionFailure(error) || client.selfActor !== actor) return retire();
      streams[name] = { ...current, status: "error", failedAppend: append };
    }
    render();
  }

  async function refresh(): Promise<void> {
    if (disposed || retired) return;
    if (actor && client.selfActor !== actor) return retire();
    actor = partner(client.selfActor) ? client.selfActor : null;
    epoch += 1;
    streams = {
      recent: { ...streams.recent, status: "idle" },
      pending: { ...streams.pending, status: "idle" },
    };
    if (!actor) {
      render();
      return;
    }
    await Promise.all([load("recent"), load("pending")]);
  }

  function syncActor(): void {
    if (!actor && partner(client.selfActor) && !retired) void refresh();
    else if (actor && client.selfActor !== actor) retire();
  }

  const click = (event: Event): void => {
    const target = event.target;
    if (!isClosestElement(target)) return;
    const refreshButton = target.closest("[data-reply-refresh]");
    if (isDatasetElement(refreshButton) && isStreamName(refreshButton.dataset.replyRefresh)) {
      void load(refreshButton.dataset.replyRefresh);
    }
    const retryButton = target.closest("[data-reply-retry]");
    if (isDatasetElement(retryButton) && isStreamName(retryButton.dataset.replyRetry)) {
      const stream = retryButton.dataset.replyRetry;
      void load(stream, streams[stream].failedAppend === true);
    }
    const moreButton = target.closest("[data-reply-more]");
    if (isDatasetElement(moreButton) && isStreamName(moreButton.dataset.replyMore)) {
      void load(moreButton.dataset.replyMore, true);
    }
  };

  container.addEventListener("click", click);
  win?.addEventListener("doctorcre-session-invalidated", retire);
  return {
    refresh,
    syncActor,
    dispose() {
      retire();
      disposed = true;
      container.removeEventListener("click", click);
      win?.removeEventListener("doctorcre-session-invalidated", retire);
    },
  };
}
