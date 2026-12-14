import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import type { Competition } from "../src/ui/portal/microzones-competition-data.ts";
import fixture from "./fixtures/portal-microzones-competition.market-study.json" with { type: "json" };

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const built = await build({
  entryPoints: ["src/ui/portal/microzones-competition.tsx"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
type CompetitionModule = {
  officeIdentity(office: Competition["offices"][number]): string;
};
function isCompetitionModule(value: unknown): value is CompetitionModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "officeIdentity" in value &&
    typeof value.officeIdentity === "function"
  );
}
const competition: unknown = await import(
  `data:text/javascript;base64,${Buffer.from(required(built.outputFiles[0]).text).toString("base64")}`
);
if (!isCompetitionModule(competition))
  throw new Error("Missing expected exports from src/ui/portal/microzones-competition.tsx");
const { officeIdentity } = competition;

test("office identity survives filtering and distinguishes offices sharing a name", () => {
  const office = required(fixture.demographics.competition.offices[0]);
  assert.equal(officeIdentity(office), officeIdentity({ ...office, market: "Changed market" }));
  assert.notEqual(officeIdentity(office), officeIdentity({ ...office, address: "Other office" }));
});
