import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { playbookPhases } from "../../../shared/deal-playbook.ts";
import type {
  KnowledgeRevisionDetail,
  KnowledgeList as List,
  KnowledgeRevisionKey as RevisionKey,
} from "../../../shared/knowledge.ts";
import { KnowledgeSources, knowledgeDate, knowledgeSaveError, shownValue, words } from "./knowledge-values.tsx";
import { PlaybookResourceItem } from "./playbook-resource.tsx";

const filterFields = {
  topic: "Topic",
  kind: "Kind",
  status: "Status",
  workflow_id: "Workflow",
  source_id: "Source",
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
function filterChoices(revisions: Revision[]) {
  return {
    source_id: new Map(
      revisions.flatMap((revision) =>
        revision.sources.map((source) => [
          source.id,
          source.locator ||
            `${revision.title} · ${source.document_id ? "Filed document" : source.deal_id ? "Source deal" : "Recorded activity"}`,
        ]),
      ),
    ),
    workflow_id: new Map(
      revisions
        .filter((revision) => revision.kind === "workflow")
        .map((revision) => [revision.item_id, revision.title]),
    ),
  };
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
  getStaleKnowledge: () => Promise<unknown>;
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
  approve: "Approve",
  decline: "Decline",
  retire: "Retire",
  submit: "Submit for approval",
  reference: "Keep as reference",
};
const savedLabels = {
  approve: "Approved.",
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
          <button className="btn" type="button" onClick={() => setKeys(keys.filter((row) => row !== key))}>
            Remove
          </button>
        </fieldset>
      ))}
      <button
        className="btn"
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
          <button className="btn btn-primary" type="submit">
            Save draft
          </button>
          <button className="btn" type="button" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function RevisionView({ revision }: { revision: Revision }) {
  const data: [string, string | null | undefined][] = [
    ["Effective on", revision.effective_on],
    ["Last checked on", revision.last_checked_on],
    ["Expires on", revision.expires_on],
    ["Review due", revision.due_on],
  ];
  const dates = data.filter(([, date]) => date);
  const amount = shownValue(revision);
  return (
    <>
      {revision.notes && <p>{revision.notes}</p>}
      {(revision.measure || amount) && <p>{[words(revision.measure), amount].filter(Boolean).join(" · ")}</p>}
      {dates.length > 0 && (
        <dl>
          {dates.map(([label, date]) => (
            <DateFact key={label} label={label} date={date} />
          ))}
        </dl>
      )}
      {revision.changed_by && (
        <p>
          Changed by {partnerName(revision.changed_by)} · {knowledgeDate(revision.changed_at)}
        </p>
      )}
      {revision.changed_by_job && (
        <p>
          Changed by {words(revision.changed_by_job)} · {knowledgeDate(revision.changed_at)}
        </p>
      )}
      {revision.approved_by && (
        <p>
          Approved by {partnerName(revision.approved_by)} · {knowledgeDate(revision.approved_at)}
        </p>
      )}
      {revision.topics.length > 0 && <p>Topics · {revision.topics.map(({ topic }) => words(topic)).join(", ")}</p>}
      <KnowledgeSources sources={revision.sources} />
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
                {step.notes && <p>{step.notes}</p>}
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

function CloseButton({ close, disabled }: { close: () => void; disabled?: boolean }) {
  return (
    <button className="btn btn-quiet knowledge-close" type="button" disabled={disabled} onClick={close}>
      <span className="knowledge-close-wide">Close</span>
      <span className="knowledge-close-narrow">Back to revisions</span>
    </button>
  );
}

function TownReview({ id, client, close }: { id: string; client: Client; close: () => void }) {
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
    if (review.state === "ready") heading.current?.focus();
  }, [review.state]);
  return (
    <section className="knowledge-detail" aria-label="Town confirmation">
      <div className="knowledge-detail-head">
        <CloseButton close={close} />
        {review.state === "loading" && <p role="status">Opening town confirmation…</p>}
        {review.state === "failed" && <p role="status">This town confirmation is unavailable.</p>}
        {review.state === "ready" && (
          <h2 ref={heading} tabIndex={-1}>
            {review.data.title}
          </h2>
        )}
      </div>
      {review.state === "ready" && (
        <div className="knowledge-detail-body">
          <p>{review.data.why}</p>
          <dl>
            <dt>Town</dt>
            <dd>{review.data.knowledge_review.city}</dd>
            <dt>Source</dt>
            <dd>{review.data.knowledge_review.source_locator}</dd>
            <DateFact label="Due" date={review.data.knowledge_review.due_on} />
          </dl>
        </div>
      )}
    </section>
  );
}

const staleText = (reasons: string[], due: string | null) =>
  [...reasons.map((reason) => staleLabels[reason] ?? words(reason)), knowledgeDate(due)].filter(Boolean).join(" · ");
const revisionId = ({ item_id, version }: RevisionKey) => `${item_id}:${version}`;

