import { type KeyboardEvent, type SyntheticEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import type {
  DocLaunchHandoff,
  DocLaunchRecord,
  DocTemplateReview,
  DocWorkflow,
  DocWorkflowList,
} from "../../../shared/doc.ts";

z.config({ jitless: true });

type WorkflowLaunch = DocWorkflow["launches"][number];
type QuickAction = { key: string; title: string; label: string; launch: WorkflowLaunch };
type Guidance = { key: string; label: string; review: DocWorkflow; handoffs: DocLaunchHandoff[] };
export type QuickChoice = QuickAction | Guidance;

const workflowLaunch = z.union([
  z.object({ kind: z.literal("deal"), workflow: z.literal("deal_follow_up") }),
  z.object({ kind: z.literal("email"), workflow: z.literal("email_reply") }),
  z.object({
    kind: z.literal("deal"),
    skill: z.enum(["catch_me_up", "client_website", "compare_lois", "requirement_email"]),
  }),
  z.object({ kind: z.literal("lead"), skill: z.literal("lead_outreach") }),
  z.object({ kind: z.literal("vendor"), skill: z.literal("vendor_outreach") }),
]);

export const launchRecord = z.object({
  kind: z.enum(["deal", "lead", "vendor", "email"]),
  id: z.guid(),
}) satisfies z.ZodType<DocLaunchRecord>;

export const docWorkflowList = z.object({
  workflows: z.array(
    z.object({
      item_id: z.guid(),
      version: z.int().positive(),
      kind: z.enum(["workflow", "playbook"]),
      title: z.string(),
      summary: z.string().nullable(),
      topics: z.array(z.string()),
      deal_kind: z.string().nullable(),
      selector: z.enum(["standard", "renewal", "fallback"]).nullable(),
      private: z.boolean(),
      launches: z.array(workflowLaunch),
      handoffs: z.array(
        z.object({ launch: workflowLaunch, reason: z.string(), href: z.string().regex(/^\/(?![/\\])/) }),
      ),
    }),
  ),
}) satisfies z.ZodType<DocWorkflowList>;

type Trigger = { start: number; end: number; query: string };
const listId = "docQuickActions";
const optionId = (index: number) => `${listId}-${index}`;
const launchName = (launch: WorkflowLaunch) => ("skill" in launch ? launch.skill : launch.workflow);

function slashTrigger(box: HTMLTextAreaElement): Trigger | undefined {
  const { selectionStart, selectionEnd, value } = box;
  if (selectionStart === 0 || selectionStart !== selectionEnd) return;
  const start = value.lastIndexOf("/", selectionStart - 1);
  if (start < 0 || (start > 0 && !/\s/.test(value.charAt(start - 1)))) return;
  const query = value.slice(start + 1, selectionStart);
  if (/^[\p{L}\p{N}_ \t-]*$/u.test(query)) return { start, end: selectionStart, query };
}

function options(workflows: DocWorkflow[], query: string) {
  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/[-_\s]+/g, " ")
      .trim();
  const term = normalize(query);
  const actions: QuickAction[] = [];
  const guidance: Guidance[] = [];
  for (const review of workflows) {
    const { item_id, title, summary, topics, launches } = review;
    const matches = normalize([title, summary, ...topics].join(" ")).includes(term);
    const named = (launch: WorkflowLaunch) => matches || normalize(launchName(launch)).includes(term);
    for (const launch of launches.filter(named)) {
      const name = launchName(launch);
      const label = launches.length === 1 ? title : `${title} · ${name.replaceAll("_", " ")}`;
      actions.push({ key: `${item_id}:${name}`, title, label, launch });
    }
    const handoffs = review.handoffs.filter(({ launch }) => named(launch));
    if (handoffs.length || (matches && !launches.length && !review.handoffs.length)) {
      guidance.push({ key: item_id, label: `Review ${title}`, review, handoffs });
    }
  }
  return [...actions, ...guidance];
}

