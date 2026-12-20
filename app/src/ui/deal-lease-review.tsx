import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { versionsExistingLease } from "../../../shared/lease-review.ts";
import type { DealDocumentUploadProps } from "./deal-document-upload";
import { CalendarProposals, ExecutionDraft, LeaseComparison } from "./deal-lease-review-comparison.tsx";
import {
  attestable,
  calendarPreview,
  candidateResponse,
  dateLabel,
  dealResponse,
  extractedValue,
  incompleteText,
  type LeaseAttempt,
  type LeaseCandidateRead,
  type LeaseDeal,
  type LeaseDraft,
  type LeaseField,
  type LeaseReceipt,
  leaseAttempt,
  leaseCommand,
  leaseDraft,
  leaseReceipt,
  optionLabels,
  reviewEligible,
  type SaveRefusal,
  saveRefusal,
  termFields,
  termKeys,
} from "./deal-lease-review-data.ts";
import { reportAppFailure } from "./failure-report.ts";

type ReviewDocument = DealDocumentUploadProps["documents"][number];
type ReviewInput = Pick<DealDocumentUploadProps, "request" | "dealId"> & { file: ReviewDocument };
type Loaded = { read: LeaseCandidateRead; deal: LeaseDeal; signal: AbortSignal };
type LoadState = { kind: "loading" | "missing" | "unavailable" } | ({ kind: "ready" } & Loaded);
type Conflict = Extract<SaveRefusal, { error: "version_conflict" }>;
type Reload = { reloading: boolean; reloadFailed?: boolean };
type SaveState =
  | { kind: "editing" | "saving" | "changed" }
  | { kind: "error"; message: string }
  | ({ kind: "conflict"; latest: Conflict["current_version"] } & Reload)
  | ({ kind: "property" } & Reload);

const dealPath = (dealId: string) => `/api/engine/deals/${encodeURIComponent(dealId)}`;
const unavailable = "Could not confirm the lease save. Try again.";

function requestFailure(response: Response) {
  return Object.assign(Error("Lease request failed"), { status: response.status });
}

async function readDeal({ request, dealId }: ReviewInput, signal: AbortSignal) {
  const response = await request(dealPath(dealId), { signal });
  if (!response.ok) throw requestFailure(response);
  const deal = dealResponse.parse(await response.json());
  if (deal.deal_id !== dealId) throw Error("Lease review deal did not match");
  return deal;
}

async function readCandidate({ request, dealId, file }: ReviewInput, signal: AbortSignal) {
  const response = await request(`${dealPath(dealId)}/documents/${encodeURIComponent(file.id)}/lease-candidate`, {
    signal,
  });
  if (response.status === 404) return null;
  if (!response.ok) throw requestFailure(response);
  const read = candidateResponse.parse(await response.json());
  if (read.document_id !== file.id || read.candidate.document_id !== file.id)
    throw Error("Lease review document did not match");
  return read;
}

async function sendLease({ request, dealId }: ReviewInput, attempt: LeaseAttempt, signal: AbortSignal) {
  const response = await request(`${dealPath(dealId)}/leases`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: attempt.body,
    signal,
  });
  if (response.ok) return { receipt: leaseReceipt.parse(await response.json()) };
  if (response.status !== 409 && response.status !== 422) throw requestFailure(response);
  const refusal = saveRefusal.safeParse(await response.json());
  if (!refusal.success) throw requestFailure(response);
  return { refusal: refusal.data };
}

function citationText({ page, start, end, method }: Extract<LeaseField, { status: "found" }>["citations"][number]) {
  return `Page ${page + 1}, offsets ${start}–${end} (${method === "pdf_text" ? "PDF text" : "structured extraction"})`;
}

