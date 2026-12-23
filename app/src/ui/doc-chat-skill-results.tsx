import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { documentRefusalMessages } from "./deal-document-upload.tsx";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { confirmationPath, type TextDraft } from "./doc-chat-launch.ts";
import { docApi } from "./doc-chat-requests.ts";
import {
  approvalReceipt,
  artifactFields,
  type Confirmation,
  destinationDeal,
  docRefusal,
  localFiling,
  type localMode,
  localStart,
  type presentationEditChange,
  type SkillArtifact,
  type SkillReceipt,
  skillReceipt,
  skillResult,
} from "./doc-chat-schemas.ts";
import { DocRequestFailed, readDraftJson } from "./doc-email-card.tsx";
import type { DocLink } from "./doc-link.ts";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type DocumentRequest = (path: string, init: RequestInit) => Promise<Response>;
type LocalFiling = z.infer<typeof localFiling>;
type TemplateArtifact = Extract<SkillArtifact, { kind: "document_template" }>;
type WebsiteReview = { digest: string; photos: boolean };

function presentationChangeKey(change: z.infer<typeof presentationEditChange>) {
  if ("candidateId" in change) return `${change.op}:${change.candidateId}`;
  if ("candidateIds" in change) return `${change.op}:${change.candidateIds.join(",")}`;
  return `${change.op}:${change.stopIds.join(",")}`;
}

export function describePresentationChange(change: z.infer<typeof presentationEditChange>) {
  switch (change.op) {
    case "dropCandidate": {
      const removed = change.removedStopIds.length ? ` · Removes stops: ${change.removedStopIds.join(", ")}` : "";
      return `Drop #${change.displayNumber} · ${change.label} (${change.candidateId})${removed}`;
    }
    case "setWebsiteOrder":
      return `Website order · ${change.labels.join(" → ")} (${change.candidateIds.join(", ")})`;
    case "setTourOrder": {
      const warnings = change.infeasibleWarnings.length ? ` · Warnings: ${change.infeasibleWarnings.join("; ")}` : "";
      return `Tour order · ${change.labels.join(" → ")} (${change.stopIds.join(", ")})${warnings}`;
    }
    case "setSourcedFact":
      return `Update ${change.fields.join(", ")} on ${change.label} (${change.candidateId})`;
    case "setWebsiteNote":
      return `${change.note === null ? "Clear" : "Set"} websiteNote on ${change.label} (${change.candidateId})`;
  }
}

