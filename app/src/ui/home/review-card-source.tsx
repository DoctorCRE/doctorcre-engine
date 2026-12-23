import { type Ref, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { HomeDocNotice } from "../../../../shared/home.ts";
import { cardDueLabel } from "../card-due.ts";
import { centralToday } from "../central-time.ts";
import { type DocLinkRequest, type DocLinkStatus, readDocLinkStatus } from "../doc-link.ts";
import { SendOutcomeBadge } from "../send-outcome-badge.tsx";
import { buildDocQuoteHref, type EmailQuoteSelection, extractEmailQuote } from "./email-quote.ts";
import { emailMainPoint } from "./email-signature.ts";
import type { EmailThread } from "./email-thread.ts";
import type { EngineDraftReview, Suggestion } from "./engine-review.ts";
import { type CardReview, type LinkedReview, object, type ReviewItem } from "./inbox.tsx";
import { sourceExcerptText } from "./source-excerpt.ts";

export type Review = CardReview | EngineDraftReview;

export function keepSuggestionOwners(previous: Review, refreshed: CardReview): CardReview {
  if (!("proposals" in previous) || !("proposals" in refreshed) || !refreshed.proposals) return refreshed;
  return {
    ...refreshed,
    proposals: refreshed.proposals.map((proposal) => {
      if (!proposal.editable || proposal.owner) return proposal;
      const owner = previous.proposals?.find(({ id }) => id === proposal.id)?.owner;
      return owner ? { ...proposal, owner } : proposal;
    }),
  };
}

export const emailDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const threadDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
});
const threadYear = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric" });

function EarlierEmailSummary({ messages }: { messages: EmailThread["messages"] }) {
  const year = threadYear.format(new Date());
  return (
    <ul className="home-email-summary">
      {messages.map((message) => {
        const date = new Date(message.occurredAt);
        const sentYear = threadYear.format(date);
        return (
          <li key={message.id}>
            <span>{emailMainPoint(message)}</span>
            <time dateTime={message.occurredAt}>
              {threadDate.format(date)}
              {year !== sentYear && `, ${sentYear}`}
            </time>
          </li>
        );
      })}
    </ul>
  );
}

function EarlierText({ text, messageId }: { text: string; messageId?: string }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Hide earlier text" : "Show earlier text"}
      </button>
      <p
        id={id}
        className="home-email-earlier-text"
        hidden={!expanded}
        data-email-quote-source={messageId}
        data-email-quote-part={messageId ? "folded" : undefined}
      >
        {expanded && sourceExcerptText(text)}
      </p>
    </>
  );
}

export function DueDate({ name, suggested }: { name: string; suggested: string }) {
  const [due, setDue] = useState(suggested);
  const today = centralToday(new Date());
  return (
    <>
      <label>
        Due date{" "}
        <input type="date" name={name} defaultValue={suggested} onChange={(event) => setDue(event.target.value)} />
      </label>
      {due && due < today && <p>Already late. {cardDueLabel(due, today).text}.</p>}
    </>
  );
}

export function TalkToDoc({ request, href }: { request: DocLinkRequest | undefined; href: string }) {
  const [status, setStatus] = useState<DocLinkStatus | null>(null);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void readDocLinkStatus(request, controller.signal).then((status) => {
      if (!controller.signal.aborted) setStatus(status?.status ?? null);
    });
    return () => controller.abort();
  }, [request]);

  if (status !== "ready") return null;
  return (
    <div className="inbox-actions home-draft-doc">
      <a className="btn" href={href}>
        Talk to Doc about this draft
      </a>
    </div>
  );
}

export function recipientFields(form: HTMLFormElement) {
  const fields = new FormData(form);
  return { to: [String(fields.get("to"))], cc: [String(fields.get("cc"))] };
}

export function replyEmail(item: ReviewItem, suggestion: string) {
  const sources = "suggestions" in item ? item.suggestions : null;
  if (!Array.isArray(sources)) return null;
  const match: unknown = sources.find((source: unknown) => object(source) && source.id === suggestion);
  return object(match) && match.activity_kind === "email" && typeof match.activity_id === "string"
    ? match.activity_id
    : null;
}

