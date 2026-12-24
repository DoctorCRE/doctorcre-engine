import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";
import { criticalDateDisplayLabel } from "../../../shared/calendar.ts";
import type { DealRequirements } from "../../../shared/deals.ts";
import { ClosingRoomSection } from "./closing-room.tsx";
import { ContractReviewSection } from "./contract-review.tsx";
import { IntakePrepSection } from "./deal-intake-prep.tsx";
import { BuildoutSection } from "./deal-plan-buildout.tsx";
import { savePlanChange, TypicalLengths } from "./deal-plan-lengths.tsx";
import {
  chartLinks,
  chartRow,
  criticalDateNote,
  type DealTimeline,
  dateAfter,
  dayText,
  forecastGapNotice,
  forwardLinks,
  PHASES,
  type Plan,
  type PlanPart,
  type ProofRecord,
  partner,
  partStatus,
  phaseBar,
  prerequisiteParents,
  previewPlanDates,
  proofRecordLabel,
  range,
  rowDay,
  rowsUnderMilestones,
  type SourceStep,
  workSpan,
} from "./deal-plan-model.ts";
import { DealRequirementsSection } from "./deal-requirements.tsx";
import { createBoundedRoot } from "./error-boundary.tsx";
import { reportAppFailure } from "./failure-report.ts";
import { FormDate } from "./form-date.tsx";
import {
  dateTone,
  RowGlyph,
  rowAtRisk,
  Timeline,
  TimelineAttentionIcon,
  type TimelineGroup,
  type TimelineLink,
  type TimelineRow,
  useTimelineFolds,
} from "./timeline.tsx";
import { dayOf, shortDate, yearOf } from "./timeline-scale.ts";

type Change = { id: string; day: string };
type Undo = { path: string; args: object; label: string };
type StepVersion = { change_id: number | null; due: string | null };
type ChangeReceipt = {
  change_id?: number;
  base_version?: number;
  previous_on?: string | null;
  rebased?: boolean;
  write_change_id?: number;
};
type View = "mine" | "risk" | "soon";
type PlanPanel =
  | { kind: "item"; id: string; edit?: "date" | "done" | "drop" }
  | { kind: "lengths" }
  | { kind: "reset" };
type Milestone = {
  group: string;
  row?: string | undefined;
  day: string;
  label: string;
  deal?: string;
  expected?: boolean;
  tone?: ReturnType<typeof dateTone>;
};
type Inputs = {
  today: string;
  viewer: string | null;
  request: typeof fetch;
  reload: () => Promise<unknown>;
} & (
  | {
      mode: "plan";
      deal: string;
      phase: keyof typeof PHASES;
      active: boolean;
      plan: Plan & { requirements?: DealRequirements };
      steps: SourceStep[];
      canSave: boolean;
      kind: string | null;
      statusHost: HTMLElement;
      openWorkflow?: { items: ReadonlySet<string>; open: (item: string, opener: HTMLElement) => void };
    }
  | { mode: "board"; deals: DealTimeline[]; canSave: boolean; toolsHost: HTMLElement }
);
function signingRecorded(plan: Plan | null | undefined) {
  return (
    plan?.rows.some((row) => row.kind === "todo" && row.id === "executed_lease" && row.state === "finished") ?? false
  );
}
export function signingCaption(plan: Plan | null | undefined, today: string) {
  if (!plan?.expected_signing_on) return "";
  const label = signingRecorded(plan) ? "Lease signed" : "Signing expected";
  return `${label} ${shortDate(dayOf(plan.expected_signing_on), yearOf(dayOf(today)))}`;
}
const signingName = (recorded: boolean) => (recorded ? "Lease signed" : "Lease signing");
const stepMap = (steps: SourceStep[]) => new Map(steps.map((step) => [`step:${step.id}`, step]));

