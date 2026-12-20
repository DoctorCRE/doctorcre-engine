import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  DealPlaybook,
  PlaybookDeal,
  PlaybookPhase,
  PlaybookProof,
  PlaybookRole,
} from "../../../shared/deal-playbook.ts";
import {
  type BoardStep,
  boardGates,
  boardSteps,
  type KindFilter,
  kindLabels,
  phaseAdvisories,
  representationNotice,
  roleLabels,
  statusLabels,
} from "./deal-playbook-model.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { PlaybookResourceItem } from "./playbook-resource.tsx";

type TodoAction = "complete" | "reopen" | "skip";
type Ports = {
  getDealPlaybook: (deal: string | null) => Promise<DealPlaybook>;
  saveWorkflowTodo: (deal: string, todo: string, action: TodoAction, args: object) => Promise<unknown>;
  movePlaybookDeal: (deal: string, args: object) => Promise<unknown>;
};
type Panel =
  | { kind: "step"; key: string; fromFollowUp?: boolean }
  | { kind: "followups" }
  | { kind: "advisory" | "move"; phase: PlaybookPhase };
const filters = ["all", "lease", "purchase", "renewal"] as const;
const symbols = { open: "○", evidence: "✓", partner_checked: "✓", skipped: "−" };

function StepButton({
  entry,
  selected,
  current = false,
  onClick,
}: {
  entry: BoardStep;
  selected: boolean;
  current?: boolean;
  onClick: (source: HTMLButtonElement) => void;
}) {
  return (
    <button
      type="button"
      className="playbook-step"
      aria-pressed={selected}
      aria-current={current ? "step" : undefined}
      onClick={(event) => onClick(event.currentTarget)}
    >
      {entry.status && (
        <span className="playbook-step-marker" data-status={entry.status} aria-hidden="true">
          {symbols[entry.status]}
        </span>
      )}
      <span className="playbook-step-copy">
        <span>{entry.placement.label}</span>
        {entry.status && (
          <small>
            {current && "Next step · "}
            {statusLabels[entry.status]}
          </small>
        )}
      </span>
    </button>
  );
}

