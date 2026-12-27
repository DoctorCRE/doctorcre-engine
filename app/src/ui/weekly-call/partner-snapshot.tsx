import { useEffect, useState } from "react";
import { z } from "zod";
import { PARTNERS } from "../../../../shared/directory.ts";
import type { PartnerSnapshot } from "../../../../shared/partner-snapshot.ts";
import { invoiceMoney } from "../js/invoice-tracker-model.ts";
import type { ReviewData } from "../js/live-client.ts";
import type { WeeklyMondaySession } from "./monday.tsx";

const day = z.iso.date();
const text = z.string().min(1);
const onDeal = { id: z.guid(), deal_id: z.guid(), deal_name: text };
const amount = z.string().regex(/^\d+(?:\.\d+)?$/u);

const partnerSnapshot = z.strictObject({
  week_of: day,
  observed_at: z.iso.datetime({ offset: true }),
  deals: z.array(
    z.strictObject({
      deal_id: z.guid(),
      name: text,
      owner: z.enum(PARTNERS).nullable(),
      phase: text.nullable(),
      latest_event: z
        .discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("phase"), phase: text, on: day }),
          z.strictObject({ kind: z.enum(["opened", "step", "document", "email", "meeting", "call"]), on: day }),
        ])
        .nullable(),
      quiet: z.boolean(),
      next_step: z.strictObject({ what: z.string(), due_on: day.nullable() }).nullable(),
    }),
  ),
  critical_dates: z.array(z.strictObject({ ...onDeal, due_on: day, label: text })),
  fees: z.array(
    z.strictObject({
      ...onDeal,
      due_on: day,
      status: z.enum(["expected", "payment_due", "overdue"]),
      amount,
    }),
  ),
  unpaid_invoices: z
    .array(z.strictObject({ ...onDeal, amount: amount.nullable(), days_open: z.int().nonnegative() }))
    .optional(),
}) satisfies z.ZodType<PartnerSnapshot>;

type Deal = PartnerSnapshot["deals"][number];
type Labels = Pick<ReviewData, "phaseLabel" | "dateLabel" | "authorLabel">;
type Entry = { key: string; dealId: string; name: string; lines: string[] };
type Section = { title: string; summary?: string; empty: string; entries: Entry[] };

const eventLabels = {
  opened: "Deal opened",
  step: "Next step completed",
  document: "Document filed",
  email: "Email",
  meeting: "Meeting",
  call: "Call",
};
const feeLabels = { expected: "Expected", payment_due: "Payment due", overdue: "Overdue" };
const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

function latestLine({ latest_event: event, quiet }: Deal, labels: Labels) {
  if (quiet) return "Quiet for 14 days";
  if (!event) return "No recorded activity in the last 7 days";
  const label =
    event.kind === "phase" ? `Moved to ${labels.phaseLabel(event.phase) ?? "another stage"}` : eventLabels[event.kind];
  return `Latest: ${label} · ${labels.dateLabel(event.on)}`;
}

function stepLine({ next_step: step }: Deal, labels: Labels) {
  if (!step) return "No next step";
  return `Next step: ${step.what}${step.due_on ? ` · Due ${labels.dateLabel(step.due_on)}` : ""}`;
}

// The page and the copied text both read these sections. The long deal list comes last.
function snapshotSections(
  { deals, critical_dates, fees, unpaid_invoices = [] }: PartnerSnapshot,
  labels: Labels,
): Section[] {
  const quiet = deals.filter((deal) => deal.quiet).length;
  return [
    {
      title: "Upcoming critical dates",
      empty: "No confirmed dates in the next 7 days.",
      entries: critical_dates.map(({ id, deal_id, deal_name, label, due_on }) => ({
        key: id,
        dealId: deal_id,
        name: deal_name,
        lines: [`${label} · ${labels.dateLabel(due_on)}`],
      })),
    },
    {
      title: "Fee milestones",
      empty: "No scheduled fees due in the next 7 days or overdue.",
      entries: [
        ...fees.map(({ id, deal_id, deal_name, status, amount, due_on }) => ({
          key: id,
          dealId: deal_id,
          name: deal_name,
          lines: [`${feeLabels[status]} · ${invoiceMoney(Number(amount))} · ${labels.dateLabel(due_on)}`],
        })),
        ...unpaid_invoices.map(({ id, deal_id, deal_name, amount, days_open }) => ({
          key: id,
          dealId: deal_id,
          name: deal_name,
          lines: [
            `Unpaid ${days_open} ${days_open === 1 ? "day" : "days"} · ${amount === null ? "Amount not recorded" : invoiceMoney(Number(amount))}`,
          ],
        })),
      ],
    },
    {
      title: `Active deals (${deals.length})`,
      ...(deals.length && { summary: `${quiet} active ${quiet === 1 ? "deal" : "deals"} quiet for 14 days or more.` }),
      empty: "No active deals.",
      entries: deals.map((deal) => ({
        key: deal.deal_id,
        dealId: deal.deal_id,
        name: deal.name,
        lines: [
          `${labels.phaseLabel(deal.phase ?? "") ?? "No stage"} · ${deal.owner ? labels.authorLabel(deal.owner) : "Unassigned"}`,
          latestLine(deal, labels),
          stepLine(deal, labels),
        ],
      })),
    },
  ];
}

