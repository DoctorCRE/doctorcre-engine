import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { Icon, icons } from "./doc-chat-icons";

const searched = ".doc-chat__question, .doc-chat__answer, .doc-chat__visual";
// Controls and their copy notices are not part of what was asked or answered.
const skipped = "button, [role=status]";
const allMatches = "doc-find";
const currentMatch = "doc-find-current";

function textNodes(node: Node): Text[] {
  if (node instanceof Text) return [node];
  if (node instanceof Element && node.matches(skipped)) return [];
  return [...node.childNodes].flatMap(textNodes);
}

function textMatches(root: Element, pattern: RegExp) {
  const runs = new Map<Element, Text[]>();
  for (const node of textNodes(root)) {
    const block = node.parentElement?.closest("p, h1, h2, h3, li, th, td") ?? root;
    const run = runs.get(block) ?? [];
    run.push(node);
    runs.set(block, run);
  }
  return [...runs.values()].flatMap((nodes) => {
    let offset = 0;
    const points = nodes.map((node) => {
      const start = offset;
      offset += node.length;
      return { node, start, end: offset };
    });
    return [
      ...nodes
        .map((node) => node.data)
        .join("")
        .matchAll(pattern),
    ].flatMap((match) => {
      const end = match.index + match[0].length;
      const first = points.find((point) => point.end > match.index);
      const last = points.find((point) => point.end >= end);
      if (!first || !last) return [];
      const range = document.createRange();
      range.setStart(first.node, match.index - first.start);
      range.setEnd(last.node, end - last.start);
      return [range];
    });
  });
}

function findRanges(root: ParentNode, query: string): Range[] {
  const needle = query.trim();
  if (!needle) return [];
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  return [...root.querySelectorAll(searched)].flatMap((element) => textMatches(element, pattern));
}

const canHighlight = () => typeof Highlight === "function" && "highlights" in CSS;

function paint(ranges: readonly Range[], current: Range | undefined) {
  if (!canHighlight()) return false;
  CSS.highlights.set(allMatches, new Highlight(...ranges));
  if (current) CSS.highlights.set(currentMatch, new Highlight(current));
  else CSS.highlights.delete(currentMatch);
  return true;
}

function clearPaint() {
  if (!canHighlight()) return;
  CSS.highlights.delete(allMatches);
  CSS.highlights.delete(currentMatch);
}

// Scrolling only the pane keeps the fixed page still; scrollIntoView would also move clipped ancestors.
function reveal(pane: HTMLElement, target: DOMRect) {
  const box = pane.getBoundingClientRect();
  if (target.top >= box.top && target.bottom <= box.bottom) return;
  pane.scrollBy({ top: target.top - box.top - (box.height - target.height) / 2 });
}

function matchTarget(range: Range, highlighted: boolean) {
  const turn = range.startContainer.parentElement?.closest("li");
  return highlighted || !turn ? range.getBoundingClientRect() : turn.getBoundingClientRect();
}

function countLabel(query: string, total: number, index: number) {
  if (!query.trim()) return "";
  return total ? `${index + 1} of ${total}` : "0 matches";
}

export function FindBar({
  pane,
  revision,
  focusRequest,
  onClose,
}: {
  pane: RefObject<HTMLElement | null>;
  revision: unknown;
  focusRequest: number;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const [ranges, setRanges] = useState<Range[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const index = Math.min(active, Math.max(ranges.length - 1, 0));
  const current = ranges[index];

  useEffect(() => {
    if (focusRequest) input.current?.select();
  }, [focusRequest]);
  useEffect(() => clearPaint, []);
  useEffect(() => {
    const root = pane.current;
    setRanges(root && revision ? findRanges(root, query) : []);
  }, [pane, query, revision]);
  useEffect(() => {
    const highlighted = paint(ranges, current);
    const root = pane.current;
    if (root && current) reveal(root, matchTarget(current, highlighted));
  }, [pane, ranges, current]);

  function step(direction: 1 | -1) {
    if (ranges.length) setActive((index + direction + ranges.length) % ranges.length);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  }

  return (
    <search className="doc-chat__find">
      <input
        ref={input}
        type="text"
        aria-label="Find in chat"
        placeholder="Find in chat"
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      <span role="status">{countLabel(query, ranges.length, index)}</span>
      <button
        type="button"
        className="doc-chat__icon"
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
        disabled={!ranges.length}
        onClick={() => step(-1)}
      >
        <Icon path={icons.previous} />
      </button>
      <button
        type="button"
        className="doc-chat__icon"
        aria-label="Next match"
        title="Next match (Enter)"
        disabled={!ranges.length}
        onClick={() => step(1)}
      >
        <Icon path={icons.next} />
      </button>
      <button
        type="button"
        className="doc-chat__icon"
        aria-label="Close find"
        title="Close find (Esc)"
        onClick={onClose}
      >
        <Icon path={icons.remove} />
      </button>
    </search>
  );
}
