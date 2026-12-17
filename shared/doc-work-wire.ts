import type { WeeklyAudience, WeeklyRole } from "./weekly-update-wire.ts";

// Only a client that asks for this representation receives weekly work.
export const docWorkWeeklyMediaType =
	"application/vnd.doctorcre.doc-work.v2+json";

// A ready weekly copy on Home: its owner opens the saved email by this reference.
export type WeeklyWorkRef = {
	call_id: string;
	update_id: string;
	deal_id: string;
	deal_name: string;
	conversation_id: string;
	turn_id: string;
	draft_version: number;
	revision: number;
	audience: WeeklyAudience;
	role: WeeklyRole;
	recipient_name: string;
	address: string;
};