function Proofs({ title, proofs, graph }: { title: string; proofs: PlaybookProof[]; graph: DealPlaybook }) {
  if (!proofs.length) return null;
  return (
    <section>
      <h4>{title}</h4>
      <ul>
        {proofs.map((proof) => {
          const recorded = proof.todo_keys.some((key) => {
            const status = graph.deal?.progress[key]?.status;
            return status === "evidence" || status === "partner_checked";
          });
          return (
            <li key={JSON.stringify(proof)}>
              {proof.label}
              {graph.deal && (
                <small className="playbook-proof" data-recorded={recorded}>
                  {recorded ? "Recorded" : "Open"}
                </small>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function StepProof({ live, mode }: { live: PlaybookDeal["progress"][string]; mode: string }) {
  if (live.status === "skipped") return null;
  return (
    <>
      {live.settlement?.state === "conflict" ? (
        <p>Conflicting proof. Check the records before confirming.</p>
      ) : (
        live.status === "open" && (
          <p>
            {live.partial
              ? "Partial progress. Completion still needs proof."
              : mode === "evidence"
                ? "Missing proof. Check the linked records."
                : "Awaiting partner confirmation."}
          </p>
        )
      )}
      {live.settlement?.state === "mail_reported" && !live.mail_proof?.some((entry) => entry.completed) && (
        <p>Email proof unavailable here.</p>
      )}
      {live.mail_proof?.map((entry) => (
        <p key={entry.source_id}>
          {entry.completed ? "Completion" : "Progress"} · {entry.occurred_on} · Playbook v{entry.version}{" "}
          <q>{entry.detail}</q>
        </p>
      ))}
    </>
  );
}

const reopenable = ({ status }: BoardStep, live?: PlaybookDeal["progress"][string]) =>
  status === "skipped" || status === "partner_checked" || live?.settlement?.state === "mail_reported";

function TodoDetails({
  entry,
  deal,
  busy,
  onSave,
  onBack,
}: {
  entry: BoardStep;
  deal: PlaybookDeal | null;
  busy: boolean;
  onSave: (action: TodoAction, reason?: string) => void;
  onBack?: () => void;
}) {
  const [skipping, setSkipping] = useState(false);
  const { placement, step, status } = entry;
  const live = deal?.progress[step.todo_key];
  const canSave = deal?.workflow && status && placement.track !== "after_close" && placement.kind !== "conditional";
  const skip = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    if (reason) onSave("skip", reason);
  };
  return (
    <>
      {onBack && (
        <button type="button" className="playbook-control" onClick={onBack}>
          Back to after close
        </button>
      )}
      <p className="playbook-meta">
        <span>{roleLabels[placement.owner_role]}</span>
        <span>
          {status ? statusLabels[status] : step.completion_mode === "evidence" ? "Evidence-backed" : "Partner checked"}
        </span>
      </p>
      {live?.evidence && status && (
        <p>
          {live.evidence}
          {live.finished_on && (
            <>
              {" "}
              · <time dateTime={live.finished_on}>{live.finished_on}</time>
            </>
          )}
        </p>
      )}
      {status && live && <StepProof live={live} mode={step.completion_mode} />}
      {status === "skipped" && live?.skip_reason && <p>{live.skip_reason}</p>}
      {deal && step.todo_key === "representation" && (
        <section className="playbook-representation">
          <h3>Representation</h3>
          {representationNotice(deal.representation).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
      )}
      {placement.subtasks.length > 0 && (
        <section>
          <h3>Subtasks</h3>
          <ul>
            {placement.subtasks.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </section>
      )}
      {(placement.coaching.length > 0 || placement.notes) && (
        <details>
          <summary>Coaching notes</summary>
          {placement.notes && <p>{placement.notes}</p>}
          {placement.coaching.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </details>
      )}
      {placement.resources.length > 0 && (
        <section>
          <h3>Templates and tools</h3>
          <ul>
            {placement.resources.map((resource) => (
              <PlaybookResourceItem key={JSON.stringify(resource)} resource={resource} />
            ))}
          </ul>
        </section>
      )}
      {canSave && (
        <div className="playbook-actions">
          {status === "open" && (
            <>
              {step.completion_mode === "partner_checked" && (
                <button type="button" className="playbook-primary" disabled={busy} onClick={() => onSave("complete")}>
                  Mark complete
                </button>
              )}
              <button
                type="button"
                className="playbook-control"
                disabled={busy}
                aria-expanded={skipping}
                onClick={() => setSkipping(!skipping)}
              >
                Skip
              </button>
            </>
          )}
          {reopenable(entry, live) && (
            <button type="button" className="playbook-control" disabled={busy} onClick={() => onSave("reopen")}>
              Reopen
            </button>
          )}
          {status === "open" && skipping && (
            <form onSubmit={skip}>
              <label>
                Reason for skipping
                <textarea name="reason" required maxLength={500} />
              </label>
              <button type="submit" className="playbook-primary" disabled={busy}>
                Save skip
              </button>
            </form>
          )}
        </div>
      )}
    </>
  );
}

function MoveForm({
  graph,
  phase,
  busy,
  onMove,
}: {
  graph: DealPlaybook;
  phase: PlaybookPhase;
  busy: boolean;
  onMove: (args: object) => void;
}) {
  const [outcome, setOutcome] = useState<"won" | "lost">("won");
  const deal = graph.deal;
  if (!deal?.move) return null;
  const move = deal.move;
  const closing = phase === "closed";
  const advisories = phaseAdvisories(graph, phase);
  const label = graph.phases.find(({ id }) => id === phase)?.label;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const reason = String(fields.get("reason") ?? "").trim();
    const value = String(fields.get("value") ?? "");
    onMove({
      seen_change_id: move.seen_change_id,
      phase: {
        from: move.from,
        to: closing && outcome === "lost" ? "dead" : phase,
        ...(reason && { reason }),
        ...(closing && { on: fields.get("on") }),
      },
      ...(closing && outcome === "won" && value !== "" && { fields: { closed_value: Number(value) } }),
    });
  };
  return (
    <form className="playbook-move" onSubmit={submit}>
      {advisories.length > 0 && (
        <section className="playbook-warning" aria-label="Open advisories">
          <h3>Open advisories</h3>
          <ul>
            {advisories.map((advisory) => (
              <li key={advisory.gate_key}>
                {graph.gates.find((gate) => gate.key === advisory.gate_key && gate.kind === deal.kind)?.label}
                <ul>
                  {advisory.missing.map((proof) => (
                    <li key={JSON.stringify(proof)}>{proof.label}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          <p>You can move the deal with these items open.</p>
        </section>
      )}
      {closing && (
        <>
          <label>
            Outcome
            <select
              name="outcome"
              value={outcome}
              onChange={(event) => setOutcome(event.currentTarget.value === "lost" ? "lost" : "won")}
            >
              <option value="won">Won</option>
              <option value="lost">Lost</option>
            </select>
          </label>
          <label>
            Closed on
            <input name="on" type="date" defaultValue={move.today} max={move.today} required />
          </label>
          {outcome === "won" && (
            <label>
              Closed value (optional)
              <input name="value" type="number" min="0.01" step="any" />
            </label>
          )}
        </>
      )}
      <label>
        {closing && outcome === "lost" ? "Reason the deal was lost" : "Reason for moving (optional)"}
        <textarea name="reason" maxLength={500} required={closing && outcome === "lost"} />
      </label>
      <button type="submit" className="playbook-primary" disabled={busy}>
        {closing ? "Close deal" : `Move to ${label}`}
      </button>
    </form>
  );
}

function Playbook({ dealId, ports, canMove }: { dealId: string | null; ports: Ports; canMove: boolean }) {
  const [graph, setGraph] = useState<DealPlaybook | null>(null);
  const [kind, setKind] = useState<KindFilter>("all");
  const [owner, setOwner] = useState<PlaybookRole | "">("");
  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState({ dealId });
  const anchor = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const board = useRef<HTMLElement>(null);

  useEffect(() => {
    let mounted = true;
    void ports
      .getDealPlaybook(request.dealId)
      .then((data) => {
        if (!mounted) return;
        if (data?.schema_version !== "deal-workflow-playbook.v1" || Boolean(data.deal) !== Boolean(request.dealId))
          throw new Error("Workflow response unavailable");
        setGraph(data);
        if (data.deal) setKind(data.deal.kind);
      })
      .catch(() => {
        if (mounted) setFailed(true);
      });
    return () => {
      mounted = false;
    };
  }, [ports, request]);

  useEffect(() => {
    const container = board.current;
    if (!graph?.deal?.phase) return;
    const current = container?.querySelector<HTMLElement>(".playbook-lane[aria-current=step]");
    if (container && current)
      container.scrollLeft +=
        current.getBoundingClientRect().left -
        container.getBoundingClientRect().left -
        (container.clientWidth - current.offsetWidth) / 2;
  }, [graph?.deal?.phase]);

  useEffect(() => {
    if (panel) heading.current?.focus({ preventScroll: true });
  }, [panel]);

  useEffect(() => {
    if (!panel) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy || event.defaultPrevented) return;
      event.preventDefault();
      setPanel(null);
      setMessage("");
      anchor.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [panel, busy]);

  function choose(next: Panel, source?: HTMLElement) {
    if (source) anchor.current = source;
    setMessage("");
    setPanel(next);
  }
  function close() {
    setPanel(null);
    setMessage("");
    anchor.current?.focus({ preventScroll: true });
  }

  async function save(send: () => Promise<unknown>, success: string, dismiss = false) {
    setBusy(true);
    setMessage("");
    try {
      await send();
      setMessage(success);
      if (dismiss) {
        setPanel(null);
        board.current?.focus({ preventScroll: true });
      }
      try {
        setGraph(await ports.getDealPlaybook(dealId));
      } catch {
        setMessage("Saved. Reload the workflow to see the change.");
      }
    } catch (error) {
      const conflict = error instanceof Error && "status" in error && error.status === 409;
      setMessage(
        conflict ? "The deal changed. Reload the workflow before saving again." : "Could not save. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  const visible = graph ? boardSteps(graph, { kind, owner, search }) : [];
  const deal = graph?.deal ?? null;
  const followups = visible.filter(({ placement }) => placement.track === "after_close");
  const entry = panel?.kind === "step" ? visible.find(({ step }) => step.todo_key === panel.key) : undefined;
  const phase = panel && "phase" in panel ? graph?.phases.find(({ id }) => id === panel.phase) : undefined;
  const firstAdvisory = graph?.phases.find(({ id }) =>
    deal?.advisories.some((advisory) => advisory.target_phase === id),
  );
  let title: string | undefined;
  let details: ReactNode;
  if (graph && panel?.kind === "followups") {
    title = "After close · Client / Leases ending";
    details = followups.map((item) => (
      <StepButton
        key={item.step.todo_key}
        entry={item}
        selected={false}
        onClick={() => choose({ kind: "step", key: item.step.todo_key, fromFollowUp: true })}
      />
    ));
  }
  if (panel?.kind === "step" && entry) {
    title = entry.placement.label;
    details = (
      <TodoDetails
        key={entry.step.todo_key}
        entry={entry}
        deal={deal}
        busy={busy}
        {...(panel.fromFollowUp && { onBack: () => choose({ kind: "followups" }) })}
        onSave={(action, reason) => {
          if (!deal?.workflow) return;
          const args =
            action === "complete"
              ? { workflow_id: deal.workflow.id, version: deal.workflow.version }
              : action === "skip"
                ? { reason }
                : {};
          void save(() => ports.saveWorkflowTodo(deal.id, entry.step.todo_key, action, args), "Workflow updated.");
        }}
      />
    );
  }
  if (graph && phase && panel?.kind === "advisory") {
    title = `Advisory before ${phase.label}`;
    const unique = new Map(
      boardGates(graph, kind, phase.id).map((gate) => [JSON.stringify([gate.key, gate.all_of, gate.any_of]), gate]),
    );
    details = [...unique.values()].map((gate) => (
      <section key={JSON.stringify(gate)}>
        <h3>{gate.label}</h3>
        <Proofs title="All of" proofs={gate.all_of} graph={graph} />
        <Proofs title="Any of" proofs={gate.any_of} graph={graph} />
      </section>
    ));
  }
  if (graph && phase && panel?.kind === "move" && deal) {
    title = phase.id === "closed" ? "Close this deal" : `Move to ${phase.label}`;
    details = (
      <MoveForm
        key={phase.id}
        graph={graph}
        phase={phase.id}
        busy={busy}
        onMove={(args) => void save(() => ports.movePlaybookDeal(deal.id, args), "Deal moved.", true)}
      />
    );
  }

  // The template's choices join the Knowledge tab bar, so its first step starts in the fold (flows B5).
  const tabBar = dealId ? null : document.getElementById("appTabsSlot");
  const kindChoices = (
    <>
      {graph && (
        <fieldset className="playbook-kinds" aria-label="Deal kind">
          {[...filters, ...(deal?.kind === "fallback" ? ["fallback" as const] : [])].map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={kind === key}
              onClick={() => {
                setKind(key);
                setPanel(null);
                setMessage("");
              }}
            >
              {kindLabels[key]}
            </button>
          ))}
        </fieldset>
      )}
    </>
  );
  const toolChoices = (
    <>
      {deal && (
        <>
          <span className="playbook-deal" title={deal.name}>
            {deal.name}
          </span>
          <small>{deal.owner}</small>
        </>
      )}
      {graph && (
        <>
          <label>
            <span className="sr-only">Search steps</span>
            <input
              type="search"
              placeholder="Search steps"
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
          </label>
          <label>
            <span className="sr-only">Owner role</span>
            <select
              value={owner}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setOwner(Object.keys(roleLabels).find((role): role is PlaybookRole => role === value) ?? "");
              }}
            >
              <option value="">All owners</option>
              {Object.entries(roleLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {firstAdvisory && (
        <button
          type="button"
          className="playbook-advisory"
          onClick={(event) => {
            setKind(deal?.kind ?? "all");
            choose({ kind: "advisory", phase: firstAdvisory.id }, event.currentTarget);
          }}
        >
          ◆ {firstAdvisory.label} advisory
        </button>
      )}
    </>
  );
  return (
    <div className="playbook" data-bar={tabBar ? "tabs" : undefined}>
      {tabBar ? (
        createPortal(
          <div className="playbook-bar">
            {kindChoices}
            {toolChoices}
          </div>,
          tabBar,
        )
      ) : (
        <>
          <header className="playbook-top">
            {dealId && (
              <a href={`/deals?deal=${encodeURIComponent(dealId)}`} className="playbook-control">
                Back to deal
              </a>
            )}
            {kindChoices}
          </header>
          <div className="playbook-tools">
            <strong>{dealId ? "Live Deal Overlay" : "Playbook Template"}</strong>
            {toolChoices}
          </div>
        </>
      )}
      <div className="playbook-content" id="workflow-board">
        {graph ? (
          <section
            className="playbook-scroll"
            id="playbook-phases"
            tabIndex={-1}
            ref={board}
            aria-label="Workflow phases"
          >
            <div className="playbook-lanes">
              {graph.phases.map(({ id, label }, index) => {
                const entries = visible.filter(
                  ({ placement }) => placement.phase === id && placement.track !== "after_close",
                );
                const live = entries.filter(({ status }) => status);
                const done = live.filter(({ status }) => status === "evidence" || status === "partner_checked").length;
                const gate = boardGates(graph, kind, id).length > 0;
                const current = deal?.phase === id;
                const move = canMove && deal?.move && !current;
                const list = (track: "main" | "alongside") =>
                  entries
                    .filter(({ placement }) => placement.track === track)
                    .map((item) => (
                      <StepButton
                        key={item.step.todo_key}
                        entry={item}
                        selected={entry?.step.todo_key === item.step.todo_key}
                        current={item.status === "open" && deal?.next_todo_key === item.step.todo_key}
                        onClick={(source) => choose({ kind: "step", key: item.step.todo_key }, source)}
                      />
                    ));
                return (
                  <div key={id} className="playbook-column">
                    {index > 0 &&
                      (gate ? (
                        <button
                          type="button"
                          className="playbook-gate"
                          aria-label={`Advisory before ${label}`}
                          aria-expanded={panel?.kind === "advisory" && panel.phase === id}
                          onClick={(event) => choose({ kind: "advisory", phase: id }, event.currentTarget)}
                        >
                          ◆
                        </button>
                      ) : (
                        <span aria-hidden="true" className="playbook-divider">
                          ◇
                        </span>
                      ))}
                    <section
                      className="playbook-lane"
                      data-phase={id}
                      aria-label={label}
                      {...(current && { "aria-current": "step" })}
                    >
                      <header>
                        <h2>{label}</h2>
                        <small>{live.length ? `${done}/${live.length}` : entries.length || ""}</small>
                        {current && <small className="playbook-current">Current phase</small>}
                      </header>
                      <div className="playbook-lane-steps">
                        {list("main")}
                        {entries.some(({ placement }) => placement.track === "alongside") && (
                          <>
                            <h3>Alongside</h3>
                            {list("alongside")}
                          </>
                        )}
                        {id === "closed" && followups.length > 0 && (
                          <button
                            type="button"
                            className="playbook-followups"
                            onClick={(event) => choose({ kind: "followups" }, event.currentTarget)}
                          >
                            After close <span>Client / Leases ending</span>
                          </button>
                        )}
                      </div>
                      {move && (
                        <button
                          type="button"
                          className="playbook-lane-move"
                          aria-label={`Move to ${label}`}
                          onClick={(event) => choose({ kind: "move", phase: id }, event.currentTarget)}
                        >
                          Move here
                        </button>
                      )}
                    </section>
                  </div>
                );
              })}
            </div>
          </section>
        ) : (
          <p role="status">
            {failed ? (
              <>
                Workflow unavailable.{" "}
                <button
                  type="button"
                  onClick={() => {
                    setFailed(false);
                    setRequest({ dealId });
                  }}
                >
                  Try again
                </button>
              </>
            ) : (
              "Loading workflow…"
            )}
          </p>
        )}
        {graph && !visible.length && (
          <p className="playbook-empty" role="status">
            No steps match these filters.
          </p>
        )}
        {title && (
          <aside className="playbook-inspector" aria-labelledby="playbook-inspector-heading">
            <header>
              <h2 id="playbook-inspector-heading" ref={heading} tabIndex={-1}>
                {title}
              </h2>
              <button
                type="button"
                className="playbook-control"
                aria-label="Close inspector"
                disabled={busy}
                onClick={close}
              >
                ×
              </button>
            </header>
            <div className="playbook-inspector-body">
              {details}
              <p role="status">{message}</p>
              {message.includes("Reload the workflow") && (
                <button type="button" className="playbook-control" onClick={() => location.reload()}>
                  Reload workflow
                </button>
              )}
            </div>
          </aside>
        )}
        {!title && message && (
          <p className="playbook-empty" role="status">
            {message}
          </p>
        )}
      </div>
    </div>
  );
}

export function mountDealPlaybook(host: HTMLElement, ports: Ports, dealId: string | null, canMove: boolean) {
  const root = createBoundedRoot(host, "deal-playbook");
  root.render(<Playbook ports={ports} dealId={dealId} canMove={canMove} />);
  return () => root.unmount();
}