function Evidence({ id, field, date = false }: { id?: string; field: LeaseField; date?: boolean }) {
  if (field.status === "missing")
    return (
      <p id={id} data-lease-evidence="missing">
        Missing from extraction
      </p>
    );
  const conflicted = field.status === "contradictory";
  const values = conflicted ? field.values : [field];
  return (
    <div id={id} data-lease-evidence={field.status}>
      {conflicted && <strong>Contradictory readings</strong>}
      {values.map(({ value, citations }) => (
        <p key={value}>
          <span>{date ? dateLabel(value) : value}</span>
          {citations.length > 0 && (
            <>
              {" · "}
              <span>{[...new Set(citations.map(citationText))].join(" · ")}</span>
            </>
          )}
        </p>
      ))}
    </div>
  );
}

function PremisesPicker({
  read,
  deal,
  draft,
  choices,
  refusal,
  reload,
  onChange,
}: Pick<Loaded, "read" | "deal"> & {
  draft: LeaseDraft;
  choices: string[] | undefined;
  refusal: Extract<SaveState, { kind: "property" }> | undefined;
  reload(): void;
  onChange(draft: LeaseDraft): void;
}) {
  const picker = useRef<HTMLSelectElement>(null);
  const fieldId = useId();
  const refused = Boolean(refusal);
  useEffect(() => {
    if (refused) picker.current?.focus();
  }, [refused]);
  const { candidate, target } = read;
  // A saved lease's suite label names its saved suite; the file's own label stays in the evidence.
  const fileSuite = (read.observed ?? candidate).terms.suite_label;
  const resolved = target.status === "resolved" ? target : undefined;
  const properties = choices ? deal.properties.filter(({ id }) => choices.includes(id)) : deal.properties;
  const selected = properties.some(({ id }) => id === draft.propertyId) ? draft.propertyId : "";
  const hasSuite = candidate.terms.suite_label.status !== "missing";
  const knownSuite = resolved?.property_id === selected && !!resolved.suite_ids.length;
  return (
    <fieldset className="lease-review-section" aria-invalid={refusal ? true : undefined}>
      <legend>Premises</legend>
      {refusal && <p role="alert">Confirm the property and suite for this lease. Your edits are still here.</p>}
      {!refusal && !resolved && <p>Confirm the property and suite for this lease.</p>}
      {refusal && choices && properties.length < choices.length && (
        <div>
          {refusal.reloadFailed && <p role="status">Could not reload the deal properties.</p>}
          <button className="btn" type="button" onClick={reload}>
            {refusal.reloading ? "Reloading…" : "Reload deal properties"}
          </button>
        </div>
      )}
      <div className="lease-review-field">
        <label htmlFor={`${fieldId}-property`}>Property</label>
        <select
          id={`${fieldId}-property`}
          ref={picker}
          required
          value={selected}
          aria-invalid={refusal ? true : undefined}
          onChange={(event) => {
            const propertyId = event.target.value;
            onChange({
              ...draft,
              propertyId,
              suiteIds: propertyId === resolved?.property_id ? resolved.suite_ids : null,
            });
          }}
        >
          <option value="">Choose a deal property</option>
          {properties.map(({ id, name, address }) => (
            <option key={id} value={id}>
              {name && name !== address ? `${name} · ${address}` : address}
            </option>
          ))}
        </select>
      </div>
      {!properties.length && <p>No eligible property is listed on this deal.</p>}
      <div className="lease-review-field">
        <span>Extracted address</span>
        <Evidence field={candidate.terms.premises_address} />
      </div>
      <div className="lease-review-field">
        <span>Extracted suite</span>
        <Evidence field={fileSuite} />
      </div>
      {knownSuite && (
        <label className="lease-review-option">
          <input
            type="checkbox"
            checked={Boolean(draft.suiteIds?.length)}
            disabled={versionsExistingLease(candidate.document_type)}
            onChange={(event) => onChange({ ...draft, suiteIds: event.target.checked ? resolved.suite_ids : [] })}
          />
          Link suite {extractedValue(candidate.terms.suite_label) || "from the saved lease"}
        </label>
      )}
      {selected && hasSuite && !knownSuite && (
        <div className="lease-review-field">
          <label htmlFor={`${fieldId}-suite`}>Suite</label>
          <select
            id={`${fieldId}-suite`}
            required
            value={draft.suiteIds ? "unlinked" : ""}
            onChange={(event) => onChange({ ...draft, suiteIds: event.target.value ? [] : null })}
          >
            <option value="">Suite choices unavailable</option>
            <option value="unlinked">Save without a linked suite</option>
          </select>
        </div>
      )}
    </fieldset>
  );
}

