import type { CSSProperties, ReactNode } from "react";
import type { NextDealTimeline } from "../../../shared/deals.ts";
import { RADAR_STAGE_LABELS } from "../../../shared/territory-radar-wire.ts";
import type { DealInsightEvidence } from "./deal-command-center-model.ts";
import { type Fold, FoldButton, type RailSection } from "./deal-rail-fold.tsx";
import { formatCentralDate, safeSourceUrl } from "./territory-radar/model.ts";

const touch: CSSProperties = { minBlockSize: 44, minInlineSize: 44, overflowWrap: "anywhere" };
const list: CSSProperties = { listStyle: "none", margin: 0, padding: 0, overflowWrap: "anywhere" };
const kindLabel = { email: "Email", call: "Call", meeting: "Meeting", note: "Note", mail: "Mail" };
const lineLength = 140;
const internalNotes = [
  /^(?:INFERRED TOUCH|Backfilled \w+ \d+, \d{4})\b[\s\S]*/m,
  / — recovered from [^\n]*calendar history/g,
  /\s*[([][^()[\]]*(?:\bL-\d+\b|\.md\b)[^()[\]]*[)\]]/g,
  /\b(?:registry |lead )?L-\d+\b/g,
  /`?[\w./-]+\.md\b`?/g,
  /Recording transcribed locally[^\n]*/g,
];
const markdownMarks = /^\s*(?:#+|[-*](?:\s*\[[ xX]\])?)\s+|\*+|`/g;

function oneLine(text: string | null) {
  const flat = internalNotes
    .reduce((rest, note) => rest.replace(note, ""), text ?? "")
    .split("\n")
    .map((line) => line.replace(markdownMarks, "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
  if (flat.length <= lineLength) return flat;
  const cut = flat.slice(0, lineLength - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}

function ContextLink({ href, children, external }: { href: string; children: ReactNode; external?: boolean }) {
  return (
    <a
      className="v2-btn v2-btn--quiet"
      style={touch}
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
    >
      {children}
    </a>
  );
}

function Source({ name, url }: { name: string; url: string | null }) {
  const href = url && safeSourceUrl(url);
  return href && !/\/go(?:\/|$)/i.test(new URL(href).pathname) ? (
    <ContextLink href={href} external>
      {name}
    </ContextLink>
  ) : (
    name
  );
}

export function DealLeadContext({
  before_deal,
  radar_matches,
  insightEvidence,
  fold,
}: {
  before_deal: NextDealTimeline["before_deal"];
  radar_matches: NextDealTimeline["radar_matches"];
  insightEvidence?: DealInsightEvidence | undefined;
  fold(section: RailSection): Fold;
}) {
  const history = fold("history");
  const radar = fold("radar");
  const anchorFor = (section: DealInsightEvidence["section"], id: string) =>
    insightEvidence?.section === section && insightEvidence.sourceId === id ? insightEvidence.anchor : undefined;
  const { activities = [], documents = [], research = [] } = before_deal ?? {};
  const highlights = activities
    .flatMap((activity) => {
      const text = oneLine(activity.summary) || oneLine(activity.body);
      return text ? [{ ...activity, text }] : [];
    })
    .slice(0, 3);
  const findings = research.flatMap((item) => {
    const text = oneLine(item.summary);
    const anchor = anchorFor("research", item.id);
    return text || anchor ? [{ ...item, text, anchor }] : [];
  });
  return (
    <>
      {(highlights.length > 0 || documents.length > 0 || findings.length > 0) && (
        <section className="dcc-panel dcc-fold" aria-label="Lead history">
          <div className="dcc-panel-head">
            <h2>
              <FoldButton fold={history}>Lead history</FoldButton>
            </h2>
          </div>
          <div className="dcc-fold-body" hidden={!history.open}>
            {highlights.length > 0 && (
              <ul style={list}>
                {highlights.map(({ id, kind, text, occurred_at }) => (
                  <li className="v2-card" key={id}>
                    <span className="v2-row-title">{text}</span>
                    <span className="v2-row-meta">
                      {kindLabel[kind]} · {formatCentralDate(occurred_at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {documents.length > 0 && (
              <>
                <h3>Files</h3>
                <ul style={list}>
                  {documents.map(({ id, name, href }) => (
                    <li key={id}>
                      <ContextLink href={href}>{name}</ContextLink>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {findings.length > 0 && (
              <>
                <h3>Research</h3>
                <ul style={list}>
                  {findings.map(({ id, text, source_name, source_url, date, anchor }) => (
                    <li className="v2-card" key={id} id={anchor} tabIndex={anchor ? -1 : undefined}>
                      {text && <div className="v2-card-title">{text}</div>}
                      <div className="v2-card-meta" style={{ flexWrap: "wrap" }}>
                        <Source name={source_name} url={source_url} />
                        {date && <time dateTime={date}>{formatCentralDate(`${date}T12:00:00Z`)}</time>}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </section>
      )}
      {radar_matches && radar_matches.length > 0 && (
        <section className="dcc-panel dcc-fold" aria-label="Territory Radar matches">
          <div className="dcc-panel-head">
            <h2>
              <FoldButton fold={radar}>Territory Radar</FoldButton>
            </h2>
          </div>
          <div className="dcc-fold-body" hidden={!radar.open}>
            <ul style={list}>
              {radar_matches.map(({ id, title, stage, source_name, source_url, date, href }) => {
                const anchor = anchorFor("radar", id);
                return (
                  <li className="v2-card" key={id} id={anchor} tabIndex={anchor ? -1 : undefined}>
                    <ContextLink href={href}>{title}</ContextLink>
                    <div className="v2-card-meta">
                      {RADAR_STAGE_LABELS[stage]} · <time dateTime={date}>{formatCentralDate(date)}</time>
                    </div>
                    <Source name={source_name} url={source_url} />
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}
    </>
  );
}
