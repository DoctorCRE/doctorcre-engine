import { PHASE_BY_SLUG } from "../../../js/client.js";

type FixtureDeal = {
  id: string;
  name: string;
  phase: string;
  version?: number;
  next_step?: string;
  next_date?: string | null;
  email_actions?: {
    id: string;
    description: string;
    due_on: string | null;
    owner: string;
    status: string;
    hold_until: string | null;
  }[];
};

type FixtureProposalRow = {
  id: string;
  version: number;
  kind: string;
  deal: string | null;
  deal_name: string | null;
  confidence: number;
  suspected_instruction: null;
  status: string;
  source: {
    activity_id: string;
    sender: string;
    subject: string;
    occurred_at: string;
    evidence_quote: string;
  };
  confirm_verb: string;
  preview_error: string | null;
  preview?: unknown;
  reply_draft?: {
    subject: string;
    body: string;
    owner: string;
    to: string[];
    cc: string[];
  };
  proposed_matter?: string | null;
  sender_role?: string;
  subject_type?: string;
  subject_id?: string;
  subject_name?: string;
  current_action?: { description: string; due_date: string | null; owner: string } | null;
  disposition?: string;
  deferred_until?: string;
  note?: string | null;
  current_deal_id?: string | null;
  submitted_email?: { subject: string; body: string };
  send_result?: null;
  result_recorded_at?: null;
  resolution_reason?: string;
  resolved_at?: string;
};

type FixtureOptions = {
  deals: Map<string, FixtureDeal>;
  seedDeals: readonly FixtureDeal[];
  actor: string;
  client: {
    setNextStep(args: {
      deal: string;
      text: string;
      next_date: string | null;
      base_version: number;
      idempotency_key: string;
    }): Promise<unknown>;
  };
  pushEvent(event: Record<string, unknown>): void;
  replyDrafts?: boolean | undefined;
  filingProposals?: boolean | undefined;
  nonDealProposals?: boolean | undefined;
};

type ProposalPreviewArgs = {
  deal?: string | null | undefined;
  activity_id: string;
  evidence_quote: string;
  text?: string | undefined;
  next_date?: string | null | undefined;
  owner?: string | undefined;
};

type ProposalPreview = {
  contract: string;
  proposal_digest: string;
  text?: string | null | undefined;
  next_date?: string | null | undefined;
  owner?: string | undefined;
  base_version?: number | undefined;
  to_phase?: string | undefined;
  [key: string]: unknown;
};

type ConfirmArgs = ProposalPreviewArgs & {
  idempotency_key: string;
  proposal_digest: string;
};

