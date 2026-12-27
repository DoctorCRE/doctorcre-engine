import {
  Fragment,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { createBoundedRoot } from "./error-boundary.tsx";
import { isStorageUnavailable, reportAppFailure } from "./failure-report.ts";
import { icon } from "./primitives/icons.ts";
import {
  arrowPath,
  DAY_WIDTH,
  dayOf,
  labelLayout,
  MIN_BAR_WIDTH,
  scale,
  shortDate,
  spanBox,
  spentWidth,
  weekdayDate,
  yearOf,
  ZOOMS,
  type Zoom,
} from "./timeline-scale.ts";

export type TimelinePhase =
  | "pending"
  | "research"
  | "site_selection"
  | "negotiation"
  | "legal"
  | "due_diligence"
  | "closing"
  | "closed";

export type TimelinePartner = "Dell" | "Joe";

interface TimelineRowBase {
  id: string;
  name: string;
  phase: TimelinePhase;
  when?: string | undefined;
  note?: string;
}

export type TimelineTodo = TimelineRowBase & { proofConflict?: boolean; parentId?: string } & (
    | { kind: "todo"; state: "done"; start: string; end: string }
    | {
        kind: "todo";
        state: "current";
        start: string;
        end: string;
        progress?: string | undefined;
        overTypical?: boolean;
        atRisk?: boolean | undefined;
      }
    | {
        kind: "todo";
        state: "expected";
        start: string;
        end: string;
        length?: string | undefined;
        atRisk?: boolean | undefined;
      }
    | { kind: "todo"; state: "stale"; start: string }
    | { kind: "todo"; state: "unrecorded" }
    | { kind: "todo"; state: "waiting" }
    | { kind: "todo"; state: "checked" }
  );

export type TimelineStep = TimelineRowBase & { kind: "step"; owner: TimelinePartner; start: string } & (
    | { state: "done"; end: string }
    | { state: "open"; due: string }
    | { state: "undated" }
  );

export type TimelineDate = TimelineRowBase & {
  kind: "date";
  day: string;
  state: "confirmed" | "proposed" | "expected";
  atRisk?: boolean | undefined;
  detail?: string | undefined;
};

export type TimelineRow = TimelineTodo | TimelineStep | TimelineDate;
export interface TimelinePhaseBar {
  phase: TimelinePhase;
  start: string;
  end: string;
}

export interface TimelineGroup {
  id: string;
  name: string;
  count?: string;
  done?: boolean;
  bar?: TimelinePhaseBar | undefined;
  bars?: readonly TimelinePhaseBar[];
  href?: string;
  attention?: string | undefined;
  owner?: TimelinePartner | undefined;
  signing?: { day: string; recorded: boolean } | undefined;
  startsFolded: boolean;
  rows: readonly TimelineRow[];
}

export type TimelineLink =
  | { kind: "workflow"; from: string; to: string }
  | { kind: "deadline"; from: string; to: string; atRisk?: boolean | undefined };

export interface TimelineProps {
  // Folds are remembered per chart, so a deal's plan and Deals Timeline keep their own.
  foldKey: string;
  today: string;
  from: string;
  to: string;
  groups: readonly TimelineGroup[];
  links?: readonly TimelineLink[];
}

type TimelineViewProps = TimelineProps & {
  phaseFolds: ReturnType<typeof useTimelineFolds>;
  controls?: ReactNode;
  cornerLabel?: ReactNode;
  toolsHost?: HTMLElement | undefined;
  board?: boolean;
  reveal?:
    | {
        group: string;
        row?: string | undefined;
        day: string;
        focus?: boolean;
        fallbackIndex?: number;
        fit?: "item" | "milestone";
      }
    | undefined;
  onOpen?: (id: string) => void;
  // The days of the deal's work: the chart opens at the finest zoom that shows them whole.
  focus?: { from: string; to: string } | undefined;
  changeDate?:
    | {
        source: (id: string) => TimelineRow | undefined;
        canMove: (row: TimelineRow) => boolean;
        preview: { id: string; day: string } | null;
        busy: boolean;
        show: (change: { id: string; day: string } | null) => void;
        begin: (id: string) => (day: string, grip: HTMLButtonElement) => void;
      }
    | undefined;
};

type Folds = Record<string, boolean>;
type Tone = "default" | "late" | "soon";
type Measure = (text: string) => number;

const ZOOM_LABEL: Record<Zoom, string> = { day: "Day", week: "Week", month: "Month" };
const rowId = (uid: string, row: TimelineRow) => `${uid}-${row.id}`;
const foldStorage = (key: string) => `doctorcre.timeline-folds.${key}`;
const isNearDay = (day: number, now: number) => day >= now && day <= now + 7;
const optTone = (tone: Tone) => (tone === "default" ? undefined : tone);

function readFolds(key: string): Folds {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(foldStorage(key)) ?? "{}");
    if (!saved || typeof saved !== "object") return {};
    return Object.fromEntries(Object.entries(saved).filter(([, folded]) => typeof folded === "boolean"));
  } catch {
    return {};
  }
}

export function useTimelineFolds(key: string) {
  return useState(() => readFolds(key));
}

function writeFolds(key: string, folds: Folds) {
  try {
    localStorage.setItem(foldStorage(key), JSON.stringify(folds));
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not save timeline folds.", error);
  }
}

// How much of the dates is in view beside the sticky list column.
const visibleTrack = (scroller: HTMLElement | null, corner: HTMLElement | null) =>
  (scroller?.clientWidth ?? 0) - (corner?.offsetWidth ?? 0);

const DATE_ROW_BOTTOM = 40; // A 16px date label starts at 24px.
// Half the widest date label, so a label only touches the Today pill when its text would.
const DATE_LABEL_HALF = 12;
const COVERABLE_LABELS =
  '.timeline-bar[data-label-pos="beside"] .timeline-bar-name, .timeline-diamond-label, .timeline-group-date-label, .timeline-date, .timeline-month > span';
const CHECK_WIDTH = 12;
const UNDATED_MIN_WIDTH = 60;
const UNDATED_TAIL_DAYS = 4;
const DEFAULT_ROW_HEIGHT = 34;
const DIAMOND_HALF = 8.5;
// A date mark starts this far before its diamond's centre (.timeline-date-mark in timeline.css).
const MARK_LEAD = 9;
const BESIDE_CUTOUT_OFFSET = 13;
const DIAMOND_LABEL_OFFSET = 14;
// Flipped labels clear an incoming arrow tip (10px) + arrowhead depth (4.5px) before the diamond's centre.
const FLIPPED_DIAMOND_LABEL_OFFSET = 20;
const GROUP_LABEL_OFFSET = 9;
// A folded date's name either covers its bar's end or leaves at least this much bar after it.
const LABEL_TAIL = 24;
const DIAMOND_DETAIL_GAP = 8;
const CUTOUT_PAD_Y = 6;
const TIP_LEFT_GAP = 4;
const TIP_RIGHT_GAP = 8;
const TIP_OFFSET = 6;

// Days kept clear before the work, and after it for the last mark's name.
const FIT_LEAD_DAYS = 7;
const FIT_TAIL_DAYS = 28;
// The finest zoom that shows the work whole, centred; work too long even for Month ends near the right edge.
function fitView(focus: { from: string; to: string }, visible: number): { zoom: Zoom; middle: number } {
  const first = dayOf(focus.from) - FIT_LEAD_DAYS;
  const last = dayOf(focus.to) + 1 + FIT_TAIL_DAYS;
  const zoom = ZOOMS.find((z) => (last - first) * DAY_WIDTH[z] <= visible) ?? "month";
  const middle =
    zoom === "month" && (last - first) * DAY_WIDTH.month > visible
      ? last - visible / DAY_WIDTH.month / 2
      : (first + last) / 2;
  return { zoom, middle };
}

// Marks the chart while it is being scrolled, so the scrollbar can show only then.
function useScrollCue(scroller: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const start = () => {
      node.dataset.scrolling = "";
    };
    const end = () => delete node.dataset.scrolling;
    node.addEventListener("scroll", start, { passive: true });
    node.addEventListener("scrollend", end);
    return () => {
      node.removeEventListener("scroll", start);
      node.removeEventListener("scrollend", end);
    };
  }, [scroller]);
}

