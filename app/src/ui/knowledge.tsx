import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import { playbookPhases } from "../../../shared/deal-playbook.ts";
import type {
  KnowledgeRevisionDetail,
  KnowledgeList as List,
  KnowledgeRevisionKey as RevisionKey,
} from "../../../shared/knowledge.ts";
import { openDoc, setDocFocus } from "./doc-companion.ts";
import { DocMarkdown } from "./doc-markdown.tsx";
import { createBoundedRoot } from "./error-boundary.tsx";
import { TOUCH_LAYOUT } from "./js/touch-layout.ts";
import { Coverage } from "./knowledge-coverage.tsx";
import { PracticeDiagnostics } from "./knowledge-diagnostics.tsx";
import { SourceChanges } from "./knowledge-manifest.tsx";
import { KnowledgeSources, knowledgeDate, knowledgeSaveError, shownValue, words } from "./knowledge-values.tsx";
import { PlaybookResourceItem } from "./playbook-resource.tsx";
import { type IconName, icon } from "./primitives/icons.ts";

const filterFields = {
  topic: "Topic",
  kind: "Kind",
  status: "Status",
  workflow_id: "Workflow",
  deal_kind: "Deal kind",
  practice_type: "Practice type",
  practice_stage: "Practice stage",
};
const revisionFields = [
  ["title", "Title"],
  ["notes", "Notes"],
  ["measure", "Measure"],
  ["unit", "Unit"],
  ["amount", "Amount"],
  ["upper_amount", "Upper amount"],
  ["denominator", "Denominator"],
  ["denominator_unit", "Denominator unit"],
  ["age_band", "Age band"],
  ["vendor_party_id", "Vendor"],
  ["loan_program", "Loan program"],
  ["expires_on", "Expires on"],
] as const;
const numericFields = new Set<string>(["amount", "upper_amount", "denominator"]);
const sourceFields = {
  locator: "Source name or link",
  observed_on: "Observed on",
  document_id: "Document",
  activity_id: "Activity",
  deal_id: "Source deal",
};
const scopeFields = {
  deal_kind: "Deal kind",
  practice_type: "Practice type",
  practice_stage: "Practice stage",
  market_id: "Market",
  market_city: "Town",
  client_party_id: "Client",
  deal_id: "Deal",
  workflow_id: "Workflow",
  todo_key: "To-do",
};
function workflowChoices(revisions: Revision[]) {
  return new Map(
    revisions
      .filter((revision) => revision.kind === "workflow")
      .map((revision) => [revision.item_id, revision.title] as const),
  );
}

const dated = new Set<string>(["approve", "retire"]);
const staleLabels: Record<string, string> = {
  check_due: "Review due",
  expired: "Expired",
  town_retired: "Town retired",
  deal_scope_changed: "Deal changes affected where this applies",
  geography_changed: "Geography changed",
};

type Revision = List["revisions"][number];
type Town = NonNullable<List["town_confirmations"]>[number];