export function reviewDealId(item: ReviewItem): string | null {
  if ("deal_id" in item && typeof item.deal_id === "string" && item.deal_id) return item.deal_id;
  if ("open_url" in item && typeof item.open_url === "string" && item.open_url.startsWith("/deals?")) {
    const deal = new URL(item.open_url, "https://doctorcre.invalid").searchParams.get("deal");
    if (deal && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deal)) return deal.toLowerCase();
  }
  return null;
}

export function DraftReplyWithDoc({ item, proposal }: { item: ReviewItem; proposal: string }) {
  const email = replyEmail(item, proposal);
  if (!email) return null;
  const params = new URLSearchParams({ email, workflow: "email_reply" });
  const prefill = new URLSearchParams({ question: "Draft a reply to this email." });
  return (
    <a className="btn btn-quiet" href={`/doc-chats?${params}#${prefill}`}>
      Draft a reply with Doc
    </a>
  );
}

function ProposalSource({ proposal }: { proposal: Suggestion }) {
  return (
    <>
      {proposal.source && (
        <>
          <p>
            {proposal.source.from}
            {proposal.source.occurredAt && (
              <>
                {" "}
                on{" "}
                <time dateTime={proposal.source.occurredAt}>
                  {emailDate.format(new Date(proposal.source.occurredAt))}
                </time>
              </>
            )}
          </p>
          {proposal.emailLead && !proposal.thread && proposal.senderAddress && <p>{proposal.senderAddress}</p>}
          {proposal.source.excerpt && <blockquote>{sourceExcerptText(proposal.source.excerpt)}</blockquote>}
        </>
      )}
      {proposal.reason &&
        (proposal.source ? (
          <>
            <p>{proposal.emailLead ? "Summary" : "Words that prompted this suggestion"}</p>
            <blockquote>{proposal.reason}</blockquote>
          </>
        ) : (
          <p>{proposal.reason}</p>
        ))}
    </>
  );
}

export type SuggestionEdit = { what: string; dueOn: string; owner: string };

export function SuggestionHeading({
  proposal,
  compact,
  collapsed,
  edited,
  overdue,
}: {
  proposal: Suggestion;
  compact: boolean;
  collapsed: boolean;
  edited: SuggestionEdit | undefined;
  overdue: boolean;
}) {
  const due = edited?.dueOn ?? proposal.dueOn;
  const ownerId = edited?.owner ?? proposal.owner?.defaultId;
  const owner = proposal.owner?.options.find(({ id }) => id === ownerId)?.label;
  const title = compact ? edited?.what || proposal.what || proposal.label : proposal.label;
  const target = compact ? owner : proposal.target;
  const time = Date.parse(`${due}T12:00:00Z`);
  return (
    <>
      {!collapsed && proposal.member && <h4>{proposal.member.subject}</h4>}
      <h4>
        {title}
        {target && ` · ${target}`}
        {collapsed && !overdue && Number.isFinite(time) && ` · ${threadDate.format(time)}`}
      </h4>
    </>
  );
}

function FilingSource({ proposal }: { proposal: Suggestion }) {
  const exact = proposal.sourceEmail;
  const [expanded, setExpanded] = useState(false);
  const excerpt = useId();
  return (
    <div className="home-filing-source">
      {exact && (
        <>
          <p>
            {[proposal.thread?.subject ?? proposal.member?.subject, exact.sender].filter(Boolean).join(" · ")} ·{" "}
            <time dateTime={exact.occurredAt}>{emailDate.format(new Date(exact.occurredAt))}</time>
          </p>
          <button type="button" aria-expanded={expanded} aria-controls={excerpt} onClick={() => setExpanded(!expanded)}>
            {expanded ? "Show excerpt" : "Read email"}
          </button>
          <p id={excerpt} className={expanded ? "home-email-message-body" : "home-filing-excerpt"}>
            {sourceExcerptText(exact.body)}
          </p>
        </>
      )}
    </div>
  );
}

export function ActiveProposalSource({
  proposal,
  filing,
  compact,
}: {
  proposal: Suggestion;
  filing: boolean;
  compact: boolean;
}) {
  return (
    <>
      {filing && <FilingSource proposal={proposal} />}
      {!compact && (!filing || !proposal.filingChoices?.length) && <ProposalSource proposal={proposal} />}
    </>
  );
}