// The phone board pins a › over the dates' right end while later dates lie beyond it (timeline.css).
function scrollCueWidth(scroller: HTMLElement, scrollLeft = scroller.scrollLeft) {
  const head = scroller.querySelector(".timeline-head");
  if (!head || Math.ceil(scrollLeft + scroller.clientWidth) >= scroller.scrollWidth) return 0;
  return parseFloat(getComputedStyle(head, "::after").inlineSize) || 0;
}

function foldedDateOverlapsSigning(label: HTMLElement, bounds: DOMRect, cue: number) {
  const track = label.closest(".timeline-track");
  const barEnd = Math.min(
    cue,
    ...[...(track?.querySelectorAll(".timeline-phase-bar") ?? [])].map((bar) => bar.getBoundingClientRect().right),
  );
  const tail = barEnd - bounds.right;
  label.style.setProperty("--tail", tail > 0 && tail < LABEL_TAIL ? `${Math.ceil(tail)}px` : "0px");
  const signing = track?.querySelector(".timeline-group-signing");
  return [...(signing?.children ?? [])].some((part) => {
    const box = part.getBoundingClientRect();
    return !part.hasAttribute("data-covered") && bounds.left < box.right + 2 && bounds.right > box.left - 2;
  });
}

// The visible diamonds whose names would run past the chart's right edge but fit on their left.
function flippedDiamonds(node: HTMLElement, edge: number, cue: number) {
  const flipped = new Set<string>();
  const extra = FLIPPED_DIAMOND_LABEL_OFFSET - DIAMOND_LABEL_OFFSET;
  for (const mark of node.querySelectorAll<HTMLElement>("[data-row] .timeline-date-mark")) {
    const diamond = mark.querySelector(".timeline-diamond")?.getBoundingClientRect();
    const id = mark.closest<HTMLElement>("[data-row]")?.dataset.row;
    if (!diamond || !id) continue;
    if (diamond.left < edge || diamond.right > cue - 2) continue;
    const center = diamond.left + diamond.width / 2;
    const rightWidth = mark.offsetWidth - (mark.hasAttribute("data-flip") ? extra : 0);
    const fitsRight = center - MARK_LEAD + rightWidth <= cue - 2;
    if (!fitsRight && center + MARK_LEAD - (rightWidth + extra) >= edge) flipped.add(id);
  }
  return flipped;
}

const sameIds = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

// A flipped diamond's label sits clear of incoming arrowheads on its left, and so does its arrow cutout.
function placeCutouts(cutouts: readonly Cutout[], boxes: ReadonlyMap<string, RowBox>, flipped: ReadonlySet<string>) {
  return cutouts.map((cutout) => {
    const box = flipped.has(cutout.id) ? boxes.get(cutout.id) : undefined;
    return box?.kind === "date"
      ? { ...cutout, x: box.spec.center - FLIPPED_DIAMOND_LABEL_OFFSET + 3 - cutout.width }
      : cutout;
  });
}

// Hide labels whose text would be cut off by the sticky list column.
function useCoveredLabels(
  scroller: RefObject<HTMLElement | null>,
  corner: RefObject<HTMLElement | null>,
  board: boolean | undefined,
  [flipped, setFlipped]: readonly [ReadonlySet<string>, (next: ReadonlySet<string>) => void],
) {
  const cover = useCallback(() => {
    const node = scroller.current;
    if (!node) return;
    const edge = (corner.current?.getBoundingClientRect().right ?? 0) + 1;
    const right = node.getBoundingClientRect().left + node.clientWidth;
    const cue = right - scrollCueWidth(node);
    const flips = flippedDiamonds(node, edge, cue);
    if (!sameIds(flipped, flips)) setFlipped(flips);
    for (const label of node.querySelectorAll<HTMLElement>(COVERABLE_LABELS)) {
      const foldedDate = label.classList.contains("timeline-group-date-label");
      if (board && foldedDate) continue;
      const { monthWidth } = label.dataset;
      if (monthWidth) {
        const fits = label.getBoundingClientRect().left + Number(monthWidth) <= cue - 2;
        label.toggleAttribute("data-compact", !fits);
      }
      const bounds = label.getBoundingClientRect();
      const textStart = bounds.left + parseFloat(getComputedStyle(label).paddingLeft);
      const monthSpan = label.matches(".timeline-month > span");
      const overlapsSigning = foldedDate && foldedDateOverlapsSigning(label, bounds, cue);
      if (
        monthSpan
          ? bounds.right > cue - 2
          : textStart < edge ||
            (label.classList.contains("timeline-date") && bounds.right > cue - 2) ||
            (foldedDate && bounds.right > right) ||
            overlapsSigning
      )
        label.dataset.covered = "";
      else delete label.dataset.covered;
    }
  }, [scroller, corner, board, flipped, setFlipped]);

  useLayoutEffect(cover);

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    node.addEventListener("scroll", cover, { passive: true });
    window.addEventListener("resize", cover);
    return () => {
      node.removeEventListener("scroll", cover);
      window.removeEventListener("resize", cover);
    };
  }, [scroller, cover]);
}

/** The continuation chevron's band at the chart's right edge while later dates lie beyond it (timeline.css). */
const CONTINUATION_BAND = 12;

// A diamond the right edge would slice reads as a stray bracket against the continuation chevron, so it waits until it is whole.
function hideSlicedGlyphs(node: HTMLElement, right: number) {
  const band = Math.ceil(node.scrollLeft + node.clientWidth) < node.scrollWidth ? CONTINUATION_BAND : 0;
  for (const glyph of node.querySelectorAll<HTMLElement>(".timeline-group .timeline-track .timeline-glyph-diamond")) {
    const box = glyph.getBoundingClientRect();
    glyph.toggleAttribute("data-sliced", box.left < right && box.right > right - band);
  }
}

function positionBoardCaptions(node: HTMLElement, left: number, right: number) {
  const today = node.querySelector(".timeline-now")?.getBoundingClientRect();
  const cue = right - scrollCueWidth(node);
  const edgeGap = 8;
  const gap = 4;
  const placements: { caption: HTMLElement; left: string }[] = [];
  for (const track of node.querySelectorAll(".timeline-group .timeline-track:has(.timeline-glyph-diamond)")) {
    const bounds = track.getBoundingClientRect();
    const visibleLeft = Math.max(left, bounds.left);
    const visibleRight = Math.min(cue, bounds.right);
    // Critical names take the available space in date order before the signing forecast.
    const marks = [
      ...track.querySelectorAll(".timeline-group-date"),
      ...track.querySelectorAll(".timeline-group-signing"),
    ].flatMap((mark) => {
      const glyph = mark.querySelector(".timeline-glyph-diamond");
      const caption = mark.querySelector<HTMLElement>(".timeline-group-date-label, .timeline-signing-date");
      return glyph && caption
        ? [
            {
              anchor: mark.getBoundingClientRect().left,
              glyph: glyph.getBoundingClientRect(),
              caption,
              sliced: glyph.hasAttribute("data-sliced"),
            },
          ]
        : [];
    });
    const occupied = marks.map(({ glyph }) => ({ left: glyph.left, right: glyph.right }));
    if (today) occupied.push(today);
    for (const { anchor, glyph, caption, sliced } of marks) {
      const width = caption.getBoundingClientRect().width;
      const fits = (x: number) =>
        x >= visibleLeft + edgeGap &&
        x + width <= visibleRight - edgeGap &&
        occupied.every((box) => x + width + gap <= box.left || x >= box.right + gap);
      const x =
        !sliced && glyph.left >= visibleLeft && glyph.right <= visibleRight
          ? [glyph.right + gap, glyph.left - gap - width].find(fits)
          : undefined;
      if (x !== undefined) occupied.push({ left: x, right: x + width });
      placements.push({ caption, left: x === undefined ? "" : `${x - anchor}px` });
    }
  }
  for (const { caption, left } of placements) {
    caption.style.left = left;
    caption.toggleAttribute("data-covered", !left);
  }
}