function emailText(heading: string, sections: Section[], dealHref: (id: string) => string) {
  return [
    `Partner snapshot\n${heading}`,
    ...sections.flatMap(({ title, summary, empty, entries }) => [
      title,
      ...(summary ? [summary] : []),
      ...(entries.length
        ? entries.map(({ dealId, name, lines }) =>
            [name, ...lines, new URL(dealHref(dealId), location.origin).href].join("\n"),
          )
        : [empty]),
    ]),
  ].join("\n\n");
}

type SnapshotProps = {
  readonly labels: Labels;
  readonly request: WeeklyMondaySession["fetch"];
  readonly dealHref: (id: string) => string;
};

function Snapshot({ snapshot, labels, dealHref }: Omit<SnapshotProps, "request"> & { snapshot: PartnerSnapshot }) {
  const [notice, setNotice] = useState("");
  const heading = `Week of ${monthDay.format(new Date(`${snapshot.week_of}T00:00:00Z`))}`;
  const sections = snapshotSections(snapshot, labels);
  async function copy() {
    try {
      await navigator.clipboard.writeText(emailText(heading, sections, dealHref));
      setNotice("Copied");
    } catch {
      setNotice("Couldn’t copy. Select the text and copy it manually.");
    }
  }
  return (
    <div className="wc-section">
      <p className="wc-meta">{heading}</p>
      <div className="wc-action-row">
        <button type="button" className="v2-btn v2-btn--secondary" onClick={() => void copy()}>
          Copy for email
        </button>
        <span className="wc-meta" role="status">
          {notice}
        </span>
      </div>
      {sections.map(({ title, summary, empty, entries }) => (
        <section key={title} className="wc-section" aria-label={title}>
          <h2 className="wc-section-title">{title}</h2>
          {summary && <p className="wc-meta">{summary}</p>}
          {entries.length ? (
            <ul className="wc-deal-list">
              {entries.map(({ key, dealId, name, lines }) => (
                <li key={key} className="wc-deal-row">
                  <a className="wc-deal-link" href={dealHref(dealId)}>
                    {name}
                  </a>
                  {lines.map((line) => (
                    <p key={line} className="wc-deal-step">
                      {line}
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          ) : (
            <p className="wc-meta">{empty}</p>
          )}
        </section>
      ))}
    </div>
  );
}

function SnapshotRead({ request, reload, ...view }: SnapshotProps & { readonly reload: () => void }) {
  const [snapshot, setSnapshot] = useState<PartnerSnapshot | "loading" | "failed" | "unavailable">("loading");
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      const response = await request("/api/engine/weekly-calls/partner-snapshot?include_unpaid=1", {
        signal: controller.signal,
      });
      // An Engine released before this section has no such route.
      if (response.status === 404) return "unavailable";
      if (!response.ok) return "failed";
      return partnerSnapshot.parse(await response.json());
    }
    void read()
      .catch(() => "failed" as const)
      .then(setSnapshot);
    return () => controller.abort();
  }, [request]);
  if (snapshot === "loading")
    return (
      <p className="wc-meta" role="status">
        Loading partner snapshot…
      </p>
    );
  if (snapshot === "unavailable")
    return (
      <p className="wc-meta" role="status">
        Partner snapshot isn’t available yet.
      </p>
    );
  if (snapshot === "failed")
    return (
      <p className="wc-meta" role="status">
        Could not load the partner snapshot.{" "}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={reload}>
          Retry
        </button>
      </p>
    );
  return <Snapshot snapshot={snapshot} {...view} />;
}

// Each opening or retry mounts a fresh read, and closing drops it.
export function PartnerSnapshotDisclosure(props: SnapshotProps) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return (
    <details className="wc-workspace" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Partner snapshot</summary>
      {open && <SnapshotRead key={attempt} {...props} reload={() => setAttempt((value) => value + 1)} />}
    </details>
  );
}
