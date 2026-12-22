import { mountDealDate } from "../deal-overview-side.ts";
import type { DealRoomForm, mountDealRoomForm } from "../deal-room-forms.tsx";
import { nameMatchDetails } from "../name-match.ts";
import { bindNoteBullets } from "../note-bullets.ts";
import { businessDay } from "./business-date.ts";
import {
  beginCommand,
  type CommandOutcome,
  type CommandRequest,
  type CommandState,
  classifyCommandOutcome,
  commandMessage,
  settleCommand,
} from "./command-feedback.ts";
import type { performFieldWrite } from "./field-write-reconciliation.ts";
import { type DealActionRow, dealStepVersion, partnerDealStep } from "./local-deals-model.ts";
import { domChildren as childNodes, type DomChild, domElements } from "./navigation.ts";
import { createRetainedCommands } from "./retained-commands.ts";
import { uuidv4 } from "./uuid.ts";
import { formatCalendarDate } from "./visual-system.ts";

type FormDraftConflict = {
  current: EngineStepSnapshot;
  message: string;
};

type FormDraft = {
  values: Record<string, string>;
  reviewed: EngineStepSnapshot | undefined;
  conflict?: FormDraftConflict;
};

class NextStepConflict extends Error {
  readonly current: EngineStepSnapshot;

  constructor({ current, message }: FormDraftConflict) {
    super(message);
    this.current = current;
  }
}

type NationalCandidate = {
  id: string;
  name: string;
  is_national_account?: boolean;
  unavailable?: boolean;
  [field: string]: unknown;
};

type NationalConfirmation = {
  request: CommandRequest;
  candidates: NationalCandidate[];
  hint?: string | undefined;
};

export type NextStepRequest = {
  deal: string;
  text: string;
  next_date: string | null;
  idempotency_key: string;
  seen_change_id: number;
  seen_current_step: Exclude<ReturnType<typeof dealStepVersion>, undefined>;
};

export type OperatingStatePatch = { state: "active" } | { state: "parked"; reason: string; note: string | null };

type EngineStepSnapshot = {
  seen: number;
  currentStep: ReturnType<typeof partnerDealStep>;
};

type FieldWriteResult = Awaited<ReturnType<typeof performFieldWrite>>;
type WriteOptions = { surface?: "toast" | "inline" };

type FormDeal = {
  id: string;
  name: string;
  market_agent?: string | null;
  seen?: number;
};

type FormAccount = {
  account_client_id: string;
  account_name?: string | null;
  account_owner?: string | null;
  base_version?: number;
};

type FormClient = {
  getDeal(dealId: string): Promise<{
    deal?: FormDeal;
    next_actions?: readonly DealActionRow[] | null | undefined;
    [field: string]: unknown;
  }>;
  setNextStep(request: NextStepRequest): Promise<unknown>;
  searchPeople(query: string, signal?: AbortSignal): Promise<[string, string][]>;
  getMarketDealChoices(accountId: string): Promise<{ markets: [string, string][]; locations: [string, string][] }>;
  setMarketAgent(request: CommandRequest): Promise<unknown>;
  createNationalAccount(request: CommandRequest): Promise<unknown>;
  createNationalMarketDeal(request: CommandRequest): Promise<unknown>;
  setNationalAccountOwner(request: CommandRequest): Promise<unknown>;
};

function isWriteReceipt(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

type DialogState = {
  commands?: ReturnType<typeof createRetainedCommands<string | null>>;
  formDrafts?: Map<string, FormDraft>;
};

export type NationalAccountFormState = DialogState & {
  client: FormClient | null;
  selfActor: string | null;
  deals: ReadonlyMap<string, FormDeal>;
  accounts: readonly FormAccount[];
  boardSync: { requestRefresh(reason: "after-write"): unknown } | null;
  nextStepRequests: Map<string, NextStepRequest>;
  nextStepInFlight: Set<string>;
  nationalCreations: CommandState;
  nationalConfirmations: Record<string, NationalConfirmation>;
};

type FormControlElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type DealRoomFormHandle = ReturnType<typeof mountDealRoomForm>;
type DealDateHandle = ReturnType<typeof mountDealDate>;

export type OpenFormOptions = {
  context?: string;
  title: string;
  submit?: string;
  form: DealRoomForm | DomChild[];
  national?: { name: string | null; disabled: boolean };
  onSubmit: (data: FormData) => Promise<unknown>;
  operationKey?: string | null;
  draftKey?: string | null;
  reviewed?: EngineStepSnapshot | undefined;
};

function dialogControls(document: Document) {
  return {
    $: <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) =>
      root.querySelector<T>(selector),
    $$: <T extends HTMLElement = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)],
  };
}