function useSigningSides(
  scroller: RefObject<HTMLElement | null>,
  corner: RefObject<HTMLElement | null>,
  board: boolean | undefined,
) {
  const position = useCallback(() => {
    const node = scroller.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    const edge = corner.current?.getBoundingClientRect().right ?? box.left;
    const end = box.left + node.clientWidth;
    if (board) {
      hideSlicedGlyphs(node, end);
      positionBoardCaptions(node, edge, end);
      return;
    }
    const edgeGap = 8;
    const right = end - edgeGap;
    const left = edge + edgeGap;
    for (const mark of node.querySelectorAll<HTMLElement>(".timeline-group-signing")) {
      const diamond = mark.querySelector(".timeline-glyph-diamond")?.getBoundingClientRect();
      const date = mark.querySelector<HTMLElement>(".timeline-signing-date");
      if (!diamond || !date) continue;
      const need = date.offsetWidth + 5;
      const visible = diamond.left >= left && diamond.right <= right;
      const dates = [
        ...(mark.parentElement?.querySelectorAll(".timeline-group-date > .timeline-glyph-diamond") ?? []),
      ].map((glyph) => glyph.getBoundingClientRect());
      const clear = (start: number, end: number) => dates.every((box) => box.right + 2 <= start || box.left - 2 >= end);
      const fitsRight = diamond.right + need <= right && clear(diamond.right, diamond.right + need);
      const flip = visible && !fitsRight && diamond.left - need >= left && clear(diamond.left - need, diamond.left);
      mark.toggleAttribute("data-flip", flip);
      date.toggleAttribute("data-covered", !visible || (!fitsRight && !flip));
    }
  }, [scroller, corner, board]);

  useLayoutEffect(position);

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    node.addEventListener("scroll", position, { passive: true });
    window.addEventListener("resize", position);
    return () => {
      node.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
    };
  }, [scroller, position]);
}

// Clamps the hover note to its rendered box inside the visible track, wrapping when the track is narrow.
function useTipPosition(
  tip: RefObject<HTMLDivElement | null>,
  scroller: RefObject<HTMLElement | null>,
  corner: RefObject<HTMLElement | null>,
  hoveredBox: RowBox | undefined,
  rowHeight: number,
  note: NoteContent | undefined,
  font: string,
) {
  const hoveredRowId = hoveredBox?.row.id;
  const anchorLeft = hoveredBox?.left;
  const rowTop = hoveredBox?.rowTop;
  const tipKey = note ? `${note.title}\n${note.dates}\n${note.source}\n${font}` : "";

  const position = useCallback(() => {
    const tipNode = tip.current;
    const scrollNode = scroller.current;
    if (!tipNode || !scrollNode || anchorLeft === undefined || rowTop === undefined) return;
    const trackWidth = visibleTrack(scrollNode, corner.current);
    if (trackWidth <= 0) return;
    const maxWidth = Math.max(1, trackWidth - TIP_LEFT_GAP - TIP_RIGHT_GAP);
    tipNode.style.left = "0px";
    tipNode.style.maxWidth = `${maxWidth}px`;
    const { width: tipWidth, height: tipHeight } = tipNode.getBoundingClientRect();
    const scrollLeft = scrollNode.scrollLeft;
    const minLeft = scrollLeft + TIP_LEFT_GAP;
    const maxLeft = Math.max(minLeft, scrollLeft + trackWidth - Math.ceil(tipWidth) - TIP_RIGHT_GAP);
    const left = Math.min(Math.max(anchorLeft, minLeft), maxLeft);
    const place = rowTop - scrollNode.scrollTop < tipHeight + TIP_OFFSET + 4 ? "below" : "above";
    tipNode.dataset.place = place;
    tipNode.style.left = `calc(var(--list) + ${left}px)`;
    tipNode.style.top = `${place === "above" ? rowTop - TIP_OFFSET : rowTop + rowHeight + TIP_OFFSET}px`;
  }, [tip, scroller, corner, anchorLeft, rowTop, rowHeight]);

  useLayoutEffect(() => {
    if (!hoveredRowId || !tipKey) return;
    position();
  }, [hoveredRowId, tipKey, position]);

  useEffect(() => {
    if (!hoveredRowId) return;
    const scrollNode = scroller.current;
    scrollNode?.addEventListener("scroll", position, { passive: true });
    window.addEventListener("resize", position);
    return () => {
      scrollNode?.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
    };
  }, [hoveredRowId, scroller, position]);
}

function textMeasurer(font: string): Measure {
  const context = document.createElement("canvas").getContext("2d");
  if (!context || !font) return () => 0;
  context.font = font;
  return (text) => context.measureText(text).width;
}

const CheckIcon = ({ size, className }: { size: number; className?: string }) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

// A row's mark for its kind and state; a list without owner columns marks a step by its state alone.
export function RowGlyph({ row, owner = true, tone }: { row: TimelineRow; owner?: boolean; tone?: Tone | undefined }) {
  if (row.kind === "step" && owner) {
    return (
      <span className="timeline-owner" role="img" aria-label={row.owner}>
        {row.owner[0]}
      </span>
    );
  }
  const inner =
    row.kind === "date" ? (
      <i
        className="timeline-glyph-diamond"
        data-phase={row.phase}
        data-state={row.state}
        data-tone={tone ? optTone(tone) : undefined}
      />
    ) : row.state === "done" || row.state === "checked" ? (
      <CheckIcon size={14} className="timeline-glyph-check" />
    ) : (
      <i
        className="timeline-glyph-ring"
        data-ring={row.kind === "step" || row.state === "current" || row.state === "stale" ? "current" : "dashed"}
      />
    );
  return (
    <span className="timeline-glyph" aria-hidden="true">
      {inner}
    </span>
  );
}

interface RowMeta {
  when: string | undefined;
  tone: Tone;
  alert?: string;
  quiet: boolean;
  lateDays: number;
}

export const dateTone = (row: Pick<TimelineDate, "atRisk" | "day" | "state">, now: number): Tone =>
  row.atRisk ? "late" : row.state !== "expected" && isNearDay(dayOf(row.day), now) ? "soon" : "default";

// Lateness and tone are worked out here once per row, for both its list label and its mark.
function rowMeta(row: TimelineRow, now: number): RowMeta {
  if (row.kind === "step") {
    if (row.state === "done") return { when: row.when, tone: "default", quiet: true, lateDays: 0 };
    if (row.state === "undated") return { when: row.when ?? "No date", tone: "default", quiet: false, lateDays: 0 };
    const lateDays = Math.max(0, now - dayOf(row.due));
    const late = lateDays > 0;
    return {
      when: row.when,
      tone: late ? "late" : "default",
      ...(late && { alert: "Late step" }),
      quiet: false,
      lateDays,
    };
  }
  if (row.kind === "date") {
    return {
      when: row.when,
      tone: dateTone(row, now),
      ...(row.atRisk && { alert: "At risk" }),
      quiet: false,
      lateDays: 0,
    };
  }
  if (row.state === "unrecorded" || row.state === "waiting" || row.state === "checked") {
    const when = row.when ?? (row.state === "unrecorded" ? "not recorded" : "no date yet");
    return { when, tone: "default", quiet: true, lateDays: 0 };
  }
  if (row.state === "stale") return { when: row.when, tone: "soon", quiet: false, lateDays: 0 };
  const atRisk = row.state !== "done" && Boolean(row.atRisk);
  return {
    when: row.when,
    tone: atRisk ? "late" : "default",
    ...(atRisk && { alert: "At risk" }),
    quiet: false,
    lateDays: 0,
  };
}

/** At risk is every row drawn late: an at-risk date or to-do, or an overdue step. */
export const rowAtRisk = (row: TimelineRow, now: number) => rowMeta(row, now).tone === "late";

function PhaseBar({ bar, start, now, px }: { bar: TimelinePhaseBar; start: number; now: number; px: number }) {
  const startDay = dayOf(bar.start);
  const { left, width } = spanBox(startDay, dayOf(bar.end), start, px);
  const spent = spentWidth(startDay, width, now, px);
  const recorded = spent >= width ? "full" : spent > 0 ? "partial" : undefined;
  return (
    <span className="timeline-phase-bar" data-phase={bar.phase} data-recorded={recorded} style={{ left, width }}>
      {spent > 0 && <i className="timeline-phase-spent" style={{ width: spent }} />}
      {spent < width && <i className="timeline-continuation" aria-hidden="true" />}
    </span>
  );
}

