import { leadCallRadarSource } from "../../../../shared/leads.ts";
import {
  decodeRecordInsight,
  type RecordInsightOpenerFact,
  recordInsightOpenerFact,
} from "../../../../shared/record-insight.ts";
import { openDoc } from "../doc-companion.ts";
import { BUSINESS_TIME_ZONE } from "../js/business-date.ts";
import { callOpenerLaunch } from "../js/leads-call-list.ts";
import { leadTitle, stageLabel } from "../js/leads-model.ts";
import { contactEmailHref, contactPhoneLinks } from "../js/workspace-business-model.ts";
import { RecordInsightBlock } from "../record-insight.tsx";
import type { DailyCallTarget } from "./dashboard-read.ts";

const CALL_LIST = "/leads?view=calls";
const CALL_LIST_LIMIT = 10;
const OPENER_CLOSING = "Use the recorded evidence and flag any uncertainty.";
const rowBodyStyle = { minInlineSize: "0" } as const;
const centralDate = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE });
const openerDate = (date: string) => (date.length === 10 ? date : centralDate.format(new Date(date)));

function openerFactLines(fact: RecordInsightOpenerFact): string[] {
  const citation = [fact.source_label, fact.source_url, `Source ID ${fact.source_id}`].filter(Boolean).join(" · ");
  return [
    `Recorded fact: ${fact.headline} (${openerDate(fact.event_date)}) · ${fact.link_reason}`,
    `Citation: ${citation}`,
    `Opening question: ${fact.opener_prompt}`,
  ];
}

function appendOpenerFact(question: string, fact: RecordInsightOpenerFact): string {
  if (question.includes(fact.opener_prompt) || question.includes(fact.source_id)) return question;
  const lines = question.split("\n");
  const extra = openerFactLines(fact);
  if (lines.at(-1) === OPENER_CLOSING) return [...lines.slice(0, -1), ...extra, OPENER_CLOSING].join("\n");
  return [...lines, ...extra].join("\n");
}

export function callListOpenerLaunch(item: DailyCallTarget, live: boolean) {
  const { insight: rawInsight, ...base } = item;
  const insight = decodeRecordInsight(rawInsight);
  const fact = recordInsightOpenerFact(insight);
  // Keep secondary Radar citations out of the opener when chosen evidence supersedes or sanitizes Radar.
  const target: DailyCallTarget = insight ? { ...base, insight, radar_signal: null } : base;
  const launch = callOpenerLaunch(
    {
      lead: {
        id: item.lead_id,
        party_id: item.party_id,
        doctor_name: item.name,
        practice_name: item.practice_name,
        stage: item.stage,
        market: item.market_name ? { name: item.market_name } : null,
        specialty: item.specialty,
        city: item.city,
        state: item.state,
      },
      target,
    },
    live,
  );
  return fact ? { ...launch, question: appendOpenerFact(launch.question, fact) } : launch;
}

export default function DailyCallList({
  items,
  readOnly,
  live,
}: {
  items: readonly DailyCallTarget[];
  readOnly: boolean;
  live: boolean;
}) {
  return (
    <section className="home-move-group" aria-label="Today’s call list">
      <header className="home-call-header">
        <h3 className="home-group-heading">Today’s call list</h3>
        <a className="v2-btn v2-btn--quiet" href={CALL_LIST}>
          Open Call list
        </a>
      </header>
      <ol className="home-call-list">
        {items.slice(0, CALL_LIST_LIMIT).map((item, index) => {
          const insight = decodeRecordInsight(item.insight);
          const source = !insight && leadCallRadarSource(item.radar_signal?.source_url);
          const phone = contactPhoneLinks(item.phone)?.tel;
          const email = contactEmailHref(item.email);
          return (
            <li className="home-call-row" key={item.lead_id}>
              <span className="v2-count">{index + 1}</span>
              <div style={rowBodyStyle}>
                <a className="home-call-name" href={item.href}>
                  {leadTitle({ name: item.name })}
                </a>
                <p className="home-call-meta">
                  {[stageLabel(item.stage), item.market_name, item.practice_name].filter(Boolean).join(" · ")}
                </p>
                <p>
                  <b>Why now</b> {item.reason_summary}
                </p>
                {insight && <RecordInsightBlock insight={insight} />}
                <div className="home-call-actions">
                  {phone && (
                    <a className="v2-btn v2-btn--quiet" href={phone}>
                      Call
                    </a>
                  )}
                  {email && (
                    <a className="v2-btn v2-btn--quiet" href={email}>
                      Email
                    </a>
                  )}
                  {source && (
                    <a className="v2-btn v2-btn--quiet" href={source} target="_blank" rel="noopener noreferrer">
                      Radar source
                    </a>
                  )}
                  <button
                    className="v2-btn v2-btn--secondary"
                    disabled={readOnly}
                    type="button"
                    onClick={() => {
                      if (readOnly) return;
                      const { href, ...options } = callListOpenerLaunch(item, live);
                      openDoc(href, options);
                    }}
                  >
                    Draft opener
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
