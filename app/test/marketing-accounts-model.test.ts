import assert from "node:assert/strict";
import test from "node:test";
import {
  accountsFor,
  brokenConnections,
  centralDate,
  connectionBadge,
  connectionWarning,
  publisherLine,
  signInNotice,
} from "../src/ui/marketing-accounts-model.ts";

import { syncNoticeFor } from "../src/ui/marketing-view.ts";

const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const partnerA = { id: id(91), kind: "person" as const };
const partnerB = { id: id(92), kind: "person" as const };
const company = { id: id(94), kind: "company" as const };
const accounts = [
  { id: id(101), owner: partnerA, can_connect: true },
  { id: id(102), owner: partnerB, can_connect: false },
  { id: id(103), owner: company, can_connect: true },
  { id: id(104), owner: partnerA, can_connect: true },
  { id: id(105), owner: company, can_connect: false },
];
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
const now = "2027-01-07T14:00:00Z";

test("Mine keeps the partner's own and company accounts, an owner view that owner's, All partners every one, in served order", () => {
  assert.deepEqual(ids(accountsFor({ accounts, view: { kind: "mine" } })), [id(101), id(103), id(104), id(105)]);
  assert.deepEqual(ids(accountsFor({ accounts, view: { kind: "owner", id: partnerB.id } })), [id(102)]);
  assert.deepEqual(ids(accountsFor({ accounts, view: { kind: "owner", id: company.id } })), [id(103), id(105)]);
  assert.deepEqual(ids(accountsFor({ accounts, view: { kind: "all" } })), ids(accounts));
});

test("the connection badge names each state and the Central date a sign-in is due", () => {
  const connection = (state: "connected" | "expiring" | "expired" | "not_connected", expires_at: string | null) => ({
    state,
    expires_at,
  });
  assert.deepEqual(connectionBadge({ connection: connection("connected", "2027-02-26T16:00:00+00:00") }), {
    tone: "ok",
    label: "Connected",
  });
  assert.deepEqual(connectionBadge({ connection: connection("expiring", "2027-02-22T18:00:00+00:00") }), {
    tone: "warn",
    label: "Sign in again by Mon Feb 22",
  });
  assert.deepEqual(connectionBadge({ connection: connection("expiring", "2027-02-23T00:30:00+00:00") }), {
    tone: "warn",
    label: "Sign in again by Mon Feb 22",
  });
  assert.deepEqual(connectionBadge({ connection: connection("expired", "2027-01-01T16:00:00+00:00") }), {
    tone: "danger",
    label: "Sign-in expired",
  });
  assert.deepEqual(connectionBadge({ connection: connection("not_connected", null) }), {
    tone: "quiet",
    label: "Not connected",
  });
});

test("the publisher line says who posts now and from which Central date", () => {
  assert.equal(publisherLine({ direct_from: null, now }), "Posts through Blotato");
  assert.equal(
    publisherLine({ direct_from: "2027-01-11T06:00:00+00:00", now }),
    "Blotato until Mon Jan 11, then posts directly",
  );
  assert.equal(publisherLine({ direct_from: "2027-01-04T06:00:00+00:00", now }), "Posts directly since Mon Jan 4");
  assert.equal(publisherLine({ direct_from: now, now }), "Posts directly since Thu Jan 7");
  assert.equal(
    publisherLine({ direct_from: "2027-01-05T00:15:00+00:00", now: "2027-01-01T00:00:00Z" }),
    "Blotato until Mon Jan 4, then posts directly",
  );
});

test("Central dates just after midnight UTC fall on the previous Central day", () => {
  assert.equal(centralDate("2027-01-04T00:30:00Z"), "Sun Jan 3");
  assert.equal(centralDate("2027-07-05T04:59:00Z"), "Sun Jul 4");
  assert.equal(centralDate("2027-07-05T05:00:00Z"), "Mon Jul 5");
});

