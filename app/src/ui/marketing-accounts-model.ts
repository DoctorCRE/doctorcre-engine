type Account = { owner: { id: string; kind: "person" | "company" }; can_connect: boolean };
type AccountView = { kind: "mine" } | { kind: "all" } | { kind: "owner"; id: string };
export type ConnectionState = "connected" | "expiring" | "expired" | "not_connected";

const dateParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});

/** "Mon Jan 4": the Central calendar day of an instant. */
export function centralDate(instant: string) {
  const part = Object.fromEntries(dateParts.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return `${part.weekday} ${part.month} ${part.day}`;
}

/** A person-owned account the partner can connect is their own, since only its owner may connect it. */
export function accountsFor<T extends Account>({ accounts, view }: { accounts: T[]; view: AccountView }): T[] {
  if (view.kind === "all") return accounts;
  if (view.kind === "owner") return accounts.filter(({ owner }) => owner.id === view.id);
  return accounts.filter(({ owner, can_connect }) => owner.kind === "company" || can_connect);
}

export function connectionBadge({
  connection,
}: {
  connection: { state: ConnectionState; expires_at: string | null };
}): { tone: "ok" | "warn" | "danger" | "quiet"; label: string } {
  switch (connection.state) {
    case "connected":
      return { tone: "ok", label: "Connected" };
    case "expiring":
      return {
        tone: "warn",
        label: connection.expires_at ? `Sign in again by ${centralDate(connection.expires_at)}` : "Sign in again",
      };
    case "expired":
      return { tone: "danger", label: "Sign-in expired" };
    case "not_connected":
      return { tone: "quiet", label: "Not connected" };
  }
}

/** Accounts that cannot post until someone signs in: an expired sign-in, or no connection once direct posting began. */
export function brokenConnections<
  T extends { connection: { state: ConnectionState }; publisher: { direct_from: string | null } },
>({ accounts, now }: { accounts: T[]; now: string }): T[] {
  return accounts.filter(
    ({ connection, publisher }) =>
      connection.state === "expired" ||
      (connection.state === "not_connected" &&
        publisher.direct_from !== null &&
        Date.parse(publisher.direct_from) <= Date.parse(now)),
  );
}

export function publisherLine({ direct_from, now }: { direct_from: string | null; now: string }) {
  if (direct_from === null) return "Posts through Blotato";
  return Date.parse(direct_from) > Date.parse(now)
    ? `Blotato until ${centralDate(direct_from)}, then posts directly`
    : `Posts directly since ${centralDate(direct_from)}`;
}

const signInNotices = new Map([
  ["connected", "Account connected."],
  ["cancelled", "Sign-in cancelled. Nothing changed."],
  ["failed", "The sign-in did not finish. Try again."],
  ["missing_permission", "Posting permission was not granted. Connect again and allow posting."],
  ["wrong_account", "That sign-in belongs to a different profile or Page. Sign in as the account shown here."],
]);

export const signInNotice = (value: string | null) => (value === null ? null : (signInNotices.get(value) ?? null));

/**
 * The band's one warning, most urgent first: accounts that cannot post, a LinkedIn sync waiting on a
 * sign-in, a LinkedIn page that changed, then a source with no run in 48 hours. Nothing shows while
 * the accounts load or when every signal is healthy.
 */
export function connectionWarning<
  T extends { connection: { state: ConnectionState }; publisher: { direct_from: string | null } },
>({
  accounts,
  now,
  syncNotice,
  stale,
}: {
  accounts: T[] | null;
  now: string;
  syncNotice: "needs_sign_in" | "page_changed" | "none";
  stale: readonly string[];
}): { label: string; short: string } | null {
  if (accounts === null) return null;
  const broken = brokenConnections({ accounts, now }).length;
  if (broken)
    return { label: `${broken} ${broken === 1 ? "account needs" : "accounts need"} sign-in`, short: "Sign-in needed" };
  if (syncNotice === "needs_sign_in")
    return { label: "LinkedIn sync needs sign-in", short: "LinkedIn sync needs sign-in" };
  if (syncNotice === "page_changed") return { label: "LinkedIn sync stopped", short: "Sync stopped" };
  return stale.length ? { label: "Numbers stopped syncing", short: "Sync stopped" } : null;
}
