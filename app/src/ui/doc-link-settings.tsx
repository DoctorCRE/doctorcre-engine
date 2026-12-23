import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { z } from "zod";
import { type DocLinkCredential, docLinkUpdateRequiredReason } from "../../../shared/doc.ts";
import {
  type DocLink,
  DocLinkReauthRequired,
  type DocLinkRequest,
  docLinkMessage,
  providerNames,
  readDocLinkStatus,
  requestDocLink,
} from "./doc-link.ts";
import { DocActionPreferenceSettings, DocPreferenceSettings } from "./doc-preference-settings.tsx";
import { DocStandingJobSettings } from "./doc-standing-job-settings.tsx";
import { createBoundedRoot, PartnerErrorBoundary } from "./error-boundary.tsx";

function isDocLinkCredential(data: unknown): data is DocLinkCredential {
  return (
    !!data &&
    typeof data === "object" &&
    "credential" in data &&
    typeof data.credential === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(data.credential)
  );
}

const setupGuide = "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/doc-harness/setup.md";
const providerReadiness = { ready: "Ready", signed_out: "Sign in on your Mac", plan_limited: "Plan paused" };
const folderReadiness = {
  ready: "Ready",
  root_changed: "Folder changed. Choose it again in setup.",
  folder_not_writable: "Doc cannot write to this folder.",
};

function DocLinkHealth({ link }: { link: DocLink }) {
  const { protocol, picker, localFolder } = link;
  const installed = protocol?.installed;
  const updateNeeded =
    (protocol && installed != null && installed < protocol.expected) || link.reason === docLinkUpdateRequiredReason;
  const offline = link.status === "mac_off";
  return (
    <div className="doc-link-health">
      <p>
        Doc link version ·{" "}
        {installed
          ? `${installed} installed${installed === protocol?.expected ? " (current)" : ""}`
          : "Installed version unreported"}
        {protocol && ` · Engine expects ${protocol.expected}`}
      </p>
      {updateNeeded && (
        <p className="pref-message" role="alert">
          <strong>Doc link update needed.</strong> On the linked Mac, run{" "}
          <code>bash scripts/install-doc-link.sh --refresh</code> from the{" "}
          <a href={`${setupGuide}#refresh-doc-link`}>current Engine checkout</a>.
        </p>
      )}
      <ul aria-label={offline ? "Last reported provider status" : "Provider status"}>
        {(["claude", "codex"] as const).map((provider) => {
          const report = picker?.providers.find((entry) => entry.provider === provider);
          const readiness = report
            ? report.readiness
              ? providerReadiness[report.readiness]
              : "Unavailable"
            : picker?.providers.length
              ? "Not configured"
              : "Status unreported";
          return (
            <li key={provider}>
              {providerNames[provider]} · {readiness}
              {offline && report ? " (last reported)" : ""}
            </li>
          );
        })}
      </ul>
      <h3>Local synced folder</h3>
      {localFolder && localFolder.status !== "unconfigured" ? (
        <>
          <p>{localFolder.canonical_root}</p>
          <p>{offline ? "Your linked Mac is offline." : folderReadiness[localFolder.status]}</p>
        </>
      ) : (
        <p>
          {localFolder?.status === "unconfigured" ? "No synced folder configured." : "No synced folder reported."}{" "}
          <a href={setupGuide}>Open Doc link setup</a> to choose a folder on your Mac.
        </p>
      )}
    </div>
  );
}

