import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import type { CommandRequest } from "./command-feedback.ts";
import { homeWorkCard } from "./home-call-tasks.ts";
import { domChildren as childNodes, type DomChild, domElements } from "./navigation.ts";
import { sessionFetch } from "./private-session.ts";
import type { createRetainedCommands } from "./retained-commands.ts";

export type MeetingReview = { key: string; title: string; start: string; end: string };
type ReviewAction = "log" | "dismiss";
type ReviewDeal = { id: string; name: string; owner?: unknown };
type ReviewDecision =
  | { state: "submitting"; deal: ReviewDeal | undefined; action: ReviewAction; error?: undefined }
  | { state: "uncertain"; deal: ReviewDeal | undefined; action: ReviewAction; error: string }
  | { state: "failed"; action: ReviewAction; error: string; deal?: undefined };
type ReviewAnswer = { ok: true; notice: string };
type ReviewArgs = { idempotency_key: string };

export type MeetingReviewsView = {
  signedOut?: boolean | undefined;
  actor?: unknown;
  calendar?: unknown;
  deals?: readonly unknown[] | null | undefined;
};

export type MeetingReviewClient = {
  answerBoardQuestion(args: Readonly<CommandRequest>): Promise<unknown>;
  logActivity(args: Readonly<CommandRequest>): Promise<unknown>;
};

export type MountHomeMeetingReviewsOptions = {
  document: Document;
  client?: MeetingReviewClient | undefined;
  host: HTMLElement;
  engine?: boolean | undefined;
  onAnswer?: ((notice: string) => void) | undefined;
  onSaving?: ((saving: boolean) => void) | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const instant = (value: unknown): number | null =>
  text(value) && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

function meetingReview(row: unknown): (MeetingReview & { endsAt: number }) | null {
  if (!isRecord(row) || row.state !== "needs_review" || row.confirmed === true || row.dismissed === true) return null;
  const { key, title, start, end } = row;
  if (typeof key !== "string" || !/^[a-f0-9]{16}$/.test(key) || !text(title) || !text(start) || !text(end)) return null;
  const startsAt = instant(start);
  const endsAt = instant(end);
  if (startsAt === null || endsAt === null || endsAt <= startsAt) return null;
  return { key, title: title.trim(), start, end, endsAt };
}

/** The well-formed meeting reviews in a brief calendar section, newest first. */
export function meetingReviews(calendar: unknown): MeetingReview[] {
  const rows: readonly unknown[] =
    isRecord(calendar) && Array.isArray(calendar.follow_up_reviews) ? calendar.follow_up_reviews : [];
  return rows
    .flatMap((row) => {
      const review = meetingReview(row);
      return review ? [review] : [];
    })
    .sort((a, b) => b.endsAt - a.endsAt || a.key.localeCompare(b.key))
    .map(({ key, title, start, end }) => ({ key, title, start, end }));
}

const when = (review: MeetingReview): string => {
  const options: Intl.DateTimeFormatOptions = { timeZone: BUSINESS_TIME_ZONE, hour: "numeric", minute: "2-digit" };
  const day = new Date(review.start).toLocaleDateString(undefined, {
    timeZone: BUSINESS_TIME_ZONE,
    month: "short",
    day: "numeric",
  });
  return `${day}, ${new Date(review.start).toLocaleTimeString(undefined, options)} to ${new Date(review.end).toLocaleTimeString(undefined, options)}`;
};

const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

// Both answers share the engine receipt key so the first one wins across tabs.
async function engineReviewArgs(actor: string, key: string): Promise<ReviewArgs> {
  const identity = new TextEncoder().encode(JSON.stringify(["home-meeting-review", actor, key]));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", identity), 0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 15) | 128;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { idempotency_key: hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-") };
}

const receiptConflict = Symbol("receipt conflict");
const unknownAnswer = () =>
  Object.assign(new Error("Meeting answer could not be verified"), { code: "unknown_outcome" });
const isDismissal = (receipt: unknown, key: string): boolean =>
  isRecord(receipt) && receipt.key === key && instant(receipt.dismissed_at) !== null;

