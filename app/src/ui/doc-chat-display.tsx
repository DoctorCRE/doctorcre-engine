import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { docMeetingHref } from "../../../shared/doc.ts";
import { answerClip, answerTableClip, CopyButton } from "./doc-chat-copy.tsx";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { chatTimes, elapsed, recordHref, validQuestion } from "./doc-chat-launch.ts";
import {
  type AnswerSource,
  type ComparisonPicks,
  type DocumentSkill,
  type displayedFiledText,
  type FiledDocument,
  type LinkedRecord,
  ontologyReadback,
  type PickerRecord,
  pickerResponse,
  type SharedCopy,
  type Turn,
  type whyDocActed,
} from "./doc-chat-schemas.ts";
import { emailDestination, reportDocReadFailure } from "./doc-email-card.tsx";
import { type DocLink, docLinkMessage, docProvider, providerNames } from "./doc-link.ts";
import { type AnswerTable, answerBlocks, DocMarkdown, sourceLinks } from "./doc-markdown.tsx";
import { MistakeButton } from "./doc-mistake-button.tsx";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type ReadFiledText = (
  record: { kind: "deal" | "lead"; id: string },
  documentId: string,
  signal: AbortSignal,
  extractionId?: string,
) => Promise<z.infer<typeof displayedFiledText>>;

export function WorkingElapsed({ from }: { from: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    // eslint-disable-next-line no-restricted-syntax -- One 1 s clock tick while a working turn shows elapsed time, cleared on unmount; no network reads.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{elapsed(from, now)}</>;
}

export const sourceIcon = {
  deal: icons.deal,
  lead: icons.person,
  client: icons.person,
  contact: icons.person,
  vendor: icons.person,
  corporate_vendor: icons.person,
  document: icons.paperclip,
  meeting: icons.clock,
  email: icons.mail,
  reply_draft: icons.mail,
  knowledge: icons.deal,
  knowledge_source: icons.deal,
  territory_radar_item: icons.deal,
  ontology: icons.deal,
  filing_review: icons.mail,
  attention_item: icons.deal,
};

export function FiledDocumentText({
  record,
  file,
  onClose,
  readFiledText,
}: {
  record: DocumentSkill;
  file: FiledDocument;
  onClose(): void;
  readFiledText: ReadFiledText;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [text, setText] = useState<z.infer<typeof displayedFiledText> | null>();
  const { kind, id } = record;
  const { document_id, extraction_id } = file;
  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    if (extraction_id) {
      void readFiledText({ kind, id }, document_id, controller.signal, extraction_id)
        .then((value) => {
          if (!controller.signal.aborted) setText(value);
        })
        .catch(() => {
          if (!controller.signal.aborted) setText(null);
        });
    }
    return () => controller.abort();
  }, [kind, id, document_id, extraction_id, readFiledText]);
  return (
    <dialog ref={dialog} className="dialog doc-chat__document-text" aria-labelledby={headingId} onClose={onClose}>
      <h2 id={headingId}>{file.name}</h2>
      <button type="button" className="v2-btn v2-btn--secondary" onClick={() => dialog.current?.close()}>
        Close document text
      </button>
      {!extraction_id ? (
        <p>No extracted text is available.</p>
      ) : text === undefined ? (
        <p role="status">Loading document text…</p>
      ) : text === null ? (
        <p role="status">Document text could not be read.</p>
      ) : (
        text.pages.map(({ number, text }) => (
          <section key={number}>
            <h3>Page {number}</h3>
            <p>{text}</p>
          </section>
        ))
      )}
    </dialog>
  );
}

const pickerKind = { deal: "Deal", lead: "Lead", client: "Client" };
export const linkedRecordName = { ...pickerKind, vendor: "Vendor", email: "Email" };

export function WorkflowRecordBadge({ record, label }: { record: LinkedRecord; label?: string | undefined }) {
  return (
    <div className="doc-chat__record-chips">
      <a
        className="v2-tag doc-chat__linked-record"
        href={emailDestination[record.kind] + record.id}
        aria-label={`Linked ${record.kind}: ${label ?? linkedRecordName[record.kind]}`}
      >
        <Icon path={sourceIcon[record.kind]} />
        <span>{label ?? linkedRecordName[record.kind]}</span>
      </a>
    </div>
  );
}

