import { type ClientProgressEmail, type ProgressChange, progressSections } from "../../../shared/client-progress.ts";
import { readAppResponseJson } from "./failure-report.ts";

type ClientCopyPreview = { snapshot_id: string; content: string } & Partial<{
  since: string | null;
  changes: ProgressChange[];
  plan_changed: boolean;
}>;
type ClientCopyClient = {
  prepareClientCopy(deal: string): Promise<ClientCopyPreview>;
  approveClientCopy(deal: string, snapshot: string): Promise<{ snapshot_id: string }>;
  downloadClientCopy(deal: string, snapshot: string): Promise<Blob>;
};
type UpdateChannels = {
  draftEmail(deal: string, snapshot: string): Promise<Pick<ClientProgressEmail, "subject" | "body">>;
  shareInPortal(deal: string, snapshot: string): Promise<void>;
  clipboard(): Pick<Clipboard, "writeText">;
};
type ClientCopyView = { deal: string; canPrepare: boolean; latestReleased: string | null };

/** The Engine's refusal code, kept on the error the client threw. */
export function refusalOf(error: unknown) {
  if (!(error instanceof Error) || !("payload" in error)) return null;
  const { payload } = error;
  return typeof payload === "object" && payload !== null && "error" in payload && typeof payload.error === "string"
    ? payload.error
    : null;
}

