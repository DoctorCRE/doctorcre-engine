import { z } from "zod";
import type {
  DocPresentationEditChange,
  DocPresentationEditProposal,
  DocPresentationEditReceipt,
} from "../../../../shared/doc.ts";
import { presentationDocFocus, presentationDocHref, setDocFocus } from "../doc-companion.ts";
import { dom } from "../dom.ts";
import { readAppResponseJson, reportAppFailure } from "../failure-report.ts";
import { mountLiveRefresh } from "../live-channel.ts";
import type { PresentationWorkspace } from "./workspace.ts";

async function defaultDocFetch(path: string, options?: RequestInit) {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  return sessionFetch(path, options);
}

const guidanceRefSchema = z.object({ itemId: z.string(), version: z.int().positive() });

const presentationFactChangeSchema = z.object({
  field: z.string(),
  value: z.string(),
  sources: z.array(z.string()),
});

const presentationEditChangeSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("dropCandidate"),
    candidateId: z.string(),
    label: z.string(),
    displayNumber: z.int().positive(),
    removedStopIds: z.array(z.string()),
  }),
  z.object({
    op: z.literal("setWebsiteOrder"),
    candidateIds: z.array(z.string()),
    labels: z.array(z.string()),
    movedCandidateIds: z.array(z.string()),
  }),
  z.object({
    op: z.literal("setTourOrder"),
    stopIds: z.array(z.string()),
    labels: z.array(z.string()),
    infeasibleWarnings: z.array(z.string()),
  }),
  z.object({
    op: z.literal("setSourcedFact"),
    candidateId: z.string(),
    label: z.string(),
    fields: z.array(z.string()),
    details: z.array(presentationFactChangeSchema).default([]),
  }),
  z.object({
    op: z.literal("setWebsiteNote"),
    candidateId: z.string(),
    label: z.string(),
    fields: z.tuple([z.literal("websiteNote")]),
    note: z.string().nullable(),
  }),
]) satisfies z.ZodType<DocPresentationEditChange>;

const presentationEditProposalSchema = z.object({
  kind: z.literal("presentation_edit"),
  deal_id: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  preview_href: z.string(),
  base_revision: z.int().min(0),
  summary: z.string(),
  changes: z.array(presentationEditChangeSchema).min(1),
  guidance_refs: z.array(guidanceRefSchema),
}) satisfies z.ZodType<DocPresentationEditProposal>;

const presentationEditReceiptSchema = z.object({
  kind: z.literal("presentation_edit"),
  deal_id: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  base_revision: z.int().min(0),
  revision: z.int().positive(),
}) satisfies z.ZodType<DocPresentationEditReceipt>;

const skillSessionSchema = z.object({
  skill: z.literal("presentation"),
  title: z.string(),
  conversation_id: z.string().nullable(),
  state: z.enum(["not_started", "working", "waiting_on_you", "done"]),
});

const turnAnswerSchema = z.object({
  kind: z.enum(["answer", "clarification", "refusal"]),
  text: z.string().nullable(),
  proposal: presentationEditProposalSchema.nullable().optional().catch(null),
});

const turnSchema = z.object({
  id: z.string(),
  position: z.int().positive(),
  question: z.string(),
  state: z.enum(["queued", "working", "waiting", "failed", "answered", "cancelled"]),
  answer: turnAnswerSchema.nullable().catch(null),
  confirmation: presentationEditReceiptSchema.nullable().catch(null),
});

const conversationSchema = z.object({
  conversation: z.object({ id: z.string(), title: z.string() }),
  turns: z.array(turnSchema),
});

const turnPostSchema = z.object({
  conversation_id: z.string(),
  turn_id: z.string(),
});

const confirmResponseSchema = z.object({
  result: presentationEditReceiptSchema,
  replayed: z.literal(true).optional(),
});

type PanelTurn = z.infer<typeof turnSchema>;

const DEFAULT_POLL_INTERVAL_MS = 1_500;
const MAX_POLL_ATTEMPTS = 120;

