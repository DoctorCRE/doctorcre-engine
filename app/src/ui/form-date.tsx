import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { mountDateInput } from "./date-input.ts";

type FormDateOptions = {
  name: string;
  label: string;
  value?: string | null | undefined;
  min?: string | undefined;
  required?: boolean | undefined;
  description?: string | undefined;
  onEdit?: ((text: string) => void) | undefined;
};

export function mountFormDate(
  host: HTMLElement,
  { name, label, value = null, min, required = false, description, onEdit }: FormDateOptions,
) {
  const resolved = host.ownerDocument.createElement("input");
  resolved.type = "hidden";
  resolved.name = name;
  const allows = (day: string) => !min || day >= min;
  const initialDay = mountDateInput(host, {
    label,
    value,
    required,
    allows,
    onChange(day, text) {
      resolved.value = day ?? "";
      resolved.dispatchEvent(new Event("input", { bubbles: true }));
      onEdit?.(day ?? text);
    },
  });
  const text = host.querySelector<HTMLInputElement>('input[type="text"]');
  if (!text) throw new Error("Date input unavailable");
  resolved.value = initialDay ?? "";
  if (description) text.setAttribute("aria-describedby", description);
  const picker = host.querySelector<HTMLInputElement>('input[type="date"]');
  if (picker && min) picker.min = min;
  host.querySelector('[role="group"]')?.classList.add("field-row");
  host.append(resolved);
  return text;
}

export function FormDate({
  name,
  label,
  value,
  min,
  required,
  description,
  disabled,
  onEdit,
}: FormDateOptions & { disabled?: boolean }) {
  const host = useRef<HTMLFieldSetElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const edit = useEffectEvent((text: string) => onEdit?.(text));
  useLayoutEffect(() => {
    if (host.current) input.current = mountFormDate(host.current, { name, label, value, min, required, onEdit: edit });
  }, [name, label, value, min, required]);
  useLayoutEffect(() => {
    if (description) input.current?.setAttribute("aria-describedby", description);
    else input.current?.removeAttribute("aria-describedby");
  });
  return <fieldset className="deal-date-input field" ref={host} disabled={disabled} />;
}