// A saved value shows as saved, with what the current file says beside it.
function FieldSource({
  id,
  field,
  observed,
  date = false,
}: {
  id: string;
  field: LeaseField;
  observed: LeaseField | undefined;
  date?: boolean;
}) {
  if (!observed) return <Evidence id={id} field={field} date={date} />;
  const saved = extractedValue(field);
  return (
    <div id={id} data-lease-source="saved">
      <p>Saved value: {saved ? (date ? dateLabel(saved) : saved) : "empty"}</p>
      <span className="lease-review-muted">In the file</span>
      <Evidence field={observed} date={date} />
    </div>
  );
}

type ReviewOption = LeaseCandidateRead["candidate"]["options"][number];
const missing = { status: "missing" } as const;

function OptionWindow({ option }: { option: ReviewOption }) {
  const fields = [
    ["Option window opens", option.window_opens_on, true],
    ["Option window closes", option.window_closes_on, true],
    ["Notice method · Days before expiration", option.notice_days_before_expiration, false],
  ] as const;
  return fields.map(
    ([label, field, date]) =>
      field &&
      field.status !== "missing" && (
        <div className="lease-review-field" key={label}>
          <span>{label}</span>
          <Evidence field={field} date={date} />
        </div>
      ),
  );
}

function ObservedOption({ option }: { option: ReviewOption }) {
  return (
    <fieldset className="lease-review-section" data-lease-source="observed">
      <legend>Option {option.number} in the file</legend>
      <p className="lease-review-muted">The saved lease does not include this option.</p>
      <Evidence field={option.kind} />
      <Evidence field={option.notice_on} date />
      <Evidence field={option.terms} />
      <OptionWindow option={option} />
    </fieldset>
  );
}

