import { businessDay } from "./business-date.ts";
import { fieldLabel } from "./change-receipts.ts";
import type { createCommandDock } from "./command-dock.ts";
import {
  type CommandRequest,
  type CommandState,
  type PerformCommandResult,
  pendingCommand,
  type performCommand,
} from "./command-feedback.ts";
import { cellKey, fieldWriteMessage, type performFieldWrite } from "./field-write-reconciliation.ts";
import {
  type DealDetailInput,
  dealNoteArgs,
  dealUpdateKey,
  nextStepKey,
  prepareNextStep,
} from "./local-deals-model.ts";
import {
  CLOSED_SLUG,
  COLUMNS,
  columnByValue,
  completionPlan,
  type MoveIntent,
  moveIntent,
  moveSummary,
  moveTitle,
} from "./pipeline-model.ts";
import type { showToast } from "./toast.ts";

export type CommandSender = (request: CommandRequest) => Promise<unknown>;
export type StepArgs = Record<string, unknown> & { deal?: string };
type FollowUpStep = { verb: string; args: StepArgs; summary: string; reviewed?: ReviewedStep | null | undefined };
type FollowUpResult = Partial<PerformCommandResult> & { status: string; message?: string | null };
type FieldWriteResult = Awaited<ReturnType<typeof performFieldWrite>>;
type CompletionForm = NonNullable<Parameters<typeof completionPlan>[1]>;
type MoveOutcome = {
  ok: boolean;
  errors: (string | null | undefined)[];
  reload?: boolean;
  inlineRefusal?: string | null;
};
export type ReviewedStep = NonNullable<Parameters<typeof prepareNextStep>[0]["reviewed"]>;
type Operation =
  | { kind: "outcome-read"; step: FollowUpStep; intent: MoveIntent; summary: string }
  | { kind: "follow-up-read"; step: FollowUpStep; summary: string }
  | { kind: "command"; verb: string; args: StepArgs; summary: string }
  | {
      kind: "field";
      summary: string;
      intent: MoveIntent;
      followUps: FollowUpStep[];
      followUpToken: string;
      followUpsStarted: boolean;
    };
type PlaybookGate = { key: string; kind: string; label?: string };
type DealPlaybook = {
  deal?: { kind: string; advisories: { target_phase: string; gate_key: string; missing: { label?: string }[] }[] };
  gates: PlaybookGate[];
};

export type DealMoveClient = {
  getDeal: (deal: string) => Promise<{ deal?: unknown }>;
  addDealNote: CommandSender;
  setNextStep: CommandSender;
  completeDealItem: CommandSender;
  recordDealItem: CommandSender;
  addCriticalDate: CommandSender;
  confirmCriticalDate: CommandSender;
  resolveCriticalDate: CommandSender;
  decideDealEmail: CommandSender;
  updateDeal: CommandSender;
  undoInvoiceClose: CommandSender;
  getDealPlaybook?: (deal: string) => Promise<DealPlaybook>;
};

type MoveBoardSync = { requestRefresh(reason: string): unknown };

type DealMoveState = {
  readonly deals: ReadonlyMap<string, ReviewedStep & { readonly name: string; readonly phase?: unknown }>;
  readonly fieldWrites: CommandState;
  readonly selfActor: string | null;
  readonly nextDealSaves: boolean;
  readonly panelDeal: string | null;
  readonly panelDetail: { deal: unknown } | null;
  readonly boardSync: MoveBoardSync | null;
  intent: MoveIntent | null;
  lifted: string | null;
  target: string | null;
};

type DealMoveControllerPorts = {
  readonly document: Document;
  readonly state: DealMoveState;
  readonly requireClient: () => DealMoveClient;
  readonly requireBoardSync: () => MoveBoardSync;
  readonly readCurrentStepDeal: (deal: string) => Promise<DealDetailInput | null>;
  readonly getCommandState: () => CommandState;
  readonly setCommandState: (state: CommandState) => void;
  readonly newKey: () => string;
  readonly performCommand: typeof performCommand;
  readonly sendFieldWrite: (
    deal: string,
    field: string,
    value: unknown,
    extra?: Record<string, unknown> | null,
  ) => Promise<FieldWriteResult>;
  readonly recordReceipt: (
    key: string,
    receipt: NonNullable<Parameters<ReturnType<typeof createCommandDock>["record"]>[1]>,
  ) => void;
  readonly confirmLocalWrite: (deal: string, patch: Readonly<Record<string, unknown>>) => void;
  readonly renderBoard: () => void;
  readonly refreshPanel: (options?: { changed?: boolean }) => Promise<unknown>;
  readonly refusePanelDetail: (error: { status: number }) => void;
  readonly syncUpdateForm: () => void;
  readonly showToast: (...args: Parameters<typeof showToast>) => void;
  readonly announce: (text: string) => void;
  readonly say: (text: string) => void;
  readonly escapeSelector: (value: string) => string;
};

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