async function postReviewAnswer(path: string, args: Readonly<Record<string, unknown>>): Promise<unknown> {
  const response = await sessionFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(10_000),
  });
  const receipt: unknown = await response.json();
  if (response.status === 409 && isRecord(receipt) && receipt.error === "key_reuse") return receiptConflict;
  if (!response.ok)
    throw Object.assign(new Error("Meeting answer refused"), { status: response.status, payload: receipt });
  return receipt;
}

async function saveEngineReview({
  args,
  key,
  action,
  deal,
}: {
  args: Readonly<CommandRequest>;
  key: string;
  action: ReviewAction;
  deal?: ReviewDeal | undefined;
}): Promise<ReviewAnswer> {
  const dismiss = action === "dismiss";
  const dismissalPath = `/api/engine/calendar/reviews/${key}/dismissal`;
  const receipt = await postReviewAnswer(dismiss ? dismissalPath : "/api/engine/activities", args);
  if (receipt === receiptConflict) {
    // The shared receipt is committed, and a dismissal can be reconstructed from its key.
    const stored = dismiss ? receipt : await postReviewAnswer(dismissalPath, { idempotency_key: args.idempotency_key });
    if (stored === receiptConflict) return { ok: true, notice: "Meeting already logged." };
    if (isRecord(stored) && stored.replayed === true && isDismissal(stored, key))
      return { ok: true, notice: "Meeting already dismissed." };
    throw unknownAnswer();
  }
  if (!isRecord(receipt)) throw unknownAnswer();
  if (dismiss ? !isDismissal(receipt, key) : !uuid(receipt.activity_id) || typeof receipt.existing !== "boolean")
    throw unknownAnswer();
  const notice = dismiss
    ? receipt.replayed
      ? "Meeting already dismissed."
      : "Meeting dismissed."
    : receipt.existing || receipt.replayed
      ? "Meeting already logged."
      : `Meeting logged on ${deal?.name}.`;
  return { ok: true, notice };
}

export async function dismissMeetingReview(actor: string, key: string): Promise<ReviewAnswer> {
  const args = await engineReviewArgs(actor, key);
  return saveEngineReview({ args, key, action: "dismiss" });
}

function answerNotice(engine: boolean, receipt: unknown, action: ReviewAction, deal: ReviewDeal | undefined): string {
  if (engine) return isRecord(receipt) && typeof receipt.notice === "string" ? receipt.notice : "";
  return action === "dismiss" ? "" : `Meeting logged on ${deal?.name}.`;
}

function unsavedDecision(error: unknown, deal: ReviewDeal | undefined, action: ReviewAction): ReviewDecision {
  const dismiss = action === "dismiss";
  if (pendingRequestOf(error))
    return {
      state: "uncertain",
      deal,
      action,
      error: dismiss
        ? "Dismissal not confirmed yet. Check dismissal before choosing again."
        : "Not confirmed yet. Check the meeting log before choosing again.",
    };
  return {
    state: "failed",
    action,
    error: dismiss
      ? "The meeting was not dismissed. Try again."
      : "The meeting was not logged. Try again or choose another deal.",
  };
}

const isReviewDeal = (deal: unknown): deal is ReviewDeal => isRecord(deal) && text(deal.id) && text(deal.name);

const verifiedClientAnswer = (receipt: unknown, action: ReviewAction, key: string): boolean => {
  if (!isRecord(receipt) || receipt.ok !== true) return false;
  if (action !== "dismiss") return text(receipt.activity_id);
  const answer = receipt.answer;
  return isRecord(answer) && answer.question_id === key && answer.answer_text === "Dismiss";
};

const pendingRequestOf = (error: unknown): unknown => (isRecord(error) ? error.pendingRequest : undefined);

