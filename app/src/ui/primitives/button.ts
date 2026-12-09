import { type IconName, icon } from "./icons.ts";

export type ButtonKind = "primary" | "secondary" | "quiet" | "ghost";
export type ButtonOptions = {
  kind: ButtonKind;
  label: string;
  icon?: IconName;
  iconOnly?: boolean;
  busy?: boolean;
  disabled?: boolean;
};

export function button(options: ButtonOptions): HTMLButtonElement {
  const control = document.createElement("button");
  control.classList.add("v2-btn", `v2-btn--${options.kind}`);
  control.type = "button";
  control.disabled = options.disabled ?? false;
  if (options.icon) control.append(icon(options.icon));
  if (options.iconOnly) {
    control.setAttribute("aria-label", options.label);
    control.classList.add("v2-btn--icon");
  } else {
    const label = document.createElement("span");
    label.textContent = options.label;
    control.append(label);
  }
  setButtonBusy(control, options.busy ?? false, options.label);
  return control;
}

export function setButtonBusy(control: HTMLButtonElement, busy: boolean, label = control.textContent ?? "") {
  if (!busy) {
    if (control.hasAttribute("aria-busy")) control.removeAttribute("aria-disabled");
    control.removeAttribute("aria-busy");
    control.querySelector(".v2-spinner")?.remove();
    if (!control.classList.contains("v2-btn--icon")) control.removeAttribute("aria-label");
    return;
  }
  if (control.getAttribute("aria-busy") === "true") return;
  control.setAttribute("aria-busy", "true");
  control.setAttribute("aria-disabled", "true");
  control.setAttribute("aria-label", control.getAttribute("aria-label") ?? label);
  const spinner = icon("spinner");
  spinner.classList.add("v2-spinner");
  control.append(spinner);
}

// Keep the control in the focus order while a durable decision is pending.
export function onButtonAction(control: HTMLButtonElement, action: () => void) {
  control.addEventListener("click", () => {
    if (control.getAttribute("aria-disabled") !== "true") action();
  });
}