async function channelSave(deal: string, snapshot: string, channel: "email-draft" | "portal-release") {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  const response = await sessionFetch(
    `/api/engine/deals/${encodeURIComponent(deal)}/playbook-snapshots/${encodeURIComponent(snapshot)}/${channel}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  const payload = await readAppResponseJson(response, "Could not read the client update response.");
  if (!response.ok) throw Object.assign(new Error(`engine ${response.status}`), { status: response.status, payload });
  return payload;
}

function emailDraftOf(value: unknown): Pick<ClientProgressEmail, "subject" | "body"> {
  if (
    typeof value === "object" &&
    value !== null &&
    "subject" in value &&
    typeof value.subject === "string" &&
    "body" in value &&
    typeof value.body === "string"
  )
    return { subject: value.subject, body: value.body };
  throw new Error("Email draft unavailable");
}

/** The one way an approved update reaches the portal: the Engine rechecks it and replaces the live copy. */
export async function shareInPortal(deal: string, snapshot: string) {
  await channelSave(deal, snapshot, "portal-release");
}

const sessionChannels: UpdateChannels = {
  draftEmail: async (deal, snapshot) => emailDraftOf(await channelSave(deal, snapshot, "email-draft")),
  shareInPortal,
  clipboard: () => navigator.clipboard,
};

const sectionLabels = new Map<string, string>(progressSections);

function changeList(document: Document, preview: ClientCopyPreview) {
  const paragraph = (text: string) => Object.assign(document.createElement("p"), { textContent: text });
  if (!preview.changes) return [];
  if (preview.since === null) return [paragraph("This is the first update for this client.")];
  if (!preview.changes.length)
    return [
      paragraph(
        preview.plan_changed
          ? "Only the plan guidance changed."
          : "The text matches the last update. Who can open the portal, or a source behind the update, changed.",
      ),
    ];
  return preview.changes.map(({ section, added, removed }) => {
    const list = document.createElement("ul");
    list.setAttribute("aria-label", sectionLabels.get(section) ?? section);
    for (const [prefix, lines] of [
      ["New", added],
      ["No longer listed", removed],
    ] as const)
      for (const line of lines)
        list.append(Object.assign(document.createElement("li"), { textContent: `${prefix}: ${line}` }));
    const heading = Object.assign(document.createElement("h4"), { textContent: sectionLabels.get(section) ?? section });
    const group = document.createElement("div");
    group.append(heading, list);
    return group;
  });
}

export const updateMessages = {
  prepareFailed: "Couldn’t prepare the client copy. Try again.",
  unchanged: "No material changes since the last update. There is nothing new to send.",
  approved: "Update approved. Copy the email draft or share it in the portal. Each is separate.",
  stale: "This update no longer matches the deal. Prepare a new one before sending it.",
  emailCopied: "Email draft copied. Nothing was sent.",
  confirmShare: "Contacts on this deal will see this update in the portal.",
  shared: "Shared in the client portal. No email was sent.",
};

export function mountClientCopy(
  host: HTMLElement,
  { deal, canPrepare, latestReleased }: ClientCopyView,
  client: ClientCopyClient,
  channels: UpdateChannels = sessionChannels,
) {
  host.innerHTML = `<section aria-labelledby="deal-client-copy-title">
    <h2 id="deal-client-copy-title">Client copy</h2>
    <button class="btn" type="button" data-prepare>Prepare update</button>
    <p role="status"></p>
    <div class="deal-document-text" hidden>
      <h3 id="deal-client-copy-changes">What changed since the last update</h3>
      <div aria-labelledby="deal-client-copy-changes" role="group" data-changes></div>
      <h3 id="deal-client-copy-preview">Client copy preview</h3>
      <pre aria-labelledby="deal-client-copy-preview"></pre>
    </div>
    <button class="btn btn-primary" type="button" data-approve hidden>Approve</button>
    <button class="btn" type="button" data-download hidden>Download approved copy</button>
    <button class="btn" type="button" data-email hidden>Copy email draft</button>
    <button class="btn" type="button" data-share hidden>Share in portal</button>
    <button class="btn btn-primary" type="button" data-confirm-share hidden>Confirm share in portal</button>
    <button class="btn btn-quiet" type="button" data-cancel-share hidden>Cancel</button>
  </section>`;
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`[data-${name}]`);
  const prepare = button("prepare");
  const approve = button("approve");
  const download = button("download");
  const email = button("email");
  const share = button("share");
  const confirmShare = button("confirm-share");
  const cancelShare = button("cancel-share");
  const status = host.querySelector<HTMLElement>('[role="status"]');
  const previewBox = host.querySelector<HTMLElement>(".deal-document-text");
  const changes = host.querySelector<HTMLElement>("[data-changes]");
  const content = host.querySelector("pre");
  if (
    !prepare ||
    !approve ||
    !download ||
    !email ||
    !share ||
    !confirmShare ||
    !cancelShare ||
    !status ||
    !previewBox ||
    !changes ||
    !content
  )
    return;

  let preview: ClientCopyPreview | null = null;
  let released = latestReleased;
  let confirming = false;
  prepare.hidden = !canPrepare;
  const controls = [prepare, approve, download, email, share, confirmShare, cancelShare];

  const paint = () => {
    content.textContent = preview?.content ?? "";
    changes.replaceChildren(...(preview ? changeList(host.ownerDocument, preview) : []));
    changes.previousElementSibling?.toggleAttribute("hidden", !changes.childElementCount);
    previewBox.hidden = approve.hidden = preview === null;
    download.hidden = email.hidden = share.hidden = released === null;
    share.hidden ||= confirming;
    confirmShare.hidden = cancelShare.hidden = !confirming;
  };
  paint();

  const run = async (action: () => Promise<void>, fallback: string) => {
    for (const control of controls) control.disabled = true;
    status.textContent = "";
    try {
      await action();
    } catch {
      status.textContent = fallback;
    } finally {
      for (const control of controls) control.disabled = false;
      paint();
    }
  };

  /** A channel refused because its sources moved needs a fresh update, not a retry. */
  const deliver = async (send: () => Promise<void>) => {
    try {
      await send();
    } catch (error) {
      if (refusalOf(error) !== "preview_changed") throw error;
      status.textContent = updateMessages.stale;
    }
  };

  const prepareUpdate = async () => {
    try {
      preview = await client.prepareClientCopy(deal);
    } catch (error) {
      if (refusalOf(error) !== "no_material_change") throw error;
      preview = null;
      status.textContent = updateMessages.unchanged;
    }
  };

  prepare.addEventListener("click", () => {
    confirming = false;
    void run(prepareUpdate, updateMessages.prepareFailed);
  });

  approve.addEventListener("click", () => {
    if (!preview) return;
    const { snapshot_id } = preview;
    void run(async () => {
      try {
        const approved = await client.approveClientCopy(deal, snapshot_id);
        released = approved.snapshot_id;
        preview = null;
        status.textContent = updateMessages.approved;
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal === "no_material_change") {
          preview = null;
          status.textContent = updateMessages.unchanged;
          return;
        }
        if (refusal !== "preview_changed") throw error;
        preview = null;
        if (!host.isConnected) return;
        try {
          await prepareUpdate();
          if (preview) status.textContent = "The client copy changed. Review the new preview before approving.";
        } catch {
          status.textContent = "The client copy changed. Choose Prepare update to see the new preview.";
        }
      }
    }, "Couldn’t confirm approval. Try again.");
  });

  download.addEventListener("click", () => {
    if (!released) return;
    const snapshot = released;
    void run(async () => {
      const blob = await client.downloadClientCopy(deal, snapshot);
      if (!host.isConnected) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);
      try {
        link.href = url;
        link.download = "playbook.txt";
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    }, "Couldn’t download the client copy. Try again.");
  });

  email.addEventListener("click", () => {
    if (!released) return;
    const snapshot = released;
    void run(
      () =>
        deliver(async () => {
          const draft = await channels.draftEmail(deal, snapshot);
          await channels.clipboard().writeText(`Subject: ${draft.subject}\n\n${draft.body}`);
          status.textContent = updateMessages.emailCopied;
        }),
      "Couldn’t copy the email draft. Try again.",
    );
  });

  share.addEventListener("click", () => {
    confirming = true;
    paint();
    status.textContent = updateMessages.confirmShare;
    confirmShare.focus();
  });

  cancelShare.addEventListener("click", () => {
    confirming = false;
    paint();
    status.textContent = "";
    share.focus();
  });

  confirmShare.addEventListener("click", () => {
    if (!released) return;
    const snapshot = released;
    confirming = false;
    void run(
      () =>
        deliver(async () => {
          await channels.shareInPortal(deal, snapshot);
          status.textContent = updateMessages.shared;
          host.dispatchEvent(new Event("deal-client-portal-changed", { bubbles: true }));
        }),
      "Couldn’t share the update in the portal. Try again.",
    );
  });
}
