import { STEP_REPEAT_CADENCES } from "../../../shared/deals.ts";
import {
  type MeetingContact,
  type MeetingOffice,
  type MeetingPage,
  PARTNERS,
  type Partner,
} from "../../../shared/directory.ts";
import { MEETING_STATUSES, type MeetingPlanning, type PlanningPerson } from "../../../shared/vendor-meetings.ts";

const missingLabels: Record<string, string> = {
  named_contact: "A named contact is needed",
  company: "Company is not recorded",
  category: "Vendor category is not recorded",
  workable_vendor: "Vendor is marked Parked or Avoid",
  in_market: "Vendor is outside the market",
  meeting_reason: "Add a reason to meet",
  verified_office: "Add their office",
  contact_permission: "Contact permission needs review",
};
export const researchReason = (key: string) => missingLabels[key] ?? `Needs research: ${key}`;
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const text = (value: unknown): value is string => typeof value === "string";
const nullableText = (value: unknown): value is string | null => value === null || text(value);
function contact(value: unknown): value is MeetingContact {
  return (
    object(value) &&
    text(value.id) &&
    text(value.name) &&
    nullableText(value.email) &&
    nullableText(value.phone) &&
    nullableText(value.cell)
  );
}
function office(value: unknown): value is MeetingOffice {
  return (
    object(value) &&
    [value.street_address, value.city, value.state, value.finding_id, value.source, value.observed_at].every(
      (v) => text(v) && v.trim().length > 0,
    ) &&
    nullableText(value.expires_on)
  );
}
function plan(value: unknown): value is MeetingPlanning {
  if (
    !object(value) ||
    !MEETING_STATUSES.some((status) => status === value.status) ||
    typeof value.quiet_follow_up !== "boolean" ||
    !Array.isArray(value.territories) ||
    !value.territories.every(
      (t) => object(t) && text(t.name) && (t.has_office === null || typeof t.has_office === "boolean"),
    ) ||
    !Array.isArray(value.open_steps) ||
    !value.open_steps.every((step) => object(step) && text(step.id) && text(step.what) && nullableText(step.due_on)) ||
    !object(value.cadence)
  )
    return false;
  const { cadence, last_contact, draft, suggested_time } = value;
  const repeat = cadence.repeat;
  if (
    "repeat" in cadence
      ? !STEP_REPEAT_CADENCES.some((option) => option === repeat)
      : typeof cadence.default_days !== "number" || !Number.isInteger(cadence.default_days) || cadence.default_days < 1
  )
    return false;
  if (
    last_contact !== null &&
    !(
      object(last_contact) &&
      ["email", "call", "meeting"].some((kind) => kind === last_contact.kind) &&
      text(last_contact.on) &&
      nullableText(last_contact.summary)
    )
  )
    return false;
  return value.status === "ready"
    ? object(draft) &&
        text(draft.subject) &&
        text(draft.body) &&
        (suggested_time === null || (text(suggested_time) && Number.isFinite(Date.parse(suggested_time))))
    : draft === null && suggested_time === null;
}
function person(value: unknown): value is PlanningPerson {
  return (
    object(value) &&
    text(value.vendor_id) &&
    text(value.ref) &&
    (value.contact === null || contact(value.contact)) &&
    (value.company === null || (object(value.company) && text(value.company.id) && text(value.company.name))) &&
    (value.office === null || office(value.office)) &&
    nullableText(value.reason) &&
    (value.plan === undefined || plan(value.plan)) &&
    Array.isArray(value.missing) &&
    value.missing.every(text) &&
    Array.isArray(value.possible_meetings) &&
    value.possible_meetings.every(
      (m) => object(m) && text(m.title) && text(m.start) && text(m.end) && nullableText(m.location),
    )
  );
}
export function parseMeetingPage(
  value: unknown,
  limit: number,
): Omit<MeetingPage, "items" | "calendar"> & {
  items: PlanningPerson[];
  calendar: MeetingPage["calendar"] & { disconnected_partners: Partner[] };
} {
  if (
    !object(value) ||
    value.schema !== ("vendor-meetings.v1" satisfies MeetingPage["schema"]) ||
    value.view !== "research" ||
    typeof value.total !== "number" ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0 ||
    !Array.isArray(value.items) ||
    value.items.length > limit ||
    !value.items.every(person) ||
    typeof value.has_more !== "boolean" ||
    !nullableText(value.next_cursor) ||
    (value.has_more ? !value.next_cursor : value.next_cursor !== null) ||
    !object(value.calendar) ||
    !["ready", "empty", "partial", "unavailable"].includes(String(value.calendar.state)) ||
    (value.calendar.notes !== undefined && (!Array.isArray(value.calendar.notes) || !value.calendar.notes.every(text)))
  )
    throw new Error("Invalid vendor meeting response");
  if (value.items.some((row) => row.missing.length === 0)) throw new Error("Invalid vendor meeting membership");
  const state = value.calendar.state;
  if (state !== "ready" && state !== "empty" && state !== "partial" && state !== "unavailable")
    throw new Error("Invalid calendar state");
  const disconnected = value.calendar.disconnected_partners;
  if (
    disconnected !== undefined &&
    (!Array.isArray(disconnected) || !disconnected.every((value) => PARTNERS.some((partner) => partner === value)))
  )
    throw new Error("Invalid disconnected calendars");
  return {
    schema: value.schema,
    view: value.view,
    total: value.total,
    items: value.items,
    has_more: value.has_more,
    next_cursor: value.next_cursor,
    calendar: {
      state,
      disconnected_partners: PARTNERS.filter(
        (partner) => Array.isArray(disconnected) && disconnected.includes(partner),
      ),
      ...(Array.isArray(value.calendar.notes) ? { notes: value.calendar.notes } : {}),
    },
  };
}