export function mountHomeMeetingReviews({
  document,
  client,
  host,
  engine = false,
  onAnswer,
  onSaving,
}: MountHomeMeetingReviewsOptions) {
  const { el } = domElements(document);
  let view: MeetingReviewsView = {};
  let actor: string | null = null;
  let handled = new Set<string>();
  let generation = 0;
  let disposed = false;
  let notice = "";
  let commands: ReturnType<typeof createRetainedCommands> | null | undefined;
  let openKey: string | null = null;
  const decisions = new Map<string, ReviewDecision>();
  const choices = new Map<string, string>();
  const deals = (): ReviewDeal[] => {
    const rows = (view.deals || []).filter(
      (deal): deal is ReviewDeal => isReviewDeal(deal) && (!engine || uuid(deal.id)),
    );
    return [...rows.filter((deal) => deal.owner === actor), ...rows.filter((deal) => deal.owner !== actor)];
  };
  const visible = (): MeetingReview[] => {
    if (view.signedOut || !text(actor)) return [];
    const reviews = meetingReviews(view.calendar);
    const unique = engine ? new Map(reviews.map((review) => [review.key, review])).values() : reviews;
    return Array.from(unique).filter(
      (review) => !handled.has(review.key) || decisions.get(review.key)?.state === "uncertain",
    );
  };
  function dealChooser(review: MeetingReview, options: ReviewDeal[], chosen: string, disabled: boolean): HTMLElement {
    if (options.length) {
      return el(
        "label",
        null,
        "Deal ",
        el(
          "select",
          {
            "data-review-deal": review.key,
            "data-home-key": `review:${review.key}:deal`,
            disabled: disabled ? "" : null,
          },
          el("option", { value: "" }, "Choose a deal"),
          options.map((deal) => el("option", { value: deal.id, selected: deal.id === chosen ? "" : null }, deal.name)),
        ),
      );
    }
    if (view.deals !== null) return el("span", null, "No open deals to log this meeting on.");
    return el("span", null, onAnswer ? "Couldn’t load deals." : "Couldn’t load deals. Retry Today to choose a deal.");
  }

  function reviewDecisionButtons(
    review: MeetingReview,
    options: ReviewDeal[],
    {
      decision,
      busy,
      uncertain,
      expanded,
    }: { decision: ReviewDecision | undefined; busy: boolean; uncertain: boolean; expanded: boolean },
  ): { answerControls: DomChild[]; besideConfirm: DomChild[] | null } {
    const dismissing = decision?.action === "dismiss" && (busy || uncertain);
    const chosen = decision?.deal?.id || choices.get(review.key) || "";
    function label(action: ReviewAction, ready: string, saving: string, check: string): string {
      if (decision?.action !== action) return ready;
      if (uncertain) return check;
      return busy ? saving : ready;
    }
    const dismiss = el(
      "button",
      {
        type: "button",
        class: "home-outline",
        "data-review-dismiss": review.key,
        "data-home-key": `review:${review.key}:dismiss`,
        disabled: busy || (uncertain && !dismissing) ? "" : null,
      },
      label("dismiss", "Dismiss", "Saving…", "Check dismissal"),
    );
    const quickDismiss = onAnswer && engine && !expanded;
    const answerControls = [
      dealChooser(review, options, chosen, busy || uncertain),
      el(
        "button",
        {
          type: "button",
          class: "home-outline",
          "data-review-log": review.key,
          "data-home-key": `review:${review.key}:log`,
          disabled: busy || dismissing || !chosen ? "" : null,
        },
        label("log", "It happened", "Logging…", "Check meeting log"),
      ),
      quickDismiss ? null : dismiss,
    ];
    return { answerControls, besideConfirm: quickDismiss ? [" ", dismiss] : null };
  }

  function reviewCard(review: MeetingReview, options: ReviewDeal[]): HTMLElement {
    const decision = decisions.get(review.key);
    const busy = decision?.state === "submitting";
    const uncertain = decision?.state === "uncertain";
    const expanded = openKey === review.key;
    const { answerControls, besideConfirm } = reviewDecisionButtons(review, options, {
      decision,
      busy,
      uncertain,
      expanded,
    });
    const reviewButton = (label: string) =>
      el(
        "button",
        {
          type: "button",
          class: "home-outline",
          "data-review-open": review.key,
          "data-home-key": `review:${review.key}:open`,
          "aria-expanded": expanded,
          "aria-controls": `meeting-review-${review.key}`,
        },
        el("span", { class: "home-meeting-preview" }, label),
      );
    return homeWorkCard(el, {
      className: "home-call-task home-meeting-review",
      attributes: { "data-review": review.key },
      title: onAnswer
        ? [reviewButton(`Confirm ${review.title}`), besideConfirm]
        : engine
          ? `${review.title} was scheduled — confirm it happened`
          : review.title,
      meta: [
        onAnswer ? [el("span", { class: "home-tag home-tag-meeting" }, "Meeting"), " "] : "",
        engine ? "Scheduled for " : "",
        el("time", { datetime: review.start }, when(review)),
      ],
      status: uncertain ? "Unconfirmed" : "",
      body: [decision?.error ? el("p", { class: "home-call-task-error", role: "alert" }, decision.error) : ""],
      actions: engine
        ? [
            onAnswer ? "" : reviewButton("Review meeting"),
            el(
              "div",
              {
                class: "home-meeting-decision",
                id: `meeting-review-${review.key}`,
                hidden: expanded ? null : "",
              },
              answerControls,
            ),
          ]
        : answerControls,
    });
  }

  const render = () => {
    if (disposed) return;
    const active = document.activeElement;
    const htmlElCtor = document.defaultView?.HTMLElement ?? (typeof HTMLElement === "function" ? HTMLElement : null);
    const focused = host.contains(active) && htmlElCtor && active instanceof htmlElCtor ? active.dataset.homeKey : null;
    const reviews = visible();
    const options = deals();
    host.hidden = !reviews.length && !notice;
    if (host.hidden) {
      host.replaceChildren();
      return;
    }
    const rows = reviews.map((review) => reviewCard(review, options));
    const heading = onAnswer
      ? ""
      : engine
        ? el("h3", null, "Did these meetings happen?")
        : [
            el(
              "header",
              { class: "home-panel-head" },
              el("h2", null, "Did these meetings happen?"),
              el("span", { class: "home-period" }, "Last 24 hours"),
            ),
            el(
              "p",
              { class: "home-empty" },
              "From your Outlook calendar. Pick the deal and log the meeting, or dismiss it.",
            ),
          ];
    host.replaceChildren(
      ...childNodes([heading, notice ? el("p", { class: "home-call-task-notice", role: "status" }, notice) : "", rows]),
    );
    if (focused)
      (
        [...host.querySelectorAll<HTMLElement>("[data-home-key]")].find((node) => node.dataset.homeKey === focused) ||
        document.getElementById("homePrimaryAction")
      )?.focus();
  };
  const reviewRequest = async (
    review: MeetingReview,
    action: ReviewAction,
    deal: ReviewDeal | undefined,
    binding: string | null,
  ): Promise<Record<string, unknown>> => {
    const happenedAt = new Date(review.start).toISOString();
    const summary = `Meeting: ${review.title}`;
    if (engine)
      return {
        ...(await engineReviewArgs(String(binding), review.key)),
        ...(action === "log" && {
          kind: "meeting",
          calendar_review_key: review.key,
          happened_at: happenedAt,
          about: [{ deal_id: deal?.id }],
          summary,
        }),
      };
    return action === "dismiss"
      ? { board_id: "calendar-agenda", question_id: review.key, base_version: 1, answer_text: "Dismiss" }
      : { ref: deal?.id, kind: "meeting", summary, occurred_at: happenedAt, calendar_event_key: review.key };
  };
  const answer = async (review: MeetingReview, action: ReviewAction = "log") => {
    const prior = decisions.get(review.key);
    const operation = `meeting-review:${review.key}`;
    const uncertain = prior?.state === "uncertain";
    const retained = uncertain ? commands?.pending(operation) : null;
    const deal = uncertain ? prior.deal : deals().find((row) => row.id === choices.get(review.key));
    if (
      prior?.state === "submitting" ||
      (uncertain && (!retained || prior.action !== action)) ||
      (action === "log" && !deal)
    )
      return;
    const ticket = generation;
    const binding = actor;
    decisions.set(review.key, { state: "submitting", deal, action });
    notice = "";
    render();
    onSaving?.(true);
    try {
      if (!commands) {
        const { createRetainedCommands } = await import("./retained-commands.ts");
        commands ||= createRetainedCommands({ scope: () => actor });
      }
      const request = retained || (await reviewRequest(review, action, deal, binding));
      if (disposed || ticket !== generation || actor !== binding) return;
      const receipt = await commands.send(
        operation,
        request,
        async (args) => {
          if (engine) return saveEngineReview({ args, key: review.key, action, deal });
          const receipt =
            action === "dismiss" ? await client?.answerBoardQuestion(args) : await client?.logActivity(args);
          if (!verifiedClientAnswer(receipt, action, review.key))
            throw Object.assign(new Error("Meeting answer could not be verified"), { code: "unknown_outcome" });
          return receipt;
        },
        action,
      );
      if (disposed || ticket !== generation || actor !== binding) return;
      decisions.delete(review.key);
      handled.add(review.key);
      if (openKey === review.key) openKey = null;
      notice = answerNotice(engine, receipt, action, deal);
      onAnswer?.(notice);
    } catch (error) {
      if (disposed || ticket !== generation || actor !== binding) return;
      decisions.set(review.key, unsavedDecision(error, deal, action));
    } finally {
      onSaving?.(false);
    }
    render();
  };
  const elementCtor = () => document.defaultView?.Element ?? (typeof Element === "function" ? Element : null);
  const onClick = (event: MouseEvent) => {
    const target = event.target;
    const elCtor = elementCtor();
    if (!elCtor || !(target instanceof elCtor)) return;
    // On Home the whole card opens its decision, apart from the controls inside it.
    const card =
      onAnswer && !target.closest("button, select, a, input, label, .home-meeting-decision")
        ? target.closest<HTMLElement>("[data-review]")?.dataset.review
        : undefined;
    const requested = target.closest<HTMLElement>("[data-review-open]")?.dataset.reviewOpen || card;
    if (requested) {
      openKey = openKey === requested ? null : requested;
      render();
      return;
    }
    const logButton = target.closest<HTMLButtonElement>("[data-review-log]");
    const dismiss = target.closest<HTMLButtonElement>("[data-review-dismiss]");
    const key = logButton?.dataset.reviewLog || dismiss?.dataset.reviewDismiss;
    const review = key && visible().find((row) => row.key === key);
    if (!review || (logButton || dismiss)?.disabled) return;
    if (logButton) {
      void answer(review);
      return;
    }
    void answer(review, "dismiss");
  };
  const onChange = (event: Event) => {
    const target = event.target;
    const elCtor = elementCtor();
    if (!elCtor || !(target instanceof elCtor)) return;
    const select = target.closest<HTMLSelectElement>("[data-review-deal]");
    if (!select) return;
    const key = select.dataset.reviewDeal ?? "";
    choices.set(key, select.value);
    if (decisions.get(key)?.state === "failed") decisions.delete(key);
    render();
  };
  const retire = () => {
    generation++;
    decisions.clear();
    choices.clear();
    notice = "";
    actor = null;
    handled = new Set();
    commands = null;
    openKey = null;
    host.replaceChildren();
    host.hidden = true;
  };
  host.addEventListener("click", onClick);
  host.addEventListener("change", onChange);
  return {
    update(next: MeetingReviewsView) {
      if (disposed) return;
      if (next.signedOut || (actor && text(next.actor) && actor !== next.actor)) retire();
      if (!actor && text(next.actor) && !next.signedOut) {
        actor = next.actor;
      }
      view = next;
      render();
    },
    dispose() {
      retire();
      disposed = true;
      host.removeEventListener("click", onClick);
      host.removeEventListener("change", onChange);
    },
  };
}