export type PresentationDocPanelOptions = {
  dealLabel?: string | undefined;
  fetchDoc?: typeof defaultDocFetch | undefined;
  onApplied?: ((receipt: DocPresentationEditReceipt) => void) | undefined;
  pollIntervalMs?: number | undefined;
};

function renderChangeItem(doc: Document, change: DocPresentationEditChange): HTMLElement {
  const { el } = dom(doc);
  switch (change.op) {
    case "dropCandidate":
      return el(
        "li",
        { "data-op": change.op, "data-candidate-id": change.candidateId },
        el("strong", null, `Drop #${change.displayNumber} · ${change.label}`),
        el("span", { class: "presentation-doc__meta" }, ` (ID: ${change.candidateId})`),
        change.removedStopIds.length > 0
          ? el("p", { role: "alert" }, `Also removes staged tour stop(s): ${change.removedStopIds.join(", ")}`)
          : null,
      );
    case "setWebsiteOrder":
      return el(
        "li",
        { "data-op": change.op },
        el("strong", null, `Website order · ${change.labels.join(" → ")}`),
        el("span", { class: "presentation-doc__meta" }, ` (IDs: ${change.candidateIds.join(", ")})`),
      );
    case "setTourOrder":
      return el(
        "li",
        { "data-op": change.op },
        el("strong", null, `Tour stop order · ${change.labels.join(" → ")}`),
        el("span", { class: "presentation-doc__meta" }, ` (Stops: ${change.stopIds.join(", ")})`),
        change.infeasibleWarnings.length > 0
          ? el(
              "ul",
              { role: "alert", class: "presentation-doc__warnings" },
              change.infeasibleWarnings.map((warning) => el("li", null, warning)),
            )
          : null,
      );
    case "setSourcedFact":
      return el(
        "li",
        { "data-op": change.op, "data-candidate-id": change.candidateId },
        el("strong", null, `Update sourced fact(s) on ${change.label}`),
        el(
          "span",
          { class: "presentation-doc__meta" },
          ` (ID: ${change.candidateId} · Fields: ${change.fields.join(", ")})`,
        ),
        change.details.length > 0
          ? el(
              "ul",
              { class: "presentation-doc__fact-details" },
              change.details.map((detail) =>
                el(
                  "li",
                  null,
                  el("strong", null, `${detail.field}: `),
                  detail.value,
                  detail.sources.length > 0
                    ? el("span", { class: "presentation-doc__source" }, ` · Source: ${detail.sources.join("; ")}`)
                    : null,
                ),
              ),
            )
          : null,
      );
    case "setWebsiteNote":
      return el(
        "li",
        { "data-op": change.op, "data-candidate-id": change.candidateId },
        el(
          "strong",
          null,
          change.note === null ? `Clear website note on ${change.label}` : `Set website note on ${change.label}`,
        ),
        el(
          "span",
          { class: "presentation-doc__meta" },
          ` (ID: ${change.candidateId} · Fields: ${change.fields.join(", ")})`,
        ),
        change.note !== null ? el("p", { class: "presentation-doc__note-preview" }, change.note) : null,
      );
  }
}