// A computer shows the list beside an open revision; a phone shows one at a time, so it reads the list only when shown.
const wideScreen = "(min-width: 1024px)";
function useWideScreen() {
  return useSyncExternalStore(
    (change) => {
      const query = matchMedia(wideScreen);
      query.addEventListener("change", change);
      return () => query.removeEventListener("change", change);
    },
    () => matchMedia(wideScreen).matches,
  );
}

function Knowledge({ client, today }: { client: Client; today: string }) {
  const params = new URLSearchParams(location.search);
  const itemId = params.get("item");
  const version = Number(params.get("version"));
  const wide = useWideScreen();
  const [confirmation, setConfirmation] = useState(params.get("confirmation"));
  const [catalog, setCatalog] = useState<Revision[]>([]);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [stale, setStale] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [list, setList] = useState<Read<List>>({ state: "loading" });
  const [selected, setSelected] = useState<RevisionKey | null>(
    itemId && version > 0 ? { item_id: itemId, version } : null,
  );
  const [detail, setDetail] = useState<Read<ExactRevision>>({ state: "loading" });
  const [editor, setEditor] = useState<Read<Revision> | null>(params.get("edit") === "1" ? { state: "loading" } : null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<ReactNode>("");
  const [expired, setExpired] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const returning = useRef<string | null>(null);
  const views = useRef<HTMLFieldSetElement>(null);
  // The revision the address names now; a save that lands after another is opened must not reopen its own.
  const current = useRef(selected && revisionId(selected));
  const revision = detail.state === "ready" ? detail.data : null;
  const editLabel = revision && editAction(revision);
  const openingEditor = editor?.state === "loading" && Boolean(editLabel);
  const opened = Boolean(selected || confirmation);
  const listShown = !opened || wide;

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
    if (selected && detail.state === "ready") heading.current?.focus();
  }, [selected, detail.state]);

  // A revision opened from a link shows its row in the list beside it.
  const openId = selected && revisionId(selected);
  useEffect(() => {
    if (wide && openId && list.state === "ready")
      rows.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [wide, openId, list.state]);

  // Closing a revision returns focus to its row, in clear view on a phone whose list was hidden.
  useEffect(() => {
    if (opened || list.state !== "ready" || !returning.current) return;
    const listed = [...(rows.current?.querySelectorAll<HTMLButtonElement>("[data-revision]") ?? [])];
    // A view chosen while the revision was open may leave its row out; focus then stays in the list or its view.
    const row =
      listed.find((button) => button.dataset.revision === returning.current) ??
      listed[0] ??
      views.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    returning.current = null;
    row?.focus({ preventScroll: !wide });
    if (!wide) row?.scrollIntoView({ block: "center" });
  }, [opened, list.state, wide]);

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
    current.current = key && revisionId(key);
    setConfirmation(null);
    const address = new URL(location.href);
    for (const field of ["item", "version", "edit", "confirmation"]) address.searchParams.delete(field);
    if (key) {
      address.searchParams.set("item", key.item_id);
      address.searchParams.set("version", String(key.version));
    }
    history.replaceState(history.state, "", address);
    // A phone swaps the list for the revision, so the revision starts at the top of the page.
    if (key && !wide) scrollTo({ top: 0 });
  };
  const close = () => {
    returning.current = selected && revisionId(selected);
    open(null);
  };
  const chooseView = (next: boolean) => {
    setStale(next);
    if (next) setFiltering(false);
    if (!wide && opened) open(null);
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
  const tabSlot = document.getElementById("appTabsSlot");
  const bar = (
    <fieldset ref={views} className="knowledge-bar" aria-label="Revision views">
      <button type="button" aria-pressed={!stale} onClick={() => chooseView(false)}>
        All revisions
      </button>
      <button type="button" aria-pressed={stale} onClick={() => chooseView(true)}>
        Needs review
      </button>
      {!stale && (
        <button
          ref={filterButton}
          type="button"
          aria-expanded={filtering}
          onClick={() => {
            setFiltering(!filtering);
            if (!wide && opened) open(null);
          }}
        >
          {applied ? `Filter · ${applied}` : "Filter"}
        </button>
      )}
    </fieldset>
  );

  const listed = list.state === "ready" ? list.data.revisions : [];
  const towns = list.state === "ready" ? (list.data.town_confirmations ?? []) : [];
  const choices = filtering ? filterChoices(catalog) : null;
  return (
    <div className="knowledge-review" data-open={opened ? "" : undefined}>
      {tabSlot ? createPortal(bar, tabSlot) : bar}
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
              {choices && (name === "workflow_id" || name === "source_id") ? (
                <select id={`filter-${name}`} name={name} defaultValue={filters[name] ?? ""}>
                  <option value="">Any</option>
                  {[...choices[name]].map(([key, title]) => (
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
            <button className="btn btn-primary" type="submit">
              Apply filters
            </button>
            <button
              className="btn"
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
      {listShown && (
        <div className="knowledge-rows">
          {list.state === "loading" && <p role="status">Reading Knowledge…</p>}
          {list.state === "failed" && (
            <p role="status">
              Knowledge is unavailable.{" "}
              <button className="btn" type="button" onClick={update}>
                Try again
              </button>
            </p>
          )}
          {list.state === "ready" && !listed.length && !towns.length && (
            <p>{stale ? "Nothing due for review." : "No matching revisions."}</p>
          )}
          <ul ref={rows} className="knowledge-list" aria-label="Revisions">
            {listed.map((row) => (
              <li key={revisionId(row)}>
                <button
                  type="button"
                  data-revision={revisionId(row)}
                  aria-current={openId === revisionId(row) ? "true" : undefined}
                  onClick={() => open(row)}
                >
                  <strong>{row.title}</strong>
                  <span>{words(row.kind)}</span>
                  <span>{revisionLabel(row)}</span>
                  <span>{row.last_checked_on ? `Checked ${knowledgeDate(row.last_checked_on)}` : "Never checked"}</span>
                  {row.stale_reasons.length > 0 && (
                    <span className="knowledge-due">{staleText(row.stale_reasons, row.due_on)}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {towns.length > 0 && (
            <section className="knowledge-towns" aria-labelledby="knowledgeTowns">
              <h2 id="knowledgeTowns">Town confirmations</h2>
              <ul>
                {towns.map((town) => (
                  <li key={`${town.property_id}:${town.market_id}`}>
                    <strong>{town.city}</strong>
                    <span>{town.source_locator}</span>
                    <span className="knowledge-due">{staleText(town.stale_reasons, town.due_on)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {confirmation && <TownReview id={confirmation} client={client} close={close} />}
      {selected && (
        <RevisionReview
          {...{ client, today, detail, editor, busy, message, heading, editLabel, openingEditor }}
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
  close: () => void;
  reload: () => void;
  decided: (key: RevisionKey, label: string) => void;
  submit: (operation: () => Promise<void>, conflictMessage?: () => ReactNode) => Promise<void>;
  setMessage: (message: ReactNode) => void;
  setEditor: (editor: Read<Revision> | null) => void;
  open: (key: RevisionKey | null) => void;
}) {
  const revision = detail.state === "ready" ? detail.data : null;
  const buttons = revision ? actions(revision.status, revision.kind) : [];
  const editorRevision = editor?.state === "ready" ? editor.data : null;
  const shown = editorRevision ?? revision;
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
  return (
    <section className="knowledge-detail" aria-label="Revision review">
      <div className="knowledge-detail-head">
        <CloseButton close={close} disabled={busy} />
        {detail.state === "loading" && <p role="status">Opening revision…</p>}
        {detail.state === "failed" && (
          <p role="status">
            This revision is unavailable.{" "}
            <button className="btn" type="button" onClick={reload}>
              Try again
            </button>
          </p>
        )}
        {shown && (
          <>
            <h2 ref={heading} tabIndex={-1}>
              {shown.title}
            </h2>
            <p className="knowledge-meta">
              {revisionLabel(shown)}
              {shown.private && " · Private"}
            </p>
            {shown.stale_reasons.length > 0 && (
              <p className="knowledge-due">
                {shown.last_checked_on ? `Checked ${knowledgeDate(shown.last_checked_on)} · ` : "Never checked · "}
                {staleText(shown.stale_reasons, shown.due_on)}
              </p>
            )}
          </>
        )}
        {revision && !editorRevision && (editLabel || buttons.length > 0) && (
          <div className="knowledge-decide">
            {editLabel && (
              <button
                className="btn"
                type="button"
                disabled={busy || openingEditor}
                onClick={() => {
                  setMessage("");
                  setEditor({ state: "loading" });
                }}
              >
                {editLabel}
              </button>
            )}
            {buttons.length > 0 && (
              <form className="knowledge-form" onSubmit={decide}>
                {buttons.some((action) => dated.has(action)) && (
                  <>
                    <label>
                      Effective on
                      <input name="effective_on" type="date" required defaultValue={today} disabled={busy} />
                    </label>
                    <label>
                      Last checked on
                      <input name="last_checked_on" type="date" required defaultValue={today} disabled={busy} />
                    </label>
                  </>
                )}
                <div className="knowledge-actions">
                  {buttons.map((action) => (
                    <button
                      className={action === "approve" || action === "submit" ? "btn btn-primary" : "btn"}
                      key={action}
                      type="submit"
                      value={action}
                      disabled={busy}
                      formNoValidate={!dated.has(action)}
                    >
                      {decisionLabels[action]}
                    </button>
                  ))}
                </div>
              </form>
            )}
          </div>
        )}
        {openingEditor && <p role="status">Opening editor…</p>}
        {editor?.state === "failed" && <p role="status">The latest revision is unavailable.</p>}
        {message && <p role="status">{message}</p>}
      </div>
      {shown && (
        <div className="knowledge-detail-body">
          <RevisionView revision={shown} />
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
        </div>
      )}
    </section>
  );
}

export function mountKnowledge(host: HTMLElement, client: Client, today: string) {
  createRoot(host).render(<Knowledge client={client} today={today} />);
}
