import assert from "node:assert/strict";
import test from "node:test";
import { docScoreboardRows, systemJobRows } from "../src/ui/js/status-model.ts";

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

test("failing jobs map raw error codes to plain English and omit commit hashes", () => {
  const base = {
    job_name: "lead_radar_sunbiz",
    label: "Sunbiz",
    source: "mac_job",
    status: "failing",
    owner_slug: null,
    last_run_at: "2026-12-23T15:00:00Z",
    last_ok_at: "2026-12-22T15:00:00Z",
    commit_sha: "2290d95abcdef1234",
    consecutive_failures: 4,
  };
  const rows = systemJobRows({
    jobs: [
      { ...base, last_failure_kind: "sunbiz_sftp_refused" },
      { ...base, job_name: "linkedin_sync", label: "LinkedIn", last_failure_kind: "chrome_timeout" },
      {
        ...base,
        job_name: "other_job",
        label: "Other",
        consecutive_failures: 1,
        last_failure_kind: "unknown_snake_code",
      },
    ],
  });
  assert.ok(rows);
  const byJob = new Map(rows.map((row) => [row.title, row]));
  assert.equal(byJob.get("Sunbiz")?.detail, "Failing · 4 runs in a row · Florida Sunbiz refused the connection");
  assert.equal(byJob.get("LinkedIn")?.detail, "Failing · 4 runs in a row · LinkedIn timed out");
  assert.equal(byJob.get("Other")?.detail, "Failing · last run failed · Unexpected error");
  for (const row of rows) {
    assert.equal("commit" in row, false, "job rows must omit commit hashes");
  }
});

for (const [kind, reason] of Object.entries({
  waiting_over_2_hours: "Waiting more than 2 hours",
  waiting_over_24_hours: "Waiting more than 24 hours",
  intake_failed: "Mail intake did not finish",
  routing_failed: "Mail routing did not finish",
  intake_and_routing_failed: "Mail intake and routing did not finish",
  judgment_failed: "Mail judgment failed",
  job_list_unavailable: "Couldn't load waiting mail work",
  linkedin_failed: "LinkedIn check failed",
  unknown_snake_code: "Unexpected error",
})) {
  test(`failing job shows the reason for ${kind}`, () => {
    const rows = systemJobRows({
      jobs: [
        {
          job_name: "example",
          label: "Example",
          source: "engine_cron",
          status: "failing",
          owner_slug: null,
          last_run_at: "2026-12-23T15:00:00Z",
          last_ok_at: null,
          last_failure_kind: kind,
          commit_sha: null,
          consecutive_failures: 1,
        },
      ],
    });
    assert.equal(rows?.[0]?.detail, `Failing · last run failed · ${reason}`);
  });
}

test("Doc weekly scoreboard keeps Drafts and Suggestions and omits builder tuning rows", () => {
  const partner = {
    partner: "joe",
    drafts: { sent_unchanged: 2, sent_edited: 1, dropped: 0, waiting: 1 },
    suggestions: { accepted: 3, decided: 4, by_kind: [] },
    timeliness: { decided_within_two_workdays: 0, total_shown: 19 },
    background_runs: { approved: 0, total: 20, produced_item: 10, failed: 1 },
    handled_automatically: { total: 5, undone: 0 },
    rejection_reasons: [],
  };
  const rows = docScoreboardRows({
    schema: "doc-scoreboard.v1",
    window_days: 7,
    generated_at: "2026-12-27T12:00:00.000Z",
    partners: [partner, { ...partner, partner: "dell" }],
  });
  assert.ok(rows);
  const partnerLabels = rows.partners[0]?.entries.map((entry) => entry.label) ?? [];
  assert.deepEqual(partnerLabels, ["Drafts", "Suggestions", "Handled automatically", "Top rejection reasons"]);
  const combinedLabels = rows.combined.map((entry) => entry.label);
  assert.deepEqual(combinedLabels, ["Drafts", "Suggestions", "Handled automatically"]);
});