interface Cutout {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BarSpec {
  mark: string;
  left: number;
  width: number;
  outside: boolean;
  showMeta: boolean;
  spent?: number | undefined;
  meta?: string | undefined;
  metaTone?: Tone | undefined;
  check?: boolean | undefined;
  step?: boolean | undefined;
}

interface DateSpec {
  center: number;
  detail: string;
}

interface RowBoxBase {
  meta: RowMeta;
  rowTop: number;
  left: number;
  right: number;
  y: number;
  cutout?: Cutout;
}

export type RowBox =
  | (RowBoxBase & { kind: "bar"; row: TimelineTodo | TimelineStep; spec: BarSpec })
  | (RowBoxBase & { kind: "date"; row: TimelineDate; spec: DateSpec });

interface LaidOutRow {
  row: TimelineRow;
  meta: RowMeta;
  box: RowBox | null;
}

type GroupDateMark = {
  id: string;
  name: string;
  when: string;
  title: string;
  center: number;
  tone: Tone;
  state: TimelineDate["state"];
  label: boolean;
};

interface LaidOutGroup {
  group: TimelineGroup;
  open: boolean;
  rows: LaidOutRow[];
  marks: GroupDateMark[];
}

const dateDetail = (row: TimelineDate) =>
  row.detail ??
  [row.when, row.atRisk ? "at risk" : row.state === "proposed" ? "proposed" : undefined].filter(Boolean).join(" · ");

function barSpec(
  row: TimelineTodo | TimelineStep,
  meta: RowMeta,
  start: number,
  now: number,
  px: number,
): Omit<BarSpec, "outside" | "showMeta"> | null {
  if (row.kind === "step") {
    const startDay = dayOf(row.start);
    const left = (startDay - start) * px;
    if (row.state === "undated") {
      return {
        mark: "step-undated",
        left,
        width: Math.max((now - startDay + UNDATED_TAIL_DAYS) * px, UNDATED_MIN_WIDTH),
        step: true,
      };
    }
    const { width } = spanBox(startDay, dayOf(row.state === "done" ? row.end : row.due), start, px);
    if (row.state === "done") return { mark: "step-done", left, width, step: true };
    return {
      mark: meta.lateDays > 0 ? "step-late" : "step-open",
      left,
      width,
      meta: meta.lateDays > 0 ? `${meta.lateDays}d late` : undefined,
      metaTone: meta.tone,
      step: true,
    };
  }
  if (row.state === "unrecorded" || row.state === "waiting" || row.state === "checked") return null;
  const startDay = dayOf(row.start);
  if (row.state === "stale") {
    const width = Math.max((now - startDay + 0.5) * px, MIN_BAR_WIDTH);
    return { mark: "todo-stale", left: (startDay - start) * px, width, spent: width };
  }
  const { left, width } = spanBox(startDay, dayOf(row.end), start, px);
  if (row.state === "done") return { mark: "todo-done", left, width, check: true };
  if (row.state === "expected") return { mark: "todo-expected", left, width, meta: row.length };
  return {
    mark: "todo-current",
    left,
    width,
    spent: spentWidth(startDay, width, now, px),
    meta: row.progress,
    metaTone: row.overTypical ? "soon" : "default",
  };
}

function rowBox(
  row: TimelineRow,
  meta: RowMeta,
  rowIndex: number,
  rowHeight: number,
  start: number,
  now: number,
  px: number,
  measure: Measure,
  end?: number,
): RowBox | null {
  const rowTop = rowIndex * rowHeight;
  const y = rowTop + rowHeight / 2;
  if (row.kind === "date") {
    if (end !== undefined && dayOf(row.day) >= end) return null;
    const center = (dayOf(row.day) - start) * px + px / 2;
    const detail = dateDetail(row);
    const labelWidth = measure(row.name) + (detail ? DIAMOND_DETAIL_GAP + measure(detail) : 0);
    return {
      kind: "date",
      row,
      meta,
      rowTop,
      left: center - DIAMOND_HALF,
      right: center + DIAMOND_HALF,
      y,
      spec: { center, detail },
      ...(labelWidth > 0 && {
        cutout: {
          id: row.id,
          x: center + DIAMOND_LABEL_OFFSET - 3,
          y: rowTop + CUTOUT_PAD_Y,
          width: labelWidth + 6,
          height: rowHeight - CUTOUT_PAD_Y * 2,
        },
      }),
    };
  }
  const base = barSpec(row, meta, start, now, px);
  if (!base) return null;
  const nameWidth = measure(row.name);
  const metaWidth = base.meta ? measure(base.meta) : base.check ? CHECK_WIDTH : 0;
  const { outside, showMeta } = labelLayout(nameWidth, metaWidth, base.width);
  const right = base.left + base.width;
  return {
    kind: "bar",
    row,
    meta,
    rowTop,
    left: base.left,
    right,
    y,
    spec: { ...base, outside, showMeta },
    ...(outside &&
      nameWidth > 0 && {
        cutout: {
          id: row.id,
          x: right + BESIDE_CUTOUT_OFFSET,
          y: rowTop + CUTOUT_PAD_Y,
          width: nameWidth + 6,
          height: rowHeight - CUTOUT_PAD_Y * 2,
        },
      }),
  };
}

function foldedDateMarks(
  group: TimelineGroup,
  start: number,
  end: number,
  now: number,
  px: number,
  measure: Measure,
): GroupDateMark[] {
  const centerAt = (day: number) => (day - start) * px + px / 2;
  const signing = group.signing ? centerAt(dayOf(group.signing.day)) : Infinity;
  const dates = group.rows
    .filter((row) => row.kind === "date")
    .map((row) => ({ row, day: dayOf(row.day) }))
    .filter(({ day }) => day >= start && day < end)
    .sort((a, b) => a.day - b.day);
  return dates.map(({ row, day }, index) => {
    const center = centerAt(day);
    const next = dates[index + 1];
    const limit = Math.min(
      next ? centerAt(next.day) - 6 : Infinity,
      signing >= center ? signing - 6 : Infinity,
      (end - start) * px,
    );
    const when = shortDate(day, yearOf(now));
    return {
      id: row.id,
      name: row.name,
      when,
      title: `${row.name} · ${when}`,
      center,
      tone: rowMeta(row, now).tone,
      state: row.state,
      label: center + GROUP_LABEL_OFFSET + measure(row.name) + LABEL_TAIL <= limit,
    };
  });
}

export function layoutTimeline(
  groups: readonly TimelineGroup[],
  folds: Folds,
  rowHeight: number,
  start: number,
  now: number,
  px: number,
  measure: Measure,
  end?: number,
) {
  const boxes = new Map<string, RowBox>();
  const cutouts: Cutout[] = [];
  let rowIndex = 0;
  const laidOutGroups = groups.map((group): LaidOutGroup => {
    const open = !(folds[group.id] ?? group.startsFolded);
    rowIndex++;
    if (!open)
      return { group, open, rows: [], marks: foldedDateMarks(group, start, end ?? Infinity, now, px, measure) };
    const rows = group.rows.map((row): LaidOutRow => {
      const meta = rowMeta(row, now);
      const box = rowBox(row, meta, rowIndex++, rowHeight, start, now, px, measure, end);
      if (box) {
        boxes.set(row.id, box);
        if (box.cutout) cutouts.push(box.cutout);
      }
      return { row, meta, box };
    });
    return { group, open, rows, marks: [] };
  });
  return { groups: laidOutGroups, boxes, cutouts, bodyHeight: rowIndex * rowHeight };
}

interface MarkProps {
  box: RowBox | null;
  hovered: boolean;
  tipId: string;
  onEnter: () => void;
  onLeave: () => void;
  onOpen?: (() => void) | undefined;
  flipped?: boolean;
}

function RowMark({ box, hovered, tipId, onEnter, onLeave, onOpen, flipped }: MarkProps) {
  if (!box) return null;
  const events = {
    "data-hovered": hovered ? "" : undefined,
    "aria-describedby": hovered ? tipId : undefined,
    onClick: onOpen,
    onMouseEnter: onEnter,
    onMouseLeave: onLeave,
    onFocus: onEnter,
    onBlur: onLeave,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Escape") onLeave();
    },
  };
  if (box.kind === "date") {
    const { row, meta, spec } = box;
    return (
      <button
        type="button"
        className="timeline-date-mark"
        data-flip={flipped ? "" : undefined}
        {...events}
        style={{ left: spec.center }}
      >
        <i
          className="timeline-diamond"
          data-mark={`date-${row.state}`}
          data-state={row.state}
          data-tone={optTone(meta.tone)}
          aria-hidden="true"
        />
        <span className="timeline-diamond-label">
          {row.name}
          {spec.detail && (
            <span className="timeline-diamond-detail" data-tone={optTone(meta.tone)}>
              {spec.detail}
            </span>
          )}
        </span>
      </button>
    );
  }
  const { row, spec } = box;
  const fullFill = spec.spent !== undefined && spec.spent >= spec.width - 1;
  const partialFill = spec.spent !== undefined && spec.spent > 0 && !fullFill;
  return (
    <button
      type="button"
      className={spec.step ? "timeline-bar timeline-step" : "timeline-bar"}
      data-mark={spec.mark}
      data-partial={partialFill ? "" : undefined}
      data-label-pos={spec.outside ? "beside" : "inside"}
      {...events}
      style={{ left: spec.left, width: spec.width }}
    >
      {spec.spent !== undefined && spec.spent > 0 && (
        <i className="timeline-bar-fill" data-full={fullFill ? "" : undefined} style={{ width: spec.spent }} />
      )}
      <span className="timeline-bar-name">{row.name}</span>
      {spec.showMeta && (
        <span className="timeline-bar-meta" data-tone={optTone(spec.metaTone ?? "default")}>
          {spec.check ? <CheckIcon size={CHECK_WIDTH} /> : spec.meta}
        </span>
      )}
    </button>
  );
}