type ListProposalArgs = {
  deal?: string | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
  mode?: string | undefined;
  status?: string | undefined;
  include_non_deal?: boolean | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

async function digest(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))));
  return `sha256:${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function fail(error: string): never {
  throw Object.assign(Error(error), { payload: { error } });
}

function seedFixtureRows({
  deals,
  seedDeals,
  actor,
  replyDrafts,
  filingProposals,
  nonDealProposals,
}: Pick<
  FixtureOptions,
  "deals" | "seedDeals" | "actor" | "replyDrafts" | "filingProposals" | "nonDealProposals"
>): FixtureProposalRow[] {
  const phaseDeal = seedDeals.find((deal) => deal.phase === "Research") || seedDeals[1];
  const stepDeal = seedDeals.find((deal) => deal.id !== phaseDeal?.id);
  const rows: FixtureProposalRow[] = [stepDeal, phaseDeal]
    .filter((seed): seed is FixtureDeal => Boolean(seed))
    .flatMap((seed) => {
      const deal = deals.get(seed.id);
      return deal ? [deal] : [];
    })
    .map((deal, index) => ({
      id: `10000000-0000-4000-8000-00000000000${index + 1}`,
      version: 1,
      kind: index ? "phase_move" : "next_step",
      deal: deal.id,
      deal_name: deal.name,
      confidence: 0.9,
      suspected_instruction: null,
      status: "pending",
      source: {
        activity_id: `30000000-0000-4000-8000-00000000000${index + 1}`,
        sender: "Dana Demo <demo-correspondent@example.test>",
        subject: index ? "Demo confirmed tour" : "Demo plan follow-up",
        occurred_at: "2026-10-26T12:00:00Z",
        evidence_quote: index ? "The tour is confirmed for November 3." : "Please send the revised plan by November 3.",
      },
      confirm_verb: index ? "confirm-email-deal-progress" : "confirm-email-next-step",
      preview_error: null,
    }));
  const firstRow = rows[0];
  if (replyDrafts && stepDeal && firstRow) {
    rows.push({
      ...structuredClone(firstRow),
      id: "10000000-0000-4000-8000-000000000003",
      kind: "reply_draft",
      confirm_verb: "submit-email-draft",
      preview: null,
      reply_draft: {
        subject: "Re: Demo floor plan",
        body: "Thank you for the plan.",
        owner: actor,
        to: ["demo-correspondent@example.test"],
        cc: [actor === "joe" ? "demo-dell@example.test" : "demo-joe@example.test"],
      },
    });
  }
  if (filingProposals && stepDeal && firstRow) {
    for (const [index, kind] of ["file_to_deal", "possible_new_deal"].entries()) {
      rows.push({
        ...structuredClone(firstRow),
        id: `10000000-0000-4000-8000-00000000001${index}`,
        kind,
        deal: index ? null : stepDeal.id,
        deal_name: index ? null : stepDeal.name,
        proposed_matter: index ? "Possible new demo practice" : null,
        sender_role: "client",
        confirm_verb: "confirm-email-filing",
      });
    }
  }
  if (nonDealProposals && firstRow) {
    for (const [index, subject_type] of ["client", "lead", "vendor"].entries()) {
      rows.push({
        ...structuredClone(firstRow),
        id: `10000000-0000-4000-8000-00000000002${index}`,
        deal: null,
        deal_name: null,
        subject_type,
        subject_id: `40000000-0000-4000-8000-00000000000${index}`,
        subject_name: `Demo ${subject_type} contact`,
        current_action: null,
        source: {
          ...structuredClone(firstRow.source),
          activity_id: `30000000-0000-4000-8000-00000000002${index}`,
        },
      });
    }
  }
  return rows;
}

async function buildPreview(
  rows: readonly FixtureProposalRow[],
  deals: Map<string, FixtureDeal>,
  args: ProposalPreviewArgs,
  kind: string,
): Promise<ProposalPreview> {
  const row = rows.find(
    (item) => item.deal === (args.deal ?? null) && item.source.activity_id === args.activity_id && item.kind === kind,
  );
  if (!row || row.source.evidence_quote !== args.evidence_quote) fail("email_evidence_not_found");
  if (kind === "file_to_deal" || kind === "possible_new_deal") {
    const value = {
      contract: "email-filing.v1",
      proposal_id: row.id,
      kind,
      deal: row.deal,
      activity_id: row.source.activity_id,
      evidence_quote: row.source.evidence_quote,
      sender_role: row.sender_role,
      sender: { name: "Demo client", party_id: "demo-contact" },
      new_people: [],
      text: row.proposed_matter,
      requires_confirmation: true,
    };
    return { ...value, proposal_digest: await digest(value) };
  }
  if (row.deal === null && kind === "next_step") {
    const value = {
      contract: "email-next-step.v1",
      status: "proposed",
      deal: null,
      deal_name: null,
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      subject_name: row.subject_name,
      text: args.text,
      next_date: args.next_date,
      owner: args.owner || "joe",
      current_next_step: row.current_action?.description ?? null,
      current_next_date: row.current_action?.due_date ?? null,
      current_owner_actions: row.current_action ? [row.current_action] : [],
      evidence_quote: args.evidence_quote,
      source: { activity_id: row.source.activity_id },
      requires_confirmation: true,
    };
    return { ...value, proposal_digest: await digest(value) };
  }
  const deal = row.deal ? deals.get(row.deal) : undefined;
  if (!deal) fail("email_proposal_deal_invalid");
  if (kind === "phase_move" && deal.phase !== "Research") fail("email_deal_quote_invalid");
  const value = {
    contract: kind === "next_step" ? "email-next-step.v1" : "email-deal-progress.v1",
    status: "proposed",
    deal: row.deal,
    deal_name: row.deal_name,
    base_version: deal.version || 1,
    requires_confirmation: true,
    evidence_quote: args.evidence_quote,
    source: { activity_id: row.source.activity_id, evidence_ref: `activity:${row.source.activity_id}` },
    ...(kind === "next_step"
      ? {
          text: args.text,
          next_date: args.next_date,
          owner: args.owner || "joe",
          current_next_step: deal.next_step || "",
          current_next_date: deal.next_date || null,
          ...(args.owner === "dell" ? { current_owner_actions: [] } : {}),
        }
      : {
          from_phase: Object.keys(PHASE_BY_SLUG).find((slug) => PHASE_BY_SLUG[slug] === deal.phase),
          to_phase: "site_selection",
        }),
  };
  return { ...value, proposal_digest: await digest(value) };
}

function errorPayloadCode(error: unknown): string {
  const payload = isRecord(error) && isRecord(error.payload) ? error.payload : null;
  return typeof payload?.error === "string" ? payload.error : "preview_failed";
}

export function createEmailProposalsFixture({
  deals,
  seedDeals,
  actor,
  client,
  pushEvent,
  replyDrafts = false,
  filingProposals = false,
  nonDealProposals = false,
}: FixtureOptions) {
  const rows = seedFixtureRows({ deals, seedDeals, actor, replyDrafts, filingProposals, nonDealProposals });
  const receipts = new Map<string, Record<string, unknown>>();
  const preview = (args: ProposalPreviewArgs, kind: string) => buildPreview(rows, deals, args, kind);

  async function applyConfirmedRow(
    row: FixtureProposalRow,
    shown: ProposalPreview,
    idempotencyKey: string,
  ): Promise<void> {
    if (row.kind === "next_step") {
      if (row.deal === null) {
        row.current_action = {
          description: shown.text ?? "",
          due_date: shown.next_date ?? null,
          owner: shown.owner ?? "joe",
        };
        return;
      }
      if (shown.owner === "joe") {
        await client.setNextStep({
          deal: row.deal,
          text: shown.text ?? "",
          next_date: shown.next_date ?? null,
          base_version: shown.base_version ?? 1,
          idempotency_key: idempotencyKey,
        });
        return;
      }
      const deal = deals.get(row.deal);
      if (!deal) fail("email_proposal_deal_invalid");
      deal.email_actions = [
        {
          id: row.id,
          description: shown.text ?? "",
          due_on: shown.next_date ?? null,
          owner: "dell",
          status: "open",
          hold_until: null,
        },
      ];
      deal.next_date = shown.next_date ?? null;
      deal.version = (deal.version ?? 1) + 1;
      pushEvent({
        actor,
        verb: "confirm-email-next-step",
        subject_id: row.deal,
        field: "next_date",
        new_value: shown.next_date,
      });
      return;
    }
    const deal = row.deal ? deals.get(row.deal) : undefined;
    if (!deal) fail("email_proposal_deal_invalid");
    const before = deal.phase;
    const toPhase = shown.to_phase ? PHASE_BY_SLUG[shown.to_phase] : undefined;
    if (toPhase) deal.phase = toPhase;
    deal.version = (deal.version ?? 1) + 1;
    pushEvent({
      actor,
      verb: "confirm-email-deal-progress",
      subject_id: row.deal,
      field: "phase",
      old_value: before,
      new_value: deal.phase,
    });
  }

  async function confirm(args: ConfirmArgs, kind: string): Promise<Record<string, unknown>> {
    if (actor !== "joe") fail("joe_confirmation_required");
    const existing = receipts.get(args.idempotency_key);
    if (existing) return structuredClone(existing);
    const shown = await preview(args, kind);
    if (shown.proposal_digest !== args.proposal_digest) {
      fail(kind === "next_step" ? "email_next_step_proposal_stale" : "email_deal_proposal_stale");
    }
    const row = rows.find(
      (item) => item.deal === (args.deal ?? null) && item.kind === kind && item.source.activity_id === args.activity_id,
    );
    if (!row || row.status === "confirmed") fail("email_proposal_not_pending");
    await applyConfirmedRow(row, shown, args.idempotency_key);
    row.status = "confirmed";
    row.version += 1;
    const receipt = { ...shown, status: "confirmed", requires_confirmation: false, email_proposal_id: row.id };
    receipts.set(args.idempotency_key, receipt);
    return structuredClone(receipt);
  }

  async function previewEmailFiling(args: {
    proposal_id: string;
    deal: string;
    correction_reason?: string | null | undefined;
  }): Promise<ProposalPreview> {
    const row = rows.find((item) => item.id === args.proposal_id);
    const target = deals.get(args.deal);
    if (!row || !target) fail("email_proposal_deal_invalid");
    const shown = await preview(
      { deal: row.deal, activity_id: row.source.activity_id, evidence_quote: row.source.evidence_quote },
      row.kind,
    );
    const value = {
      ...shown,
      contract: "email-followups.v2",
      deal: args.deal,
      base_version: row.version,
      target_version: target.version || 1,
      correction_reason: args.correction_reason || null,
    };
    return { ...value, proposal_digest: await digest(value) };
  }

  return {
    async listEmailProposals({ deal, limit, cursor, mode, status, include_non_deal = false }: ListProposalArgs = {}) {
      if (mode === "recent_outcomes") {
        if (status !== undefined || (limit !== undefined && limit > 50)) fail("email_outcomes_arguments_invalid");
        if (cursor) fail("email_proposals_cursor_invalid");
        return {
          schema_version: "email-reply-outcomes.v1",
          proposals: [],
          send: false,
          more: false,
          next_cursor: null,
        };
      }
      const proposals: Record<string, unknown>[] = [];
      const start = cursor ? rows.findIndex((item) => item.id === cursor) + 1 : 0;
      if (cursor && (!start || (deal && rows[start - 1]?.deal !== deal))) fail("email_proposals_cursor_invalid");
      const pending = rows
        .slice(start)
        .filter(
          (item) =>
            item.status === (status || "pending") &&
            (!item.deferred_until || Date.parse(item.deferred_until) <= Date.now()) &&
            (!deal || item.deal === deal) &&
            (include_non_deal || item.kind !== "next_step" || item.deal !== null),
        );
      // eslint-disable-next-line no-restricted-syntax -- Synthetic proposal preview visits each row in the finite pending snapshot at most 1 time, shortened by limit when provided; no retry scheduler.
      for (const row of pending.slice(0, limit || pending.length)) {
        const { status: rowStatus, ...item } = row;
        if (row.kind === "reply_draft") {
          proposals.push(structuredClone({ ...item, status: rowStatus }));
          continue;
        }
        try {
          item.preview = await preview(
            {
              deal: row.deal,
              activity_id: row.source.activity_id,
              evidence_quote: row.source.evidence_quote,
              text: "Send the revised plan",
              next_date: "2026-11-03",
              owner: "joe",
            },
            row.kind,
          );
        } catch (error) {
          item.preview = null;
          item.preview_error = errorPayloadCode(error);
        }
        proposals.push(structuredClone(item));
      }
      const more = limit ? pending.length > limit : false;
      const last = proposals.at(-1);
      return {
        schema_version: "email-proposals.v1",
        proposals,
        send: false,
        ...(limit ? { more, next_cursor: more && typeof last?.id === "string" ? last.id : null } : {}),
      };
    },
    previewEmailNextStep: (args: ProposalPreviewArgs) => preview(args, "next_step"),
    previewEmailDealProgress: (args: ProposalPreviewArgs) => preview(args, "phase_move"),
    previewEmailFiling,
    async snoozeEmailProposal(args: {
      idempotency_key: string;
      proposal_id: string;
      base_version: number;
      deferred_until: string;
      note?: string | null | undefined;
    }) {
      const existing = receipts.get(args.idempotency_key);
      if (existing) return structuredClone(existing);
      const row = rows.find((item) => item.id === args.proposal_id);
      if (row?.status !== "pending") fail("email_proposal_not_pending");
      if (row.reply_draft && row.reply_draft.owner !== actor) fail("email_draft_not_owner");
      if (row.version !== args.base_version) fail("version_conflict");
      if (!(Date.parse(args.deferred_until) > Date.now())) fail("email_proposal_fields_invalid");
      row.version += 1;
      row.disposition = "deferred";
      row.deferred_until = new Date(args.deferred_until).toISOString();
      row.note = args.note ?? null;
      const receipt = {
        ok: true,
        proposal_id: row.id,
        version: row.version,
        status: "pending",
        disposition: row.disposition,
        deferred_until: row.deferred_until,
        note: row.note,
      };
      receipts.set(args.idempotency_key, receipt);
      return structuredClone(receipt);
    },
    async handleEmailProposal(args: {
      idempotency_key: string;
      proposal_id: string;
      base_version: number;
      note?: string | null | undefined;
    }) {
      const existing = receipts.get(args.idempotency_key);
      if (existing) return structuredClone(existing);
      const row = rows.find((item) => item.id === args.proposal_id);
      if (!row || !["next_step", "reply_draft"].includes(row.kind) || row.status !== "pending") {
        fail("email_proposal_deal_invalid");
      }
      if (row.reply_draft && row.reply_draft.owner !== actor) fail("email_draft_not_owner");
      if (row.version !== args.base_version) fail("version_conflict");
      row.status = "confirmed";
      row.version += 1;
      row.note = args.note ?? null;
      const receipt = {
        ok: true,
        proposal_id: row.id,
        status: "confirmed",
        disposition: "handled",
        note: row.note,
        version: row.version,
      };
      receipts.set(args.idempotency_key, receipt);
      return structuredClone(receipt);
    },
    async confirmEmailFiling(args: {
      idempotency_key: string;
      proposal_id: string;
      base_version: number;
      proposal_digest: string;
      deal?: string | undefined;
      correction_reason?: string | null | undefined;
      disposition?: string | undefined;
      note?: string | null | undefined;
    }) {
      const existing = receipts.get(args.idempotency_key);
      if (existing) return structuredClone(existing);
      const row = rows.find(
        (item) => item.id === args.proposal_id && ["file_to_deal", "possible_new_deal"].includes(item.kind),
      );
      if (row?.status !== "pending") fail("email_proposal_not_pending");
      if (row.version !== args.base_version) fail("version_conflict");
      const shown = args.deal
        ? await previewEmailFiling({
            proposal_id: args.proposal_id,
            deal: args.deal,
            correction_reason: args.correction_reason,
          })
        : await preview(
            { deal: row.deal, activity_id: row.source.activity_id, evidence_quote: row.source.evidence_quote },
            row.kind,
          );
      if (shown.proposal_digest !== args.proposal_digest) fail("email_proposal_stale");
      const deal = args.deal || row.deal;
      if (!deal || !deals.has(deal)) fail("email_new_deal_not_found");
      row.status = "confirmed";
      row.version += 1;
      const receipt = {
        ok: true,
        status: "confirmed",
        proposal_id: row.id,
        version: row.version,
        disposition: args.disposition || "filed",
        note: args.note ?? null,
        deal,
        activity_id: row.source.activity_id,
      };
      row.current_deal_id = deal;
      row.note = args.note ?? null;
      receipts.set(args.idempotency_key, receipt);
      return structuredClone(receipt);
    },
    confirmEmailNextStep: (args: ConfirmArgs) => confirm(args, "next_step"),
    confirmEmailDealProgress: (args: ConfirmArgs) => confirm(args, "phase_move"),
    async editEmailDraft(args: {
      idempotency_key: string;
      proposal_id: string;
      base_version: number;
      subject: string;
      body: string;
    }) {
      const existing = receipts.get(args.idempotency_key);
      if (existing) return structuredClone(existing);
      const row = rows.find((item) => item.id === args.proposal_id && item.kind === "reply_draft");
      if (!row?.reply_draft) fail("email_draft_not_found");
      if (row.reply_draft.owner !== actor) fail("email_draft_not_owner");
      if (row.status !== "pending") fail("email_draft_not_pending");
      if (row.version !== args.base_version) fail("version_conflict");
      if ([...args.subject].length > 998 || [...args.body].length > 20000) fail("invalid_field_value");
      if (!args.body.trim()) fail("email_draft_empty_body");
      if (!args.subject.trim() || /[\r\n]/.test(args.subject)) fail("email_draft_subject_invalid");
      row.reply_draft.subject = args.subject;
      row.reply_draft.body = args.body;
      row.version += 1;
      const receipt = { ok: true, proposal_id: row.id, version: row.version, subject: args.subject, body: args.body };
      receipts.set(args.idempotency_key, receipt);
      return structuredClone(receipt);
    },
    async submitEmailDraft(args: {
      idempotency_key: string;
      proposal_id: string;
      base_version: number;
      subject: string;
      body: string;
      to: readonly string[];
      cc: readonly string[];
    }) {
      const existing = receipts.get(args.idempotency_key);
      if (existing) return structuredClone(existing);
      const row = rows.find((item) => item.id === args.proposal_id && item.kind === "reply_draft");
      if (!row?.reply_draft) fail("email_draft_not_found");
      if (row.reply_draft.owner !== actor) fail("email_draft_not_owner");
      if (row.status !== "pending") fail("email_draft_already_submitted");
      if (row.version !== args.base_version) fail("version_conflict");
      if (
        JSON.stringify(args.to) !== JSON.stringify(row.reply_draft.to) ||
        JSON.stringify(args.cc) !== JSON.stringify(row.reply_draft.cc)
      ) {
        fail("email_draft_recipients_mismatch");
      }
      if (!args.body?.trim() || args.body.length > 20000) fail("email_draft_empty_body");
      if (!args.subject?.trim() || /[\r\n]/.test(args.subject) || args.subject.length > 998) {
        fail("email_draft_subject_invalid");
      }
      row.status = "approved_to_send";
      row.version += 1;
      const receipt = {
        ok: true,
        proposal_id: row.id,
        status: row.status,
        version: row.version,
        subject: args.subject,
        body: args.body,
        sha256: (await digest({ subject: args.subject, body: args.body })).slice(7),
        to: [...row.reply_draft.to],
        cc: [...row.reply_draft.cc],
      };
      row.submitted_email = structuredClone({ subject: args.subject, body: args.body });
      row.send_result = null;
      row.result_recorded_at = null;
      receipts.set(args.idempotency_key, receipt);
      return structuredClone(receipt);
    },
    async dismissEmailProposal(args: {
      idempotency_key: string;
      proposal_id: string;
      base_version: number;
      reason?: string | undefined;
    }) {
      if (actor !== "joe" && actor !== "dell") fail("partner_dismissal_required");
      const existing = receipts.get(args.idempotency_key);
      if (existing) return structuredClone(existing);
      const row = rows.find((item) => item.id === args.proposal_id);
      if (row?.status !== "pending") fail("email_proposal_not_pending");
      if (row.version !== args.base_version) fail("version_conflict");
      if (!args.reason?.trim()) fail("email_proposal_reason_required");
      row.status = "dismissed";
      row.version += 1;
      row.resolution_reason = args.reason.trim();
      row.resolved_at = new Date().toISOString();
      const receipt = { ok: true, proposal_id: row.id, status: "dismissed", version: row.version };
      receipts.set(args.idempotency_key, receipt);
      return structuredClone(receipt);
    },
  };
}
