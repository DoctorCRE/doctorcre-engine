export type PendingSaveKey = {
  signature: string;
  key: string;
};

export function nextIdempotencyKey(
  previous: PendingSaveKey | null,
  signature: string,
  generate: () => string = () => crypto.randomUUID(),
): PendingSaveKey {
  if (previous?.signature === signature) return previous;
  return { signature, key: generate() };
}

const fieldValues = (form: HTMLFormElement) =>
  JSON.stringify(
    Array.from(form.elements, (field) =>
      field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio")
        ? field.checked
        : field instanceof HTMLInputElement ||
            field instanceof HTMLSelectElement ||
            field instanceof HTMLTextAreaElement
          ? field.value
          : null,
    ),
  );

/**
 * A Settings section's Save turns orange only while its fields differ from what was last loaded or saved.
 * The page that owns the form fills and saves it; `settled` says whether the save that just ended was kept.
 */
export function markSaveWhenChanged(form: HTMLFormElement, save: HTMLButtonElement, settled: () => boolean) {
  let baseline = fieldValues(form);
  let edited = false;
  const paint = () => {
    const changed = fieldValues(form) !== baseline;
    save.classList.toggle("v2-btn--primary", changed);
    save.classList.toggle("v2-btn--secondary", !changed);
  };
  const rebase = () => {
    edited = false;
    baseline = fieldValues(form);
    paint();
  };
  form.addEventListener("focusin", () => {
    if (!edited) rebase();
  });
  const edit = () => {
    edited = true;
    paint();
  };
  form.addEventListener("input", edit);
  form.addEventListener("change", edit);
  new MutationObserver((records) => {
    const finished = records.some((record) => record.attributeName === "data-disabled" && record.oldValue === "true");
    const shown = records.some((record) => record.attributeName === "hidden") && !form.hidden;
    if ((finished && form.dataset.disabled === "false" && settled()) || (shown && !edited)) rebase();
    else paint();
  }).observe(form, { attributes: true, attributeFilter: ["data-disabled", "hidden"], attributeOldValue: true });
  paint();
}
