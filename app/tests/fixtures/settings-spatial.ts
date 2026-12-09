/**
 * Synthetic Settings reads for the spatial suite: every group filled, so the surface is measured at its fullest.
 * Every id, folder, chat and instruction is made up.
 */
const at = "2026-12-01T15:00:00Z";
const chat = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

export const notificationPreferences = {
  time_zone: "America/Chicago",
  push_to_device: true,
  quiet_from: "21:00",
  quiet_until: "07:00",
  sweep_times: ["08:00", "12:00", "16:00"],
  base_version: 3,
};

export const contractDateWarnings = {
  offsets: { option_notice: [180, 90, 30], lease_end: [365, 180, 90], loi_expiry: [3, 1], other: [7] },
  delivery_time: "08:00",
  push_enabled: false,
  push_to_device: true,
  effective_from: at,
  base_version: 2,
};

export const morningSummary = {
  enabled: true,
  delivery_time: "07:30",
  cutoff_time: "12:00",
  effective_from: at,
  revision: 1,
  push_to_device: true,
  quiet_from: null,
  quiet_until: null,
  time_zone: "America/Chicago",
};

export const docLink = {
  status: "ready",
  backend: "claude",
  protocol: { installed: 6, expected: 6 },
  local_folder: {
    link_id: chat(90),
    canonical_root: "/fixture/Example Synced Folder",
    status: "ready",
  },
  choice: { first: { provider: "claude", model: null, effort: null }, second: null },
  providers: [
    { provider: "claude", readiness: "ready", models: [] },
    { provider: "codex", readiness: "signed_out", models: [] },
  ],
};

const run = (id: number, instruction: string) => ({
  id: chat(id + 40),
  job_version: 1,
  instruction,
  destination: { kind: "new_chat" },
  scheduled_for: at,
  skipped: 0,
  queued_at: at,
  finished_at: at,
  result_conversation_id: null,
  state: "completed",
});
const instructions = [
  "Summarize the week's sample deal changes",
  "List example lease dates due next month",
  "Draft a short Monday sample review",
  "Check the example tour plan for gaps",
];
export const standingJobs = {
  jobs: instructions.map((instruction, index) => ({
    id: chat(index + 20),
    version: 1,
    instruction,
    schedule: { kind: "weekly", weekdays: [1, 3, 5], time: "08:30" },
    destination: { kind: "new_chat" },
    paused: index === 3,
    last_run: run(index, instruction),
  })),
};

export const docConversations = {
  conversations: [
    { id: chat(10), title: "Sample lease chat", created_at: at },
    { id: chat(11), title: "Sample timing chat", created_at: at },
  ],
  next_before: null,
};

export const actionPreferences = {
  preferences: [
    { action_kind: "filing", choice: "current_rules", locked: false, fixed: false },
    { action_kind: "next_step", choice: "always_ask", locked: true, fixed: false },
    { action_kind: "send_email", choice: "always_ask", locked: false, fixed: true },
  ],
};

export const docPreferences = {
  preferences: [
    {
      key: "draft_length",
      label: "Draft length",
      scope: "personal",
      value: "standard",
      default_value: "standard",
      saved: false,
      options: [
        { value: "short", label: "Short" },
        { value: "standard", label: "Standard" },
      ],
    },
  ],
};

export const docGrants = { grants: [] };

export const signIns = {
  sessions: [
    { id: "fixture-session-1", label: "Example laptop", last_seen_at: at, signed_in_at: at, current: true },
    { id: "fixture-session-2", label: "Example phone", last_seen_at: at, signed_in_at: at, current: false },
  ],
};

export const claudeConnections = {
  connections: [
    {
      id: "fixture-connection-1",
      client: "Example Claude client",
      scopes: ["mcp:read", "mcp:propose"],
      connected_at: at,
      expires_at: "2026-12-31T15:00:00Z",
    },
  ],
};

// Shaped like a public notification key; the page only checks its form before asking the browser.
export const phonePushConfig = {
  ok: true,
  schema_version: "web-push-config.v1",
  vapid_key_version: "fixture1",
  public_key: `B${"A".repeat(86)}`,
};
