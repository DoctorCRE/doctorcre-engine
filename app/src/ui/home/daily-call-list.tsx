import { leadCallRadarSource } from "../../../../shared/leads.ts";
import { decodeRecordInsight } from "../../../../shared/record-insight.ts";
import { openDoc } from "../doc-companion.ts";
import { callOpenerLaunch } from "../js/leads-call-list.ts";
import { leadTitle, stageLabel } from "../js/leads-model.ts";
import { contactEmailHref, contactPhoneLinks } from "../js/workspace-business-model.ts";
import { RecordInsightBlock } from "../record-insight.tsx";
import type { DailyCallTarget } from "./dashboard-read.ts";

const CALL_LIST = "/leads?view=calls";
const CALL_LIST_LIMIT = 10;
const rowBodyStyle = { minInlineSize: "0" } as const;

export function callListOpenerLaunch(item: DailyCallTarget, live: boolean) {
  return callOpenerLaunch(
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
      target: item,
    },
    live,
  );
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
          const source = !("insight" in item) && leadCallRadarSource(item.radar_signal?.source_url);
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
