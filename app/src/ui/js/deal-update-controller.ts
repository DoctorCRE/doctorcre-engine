import type { mountDealDate } from "../deal-overview-side.ts";
import { dom } from "../dom.ts";
import { businessDay } from "./business-date.ts";
import { type CommandRequest, type CommandState, pendingCommand, type performCommand } from "./command-feedback.ts";
import type { createDealMoveController, ReviewedStep, StepArgs } from "./deal-move-controller.ts";
import { isClosedDeal } from "./deal-review-model.ts";
import {
  type DealActionRow,
  dealStepVersion,
  dealUpdateKey,
  nextStepKey,
  partnerDealStep,
} from "./local-deals-model.ts";
import { noteText } from "./pipeline-model.ts";
import { clearPrivateTextDrafts, privateTextDraft } from "./private-session.ts";
import { formatCalendarDate } from "./visual-system.ts";

type UpdateDetail = {
  deal: ReviewedStep & Parameters<typeof isClosedDeal>[0] & { seen?: number | undefined };
  next_deal_saves?: boolean;
  next_actions?: readonly DealActionRow[] | null | undefined;
};
type DealUpdatePorts = {
  readonly $: <T extends HTMLElement = HTMLElement>(id: string) => T;
  readonly document: Document;
  readonly window: Pick<Window, "sessionStorage">;
  readonly state: {
    readonly selfActor: string | null;
    readonly panelDeal: string | null;
    readonly panelDetail: UpdateDetail | null;
    readonly nextDealSaves: boolean;
  };
  readonly field: (value: unknown, key: string) => unknown;
  readonly requiredChild: <T extends Element = HTMLElement>(root: ParentNode, selector: string) => T;
  readonly readPanelDetail: (id: string) => Promise<UpdateDetail | null>;
  readonly getCommandState: () => CommandState;
  readonly setCommandState: (state: CommandState) => void;
  readonly forgetUpdate: (key: string) => void;
  readonly closeActivityFind: () => void;
  readonly clearSharedNotes: () => void;
  readonly resetDeniedPanel: () => void;
  readonly disposeDeniedActivity: () => void;
  readonly showPanelTitle: (name: string) => void;
  readonly mountDealDate: typeof mountDealDate;
  readonly repeatDateMessage: string;
  readonly newKey: () => string;
  readonly performCommand: typeof performCommand;
  readonly sendStepCommand: (request: Readonly<CommandRequest>) => Promise<unknown>;
  readonly runFollowUp: ReturnType<typeof createDealMoveController>["runFollowUp"];
  readonly refreshBoard: (reason: string) => void;
  readonly refreshPanel: (options?: { changed?: boolean }) => Promise<unknown>;
  readonly clearStepUndoForSuccessor: (id: string | undefined) => void;
};

type FormWith<Fields> = HTMLFormElement & { readonly elements: HTMLFormControlsCollection & Fields };

type UpdateDraft = {
  id: string;
  text: string;
  step: string;
  date: string;
  cadence: string;
  reviewed: ReviewedStep;
  noteSaved: boolean;
  conflict?: boolean;
  message?: string;
  sending?: boolean;
  stepStarted?: boolean;
};
type DealDateEditor = ReturnType<typeof mountDealDate>;
type UpdateForm = FormWith<{
  text: HTMLTextAreaElement;
  step: HTMLTextAreaElement;
  date: HTMLInputElement;
  cadence?: HTMLSelectElement;
}>;

function requirePanelDetail(detail: UpdateDetail | null) {
  if (!detail) throw new TypeError("No deal detail is open.");
  return detail;
}

