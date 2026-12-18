import { dom } from "./dom.ts";
import { type Cadence, cadences, isCadence, repeatMark } from "./repeat-cadence.ts";

export { repeatMark };

const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const version = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const stepPath = "/api/engine/next-steps";

export const repeatDateMessage = "Choose a due date for a repeating step.";
export const repeatOptions =
  '<option value="">Does not repeat</option>' +
  Object.entries(cadences)
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join("");

export function repeatOptionNodes(document: Document) {
  const { el } = dom(document);
  return [
    el("option", { value: "" }, "Does not repeat"),
    ...Object.entries(cadences).map(([value, label]) => el("option", { value }, label)),
  ];
}

type StepFields = { due_on: string | null; repeat_cadence: Cadence | null };
type StepCommand =
  | ({ action: "create"; id?: never; what: string } & StepFields & ({ party_id: string } | { deal_id: string }))
  | ({ action: "changes"; id: string; seen_change_id: number; strict_version: true; what?: string } & StepFields)
  | { action: "end"; id: string; base_version: number; resolution: "done" }
  | { action: "reopen"; id: string; base_version: number };
type StepReceipt = { ok: true; next_step_id: string; replayed: boolean } & (
  | { status: "open" }
  | { status: "done"; change_id: number; successor?: { next_step_id: string } }
  | { status: "saved"; change_id: number }
);

async function request(path: string, init: RequestInit = {}) {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  const response = await sessionFetch(path, { ...init, signal: AbortSignal.timeout(10_000) });
  const body: unknown = await response.json().catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === "AbortError")) {
      console.warn("Could not read the repeating step response.", { status: response.status });
    }
    return null;
  });
  if (!response.ok) throw Object.assign(Error("Step request refused"), { status: response.status, payload: body });
  return body;
}

export async function writeStep({
  id,
  action,
  ...fields
}: StepCommand & { idempotency_key: string }): Promise<StepReceipt> {
  const body = await request(id ? `${stepPath}/${encodeURIComponent(id)}/${action}` : stepPath, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(fields),
  });
  if (!object(body) || !uuid(body.next_step_id) || (id && id !== body.next_step_id))
    throw Error("Could not confirm the step save.");
  const receipt = { ok: true as const, next_step_id: body.next_step_id, replayed: body.replayed === true };
  if (action === "reopen" && body.status === "open") return { ...receipt, status: "open" };
  if (action !== "reopen" && version(body.change_id)) {
    if (action !== "end") return { ...receipt, status: "saved", change_id: body.change_id };
    if (body.status === "done" && "base_version" in fields && body.change_id > fields.base_version) {
      const successor =
        object(body.successor) && uuid(body.successor.next_step_id)
          ? { next_step_id: body.successor.next_step_id }
          : null;
      return { ...receipt, status: "done", change_id: body.change_id, ...(successor && { successor }) };
    }
  }
  throw Error("Could not confirm the step save.");
}

async function readExactPartyStep(id: string, partyId: string) {
  const result = await request(`/api/engine/relationships?contract=relationship-network.v1&step=${id}`);
  const step = object(result) ? result.focused_step : null;
  if (!object(step) || step.id !== id || step.party_id !== partyId) return null;
  if (
    step.status !== "open" ||
    typeof step.what !== "string" ||
    !version(step.change_id) ||
    !(step.due_on === null || typeof step.due_on === "string")
  )
    throw Error("The current step changed.");
  return {
    id,
    what: step.what,
    due_on: step.due_on,
    change_id: step.change_id,
    repeat_cadence: isCadence(step.repeat_cadence) ? step.repeat_cadence : null,
  };
}

function inboxStep(value: unknown) {
  if (
    !object(value) ||
    value.source_type !== "next_action" ||
    value.source_state !== "needs_attention" ||
    !uuid(value.action_id)
  )
    return [];
  const covers: unknown[] = Array.isArray(value.covers) ? value.covers : [];
  return [
    {
      id: value.action_id,
      url: typeof value.open_url === "string" ? URL.parse(value.open_url, location.origin) : null,
      covers: covers.flatMap((cover) =>
        object(cover) && uuid(cover.action_id) && cover.action_id !== value.action_id ? [cover.action_id] : [],
      ),
    },
  ];
}

async function readPartyStep(partyId: string) {
  const inbox = await request("/api/engine/home/inbox");
  if (!object(inbox) || inbox.schema_version !== "home-inbox.v5" || !Array.isArray(inbox.items))
    throw Error("Inbox unavailable.");
  const cards = inbox.items.flatMap(inboxStep);
  const direct = cards.find(
    ({ id, url }) =>
      url?.origin === location.origin &&
      url.searchParams.get("step") === id &&
      ((url.pathname === "/relationships" && url.searchParams.get("node") === `party:${partyId}`) ||
        (url.pathname === "/deals" && url.searchParams.get("prospect") === partyId)),
  );
  if (direct) {
    const step = await readExactPartyStep(direct.id, partyId);
    if (!step) throw Error("The current step changed.");
    return step;
  }
  // A grouped meeting reminder only links to its first record.
  const covered = new Set(cards.flatMap((card) => card.covers));
  const steps = await Promise.all([...covered].map((id) => readExactPartyStep(id, partyId)));
  const step = steps.find(Boolean);
  if (!step && inbox.truncated !== false) throw Error("Current step could not be checked.");
  return step ?? null;
}