const linkedRecordReads = {
  deal: {
    folder: "deals",
    schema: z.object({ name: z.string() }).transform(({ name }) => name),
  },
  lead: {
    folder: "leads",
    schema: z.object({ detail: z.object({ name: z.string() }) }).transform(({ detail }) => detail.name),
  },
  client: {
    folder: "clients",
    schema: z.object({ record: z.object({ name: z.string() }) }).transform(({ record }) => record.name),
  },
  vendor: {
    folder: "vendors",
    schema: z.object({ record: z.object({ name: z.string() }) }).transform(({ record }) => record.name),
  },
};

export function useLinkedRecordLabel(
  record: LinkedRecord | undefined,
  knownLabel: string | undefined,
  docFetch: DocFetch,
) {
  const [read, setRead] = useState<{ key: string; label: string }>();
  const kind = record?.kind;
  const id = record?.id;
  const key = kind && id ? `${kind}:${id}` : undefined;
  useEffect(() => {
    if (!kind || !id || !key || knownLabel) return;
    const { folder, schema } = linkedRecordReads[kind];
    const controller = new AbortController();
    const { signal } = controller;
    void docFetch(`/api/engine/${folder}/${id}`, schema, { signal, boundRead: true })
      .then((label) => {
        if (!signal.aborted) setRead({ key, label });
      })
      .catch((error: unknown) => reportDocReadFailure("read linked record", error, signal));
    return () => controller.abort();
  }, [kind, id, key, knownLabel, docFetch]);
  return knownLabel ?? (read?.key === key ? read?.label : undefined);
}

type PickerResult = { term: string; records: PickerRecord[] | null };

