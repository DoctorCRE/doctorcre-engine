import { useEffect, useId, useRef, useState } from "react";
import type { z } from "zod";
import { sourceHref } from "./doc-chat-display.tsx";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { confirmationPath, recordHref } from "./doc-chat-launch.ts";
import {
  type AnswerSource,
  type Confirmation,
  type dateKind,
  docRefusal,
  type PlanDraft,
  type PlanLine,
  type planTarget,
  planUndoResponse,
  type SavedPlanLine,
  type SavePlan,
  type SavePlanReceipt,
  type savedPlanResult,
} from "./doc-chat-schemas.ts";
import { DocRequestFailed, emailDestination, emailRecipients } from "./doc-email-card.tsx";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

export function conflictCode(error: unknown) {
  if (error instanceof DocRequestFailed && error.status === 409) {
    return docRefusal.safeParse(error.payload).data?.error;
  }
}

export function draftConflict(error: unknown) {
  const code = conflictCode(error);
  if (code === "version_conflict") return "changed";
  if (code === "draft_changed") return "gone";
}

const planLineLabels = {
  new_deal: "New deal",
  client_contact: "Link client contact",
  critical_date: "Critical date",
  requirement_email: "Requirement email draft",
};

const planDateKinds = {
  loi_expiry: "LOI expiry",
  option_notice: "Option notice",
  lease_commencement: "Lease commencement",
  rent_start: "Rent start",
  lease_end: "Lease expiration",
  due_diligence: "Due diligence",
  phase_effective_date: "Phase effective date",
  other: "Other",
} satisfies Record<z.infer<typeof dateKind>, string>;

const planPhases = {
  pending: "Prospective client",
  research: "Research",
  site_selection: "Site selection",
  negotiation: "Negotiating",
  legal: "Legal",
  due_diligence: "Due diligence",
  closing: "Closing",
};

const planDealKinds = {
  lease: "Lease",
  purchase: "Purchase",
  sale_leaseback: "Sale-leaseback",
  build_to_suit: "Build-to-suit",
  other: "Other",
};
const planDealReasons = {
  start_up: "Start-up",
  relocation: "Relocation",
  expansion: "Expansion",
  renewal: "Renewal",
  additional_office: "Additional office",
};

function missingPlanDeal(line: PlanLine, draft: PlanDraft) {
  if (line.kind !== "requirement_email" || !("line_id" in line.target)) return false;
  const dealLine = line.target.line_id;
  return !draft.lines.some((row) => row.line_id === dealLine && row.selected);
}

export function planSelection(plan: SavePlan, draft: PlanDraft) {
  const byId = new Map(draft.lines.map((row) => [row.line_id, row]));
  return plan.lines.flatMap((line) => {
    const row = byId.get(line.line_id);
    if (!row?.selected || missingPlanDeal(line, draft)) return [];
    const { recipients, ...otherEdits } = row.edits ?? {};
    const edits =
      typeof recipients === "string" ? { ...otherEdits, recipients: emailRecipients(recipients) } : otherEdits;
    return [{ line_id: line.line_id, ...(Object.keys(edits).length > 0 && { edits }) }];
  });
}

function PlanSource({ item }: { item: AnswerSource }) {
  const href = sourceHref(item);
  return href ? <a href={href}>{item.label}</a> : item.label;
}

