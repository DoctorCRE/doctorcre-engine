import { dom } from "../dom.ts";
import { dealsSaveToEngine } from "./boot-mode.ts";
import { privateSession, READ_ONLY_REASON, sessionFetch } from "./private-session.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const canFocus = (node: Element | null | undefined): node is HTMLElement =>
  isRecord(node) && "focus" in node && typeof node.focus === "function";

export const sharedNotesOn = (doc = document) =>
  dealsSaveToEngine(doc) && doc.documentElement.hasAttribute("data-home-today-from-engine");

export const sharedNoteForm = (doc: Document, readOnly: boolean) => {
  const { el } = dom(doc);
  if (readOnly) return el("p", { class: "record-note" }, READ_ONLY_REASON);
  return el(
    "form",
    { class: "activity-note" },
    el(
      "label",
      null,
      el("span", { "data-activity-label": "" }, "Note"),
      " ",
      el("textarea", { name: "text", rows: "2", maxlength: "10000", required: "" }),
    ),
    " ",
    el("button", { class: "btn", type: "submit" }, "Add note"),
    el("p", { role: "status" }),
  );
};

function noteText(form: HTMLFormElement): HTMLTextAreaElement {
  const field = form.querySelector<HTMLTextAreaElement>('textarea[name="text"]');
  if (!field) throw new Error("Missing shared note text");
  return field;
}

function noteStatus(form: HTMLFormElement): HTMLElement {
  const status = form.querySelector<HTMLElement>('[role="status"]');
  if (!status) throw new Error("Missing shared note status");
  return status;
}

type NoteTarget = { kind: string; id: unknown };
type NoteAttempt = { summary: string; kind: string; addressed: boolean; key: string; partner?: string };