function LeaseOption({
  source,
  observed,
  draft,
  onChange,
}: {
  source: ReviewOption | undefined;
  observed: ReviewOption | undefined;
  draft: LeaseDraft["options"][number];
  onChange(next: LeaseDraft["options"][number]): void;
}) {
  const saved = observed !== undefined;
  const window = observed ?? source;
  const fieldId = useId();
  return (
    <fieldset className="lease-review-section">
      <legend>Option {draft.number}</legend>
      <label className="lease-review-option">
        <input
          type="checkbox"
          disabled={source === undefined}
          checked={draft.omitted}
          onChange={(event) => onChange({ ...draft, omitted: event.target.checked })}
        />
        Omit this option
      </label>
      <div className="lease-review-grid">
        <div className="lease-review-field">
          <label htmlFor={`${fieldId}-kind`}>Option type</label>
          <select
            id={`${fieldId}-kind`}
            aria-describedby={`${fieldId}-kind-source`}
            disabled={draft.omitted}
            required
            value={draft.kind}
            onChange={(event) => onChange({ ...draft, kind: event.target.value })}
          >
            <option value="">Choose an option type</option>
            {Object.entries(optionLabels).map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
          <FieldSource
            id={`${fieldId}-kind-source`}
            field={source?.kind ?? missing}
            observed={saved ? observed.kind : undefined}
          />
        </div>
        <div className="lease-review-field">
          <label htmlFor={`${fieldId}-notice`}>Notice date</label>
          <input
            id={`${fieldId}-notice`}
            aria-describedby={`${fieldId}-notice-source`}
            type="date"
            disabled={draft.omitted}
            required
            value={draft.notice_on}
            onChange={(event) => onChange({ ...draft, notice_on: event.target.value })}
          />
          <FieldSource
            id={`${fieldId}-notice-source`}
            field={source?.notice_on ?? missing}
            observed={saved ? observed.notice_on : undefined}
            date
          />
        </div>
      </div>
      <div className="lease-review-field">
        <label htmlFor={`${fieldId}-terms`}>Option terms</label>
        <textarea
          id={`${fieldId}-terms`}
          aria-describedby={`${fieldId}-terms-source`}
          disabled={draft.omitted}
          required
          value={draft.terms}
          rows={2}
          onChange={(event) => onChange({ ...draft, terms: event.target.value })}
        />
        <FieldSource
          id={`${fieldId}-terms-source`}
          field={source?.terms ?? missing}
          observed={saved ? observed.terms : undefined}
        />
      </div>
      {window && <OptionWindow option={window} />}
    </fieldset>
  );
}

function LeaseTerm({
  name,
  value,
  source,
  observed,
  locked,
  onChange,
}: {
  name: keyof typeof termFields;
  value: string;
  source: LeaseField;
  observed: LeaseField | undefined;
  locked: boolean;
  onChange(value: string): void;
}) {
  const id = useId();
  const { label, ...control } = termFields[name];
  return (
    <div className="lease-review-field">
      <label htmlFor={id}>{label}</label>
      <input
        {...control}
        id={id}
        aria-describedby={`${id}-source`}
        value={value}
        readOnly={locked}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldSource id={`${id}-source`} field={source} observed={observed} date={control.type === "date"} />
    </div>
  );
}

function LeasePredecessor({ lease }: Pick<LeaseDeal, "lease">) {
  if (!lease) return <p>This will be the first saved lease version.</p>;
  return (
    <div>
      <p>
        Save after version {lease.version} · {lease.evidence_ref}
      </p>
      <p className="lease-review-muted">
        {lease.commencement_on && `Starts ${dateLabel(lease.commencement_on)} · `}
        Ends {dateLabel(lease.expiration_on)}
      </p>
    </div>
  );
}

function refusalState(refusal: SaveRefusal): SaveState {
  switch (refusal.error) {
    case "version_conflict":
      return { kind: "conflict", latest: refusal.current_version, reloading: false };
    case "property_unresolved":
      return { kind: "property", reloading: false };
    case "target_changed":
      return { kind: "changed" };
    case "document_not_executed":
      return {
        kind: "error",
        message: "This file needs both signatures and an execution date before it can be saved.",
      };
    case "document_not_lease":
      return { kind: "error", message: "The extraction did not identify this file as a lease." };
    case "invalid_field_value":
      if (refusal.fields?.includes("suite_ids"))
        return { kind: "error", message: "The file must cover the same property and suites as the saved lease." };
      if (refusal.fields?.includes("terms.commencement_on"))
        return {
          kind: "error",
          message: "Use the signed commencement date or a new date supported by signed evidence.",
        };
      return { kind: "error", message: "Check the lease dates, amounts and options, then try again." };
  }
}

// A projected read reloads its saved terms with the base, so the next save cannot repost stale terms.
function ConflictAlert({
  alert,
  conflict,
  projected,
  reload,
  reopen,
}: {
  alert: RefObject<HTMLDivElement | null>;
  conflict: Extract<SaveState, { kind: "conflict" }>;
  projected: boolean;
  reload(): void;
  reopen(): void;
}) {
  return (
    <div ref={alert} tabIndex={-1} role="alert" className="lease-review-warning">
      <p>
        {conflict.latest === null ? "The saved lease changed." : `Version ${conflict.latest} is now current.`}{" "}
        {projected
          ? "Reload the current lease to review its saved terms before saving."
          : "Reload the current lease before saving. Your edits are still here."}
      </p>
      {conflict.reloadFailed && <p>Could not reload the current lease. Try again.</p>}
      <button className="btn" type="button" disabled={conflict.reloading} onClick={projected ? reopen : reload}>
        {conflict.reloading ? "Reloading…" : "Reload current lease"}
      </button>
    </div>
  );
}

const issueMessages: Record<string, string> = {
  lease_suite_mismatch: "The file must cover the same property and suites as the saved lease.",
  prior_terms_changed: "Check changes against the saved lease.",
  negotiated_terms_changed: "Check differences from the accepted offer.",
  document_draft: "This file is marked as a draft.",
  commencement_estimated: "The file gives an estimated commencement. Verify the signed date.",
  rent_start_calculation_conflict: "The fixed and delivery-based rent start readings disagree.",
  rent_start_anchor_missing: "A delivery date is needed to calculate rent start.",
  option_notice_calculation_conflict: "The fixed and calculated option notice readings disagree.",
  option_notice_anchor_missing: "An expiration date is needed to calculate the option notice.",
  option_window_conflict: "Check the option window and notice date.",
  extraction_missing: "No readable extraction is available. Review the original file.",
};

function LeaseReviewAlerts({ read, attested }: { read: LeaseCandidateRead; attested: boolean }) {
  const problems = (read.observed ?? read.candidate).problems;
  const messages = [...problems, ...read.review_issues].flatMap((issue) => issueMessages[issue] ?? []);
  if (problems.some((issue) => issue.endsWith("_contradictory")))
    messages.push("Contradictory lease readings need partner review.");
  if (problems.some((issue) => issue.endsWith("_invalid"))) messages.push("Some extracted values need a source check.");
  if (read.commencement_locked && !attested)
    messages.push(`The signed or confirmed commencement of ${dateLabel(read.commencement_locked)} stays in place.`);
  if (!messages.length) return null;
  return (
    <div role="note" className="lease-review-warning">
      {messages.map((message) => (
        <p key={message}>{message}</p>
      ))}
    </div>
  );
}

function LeaseReviewIntro({
  read,
  deal,
  editable,
  attested,
  onAttest,
}: Pick<Loaded, "read" | "deal"> & { editable: boolean; attested: boolean; onAttest(attested: boolean): void }) {
  return (
    <>
      {incompleteText(read) && (
        <p role="alert" className="lease-review-warning">
          {read.coverage === "partial"
            ? "Some pages of this file have no readable text, so the reader could not confirm a signed lease."
            : "No readable text is available. Check the original file for scans or missing pages."}
        </p>
      )}
      {attestable(read) &&
        !incompleteText(read) &&
        (read.candidate.document_type === "estoppel" ? (
          <p>Compare this estoppel with the saved lease.</p>
        ) : (
          <p>The reader could not find a lease with both signatures and an execution date.</p>
        ))}
      {attestable(read) && (
        <label className="lease-review-option">
          <input type="checkbox" checked={attested} onChange={(event) => onAttest(event.target.checked)} />
          Confirm this filed document is the executed lease
        </label>
      )}
      {editable && read.prior === undefined && <LeasePredecessor lease={deal.lease} />}
    </>
  );
}

function AdditionalLeaseDates({ terms: fileTerms }: { terms: LeaseCandidateRead["candidate"]["terms"] }) {
  return (
    <>
      {fileTerms.delivery_on && fileTerms.delivery_on.status !== "missing" && (
        <div className="lease-review-field">
          <strong>Possession / delivery</strong>
          <Evidence field={fileTerms.delivery_on} date />
        </div>
      )}
      {fileTerms.commencement_estimate_on && fileTerms.commencement_estimate_on.status !== "missing" && (
        <div className="lease-review-field">
          <strong>Estimated commencement</strong>
          <Evidence field={fileTerms.commencement_estimate_on} date />
        </div>
      )}
    </>
  );
}

function LeaseReviewForm({
  input,
  loaded,
  onSaved,
  reopen,
}: {
  input: ReviewInput;
  loaded: Loaded;
  onSaved(receipt: LeaseReceipt): void;
  reopen(): void;
}) {
  const { read, signal } = loaded;
  const [deal, setDeal] = useState(loaded.deal);
  const [choices, setChoices] = useState(
    read.target.status === "property_unresolved" ? read.target.choices : undefined,
  );
  const [draft, setDraft] = useState(() => leaseDraft(read));
  const [base, setBase] = useState(() =>
    read.base_version === undefined ? (loaded.deal.lease?.version ?? null) : read.base_version,
  );
  const [save, setSave] = useState<SaveState>({ kind: "editing" });
  const [attested, setAttested] = useState(false);
  const attempt = useRef<LeaseAttempt | null>(null);
  const alert = useRef<HTMLDivElement>(null);
  const editable = reviewEligible(read) || attested;
  const busy = save.kind === "saving" || ("reloading" in save && save.reloading);
  const blocked = save.kind === "conflict" || save.kind === "changed";
  const observed = read.observed;
  const fileTerms = (observed ?? read.candidate).terms;
  const calendar = calendarPreview(read.prior, draft);
  const supplemental = versionsExistingLease(read.candidate.document_type);

  useEffect(() => {
    if (save.kind === "conflict" || save.kind === "changed" || save.kind === "error") alert.current?.focus();
  }, [save.kind]);

  function attest(confirmed: boolean) {
    setAttested(confirmed);
    const lockedOn = read.commencement_locked;
    if (!confirmed && lockedOn)
      setDraft((current) => ({ ...current, terms: { ...current.terms, commencement_on: lockedOn } }));
  }

  async function reloadDeal() {
    if (!("reloading" in save) || save.reloading) return;
    setSave({ ...save, reloading: true });
    try {
      const current = await readDeal(input, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
      if (signal.aborted) return;
      if (save.kind === "property") {
        setDeal((previous) => ({ ...previous, properties: current.properties }));
        setSave({ ...save, reloading: false, reloadFailed: false });
        return;
      }
      if (save.latest !== null && (current.lease?.version ?? 0) < save.latest)
        throw Error("Lease version has not refreshed");
      setDeal(current);
      setBase(current.lease?.version ?? null);
      setSave({ kind: "editing" });
    } catch (error) {
      if (signal.aborted) return;
      reportAppFailure("Could not reload the deal for lease review.", error);
      setSave({ ...save, reloading: false, reloadFailed: true });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || busy || blocked) return;
    const prepared = leaseCommand(draft, base, input.file.id, read.extraction_id, attested);
    if ("error" in prepared) {
      setSave({ kind: "error", message: prepared.error });
      return;
    }
    attempt.current = leaseAttempt(prepared.command, attempt.current);
    setSave({ kind: "saving" });
    void persist(attempt.current);
  }

  async function persist(command: LeaseAttempt) {
    try {
      const result = await sendLease(input, command, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
      if (signal.aborted) return;
      if (result.receipt) {
        onSaved(result.receipt);
        return;
      }
      if (result.refusal.error === "property_unresolved") setChoices(result.refusal.choices);
      setSave(refusalState(result.refusal));
    } catch (error) {
      if (signal.aborted) return;
      reportAppFailure("Could not save the signed lease.", error);
      setSave({ kind: "error", message: unavailable });
    }
  }

  return (
    <form className="lease-review-form" onSubmit={submit}>
      <div className="lease-review-body">
        <LeaseReviewIntro read={read} deal={deal} editable={editable} attested={attested} onAttest={attest} />
        <LeaseReviewAlerts read={read} attested={attested} />
        <LeaseComparison read={read} draft={draft} />
        {observed && (
          <p data-lease-saved>
            Showing the saved lease for this file. What the current file says is shown under each field.
          </p>
        )}
        {save.kind === "changed" && (
          <div ref={alert} tabIndex={-1} role="alert" className="lease-review-warning">
            <p>This file was read again after you opened the review. Reload it to review the current text.</p>
            <button className="btn" type="button" onClick={reopen}>
              Reload lease review
            </button>
          </div>
        )}
        {save.kind === "conflict" && (
          <ConflictAlert
            alert={alert}
            conflict={save}
            projected={read.base_version !== undefined}
            reload={() => void reloadDeal()}
            reopen={reopen}
          />
        )}
        <fieldset className="lease-review-fields" disabled={!editable || busy}>
          <PremisesPicker
            read={read}
            deal={deal}
            draft={draft}
            choices={choices}
            refusal={save.kind === "property" ? save : undefined}
            reload={() => void reloadDeal()}
            onChange={setDraft}
          />
          <fieldset className="lease-review-section">
            <legend>Lease terms</legend>
            <div className="lease-review-grid">
              {termKeys.map((name) => (
                <LeaseTerm
                  key={name}
                  name={name}
                  value={draft.terms[name]}
                  source={read.candidate.terms[name]}
                  observed={observed?.terms[name]}
                  locked={name === "commencement_on" && Boolean(read.commencement_locked) && !attested}
                  onChange={(value) =>
                    setDraft((current) => ({ ...current, terms: { ...current.terms, [name]: value } }))
                  }
                />
              ))}
            </div>
            <AdditionalLeaseDates terms={fileTerms} />
          </fieldset>
          {draft.options.map((option) => {
            const source = read.candidate.options.find(({ number }) => number === option.number);
            return (
              <LeaseOption
                key={option.number}
                source={source}
                observed={
                  observed && {
                    number: option.number,
                    kind: { status: "missing" },
                    notice_on: { status: "missing" },
                    terms: { status: "missing" },
                    ...observed.options.find(({ number }) => number === option.number),
                  }
                }
                draft={option}
                onChange={(next) =>
                  setDraft((current) => ({
                    ...current,
                    options: current.options.map((row) => (row.number === next.number ? next : row)),
                  }))
                }
              />
            );
          })}
          {observed?.options
            .filter(({ number }) => !read.candidate.options.some((saved) => saved.number === number))
            .map((option) => (
              <ObservedOption key={option.number} option={option} />
            ))}
        </fieldset>
        {editable && calendar.length > 0 && (
          <>
            <CalendarProposals dates={calendar} />
            <ExecutionDraft file={input.file.name} dates={calendar} />
          </>
        )}
      </div>
      {editable && (
        <footer>
          {save.kind === "error" && (
            <div role="alert" ref={alert} tabIndex={-1} className="lease-review-warning">
              {save.message}
            </div>
          )}
          <button className="btn btn-primary" type="submit" disabled={busy || blocked}>
            {save.kind === "saving" ? "Saving…" : supplemental ? "Save lease update" : "Save signed lease"}
          </button>
        </footer>
      )}
    </form>
  );
}

function ReviewDialog({
  input,
  close,
  onSaved,
}: {
  input: ReviewInput;
  close(): void;
  onSaved(receipt: LeaseReceipt): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [readNumber, startRead] = useState(0);
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const { request, dealId, file } = input;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (readNumber > 0) setLoad({ kind: "loading" });
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const source = { request, dealId, file };
    async function loadReview() {
      try {
        const read = await readCandidate(source, signal);
        if (!read) {
          if (!controller.signal.aborted) setLoad({ kind: "missing" });
          return;
        }
        signal.throwIfAborted();
        const deal = await readDeal(source, signal);
        if (!controller.signal.aborted) setLoad({ kind: "ready", read, deal, signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) return;
        reportAppFailure("Could not load the lease review.", error);
        setLoad({ kind: "unavailable" });
      }
    }
    void loadReview();
    return () => controller.abort();
  }, [dealId, file, readNumber, request]);

  return (
    <dialog className="dialog lease-review-dialog" ref={dialog} aria-labelledby={heading} onClose={close}>
      <header>
        <div>
          <h2 id={heading}>Review lease terms</h2>
          <p className="dialog-context">
            {file.name} · Version {file.version}
          </p>
        </div>
        <button className="btn btn-quiet" type="button" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </header>
      {load.kind === "ready" ? (
        <LeaseReviewForm input={input} loaded={load} onSaved={onSaved} reopen={() => startRead((count) => count + 1)} />
      ) : (
        <div className="lease-review-body" role="status">
          {load.kind === "loading" && <p>Loading extracted lease terms…</p>}
          {load.kind === "missing" && <p>No extracted lease terms are available for this file.</p>}
          {load.kind === "unavailable" && (
            <div>
              <p>Could not load the extracted lease terms.</p>
              <button className="btn" type="button" onClick={() => startRead((count) => count + 1)}>
                Retry lease review
              </button>
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}

const dateNames = new Map([
  ["lease_commencement", "Lease commencement"],
  ["lease_end", "Lease expiration"],
  ["rent_start", "Rent start"],
  ["option_notice", "Option notice"],
]);

function LeaseSaved({ receipt }: { receipt: LeaseReceipt }) {
  const summary = useRef<HTMLElement>(null);
  useEffect(() => summary.current?.focus({ preventScroll: true }), []);
  const dates = new Map<string, { kind: string; due_on: string; count: number }>();
  for (const { kind, due_on } of receipt.proposed) {
    const key = `${kind}:${due_on}`;
    dates.set(key, { kind, due_on, count: (dates.get(key)?.count ?? 0) + 1 });
  }
  return (
    <section aria-label="Lease saved" className="lease-saved" tabIndex={-1} ref={summary} role="status">
      <strong>Lease version {receipt.version} saved</strong>
      {dates.size > 0 ? (
        <>
          <span>Proposed critical dates</span>
          <dl>
            {[...dates].map(([key, { kind, due_on, count }]) => (
              <div key={key}>
                <dt>
                  {dateNames.get(kind) ?? "Critical date"}
                  {count > 1 && ` (${count})`}
                </dt>
                <dd>
                  <time dateTime={due_on}>{dateLabel(due_on)}</time>
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <span>No new critical dates proposed</span>
      )}
    </section>
  );
}

function isReviewDocument(file: ReviewDocument) {
  return (
    file.kind === "lease" ||
    file.kind === "amendment" ||
    file.kind === "commencement_letter" ||
    file.kind === "estoppel" ||
    ((file.kind === null || file.kind === "other") && file.content_type === "application/pdf")
  );
}

export function DealLeaseReview({ dealId, documents, request, refreshDocuments }: DealDocumentUploadProps) {
  const [selection, setSelection] = useState("");
  const [opened, setOpened] = useState<ReviewDocument | null>(null);
  const [receipt, setReceipt] = useState<LeaseReceipt | null>(null);
  const [active, setActive] = useState(true);
  const eligible = documents.filter(isReviewDocument);
  const file = eligible.find(({ id }) => id === selection) ?? eligible[0];
  const reviewed = opened && eligible.some(({ id }) => id === opened.id) ? opened : null;

  useEffect(() => {
    const retire = () => {
      setActive(false);
      setOpened(null);
      setReceipt(null);
    };
    window.addEventListener("doctorcre-session-invalidated", retire);
    return () => window.removeEventListener("doctorcre-session-invalidated", retire);
  }, []);

  async function refreshAfterSave() {
    try {
      await refreshDocuments();
    } catch (error) {
      reportAppFailure("Could not refresh the deal after saving the lease.", error);
    }
  }

  if (!active) return null;
  return (
    <>
      {receipt && <LeaseSaved key={receipt.lease_version_id} receipt={receipt} />}
      {file && (
        <div className="deal-lease-launch">
          {documents.length > 1 && (
            <select aria-label="Lease document" value={file.id} onChange={(event) => setSelection(event.target.value)}>
              {eligible.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.name} · Version {doc.version}
                </option>
              ))}
            </select>
          )}
          <button className="btn" type="button" onClick={() => setOpened(file)}>
            Review lease terms
          </button>
        </div>
      )}
      {reviewed && (
        <ReviewDialog
          key={reviewed.id}
          input={{ dealId, request, file: reviewed }}
          close={() => setOpened(null)}
          onSaved={(saved) => {
            setReceipt(saved);
            setOpened(null);
            void refreshAfterSave();
          }}
        />
      )}
    </>
  );
}
