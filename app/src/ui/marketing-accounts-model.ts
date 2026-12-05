import { z } from "zod";
import type { PartnerView } from "./marketing-view.ts";

const instant = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const identity = z.object({ slug: z.string(), name: z.string() });
const connection = z
  .object({
    signed_in_at: instant.nullable(),
    signed_in_by: identity.nullable(),
    scopes: z.array(z.string()),
  })
  .and(
    z.discriminatedUnion("state", [
      z.object({ state: z.enum(["connected", "expired", "not_connected"]), expires_at: instant.nullable() }),
      z.object({ state: z.literal("expiring"), expires_at: instant }),
    ]),
  );

export const socialAccountsSchema = z.object({
  accounts: z.array(
    z.object({
      id: z.string(),
      platform: z.enum(["linkedin", "facebook", "instagram", "x"]),
      handle: z.string(),
      owner: z.object({
        id: z.string(),
        slug: z.string().nullable(),
        name: z.string(),
        kind: z.enum(["person", "company"]),
      }),
      publisher: z.object({ direct_from: instant.nullable() }),
      connection,
      can_connect: z.boolean(),
    }),
  ),
});
export type SocialAccounts = z.infer<typeof socialAccountsSchema>;
export type SocialAccount = SocialAccounts["accounts"][number];

const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});
const centralDate = (instant: string) => date.format(new Date(instant)).replace(",", "");

export function accountsFor<T extends Pick<SocialAccount, "owner" | "can_connect">>({
  accounts,
  view,
}: {
  accounts: readonly T[];
  view: PartnerView;
}): readonly T[] {
  switch (view.kind) {
    case "all":
      return accounts;
    case "owner":
      return accounts.filter(({ owner }) => owner.id === view.id);
    case "mine":
      return accounts.filter(({ owner, can_connect }) => owner.kind === "company" || can_connect);
  }
}

export function connectionBadge({ connection }: { connection: SocialAccount["connection"]; now: Date }) {
  switch (connection.state) {
    case "connected":
      return { tone: "ok", label: "Connected" } as const;
    case "expiring":
      return { tone: "warn", label: `Sign in again by ${centralDate(connection.expires_at)}` } as const;
    case "expired":
      return { tone: "danger", label: "Sign-in expired" } as const;
    case "not_connected":
      return { tone: "quiet", label: "Not connected" } as const;
  }
}

export function publisherLine({ direct_from, now }: { direct_from: string | null; now: Date }): string {
  if (direct_from === null) return "Posts through Blotato";
  const day = centralDate(direct_from);
  return Date.parse(direct_from) > now.getTime()
    ? `Blotato until ${day}, then posts directly`
    : `Posts directly since ${day}`;
}

export function signInNotice(value: string | null): string | null {
  switch (value) {
    case "connected":
      return "Account connected.";
    case "cancelled":
      return "Sign-in cancelled. Nothing changed.";
    case "failed":
      return "The sign-in did not finish. Try again.";
    case "missing_permission":
      return "Posting permission was not granted. Connect again and allow posting.";
    case "wrong_account":
      return "That sign-in belongs to a different profile or Page. Sign in as the account shown here.";
    default:
      return null;
  }
}