const nullableText = z.string().nullable();
const optionalText = nullableText.optional();
const optionalAmount = z.union([z.string(), z.number(), z.null()]).optional();
const sourceSchema = z.object({
  id: z.string(),
  locator: nullableText.default(null),
  observed_on: nullableText.default(null),
  document_id: nullableText.default(null),
  activity_id: nullableText.default(null),
  deal_id: nullableText.default(null),
});
const playbookProofSchema = z.object({ label: z.string(), todo_keys: z.array(z.string()) });
const workflowStepSchema = z.object({
  todo_key: z.string(),
  phase: z.string(),
  position: z.int(),
  label: z.string(),
  common: z.boolean(),
  notes: optionalText,
});
const revisionSchema = z.object({
  item_id: z.string(),
  version: z.int(),
  title: z.string(),
  kind: z.string(),
  status: z.string(),
  current: z.boolean(),
  private: z.boolean(),
  notes: optionalText,
  measure: optionalText,
  age_band: optionalText,
  vendor_party_id: optionalText,
  loan_program: optionalText,
  unit: optionalText,
  amount: optionalAmount,
  upper_amount: optionalAmount,
  denominator: optionalAmount,
  denominator_unit: optionalText,
  ratio: optionalText,
  effective_on: optionalText,
  last_checked_on: optionalText,
  expires_on: optionalText,
  due_on: nullableText.default(null),
  changed_by: nullableText.default(null),
  approved_by: nullableText.default(null),
  changed_by_job: nullableText.default(null),
  changed_at: z.string().default(""),
  approved_at: nullableText.default(null),
  stale_reasons: z.array(z.string()).default([]),
  topics: z.array(z.object({ topic: z.string() })),
  sources: z.array(sourceSchema),
  scopes: z.array(z.object({ id: z.string() }).catchall(nullableText)),
  playbook_gates: z
    .array(
      z.object({
        key: z.string(),
        target_phase: z.enum(playbookPhases.map(({ id }) => id)),
        label: z.string(),
        all_of: z.array(playbookProofSchema),
        any_of: z.array(playbookProofSchema),
      }),
    )
    .optional(),
  category_group: optionalText,
  subcategory: optionalText,
  steps: z
    .array(
      workflowStepSchema.extend({
        owner_role: z.enum(["partner", "client", "counsel", "vendor", "lender", "accounting"]).optional(),
        track: z.enum(["main", "alongside", "after_close", "conditional"]).optional(),
        subtasks: z.array(z.string()).optional(),
        coaching: z.array(z.string()).optional(),
        resources: z
          .array(
            z.object({
              title: z.string(),
              guidance: z.string().optional(),
              href: z.string().optional(),
              template_key: z.string().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
}) satisfies z.ZodType<Revision>;
const revisionDetailSchema = z.object({
  revision: revisionSchema.extend({ latest_version: z.int().default(0) }),
}) satisfies z.ZodType<KnowledgeRevisionDetail>;
const knowledgeListSchema = z.object({
  revisions: z.array(revisionSchema),
  town_confirmations: z
    .array(
      z.object({
        property_id: z.string(),
        market_id: z.string(),
        city: z.string(),
        source_locator: z.string(),
        due_on: z.string(),
        stale_reasons: z.array(z.string()),
      }),
    )
    .optional(),
}) satisfies z.ZodType<List>;
type Listed = z.infer<typeof knowledgeListSchema>;
type ListedRevision = Listed["revisions"][number];
type ExactRevision = KnowledgeRevisionDetail["revision"];
type TownReviewCard = {
  item_id: string;
  title: string;
  why: string;
  knowledge_review: Town & { kind: "town_confirmation" };
};
type Client = {
  listKnowledge: (filters: Record<string, string>) => Promise<unknown>;
  getKnowledge: (itemId: string, version: number) => Promise<unknown>;
  getKnowledgeCoverage: () => Promise<unknown>;
  getPracticeDiagnostics?: (signal: AbortSignal) => Promise<unknown>;
  getStaleKnowledge: () => Promise<unknown>;
  rehearseKnowledgeManifest?: (manifest: unknown) => Promise<unknown>;
  importKnowledgeManifest?: (manifest: unknown) => Promise<unknown>;
  getTownConfirmation: (id: string) => Promise<TownReviewCard>;
  decideKnowledge: (itemId: string, version: number, args: object) => Promise<unknown>;
  saveKnowledgeDraft: (itemId: string, args: object) => Promise<RevisionKey>;
};
const partnerName = (slug: string) => (slug === "joe" ? "Joe" : "Dell");
type Read<T> = { state: "loading" | "failed" } | { state: "ready"; data: T };
async function readRevision(client: Client, { item_id, version }: RevisionKey) {
  const result = revisionDetailSchema.safeParse(await client.getKnowledge(item_id, version), { jitless: true });
  if (!result.success || result.data.revision.item_id !== item_id || result.data.revision.version !== version)
    throw new Error("Revision unavailable");
  return result.data.revision;
}

function editAction(revision: Revision) {
  if (revision.status === "draft") return "Edit draft";
  if (revision.status === "approved" && !revision.private && revision.kind === "market_observation")
    return "Start revision";
  if (revision.current && revision.kind === "lender_term") return "Propose term edit";
}

type Decision = "submit" | "reference" | "approve" | "decline" | "retire";
const statusOf = (revision: Revision) => (revision.current ? "Current" : words(revision.status));
const revisionLabel = (revision: Revision) => `Version ${revision.version} · ${statusOf(revision)}`;
function actions(status: string, kind: string): Decision[] {
  if (status === "draft") return kind === "lesson" ? ["reference"] : ["submit"];
  if (status === "proposed") return kind === "workflow" ? ["approve", "decline"] : ["approve", "decline", "retire"];
  return [];
}
const decisionLabels = {
  approve: "Publish",
  decline: "Decline",
  retire: "Retire",
  submit: "Submit for approval",
  reference: "Keep as reference",
};
const savedLabels = {
  approve: "Published.",
  decline: "Declined.",
  retire: "Retired.",
  submit: "Submitted for approval.",
  reference: "Kept as reference.",
};

const formStrings = (data: FormData, fields: string[], prefix = "") =>
  Object.fromEntries(
    fields.flatMap((key) => {
      const value = String(data.get(prefix + key) ?? "").trim();
      return value ? [[key, value]] : [];
    }),
  );

function EditRows({
  label,
  fields,
  rows,
  name,
}: {
  label: string;
  fields: Record<string, string>;
  rows: Record<string, string | null | undefined>[];
  name: string;
}) {
  const [keys, setKeys] = useState(() => rows.map((_, i) => i));
  const next = useRef(rows.length);
  return (
    <details>
      <summary>{label}</summary>
      {keys.map((key) => (
        <fieldset className="knowledge-form" key={key}>
          <legend>
            {label} {keys.indexOf(key) + 1}
          </legend>
          <input type="hidden" name={name} value={key} />
          {Object.entries(fields).map(([field, label]) => (
            <label key={field}>
              {label}
              <input
                name={`${name}:${key}:${field}`}
                type={field === "observed_on" ? "date" : "text"}
                defaultValue={rows[key]?.[field] ?? ""}
              />
            </label>
          ))}
          <button
            className="v2-btn v2-btn--quiet"
            type="button"
            onClick={() => setKeys(keys.filter((row) => row !== key))}
          >
            Remove
          </button>
        </fieldset>
      ))}
      <button
        className="v2-btn v2-btn--secondary"
        type="button"
        onClick={() => {
          const index = next.current++;
          setKeys([...keys, index]);
        }}
      >
        Add {name}
      </button>
    </details>
  );
}

function DraftEditor({
  revision,
  save,
  cancel,
  busy,
}: {
  revision: Revision;
  save: (args: object) => void;
  cancel: () => void;
  busy: boolean;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const values = Object.entries(
          formStrings(
            data,
            revisionFields.map(([key]) => key),
          ),
        ).map(([key, value]) => [key, numericFields.has(key) ? Number(value) : value]);
        const rowsFor = (name: string, fields: object) =>
          data.getAll(name).map((id) => formStrings(data, Object.keys(fields), `${name}:${id}:`));
        save({
          version: revision.version,
          revision: Object.fromEntries(values),
          sources: rowsFor("source", sourceFields),
          scopes: rowsFor("scope", scopeFields),
          topics: String(data.get("topics") ?? "")
            .split(",")
            .map((topic) => topic.trim())
            .filter(Boolean),
          ...(revision.kind === "workflow" && {
            steps: revision.steps?.map((step) => workflowStepSchema.parse(step)) ?? [],
          }),
        });
      }}
    >
      <fieldset disabled={busy}>
        <legend>Edit draft</legend>
        <div className="knowledge-form">
          {revisionFields
            .filter(([key]) => !["vendor_party_id", "loan_program"].includes(key) || revision.kind === "lender_term")
            .map(([key, label]) => {
              const value = revision[key] ?? "";
              return (
                <label key={key} htmlFor={`edit-${key}`} className={key === "notes" ? "wide" : undefined}>
                  {label}
                  {key === "notes" ? (
                    <textarea id={`edit-${key}`} name={key} defaultValue={value} />
                  ) : (
                    <input
                      id={`edit-${key}`}
                      name={key}
                      defaultValue={value}
                      required={key === "title"}
                      type={key === "expires_on" ? "date" : numericFields.has(key) ? "number" : "text"}
                      step={numericFields.has(key) ? "any" : undefined}
                    />
                  )}
                </label>
              );
            })}
          <label className="wide">
            Topics (separated by commas)
            <input name="topics" defaultValue={revision.topics.map(({ topic }) => topic).join(", ")} />
          </label>
        </div>
        <EditRows label="Sources" fields={sourceFields} rows={revision.sources} name="source" />
        <EditRows label="Where it applies" fields={scopeFields} rows={revision.scopes} name="scope" />
        <div className="knowledge-actions">
          <button className="v2-btn v2-btn--primary" type="submit">
            Save draft
          </button>
          <button className="v2-btn v2-btn--quiet" type="button" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function webSource(locator: string | null) {
  return locator && /^https?:\/\//i.test(locator) && URL.canParse(locator) ? locator : null;
}

function RevisionView({ revision }: { revision: Revision }) {
  const facts: [string, string, string][] = [];
  const dates: [string, string, string | null | undefined][] = [
    ["effective", "Effective", revision.effective_on],
    ["checked", "Last checked", revision.last_checked_on],
    ["expires", "Expires", revision.expires_on],
    ["due", "Review due", revision.due_on],
  ];
  for (const [key, label, date] of dates) {
    if (date) facts.push([key, label, knowledgeDate(date)]);
  }
  if (revision.changed_by) {
    facts.push([
      "changed-by",
      "Changed by",
      `${partnerName(revision.changed_by)} · ${knowledgeDate(revision.changed_at)}`,
    ]);
  }
  if (revision.changed_by_job) {
    facts.push([
      "changed-by-job",
      "Changed by",
      `${words(revision.changed_by_job)} · ${knowledgeDate(revision.changed_at)}`,
    ]);
  }
  if (revision.approved_by) {
    facts.push([
      "approved-by",
      "Approved by",
      `${partnerName(revision.approved_by)} · ${knowledgeDate(revision.approved_at)}`,
    ]);
  }
  if (revision.topics.length > 0) {
    facts.push(["topics", "Topics", revision.topics.map(({ topic }) => words(topic)).join(", ")]);
  }
  const amount = shownValue(revision);
  return (
    <>
      {revision.notes && (
        <div className="knowledge-notes">
          <DocMarkdown text={revision.notes} baseHeadingLevel={3} />
        </div>
      )}
      {(revision.measure || amount) && <p>{[words(revision.measure), amount].filter(Boolean).join(" · ")}</p>}
      {facts.length > 0 && (
        <dl className="v2-pane-facts">
          {facts.map(([key, label, value]) => (
            <div className="knowledge-fact" key={key}>
              <dt>{label}</dt> <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <KnowledgeSources
        sources={revision.sources
          .map((source) => ({ ...source, locator: webSource(source.locator) }))
          .filter(({ locator, deal_id, document_id }) => locator || deal_id || document_id)}
      />
      <WorkflowReview revision={revision} />
      {revision.scopes.length > 0 && (
        <section aria-label="Where it applies">
          <h3>Where it applies</h3>
          <ul>
            {revision.scopes.map((scope) => (
              <li key={scope.id}>
                {Object.entries(scopeFields)
                  .flatMap(([key, label]) => {
                    const value = scope[key];
                    return value ? [`${label} · ${words(value)}`] : [];
                  })
                  .join(", ")}
              </li>
            ))}
          </ul>
        </section>
      )}
      {revision.loan_program && revision.vendor_party_id && (
        <p>
          {revision.loan_program} ·{" "}
          <a href={`/vendors?all=true&record=${encodeURIComponent(revision.vendor_party_id)}`}>Open vendor</a>
        </p>
      )}
    </>
  );
}

function WorkflowReview({ revision }: { revision: Revision }) {
  const labels = new Map(revision.steps?.map((step) => [step.todo_key, step.label]));
  return (
    <>
      {Boolean(revision.steps?.length) && (
        <section aria-label="Workflow to-dos">
          <h3>Workflow to-dos</h3>
          <ol>
            {revision.steps?.map((step) => (
              <li key={step.todo_key}>
                <strong>{step.label}</strong> · {words(step.phase)} · {step.common ? "Common" : "When it applies"}
                {step.owner_role && ` · ${words(step.owner_role)}`}
                {step.track && ` · ${words(step.track)}`}
                {step.notes && (
                  <div className="knowledge-notes">
                    <DocMarkdown text={step.notes} baseHeadingLevel={4} />
                  </div>
                )}
                <WorkflowReviewList title="Subtasks" entries={step.subtasks} />
                <WorkflowReviewList title="Coaching notes" entries={step.coaching} />
                {Boolean(step.resources?.length) && (
                  <>
                    <h4>Linked resources</h4>
                    <ul>
                      {step.resources?.map((resource) => (
                        <PlaybookResourceItem key={JSON.stringify(resource)} resource={resource} />
                      ))}
                    </ul>
                  </>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {Boolean(revision.playbook_gates?.length) && (
        <section aria-label="Workflow advisories">
          <h3>Workflow advisories</h3>
          <ul>
            {revision.playbook_gates?.map((gate) => (
              <li key={gate.key}>
                <strong>{gate.label}</strong> · Before{" "}
                {playbookPhases.find(({ id }) => id === gate.target_phase)?.label}
                {(
                  [
                    ["Expected evidence", gate.all_of],
                    ["At least one of these", gate.any_of],
                  ] as const
                ).map(([title, proofs]) => (
                  <WorkflowReviewList
                    key={title}
                    title={title}
                    entries={proofs.map(({ label, todo_keys }) =>
                      todo_keys.length
                        ? `${label} · ${todo_keys.map((key) => labels.get(key) ?? words(key)).join(" or ")}`
                        : label,
                    )}
                  />
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function WorkflowReviewList({ title, entries }: { title: string; entries?: string[] | undefined }) {
  return entries?.length ? (
    <>
      <h4>{title}</h4>
      <ul>
        {[...new Set(entries)].map((entry) => (
          <li key={entry}>{entry}</li>
        ))}
      </ul>
    </>
  ) : null;
}

function DateFact({ label, date }: { label: string | null | undefined; date: string | null | undefined }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{knowledgeDate(date)}</dd>
    </>
  );
}

function Glyph({ name }: { name: IconName }) {
  return <span className="knowledge-icon" ref={(node) => node?.replaceChildren(icon(name))} />;
}

// A computer docks the revision beside the list; a phone opens the same pane as a bottom sheet.
function ReadingPane({
  phone,
  label,
  subject,
  closeDisabled,
  close,
  body,
  actions,
}: {
  phone: boolean;
  label: string;
  subject: string | null;
  closeDisabled?: boolean;
  close: () => void;
  body: ReactNode;
  actions?: ReactNode;
}) {
  const sheet = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = sheet.current;
    if (phone && node && !node.open) node.showModal();
  }, [phone]);
  const parts = (
    <>
      <header className="v2-pane-band">
        <span className="knowledge-band-label">{label}</span>
        <button className="v2-btn v2-btn--quiet knowledge-close" type="button" disabled={closeDisabled} onClick={close}>
          Close
        </button>
      </header>
      <div className="v2-pane-body knowledge-detail-body">
        {body}
        {phone && <AskDoc key={subject} subject={subject} />}
      </div>
      {!phone && <AskDoc key={subject} subject={subject} />}
      {actions && <footer className="v2-pane-actions knowledge-decide">{actions}</footer>}
    </>
  );
  return phone ? (
    <dialog
      ref={sheet}
      className="v2-sheet knowledge-detail"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        if (!closeDisabled) close();
      }}
    >
      {parts}
    </dialog>
  ) : (
    <aside className="v2-pane knowledge-detail" aria-label={label}>
      {parts}
    </aside>
  );
}

// Ask Doc opens with the question typed under the revision's name, for the partner to send.
function AskDoc({ subject }: { subject: string | null }) {
  const field = useId();
  return (
    <form
      className="knowledge-ask"
      aria-label="Ask Doc"
      onSubmit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem("question");
        const question = input instanceof HTMLInputElement ? input.value.trim() : "";
        if (!question) {
          if (input instanceof HTMLInputElement) input.focus();
          return;
        }
        const typed = subject ? `About "${subject}": ${question}` : question;
        openDoc(`/doc-chats#${new URLSearchParams({ question: typed })}`, { label: subject ?? "Knowledge" });
      }}
    >
      <label className="knowledge-ask-label" htmlFor={field}>
        <Glyph name="spark" />
        Ask Doc
      </label>
      <span className="knowledge-ask-row">
        <input
          id={field}
          className="v2-field"
          name="question"
          autoComplete="off"
          maxLength={2000}
          placeholder={subject ? "Ask about this revision" : "Ask Doc a question"}
        />
        <button className="v2-btn v2-btn--secondary" type="submit">
          Ask
        </button>
      </span>
    </form>
  );
}

function townSource(locator: string) {
  const url = webSource(locator);
  return url ? <a href={url}>{locator}</a> : null;
}

function TownReview({ id, client, close, phone }: { id: string; client: Client; close: () => void; phone: boolean }) {
  const [review, setReview] = useState<Read<TownReviewCard>>({ state: "loading" });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
      setReview({ state: "failed" });
      return;
    }
    void client.getTownConfirmation(id).then(
      (card) => {
        if (!active) return;
        setReview(
          card?.item_id === `town_confirmation:${id}` &&
            card.knowledge_review?.kind === "town_confirmation" &&
            typeof card.title === "string" &&
            typeof card.why === "string" &&
            typeof card.knowledge_review.city === "string" &&
            typeof card.knowledge_review.source_locator === "string" &&
            typeof card.knowledge_review.due_on === "string"
            ? { state: "ready", data: card }
            : { state: "failed" },
        );
      },
      () => {
        if (active) setReview({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, id]);
  useEffect(() => {
    if (review.state === "ready") heading.current?.focus({ preventScroll: true });
  }, [review.state]);
  const source = review.state === "ready" && townSource(review.data.knowledge_review.source_locator);
  return (
    <ReadingPane
      phone={phone}
      label="Town confirmation"
      subject={review.state === "ready" ? review.data.title : null}
      close={close}
      body={
        <>
          {review.state === "loading" && <p role="status">Opening town confirmation…</p>}
          {review.state === "failed" && <p role="status">This town confirmation is unavailable.</p>}
          {review.state === "ready" && (
            <>
              <h2 className="v2-pane-title" ref={heading} tabIndex={-1}>
                {review.data.title}
              </h2>
              <p>{review.data.why}</p>
              <dl className="v2-pane-facts">
                <dt>Town</dt>
                <dd>{review.data.knowledge_review.city}</dd>
                {source && (
                  <>
                    <dt>Source</dt>
                    <dd>{source}</dd>
                  </>
                )}
                <DateFact label="Due" date={review.data.knowledge_review.due_on} />
              </dl>
            </>
          )}
        </>
      }
    />
  );
}

const reviewDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const reviewDate = (date: string | null, today: string) =>
  knowledgeDate(date, date?.slice(0, 4) === today.slice(0, 4) ? reviewDay : undefined);
// A revision drops the year from both of its dates only when both fall this year, so the row and pane read alike.
const revisionDay = (revision: Pick<Revision, "due_on" | "last_checked_on">, today: string) => {
  const short = [revision.due_on, revision.last_checked_on].every(
    (date) => !date || date.slice(0, 4) === today.slice(0, 4),
  );
  return (date: string | null) => knowledgeDate(date, short ? reviewDay : undefined);
};
const staleText = (reasons: string[]) => reasons.map((reason) => staleLabels[reason] ?? words(reason)).join(" · ");
const overdue = (due: string | null, today: string) => Boolean(due && due.slice(0, 10) < today);
const oldestOverdueFirst = (today: string) => (a: { due_on: string | null }, b: { due_on: string | null }) =>
  (a.due_on && overdue(a.due_on, today) ? a.due_on : today).localeCompare(
    b.due_on && overdue(b.due_on, today) ? b.due_on : today,
  );
const revisionId = ({ item_id, version }: RevisionKey) => `${item_id}:${version}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// Rows are grouped by kind, in the order the read returned them.
function groupByKind(revisions: ListedRevision[]) {
  const groups = new Map<string, ListedRevision[]>();
  for (const revision of revisions) groups.set(revision.kind, [...(groups.get(revision.kind) ?? []), revision]);
  return [...groups];
}

// The library opens on shelves. A revision sits on the shelf the server names, else the one its kind belongs to.
const kindShelves: Record<string, string> = {
  lender_term: "Vendors",
  market_observation: "Deal analysis",
  rule_of_thumb: "Deal analysis",
  rubric: "Deal analysis",
  workflow: "Workflows",
  playbook: "Workflows",
  procedure: "Workflows",
  company_rule: "Rules and lessons",
  doctrine: "Rules and lessons",
  lesson: "Rules and lessons",
};
const everything = "All";
const townShelf = "Town confirmations";
const shelfOf = (revision: ListedRevision) =>
  revision.category_group?.trim() || kindShelves[revision.kind] || words(revision.kind);
const sectionOf = (revision: ListedRevision) => revision.subcategory?.trim() || words(revision.kind);
type Tile = { name: string; count: number; due: number; overdue: number; parts: string[] };

function tiles(
  revisions: ListedRevision[],
  placeOf: (revision: ListedRevision) => string,
  today: string,
  partOf = sectionOf,
) {
  const shelves = new Map<string, ListedRevision[]>();
  for (const revision of revisions) {
    const name = placeOf(revision);
    shelves.set(name, [...(shelves.get(name) ?? []), revision]);
  }
  return [...shelves].map(
    ([name, rows]): Tile => ({
      name,
      count: rows.length,
      due: rows.filter((row) => row.stale_reasons.length > 0).length,
      overdue: rows.filter((row) => overdue(row.due_on, today)).length,
      parts: [...new Set(rows.map(partOf))].filter(Boolean),
    }),
  );
}

function ReviewBadge({ status, children }: { status: "danger" | "warn"; children: ReactNode }) {
  return (
    <span className="v2-tag knowledge-due" data-status={status}>
      <span className="v2-status-glyph" aria-hidden="true" />
      {children}
    </span>
  );
}

function ReviewContext({
  review,
  today,
  day,
  shelf,
  pane = false,
}: {
  review: Pick<Revision, "due_on" | "stale_reasons">;
  today: string;
  day: (date: string | null) => string;
  shelf?: string;
  pane?: boolean;
}) {
  const { due_on, stale_reasons } = review;
  const late = overdue(due_on, today);
  const dueToday = due_on?.slice(0, 10) === today;
  const reasons =
    late || dueToday
      ? stale_reasons.filter((reason) => reason !== "check_due" && reason !== "review_due")
      : stale_reasons;
  const deadline = late ? `Overdue · ${day(due_on)}` : dueToday ? "Due today" : reasons.length ? day(due_on) : "";
  const context = [shelf, staleText(reasons)].filter(Boolean).join(" · ");
  return (
    <span className={pane ? "knowledge-row-context knowledge-pane-due" : "knowledge-row-context"}>
      {deadline && <ReviewBadge status={late ? "danger" : "warn"}>{deadline}</ReviewBadge>}
      {context && <span className="knowledge-row-reason">{context}</span>}
    </span>
  );
}

function RevisionRows({
  rows,
  openId,
  open,
  today,
}: {
  rows: readonly ListedRevision[];
  openId: string | null;
  open: (row: RevisionKey) => void;
  today: string;
}) {
  return (
    <>
      {rows.map((row) => {
        const day = revisionDay(row, today);
        return (
          <li key={revisionId(row)}>
            <button
              className={openId === revisionId(row) ? "v2-row is-selected" : "v2-row"}
              type="button"
              data-revision={revisionId(row)}
              aria-current={openId === revisionId(row) ? "true" : undefined}
              onClick={() => open(row)}
            >
              <span className="v2-row-title">{row.title}</span>
              <ReviewContext review={row} today={today} day={day} shelf={shelfOf(row)} />
              <span className="knowledge-row-evidence">
                <span className="knowledge-row-version">
                  {row.current ? `Version ${row.version}` : revisionLabel(row)}
                </span>
                <span className="knowledge-row-checked">
                  {row.last_checked_on ? `Last checked ${day(row.last_checked_on)}` : "Never checked"}
                </span>
              </span>
              <span className="knowledge-row-chevron">
                <Glyph name="right" />
              </span>
            </button>
          </li>
        );
      })}
    </>
  );
}

function TownConfirmationRows({ towns, today }: { towns: readonly Town[]; today: string }) {
  const day = (date: string | null) => reviewDate(date, today);
  return (
    <>
      {[...towns].sort(oldestOverdueFirst(today)).map((town) => (
        <li key={`${town.property_id}:${town.market_id}`} className="v2-row knowledge-town">
          <span className="v2-row-title">{town.city}</span>
          <ReviewContext review={town} today={today} day={day} />
          <span className="knowledge-row-evidence">
            <span className="knowledge-row-version">{townSource(town.source_locator)}</span>
          </span>
        </li>
      ))}
    </>
  );
}

function TileGrid({ label, entries, choose }: { label: string; entries: Tile[]; choose: (name: string) => void }) {
  return (
    <ul className="knowledge-tiles" aria-label={label}>
      {entries.map((tile) => (
        <li key={tile.name}>
          <button
            className="v2-card knowledge-tile"
            type="button"
            data-tile={tile.name}
            onClick={() => choose(tile.name)}
          >
            <span className="knowledge-tile-head">
              <span className="v2-card-title">{tile.name}</span>
              <Glyph name="right" />
            </span>
            {tile.parts.length > 0 && <span className="knowledge-tile-parts">{tile.parts.join(", ")}</span>}
            <span className="knowledge-tile-meta">
              <span>{plural(tile.count, "item")}</span>
              {tile.overdue > 0 ? (
                <ReviewBadge status="danger">{tile.overdue} overdue</ReviewBadge>
              ) : (
                tile.due > 0 && <ReviewBadge status="warn">{tile.due} due</ReviewBadge>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Breadcrumb({ trail, go }: { trail: string[]; go: (depth: number) => void }) {
  return (
    <nav className="knowledge-crumbs" aria-label="Knowledge shelves">
      <ol>
        <li>
          <button className="v2-btn v2-btn--quiet" type="button" onClick={() => go(0)}>
            <Glyph name="left" />
            Shelves
          </button>
        </li>
        {trail.map((name, depth) => (
          <li key={name}>
            {depth === trail.length - 1 ? (
              <span aria-current="page">{name}</span>
            ) : (
              <button className="v2-btn v2-btn--quiet" type="button" onClick={() => go(depth + 1)}>
                {name}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function usePhone() {
  return useSyncExternalStore(
    (change) => {
      const query = matchMedia(TOUCH_LAYOUT);
      query.addEventListener("change", change);
      return () => query.removeEventListener("change", change);
    },
    () => matchMedia(TOUCH_LAYOUT).matches,
  );
}

function Knowledge({ client, today }: { client: Client; today: string }) {
  const params = new URLSearchParams(location.search);
  const itemId = params.get("item");
  const version = Number(params.get("version"));
  const phone = usePhone();
  const [confirmation, setConfirmation] = useState(params.get("confirmation"));
  const [catalog, setCatalog] = useState<Revision[]>([]);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [scope, setScope] = useState<"all" | "review" | "coverage" | "sources">("all");
  const stale = scope === "review";
  const coverage = scope === "coverage" || scope === "sources";
  const [filtering, setFiltering] = useState(false);
  const [query, setQuery] = useState("");
  const [paneShown, setPaneShown] = useState(true);
  const [list, setList] = useState<Read<Listed>>({ state: "loading" });
  // The shelf trail: none shows the shelves, then a shelf, then a section on it. The address keeps it; a linked
  // revision with no shelf opens on All.
  const [trail, setTrail] = useState<string[]>(() => {
    const shelf = params.get("shelf");
    const section = shelf && params.get("section");
    if (shelf) return section ? [shelf, section] : [shelf];
    return itemId && version > 0 ? [everything] : [];
  });
  const stepped = useRef<{ to: "first" } | { to: "tile"; name: string } | null>(null);
  const [selected, setSelected] = useState<RevisionKey | null>(
    itemId && version > 0 ? { item_id: itemId, version } : null,
  );
  const [detail, setDetail] = useState<Read<ExactRevision>>({ state: "loading" });
  const [editor, setEditor] = useState<Read<Revision> | null>(params.get("edit") === "1" ? { state: "loading" } : null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<ReactNode>("");
  const [expired, setExpired] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef<HTMLElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const returning = useRef<string | null>(null);
  const views = useRef<HTMLFieldSetElement>(null);
  // The revision the address names now; a save that lands after another is opened must not reopen its own.
  const current = useRef(selected && revisionId(selected));
  const revision = detail.state === "ready" ? detail.data : null;
  const editLabel = revision && editAction(revision);
  const openingEditor = editor?.state === "loading" && Boolean(editLabel);
  const opened = Boolean(selected || confirmation);
  // A phone sheet covers the list, so the list is read once the sheet closes.
  const listShown = !coverage && (!opened || !phone);

  // A phone header holds only the title, so the view tabs move down to the band.
  useEffect(() => {
    const tabs = document.querySelector<HTMLElement>(".knowledge-tabs");
    const target = document.getElementById(phone ? "appTabsSlot" : "appActionsSlot");
    if (tabs && target && tabs.parentElement !== target) target.prepend(tabs);
  }, [phone]);

  useEffect(() => {
    const end = () => setExpired(true);
    window.addEventListener("doctorcre-session-invalidated", end);
    return () => window.removeEventListener("doctorcre-session-invalidated", end);
  }, []);

  useEffect(() => {
    if (!listShown || expired) return;
    let active = true;
    // A refresh keeps the rows on screen until the new read lands.
    setList((current) => (current.state === "ready" ? current : { state: "loading" }));
    void (stale ? client.getStaleKnowledge() : client.listKnowledge(filters)).then(
      (value) => {
        if (!active) return;
        const result = knowledgeListSchema.safeParse(value, { jitless: true });
        if (!result.success) return setList({ state: "failed" });
        if (!stale && !Object.keys(filters).length) setCatalog(result.data.revisions);
        setList({ state: "ready", data: result.data });
      },
      () => {
        if (active) setList({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, filters, stale, listShown, expired]);

  useEffect(() => {
    if (!selected || expired) return;
    let active = true;
    void readRevision(client, selected).then(
      (data) => {
        if (active) setDetail({ state: "ready", data });
      },
      () => {
        if (active) setDetail({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, selected, expired]);

  useEffect(() => {
    if (!openingEditor || !revision || expired) return;
    let active = true;
    const { item_id, latest_version } = revision;
    if (!Number.isInteger(latest_version) || latest_version < 1) {
      setEditor({ state: "failed" });
      return;
    }
    void readRevision(client, { item_id, version: latest_version }).then(
      (data) => {
        if (active) setEditor({ state: "ready", data });
      },
      () => {
        if (active) setEditor({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, revision, openingEditor, expired]);

  useEffect(() => {
    if (selected && detail.state === "ready") heading.current?.focus({ preventScroll: true });
  }, [selected, detail.state]);

  const openId = selected && revisionId(selected);
  // Snap before the reveal scan translates rows below the fold.
  useLayoutEffect(() => {
    if (phone || !openId || list.state !== "ready") return;
    const scroller = rows.current;
    const row = scroller?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!scroller || !row) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const crumbs = scroller.querySelector<HTMLElement>(".knowledge-crumbs");
    const groupHeading = row.closest(".knowledge-group")?.querySelector<HTMLElement>(".knowledge-group-heading");
    const stickyHeight = (crumbs?.offsetHeight ?? 0) + (groupHeading?.offsetHeight ?? 0);
    const rowTop = rowRect.top - scrollerRect.top + scroller.scrollTop;
    if (
      rowTop >= scroller.scrollTop + stickyHeight &&
      rowTop + row.offsetHeight <= scroller.scrollTop + scroller.clientHeight
    ) {
      return;
    }
    const visible = Math.max(0, scroller.clientHeight - stickyHeight);
    const ideal = Math.max(0, rowTop - stickyHeight - (visible - row.offsetHeight) / 2);
    const minScroll = Math.max(0, rowTop + row.offsetHeight - scroller.clientHeight);
    const maxScroll = Math.max(0, rowTop - stickyHeight);
    let snapped = Math.min(Math.max(ideal, minScroll), maxScroll);
    let bestDist = Infinity;
    for (const item of scroller.querySelectorAll<HTMLElement>(".knowledge-list > li")) {
      const top = item.getBoundingClientRect().top - scrollerRect.top + scroller.scrollTop;
      const candidate = Math.max(0, top - stickyHeight);
      if (candidate < minScroll || candidate > maxScroll) continue;
      const dist = Math.abs(candidate - ideal);
      if (dist < bestDist) {
        bestDist = dist;
        snapped = candidate;
      }
    }
    scroller.scrollTop = Math.round(snapped);
  }, [phone, openId, list.state]);

  // Closing a revision returns focus to its row.
  useEffect(() => {
    if (opened || list.state !== "ready" || !returning.current) return;
    const listed = [...(rows.current?.querySelectorAll<HTMLButtonElement>("[data-revision]") ?? [])];
    // A view chosen while the revision was open may leave its row out; focus then stays in the list or its view.
    const row =
      listed.find((button) => button.dataset.revision === returning.current) ??
      listed[0] ??
      views.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    returning.current = null;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  }, [opened, list.state]);

  useEffect(() => {
    const step = stepped.current;
    if (!step || list.state !== "ready") return;
    stepped.current = null;
    const target =
      step.to === "tile"
        ? [...(rows.current?.querySelectorAll<HTMLElement>("[data-tile]") ?? [])].find(
            (tile) => tile.dataset.tile === step.name,
          )
        : rows.current?.querySelector<HTMLElement>("[data-tile], [data-revision]");
    target?.focus();
  });

  const update = () => {
    if (selected) {
      setDetail({ state: "loading" });
      setSelected({ ...selected });
    }
    setFilters({ ...filters });
  };
  const decided = (key: RevisionKey, label: string) => {
    setFilters((shown) => ({ ...shown }));
    if (current.current !== revisionId(key)) return;
    setMessage(label);
    setDetail({ state: "loading" });
    setSelected({ item_id: key.item_id, version: key.version });
  };
  const open = (key: RevisionKey | null) => {
    setEditor(null);
    setMessage("");
    setDetail({ state: "loading" });
    setSelected(key);
    setPaneShown(true);
    current.current = key && revisionId(key);
    setConfirmation(null);
    const address = new URL(location.href);
    for (const field of ["item", "version", "edit", "confirmation"]) address.searchParams.delete(field);
    if (key) {
      address.searchParams.set("item", key.item_id);
      address.searchParams.set("version", String(key.version));
    }
    history.replaceState(history.state, "", address);
  };
  const close = () => {
    returning.current = selected && revisionId(selected);
    open(null);
  };
  const chooseView = (next: typeof scope) => {
    setScope(next);
    if (next !== "all") setFiltering(false);
  };

  async function submit(operation: () => Promise<void>, conflictMessage?: () => ReactNode) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await operation();
    } catch (error) {
      setMessage(knowledgeSaveError(error, conflictMessage));
    } finally {
      setBusy(false);
    }
  }

  if (expired)
    return (
      <p role="status">
        Your session ended. <a href="/auth/login">Sign in again</a>
      </p>
    );

  const applied = Object.keys(filters).length;
  const needle = query.trim().toLowerCase();
  const read = list.state === "ready" ? list.data.revisions : [];
  const allTowns = list.state === "ready" ? (list.data.town_confirmations ?? []) : [];
  // Needs review, a filter or a search reads the whole library as a list; otherwise the shelves lead to it.
  const browsing = !stale && !applied && !needle;
  const [shelf, section] = browsing ? trail : [];
  const shelfRows = !shelf || shelf === everything ? read : read.filter((row) => shelfOf(row) === shelf);
  const sections =
    shelf && shelf !== everything && shelf !== townShelf ? tiles(shelfRows, sectionOf, today, () => "") : [];
  const showShelves = browsing && !shelf && list.state === "ready";
  const byOverdue = oldestOverdueFirst(today);
  const due = showShelves ? read.filter((row) => row.stale_reasons.length > 0).sort(byOverdue) : [];
  const showSections = browsing && !section && sections.length > 1;
  const listed = (shelf === townShelf ? [] : shelfRows).filter(
    (row) => (!needle || row.title.toLowerCase().includes(needle)) && (!section || sectionOf(row) === section),
  );
  const towns = (!shelf || shelf === everything || shelf === townShelf ? allTowns : []).filter(
    (town) => !needle || town.city.toLowerCase().includes(needle),
  );
  const shelfTiles = tiles(read, shelfOf, today);
  const shelfCount = shelfTiles.length + (allTowns.length ? 1 : 0);
  const shelves: Tile[] = [
    {
      name: everything,
      count: read.length + allTowns.length,
      due: 0,
      overdue: 0,
      parts: [shelfCount ? `${shelfCount} ${shelfCount === 1 ? "shelf" : "shelves"}` : "All shelves"],
    },
    ...shelfTiles,
    ...(allTowns.length
      ? [
          {
            name: townShelf,
            count: allTowns.length,
            due: allTowns.length,
            overdue: allTowns.filter((town) => overdue(town.due_on, today)).length,
            parts: [],
          },
        ]
      : []),
  ];
  const step = (next: string[], focus: NonNullable<typeof stepped.current>) => {
    stepped.current = focus;
    setTrail(next);
    const address = new URL(location.href);
    address.searchParams.delete("shelf");
    address.searchParams.delete("section");
    const [shelf, section] = next;
    if (shelf) address.searchParams.set("shelf", shelf);
    if (section) address.searchParams.set("section", section);
    history.replaceState(history.state, "", address);
  };
  const workflows = filtering ? workflowChoices(catalog) : null;
  const tabSlot = document.getElementById("appTabsSlot");
  const actionSlot = document.getElementById("appActionsSlot");
  const showPane = opened && (phone || paneShown);
  const bar = (
    <fieldset ref={views} className="knowledge-bar" aria-label="Article views">
      <fieldset className="v2-segmented" aria-label="Scope">
        <button className="v2-segment" type="button" aria-pressed={scope === "all"} onClick={() => chooseView("all")}>
          All
        </button>
        <button className="v2-segment" type="button" aria-pressed={stale} onClick={() => chooseView("review")}>
          Needs review
        </button>
        <button className="v2-segment" type="button" aria-pressed={coverage} onClick={() => chooseView("coverage")}>
          Coverage
        </button>
      </fieldset>
      {coverage && client.rehearseKnowledgeManifest && client.importKnowledgeManifest && (
        <button
          className="v2-btn v2-btn--quiet"
          type="button"
          aria-pressed={scope === "sources"}
          onClick={() => chooseView(scope === "sources" ? "coverage" : "sources")}
        >
          Source changes
        </button>
      )}
      {scope === "all" && (
        <button
          ref={filterButton}
          className="v2-btn v2-btn--quiet"
          type="button"
          aria-expanded={filtering}
          onClick={() => setFiltering(!filtering)}
        >
          <Glyph name="filter" />
          {applied ? `Filter · ${applied}` : "Filter"}
        </button>
      )}
      {!coverage && (
        <span className="knowledge-query">
          <span className="knowledge-search">
            <Glyph name="search" />
            <input
              className="v2-field"
              type="search"
              aria-label="Search revisions"
              placeholder="Search"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </span>
          {list.state === "ready" && (
            <output className="v2-count knowledge-count">
              {plural(showShelves ? read.length + allTowns.length : listed.length + towns.length, "item")}
            </output>
          )}
        </span>
      )}
    </fieldset>
  );
  const scopeBar = tabSlot && !phone ? createPortal(bar, tabSlot) : bar;
  if (coverage)
    return (
      <div className="knowledge-review">
        {scopeBar}
        <div className="knowledge-rows">
          {scope === "sources" && client.rehearseKnowledgeManifest && client.importKnowledgeManifest ? (
            <SourceChanges
              client={{
                rehearseKnowledgeManifest: client.rehearseKnowledgeManifest,
                importKnowledgeManifest: client.importKnowledgeManifest,
              }}
            />
          ) : (
            <>
              {client.getPracticeDiagnostics && <PracticeDiagnostics read={client.getPracticeDiagnostics} />}
              <Coverage client={client} />
            </>
          )}
        </div>
      </div>
    );
  const paneToggle = (
    <button
      className="v2-btn v2-btn--quiet knowledge-pane-toggle"
      type="button"
      aria-expanded={showPane}
      onClick={() => setPaneShown(!paneShown)}
    >
      <Glyph name="pane" />
      <span className="knowledge-pane-label">Reading pane</span>
    </button>
  );

  return (
    <div className="knowledge-review" data-open={showPane ? "" : undefined}>
      {scopeBar}
      {actionSlot && !phone && opened && createPortal(paneToggle, actionSlot)}
      {!stale && filtering && (
        <form
          className="knowledge-filters"
          aria-label="Filter revisions"
          onSubmit={(event) => {
            event.preventDefault();
            setFilters(formStrings(new FormData(event.currentTarget), Object.keys(filterFields)));
            setFiltering(false);
            filterButton.current?.focus();
          }}
        >
          {Object.entries(filterFields).map(([name, label]) => (
            <label key={name} htmlFor={`filter-${name}`}>
              {label}
              {workflows && name === "workflow_id" ? (
                <select id={`filter-${name}`} name={name} defaultValue={filters[name] ?? ""}>
                  <option value="">Any</option>
                  {[...workflows].map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              ) : (
                <input id={`filter-${name}`} name={name} defaultValue={filters[name] ?? ""} />
              )}
            </label>
          ))}
          <div className="knowledge-actions">
            <button className="v2-btn v2-btn--secondary" type="submit">
              Apply filters
            </button>
            <button
              className="v2-btn v2-btn--quiet"
              type="reset"
              onClick={() => {
                setFilters({});
                setFiltering(false);
                filterButton.current?.focus();
              }}
            >
              Clear filters
            </button>
          </div>
        </form>
      )}
      <section ref={rows} className="knowledge-rows" aria-label="Articles">
        {list.state === "loading" && <p role="status">Reading Knowledge…</p>}
        {list.state === "failed" && (
          <p role="status">
            Knowledge is unavailable.{" "}
            <button className="v2-btn v2-btn--secondary" type="button" onClick={update}>
              Try again
            </button>
          </p>
        )}
        {browsing && trail.length > 0 && list.state === "ready" && (
          <Breadcrumb
            trail={trail}
            go={(depth) =>
              step(trail.slice(0, depth), trail[depth] ? { to: "tile", name: trail[depth] } : { to: "first" })
            }
          />
        )}
        {showShelves && <TileGrid label="Shelves" entries={shelves} choose={(name) => step([name], { to: "first" })} />}
        {showShelves && (due.length > 0 || allTowns.length > 0) && (
          <section className="knowledge-group knowledge-due" aria-labelledby="knowledgeDue">
            <h2 className="knowledge-group-heading" id="knowledgeDue">
              Needs review <span className="v2-count">{due.length + allTowns.length}</span>
            </h2>
            <ul className="knowledge-list">
              <RevisionRows rows={due} openId={openId} open={open} today={today} />
              <TownConfirmationRows towns={allTowns} today={today} />
            </ul>
          </section>
        )}
        {!showShelves && showSections && shelf && (
          <TileGrid
            label={`${shelf} sections`}
            entries={sections}
            choose={(name) => step([shelf, name], { to: "first" })}
          />
        )}
        {list.state === "ready" && !showShelves && !showSections && !listed.length && !towns.length && (
          <p>
            {stale ? "Nothing due for review." : browsing ? "Nothing on this shelf yet." : "No matching revisions."}
          </p>
        )}
        {!showShelves &&
          !showSections &&
          groupByKind(listed).map(([kind, group]) => (
            <section key={kind} className="knowledge-group" aria-labelledby={`knowledge-group-${kind}`}>
              <h2 className="knowledge-group-heading" id={`knowledge-group-${kind}`}>
                {words(kind)} <span className="v2-count">{group.length}</span>
              </h2>
              <ul className="knowledge-list">
                <RevisionRows rows={stale ? group.sort(byOverdue) : group} openId={openId} open={open} today={today} />
              </ul>
            </section>
          ))}
        {!showShelves && !showSections && towns.length > 0 && (
          <section className="knowledge-group knowledge-towns" aria-labelledby="knowledgeTowns">
            <h2 className="knowledge-group-heading" id="knowledgeTowns">
              Town confirmations <span className="v2-count">{towns.length}</span>
            </h2>
            <ul className="knowledge-list">
              <TownConfirmationRows towns={towns} today={today} />
            </ul>
          </section>
        )}
      </section>
      {confirmation && showPane && <TownReview id={confirmation} client={client} close={close} phone={phone} />}
      {selected && showPane && (
        <RevisionReview
          {...{ client, today, detail, editor, busy, message, heading, editLabel, openingEditor, phone }}
          close={close}
          reload={update}
          decided={decided}
          submit={submit}
          setMessage={setMessage}
          setEditor={setEditor}
          open={open}
        />
      )}
    </div>
  );
}

function RevisionReview({
  client,
  today,
  detail,
  editor,
  busy,
  message,
  heading,
  editLabel,
  openingEditor,
  phone,
  close,
  reload,
  decided,
  submit,
  setMessage,
  setEditor,
  open,
}: {
  client: Client;
  today: string;
  detail: Read<ExactRevision>;
  editor: Read<Revision> | null;
  busy: boolean;
  message: ReactNode;
  heading: RefObject<HTMLHeadingElement | null>;
  editLabel: string | null | undefined;
  openingEditor: boolean;
  phone: boolean;
  close: () => void;
  reload: () => void;
  decided: (key: RevisionKey, label: string) => void;
  submit: (operation: () => Promise<void>, conflictMessage?: () => ReactNode) => Promise<void>;
  setMessage: (message: ReactNode) => void;
  setEditor: (editor: Read<Revision> | null) => void;
  open: (key: RevisionKey | null) => void;
}) {
  const revision = detail.state === "ready" ? detail.data : null;
  const editorRevision = editor?.state === "ready" ? editor.data : null;
  const buttons = revision && !editorRevision ? actions(revision.status, revision.kind) : [];
  const shown = editorRevision ?? revision;
  const subject = shown && `${shown.title} · Version ${shown.version}`;
  useEffect(() => {
    if (!shown || !subject) return;
    return setDocFocus({
      key: `knowledge:${revisionId(shown)}`,
      label: subject,
      href: "/doc-chats",
      suggestions: [
        {
          label: "Check this revision",
          question: `What evidence supports "${subject}"? Which details should I verify before using it?`,
        },
      ],
    });
  }, [shown, subject]);
  const formId = useId();
  function decide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
    if (!revision || !(submitter instanceof HTMLButtonElement)) return;
    const decision = buttons.find((action) => action === submitter.value);
    if (!decision) return;
    const dates = dated.has(decision)
      ? formStrings(new FormData(event.currentTarget), ["effective_on", "last_checked_on"])
      : {};
    void submit(async () => {
      await client.decideKnowledge(revision.item_id, revision.version, { decision, ...dates });
      decided(revision, savedLabels[decision]);
    });
  }
  const editButton = revision && !editorRevision && editLabel && (
    <button
      className="v2-btn v2-btn--secondary"
      type="button"
      disabled={busy || openingEditor}
      onClick={() => {
        setMessage("");
        setEditor({ state: "loading" });
      }}
    >
      {editLabel}
    </button>
  );
  return (
    <ReadingPane
      phone={phone}
      label="Revision review"
      subject={subject}
      closeDisabled={busy}
      close={close}
      actions={
        (editButton || buttons.length > 0) && (
          <>
            {buttons.map((action) => (
              <button
                className={action === buttons[0] ? "v2-btn v2-btn--primary" : "v2-btn v2-btn--quiet"}
                key={action}
                type="submit"
                form={formId}
                value={action}
                disabled={busy}
                formNoValidate={!dated.has(action)}
              >
                {decisionLabels[action]}
              </button>
            ))}
            {editButton}
          </>
        )
      }
      body={
        <>
          {detail.state === "loading" && <p role="status">Opening revision…</p>}
          {detail.state === "failed" && (
            <p role="status">
              This revision is unavailable.{" "}
              <button className="v2-btn v2-btn--secondary" type="button" onClick={reload}>
                Try again
              </button>
            </p>
          )}
          {shown && (
            <>
              <p className="v2-pane-eyebrow">{words(shown.kind)}</p>
              <h2 className="v2-pane-title" ref={heading} tabIndex={-1}>
                {shown.title}
              </h2>
              <p className="knowledge-meta">
                {revisionLabel(shown)}
                {shown.private && " · Private"}
              </p>
              <ReviewContext review={shown} today={today} day={revisionDay(shown, today)} pane />
            </>
          )}
          {buttons.some((action) => dated.has(action)) && (
            <form id={formId} className="knowledge-form" onSubmit={decide}>
              <label>
                Effective on
                <input name="effective_on" type="date" required defaultValue={today} disabled={busy} />
              </label>
              <label>
                Last checked on
                <input name="last_checked_on" type="date" required defaultValue={today} disabled={busy} />
              </label>
            </form>
          )}
          {buttons.length > 0 && !buttons.some((action) => dated.has(action)) && <form id={formId} onSubmit={decide} />}
          {openingEditor && <p role="status">Opening editor…</p>}
          {editor?.state === "failed" && <p role="status">The latest revision is unavailable.</p>}
          {message && <p role="status">{message}</p>}
          {shown && <RevisionView revision={shown} />}
          {editorRevision && (
            <DraftEditor
              key={editorRevision.version}
              revision={editorRevision}
              busy={busy}
              cancel={() => setEditor(null)}
              save={(args) =>
                void submit(
                  async () => {
                    const next = await client.saveKnowledgeDraft(editorRevision.item_id, args);
                    open(next);
                    setMessage("Draft saved.");
                  },
                  () => {
                    const address = new URL(location.href);
                    address.searchParams.set("edit", "1");
                    return (
                      <>
                        This revision changed. <a href={address.href}>Reopen on the latest revision</a>.
                      </>
                    );
                  },
                )
              }
            />
          )}
        </>
      }
    />
  );
}

export function mountKnowledge(host: HTMLElement, client: Client, today: string) {
  createBoundedRoot(host, "knowledge").render(<Knowledge client={client} today={today} />);
}
