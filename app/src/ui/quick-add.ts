import { isStorageUnavailable, reportAppFailure } from "./failure-report.ts";
import { blocksShortcut } from "./keyboard-input.ts";
import { type IconName, icon } from "./primitives/icons.ts";
import { type CaptureHost, type CaptureTransport, capturePanel, createCaptureHost } from "./quick-capture.ts";

type CreateKind = "prospect" | "deal";
type RecordKind = "step" | "note" | "critical-date";
type AddKind = CreateKind | RecordKind;
type PartyAction = "step" | "note";
type PartyTarget = {
  kind: "lead" | "vendor";
  id: string;
  label: string;
  actor?: "joe" | "dell";
  disabledReason?: string;
};
type Target = PartyTarget | { kind: "deal"; id: string; label: string; engineSaves?: boolean };
type AddRequest = { kind: CreateKind } | { kind: RecordKind; target: Target };
type Host = {
  disabledReason(kind: AddKind): string | null;
  activeRecord(): Target | null;
  canTarget(kind: RecordKind, target: Target): boolean;
  targets(kind: RecordKind): readonly Target[] | Promise<readonly Target[]>;
  openForm(request: AddRequest, opener: HTMLElement): boolean;
  capture?: CaptureHost;
};

type DealAction = { kind: CreateKind } | { kind: RecordKind; deal: string };
type DealForms = {
  activeRecord(): Target | null;
  targets(): readonly Target[];
  disabledReason(kind: AddKind): string | null;
  canAdd(kind: RecordKind, deal: string): boolean;
  openForm(action: DealAction): boolean;
};

export const quickAddDeals: { forms?: DealForms | undefined } = {};
export const quickAddParty: {
  forms?: { activeRecord(): PartyTarget | null; refresh(): void };
} = {};

export const stepUnavailable = "This Deals view requires an update to save a step.";

const pendingKey = "doctorcre.quick-switcher.open-add-deal";

function routeQuickAdd(action: DealAction) {
  const url = new URL("/deals", location.href);
  for (const key of ["mode", "actor"]) {
    const value = new URLSearchParams(location.search).get(key);
    if (value) url.searchParams.set(key, value);
  }
  if ("deal" in action) url.searchParams.set("deal", action.deal);
  try {
    sessionStorage.setItem(pendingKey, action.kind === "deal" ? "1" : JSON.stringify(action));
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not hand off a Quick Add action.", error);
    return false;
  }
  location.assign(url);
  return true;
}

export function createQuickAddCapture(transport: Omit<CaptureTransport, "openCriticalDate">) {
  return createCaptureHost({
    ...transport,
    openCriticalDate: (subject) =>
      subject.kind === "deal" && openQuickAddDealForm({ kind: "critical-date", deal: subject.id }),
  });
}

export function openQuickAddDealForm(action: DealAction) {
  const forms = quickAddDeals.forms;
  if (forms && "deal" in action) return forms.openForm(action);
  return forms?.openForm(action) || routeQuickAdd(action);
}

export function takeQuickAdd(deal: string | null): DealAction | null {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    sessionStorage.removeItem(pendingKey);
    if (raw === "1" && !deal) return { kind: "deal" };
    if (!raw) return null;
    const action: unknown = JSON.parse(raw);
    if (!action || typeof action !== "object" || !("kind" in action)) return null;
    const { kind } = action;
    if (kind === "prospect" && !deal) return { kind };
    if (
      deal &&
      "deal" in action &&
      action.deal === deal &&
      (kind === "step" || kind === "note" || kind === "critical-date")
    )
      return { kind, deal };
  } catch (error) {
    if (!isStorageUnavailable(error) && !(error instanceof SyntaxError)) {
      reportAppFailure("Could not restore a Quick Add action.", error);
    }
  }
  return null;
}

export function createQuickAddButton(root: Document) {
  const button = root.createElement("button");
  button.type = "button";
  button.className = "quick-add-trigger v2-btn v2-btn--quiet v2-btn--icon";
  button.dataset.quickAddTrigger = "";
  button.setAttribute("aria-label", "Quick add");
  button.setAttribute("aria-haspopup", "dialog");
  button.append(icon("plus"));
  return button;
}

const choices = [
  { kind: "step", label: "Step", glyph: "check" },
  { kind: "note", label: "Note", glyph: "pane" },
  { kind: "prospect", label: "Prospect", glyph: "target" },
  { kind: "deal", label: "Deal", glyph: "board" },
  { kind: "critical-date", label: "Critical date", glyph: "calendar" },
] as const satisfies readonly { kind: AddKind; label: string; glyph: IconName }[];

const targetIcons = { deal: "board", lead: "target", vendor: "home" } as const;

