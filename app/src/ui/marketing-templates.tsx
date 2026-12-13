import { useEffect, useRef, useState } from "react";
import { words } from "./knowledge-values.tsx";
import type { MarketingQueue, Read, Template } from "./marketing.tsx";
import { platformLabels } from "./marketing-ads-model.ts";
import { centralMonthDay, percent } from "./marketing-display.tsx";
import { BadgeView } from "./marketing-review.tsx";
import {
  filterTemplates,
  type TemplateApproval,
  type TemplateFormat,
  templateApprovals,
  templateFormats,
} from "./marketing-templates-model.ts";

const PREVIEW_WIDTH = 1080;
const formatLabels: Record<TemplateFormat, string> = {
  all: "All",
  document: "Document",
  photo_set: "Photo set",
  photo: "Photo",
};
const approvalLabels: Record<TemplateApproval, string> = {
  all: "All",
  approved: "Approved",
  needs_first_approval: "Needs first approval",
};

function Preview({ template }: { template: Template }) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const box = frame.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setScale((entry?.contentRect.width ?? 0) / PREVIEW_WIDTH));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  if (!template.preview)
    return <div className="marketing-template-tile">{`${words(template.format)} · no preview`}</div>;
  return (
    <div className="marketing-template-frame" ref={frame}>
      <iframe
        src={`/api/engine/marketing/templates/${encodeURIComponent(template.id)}/preview`}
        sandbox=""
        loading="lazy"
        referrerPolicy="no-referrer"
        title={`${template.name} preview`}
        tabIndex={-1}
        style={{ transform: `scale(${scale})` }}
      />
    </div>
  );
}

function day7(template: Template) {
  if (!template.day_7) return "No day-7 numbers yet";
  const { posts, engagement_per_view } = template.day_7;
  return `${percent(engagement_per_view)} engagement per view · ${posts} ${posts === 1 ? "post" : "posts"}`;
}

function Filter<T extends string>({
  label,
  options,
  labels,
  value,
  choose,
}: {
  label: string;
  options: readonly T[];
  labels: Record<T, string>;
  value: T;
  choose: (value: T) => void;
}) {
  return (
    <div className="v2-segmented marketing-filters" role="toolbar" aria-label={label}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          className="v2-segment"
          aria-pressed={value === option}
          onClick={() => choose(option)}
        >
          {labels[option]}
        </button>
      ))}
    </div>
  );
}

export function Templates({
  read,
  queue,
  format,
  approval,
  setFilter,
  reload,
}: {
  read: Read<{ templates: Template[] }>;
  queue: Read<MarketingQueue>;
  format: TemplateFormat;
  approval: TemplateApproval;
  setFilter: (key: "format" | "approval", value: string) => void;
  reload: () => void;
}) {
  const toolbar = (count?: number) => (
    <div className="marketing-toolbar">
      <Filter
        label="Format"
        options={templateFormats}
        labels={formatLabels}
        value={format}
        choose={(value) => setFilter("format", value)}
      />
      <Filter
        label="Approval"
        options={templateApprovals}
        labels={approvalLabels}
        value={approval}
        choose={(value) => setFilter("approval", value)}
      />
      {count !== undefined && (
        <p className="marketing-muted marketing-count">
          {count} {count === 1 ? "design" : "designs"}
        </p>
      )}
    </div>
  );
  if (read.state === "loading" || queue.state === "loading")
    return (
      <>
        {toolbar()}
        <p className="marketing-state" role="status">
          Reading the Campaign Book…
        </p>
      </>
    );
  if (read.state === "failed" || queue.state === "failed")
    return (
      <>
        {toolbar()}
        <p className="marketing-state" role="status">
          The Campaign Book is unavailable.{" "}
          <button className="v2-btn v2-btn--secondary" type="button" onClick={reload}>
            Try again
          </button>
        </p>
      </>
    );

  const accountIds = new Set(queue.data.accounts.map(({ id }) => id));
  const shown = new Set(filterTemplates({ templates: read.data.templates, format, approval }));
  const templates = read.data.templates.filter(({ id }) => shown.has(id));
  return (
    <>
      {toolbar(templates.length)}
      {templates.length === 0 ? (
        <p className="marketing-state">No designs match these filters.</p>
      ) : (
        <ul className="marketing-gallery marketing-scroll" aria-label="Campaign Book designs">
          {templates.map((template) => {
            const resting = template.cooldowns.filter(({ social_account_id }) => accountIds.has(social_account_id));
            return (
              <li key={template.id} className="marketing-template" aria-label={template.name}>
                <Preview template={template} />
                <h3 className="marketing-row-title">{template.name}</h3>
                <div className="marketing-badges">
                  <BadgeView badge={{ tone: "quiet", label: words(template.format) }} />
                  <BadgeView
                    badge={
                      template.is_approved
                        ? { tone: "ok", label: "Approved" }
                        : { tone: "warn", label: "Needs first approval" }
                    }
                  />
                  <BadgeView
                    badge={
                      template.fresh
                        ? { tone: "info", label: "New in the last 60 days" }
                        : { tone: "quiet", label: "Older than 60 days" }
                    }
                  />
                </div>
                {resting.length > 0 && (
                  <div className="marketing-badges">
                    {resting.map((cooldown) => (
                      <BadgeView
                        key={cooldown.social_account_id}
                        badge={{
                          tone: "warn",
                          label: `Resting on ${platformLabels[cooldown.platform] ?? words(cooldown.platform)} · ${cooldown.handle} until ${centralMonthDay(cooldown.free_after)}`,
                        }}
                      />
                    ))}
                  </div>
                )}
                <p className="marketing-muted">{day7(template)}</p>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
