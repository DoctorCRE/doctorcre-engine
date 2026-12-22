import { useCallback, useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import {
  type RfpLoiBlocker,
  type RfpLoiKind,
  type RfpLoiPreview,
  type RfpLoiSource,
  type RfpLoiTarget,
  rfpLoiBlockerCodes,
  rfpLoiEconomics,
  rfpLoiKinds,
  rfpLoiReviewComplete,
} from "../../../shared/rfp-loi.ts";
import type { EngineRequestFn } from "./deal-document-text";
import { saveDealEmailDraft } from "./deal-email-draft.ts";
import { createBoundedRoot } from "./error-boundary.tsx";

const target = z.object({
  property_id: z.uuid(),
  property_address: z.string(),
  counterparty_id: z.uuid(),
  counterparty_name: z.string(),
  offers: z.array(z.object({ id: z.uuid(), round: z.int() })),
}) satisfies z.ZodType<RfpLoiTarget>;
const source = z.object({
  item_id: z.uuid(),
  version: z.int(),
  title: z.string(),
  concept: z.string().nullable(),
  text: z.string(),
}) satisfies z.ZodType<RfpLoiSource>;
const email = z.object({ subject: z.string(), body: z.string() });
const recipient = z.object({ name: z.string(), email: z.email() });
const previewResponse = z.object({
  kind: z.enum(rfpLoiKinds),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  branch: z.string().nullable(),
  construction: z.enum(["existing", "new_construction"]).nullable(),
  representation_role: z.string().nullable(),
  client_entity: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  property_address: z.string(),
  counterparty_name: z.string(),
  recipient: recipient.nullable(),
  economics: z.partialRecord(z.enum(Object.keys(rfpLoiEconomics)), z.string()),
  expiry: z.string().nullable(),
  attachments: z.array(z.string()),
  offer_documents: z.array(z.object({ id: z.uuid(), name: z.string() })),
  clauses: z.array(source),
  rules: z.array(source.omit({ text: true })),
  reviews: z.array(z.enum(["partner", "counsel", "construction"])),
  blockers: z.array(z.object({ code: z.enum(rfpLoiBlockerCodes), label: z.string() })),
  email: email.nullable(),
}) satisfies z.ZodType<RfpLoiPreview>;
const targetsResponse = z.object({ targets: z.array(target) });
const releasedEmail = email.extend({ recipient });

const blockerLabels: Record<RfpLoiBlocker["code"], string> = {
  missing_slot: "Missing",
  missing_clause: "Required clause unavailable",
  missing_rule: "Required rule unavailable",
  missing_template: "Template unavailable",
  representation_unconfirmed: "Representation required",
  recipient_on_hold: "Recipient on hold",
};

const reviewLabels = {
  counsel: "Counsel",
  construction: "Construction professional",
};

const noReview = { partner: false, professional: false };

function SourceList({ items }: { items: RfpLoiSource[] }) {
  return (
    <ul>
      {items.map(({ item_id, version, title, concept, text }) => (
        <li key={`${item_id}/${version}/${concept ?? ""}`}>
          <details>
            <summary>
              {title}
              {concept ? ` · ${concept}` : ""} · v{version}
            </summary>
            <p>
              <a href={`/knowledge?item=${item_id}&version=${version}`}>Open knowledge revision</a>
            </p>
            <p style={{ whiteSpace: "pre-wrap" }}>{text}</p>
          </details>
        </li>
      ))}
    </ul>
  );
}

function Preview({ value }: { value: RfpLoiPreview }) {
  return (
    <>
      <dl>
        <dt>Property</dt>
        <dd>{value.property_address}</dd>
        <dt>Client entity</dt>
        <dd>{value.client_entity?.name ?? "Unverified"}</dd>
        <dt>Deal branch</dt>
        <dd>{value.branch?.replaceAll("_", " ") ?? "Unverified"}</dd>
        <dt>Construction</dt>
        <dd>
          {value.construction === "new_construction"
            ? "New construction"
            : value.construction === "existing"
              ? "Existing space"
              : "Unverified"}
        </dd>
        <dt>Representation</dt>
        <dd>{value.representation_role ?? "Unverified"}</dd>
        <dt>Recipient</dt>
        <dd>
          {value.recipient
            ? `${value.recipient.name} <${value.recipient.email}>`
            : `${value.counterparty_name} · no verified work email`}
        </dd>
        <dt>Expiry</dt>
        <dd>{value.expiry ?? "No verified expiry"}</dd>
        <dt>Attachments</dt>
        <dd>{value.attachments.join(", ") || "None"}</dd>
        {value.offer_documents.length > 0 && (
          <>
            <dt>Filed offer references</dt>
            <dd>{value.offer_documents.map(({ name }) => name).join(", ")}</dd>
          </>
        )}
        <dt>Filed economics</dt>
        <dd>
          {Object.entries(value.economics).length ? (
            <ul>
              {Object.entries(rfpLoiEconomics).flatMap(([key, label]) => {
                const amount = Object.entries(value.economics).find(([field]) => field === key)?.[1];
                return amount === undefined
                  ? []
                  : [
                      <li key={key}>
                        {label} · {amount}
                      </li>,
                    ];
              })}
            </ul>
          ) : (
            "No verified terms selected"
          )}
        </dd>
      </dl>
      {value.blockers.length > 0 && (
        <section aria-label="Release blockers">
          <h3>Release blockers</h3>
          <ul>
            {value.blockers.map(({ code, label }) => (
              <li key={`${code}/${label}`}>
                {blockerLabels[code]} · {label}
              </li>
            ))}
          </ul>
        </section>
      )}
      {value.clauses.length > 0 && (
        <>
          <h3>Approved clauses</h3>
          <SourceList items={value.clauses} />
        </>
      )}
      {value.rules.length > 0 && (
        <>
          <h3>Rules for partner review</h3>
          <ul>
            {value.rules.map(({ item_id, version, title }) => (
              <li key={`${item_id}/${version}`}>
                <a href={`/knowledge?item=${item_id}&version=${version}`} target="_blank" rel="noreferrer">
                  {title} · v{version}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      {value.email && (
        <details>
          <summary>Email draft</summary>
          <p>{value.email.subject}</p>
          <p style={{ whiteSpace: "pre-wrap" }}>{value.email.body}</p>
        </details>
      )}
    </>
  );
}

type Options = { dealId: string; request: EngineRequestFn; revision?: number };

function Packages({ dealId, request, changed }: Options & { changed: number }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController>(null);
  const [targets, setTargets] = useState<RfpLoiTarget[]>([]);
  const [targetIndex, setTarget] = useState("");
  const [kind, setKind] = useState<RfpLoiKind>("loi");
  const [offerId, setOffer] = useState("");
  const [preview, setPreview] = useState<RfpLoiPreview | null>(null);
  const [review, setReview] = useState(noReview);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const selected = targetIndex === "" ? undefined : targets[Number(targetIndex)];
  const path = `/api/engine/deals/${encodeURIComponent(dealId)}/rfp-loi`;

  const clear = useCallback((message = "") => {
    pending.current?.abort();
    setBusy(false);
    setPreview(null);
    setReview(noReview);
    setStatus(message);
  }, []);

  useEffect(() => {
    if (changed) clear("Deal updated. Preview the package again.");
  }, [changed, clear]);

  useEffect(() => {
    function expired() {
      clear();
      setTargets([]);
      setTarget("");
      setOffer("");
      dialog.current?.close();
    }
    window.addEventListener("doctorcre-session-invalidated", expired);
    return () => {
      window.removeEventListener("doctorcre-session-invalidated", expired);
      pending.current?.abort();
    };
  }, [clear]);

  async function run(work: (signal: AbortSignal) => Promise<void>, failure: string) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus("");
    try {
      await work(controller.signal);
    } catch {
      if (!controller.signal.aborted) setStatus(failure);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function open() {
    dialog.current?.showModal();
    setTargets([]);
    setTarget("");
    setOffer("");
    void run(async (signal) => {
      const response = await request(path, { signal });
      if (!response.ok) throw new Error();
      const data = targetsResponse.parse(await response.json());
      if (signal.aborted) return;
      setTargets(data.targets);
      if (!data.targets.length) setStatus("No counterparties are verified for a property on this deal.");
    }, "Couldn’t load verified counterparties.");
  }

  function ask(action: "preview" | "word" | "email", signal: AbortSignal) {
    if (!selected) throw new Error("Choose a counterparty");
    return request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        action,
        kind,
        property_id: selected.property_id,
        counterparty_id: selected.counterparty_id,
        ...(offerId && { offer_id: offerId }),
        ...(action !== "preview" && preview && { fingerprint: preview.fingerprint, review }),
      }),
    });
  }

  function loadPreview() {
    clear();
    void run(async (signal) => {
      const response = await ask("preview", signal);
      if (!response.ok) throw new Error();
      const result = previewResponse.parse(await response.json());
      if (!signal.aborted) setPreview(result);
    }, "Couldn’t preview the package.");
  }

  function release(action: "word" | "email" | "mailbox") {
    if (!preview || preview.blockers.length || !rfpLoiReviewComplete(preview.reviews, review)) return;
    const label = `${preview.kind.toUpperCase()} · ${preview.counterparty_name}`;
    void run(
      async (signal) => {
        const response = await ask(action === "mailbox" ? "email" : action, signal);
        if (signal.aborted) return;
        if (response.status === 409 || response.status === 422 || response.status === 404) {
          clear("Package facts changed. Preview the package again.");
          return;
        }
        if (!response.ok) throw new Error();
        if (action === "email" || action === "mailbox") {
          const draft = releasedEmail.parse(await response.json());
          if (signal.aborted) return;
          if (action === "mailbox") {
            const saved = await saveDealEmailDraft({
              deal: dealId,
              request,
              source_kind: "rfp_loi",
              label,
              recipients: [draft.recipient.email],
              subject: draft.subject,
              body: draft.body,
              signal,
            });
            if (!signal.aborted) setStatus(saved.message);
            return;
          }
          await navigator.clipboard.writeText(
            `To: ${draft.recipient.email}\nSubject: ${draft.subject}\n\n${draft.body}`,
          );
          if (!signal.aborted) setStatus("Email draft copied.");
          return;
        }
        if (
          response.headers.get("content-type") !==
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        )
          throw new Error();
        const blob = await response.blob();
        if (signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        try {
          link.href = url;
          link.download = preview.attachments[0] ?? `${preview.kind.toUpperCase()} draft.docx`;
          link.click();
        } finally {
          URL.revokeObjectURL(url);
        }
        setStatus("Word draft downloaded. Record submission in the deal plan after sending.");
      },
      action === "word"
        ? "Couldn’t download the Word draft."
        : action === "mailbox"
          ? "Couldn’t save the mailbox draft."
          : "Couldn’t copy the email draft.",
    );
  }

  const ready = preview && !busy && !preview.blockers.length && rfpLoiReviewComplete(preview.reviews, review);
  const professionals = preview?.reviews.filter((item) => item !== "partner") ?? [];
  return (
    <section aria-label="RFP and LOI packages">
      <button className="btn" type="button" onClick={open}>
        Prepare package
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={id}
        onClose={() => clear()}
        style={{ maxWidth: "min(42rem, calc(100vw - 2rem))", maxHeight: "calc(100dvh - 2rem)", overflow: "auto" }}
      >
        <h2 id={id}>RFP and LOI package</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            loadPreview();
          }}
        >
          <p>
            <label>
              Package type{" "}
              <select
                value={kind}
                onChange={(event) => {
                  setKind(event.target.value === "rfp" ? "rfp" : "loi");
                  clear();
                }}
              >
                <option value="rfp">RFP</option>
                <option value="loi">LOI</option>
              </select>
            </label>
          </p>
          <p>
            <label>
              Counterparty and property{" "}
              <select
                value={targetIndex}
                onChange={(event) => {
                  setTarget(event.target.value);
                  setOffer("");
                  clear();
                }}
                style={{ maxWidth: "100%" }}
              >
                <option value="">Choose one</option>
                {targets.map((item, index) => (
                  <option key={`${item.property_id}/${item.counterparty_id}`} value={index}>
                    {item.counterparty_name} · {item.property_address}
                  </option>
                ))}
              </select>
            </label>
          </p>
          {targetIndex !== "" && selected?.offers.length ? (
            <p>
              <label>
                Filed offer round{" "}
                <select
                  value={offerId}
                  onChange={(event) => {
                    setOffer(event.target.value);
                    clear();
                  }}
                >
                  <option value="">No round selected</option>
                  {selected.offers.map((offer) => (
                    <option key={offer.id} value={offer.id}>
                      Round {offer.round}
                    </option>
                  ))}
                </select>
              </label>
            </p>
          ) : null}
          <button className="btn" type="submit" disabled={!targetIndex || busy}>
            Preview package
          </button>{" "}
          <button className="btn btn-quiet" type="button" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </form>
        <p role="status">{busy ? "Updating package…" : status}</p>
        {preview && (
          <>
            <Preview value={preview} />
            <fieldset>
              <legend>Review before release</legend>
              <label>
                <input
                  type="checkbox"
                  checked={review.partner}
                  onChange={(event) => setReview({ ...review, partner: event.target.checked })}
                />{" "}
                Partner review complete
              </label>
              {professionals.length > 0 && (
                <p>
                  <label>
                    <input
                      type="checkbox"
                      checked={review.professional}
                      onChange={(event) => setReview({ ...review, professional: event.target.checked })}
                    />{" "}
                    Professional review complete
                  </label>
                  {" · "}
                  {professionals.map((item) => reviewLabels[item]).join(" and ")}
                </p>
              )}
            </fieldset>
            <button className="btn" type="button" disabled={!ready} onClick={() => release("word")}>
              Save Word draft
            </button>{" "}
            <button
              className="btn"
              type="button"
              disabled={!ready || !preview.recipient}
              onClick={() => release("mailbox")}
            >
              Save mailbox draft
            </button>{" "}
            <button className="btn" type="button" disabled={!ready} onClick={() => release("email")}>
              Copy email draft
            </button>
          </>
        )}
      </dialog>
    </section>
  );
}

export function mountDealRfpLoi(element: Element, options: Options) {
  const root = createBoundedRoot(element, "deal-rfp-loi");
  let revision = options.revision;
  let changed = 0;
  const render = () => root.render(<Packages {...options} changed={changed} />);
  render();
  return {
    refresh(updated?: number) {
      if (updated === revision) return;
      revision = updated;
      changed++;
      render();
    },
    dispose() {
      root.unmount();
    },
  };
}
