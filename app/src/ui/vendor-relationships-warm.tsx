import { Fragment, useState } from "react";
import {
  type VendorWarmPaths,
  WARM_DRAFT_LABEL,
  WARM_PATH_STATUS,
  type WarmDraft,
} from "../../../shared/warm-paths.ts";

function DraftPreview({ draft }: { draft: WarmDraft }) {
  const [copy, setCopy] = useState<"idle" | "copying" | "copied" | "failed">("idle");

  async function copyDraft() {
    setCopy("copying");
    try {
      await navigator.clipboard.writeText(draft.text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  return (
    <>
      <p className="rel-reason">
        {draft.text.split("\n\n").map((paragraph) => (
          <Fragment key={paragraph}>
            {paragraph}
            <br />
            <br />
          </Fragment>
        ))}
      </p>
      <button
        type="button"
        className="btn btn-secondary"
        disabled={copy === "copying"}
        onClick={() => void copyDraft()}
      >
        Copy draft
      </button>{" "}
      <span role="status">
        {copy === "copied" ? "Copied" : copy === "failed" ? "Copy failed. Select the draft text to copy it." : ""}
      </span>
    </>
  );
}

export function WarmPaths({ read, refresh }: { read: VendorWarmPaths; refresh: () => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const buttons = (key: string, drafts: WarmDraft[]) =>
    drafts
      .filter((draft) => read.status !== "in_network" || draft.kind !== "cold")
      .map((draft) => {
        const draftKey = `${key}:${draft.kind}`;
        return (
          <div key={draftKey}>
            <button
              type="button"
              className="btn"
              aria-expanded={selected === draftKey}
              onClick={() => setSelected(selected === draftKey ? null : draftKey)}
            >
              {WARM_DRAFT_LABEL[draft.kind]}
            </button>
            {selected === draftKey && <DraftPreview key={draftKey} draft={draft} />}
          </div>
        );
      });
  return (
    <section aria-label="Warm paths">
      <p>
        <strong>Warm paths</strong> · {WARM_PATH_STATUS[read.status]}
      </p>
      {read.routes.length > 0 && (
        <ol>
          {read.routes.map(({ id, via, reason, drafts }) => (
            <li key={id}>
              <strong className="rel-reason">{via.map(({ name }) => name).join(" → ")}</strong>
              <p className="rel-reason">{reason}</p>
              {buttons(id, drafts)}
            </li>
          ))}
        </ol>
      )}
      {read.credits.length > 0 && (
        <p className="rel-reason">
          {read.credits
            .map(
              ({ maker, outcomes }) =>
                `${maker} credited for ${outcomes} completed ${outcomes === 1 ? "referral" : "referrals"}.`,
            )
            .join(" ")}
        </p>
      )}
      {buttons("vendor", read.drafts)}
      <button type="button" className="btn btn-quiet" onClick={refresh}>
        Refresh paths
      </button>
    </section>
  );
}
