import { z } from "zod";
import type { HomeDocNotice } from "./home.ts";
import type { HomeDocTarget, Intro, Meeting } from "./home-doc-note.ts";

export type { Intro, Meeting } from "./home-doc-note.ts";

const endpoint = {
	vendor_id: z.uuid(),
	contact_id: z.uuid(),
	version: z.string().regex(/^[a-f0-9]{64}$/),
};

const meeting = z.strictObject({
	kind: z.literal("vendor_meeting"),
	...endpoint,
}) satisfies z.ZodType<Meeting>;
const intro = z.strictObject({
	kind: z.literal("vendor_intro"),
	...endpoint,
	peer: z.discriminatedUnion("kind", [
		z.strictObject({
			kind: z.literal("client"),
			id: z.uuid(),
			contact_id: z.uuid(),
			deal_id: z.uuid(),
			todo: z.string().min(1),
		}),
		z.strictObject({
			kind: z.literal("vendor"),
			id: z.uuid(),
			contact_id: z.uuid(),
		}),
	]),
}) satisfies z.ZodType<Intro>;

export const vendorFocusTarget = z.discriminatedUnion("kind", [meeting, intro]);
type QuietVendor = Extract<HomeDocTarget, { kind: "quiet" }> & {
	subject_type: "vendor";
};

const quietVendor = z.strictObject({
	kind: z.literal("quiet"),
	subject_type: z.literal("vendor"),
	subject_id: z.uuid(),
	party_id: z.uuid(),
	due_on: z.iso.date(),
	last_contact_on: z.iso.date().nullable(),
}) satisfies z.ZodType<QuietVendor>;

const choiceKey = { idempotency_key: z.uuid(), day: z.iso.date() };
export const vendorFocusChoice = z.discriminatedUnion("action", [
	z.strictObject({ ...choiceKey, action: z.enum(["exit", "wrap"]) }),
	z.strictObject({
		...choiceKey,
		action: z.literal("skip"),
		target: vendorFocusTarget,
	}),
	z.strictObject({
		...choiceKey,
		action: z.enum(["not_fit", "introduced"]),
		target: intro,
	}),
	z.strictObject({
		...choiceKey,
		action: z.literal("invited"),
		target: meeting,
	}),
	z.strictObject({
		...choiceKey,
		action: z.literal("followed_up"),
		target: quietVendor,
	}),
]);

/** @public */
export type Choice = z.infer<typeof vendorFocusChoice>;

type FocusPerson = {
	id: string;
	name: string;
	contact_id: string;
	contact_name: string;
};
type SourceLink = { href: string; label: string };
type Objective<Target> = {
	target: Target;
	source_links: SourceLink[];
};

export type MeetingSlot = {
	start: string;
	end: string;
	meal: "coffee" | "lunch";
};
export type MeetingCollision =
	| { kind: "upcoming" | "met"; day: string }
	| { kind: "unavailable" }
	| null;

export type MeetingTouch = { kind: "call" | "meeting" | "email"; on: string };
export type FocusMeeting = Objective<Meeting> & {
	people: [FocusPerson];
	why: {
		want_to_meet: boolean;
		opportunity: boolean;
		relationship_level: number | null;
		last_contact: MeetingTouch | null;
		reason: "want_to_meet" | "opportunity" | "due";
	};
	slot: MeetingSlot | null;
	other: MeetingCollision;
};

type Service = { slug: string; label: string };
type Location = { id: string; name: string };
/** @public */
export type FocusIntro = Objective<Intro> & {
	people: [FocusPerson, FocusPerson];
	why:
		| {
				kind: "client";
				service: Service;
				market: Location;
				phase: string;
				need: string;
		  }
		| {
				kind: "vendor";
				services: [Service, Service];
				territory: Location;
				both_refer: boolean;
		  };
};

export type FocusPage<T> =
	| { items: T[]; next: string | null }
	| { unavailable: true };

/** @public */
export type VendorFocusRead = {
	day: string;
	now: string;
	disposition: null | "exit" | "wrap";
} & (
	| { active: false }
	| {
			active: true;
			progress: { meetings: number; intros: number; follow_ups: number };
			meetings: FocusPage<FocusMeeting>;
			intros: FocusPage<FocusIntro>;
			quiet_excluded: string[];
			directions: {
				target: Meeting | Intro;
				text: string;
				conversation_id: string;
			}[];
			notifications: { meetings: HomeDocNotice[]; intros: HomeDocNotice[] };
	  }
);

type FocusRecipient = {
	contact_id: string;
	name: string;
	email: string;
};
export type FocusDraft = {
	to: [FocusRecipient] | [FocusRecipient, FocusRecipient];
	subject: string;
	body: string;
};