/** Today as the calendar's own YYYY-MM-DD, in the reader's timezone, not UTC. */
export function todayIso() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

export function fieldPatch(name: string, value: unknown) {
  if (name !== "operating_state") return { [name]: value };
  return {
    operating_state: field(value, "state"),
    parking_note: field(value, "note") || null,
    parking_reason: field(value, "reason") || null,
  };
}

export function createDealMoveController(ports: DealMoveControllerPorts) {
  const {
    document,
    state,
    getCommandState,
    setCommandState,
    newKey,
    performCommand,
    sendFieldWrite,
    recordReceipt,
    confirmLocalWrite,
    renderBoard,
    refreshPanel,
    refusePanelDetail,
    syncUpdateForm,
    showToast,
    announce,
    say,
    escapeSelector,
  } = ports;
  const operations = new Map<string, Operation>();
  const dealById = (id: string | undefined) => (id ? state.deals.get(id) : undefined);
  const find = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`#${id}`);
  function requiredElement<T extends HTMLElement = HTMLElement>(id: string) {
    const element = find<T>(id);
    if (!element) throw new TypeError(`Missing #${id}`);
    return element;
  }

  function updateKey(id: string | null | undefined) {
    return dealUpdateKey(state.selfActor, id);
  }

  function requireOperation(operationKey: string) {
    const operation = operations.get(operationKey);
    if (!operation) throw new TypeError(`No operation ${operationKey}`);
    return operation;
  }

  async function sendPhaseWrite(dealId: string, value: unknown, extra: Record<string, unknown> | null = null) {
    return sendFieldWrite(dealId, "phase", value, extra);
  }

  const FOLLOW_UP_SENDERS: Record<string, CommandSender> = {
    "add-deal-note": (request) => ports.requireClient().addDealNote(request),
    "set-next-step": (request) => ports.requireClient().setNextStep(request),
    "complete-deal-item": (request) => ports.requireClient().completeDealItem(request),
    "record-deal-item": (request) => ports.requireClient().recordDealItem(request),
    "add-critical-date": (request) => ports.requireClient().addCriticalDate(request),
    "confirm-critical-date": (request) => ports.requireClient().confirmCriticalDate(request),
    "resolve-critical-date": (request) => ports.requireClient().resolveCriticalDate(request),
    "decide-engine-deal-email": (request) => ports.requireClient().decideDealEmail(request),
    "update-deal": (request) => ports.requireClient().updateDeal(request),
    "undo-invoice-close": (request) => ports.requireClient().undoInvoiceClose(request),
  };
  const newItemKey = (deal: string | undefined) => `new-item:${deal}`;

  async function runOutcomeWrite(operationKey: string, step: FollowUpStep, intent: MoveIntent) {
    operations.set(operationKey, { kind: "outcome-read", step, intent, summary: step.summary });
    recordReceipt(operationKey, { summary: step.summary, status: "sending", undo: false });

    let version: unknown = null;
    try {
      const fresh = await ports.requireClient().getDeal(intent.deal);
      version = field(fresh?.deal, "version") ?? null;
    } catch {
      version = null;
    }
    if (!Number.isInteger(version)) {
      recordReceipt(operationKey, {
        summary: step.summary,
        status: "failed",
        // eslint-disable-next-line no-restricted-syntax -- Failed post-move read offers a manual retry button; 0 automatic outcome writes after the failed version read.
        retry: true,
        undo: false,
        reason: `${intent.name} moved, but the record could not be re-read for its version, so the outcome was not written. Nothing was guessed.`,
      });
      return null;
    }

    const args = { ...step.args, base_version: version };
    const send: CommandSender = (request) => ports.requireClient().updateDeal(request);
    operations.set(operationKey, { kind: "command", verb: step.verb, args, summary: step.summary });
    const result = await performCommand({
      operationKey,
      args,
      getState: getCommandState,
      setState: setCommandState,
      newKey,
      call: (request) => send(request),
    });
    recordReceipt(operationKey, {
      summary: step.summary,
      status: result.status,
      reason: result.message || null,
      // eslint-disable-next-line no-restricted-syntax -- Only a manual retry resends the retained outcome command; receipt metadata schedules no attempts.
      retry: result.retry,
      undo: false,
      request: result.request,
    });
    if (result.status === "ok") ports.requireBoardSync().requestRefresh("after-write");
    return result;
  }

  /** One follow-up, its own key, its own receipt. A failure never un-moves a card. */
  async function runFollowUp(operationKey: string, step: FollowUpStep): Promise<FollowUpResult | null> {
    // One unresolved item creation per deal retains its request across moves.
    if (step.verb === "record-deal-item") operationKey = newItemKey(step.args.deal);
    const isUpdate = step.verb === "add-deal-note" && operationKey.startsWith("deal-update:");
    if (isUpdate && operationKey !== updateKey(step.args.deal)) return { status: "blocked" };

    if (step.verb === "set-next-step") operationKey = nextStepKey(step.args.deal);
    const send = Object.hasOwn(FOLLOW_UP_SENDERS, step.verb) ? FOLLOW_UP_SENDERS[step.verb] : undefined;
    if (!send) return null;
    const pending = pendingCommand(getCommandState(), operationKey);
    let args = withSeenChange(step, pending);
    if (step.verb === "set-next-step") {
      // A retained step request resends as it was first sent, without rereading the step.
      const prepared = pending
        ? { status: "ready" as const, args: { ...pending.request, ...args } }
        : await prepareStepWrite(operationKey, step, args);
      if (prepared.status !== "ready") return prepared.status === "failed" ? null : prepared;
      args = prepared.args;
    }
    const decidesEmail = step.verb === "decide-engine-deal-email";
    const fromEngine = decidesEmail || Number.isSafeInteger(args.seen_change_id);
    if (!pending) operations.set(operationKey, { kind: "command", verb: step.verb, args, summary: step.summary });
    recordReceipt(operationKey, { summary: step.summary, status: "sending", undo: false });
    const updateActor = isUpdate ? state.selfActor : null;
    const result = await performCommand({
      operationKey,
      args,
      getState: getCommandState,
      setState: setCommandState,
      newKey,
      call: (request) => send(request),
    });
    if (updateActor !== null && updateActor !== state.selfActor) return result;
    const reload = recordFollowUpReceipt(operationKey, result, { fromEngine, decidesEmail });
    await settleFollowUp(operationKey, step, result, { deal: args.deal, fromEngine, reload, isUpdate });
    return result;
  }
  async function settleFollowUp(
    operationKey: string,
    step: FollowUpStep,
    result: PerformCommandResult,
    { deal, fromEngine, reload, isUpdate }: { deal: unknown; fromEngine: boolean; reload: boolean; isUpdate: boolean },
  ) {
    if (fromEngine && result.status === "ok") {
      state.boardSync?.requestRefresh("after-write");
      if (state.panelDeal === deal) await refreshPanel({ changed: true });
    }
    if (step.verb === "set-next-step" && reload && state.panelDeal === deal) await refreshPanel({ changed: true });
    if (step.verb === "add-deal-note" && operationKey === updateKey(state.panelDeal) && state.panelDetail) {
      if (await settleUpdateNote(result, { fromEngine, isUpdate })) return;
    }
  }
  // The receipt says whether the deal must reload before this follow-up can be sent again.
  function recordFollowUpReceipt(
    operationKey: string,
    result: PerformCommandResult,
    { fromEngine, decidesEmail }: { fromEngine: boolean; decidesEmail: boolean },
  ) {
    const reload = decidesEmail
      ? result.code === "already_decided" || result.code === "not_found" || result.code === "deal_email_routing_changed"
      : fromEngine && result.code === "version_conflict";
    recordReceipt(operationKey, {
      summary: requireOperation(operationKey).summary,
      status: result.status === "blocked" ? "unknown" : result.status,
      reason: (fromEngine && result.hint) || result.message || null,
      // eslint-disable-next-line no-restricted-syntax -- Only another dock action can resend the retained follow-up; this receipt exposes retry state.
      retry: !reload && (result.status === "blocked" || result.retry),
      reload,
      canDispatch: !decidesEmail,
      undo: false,
      request: result.request,
    });
    return reload;
  }
  // True when the open deal refused the partner, which ends the follow-up.
  async function settleUpdateNote(
    result: PerformCommandResult,
    { fromEngine, isUpdate }: { fromEngine: boolean; isUpdate: boolean },
  ) {
    if (result.http_status === 401 || result.http_status === 403) {
      refusePanelDetail({ status: result.http_status });
      return true;
    }
    syncUpdateForm();
    if (!fromEngine && result.status === "ok" && !isUpdate) await refreshPanel();
    return false;
  }
  const SEEN_CHANGE_VERBS = [
    "add-deal-note",
    "set-next-step",
    "record-deal-item",
    "complete-deal-item",
    "add-critical-date",
  ];
  function withSeenChange(step: FollowUpStep, pending: ReturnType<typeof pendingCommand>) {
    const args = step.args;
    if (!SEEN_CHANGE_VERBS.includes(step.verb)) return args;
    const deal = (state.panelDeal === args.deal ? state.panelDetail?.deal : dealById(args.deal)) ?? step.reviewed;
    const seen = pending
      ? pending.request.seen_change_id
      : step.verb === "add-critical-date" && !state.nextDealSaves
        ? undefined
        : field(deal, "seen");
    if (typeof seen !== "number" || !Number.isSafeInteger(seen)) return args;
    if (step.verb !== "add-deal-note") return { ...args, seen_change_id: seen };
    // A retained note request is a note request and carries the happened_at it was first sent with.
    return dealNoteArgs(args, seen, pending as Parameters<typeof dealNoteArgs>[2], new Date().toISOString());
  }
  // A step write first rereads the deal's current step; anything but ready leaves its receipt in the dock.
  async function prepareStepWrite(operationKey: string, step: FollowUpStep, args: StepArgs) {
    operations.set(operationKey, { kind: "follow-up-read", step, summary: step.summary });
    const detail = await ports.readCurrentStepDeal(String(args.deal));
    const prepared = prepareNextStep({
      detail,
      actor: state.selfActor,
      args: { ...args, deal: String(args.deal) },
      reviewed: step.reviewed || dealById(args.deal),
    });
    if (prepared.status !== "ready") {
      recordReceipt(operationKey, {
        summary: step.summary,
        status: prepared.status,
        // eslint-disable-next-line no-restricted-syntax -- Only the manual retry button can reread the step after a failed read.
        retry: prepared.status === "failed",
        undo: false,
        reason: prepared.message,
      });
    }
    return prepared;
  }

  async function runMove(intent: MoveIntent, form: CompletionForm): Promise<MoveOutcome> {
    const plan = completionPlan(intent, form);
    if (plan.errors.length) return { ok: false, errors: plan.errors };

    const [phaseStep, ...followUps] = plan.steps;
    if (!phaseStep) return { ok: false, errors: [] };
    if (phaseStep.verb === "update-deal") return closeDeal(intent, phaseStep);
    const cell = cellKey(intent.deal, "phase");
    if (!pendingCommand(state.fieldWrites, cell)) {
      operations.set(cell, {
        kind: "field",
        summary: moveSummary(intent),
        intent: { ...intent },
        followUps,
        followUpToken: newKey(),
        followUpsStarted: false,
      });
    }
    recordReceipt(cell, { summary: moveSummary(intent), status: "sending", undo: false });
    renderBoard();

    const phaseExtra = phaseWriteExtra(intent, phaseStep);
    const result = await sendPhaseWrite(
      intent.deal,
      phaseStep.args.value,
      Object.keys(phaseExtra).length ? phaseExtra : null,
    );
    const reload = recordFieldReceipt(cell, moveSummary(intent), `${fieldLabel("phase")} on ${intent.name}`, result);

    if (result.status === "conflict") return conflictedMove(result, reload);
    if (result.status !== "ok") return failedMove(result, intent);
    if (result.superseded) announceSupersededMove(result, intent);
    else announceMove(result, intent, phaseStep);

    if (!result.superseded) await resumeMoveFollowUps(cell);
    return { ok: true, errors: [] };
  }
  async function closeDeal(intent: MoveIntent, phaseStep: FollowUpStep): Promise<MoveOutcome> {
    const operationKey = `close-deal:${intent.deal}`;
    const result = await runFollowUp(operationKey, phaseStep);
    if (result?.code === "version_conflict") return { ok: false, errors: [], reload: true };
    if (result?.status !== "ok")
      return {
        ok: false,
        errors: [result?.hint || result?.message],
        inlineRefusal: result?.status === "refused" && result.code === "invalid_field_value" ? operationKey : null,
      };
    showToast(field(phaseStep.args.fields, "outcome") === "won" ? "Deal marked won" : "Deal marked lost");
    return { ok: true, errors: [] };
  }
  function phaseWriteExtra(intent: MoveIntent, phaseStep: FollowUpStep) {
    const phaseExtra: Record<string, unknown> = Number.isSafeInteger(intent.seen)
      ? { seen_change_id: intent.seen, phase_from: intent.from }
      : {};
    if (phaseStep.args.change_reason) phaseExtra.change_reason = phaseStep.args.change_reason;
    return phaseExtra;
  }
  function conflictedMove(result: FieldWriteResult, reload: boolean): MoveOutcome {
    renderBoard();
    if (reload) return { ok: false, errors: [], reload };
    return { ok: false, errors: [fieldWriteMessage(result) || "Reload the deal before saving."] };
  }
  function failedMove(result: FieldWriteResult, intent: MoveIntent): MoveOutcome {
    renderBoard();
    const message = fieldWriteMessage(result, `${fieldLabel("phase")} on ${intent.name}`);
    if (message) {
      showToast(message, { error: true });
      say(message);
    }
    return { ok: false, errors: [] };
  }
  function announceSupersededMove(result: FieldWriteResult, intent: MoveIntent) {
    ports.requireBoardSync().requestRefresh("after-write");
    renderBoard();
    const message = fieldWriteMessage(result, `${fieldLabel("phase")} on ${intent.name}`);
    if (message) showToast(message);
  }
  function announceMove(result: FieldWriteResult, intent: MoveIntent, phaseStep: FollowUpStep) {
    confirmLocalWrite(intent.deal, { phase: phaseStep.args.value });
    renderBoard();
    const back = state.nextDealSaves ? moveBack(intent, field(result.response, "change_id")) : null;
    // The toast is the move's only announcement; #dragLive keeps the drag steps.
    showToast(`${intent.name} moved to ${intent.to_label}`, back ? { onUndo: () => void runMoveBack(back) } : {});
  }

  async function resumeMoveFollowUps(cell: string) {
    const move = operations.get(cell);
    if (move?.kind !== "field" || !move.followUps || move.followUpsStarted) return;
    move.followUpsStarted = true;
    // eslint-disable-next-line no-restricted-syntax -- Move follow-ups run once per finite move.followUps entry; followUpsStarted prevents a second automatic pass.
    for (const step of move.followUps) {
      const operationKey = `${step.verb}:${move.intent.deal}:${move.followUpToken}`;
      if (step.verb === "update-deal") await runOutcomeWrite(operationKey, step, move.intent);
      else await runFollowUp(operationKey, step);
    }
  }

  function recordFieldReceipt(cell: string, summary: string, subject: string, result: FieldWriteResult) {
    const reload = result.code === "version_conflict";
    recordReceipt(cell, {
      summary,
      status: result.status,
      reason: fieldWriteMessage(result, subject) || null,
      // eslint-disable-next-line no-restricted-syntax -- Only an explicit receipt click can resend a retained write.
      retry: !reload && result.retry,
      reload,
      request: result.request,
    });
    return reload;
  }

  async function retryFieldWrite(cell: string) {
    const entry = pendingCommand(state.fieldWrites, cell);
    if (!entry) {
      renderBoard();
      return;
    }
    const deal = String(entry.request.deal);
    const name = String(entry.request.field);
    const { value } = entry.request;
    const row = state.deals.get(deal);
    const result = await sendFieldWrite(deal, name, value);
    const subject = `${fieldLabel(name)} on ${row?.name || "this deal"}`;
    recordFieldReceipt(cell, `${row?.name || "Deal"} · ${fieldLabel(name)}`, subject, result);
    if (result.status === "ok" && !result.superseded) {
      confirmLocalWrite(deal, fieldPatch(name, value));
      if (name === "phase") await resumeMoveFollowUps(cell);
      await refreshPanel();
    }
    renderBoard();
    const message = fieldWriteMessage(result, subject);
    if (message) showToast(message, { error: result.status !== "ok" });
  }

  // Engine saves have no revert route; a move is undone by moving the deal back from the version it made.
  function moveBack(intent: MoveIntent, changeId: unknown) {
    if (!Number.isSafeInteger(changeId) || !intent.from) return null;
    return moveIntent({ id: intent.deal, name: intent.name, phase: intent.value, seen: changeId }, intent.from);
  }

  async function runMoveBack(back: MoveIntent) {
    const result = await sendPhaseWrite(back.deal, back.value, { seen_change_id: back.seen, phase_from: back.from });
    if (result.status === "ok" && !result.superseded) {
      confirmLocalWrite(back.deal, { phase: back.value });
      renderBoard();
      showToast(`${back.name} moved back to ${back.to_label}`);
      return;
    }
    ports.requireBoardSync().requestRefresh("after-undo");
    renderBoard();
    showToast(
      fieldWriteMessage(result, `${fieldLabel("phase")} on ${back.name}`) ||
        "Undo was not saved. Reload Deals and try again.",
      { error: result.status !== "ok" },
    );
  }

  function showWorkflowAdvisories(intent: MoveIntent, host: HTMLElement | null, stillOpen: () => boolean) {
    if (!host) return;
    host.hidden = true;
    host.replaceChildren();
    const client = ports.requireClient();
    if (!state.nextDealSaves || !client.getDealPlaybook) return;
    const target = COLUMNS.findIndex(({ slug }) => slug === intent.to);
    const current = COLUMNS.findIndex(({ slug }) => slug === intent.from);
    if (target <= current) return;
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.textContent = "Checking playbook advisories…";
    host.replaceChildren(status);
    host.hidden = false;
    void client
      .getDealPlaybook(intent.deal)
      .then(({ deal, gates }) => {
        if (!stillOpen() || !status.isConnected) return;
        if (!deal) throw new Error("Deal workflow is unavailable");
        const warnings = deal.advisories.filter(({ target_phase }) =>
          COLUMNS.some(({ slug }, index) => slug === target_phase && index <= target),
        );
        if (!warnings.length) {
          host.hidden = true;
          host.replaceChildren();
          return;
        }
        const list = document.createElement("ul");
        for (const { gate_key, missing } of warnings) {
          const item = document.createElement("li");
          const label = gates.find((gate) => gate.key === gate_key && gate.kind === deal.kind)?.label;
          item.textContent = [label, ...missing.map((proof) => proof.label)].filter(Boolean).join(" · ");
          list.append(item);
        }
        status.textContent = "Advisory only. You can still move this deal.";
        host.replaceChildren(status, list);
      })
      .catch(() => {
        if (stillOpen() && status.isConnected) status.textContent = "Could not check playbook advisories.";
      });
  }

  function resetOutcomeFields(isClosed: boolean, closingInEngine: boolean) {
    const outcomeField = find("completionOutcomeField");
    if (outcomeField) outcomeField.hidden = !isClosed;
    for (const radio of outcomeRadios()) radio.checked = false;
    const closedOn = find<HTMLInputElement>("completionClosedOn");
    if (closedOn) {
      closedOn.value = isClosed ? (closingInEngine ? businessDay() : todayIso()) : "";
      closedOn.max = closingInEngine ? closedOn.value : "";
    }
    const wonValue = find<HTMLInputElement>("completionWonValue");
    if (wonValue) wonValue.value = "";
  }
  function openCompletion(intent: MoveIntent) {
    state.intent = intent;
    const dialog = find<HTMLDialogElement>("completionDialog");
    if (!dialog) return;

    const isClosed = intent.to === CLOSED_SLUG;
    const closingInEngine = isClosed && Number.isSafeInteger(intent.seen);
    const wonOrLost = closingInEngine || intent.wonOrLost;
    requiredElement("completionTitle").textContent = wonOrLost ? `Close ${intent.name}` : moveTitle(intent);
    requiredElement("completionContext").textContent = wonOrLost ? "Phase change" : intent.name;
    requiredElement("completionPaused").hidden = Boolean(wonOrLost);
    requiredElement("completionMoveDetails").hidden = Boolean(wonOrLost && !closingInEngine);
    requiredElement<HTMLInputElement>("completionLostReason").value = "";
    resetOutcomeFields(isClosed, closingInEngine);
    renderOutcomeState();
    const confirm = find("completionConfirm");
    if (confirm) confirm.textContent = wonOrLost ? "Save outcome" : `Move to ${intent.to_label}`;
    requiredElement<HTMLInputElement>("completionReason").value = "";
    showWorkflowAdvisories(intent, find("completionAdvisories"), () => dialog.open && state.intent === intent);
    const errors = find("completionErrors");
    if (errors) {
      errors.hidden = true;
      errors.textContent = "";
    }
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    if (!wonOrLost) find<HTMLInputElement>("completionReason")?.focus();
  }

  const outcomeRadios = () => [...document.querySelectorAll<HTMLInputElement>('input[name="completionOutcome"]')];
  const chosenOutcome = () => outcomeRadios().find((radio) => radio.checked)?.value || "";
  function renderOutcomeState() {
    const field = find("completionWonValueField");
    if (field) field.hidden = chosenOutcome() !== "won";
    const lost = chosenOutcome() === "lost";
    requiredElement("completionLostReasonField").hidden = !Number.isSafeInteger(state.intent?.seen) || !lost;
    if (state.intent?.to === CLOSED_SLUG && Number.isSafeInteger(state.intent.seen))
      requiredElement("completionMoveDetails").hidden = lost;
  }

  function closeCompletion({ cancelled }: { cancelled: boolean }) {
    const dialog = find<HTMLDialogElement>("completionDialog");
    if (dialog?.open) dialog.close();
    const intent = state.intent;
    state.intent = null;
    state.lifted = null;
    state.target = null;
    renderBoard();
    if (cancelled && intent) announce(`Move cancelled. ${intent.name} stays in ${intent.from_label}.`);
    if (intent) {
      const phase = columnByValue(state.deals.get(intent.deal)?.phase)?.slug || "";
      const returnTo =
        state.panelDeal === intent.deal && !find("recordPanel")?.hidden
          ? find("panelBody")?.querySelector<HTMLElement>(
              `.deal-path [data-path-phase="${escapeSelector(intent.to)}"]`,
            ) || find("panelBody")?.querySelector<HTMLElement>(".deal-path-name")
          : document.querySelector<HTMLElement>(`.kanban-card[data-id="${escapeSelector(intent.deal)}"]`) ||
            document.querySelector<HTMLElement>(`[data-collapse-stage="${escapeSelector(phase)}"]`);
      returnTo?.focus({ preventScroll: !returnTo.dataset.collapseStage });
    }
  }

  function reconcileOperation(operationKey: string) {
    const entry = operations.get(operationKey);
    // eslint-disable-next-line no-restricted-syntax -- Only a dock action reconciles the retained field write.
    if (entry?.kind === "field") void retryFieldWrite(operationKey);
    else if (entry?.kind === "outcome-read") return runOutcomeWrite(operationKey, entry.step, entry.intent);
    else if (entry?.kind === "follow-up-read") return runFollowUp(operationKey, entry.step);
    else if (entry?.kind === "command")
      void runFollowUp(operationKey, { verb: entry.verb, args: entry.args, summary: entry.summary });
  }

  return {
    runMove,
    runOutcomeWrite,
    runFollowUp,
    resumeMoveFollowUps,
    reconcileFieldWrite: retryFieldWrite,
    reconcileOperation,
    recordFieldReceipt,
    runMoveBack,
    showWorkflowAdvisories,
    openCompletion,
    chosenOutcome,
    renderOutcomeState,
    closeCompletion,
  };
}