// A computer shows the chart from 1024px; a narrower screen lists the plan's items.
const listPlan = () => matchMedia("(width < 1024px)");
// A critical date further than this past the deal's work, such as a lease end years out, stays off the chart's scale.
const DATE_HORIZON_DAYS = 180;
function subscribeListPlan(change: () => void) {
  const media = listPlan();
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

function mobileDateRange(row: TimelineRow, start: string | null, day: string | null, today: string) {
  if (start && day && start !== day && (row.kind === "todo" || row.kind === "step") && row.state === "done") {
    return `${dayText(start, today)}–${dayText(day, today)}`;
  }
  const prefix = start && start !== day ? `From ${dayText(start, today)} · ` : "";
  return `${prefix}${row.when ?? (start ? "No end date recorded" : "No date recorded")}`;
}

function PlanDateItems({
  rows,
  today,
  opened,
  open,
  detail,
  label,
}: {
  rows: TimelineRow[];
  today: string;
  opened: string | undefined;
  open: (id: string) => void;
  detail: ReactNode;
  label?: string;
}) {
  const startOf = (row: TimelineRow) => ("start" in row ? row.start : null);
  const sortDay = (row: TimelineRow) => rowDay(row) ?? startOf(row) ?? "9999";
  const sorted = [...rows].sort((a, b) => sortDay(a).localeCompare(sortDay(b)));
  const items = rowsUnderMilestones(sorted).map((row) => ({ row, start: startOf(row), day: rowDay(row) }));
  return (
    <ul className="deal-plan-items" aria-label={label}>
      {items.map(({ row, start, day }) => {
        const late = row.kind === "step" && row.state === "open" && row.due < today;
        const dateLabel = late
          ? `Overdue · ${row.when ?? dayText(row.due, today)}`
          : mobileDateRange(row, start, day, today);
        return (
          <li key={row.id} className="deal-plan-item" data-parent={row.kind === "todo" ? row.parentId : undefined}>
            <button
              type="button"
              data-plan-item={row.id}
              aria-expanded={opened === row.id}
              onClick={() => open(row.id)}
            >
              {late ? (
                <span className="timeline-glyph" aria-hidden="true">
                  <span className="timeline-alert">!</span>
                </span>
              ) : (
                <RowGlyph
                  row={row}
                  owner={false}
                  tone={row.kind === "date" ? dateTone(row, dayOf(today)) : undefined}
                />
              )}
              {row.name}
            </button>
            <div className="deal-plan-item-meta">
              <span>
                {PHASES[row.phase]}
                {row.kind === "step" && ` · ${row.owner}`}
              </span>
              <span data-tone={late ? "late" : row.kind === "todo" && row.proofConflict ? "soon" : undefined}>
                {dateLabel}
              </span>
            </div>
            {opened === row.id && detail}
          </li>
        );
      })}
    </ul>
  );
}

function PlanDateList({
  groups,
  today,
  opened,
  open,
  detail,
  folds,
  onToggleFold,
  filtered,
}: {
  groups: TimelineGroup[];
  today: string;
  opened: string | undefined;
  open: (id: string) => void;
  detail: ReactNode;
  folds: Record<string, boolean>;
  onToggleFold: (id: string) => void;
  filtered: boolean;
}) {
  const isCompletedEarlierPhase = (group: TimelineGroup) =>
    Boolean(
      group.startsFolded &&
        group.done &&
        group.rows.length > 0 &&
        group.rows.every((row) => row.kind !== "date" && (row.state === "done" || row.state === "checked")),
    );
  const completedCandidates = filtered ? [] : groups.filter(isCompletedEarlierPhase);
  const openCandidates = filtered ? groups : groups.filter((group) => !isCompletedEarlierPhase(group));
  const canFoldCompleted = completedCandidates.length > 0 && openCandidates.some((group) => group.rows.length > 0);
  const completedGroups = canFoldCompleted ? completedCandidates : [];
  const openGroups = canFoldCompleted ? openCandidates : groups;
  const openRows = openGroups.flatMap((group) => group.rows);
  if (!completedGroups.length && !openRows.length) return <p role="status">No matching items</p>;
  return (
    <>
      {completedGroups.length > 0 && (
        <div className="deal-plan-completed-phases">
          {completedGroups.map((group) => {
            const collapsed = folds[group.id] ?? group.startsFolded;
            return (
              <section key={group.id} className="deal-plan-phase-fold" data-phase={group.id}>
                <button
                  type="button"
                  className="deal-plan-phase-toggle"
                  aria-expanded={!collapsed}
                  onClick={() => onToggleFold(group.id)}
                >
                  <svg className="timeline-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M6 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="deal-plan-phase-name">{group.name}</span>
                  {group.count && (
                    <span className="deal-plan-phase-count">
                      <span>{group.count}</span>
                      {group.done && (
                        <span className="deal-plan-phase-done" aria-hidden="true">
                          ✓
                        </span>
                      )}
                    </span>
                  )}
                </button>
                {!collapsed && (
                  <PlanDateItems rows={[...group.rows]} today={today} opened={opened} open={open} detail={detail} />
                )}
              </section>
            );
          })}
        </div>
      )}
      {openRows.length > 0 && (
        <PlanDateItems rows={openRows} today={today} opened={opened} open={open} detail={detail} label="Plan items" />
      )}
    </>
  );
}

function ProofRecords({
  label,
  records,
  today,
  conflict,
}: {
  label: string;
  records: ProofRecord[];
  today: string;
  conflict?: boolean;
}) {
  return (
    <>
      <h4 data-tone={conflict ? "soon" : undefined}>{label}</h4>
      <ul>
        {records.map((record) => (
          <li key={`${record.source_kind}:${record.source_id}`}>{proofRecordLabel(record, today)}</li>
        ))}
      </ul>
    </>
  );
}

function TodoProof({ row, today }: { row: Extract<Plan["rows"][number], { kind: "todo" }>; today: string }) {
  const { settlement } = row;
  switch (settlement?.state) {
    case "proved_on_day":
    case "proved_day_unknown":
      return (
        <div className="deal-plan-proof">
          <p>Automatically proved</p>
          <ProofRecords label="Proof source" records={[settlement.source]} today={today} />
          {settlement.corroborating.length > 0 && (
            <ProofRecords label="Corroborating records" records={settlement.corroborating} today={today} />
          )}
        </div>
      );
    case "conflict":
      return (
        <div className="deal-plan-proof">
          <ProofRecords label="Conflicting records" records={settlement.sources} today={today} conflict />
        </div>
      );
    case "mail_reported":
      return <p>Reported by email</p>;
    case "partner_checked":
      return <p>Checked by {partner(settlement.by) ?? "a partner"}</p>;
    case "partner_skipped":
      return (
        <>
          <p>Skipped by {partner(settlement.by) ?? "a partner"}</p>
          {settlement.skip_reason && <p>{settlement.skip_reason}</p>}
        </>
      );
    default:
      return row.state === "skipped" && row.skip_reason ? <p>{row.skip_reason}</p> : null;
  }
}

function PlanParts({
  name,
  parts,
  today,
  guide,
}: {
  name: string;
  parts: PlanPart[];
  today: string;
  guide?: { items: ReadonlySet<string>; open: (item: string, opener: HTMLElement) => void } | undefined;
}) {
  return (
    <section className="deal-plan-parts" aria-label={`${name} checklist`}>
      <h4>Checklist</h4>
      <ul>
        {parts.map((part) => {
          const status = partStatus(part, today);
          return (
            <li key={part.id} data-state={part.state}>
              <span>{part.label}</span>
              {guide?.items.has(part.id) ? (
                <button
                  type="button"
                  className="deal-plan-part-status"
                  aria-label={`${part.label}: ${status}. Guidance and actions`}
                  onClick={(event) => guide.open(part.id, event.currentTarget)}
                >
                  {status}
                </button>
              ) : (
                <span className="deal-plan-part-status">{status}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PlanScreen(props: Inputs) {
  const { today, viewer } = props;
  const board = props.mode === "board";
  const list = useSyncExternalStore(subscribeListPlan, () => listPlan().matches) && !board;
  const [owner, setOwner] = useState("");
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<View | null>(null);
  const [recorded, setRecorded] = useState(false);
  const [sort, setSort] = useState("phase");
  const [reveal, setReveal] = useState<
    Pick<Milestone, "group" | "row" | "day"> & { focus?: boolean; fallbackIndex?: number; fit?: "item" | "milestone" }
  >();
  const [panel, setPanel] = useState<PlanPanel>();
  const planRoot = useRef<HTMLDivElement>(null);
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const closeFocus = useRef<{ opener: HTMLElement | null; id: string } | null>(null);
  const restoreOnClose = useRef(false);
  const foldKey = props.mode === "plan" ? `deal-${props.deal}` : "deals";
  const phaseFolds = useTimelineFolds(foldKey);
  const [folds, setFolds] = phaseFolds;
  const [preview, setPreview] = useState<Change | null>(null);
  const [status, setStatus] = useState("");
  const [undo, setUndo] = useState<Undo>();
  const saving = useRef(false);
  const savedSteps = useRef(new Map<string, StepVersion>());
  const savedPlanVersion = useRef(0);
  const [busy, setBusy] = useState(false);
  const sourceSteps = new Map<string, StepVersion>();
  const stepVersionFor = (row: Extract<Plan["rows"][number], { kind: "step" }>, seen: number | null) => {
    const saved = savedSteps.current.get(row.id.slice("step:".length));
    return saved && (saved.change_id ?? 0) > (seen ?? 0) ? saved : { change_id: seen, due: row.to_on };
  };
  const through = dateAfter(today, 14);
  const soon = (day: string | null) => day !== null && day >= today && day <= through;
  const atRisk = (row: TimelineRow) => rowAtRisk(row, dayOf(today));
  const mine = (row: TimelineRow) => row.kind === "step" && row.owner === partner(viewer);
  const expected = (row: TimelineRow) => row.kind === "todo" && row.state === "expected";
  const groups: TimelineGroup[] = [];
  const links: TimelineLink[] = [];
  const milestones: Milestone[] = [];
  let count = "",
    myCount = 0,
    riskCount = 0,
    soonCount = 0;
  const rowsById = new Map<string, TimelineRow>();
  const selectRows = (rows: TimelineRow[]) =>
    rows
      .filter(
        (row) =>
          row.id === preview?.id ||
          ((!recorded || !expected(row)) &&
            (!owner || row.kind !== "step" || row.owner === partner(owner)) &&
            (!filter || row.name.toLowerCase().includes(filter.toLowerCase()))),
      )
      .map((row) =>
        recorded && row.kind === "todo" && row.state === "current" ? { ...row, end: today, when: "In progress" } : row,
      );

  if (props.mode === "plan") {
    const { phase } = props;
    const plan = preview ? previewPlanDates(props.plan, preview) : props.plan;
    const steps = stepMap(props.steps);
    for (const row of props.plan.rows)
      if (row.kind === "step") sourceSteps.set(row.id, stepVersionFor(row, steps.get(row.id)?.change_id ?? null));
    const ranks = Object.keys(PHASES);
    const todos = plan.rows.filter((row) => row.kind === "todo").length;
    const planSteps = plan.rows.filter((row) => row.kind === "step").length;
    count = `${todos} to-do${todos === 1 ? "" : "s"} · ${planSteps} step${planSteps === 1 ? "" : "s"}`;
    const risk = new Set(plan.arrows.filter((arrow) => arrow.at_risk).map((arrow) => arrow.from));
    for (const span of plan.phases) {
      const facts = plan.rows.filter((row) => (row.phase ?? phase) === span.phase);
      const todos = facts.filter((row) => row.kind === "todo");
      const parents = prerequisiteParents(todos);
      const chartRows = facts.flatMap((row) => {
        const step = sourceSteps.get(row.id);
        return (
          chartRow(
            row.kind === "step" && step ? { ...row, to_on: step.due } : row,
            span.phase,
            today,
            steps,
            risk,
            parents.get(row.id),
          ) ?? []
        );
      });
      const completed = chartRows.filter(
        (row) => row.kind === "todo" && (row.state === "done" || row.state === "checked"),
      ).length;
      const all = selectRows(chartRows);
      myCount += all.filter(mine).length;
      riskCount += all.filter((row) => row.kind !== "todo" && atRisk(row)).length;
      soonCount += all.filter((row) => soon(rowDay(row))).length;
      for (const row of all) rowsById.set(row.id, row);
      const rows = all.filter(
        (row) =>
          row.id === preview?.id ||
          (view === "mine" ? mine(row) : view === "risk" ? atRisk(row) : view === "soon" ? soon(rowDay(row)) : true),
      );
      const folded = ranks.indexOf(span.phase) < ranks.indexOf(phase);
      if (!rows.length && (view || filter)) continue;
      groups.push({
        id: span.phase,
        name: PHASES[span.phase],
        count:
          plan.stale?.phase === span.phase
            ? `${plan.stale.days} days in ${PHASES[span.phase]}`
            : todos.length
              ? `${completed} of ${todos.length} to-do${todos.length === 1 ? "" : "s"}`
              : "Nothing listed",
        startsFolded: folded,
        done: folded && todos.length > 0 && completed === todos.length,
        bar: phaseBar(span, today, recorded),
        rows: rowsUnderMilestones(rows),
      });
      for (const row of facts)
        if (
          row.kind === "critical_date" &&
          row.status !== "cleared" &&
          row.on >= today &&
          rows.some((item) => item.id === row.id)
        ) {
          milestones.push({
            group: span.phase,
            row: row.id,
            day: row.on,
            label: criticalDateDisplayLabel(row.label),
            tone: dateTone(
              {
                atRisk: row.at_risk,
                day: row.on,
                state: row.status === "proposed" ? "proposed" : "confirmed",
              },
              dayOf(today),
            ),
          });
        }
    }
    links.push(...forwardLinks(chartLinks(plan.arrows, plan.rows), rowsById));
    const signed = signingRecorded(plan);
    if (plan.expected_signing_on && (!recorded || signed) && groups.some((group) => group.id === "closing")) {
      milestones.push({
        group: "closing",
        row: groups.find((group) => group.id === "closing")?.rows.find((row) => row.id === "executed_lease")?.id,
        day: plan.expected_signing_on,
        label: signingName(signed),
        expected: !signed,
      });
    }
  } else {
    const ranks = Object.keys(PHASES);
    const phaseOrder = (a: DealTimeline, b: DealTimeline) =>
      ranks.indexOf(b.phase) - ranks.indexOf(a.phase) || a.name.localeCompare(b.name);
    const bySigning = (a: DealTimeline, b: DealTimeline) =>
      (a.timeline.expected_signing_on ?? "9999").localeCompare(b.timeline.expected_signing_on ?? "9999");
    const deals = props.deals
      .filter((deal) => deal.timeline)
      .sort(
        (a, b) =>
          (sort === "owner" ? a.owner.localeCompare(b.owner) : sort === "signing" ? bySigning(a, b) : 0) ||
          phaseOrder(a, b),
      );
    for (const deal of deals) {
      const { timeline, phase, id } = deal;
      const name = deal.short_name || deal.name;
      const signingOn = timeline.expected_signing_on;
      const signed = timeline.signing_recorded === true;
      const signing =
        signingOn && (!recorded || signed) && !timeline.stale ? { day: signingOn, recorded: signed } : undefined;
      const near = (signing && soon(signing.day)) || timeline.dates.some((date) => soon(date.on));
      myCount += Number(deal.owner === viewer);
      riskCount += Number(timeline.at_risk_count > 0);
      soonCount += Number(Boolean(near));
      if (
        !preview?.id.startsWith(`${id}/`) &&
        ((view === "mine" && deal.owner !== viewer) ||
          (view === "risk" && !timeline.at_risk_count) ||
          (view === "soon" && !near))
      )
        continue;
      const risk = new Set(timeline.arrows.filter((arrow) => arrow.at_risk).map((arrow) => arrow.from));
      const prefix = (row: string) => `${id}/${row}`;
      for (const row of timeline.rows)
        if (row.kind === "step") sourceSteps.set(prefix(row.id), stepVersionFor(row, row.change_id ?? null));
      const rows = selectRows(
        timeline.rows.flatMap((row) => {
          const step = sourceSteps.get(prefix(row.id));
          const item = chartRow(
            row.kind === "step" && step ? { ...row, to_on: step.due } : row,
            phase,
            today,
            new Map(),
            risk,
          );
          return item ? [{ ...item, id: prefix(item.id) }] : [];
        }),
      );
      for (const row of rows) rowsById.set(row.id, row);
      links.push(
        ...chartLinks(timeline.arrows, timeline.rows).map((link) => ({
          ...link,
          from: prefix(link.from),
          to: prefix(link.to),
        })),
      );
      const bars = timeline.phase_spans
        .filter((span) => !timeline.stale || span.phase === timeline.stale.phase)
        .flatMap((span) => phaseBar(span, today, recorded || Boolean(timeline.stale)) ?? []);
      groups.push({
        id,
        name,
        href: `/deals?view=timeline&deal=${encodeURIComponent(id)}`,
        count: timeline.stale ? `${timeline.stale.days} days in ${PHASES[timeline.stale.phase]}` : PHASES[phase],
        startsFolded: true,
        attention: deal.attention?.reason,
        owner: partner(deal.owner),
        signing,
        bars,
        rows,
      });
      for (const date of timeline.dates)
        if (date.on >= today) {
          milestones.push({
            group: id,
            row: rows.some((row) => row.id === prefix(date.id)) ? prefix(date.id) : undefined,
            day: date.on,
            label: criticalDateDisplayLabel(date.label),
            deal: name,
            tone: dateTone(
              {
                atRisk: date.at_risk,
                day: date.on,
                state: date.status === "proposed" ? "proposed" : "confirmed",
              },
              dayOf(today),
            ),
          });
        }
      if (signing)
        milestones.push({ group: id, day: signing.day, label: signingName(signed), deal: name, expected: !signed });
    }
    if (groups.length < deals.length) count = `${groups.length} of ${deals.length} open deals`;
  }

  const savedViews = (
    <>
      {(
        [
          ["mine", board ? "My deals" : "My steps", myCount],
          ["risk", "At risk", riskCount],
          ["soon", "Next two weeks", soonCount],
        ] satisfies [View, string, number][]
      ).map(([key, label, total]) => (
        <button
          type="button"
          key={key}
          aria-pressed={view === key}
          onClick={() => {
            setView(view === key ? null : key);
            setReveal(undefined);
          }}
        >
          {label}
          <small>{total}</small>
        </button>
      ))}
      <button
        type="button"
        aria-pressed={recorded}
        onClick={() => {
          setRecorded(!recorded);
          setReveal(undefined);
        }}
      >
        Recorded only
      </button>
    </>
  );
  const typical = (
    <button className="deal-plan-typical" type="button" onClick={() => setPanel({ kind: "lengths" })}>
      Typical lengths
    </button>
  );
  const controls = (
    <div className="timeline-filters">
      {board ? (
        <select aria-label="Sort deals" value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
          <option value="phase">Furthest along</option>
          <option value="owner">By owner</option>
          <option value="signing">Expected signing</option>
        </select>
      ) : (
        <>
          <input
            className="timeline-search"
            aria-label="Filter steps"
            placeholder="Filter steps"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
          <fieldset aria-label="Step owner">
            {["", "joe", "dell"].map((slug) => (
              <button type="button" key={slug} aria-pressed={owner === slug} onClick={() => setOwner(slug)}>
                {partner(slug) ?? "Both"}
              </button>
            ))}
          </fieldset>
          <fieldset className="chip-bar" aria-label="Saved views">
            {savedViews}
            {list && typical}
          </fieldset>
        </>
      )}
    </div>
  );
  const planPath = props.mode === "plan" ? `deals/${props.deal}/plan-dates` : null;
  const version =
    props.mode === "plan" && props.plan.base_version != null
      ? Math.max(props.plan.base_version, savedPlanVersion.current)
      : undefined;
  const activeForecast = props.mode === "plan" && props.active && !props.plan.forecast_gap && !props.plan.stale;
  const invalidMoveInUndo = !activeForecast && undo && "todo" in undo.args && undo.args.todo === "move_in";
  useEffect(() => {
    if (invalidMoveInUndo) setUndo(undefined);
  }, [invalidMoveInUndo]);
  const own = props.mode === "plan" ? (props.plan.own_dates ?? {}) : {};
  const factsFor = (id: string) => {
    const [deal, item] = props.mode === "board" ? id.split("/") : ["", id];
    const facts =
      props.mode === "board" ? props.deals.find((entry) => entry.id === deal)?.timeline.rows : props.plan.rows;
    return facts?.find((row) => row.id === item);
  };
  const update = async (
    path: string,
    args: object,
    success: string,
    makeUndo?: (body: ChangeReceipt) => Undo | undefined,
  ) => {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setStatus("Saving…");
    try {
      const response = await savePlanChange(props.request, path, args);
      if (!response.ok) {
        if (response.status === 409) {
          setUndo(undefined);
          setPanel(undefined);
          setStatus(
            path.startsWith("next-steps/")
              ? "This step changed. Review the latest version."
              : "This item changed. Review the latest version.",
          );
          await props.reload();
        } else setStatus("Could not save this change.");
        return false;
      }
      const result: ChangeReceipt = await response.json();
      const changeId = result.rebased ? result.write_change_id : result.change_id;
      if (
        changeId != null &&
        path.startsWith("next-steps/") &&
        "due_on" in args &&
        (typeof args.due_on === "string" || args.due_on === null)
      )
        savedSteps.current.set(path.slice("next-steps/".length, -"/changes".length), {
          change_id: changeId,
          due: args.due_on,
        });
      if (path === planPath && result.base_version != null) savedPlanVersion.current = result.base_version;
      const receiptUndo = makeUndo?.(result);
      setStatus(
        result.rebased && makeUndo && !receiptUndo
          ? `${success} Undo is unavailable because the save did not return its version.`
          : success,
      );
      setUndo(receiptUndo);
      setPanel((current) =>
        current === panel && current?.kind === "item" && current.edit ? { kind: "item", id: current.id } : current,
      );
      await props.reload().catch((error: unknown) => {
        reportAppFailure("Could not refresh the deal plan after saving.", error);
      });
      return true;
    } catch {
      setStatus("Could not confirm the save. Refresh to see the latest version.");
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  async function changeDate(id: string, day: string, grip?: HTMLButtonElement) {
    const row = rowsById.get(id);
    if (!row) return;
    const source = sourceSteps.get(id);
    const fact = factsFor(id);
    if (source?.due === day) return;
    let saved = false;
    if (fact?.kind === "step" && source?.change_id != null) {
      const path = `next-steps/${fact.id.slice("step:".length)}/changes`;
      saved = await update(
        path,
        { due_on: day, seen_change_id: source.change_id },
        `${row.name} moved to ${dayText(day, today)}.`,
        (body) => {
          const seen = body.rebased ? body.write_change_id : body.change_id;
          return seen == null
            ? undefined
            : {
                path,
                args: { due_on: source.due, seen_change_id: seen, strict_version: true },
                label: `${row.name} date restored.`,
              };
        },
      );
    } else if (planPath && version != null && row.kind === "todo") {
      saved = await update(
        planPath,
        { todo: id, target_on: day, base_version: version },
        `${row.name} expected by ${dayText(day, today)}.${id === "move_in" ? "" : " What follows moved with it."}`,
        (body) =>
          body.base_version == null
            ? undefined
            : {
                path: planPath,
                args: { todo: id, target_on: body.previous_on ?? null, base_version: body.base_version },
                label: `${row.name} date restored.`,
              },
      );
    }
    if (!grip) return;
    setPreview(null);
    if (!saved) return;
    const group = groups.find(({ rows }) => rows.some((item) => item.id === id));
    if (group && (document.activeElement === grip || (!grip.isConnected && document.activeElement === document.body))) {
      const fallbackIndex = groups.flatMap(({ rows }) => rows).findIndex((item) => item.id === id);
      setReveal({ group: group.id, row: id, day, focus: true, fallbackIndex });
    }
  }
  const displayedGroups =
    preview && rowsById.get(preview.id)?.kind === "step"
      ? groups.map((group) => ({
          ...group,
          rows: group.rows.map((row) =>
            row.kind === "step" && row.state === "open" && row.id === preview.id
              ? { ...row, due: preview.day, when: dayText(preview.day, today) }
              : row,
          ),
        }))
      : groups;
  const sourceRow = (id: string) => {
    const visible = rowsById.get(id);
    if (props.mode !== "plan" || preview?.id !== id || visible?.kind !== "todo") return visible;
    const original = factsFor(id);
    if (!original) return undefined;
    return chartRow(original, original.phase ?? props.phase, today, new Map(), new Set()) ?? undefined;
  };
  const selected =
    panel?.kind === "item"
      ? groups
          .filter((group) => list || !(folds[group.id] ?? group.startsFolded))
          .flatMap((group) => group.rows)
          .find((row) => row.id === panel.id)
      : undefined;
  // Discard a hidden selection so showing the row again cannot revive an old edit.
  if (panel?.kind === "item" && !selected) setPanel(undefined);
  const edit = selected && panel?.kind === "item" ? panel.edit : undefined;
  const selectedDay = selected ? rowDay(selected) : null;
  const selectedFacts = selected ? factsFor(selected.id) : undefined;
  const selectedTodo = selectedFacts?.kind === "todo" ? selectedFacts : undefined;
  const selectedNote = selectedFacts?.kind === "critical_date" ? criticalDateNote(selectedFacts) : null;
  const selectedDate =
    selectedTodo && (!selectedTodo.settlement || selectedTodo.settlement.state === "open")
      ? selected?.when
      : selectedDay && dayText(selectedDay, today);
  const stepVersion = selected ? sourceSteps.get(selected.id)?.change_id : null;
  const canSetDate =
    (selected?.kind === "step" &&
      selectedFacts?.kind === "step" &&
      selectedFacts.state !== "done" &&
      stepVersion != null) ||
    (props.mode === "plan" &&
      version != null &&
      selected?.kind === "todo" &&
      selectedFacts?.kind === "todo" &&
      (selected.id === "move_in"
        ? activeForecast && (selectedFacts.state === "undated" || selectedFacts.state === "expected")
        : selected.state === "expected" && selectedFacts.state === "expected" && selectedFacts.expected_from_on));
  function openItem(id: string) {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (panel?.kind !== "item" || panel.id !== id) {
      closeFocus.current = {
        id,
        opener: active && !active.closest(".deal-plan-details, .plan-confirmation") ? active : null,
      };
    }
    if (!board && !list) {
      const row = rowsById.get(id);
      const day = row && (rowDay(row) ?? ("start" in row ? row.start : null));
      setReveal(row && day ? { group: row.phase, row: id, day, fit: "item" } : undefined);
    }
    setPanel({ kind: "item", id });
  }
  function closeItem() {
    restoreOnClose.current = true;
    setPanel(undefined);
  }
  useLayoutEffect(() => {
    if (panel !== undefined || !restoreOnClose.current) return;
    restoreOnClose.current = false;
    const saved = closeFocus.current;
    closeFocus.current = null;
    if (!saved) return;
    if (saved.opener?.isConnected) {
      saved.opener.focus({ preventScroll: true });
      return;
    }
    const escaped = CSS.escape(saved.id);
    const fallback = planRoot.current?.querySelector<HTMLElement>(
      `[data-row="${escaped}"] .timeline-bar, [data-row="${escaped}"] .timeline-date-mark, [data-row="${escaped}"] .timeline-name, [data-plan-item="${escaped}"]`,
    );
    fallback?.focus({ preventScroll: true });
  }, [panel]);
  const canReset = activeForecast && props.canSave && version != null && Object.keys(own).length > 0;
  const statusHost = props.mode === "plan" ? props.statusHost : null;
  const reset = panel?.kind === "reset" && canReset;
  const criticalEdit =
    props.canSave &&
    selectedFacts?.kind === "critical_date" &&
    selectedFacts.status !== "cleared" &&
    selected &&
    (edit === "drop" || edit === "done")
      ? {
          rowId: selected.id,
          id: selectedFacts.id,
          status: selectedFacts.status,
          resolution: edit === "drop" ? "dropped" : "done",
        }
      : undefined;
  const confirmation = reset ? "reset" : criticalEdit?.resolution;
  useLayoutEffect(() => {
    if (!statusHost?.checkVisibility() || (!status && !confirmation)) return;
    const header = statusHost.closest(".workspace-header") ?? statusHost;
    const bounds = header.getBoundingClientRect();
    const top = document.getElementById("appTopbar")?.getBoundingClientRect().bottom ?? 0;
    if (bounds.top < top || bounds.bottom > innerHeight) header.scrollIntoView({ block: "start", inline: "nearest" });
    if (confirmation) statusHost.querySelector<HTMLElement>("[data-plan-confirm]")?.focus({ preventScroll: true });
  }, [statusHost, status, confirmation]);

  const feedback = (
    <>
      {status && <small role="status">{status}</small>}
      {undo && !invalidMoveInUndo && (
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={() => void update(undo.path, undo.args, undo.label)}
        >
          Undo
        </button>
      )}
    </>
  );
  const criticalConfirmation = criticalEdit && (
    <form
      className="plan-confirmation"
      onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get("reason")).trim();
        if (reason)
          void update(
            `critical-dates/${criticalEdit.id.slice(14)}/resolve`,
            {
              resolution: criticalEdit.resolution,
              reason,
              ...(criticalEdit.status === "proposed" && { expected_status: "proposed" }),
            },
            criticalEdit.resolution === "dropped" ? "Critical date dropped." : "Critical date marked done.",
          );
      }}
    >
      <label>
        Reason
        <input data-plan-confirm name="reason" required maxLength={500} />
      </label>
      <button className="btn" type="button" onClick={() => openItem(criticalEdit.rowId)}>
        Cancel
      </button>
      <button className="btn" type="submit" disabled={busy}>
        {criticalEdit.resolution === "dropped" ? "Drop date" : "Mark date done"}
      </button>
    </form>
  );
  const planStatus =
    statusHost &&
    createPortal(
      <>
        {feedback}
        {canReset && !confirmation && (
          <button type="button" className="btn btn-quiet" onClick={() => setPanel({ kind: "reset" })}>
            Reset to typical
          </button>
        )}
        {reset && planPath && (
          <section className="plan-confirmation" aria-label="Reset to typical">
            <span>Clear all dates you set for this deal?</span>
            <button className="btn" type="button" onClick={() => setPanel(undefined)}>
              Cancel
            </button>
            <button
              className="btn"
              type="button"
              data-plan-confirm
              onClick={() => {
                setPanel(undefined);
                void update(planPath, { base_version: version }, "Typical lengths restored.");
              }}
            >
              Reset to typical
            </button>
          </section>
        )}
        {criticalConfirmation}
      </>,
      statusHost,
    );
  const detail = selected && (
    <section className="deal-plan-details" aria-label={selected.name}>
      <button type="button" className="btn btn-quiet" aria-label="Close item" onClick={closeItem}>
        ×
      </button>
      <h3>{selected.name}</h3>
      <p>{selected.kind === "step" ? selected.owner : PHASES[selected.phase]}</p>
      {selectedDate && <p>{selectedDate}</p>}
      {selectedFacts?.kind === "critical_date" && (
        <>
          {selectedFacts.source_reference && <p>{selectedFacts.source_reference}</p>}
          {selectedNote && <p>{selectedNote}</p>}
          {selectedFacts.review_reason === "overdue" && (
            <p>This proposed date has passed. Review it before confirming.</p>
          )}
          {selectedFacts.review_reason === "conflict" && (
            <p>This closes any conflicting confirmed dates and confirms this proposal.</p>
          )}
          {selectedFacts.review_reason === "superseded" && (
            <p>
              {selectedFacts.status === "open"
                ? "The source changed. This date stays on the plan until resolved. New reminders have stopped."
                : "This proposal no longer applies. Review the newer terms."}
            </p>
          )}
        </>
      )}
      {selected.kind === "todo" && selected.note && <p>{selected.note}</p>}
      {selectedTodo && <TodoProof row={selectedTodo} today={today} />}
      {selectedTodo?.parts && (
        <PlanParts
          name={selected.name}
          parts={selectedTodo.parts}
          today={today}
          guide={props.mode === "plan" ? props.openWorkflow : undefined}
        />
      )}
      {props.mode === "plan" && props.openWorkflow?.items.has(selected.id) && selected.kind === "todo" && (
        <button
          className="btn workflow-touch"
          type="button"
          onClick={(event) => props.openWorkflow?.open(selected.id, event.currentTarget)}
        >
          Guidance and actions
        </button>
      )}
      {selected.kind === "todo" && selectedFacts?.kind === "todo" && selectedFacts.typical_days != null && (
        <p>Typical length {selectedFacts.typical_days} days</p>
      )}
      {props.canSave && canSetDate && (
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() => setPanel({ kind: "item", id: selected.id, edit: "date" })}
        >
          {selected.kind === "todo" ? "Set your own date" : "Change date"}
        </button>
      )}
      {props.canSave && selectedFacts?.kind === "step" && selectedFacts.state !== "done" && stepVersion != null && (
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() =>
            void update(
              `next-steps/${selectedFacts.id.slice(5)}/end`,
              { resolution: "done", base_version: stepVersion },
              "Step marked done.",
            )
          }
        >
          Mark done
        </button>
      )}
      {props.canSave && selectedFacts?.kind === "critical_date" && selectedFacts.status !== "cleared" && (
        <>
          {selectedFacts.status === "proposed" ? (
            <button
              className="btn"
              type="button"
              disabled={busy || selectedFacts.review_reason === "superseded"}
              onClick={() =>
                void update(
                  `critical-dates/${selectedFacts.id.slice(14)}/confirm`,
                  selectedFacts.review_reason === "conflict" ? { replace_prior: true } : {},
                  "Critical date confirmed.",
                )
              }
            >
              {selectedFacts.review_reason === "conflict" ? "Replace old date" : "Confirm"}
            </button>
          ) : (
            <button
              className="btn"
              type="button"
              onClick={() => setPanel({ kind: "item", id: selected.id, edit: "done" })}
            >
              Mark done
            </button>
          )}
          <button
            className="btn"
            type="button"
            onClick={() => setPanel({ kind: "item", id: selected.id, edit: "drop" })}
          >
            Drop
          </button>
        </>
      )}
      {edit === "date" && props.canSave && canSetDate && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const day = new FormData(event.currentTarget).get("day");
            if (typeof day === "string" && day) void changeDate(selected.id, day);
          }}
        >
          <FormDate
            key={selected.id}
            name="day"
            label="New date"
            required
            disabled={busy}
            min={selected.id !== "move_in" && "start" in selected && selected.start > today ? selected.start : today}
            value={rowDay(selected)}
          />
          <button className="btn" type="submit" disabled={busy}>
            Save date
          </button>
        </form>
      )}
      {board && criticalConfirmation}
    </section>
  );
  const auxiliary = (
    <>
      {panel?.kind === "lengths" && props.mode === "plan" && (
        <TypicalLengths
          kind={props.kind ?? "lease"}
          request={props.request}
          reload={props.reload}
          canSave={props.canSave}
          report={setStatus}
          close={() => setPanel(undefined)}
        />
      )}
    </>
  );
  useEffect(() => {
    const root = planRoot.current;
    if (!root || !selected || confirmation) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        !(event.target instanceof Node && root.contains(event.target)) ||
        document.querySelector("dialog[open]")
      ) {
        return;
      }
      event.preventDefault();
      restoreOnClose.current = true;
      setPanel(undefined);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selected, confirmation]);
  const legend = (
    <span className="deal-plan-legend">
      <span>Recorded</span>
      <span data-key="expected">{board && <i aria-hidden="true" />}Expected</span>
      <span data-key="milestone">Milestone</span>
      <span data-key="soon">Due within 7 days</span>
      <span data-key="late">At risk</span>
      {board && (
        <span data-key="attention">
          <TimelineAttentionIcon />
          Needs attention
        </span>
      )}
    </span>
  );
  const notice = props.mode === "plan" ? forecastGapNotice(props.plan) : "";
  const buildout = props.mode === "plan" && props.active && props.kind === "lease" && (
    <BuildoutSection deal={props.deal} request={props.request} revision={props.plan} />
  );
  const onOpen = new Set(props.mode === "plan" ? props.plan.sections_on_open : []);
  const review = props.mode === "plan" && (props.canSave || onOpen.size > 0 || props.plan.intake_prep) && (
    <>
      {props.canSave && (
        <DealRequirementsSection
          deal={props.deal}
          requirements={props.plan.requirements}
          targetMoveIn={
            props.openWorkflow && !props.openWorkflow.items.has("move_in")
              ? undefined
              : (props.plan.own_dates?.move_in ?? null)
          }
          request={props.request}
          reload={props.reload}
        />
      )}
      <IntakePrepSection prep={props.plan.intake_prep} />
      {onOpen.has("contract_review") && (
        <ContractReviewSection deal={props.deal} kind={props.kind} request={props.request} revision={props.plan} />
      )}
      {onOpen.has("closing_room") && (
        <ClosingRoomSection deal={props.deal} request={props.request} revision={props.plan} />
      )}
    </>
  );
  const gap = notice && <p className="deal-plan-gap">{notice}</p>;
  if (list)
    return (
      <div className="deal-plan-mobile" ref={planRoot}>
        {planStatus}
        {controls}
        {auxiliary}
        {gap}
        {review}
        <PlanDateList
          groups={groups}
          today={today}
          opened={selected?.id}
          open={openItem}
          detail={detail}
          folds={folds}
          filtered={Boolean(filter || view || owner || recorded)}
          onToggleFold={(id) =>
            setFolds((prev) => ({
              ...prev,
              [id]: !(prev[id] ?? groups.find((group) => group.id === id)?.startsFolded ?? false),
            }))
          }
        />
        {buildout}
      </div>
    );
  return (
    <div className="deal-plan" ref={planRoot} data-board={board || undefined}>
      {planStatus}
      {(review || buildout) && (
        <section className="deal-plan-review">
          {review}
          {buildout}
        </section>
      )}
      <aside className="deal-plan-list">
        <h2>Milestones</h2>
        <ul>
          {milestones
            .sort((a, b) => a.day.localeCompare(b.day))
            .slice(0, board ? 6 : undefined)
            .map((item) => (
              <li key={`${item.group}:${item.row ?? item.label}`}>
                <button
                  type="button"
                  onClick={() => setReveal({ ...item, ...(board ? {} : { fit: "milestone" }) })}
                  aria-pressed={reveal?.group === item.group && reveal.row === item.row && reveal.day === item.day}
                >
                  <i data-phase={item.group} data-tone={item.tone} aria-hidden="true" />
                  <span>
                    <span>{item.label}</span>
                    {item.deal && <small>{item.deal}</small>}
                  </span>
                  <small>
                    {item.expected ? (board ? "Est. " : "est. ") : ""}
                    {dayText(item.day, today)}
                  </small>
                </button>
              </li>
            ))}
        </ul>
        {!milestones.length && <p>No upcoming milestones</p>}
        {board && <h2>Saved views</h2>}
        {board && savedViews}
      </aside>
      {!board && <div className="deal-plan-tools" ref={setToolsHost} />}
      <div className="deal-plan-chart">
        {gap}
        <Timeline
          {...range(groups, today, board ? undefined : DATE_HORIZON_DAYS, reveal?.fit ? reveal.day : undefined)}
          focus={board ? undefined : workSpan(groups)}
          key={foldKey}
          foldKey={foldKey}
          phaseFolds={phaseFolds}
          today={today}
          groups={displayedGroups}
          links={links}
          board={board}
          toolsHost={props.mode === "board" ? props.toolsHost : (toolsHost ?? undefined)}
          reveal={reveal}
          onOpen={openItem}
          controls={
            board ? (
              controls
            ) : (
              <>
                {controls}
                {typical}
                <span className="timeline-tools-sep" aria-hidden="true" />
              </>
            )
          }
          cornerLabel={
            board ? (
              groups.length && !count ? (
                <span className="timeline-corner-head">Deal</span>
              ) : (
                <span className="deal-plan-count">{groups.length ? count : "No matching items"}</span>
              )
            ) : (
              <span className="deal-plan-count">
                <span className="deal-plan-corner-head">
                  <span>{groups.length ? count : "No matching items"}</span>
                </span>
                {legend}
              </span>
            )
          }
          changeDate={
            props.canSave
              ? {
                  source: sourceRow,
                  preview,
                  busy,
                  show: (day) => {
                    setPreview(day);
                    setReveal(undefined);
                  },
                  begin: (id) => (day, grip) => void changeDate(id, day, grip),
                  canMove: (row) => {
                    if (row.kind === "step") return row.state === "open" && sourceSteps.get(row.id)?.change_id != null;
                    const fact = factsFor(row.id);
                    return (
                      row.state === "expected" &&
                      version != null &&
                      fact?.kind === "todo" &&
                      fact.state === "expected" &&
                      fact.expected_from_on != null &&
                      fact.expected_to_on != null
                    );
                  },
                }
              : undefined
          }
        />
        {board && <footer className="deal-plan-footer">{status ? feedback : legend}</footer>}
      </div>
      {detail}
      {auxiliary}
    </div>
  );
}

export function mountDealPlan(host: HTMLElement) {
  const root = createBoundedRoot(host, "deal-plan");
  return {
    update(input: Inputs) {
      flushSync(() => root.render(<PlanScreen key={input.mode === "plan" ? input.deal : "board"} {...input} />));
    },
    dispose() {
      root.unmount();
    },
  };
}
