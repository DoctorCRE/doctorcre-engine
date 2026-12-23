import type { AttributedDraft } from "../../../../shared/doc.ts";
import { type Child, dom } from "../dom.ts";
import { emailSubject } from "../home/email-subject.ts";
import { readWithDeadline } from "./current-read.ts";
import { sessionFetch as defaultSessionFetch, type SessionFetch } from "./private-session.ts";

export type ReplyDraft = {
  draft_id: string;
  status: string;
  subject: string;
  body: string;
  version: number;
  to?: string | null;
  cc?: string | null;
  managed_sender?: { state?: string } | null;
  attachments: readonly { document_id: string; name?: string }[];
};

type ReplyAttempt = AttributedDraft & { action: string; idempotency_key: string };

type ReadOverviewJsonPorts = {
  sessionFetch?: SessionFetch | undefined;
};

export type ReplySteeringUpdate = {
  target: { kind: "reply"; draft_id: string; version: number };
  liveVersion: string;
  text: AttributedDraft;
  owner: HTMLFormElement;
  disabled: boolean;
  apply: (next: AttributedDraft) => void;
  undo: (() => void) | undefined;
};

export type DealReplySteeringHandle = {
  update(props: ReplySteeringUpdate): void;
  dispose(): void;
};

type OverviewCorrespondenceRow =
  | { kind: "email"; activity_id: string; subject?: string | null | undefined }
  | { kind: string; activity_id?: string | null | undefined };

type EmailCorrespondenceRow = Extract<OverviewCorrespondenceRow, { kind: "email" }>;

type StageOverviewReplyPorts = {
  document: Document;
  getPanelDeal: () => string | null;
  mountDealReplySteering: (host: HTMLElement) => DealReplySteeringHandle;
  sessionFetch?: SessionFetch | undefined;
};

type OpenUnansweredEmailPorts = {
  document: Document;
  getPanelDeal: () => string | null;
  getCorrespondence: () => readonly OverviewCorrespondenceRow[] | null | undefined;
  openDealOverlay: (id: string, title: string | null | undefined, ...body: Child[]) => HTMLDialogElement;
  emailConversation: (read: unknown) => readonly { id: string; paragraphs: readonly string[] }[];
  loadDealAsk: () => Promise<unknown>;
  mountDealReplySteering: (host: HTMLElement) => DealReplySteeringHandle;
  sessionFetch?: SessionFetch | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const readField = (value: unknown, key: string): unknown => (isRecord(value) ? Reflect.get(value, key) : undefined);

function requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const child = root.querySelector<T>(selector);
  if (!child) throw new TypeError(`Missing ${selector}`);
  return child;
}

function submitButton(document: Document, event: SubmitEvent): HTMLButtonElement | null {
  const Button =
    document.defaultView?.HTMLButtonElement ??
    (typeof HTMLButtonElement === "function" ? HTMLButtonElement : undefined);
  return Button && event.submitter instanceof Button ? event.submitter : null;
}

function replyRequestBody(
  attempt: ReplyAttempt,
  draft: ReplyDraft,
  version: number,
  editing: boolean,
): Record<string, unknown> {
  const { action: _, ...text } = attempt;
  return {
    ...text,
    version,
    ...(!editing && {
      delivery_contract: "managed",
      to: draft.to,
      cc: draft.cc,
      document_ids: draft.attachments.map((file) => file.document_id),
    }),
  };
}

function confirmedReplyVersion(
  result: unknown,
  draftId: string,
  editing: boolean,
  currentVersion: number,
): number | null {
  const savedVersion = readField(result, "version");
  if (
    readField(result, "draft_id") !== draftId ||
    readField(result, "status") !== (editing ? "pending" : "approved") ||
    typeof savedVersion !== "number" ||
    !Number.isSafeInteger(savedVersion) ||
    savedVersion < currentVersion
  )
    return null;
  return savedVersion;
}

export function readOverviewJson(
  path: string,
  signal: AbortSignal,
  ports: ReadOverviewJsonPorts = {},
): Promise<unknown> {
  const fetchJson = ports.sessionFetch ?? defaultSessionFetch;
  return readWithDeadline(
    async (current): Promise<unknown> => {
      const response = await fetchJson(path, { signal: current });
      if (!response.ok) throw Error("Read unavailable");
      const body: unknown = await response.json();
      return body;
    },
    { signal },
  );
}

