import { type ReactNode, useEffect, useId, useRef } from "react";
import {
  RADAR_CATEGORY_LABELS,
  RADAR_PARTNER_STATE_LABELS,
  RADAR_SIGNAL_TIER_LABELS,
  RADAR_STAGE_LABELS,
  type RadarCard,
  type RadarPartnerState,
} from "../../../../shared/territory-radar-wire.ts";
import { setDocFocus } from "../doc-companion.ts";
import { LiveMatches } from "./live-matches.tsx";
import {
  askDocHref,
  askDocQuestion,
  corridorLabel,
  formatCentralDate,
  formatCentralDateTime,
  type RadarSignal,
  safeSourceUrl,
} from "./model.ts";
import { ConfidenceTag } from "./snapshot-view.tsx";

const CHOICES: { state: RadarPartnerState; label: string }[] = [
  { state: "watching", label: "Watch" },
  { state: "pinned", label: "Pin" },
  { state: "dismissed", label: "Dismiss" },
];

type PaneProps = {
  signal: RadarSignal | null;
  /** The paper story's other sources the partner still sees. */
  related: RadarCard[];
  saving: boolean;
  onOpen: (id: string) => void;
  onState: (state: RadarPartnerState | null) => void;
  onClose: () => void;
};

function Facts({ signal }: { signal: RadarSignal }) {
  const href = safeSourceUrl(signal.source_url);
  const movedOn = formatCentralDateTime(signal.stage_changed_at);
  const facts: [string, ReactNode][] = [
    ["Location", signal.location_text],
    ["Jurisdiction", signal.jurisdiction],
    ["Corridor", corridorLabel(signal.corridor)],
    ["Category", RADAR_CATEGORY_LABELS[signal.category]],
    [
      "Stage",
      signal.previous_stage && signal.previous_stage !== signal.stage
        ? `${RADAR_STAGE_LABELS[signal.stage]}, moved from ${RADAR_STAGE_LABELS[signal.previous_stage]}${movedOn ? ` on ${movedOn}` : ""}`
        : RADAR_STAGE_LABELS[signal.stage],
    ],
    ["Confidence", <ConfidenceTag key="confidence" confidence={signal.confidence} />],
    ["Source type", RADAR_SIGNAL_TIER_LABELS[signal.signal_tier]],
    ["Corroboration", signal.corroborations ? `${signal.corroborations} more sources` : null],
    ["Published", formatCentralDate(signal.published_at)],
    ["Detected", formatCentralDate(signal.detected_at)],
    [
      "Source",
      href ? (
        <a key="source" href={href} target="_blank" rel="noopener noreferrer">
          {signal.source_name}
        </a>
      ) : (
        signal.source_name
      ),
    ],
  ];
  return (
    <dl className="v2-pane-facts radar-facts">
      {facts
        .filter(([, value]) => value !== null && value !== "")
        .map(([label, value]) => (
          <div key={label} className="radar-fact">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

function RelatedSources({ related, onOpen }: Pick<PaneProps, "related" | "onOpen">) {
  if (!related.length) return null;
  return (
    <section className="radar-pane-sources" aria-labelledby="radar-pane-sources-heading">
      <h3 id="radar-pane-sources-heading">Other sources in this story</h3>
      <ul>
        {related.map((card) => (
          <li key={card.item_id}>
            <button
              type="button"
              className="v2-btn v2-btn--ghost radar-story-source"
              onClick={() => onOpen(card.item_id)}
            >
              {card.source_name} · {RADAR_STAGE_LABELS[card.stage]}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PaneContent({ signal, related, saving, onOpen, onState, onClose, titleId }: PaneProps & { titleId: string }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!signal) return;
    return setDocFocus({
      key: `signal:${signal.id}`,
      label: signal.title,
      href: "/doc-chats",
      suggestions: [{ label: "Assess this signal", question: askDocQuestion(signal) }],
    });
  }, [signal]);
  useEffect(() => {
    if (signal?.id) title.current?.focus();
  }, [signal?.id]);
  return (
    <>
      <header className="v2-pane-band">
        <span className="v2-pane-eyebrow">Territory Radar signal</span>
        <button type="button" className="v2-btn v2-btn--ghost" aria-label="Close signal" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="v2-pane-body">
        {signal ? (
          <>
            <p className="v2-pane-eyebrow">
              {corridorLabel(signal.corridor)} · {RADAR_CATEGORY_LABELS[signal.category]}
            </p>
            <h2 id={titleId} className="v2-pane-title" tabIndex={-1} ref={title}>
              {signal.title}
            </h2>
            {signal.confidence === "rumor" && (
              <p className="radar-banner" data-status="warn" role="note">
                <span className="v2-status-glyph" aria-hidden="true" />
                <span>Unconfirmed rumor. Verify before acting on it.</span>
              </p>
            )}
            <p className="radar-summary">{signal.summary}</p>
            <Facts signal={signal} />
            <RelatedSources related={related} onOpen={onOpen} />
            {signal.live_matches && signal.my_state !== "dismissed" && (
              <section aria-label="Possible matches">
                <h3>Possible matches</h3>
                <LiveMatches matches={signal.live_matches} />
              </section>
            )}
          </>
        ) : (
          <>
            <h2 id={titleId} className="v2-pane-title" tabIndex={-1} ref={title}>
              Signal not found
            </h2>
            <p>This signal is not in the loaded Weekly Edition or All Signals lists.</p>
          </>
        )}
      </div>
      {signal && (
        <footer className="v2-pane-actions radar-pane-actions">
          <fieldset className="v2-segmented" aria-label="My state" aria-busy={saving ? "true" : undefined}>
            {CHOICES.map(({ state, label }) => (
              <button
                key={state}
                type="button"
                className="v2-segment"
                aria-pressed={signal.my_state === state}
                onClick={() => onState(signal.my_state === state ? null : state)}
              >
                {label}
              </button>
            ))}
          </fieldset>
          {signal.my_state && (
            <button type="button" className="v2-btn v2-btn--ghost" onClick={() => onState(null)}>
              Clear {RADAR_PARTNER_STATE_LABELS[signal.my_state]}
            </button>
          )}
          <a className="v2-btn v2-btn--primary radar-ask" href={askDocHref(signal)}>
            Ask Doc about this signal
          </a>
        </footer>
      )}
    </>
  );
}

/** The docked 400px reading pane on a computer. */
export function ReadingPane(props: PaneProps) {
  const titleId = useId();
  return (
    <aside className="v2-pane radar-pane" aria-labelledby={titleId}>
      <PaneContent {...props} titleId={titleId} />
    </aside>
  );
}

/** The modal bottom sheet on a phone; Escape or the backdrop closes it. */
export function ReadingSheet(props: PaneProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { onClose } = props;
  useEffect(() => {
    const sheet = dialog.current;
    if (!sheet) return;
    if (!sheet.open) sheet.showModal();
    // showModal focuses the first control; the sheet opens on its title like the docked pane.
    sheet.querySelector<HTMLElement>(".v2-pane-title")?.focus();
    const cancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    const backdrop = (event: MouseEvent) => {
      if (event.target === sheet && event.clientY < sheet.getBoundingClientRect().top) onClose();
    };
    sheet.addEventListener("cancel", cancel);
    sheet.addEventListener("click", backdrop);
    return () => {
      sheet.removeEventListener("cancel", cancel);
      sheet.removeEventListener("click", backdrop);
      if (sheet.open) sheet.close();
    };
  }, [onClose]);
  return (
    <dialog ref={dialog} className="v2-sheet radar-sheet" aria-labelledby={titleId}>
      <PaneContent {...props} titleId={titleId} />
    </dialog>
  );
}