export function GuidanceReview({ choice, onClose }: { choice: Guidance; onClose(): void }) {
  const { review, handoffs } = choice;
  return (
    <aside className="doc-chat__guidance" aria-label="Approved guidance">
      <strong>{review.title}</strong> · {review.private ? "Private" : "Shared"} · Revision {review.version}
      {review.summary && <div>{review.summary}</div>}
      {!handoffs.length && <div>This guidance has no quick action.</div>}
      {handoffs.map(({ launch, reason, href }) => (
        <div key={launchName(launch)}>
          <a href={href} target="_blank" rel="noopener noreferrer">
            {reason}
          </a>
        </div>
      ))}
      <a href={`/knowledge?item=${review.item_id}&version=${review.version}`} target="_blank" rel="noopener noreferrer">
        Open in Knowledge
      </a>{" "}
      <button type="button" className="doc-chat__record-chip" onClick={onClose}>
        Close guidance
      </button>
    </aside>
  );
}

export const templateReview = z.object({
  deal_id: z.guid(),
  required: z.array(
    z.object({ kind: z.enum(["email", "document"]), key: z.string(), name: z.string(), concept: z.string() }),
  ),
  email: z
    .object({
      key: z.string(),
      name: z.string(),
      event: z.string().nullable(),
      recipients: z.array(z.string()),
      copies: z.array(z.string()),
      variant: z.array(z.string()),
    })
    .nullable(),
  questions: z.array(z.string()),
}) satisfies z.ZodType<DocTemplateReview>;

export function templateDeal(launch: WorkflowLaunch | undefined, id: string | undefined) {
  if (launch?.kind !== "deal") return;
  if ("workflow" in launch || launch.skill === "requirement_email") return id;
}

const words = (text: string) => text.replaceAll("_", " ");

export function TemplatePrerequisites({
  dealId,
  load,
}: {
  dealId: string;
  load(id: string, signal: AbortSignal): Promise<DocTemplateReview | null>;
}) {
  const [review, setReview] = useState<DocTemplateReview | null>();
  useEffect(() => {
    const controller = new AbortController();
    void load(dealId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setReview(result?.deal_id === dealId ? result : null);
    });
    return () => controller.abort();
  }, [dealId, load]);
  const email = review?.email;
  if (review && !email && !review.questions.length && !review.required.length) return null;
  return (
    <aside className="doc-chat__guidance" aria-label="Template prerequisites">
      {review === undefined && "Checking template requirements… "}
      {review === null && "Template requirements unavailable. "}
      {review?.required.map(({ kind, key, name, concept }) => (
        <div key={`${kind}:${key}:${concept}`}>
          Required {kind} for {concept} · {name}
        </div>
      ))}
      {email && (
        <>
          <strong>{email.name}</strong> {email.variant.join(", ")}
          {email.event && <div>Confirm the event first · {words(email.event)}</div>}
          <div>
            Recipient roles · {email.recipients.map(words).join(", ")}
            {email.copies.length > 0 && ` · Copy ${email.copies.map(words).join(", ")}`}
          </div>
        </>
      )}
      {review?.questions.map((question) => (
        <div key={question}>{question}</div>
      ))}
      <a href={`/deals?deal=${dealId}`} target="_blank" rel="noopener noreferrer">
        Review deal
      </a>{" "}
      · No draft created.
    </aside>
  );
}

function workflowsPath(record: DocLaunchRecord | undefined, skill: string | undefined) {
  if (!record) return "/workflows";
  const query = new URLSearchParams({ record_kind: record.kind, record_id: record.id });
  if (skill) query.set("skill", skill);
  return `/workflows?${query}`;
}

// Guidance carries links for the record it was opened on. An action stays only while the Engine still offers it.
function stillOffered(
  selected: QuickChoice | undefined,
  workflows: DocWorkflow[] | null | undefined,
  recordChanged: boolean,
) {
  if (!selected) return undefined;
  if (!("launch" in selected)) return !recordChanged;
  if (workflows === undefined) return undefined;
  return !!workflows && options(workflows, "").some(({ key }) => key === selected.key);
}