export function replyDraft(draft: unknown, draftId: string | null): ReplyDraft | null {
  if (
    !isRecord(draft) ||
    draft.draft_id !== draftId ||
    draft.status !== "pending" ||
    typeof draft.subject !== "string" ||
    typeof draft.body !== "string" ||
    !Number.isSafeInteger(draft.version) ||
    !Array.isArray(draft.attachments) ||
    !draft.attachments.every((file: unknown) => typeof readField(file, "document_id") === "string")
  )
    return null;
  // The checks above prove every field the reply editor reads.
  return draft as ReplyDraft;
}

export async function openUnansweredEmail(
  activityId: string,
  draftId: string | null,
  ports: OpenUnansweredEmailPorts,
): Promise<void> {
  const deal = ports.getPanelDeal();
  if (!deal) return;
  const { el, fragment } = dom(ports.document);
  const status = el("p", { role: "status" }, "Loading the email and reply…");
  const dialog = ports.openDealOverlay("dealUnansweredDialog", "Email unanswered", status);
  const body = requiredChild(dialog, ".dialog-body");
  const controller = new AbortController();
  dialog.addEventListener("close", () => controller.abort(), { once: true });
  const path = draftId && `/api/engine/reply-drafts/${encodeURIComponent(draftId)}`;
  const readPorts: ReadOverviewJsonPorts = { sessionFetch: ports.sessionFetch };
  const [messageRead, draftRead] = await Promise.allSettled([
    readOverviewJson(
      `/api/engine/deals/${encodeURIComponent(deal)}/emails/${encodeURIComponent(activityId)}`,
      controller.signal,
      readPorts,
    ),
    path && readOverviewJson(path, controller.signal, readPorts),
  ]);
  if (!dialog.open || !dialog.isConnected) return;
  const mail = messageRead.status === "fulfilled" ? messageRead.value : null;
  const draft = draftRead.status === "fulfilled" ? draftRead.value : null;
  const message = ports.emailConversation(mail).find(({ id }) => id === activityId);
  const source = readField(draft, "source_activity");
  const sameSource = (readField(source, "activity_id") ?? readField(source, "id")) === activityId;
  const sourceText = (key: string) => {
    const value = sameSource ? readField(source, key) : undefined;
    return typeof value === "string" ? value : "";
  };
  const text = message?.paragraphs.join("\n\n") || sourceText("body");
  if (!text) {
    status.textContent = "The email could not be opened from your mailbox.";
    return;
  }
  const subject =
    sourceText("subject") ||
    ports
      .getCorrespondence()
      ?.find((row): row is EmailCorrespondenceRow => row.activity_id === activityId && row.kind === "email")?.subject ||
    "";
  body.replaceChildren(
    fragment([
      el(
        "section",
        { class: "deal-unanswered-source", "aria-label": "Original email" },
        el("h3", null, emailSubject(subject)),
        el("p", { class: "deal-source-copy" }, text),
      ),
      status,
    ]),
  );
  const editable = path && sameSource ? replyDraft(draft, draftId) : null;
  if (!path || !editable) {
    status.textContent = "No editable reply draft is available in your mailbox.";
    return;
  }
  status.textContent = "";
  await ports.loadDealAsk();
  if (dialog.open && dialog.isConnected && ports.getPanelDeal() === deal) {
    stageOverviewReply(dialog, body, status, path, editable, {
      document: ports.document,
      getPanelDeal: ports.getPanelDeal,
      mountDealReplySteering: ports.mountDealReplySteering,
      sessionFetch: ports.sessionFetch,
    });
  }
}

