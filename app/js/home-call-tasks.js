import { domElements, domChildren as childNodes, paintChangedChildren } from "./navigation.js";
import { mountLocalTicker } from './ui-visibility-poll.generated.js';
import { toDay } from './calendar-model.js';
import { relativeAge, sourceTime } from './ui-email-source-line.generated.js';

const text = value => typeof value === 'string' && value.trim().length > 0;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
export function homeWorkCard(el, { title, meta, status, body, actions, className, attributes }) {
  const content = childNodes(body);
  return el("article", { class: `work-card work-card--stack ${className}`, ...attributes },
    el("h3", { class: "work-card-title" }, title),
    el("div", { class: "work-card-meta" }, meta),
    status ? el("span", { class: "work-card-status" }, status) : null,
    content.length ? el("div", { class: "work-card-body" }, content) : null,
    actions ? el("div", { class: "work-card-actions" }, actions) : null,
  );
}

const owners = new Map([['joe', 'Joe'], ['dell', 'Dell']]);
const ownerLabel = owner => owners.get(owner);
const malformed = () => Object.assign(new Error('Call follow-ups unavailable'), { code: 'malformed_response' });

export async function readHomeCallFollowups(client, { signal } = {}) {
  const payload = await client.getPostCallFollowups({ signal });
  if (!record(payload) || payload.schema_version !== 'post-call-followups.v1' || payload.send !== false
    || !Array.isArray(payload.candidates) || payload.candidates.length > 1000) throw malformed();
  const ids = new Set(), tasks = [];
  for (const row of payload.candidates) {
    if (!record(row) || !text(row.id) || ids.has(row.id) || !['assigned_action', 'email_draft'].includes(row.kind)
      || !text(row.session_id) || !text(row.deal_id) || !text(row.deal_name) || !record(row.payload)
      || !(row.contact_name == null || text(row.contact_name))
      || row.payload.deal_id !== row.deal_id || !text(row.created_at) || !Number.isFinite(Date.parse(row.created_at))
      || !(row.evidence_quote === null || typeof row.evidence_quote === 'string')) throw malformed();
    if (row.source_call_started_at != null && (!text(row.source_call_started_at) || !Number.isFinite(Date.parse(row.source_call_started_at)))
      || row.source_call_label_key != null && row.source_call_label_key !== row.session_id) throw malformed();
    const source = row.source_call_started_at && row.source_call_label_key
      ? { sourceCallStartedAt: row.source_call_started_at, sourceCallLabelKey: row.source_call_label_key } : {};
    ids.add(row.id);
    const p = row.payload;
    if (row.kind === 'email_draft') {
      if (!text(p.recipient_party_id) || !text(p.recipient_ref) || !text(p.subject) || !/^[a-f0-9]{64}$/.test(p.body_sha256)) throw malformed();
      tasks.push({ ...source, kind: 'email_draft', candidateId: row.id, sessionId: row.session_id, dealId: row.deal_id,
        dealName: row.deal_name, ...(row.contact_name ? { contactName: row.contact_name } : {}), createdAt: row.created_at, subject: p.subject, recipientRef: p.recipient_ref, evidence: row.evidence_quote || '' });
      continue;
    }
    if (!ownerLabel(p.assignee) || !text(p.action)
      || !(p.due_on === null || typeof p.due_on === 'string' && toDay(p.due_on) === p.due_on)) throw malformed();
    tasks.push({ ...source, kind: 'assigned_action', candidateId: row.id, sessionId: row.session_id, dealId: row.deal_id, dealName: row.deal_name,
      ...(row.contact_name ? { contactName: row.contact_name } : {}), createdAt: row.created_at, owner: p.assignee, description: p.action, dueOn: p.due_on, evidence: row.evidence_quote || '' });
  }
  return tasks;
}

