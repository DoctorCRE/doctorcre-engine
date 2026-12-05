import { useState } from "react";
import { z } from "zod";
import { centralDay, centralMonthDay, platformLabels, type Read } from "./marketing.tsx";
import {
  accountsFor,
  connectionBadge,
  publisherLine,
  type SocialAccount,
  type SocialAccounts,
} from "./marketing-accounts-model.ts";
import { BadgeView } from "./marketing-review.tsx";
import type { PartnerView } from "./marketing-view.ts";

const disconnected = z.object({ disconnected: z.literal(true) });

async function disconnect(path: string) {
  try {
    const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
    const response: Response = await sessionFetch(
      `${path}/disconnect`,
      { method: "POST", headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
      { recheckForbidden: true },
    );
    return response.ok && disconnected.safeParse(await response.json(), { jitless: true }).success;
  } catch {
    return false;
  }
}

function AccountCard({
  account,
  mine,
  now,
  onDisconnected,
}: {
  account: SocialAccount;
  mine: boolean;
  now: Date;
  onDisconnected: () => Promise<void>;
}) {
  const [action, setAction] = useState<"idle" | "confirm" | "sending" | "failed">("idle");
  const { connection } = account;
  const { signed_in_by, signed_in_at, expires_at } = connection;
  const connected = connection.state !== "not_connected";
  const path = `/api/engine/marketing/accounts/${encodeURIComponent(account.id)}`;
  const confirming = action !== "idle";
  const busy = action === "sending";

  async function confirmDisconnect() {
    setAction("sending");
    if (await disconnect(path)) {
      await onDisconnected();
      setAction("idle");
    } else {
      setAction("failed");
    }
  }

  return (
    <li className="marketing-account">
      <h2>
        {platformLabels[account.platform]} · {account.handle}
      </h2>
      {!mine && <p className="marketing-muted">{account.owner.name}</p>}
      <div className="marketing-badges">
        <BadgeView badge={connectionBadge({ connection, now })} />
      </div>
      <p>{publisherLine({ direct_from: account.publisher.direct_from, now })}</p>
      {signed_in_by && signed_in_at && (
        <p className="marketing-muted">
          Signed in by {signed_in_by.name} on {centralMonthDay(signed_in_at)}
        </p>
      )}
      {expires_at && connection.state === "connected" && (
        <p className="marketing-muted">Sign-in expires {centralDay(expires_at)}</p>
      )}
      {mine && account.can_connect && (
        <div className="marketing-actions">
          <a className="btn btn-primary" href={`${path}/connect`}>
            {connected ? "Sign in again" : "Connect"}
          </a>
          {connected && !confirming && (
            <button className="btn btn-danger" type="button" onClick={() => setAction("confirm")}>
              Disconnect
            </button>
          )}
        </div>
      )}
      {mine && account.can_connect && connected && confirming && (
        <div>
          <p>Direct posts stop until you connect this account again.</p>
          {action === "failed" && <p role="alert">Could not disconnect the account. Try again.</p>}
          <div className="marketing-actions">
            <button className="btn btn-danger" type="button" disabled={busy} onClick={() => void confirmDisconnect()}>
              {busy ? "Disconnecting…" : "Disconnect"}
            </button>
            <button className="btn" type="button" disabled={busy} onClick={() => setAction("idle")}>
              Keep connected
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function Accounts({
  read,
  view,
  onDisconnected,
}: {
  read: Read<SocialAccounts>;
  view: PartnerView;
  onDisconnected: () => Promise<void>;
}) {
  if (read.state === "loading") return <p role="status">Loading social accounts…</p>;
  if (read.state === "failed") return <p role="alert">Could not load social accounts.</p>;
  const accounts = accountsFor({ accounts: read.data.accounts, view });
  if (!accounts.length) return <p>No social accounts in this view.</p>;
  const now = new Date();
  return (
    <ul className="marketing-accounts">
      {accounts.map((account) => (
        <AccountCard
          key={account.id}
          account={account}
          mine={view.kind === "mine"}
          now={now}
          onDisconnected={onDisconnected}
        />
      ))}
    </ul>
  );
}
