import { useState } from "react";
import { words } from "./knowledge-values.tsx";
import type { Api, MarketingPartner, Read, SocialAccount, Sync } from "./marketing.tsx";
import { centralDate, connectionBadge, publisherLine } from "./marketing-accounts-model.ts";
import { platformLabels } from "./marketing-ads-model.ts";
import { dateLabel } from "./marketing-display.tsx";
import { partnerLabel, syncBadge } from "./marketing-header.tsx";
import { BadgeView } from "./marketing-review.tsx";
import { type PartnerView, syncFor } from "./marketing-view.ts";

const accountPath = (account: SocialAccount, action: "connect" | "disconnect") =>
  `/api/engine/marketing/accounts/${encodeURIComponent(account.id)}/${action}`;

/** Only a sign-in that needs attention says who made it; "Connected" already covers the rest. */
function signedIn({ state, signed_in_at, signed_in_by }: SocialAccount["connection"]) {
  if (!signed_in_at || state === "connected") return null;
  return signed_in_by
    ? `Signed in by ${partnerLabel(signed_in_by)} on ${centralDate(signed_in_at)}`
    : `Signed in on ${centralDate(signed_in_at)}`;
}

function Actions({
  account,
  disconnect,
}: {
  account: SocialAccount;
  disconnect: (account: SocialAccount) => Promise<boolean>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { state } = account.connection;
  const hasConnection = state !== "not_connected";
  if (confirming)
    return (
      <div className="marketing-confirm">
        <p>Direct posts from this account stop until it is connected again.</p>
        <div className="marketing-actions">
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              if (await disconnect(account)) setConfirming(false);
              setBusy(false);
            }}
          >
            Yes, disconnect
          </button>
          <button className="v2-btn v2-btn--quiet" type="button" disabled={busy} onClick={() => setConfirming(false)}>
            Keep connected
          </button>
        </div>
      </div>
    );
  return (
    <div className="marketing-actions">
      {state !== "connected" && (
        <a className="v2-btn v2-btn--secondary" href={accountPath(account, "connect")}>
          {hasConnection ? "Sign in again" : "Connect"}
        </a>
      )}
      {hasConnection && (
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setConfirming(true)}>
          Disconnect
        </button>
      )}
    </div>
  );
}

type SyncRow = { label: string; source: Sync["source"]; sync: Sync | null };

const lastPulled = (day: string, outcome: Sync["outcome"]) =>
  `Last ${outcome === "ok" ? "pulled" : "attempted"} ${day === "Today" ? "today" : day}`;

/** The office's Meta and LinkedIn syncs, then the LinkedIn sync of each partner in view. */
function syncRows(syncs: Sync[], partners: MarketingPartner[], view: PartnerView): SyncRow[] {
  const people = partners.filter(
    (partner) =>
      partner.slug !== null &&
      (view.kind === "all" || (view.kind === "owner" ? partner.id === view.id : partner.is_self)),
  );
  return [
    { label: "Meta stats", source: "meta_insights", sync: syncFor({ syncs, source: "meta_insights", ownerId: null }) },
    {
      label: "Office LinkedIn stats",
      source: "linkedin_chrome",
      sync: syncFor({ syncs, source: "linkedin_chrome", ownerId: null }),
    },
    ...people.map((partner) => ({
      label: partner.is_self ? "Your LinkedIn stats" : `${partnerLabel(partner)}'s LinkedIn stats`,
      source: "linkedin_chrome" as const,
      sync: syncFor({ syncs, source: "linkedin_chrome", ownerId: partner.id }),
    })),
  ];
}

