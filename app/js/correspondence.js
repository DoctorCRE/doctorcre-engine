import { newestFirst } from './ui-change-receipts.generated.js';
import { sourceTime } from './ui-email-source-line.generated.js';
import { meetingEvidence, unavailableEvidence } from './ui-correspondence-model.generated.js';
export const emailSubject = value => {
  const subject = value?.trim();
  return !subject || /^(?:\(no subject\)|no subject)$/i.test(subject) ? '(No subject)' : subject;
};
export const emailPlaceholderText = value => value.replace(/\(no subject\)/gi, '(No subject)');
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const GROUPS = [
  { key: 'threads', title: 'Email threads', none: 'No email threads', kind: 'thread', label: 'Email' },
  { key: 'meetings', title: 'Meetings', none: 'No meetings', kind: 'meeting', label: 'Meeting' },
];

function evidenceGroup({ key, title, none, kind, label }, state) {
  if (state.state === 'refused') return `<div class="evidence-group" data-evidence-group="${key}" data-state="refused"><h4>${title} unavailable</h4><a href="/auth/login">Sign in</a></div>`;
  if (state.state === 'loading') return `<div class="evidence-group" data-evidence-group="${key}" data-state="loading"><h4>${title} loading…</h4></div>`;
  if (state.state !== 'ready') return `<div class="evidence-group" data-evidence-group="${key}" data-state="${esc(state.state)}"><h4>${title} unavailable</h4><button class="btn" type="button" data-refresh-detail>Refresh deal</button></div>`;
  if (!state.items?.length) return `<div class="evidence-group" data-evidence-group="${key}"><h4>${title}</h4><p>${none}</p></div>`;
  return `<div class="evidence-group" data-evidence-group="${key}"><h4>${title}</h4><ol class="evidence-timeline">${state.items.map(item => `<li class="evidence-item" data-kind="${kind}"><details><summary><span>${esc(item.title)}</span><time datetime="${esc(item.when)}">${esc(sourceTime(item.when))}</time></summary><p>${label}</p></details></li>`).join('')}</ol></div>`;
}
export function renderEvidence(view = {}) {
  const groups = GROUPS.filter(group => view[group.key]?.state);
  return groups.length ? `<section class="correspondence-evidence" aria-label="Evidence"><h3>Evidence</h3>${groups.map(group => evidenceGroup(group, view[group.key])).join('')}</section>` : '';
}
export async function loadEvidence(detail = {}) {
  const meetings = meetingEvidence(detail.activities);
  if (!Array.isArray(detail.email_threads)) return { threads: unavailableEvidence(), meetings };
  const items = newestFirst(detail.email_threads.map(row => ({ title: emailSubject(row.subject), when: row.latest_message_at })), item => item.when);
  return { threads: { state: 'ready', count: items.length, items }, meetings };
}

function evidenceGroupNode(el, { key, title, none, kind, label }, state) {
  if (state.state === 'refused') return el("div", { "class": "evidence-group", "data-evidence-group": key, "data-state": "refused" },
    el("h4", null, title, " unavailable"),
    el("a", { "href": "/auth/login" }, "Sign in"),
  );
  if (state.state === 'loading') return el("div", { "class": "evidence-group", "data-evidence-group": key, "data-state": "loading" }, el("h4", null, title, " loading…"));
  if (state.state !== 'ready') return el("div", { "class": "evidence-group", "data-evidence-group": key, "data-state": state.state },
    el("h4", null, title, " unavailable"),
    el("button", { "class": "btn", "type": "button", "data-refresh-detail": "" }, "Refresh deal"),
  );
  if (!state.items?.length) return el("div", { "class": "evidence-group", "data-evidence-group": key }, el("h4", null, title), el("p", null, none));
  return el("div", { "class": "evidence-group", "data-evidence-group": key },
    el("h4", null, title),
    el("ol", { "class": "evidence-timeline" },
      state.items.map(item => el("li", { "class": "evidence-item", "data-kind": kind },
          el("details", null,
            el("summary", null, el("span", null, item.title), el("time", { "datetime": item.when }, sourceTime(item.when))),
            el("p", null, label),
          ),
        )),
    ),
  );
}
export function evidenceNodes(el, view = {}) {
  const groups = GROUPS.filter(group => view[group.key]?.state);
  return groups.length ? el("section", { "class": "correspondence-evidence", "aria-label": "Evidence" },
    el("h3", null, "Evidence"),
    groups.map(group => evidenceGroupNode(el, group, view[group.key])),
  ) : '';
}
