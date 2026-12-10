import type { CoveredByMeeting, MeetingPrepBrief } from "../../../shared/home.ts";
import { homeReminder } from "./home-reminder.ts";

export const meetingPrep = {
  meeting_id: "sample-site-visit",
  subject: "Riverfront Office walkthrough",
  start_at: "2026-11-26T16:30:00Z",
  end_at: "2026-11-26T17:15:00Z",
  location: "Riverfront Office lobby",
  day_label: "Tomorrow",
  attendees: [
    { name: "Dr. Alex Mercer", email: "alex@example.test", role: "organizer" },
    { name: null, email: "visitor@example.test", role: "attendee" },
  ],
  deal_id: homeReminder.deal_id,
  deal_name: "Riverfront Office search",
  phase: "Site selection",
  client_name: "Example Dental",
  summary: "Bring the revised floor plan and compare the two entrances.",
  recent_events: [
    { kind: "tour", title: "Walked the upper floor", at: "2026-11-24" },
    { kind: "meeting", title: "Reviewed the shortlist", at: "2026-11-22T18:00:00Z" },
  ],
  recent_emails: [
    {
      activity_id: "sample-email",
      subject: "Revised floor plan",
      at: "2026-11-25T02:00:00Z",
      summary: "The practice asked to confirm visitor parking.",
    },
    { activity_id: "sample-email-two", subject: "Walkthrough confirmed", at: "2026-11-20T19:00:00Z", summary: null },
  ],
  recent_notes: [
    { activity_id: "sample-note", kind: "note", at: "2026-11-24T18:00:00Z", text: "Check the sign allowance." },
    { activity_id: "sample-call", kind: "call", at: "2026-11-23T18:00:00Z", text: "The landlord can meet on site." },
  ],
  properties: [{ property_id: "sample-property", name: "Riverfront Office", address: "100 Example Way" }],
  talking_points: [{ step_id: homeReminder.action_id, what: homeReminder.title, due_on: "2026-11-23" }],
} satisfies MeetingPrepBrief;

export const coveredByMeeting = {
  key: meetingPrep.meeting_id,
  title: meetingPrep.subject,
  start: meetingPrep.start_at,
  end: meetingPrep.end_at,
} satisfies CoveredByMeeting;

export const coveredReminder = {
  ...homeReminder,
  due_on: meetingPrep.talking_points[0]?.due_on,
  days_late: 2,
  covered_by_meeting: coveredByMeeting,
};