export function DocRecordPicker({
  firstPick,
  leadOnly = false,
  recordKind,
  picked = [],
  onClose,
  onPick,
  docFetch,
}: {
  firstPick?: PickerRecord | undefined;
  leadOnly?: boolean;
  recordKind?: keyof typeof pickerKind | undefined;
  picked?: string[];
  onClose: () => void;
  onPick: (record: PickerRecord) => void;
  docFetch: DocFetch;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<PickerResult | null>(null);
  const [notice, setNotice] = useState("");
  const term = query.trim();
  const records = result?.term === term ? result.records : undefined;
  const choices = records
    ?.filter(
      ({ ref }) =>
        (!recordKind || ref.kind === recordKind) && (!leadOnly || (ref.kind === "lead" && !picked.includes(ref.id))),
    )
    .map((record) => ({
      record,
      details: [
        pickerKind[record.ref.kind],
        record.city?.trim(),
        ...(record.ref.kind === "deal" ? [record.phase?.trim(), record.owner?.trim()] : []),
      ]
        .filter(Boolean)
        .join(" · "),
    }))
    .map((choice, _, choices) => {
      const { record, details } = choice;
      if (record.ref.kind !== "deal" && !leadOnly) return choice;
      const alike = choices.filter((other) => other.record.label === record.label && other.details === details);
      return alike.length > 1 ? { record, details: `${details} · Option ${alike.indexOf(choice) + 1}` } : choice;
    });

  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector("input")?.focus();
  }, []);

  useEffect(() => {
    if (!term) return;
    const controller = new AbortController();
    // eslint-disable-next-line no-restricted-syntax -- One search debounce, cleared on query change or close.
    const timeout = window.setTimeout(() => {
      void docFetch(`/records?${new URLSearchParams({ query: term })}`, pickerResponse, {
        signal: controller.signal,
        boundRead: true,
      })
        .then(({ records }) => {
          if (!controller.signal.aborted) setResult({ term, records });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ term, records: null });
        });
    }, 200);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [term, docFetch]);

  return (
    <dialog ref={dialog} className="doc-chat__picker" aria-labelledby="docPickerTitle" onClose={onClose}>
      <header>
        <label id="docPickerTitle" htmlFor="docPickerQuery">
          {leadOnly ? "Find a lead" : recordKind ? `Find a ${recordKind}` : "Find a deal, lead or client"}
        </label>
        <button
          type="button"
          className="doc-chat__icon"
          aria-label="Close record picker"
          onClick={() => dialog.current?.close()}
        >
          <Icon path={icons.remove} />
        </button>
      </header>
      <input
        type="search"
        id="docPickerQuery"
        autoComplete="off"
        maxLength={200}
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setNotice("");
        }}
      />
      {notice && <p role="status">{notice}</p>}
      {choices && choices.length > 0 ? (
        <ul aria-label="Matching records">
          {choices.map(({ record, details }) => (
            <li key={`${record.ref.kind}:${record.ref.id}`}>
              <button
                type="button"
                onClick={() => {
                  if (firstPick && record.ref.kind !== firstPick.ref.kind) {
                    setNotice("Pick a record of the same kind.");
                    return;
                  }
                  if (record.ref.id === firstPick?.ref.id) {
                    setNotice("You already picked this record.");
                    return;
                  }
                  dialog.current?.close();
                  onPick(record);
                }}
              >
                <Icon path={sourceIcon[record.ref.kind]} />
                <span>{record.label}</span>
                <small>{details}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">
          {term && (records === undefined ? "Searching…" : records === null ? "Couldn’t load matches." : "No matches.")}
        </p>
      )}
    </dialog>
  );
}

const dealMatchLabel = ({ label, phase, owner }: AnswerSource) => [label, phase, owner].filter(Boolean).join(" · ");

export function sourceLabel(item: AnswerSource, matches: AnswerSource[] | null) {
  const { ref, label, city, deal_count, version } = item;
  if (item.filing_state) {
    const date = item.happened_at ? chatTimes.older.format(new Date(item.happened_at)) : null;
    const status = {
      no_pending_review: "No pending filing review",
      dismissed: "Filing dismissed",
      accepted: "Filed",
      superseded: "Filing review replaced",
    }[item.filing_state];
    return [label, date, status].filter(Boolean).join(" · ");
  }
  if (!matches) return ref.kind === "knowledge" && version ? `${label} · Version ${version}` : label;
  if (ref.kind === "deal" || ref.kind === "filing_review") {
    const details = dealMatchLabel(item);
    const alike = matches.filter((other) => other.ref.kind === ref.kind && dealMatchLabel(other) === details);
    return alike.length > 1 ? `${details} · Option ${alike.indexOf(item) + 1}` : details;
  }
  const count = deal_count === undefined ? null : `${deal_count} ${deal_count === 1 ? "deal" : "deals"}`;
  return [label, city, count].filter(Boolean).join(" · ");
}

const radarSourceUrl = z.url({ protocol: /^https?$/ });

const meetingDay = z.iso.date();

export function sourceHref({ ref, href }: AnswerSource) {
  if (ref.kind === "meeting") {
    const day = meetingDay.safeParse(new URLSearchParams(href.split("?")[1]).get("day")).data;
    return day && href === docMeetingHref(day) ? href : undefined;
  }
  if (ref.kind === "territory_radar_item")
    return /^https?:\/\//i.test(href) ? radarSourceUrl.safeParse(href).data : undefined;
  if (ref.kind === "corporate_vendor") return href === `/vendors?corporate=${ref.id}` ? href : undefined;
  if (ref.kind === "document") {
    if (!recordHref(href)) return;
    const target = /^\/deals\?deal=([^&]+)&document=([^&]+)&extraction=([^&]+)&page=[1-9]\d*$/.exec(href);
    if (target?.[2] === ref.id && z.guid().safeParse(target[1]).success && z.guid().safeParse(target[3]).success)
      return href;
    return;
  }
  if (ref.kind !== "knowledge" && ref.kind !== "knowledge_source") return recordHref(href);
  const revision = /^\/api\/engine\/knowledge\/([a-f0-9-]+)\/([1-9]\d*)$/i.exec(href);
  if (revision && z.guid().safeParse(revision[1]).success)
    return `/knowledge?item=${revision[1]}&version=${revision[2]}`;
}

export function recordChoiceLabel<T extends { label: string; city?: string | null | undefined }>(
  record: T,
  choices: readonly T[],
) {
  const sameName = choices.filter((choice) => choice.label === record.label);
  if (sameName.length < 2) return record.label;
  if (record.city && sameName.filter((choice) => choice.city === record.city).length === 1) {
    return `${record.label} · ${record.city}`;
  }
  return `${record.label} · Option ${sameName.indexOf(record) + 1}`;
}

export function OntologyChip({
  item,
  href,
  docFetch,
}: {
  item: AnswerSource;
  href: string;
  docFetch?: DocFetch | undefined;
}) {
  const [opened, setOpened] = useState<z.infer<typeof ontologyReadback>["definition"] | "unavailable" | null>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  if (!item.definition || !/^\/api\/engine\/doc\/turns\/[^/]+\/ontology\/[^/]+\/[^/]+\/[^/]+\/[1-9]\d*$/.test(href))
    return <span>{item.label}</span>;
  return (
    <>
      <a
        href={href}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          pending.current?.abort();
          const controller = new AbortController();
          pending.current = controller;
          setOpened(null);
          if (!docFetch) {
            setOpened("unavailable");
            return;
          }
          void docFetch(href, ontologyReadback, { signal: controller.signal }).then(
            ({ definition }) => {
              if (!controller.signal.aborted) setOpened(definition);
            },
            () => {
              if (!controller.signal.aborted) setOpened("unavailable");
            },
          );
        }}
      >
        <Icon path={icons.deal} /> {item.label} · Version {item.definition.version}
      </a>
      {opened && <p role="status">{opened === "unavailable" ? "Source unavailable" : opened.definition}</p>}
    </>
  );
}