export function useDocQuickActions({
  enabled,
  record,
  skill,
  selected,
  load,
  onPick,
  onStale,
}: {
  enabled: boolean;
  record: DocLaunchRecord | undefined;
  skill: string | undefined;
  selected: QuickChoice | undefined;
  load(path: string, signal: AbortSignal): Promise<DocWorkflowList>;
  onPick(action: QuickChoice, trigger: Trigger): void;
  onStale(): void;
}) {
  const [trigger, setTrigger] = useState<Trigger>();
  const [active, setActive] = useState(0);
  const path = workflowsPath(record, skill);
  const [loaded, setLoaded] = useState<{ path: string; workflows: DocWorkflow[] | null }>();
  const workflows = loaded?.path === path ? loaded.workflows : undefined;
  const dismissedAt = useRef<number>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const lifetime = useRef<{ path: string; controller: AbortController }>(null);
  const open = enabled && !!trigger;
  const choices = open ? options(workflows ?? [], trigger.query) : [];
  const selectedAction = selected && "launch" in selected ? selected.key : undefined;
  const [guidancePath, setGuidancePath] = useState<string>();
  const offered = stillOffered(selected, workflows, guidancePath !== path);
  const index = Math.min(active, choices.length - 1);
  const close = () => setTrigger(undefined);

  const activeId = index >= 0 ? optionId(index) : undefined;
  useLayoutEffect(() => {
    if (activeId) list.current?.querySelector(`#${activeId}`)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  useEffect(() => () => lifetime.current?.controller.abort(), []);
  useEffect(() => {
    if (enabled) return;
    setTrigger(undefined);
  }, [enabled]);
  useEffect(() => {
    if (selectedAction) request();
    if (offered === false) onStale();
  });

  function update(box: HTMLTextAreaElement) {
    if (!enabled) return;
    const next = slashTrigger(box);
    if (next && next.start === dismissedAt.current) return;
    dismissedAt.current = undefined;
    setTrigger(next);
    setActive(0);
    if (next) request();
  }

  function request() {
    if (lifetime.current?.path === path) return;
    lifetime.current?.controller.abort();
    const controller = new AbortController();
    lifetime.current = { path, controller };
    void load(path, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setLoaded({ path, workflows: result.workflows });
      },
      () => {
        if (!controller.signal.aborted) setLoaded({ path, workflows: null });
      },
    );
  }

  function select(choice: QuickChoice) {
    if (!trigger) return;
    close();
    setGuidancePath(path);
    onPick(choice, trigger);
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      dismissedAt.current = trigger.start;
      close();
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      const choice = choices[index];
      if (!choice && event.key === "Tab") return false;
      event.preventDefault();
      if (choice && !event.repeat) select(choice);
      return true;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
    event.preventDefault();
    if (choices.length) setActive((index + (event.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length);
    return true;
  }

  return {
    input: {
      "aria-controls": open ? listId : undefined,
      "aria-activedescendant": activeId,
      onBlur: close,
      onSelect(event: SyntheticEvent<HTMLTextAreaElement>) {
        const { selectionStart, selectionEnd } = event.currentTarget;
        if (trigger && (selectionStart !== selectionEnd || selectionEnd !== trigger.end)) close();
      },
    },
    update,
    keyDown,
    selectionOffered: !selected || offered === true,
    menu: open && (
      <div className="doc-chat__quick-actions">
        <div ref={list} id={listId} role="listbox" aria-label="Quick actions">
          {choices.map((action, position) => (
            <button
              key={action.key}
              id={optionId(position)}
              role="option"
              aria-selected={position === index}
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => select(action)}
            >
              {action.label}
            </button>
          ))}
        </div>
        {index < 0 && (
          <p role="status">
            {workflows === undefined
              ? "Loading quick actions…"
              : workflows === null
                ? "Quick actions couldn’t be loaded."
                : "No matching quick actions."}
          </p>
        )}
      </div>
    ),
  };
}