export function SuggestionDates({ instant, due, today }: { instant: string | null; due: string; today: string }) {
  const time = Date.parse(instant ?? "");
  return (
    <p className="home-suggestion-date">
      {Number.isFinite(time) && (
        <>
          From <time dateTime={instant ?? undefined}>{threadDate.format(time)}</time> ·{" "}
        </>
      )}
      Still awaiting approval · Due <time dateTime={due}>{threadDate.format(Date.parse(`${due}T12:00:00Z`))}</time>
      {" · Today is "}
      <time dateTime={today}>{threadDate.format(Date.parse(`${today}T12:00:00Z`))}</time>
    </p>
  );
}

export function suggestionActionLabel(
  action: "accept" | "dismiss",
  proposal: Suggestion,
  embedded: boolean,
  forToday: boolean,
) {
  if (proposal.completion) return action === "accept" ? "Yes, it’s done" : embedded ? "Keep open" : "Not yet";
  if (action === "accept") return forToday ? "Accept for today" : "Accept";
  return embedded ? "Skip suggestion" : "Drop";
}

export type JumpToEmail = (emailId: string, headingId?: string) => void;

export function ReviewSource({
  jumpToEmail,
  review,
  answeredHeading,
  dealId = null,
  reviewHref = null,
  canQuoteInReply = false,
  allowQuoteActions = false,
  onQuoteInReply,
}: {
  review: Review | null;
  jumpToEmail?: Ref<JumpToEmail>;
  answeredHeading?: (id: string) => { id?: string; tabIndex?: number };
  dealId?: string | null;
  reviewHref?: string | null;
  canQuoteInReply?: boolean;
  allowQuoteActions?: boolean;
  onQuoteInReply?: (quote: EmailQuoteSelection) => void;
}) {
  const thread = review && "thread" in review ? review.thread : undefined;
  const threadRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [latest, ...earlierMessages] = thread?.messages ?? [];
  useImperativeHandle(jumpToEmail, () => (emailId, headingId) => {
    if (!expanded && earlierMessages.some(({ id }) => id === emailId)) flushSync(() => setExpanded(true));
    const targetId = headingId ?? `email-msg-${emailId}`;
    const target = threadRef.current?.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`);
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  });
  const [selectedQuote, setSelectedQuote] = useState<EmailQuoteSelection | null>(null);

  useEffect(() => {
    if (!allowQuoteActions || !thread?.messages.length) {
      setSelectedQuote(null);
      return;
    }
    const readSelection = () => {
      const selection = window.getSelection();
      const extracted = extractEmailQuote(selection, threadRef.current, thread.messages, {
        subject: thread.subject,
        dealId,
        reviewHref,
      });
      if (extracted) {
        setSelectedQuote(extracted);
        return;
      }
      // Keep the active quote toolbar while focus or click is inside the toolbar itself.
      if (toolbarRef.current?.contains(document.activeElement)) return;
      const anchor = selection?.anchorNode;
      if (anchor && toolbarRef.current?.contains(anchor)) return;
      setSelectedQuote(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || toolbarRef.current?.contains(target) || threadRef.current?.contains(target)) return;
      setSelectedQuote(null);
    };
    document.addEventListener("selectionchange", readSelection);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("selectionchange", readSelection);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [allowQuoteActions, thread, dealId, reviewHref]);

  function captureSelection() {
    if (!allowQuoteActions || !thread?.messages.length) return;
    const extracted = extractEmailQuote(window.getSelection(), threadRef.current, thread.messages, {
      subject: thread.subject,
      dealId,
      reviewHref,
    });
    if (extracted) setSelectedQuote(extracted);
  }

  function renderMessage({ id, sender, occurredAt, body, folded, sendOutcome }: EmailThread["messages"][number]) {
    return (
      <article key={id} id={`email-msg-${id}`} tabIndex={-1}>
        <h5 {...answeredHeading?.(id)}>
          From {sender || "unknown sender"} ·{" "}
          <time dateTime={occurredAt}>{threadDate.format(new Date(occurredAt))}</time>
        </h5>
        {sendOutcome && <SendOutcomeBadge outcome={sendOutcome.outcome} />}
        <p className="home-email-message-body" data-email-quote-source={id}>
          {sourceExcerptText(body)}
        </p>
        {folded !== null && <EarlierText text={folded} messageId={id} />}
      </article>
    );
  }

  function renderEarlierEmails() {
    if (!earlierMessages.length) return null;
    return (
      <>
        {!expanded && <EarlierEmailSummary messages={earlierMessages} />}
        <button type="button" className="btn btn-quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Hide earlier emails" : `Show earlier emails (${earlierMessages.length})`}
        </button>
        {expanded && earlierMessages.map(renderMessage)}
      </>
    );
  }

  if (thread)
    return latest ? (
      <section
        ref={threadRef}
        className="home-email-thread"
        aria-label="Email thread"
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
        onTouchEnd={captureSelection}
      >
        <h4>Email thread</h4>
        {thread.subject && <p>{sourceExcerptText(thread.subject)}</p>}
        {renderMessage(latest)}
        {renderEarlierEmails()}
        {allowQuoteActions && selectedQuote && (
          <section
            ref={toolbarRef}
            className="home-quote-toolbar"
            aria-label="Selected email quote"
            onMouseDown={(event) => event.preventDefault()}
          >
            <p className="home-quote-toolbar-label">Selected from {selectedQuote.sender || "this email"}</p>
            <blockquote>{sourceExcerptText(selectedQuote.quote)}</blockquote>
            <div className="inbox-actions">
              {canQuoteInReply && onQuoteInReply && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onQuoteInReply(selectedQuote);
                    setSelectedQuote(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  Quote in reply
                </button>
              )}
              <a className="btn" href={buildDocQuoteHref(selectedQuote)}>
                Ask Doc about quote
              </a>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSelectedQuote(null);
                  window.getSelection()?.removeAllRanges();
                }}
              >
                Clear
              </button>
            </div>
          </section>
        )}
      </section>
    ) : (
      <p>The original email is unavailable.</p>
    );
  if (review?.kind !== "reply_draft") return null;
  const { email } = review;
  return email ? (
    <section aria-label="Their email">
      <h4>Their email</h4>
      {email.sender && <p>From: {email.sender}</p>}
      {email.occurredAt && (
        <p>
          <time dateTime={email.occurredAt}>{emailDate.format(new Date(email.occurredAt))}</time>
        </p>
      )}
      {email.subject && <p>{email.subject}</p>}
      <blockquote>{sourceExcerptText(email.excerpt)}</blockquote>
    </section>
  ) : (
    <p>The original email is unavailable.</p>
  );
}

export function ReviewEvidence({ review }: { review: Review }) {
  return (
    <>
      <ReviewSource review={review} />
      {"proposals" in review &&
        review.proposals?.map((proposal) => (
          <section key={proposal.id} aria-label={proposal.label}>
            <h4>
              {proposal.label}
              {proposal.target && ` · ${proposal.target}`}
            </h4>
            <ProposalSource proposal={proposal} />
          </section>
        ))}
    </>
  );
}

export function HomeDocNoticeBody({ notice }: { notice: HomeDocNotice }) {
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const quote = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const text = quote.current;
    if (!text || expanded) return;
    const measure = () => setClipped(text.scrollHeight > text.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [expanded]);
  return (
    <div className="home-note-notice">
      {notice.note && (
        <section aria-label="Your note">
          <strong>Your note</strong>
          <p ref={quote} className="home-note-quote" data-expanded={expanded || undefined}>
            {notice.note}
          </p>
          {(clipped || expanded) && (
            <button
              className="v2-btn v2-btn--quiet"
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show less" : "Show more"}
            </button>
          )}
        </section>
      )}
      <p>{notice.text}</p>
      {notice.state === "changed" && notice.source_href && (
        <a className="v2-btn v2-btn--secondary" href={notice.source_href}>
          Review current card
        </a>
      )}
    </div>
  );
}
export function reviewDispositionLabel(
  state: Extract<LinkedReview, { reason: string | null }>["state"],
  draft: boolean,
) {
  switch (state) {
    case "done":
      return draft ? "Sent" : "Suggestion accepted.";
    case "dropped":
      return draft ? "Draft dropped." : "Suggestion dropped.";
    case "replaced":
      return draft ? "Draft replaced." : "Suggestion replaced.";
  }
}
