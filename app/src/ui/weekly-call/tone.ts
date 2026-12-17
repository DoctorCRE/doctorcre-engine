import type {
  WeeklyCallExcerpt,
  WeeklyCallInputProcessing,
  WeeklyCoverageRow,
  WeeklySharedSource,
  WeeklyUpdateState,
} from "./client.ts";

export type Tone = "neutral" | "ok" | "warn" | "danger" | "info" | "muted";

export const excerptTone: Record<WeeklyCallExcerpt["status"], Tone> = {
  proposed: "warn",
  unassigned: "warn",
  filed: "ok",
  excluded: "neutral",
};

export const coverageTone: Record<WeeklyCoverageRow["status"], Tone> = {
  pending: "neutral",
  ready: "ok",
  held: "warn",
  quiet: "neutral",
  assign_owner: "warn",
};

export const copyTone: Record<WeeklyUpdateState, Tone> = {
  gathering: "neutral",
  held: "warn",
  writing: "neutral",
  review: "ok",
  editing: "warn",
  skipped: "muted",
  check_facts: "warn",
  queued: "neutral",
  stopped: "danger",
  pending: "neutral",
  sent: "ok",
  failed: "danger",
};

export const recordingTone: Record<WeeklyCallInputProcessing, Tone> = {
  idle: "neutral",
  checking: "info",
  recording: "danger",
  mic_missing: "warn",
  call_audio_missing: "warn",
  uploading: "info",
  incomplete: "warn",
  waiting_for_mac: "warn",
  transcribing: "info",
  attributing: "info",
  ready: "ok",
  needs_help: "warn",
  excluded: "neutral",
  discarded: "neutral",
};

export const sourceTone: Record<WeeklySharedSource["status"], Tone> = {
  current: "neutral",
  changed: "neutral",
  contradicted: "warn",
  withdrawn: "warn",
  inaccessible: "warn",
};
