import type { CSSProperties, ReactNode } from "react";
import type { NextDealTimeline } from "../../../shared/deals.ts";
import { RADAR_STAGE_LABELS } from "../../../shared/territory-radar-wire.ts";
import { formatCentralDate, safeSourceUrl } from "./territory-radar/model.ts";

const touch: CSSProperties = { minBlockSize: 44, minInlineSize: 44, overflowWrap: "anywhere" };
const list: CSSProperties = { listStyle: "none", margin: 0, padding: 0, overflowWrap: "anywhere" };
const kindLabel = { email: "Email", call: "Call", meeting: "Meeting", note: "Note", mail: "Mail" };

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
  return href ? (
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
}: {
  before_deal: NextDealTimeline["before_deal"];
  radar_matches: NextDealTimeline["radar_matches"];
}) {
  const { activities = [], documents = [], research = [] } = before_deal ?? {};
  return (
    <>
      {(activities.length > 0 || documents.length > 0 || research.length > 0) && (
        <details className="dcc-panel">
          <summary className="v2-row v2-row-title" style={{ ...touch, display: "list-item" }}>
            From before this deal
          </summary>
          {activities.length > 0 && (
            <>
              <h3>Activity</h3>
              <ul style={list}>
                {activities.map(({ id, kind, summary, occurred_at, body }) => {
                  const label = (
                    <>
                      <span className="v2-row-title">{summary}</span>
                      <span className="v2-row-meta">
                        {kindLabel[kind]} · {formatCentralDate(occurred_at)}
                      </span>
                    </>
                  );
                  return (
                    <li key={id}>
                      {body ? (
                        <details>
                          <summary className="v2-row" style={{ ...touch, display: "list-item" }}>
                            {label}
                          </summary>
                          <p style={{ whiteSpace: "pre-wrap" }}>{body}</p>
                        </details>
                      ) : (
                        <div className="v2-card">{label}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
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
          {research.length > 0 && (
            <>
              <h3>Research</h3>
              <ul style={list}>
                {research.map(({ id, summary, source_name, source_url, date }) => (
                  <li className="v2-card" key={id}>
                    <div className="v2-card-title">{summary}</div>
                    <div className="v2-card-meta" style={{ flexWrap: "wrap" }}>
                      <Source name={source_name} url={source_url} />
                      {date && <time dateTime={date}>{formatCentralDate(`${date}T12:00:00Z`)}</time>}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
      {radar_matches && radar_matches.length > 0 && (
        <section className="dcc-panel" aria-label="Territory Radar matches">
          <div className="dcc-panel-head">
            <h2>Territory Radar</h2>
          </div>
          <ul style={list}>
            {radar_matches.map(({ id, title, stage, source_name, source_url, date, href }) => (
              <li className="v2-card" key={id}>
                <ContextLink href={href}>{title}</ContextLink>
                <div className="v2-card-meta">
                  {RADAR_STAGE_LABELS[stage]} · <time dateTime={date}>{formatCentralDate(date)}</time>
                </div>
                <Source name={source_name} url={source_url} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