export function createFormDialog({
  state,
  document,
  mountForm,
}: {
  state: DialogState;
  document: Document;
  mountForm: typeof mountDealRoomForm;
}): (options: OpenFormOptions) => void {
  const { $, $$ } = dialogControls(document);
  const { el } = domElements(document);

  let formView: DealRoomFormHandle | null = null;
  function mountOpenFormBody(
    form: DealRoomForm | DomChild[],
    national: { name: string | null; disabled: boolean } | undefined,
  ): void {
    const body = $("#dialogBody");
    if (!body) return;
    formView?.dispose();
    if (Array.isArray(form)) {
      body.replaceChildren(
        ...childNodes(
          national
            ? [
                national.name
                  ? el(
                      "p",
                      null,
                      "Check creation outcome for ",
                      String(national.name ?? ""),
                      " before starting another record.",
                    )
                  : "",
                "\n        ",
                el("fieldset", { id: "nationalCreationFields", disabled: national.disabled ? "" : null }, form),
              ]
            : form,
        ),
      );
      formView = null;
    } else {
      formView = mountForm(body, form, national);
    }
    if (!Array.isArray(form) && form.kind === "park") {
      const note = $<HTMLTextAreaElement>("#parkingNote");
      if (note) bindNoteBullets(note);
    }
  }

  function attachFormDraft(
    draftKey: string | null,
    reviewed: EngineStepSnapshot | undefined,
    form: DealRoomForm | DomChild[],
    stepDate: DealDateHandle | null,
  ): FormDraft | null {
    if (!draftKey) return null;
    state.formDrafts ||= new Map();
    const draft: FormDraft = state.formDrafts.get(draftKey) || { values: {}, reviewed };
    state.formDrafts.set(draftKey, draft);
    const isPendingNextStep = !Array.isArray(form) && form.kind === "next-step" && form.pending;
    for (const control of $$<FormControlElement>("#dialogBody [name]")) {
      if (control === stepDate?.field) {
        if (!isPendingNextStep && Object.hasOwn(draft.values, control.name)) {
          stepDate.setValue(draft.values[control.name] ?? "");
        }
        continue;
      }
      if (Object.hasOwn(draft.values, control.name)) control.value = draft.values[control.name] ?? "";
      control.addEventListener("input", () => {
        draft.values[control.name] = control.value;
      });
    }
    return draft;
  }

  function renderFormReviewConflict(draft: FormDraft | null): void {
    $("#reviewCurrentValues")?.remove();
    if (!draft?.conflict) return;
    const conflict = draft.conflict;
    const formError = $("#formError");
    if (!formError) return;
    formError.textContent = conflict.message;
    formError.hidden = false;
    const review = document.createElement("button");
    review.id = "reviewCurrentValues";
    review.type = "button";
    review.textContent = "Review current values";
    review.onclick = () => {
      draft.reviewed = conflict.current;
      delete draft.conflict;
      review.remove();
      formError.hidden = true;
    };
    formError.after(review);
  }

  function renderFormPendingState(operationKey: string | null, submit: string): void {
    if (!operationKey) return;
    const request = state.commands?.pending(operationKey);
    const submitButton = $("#dialogSubmit");
    if (!request) {
      for (const control of $$<FormControlElement>("#dialogBody input, #dialogBody textarea, #dialogBody select")) {
        control.disabled = false;
      }
      if (submitButton) submitButton.textContent = submit;
      return;
    }
    for (const control of $$<FormControlElement>("#dialogBody input, #dialogBody textarea, #dialogBody select")) {
      if (control.name && Object.hasOwn(request, control.name)) {
        const value = request[control.name];
        control.value = value == null ? "" : String(value);
      }
      control.disabled = true;
    }
    if (submitButton) submitButton.textContent = "Check outcome";
  }

  function formErrorDetail(error: unknown, hasRetained: boolean): string {
    if (hasRetained) {
      return "Outcome unknown. Check outcome replays the original request. Keep this tab open until it is confirmed.";
    }
    const payload =
      typeof error === "object" &&
      error !== null &&
      "payload" in error &&
      typeof error.payload === "object" &&
      error.payload !== null
        ? error.payload
        : null;
    const hint = payload && "hint" in payload && typeof payload.hint === "string" ? payload.hint : null;
    const code = payload && "error" in payload && typeof payload.error === "string" ? payload.error : null;
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : String(error);
    return hint || code || message;
  }

  function applyFormSubmitError(
    error: unknown,
    draft: FormDraft | null,
    operationKey: string | null,
    submit: string,
    stepDate: ReturnType<typeof mountDealDate> | null,
  ): void {
    const formError = $("#formError");
    const hasRetained = Boolean(operationKey && state.commands?.pending(operationKey));
    if (formError) {
      formError.textContent = formErrorDetail(error, hasRetained);
      formError.hidden = false;
    }
    if (draft && error instanceof NextStepConflict) {
      draft.conflict = error;
      renderFormReviewConflict(draft);
    }
    renderFormPendingState(operationKey, submit);
    if (stepDate) {
      stepDate.setValue(stepDate.field.value);
      stepDate.setDisabled(stepDate.field.disabled);
    }
  }

  function captureFormSubmitData(
    event: SubmitEvent,
    dialogForm: HTMLFormElement,
    draft: FormDraft | null,
    stepDate: ReturnType<typeof mountDealDate> | null,
  ): FormData | null {
    const window = dialogForm.ownerDocument.defaultView;
    const FormData = window?.FormData ?? globalThis.FormData;
    const Form = window?.HTMLFormElement ?? globalThis.HTMLFormElement;
    const targetForm = Form && event.currentTarget instanceof Form ? event.currentTarget : dialogForm;
    if (draft) {
      draft.values = Object.fromEntries(
        [...new FormData(targetForm).entries()].map(([key, value]) => [key, typeof value === "string" ? value : ""]),
      );
    }
    const data = new FormData(targetForm, event.submitter ?? undefined);
    if (stepDate && data.has("next_date")) {
      if (stepDate.day === undefined) {
        stepDate.field.reportValidity();
        return null;
      }
      data.set("next_date", stepDate.day ?? "");
    }
    return data;
  }

  function openForm({
    context = "Deal Room",
    title,
    submit = "Save",
    form,
    national,
    onSubmit,
    operationKey = null,
    draftKey = null,
    reviewed = undefined,
  }: OpenFormOptions): void {
    const dialog = $<HTMLDialogElement>("#formDialog");
    const contextNode = $("#dialogContext");
    if (contextNode) contextNode.textContent = context;
    const titleNode = $("#dialogTitle");
    if (titleNode) titleNode.textContent = title;
    const submitNode = $<HTMLButtonElement>("#dialogSubmit");
    if (submitNode) {
      submitNode.textContent = submit;
      submitNode.classList.replace("secondary", "primary");
    }
    mountOpenFormBody(form, national);
    const formError = $("#formError");
    if (formError) formError.hidden = true;
    let draft: FormDraft | null = null;
    const stepDateInput = !Array.isArray(form) && form.kind === "next-step" ? $<HTMLInputElement>("#stepDate") : null;
    const stepDate = stepDateInput
      ? mountDealDate(stepDateInput, "When?", (raw) => {
          if (draft) draft.values.next_date = raw;
        })
      : null;
    draft = attachFormDraft(draftKey, reviewed, form, stepDate);
    renderFormReviewConflict(draft);
    renderFormPendingState(operationKey, submit);
    const dialogForm = $<HTMLFormElement>("#dialogForm");
    if (dialogForm) {
      dialogForm.onsubmit = async (event) => {
        event.preventDefault();
        if (draft?.conflict) {
          renderFormReviewConflict(draft);
          return;
        }
        const data = captureFormSubmitData(event, dialogForm, draft, stepDate);
        if (!data) return;
        const button = $<HTMLButtonElement>("#dialogSubmit");
        if (button) button.disabled = true;
        if (formError) formError.hidden = true;
        try {
          if ((await onSubmit(data)) !== false) {
            if (draftKey) state.formDrafts?.delete(draftKey);
            dialog?.close();
          }
        } catch (error) {
          applyFormSubmitError(error, draft, operationKey, submit, stepDate);
        } finally {
          if (button) button.disabled = false;
        }
      };
    }
    // One dialog element serves every form, so a form raised from a form is a
    // content swap; showModal() on an already-open dialog throws.
    if (dialog && !dialog.open) dialog.showModal();
    // eslint-disable-next-line no-restricted-syntax -- A single focus callback runs after each dialog opens and performs no reads.
    if (dialog) setTimeout(() => $("input,textarea,select", dialog)?.focus(), 0);
  }

  return openForm;
}

