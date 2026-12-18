// Native close events are queued. An earlier close must not clear a reopened dialog.
export function onDialogClosed(dialog: HTMLDialogElement | null, cleanup: (event: Event) => void): () => void {
  const closed = (event: Event) => {
    if (dialog && !dialog.open) cleanup(event);
  };
  dialog?.addEventListener("close", closed);
  return () => dialog?.removeEventListener("close", closed);
}