interface NoteContent {
  title: string;
  dates: string;
  source: string;
  tone: Tone;
}

const pluralDays = (days: number) => `${days} ${days === 1 ? "day" : "days"}`;
const isDeadline = (link: TimelineLink): link is Extract<TimelineLink, { kind: "deadline" }> =>
  link.kind === "deadline";

function noteForRow(
  row: TimelineRow,
  meta: RowMeta,
  now: number,
  links: readonly TimelineLink[],
  rows: ReadonlyMap<string, TimelineRow>,
): NoteContent {
  const ref = yearOf(now);
  if (row.kind === "date") {
    const day = dayOf(row.day);
    const suffix = row.atRisk ? " · at risk" : row.state === "proposed" ? " · proposed" : "";
    const dates = row.state === "expected" ? `Expected ${weekdayDate(day, ref)}` : `${weekdayDate(day, ref)}${suffix}`;
    const blocker = links
      .filter((l) => isDeadline(l) && Boolean(l.atRisk) && l.to === row.id)
      .map((l) => rows.get(l.from))
      .find((r): r is Extract<TimelineTodo, { end: string }> => r?.kind === "todo" && "end" in r);
    if (row.atRisk && blocker) {
      const over = dayOf(blocker.end) - day;
      return {
        title: row.name,
        dates,
        source: over > 0 ? `${blocker.name} is expected ${pluralDays(over)} after it` : `${blocker.name} is at risk`,
        tone: "late",
      };
    }
    const fallback = row.atRisk
      ? "Expected work finishes after this date"
      : row.state === "proposed"
        ? "Proposed, not confirmed"
        : row.state === "expected"
          ? "From workflow typical lengths"
          : "Recorded";
    return { title: row.name, dates, source: row.note ?? fallback, tone: row.atRisk ? "late" : "default" };
  }
  if (row.kind === "step") {
    const set = `${row.owner} · set ${shortDate(dayOf(row.start), ref)}`;
    if (row.state === "done")
      return {
        title: row.name,
        dates: `${set} · done ${shortDate(dayOf(row.end), ref)}`,
        source: row.note ?? "Recorded",
        tone: "default",
      };
    if (row.state === "undated")
      return { title: row.name, dates: `${set} · no due date`, source: row.note ?? "Recorded", tone: "default" };
    return {
      title: row.name,
      dates: `${set} · due ${weekdayDate(dayOf(row.due), ref)}`,
      source: meta.lateDays > 0 ? `${pluralDays(meta.lateDays)} late` : (row.note ?? "Recorded"),
      tone: meta.lateDays > 0 ? "late" : "default",
    };
  }
  if (row.state === "done")
    return {
      title: row.name,
      dates: `Finished ${weekdayDate(dayOf(row.end), ref)}`,
      source: row.note ?? "Recorded",
      tone: "default",
    };
  if (row.state === "stale") {
    return {
      title: row.name,
      dates: `Started ${shortDate(dayOf(row.start), ref)}${row.when ? ` · ${row.when}` : ""}`,
      source: row.note ?? "Too far past typical to expect a date",
      tone: "soon",
    };
  }
  if (row.state === "unrecorded" || row.state === "waiting" || row.state === "checked")
    return { title: row.name, dates: meta.when ?? "", source: row.note ?? "", tone: "default" };
  const startDay = dayOf(row.start);
  const endDay = dayOf(row.end);
  const span = `${shortDate(startDay, ref)} to ${shortDate(endDay, ref)}`;
  const dates = row.state === "current" ? `${span}${row.progress ? ` · ${row.progress}` : ""}` : `Expected ${span}`;
  const missed = links
    .filter((l) => isDeadline(l) && Boolean(l.atRisk) && l.from === row.id)
    .map((l) => rows.get(l.to))
    .find((r): r is TimelineDate => r?.kind === "date");
  if (missed) {
    const over = endDay - dayOf(missed.day);
    return {
      title: row.name,
      dates,
      source: over > 0 ? `Expected ${pluralDays(over)} after ${missed.name}` : `At risk for ${missed.name}`,
      tone: "late",
    };
  }
  return {
    title: row.name,
    dates,
    source: row.note ?? `Typical length ${pluralDays(Math.max(1, endDay - startDay))}`,
    tone: row.atRisk ? "late" : row.state === "current" && row.overTypical ? "soon" : "default",
  };
}

function Arrows({
  links,
  boxes,
  cutouts,
  hoveredId,
  width,
  height,
  rowHeight,
  maskId,
}: {
  links: readonly TimelineLink[];
  boxes: ReadonlyMap<string, RowBox>;
  cutouts: readonly Cutout[];
  hoveredId: string | null;
  width: number;
  height: number;
  rowHeight: number;
  maskId: string;
}) {
  const routed = links
    .flatMap((link) => {
      const from = boxes.get(link.from);
      const to = boxes.get(link.to);
      if (!from || !to) return [];
      const atRisk = isDeadline(link) && Boolean(link.atRisk);
      const active = hoveredId !== null && (link.from === hoveredId || link.to === hoveredId);
      return [
        { link, atRisk, active, route: arrowPath({ x: from.right, y: from.y }, { x: to.left, y: to.y }, rowHeight) },
      ];
    })
    // Paint normal links first, at-risk links above them, and hovered links on top.
    .sort((a, b) => Number(a.active) - Number(b.active) || Number(a.atRisk) - Number(b.atRisk));
  if (routed.length === 0) return null;
  const maskWidth = Math.max(width, ...cutouts.map((c) => c.x + c.width)) + 20;
  return (
    <svg
      className="timeline-links"
      data-dim={hoveredId !== null ? "" : undefined}
      width={width}
      height={height}
      aria-hidden="true"
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={maskWidth} height={height}>
          <rect x={0} y={0} width={maskWidth} height={height} fill="white" stroke="none" />
          {cutouts.map((c) => (
            <rect
              key={c.id}
              data-cutout={c.id}
              x={c.x}
              y={c.y}
              width={c.width}
              height={c.height}
              rx={4}
              fill="black"
              stroke="none"
            />
          ))}
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        {routed.map(({ link, atRisk, active, route }) => (
          <path
            key={`${link.kind}:${link.from}->${link.to}`}
            className="timeline-link"
            data-from={link.from}
            data-to={link.to}
            data-link-kind={link.kind}
            data-at-risk={atRisk ? "" : undefined}
            data-back-route={route.backRoute ? "" : undefined}
            data-active={active ? "" : undefined}
            d={route.path}
          />
        ))}
      </g>
    </svg>
  );
}

type DateChange = NonNullable<TimelineViewProps["changeDate"]>;

