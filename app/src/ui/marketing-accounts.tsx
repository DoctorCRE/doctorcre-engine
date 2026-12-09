import { useState } from "react";
import { words } from "./knowledge-values.tsx";
import { type Api, platformLabels, type Read, type SocialAccount } from "./marketing.tsx";
import { centralDate, connectionBadge, publisherLine } from "./marketing-accounts-model.ts";
import { BadgeView } from "./marketing-review.tsx";

const accountPath = (account: SocialAccount, action: "connect" | "disconnect") =>
  `/api/engine/marketing/accounts/${encodeURIComponent(account.id)}/${action}`;

function signedIn({ signed_in_at, signed_in_by }: SocialAccount["connection"]) {
  if (!signed_in_at) return null;
  return signed_in_by
    ? `Signed in by ${signed_in_by.name} on ${centralDate(signed_in_at)}`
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

export function Accounts({
  read,
  mine,
  now,
  notice,
  setNotice,
  api,
  reload,
}: {
  read: Read<SocialAccount[]>;
  mine: boolean;
  now: string;
  notice: string | null;
  setNotice: (notice: string | null) => void;
  api: Api;
  reload: () => Promise<unknown>;
}) {
  const status = notice && (
    <p className="marketing-notice" role="status">
      {notice}
    </p>
  );
  if (read.state === "loading")
    return (
      <>
        {status}
        <p className="marketing-state" role="status">
          Reading the social accounts…
        </p>
      </>
    );
  if (read.state === "failed")
    return (
      <>
        {status}
        <p className="marketing-state" role="status">
          The social accounts are unavailable.{" "}
          <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      </>
    );

  const disconnect = async (account: SocialAccount) => {
    const saved = await api.save(accountPath(account, "disconnect"), {});
    setNotice(saved.ok ? "Account disconnected." : "The account is still connected. Try again.");
    if (saved.ok) await reload();
    return saved.ok;
  };
  return (
    <>
      {status}
      {read.data.length === 0 ? (
        <p className="marketing-state">No social accounts.</p>
      ) : (
        <ul className="marketing-accounts marketing-scroll" aria-label="Social accounts">
          {read.data.map((account) => {
            const name = `${platformLabels[account.platform] ?? words(account.platform)} · ${account.handle}`;
            const signIn = signedIn(account.connection);
            return (
              <li key={account.id} className="marketing-account" aria-label={name}>
                <div className="marketing-account-head">
                  <h3 className="marketing-row-title">
                    {name}
                    {!mine && <span className="marketing-owner">{account.owner.name}</span>}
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
      )}
    </>
  );
}
