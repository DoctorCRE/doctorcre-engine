// Portfolio cards render only the account rows supplied by deal-room-board.
export type AccountNextAction = {
  next_step?: string | null | undefined;
  name?: string | null | undefined;
  next_date?: string | null | undefined;
};

export type AccountCardRow = {
  account_client_id?: string | null | undefined;
  account_client_ref?: string | null | undefined;
  account_name?: string | null | undefined;
  account_owner?: string | null | undefined;
  open_deals?: number | string | null | undefined;
  overdue_deals?: number | string | null | undefined;
  attention_deals?: number | string | null | undefined;
  stale_deals?: number | string | null | undefined;
  parked_deals?: number | string | null | undefined;
  last_review_at?: string | null | undefined;
  next_action?: AccountNextAction | null | undefined;
};

export type RenderAccountCardsOptions = {
  esc: (value: unknown) => string;
  relative: (value: string | null | undefined) => string;
  actorName: (value: string | null | undefined) => string;
  dateLabel: (value: string | null | undefined) => string;
  engine?: boolean | undefined;
};

type AccountPulse = "overdue" | "attention" | "healthy" | "dormant";

function accountPulse(item: AccountCardRow, count: number, overdue: number): AccountPulse {
  if (overdue > 0) return "overdue";
  if (Number(item.attention_deals || 0) > 0 || Number(item.stale_deals || 0) > 0) return "attention";
  return count > 0 ? "healthy" : "dormant";
}

function renderEngineAccountCard(
  item: AccountCardRow,
  name: string,
  owner: string,
  count: number,
  overdue: number,
  pulse: AccountPulse,
  esc: (value: unknown) => string,
): string {
  return `
      <button type="button" class="account-card" data-account="${esc(item.account_client_id)}" data-pulse="${pulse}">
        <header><h2>${name}</h2><span class="account-owner" title="Account owner">${owner}</span></header>
        <div class="account-metrics">
          <div><b>${count}</b><span>Open deals</span></div>
          <div${overdue > 0 ? ' class="is-alert"' : ""}><b>${overdue}</b><span>Deals late</span></div>
          <div><b>${Number(item.parked_deals || 0)}</b><span>Parked deals</span></div>
        </div>
        <p class="account-summary"><span class="account-open">Open account</span></p>
      </button>`;
}

function renderNextActionBlock(
  next: AccountNextAction | null | undefined,
  count: number,
  overdue: number,
  esc: (value: unknown) => string,
  dateLabel: (value: string | null | undefined) => string,
): string {
  if (next?.next_step) {
    const label = overdue ? "Oldest overdue action" : "Next step";
    const datePart = next.next_date ? ` · ${esc(dateLabel(next.next_date))}` : "";
    return `<div class="account-next-action"><span${overdue ? ' class="is-alert"' : ""}>${label}</span><strong>${esc(next.next_step)}</strong><span>${esc(next.name)}${datePart}</span></div>`;
  }
  const summary = overdue ? `${overdue} overdue dates` : count ? `${count} active deals` : "No active deals";
  return `<p class="account-next-action"><strong>${summary}</strong></p>`;
}

export function renderAccountCards(
  accounts: readonly AccountCardRow[],
  { esc, relative, actorName, dateLabel, engine }: RenderAccountCardsOptions,
): string {
  if (!accounts.length) {
    return '<div class="empty">No national accounts yet. Add the first portfolio when it is won.</div>';
  }
  return accounts
    .map((item) => {
      const name = esc(item.account_name || "National account");
      const count = Number(item.open_deals || 0);
      const overdue = Number(item.overdue_deals || 0);
      const pulse = accountPulse(item, count, overdue);
      const owner = esc(actorName(item.account_owner));
      if (engine) return renderEngineAccountCard(item, name, owner, count, overdue, pulse, esc);
      const initial = item.account_owner === "dell" ? "D" : item.account_owner === "joe" ? "J" : "?";
      const nextBlock = renderNextActionBlock(item.next_action, count, overdue, esc, dateLabel);
      return `
    <button type="button" class="account-card" data-account="${esc(item.account_client_id)}" data-pulse="${pulse}">
      <header><div><h2>${name}</h2><p class="account-ref">${esc(item.account_client_ref || "National account")}</p></div>
        <span class="account-owner" title="Owned by ${owner}">${initial}</span></header>
      ${nextBlock}
      <div class="account-metrics"><div><b>${count}</b><span>Active work</span></div>
        <div><b>${Number(item.attention_deals || 0)}</b><span>Attention</span></div>
        <div${overdue > 0 ? ' class="is-alert"' : ""}><b>${overdue}</b><span>Overdue</span></div>
        <div><b>${Number(item.stale_deals || 0)}</b><span>Gone quiet</span></div></div>
      <div class="account-flow-labels" aria-label="Account structure"><span>Account</span><span>Sub-clients</span><span>Market deals</span></div>
      <p class="account-summary">${Number(item.parked_deals || 0)} parked · Last account review: ${esc(relative(item.last_review_at))} · <span class="account-open">Open account</span></p>
    </button>`;
    })
    .join("");
}