export function mountPartyStep(host: HTMLElement, partyId: string, dateLabel: (value: string) => string | null) {
  if (!uuid(partyId)) return;
  host.dataset.partyStep = partyId;
  const { el } = dom(host.ownerDocument);
  const description = el("span", null);
  const time = el("time", null);
  const mark = el("small", null);
  const summary = el("p", { "data-step-summary": "", hidden: "" }, description, " ", time, " ", mark);
  const done = el("button", { class: "btn", type: "button", "data-step-done": "", hidden: "" }, "Done");
  const undoButton = el("button", { class: "btn", type: "button", "data-step-undo": "", hidden: "" }, "Undo");
  const reload = el("button", { class: "btn", type: "button", "data-step-reload": "", hidden: "" }, "Refresh step");
  const instruction = el("textarea", { name: "what", rows: 2, maxlength: 10000, required: "" });
  const date = el("input", { type: "date", name: "date" });
  const cadence = el(
    "select",
    { id: `party-repeat-${partyId}`, name: "cadence" },
    repeatOptionNodes(host.ownerDocument),
  );
  const fields = el(
    "fieldset",
    { class: "party-step-fields" },
    el("label", null, "Your next step", instruction),
    "\n      ",
    el("label", null, "Next date", date),
    "\n      ",
    el("label", { for: cadence.id }, "Repeat"),
    cadence,
  );
  const submit = el("button", { class: "btn", type: "submit" }, "Save next step");
  const form = el("form", null, fields, "\n      ", submit);
  const editorLabel = el("summary", null, "Add step");
  const editor = el("details", { hidden: "" }, editorLabel, "\n      ", form, "\n    ");
  const status = el("p", { role: "status" });
  host.replaceChildren(
    el("h3", null, "Next step"),
    summary,
    "\n    ",
    el("div", null, "\n      ", done, "\n      ", undoButton, "\n      ", reload, "\n    "),
    "\n    ",
    editor,
    status,
  );

  let step: Awaited<ReturnType<typeof readPartyStep>> | undefined;
  let undo: Extract<StepCommand, { action: "reopen" }> | undefined;
  let pending: (StepCommand & { idempotency_key: string }) | undefined;
  let saving = false;

  const display = () => {
    const visible = step !== undefined;
    const formPending = pending?.action === "create" || pending?.action === "changes";
    summary.hidden = !step;
    editor.hidden = !visible;
    editorLabel.textContent = step ? "Edit step" : "Add step";
    fields.disabled = Boolean(pending) || saving;
    submit.disabled = saving || Boolean(pending && !formPending);
    submit.textContent = formPending ? "Check outcome" : "Save next step";
    done.hidden = !step || pending?.action === "reopen";
    done.disabled = saving || Boolean(pending && pending.action !== "end");
    done.textContent = pending?.action === "end" ? "Check outcome" : "Done";
    undoButton.hidden = !undo || Boolean(pending && pending.action !== "reopen");
    undoButton.disabled = saving;
    undoButton.textContent = pending?.action === "reopen" ? "Check outcome" : "Undo";
    reload.hidden = visible || saving || Boolean(pending);
  };

  const refresh = async (message = "") => {
    status.textContent = "Loading step…";
    reload.disabled = true;
    try {
      step = await readPartyStep(partyId);
      if (!host.isConnected) return;
      description.textContent = step?.what ?? "";
      time.dateTime = step?.due_on ?? "";
      const day = step?.due_on && dateLabel(step.due_on);
      time.textContent = day ? `Due ${day}` : "";
      mark.textContent = repeatMark(step?.repeat_cadence);
      instruction.value = step?.what ?? "";
      date.value = step?.due_on ?? "";
      cadence.value = step?.repeat_cadence ?? "";
      editor.open = false;
      status.textContent = message;
    } catch {
      step = undefined;
      status.textContent = "Could not load the current step. Refresh to try again.";
    } finally {
      reload.disabled = false;
      display();
    }
  };

  const save = async (command: StepCommand) => {
    if (saving || !host.isConnected) return;
    const attempt = pending ?? { ...command, idempotency_key: crypto.randomUUID() };
    pending = attempt;
    saving = true;
    display();
    status.textContent = "Saving…";
    try {
      const receipt = await writeStep(attempt);
      undo =
        receipt.status === "done" && receipt.successor
          ? { id: receipt.next_step_id, action: "reopen", base_version: receipt.change_id }
          : undefined;
      pending = undefined;
      await refresh(receipt.status === "open" ? "Step reopened." : "Step saved.");
    } catch (error) {
      const refusal = object(error) ? error.status : null;
      if (refusal === 409 || refusal === 404) {
        undo = undefined;
        pending = undefined;
        await refresh("This step changed. Review the latest step.");
      } else if (refusal === 400 || refusal === 422) {
        pending = undefined;
        status.textContent = "Could not save this step. Check its wording and date.";
      } else status.textContent = "Could not confirm this save. Check outcome.";
    } finally {
      saving = false;
      display();
    }
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pending) {
      void save(pending);
      return;
    }
    const what = instruction.value.trim();
    const due_on = date.value || null;
    const repeat_cadence = isCadence(cadence.value) ? cadence.value : null;
    if (!what) {
      instruction.focus();
      return;
    }
    if (repeat_cadence && !due_on) {
      status.textContent = repeatDateMessage;
      date.focus();
      return;
    }
    if (step) {
      void save({
        id: step.id,
        action: "changes",
        seen_change_id: step.change_id,
        strict_version: true,
        ...(what !== step.what && { what }),
        due_on,
        repeat_cadence,
      });
    } else if (step === null) void save({ action: "create", party_id: partyId, what, due_on, repeat_cadence });
  });
  done.addEventListener("click", () => {
    if (step) void save({ id: step.id, action: "end", base_version: step.change_id, resolution: "done" });
  });
  undoButton.addEventListener("click", () => {
    if (undo) void save(undo);
  });
  reload.addEventListener("click", () => {
    if (!saving) void refresh();
  });
  void refresh();
}
