import assert from "node:assert/strict";
import test from "node:test";
import { systemJobRows } from "../src/ui/js/status-model.ts";

test("overdue jobs omit a repeated formatted last run", () => {
  const job = {
    job_name: "example",
    label: "Example",
    source: "engine_cron",
    status: "overdue",
    owner_slug: null,
    last_run_at: "2026-12-23T15:00:30Z",
    last_ok_at: "2026-12-23T15:00:00Z",
    last_failure_kind: null,
    commit_sha: null,
    consecutive_failures: 0,
  };
  const [same] = systemJobRows({ jobs: [job] }) ?? [];
  assert.match(same?.detail ?? "", /last good run/);
  assert.equal(same?.lastRun, null);
  const [different] = systemJobRows({ jobs: [{ ...job, last_run_at: "2026-12-23T16:00:00Z" }] }) ?? [];
  assert.match(different?.lastRun ?? "", /^Last run /);
});