function DocLinkSettings({ request }: { request: DocLinkRequest }) {
  const [status, setStatus] = useState<DocLink | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [reauthUrl, setReauthUrl] = useState("");
  const [code, setCode] = useState("");
  const [copiedCode, setCopiedCode] = useState("");
  const codeView = useRef(0);
  const codeText = useRef<HTMLElement>(null);

  useEffect(() => {
    const lifetime = new AbortController();
    function clearCode() {
      codeView.current++;
      flushSync(() => {
        setCode("");
        setNotice("");
      });
    }
    addEventListener("hashchange", clearCode, { signal: lifetime.signal });
    addEventListener("pagehide", clearCode, { signal: lifetime.signal });
    addEventListener("doctorcre-session-invalidated", clearCode, { signal: lifetime.signal });
    return () => lifetime.abort();
  }, []);

  useEffect(() => {
    if (!copiedCode) return;
    // eslint-disable-next-line no-restricted-syntax -- Single 2 s Copied label, cleared on code change or unmount.
    const timer = setTimeout(() => setCopiedCode(""), 2000);
    return () => clearTimeout(timer);
  }, [copiedCode]);

  const refresh = useCallback(async () => {
    setBusy(true);
    setNotice("");
    setStatus(await readDocLinkStatus(request));
    setBusy(false);
  }, [request]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function change(action: "issue" | "revoke") {
    const view = codeView.current;
    setBusy(true);
    setNotice("");
    setReauthUrl("");
    try {
      if (action === "revoke") {
        await requestDocLink(request, "POST", "/revoke");
        setStatus({ status: "not_set_up", backend: null });
      } else {
        const response = await requestDocLink(request, "POST");
        const data: unknown = await response.json();
        if (!isDocLinkCredential(data)) throw new Error("Doc link code unavailable");
        setStatus({ status: "mac_off", backend: null });
        if (view === codeView.current) setCode(data.credential);
      }
    } catch (error) {
      if (error instanceof DocLinkReauthRequired) {
        setReauthUrl(error.url);
        return;
      }
      const current = await readDocLinkStatus(request);
      setStatus(current);
      if (action === "issue" && current && current.status !== "not_set_up")
        setNotice("The code could not be shown. Replace it to get a new one.");
      else if (action === "issue" && current?.status === "not_set_up")
        setNotice("Couldn't make a link code. Try again.");
      else if (action !== "revoke" || current?.status !== "not_set_up")
        setNotice("Couldn't confirm the change. Refresh Doc status.");
    } finally {
      setBusy(false);
    }
  }

  async function copyCode() {
    setNotice("");
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
    } catch {
      if (codeText.current) getSelection()?.selectAllChildren(codeText.current);
      setNotice("Press Cmd+C to copy.");
    }
  }

  return (
    <section className="card" id="docLink" aria-labelledby="docLinkTitle">
      <div className="card-heading">
        <h2 id="docLinkTitle">Doc link</h2>
      </div>
      <p role="status">
        {status
          ? docLinkMessage(status.status, status.backend, status.resetsAt)
          : busy
            ? "Checking Doc status…"
            : "Couldn't load Doc status."}
      </p>
      {status && status.status !== "not_set_up" && !code && <DocLinkHealth link={status} />}
      {notice && <p role="status">{notice}</p>}
      {reauthUrl && (
        <p role="status">
          <a href={reauthUrl}>Confirm with Google</a> to make a link code.
        </p>
      )}
      {code ? (
        <>
          <p>Paste this code at the Doc setup prompt on your Mac. The app shows it once.</p>
          <p className="mono">
            <code ref={codeText}>{code}</code>
          </p>
          <div className="pref-act">
            <button className="v2-btn v2-btn--secondary doc-link-copy" type="button" onClick={() => void copyCode()}>
              {copiedCode === code ? "Copied" : "Copy"}
            </button>
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              onClick={() => {
                setCode("");
                setNotice("");
              }}
            >
              Done
            </button>
          </div>
        </>
      ) : (
        <div className="pref-act">
          {status && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy}
              onClick={() => void change("issue")}
            >
              {status.status === "not_set_up" ? "Make link code" : "Replace link code"}
            </button>
          )}
          {status && status.status !== "not_set_up" && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy}
              onClick={() => void change("revoke")}
            >
              Revoke link code
            </button>
          )}
          <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={() => void refresh()}>
            Refresh Doc status
          </button>
        </div>
      )}
    </section>
  );
}

const exactFilePreview = z
  .object({
    byte_count: z.int().nonnegative(),
    sha256: z.string(),
    text: z.string().optional(),
    base64: z.base64().optional(),
  })
  .refine(({ text, base64 }) => (text === undefined) !== (base64 === undefined));

export const approvalScope = z.object({
  id: z.guid(),
  capability: z.enum(["file_write", "command_execution", "external_change"]),
  target: z.string(),
  limits: z.string(),
  file_write: exactFilePreview.optional(),
  operation_id: z.guid().optional(),
  file: z.object({ name: z.string(), format: z.string() }).optional(),
  local_target: z.object({ relative_path: z.string(), canonical_target: z.string() }).optional(),
  exact_text: z.string().optional(),
  download_href: z.string().optional(),
});
export type ApprovalScope = z.infer<typeof approvalScope>;
const capabilities: Record<ApprovalScope["capability"], string> = {
  file_write: "File write",
  command_execution: "Run a command",
  external_change: "Change data outside DoctorCRE",
};

