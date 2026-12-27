import { RADAR_STAGE_LABELS, type RadarLiveMatches } from "../../../../shared/territory-radar-wire.ts";
import { leadProfileHref, verticalLabels } from "../lead-management/client.ts";
import { formatCentralDate, safeSourceUrl } from "./model.ts";

const kindLabels = { space_need: "Space need", renewal: "Client renewal", lead: "Lead" };
const conflictLabels = { area: "Size", delivery: "Delivery", use: "Use", stage: "Stage" };
const segments: Record<string, string> = {
  lease_renewal: "Lease renewal",
  associate: "Associate",
  startup: "Startup",
  expansion: "Expansion",
  relocating: "Relocating",
  transition: "Transition",
};
const practiceLabels = new Map(Object.entries({ ...verticalLabels, behavioral: "Behavioral health" }));

export function LiveMatches({ matches }: { matches: RadarLiveMatches }) {
  return (
    <div className="v2-decision-card">
      <ul aria-label="Possible matches">
        {matches.targets.map(({ id, name, kind, segment, constraints, next_move }) => (
          <li key={`${kind}:${id}`} className="v2-row">
            <p className="radar-muted">
              {[kindLabels[kind], segment && segments[segment]].filter(Boolean).join(" · ")}
            </p>
            <a
              className="v2-btn v2-btn--secondary"
              href={kind === "lead" ? leadProfileHref(id) : `/deals?deal=${encodeURIComponent(id)}`}
            >
              {name}
            </a>
            <p>
              {constraints
                .filter(({ kind }) => kind !== "stage")
                .map(({ kind, text }) => (kind === "use" ? (practiceLabels.get(text) ?? text) : text))
                .join(" · ")}
            </p>
            {next_move === "visit" && <p>Visit the site to check access and progress.</p>}
          </li>
        ))}
      </ul>
      <p className="v2-row-title">
        {matches.conflicts.length
          ? `Competing reports · ${matches.conflicts.map((field) => conflictLabels[field]).join(", ")}`
          : "Sources"}
      </p>
      <ul aria-label="Dated sources">
        {matches.sources.map((source) => {
          const href = safeSourceUrl(source.url);
          const date = formatCentralDate(source.at);
          const dated = date ? `${source.date_kind === "published" ? "Published" : "Detected"} ${date}` : null;
          return (
            <li
              key={JSON.stringify([
                source.name,
                source.url,
                source.at,
                source.area,
                source.delivery,
                source.use,
                source.stage,
              ])}
              className="v2-row"
            >
              {href ? (
                <a className="v2-btn v2-btn--secondary" href={href} target="_blank" rel="noopener noreferrer">
                  {source.name}
                </a>
              ) : (
                <p>{source.name}</p>
              )}
              <p className="radar-muted">{dated}</p>
              <p>
                {[
                  RADAR_STAGE_LABELS[source.stage],
                  source.area,
                  source.delivery && `Reported delivery ${source.delivery}`,
                  source.use && (practiceLabels.get(source.use) ?? source.use),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