function DateGrip({
  box,
  change,
  today,
  px,
}: {
  box: Extract<RowBox, { kind: "bar" }>;
  change: DateChange;
  today: string;
  px: number;
}) {
  type Edit = { day: string; save: (day: string, grip: HTMLButtonElement) => void };
  const drag = useRef<(Edit & { x: number }) | null>(null);
  const keyEdit = useRef<Edit | null>(null);
  const { row, spec } = box;
  const source = change.source(row.id) ?? row;
  const end = "due" in source ? source.due : "end" in source ? source.end : today;
  const minimum = Math.max(dayOf(today), "start" in row ? dayOf(row.start) : dayOf(today));
  const dayAt = (day: string, offset: number) =>
    new Date(Math.max(minimum, dayOf(day) + offset) * 86_400_000).toISOString().slice(0, 10);
  const show = (day: string) => change.show({ id: row.id, day });
  const shifted = (event: PointerEvent<HTMLButtonElement>, start: { x: number; day: string }) =>
    dayAt(start.day, Math.round((event.clientX - start.x) / px));
  return (
    <button
      type="button"
      className="timeline-grip"
      aria-label={`Change date for ${row.name}`}
      aria-disabled={change.busy || undefined}
      style={{ left: spec.left + spec.width - 10 }}
      onPointerDown={(event) => {
        if (change.busy || event.pointerType === "touch" || event.button !== 0) return;
        drag.current = { x: event.clientX, day: end, save: change.begin(row.id) };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current) show(shifted(event, drag.current));
      }}
      onPointerUp={(event) => {
        if (!drag.current) return;
        const day = shifted(event, drag.current);
        const edit = drag.current;
        drag.current = null;
        if (day !== edit.day) edit.save(day, event.currentTarget);
        else change.show(null);
      }}
      onLostPointerCapture={() => {
        if (drag.current) {
          drag.current = null;
          change.show(null);
        }
      }}
      onKeyDown={(event) => {
        if (change.busy) return;
        const current = change.preview?.id === row.id ? change.preview.day : end;
        if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
          event.preventDefault();
          keyEdit.current ??= { day: end, save: change.begin(row.id) };
          show(dayAt(current, (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 7 : 1)));
        } else if (event.key === "Escape") {
          if (drag.current || keyEdit.current) event.preventDefault();
          drag.current = null;
          keyEdit.current = null;
          change.show(null);
        } else if (event.key === "Enter" && keyEdit.current) {
          event.preventDefault();
          const edit = keyEdit.current;
          keyEdit.current = null;
          if (current !== edit.day) edit.save(current, event.currentTarget);
          else change.show(null);
        }
      }}
      onBlur={() => {
        keyEdit.current = null;
        if (!change.busy && !drag.current && change.preview?.id === row.id) change.show(null);
      }}
    />
  );
}

/** A group's phase line reads in sentence case ("Due diligence"); the phase list itself keeps its title-case names. */
const sentenceCase = (text: string) => text.charAt(0) + text.slice(1).toLowerCase();

export function TimelineAttentionIcon() {
  return (
    <span className="timeline-attention" aria-hidden="true" ref={(node) => node?.replaceChildren(icon("alert"))} />
  );
}

const fullDate = (iso: string) => shortDate(dayOf(iso), 0);

function nextMilestone(group: TimelineGroup, today: string) {
  const signing = group.signing;
  const dates = group.rows.filter((row) => row.kind === "date");
  const next = dates.filter((row) => row.day >= today).sort((a, b) => a.day.localeCompare(b.day))[0];
  if (signing && signing.day >= today && (!next || signing.day < next.day))
    return { name: signing.recorded ? "Lease signed" : "Est. signing", day: signing.day, tone: "default" as const };
  return next && { name: next.name, day: next.day, tone: dateTone(next, dayOf(today)) };
}

function TimelineGroupHeading({ group, today }: { group: TimelineGroup; today: string }) {
  const next = group.href && nextMilestone(group, today);
  return (
    <>
      <span className="timeline-group-title">
        {group.href ? (
          <a className="timeline-name" href={group.href} title={group.name} aria-description={group.attention}>
            <span className="timeline-name-text">{group.name}</span>
          </a>
        ) : (
          <span className="timeline-name">
            <span className="timeline-name-text">{group.name}</span>
          </span>
        )}
      </span>
      {(group.count || group.attention || group.done) && (
        <span className="timeline-group-meta">
          {group.count && <span className="timeline-when">{sentenceCase(group.count)}</span>}
          {group.attention && <TimelineAttentionIcon />}
          {group.done && <CheckIcon size={14} className="timeline-glyph-check" />}
        </span>
      )}
      {next && (
        <span className="timeline-next" data-tone={optTone(next.tone)}>
          <span>{next.name}</span>
          <time dateTime={next.day}> · {shortDate(dayOf(next.day), yearOf(dayOf(today)))}</time>
        </span>
      )}
      {group.owner && (
        <span className="timeline-owner" role="img" aria-label={group.owner}>
          {group.owner[0]}
        </span>
      )}
    </>
  );
}

function revealRowDay(row: TimelineRow, fallback: string) {
  if (row.kind === "date") return row.day;
  if ("end" in row) return row.end;
  if ("due" in row) return row.due;
  return fallback;
}

function resolveRevealTarget(
  groups: readonly TimelineGroup[],
  reveal: NonNullable<TimelineViewProps["reveal"]>,
): { parent: TimelineGroup; itemId: string | undefined; day: string } | null {
  const direct = groups.find((group) =>
    reveal.row ? group.rows.some((item) => item.id === reveal.row) : group.id === reveal.group,
  );
  if (direct) return { parent: direct, itemId: reveal.row, day: reveal.day };
  if (!reveal.focus) return null;
  const visible = groups.flatMap((group) => group.rows.map((row) => ({ group, row })));
  const next = visible[Math.min(reveal.fallbackIndex ?? 0, visible.length - 1)];
  if (!next) return null;
  return { parent: next.group, itemId: next.row.id, day: revealRowDay(next.row, reveal.day) };
}

function revealFitZoom(
  fitKind: "item" | "milestone",
  span: number,
  center: number,
  visible: number,
  zoom: Zoom,
  px: number,
  toDay: number,
): Zoom {
  if (span * px > visible * 0.8) {
    return ZOOMS.find((candidate) => (span + 2) * DAY_WIDTH[candidate] <= visible * 0.8) ?? "month";
  }
  const remaining = toDay - center;
  if (fitKind === "milestone" && (zoom === "month" || remaining * px < visible / 2)) {
    return remaining * DAY_WIDTH.week < visible / 2 ? "day" : "week";
  }
  return zoom;
}

function useRevealEffect(args: {
  reveal: TimelineViewProps["reveal"];
  handledReveal: RefObject<TimelineViewProps["reveal"]>;
  scroller: RefObject<HTMLElement | null>;
  corner: RefObject<HTMLDivElement | null>;
  groups: readonly TimelineGroup[];
  folds: Folds;
  setFolds: (next: Folds) => void;
  setView: (next: { zoom: Zoom; middle: number | null }) => void;
  start: number;
  px: number;
  zoom: Zoom;
  to: string;
}) {
  const { reveal, handledReveal, scroller, corner, groups, folds, setFolds, setView, start, px, zoom, to } = args;
  useLayoutEffect(() => {
    if (!reveal || reveal === handledReveal.current || !scroller.current) return;
    const scroll = scroller.current;
    const target = resolveRevealTarget(groups, reveal);
    if (!target) {
      if (reveal.focus) {
        handledReveal.current = reveal;
        scroll.focus({ preventScroll: true });
      }
      return;
    }
    const { parent, itemId, day } = target;
    if ((itemId || reveal.fit) && (folds[parent.id] ?? parent.startsFolded)) {
      setFolds({ ...folds, [parent.id]: false });
      return;
    }
    const row = [...scroll.querySelectorAll<HTMLElement>("[data-row], [data-group]")].find((item) =>
      itemId ? item.dataset.row === itemId : item.dataset.group === parent.id,
    );
    if (!row) return;
    const visible = visibleTrack(scroll, corner.current);
    const item = parent.rows.find((candidate) => candidate.id === itemId);
    const end = dayOf(day) + 0.5;
    const first = reveal.fit === "item" && item && "start" in item ? dayOf(item.start) : end;
    const span = Math.max(0, end - first);
    const center = (first + end) / 2;
    if (reveal.fit) {
      const nextZoom = revealFitZoom(reveal.fit, span, center, visible, zoom, px, dayOf(to));
      if (nextZoom !== zoom) {
        setView({ zoom: nextZoom, middle: center });
        return;
      }
    }
    handledReveal.current = reveal;
    scroll.scrollTo({
      left: (center - start) * px - visible / 2,
      behavior: reveal.fit && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant",
      top:
        scroll.scrollTop +
        row.getBoundingClientRect().top -
        scroll.getBoundingClientRect().top -
        (corner.current?.offsetHeight ?? 0),
    });
    if (reveal.focus) {
      const focusable =
        row.querySelector<HTMLElement>(".timeline-grip") ?? row.querySelector<HTMLElement>("button.timeline-name");
      (focusable ?? scroll).focus({ preventScroll: true });
    }
  }, [reveal, handledReveal, scroller, corner, folds, groups, start, px, setFolds, setView, zoom, to]);
}