export function PresentationEditChangeItem({ change }: { change: z.infer<typeof presentationEditChange> }) {
  switch (change.op) {
    case "setWebsiteNote":
      return (
        <>
          <span>{describePresentationChange(change)}</span>
          {change.note !== null && <p className="doc-chat__note">{change.note}</p>}
        </>
      );
    case "setSourcedFact":
      return (
        <>
          <span>{describePresentationChange(change)}</span>
          {change.details.length > 0 && (
            <ul>
              {change.details.map((detail) => (
                <li key={detail.field}>
                  <strong>{detail.field}:</strong> {detail.value}
                  {detail.sources.length > 0 && <span> · Source: {detail.sources.join("; ")}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      );
    default:
      return <>{describePresentationChange(change)}</>;
  }
}

export function matchesArtifactReceipt(result: SkillReceipt, artifact: SkillArtifact) {
  if (result.kind !== artifact.kind || result.deal_id !== artifact.deal_id) return false;
  if (result.kind === "presentation_edit") {
    return (
      artifact.kind === "presentation_edit" &&
      result.sha256 === artifact.sha256 &&
      result.base_revision === artifact.base_revision &&
      result.revision > result.base_revision
    );
  }
  if (result.kind !== "website_publish") return result.href === `/api/engine/documents/${result.document_id}`;
  const url = URL.parse(result.client_portal_url);
  return Boolean(
    url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname.startsWith("/w/") &&
      z.guid().safeParse(url.pathname.slice(3)).success,
  );
}

type WebsitePreview =
  | { kind: "closed" | "loading" | "failed" }
  | { kind: "ready"; html: string; review?: WebsiteReview };

// A srcdoc frame does not receive the artifact response's security headers.
const websitePreviewPolicy = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">`;
const templateFormat = {
  docx: { label: "Word", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { label: "Excel", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
};
const filingReasons: Record<string, string> = {
  mac_offline: "Your linked Mac is offline.",
  resolving_target: "Checking the folder on your Mac…",
  work_in_progress: "Your Mac is preparing the save.",
  receipt_pending: "Waiting for your Mac to verify whether the file was saved.",
  write_failed: "The Mac couldn’t write the file.",
  artifact_unavailable: "The exact file couldn’t be read.",
  grant_revoked: "The local approval was revoked.",
  claim_superseded: "This local approval has ended. Review it again to save.",
  already_confirmed: "This document was already filed in Deal Documents.",
  target_conflict: "A file already has this name. Choose a new filename.",
  target_changed: "The file changed. Choose a new filename or review the current file.",
  path_rejected: "This path is outside the selected folder or no longer resolves safely.",
  replace_unavailable: "Doc can’t safely replace this file. Choose a new filename.",
  root_changed: "The selected folder changed. Review the new path.",
  root_unconfigured: "Choose a synced folder in Doc Link settings.",
  folder_not_writable: "The folder or its parent is unavailable on the Mac.",
};

function LocalFilingReviewActions({
  filing,
  awaitingBoth,
  primaryClass,
  canApprove,
  busy,
  onDecide,
}: {
  filing: LocalFiling;
  awaitingBoth: boolean;
  primaryClass: string;
  canApprove: boolean;
  busy: boolean;
  onDecide: (choice: "approve" | "deny") => void;
}) {
  const { file, folder, local, target } = filing;
  if ((local.state !== "review" && local.state !== "blocked_by_deal") || !target) return null;
  const approveLabel =
    local.state === "blocked_by_deal"
      ? "Retry Deal and local folder"
      : awaitingBoth
        ? "Confirm Deal and local folder"
        : "Confirm local folder";
  return (
    <>
      <p>
        {file.name} · {file.format.toUpperCase()}
      </p>
      {folder && <p>Local synced folder · {folder}</p>}
      <p>{target.relative_path}</p>
      <details>
        <summary>Full path</summary>
        {target.canonical_target}
      </details>
      <button type="button" className={primaryClass} disabled={!canApprove || busy} onClick={() => onDecide("approve")}>
        {approveLabel}
      </button>
      <button type="button" className="v2-btn v2-btn--secondary" disabled={busy} onClick={() => onDecide("deny")}>
        Decline local save
      </button>
    </>
  );
}

function LocalFilingRecovery({
  filing,
  base,
  reason,
  freshPath,
  awaitingBoth,
  expired,
  path,
  busy,
  onPathChange,
  onChoosePath,
  onRunAgain,
}: {
  filing: LocalFiling;
  base: string;
  reason: string | undefined;
  freshPath: boolean;
  awaitingBoth: boolean;
  expired: boolean;
  path: string;
  busy: boolean;
  onPathChange: (next: string) => void;
  onChoosePath?: ((path?: string) => void) | undefined;
  onRunAgain: () => void;
}) {
  const { file, local, target, download_href } = filing;
  const canRunAgain =
    !awaitingBoth && (local.state === "failed" || reason === "mac_offline" || reason === "receipt_pending");
  return (
    <>
      {reason && (
        <p role="status">
          {local.state === "failed" ? "Local folder save failed. " : "Local folder save pending. "}
          {filingReasons[reason]}
        </p>
      )}
      {download_href === `${docApi}${base}/download` && (
        <a href={download_href} download={file.name}>
          Download
        </a>
      )}
      {local.state === "denied" && <p>Local save declined.</p>}
      {(freshPath || expired) && awaitingBoth && onChoosePath && (
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => onChoosePath(target?.relative_path)}>
          {expired ? "Review local folder again" : "Choose a new filename"}
        </button>
      )}
      {freshPath && !awaitingBoth && (
        <label>
          New local filename <input value={path} onChange={(event) => onPathChange(event.currentTarget.value)} />
        </label>
      )}
      {canRunAgain && (
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          disabled={busy || (freshPath && !path.trim())}
          onClick={onRunAgain}
        >
          Retry local save only
        </button>
      )}
    </>
  );
}

export function LocalFilingCard({
  id,
  reviewed,
  docFetch,
  primaryClass,
  onBoth,
  onChoosePath,
  pendingApproval,
  // eslint-disable-next-line no-restricted-syntax -- This ID permits a manual retry only for the same approval.
  retryApproval,
}: {
  id: string;
  reviewed: boolean;
  docFetch: DocFetch;
  primaryClass: string;
  onBoth?: (id: string) => Promise<void>;
  onChoosePath?: ((path?: string) => void) | undefined;
  pendingApproval?: string | undefined;
  retryApproval?: string | undefined;
}) {
  const [filing, setFiling] = useState<LocalFiling>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("");
  const decision = useRef<{ approval: string; choice: "approve" | "deny"; idempotency_key: string } | undefined>(
    undefined,
  );
  const base = `/local-filing/${id}`;
  const state = filing?.local.state;
  useEffect(() => {
    const controller = new AbortController();
    const read = () =>
      void docFetch(base, localFiling, { signal: controller.signal, boundRead: true })
        .then((result) => {
          if (!controller.signal.aborted && result.operation_id === id) setFiling(result);
        })
        .catch(() => {
          if (!controller.signal.aborted) setNotice("Couldn’t load the local save status.");
        });
    read();
    // eslint-disable-next-line no-restricted-syntax -- Refresh this filing until a terminal local result or card unmount.
    const timer = state === "saved" || state === "denied" || state === "failed" ? undefined : setInterval(read, 2500);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [base, docFetch, id, state]);

  if (!filing) return <p role="status">{notice || "Checking local save…"}</p>;
  const { approval_id, deal, local } = filing;
  if (state === "review" && pendingApproval === approval_id) return null;
  const reason = "reason" in local ? local.reason : undefined;
  const freshPath = reason === "target_conflict" || reason === "replace_unavailable" || reason === "path_rejected";
  const awaitingBoth = filing.mode === "both" && !deal;
  const expired = reason === "claim_superseded";

  async function decide(choice: "approve" | "deny") {
    if (!approval_id || busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (choice === "approve" && awaitingBoth && onBoth) await onBoth(approval_id);
      else {
        if (decision.current?.approval !== approval_id || decision.current.choice !== choice)
          decision.current = { approval: approval_id, choice, idempotency_key: crypto.randomUUID() };
        await docFetch(`/approvals/${approval_id}/decision`, approvalReceipt, {
          body: { decision: choice, idempotency_key: decision.current.idempotency_key },
        });
      }
      setFiling(await docFetch(base, localFiling, { boundRead: true }));
    } catch {
      setNotice(
        choice === "deny"
          ? "Couldn’t decline the local save. Try again."
          : "Couldn’t confirm the local save. Check its status and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function retry() {
    setBusy(true);
    setNotice("");
    try {
      setFiling(await docFetch(`${base}/retry`, localFiling, { body: path ? { path } : {} }));
    } catch {
      setNotice("Couldn’t retry the local save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="v2-decision-card doc-chat__proposal" aria-label="Local folder save">
      {deal && (
        <p>
          Saved to Deal · <a href={deal.href}>Open filed document</a>
        </p>
      )}
      {local.state === "saved" ? (
        <p role="status">Saved to local folder · {local.receipt.relative_path}</p>
      ) : (
        <>
          {local.state === "blocked_by_deal" && <p role="status">Local save blocked because the Deal filing failed.</p>}
          <LocalFilingReviewActions
            filing={filing}
            awaitingBoth={awaitingBoth}
            primaryClass={primaryClass}
            canApprove={reviewed || retryApproval === approval_id}
            busy={busy}
            onDecide={(choice) => void decide(choice)}
          />
          <LocalFilingRecovery
            filing={filing}
            base={base}
            reason={reason}
            freshPath={freshPath}
            awaitingBoth={awaitingBoth}
            expired={expired}
            path={path}
            busy={busy}
            onPathChange={setPath}
            onChoosePath={onChoosePath}
            onRunAgain={retry}
          />
        </>
      )}
      {notice && <p role="alert">{notice}</p>}
    </section>
  );
}

async function sha256Digest(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function loadVerifiedWebsitePreview(
  response: Response,
  { sha256, publication, shortlist }: { sha256: string; publication: boolean; shortlist: boolean },
) {
  if (response.status !== 200 || !/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
    throw Error("Website preview unavailable");
  const bytes = await response.arrayBuffer();
  const actual = await sha256Digest(bytes);
  const bound = response.headers.get("X-Website-Artifact-Sha256") === sha256;
  const renderedDigest = response.headers.get("X-Website-Preview-Sha256");
  if (actual !== (publication && bound ? renderedDigest : sha256))
    throw Error("Website preview does not match the proposal");
  const reviewDigest = artifactFields.sha256.safeParse(response.headers.get("X-Shortlist-Review")).data;
  const photoDecision = response.headers.get("X-Shortlist-Photos");
  const review =
    bound && reviewDigest && (photoDecision === "required" || photoDecision === "none")
      ? { digest: reviewDigest, photos: photoDecision === "required" }
      : undefined;
  if (shortlist && !review) throw Error("Shortlist review unavailable");
  const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimStart();
  if (!html.startsWith("<") || html.includes("\0")) throw Error("Invalid website preview");
  return {
    html: websitePreviewPolicy + html.replace(/^<!doctype html\s*>/i, ""),
    ...(review && { review }),
  };
}

function buildConfirmKey(
  approval: string | undefined,
  combinedKey: { id: string; approval: string } | undefined,
  pendingKey: string | undefined,
) {
  const idempotency_key = approval
    ? combinedKey?.approval === approval
      ? combinedKey.id
      : crypto.randomUUID()
    : (pendingKey ?? crypto.randomUUID());
  const key = approval ? JSON.stringify({ id: idempotency_key, approval }) : idempotency_key;
  return { idempotency_key, key };
}

function buildConfirmEdits(
  artifact: SkillArtifact,
  review: WebsiteReview | undefined,
  photosApproved: boolean,
  approval: string | undefined,
) {
  const { kind, deal_id, sha256 } = artifact;
  if (artifact.kind === "presentation_edit") {
    return { kind, deal_id, sha256, base_revision: artifact.base_revision };
  }
  if (artifact.kind === "website_publish") {
    return {
      kind,
      deal_id,
      sha256,
      slug: artifact.slug,
      ...(review && { shortlist_review: { digest: review.digest, approve_photos: photosApproved } }),
    };
  }
  return { kind, deal_id, sha256, ...(approval && { mode: "both", approval_id: approval }) };
}

function resolveConfirmError(
  error: unknown,
  {
    template,
    shortlist,
    presentationEdit,
    approval,
    saveUncertain,
    formatRefusal,
  }: {
    template: boolean;
    shortlist: boolean;
    presentationEdit: boolean;
    approval: string | undefined;
    saveUncertain: string;
    formatRefusal: (error: DocRequestFailed) => string;
  },
) {
  const uncertainTemplate =
    template && error instanceof DocRequestFailed && (error.status >= 500 || [408, 425, 429].includes(error.status));
  if (!(error instanceof DocRequestFailed) || uncertainTemplate) {
    return { reset: false, message: saveUncertain };
  }
  const reset = template || ((shortlist || presentationEdit) && error.status === 409);
  const code = template && docRefusal.safeParse(error.payload).data?.error;
  const text = (code && documentRefusalMessages.get(code)) || formatRefusal(error);
  return { reset, message: approval ? `Couldn’t save to Deal. ${text}` : text };
}

function canConfirmArtifact({
  artifact,
  dealName,
  reviewed,
  pendingKey,
  review,
  photosApproved,
}: {
  artifact: SkillArtifact;
  dealName: string | null | undefined;
  reviewed: boolean;
  pendingKey: string | undefined;
  review: WebsiteReview | undefined;
  photosApproved: boolean;
}) {
  if (artifact.kind === "presentation_edit") return true;
  if (artifact.kind === "document_template") return Boolean(dealName && (reviewed || pendingKey));
  const shortlist = artifact.kind === "website_publish" && artifact.shortlist === true;
  return reviewed && (!shortlist || Boolean(review && (!review.photos || photosApproved)));
}

function confirmButtonLabel(artifact: SkillArtifact, pendingKey: string | undefined, macReady: boolean) {
  if (artifact.kind === "presentation_edit") return "Apply edit";
  if (artifact.kind === "document_template") {
    if (pendingKey) return "Retry filing";
    return macReady ? "Save to Deal" : "Confirm & file";
  }
  return artifact.kind === "loi_comparison" ? "File comparison" : "Publish";
}

function TemplateArtifactHeader({
  template,
  dealName,
  legacyDealName,
}: {
  template: TemplateArtifact;
  dealName: string | null | undefined;
  legacyDealName: string | null | undefined;
}) {
  return (
    <>
      <p>
        {template.name} · {templateFormat[template.format].label}
      </p>
      <p className="doc-chat__proposal-for">
        Deal Documents ·{" "}
        {dealName ? (
          <a href={`/deals?deal=${template.deal_id}`}>{dealName}</a>
        ) : legacyDealName === null ? (
          "Destination deal unavailable"
        ) : (
          "Looking up destination deal…"
        )}
      </p>
      {template.unfilled_slots.length > 0 && (
        <div>
          <p>Fields still to fill</p>
          <ul>
            {[...new Set(template.unfilled_slots.map(({ label }) => label))].map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function SkillReceiptView({ filed }: { filed: SkillReceipt }) {
  if (filed.kind === "website_publish") {
    return (
      <>
        <p className="doc-chat__saved" data-tone="ok">
          Client website published
        </p>
        <a
          className="v2-btn v2-btn--secondary"
          href={filed.client_portal_url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open published website
        </a>
      </>
    );
  }
  if (filed.kind === "presentation_edit") {
    return (
      <p className="doc-chat__saved" data-tone="ok">
        <Icon path={icons.check} />
        <span>Applied to draft revision {filed.revision}</span>
      </p>
    );
  }
  if (filed.kind === "document_template") {
    return (
      <p className="doc-chat__saved" data-tone="ok">
        <Icon path={icons.check} />
        <span>
          Filed in Deal Documents · <a href={filed.href}>Open filed document</a>
        </span>
      </p>
    );
  }
  return (
    <a className="doc-chat__action" href={filed.href}>
      Open filed comparison
    </a>
  );
}

function SkillArtifactPreview({
  artifact,
  preview,
  reviewed,
  photosApproved,
  busy,
  onOpenFile,
  onToggleWebsite,
  onWebsiteLoaded,
  onTogglePhotos,
}: {
  artifact: SkillArtifact;
  preview: WebsitePreview;
  reviewed: boolean;
  photosApproved: boolean;
  busy: boolean;
  onOpenFile: () => void;
  onToggleWebsite: () => void;
  onWebsiteLoaded: () => void;
  onTogglePhotos: () => void;
}) {
  const review = preview.kind === "ready" ? preview.review : undefined;
  const websiteLabel = {
    ready: "Close website preview",
    closed: "Open website preview",
    loading: "Opening website preview…",
    failed: "Retry",
  }[preview.kind];
  return (
    <>
      {artifact.kind === "website_publish" && <p>Website name · {artifact.slug}</p>}
      {artifact.kind === "loi_comparison" && <p>{artifact.name}</p>}
      {artifact.kind === "presentation_edit" && (
        <>
          <p>{artifact.summary}</p>
          <p className="doc-chat__note">Base draft revision {artifact.base_revision}</p>
          <ul>
            {artifact.changes.map((change) => (
              <li key={presentationChangeKey(change)}>
                <PresentationEditChangeItem change={change} />
              </li>
            ))}
          </ul>
        </>
      )}
      {artifact.kind === "presentation_edit" ? null : artifact.kind === "loi_comparison" ||
        artifact.kind === "document_template" ? (
        <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={onOpenFile}>
          {artifact.kind === "loi_comparison" ? "Open comparison workbook" : "Download preview"}
        </button>
      ) : (
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          aria-expanded={preview.kind === "ready"}
          disabled={busy || preview.kind === "loading"}
          onClick={onToggleWebsite}
        >
          {websiteLabel}
        </button>
      )}
      {preview.kind === "failed" && <p role="alert">Could not open the website preview. Try again.</p>}
      {preview.kind === "ready" && (
        <iframe
          title="Private website preview"
          className="doc-chat__website-preview"
          sandbox=""
          srcDoc={preview.html}
          onLoad={onWebsiteLoaded}
        />
      )}
      {review?.photos && (
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          disabled={!reviewed || busy}
          aria-pressed={photosApproved}
          onClick={onTogglePhotos}
        >
          {photosApproved ? "Photos approved" : "Approve these photos"}
        </button>
      )}
    </>
  );
}

function TemplateLocalChooser({
  localChoice,
  localPath,
  dealName,
  reviewed,
  busy,
  onChoice,
  onPathChange,
  onReviewLocal,
}: {
  localChoice: z.infer<typeof localMode> | undefined;
  localPath: string;
  dealName: string | null | undefined;
  reviewed: boolean;
  busy: boolean;
  onChoice: (choice: z.infer<typeof localMode>) => void;
  onPathChange: (next: string) => void;
  onReviewLocal: () => void;
}) {
  return (
    <div className="doc-chat__proposal-foot">
      {localChoice ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onReviewLocal();
          }}
        >
          <label>
            Local filename{" "}
            <input value={localPath} onChange={(event) => onPathChange(event.currentTarget.value)} required />
          </label>
          <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy || !reviewed}>
            Review local target
          </button>
        </form>
      ) : (
        <>
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={busy}
            onClick={() => onChoice("local_only")}
          >
            Save to Local Folder
          </button>
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={busy || !dealName}
            onClick={() => onChoice("both")}
          >
            Save to Deal + Local Synced Folder
          </button>
        </>
      )}
    </div>
  );
}

function downloadArtifact(href: string, name: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
}

function useLegacyDealName(enabled: boolean, dealId: string, docFetch: DocFetch) {
  const [legacyDealName, setLegacyDealName] = useState<string | null>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    void docFetch(`/api/engine/deals/${dealId}`, destinationDeal, { signal, boundRead: true })
      .then((deal) => {
        if (!signal.aborted) setLegacyDealName(deal.deal_id === dealId ? deal.name : null);
      })
      .catch(() => {
        if (!signal.aborted) setLegacyDealName(null);
      });
    return () => controller.abort();
  }, [dealId, docFetch, enabled]);
  return legacyDealName;
}

function SkillConfirmForm({
  artifact,
  isTemplate,
  pendingKey,
  macReady,
  canConfirm,
  busy,
  primaryClass,
  onDecline,
  onConfirm,
}: {
  artifact: SkillArtifact;
  isTemplate: boolean;
  pendingKey: string | undefined;
  macReady: boolean;
  canConfirm: boolean;
  busy: boolean;
  primaryClass: string;
  onDecline: () => void;
  onConfirm: () => void;
}) {
  if (artifact.kind === "website_preview") return null;
  return (
    <form
      className={isTemplate ? "doc-chat__proposal-foot" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm();
      }}
    >
      {isTemplate && !pendingKey && (
        <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={onDecline}>
          Decline
        </button>
      )}
      <button className={primaryClass} type="submit" disabled={!canConfirm || busy}>
        {confirmButtonLabel(artifact, pendingKey, macReady)}
      </button>
    </form>
  );
}

function resolveOperationId(
  filed: SkillReceipt | undefined,
  localOperation: string | null | undefined,
  localFilingId: string | undefined,
) {
  if (filed?.kind === "document_template" && filed.operation_id) return filed.operation_id;
  return localOperation === undefined ? localFilingId : localOperation;
}

function SkillCardBody({
  artifact,
  matchedReceipt,
  declined,
  preview,
  reviewed,
  photosApproved,
  busy,
  isTemplate,
  pendingKey,
  macReady,
  canConfirm,
  primaryClass,
  onOpenFile,
  onToggleWebsite,
  onWebsiteLoaded,
  onTogglePhotos,
  onDecline,
  onConfirm,
}: {
  artifact: SkillArtifact;
  matchedReceipt: SkillReceipt | null;
  declined: boolean;
  preview: WebsitePreview;
  reviewed: boolean;
  photosApproved: boolean;
  busy: boolean;
  isTemplate: boolean;
  pendingKey: string | undefined;
  macReady: boolean;
  canConfirm: boolean;
  primaryClass: string;
  onOpenFile: () => void;
  onToggleWebsite: () => void;
  onWebsiteLoaded: () => void;
  onTogglePhotos: () => void;
  onDecline: () => void;
  onConfirm: () => void;
}) {
  if (matchedReceipt) return <SkillReceiptView filed={matchedReceipt} />;
  if (declined) return <p>Dismissed in this tab</p>;
  return (
    <>
      <SkillArtifactPreview
        artifact={artifact}
        preview={preview}
        reviewed={reviewed}
        photosApproved={photosApproved}
        busy={busy}
        onOpenFile={onOpenFile}
        onToggleWebsite={onToggleWebsite}
        onWebsiteLoaded={onWebsiteLoaded}
        onTogglePhotos={onTogglePhotos}
      />
      <SkillConfirmForm
        artifact={artifact}
        isTemplate={isTemplate}
        pendingKey={pendingKey}
        macReady={macReady}
        canConfirm={canConfirm}
        busy={busy}
        primaryClass={primaryClass}
        onDecline={onDecline}
        onConfirm={onConfirm}
      />
    </>
  );
}

export function SkillResultCard({
  turnId,
  artifact,
  receipt,
  dealLabel,
  storage,
  onSaved,
  macFolder,
  localFilingId,
  docFetch,
  documentRequest,
  primaryClass,
  saveUncertain,
  formatRefusal,
}: {
  turnId: string;
  artifact: SkillArtifact;
  receipt: Confirmation | null;
  dealLabel: string | undefined;
  storage: TextDraft;
  onSaved: (result: SkillReceipt) => void;
  macFolder: DocLink["localFolder"];
  localFilingId: string | undefined;
  docFetch: DocFetch;
  documentRequest: DocumentRequest;
  primaryClass: string;
  saveUncertain: string;
  formatRefusal: (error: DocRequestFailed) => string;
}) {
  const [preview, setPreview] = useState<WebsitePreview>({ kind: "closed" });
  const [photosApproved, setPhotosApproved] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [decision, setDecision] = useState(() => storage.read());
  const [localChoice, setLocalChoice] = useState<z.infer<typeof localMode>>();
  const [localPath, setLocalPath] = useState("name" in artifact ? artifact.name : "");
  const [localOperation, setLocalOperation] = useState<string | null>();
  const request = useRef<AbortController | null>(null);
  const { kind, deal_id, sha256, preview_href } = artifact;
  const template = kind === "document_template" ? artifact : null;
  const namedDeal = template?.deal_name ?? dealLabel;
  const legacyDealName = useLegacyDealName(kind === "document_template" && !namedDeal, deal_id, docFetch);
  const dealName = namedDeal ?? legacyDealName;
  const publication = kind === "website_publish";
  const shortlist = publication && artifact.shortlist === true;
  const review = preview.kind === "ready" ? preview.review : undefined;
  const combinedKey = z.object({ id: z.guid(), approval: z.guid() }).safeParse(readDraftJson(decision)).data;
  const pendingKey = z.guid().safeParse(decision).data;
  const canConfirm = canConfirmArtifact({ artifact, dealName, reviewed, pendingKey, review, photosApproved });

  useEffect(() => () => request.current?.abort(), []);

  if (preview_href !== `${docApi}/turns/${turnId}/skill-artifact/${sha256}`) return null;
  const filed = skillReceipt.safeParse(receipt).data;

  async function openWebsite() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setReviewed(false);
    setPhotosApproved(false);
    setPreview({ kind: "loading" });
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      const response = await documentRequest(preview_href, { signal });
      const verified = await loadVerifiedWebsitePreview(response, { sha256, publication, shortlist });
      signal.throwIfAborted();
      setPreview({ kind: "ready", ...verified });
    } catch {
      if (!controller.signal.aborted) setPreview({ kind: "failed" });
    } finally {
      request.current = null;
    }
  }

  async function openFile() {
    if (request.current || (artifact.kind !== "loi_comparison" && artifact.kind !== "document_template")) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice("");
    try {
      const response = await documentRequest(preview_href, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok || (template && response.headers.get("content-type") !== templateFormat[template.format].mime))
        throw Error("File unavailable");
      const file = await response.blob();
      if (template && (await sha256Digest(await file.arrayBuffer())) !== sha256) throw Error("The staged file changed");
      if (controller.signal.aborted) return;
      const href = URL.createObjectURL(file);
      try {
        downloadArtifact(href, artifact.name);
      } finally {
        URL.revokeObjectURL(href);
      }
      setReviewed(true);
    } catch {
      if (!controller.signal.aborted) {
        setNotice(
          template
            ? "Could not download the preview. Try again."
            : "Could not open the comparison workbook. Try again.",
        );
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function confirm(approval?: string) {
    const canConfirmCombined = Boolean(approval && combinedKey?.approval === approval);
    if (request.current || (!canConfirm && !canConfirmCombined) || kind === "website_preview") return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice("");
    const { idempotency_key, key } = buildConfirmKey(approval, combinedKey, pendingKey);
    setDecision(key);
    storage.write(key);
    try {
      const edits = buildConfirmEdits(artifact, review, photosApproved, approval);
      const { result } = await docFetch(confirmationPath(turnId), skillResult, {
        body: { edits, idempotency_key },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!matchesArtifactReceipt(result, artifact)) throw Error("Invalid Doc confirmation");
      storage.write("");
      onSaved(result);
      if (result.kind === "loi_comparison" && artifact.kind === "loi_comparison") {
        downloadArtifact(result.href, artifact.name);
      }
      if (result.kind === "presentation_edit") {
        window.dispatchEvent(new CustomEvent("doctorcre-presentation-doc-applied", { detail: result }));
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const outcome = resolveConfirmError(error, {
        template: Boolean(template),
        shortlist,
        presentationEdit: kind === "presentation_edit",
        approval,
        saveUncertain,
        formatRefusal,
      });
      if (outcome.reset) {
        storage.write("");
        setDecision("");
        setReviewed(false);
        setPhotosApproved(false);
        setPreview({ kind: "closed" });
      }
      setNotice(outcome.message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function reviewLocal() {
    if (!localChoice || !localPath.trim() || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await docFetch(`/turns/${turnId}/local-filing`, localStart, {
        body: { mode: localChoice, path: localPath, sha256 },
      });
      setLocalOperation(result.operation_id);
    } catch {
      setNotice("Couldn’t review this local folder. Check the linked Mac and try again.");
    } finally {
      setBusy(false);
    }
  }

  const operation = resolveOperationId(filed, localOperation, localFilingId);
  const macReady = macFolder?.status === "ready";
  const matchedReceipt = filed && matchesArtifactReceipt(filed, artifact) ? filed : null;
  const showLocalChooser = Boolean(template && macReady && !operation && !filed);
  const chooseLocalPath = macReady
    ? (path?: string) => {
        setLocalChoice("both");
        setLocalPath(path ?? localPath);
        setLocalOperation(null);
      }
    : undefined;
  return (
    <section className="v2-decision-card doc-chat__proposal">
      {template && <TemplateArtifactHeader template={template} dealName={dealName} legacyDealName={legacyDealName} />}
      <SkillCardBody
        artifact={artifact}
        matchedReceipt={matchedReceipt}
        declined={Boolean(template && decision === "declined")}
        preview={preview}
        reviewed={reviewed}
        photosApproved={photosApproved}
        busy={busy}
        isTemplate={Boolean(template)}
        pendingKey={pendingKey}
        macReady={macReady}
        canConfirm={canConfirm}
        primaryClass={primaryClass}
        onOpenFile={() => void openFile()}
        onToggleWebsite={() => {
          if (preview.kind === "ready") setPreview({ kind: "closed" });
          else void openWebsite();
        }}
        onWebsiteLoaded={() => setReviewed(true)}
        onTogglePhotos={() => setPhotosApproved((approved) => !approved)}
        onDecline={() => {
          storage.write("declined");
          setDecision("declined");
        }}
        onConfirm={() => void confirm()}
      />
      {showLocalChooser && (
        <TemplateLocalChooser
          localChoice={localChoice}
          localPath={localPath}
          dealName={dealName}
          reviewed={reviewed}
          busy={busy}
          onChoice={setLocalChoice}
          onPathChange={setLocalPath}
          onReviewLocal={() => void reviewLocal()}
        />
      )}
      {operation && (
        <LocalFilingCard
          key={operation}
          id={operation}
          reviewed={reviewed || Boolean(filed)}
          docFetch={docFetch}
          primaryClass={primaryClass}
          retryApproval={combinedKey?.approval}
          onBoth={confirm}
          onChoosePath={chooseLocalPath}
        />
      )}
      {notice && <p role="alert">{notice}</p>}
    </section>
  );
}
