import type { HomeQuietFollowUp } from "./home.ts";
import type { HomeCardDropRequest } from "./home-triage.ts";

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

export type HomeDocBinding = {
	target: HomeDocTarget;
	subject: {
		kind: "deal" | "lead" | "vendor" | "client" | "party" | "property";
		id: string;
	} | null;
	activity_id: string | null;
	thread_id: string | null;
	version: string;
	previous_turn_id: string | null;
};