export function ReplyExplanation({
  explanation,
  docFetch,
}: {
  explanation: z.infer<typeof whyDocActed>;
  docFetch?: DocFetch | undefined;
}) {
  const { target, evidence, reason, actor_name, confirmed_at, outcome } = explanation;
  const outcomeText =
    outcome.kind === "proposed"
      ? "Awaiting your confirmation"
      : outcome.kind === "existing"
        ? "Opened existing draft"
        : `Draft saved · Version ${outcome.version}`;
  const href = outcome.kind !== "proposed" && outcome.href ? recordHref(outcome.href) : undefined;
  return (
    <details className="doc-chat__why">
      <summary>Why Doc acted</summary>
      <dl>
        <dt>Action</dt>
        <dd>
          {target ? (
            <>
              Prepare a reply to <a href={sourceHref(target)}>{target.label}</a>
            </>
          ) : (
            "Source unavailable"
          )}
        </dd>
        <dt>Records used</dt>
        <dd>
          {evidence.length ? (
            <Sources sources={evidence} matches={false} comparisonPicks={undefined} docFetch={docFetch} />
          ) : (
            "Source unavailable"
          )}
        </dd>
        {reason && (
          <>
            <dt>Doc’s reason</dt>
            <dd>{reason}</dd>
          </>
        )}
        {confirmed_at && (
          <>
            <dt>Confirmed by</dt>
            <dd>
              {actor_name ?? "You"} ·{" "}
              <time dateTime={confirmed_at}>
                {chatTimes.older.format(new Date(confirmed_at))} at {chatTimes.today.format(new Date(confirmed_at))}
              </time>
            </dd>
          </>
        )}
        <dt>Outcome</dt>
        <dd>
          {outcome.kind === "proposed" && "Draft proposed · "}
          {outcomeText}
          {href ? (
            <>
              {" "}
              · <a href={href}>Open reply review</a>
            </>
          ) : (
            outcome.kind !== "proposed" && " · Draft unavailable"
          )}
        </dd>
      </dl>
    </details>
  );
}