export function createNationalAccountForms({
  state,
  document,
  openForm,
  account,
  actorName,
  loadHome,
  openNationalAccount,
  patchOperatingState,
  renderBoardOnly,
  showToast,
  newKey = uuidv4,
  today = businessDay,
}: {
  state: NationalAccountFormState;
  document: Document;
  openForm: (options: OpenFormOptions) => void;
  account: () => FormAccount | null;
  actorName: (actor: string) => string;
  loadHome: () => Promise<void>;
  openNationalAccount: (id: string | null) => void;
  patchOperatingState: (dealId: string, patch: OperatingStatePatch, options: WriteOptions) => Promise<FieldWriteResult>;
  renderBoardOnly: () => void;
  showToast: (message: string) => void;
  newKey?: () => string;
  today?: () => string;
}) {
  const { $, $$ } = dialogControls(document);
  const { el } = domElements(document);

  function appWrite(
    operationKey: string,
    args: Record<string, unknown>,
    send: (retained: Readonly<CommandRequest>, binding: string | null) => Promise<unknown>,
  ) {
    state.commands ||= createRetainedCommands({ scope: () => state.selfActor, newKey });
    return state.commands.send(operationKey, args, send);
  }

  function buildNextStepRequest(
    dealId: string,
    data: FormData,
    actor: string | null,
    draftKey: string,
    reviewed: EngineStepSnapshot | undefined,
  ): NextStepRequest {
    const snapshot = state.formDrafts?.get(draftKey)?.reviewed ?? reviewed;
    const seen_current_step = dealStepVersion(snapshot?.currentStep);
    if (state.selfActor !== actor || !snapshot || seen_current_step === undefined) {
      throw new Error("The current next step could not be verified. Reopen the deal and try again.");
    }
    const rawDate = data.get("next_date");
    return {
      deal: dealId,
      text: String(data.get("text") || "").trim(),
      next_date: typeof rawDate === "string" && rawDate ? rawDate : null,
      seen_change_id: snapshot.seen,
      seen_current_step,
      idempotency_key: newKey(),
    };
  }

  function setNextStepControlsLocked(request: NextStepRequest | null): void {
    const stepText = $<HTMLTextAreaElement>("#stepText");
    const stepDate = $<HTMLInputElement>("#stepDate");
    const submitButton = $("#dialogSubmit");
    if (request) {
      if (stepText) {
        stepText.value = request.text;
        stepText.disabled = true;
      }
      if (stepDate) {
        stepDate.value = request.next_date || "";
        stepDate.disabled = true;
      }
      if (submitButton) submitButton.textContent = "Check outcome";
      return;
    }
    if (stepText) stepText.disabled = false;
    if (stepDate) stepDate.disabled = false;
    if (submitButton) submitButton.textContent = "Set next step";
  }

  function nextStepErrorMeta(error: unknown): {
    pendingRequest: unknown;
    code: unknown;
    status: unknown;
    payloadError: unknown;
  } {
    if (typeof error !== "object" || error === null) {
      return { pendingRequest: undefined, code: undefined, status: undefined, payloadError: undefined };
    }
    const payload =
      "payload" in error && typeof error.payload === "object" && error.payload !== null ? error.payload : null;
    return {
      pendingRequest: "pendingRequest" in error ? error.pendingRequest : undefined,
      code: "code" in error ? error.code : undefined,
      status: "status" in error ? error.status : undefined,
      payloadError: payload && "error" in payload ? payload.error : undefined,
    };
  }

  async function handleNextStepSubmitError(
    error: unknown,
    dealId: string,
    request: NextStepRequest | undefined,
    checking: boolean,
    readStep: () => Promise<EngineStepSnapshot>,
  ): Promise<never> {
    if (!request) throw error;
    const outcome = classifyCommandOutcome({ error });
    const meta = nextStepErrorMeta(error);
    const keepPending =
      Boolean(meta.pendingRequest) ||
      meta.code === "session_changed" ||
      (outcome.status === "unknown" && (checking || outcome.reason !== "offline")) ||
      (checking && (meta.status === 401 || meta.status === 403));
    if (keepPending) {
      // The write may have landed. Keep its text, date and key intact until
      // CARR answers a deliberate replay of that same request.
      setNextStepControlsLocked(request);
      throw new Error(commandMessage(outcome, "Next step") ?? "Next step could not be confirmed.");
    }
    state.nextStepRequests.delete(dealId); // Definitive refusal or a local offline no-send.
    setNextStepControlsLocked(null);
    if ((meta.payloadError ?? meta.code) === "version_conflict") {
      const current = await readStep();
      const dueOn = typeof current.currentStep?.due_on === "string" ? current.currentStep.due_on : null;
      const message = `The next step changed. Current next step: ${current.currentStep?.description || "None"} (${formatCalendarDate(dueOn) || "no date"}). Review it before saving again.`;
      throw new NextStepConflict({ current, message });
    }
    throw error;
  }

  async function nextStepForm(dealId: string): Promise<void> {
    const deal = state.deals.get(dealId);
    if (!deal) return;
    const pending = state.nextStepRequests.get(dealId);
    const actor = state.selfActor;
    const draftKey = `next-step:${actor}:${dealId}`;
    const readStep = async (): Promise<EngineStepSnapshot> => {
      const detail = await state.client?.getDeal(dealId);
      if (
        detail?.deal?.id !== dealId ||
        typeof detail.deal.seen !== "number" ||
        !Number.isSafeInteger(detail.deal.seen) ||
        !actor ||
        state.selfActor !== actor
      ) {
        throw new Error("The current next step could not be read. Reopen the deal and try again.");
      }
      return { seen: detail.deal.seen, currentStep: partnerDealStep(detail, actor) };
    };
    const reviewed = pending ? undefined : await readStep();
    const kept = state.formDrafts?.get(draftKey);
    if (reviewed && kept && !kept.conflict && Object.keys(kept.values).length === 0) {
      state.formDrafts?.delete(draftKey);
    }
    const reviewedSnapshot = state.formDrafts?.get(draftKey)?.reviewed ?? reviewed;
    const step = reviewedSnapshot?.currentStep;
    const stepDue = typeof step?.due_on === "string" ? step.due_on : "";
    openForm({
      draftKey,
      reviewed,
      title: `Next step — ${deal.name}`,
      submit: pending ? "Check outcome" : "Set next step",
      form: {
        kind: "next-step",
        text: pending?.text ?? String(step?.description ?? ""),
        date: pending ? (pending.next_date ?? "") : stepDue >= today() ? stepDue : "",
        pending: Boolean(pending),
      },
      onSubmit: async (data) => {
        if (state.nextStepInFlight.has(dealId)) {
          throw new Error("Next step is still being sent. Wait for the server to answer.");
        }
        const checking = state.nextStepRequests.has(dealId);
        let request = state.nextStepRequests.get(dealId);
        state.nextStepInFlight.add(dealId);
        try {
          if (!request) {
            request = buildNextStepRequest(dealId, data, actor, draftKey, reviewed);
            state.nextStepRequests.set(dealId, request);
          }
          await state.client?.setNextStep(request);
        } catch (error) {
          await handleNextStepSubmitError(error, dealId, request, checking, readStep);
        } finally {
          state.nextStepInFlight.delete(dealId);
        }
        state.nextStepRequests.delete(dealId);
        // A replay can confirm an older action after a partner made a newer one.
        // Read the current board instead of painting the replay over it.
        void state.boardSync?.requestRefresh("after-write");
        showToast(`Next step confirmed on ${state.deals.get(dealId)?.name || deal.name}`);
        renderBoardOnly();
      },
    });
  }

  function parkDealForm(dealId: string): void {
    const deal = state.deals.get(dealId);
    if (!deal) return;
    openForm({
      context: "Active work",
      title: `Park — ${deal.name}`,
      submit: "Park record",
      form: { kind: "park" },
      onSubmit: async (data) => {
        const result = await patchOperatingState(
          dealId,
          {
            state: "parked",
            reason: String(data.get("reason")),
            note: String(data.get("note") || "").trim() || null,
          },
          { surface: "inline" },
        );
        // Only a parked record closes this form. An answer that did not park it —
        // refused, or never confirmed — keeps the reason and the note the partner
        // typed, and says why on the form's own error line instead of in a toast
        // over a dialog that has already thrown the draft away.
        if (result.status !== "ok") {
          const resultMessage = "message" in result && typeof result.message === "string" ? result.message : null;
          throw new Error(result.hint || resultMessage || "This record was not parked.");
        }
      },
    });
  }

  type NationalCreationFormOptions = {
    operationKey: string;
    context: string;
    title: string;
    submit: string;
    form: DomChild[];
    request: (data: FormData) => Record<string, unknown>;
    send: (args: Readonly<CommandRequest>) => Promise<unknown>;
    receiptId: string;
    success: string;
    accountId?: string;
    separate?: string;
    chooseCompany?: boolean;
  };

  function renderNationalCandidateRows(
    confirmation: NationalConfirmation,
    pending: CommandState[string] | undefined,
    held: boolean,
  ) {
    return confirmation.candidates.map((candidate, index) => {
      const { id, name, is_national_account, unavailable } = candidate;
      const description = `nationalCompanyName${index}`;
      const details = nameMatchDetails(candidate);
      const status =
        pending?.request.company_id === id
          ? "Checking creation outcome."
          : unavailable
            ? "This company is no longer available."
            : "";
      const disabled = { disabled: held || unavailable ? "" : null };
      return el(
        "li",
        null,
        el("span", { id: description }, String([name, details].filter(Boolean).join(" · ") ?? "")),
        "\n        ",
        status ? el("small", { role: "status" }, status) : "",
        "\n        ",
        is_national_account === true
          ? el(
              "button",
              {
                class: "secondary",
                type: "button",
                "data-open-candidate": id ?? "",
                "aria-describedby": description,
                ...disabled,
              },
              "Open account",
            )
          : el(
              "button",
              {
                class: "primary",
                type: "submit",
                name: "company_id",
                value: id ?? "",
                "aria-describedby": description,
                formnovalidate: "",
                ...disabled,
              },
              "\n            Make this company a national account",
            ),
        "\n      ",
      );
    });
  }

  function wireNationalCandidatesPanel(key: string, onEdit: () => void): void {
    const panel = $("#nationalCandidates");
    if (panel) {
      panel.onclick = async (event) => {
        const target = event.target;
        const Element = document.defaultView?.Element ?? globalThis.Element;
        if (!(target instanceof Element)) return;
        const button = target.closest<HTMLButtonElement>("[data-open-candidate]");
        if (!button || button.disabled) return;
        const id = button.dataset.openCandidate ?? null;
        const hasAccount = () => state.accounts.some((item) => item.account_client_id === id);
        if (!hasAccount()) {
          await loadHome().catch((error: unknown) => {
            const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
            if (name !== "AbortError") console.warn("Could not refresh the board to open an account", { name });
          });
        }
        const formDialog = $<HTMLDialogElement>("#formDialog");
        if (!button.isConnected || !formDialog?.open || state.nationalCreations[key]) return;
        if (!hasAccount()) {
          const formError = $("#formError");
          if (formError) {
            formError.textContent = "This account could not be opened. Try again.";
            formError.hidden = false;
          }
          return;
        }
        delete state.nationalConfirmations[key];
        formDialog.close();
        openNationalAccount(id);
        $("#accountBack")?.focus();
      };
    }
    const editButton = $("#nationalEditDetails");
    if (editButton) editButton.onclick = onEdit;
  }

  function hydrateNationalCreationFields(retained: Readonly<CommandRequest> | undefined): void {
    for (const [name, value] of Object.entries(retained ?? {})) {
      const input = $<FormControlElement>(`#nationalCreationFields [name="${name}"]`);
      if (input) input.value = value == null ? "" : String(value);
    }
  }

  function isNationalCandidateList(value: unknown): value is NationalCandidate[] {
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every(
        (candidate) =>
          typeof candidate === "object" &&
          candidate !== null &&
          "id" in candidate &&
          typeof candidate.id === "string" &&
          "name" in candidate &&
          typeof candidate.name === "string",
      )
    );
  }

  function needsNationalConfirmation(
    separate: string | undefined,
    result: Record<string, unknown> | null | undefined,
    startedRequest: Readonly<CommandRequest>,
  ): result is Record<string, unknown> & { candidates: NationalCandidate[]; hint?: string } {
    return Boolean(
      separate &&
        result?.needs_confirm === true &&
        result.ok !== false &&
        !result.error &&
        !result.conflict &&
        !startedRequest.force_new &&
        !startedRequest.company_id &&
        isNationalCandidateList(result.candidates),
    );
  }

  function validateNationalCreationReceipt(
    result: Record<string, unknown> | null | undefined,
    receiptId: string,
  ): void {
    const receiptValue = result ? result[receiptId] : undefined;
    if (
      result?.ok !== true ||
      result.needs_confirm ||
      result.error ||
      result.conflict ||
      typeof receiptValue !== "string" ||
      !receiptValue.trim()
    ) {
      if (result?.ok === false || result?.error) {
        const hint = typeof result.hint === "string" ? result.hint : undefined;
        const errCode = typeof result.error === "string" ? result.error : "creation_refused";
        throw Object.assign(new Error(hint || "Creation was refused. Review the fields before trying again."), {
          payload: { error: errCode, hint },
        });
      }
      throw new Error("Creation could not be confirmed. Check creation outcome before starting another record.");
    }
  }

  function extractPayloadRefusal(error: unknown): string | undefined {
    if (typeof error !== "object" || error === null || !("payload" in error)) return undefined;
    const payload = error.payload;
    if (typeof payload !== "object" || payload === null || !("error" in payload)) return undefined;
    return typeof payload.error === "string" ? payload.error : undefined;
  }

  function updateNationalCandidatesOnFailure(
    confirmation: NationalConfirmation | null | undefined,
    startedRequest: Readonly<CommandRequest>,
    chooseCompany: boolean | undefined,
    refusal: string | undefined,
    unknown: boolean,
    renderCandidates: () => void,
  ): void {
    if (chooseCompany) {
      const rejected = confirmation?.candidates.find(({ id }) => id === startedRequest.company_id);
      if (rejected && refusal === "not_found") rejected.unavailable = true;
      if (rejected && refusal === "already_national_account") rejected.is_national_account = true;
      renderCandidates();
      return;
    }
    for (const button of $$<HTMLButtonElement>("#nationalCandidates button")) button.disabled = unknown;
    const confirm = $<HTMLInputElement>('[name="confirm_separate"]');
    if (confirm) {
      confirm.disabled = unknown;
      if (!unknown) confirm.checked = false;
    }
  }

  function handleNationalCreationFailure(
    error: unknown,
    key: string,
    pending: CommandState[string] | undefined,
    startedRequest: Readonly<CommandRequest>,
    confirmation: NationalConfirmation | null | undefined,
    chooseCompany: boolean | undefined,
    separate: string | undefined,
    submit: string,
    renderCandidates: () => void,
  ): never {
    const classified = classifyCommandOutcome({ error });
    const outcome: CommandOutcome = classified.reason === "offline" && pending ? pending : classified;
    const unknown = outcome.status === "unknown" && outcome.reason !== "offline";
    state.nationalCreations = settleCommand(state.nationalCreations, key, unknown ? outcome : { status: "refused" });
    const fieldsNode = $<HTMLFieldSetElement>("#nationalCreationFields");
    if (fieldsNode) fieldsNode.disabled = unknown || Boolean(confirmation);
    const refusal = extractPayloadRefusal(error);
    updateNationalCandidatesOnFailure(confirmation, startedRequest, chooseCompany, refusal, unknown, renderCandidates);
    const submitNode = $("#dialogSubmit");
    if (submitNode) {
      submitNode.textContent = unknown ? "Check creation outcome" : confirmation ? `Create ${separate}` : submit;
    }
    if (unknown) throw new Error(commandMessage(outcome, "Creation") ?? "Creation could not be confirmed.");
    throw error;
  }

  function resolveNationalCreationArgs(
    data: FormData,
    pending: CommandState[string] | undefined,
    confirmation: NationalConfirmation | null | undefined,
    chooseCompany: boolean | undefined,
    separate: string | undefined,
    request: (data: FormData) => Record<string, unknown>,
  ): Record<string, unknown> | null {
    const company = chooseCompany
      ? confirmation?.candidates.find(({ id }) => id === data.get("company_id"))
      : undefined;
    if (company?.unavailable || company?.is_national_account === true) return null;
    if (!pending && confirmation && !company && data.get("confirm_separate") !== "on") {
      throw new Error(`Confirm this is a ${separate} before creating it.`);
    }
    if (pending?.request) return pending.request;
    if (confirmation) {
      return { ...confirmation.request, ...(company ? { company_id: company.id } : { force_new: true }) };
    }
    return request(data);
  }

  function nationalCreationForm({
    operationKey,
    context,
    title,
    submit,
    form,
    request,
    send,
    receiptId,
    success,
    accountId,
    separate,
    chooseCompany,
  }: NationalCreationFormOptions): void {
    const actor = state.selfActor;
    const key = `${actor}:${operationKey}`;
    const held = state.nationalCreations[key];
    let confirmation: NationalConfirmation | null | undefined = state.nationalConfirmations[key];
    const renderCandidates = () => {
      const onEdit = () => {
        delete state.nationalConfirmations[key];
        confirmation = null;
        renderCandidates();
        const fieldsNode = $<HTMLFieldSetElement>("#nationalCreationFields");
        if (fieldsNode) fieldsNode.disabled = false;
        const submitNode = $("#dialogSubmit");
        if (submitNode) submitNode.textContent = submit;
        const formError = $("#formError");
        if (formError) formError.hidden = true;
      };
      const pending = state.nationalCreations[key];
      const isHeld = Boolean(pending);
      const separateButton = $("#dialogSubmit");
      if (separateButton) {
        separateButton.classList.toggle("primary", !confirmation || isHeld);
        separateButton.classList.toggle("secondary", Boolean(confirmation) && !isHeld);
      }
      $("#nationalCandidates")?.remove();
      if (!confirmation) return;
      const candidateRows = renderNationalCandidateRows(confirmation, pending, isHeld);
      $("#dialogBody")?.append(
        ...childNodes(
          el(
            "div",
            { id: "nationalCandidates" },
            "\n      ",
            el("p", null, String(confirmation.hint ?? "")),
            "\n      ",
            el("ul", { class: "national-company-choices" }, candidateRows),
            "\n      ",
            el(
              "div",
              { class: "field" },
              el(
                "label",
                null,
                el("input", {
                  type: "checkbox",
                  name: "confirm_separate",
                  required: "",
                  checked: pending?.request.force_new ? "" : null,
                  disabled: isHeld ? "" : null,
                }),
                "\n        This is a separate company.",
              ),
            ),
            "\n      ",
            el(
              "button",
              { type: "button", class: "text-button", id: "nationalEditDetails", disabled: isHeld ? "" : null },
              "Edit account details",
            ),
            "\n    ",
          ),
        ),
      );
      wireNationalCandidatesPanel(key, onEdit);
    };
    const heldName = held ? String(held.request.name || held.request.deal_name || "") || null : null;
    openForm({
      context,
      title,
      submit: held ? "Check creation outcome" : confirmation ? `Create ${separate}` : submit,
      form,
      national: { name: heldName, disabled: Boolean(held || confirmation) },
      onSubmit: async (data) => {
        if (state.selfActor !== actor || (accountId && account()?.account_client_id !== accountId)) {
          throw new Error(
            "The account or signed-in partner changed. Reopen this form in its original account and session.",
          );
        }
        const pending = state.nationalCreations[key];
        const args = resolveNationalCreationArgs(data, pending, confirmation, chooseCompany, separate, request);
        if (!args) return false;
        const started = beginCommand(state.nationalCreations, { operationKey: key, args, newKey });
        if (!started.started) throw new Error("Creation is still being sent. Wait for the server to answer.");
        state.nationalCreations = started.state;
        const fieldsNode = $<HTMLFieldSetElement>("#nationalCreationFields");
        if (fieldsNode) fieldsNode.disabled = true;
        if (chooseCompany) renderCandidates();
        else for (const button of $$<HTMLButtonElement>("#nationalCandidates button")) button.disabled = true;
        try {
          const reply = await send(started.request);
          const result = isWriteReceipt(reply) ? reply : null;
          if (needsNationalConfirmation(separate, result, started.request)) {
            state.nationalCreations = settleCommand(state.nationalCreations, key, { status: "conflict" });
            confirmation = {
              request: started.request,
              candidates: result.candidates,
              ...(typeof result.hint === "string" ? { hint: result.hint } : {}),
            };
            state.nationalConfirmations[key] = confirmation;
            renderCandidates();
            const submitNode = $("#dialogSubmit");
            if (submitNode) submitNode.textContent = `Create ${separate}`;
            $("#nationalCandidates li button")?.focus();
            return false;
          }
          validateNationalCreationReceipt(result, receiptId);
        } catch (error) {
          handleNationalCreationFailure(
            error,
            key,
            pending,
            started.request,
            confirmation,
            chooseCompany,
            separate,
            submit,
            renderCandidates,
          );
        }
        state.nationalCreations = settleCommand(state.nationalCreations, key, { status: "ok" });
        delete state.nationalConfirmations[key];
        // Creation is confirmed independently of whether the subsequent read works.
        showToast(success);
        try {
          await loadHome();
        } catch {
          showToast("Creation confirmed. The board could not refresh; reload to see the current records.");
        }
        return true;
      },
    });
    renderCandidates();
    hydrateNationalCreationFields(held?.request || confirmation?.request);
  }

  function marketAgentPicker(optional = false) {
    return [
      el(
        "div",
        { class: "field" },
        el("label", { for: "agentSearch" }, "Search people"),
        "\n    ",
        el("input", { id: "agentSearch", maxlength: "100" }),
        "\n    ",
        el("button", { id: "agentFind", type: "button", class: "btn" }, "Find people"),
        "\n    ",
        el("small", { id: "agentSearchStatus", role: "status" }),
      ),
      "\n    ",
      el(
        "div",
        { class: "field" },
        el("label", { for: "agentPerson" }, "Market agent", optional ? " (optional)" : ""),
        "\n    ",
        el(
          "select",
          { id: "agentPerson", name: "agent_party_id", required: optional ? null : "" },
          el("option", { value: "" }, optional ? "No market agent" : "Choose a person"),
        ),
      ),
    ];
  }

  function wireMarketAgentPicker(): void {
    const input = $<HTMLInputElement>("#agentSearch");
    const people = $<HTMLSelectElement>("#agentPerson");
    const status = $("#agentSearchStatus");
    const findButton = $("#agentFind");
    if (!input || !people || !status || !findButton) return;
    let search: AbortController | undefined;
    const placeholder = people.options[0];
    const clear = () => {
      search?.abort();
      if (placeholder) people.replaceChildren(placeholder);
      else people.replaceChildren();
      people.value = "";
      status.textContent = "";
    };
    input.oninput = clear;
    findButton.onclick = async () => {
      clear();
      const query = input.value.trim();
      if (!query) {
        status.textContent = "Enter a name to find people.";
        return;
      }
      const request = new AbortController();
      search = request;
      status.textContent = "Finding people…";
      try {
        const matches = (await state.client?.searchPeople(query, request.signal)) ?? [];
        if (request.signal.aborted) return;
        const Option = document.defaultView?.Option ?? globalThis.Option;
        people.append(...matches.map(([id, name]) => new Option(name, id)));
        status.textContent = matches.length ? "" : "No people matched that name.";
      } catch {
        if (!request.signal.aborted) status.textContent = "People could not be loaded, so try again.";
      }
    };
  }

  function marketAgentForm(dealId: string): void {
    const operationKey = `market-agent:${dealId}`;
    const deal = state.deals.get(dealId);
    if (!deal) return;
    openForm({
      operationKey,
      title: `Market agent — ${deal.name}`,
      submit: "Save market agent",
      form: [el("p", null, "Current agent: ", String(deal.market_agent || "Unassigned")), marketAgentPicker()],
      onSubmit: async (data) => {
        let request: Record<string, unknown> | null | undefined = state.commands?.pending(operationKey);
        if (!request) {
          const party = data.get("agent_party_id");
          if (!party) throw new Error("Choose an existing person as the market agent.");
          request = { deal: dealId, agent_party_id: party, seen_change_id: deal.seen };
        }
        await appWrite(operationKey, request, async (args) => {
          const result = await state.client?.setMarketAgent(args);
          if (
            !isWriteReceipt(result) ||
            result.ok !== true ||
            result.error ||
            result.needs_confirm ||
            result.deal_id !== dealId
          ) {
            throw Object.assign(
              new Error("Market assignment receipt is incomplete. Check outcome before changing it."),
              {
                code: "unknown_outcome",
              },
            );
          }
          return result;
        });
        await loadHome();
        showToast(`Market agent confirmed on ${deal.name}`);
      },
    });
    wireMarketAgentPicker();
  }

  function accountOwnerField(id: string, owner: string | null | undefined) {
    return el(
      "div",
      { class: "field" },
      el("label", { for: id }, "Account owner"),
      el(
        "select",
        { id, name: "owner" },
        "\n    ",
        ["joe", "dell"].map((partner) =>
          el("option", { value: partner, selected: owner === partner ? "" : null }, actorName(partner)),
        ),
        "\n  ",
      ),
    );
  }

  function addAccountForm(): void {
    nationalCreationForm({
      operationKey: "account",
      context: "National accounts",
      title: "Add national account",
      submit: "Create account",
      form: [
        el(
          "div",
          { class: "field" },
          el("label", { for: "accountName" }, "Company name"),
          el("input", { id: "accountName", name: "name", required: "" }),
        ),
        "\n    ",
        accountOwnerField("accountOwner", state.selfActor),
      ],
      separate: "separate company",
      chooseCompany: true,
      request: (data) => ({
        name: String(data.get("name") || "").trim(),
        owner: String(data.get("owner")),
        next_deal_save: true,
      }),
      send: async (args) => {
        if (!state.client) throw new Error("Deal Room client is not initialized.");
        return state.client.createNationalAccount(args);
      },
      receiptId: "account_client_id",
      success: "National account created",
    });
  }

  function addMarketDealForm(): void {
    const selected = account();
    if (!selected) return;
    const accountId = selected.account_client_id;
    const form = [
      el(
        "div",
        { class: "field" },
        el("label", { for: "marketDealName" }, "Deal name"),
        el("input", { id: "marketDealName", name: "name", required: "" }),
      ),
      "\n    ",
      el(
        "div",
        { class: "field" },
        el("label", { for: "marketChoice" }, "Market"),
        "\n      ",
        el(
          "select",
          { id: "marketChoice", name: "market_id", required: "" },
          el("option", { value: "" }, "Choose a market"),
        ),
        "\n      ",
        el("small", { id: "marketChoicesStatus", role: "status" }),
        "\n      ",
        el("button", { id: "marketChoicesReload", type: "button", class: "btn", hidden: "" }, "Reload choices"),
      ),
      "\n    ",
      el(
        "div",
        { class: "field" },
        el("label", { for: "marketLocationMode" }, "Location"),
        el(
          "select",
          { id: "marketLocationMode", name: "location_mode" },
          "\n      ",
          el("option", { value: "existing" }, "Existing location"),
          el("option", { value: "new" }, "New location"),
        ),
      ),
      "\n    ",
      el(
        "div",
        { class: "field", id: "existingMarketLocation" },
        el("label", { for: "marketLocation" }, "Existing location"),
        "\n      ",
        el(
          "select",
          { id: "marketLocation", name: "client_id", required: "" },
          el("option", { value: "" }, "Choose a location"),
        ),
      ),
      "\n    ",
      el(
        "fieldset",
        { id: "newMarketLocation", hidden: "", disabled: "" },
        "\n      ",
        el(
          "div",
          { class: "field" },
          el("label", { for: "marketLocationKind" }, "Location type"),
          el(
            "select",
            { id: "marketLocationKind", name: "location_kind", required: "" },
            "\n        ",
            el("option", { value: "" }, "Choose a type"),
            el("option", { value: "person" }, "Person"),
            el("option", { value: "company" }, "Company"),
          ),
        ),
        "\n      ",
        el(
          "div",
          { class: "field" },
          el("label", { for: "marketLocationName" }, "Name"),
          el("input", { id: "marketLocationName", name: "location_name", required: "" }),
        ),
        "\n    ",
      ),
      "\n    ",
      marketAgentPicker(true),
    ];
    const owner = state.selfActor;
    nationalCreationForm({
      operationKey: `market:${accountId}`,
      accountId,
      context: selected.account_name || "National account",
      title: "Add market deal",
      submit: "Create market deal",
      form,
      request: (data) => {
        const name = String(data.get("name") || "").trim();
        const market_id = data.get("market_id");
        const market_agent_id = data.get("agent_party_id");
        const isNew = data.get("location_mode") === "new";
        const newLocationName = String(data.get("location_name") || "").trim();
        const newLocationKind = data.get("location_kind");
        const clientId = data.get("client_id");
        const location = isNew
          ? { new_location: { name: newLocationName, kind: newLocationKind } }
          : { client_id: clientId };
        if (!name || !market_id || !(isNew ? newLocationName && newLocationKind : clientId)) {
          throw new Error("Enter a deal name and choose a market and location.");
        }
        return {
          next_deal_save: true,
          account_client_id: accountId,
          name,
          market_id,
          owner,
          phase: "pending",
          reason: "start_up",
          ...location,
          ...(market_agent_id ? { market_agent_id } : {}),
        };
      },
      send: async (args) => {
        if (!state.client) throw new Error("Deal Room client is not initialized.");
        return state.client.createNationalMarketDeal(args);
      },
      receiptId: "deal_id",
      success: `Market deal added to ${selected.account_name}`,
    });
    wireMarketAgentPicker();
    const mode = $<HTMLSelectElement>("#marketLocationMode");
    const existing = $("#existingMarketLocation");
    const added = $<HTMLFieldSetElement>("#newMarketLocation");
    const market = $<HTMLSelectElement>("#marketChoice");
    const locationSelect = $<HTMLSelectElement>("#marketLocation");
    const status = $("#marketChoicesStatus");
    const reload = $("#marketChoicesReload");
    if (!mode || !existing || !added || !market || !locationSelect || !status || !reload) return;
    const updateMode = () => {
      const creating = mode.value === "new";
      existing.hidden = creating;
      locationSelect.disabled = creating;
      added.hidden = !creating;
      added.disabled = !creating;
    };
    mode.onchange = updateMode;
    const loadChoices = async () => {
      reload.hidden = true;
      status.textContent = "Loading markets and locations…";
      try {
        const choices = await state.client?.getMarketDealChoices(accountId);
        if (!choices) throw new Error("No choices available");
        const Option = document.defaultView?.Option ?? globalThis.Option;
        market.append(...choices.markets.map(([id, name]) => new Option(name, id)));
        locationSelect.append(...choices.locations.map(([id, name]) => new Option(name, id)));
        const firstOption = mode.options[0];
        if (firstOption) firstOption.disabled = !choices.locations.length;
        if (!choices.locations.length) mode.value = "new";
        updateMode();
        status.textContent = choices.markets.length ? "" : "No markets are available.";
      } catch {
        status.textContent = "Markets and locations could not be loaded.";
        reload.hidden = false;
      }
    };
    reload.onclick = loadChoices;
    void loadChoices();
  }

  function accountOwnerForm(): void {
    const selected = account();
    if (!selected) return;
    const operationKey = `national-owner:${selected.account_client_id}`;
    openForm({
      operationKey,
      draftKey: operationKey,
      context: selected.account_name || "National account",
      title: "Change account owner",
      submit: "Save owner",
      form: [accountOwnerField("newAccountOwner", selected.account_owner)],
      onSubmit: async (data) => {
        let request: Record<string, unknown> | null | undefined = state.commands?.pending(operationKey);
        if (!request) {
          const version = selected.base_version;
          if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
            throw new Error("Reload Deals before saving the account owner.");
          }
          request = {
            account_client_id: selected.account_client_id,
            owner: data.get("owner"),
            base_version: version,
            next_deal_save: true,
          };
        }
        await appWrite(operationKey, request, async (args) => {
          if (!state.client) throw new Error("Deal Room client is not initialized.");
          return state.client.setNationalAccountOwner(args);
        });
        try {
          await loadHome();
          showToast(`${selected.account_name} owner updated`);
        } catch {
          showToast("Owner saved. Reload Deals to see the current owner.");
        }
      },
    });
  }

  return { nextStepForm, parkDealForm, addAccountForm, addMarketDealForm, marketAgentForm, accountOwnerForm };
}
