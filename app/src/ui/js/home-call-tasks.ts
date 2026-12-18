import { toDay } from "./calendar-model.ts";
import { relativeAge, sourceTime } from "./email-source-line.ts";
import { domChildren as childNodes, type DomChild, domElements, paintChangedChildren } from "./navigation.ts";
import { mountLocalTicker } from "./visibility-poll.ts";

export type HomeCallFollowup =
  | {
      kind: "email_draft";
      candidateId: string;
      sessionId: string;
      dealId: string;
      dealName: string;
      contactName?: string;
      createdAt: string;
      subject: string;
      recipientRef: string;
      evidence: string;
      sourceCallStartedAt?: string;
      sourceCallLabelKey?: string;
    }
  | {
      kind: "assigned_action";
      candidateId: string;
      sessionId: string;
      dealId: string;
      dealName: string;
      contactName?: string;
      createdAt: string;
      owner: string;
      description: string;
      dueOn: string | null;
      evidence: string;
      sourceCallStartedAt?: string;
      sourceCallLabelKey?: string;
    };

type ElementFactory = ReturnType<typeof domElements>["el"];

export type HomeWorkCardOptions = {
  title: DomChild;
  meta: DomChild;
  status?: DomChild;
  body?: DomChild;
  actions?: DomChild;
  className?: string | undefined;
  attributes?: Record<string, string | number | boolean | null | undefined> | undefined;
};

type TaskDecision = {
  state: "submitting" | "resolved" | "uncertain";
  accept: boolean;
  task: HomeCallFollowup;
};

export type HomeCallTasksView = {
  signedOut?: boolean | undefined;
  busy?: boolean | undefined;
  read?: { state?: string | undefined } | null | undefined;
  tasks?: readonly HomeCallFollowup[] | undefined;
  scope?: string | undefined;
  actor?: string | null | undefined;
};

export type MountHomeCallTasksOptions = {
  document: Document;
  client: {
    resolvePostCallCandidate(request: Readonly<Record<string, unknown>>): Promise<unknown>;
  };
  host: HTMLElement;
  onChanged: () => Promise<unknown> | unknown;
  openReport: (sessionId: string, options?: { signal?: AbortSignal }) => Promise<unknown> | unknown;
};

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function homeWorkCard(
  el: ElementFactory,
  { title, meta, status, body, actions, className, attributes }: HomeWorkCardOptions,
): HTMLElement {
  const content = childNodes(body);
  return el(
    "article",
    { class: `work-card work-card--stack ${className}`, ...attributes },
    el("h3", { class: "work-card-title" }, title),
    el("div", { class: "work-card-meta" }, meta),
    status ? el("span", { class: "work-card-status" }, status) : null,
    content.length ? el("div", { class: "work-card-body" }, content) : null,
    actions ? el("div", { class: "work-card-actions" }, actions) : null,
  );
}

const owners = new Map<string, string>([
  ["joe", "Joe"],
  ["dell", "Dell"],
]);
const ownerLabel = (owner: unknown): string | undefined => (typeof owner === "string" ? owners.get(owner) : undefined);
const malformed = () => Object.assign(new Error("Call follow-ups unavailable"), { code: "malformed_response" });

function parseSourceMeta(
  row: Record<string, unknown>,
  sessionId: string,
): { sourceCallStartedAt?: string; sourceCallLabelKey?: string } {
  if (
    (row.source_call_started_at != null &&
      (!isText(row.source_call_started_at) || !Number.isFinite(Date.parse(row.source_call_started_at)))) ||
    (row.source_call_label_key != null && row.source_call_label_key !== sessionId)
  ) {
    throw malformed();
  }
  return isText(row.source_call_started_at) && isText(row.source_call_label_key)
    ? { sourceCallStartedAt: row.source_call_started_at, sourceCallLabelKey: row.source_call_label_key }
    : {};
}

