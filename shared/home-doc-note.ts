import type { HomeQuietFollowUp } from "./home.ts";
import type { HomeCardDropRequest } from "./home-triage.ts";

type VendorEndpoint = {
	vendor_id: string;
	contact_id: string;
	version: string;
};
type Peer = { id: string; contact_id: string };
export type Meeting = VendorEndpoint & { kind: "vendor_meeting" };
export type Intro = VendorEndpoint & {
	kind: "vendor_intro";
	peer: Peer &
		({ kind: "vendor" } | { kind: "client"; deal_id: string; todo: string });
};

type Item = Pick<HomeCardDropRequest, "item_id" | "base_version">;
type Member = HomeCardDropRequest["proposals"][number];
export type HomeDocTarget =
	| (Item & { kind: "step" | "update" })
	| (Item & Omit<Member, "id"> & { kind: "proposal"; proposal_id: string })
	| (Item & NonNullable<HomeCardDropRequest["draft"]> & { kind: "reply_draft" })
	| { kind: "decision"; key: string; digest: string }
	| { kind: "watch"; id: string; version: number }
	| ({ kind: "quiet" } & Pick<
			HomeQuietFollowUp,
			"subject_type" | "subject_id" | "party_id" | "due_on" | "last_contact_on"
	  >)
	| { kind: "date"; id: string; deal_id: string; due_on: string };

export type HomeDocNoteTarget = HomeDocTarget | Meeting | Intro;

export function isVendorFocusTarget(
	target: HomeDocNoteTarget,
): target is Meeting | Intro {
	return target.kind === "vendor_meeting" || target.kind === "vendor_intro";
}

export type HomeDocBinding = {
	target: HomeDocNoteTarget;
	subject: {
		kind: "deal" | "lead" | "vendor" | "client" | "party" | "property";
		id: string;
	} | null;
	activity_id: string | null;
	thread_id: string | null;
	version: string;
	previous_turn_id: string | null;
};
