import { emailPlaceholderText, emailSubject } from "../home/email-subject.ts";
import { newestFirst } from "./change-receipts.ts";
import { meetingEvidence, unavailableEvidence } from "./correspondence-model.ts";
import { sourceTime } from "./email-source-line.ts";

export { emailPlaceholderText, emailSubject };

type EvidenceItem = { title: string; when: string };
type EvidenceState = { state: string; items?: readonly EvidenceItem[] | null | undefined };
type EvidenceView = { threads?: EvidenceState | undefined; meetings?: EvidenceState | undefined };
type EvidenceGroup = { key: keyof EvidenceView; title: string; none: string; kind: string; label: string };
type NodeFactory<TNode> = (
  tag: string,
  attributes: Record<string, string> | null,
  ...children: (TNode | string | null | (TNode | string)[])[]
) => TNode;

const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
const GROUPS: readonly EvidenceGroup[] = [
  { key: "threads", title: "Email threads", none: "No email threads", kind: "thread", label: "Email" },
  { key: "meetings", title: "Meetings", none: "No meetings", kind: "meeting", label: "Meeting" },
];

function evidenceItem({ kind, label }: EvidenceGroup, item: EvidenceItem) {
  return `<li class="evidence-item" data-kind="${kind}"><details><summary><span>${esc(item.title)}</span><time datetime="${esc(item.when)}">${esc(sourceTime(item.when))}</time></summary><p>${label}</p></details></li>`;
}

function evidenceGroup(group: EvidenceGroup, state: EvidenceState) {
  const { key, title, none } = group;
  if (state.state === "refused")
    return `<div class="evidence-group" data-evidence-group="${key}" data-state="refused"><h4>${title} unavailable</h4><a href="/auth/login">Sign in</a></div>`;
  if (state.state === "loading")
    return `<div class="evidence-group" data-evidence-group="${key}" data-state="loading"><h4>${title} loading…</h4></div>`;
  if (state.state !== "ready")
    return `<div class="evidence-group" data-evidence-group="${key}" data-state="${esc(state.state)}"><h4>${title} unavailable</h4><button class="btn" type="button" data-refresh-detail>Refresh deal</button></div>`;
  if (!state.items?.length)
    return `<div class="evidence-group" data-evidence-group="${key}"><h4>${title}</h4><p>${none}</p></div>`;
  return `<div class="evidence-group" data-evidence-group="${key}"><h4>${title}</h4><ol class="evidence-timeline">${state.items.map((item) => evidenceItem(group, item)).join("")}</ol></div>`;
}

const shownGroups = (view: EvidenceView) =>
  GROUPS.flatMap((group) => {
    const state = view[group.key];
    return state?.state ? [{ group, state }] : [];
  });

export function renderEvidence(view: EvidenceView = {}): string {
  const groups = shownGroups(view);
  return groups.length
    ? `<section class="correspondence-evidence" aria-label="Evidence"><h3>Evidence</h3>${groups.map(({ group, state }) => evidenceGroup(group, state)).join("")}</section>`
    : "";
}

type EvidenceDetail = {
  activities?: unknown;
  email_threads?: readonly { subject?: string | null; latest_message_at: string }[] | null;
};

export async function loadEvidence(detail: EvidenceDetail = {}) {
  const meetings = meetingEvidence(detail.activities);
  if (!Array.isArray(detail.email_threads)) return { threads: unavailableEvidence(), meetings };
  const items = newestFirst(
    detail.email_threads.map((row) => ({ title: emailSubject(row.subject), when: row.latest_message_at })),
    (item) => item.when,
  );
  return { threads: { state: "ready", count: items.length, items }, meetings };
}

function evidenceGroupNode<TNode>(el: NodeFactory<TNode>, group: EvidenceGroup, state: EvidenceState): TNode {
  const { key, title, none, kind, label } = group;
  if (state.state === "refused")
    return el(
      "div",
      { class: "evidence-group", "data-evidence-group": key, "data-state": "refused" },
      el("h4", null, title, " unavailable"),
      el("a", { href: "/auth/login" }, "Sign in"),
    );
  if (state.state === "loading")
    return el(
      "div",
      { class: "evidence-group", "data-evidence-group": key, "data-state": "loading" },
      el("h4", null, title, " loading…"),
    );
  if (state.state !== "ready")
    return el(
      "div",
      { class: "evidence-group", "data-evidence-group": key, "data-state": state.state },
      el("h4", null, title, " unavailable"),
      el("button", { class: "btn", type: "button", "data-refresh-detail": "" }, "Refresh deal"),
    );
  if (!state.items?.length)
    return el(
      "div",
      { class: "evidence-group", "data-evidence-group": key },
      el("h4", null, title),
      el("p", null, none),
    );
  return el(
    "div",
    { class: "evidence-group", "data-evidence-group": key },
    el("h4", null, title),
    el(
      "ol",
      { class: "evidence-timeline" },
      state.items.map((item) =>
        el(
          "li",
          { class: "evidence-item", "data-kind": kind },
          el(
            "details",
            null,
            el(
              "summary",
              null,
              el("span", null, item.title),
              el("time", { datetime: item.when }, sourceTime(item.when)),
            ),
            el("p", null, label),
          ),
        ),
      ),
    ),
  );
}

export function evidenceNodes<TNode>(el: NodeFactory<TNode>, view: EvidenceView = {}): TNode | "" {
  const groups = shownGroups(view);
  return groups.length
    ? el(
        "section",
        { class: "correspondence-evidence", "aria-label": "Evidence" },
        el("h3", null, "Evidence"),
        groups.map(({ group, state }) => evidenceGroupNode(el, group, state)),
      )
    : "";
}