export function ApprovalDetails({ scope }: { scope: ApprovalScope }) {
  const preview = scope.file_write;
  return (
    <>
      <p>{capabilities[scope.capability]}</p>
      {scope.local_target && scope.file ? (
        <>
          <p>
            {scope.file.name} · {scope.file.format}
          </p>
          <p>{scope.local_target.relative_path}</p>
          <details>
            <summary>Full path</summary>
            {scope.local_target.canonical_target}
          </details>
          {scope.exact_text !== undefined && <pre>{scope.exact_text}</pre>}
          {scope.download_href === `/api/engine/doc/local-filing/${scope.operation_id}/download` && (
            <a href={scope.download_href} download>
              Download exact file
            </a>
          )}
        </>
      ) : (
        <p>{scope.target}</p>
      )}
      {preview && (
        <>
          <p>
            Write {preview.byte_count} {preview.byte_count === 1 ? "byte" : "bytes"} now.
          </p>
          {preview.base64 !== undefined ? (
            <a
              href={`data:application/octet-stream;base64,${preview.base64}`}
              download={scope.target.split("/").at(-1)}
            >
              Download exact file
            </a>
          ) : (
            <p className="doc-chat__reply">{preview.text}</p>
          )}
        </>
      )}
      <p>{scope.limits}</p>
    </>
  );
}

const grantPath = "/api/engine/doc/grants";
const grantList = z.object({ grants: z.array(approvalScope) });

function DocGrantSettings({ request }: { request: DocLinkRequest }) {
  const [grants, setGrants] = useState<ApprovalScope[] | null>(null);
  const [notice, setNotice] = useState("");
  const [revoking, setRevoking] = useState(false);
  const lifetime = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await request(grantPath, { signal });
        if (!response.ok) throw Error("Doc approvals unavailable");
        const { grants } = grantList.parse(await response.json());
        if (!signal.aborted) setGrants(grants);
      } catch {
        if (!signal.aborted) setNotice("Couldn’t load Doc approvals.");
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        setGrants(null);
        setNotice("");
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function revoke(id: string) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || revoking) return;
    setRevoking(true);
    setNotice("");
    try {
      const response = await request(`${grantPath}/${encodeURIComponent(id)}/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
        signal,
      });
      if (!response.ok) throw Error("Doc approval revocation failed");
      if (!signal.aborted) setGrants((saved) => saved?.filter((grant) => grant.id !== id) ?? null);
    } catch {
      if (!signal.aborted) setNotice("Couldn’t revoke the Doc approval. Try again.");
    } finally {
      if (!signal.aborted) setRevoking(false);
    }
  }

  return (
    <section className="card" id="docApprovals" aria-labelledby="docGrantsTitle">
      <h2 id="docGrantsTitle">Doc approvals</h2>
      {grants?.map((scope) => (
        <div key={scope.id}>
          <ApprovalDetails scope={scope} />
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={revoking}
            onClick={() => void revoke(scope.id)}
          >
            Revoke
          </button>
        </div>
      ))}
      {grants?.length === 0 && <p>No active approvals.</p>}
      {notice && <p role="status">{notice}</p>}
      {!grants && notice && (
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          onClick={() => {
            const signal = lifetime.current?.signal;
            if (signal && !signal.aborted) {
              setNotice("");
              void load(signal);
            }
          }}
        >
          Retry approvals
        </button>
      )}
    </section>
  );
}

export function mountDocLinkSettings(element: Element, request: DocLinkRequest) {
  createBoundedRoot(element, "doc-link-settings").render(
    <>
      <PartnerErrorBoundary area="doc-link-settings">
        <DocLinkSettings request={request} />
      </PartnerErrorBoundary>
      <PartnerErrorBoundary area="doc-standing-job-settings">
        <DocStandingJobSettings request={request} />
      </PartnerErrorBoundary>
      <PartnerErrorBoundary area="doc-action-preference-settings">
        <DocActionPreferenceSettings request={request} />
      </PartnerErrorBoundary>
      <PartnerErrorBoundary area="doc-preference-settings">
        <DocPreferenceSettings request={request} />
      </PartnerErrorBoundary>
      <PartnerErrorBoundary area="doc-grant-settings">
        <DocGrantSettings request={request} />
      </PartnerErrorBoundary>
    </>,
  );
}
