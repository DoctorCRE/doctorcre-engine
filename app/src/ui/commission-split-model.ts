type Brokerage = { party_id: string; name: string };
type Tier = { from_volume: string | null; agent_share: string };

export type PartnerSplit = {
  user: string;
  partner_user: string | null;
  partner_share: string | null;
  brokerage: Brokerage | null;
  tiers: Tier[];
  closed_volume: string;
  next_agent_share: string | null;
  base_version: number | null;
};

export type SplitSaveBody = {
  idempotency_key: string;
  base_version: number | null;
  partner_user: string;
  partner_share: string;
  brokerage: { party_id: string } | { name: string };
  tiers: Tier[];
};

export type SplitClient = {
  commissionSplits(): Promise<{ partners: PartnerSplit[] }>;
  saveCommissionSplits(user: string, body: SplitSaveBody): Promise<{ ok: true; base_version: number }>;
};

export type SplitDraft = {
  brokerage: Brokerage | "new" | null;
  brokerageName: string;
  partner: string;
  agent: string;
  graduate: string;
  threshold: string;
};

export function brokerageChoices(partners: PartnerSplit[], selected: Brokerage | null = null) {
  const choices = new Map<string, Brokerage>();
  for (const { brokerage } of partners) {
    if (brokerage) choices.set(brokerage.party_id, brokerage);
  }
  if (selected && !choices.has(selected.party_id)) choices.set(selected.party_id, selected);
  return [...choices.values()];
}

const percent = (share: string | null) => (share === null ? "" : String(Number((Number(share) * 100).toFixed(3))));
const percentValue = (text: string) => (/^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/.test(text) ? Number(text) : NaN);

export function complement(text: string) {
  const value = percentValue(text);
  return value >= 0 && value <= 100 ? `${Number((100 - value).toFixed(3))}%` : "—";
}

export function nextSplit(share: string | null) {
  return share === null ? "—" : `${percent(share)}% / ${complement(percent(share))}`;
}

export function commissionSplitDraft(plan: PartnerSplit): SplitDraft {
  const [start, ...steps] = plan.tiers;
  const graduation = steps.at(-1);
  return {
    brokerage: plan.brokerage,
    brokerageName: "",
    partner: percent(plan.partner_share),
    agent: percent(start?.agent_share ?? null),
    graduate: percent(graduation?.agent_share ?? null),
    threshold: graduation?.from_volume ?? "",
  };
}

const share = (value: number) => String(Number((value / 100).toFixed(5)));

function brokerageTiers(plan: PartnerSplit, draft: SplitDraft): Tier[] | string {
  const agent = percentValue(draft.agent);
  if (!(agent > 0 && agent <= 100)) return "Enter your share above 0% and up to 100% with up to three decimal places.";

  const intermediate = plan.tiers.slice(1, -1);
  const [firstStep] = intermediate;
  if (firstStep && agent > Number(percent(firstStep.agent_share)))
    return "Your starting share exceeds an existing tier.";
  const start = { from_volume: "0", agent_share: share(agent) };
  const tiers: Tier[] = [start, ...intermediate];
  const threshold = draft.threshold.trim();
  if (draft.graduate || threshold) {
    const graduate = percentValue(draft.graduate);
    const prior = intermediate.at(-1) ?? start;
    if (!(graduate <= 100 && graduate >= Number(percent(prior.agent_share)))) {
      return "Enter a graduation share at least as high as the preceding share and up to 100%.";
    }
    if (threshold && (!/^\d{1,12}(?:\.\d{1,2})?$/.test(threshold) || Number(threshold) <= Number(prior.from_volume))) {
      return "Enter closed volume above the preceding tier with up to two decimal places.";
    }
    tiers.push({ from_volume: threshold || null, agent_share: share(graduate) });
  }
  return tiers;
}

export function splitSaveBody(
  plan: PartnerSplit,
  otherPartner: string | undefined,
  draft: SplitDraft,
): Omit<SplitSaveBody, "idempotency_key"> | string {
  const partner_user = plan.partner_user ?? otherPartner;
  if (!partner_user) return "The other partner is unavailable.";
  const { brokerage } = draft;
  if (!brokerage || (brokerage === "new" && !draft.brokerageName.trim())) {
    return "Choose a brokerage or enter its name.";
  }

  const partner = percentValue(draft.partner);
  if (!(partner >= 0 && partner <= 50)) return "Enter a partner share from 0% to 50% with up to three decimal places.";
  const tiers = brokerageTiers(plan, draft);
  if (typeof tiers === "string") return tiers;

  return {
    base_version: plan.base_version,
    partner_user,
    partner_share: share(partner),
    brokerage: brokerage === "new" ? { name: draft.brokerageName.trim() } : { party_id: brokerage.party_id },
    tiers,
  };
}
