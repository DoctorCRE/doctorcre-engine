import { BUSINESS_TIME_ZONE } from "../../../js/business-date.js";

const parse = (value: unknown): Date | null => {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(
    value,
  );
  if (!match || match[0] !== value) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = Number(match[8] ?? "0");
  const offsetMinute = Number(match[9] ?? "0");
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const monthDays = days[month - 1];
  if (
    monthDays === undefined ||
    day < 1 ||
    day > monthDays ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function relativeAge(occurredAt: unknown, now = new Date()): string {
  const sent = parse(occurredAt);
  if (!sent) return "time unavailable";
  const minutes = Math.max(0, Math.floor((now.getTime() - sent.getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

export function sourceTime(occurredAt: unknown, now = new Date(), missing = "Time unavailable"): string {
  const sent = parse(occurredAt);
  if (!sent) return missing;
  const year = (date: Date) => date.toLocaleDateString("en-US", { timeZone: BUSINESS_TIME_ZONE, year: "numeric" });
  return sent.toLocaleString("en-US", {
    timeZone: BUSINESS_TIME_ZONE,
    month: "short",
    day: "numeric",
    ...(year(sent) === year(now) ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

export function waitingDays(occurredAt: unknown, now = new Date()): string {
  const sent = parse(occurredAt);
  if (!sent) return "Waiting time unavailable";
  const days = Math.max(0, Math.floor((now.getTime() - sent.getTime()) / 86400000));
  return `${days} ${days === 1 ? "day" : "days"} waiting`;
}

const origins = new Map<string, string>([
  ["call", "From a call"],
  ["email", "From an email"],
  ["meeting", "From a meeting"],
  ["cadence", "From the automatic follow-up schedule"],
]);

export type StepOrigin = {
  set_by?: string | null | undefined;
  set_at?: string | null | undefined;
  set_from?: string | null | undefined;
};

export function stepOriginLabel(
  step: StepOrigin | null | undefined,
  { showDateOnly = false }: { showDateOnly?: boolean | undefined } = {},
): string {
  const at = sourceTime(step?.set_at, undefined, "");
  const by = typeof step?.set_by === "string" ? step.set_by : "";
  const from = origins.get(step?.set_from ?? "");
  if (!at || (!by && !from && !showDateOnly)) return "";
  const set = by ? `Set by ${by} · ${at}` : `Set ${at}`;
  return from ? `${set} · ${from}` : set;
}
