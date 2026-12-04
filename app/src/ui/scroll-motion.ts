// Scroll cues that css/scroll-motion.css draws. Nothing is marked at rest:
// - a scroller carries data-scrolled once it leaves its top, so sticky headers can separate;
// - a sideways strip that overflows carries data-scroll-overflow-start/end on each side that has more;
// - with motion on, readers carry --scroll-progress, portal photos --media-drift, and feed items that start
//   below the fold wait as data-reveal="below" until they scroll into view.
// Progress and drift are set here rather than with CSS scroll timelines: a scroll-driven animation never
// finishes, so it would hold any wait for the page's animations to end.
const REST = 2;
const REVEAL = [
  ".deal-updates .deal-note",
  ".knowledge-list > li",
  ".portal-thread > li",
  ".portal-content article",
].join(",");
const STRIP = ".critical-dates, .knowledge-filters, .portal-deal-switcher ul";
const READER = ":root, .app-layout-main, .activity-side > .activity-list, .playbook-inspector-body";
const MEDIA = ".portal-media";

type Flag = "scrolled" | "reveal" | "scrollOverflowStart" | "scrollOverflowEnd";

export function motionReduced(document: Document): boolean {
  return (
    document.documentElement.dataset.motion === "reduced" ||
    document.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches === true
  );
}

