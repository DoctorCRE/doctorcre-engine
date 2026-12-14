import type { STEP_REPEAT_CADENCES } from "./deals.ts";
import type { MeetingPerson } from "./directory.ts";

type MeetingTerritory = {
	name: string;
	has_office: boolean | null;
};

type MeetingCadence =
	| { repeat: (typeof STEP_REPEAT_CADENCES)[number] }
	| { default_days: number };

export const MEETING_STATUSES = [
	"ready",
	"booked",
	"avoid",
	"hold",
	"parked",
	"research",
] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];

type MeetingDraft = { subject: string; body: string };
export type MeetingPlanning = {
	territories: MeetingTerritory[];
	last_contact: {
		kind: "email" | "call" | "meeting";
		on: string;
		summary: string | null;
	} | null;
	open_steps: { id: string; what: string; due_on: string | null }[];
	cadence: MeetingCadence;
	quiet_follow_up: boolean;
} & (
	| { status: "ready"; draft: MeetingDraft; suggested_time: string | null }
	| {
			status: Exclude<MeetingStatus, "ready">;
			draft: null;
			suggested_time: null;
	  }
);

export type PlanningPerson = MeetingPerson & { plan?: MeetingPlanning };