function Syncs({
  read,
  stale,
  partners,
  view,
  today,
}: {
  read: Read<Sync[]>;
  stale: readonly string[];
  partners: MarketingPartner[];
  view: PartnerView;
  today: string;
}) {
  if (read.state !== "ready") return null;
  return (
    <section aria-label="Syncs">
      <h2>Syncs</h2>
      <ul className="marketing-rows">
        {syncRows(read.data, partners, view).map(({ label, source, sync }) => (
          <li key={label}>
            <span className="marketing-row-title">{label}</span>
            {source === "meta_insights" && (
              <span className="marketing-muted">Pulls Instagram and Facebook reach, clicks and saves</span>
            )}
            <span className="marketing-badges">
              <BadgeView badge={syncBadge(source, sync?.outcome, sync?.error)} />
              {stale.includes(source) && <BadgeView badge={{ tone: "warn", label: "No stats pulled in 48 hours" }} />}
              {sync && (
                <span className="marketing-muted">{lastPulled(dateLabel(sync.run_on, today), sync.outcome)}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The two rarely needed views that left the tab bar: the voice guide and the hand entry for LinkedIn numbers. */
function Tools({ open }: { open: (tool: "brain" | "linkedin") => void }) {
  return (
    <section className="marketing-section" aria-label="Tools and voice">
      <h2>Tools &amp; voice</h2>
      <div className="marketing-actions">
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => open("brain")}>
          Brain &amp; voice
        </button>
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => open("linkedin")}>
          LinkedIn day-7 entries
        </button>
      </div>
    </section>
  );
}

export function Accounts({
  read,
  syncs,
  stale,
  partners,
  view,
  mine,
  now,
  notice,
  setNotice,
  api,
  reload,
  openTool,
}: {
  read: Read<SocialAccount[]>;
  syncs: Read<Sync[]>;
  stale: readonly string[];
  partners: MarketingPartner[];
  view: PartnerView;
  mine: boolean;
  now: string;
  notice: string | null;
  setNotice: (notice: string | null) => void;
  api: Api;
  reload: () => Promise<unknown>;
  openTool: (tool: "brain" | "linkedin") => void;
}) {
  const disconnect = async (account: SocialAccount) => {
    const saved = await api.save(accountPath(account, "disconnect"), {});
    setNotice(saved.ok ? "Account disconnected." : "The account is still connected. Try again.");
    if (saved.ok) await reload();
    return saved.ok;
  };
  return (
    <>
      {notice && (
        <p className="marketing-notice" role="status">
          {notice}
        </p>
      )}
      <div className="marketing-scroll">
        <Syncs read={syncs} stale={stale} partners={partners} view={view} today={api.today} />
        <AccountList read={read} mine={mine} now={now} disconnect={disconnect} reload={reload} />
        <Tools open={openTool} />
      </div>
    </>
  );
}

function AccountList({
  read,
  mine,
  now,
  disconnect,
  reload,
}: {
  read: Read<SocialAccount[]>;
  mine: boolean;
  now: string;
  disconnect: (account: SocialAccount) => Promise<boolean>;
  reload: () => Promise<unknown>;
}) {
  if (read.state === "loading")
    return (
      <p className="marketing-section" role="status">
        Reading the social accounts…
      </p>
    );
  if (read.state === "failed")
    return (
      <p className="marketing-section" role="status">
        The social accounts are unavailable.{" "}
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void reload()}>
          Try again
        </button>
      </p>
    );
  if (read.data.length === 0) return <p className="marketing-section">No social accounts.</p>;
  return (
    <ul className="marketing-accounts marketing-section" aria-label="Social accounts">
      {read.data.map((account) => {
        const platform = platformLabels[account.platform] ?? words(account.platform);
        const name = `${platform} · ${partnerLabel(account.owner, account.handle)}`;
        const signIn = signedIn(account.connection);
        return (
          <li key={account.id} className="marketing-account" aria-label={name}>
            <div className="marketing-account-head">
              <h3 className="marketing-row-title">
                {name}
                {!mine && account.owner.slug === null && <span className="marketing-owner">{account.owner.name}</span>}
              </h3>
              <BadgeView badge={connectionBadge({ connection: account.connection })} />
            </div>
            <p>{publisherLine({ direct_from: account.publisher.direct_from, now })}</p>
            {signIn && <p className="marketing-muted">{signIn}</p>}
            {mine && account.can_connect && <Actions account={account} disconnect={disconnect} />}
          </li>
        );
      })}
    </ul>
  );
}
