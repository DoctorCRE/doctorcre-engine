export type CalendarListScope = {
	owner: "both" | "joe" | "dell";
	group: "time" | "deal";
};

export const criticalDateDisplayLabel = (label: string): string =>
	label.toLowerCase() === "other" ? "Key date" : label;

type CalendarListRow = {
	id: string;
	source_kind: "next_step" | "critical_date";
	owner: string | null;
	title: string;
	instruction: string | null;
	due_on: string | null;
	hold_until: string | null;
	record_id: string;
	record_kind: "deal" | "lead" | "client" | "vendor" | "building" | "party";
	record_label: string;
	group_key: string;
	group_label: string;
	beside: string | null;
	beside_source: string;
	open_url: string | null;
};

export type CalendarList = {
	schema_version: "calendar-list.v1";
	as_of: string;
	items: CalendarListRow[];
	next_cursor: string | null;
};

export type CalendarListScopeChanged = {
	reason: "cursor_scope_changed";
};

type CriticalDate = {
	id: string | null;
	deal_id: string | null;
	deal_name: string | null;
	owner: string | null;
	due_on: string | null;
	kind: string;
	note?: string;
	done: boolean;
};

type CalendarStep = {
	id: string;
	change_id: number;
	movable: true;
	what: string;
	why: string | null;
	owner: string;
	record_kind: "deal" | "building" | "vendor" | "client" | "lead";
	record_id: string;
	record_label: string;
	due_on: string;
	display_on: string;
	days_late: number;
	open_url: string | null;
};

type DateWarning = {
	id: string;
	critical_date_id: string;
	deal_id: string;
	deal_name: string;
	owner: string;
	kind: string;
	kind_slug: string;
	due_on: string;
	offset_days: number;
	warning_on: string;
	open_url: string;
	calendar_url: string;
};

export type CalendarCriticalDates = {
	schema_version: "calendar-critical-dates.v1";
	critical_dates: CriticalDate[];
	next_steps?: CalendarStep[];
	date_warnings?: DateWarning[];
};

export type NextCalendarCriticalDates = {
	schema_version: CalendarCriticalDates["schema_version"];
	critical_dates: (CriticalDate & {
		id: string;
		deal_id: string;
		deal_name: string;
		owner: string;
		movable: false;
		status: "confirmed" | "proposed";
	})[];
	next_steps: CalendarStep[];
	date_warnings: DateWarning[];
};

type MeetingPerson = { name: string | null; email: string | null };
type MeetingConflict = {
	title: string;
	start: string;
	end: string;
	overlap_start: string;
	overlap_end: string;
};

type CalendarMeeting = {
	key?: string;
	title: string;
	start: string;
	end: string;
	location: string | null;
	organizer: MeetingPerson;
	attendees: MeetingPerson[];
	attendee_count: number;
	all_day: boolean;
	recurring: boolean;
	time_changed: boolean;
	times: string[];
	conflict: boolean;
	schedule_conflict: boolean;
	schedule_conflicts: MeetingConflict[];
	schedule_conflicts_omitted: number;
	context_label: string | null;
	open_url: string | null;
	possible_deals: {
		id: string;
		name: string;
		client_name: string | null;
		open_url: string;
	}[];
};

type CalendarSection<Item> = {
	state: "ready" | "empty" | "partial" | "unavailable";
	reason: string | null;
	items: Item[];
};

type MeetingSection = CalendarSection<CalendarMeeting> & {
	observed_at: string | null;
	/** How far ahead the stored Outlook calendar reaches. */
	window_end: string | null;
	/** The stored Outlook calendar is too old to trust. */
	stale: boolean;
	meetings_may_be_missing: boolean;
	notes: string[];
};

export type CalendarMeetings = {
	ok: true;
	schema_version: "calendar-meetings.v1";
	from: string;
	to: string;
	meetings: (MeetingSection & { partner: string; name: string })[];
	tours: CalendarSection<{
		id: string;
		deal_id: string;
		deal_name: string;
		owner: string;
		planned_on: string;
		stop_count: number;
		open_url: string;
	}>;
};

type MeetingReview = Pick<CalendarMeeting, "title" | "start" | "end"> & {
	key: string;
	state: "needs_review";
	prompt: string;
};

export type HomeTodayMeetings = {
	ok: true;
	schema_version: "home-today.v1";
	today: string;
	viewer: string;
	meetings: MeetingSection & { follow_up_reviews: MeetingReview[] };
};

type CalendarOccurrence = {
	key: string;
	start: string;
	end: string;
	status: "scheduled" | "cancelled";
};

export type CalendarAgenda = {
	schema: string;
	source?: string;
	lifecycle?: string;
	window_start?: string;
	window_end?: string;
	time_zone?: string;
	observed_at: string;
	items: Record<string, unknown>[];
	follow_up_reviews: (Record<string, unknown> & { key: string })[];
	warnings: Record<string, unknown>[];
	occurrences?: CalendarOccurrence[];
};

export type StoredCalendarAgenda = Omit<CalendarAgenda, "occurrences"> & {
	dismissed: string[];
	confirmed: string[];
};

export type CalendarAgendaReceipt = Pick<CalendarAgenda, "observed_at">;
export type CalendarReviewDismissal = { idempotency_key: string; key: string };
export type CalendarReviewDismissalReceipt = {
	key: string;
	dismissed_at: string;
};
