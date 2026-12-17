import type { CallPointer, PointerSample } from "../live-channel.ts";

type Anchor = PointerSample["anchor"];
type Spot = { readonly left: number; readonly top: number };
type PointerEventLike = { readonly target: EventTarget | null; readonly clientX: number; readonly clientY: number };

const names = { joe: "Joe", dell: "Dell" } as const satisfies Record<CallPointer["partner"], string>;
const anchors: readonly Anchor[] = ["row", "note", "next_step"];
const isAnchor = (value: string | undefined): value is Anchor => anchors.some((anchor) => anchor === value);
const unit = (value: number) => value >= 0 && value <= 1;

// Rows carry data-call-deal; named cells inside a row carry data-call-anchor.
function anchorCell(list: HTMLElement, { dealId, anchor }: Pick<PointerSample, "dealId" | "anchor">) {
  const row = [...list.querySelectorAll<HTMLElement>("[data-call-deal]")].find(
    (item) => item.dataset.callDeal === dealId,
  );
  return anchor === "row" ? row : row?.querySelector<HTMLElement>(`[data-call-anchor="${anchor}"]`);
}

// The local pointer as a fraction of the named cell under it.
export function samplePointer(list: HTMLElement, { target, clientX, clientY }: PointerEventLike): PointerSample | null {
  const win = list.ownerDocument.defaultView;
  if (!win || !(target instanceof win.Node)) return null;
  const element = target instanceof win.Element ? target : target.parentElement;
  const cell = element?.closest<HTMLElement>("[data-call-anchor], [data-call-deal]");
  const dealId = cell?.closest<HTMLElement>("[data-call-deal]")?.dataset.callDeal;
  const anchor = cell?.dataset.callAnchor ?? "row";
  if (!cell || !dealId || !list.contains(cell) || !isAnchor(anchor)) return null;
  const box = cell.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const x = (clientX - box.left) / box.width;
  const y = (clientY - box.top) / box.height;
  return unit(x) && unit(y) ? { dealId, anchor, x, y } : null;
}

// The same fraction of the receiver's own cell, or nothing when that spot is not visible.
export function placePointer(list: HTMLElement, sample: PointerSample): Spot | null {
  const cell = anchorCell(list, sample);
  if (!cell) return null;
  const box = cell.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const spot = { left: box.left + sample.x * box.width, top: box.top + sample.y * box.height };
  const hit = list.ownerDocument.elementFromPoint(spot.left, spot.top);
  return hit && cell.contains(hit) ? spot : null;
}

// A noninteractive layer that follows scroll, resize, reorder and filtering.
export function mountPeerPointers(list: HTMLElement) {
  const doc = list.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw Error("Peer pointers need a window");
  const layer = doc.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position: fixed; inset: 0; pointer-events: none; z-index: 10; overflow: hidden";
  doc.body.append(layer);
  const marks = new Map<CallPointer["partner"], HTMLElement>();
  let shown: readonly CallPointer[] = [];

  function paint(pointers: readonly CallPointer[] = shown) {
    shown = pointers;
    for (const [partner, mark] of marks) {
      if (pointers.some((pointer) => pointer.partner === partner)) continue;
      mark.remove();
      marks.delete(partner);
    }
    for (const pointer of pointers) {
      const mark = marks.get(pointer.partner) ?? doc.createElement("span");
      if (!mark.isConnected) {
        mark.dataset.callPointer = pointer.partner;
        mark.textContent = names[pointer.partner];
        mark.style.cssText =
          "position: absolute; left: 0; top: 0; padding: 2px var(--space-1); border-radius: var(--radius-2); font: var(--font-weight-strong) var(--font-size-small) var(--font-text); white-space: nowrap; background: var(--accent); color: var(--on-accent)";
        layer.append(mark);
        marks.set(pointer.partner, mark);
      }
      const spot = placePointer(list, pointer);
      mark.hidden = !spot;
      if (spot) mark.style.transform = `translate(${spot.left}px, ${spot.top}px)`;
    }
  }

  const repaint = () => paint();
  const listeners = new win.AbortController();
  // eslint-disable-next-line no-restricted-syntax -- The overlay follows any scroller until the call view unmounts.
  win.addEventListener("scroll", repaint, { capture: true, passive: true, signal: listeners.signal });
  win.addEventListener("resize", repaint, { passive: true, signal: listeners.signal });
  const observer = new win.MutationObserver(repaint);
  observer.observe(list, { childList: true, subtree: true, attributes: true });
  return {
    paint,
    dispose() {
      listeners.abort();
      observer.disconnect();
      layer.remove();
    },
  };
}