export function mountHomeCallTasks({ document, client, host, onChanged, openReport }) {
  const { el } = domElements(document);
  let view = {},
    actor = null,
    generation = 0,
    disposed = false,
    notice = "",
    noticeFresh = false,
    openingDraft = null;
  const decisions = new Map();
  const lifetime = new AbortController();
  let commands;
  const admitted = () => !disposed && !view.signedOut && !view.busy && view.read?.state === 'read' && text(actor);
  const visible = () => {
    const tasks = new Map((view.tasks || []).map(task => [task.candidateId, task]));
    for (const [id, decision] of decisions) if (decision.state === 'uncertain' || decision.state === 'submitting') tasks.set(id, decision.task);
    return [...tasks.values()].filter(task => view.scope !== 'mine' || task.owner === actor);
  };
  function taskSource(task) {
    if (!task.sourceCallStartedAt) return el("p", { class: "home-call-source" }, "Source call unavailable");
    const time = sourceTime(task.sourceCallStartedAt);
    return el("p", { class: "home-call-source", "data-source-call": task.sourceCallLabelKey },
      `From the pipeline call · ${time}, `,
      el("time", { datetime: task.sourceCallStartedAt, title: time }, relativeAge(task.sourceCallStartedAt)),
    );
  }

  function taskTitle(task) {
    return el("a", {
        class: task.contactName ? "home-call-contact" : null,
        href: `/deals?deal=${encodeURIComponent(task.dealId)}`,
      },
      task.contactName ? el("span", null, `${task.contactName} · ${task.dealName}`) : task.dealName,
    );
  }

  const evidence = (task) =>
    task.evidence ? el("details", null, el("summary", null, "What was said"), el("p", null, task.evidence)) : null;

  function draftCard(task, flags) {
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
      actions: el("div", { class: "home-call-task-controls" },
        el("button", {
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

  function taskControls(task, decision, flags) {
    const disabled = !admitted() || ["submitting", "resolved"].includes(decision?.state);
    const uncertain = decision?.state === "uncertain";
    const date = task.dueOn
      ? new Date(`${task.dueOn}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })
      : "No due date";
    const due = task.dueOn ? ["Due ", el("time", { datetime: task.dueOn }, date)] : date;
    const button = (accept, label) => {
      flags.push(disabled || (uncertain && decision.accept !== accept));
      return el("button", {
          type: "button",
          class: "home-outline",
          "data-call-task-id": task.candidateId,
          "data-call-task-accept": accept,
          "data-call-task-key": `${task.candidateId}:${accept}`,
        },
        uncertain && decision.accept === accept ? "Check task outcome" : label,
      );
    };
    return el("div", { class: "home-call-task-controls" },
      el("span", null, due),
      button(true, `Add ${ownerLabel(task.owner)} task`),
      button(false, "Skip"),
    );
  }

  function assignedTaskCard(task, flags) {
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
          ? el("p", { class: "home-call-task-error", role: "alert" },
              "Task outcome is unconfirmed. Check the original decision before changing it.",
            )
          : null,
      ],
      actions: taskControls(task, decision, flags),
    });
  }

  const render = () => {
    if (disposed) return;
    const expanded = new Set([...host.querySelectorAll('details[open]')].map(node => node.closest('article')?.dataset.callTask || node.closest('article')?.dataset.callDraft));
    const focused = host.contains(document.activeElement) ? document.activeElement?.dataset.callTaskKey : null;
    const tasks = view.signedOut ? [] : visible(), flags = [];
    const unavailable = view.read?.state === 'error' || view.scope === 'mine' && !actor;
    host.hidden = false;
    host.setAttribute('aria-busy', String(Boolean(view.busy)));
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
        ? el("p", { class: "home-empty", role: "status" },
            "Call follow-ups unavailable. Refresh Home to try again.",
          )
        : null,
      empty,
      tasks.map((task) => (task.kind === "email_draft" ? draftCard(task, flags) : assignedTaskCard(task, flags))),
    ]);
    for (const node of host.querySelectorAll('article')) if (expanded.has(node.dataset.callTask || node.dataset.callDraft) && node.querySelector('details')) node.querySelector('details').open = true;
    host.querySelectorAll('[data-call-task-key]').forEach((node, index) => {
      if (flags[index]) node.setAttribute('aria-disabled', 'true'); else node.removeAttribute('aria-disabled');
    });
    if (focused) ([...host.querySelectorAll('[data-call-task-key]')].find(node => node.dataset.callTaskKey === focused) || document.getElementById('homePrimaryAction'))?.focus();
  };
  const decide = async event => {
    const draftButton = event.target.closest('[data-call-draft-id]');
    if (draftButton) {
      if (draftButton.getAttribute('aria-disabled') === 'true' || !admitted() || openingDraft !== null) return;
      const draft = visible().find(row => row.kind === 'email_draft' && row.candidateId === draftButton.dataset.callDraftId);
      if (!draft) return;
      const ticket = generation;
      openingDraft = draft.candidateId; notice = ''; render();
      try {
        if (!await openReport(draft.sessionId, { signal: lifetime.signal }) && !disposed && ticket === generation) notice = 'Open Call Mode on the Mac that recorded this call to review this draft.';
      } catch {
        if (!disposed && ticket === generation) notice = 'The call report could not open. Try again on the Mac that recorded this call.';
      } finally {
        if (!disposed && ticket === generation) { openingDraft = null; render(); }
      }
      return;
    }
    const button = event.target.closest('[data-call-task-id]');
    if (!button || button.getAttribute('aria-disabled') === 'true' || !admitted()) return;
    const id = button.dataset.callTaskId, accept = button.dataset.callTaskAccept === 'true';
    const prior = decisions.get(id), task = visible().find(row => row.candidateId === id);
    if (!task || prior?.state === 'submitting' || prior?.state === 'resolved' || prior?.state === 'uncertain' && prior.accept !== accept) return;
    const ticket = generation, binding = actor;
    decisions.set(id, { state: 'submitting', accept, task }); notice = ''; noticeFresh = false; render();
    try {
      if (!commands) {
        const { createRetainedCommands } = await import('./ui-retained-commands.generated.js');
        if (disposed || ticket !== generation || actor !== binding) return;
        commands ||= createRetainedCommands({ scope: () => actor });
      }
      const result = await commands.send(id, { candidate_id: id, accept }, async request => {
        const receipt = await client.resolvePostCallCandidate(request);
        const already = ['confirmed', 'skipped'].includes(receipt?.already);
        if (receipt?.ok !== true || receipt.candidate_id !== id
          || receipt.already !== undefined && !already
          || !(already || receipt.status === (accept ? 'confirmed' : 'skipped'))
          || accept && !already && (!text(receipt.ref) || receipt.assignee !== task.owner))
          throw Object.assign(new Error('Task outcome could not be verified'), { code: 'unknown_outcome' });
        return receipt;
      });
      if (disposed || ticket !== generation || actor !== binding) return;
      decisions.set(id, { state: 'resolved', accept, task });
      notice = result.already ? 'This proposal was already resolved. Refreshing Home.' : accept ? 'Task added' : 'Task skipped';
      noticeFresh = true;
      render();
      try { await onChanged(); } finally { noticeFresh = false; }
    } catch {
      if (disposed || ticket !== generation || actor !== binding) return;
      decisions.set(id, { state: 'uncertain', accept, task });
      render();
      await onChanged();
    }
  };
  const minute = mountLocalTicker({ document, intervalMs: 60_000, tick: () => {
    for (const node of host.querySelectorAll('.home-call-source time')) {
      node.textContent = relativeAge(node.dateTime);
      node.title = sourceTime(node.dateTime);
    }
  } });
  const retire = () => {
    minute.dispose();
    lifetime.abort();
    disposed = true;
    generation++;
    decisions.clear();
    host.replaceChildren();
    host.hidden = true;
  };
  host.addEventListener('click', decide);
  document.defaultView?.addEventListener('doctorcre-session-invalidated', retire);
  return {
    update(next) {
      if (disposed) return;
      if (next.signedOut || actor && text(next.actor) && actor !== next.actor) { retire(); return; }
      actor = next.actor || actor; view = next;
      if (view.read?.state === 'read' && !noticeFresh) notice = '';
      render();
    },
    dispose() { retire(); host.removeEventListener('click', decide); document.defaultView?.removeEventListener('doctorcre-session-invalidated', retire); },
  };
}