function parseFollowupCandidate(row: unknown, ids: Set<string>): HomeCallFollowup {
  if (
    !isRecord(row) ||
    !isText(row.id) ||
    ids.has(row.id) ||
    (row.kind !== "assigned_action" && row.kind !== "email_draft") ||
    !isText(row.session_id) ||
    !isText(row.deal_id) ||
    !isText(row.deal_name) ||
    !isRecord(row.payload) ||
    !(row.contact_name == null || isText(row.contact_name)) ||
    row.payload.deal_id !== row.deal_id ||
    !isText(row.created_at) ||
    !Number.isFinite(Date.parse(row.created_at)) ||
    !(row.evidence_quote === null || typeof row.evidence_quote === "string")
  ) {
    throw malformed();
  }
  const source = parseSourceMeta(row, row.session_id);
  ids.add(row.id);
  const p = row.payload;
  const common = {
    ...source,
    candidateId: row.id,
    sessionId: row.session_id,
    dealId: row.deal_id,
    dealName: row.deal_name,
    ...(isText(row.contact_name) ? { contactName: row.contact_name } : {}),
    createdAt: row.created_at,
    evidence: row.evidence_quote || "",
  };
  if (row.kind === "email_draft") {
    if (
      !isText(p.recipient_party_id) ||
      !isText(p.recipient_ref) ||
      !isText(p.subject) ||
      typeof p.body_sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(p.body_sha256)
    ) {
      throw malformed();
    }
    return { ...common, kind: "email_draft", subject: p.subject, recipientRef: p.recipient_ref };
  }
  if (
    !isText(p.assignee) ||
    !ownerLabel(p.assignee) ||
    !isText(p.action) ||
    !(p.due_on === null || (typeof p.due_on === "string" && toDay(p.due_on) === p.due_on))
  ) {
    throw malformed();
  }
  return { ...common, kind: "assigned_action", owner: p.assignee, description: p.action, dueOn: p.due_on };
}

export async function readHomeCallFollowups(
  client: { getPostCallFollowups(options?: { signal?: AbortSignal }): Promise<unknown> },
  { signal }: { signal?: AbortSignal } = {},
): Promise<HomeCallFollowup[]> {
  const payload = await client.getPostCallFollowups(signal ? { signal } : {});
  if (
    !isRecord(payload) ||
    payload.schema_version !== "post-call-followups.v1" ||
    payload.send !== false ||
    !Array.isArray(payload.candidates) ||
    payload.candidates.length > 1000
  ) {
    throw malformed();
  }
  const ids = new Set<string>();
  return payload.candidates.map((row) => parseFollowupCandidate(row, ids));
}