export function createDealUpdateController(ports: DealUpdatePorts) {
  const {
    $,
    document,
    window,
    state,
    field,
    requiredChild,
    readPanelDetail,
    getCommandState,
    setCommandState,
    forgetUpdate,
    closeActivityFind,
    clearSharedNotes,
    resetDeniedPanel,
    disposeDeniedActivity,
    showPanelTitle,
    mountDealDate,
    newKey,
    performCommand,
    sendStepCommand,
    runFollowUp,
    refreshBoard,
    refreshPanel,
    clearStepUndoForSuccessor,
  } = ports;
  const { el, fragment } = dom(document);
  let activityNoteDrafts = new Map<string, string>();
  let updateDraft: UpdateDraft | null = null;
  const updateDrafts = new Map<string, UpdateDraft>();
  let draftActor: string | null = null;
  function bindDraftActor(actor: string | null) {
    if (draftActor === actor) return;
    closeActivityFind();
    clearPrivateTextDrafts(window, draftActor);
    draftActor = actor;
    updateDrafts.clear();
    activityNoteDrafts = new Map();
    clearSharedNotes();
    updateDraft = null;
    for (const key of Object.keys(getCommandState())) {
      if (key.startsWith("deal-update:")) forgetUpdate(key);
    }
  }
  function updateKey(id: string | null | undefined) {
    return dealUpdateKey(state.selfActor, id);
  }
  function updateTextDraft(id: string) {
    return privateTextDraft(window, draftActor, "deal-update", id);
  }
  function discardUpdate(id: string) {
    updateTextDraft(id).write("");
    updateDrafts.delete(id);
    if (updateDraft?.id === id) updateDraft = null;
  }
  function refusePanelDetail(error: unknown) {
    const status = field(error, "status");
    const code = field(field(error, "payload"), "error");
    if (
      status !== 401 &&
      status !== 403 &&
      code !== "unauthorized" &&
      code !== "not_authenticated" &&
      code !== "forbidden"
    )
      return false;
    resetDeniedPanel();
    bindDraftActor(null);
    disposeDeniedActivity();
    showPanelTitle("Deal");
    $("workspaceFacts").replaceChildren();
    $("panelBody").replaceChildren(
      fragment(
        el(
          "p",
          { role: "status" },
          "Unavailable. Sign in to reload this record. ",
          el("a", { href: "/auth/login" }, "Sign in"),
          " ",
          el("button", { class: "btn", type: "button", "data-refresh-detail": "" }, "Retry"),
        ),
      ),
    );
    return true;
  }
  function canEditOwnDealStep<Detail extends UpdateDetail>(detail: Detail | null): detail is Detail {
    return Boolean(state.nextDealSaves || detail?.next_deal_saves) && Number.isSafeInteger(detail?.deal.seen);
  }
  function reviewedDealStep(detail: UpdateDetail | null): ReviewedStep {
    if (!canEditOwnDealStep(detail)) return requirePanelDetail(detail).deal;
    const currentStep = partnerDealStep(detail, state.selfActor);
    return { currentStep, next_step: currentStep?.description, next_date: currentStep?.due_on };
  }
  function editableStepDate(reviewed: ReviewedStep) {
    const date = reviewed.next_date || "";
    return reviewed.currentStep !== undefined && !reviewed.currentStep?.repeat_cadence && date < businessDay()
      ? ""
      : date;
  }
  const dealDateInputs = new WeakMap<HTMLInputElement, DealDateEditor>();
  function enhanceDealDate(input: HTMLInputElement | null, label: string, changed?: (raw: string) => void) {
    if (!input || dealDateInputs.has(input)) return;
    const editor = mountDealDate(input, label, changed);
    dealDateInputs.set(editor.field, editor);
  }
  function setDealDate(input: HTMLInputElement, value: string) {
    const editor = dealDateInputs.get(input);
    if (editor) editor.setValue(value);
    else input.value = value;
  }
  function resolvedDealDate(input: HTMLInputElement) {
    const editor = dealDateInputs.get(input);
    return editor ? editor.day : input.value || null;
  }

  function updateStepChanged(draft: UpdateDraft, day: string | null | undefined) {
    return (
      draft.step.trim() !== noteText(draft.reviewed.next_step).trim() ||
      day === undefined ||
      (day ?? "") !== editableStepDate(draft.reviewed) ||
      draft.cadence !== (draft.reviewed.currentStep?.repeat_cadence ?? "")
    );
  }
  function syncUpdateForm() {
    const form = $<UpdateForm>("detailUpdateForm");
    if (!form || !state.panelDeal) return;
    const pending = pendingCommand(getCommandState(), updateKey(state.panelDeal));
    const pendingStep = pendingCommand(getCommandState(), nextStepKey(state.panelDeal));
    bindDraftActor(state.selfActor);
    const draft = openUpdateDraft(state.panelDeal);
    form.elements.text.value = pending ? String(pending.request.text) : draft.text;
    form.elements.text.disabled = Boolean(pending) || draft.noteSaved || !state.selfActor;
    form.elements.step.value = draft.step;
    if (form.elements.date.value !== draft.date) setDealDate(form.elements.date, draft.date);
    const busy = Boolean(pending || pendingStep);
    if (form.elements.cadence) syncStepRepeat(form, form.elements.cadence, draft, busy);
    const changed = updateStepChanged(draft, resolvedDealDate(form.elements.date));
    syncUpdateDateHint(form, draft);
    form.elements.step.disabled = form.elements.date.disabled = busy || !state.selfActor;
    dealDateInputs.get(form.elements.date)?.setDisabled(form.elements.date.disabled);
    syncUpdateButtons(form, draft, { pending, pendingStep, changed });
    if (!pending) $("detailUpdateStatus").textContent = draftStatusText(draft);
    if (pending) $("detailUpdateStatus").textContent = pending.message || "Saving update…";
  }
  function openUpdateDraft(dealId: string) {
    if (!updateDraft || updateDraft.id !== dealId) {
      const reviewed = reviewedDealStep(state.panelDetail);
      updateDraft = updateDrafts.get(dealId) || {
        id: dealId,
        text: updateTextDraft(dealId).read(),
        step: noteText(reviewed.next_step),
        date: editableStepDate(reviewed),
        cadence: reviewed.currentStep?.repeat_cadence ?? "",
        reviewed,
        noteSaved: false,
      };
      updateDrafts.set(dealId, updateDraft);
    }
    return updateDraft;
  }
  function syncStepRepeat(form: UpdateForm, repeat: HTMLSelectElement, draft: UpdateDraft, busy: boolean) {
    $("dealStepRepeatLabel").hidden = repeat.hidden = draft.reviewed.currentStep?.set_from === "call";
    repeat.value = draft.cadence;
    repeat.disabled = busy || !state.selfActor;
    const min =
      draft.reviewed.currentStep?.repeat_cadence && draft.reviewed.next_date && draft.reviewed.next_date < businessDay()
        ? draft.reviewed.next_date
        : businessDay();
    form.elements.date.min = min;
    const calendar = form.elements.date.closest("fieldset")?.querySelector<HTMLInputElement>('input[type="date"]');
    if (calendar) calendar.min = min;
    requiredChild($("detailNextStepEditor"), "summary").textContent = draft.reviewed.currentStep
      ? "Edit step"
      : "Add step";
  }
  function syncUpdateDateHint(form: UpdateForm, draft: UpdateDraft) {
    const overdue =
      !isClosedDeal(requirePanelDetail(state.panelDetail).deal) &&
      Boolean(draft.reviewed.next_date && draft.reviewed.next_date < businessDay());
    $("detailUpdateDateHint").hidden = !overdue;
    if (overdue) form.elements.date.setAttribute("aria-describedby", "detailUpdateDateHint");
    else form.elements.date.removeAttribute("aria-describedby");
  }
  function syncUpdateButtons(
    form: UpdateForm,
    draft: UpdateDraft,
    {
      pending,
      pendingStep,
      changed,
    }: {
      pending: ReturnType<typeof pendingCommand>;
      pendingStep: ReturnType<typeof pendingCommand>;
      changed: boolean;
    },
  ) {
    const canSaveStepOnly = draft.reviewed.currentStep !== undefined;
    const button = requiredChild<HTMLButtonElement>(form, 'button[type="submit"]');
    button.disabled = pending?.status === "pending" || pendingStep?.status === "pending" || !state.selfActor;
    const noteOnly = draft.text.trim() && !changed && !draft.noteSaved;
    const saveLabel = canSaveStepOnly ? (noteOnly ? "Save note" : "Save next step") : "Add update";
    button.textContent = pending || pendingStep ? "Check outcome" : saveLabel;
    requiredChild(form, "[data-review-update-step]").hidden = !draft.conflict;
    const discard = requiredChild<HTMLButtonElement>(form, "[data-discard-update]");
    discard.hidden = !(pending || pendingStep || draft.text || changed);
    discard.disabled = Boolean(pending || pendingStep);
  }
  function draftStatusText(draft: UpdateDraft) {
    if (draft.noteSaved) return draft.message || "Update added; next step still needs to be saved.";
    return draft.text ? "Unsent draft" : draft.message || "";
  }
  function validateUpdateStep(draft: UpdateDraft, form: UpdateForm, day: string | null | undefined) {
    $<HTMLDetailsElement>("detailNextStepEditor").open = true;
    if (!draft.step.trim()) {
      $("detailUpdateStatus").textContent = "Enter a next step";
      form.elements.step.focus();
      return false;
    }
    if (day === undefined) {
      $("detailUpdateStatus").textContent = form.elements.date.validationMessage;
      form.elements.date.focus();
      return false;
    }
    if (draft.cadence && !day) {
      $("detailUpdateStatus").textContent = ports.repeatDateMessage;
      form.elements.date.focus();
      return false;
    }
    const keepsRepeatDate = draft.reviewed.currentStep?.repeat_cadence && day === draft.reviewed.next_date;
    if (!keepsRepeatDate && day && day < businessDay()) {
      $("detailUpdateStatus").textContent =
        day === draft.reviewed.next_date
          ? "Current next date is overdue. Enter a new date today or later."
          : "Next date must be today or later";
      form.elements.date.focus();
      return false;
    }
    return true;
  }
  function saveEngineDealStep(draft: UpdateDraft, day: string | null | undefined) {
    const operationKey = nextStepKey(draft.id);
    const pending = pendingCommand(getCommandState(), operationKey);
    const current = draft.reviewed.currentStep;
    const seen = dealStepVersion(current);
    if (seen === undefined)
      return { status: "conflict", message: "The current step could not be checked. Review it before saving." };
    const what = draft.step.trim();
    const fields = { due_on: day, repeat_cadence: draft.cadence || null };
    const args = seen
      ? {
          id: seen.next_step_id,
          action: "changes",
          seen_change_id: seen.change_id,
          strict_version: true,
          ...fields,
          ...(what !== current?.description && { what }),
        }
      : { action: "create", deal_id: draft.id, what, ...fields };
    return performCommand({
      operationKey,
      args: pending?.request ?? args,
      getState: getCommandState,
      setState: setCommandState,
      newKey,
      call: sendStepCommand,
    });
  }
  // False when there is nothing to save or the step conflicts; the form then says what to do.
  function updateReady(
    form: UpdateForm,
    draft: UpdateDraft,
    { pending, text, changed }: { pending: ReturnType<typeof pendingCommand>; text: string; changed: boolean },
  ) {
    const stepOnly = draft.reviewed.currentStep !== undefined && changed;
    if (!pending && !text && !draft.noteSaved && !stepOnly) {
      $("detailUpdateStatus").textContent =
        draft.reviewed.currentStep !== undefined ? "Enter a new next step or change the date." : "Enter an update";
      return false;
    }
    if (changed && draft.conflict) {
      requiredChild(form, "[data-review-update-step]").focus();
      return false;
    }
    return true;
  }
  async function saveUpdate(id: string) {
    const key = updateKey(id);
    const pending = pendingCommand(getCommandState(), key);
    if (pending?.status === "pending" || !state.selfActor || draftActor !== state.selfActor) return;
    const form = $<UpdateForm>("detailUpdateForm");
    const text = form?.elements.text.value.trim();
    const draft = updateDraft;
    if (!draft) return;
    const actor = state.selfActor;
    const step = draft.step.trim();
    const day = resolvedDealDate(form.elements.date);
    const changed = updateStepChanged(draft, day);
    if (!updateReady(form, draft, { pending, text, changed })) return;
    const pendingStep = pendingCommand(getCommandState(), nextStepKey(id));
    if (changed && !pendingStep && !validateUpdateStep(draft, form, day)) return;
    if (draft.sending) return;
    if (!draft.stepStarted && pendingCommand(getCommandState(), nextStepKey(id))) {
      $("detailUpdateStatus").textContent = "Resolve the pending next step before adding an update.";
      return;
    }
    draft.sending = true;
    try {
      const noteArgs = pending?.request || { deal: id, text };
      if (!draft.noteSaved && (pending || text) && !(await saveUpdateNote(id, draft, actor, noteArgs))) return;
      if (changed && !(await saveUpdateStep(id, draft, { form, day, step, pendingStep }))) return;
      await finishUpdate(id, draft, { actor, changed, form });
    } finally {
      draft.sending = false;
    }
  }
  // False when the note was not confirmed or the partner changed while it saved.
  async function saveUpdateNote(id: string, draft: UpdateDraft, actor: string, args: StepArgs) {
    const promise = runFollowUp(updateKey(id), { verb: "add-deal-note", args, summary: "Deal update" });
    syncUpdateForm();
    const result = await promise;
    refreshBoard("deal-update");
    if (result?.status !== "ok") {
      if (state.panelDeal === id && $("detailUpdateStatus"))
        $("detailUpdateStatus").textContent = result?.message || "Update not confirmed";
      return false;
    }
    if (actor !== state.selfActor || draftActor !== actor) return false;
    draft.noteSaved = true;
    updateTextDraft(id).write("");
    return true;
  }
  // False when the step was invalid or not confirmed; a refusal leaves its reason on the form.
  async function saveUpdateStep(
    id: string,
    draft: UpdateDraft,
    {
      form,
      day,
      step,
      pendingStep,
    }: {
      form: UpdateForm;
      day: ReturnType<typeof resolvedDealDate>;
      step: string;
      pendingStep: ReturnType<typeof pendingCommand>;
    },
  ) {
    if (!pendingStep && !validateUpdateStep(draft, form, day)) return false;
    draft.stepStarted = true;
    const request = form.elements.cadence
      ? saveEngineDealStep(draft, day)
      : runFollowUp(nextStepKey(id), {
          verb: "set-next-step",
          args: { deal: id, text: step, next_date: day },
          reviewed: draft.reviewed,
          summary: "Next step",
        });
    syncUpdateForm();
    const result = await request;
    if (result?.status !== "ok") {
      showStepRefusal(id, draft, result);
      return false;
    }
    clearStepUndoForSuccessor(draft.reviewed.currentStep?.id);
    return true;
  }
  function showStepRefusal(id: string, draft: UpdateDraft, result: unknown) {
    const code = field(result, "code");
    draft.conflict =
      field(result, "status") === "conflict" ||
      code === "open_step_exists" ||
      code === "step_ended" ||
      code === "not_found";
    draft.message = `${draft.noteSaved ? "Update added; next step not saved. " : ""}${field(result, "hint") || field(result, "message") || "Review the current next step and retry."}`;
    if (state.panelDeal === id && $("detailUpdateStatus")) {
      syncUpdateForm();
      $("detailUpdateStatus").textContent = draft.message;
      if (draft.conflict) requiredChild($("detailUpdateForm"), "[data-review-update-step]").focus();
      else $("detailUpdateStatus").scrollIntoView({ block: "center" });
    }
  }
  async function finishUpdate(
    id: string,
    draft: UpdateDraft,
    { actor, changed, form }: { actor: string; changed: boolean; form: UpdateForm },
  ) {
    if (actor !== state.selfActor || draftActor !== actor) return;
    if (changed && form.elements.cadence && form.isConnected)
      $<HTMLDetailsElement>("detailNextStepEditor").open = false;
    if (state.panelDeal === id) await refreshPanel({ changed });
    if (actor !== state.selfActor || draftActor !== actor) return;
    discardUpdate(id);
    if (changed) refreshBoard("deal-update");
    if (state.panelDeal === id) {
      syncUpdateForm();
      if (updateDraft?.id === id) {
        updateDraft.message = draft.noteSaved ? "Update added" : "Next step saved.";
        syncUpdateForm();
      }
    }
  }
  let activityNoteSending = false;
  function writeActivityNoteDraft(id: string, draft: string | undefined) {
    if (draft === undefined) activityNoteDrafts.delete(id);
    else activityNoteDrafts.set(id, draft);
    if (state.panelDeal !== id) return;
    const value = draft ?? "";
    for (const note of [$<HTMLTextAreaElement>("overviewNote"), $<HTMLTextAreaElement>("activityNote")]) {
      if (note && note.value !== value) note.value = value;
    }
  }
  async function saveActivityNote(id: string, formId: string) {
    if ($(formId)?.dataset.sharedNote) return;
    const drafts = activityNoteDrafts;
    const draft = drafts.get(id) ?? "";
    const text = draft.trim();
    if (!text || !state.selfActor || activityNoteSending) {
      const status = $(formId)?.querySelector('[role="status"]');
      if (status && !text) status.textContent = "Enter a note";
      return;
    }
    activityNoteSending = true;
    writeActivityNoteDraft(id, undefined);
    try {
      const result = await runFollowUp(`activity-note:${id}`, {
        verb: "add-deal-note",
        args: { deal: id, text },
        summary: "Deal note",
      });
      if (drafts !== activityNoteDrafts) return;
      if (result?.status !== "ok") {
        if (!drafts.has(id)) writeActivityNoteDraft(id, draft);
        if (state.panelDeal === id) {
          const status = $(formId)?.querySelector('[role="status"]');
          if (status) status.textContent = result?.message || "Note not confirmed";
        }
        return;
      }
      refreshBoard("deal-update");
      if (state.panelDeal === id) await refreshPanel();
    } finally {
      activityNoteSending = false;
    }
  }
  function discardDraft() {
    const id = state.panelDeal;
    if (!id || pendingCommand(getCommandState(), updateKey(id)) || pendingCommand(getCommandState(), nextStepKey(id)))
      return;
    discardUpdate(id);
    syncUpdateForm();
    ($("detailNoteEditor") ? $<HTMLTextAreaElement>("dealUpdateStep") : $<HTMLTextAreaElement>("dealUpdate")).focus();
  }
  function reviewDraftStep() {
    if (!updateDraft?.conflict) return;
    const draft = updateDraft;
    void readPanelDetail(draft.id)
      .then((detail) => {
        if (updateDraft !== draft || draftActor !== state.selfActor) return;
        draft.reviewed = reviewedDealStep(detail);
        draft.conflict = false;
        const next = noteText(draft.reviewed.next_step) || "None";
        const date = formatCalendarDate(draft.reviewed.next_date) || "no date";
        draft.message = `Current next step is ${next} (${date}). Review your changes and save again.`;
        syncUpdateForm();
      })
      .catch(() => {
        if (updateDraft === draft) $("detailUpdateStatus").textContent = "Could not read the current next step.";
      });
  }

  function writeUpdateDraft(key: "text" | "step" | "cadence", value: string) {
    if (!updateDraft) return;
    updateDraft[key] = value;
    if (key === "text") updateTextDraft(updateDraft.id).write(updateDraft.text);
    syncUpdateForm();
  }

  return {
    bindDraftActor,
    canEditOwnDealStep,
    clearNoteDraft: (id: string) => activityNoteDrafts.delete(id),
    discardDraft,
    discardUpdate,
    enhanceDealDate,
    getNoteDraft: (id: string) => activityNoteDrafts.get(id) ?? "",
    getUpdateDraft: () => updateDraft,
    refusePanelDetail,
    resetUpdateDraft: () => {
      updateDraft = null;
    },
    resolvedDealDate,
    reviewDraftStep,
    saveActivityNote,
    saveUpdate,
    setDealDate,
    syncUpdateForm,
    updateStepChanged,
    writeActivityNoteDraft,
    writeUpdateDraft,
  };
}