export function stageOverviewReply(
  dialog: HTMLDialogElement,
  body: Element,
  status: HTMLElement,
  path: string,
  draft: ReplyDraft,
  ports: StageOverviewReplyPorts,
): void {
  const { el } = dom(ports.document);
  const fetchJson = ports.sessionFetch ?? defaultSessionFetch;
  const subject = el("input", { name: "subject", value: draft.subject, required: "", maxlength: 998 });
  const reply = el("textarea", { name: "body", required: "", rows: 6, maxlength: 20000 });
  reply.value = draft.body;
  const summary = el("div", null, el("h4", null, draft.subject), el("p", { class: "deal-source-copy" }, draft.body));
  const fields = el("div", { hidden: "" }, el("label", null, "Subject", subject), el("label", null, "Reply", reply));
  const edit = el("button", { class: "btn btn-quiet", type: "button" }, "Edit");
  const save = el(
    "button",
    { class: "btn btn-quiet", type: "submit", value: "edit", hidden: "", disabled: "" },
    "Save draft",
  );
  const canSend = !!(draft.to && draft.cc && draft.managed_sender?.state === "ready");
  const send = el(
    "button",
    { class: "btn", type: "submit", value: "submission", disabled: canSend ? null : "" },
    "Send",
  );
  const steeringHost = el("div", null);
  const form = el(
    "form",
    { class: "deal-overview-reply" },
    el("h3", null, "Reply draft"),
    draft.to ? el("p", null, `To ${draft.to}${draft.cc ? ` · Cc ${draft.cc}` : ""}`) : "",
    draft.attachments.length
      ? el("p", null, `Attachments · ${draft.attachments.map((file) => file.name).join(", ")}`)
      : "",
    summary,
    fields,
    steeringHost,
    el("div", { class: "dialog-actions" }, edit, save, send),
  );
  function enterEdit() {
    fields.hidden = false;
    summary.hidden = true;
    edit.hidden = true;
    save.hidden = save.disabled = false;
  }
  edit.addEventListener("click", () => {
    enterEdit();
    reply.focus();
  });
  if (send.disabled)
    status.textContent = "This reply cannot be sent until its recipients and Outlook sender are available.";
  let version = draft.version,
    attempt: ReplyAttempt | undefined,
    previous: AttributedDraft | undefined,
    rewrite_id: string | null = null,
    busy = false;
  const deal = ports.getPanelDeal();
  const steering = ports.mountDealReplySteering(steeringHost);
  dialog.addEventListener("close", steering.dispose, { once: true });
  const textInEditor = (): AttributedDraft => ({ subject: subject.value, body: reply.value, rewrite_id });
  function showRewrite(next: AttributedDraft) {
    if (!dialog.open || !form.isConnected || ports.getPanelDeal() !== deal) return;
    enterEdit();
    subject.value = next.subject;
    reply.value = next.body;
    rewrite_id = next.rewrite_id;
    attempt = undefined;
    updateSteering();
  }
  function updateSteering() {
    if (!dialog.open || !form.isConnected) return;
    steering.update({
      target: { kind: "reply", draft_id: draft.draft_id, version },
      liveVersion: String(version),
      owner: form,
      text: textInEditor(),
      disabled: busy,
      apply: (next) => {
        previous = textInEditor();
        showRewrite(next);
      },
      undo:
        previous &&
        (() => {
          const restore = previous;
          previous = undefined;
          if (restore) showRewrite(restore);
        }),
    });
  }
  for (const control of [subject, reply])
    control.addEventListener("input", () => {
      previous = undefined;
      updateSteering();
    });
  const disable = (disabled: boolean) => {
    busy = disabled;
    edit.disabled = subject.disabled = reply.disabled = busy;
    save.disabled = busy || Boolean(save.hidden);
    send.disabled = busy || !canSend;
    updateSteering();
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitter = submitButton(ports.document, event);
    const action = submitter?.value;
    if ((action !== "edit" && action !== "submission") || submitter?.disabled) return;
    const editing = action === "edit";
    const subjectText = subject.value.trim(),
      replyText = reply.value;
    if (!subjectText || !replyText.trim()) {
      status.textContent = "Enter a subject and a reply before sending.";
      return;
    }
    if (
      attempt?.action !== action ||
      attempt.subject !== subjectText ||
      attempt.body !== replyText ||
      attempt.rewrite_id !== rewrite_id
    )
      attempt = { action, idempotency_key: crypto.randomUUID(), subject: subjectText, body: replyText, rewrite_id };
    disable(true);
    status.textContent = editing ? "Saving draft…" : "Submitting reply…";
    try {
      const response = await fetchJson(`${path}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(replyRequestBody(attempt, draft, version, editing)),
      });
      if (response.status === 409) {
        status.textContent = "This draft changed. Close and reopen the email to review the current draft.";
        return;
      }
      if (!response.ok) throw Error("Reply submission was not confirmed");
      const savedVersion = confirmedReplyVersion(await response.json(), draft.draft_id, editing, version);
      if (savedVersion === null) throw Error("Reply receipt was not confirmed");
      if (editing) {
        version = savedVersion;
        rewrite_id = null;
        previous = undefined;
        attempt = undefined;
        status.textContent = "Draft saved.";
        disable(false);
      } else status.textContent = "Reply submitted. Delivery is pending.";
    } catch {
      status.textContent = editing
        ? "Could not confirm the draft save. Try again."
        : "Could not confirm the reply. Try again.";
      disable(false);
    }
  });
  body.insertBefore(form, status);
  updateSteering();
}