export function createSharedNote(
  target: NoteTarget,
  actor: string | null,
  onSaved: () => void,
  { callPartyId }: { callPartyId?: string | undefined } = {},
) {
  let value = "",
    typedAt: number | null = null,
    confirmedPrefix: string | null = null,
    attempt: NoteAttempt | null = null,
    saving = false,
    message = "";
  const forms = new Map<HTMLFormElement, HTMLButtonElement>();
  const other = actor === "joe" ? "Dell" : actor === "dell" ? "Joe" : null;
  async function addressedPartner(): Promise<string> {
    const response = await sessionFetch("/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", {
      signal: AbortSignal.timeout(10_000),
    });
    const body: unknown = await response.json();
    const cover = isRecord(body) && isRecord(body.cover) ? body.cover : undefined;
    const userId = cover?.user_id;
    if (!response.ok || typeof userId !== "string" || !UUID.test(userId))
      throw Error(`Couldn’t find ${other}. Try again.`);
    return userId;
  }

  async function saveActivity(kind: string, summary: string, addressed: boolean) {
    const session = await privateSession()?.verify({ fresh: true });
    if (!session || session.actor.slug !== actor) throw Error(`Sign in again to save this ${kind}.`);
    if (attempt?.summary !== summary || attempt.kind !== kind || attempt.addressed !== addressed)
      attempt = { summary, kind, addressed, key: crypto.randomUUID() };
    if (addressed && !attempt.partner) attempt.partner = await addressedPartner();
    const filing =
      kind === "call"
        ? { about: [{ party_id: callPartyId }] }
        : {
            target,
            ...(attempt.partner && { addressed_partner_id: attempt.partner }),
          };
    const response = await sessionFetch("/api/engine/activities", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ kind, summary, idempotency_key: attempt.key, ...filing }),
    });
    const receipt: unknown = await response.json();
    const saved = isRecord(receipt) ? receipt : {};
    return (
      response.ok &&
      UUID.test(String(saved.activity_id ?? "")) &&
      (!addressed || UUID.test(String(saved.partner_ask_id ?? "")))
    );
  }

  function paint() {
    for (const [mounted, picker] of forms) {
      if (!mounted.isConnected) {
        forms.delete(mounted);
        continue;
      }
      picker.hidden = true;
      const text = noteText(mounted);
      text.value = value;
      text.disabled = saving;
      const button = mounted.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (button) button.disabled = saving;
      const label = mounted.querySelector("[data-activity-label]");
      if (label) {
        const call = mounted.dataset.activityKind === "call";
        label.textContent = call ? "Call summary" : "Note";
        // A labelled note form always carries its submit button.
        (button as HTMLButtonElement).textContent = call ? "Log a call" : "Add note";
      }
      noteStatus(mounted).textContent = message;
    }
  }

  function open(form: HTMLFormElement, kind: string) {
    if (saving || kind === (form.dataset.activityKind ?? "note")) return;
    form.dataset.activityKind = kind;
    typedAt = null;
    confirmedPrefix = null;
    message = "";
    paint();
  }

  function mount(form: HTMLFormElement | null | undefined) {
    if (!form || form.dataset.sharedNote) return;
    form.dataset.sharedNote = "true";
    const field = noteText(form);
    const status = noteStatus(form);
    const mention = form.ownerDocument.createElement("button");
    mention.type = "button";
    mention.className = "btn";
    mention.hidden = true;
    mention.textContent = `Ask ${other}`;
    status.before(mention);
    forms.set(form, mention);

    paint();
    field.addEventListener("beforeinput", () => {
      if (confirmedPrefix && (field.selectionStart ?? 0) < confirmedPrefix.length) {
        confirmedPrefix = null;
        message = "";
        status.textContent = "";
      }
    });
    field.addEventListener("input", (event) => {
      value = field.value;
      if (form.dataset.activityKind === "call") return;
      if (confirmedPrefix && (!value.startsWith(confirmedPrefix) || /^\w/.test(value.slice(confirmedPrefix.length)))) {
        confirmedPrefix = null;
        message = "";
        status.textContent = "";
      }
      for (const [mounted, picker] of forms) {
        if (mounted !== form) {
          picker.hidden = true;
          noteText(mounted).value = value;
          noteStatus(mounted).textContent = message;
        }
      }
      const end = field.selectionStart ?? 0;
      const inputType = "inputType" in event ? event.inputType : undefined;
      const data = "data" in event ? event.data : undefined;
      if (inputType === "insertText" && data === "@" && (end === 1 || /\s/.test(String(value[end - 2]))))
        typedAt = end - 1;
      else if (
        typedAt !== null &&
        (inputType !== "insertText" ||
          !other ||
          !`@${other.toLowerCase()}`.startsWith(value.slice(typedAt, end).toLowerCase()))
      )
        typedAt = null;
      mention.hidden =
        !other ||
        typedAt === null ||
        value.slice(typedAt, end).toLowerCase() !== `@${other.toLowerCase()}` ||
        /^\w/.test(value.slice(end));
    });
    mention.addEventListener("click", () => {
      if (mention.hidden) return;
      const end = (typedAt ?? 0) + (other ?? "").length + 1;
      confirmedPrefix = value.slice(0, end);
      typedAt = null;
      mention.hidden = true;
      message = `${other} will get this ask.`;
      status.textContent = message;
      field.focus();
      field.setSelectionRange(end, end);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const summary = value.trim();
      if (!summary || saving) return;
      const kind = form.dataset.activityKind === "call" ? "call" : "note";
      const activityName = kind === "call" ? "Call" : "Note";
      const addressed = kind === "note" && confirmedPrefix !== null;
      saving = true;
      typedAt = null;
      message = `Saving ${kind}…`;
      paint();
      try {
        if (!(await saveActivity(kind, summary, addressed)))
          throw Error(`${activityName} couldn’t be confirmed. Retry to check the save.`);
        value = "";
        confirmedPrefix = null;
        attempt = null;
        delete form.dataset.activityKind;
        message = addressed ? `Note saved. ${other} has the ask.` : `${activityName} saved.`;
        onSaved();
      } catch (error) {
        message =
          error instanceof Error ? error.message : `${activityName} couldn’t be confirmed. Retry to check the save.`;
      } finally {
        saving = false;
        paint();
        if (field.isConnected && form.ownerDocument.activeElement === form.ownerDocument.body) field.focus();
      }
    });
  }
  function preserve(root: ParentNode | null | undefined) {
    const form = root?.querySelector<HTMLFormElement>("form.activity-note[data-shared-note]");
    if (!form || !forms.has(form)) return null;
    const focused = form.ownerDocument.activeElement;
    const active = form.contains(focused) ? focused : null;
    return (slot: Element) => {
      slot.replaceWith(form);
      if (canFocus(active)) active.focus({ preventScroll: true });
    };
  }
  return { mount, open, preserve, unmount: () => forms.clear() };
}

export type SharedNote = ReturnType<typeof createSharedNote>;
