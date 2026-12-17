import { useMemo } from "react";
import type { EmailDraft, WeeklyCardConfig } from "../doc-email-card.tsx";
import type { DocLinkRequest } from "../doc-link.ts";
import type { WeeklyUpdateRef } from "./doc-work-client.ts";
import type { TextDraft } from "./draft-edits.ts";
import { type BoundEmail, SavedEmail } from "./email-composer.tsx";
import { skipWeeklyUpdate } from "./email-edit.ts";

const vendorRoleLabels: Record<Exclude<WeeklyUpdateRef["role"], "client" | "client_contact">, string> = {
  attorney: "Attorney",
  lender: "Lender",
  title: "Title",
  cpa: "CPA",
  contractor: "Contractor",
  architect: "Architect",
  equipment_it: "Equipment and IT",
};

export function weeklyAudienceLabel(audience: WeeklyUpdateRef["audience"], role: WeeklyUpdateRef["role"]): string {
  if (audience === "client" || role === "client" || role === "client_contact") return "Client";
  return `Vendor · ${vendorRoleLabels[role]}`;
}

export type WeeklyEmailProps = {
  weekly: WeeklyUpdateRef;
  actor: string | null | undefined;
  readOnly?: boolean | undefined;
  request: DocLinkRequest | undefined;
  storage?: ((field: "doc-email-action", id: string) => TextDraft) | undefined;
  onApproved?: ((draft: EmailDraft) => void) | undefined;
  onSkipped?: ((updateId: string) => void) | undefined;
};

export function WeeklyEmailReview({
  weekly,
  actor,
  readOnly = false,
  request,
  storage,
  onApproved,
  onSkipped,
}: WeeklyEmailProps) {
  const copyKey = `${weekly.call_id}:${weekly.update_id}:${weekly.turn_id}`;
  const receipt = useMemo(
    () => ({ conversation_id: weekly.conversation_id, turnId: weekly.turn_id }),
    [weekly.conversation_id, weekly.turn_id],
  );
  const bound = useMemo<BoundEmail | undefined>(
    () =>
      !readOnly && actor && request
        ? {
            actor,
            request,
            record: { kind: "deal", id: weekly.deal_id },
            key: copyKey,
          }
        : undefined,
    [readOnly, actor, request, weekly.deal_id, copyKey],
  );
  const config = useMemo<WeeklyCardConfig | undefined>(
    () =>
      request
        ? {
            audienceLabel: weeklyAudienceLabel(weekly.audience, weekly.role),
            recipientName: weekly.recipient_name,
            address: weekly.address,
            callId: weekly.call_id,
            updateId: weekly.update_id,
            revision: weekly.revision,
            sources: weekly.sources,
            stale: weekly.stale,
            skipped: weekly.skipped,
            async skip(version, idempotency_key, signal) {
              await skipWeeklyUpdate(request, weekly.call_id, weekly.update_id, { idempotency_key, version }, signal);
            },
            onApproved,
            onSkipped: onSkipped && (() => onSkipped(weekly.update_id)),
          }
        : undefined,
    [request, weekly, onApproved, onSkipped],
  );

  if (!bound || !config) {
    return (
      <section className="home-doc-work-part" aria-label="Weekly update privacy">
        <p role="status">Private weekly drafts and send authority stay with the deal owner.</p>
      </section>
    );
  }

  return (
    <div className="home-new-email">
      <SavedEmail
        key={copyKey}
        bound={bound}
        receipt={receipt}
        weekly={config}
        targetLabel={weekly.deal_name}
        storage={storage}
      />
    </div>
  );
}