export function mountPresentationDocPanel(
  host: HTMLElement,
  workspace: PresentationWorkspace,
  options: PresentationDocPanelOptions = {},
) {
  const doc = host.ownerDocument;
  const { el } = dom(doc);
  const fetchDoc = options.fetchDoc ?? defaultDocFetch;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const lifecycle = new AbortController();
  const focus = presentationDocFocus(workspace.deal, options.dealLabel);
  const releaseFocus = setDocFocus(focus);

  let conversationId: string | null = null;
  let turns: PanelTurn[] = [];
  let busy = false;
  let statusText = "";
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let pollAttempts = 0;
  let polling = false;
  const dismissedTurns = new Set<string>();
  const pendingConfirmKeys = new Map<string, string>();
  const pendingOperations = new Set<Promise<unknown>>();

  const headerRevision = el("span", { class: "presentation-doc__revision" });
  const openFullLink = el(
    "a",
    { class: "presentation-doc__full-link", href: presentationDocHref(workspace.deal) },
    "Open full Doc",
  );
  const statusEl = el("p", { role: "status", class: "presentation-doc__status" });
  const suggestionsBox = el("div", { class: "presentation-doc__suggestions" });
  const turnList = el("ol", { class: "presentation-doc__turns", "aria-label": "Presentation Doc conversation" });
  const input = el("textarea", {
    name: "presentationDocQuestion",
    rows: 2,
    placeholder: "Ask Doc to edit this presentation",
    "aria-label": "Ask Doc to edit this presentation",
  });
  const submit = el("button", { type: "submit", class: "btn" }, "Ask Doc");
  const form = el("form", { class: "presentation-doc__composer" }, input, submit);
  const container = el(
    "section",
    { class: "presentation-doc-panel", "aria-label": "Ask Doc", "data-deal": workspace.deal },
    el("header", { class: "presentation-doc__head" }, el("h3", null, "Ask Doc"), headerRevision, openFullLink),
    suggestionsBox,
    turnList,
    statusEl,
    form,
  );
  host.replaceChildren(container);

  function track<T>(promise: Promise<T>): Promise<T> {
    pendingOperations.add(promise);
    void promise.finally(() => pendingOperations.delete(promise));
    return promise;
  }

  function requestSignal() {
    return AbortSignal.any([lifecycle.signal, AbortSignal.timeout(12_000)]);
  }

  function render() {
    if (lifecycle.signal.aborted) return;
    const rev = workspace.draft?.revision;
    headerRevision.textContent = rev === undefined ? "" : `Draft revision ${rev}`;
    openFullLink.href = conversationId
      ? `/doc-chats?chat=${encodeURIComponent(conversationId)}`
      : presentationDocHref(workspace.deal);
    statusEl.textContent = statusText;
    submit.disabled = busy;
    input.disabled = busy;

    if (turns.length === 0) {
      suggestionsBox.replaceChildren(
        ...focus.suggestions.map(({ label, question }) => {
          const button = el("button", { type: "button", class: "btn btn-quiet" }, label);
          button.disabled = busy;
          button.addEventListener("click", () => {
            input.value = question;
            input.focus();
          });
          return button;
        }),
      );
    } else {
      suggestionsBox.replaceChildren();
    }

    turnList.replaceChildren(
      ...turns.map((turn) => {
        const answer = turn.answer;
        const proposal =
          answer?.kind === "answer" && answer.proposal && answer.proposal.deal_id === workspace.deal
            ? answer.proposal
            : null;
        const confirmed =
          turn.confirmation &&
          proposal &&
          turn.confirmation.deal_id === proposal.deal_id &&
          turn.confirmation.sha256 === proposal.sha256 &&
          turn.confirmation.base_revision === proposal.base_revision
            ? turn.confirmation
            : null;
        const stale =
          proposal !== null && workspace.draft !== undefined && workspace.draft.revision !== proposal.base_revision;

        let proposalCard: HTMLElement | null = null;
        if (proposal) {
          const actions = confirmed
            ? el("p", { class: "presentation-doc__applied" }, `Applied to draft revision ${confirmed.revision}`)
            : dismissedTurns.has(turn.id)
              ? el("p", { class: "presentation-doc__dismissed" }, "Dismissed")
              : el(
                  "div",
                  { class: "presentation-doc__proposal-actions" },
                  (() => {
                    const apply = el(
                      "button",
                      { type: "button", class: "btn", "data-action": "apply-presentation-edit" },
                      "Apply change",
                    );
                    apply.disabled = busy || stale;
                    apply.addEventListener("click", () => {
                      void track(applyProposal(turn.id, proposal));
                    });
                    const dismiss = el(
                      "button",
                      { type: "button", class: "btn btn-quiet", "data-action": "dismiss-presentation-edit" },
                      "Dismiss",
                    );
                    dismiss.disabled = busy;
                    dismiss.addEventListener("click", () => {
                      dismissedTurns.add(turn.id);
                      statusText = "Proposal dismissed. Active draft unchanged.";
                      render();
                    });
                    return [apply, dismiss];
                  })(),
                );
          proposalCard = el(
            "section",
            {
              class: "presentation-doc__proposal",
              "data-proposal-kind": proposal.kind,
              "data-proposal-sha256": proposal.sha256,
            },
            el("p", { class: "presentation-doc__proposal-summary" }, proposal.summary),
            el("p", { class: "presentation-doc__proposal-rev" }, `Base draft revision ${proposal.base_revision}`),
            el(
              "ul",
              { class: "presentation-doc__changes" },
              proposal.changes.map((change) => renderChangeItem(doc, change)),
            ),
            proposal.guidance_refs.length > 0
              ? el(
                  "p",
                  { class: "presentation-doc__guidance" },
                  `Guidance: ${proposal.guidance_refs.map(({ itemId, version }) => `${itemId} v${version}`).join(", ")}`,
                )
              : null,
            stale && !confirmed
              ? el(
                  "p",
                  { role: "alert" },
                  `Draft moved to revision ${workspace.draft?.revision}. Ask Doc for a fresh proposal.`,
                )
              : null,
            actions,
          );
        }

        return el(
          "li",
          { class: "presentation-doc__turn", "data-turn-id": turn.id },
          el("p", { class: "presentation-doc__question" }, turn.question),
          answer
            ? el("p", { class: "presentation-doc__answer", "data-answer-kind": answer.kind }, answer.text ?? "")
            : el(
                "p",
                { class: "presentation-doc__state" },
                turn.state === "failed" ? "Doc could not finish this turn." : "Doc is working…",
              ),
          proposalCard,
        );
      }),
    );
  }

  function hasPendingTurn() {
    return turns.some((turn) => turn.state === "queued" || turn.state === "working" || turn.state === "waiting");
  }

  function clearPoll() {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  }

  function schedulePollIfNeeded() {
    clearPoll();
    if (lifecycle.signal.aborted || !conversationId || !hasPendingTurn() || pollAttempts >= MAX_POLL_ATTEMPTS) {
      return;
    }
    // eslint-disable-next-line no-restricted-syntax -- Bounded fallback poll for pending Doc turn until completion or panel dispose.
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void track(pollConversation());
    }, pollIntervalMs);
  }

  async function pollConversation() {
    if (lifecycle.signal.aborted || !conversationId || polling) return;
    polling = true;
    pollAttempts += 1;
    try {
      await loadConversation(conversationId);
    } catch (error) {
      reportAppFailure("Could not refresh presentation Doc conversation.", error);
      schedulePollIfNeeded();
    } finally {
      polling = false;
    }
  }

  function refreshActiveConversation() {
    if (lifecycle.signal.aborted || !conversationId) return;
    pollAttempts = 0;
    void track(pollConversation());
  }

  async function loadConversation(id: string) {
    const response = await fetchDoc(`/api/engine/doc/conversations/${encodeURIComponent(id)}`, {
      signal: requestSignal(),
    });
    if (!response.ok) throw new Error("Could not load presentation Doc chat.");
    const parsed = conversationSchema.parse(
      await readAppResponseJson(response, "Could not read presentation Doc chat."),
    );
    if (lifecycle.signal.aborted) return;
    conversationId = parsed.conversation.id;
    turns = parsed.turns;
    render();
    schedulePollIfNeeded();
  }

  async function reload() {
    if (lifecycle.signal.aborted) return;
    clearPoll();
    pollAttempts = 0;
    const response = await fetchDoc(
      `/api/engine/doc/skill-sessions/deal/${encodeURIComponent(workspace.deal)}/presentation`,
      { signal: requestSignal() },
    );
    if (!response.ok) {
      statusText = "Could not load Doc session.";
      render();
      return;
    }
    const session = skillSessionSchema.parse(await readAppResponseJson(response, "Could not read Doc session."));
    if (lifecycle.signal.aborted) return;
    conversationId = session.conversation_id;
    if (conversationId) {
      await loadConversation(conversationId);
    } else {
      turns = [];
      render();
    }
  }

  async function applyProposal(turnId: string, proposal: DocPresentationEditProposal) {
    if (busy || lifecycle.signal.aborted) return;
    busy = true;
    statusText = "Applying presentation change…";
    render();
    const idempotency_key = pendingConfirmKeys.get(turnId) ?? crypto.randomUUID();
    pendingConfirmKeys.set(turnId, idempotency_key);
    try {
      const response = await fetchDoc(`/api/engine/doc/turns/${encodeURIComponent(turnId)}/confirmation`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: requestSignal(),
        body: JSON.stringify({
          idempotency_key,
          edits: {
            kind: "presentation_edit",
            deal_id: workspace.deal,
            sha256: proposal.sha256,
            base_revision: proposal.base_revision,
          },
        }),
      });
      if (lifecycle.signal.aborted) return;
      if (response.status === 409) {
        pendingConfirmKeys.delete(turnId);
        statusText =
          "The presentation draft or guidance changed since this proposal was prepared. Ask Doc for a fresh proposal.";
        try {
          await workspace.load();
        } catch (error) {
          reportAppFailure("Could not reload presentation draft after conflict.", error);
        }
        return;
      }
      if (!response.ok) {
        statusText = "Could not apply this proposal. Try again.";
        return;
      }
      const confirmed = confirmResponseSchema.parse(
        await readAppResponseJson(response, "Could not read confirmation result."),
      );
      if (lifecycle.signal.aborted) return;
      pendingConfirmKeys.delete(turnId);
      turns = turns.map((row) => (row.id === turnId ? { ...row, confirmation: confirmed.result } : row));
      statusText = `Applied to draft revision ${confirmed.result.revision}.`;
      await workspace.load();
      options.onApplied?.(confirmed.result);
    } catch {
      if (!lifecycle.signal.aborted) {
        statusText = "Could not apply this proposal. Try again.";
      }
    } finally {
      if (!lifecycle.signal.aborted) {
        busy = false;
        render();
      }
    }
  }

  async function ask(question: string) {
    const trimmed = question.trim();
    if (!trimmed || busy || lifecycle.signal.aborted) return;
    busy = true;
    statusText = "Asking Doc…";
    render();
    try {
      const response = await fetchDoc("/api/engine/doc/turns", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: requestSignal(),
        body: JSON.stringify({
          idempotency_key: crypto.randomUUID(),
          question: trimmed,
          ...(conversationId
            ? { conversation_id: conversationId }
            : { context: { kind: "deal", id: workspace.deal, skill: "presentation" } }),
        }),
      });
      if (lifecycle.signal.aborted) return;
      if (!response.ok) {
        statusText = "Could not send your request to Doc.";
        return;
      }
      const posted = turnPostSchema.parse(await readAppResponseJson(response, "Could not read Doc turn receipt."));
      conversationId = posted.conversation_id;
      input.value = "";
      statusText = "";
      pollAttempts = 0;
      await loadConversation(conversationId);
    } catch {
      if (!lifecycle.signal.aborted) statusText = "Could not send your request to Doc.";
    } finally {
      if (!lifecycle.signal.aborted) {
        busy = false;
        render();
      }
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void track(ask(input.value));
  });

  const unsubscribeWorkspace = workspace.subscribe(() => render());
  const unsubscribeLive = mountLiveRefresh(doc, ["doc-turn"], () => refreshActiveConversation(), {
    onResume: () => refreshActiveConversation(),
  });
  render();
  const ready = track(
    reload().catch((error) => {
      reportAppFailure("Could not load presentation Doc session.", error);
      if (!lifecycle.signal.aborted) {
        statusText = "Could not load Doc session.";
        render();
      }
    }),
  );

  return {
    ready,
    get conversationId() {
      return conversationId;
    },
    reload: () => track(reload()),
    async flush() {
      const first = [...pendingOperations];
      if (first.length) await Promise.allSettled(first);
      const next = [...pendingOperations];
      if (next.length) await Promise.allSettled(next);
    },
    dispose() {
      clearPoll();
      unsubscribeLive();
      lifecycle.abort();
      unsubscribeWorkspace();
      releaseFocus();
      pendingConfirmKeys.clear();
      dismissedTurns.clear();
      host.replaceChildren();
    },
  };
}
