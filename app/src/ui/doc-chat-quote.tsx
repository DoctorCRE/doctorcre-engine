import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Box = Pick<DOMRect, "top" | "bottom" | "left" | "width">;
type Size = { width: number; height: number };
type Anchor = { text: string; rect: Box };

const gap = 8;

/** Centers the chip under the selection, or above it near the bottom edge, and keeps it inside the viewport. */
function chipPosition(rect: Box, chip: Size, viewport: Size) {
  const centered = rect.left + rect.width / 2 - chip.width / 2;
  const left = Math.max(gap, Math.min(centered, viewport.width - chip.width - gap));
  const below = rect.bottom + gap;
  const top = below + chip.height <= viewport.height - gap ? below : Math.max(gap, rect.top - chip.height - gap);
  return { left, top };
}

function selectedAnswer(pane: HTMLElement): Anchor | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const answer = (node instanceof Element ? node : node.parentElement)?.closest(".doc-chat__answer");
  const text = selection.toString().trim();
  return answer && pane.contains(answer) && text ? { text, rect: range.getBoundingClientRect() } : null;
}

/** Selecting text in a Doc answer offers to quote it into the composer; the partner still sends. */
export function SelectionQuote({
  pane,
  onQuote,
}: {
  pane: RefObject<HTMLElement | null>;
  onQuote(text: string): void;
}) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const holding = useRef(false);

  useEffect(() => {
    const root = pane.current;
    if (!root) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    const update = () => {
      if (!holding.current) setAnchor(selectedAnswer(root));
    };
    // A mouse drag settles on release; a touch selection settles through selection changes.
    root.addEventListener(
      "pointerdown",
      (event) => {
        holding.current = event.pointerType === "mouse";
      },
      { signal },
    );
    document.addEventListener(
      "pointerup",
      (event) => {
        // A tap on the chip may clear a touch selection; the chip keeps its text until its click.
        if (event.target instanceof Node && chip.current?.contains(event.target)) return;
        holding.current = false;
        update();
      },
      { signal },
    );
    document.addEventListener("selectionchange", update, { signal });
    root.addEventListener("scroll", update, { signal, passive: true });
    return () => listeners.abort();
  }, [pane]);

  useLayoutEffect(() => {
    const button = chip.current;
    if (!anchor || !button) return;
    const { left, top } = chipPosition(anchor.rect, button.getBoundingClientRect(), {
      width: document.documentElement.clientWidth,
      height: window.innerHeight,
    });
    button.style.left = `${left}px`;
    button.style.top = `${top}px`;
  }, [anchor]);

  if (!anchor) return null;
  return createPortal(
    <button
      ref={chip}
      type="button"
      className="v2-btn v2-btn--secondary doc-chat__quote-chip"
      onPointerDown={() => {
        holding.current = true;
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        holding.current = false;
        document.getSelection()?.removeAllRanges();
        setAnchor(null);
        onQuote(anchor.text);
      }}
    >
      Ask about this
    </button>,
    document.body,
  );
}
