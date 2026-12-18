import { domElements } from "../../../js/navigation.js";
import { type CallChange, callChangeText, dayLabel } from "./call-change-words.ts";
import { sourceTime } from "./email-source-line.ts";

export { callChangeText, dayLabel };

export type AppliedCallChange = CallChange & {
  deal_name?: string | null | undefined;
  evidence_quote?: string | null | undefined;
  undone_at?: string | null | undefined;
};

export type CallOutcomeRecord = {
  session_id: string;
  call_date?: string | null | undefined;
  started_at?: string | null | undefined;
  applied?: readonly AppliedCallChange[] | null | undefined;
  open_cards?: readonly unknown[] | null | undefined;
};

type CallOutcomesClient = {
  readCallOutcomes(): Promise<{ calls?: readonly CallOutcomeRecord[] | null | undefined } | null | undefined>;
};

export type MountCallOutcomesOptions = {
  container: HTMLElement;
  client: () => CallOutcomesClient;
  openReview?: ((sessionId: string) => unknown) | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Refusals are answers for a partner, never developer text, and never retried.
const UNDO_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  overdue_action_changed:
    "A task this call closed was changed afterward, so this change can't be undone. Edit the deal's next step and tasks directly instead.",
  newer_change_exists: "That card changed again after the call. Edit it on the deal instead.",
  version_conflict: "That deal changed since this list loaded. Check it and press Undo again if it is still wrong.",
  stale_base_version: "That deal changed since this list loaded. Check it and press Undo again if it is still wrong.",
  applied_change_not_found: "That change is no longer on the deal. Open the deal to check it.",
  partner_required: "Only Joe or Dell can undo a change from the call.",
});

export function undoRefusal(error: unknown): string {
  const payload = isRecord(error) && isRecord(error.payload) ? error.payload : null;
  const code = typeof payload?.error === "string" ? payload.error : "";
  return (
    (code && Object.hasOwn(UNDO_REFUSALS, code) ? UNDO_REFUSALS[code] : undefined) ??
    "The change could not be undone. Open the deal to check it."
  );
}

type El = ReturnType<typeof domElements>["el"];

function appliedChangeRow(el: El, change: AppliedCallChange): HTMLElement {
  const undone = Boolean(change.undone_at);
  return el(
    "li",
    { class: `call-outcome-change${undone ? " undone" : ""}` },
    "\n        ",
    el(
      "div",
      null,
      el("b", null, String(change.deal_name || "Deal")),
      el("span", null, String(callChangeText(change))),
      "\n        ",
      el("q", null, String(change.evidence_quote ?? "")),
    ),
    "\n        ",
    undone ? el("span", { class: "call-outcome-badge" }, "Undone") : "",
    "\n      ",
  );
}

function callOutcomeTitle(call: CallOutcomeRecord, calls: readonly CallOutcomeRecord[]): string {
  const time = call.started_at ? sourceTime(call.started_at) : "";
  const matching = calls
    .filter(
      (other) => other.call_date === call.call_date && (other.started_at ? sourceTime(other.started_at) : "") === time,
    )
    .map((other) => other.session_id)
    .sort();
  const suffix = matching.length > 1 ? ` · call ${matching.indexOf(call.session_id) + 1}` : "";
  return `Applied from the ${dayLabel(call.call_date)} pipeline call${time ? ` · ${time}` : ""}${suffix}`;
}

export function callOutcomeCards(document: Document, calls: readonly CallOutcomeRecord[]): HTMLElement[] {
  const { el } = domElements(document);
  return calls.map((call) => {
    const applied = Array.isArray(call.applied) ? call.applied : [];
    const open = Array.isArray(call.open_cards) ? call.open_cards.length : 0;
    const title = callOutcomeTitle(call, calls);
    const rows = applied.map((change) => appliedChangeRow(el, change));
    return el(
      "section",
      { class: "call-outcome", "data-call-session": call.session_id ?? "", "aria-label": title },
      "\n      ",
      el(
        "header",
        null,
        el("h4", null, title),
        "\n      ",
        el(
          "button",
          { type: "button", class: "call-outcome-action primary-action", "data-call-open-review": "" },
          "Review call",
        ),
      ),
      "\n      ",
      el("ul", null, rows),
      "\n      ",
      open
        ? el(
            "p",
            { class: "call-outcome-note" },
            el(
              "button",
              { type: "button", class: "call-outcome-link", "data-call-open-cards": "" },
              open,
              " item",
              open === 1 ? "" : "s",
              " from this call still need",
              open === 1 ? "s" : "",
              " Joe or Dell to decide",
            ),
          )
        : "",
      "\n    ",
    );
  });
}

const uncheckedNotice = (el: El): HTMLElement =>
  el(
    "p",
    { class: "call-outcome-note", role: "status" },
    "Couldn't check for changes from the pipeline call.\n  ",
    el("button", { type: "button", class: "call-outcome-action", "data-call-recheck": "" }, "Check again"),
  );

function errorStatus(error: unknown): number | undefined {
  return isRecord(error) && typeof error.status === "number" ? error.status : undefined;
}

export function mountCallOutcomes({ container, client, openReview }: MountCallOutcomesOptions) {
  const { el } = domElements(container.ownerDocument);
  let calls: readonly CallOutcomeRecord[] = [];
  let unchecked = false;
  let disposed = false;
  const paint = () => {
    if (disposed) return;
    if (unchecked) {
      container.replaceChildren(uncheckedNotice(el));
      container.hidden = false;
      return;
    }
    container.replaceChildren(...callOutcomeCards(container.ownerDocument, calls));
    container.hidden = calls.length === 0;
  };
  async function refresh(): Promise<void> {
    if (disposed) return;
    try {
      const answer = await client().readCallOutcomes();
      if (disposed) return;
      calls = Array.isArray(answer?.calls) ? answer.calls : [];
      unchecked = false;
    } catch (error) {
      if (disposed) return;
      calls = [];
      const status = errorStatus(error);
      unchecked = status !== 401 && status !== 403;
    }
    paint();
  }
  const inside = (node: Node | null | undefined): node is Node => node != null && container.contains(node);
  const hasClosest = (value: unknown): value is Element =>
    typeof value === "object" && value !== null && "closest" in value && typeof value.closest === "function";
  const hasDataset = (value: unknown): value is HTMLElement =>
    typeof value === "object" && value !== null && "dataset" in value && typeof value.dataset === "object";
  async function click(event: Event): Promise<unknown> {
    if (disposed) return undefined;
    const target = event.target;
    if (!hasClosest(target)) return undefined;
    if (inside(target.closest("[data-call-recheck]"))) return refresh();
    const open = target.closest("[data-call-open-cards], [data-call-open-review]");
    if (inside(open) && hasClosest(open)) {
      const section = open.closest("[data-call-session]");
      const session = hasDataset(section) ? section.dataset.callSession : undefined;
      if (session && calls.some((call) => call.session_id === session)) return openReview?.(session);
      return undefined;
    }
    return undefined;
  }
  container.addEventListener("click", click);
  return {
    refresh,
    click,
    dispose() {
      disposed = true;
      calls = [];
      container.replaceChildren();
      container.hidden = true;
      container.removeEventListener("click", click);
    },
  };
}