export function Timeline({
  foldKey,
  phaseFolds,
  today,
  from,
  to,
  groups,
  links = [],
  controls,
  cornerLabel,
  board,
  reveal,
  onOpen,
  changeDate,
  toolsHost,
  focus,
}: TimelineViewProps) {
  // middle is the day to centre after a zoom change; null puts today a third of the way in.
  const [view, setView] = useState<{ zoom: Zoom; middle: number | null }>(() => ({
    zoom:
      board && matchMedia("(max-width: 760px), (hover: none) and (pointer: coarse) and (max-width: 1023px)").matches
        ? "month"
        : "week",
    middle: null,
  }));
  const [folds, setFolds] = phaseFolds;
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const rootRef = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const corner = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const handledReveal = useRef<TimelineViewProps["reveal"]>(undefined);
  const isRevealing = useEffectEvent(() => reveal && reveal !== handledReveal.current);
  // The chart frames the work once, when it opens; later reads keep the partner's zoom and place.
  const [opening] = useState(focus);
  const fitted = useRef(!opening);
  const [pillWidth, setPillWidth] = useState(0);
  const [rowHeight, setRowHeight] = useState(DEFAULT_ROW_HEIGHT);
  const [font, setFont] = useState("");
  const uid = useId();
  useScrollCue(scroller);
  const { zoom } = view;
  const start = dayOf(from);
  const now = dayOf(today);
  const px = DAY_WIDTH[zoom];
  const x = (day: number) => (day - start) * px;
  const { months, days, saturdays } = scale(start, dayOf(to), zoom);
  const width = x(dayOf(to));
  const labelCentre = (day: number) => x(day) + (zoom === "day" ? px / 2 : 0);
  const pillCovers = (day: number) =>
    pillWidth > 0 && Math.abs(labelCentre(day) - (x(now) + px / 2)) < pillWidth / 2 + DATE_LABEL_HALF;

  // Row height changes at the mobile breakpoint, so arrows read the live token value.
  useLayoutEffect(() => {
    const read = () => {
      const value = rootRef.current
        ? parseFloat(getComputedStyle(rootRef.current).getPropertyValue("--row"))
        : Number.NaN;
      setRowHeight(Number.isFinite(value) && value > 0 ? value : DEFAULT_ROW_HEIGHT);
      const node = pill.current;
      setPillWidth(node && node.offsetTop < DATE_ROW_BOTTOM ? node.offsetWidth : 0);
    };
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);

  // Labels are measured in the font the bars really use, once it has loaded.
  useLayoutEffect(() => {
    const read = () => setFont(probe.current ? getComputedStyle(probe.current).font : "");
    read();
    void document.fonts?.ready.then(read);
  }, []);
  const measure = useMemo(() => textMeasurer(font), [font]);
  const foldedPhone =
    board &&
    matchMedia("(pointer: coarse) and (max-width: 760px)").matches &&
    groups.every((group) => folds[group.id] ?? group.startsFolded);

  useLayoutEffect(() => {
    const node = scroller.current;
    const visible = foldedPhone ? 0 : visibleTrack(node, corner.current);
    if (!fitted.current && opening && visible > 0) {
      fitted.current = true;
      const fit = fitView(opening, visible);
      if (fit.zoom !== view.zoom || fit.middle !== view.middle) {
        setView(fit);
        return;
      }
    }
    if (isRevealing()) return;
    const todayInset = visible / 3;
    // Make room for later dates while keeping the whole Today pill clear of the sticky column.
    const todayClearance = (pill.current?.offsetWidth ?? 0) / 2 + 2;
    const cue = node ? scrollCueWidth(node, 0) : 0;
    const [day, inset] =
      view.middle === null
        ? [now + 0.5, todayInset - Math.min(cue, Math.max(0, todayInset - todayClearance))]
        : [view.middle, visible / 2];
    node?.scrollTo({ left: Math.max(0, (day - start) * DAY_WIDTH[view.zoom] - inset) });
  }, [view, now, start, opening, foldedPhone]);

  useSigningSides(scroller, corner, board);
  useCoveredLabels(scroller, corner, board, [flipped, setFlipped]);

  useRevealEffect({ reveal, handledReveal, scroller, corner, groups, folds, setFolds, setView, start, px, zoom, to });

  function changeZoom(next: Zoom) {
    const left = scroller.current?.scrollLeft ?? 0;
    setView({ zoom: next, middle: start + (left + visibleTrack(scroller.current, corner.current) / 2) / px });
  }

  function toggle(group: TimelineGroup) {
    const next = { ...folds, [group.id]: !(folds[group.id] ?? group.startsFolded) };
    setFolds(next);
    writeFolds(foldKey, next);
  }

  const allRows = useMemo(() => new Map(groups.flatMap((g) => g.rows.map((r) => [r.id, r] as const))), [groups]);
  const {
    groups: laidOutGroups,
    boxes,
    cutouts,
    bodyHeight,
  } = useMemo(
    () => layoutTimeline(groups, folds, rowHeight, start, now, px, measure, dayOf(to)),
    [groups, folds, rowHeight, start, now, px, measure, to],
  );
  const preview = changeDate?.preview;
  const previewBox = preview && boxes.get(preview.id);
  const original = preview && changeDate?.source(preview.id);
  const prior = original && rowBox(original, rowMeta(original, now), 0, rowHeight, start, now, px, measure);
  const activeHovered = !preview && hoveredId !== null && boxes.has(hoveredId) ? hoveredId : null;
  const hoveredBox = activeHovered ? boxes.get(activeHovered) : undefined;
  const note = hoveredBox ? noteForRow(hoveredBox.row, hoveredBox.meta, now, links, allRows) : undefined;
  const tipId = `${uid}-tip`;
  const maskId = `${uid}-arrow-mask`;
  const clearHover = (id: string) => setHoveredId((current) => (current === id ? null : current));
  useTipPosition(tipRef, scroller, corner, hoveredBox, rowHeight, note, font);

  const tools = (
    <div className="timeline-tools">
      {controls}
      <fieldset className="timeline-zoom" aria-label="Zoom">
        {ZOOMS.filter((z) => !board || z !== "day").map((z) => (
          <button key={z} type="button" aria-pressed={z === zoom} onClick={() => changeZoom(z)}>
            {ZOOM_LABEL[z]}
          </button>
        ))}
      </fieldset>
      <button type="button" onClick={() => setView({ zoom, middle: null })}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <path d="M8 2v4M16 2v4M3 10h18" />
        </svg>
        Today
      </button>
    </div>
  );

  return (
    <section className="timeline" ref={rootRef} data-day-width={px}>
      <p className="timeline-sr">
        {fullDate(from)} to {fullDate(to)}. Today is {shortDate(now, yearOf(now))}.
      </p>
      <span ref={probe} className="timeline-bar timeline-probe" aria-hidden="true" />
      {toolsHost ? createPortal(tools, toolsHost) : tools}
      <section
        className="timeline-scroll"
        ref={(node) => {
          scroller.current = node;
          if (node) node.tabIndex = 0;
        }}
        aria-label="Timeline"
      >
        <div className="timeline-canvas">
          <div className="timeline-head">
            <div className="timeline-corner" ref={corner}>
              {cornerLabel}
            </div>
            <div className="timeline-dates" style={{ width }} aria-hidden="true">
              {months.map((month, index) => {
                const left = x(month.day);
                const room = x(months[index + 1]?.day ?? dayOf(to)) - left;
                const word = month.label.split(" ")[0] ?? month.label;
                const label = measure(month.label) + 6 <= room ? month.label : measure(word) + 6 <= room ? word : null;
                return (
                  <div key={month.day} className="timeline-month" style={{ left, width: room }}>
                    {label && (
                      <span data-month-short={month.compact} data-month-width={measure(label) + 6}>
                        {label}
                      </span>
                    )}
                  </div>
                );
              })}
              {days.map(
                (d) =>
                  !pillCovers(d.day) && (
                    <span key={d.day} className="timeline-date" style={{ left: labelCentre(d.day) }}>
                      {d.label}
                    </span>
                  ),
              )}
              <span ref={pill} className="timeline-today" style={{ left: x(now) + px / 2 }}>
                {/^\d{4}-\d{2}-(\d{2})$/.test(today) ? `Today ${Number(today.slice(8, 10))}` : "Today"}
              </span>
            </div>
          </div>
          <div className="timeline-body">
            <div className="timeline-grid" aria-hidden="true">
              {preview && <i className="timeline-drag-day" style={{ left: x(dayOf(preview.day)), width: px }} />}
              {saturdays.map((d) => (
                <i
                  key={d}
                  className="timeline-weekend"
                  style={{ left: Math.max(0, x(d)), width: Math.min(x(d) + 2 * px, 2 * px) }}
                />
              ))}
              {months
                .filter((m) => m.day > start)
                .map((m) => (
                  <i key={m.day} className="timeline-month-line" style={{ left: x(m.day) }} />
                ))}
              <i className="timeline-now" style={{ left: x(now) + px / 2 }} />
            </div>
            <Arrows
              links={links}
              boxes={boxes}
              cutouts={placeCutouts(cutouts, boxes, flipped)}
              hoveredId={activeHovered}
              width={width}
              height={bodyHeight}
              rowHeight={rowHeight}
              maskId={maskId}
            />
            {laidOutGroups.map(({ group, open, rows, marks }) => {
              const datesId = marks.length ? `${uid}-dates-${group.id}` : undefined;
              return (
                <Fragment key={group.id}>
                  <div
                    className="timeline-row timeline-group"
                    data-group={group.id}
                    data-highlighted={reveal?.fit && !reveal.row && reveal.group === group.id ? "" : undefined}
                  >
                    {group.href ? (
                      <div className="timeline-label">
                        {group.rows.length > 0 ? (
                          <button
                            type="button"
                            aria-label={`Show rows for ${group.name}`}
                            aria-describedby={datesId}
                            aria-expanded={open}
                            onClick={() => toggle(group)}
                          >
                            <svg
                              className="timeline-chevron"
                              width="16"
                              height="16"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              <path d="M10 6l6 6-6 6" />
                            </svg>
                          </button>
                        ) : (
                          <span className="timeline-chevron-gap" aria-hidden="true" />
                        )}
                        <TimelineGroupHeading group={group} today={today} />
                      </div>
                    ) : group.rows.length > 0 ? (
                      <button
                        type="button"
                        className="timeline-label"
                        aria-expanded={open}
                        aria-controls={open ? group.rows.map((row) => rowId(uid, row)).join(" ") : undefined}
                        aria-describedby={datesId}
                        onClick={() => toggle(group)}
                      >
                        <svg className="timeline-chevron" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M10 6l6 6-6 6" />
                        </svg>
                        <TimelineGroupHeading group={group} today={today} />
                      </button>
                    ) : (
                      <div className="timeline-label timeline-label-static">
                        <span className="timeline-chevron-gap" aria-hidden="true" />
                        <TimelineGroupHeading group={group} today={today} />
                      </div>
                    )}
                    {datesId && (
                      <span id={datesId} hidden>
                        {marks.map((mark) => `${mark.name}, ${mark.when}`).join("; ")}
                      </span>
                    )}
                    <div className="timeline-track" style={{ width }}>
                      {(group.bars ?? (group.bar ? [group.bar] : [])).map((bar) => (
                        <PhaseBar key={bar.phase} bar={bar} start={start} now={now} px={px} />
                      ))}
                      {group.signing && (
                        <span
                          className="timeline-group-signing"
                          data-phase="closing"
                          style={{ left: x(dayOf(group.signing.day)) + px / 2 }}
                        >
                          <i
                            className="timeline-glyph-diamond"
                            data-state={group.signing.recorded ? "confirmed" : "expected"}
                          />
                          <span className="timeline-signing-date" data-covered={board ? "" : undefined}>
                            {group.signing.recorded ? "" : "Est. "}
                            {shortDate(dayOf(group.signing.day), yearOf(now))}
                          </span>
                        </span>
                      )}
                      {marks.map((mark) => (
                        <span
                          key={mark.id}
                          className="timeline-group-date"
                          style={{ left: mark.center }}
                          title={mark.title}
                          aria-hidden="true"
                        >
                          <i
                            className="timeline-glyph-diamond"
                            data-state={mark.state}
                            data-tone={optTone(mark.tone)}
                          />
                          {(board || mark.label) && (
                            <span className="timeline-group-date-label" data-covered={board ? "" : undefined}>
                              {mark.name}
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                  {open &&
                    rows.map(({ row, meta, box }) => {
                      const { when, tone, alert, quiet } = meta;
                      return (
                        <div
                          key={row.id}
                          id={rowId(uid, row)}
                          className="timeline-row"
                          data-row={row.id}
                          data-parent={row.kind === "todo" ? row.parentId : undefined}
                          data-highlighted={reveal?.fit && reveal.row === row.id ? "" : undefined}
                          data-quiet={quiet ? "" : undefined}
                        >
                          <div className="timeline-label">
                            <RowGlyph row={row} tone={tone} />
                            {onOpen ? (
                              <button
                                type="button"
                                className="timeline-name"
                                title={row.name}
                                onClick={() => onOpen(row.id)}
                              >
                                {row.name}
                              </button>
                            ) : (
                              <span className="timeline-name" title={row.name}>
                                {row.name}
                              </span>
                            )}
                            {alert && (
                              <span className="timeline-alert" role="img" aria-label={alert}>
                                !
                              </span>
                            )}
                            {when && (
                              <span
                                className="timeline-when"
                                data-tone={optTone(row.kind === "todo" && row.proofConflict ? "soon" : tone)}
                              >
                                {row.kind === "step" && tone === "late" ? `Overdue · ${when}` : when}
                              </span>
                            )}
                          </div>
                          <div className="timeline-track" data-phase={row.phase} style={{ width }}>
                            <RowMark
                              box={box}
                              hovered={activeHovered === row.id}
                              tipId={tipId}
                              onOpen={onOpen && (() => onOpen(row.id))}
                              onEnter={() => setHoveredId(row.id)}
                              onLeave={() => clearHover(row.id)}
                              flipped={flipped.has(row.id)}
                            />
                            {changeDate && zoom !== "month" && box?.kind === "bar" && changeDate.canMove(row) && (
                              <DateGrip box={box} change={changeDate} today={today} px={px} />
                            )}
                          </div>
                        </div>
                      );
                    })}
                </Fragment>
              );
            })}
            <div className="timeline-list-fill" />
            {preview && previewBox?.kind === "bar" && (
              <>
                {prior?.kind === "bar" && (
                  <i
                    className="timeline-drag-original"
                    aria-hidden="true"
                    style={{
                      left: `calc(var(--list) + ${prior.spec.left}px)`,
                      width: prior.spec.width,
                      top: `calc(${previewBox.rowTop}px + (var(--row) - 22px) / 2)`,
                    }}
                  />
                )}
                <span
                  className="timeline-drag-label"
                  style={{ left: `calc(var(--list) + ${x(dayOf(preview.day))}px)`, top: previewBox.rowTop }}
                >
                  {weekdayDate(dayOf(preview.day), yearOf(now))}
                </span>
              </>
            )}
            {hoveredBox && note && (
              <div ref={tipRef} id={tipId} role="tooltip" className="timeline-tip" data-for={hoveredBox.row.id}>
                <strong className="timeline-tip-title">{note.title}</strong>
                <span className="timeline-tip-line">{note.dates}</span>
                {note.source && (
                  <span className="timeline-tip-line" data-tone={optTone(note.tone)}>
                    {note.source}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </section>
  );
}

function StandaloneTimeline(props: TimelineProps) {
  const phaseFolds = useTimelineFolds(props.foldKey);
  return <Timeline {...props} phaseFolds={phaseFolds} />;
}

export function mountTimeline(host: HTMLElement, initial: TimelineProps) {
  const root = createBoundedRoot(host, "timeline");
  let disposed = false;
  function update(props: TimelineProps) {
    if (disposed) return;
    flushSync(() => root.render(<StandaloneTimeline key={props.foldKey} {...props} />));
  }
  update(initial);
  return {
    update,
    dispose() {
      if (disposed) return;
      disposed = true;
      root.unmount();
    },
  };
}