/** Starts the scroll cues for a document and returns their teardown. */
export function mountScrollMotion(document: Document = globalThis.document): () => void {
  const view = document.defaultView;
  const root = document.documentElement;
  // A page without layout (a test DOM) has nothing to scroll.
  if (typeof view?.matchMedia !== "function" || typeof view.ResizeObserver !== "function") return () => {};
  const reduce = view.matchMedia("(prefers-reduced-motion: reduce)");
  const seen = new WeakSet<Element>();

  // The regions that clip an item; the lowest visible line among them and the window is its fold.
  const clipsOf = (node: Element | null, clipping: Map<Element, boolean>, clips: Element[] = []): Element[] => {
    if (!node || node === document.body) return clips;
    const clipped = clipping.get(node) ?? /auto|scroll|hidden|clip/.test(view.getComputedStyle(node).overflowY);
    clipping.set(node, clipped);
    return clipsOf(node.parentElement, clipping, clipped ? [...clips, node] : clips);
  };
  const foldOf = (clips: Element[]) =>
    Math.min(view.innerHeight, ...clips.map((clip) => clip.getBoundingClientRect().bottom));
  // Rows wait until they rise above their fold. Checking position rather than visibility also frees a row a
  // jump scroll carried straight past the window, so nothing stays faint.
  const waiting = new Map<HTMLElement, Element[]>();
  let checking = 0;
  const release = () => {
    checking = 0;
    const risen = [...waiting].filter(
      ([item, clips]) => !item.isConnected || item.getBoundingClientRect().top < foldOf(clips),
    );
    for (const [item] of risen) {
      waiting.delete(item);
      item.dataset.reveal = "in";
      item.addEventListener("animationend", () => flag(item, "reveal", false), { once: true });
    }
  };
  const check = () => {
    // eslint-disable-next-line no-restricted-syntax -- A single frame per burst of scrolls while rows wait; teardown cancels it.
    if (waiting.size) checking ||= view.requestAnimationFrame(release);
  };
  // Only an item wholly below its region's fold waits; anything a partner can already see stays put.
  // Every position is read before any item is marked, so a long feed costs one layout.
  const holdBelowFold = (items: Element[]) => {
    const clipping = new Map<Element, boolean>();
    const below = items
      .filter((item): item is HTMLElement => item instanceof view.HTMLElement && !seen.has(item))
      .filter((item) => item.getClientRects().length > 0)
      .map((item) => {
        seen.add(item);
        const clips = clipsOf(item.parentElement, clipping);
        return { item, clips, low: item.getBoundingClientRect().top >= foldOf(clips) };
      })
      .filter(({ low }) => low);
    for (const { item, clips } of below) {
      item.dataset.reveal = "below";
      waiting.set(item, clips);
    }
  };

  const strips = new WeakSet<Element>();
  const measureEdges = (list: Element[]) => {
    const edges = list.map((strip) => {
      const start = Math.abs(strip.scrollLeft);
      const more = strip.scrollWidth - strip.clientWidth;
      return { strip, start: more > 0 && start > REST, end: more > 0 && more - start > REST };
    });
    for (const { strip, start, end } of edges) {
      if (!(strip instanceof view.HTMLElement)) continue;
      flag(strip, "scrollOverflowStart", start);
      flag(strip, "scrollOverflowEnd", end);
    }
  };
  const resized = new view.ResizeObserver((entries) => measureEdges(entries.map(({ target }) => target)));

  const drift = () => {
    const frames = [...document.querySelectorAll<HTMLElement>(MEDIA)];
    const boxes = frames.map((frame) => frame.getBoundingClientRect());
    const height = view.innerHeight;
    frames.forEach((frame, index) => {
      const box = boxes[index];
      if (!box) return;
      const through = (height - box.top) / (height + box.height);
      frame.style.setProperty("--media-drift", (Math.min(1, Math.max(0, through)) * 2 - 1).toFixed(3));
    });
  };

  const onScroll = ({ target }: Event) => {
    const scroller = target === document ? root : target;
    if (!(scroller instanceof view.HTMLElement)) return;
    flag(scroller, "scrolled", scroller.scrollTop > REST);
    check();
    if (strips.has(scroller)) measureEdges([scroller]);
    if (motionReduced(document)) return;
    if (scroller.matches(READER)) {
      const range = scroller.scrollHeight - scroller.clientHeight;
      scroller.style.setProperty("--scroll-progress", range > 0 ? (scroller.scrollTop / range).toFixed(4) : "0");
    }
    if (scroller === root) drift();
  };

  let pending: Element[] = [];
  let frame = 0;
  const scan = () => {
    frame = 0;
    const roots = pending;
    pending = [];
    const live = roots.filter((node) => node.isConnected);
    for (const strip of live.flatMap((node) => within(node, STRIP))) {
      if (strips.has(strip)) continue;
      strips.add(strip);
      resized.observe(strip);
    }
    if (!motionReduced(document)) holdBelowFold(live.flatMap((node) => within(node, REVEAL)));
    if (!motionReduced(document)) drift();
    check();
  };
  const queue = (node: Element) => {
    pending.push(node);
    // eslint-disable-next-line no-restricted-syntax -- A single frame per burst of page changes; teardown cancels it.
    frame ||= view.requestAnimationFrame(scan);
  };
  const added = new view.MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) if (node instanceof view.Element) queue(node);
  });
  // A closed <details> hides its feed; its items are measured once it opens.
  const onToggle = ({ target }: Event) => {
    if (target instanceof view.HTMLDetailsElement && target.open) queue(target);
  };
  const still = () => {
    waiting.clear();
    for (const item of document.querySelectorAll<HTMLElement>("[data-reveal]")) flag(item, "reveal", false);
    for (const item of document.querySelectorAll<HTMLElement>(`${READER}, ${MEDIA}`)) {
      item.style.removeProperty("--scroll-progress");
      item.style.removeProperty("--media-drift");
    }
  };
  const onMotion = () => {
    if (motionReduced(document)) still();
  };
  const motion = new view.MutationObserver(onMotion);

  const passive = { capture: true, passive: true };
  document.addEventListener("scroll", onScroll, passive);
  document.addEventListener("toggle", onToggle, { capture: true });
  view.addEventListener("resize", check);
  reduce.addEventListener("change", onMotion);
  motion.observe(root, { attributes: true, attributeFilter: ["data-motion"] });
  added.observe(document.body, { childList: true, subtree: true });
  queue(document.body);

  return () => {
    document.removeEventListener("scroll", onScroll, passive);
    document.removeEventListener("toggle", onToggle, { capture: true });
    view.removeEventListener("resize", check);
    reduce.removeEventListener("change", onMotion);
    for (const observer of [motion, added, resized]) observer.disconnect();
    for (const id of [frame, checking]) if (id) view.cancelAnimationFrame(id);
    still();
  };
}

function within(node: Element, selector: string): Element[] {
  return [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)];
}

function flag(element: HTMLElement, key: Flag, on: boolean) {
  if (on && element.dataset[key] !== "true") element.dataset[key] = "true";
  else if (!on && key in element.dataset) delete element.dataset[key];
}