export function mountHomeCallTasks({ document, client, host, onChanged, openReport }: MountHomeCallTasksOptions) {
  const { el } = domElements(document);
  let view: HomeCallTasksView = {};
  let actor: string | null = null;
  let generation = 0;
  let disposed = false;
  let notice = "";
  let noticeFresh = false;
  let openingDraft: string | null = null;
  const decisions = new Map<string, TaskDecision>();
  const lifetime = new AbortController();
  let commands: ReturnType<typeof import("./retained-commands.ts").createRetainedCommands<string | null>> | undefined;
  const admitted = () => !disposed && !view.signedOut && !view.busy && view.read?.state === "read" && isText(actor);
  const visible = (): HomeCallFollowup[] => {
    const tasks = new Map<string, HomeCallFollowup>((view.tasks || []).map((task) => [task.candidateId, task]));
    for (const [id, decision] of decisions) {
      if (decision.state === "uncertain" || decision.state === "submitting") tasks.set(id, decision.task);
    }
    return [...tasks.values()].filter(
      (task) => view.scope !== "mine" || (task.kind === "assigned_action" && task.owner === actor),
    );
  };

  function taskSource(task: HomeCallFollowup): HTMLElement {
    if (!task.sourceCallStartedAt) return el("p", { class: "home-call-source" }, "Source call unavailable");
    const time = sourceTime(task.sourceCallStartedAt);
    return el(
      "p",
      { class: "home-call-source", "data-source-call": task.sourceCallLabelKey },
      `From the pipeline call · ${time}, `,
      el("time", { datetime: task.sourceCallStartedAt, title: time }, relativeAge(task.sourceCallStartedAt)),
    );
  }

  function taskTitle(task: HomeCallFollowup): HTMLElement {
    return el(
      "a",
      {
        class: task.contactName ? "home-call-contact" : null,
        href: `/deals?deal=${encodeURIComponent(task.dealId)}`,
      },
      task.contactName ? el("span", null, `${task.contactName} · ${task.dealName}`) : task.dealName,
    );
  }

  const evidence = (task: HomeCallFollowup): HTMLElement | null =>
    task.evidence ? el("details", null, el("summary", null, "What was said"), el("p", null, task.evidence)) : null;

  function draftCard(task: Extract<HomeCallFollowup, { kind: "email_draft" }>, flags: boolean[]): HTMLElement {
    flags.push(!admitted() || openingDraft !== null);
    return homeWorkCard(el, {
      className: "home-call-task",
      attributes: { "data-call-draft": task.candidateId },
      title: taskTitle(task),
      meta: taskSource(task),
      status: "Needs reply",
      body: [
        el("p", null, task.subject),
        el("span", null, "To ", task.recipientRef),
        el("p", null, "Draft only. Review and send in Outlook."),
        evidence(task),
      ],
      actions: el(
        "div",
        { class: "home-call-task-controls" },
        el(
          "button",
          {
            type: "button",
            class: "home-outline",
            "data-call-draft-id": task.candidateId,
            "data-call-task-key": `${task.candidateId}:review`,
          },
          "Review draft",
        ),
      ),
    });
  }

  function taskControls(
    task: Extract<HomeCallFollowup, { kind: "assigned_action" }>,
    decision: TaskDecision | undefined,
    flags: boolean[],
  ): HTMLElement {
    const disabled = !admitted() || decision?.state === "submitting" || decision?.state === "resolved";
    const uncertain = decision?.state === "uncertain";
    const date = task.dueOn
      ? new Date(`${task.dueOn}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })
      : "No due date";
    const due: DomChild = task.dueOn ? ["Due ", el("time", { datetime: task.dueOn }, date)] : date;
    const button = (accept: boolean, label: string) => {
      flags.push(disabled || (uncertain && decision.accept !== accept));
      return el(
        "button",
        {
          type: "button",
          class: "home-outline",
          "data-call-task-id": task.candidateId,
          "data-call-task-accept": accept,
          "data-call-task-key": `${task.candidateId}:${accept}`,
        },
        uncertain && decision.accept === accept ? "Check task outcome" : label,
      );
    };
    return el(
      "div",
      { class: "home-call-task-controls" },
      el("span", null, due),
      button(true, `Add ${ownerLabel(task.owner)} task`),
      button(false, "Skip"),
    );
  }

  function assignedTaskCard(
    task: Extract<HomeCallFollowup, { kind: "assigned_action" }>,
    flags: boolean[],
  ): HTMLElement {
    const decision = decisions.get(task.candidateId);
    const uncertain = decision?.state === "uncertain";
    return homeWorkCard(el, {
      className: "home-call-task",
      attributes: { "data-call-task": task.candidateId },
      title: taskTitle(task),
      meta: taskSource(task),
      status: uncertain ? "Unconfirmed" : "",
      body: [
        el("p", null, task.description),
        evidence(task),
        uncertain
          ? el(
              "p",
              { class: "home-call-task-error", role: "alert" },
              "Task outcome is unconfirmed. Check the original decision before changing it.",
            )
          : null,
      ],
      actions: taskControls(task, decision, flags),
    });
  }

  function syncRenderedState(expanded: Set<string | undefined>, flags: boolean[], focused: string | null): void {
    for (const node of host.querySelectorAll<HTMLElement>("article")) {
      const details = node.querySelector<HTMLDetailsElement>("details");
      if (expanded.has(node.dataset.callTask || node.dataset.callDraft) && details) details.open = true;
    }
    host.querySelectorAll("[data-call-task-key]").forEach((node, index) => {
      if (flags[index]) node.setAttribute("aria-disabled", "true");
      else node.removeAttribute("aria-disabled");
    });
    if (!focused) return;
    const target =
      [...host.querySelectorAll<HTMLElement>("[data-call-task-key]")].find(
        (node) => node.dataset.callTaskKey === focused,
      ) || document.getElementById("homePrimaryAction");
    target?.focus();
  }

  const render = (): void => {
    if (disposed) return;
    const expanded = new Set(
      [...host.querySelectorAll("details[open]")].map((node) => {
        const article = node.closest<HTMLElement>("article");
        return article?.dataset.callTask || article?.dataset.callDraft;
      }),
    );
    const activeEl = document.activeElement;
    const htmlElCtor = document.defaultView?.HTMLElement ?? (typeof HTMLElement === "function" ? HTMLElement : null);
    const focused =
      host.contains(activeEl) && htmlElCtor && activeEl instanceof htmlElCtor
        ? (activeEl.dataset.callTaskKey ?? null)
        : null;
    const tasks = view.signedOut ? [] : visible();
    const flags: boolean[] = [];
    const unavailable = view.read?.state === "error" || (view.scope === "mine" && !actor);
    host.hidden = false;
    host.setAttribute("aria-busy", String(Boolean(view.busy)));
    const empty =
      view.busy && !tasks.length
        ? el("div", { class: "home-followup-skeleton", role: "status" }, "Loading call follow-ups…")
        : !tasks.length && !unavailable
          ? el("p", { class: "home-empty" }, "No call follow-ups")
          : null;
    paintChangedChildren(host, [
      el("header", { class: "home-panel-head" }, el("h2", null, "Call follow-ups to review")),
      notice ? el("p", { class: "home-call-task-notice", role: "status" }, notice) : null,
      unavailable
        ? el("p", { class: "home-empty", role: "status" }, "Call follow-ups unavailable. Refresh Home to try again.")
        : null,
      empty,
      tasks.map((task) => (task.kind === "email_draft" ? draftCard(task, flags) : assignedTaskCard(task, flags))),
    ]);
    syncRenderedState(expanded, flags, focused);
  };

  async function openDraftButton(draftButton: HTMLElement): Promise<void> {
    if (draftButton.getAttribute("aria-disabled") === "true" || !admitted() || openingDraft !== null) return;
    const draft = visible().find(
      (row): row is Extract<HomeCallFollowup, { kind: "email_draft" }> =>
        row.kind === "email_draft" && row.candidateId === draftButton.dataset.callDraftId,
    );
    if (!draft) return;
    const ticket = generation;
    openingDraft = draft.candidateId;
    notice = "";
    render();
    try {
      if (!(await openReport(draft.sessionId, { signal: lifetime.signal })) && !disposed && ticket === generation) {
        notice = "Open Call Mode on the Mac that recorded this call to review this draft.";
      }
    } catch {
      if (!disposed && ticket === generation) {
        notice = "The call report could not open. Try again on the Mac that recorded this call.";
      }
    } finally {
      if (!disposed && ticket === generation) {
        openingDraft = null;
        render();
      }
    }
  }

  function verifiedTaskReceipt(receipt: unknown, id: string, accept: boolean, owner: string): Record<string, unknown> {
    const already = isRecord(receipt) && (receipt.already === "confirmed" || receipt.already === "skipped");
    if (
      !isRecord(receipt) ||
      receipt.ok !== true ||
      receipt.candidate_id !== id ||
      (receipt.already !== undefined && !already) ||
      !(already || receipt.status === (accept ? "confirmed" : "skipped")) ||
      (accept && !already && (!isText(receipt.ref) || receipt.assignee !== owner))
    ) {
      throw Object.assign(new Error("Task outcome could not be verified"), { code: "unknown_outcome" });
    }
    return receipt;
  }

  async function resolveTaskButton(button: HTMLElement): Promise<void> {
    if (button.getAttribute("aria-disabled") === "true" || !admitted()) return;
    const id = button.dataset.callTaskId;
    if (!id) return;
    const accept = button.dataset.callTaskAccept === "true";
    const prior = decisions.get(id);
    const task = visible().find(
      (row): row is Extract<HomeCallFollowup, { kind: "assigned_action" }> =>
        row.kind === "assigned_action" && row.candidateId === id,
    );
    if (
      !task ||
      prior?.state === "submitting" ||
      prior?.state === "resolved" ||
      (prior?.state === "uncertain" && prior.accept !== accept)
    ) {
      return;
    }
    const ticket = generation;
    const binding = actor;
    const stale = () => disposed || ticket !== generation || actor !== binding;
    decisions.set(id, { state: "submitting", accept, task });
    notice = "";
    noticeFresh = false;
    render();
    try {
      if (!commands) {
        const { createRetainedCommands } = await import("./retained-commands.ts");
        if (stale()) return;
        commands ||= createRetainedCommands<string | null>({ scope: () => actor });
      }
      const result = await commands.send(id, { candidate_id: id, accept }, async (request) =>
        verifiedTaskReceipt(await client.resolvePostCallCandidate(request), id, accept, task.owner),
      );
      if (stale()) return;
      decisions.set(id, { state: "resolved", accept, task });
      notice =
        isRecord(result) && result.already
          ? "This proposal was already resolved. Refreshing Home."
          : accept
            ? "Task added"
            : "Task skipped";
      noticeFresh = true;
      render();
      try {
        await onChanged();
      } finally {
        noticeFresh = false;
      }
    } catch {
      if (stale()) return;
      decisions.set(id, { state: "uncertain", accept, task });
      render();
      await onChanged();
    }
  }

  const decide = async (event: Event): Promise<void> => {
    const elCtor = document.defaultView?.Element ?? (typeof Element === "function" ? Element : null);
    const target = elCtor && event.target instanceof elCtor ? event.target : null;
    if (!target) return;
    const draftButton = target.closest<HTMLElement>("[data-call-draft-id]");
    if (draftButton) {
      await openDraftButton(draftButton);
      return;
    }
    const button = target.closest<HTMLElement>("[data-call-task-id]");
    if (button) await resolveTaskButton(button);
  };

  const minute = mountLocalTicker({
    document,
    intervalMs: 60_000,
    tick: () => {
      for (const node of host.querySelectorAll<HTMLTimeElement>(".home-call-source time")) {
        node.textContent = relativeAge(node.dateTime);
        node.title = sourceTime(node.dateTime);
      }
    },
  });

  const retire = () => {
    minute.dispose();
    lifetime.abort();
    disposed = true;
    generation++;
    decisions.clear();
    host.replaceChildren();
    host.hidden = true;
  };

  host.addEventListener("click", decide);
  document.defaultView?.addEventListener("doctorcre-session-invalidated", retire);
  return {
    update(next: HomeCallTasksView) {
      if (disposed) return;
      if (next.signedOut || (actor && isText(next.actor) && actor !== next.actor)) {
        retire();
        return;
      }
      actor = next.actor || actor;
      view = next;
      if (view.read?.state === "read" && !noticeFresh) notice = "";
      render();
    },
    dispose() {
      retire();
      host.removeEventListener("click", decide);
      document.defaultView?.removeEventListener("doctorcre-session-invalidated", retire);
    },
  };
}