test("each sign_in value has its own words and anything else none", () => {
  assert.equal(signInNotice("connected"), "Account connected.");
  assert.equal(signInNotice("cancelled"), "Sign-in cancelled. Nothing changed.");
  assert.equal(signInNotice("failed"), "The sign-in did not finish. Try again.");
  assert.equal(
    signInNotice("missing_permission"),
    "Posting permission was not granted. Connect again and allow posting.",
  );
  assert.equal(
    signInNotice("wrong_account"),
    "That sign-in belongs to a different profile or Page. Sign in as the account shown here.",
  );
  for (const value of ["", "denied", "toString", "__proto__", "CONNECTED", null])
    assert.equal(signInNotice(value), null);
});

test("the band warns for an expired account and for a missing sign-in once direct posting has started", () => {
  const account = (sequence: number, state: "connected" | "expired" | "not_connected", direct_from: string | null) => ({
    id: id(sequence),
    connection: { state },
    publisher: { direct_from },
  });
  const rows = [
    account(1, "connected", "2027-01-01T06:00:00Z"),
    account(2, "expired", null),
    account(3, "not_connected", "2027-01-07T14:00:00Z"),
    account(4, "not_connected", "2027-01-08T06:00:00Z"),
    account(5, "not_connected", null),
  ];
  assert.deepEqual(ids(brokenConnections({ accounts: rows, now })), [id(2), id(3)]);
});

test("the band shows one warning: broken accounts, then LinkedIn sign-in, then a changed page, then a stale source", () => {
  const healthy = { connection: { state: "connected" as const }, publisher: { direct_from: null } };
  const expired = { connection: { state: "expired" as const }, publisher: { direct_from: null } };
  const warning = (
    accounts: (typeof healthy | typeof expired)[] | null,
    syncNotice: "needs_sign_in" | "page_changed" | "none",
    stale: string[],
  ) => connectionWarning({ accounts, now, syncNotice, stale });
  const warn = (...args: Parameters<typeof warning>) => warning(...args)?.label ?? null;
  const allStale = ["meta_insights", "linkedin_chrome"];
  assert.equal(warn([healthy], "none", []), null, "healthy shows nothing");
  assert.equal(warn(null, "needs_sign_in", allStale), null, "nothing shows while the accounts load");
  assert.equal(warn([expired, healthy], "needs_sign_in", allStale), "1 account needs sign-in");
  assert.equal(warn([expired, expired], "page_changed", allStale), "2 accounts need sign-in");
  assert.equal(warn([healthy], "needs_sign_in", allStale), "LinkedIn sync needs sign-in");
  assert.equal(warn([healthy], "page_changed", allStale), "LinkedIn sync stopped");
  assert.equal(warn([healthy], "none", ["linkedin_chrome"]), "Numbers stopped syncing");
  assert.equal(warn([], "none", ["meta_insights"]), "Numbers stopped syncing");
  // A tight band shows these short words instead of the full warning.
  assert.deepEqual(
    [
      warning([expired], "none", allStale),
      warning([healthy], "needs_sign_in", allStale),
      warning([healthy], "page_changed", allStale),
      warning([healthy], "none", allStale),
    ].map((shown) => shown?.short),
    ["Sign-in needed", "LinkedIn sync needs sign-in", "Sync stopped", "Sync stopped"],
  );
});

test("all LinkedIn failure reasons keep the sync stopped band warning", () => {
  const owner = { id: "partner", slug: "partner", name: "Example", is_self: true };
  for (const error of ["chrome_js_disabled", "chrome_unavailable", "chrome_timeout", "page_changed"]) {
    const syncNotice = syncNoticeFor({
      syncs: [
        {
          source: "linkedin_chrome",
          run_on: "2026-12-02",
          finished_at: "2026-12-02T12:00:00Z",
          outcome: "failed",
          owner,
          error,
        },
      ],
      partners: [owner],
      view: { kind: "mine" },
    });
    assert.deepEqual(connectionWarning({ accounts: [], now, syncNotice, stale: [] }), {
      label: "LinkedIn sync stopped",
      short: "Sync stopped",
    });
  }
});