function PlanInput({
  label,
  value,
  onChange,
  type = "text",
  multiline = false,
  maxLength = 4000,
  optional = false,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "date";
  multiline?: boolean;
  maxLength?: number | null;
  optional?: boolean;
  options?: Record<string, string>;
}) {
  const id = useId();
  return (
    <label htmlFor={id}>
      {label}
      {options ? (
        <select id={id} required={!optional} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
          {optional && <option value="">Not set</option>}
          {value && !Object.hasOwn(options, value) && <option value={value}>{value.replaceAll("_", " ")}</option>}
          {Object.entries(options).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      ) : multiline ? (
        <textarea
          id={id}
          value={value}
          required={!optional}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      ) : (
        <input
          id={id}
          type={type}
          value={value}
          required={!optional}
          maxLength={maxLength ?? undefined}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
    </label>
  );
}

export function PlanEditor({
  plan,
  draft,
  onEdit,
}: {
  plan: SavePlan;
  draft: PlanDraft;
  onEdit: (draft: PlanDraft) => void;
}) {
  const byId = new Map(draft.lines.map((row) => [row.line_id, row]));
  const dealNames = new Map(
    plan.lines.flatMap((line) =>
      line.kind === "new_deal" ? [[line.line_id, byId.get(line.line_id)?.edits?.name ?? line.fields.name]] : [],
    ),
  );
  return (
    <ol className="doc-chat__plan-lines">
      {plan.lines.map((line) => {
        const row = byId.get(line.line_id);
        if (!row) return null;
        const missingDeal = missingPlanDeal(line, draft);
        const selected = row.selected && !missingDeal;
        function update(next: PlanDraft["lines"][number]) {
          onEdit({ lines: draft.lines.map((other) => (other.line_id === next.line_id ? next : other)) });
        }
        return (
          <li key={line.line_id}>
            <label className="doc-chat__plan-choice">
              <input
                type="checkbox"
                checked={selected}
                disabled={missingDeal}
                onChange={(event) => update({ ...row, selected: event.currentTarget.checked })}
              />
              {planLineLabels[line.kind]}
            </label>
            <p className="doc-chat__proposal-for">
              {line.kind === "new_deal" ? (
                <>
                  For <PlanSource item={line.client} />
                </>
              ) : (
                <>
                  {line.kind === "client_contact" && (
                    <>
                      <PlanSource item={line.contact} /> for{" "}
                    </>
                  )}
                  {line.kind === "critical_date" && "On "}
                  {line.kind === "requirement_email" && "For "}
                  {"line_id" in line.target ? (
                    dealNames.get(line.target.line_id) || "the proposed deal"
                  ) : (
                    <PlanSource item={line.target} />
                  )}
                </>
              )}
            </p>
            {missingDeal && row.selected && (
              <p className="doc-chat__proposal-for">Include the new deal to save this draft.</p>
            )}
            {line.kind !== "client_contact" && (
              <fieldset disabled={!selected}>
                <PlanFields line={line} edits={row.edits} onChange={(edits) => update({ ...row, edits })} />
              </fieldset>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function PlanFields({
  line,
  edits,
  onChange,
}: {
  line: Exclude<PlanLine, { kind: "client_contact" }>;
  edits: PlanDraft["lines"][number]["edits"];
  onChange: (edits: NonNullable<PlanDraft["lines"][number]["edits"]>) => void;
}) {
  function bind(field: string, original: string | null | undefined, optional = false) {
    return {
      value: (edits && Object.hasOwn(edits, field) ? edits[field] : original) ?? "",
      optional,
      onChange(value: string) {
        const edited = { ...edits };
        if (value === (original ?? "")) delete edited[field];
        else edited[field] = optional && value === "" ? null : value;
        onChange(edited);
      },
    };
  }
  if (line.kind === "requirement_email") {
    return (
      <>
        <PlanInput label="To" maxLength={null} {...bind("recipients", line.fields.recipients.join(", "))} />
        <PlanInput label="Subject" {...bind("subject", line.fields.subject)} />
        <PlanInput label="Body" multiline {...bind("body", line.fields.body)} />
      </>
    );
  }
  const { fields } = line;
  return line.kind === "new_deal" ? (
    <>
      <PlanInput label="Deal name" {...bind("name", line.fields.name)} />
      <PlanInput label="Owner" options={{ joe: "Joe", dell: "Dell" }} {...bind("owner", line.fields.owner)} />
      <PlanInput label="Phase" options={planPhases} {...bind("phase", line.fields.phase)} />
      <PlanInput label="Deal type" options={planDealKinds} {...bind("kind", fields.kind, true)} />
      <PlanInput label="Reason" options={planDealReasons} {...bind("reason", line.fields.reason, true)} />
    </>
  ) : (
    <>
      <PlanInput label="Date type" options={planDateKinds} {...bind("kind", fields.kind)} />
      <PlanInput label="Date" type="date" {...bind("due_on", line.fields.due_on)} />
      <PlanInput label="Source" {...bind("source", line.fields.source)} />
      <PlanInput label="Note" {...bind("note", line.fields.note, true)} />
    </>
  );
}

const planSavedLabels = {
  new_deal: "Deal saved",
  client_contact: "Client contact linked",
  critical_date: "Critical date saved",
  requirement_email: "Requirement email draft saved",
};

const planDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export function savedPlanTarget(plan: SavePlan, receipt: SavePlanReceipt, target: z.infer<typeof planTarget>) {
  if ("ref" in target) return target.label;
  const deal = receipt.lines.find((line) => line.line_id === target.line_id);
  const proposed = plan.lines.find((line) => line.line_id === target.line_id);
  return (
    (deal?.status === "applied" && deal.result.kind === "new_deal" ? deal.result.fields?.name : undefined) ??
    (proposed?.kind === "new_deal" ? proposed.fields.name : undefined)
  );
}

function savedPlanIdentity(
  proposed: PlanLine,
  result: z.infer<typeof savedPlanResult>,
  plan: SavePlan,
  receipt: SavePlanReceipt,
) {
  switch (proposed.kind) {
    case "new_deal":
      return (result.kind === "new_deal" ? result.fields?.name : undefined) ?? proposed.fields.name;
    case "client_contact":
      return (result.kind === "client_contact" ? result.contact_label : undefined) ?? proposed.contact.label;
    case "requirement_email":
      return savedPlanTarget(plan, receipt, proposed.target) ?? "Deal";
    case "critical_date": {
      const { kind, due_on } = (result.kind === "critical_date" ? result.fields : undefined) ?? proposed.fields;
      return `${planDateKinds[kind]} on ${planDateFormat.format(new Date(due_on))}`;
    }
  }
}

function AppliedPlanLine({
  turnId,
  line,
  identity,
  docFetch,
}: {
  turnId: string;
  line: Extract<SavedPlanLine, { status: "applied" }>;
  identity: string;
  docFetch: DocFetch;
}) {
  const [state, setState] = useState<"saved" | "undoing" | "undone" | "changed" | "retry">("saved");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const { line_id, result, undo } = line;
  const href = result.kind === "requirement_email" ? emailDestination.deal + result.deal_id : recordHref(result.href);
  const undone = line.undone || state === "undone";
  const undoLabel = state === "undoing" ? "Undoing…" : state === "retry" ? "Retry Undo" : "Undo";
  async function revert() {
    if (!undo || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState("undoing");
    try {
      const reply = await docFetch(
        `${confirmationPath(turnId)}/${encodeURIComponent(line_id)}/undo`,
        planUndoResponse,
        { body: undo, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (reply.result.line_id !== line_id || reply.result.id !== result.id || reply.result.deal_id !== result.deal_id)
        throw Error("Invalid Doc undo receipt");
      setState("undone");
    } catch (error) {
      if (!controller.signal.aborted) setState(draftConflict(error) === "changed" ? "changed" : "retry");
    } finally {
      request.current = null;
    }
  }

  return (
    <>
      <p className="doc-chat__saved" data-tone="ok">
        <Icon path={icons.check} />
        <span>
          {undone
            ? result.kind === "client_contact"
              ? "Contact link undone"
              : "Critical date undone"
            : planSavedLabels[result.kind]}
          {" · "}
          {identity}
          {result.kind === "requirement_email" && " · Saved for review"}
          {href && (
            <>
              {" "}
              · <a href={href}>Open deal</a>
            </>
          )}
        </span>
        {undo &&
          (result.kind === "client_contact" || result.kind === "critical_date") &&
          !undone &&
          state !== "changed" && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              aria-label={`${undoLabel} ${identity}`}
              onClick={() => void revert()}
              disabled={state === "undoing"}
            >
              {undoLabel}
            </button>
          )}
      </p>
      {!undone && state === "changed" && <p role="alert">The deal has changed. Open the deal to review it.</p>}
      {!undone && state === "retry" && <p role="alert">Doc couldn’t tell if this was undone. Try again.</p>}
    </>
  );
}

function planFailure(error: string) {
  switch (error) {
    case "guidance_changed":
      return "The guidance for this task changed. Ask Doc for a fresh proposal.";
    case "target_changed":
    case "version_conflict":
      return "The record has changed.";
    case "deal_name_exists":
      return "A deal with this name already exists.";
    default:
      return "Doc couldn’t save this change.";
  }
}

export function SavedPlan({
  turnId,
  plan,
  receipt,
  docFetch,
}: {
  turnId: string;
  plan: SavePlan;
  receipt: SavePlanReceipt;
  docFetch: DocFetch;
}) {
  const byId = new Map(receipt.lines.map((line) => [line.line_id, line]));
  const rows = plan.lines.map((proposed) => {
    const line = byId.get(proposed.line_id);
    return {
      proposed,
      line,
      identity: line?.status === "applied" ? savedPlanIdentity(proposed, line.result, plan, receipt) : "",
    };
  });
  return (
    <div className="doc-chat__proposal">
      <ol className="doc-chat__plan-lines" aria-label="Save results">
        {rows.map((row, index) => {
          const { proposed, line, identity } = row;
          if (!line) return null;
          const repeated = rows.some(
            (other) => other !== row && other.line?.status === "applied" && other.identity === identity,
          );
          return (
            <li key={line.line_id}>
              {line.status === "applied" ? (
                <AppliedPlanLine
                  turnId={turnId}
                  line={line}
                  docFetch={docFetch}
                  identity={repeated ? `${identity} (change ${index + 1})` : identity}
                />
              ) : (
                <p>
                  {proposed.kind === "critical_date"
                    ? planDateKinds[proposed.fields.kind]
                    : planLineLabels[proposed.kind]}
                  {" · "}
                  {line.status === "failed"
                    ? planFailure(line.error)
                    : line.status === "blocked"
                      ? "Didn’t run"
                      : "Skipped"}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function planEmailLine(result: Confirmation | null | undefined) {
  if (result?.kind !== "save_plan") return;
  const line = result.lines.find((line) => line.status === "applied" && line.result.kind === "requirement_email");
  return line?.status === "applied" ? line : undefined;
}