const blockingDialog =
  'dialog:modal, [role="dialog"]:popover-open, :is([role="dialog"][aria-modal="true"], [role="alertdialog"]):not([hidden], dialog:not([open]))';

function activeDialog(root: Document) {
  return root.querySelector(blockingDialog);
}

export function mountQuickAdd(trigger: HTMLButtonElement, host: Host) {
  const root = trigger.ownerDocument;
  let active: { dialog: HTMLDialogElement; opener: HTMLElement } | undefined;

  const makeButton = (label: string, choose: () => void) => {
    const button = root.createElement("button");
    button.type = "button";
    button.className = "v2-btn v2-btn--quiet";
    button.textContent = label;
    button.addEventListener("click", choose);
    return button;
  };

  const makeRow = (label: string, glyph: IconName, choose: () => void, more: boolean) => {
    const button = makeButton(label, choose);
    const name = root.createElement("span");
    name.textContent = label;
    button.classList.add("quick-add-row");
    button.replaceChildren(icon(glyph), name);
    if (more) button.append(icon("right"));
    return button;
  };

  const dismiss = () => {
    const panel = active;
    if (!panel) return;
    active = undefined;
    panel.dialog.close();
    panel.dialog.remove();
    const opener = panel.opener.getClientRects().length ? panel.opener : trigger;
    opener.focus({ preventScroll: true });
  };

  const showDialog = (dialog: HTMLDialogElement, opener: HTMLElement) => {
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener("close", () => {
      if (active?.dialog === dialog) dismiss();
    });
    active = { dialog, opener };
    root.body.append(dialog);
    dialog.showModal();
  };

  const dialogParts = (title: string) => {
    const dialog = root.createElement("dialog");
    dialog.className = "quick-add";
    dialog.setAttribute("aria-label", title);
    const header = root.createElement("header");
    header.className = "v2-pane-band";
    const heading = root.createElement("h2");
    heading.textContent = title;
    header.append(heading);
    const content = root.createElement("div");
    content.className = "v2-pane-body";
    const footer = root.createElement("footer");
    footer.className = "v2-pane-actions";
    dialog.append(header);
    return { dialog, heading, content, footer };
  };

  const show = (opener: HTMLElement, message?: string) => {
    const dialogInUse = activeDialog(root);
    if (active || (dialogInUse && !dialogInUse.contains(opener))) return false;
    const { dialog, heading, content, footer } = dialogParts("Add a record");
    const cancel = makeButton("Cancel", dismiss);
    heading.tabIndex = -1;
    dialog.append(content, footer);
    if (message) {
      const status = root.createElement("p");
      status.setAttribute("role", "status");
      status.textContent = message;
      heading.after(status);
    }
    const complete = (request: AddRequest) => {
      if (host.disabledReason(request.kind)) {
        showChoices();
        return;
      }
      dismiss();
      openForm(request, opener);
    };
    const showTargets = async (kind: RecordKind) => {
      heading.textContent = "Choose a record";
      const results = root.createElement("div");
      results.setAttribute("aria-live", "polite");
      results.textContent = "Loading eligible records…";
      const back = makeButton("Back", showChoices);
      back.prepend(icon("left"));
      content.replaceChildren(results);
      footer.replaceChildren(back, cancel);
      heading.focus();
      try {
        const targets = await host.targets(kind);
        if (!results.isConnected) return;
        const eligible = targets.filter((target) => host.canTarget(kind, target));
        results.replaceChildren();
        for (const target of eligible) {
          results.append(
            makeRow(
              target.label,
              targetIcons[target.kind],
              () => {
                if (host.canTarget(kind, target)) complete({ kind, target });
                else void showTargets(kind);
              },
              true,
            ),
          );
        }
        if (!eligible.length) results.textContent = "No eligible records";
        if (root.activeElement === heading) (results.querySelector("button") ?? back).focus();
      } catch {
        results.textContent = "Could not load eligible records. Go back and try again.";
        if (root.activeElement === heading) back.focus();
      }
    };
    const select = (kind: AddKind) => {
      if (host.disabledReason(kind)) {
        showChoices();
        return;
      }
      if (kind === "deal" || kind === "prospect") {
        complete({ kind });
        return;
      }
      const target = host.activeRecord();
      if (target && host.canTarget(kind, target)) complete({ kind, target });
      else void showTargets(kind);
    };
    function showChoices() {
      heading.textContent = "Add a record";
      content.replaceChildren();
      footer.replaceChildren(cancel);
      for (const { kind, label, glyph } of choices) {
        const choice = makeRow(label, glyph, () => select(kind), kind !== "deal" && kind !== "prospect");
        content.append(choice);
        const reason = host.disabledReason(kind);
        if (reason) {
          choice.disabled = true;
          const status = root.createElement("p");
          status.textContent = reason;
          content.append(status);
        }
      }
      const { capture } = host;
      if (capture)
        content.append(makeRow("Capture a note or reminder", "bell", () => openCapture(capture, opener), true));
      (content.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? cancel).focus();
    }
    showDialog(dialog, opener);
    showChoices();
    return true;
  };

  const openForm = (request: AddRequest, opener: HTMLElement) => {
    if (!host.openForm(request, opener)) show(opener, "Could not open the form. Try again.");
  };

  const openCapture = (capture: CaptureHost, opener: HTMLElement) => {
    dismiss();
    const { dialog, content } = dialogParts("Capture a note or reminder");
    content.append(capturePanel(root, capture, dismiss));
    dialog.append(content);
    showDialog(dialog, opener);
    dialog.querySelector("textarea")?.focus();
  };

  const editParty = (
    kind: PartyAction,
    target: PartyTarget,
    opener: HTMLElement,
    save: (text?: string) => Promise<"saved" | "refused" | "pending" | "previous" | "open-step">,
  ) => {
    if (active) return false;
    const name = kind === "step" ? "Step" : "Note";
    const { dialog, content, footer } = dialogParts(`Add ${kind}`);
    const record = root.createElement("p");
    record.textContent = target.label;
    const form = root.createElement("form");
    const label = root.createElement("label");
    label.textContent = name;
    const field = root.createElement("textarea");
    field.rows = 3;
    field.maxLength = 10000;
    field.required = true;
    label.append(field);
    const submit = root.createElement("button");
    submit.type = "submit";
    submit.className = "v2-btn v2-btn--secondary";
    submit.textContent = `Save ${kind}`;
    const close = makeButton("Cancel", dismiss);
    const status = root.createElement("p");
    status.setAttribute("role", "status");
    content.append(record, label, status);
    footer.append(submit, close);
    form.append(content, footer);
    dialog.append(form);
    let pending = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = field.value.trim();
      if (submit.disabled || (!pending && !text)) return;
      field.readOnly = submit.disabled = true;
      status.textContent = "Saving…";
      const result = await save(pending ? undefined : text).catch((): "refused" => "refused");
      if (!dialog.open) return;
      pending = result === "pending";
      status.textContent = {
        saved: `${name} saved.`,
        previous: `Earlier save confirmed. Save your ${kind} when ready.`,
        "open-step": "You already have an open step for this record. Finish it before adding another.",
        pending: "The save could not be confirmed. Check outcome to retry the same request.",
        refused: `Could not save this ${kind}. Check that the record is still open and try again.`,
      }[result];
      if (result === "saved") {
        field.disabled = true;
        submit.hidden = true;
        close.textContent = "Done";
        close.focus();
      } else {
        submit.disabled = false;
        field.readOnly = pending;
        submit.textContent = pending ? "Check outcome" : `Save ${kind}`;
        (pending ? submit : field).focus();
      }
    });
    showDialog(dialog, opener);
    field.focus();
    return true;
  };

  const click = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const opener = event.target.closest("button[data-quick-add-trigger]");
    if (opener instanceof HTMLButtonElement) show(opener);
  };
  trigger.setAttribute("data-quick-add-trigger", "");
  root.addEventListener("click", click);
  return {
    handleShortcut(event: KeyboardEvent, sequencePending: boolean) {
      if (
        event.key.toLowerCase() !== "n" ||
        event.defaultPrevented ||
        event.repeat ||
        sequencePending ||
        blocksShortcut(event) ||
        activeDialog(root)
      )
        return;
      const focused = root.activeElement;
      const opener = focused instanceof HTMLElement && focused !== root.body ? focused : trigger;
      if (show(opener)) event.preventDefault();
    },
    newDeal(opener: HTMLElement) {
      const editor = root.querySelector<HTMLDialogElement>("dialog#addDealDialog[open]");
      if (editor) {
        if (!editor.contains(root.activeElement))
          (editor.querySelector<HTMLElement>("[autofocus]:enabled") ?? editor).focus();
        return;
      }
      for (const dialog of Array.from(root.querySelectorAll(blockingDialog)).reverse()) {
        if (dialog instanceof HTMLElement && dialog.matches(":popover-open")) dialog.hidePopover();
        else if (dialog instanceof HTMLDialogElement) dialog.requestClose();
        else dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      }
      if (activeDialog(root)) return;
      if (host.disabledReason("deal")) show(opener);
      else openForm({ kind: "deal" }, opener);
    },
    editParty,
    dismiss,
    dispose() {
      root.removeEventListener("click", click);
      dismiss();
    },
  };
}
