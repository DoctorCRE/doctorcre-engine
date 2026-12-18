type FocusableElement = {
  dataset?: DOMStringMap | Record<string, string | undefined>;
  closest?(selector: string): FocusableElement | null;
  querySelector?(selector: string): FocusableElement | null;
  focus(options?: FocusOptions): void;
};

type BoardContainer = {
  contains(node: unknown): boolean;
  querySelectorAll(selector: string): Iterable<FocusableElement>;
  focus(options?: FocusOptions): void;
};

type FocusDocument = {
  activeElement: FocusableElement | null;
  body: unknown;
};

export type PreserveBoardFocusOptions = {
  board: BoardContainer;
  document: FocusDocument;
  paint: () => void;
  announce?: ((message: string) => void) | undefined;
};

function focusedControl(active: FocusableElement | null, id: string | undefined): string {
  if (!id || !active?.dataset) return "card";
  if (active.dataset.open === id) return "open";
  if (active.dataset.openClientWebsite === id) return "open-client-website";
  if (active.dataset.move === id) return "move";
  if (active.dataset.undoPhase === id) return "undo-phase";
  return "card";
}

/** Keep a keyboard user's place while a newer authoritative board replaces its cards. */
export function preserveBoardFocus({ board, document, paint, announce = () => {} }: PreserveBoardFocusOptions): void {
  const active = document.activeElement;
  const card = active && board.contains(active) ? (active.closest?.(".kanban-card") ?? null) : null;
  const id = card?.dataset?.id;
  const control = focusedControl(active, id);

  paint();
  if (!id) return;

  const focused = document.activeElement;
  if (focused !== document.body && focused !== active) return;

  const current = [...board.querySelectorAll(".kanban-card")].find((item) => item.dataset?.id === id);
  if (!current) {
    board.focus({ preventScroll: true });
    announce("That deal is no longer in this board view. Focus moved to the board.");
    return;
  }
  const target = control === "card" ? current : current.querySelector?.(`[data-${control}]`);
  (target || current).focus({ preventScroll: true });
}