export function Sources({
  sources,
  matches,
  comparisonPicks,
  docFetch,
}: {
  sources: AnswerSource[];
  matches: boolean;
  comparisonPicks: ComparisonPicks | undefined;
  docFetch?: DocFetch | undefined;
}) {
  if (sources.length === 0) return null;
  const compared = sources.filter(({ ref }) =>
    comparisonPicks?.some((pick) => pick.kind === ref.kind && pick.id === ref.id),
  );
  return (
    <ul
      className={matches ? "doc-chat__sources doc-chat__sources--matches" : "doc-chat__sources"}
      aria-label={matches ? "Matches" : "Sources"}
    >
      {sources.map((item) => {
        const { ref, href } = item;
        const path = sourceHref(item);
        const chip = (
          <>
            <Icon path={sourceIcon[ref.kind]} />
            {!matches && compared.includes(item)
              ? recordChoiceLabel(item, compared)
              : sourceLabel(item, matches ? sources : null)}
          </>
        );
        return (
          <li key={`${ref.kind}:${ref.id}${href}`}>
            {path && ref.kind === "ontology" ? (
              <OntologyChip item={item} href={path} docFetch={docFetch} />
            ) : path ? (
              <a
                href={path}
                style={ref.kind === "meeting" ? { minBlockSize: 44, minInlineSize: 44 } : undefined}
                {...(ref.kind === "territory_radar_item" && { target: "_blank", rel: "noopener noreferrer" })}
              >
                {chip}
              </a>
            ) : (
              <span>{chip}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function WaitingQuestion({
  turn,
  editable,
  busy,
  onEdit,
  onRemove,
}: {
  turn: Turn;
  editable: boolean;
  busy: boolean;
  onEdit: (question: string) => Promise<boolean | undefined>;
  onRemove: () => void;
}) {
  const [question, setQuestion] = useState<string | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const restoreFocus = useRef(false);
  const editing = question !== null;

  useLayoutEffect(() => {
    if (editing) editor.current?.focus();
    else if (restoreFocus.current) editButton.current?.focus();
  }, [editing]);

  return (
    <>
      {question === null ? (
        <p className="doc-chat__question">{turn.question}</p>
      ) : (
        <form
          className="doc-chat__waiting-edit"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!busy && validQuestion(question) && (await onEdit(question))) setQuestion(null);
          }}
        >
          <label>
            Waiting question
            <textarea
              ref={editor}
              rows={3}
              value={question}
              readOnly={busy}
              onChange={(event) => setQuestion(event.target.value)}
            />
          </label>
          <div className="doc-chat__waiting-actions">
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={busy}
              onClick={() => setQuestion(null)}
            >
              Cancel
            </button>
            <button type="submit" className="v2-btn v2-btn--secondary" disabled={busy || !validQuestion(question)}>
              Save
            </button>
          </div>
        </form>
      )}
      <div className="doc-chat__waiting-actions">
        <p className="doc-chat__status">Sends when Doc finishes</p>
        {!editing && (
          <>
            {editable && (
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                ref={editButton}
                disabled={busy}
                onClick={() => {
                  restoreFocus.current = true;
                  setQuestion(turn.question);
                }}
              >
                Edit
              </button>
            )}
            <button type="button" className="v2-btn v2-btn--secondary" disabled={busy} onClick={onRemove}>
              Remove
            </button>
          </>
        )}
      </div>
    </>
  );
}

export function isActiveTurn(turn: Turn) {
  return turn.state === "queued" || turn.state === "working";
}

export function isPendingTurn(turn: Turn) {
  return isActiveTurn(turn) || turn.state === "waiting";
}

export function creditedModel(turn: Turn, compared: boolean) {
  const model = turn.answered_model;
  if (model) return [providerNames[model.provider], model.model].filter(Boolean).join(" · ");
  if (turn.answered_by === "backup") return "backup";
  const provider = docProvider.safeParse(turn.answered_by).data;
  return provider && (provider !== "claude" || compared) ? providerNames[provider] : null;
}

export function currentTurn(turns: Turn[]) {
  const latest = turns.at(-1);
  const current = latest?.state === "waiting" ? turns.at(-2) : latest;
  return current && isActiveTurn(current) ? current : undefined;
}

export function TurnStatus({
  turn,
  withQuestionFiles,
  onResend,
  busy,
  resendLabel = "Retry",
}: {
  turn: Turn;
  withQuestionFiles: boolean;
  onResend?: (() => void) | undefined;
  busy: boolean;
  resendLabel?: string;
}) {
  if (turn.state === "cancelled") return <p className="doc-chat__status">Stopped</p>;
  if (turn.state === "failed")
    return (
      <p className="doc-chat__status" data-tone="failed">
        {withQuestionFiles
          ? "Doc couldn’t finish this question. Attach the files again and send a new question."
          : turn.failure_reason?.trim() || "Doc couldn’t answer."}
        {onResend && (
          <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={onResend}>
            {resendLabel}
          </button>
        )}
      </p>
    );
  const progress = turn.state === "working" ? turn.progress : null;
  if (progress?.text)
    return (
      <p className="doc-chat__reply" aria-live="off">
        {progress.text}
      </p>
    );
  if (turn.waiting_reason) return <p className="doc-chat__status">{turn.waiting_reason}</p>;
  return (
    <p className="doc-chat__status" data-tone="working" aria-live="off">
      <Icon path={icons.spinner} />
      {progress?.step ||
        (turn.context?.kind === "deal" && "workflow" in turn.context
          ? "Checking your deal records…"
          : "Doc is working")}{" "}
      · <WorkingElapsed from={turn.created_at} />
    </p>
  );
}

export function MacStatus({ status: link }: { status: DocLink }) {
  const { status, backend, resetsAt } = link;
  return (
    <p
      className={status === "ready" && !link.reason ? "doc-chat__mac sr-only" : "doc-chat__mac"}
      data-ready={status === "ready" || undefined}
    >
      <span>
        {link.reason ?? docLinkMessage(status, backend, resetsAt)}
        {status === "not_set_up" && (
          <>
            {" "}
            <a href="/settings">Set up in Settings</a>
          </>
        )}
      </span>
    </p>
  );
}

export function AnswerTableBlock({ table }: { table: AnswerTable }) {
  return (
    <div className="doc-chat__table-block">
      <CopyButton label="Copy table" clip={() => answerTableClip(table)} />
      <div
        className="doc-chat__table-scroll"
        ref={(node) => {
          if (node) node.tabIndex = 0;
        }}
      >
        <table className="doc-chat__table">
          <thead>
            <tr>
              {table.head.map((cell) => (
                <th scope="col" key={cell.key}>
                  {cell.text}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.body.map(({ key, cells }) => (
              <tr key={key}>
                {cells.map((cell) => (
                  <td key={cell.key}>{cell.text}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function DocReply({
  text,
  sources = [],
  turnId,
}: {
  text: string | null;
  sources?: readonly { href?: string | null }[];
  turnId?: string;
}) {
  const rendered = useRef<HTMLDivElement>(null);
  const links = sourceLinks(sources);
  const answer =
    text === null ? null : (
      <div className="doc-chat__answer" ref={rendered}>
        {answerBlocks(text).map(({ key, block, table }) =>
          table ? (
            <AnswerTableBlock key={key} table={table} />
          ) : (
            <DocMarkdown key={key} text={block} allowedExternalUrls={links} />
          ),
        )}
      </div>
    );
  return turnId ? (
    <div className="doc-chat__speech">
      <div className="doc-chat__speaker-row">
        <p className="doc-chat__speaker" data-speaker="doc">
          Doc
        </p>
        {text && <CopyButton label="Copy answer" clip={() => answerClip(text, rendered.current, links)} />}
        {text && <MistakeButton turn={turnId} />}
      </div>
      {answer}
    </div>
  ) : (
    answer
  );
}

export function SharedTurns({
  copy,
  preview = false,
  docFetch,
}: {
  copy: SharedCopy;
  preview?: boolean;
  docFetch?: DocFetch | undefined;
}) {
  const withheld = copy.withheld_turn_count;
  return (
    <>
      {(preview || withheld > 0) && (
        <p className="doc-chat__note">
          {withheld} {withheld === 1 ? "turn" : "turns"} withheld.
        </p>
      )}
      {copy.turns.length === 0 ? (
        <p>No turns are available in this copy.</p>
      ) : (
        <ol className="doc-chat__turns">
          {copy.turns.map((turn) => (
            <li key={turn.id}>
              <p className="doc-chat__question">{turn.question}</p>
              <DocReply text={turn.answer.text} sources={turn.answer.sources} />
              <Sources
                sources={turn.answer.sources}
                matches={turn.answer.kind === "clarification"}
                comparisonPicks={undefined}
                docFetch={docFetch}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
