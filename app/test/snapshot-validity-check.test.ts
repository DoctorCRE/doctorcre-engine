import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { loadFixtureClient, loadIntroductionSuggestions } from "./home-check-support.ts";

const { introductionSuggestions } = await loadIntroductionSuggestions();
const { createFixtureClient } = await loadFixtureClient();

// The server keeps display snapshots valid for 120 s so the 60 s refresh floor never reads an expired one.
const MINUTE = 60_000;
const windowOf = (s: { valid_until: string; observed_at: string }) =>
  Date.parse(s.valid_until) - Date.parse(s.observed_at);

test("demo relationship map still renders one refresh period after it was read", () => {
  const now = Date.UTC(2026, 9, 22, 12);
  const snapshot = relationshipNetworkFixture(new Date(now).toISOString());
  assert.ok(introductionSuggestions(snapshot, { now: now + MINUTE + 1 }).length > 0);
});

test("demo relationship snapshots are valid for 120 s", async () => {
  const seed = await readFile(new URL("../data/board-seed.json", import.meta.url), "utf8");
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(seed).toString("base64")}`,
  });
  assert.equal(windowOf(await client.getRelationshipNetwork()), 2 * MINUTE);
});
